"""Firebase ID-token verification and Admin service-account auth."""

from __future__ import annotations

import base64
import json
import time
import urllib.parse
from typing import Any, Optional

from .constants import (
    CLOCK_SKEW_SECONDS,
    DATSTORE_SCOPE,
    DEFAULT_JWK_MAX_AGE_SECONDS,
    FIREBASE_JWK_URL,
    GOOGLE_TOKEN_URL,
    _PROJECT_MEMBERS,
)
from .crypto_utils import (
    _b64url_decode,
    _b64url_encode,
    _decode_jwt_json,
    _parse_rsa_private_key,
    _rsa_sign_sha256,
    _verify_rs256,
)
from .http_utils import _header, _maybe_await, _parse_cache_max_age
from .models import AuthError, FetchResult, Fetcher, StoreError

class FirebaseTokenVerifier:
    """Validates Firebase Auth ID tokens for one Firebase project."""

    def __init__(
        self,
        project_id: Optional[str],
        fetcher: Fetcher,
        now: Optional[Callable[[], float]] = None,
        jwks_url: str = FIREBASE_JWK_URL,
        default_max_age: int = DEFAULT_JWK_MAX_AGE_SECONDS,
    ) -> None:
        self.project_id = project_id
        self._fetcher = fetcher
        self._now = now or time.time
        self._jwks_url = jwks_url
        self._default_max_age = default_max_age
        self._keys: dict[str, tuple[int, int]] = {}
        self._keys_expire_at = 0.0

    async def verify(self, id_token: str) -> dict[str, Any]:
        if not self.project_id:
            raise AuthError("server_not_configured")
        if not isinstance(id_token, str) or id_token.count(".") != 2:
            raise AuthError("invalid_token")
        header_b64, payload_b64, signature_b64 = id_token.split(".")
        header = _decode_jwt_json(header_b64)
        payload = _decode_jwt_json(payload_b64)
        if header is None or payload is None:
            raise AuthError("invalid_token")
        if header.get("alg") != "RS256":
            raise AuthError("unsupported_algorithm")
        kid = header.get("kid")
        if not isinstance(kid, str) or not kid:
            raise AuthError("invalid_token")
        signature = _b64url_decode(signature_b64)
        if signature is None:
            raise AuthError("invalid_token")

        now = self._now()
        self._validate_claims(payload, now)
        modulus, exponent = await self._public_key(kid)
        if not _verify_rs256(f"{header_b64}.{payload_b64}", signature, modulus, exponent):
            raise AuthError("invalid_signature")
        return payload

    def _validate_claims(self, payload: dict[str, Any], now: float) -> None:
        if payload.get("aud") != self.project_id:
            raise AuthError("invalid_audience")
        if payload.get("iss") != f"https://securetoken.google.com/{self.project_id}":
            raise AuthError("invalid_issuer")
        user_id = payload.get("sub")
        if not isinstance(user_id, str) or not user_id or len(user_id) > 128:
            raise AuthError("invalid_token")
        exp = payload.get("exp")
        iat = payload.get("iat")
        auth_time = payload.get("auth_time")
        if not isinstance(exp, (int, float)) or isinstance(exp, bool):
            raise AuthError("invalid_token")
        if not isinstance(iat, (int, float)) or isinstance(iat, bool):
            raise AuthError("invalid_token")
        if exp <= now:
            raise AuthError("token_expired")
        if iat > now + CLOCK_SKEW_SECONDS:
            raise AuthError("invalid_token")
        if auth_time is not None:
            if not isinstance(auth_time, (int, float)) or isinstance(auth_time, bool):
                raise AuthError("invalid_token")
            if auth_time > now + CLOCK_SKEW_SECONDS:
                raise AuthError("invalid_token")

    async def _fetch_keys(self, now: float) -> None:
        try:
            result = await self._fetcher(self._jwks_url, "GET", {"Accept": "application/json"}, None)
        except Exception:
            raise AuthError("jwks_unavailable") from None
        if result.status != 200:
            raise AuthError("jwks_unavailable")
        try:
            data = json.loads(result.body)
        except (ValueError, TypeError):
            raise AuthError("jwks_unavailable") from None
        if not isinstance(data, dict) or not isinstance(data.get("keys"), list):
            raise AuthError("jwks_unavailable")
        keys: dict[str, tuple[int, int]] = {}
        for item in data["keys"]:
            if not isinstance(item, dict) or item.get("kty") != "RSA":
                continue
            kid = item.get("kid")
            n_b64 = item.get("n")
            e_b64 = item.get("e")
            if not all(isinstance(part, str) and part for part in (kid, n_b64, e_b64)):
                continue
            n_bytes = _b64url_decode(n_b64)
            e_bytes = _b64url_decode(e_b64)
            if not n_bytes or not e_bytes:
                continue
            keys[kid] = (int.from_bytes(n_bytes, "big"), int.from_bytes(e_bytes, "big"))
        if not keys:
            raise AuthError("jwks_unavailable")
        self._keys = keys
        max_age = _parse_cache_max_age(
            _header(result.headers, "cache-control"), self._default_max_age
        )
        self._keys_expire_at = now + max_age

    async def _public_key(self, kid: str) -> tuple[int, int]:
        now = self._now()
        if kid not in self._keys or now >= self._keys_expire_at:
            await self._fetch_keys(now)
        key = self._keys.get(kid)
        if key is None:
            # Unknown kid may mean Google rotated its keys; refresh once.
            await self._fetch_keys(now)
            key = self._keys.get(kid)
        if key is None:
            raise AuthError("unknown_key")
        return key


class FirebaseAdminAuth:
    """Exchanges a Firebase service-account JWT for Google OAuth access tokens."""

    def __init__(
        self,
        service_account_json: Optional[str],
        fetcher: Fetcher,
        now: Optional[Callable[[], float]] = None,
    ) -> None:
        self._fetcher = fetcher
        self._now = now or time.time
        self._token: Optional[str] = None
        self._expires_at = 0.0
        self.client_email: Optional[str] = None
        self.project_id: Optional[str] = None
        self._key: Optional[tuple[int, ...]] = None
        if not service_account_json:
            return
        try:
            data = json.loads(service_account_json)
        except (ValueError, TypeError):
            return
        if not isinstance(data, dict):
            return
        email = data.get("client_email")
        private_key = data.get("private_key")
        project_id = data.get("project_id")
        if not isinstance(email, str) or not email:
            return
        self.client_email = email
        self.project_id = project_id if isinstance(project_id, str) else None
        try:
            self._key = _parse_rsa_private_key(private_key if isinstance(private_key, str) else "")
        except (ValueError, TypeError, binascii.Error):
            self._key = None

    def configured(self) -> bool:
        return bool(self.client_email and self._key)

    async def access_token(self) -> str:
        if not self.configured():
            raise StoreError("ADMIN_NOT_CONFIGURED")
        now = self._now()
        if self._token and now < self._expires_at - 60:
            return self._token
        header_b64 = _b64url_encode(
            json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8")
        )
        claims = {
            "iss": self.client_email,
            "scope": DATSTORE_SCOPE,
            "aud": GOOGLE_TOKEN_URL,
            "iat": int(now),
            "exp": int(now) + 3600,
        }
        claims_b64 = _b64url_encode(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
        signing_input = f"{header_b64}.{claims_b64}"
        assert self._key is not None
        signature = _rsa_sign_sha256(signing_input, self._key)
        assertion = f"{signing_input}.{_b64url_encode(signature)}"
        body = urllib.parse.urlencode(
            {
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "assertion": assertion,
            }
        )
        try:
            result = await self._fetcher(
                GOOGLE_TOKEN_URL,
                "POST",
                {"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
                body,
            )
        except Exception:
            raise StoreError("ADMIN_AUTH_UNAVAILABLE") from None
        if result.status != 200:
            raise StoreError("ADMIN_AUTH_FAILED")
        try:
            data = json.loads(result.body)
        except (ValueError, TypeError):
            raise StoreError("ADMIN_AUTH_FAILED") from None
        token = data.get("access_token") if isinstance(data, dict) else None
        expires_in = data.get("expires_in") if isinstance(data, dict) else None
        if not isinstance(token, str) or not token:
            raise StoreError("ADMIN_AUTH_FAILED")
        self._token = token
        self._expires_at = now + (float(expires_in) if isinstance(expires_in, (int, float)) else 3600.0)
        return token

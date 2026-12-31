"""Cloudflare TURN credential generation, storage and scheduled rotation."""

from __future__ import annotations

import json
import time
import urllib.parse
from typing import Any, Awaitable, Callable, Optional

from .constants import CLOUDFLARE_TURN_API, TURN_KV_KEY, TURN_TTL_SECONDS
from .http_utils import _env_value, _maybe_await
from .models import FetchResult, Fetcher, StoredCredentials, TurnServiceError

def normalize_turn_response(payload: Any, now: float, ttl_seconds: int) -> StoredCredentials:
    """Validates the Cloudflare TURN API response and builds a KV record."""
    if not isinstance(payload, dict):
        raise ValueError("TURN API returned invalid JSON")
    raw = payload.get("iceServers")
    if raw is None:
        raw = payload.get("ice_servers")
    if isinstance(raw, dict):
        raw_list = [raw]
    elif isinstance(raw, list):
        raw_list = raw
    else:
        raise ValueError("TURN API response has no iceServers")
    servers: list[dict[str, Any]] = []
    for item in raw_list:
        if not isinstance(item, dict):
            raise ValueError("TURN API returned an invalid ICE server")
        urls = item.get("urls")
        if isinstance(urls, str) and urls:
            clean_urls: Any = urls
        elif (
            isinstance(urls, list)
            and urls
            and all(isinstance(url, str) and url for url in urls)
        ):
            clean_urls = list(urls)
        else:
            raise ValueError("TURN API returned an ICE server without URLs")
        server: dict[str, Any] = {"urls": clean_urls}
        if isinstance(item.get("username"), str):
            server["username"] = item["username"]
        if isinstance(item.get("credential"), str):
            server["credential"] = item["credential"]
        servers.append(server)
    if not servers:
        raise ValueError("TURN API returned no ICE servers")
    return StoredCredentials(ice_servers=servers, expires_at=int(now + ttl_seconds))


class TurnCredentialService:
    """Generates TURN credentials and stores only the iceServers result in KV."""

    def __init__(
        self,
        env: Any,
        fetcher: Fetcher,
        kv: Any,
        now: Optional[Callable[[], float]] = None,
        turn_api_base: str = CLOUDFLARE_TURN_API,
        ttl_seconds: int = TURN_TTL_SECONDS,
    ) -> None:
        self._env = env
        self._fetcher = fetcher
        self._kv = kv
        self._now = now or time.time
        self._turn_api_base = turn_api_base
        self._ttl_seconds = ttl_seconds

    async def rotate(self) -> StoredCredentials:
        """Requests fresh credentials from Cloudflare and stores them in KV."""
        key_id = _env_value(self._env, "TURN_KEY_ID")
        key_secret = _env_value(self._env, "TURN_KEY_SECRET")
        if not key_id or not key_secret:
            raise TurnServiceError("TURN_KEY_ID and TURN_KEY_SECRET must be set as Worker secrets")
        url = self._turn_api_base.format(key_id=urllib.parse.quote(key_id, safe=""))
        body = json.dumps({"ttl": self._ttl_seconds})
        try:
            result = await self._fetcher(
                url,
                "POST",
                {"Authorization": f"Bearer {key_secret}", "Content-Type": "application/json"},
                body,
            )
        except Exception as exc:
            raise TurnServiceError(f"TURN API request failed: {type(exc).__name__}") from None
        if result.status < 200 or result.status >= 300:
            raise TurnServiceError(f"TURN API returned HTTP {result.status}")
        try:
            stored = normalize_turn_response(json.loads(result.body), self._now(), self._ttl_seconds)
        except (ValueError, TypeError) as exc:
            raise TurnServiceError(f"TURN API returned invalid data: {exc}") from None

        record = {"iceServers": stored.ice_servers, "expiresAt": stored.expires_at * 1000}
        try:
            await _maybe_await(self._kv.put(TURN_KV_KEY, json.dumps(record)))
        except Exception as exc:
            raise TurnServiceError(f"Cannot store credentials in KV: {type(exc).__name__}") from None
        return stored

    async def current(self) -> Optional[dict[str, Any]]:
        """Returns the current KV value, or None when no valid value exists."""
        try:
            raw = await _maybe_await(self._kv.get(TURN_KV_KEY))
        except Exception:
            return None
        if not raw:
            return None
        if isinstance(raw, (bytes, bytearray)):
            try:
                raw = raw.decode("utf-8")
            except UnicodeDecodeError:
                return None
        if not isinstance(raw, str):
            raw = str(raw)
        try:
            record = json.loads(raw)
        except (ValueError, TypeError):
            return None
        if not isinstance(record, dict):
            return None
        ice_servers = record.get("iceServers")
        if not isinstance(ice_servers, list) or not ice_servers:
            return None
        expires_at = record.get("expiresAt")
        if (
            isinstance(expires_at, bool)
            or not isinstance(expires_at, (int, float))
            or expires_at <= self._now() * 1000
        ):
            # Expired or undated credentials are treated as unavailable so the
            # endpoint returns 503 and clients fall back to STUN with a warning.
            return None
        return {"iceServers": ice_servers, "expiresAt": expires_at}


async def run_scheduled_rotation(
    env: Any,
    fetcher: Fetcher,
    kv: Any,
    now: Optional[Callable[[], float]] = None,
) -> StoredCredentials:
    """One rotation pass. Raises TurnServiceError on failure; KV is unchanged."""
    service = TurnCredentialService(env, fetcher, kv, now=now)
    return await service.rotate()

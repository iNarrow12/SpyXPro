"""HTTP routing, auth, rate limits and Workers runtime entry point."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import inspect
import json
import re
import secrets
import time
import urllib.parse
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Mapping, Optional
from urllib.parse import urlparse

from .constants import (
    CLOCK_SKEW_SECONDS,
    FIREBASE_JWK_URL,
    RATE_LIMIT_MAX_REQUESTS,
    RATE_LIMIT_WINDOW_SECONDS,
    TURN_KV_KEY,
)
from .firebase_auth import FirebaseTokenVerifier
from .http_utils import (
    _bearer_token,
    _env_value,
    _header,
    _maybe_await,
    _parse_origins,
)
from .models import (
    AuthError,
    FetchResult,
    RequestData,
    ResponseData,
    StoredCredentials,
    TurnServiceError,
)
from .room_api import build_room_api
from .turn_service import TurnCredentialService, run_scheduled_rotation


try:  # Cloudflare Python Workers runtime.
    from workers import Response, WorkerEntrypoint, fetch as runtime_fetch

    _IN_WORKERS_RUNTIME = True
except ImportError:  # CPython: unit tests and local tooling.
    Response = None  # type: ignore[assignment]
    WorkerEntrypoint = object  # type: ignore[misc, assignment]
    runtime_fetch = None
    _IN_WORKERS_RUNTIME = False


def _json_response(status: int, payload: dict[str, Any], headers: dict[str, str]) -> ResponseData:
    merged = {**headers, "Content-Type": "application/json; charset=utf-8"}
    return ResponseData(status=status, headers=merged, body=json.dumps(payload))


class WorkerCore:
    """Routes requests, checks auth and rate limits, and reads or seeds KV."""

    def __init__(
        self,
        env: Any,
        fetcher: Fetcher,
        kv: Any,
        now: Optional[Callable[[], float]] = None,
        rate_limit_max: int = RATE_LIMIT_MAX_REQUESTS,
        rate_limit_window: int = RATE_LIMIT_WINDOW_SECONDS,
    ) -> None:
        self.env = env
        self.fetcher = fetcher
        self.kv = kv
        self.now = now or time.time
        self.rate_limit_max = rate_limit_max
        self.rate_limit_window = rate_limit_window
        self.turns = TurnCredentialService(env, fetcher, kv, now=self.now)
        self._rate_buckets: dict[str, tuple[float, int]] = {}
        self._verifier: Optional[FirebaseTokenVerifier] = None
        self._rooms: Optional[RoomApi] = None
        self._rooms_built = False

    def _room_api(self) -> Optional[RoomApi]:
        if not self._rooms_built:
            self._rooms_built = True
            try:
                self._rooms = build_room_api(self.env, self.fetcher, now=self.now)
            except Exception:
                self._rooms = None
        return self._rooms

    def _token_verifier(self) -> FirebaseTokenVerifier:
        if self._verifier is None:
            self._verifier = FirebaseTokenVerifier(
                _env_value(self.env, "FIREBASE_PROJECT_ID"), self.fetcher, now=self.now
            )
        return self._verifier

    def _cors_headers(self, origin: Optional[str]) -> dict[str, str]:
        headers = {"Vary": "Origin"}
        allowed = _parse_origins(_env_value(self.env, "ALLOWED_ORIGINS"))
        if origin and origin.rstrip("/") in allowed:
            headers["Access-Control-Allow-Origin"] = origin
        return headers

    def _allow_request(self, uid: str) -> bool:
        now = self.now()
        window_start, count = self._rate_buckets.get(uid, (now, 0))
        if now - window_start >= self.rate_limit_window:
            window_start, count = now, 0
        if count >= self.rate_limit_max:
            self._rate_buckets[uid] = (window_start, count)
            return False
        self._rate_buckets[uid] = (window_start, count + 1)
        if len(self._rate_buckets) > 5000:
            self._rate_buckets = {
                key: bucket
                for key, bucket in self._rate_buckets.items()
                if now - bucket[0] < self.rate_limit_window
            }
        return True

    async def handle(self, request: RequestData) -> ResponseData:
        origin = _header(request.headers, "origin")
        cors = self._cors_headers(origin)
        method = (request.method or "GET").upper()
        path = request.path.rstrip("/") or "/"

        if method == "OPTIONS":
            return ResponseData(
                status=204,
                headers={
                    **cors,
                    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Authorization, Content-Type",
                    "Access-Control-Max-Age": "600",
                },
                body="",
            )
        if path == "/health":
            if method != "GET":
                return _json_response(405, {"error": "method_not_allowed"}, {**cors, "Allow": "GET"})
            return _json_response(200, {"ok": True}, cors)
        if path == "/turn-credentials":
            if method != "GET":
                return _json_response(405, {"error": "method_not_allowed"}, {**cors, "Allow": "GET"})
            return await self._handle_turn_credentials(request, cors)
        if path == "/internal/seed":
            if method != "POST":
                return _json_response(405, {"error": "method_not_allowed"}, {**cors, "Allow": "POST"})
            return await self._handle_seed(request, cors)
        if path.startswith("/api/v1/"):
            return await self._handle_api(request, method, path, cors)
        return _json_response(404, {"error": "not_found"}, cors)

    async def _handle_api(
        self, request: RequestData, method: str, path: str, cors: dict[str, str]
    ) -> ResponseData:
        token = _bearer_token(_header(request.headers, "authorization"))
        challenge = {**cors, "WWW-Authenticate": "Bearer"}
        if not token:
            return _json_response(
                401,
                {
                    "success": False,
                    "error": {
                        "code": "UNAUTHENTICATED",
                        "message": "Provide the Firebase ID token as a Bearer token.",
                    },
                },
                challenge,
            )
        try:
            payload = await self._token_verifier().verify(token)
        except AuthError:
            return _json_response(
                401,
                {
                    "success": False,
                    "error": {
                        "code": "UNAUTHENTICATED",
                        "message": "The Firebase ID token is missing, expired, or invalid.",
                    },
                },
                challenge,
            )
        except Exception:
            return _json_response(
                503,
                {
                    "success": False,
                    "error": {"code": "SERVICE_UNAVAILABLE", "message": "Authentication is unavailable."},
                },
                cors,
            )
        uid = payload.get("sub")
        if not isinstance(uid, str) or not uid:
            return _json_response(
                401,
                {
                    "success": False,
                    "error": {"code": "UNAUTHENTICATED", "message": "The Firebase ID token has no user ID."},
                },
                challenge,
            )
        api = self._room_api()
        if api is None:
            return _json_response(
                503,
                {
                    "success": False,
                    "error": {
                        "code": "SERVICE_UNAVAILABLE",
                        "message": "The room API is not configured. Set the FIREBASE_SERVICE_ACCOUNT Worker secret.",
                    },
                },
                cors,
            )
        status, body = await api.handle(uid, method, path, request.query, request.body)
        return _json_response(status, body, {**cors, "Cache-Control": "no-store"})

    async def _handle_turn_credentials(
        self, request: RequestData, cors: dict[str, str]
    ) -> ResponseData:
        token = _bearer_token(_header(request.headers, "authorization"))
        challenge = {**cors, "WWW-Authenticate": "Bearer"}
        if not token:
            return _json_response(401, {"error": "missing_token"}, challenge)
        try:
            payload = await self._token_verifier().verify(token)
        except AuthError as exc:
            return _json_response(401, {"error": "invalid_token", "reason": str(exc)}, challenge)
        except Exception:
            return _json_response(503, {"error": "auth_unavailable"}, cors)

        uid = payload.get("sub")
        if not isinstance(uid, str) or not uid:
            return _json_response(401, {"error": "invalid_token", "reason": "invalid_token"}, challenge)
        if not self._allow_request(uid):
            return _json_response(
                429,
                {"error": "rate_limited"},
                {**cors, "Retry-After": str(self.rate_limit_window)},
            )

        try:
            current = await self.turns.current()
        except Exception:
            current = None
        if current is None:
            return _json_response(
                503,
                {
                    "error": "credentials_not_seeded",
                    "message": "TURN credentials are not available yet. Run the deployment launcher to seed them.",
                },
                cors,
            )
        return _json_response(200, current, {**cors, "Cache-Control": "no-store"})

    async def _handle_seed(self, request: RequestData, cors: dict[str, str]) -> ResponseData:
        expected = _env_value(self.env, "SEED_TOKEN")
        if not expected:
            return _json_response(404, {"error": "seed_disabled"}, cors)
        provided = _bearer_token(_header(request.headers, "authorization")) or ""
        if not provided or not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
            return _json_response(401, {"error": "unauthorized"}, {**cors, "WWW-Authenticate": "Bearer"})
        try:
            stored = await self.turns.rotate()
        except TurnServiceError as exc:
            print(f"[turn-worker] seed failed: {exc}")
            return _json_response(502, {"error": "turn_api_error", "message": str(exc)}, cors)
        except Exception:
            return _json_response(503, {"error": "seed_failed"}, cors)
        return _json_response(
            201,
            {"ok": True, "expiresAt": stored.expires_at * 1000},
            {**cors, "Cache-Control": "no-store"},
        )


async def run_disconnect_sweep(env: Any, fetcher: Fetcher, now: Optional[Callable[[], float]] = None) -> dict[str, Any]:
    api = build_room_api(env, fetcher, now=now)
    if api is None:
        return {"success": False, "skipped": True, "reason": "admin_not_configured"}
    return await api.sweep_disconnects()


class RuntimeKv:
    """Wraps the TURN_KV binding from the Workers ``env``."""

    def __init__(self, env: Any) -> None:
        self._env = env

    def _binding(self) -> Any:
        binding = getattr(self._env, "TURN_KV", None)
        if binding is None:
            raise RuntimeError("TURN_KV KV binding is missing")
        return binding

    async def get(self, key: str) -> Any:
        return await _maybe_await(self._binding().get(key))

    async def put(self, key: str, value: str) -> Any:
        return await _maybe_await(self._binding().put(key, value))


class WorkersFetcher:
    """Adapts ``workers.fetch`` to the Fetcher interface. Never logs secrets."""

    async def __call__(
        self, url: str, method: str, headers: dict[str, str], body: Optional[str]
    ) -> FetchResult:
        if runtime_fetch is None:  # pragma: no cover - only in the Workers runtime.
            raise RuntimeError("workers.fetch is not available")
        if body is None:
            response = await runtime_fetch(url, method=method, headers=headers)
        else:
            response = await runtime_fetch(url, method=method, headers=headers, body=body)
        text = await response.text()
        cache_control = None
        try:
            raw_cache_control = response.headers.get("cache-control")
            if raw_cache_control is not None:
                cache_control = str(raw_cache_control)
        except Exception:
            cache_control = None
        header_map = {"cache-control": cache_control} if cache_control else {}
        return FetchResult(status=int(response.status), headers=header_map, body=str(text))


def _request_headers(request: Any) -> dict[str, str]:
    headers: dict[str, str] = {}
    raw_headers = getattr(request, "headers", None)
    if raw_headers is None:
        return headers
    for name in ("origin", "authorization", "content-type"):
        try:
            value = raw_headers.get(name)
        except Exception:
            value = None
        if value is not None:
            headers[name] = str(value)
    return headers


class Default(WorkerEntrypoint):
    """Workers runtime entry point. Keep per-isolate state on the class."""

    _core: Optional[WorkerCore] = None

    def _get_core(self, env: Any) -> WorkerCore:
        if type(self)._core is None:
            type(self)._core = WorkerCore(env, WorkersFetcher(), RuntimeKv(env))
        return type(self)._core  # type: ignore[return-value]

    async def fetch(self, request: Any) -> Any:  # pragma: no cover - Workers runtime only.
        if Response is None:  # pragma: no cover
            raise RuntimeError("This handler must run in the Cloudflare Python Workers runtime.")
        core = self._get_core(self.env)
        method = str(getattr(request, "method", None) or "GET").upper()
        body = ""
        if method not in ("GET", "HEAD", "OPTIONS"):
            try:
                body = str(await request.text())
            except Exception:
                body = ""
        parsed_url = urlparse(str(request.url))
        path = parsed_url.path
        query = urllib.parse.parse_qs(parsed_url.query)
        result = await core.handle(
            RequestData(
                method=method,
                path=path,
                headers=_request_headers(request),
                body=body,
                query=query,
            )
        )
        return Response(result.body, status=result.status, headers=result.headers)

    async def scheduled(self, controller: Any, env: Any, ctx: Any) -> None:  # pragma: no cover
        # The env argument of scheduled() can lack the Worker secrets in the
        # Python Workers runtime. Use self.env (the same env that fetch() uses)
        # so TURN_KEY_ID and TURN_KEY_SECRET are available.
        bindings = getattr(self, "env", None)
        if bindings is None:
            bindings = env
        cron = str(getattr(controller, "cron", "") or "")
        if cron in ("", "0 3 * * *"):
            try:
                stored = await run_scheduled_rotation(bindings, WorkersFetcher(), RuntimeKv(bindings))
            except TurnServiceError as exc:
                # Keep the previous KV value; surface the failure in the Workers log.
                print(f"[turn-worker] scheduled rotation failed; previous credentials kept: {exc}")
                raise
            except Exception as exc:
                print(f"[turn-worker] scheduled rotation error: {type(exc).__name__}")
                raise
            print(f"[turn-worker] TURN credentials rotated; expiresAt={stored.expires_at * 1000}")
        if cron != "0 3 * * *":
            try:
                result = await run_disconnect_sweep(bindings, WorkersFetcher(), now=time.time)
                print(
                    f"[turn-worker] disconnect sweep: swept={result.get('swept', 0)} "
                    f"purged={result.get('purged', 0)} ended={result.get('ended', 0)}"
                )
            except Exception as exc:
                print(f"[turn-worker] disconnect sweep error: {type(exc).__name__}")

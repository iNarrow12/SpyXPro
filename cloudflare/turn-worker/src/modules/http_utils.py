"""Small HTTP, env and header helpers."""

from __future__ import annotations

import inspect
from typing import Any, Mapping, Optional

def _env_value(env: Any, name: str) -> Optional[str]:
    if env is None:
        return None
    try:
        value = getattr(env, name, None)
    except Exception:
        return None
    if value is None:
        return None
    if isinstance(value, str):
        return value
    try:
        return str(value)
    except Exception:
        return None


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def _bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


async def _maybe_await(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


def _parse_origins(value: Optional[str]) -> set[str]:
    if not value:
        return set()
    return {item.strip().rstrip("/") for item in value.split(",") if item.strip()}


def _parse_cache_max_age(cache_control: Optional[str], default: int) -> int:
    if not cache_control:
        return default
    for part in cache_control.split(","):
        piece = part.strip()
        if piece.lower().startswith("max-age="):
            try:
                seconds = int(piece.split("=", 1)[1].strip())
            except ValueError:
                return default
            return max(60, min(seconds, 86400))
    return default

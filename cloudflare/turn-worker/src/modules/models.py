"""Dataclasses, exceptions and shared type aliases."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

class AuthError(Exception):
    """Raised when a Firebase ID token is missing, expired, or invalid."""


class TurnServiceError(Exception):
    """Raised when Cloudflare TURN credential generation fails."""


@dataclass
class FetchResult:
    status: int
    headers: dict[str, str]
    body: str


@dataclass
class RequestData:
    method: str
    path: str
    headers: dict[str, str] = field(default_factory=dict)
    body: str = ""
    query: dict[str, list[str]] = field(default_factory=dict)


@dataclass
class ResponseData:
    status: int
    headers: dict[str, str]
    body: str


@dataclass
class StoredCredentials:
    ice_servers: list[dict[str, Any]]
    expires_at: int  # Unix epoch seconds.


Fetcher = Callable[[str, str, dict[str, str], Optional[str]], Awaitable[FetchResult]]


class ApiError(Exception):
    """A JSON API error with an HTTP status and a stable error code."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class StoreError(Exception):
    """A Firestore or Admin authentication failure."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code


@dataclass
class Snapshot:
    data: Optional[dict[str, Any]]
    update_time: Optional[str] = None


@dataclass
class Write:
    op: str  # 'create' | 'update' | 'delete'
    path: str
    data: Optional[dict[str, Any]] = None
    mask: Optional[list[str]] = None
    exists: Optional[bool] = None
    update_time: Optional[str] = None

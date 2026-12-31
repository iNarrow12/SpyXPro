"""Firestore REST store used by the room API (Admin access only)."""

from __future__ import annotations

import json
import urllib.parse
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Mapping, Optional

from .constants import FIRESTORE_BASE, TIMESTAMP_FIELDS
from .firebase_auth import FirebaseAdminAuth
from .models import Fetcher, Snapshot, StoreError, Write

def _iso_from_epoch(seconds: float) -> str:
    dt = datetime.fromtimestamp(float(seconds), tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def _epoch_from_iso(value: Any) -> Optional[float]:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _encode_value(value: Any) -> dict[str, Any]:
    if value is None:
        return {"nullValue": None}
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, str):
        return {"stringValue": value}
    if isinstance(value, (list, tuple)):
        return {"arrayValue": {"values": [_encode_value(item) for item in value]}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": _encode_fields(value)}}
    raise TypeError(f"Unsupported Firestore value type: {type(value).__name__}")


def _encode_fields(data: Mapping[str, Any]) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    for key, value in data.items():
        if (
            key in TIMESTAMP_FIELDS
            and isinstance(value, (int, float))
            and not isinstance(value, bool)
        ):
            fields[key] = {"timestampValue": _iso_from_epoch(float(value))}
        else:
            fields[key] = _encode_value(value)
    return fields


def _decode_value(value: Any) -> Any:
    if not isinstance(value, dict):
        return None
    if "stringValue" in value:
        return value["stringValue"]
    if "booleanValue" in value:
        return bool(value["booleanValue"])
    if "integerValue" in value:
        try:
            return int(value["integerValue"])
        except (TypeError, ValueError):
            return None
    if "doubleValue" in value:
        try:
            return float(value["doubleValue"])
        except (TypeError, ValueError):
            return None
    if "timestampValue" in value:
        return _epoch_from_iso(value["timestampValue"])
    if "nullValue" in value:
        return None
    if "arrayValue" in value:
        raw = value["arrayValue"].get("values") if isinstance(value["arrayValue"], dict) else None
        return [_decode_value(item) for item in (raw or [])]
    if "mapValue" in value:
        raw = value["mapValue"].get("fields") if isinstance(value["mapValue"], dict) else None
        return {key: _decode_value(item) for key, item in (raw or {}).items()}
    return None


def _decode_document(doc: Mapping[str, Any]) -> dict[str, Any]:
    fields = doc.get("fields") if isinstance(doc, dict) else None
    return {key: _decode_value(item) for key, item in (fields or {}).items()}


def _firestore_error_code(body: str) -> str:
    try:
        data = json.loads(body)
    except (ValueError, TypeError):
        return "FIRESTORE_ERROR"
    error = data.get("error") if isinstance(data, dict) else None
    status = error.get("status") if isinstance(error, dict) else None
    return str(status) if isinstance(status, str) and status else "FIRESTORE_ERROR"


class FirestoreRestStore:
    """Minimal Firestore REST client using Firebase Admin access tokens.

    All room backend writes use this admin path. Client SDK writes still obey
    Firestore Security Rules, which deny room creation and settings changes.
    """

    def __init__(self, project_id: str, auth: FirebaseAdminAuth, fetcher: Fetcher) -> None:
        self.project_id = project_id
        self._auth = auth
        self._fetcher = fetcher
        self._base = FIRESTORE_BASE.format(project=urllib.parse.quote(project_id, safe=""))

    def _doc_url(self, path: str) -> str:
        segments = [urllib.parse.quote(part, safe="") for part in path.split("/") if part]
        return self._base + "/" + "/".join(segments)

    def _doc_name(self, path: str) -> str:
        return f"projects/{self.project_id}/databases/(default)/documents/{path}"

    async def _request(self, method: str, url: str, body: Optional[dict[str, Any]] = None) -> FetchResult:
        token = await self._auth.access_token()
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        payload = json.dumps(body) if body is not None else None
        try:
            return await self._fetcher(url, method, headers, payload)
        except Exception:
            raise StoreError("FIRESTORE_UNAVAILABLE") from None

    async def get(self, path: str) -> Snapshot:
        result = await self._request("GET", self._doc_url(path))
        if result.status == 404:
            return Snapshot(None)
        if result.status != 200:
            raise StoreError(_firestore_error_code(result.body))
        try:
            doc = json.loads(result.body)
        except (ValueError, TypeError):
            raise StoreError("FIRESTORE_ERROR") from None
        if not isinstance(doc, dict):
            raise StoreError("FIRESTORE_ERROR")
        return Snapshot(_decode_document(doc), doc.get("updateTime"))

    async def list(self, collection_path: str) -> list[tuple[str, dict[str, Any]]]:
        items: list[tuple[str, dict[str, Any]]] = []
        page_token: Optional[str] = None
        truncated = False
        for page in range(50):
            if page == 49:
                truncated = True
            url = self._doc_url(collection_path) + "?pageSize=300"
            if page_token:
                url += "&pageToken=" + urllib.parse.quote(page_token, safe="")
            result = await self._request("GET", url)
            if result.status == 404:
                break
            if result.status != 200:
                raise StoreError(_firestore_error_code(result.body))
            try:
                data = json.loads(result.body)
            except (ValueError, TypeError):
                raise StoreError("FIRESTORE_ERROR") from None
            documents = data.get("documents") if isinstance(data, dict) else None
            for doc in documents or []:
                if not isinstance(doc, dict):
                    continue
                name = doc.get("name")
                if not isinstance(name, str) or not name:
                    continue
                items.append((name.rsplit("/", 1)[-1], _decode_document(doc)))
            next_token = data.get("nextPageToken") if isinstance(data, dict) else None
            if not isinstance(next_token, str) or not next_token:
                truncated = False
                break
            page_token = next_token
        if truncated:
            # Never silently drop documents; callers see an explicit error.
            raise StoreError("LIST_TRUNCATED")
        return items

    async def query(
        self,
        collection_path: str,
        filters: Optional[list[tuple[str, str, Any]]] = None,
        limit: Optional[int] = None,
    ) -> list[tuple[str, dict[str, Any]]]:
        """Runs a structured query with equality (or other) field filters.

        Firestore bills one read per returned document, so filtered queries
        keep list and sweep costs small. Equality-only filters use the
        automatic single-field indexes (index merging); no composite index is
        needed. If Firestore rejects combined equality filters (HTTP 400), the
        query is retried with the first filter only and the remaining filters
        are applied in memory.
        """
        parts = [part for part in collection_path.split("/") if part]
        if not parts:
            raise StoreError("INVALID_QUERY")
        collection_id = parts[-1]
        parent_path = "/".join(parts[:-1])
        url = (self._doc_url(parent_path) if parent_path else self._base) + ":runQuery"
        clauses: list[dict[str, Any]] = []
        for entry in filters or []:
            if len(entry) != 3:
                raise StoreError("INVALID_QUERY")
            field, op, value = entry
            clauses.append(
                {
                    "fieldFilter": {
                        "field": {"fieldPath": field},
                        "op": op,
                        "value": _encode_value(value),
                    }
                }
            )
        where: Optional[dict[str, Any]] = None
        if len(clauses) == 1:
            where = clauses[0]
        elif clauses:
            where = {"compositeFilter": {"op": "AND", "filters": clauses}}
        structured: dict[str, Any] = {"from": [{"collectionId": collection_id}]}
        if where is not None:
            structured["where"] = where
        if limit is not None:
            structured["limit"] = limit
        result = await self._request("POST", url, {"structuredQuery": structured})
        fallback_filters: list[tuple[str, str, Any]] = []
        if (
            result.status == 400
            and len(clauses) > 1
            and all(clause["fieldFilter"]["op"] == "EQUAL" for clause in clauses)
        ):
            # Some Firestore setups reject combined AND equality filters (for
            # example when index merging is not available). Retry with one
            # filter and apply the rest in memory so the room API keeps working.
            fallback_filters = list(filters or [])[1:]
            structured = {"from": [{"collectionId": collection_id}], "where": clauses[0]}
            result = await self._request("POST", url, {"structuredQuery": structured})
        if result.status == 404:
            return []
        if result.status != 200:
            raise StoreError(_firestore_error_code(result.body))
        try:
            rows = json.loads(result.body)
        except (ValueError, TypeError):
            raise StoreError("FIRESTORE_ERROR") from None
        if not isinstance(rows, list):
            raise StoreError("FIRESTORE_ERROR")
        items: list[tuple[str, dict[str, Any]]] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            doc = row.get("document")
            if not isinstance(doc, dict):
                continue
            name = doc.get("name")
            if not isinstance(name, str) or not name:
                continue
            items.append((name.rsplit("/", 1)[-1], _decode_document(doc)))
        if fallback_filters:
            for field, _op, value in fallback_filters:
                items = [
                    (doc_id, data)
                    for doc_id, data in items
                    if field in data and data.get(field) == value
                ]
            if limit is not None:
                items = items[:limit]
        return items

    async def commit(self, writes: list[Write]) -> None:
        payload_writes: list[dict[str, Any]] = []
        for write in writes:
            full = self._doc_name(write.path)
            if write.op == "create":
                payload_writes.append(
                    {
                        "update": {"name": full, "fields": _encode_fields(write.data or {})},
                        "currentDocument": {"exists": False},
                    }
                )
            elif write.op == "update":
                entry: dict[str, Any] = {
                    "update": {"name": full, "fields": _encode_fields(write.data or {})}
                }
                if write.mask is not None:
                    entry["updateMask"] = {"fieldPaths": list(write.mask)}
                if write.update_time:
                    entry["currentDocument"] = {"updateTime": write.update_time}
                elif write.exists is True:
                    entry["currentDocument"] = {"exists": True}
                payload_writes.append(entry)
            elif write.op == "delete":
                entry = {"delete": full}
                if write.update_time:
                    entry["currentDocument"] = {"updateTime": write.update_time}
                payload_writes.append(entry)
            else:
                raise StoreError("INVALID_WRITE")
        if not payload_writes:
            return
        result = await self._request("POST", self._base + ":commit", {"writes": payload_writes})
        if result.status != 200:
            raise StoreError(_firestore_error_code(result.body))

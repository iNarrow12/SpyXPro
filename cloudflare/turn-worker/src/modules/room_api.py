"""Room API: join, host settings, permanent rooms, passwords and cleanup."""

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

from .constants import (
    DATSTORE_SCOPE,
    DEFAULT_DISCONNECT_TIMEOUT,
    EMPTY_ROOM_GRACE_SECONDS,
    FIRESTORE_BASE,
    GOOGLE_TOKEN_URL,
    MAX_DISCONNECT_TIMEOUT,
    MAX_ROOM_MEMBERS,
    MIN_DISCONNECT_TIMEOUT,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PBKDF2_ITERATIONS,
    PERMANENT_NAME_RE,
    ROOM_ID_RE,
    TEMP_ROOM_RETENTION_SECONDS,
    TIMESTAMP_FIELDS,
)
from .crypto_utils import _hash_password
from .firebase_auth import FirebaseAdminAuth
from .firestore_store import FirestoreRestStore, _epoch_from_iso, _iso_from_epoch
from .http_utils import _env_value
from .models import ApiError, Fetcher, Snapshot, StoreError, Write

ROOM_ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"


def _generate_room_id() -> str:
    return "".join(secrets.choice(ROOM_ID_ALPHABET) for _ in range(12))


def _api_time(epoch: Optional[float]) -> Optional[str]:
    if isinstance(epoch, (int, float)) and not isinstance(epoch, bool):
        return _iso_from_epoch(float(epoch))
    return None


def _parse_json_object(body: str) -> dict[str, Any]:
    if not body or not body.strip():
        return {}
    try:
        data = json.loads(body)
    except (ValueError, TypeError):
        raise ApiError(400, "INVALID_REQUEST", "The request body must be valid JSON.") from None
    if not isinstance(data, dict):
        raise ApiError(400, "INVALID_REQUEST", "The request body must be a JSON object.")
    return data


def _normalize_display_name(value: Any) -> str:
    if not isinstance(value, str):
        return "Guest"
    clean = value.strip()[:80]
    return clean or "Guest"


def _normalize_title(value: Any) -> str:
    if not isinstance(value, str):
        return "Meeting"
    clean = value.strip()[:80]
    return clean or "Meeting"


def _normalize_permanent_name(value: Any) -> tuple[str, str]:
    """Returns (display_name, lookup_key) or raises ApiError."""
    if not isinstance(value, str) or not PERMANENT_NAME_RE.match(value.strip()):
        raise ApiError(
            400,
            "INVALID_REQUEST",
            "Permanent room names must be 2-32 characters: letters, digits, hyphen, underscore.",
        )
    name = value.strip()
    return name, name.lower()


def _validate_password_value(value: Any) -> str:
    if not isinstance(value, str) or len(value) < PASSWORD_MIN_LENGTH or len(value) > PASSWORD_MAX_LENGTH:
        raise ApiError(
            400,
            "INVALID_REQUEST",
            f"Room passwords must be {PASSWORD_MIN_LENGTH}-{PASSWORD_MAX_LENGTH} characters.",
        )
    return value


def _bool_field(body: Mapping[str, Any], name: str, default: bool) -> bool:
    if name not in body or body.get(name) is None:
        return default
    value = body.get(name)
    if not isinstance(value, bool):
        raise ApiError(400, "INVALID_REQUEST", f"{name} must be true or false.")
    return value


def _timeout_field(body: Mapping[str, Any], default: int) -> int:
    if "disconnectTimeoutSeconds" not in body or body.get("disconnectTimeoutSeconds") is None:
        return default
    value = body.get("disconnectTimeoutSeconds")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ApiError(400, "INVALID_REQUEST", "disconnectTimeoutSeconds must be a number.")
    seconds = int(value)
    if seconds < MIN_DISCONNECT_TIMEOUT or seconds > MAX_DISCONNECT_TIMEOUT:
        raise ApiError(
            400,
            "INVALID_REQUEST",
            f"disconnectTimeoutSeconds must be between {MIN_DISCONNECT_TIMEOUT} and {MAX_DISCONNECT_TIMEOUT}.",
        )
    return seconds


class RoomApi:
    """Authenticated HTTP API for Android streamers and the web client.

    Room documents and signaling keep the existing Firestore paths and field
    names. The Worker is the server authority for room creation, access
    checks, passwords, permanent rooms, host controls, and disconnect timeouts.
    """

    def __init__(
        self,
        project_id: Optional[str],
        store: Any,
        now: Optional[Callable[[], float]] = None,
        worker_url: str = "",
        api_rate_max: int = 60,
        password_rate_max: int = 8,
        rate_window: int = 60,
    ) -> None:
        self.project_id = project_id or ""
        self.store = store
        self.now = now or time.time
        self.worker_url = worker_url.rstrip("/")
        self.api_rate_max = api_rate_max
        self.password_rate_max = password_rate_max
        self.rate_window = rate_window
        self._buckets: dict[str, tuple[float, int]] = {}

    # -- rate limiting -----------------------------------------------------

    def _allow(self, key: str, limit: int) -> bool:
        now = self.now()
        window_start, count = self._buckets.get(key, (now, 0))
        if now - window_start >= self.rate_window:
            window_start, count = now, 0
        if count >= limit:
            self._buckets[key] = (window_start, count)
            return False
        self._buckets[key] = (window_start, count + 1)
        if len(self._buckets) > 5000:
            self._buckets = {
                bucket_key: bucket
                for bucket_key, bucket in self._buckets.items()
                if now - bucket[0] < self.rate_window
            }
        return True

    # -- room helpers ------------------------------------------------------

    @staticmethod
    def _room_path(room_id: str) -> str:
        return f"rooms/{room_id}"

    @staticmethod
    def _participant_path(room_id: str, uid: str) -> str:
        return f"rooms/{room_id}/participants/{uid}"

    @staticmethod
    def _signals_path(room_id: str) -> str:
        return f"rooms/{room_id}/signals"

    def _effective_room_status(self, room: Mapping[str, Any]) -> str:
        status = room.get("status") or "active"
        if status in ("ended", "cancelled"):
            return status
        return "active"

    def _room_summary(self, room_id: str, room: Mapping[str, Any]) -> dict[str, Any]:
        summary: dict[str, Any] = {
            "roomId": room_id,
            "displayName": room.get("title") if isinstance(room.get("title"), str) else "Meeting",
            "type": room.get("type") if room.get("type") in ("temporary", "permanent") else "temporary",
            "requiresPassword": bool(room.get("requiresPassword")),
            "requiresApproval": bool(room.get("requiresApproval")),
            "status": self._effective_room_status(room),
            "locked": bool(room.get("locked")),
            "discoverable": bool(room.get("discoverable", True)),
            "disconnectTimeoutSeconds": int(
                room.get("disconnectTimeoutSeconds") or DEFAULT_DISCONNECT_TIMEOUT
            ),
        }
        if summary["type"] == "permanent" and isinstance(room.get("permanentName"), str):
            summary["permanentName"] = room["permanentName"]
        return summary

    async def _get_room(self, room_id: str) -> tuple[dict[str, Any], Snapshot]:
        snapshot = await self.store.get(self._room_path(room_id))
        if snapshot.data is None:
            raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
        return snapshot.data, snapshot

    async def _lookup_permanent(self, name_or_key: str, is_key: bool = False) -> dict[str, Any]:
        if is_key:
            key = name_or_key
        else:
            name, key = _normalize_permanent_name(name_or_key)
        snapshot = await self.store.get(f"permanentNames/{key}")
        if snapshot.data is None:
            raise ApiError(404, "ROOM_NOT_FOUND", "No permanent room has that name.")
        return snapshot.data

    async def _resolve_room_reference(
        self, body_or_query: Mapping[str, Any], allow_room_id: bool = True, allow_name: bool = True
    ) -> tuple[str, dict[str, Any], Snapshot]:
        """Resolves roomId or permanentName (case-insensitive) to a room."""
        room_id = body_or_query.get("roomId")
        if allow_room_id and isinstance(room_id, str) and room_id.strip():
            room_id = room_id.strip()
            if not ROOM_ID_RE.match(room_id):
                raise ApiError(400, "INVALID_REQUEST", "The room ID is not valid.")
            room, snapshot = await self._get_room(room_id)
            return room_id, room, snapshot
        name = body_or_query.get("permanentName")
        if not name:
            name = body_or_query.get("name")
        if allow_name and name is not None:
            registry = await self._lookup_permanent(name if isinstance(name, str) else "")
            resolved_id = registry.get("roomId")
            if not isinstance(resolved_id, str) or not ROOM_ID_RE.match(resolved_id):
                raise ApiError(404, "ROOM_NOT_FOUND", "The permanent room has no current room ID.")
            room, snapshot = await self._get_room(resolved_id)
            return resolved_id, room, snapshot
        raise ApiError(400, "INVALID_REQUEST", "Provide roomId or permanentName.")

    def _signaling_block(self, room_id: str, uid: str) -> dict[str, Any]:
        block: dict[str, Any] = {
            "protocol": "firestore",
            "projectId": self.project_id,
            "roomPath": self._room_path(room_id),
            "participantPath": self._participant_path(room_id, uid),
            "participantsPath": f"rooms/{room_id}/participants",
            "signalsPath": f"rooms/{room_id}/signals",
            "messagesPath": f"rooms/{room_id}/messages",
        }
        if self.worker_url:
            block["iceServersEndpoint"] = self.worker_url + "/turn-credentials"
            block["apiBaseUrl"] = self.worker_url + "/api/v1"
        return block

    def _joined_response(
        self, room_id: str, room: Mapping[str, Any], uid: str, role: str
    ) -> dict[str, Any]:
        return {
            "success": True,
            "roomId": room_id,
            "participantId": uid,
            "role": role,
            "status": "joined",
            "room": self._room_summary(room_id, room),
            "signaling": self._signaling_block(room_id, uid),
        }

    def _waiting_response(self, room_id: str, room: Mapping[str, Any], uid: str, role: str) -> dict[str, Any]:
        return {
            "success": True,
            "roomId": room_id,
            "participantId": uid,
            "role": role,
            "status": "waiting",
            "room": self._room_summary(room_id, room),
            "approval": {"required": True, "status": "waiting"},
        }


    # -- discovery and resolution -----------------------------------------

    async def list_active(self, uid: str) -> dict[str, Any]:
        """Lists started rooms (temporary and permanent) with a live participant.

        A room is listed only when it has an active participant whose last
        heartbeat is within the room disconnect timeout. Stale, unstarted,
        empty, ended and cancelled rooms are hidden. Permanent rooms that are
        live appear here; all owned permanent rooms (even unstarted ones) also
        appear in `/rooms/permanent`.
        """
        rooms = await self.store.query("rooms", filters=[("status", "EQUAL", "active")])
        result: list[dict[str, Any]] = []
        for room_id, room in rooms:
            if self._effective_room_status(room) != "active":
                continue
            discoverable = bool(room.get("discoverable", True))
            member_ids = room.get("memberIds") if isinstance(room.get("memberIds"), list) else []
            is_member = uid in member_ids or room.get("createdBy") == uid
            if not discoverable and not is_member:
                continue
            timeout = room.get("disconnectTimeoutSeconds") or DEFAULT_DISCONNECT_TIMEOUT
            if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout < 1:
                timeout = DEFAULT_DISCONNECT_TIMEOUT
            participants = await self._active_participants(room_id, float(timeout))
            if not participants:
                continue
            summary = self._room_summary(room_id, room)
            summary["participantCount"] = len(participants)
            host_name = None
            creator = room.get("createdBy")
            for _, participant in participants:
                if participant.get("uid") == creator:
                    candidate = participant.get("displayName")
                    if isinstance(candidate, str) and candidate.strip():
                        host_name = candidate.strip()
                    break
            if host_name is None:
                for _, participant in participants:
                    candidate = participant.get("displayName")
                    if isinstance(candidate, str) and candidate.strip():
                        host_name = candidate.strip()
                        break
            if host_name is not None:
                summary["host"] = host_name
            result.append(summary)
        result.sort(key=lambda item: item["roomId"])
        return {"success": True, "rooms": result}

    async def _active_participants(
        self, room_id: str, timeout: float
    ) -> list[tuple[str, dict[str, Any]]]:
        """Active participants whose last heartbeat is within the timeout."""
        try:
            participants = await self.store.query(
                f"rooms/{room_id}/participants",
                filters=[("status", "EQUAL", "active")],
                limit=MAX_ROOM_MEMBERS,
            )
        except StoreError:
            return []
        now = self.now()
        alive: list[tuple[str, dict[str, Any]]] = []
        for doc_id, participant in participants:
            last_seen = participant.get("lastSeenAt")
            if not isinstance(last_seen, (int, float)) or isinstance(last_seen, bool):
                continue
            if now - last_seen <= timeout:
                alive.append((doc_id, participant))
        return alive

    async def _room_has_active_participant(self, room_id: str, timeout: float) -> bool:
        """True when at least one active participant sent a heartbeat within the timeout."""
        return bool(await self._active_participants(room_id, timeout))

    async def list_permanent(self, uid: str) -> dict[str, Any]:
        """Lists permanent rooms created by the signed-in user."""
        entries = await self.store.query(
            "permanentNames", filters=[("ownerUid", "EQUAL", uid)]
        )
        result: list[dict[str, Any]] = []
        for key, registry in entries:
            if registry.get("ownerUid") != uid:
                continue
            room_id = registry.get("roomId")
            room: dict[str, Any] = {}
            if isinstance(room_id, str) and ROOM_ID_RE.match(room_id):
                snapshot = await self.store.get(self._room_path(room_id))
                room = snapshot.data or {}
            name = registry.get("name") if isinstance(registry.get("name"), str) else key
            result.append(
                {
                    "permanentName": name,
                    "roomId": room_id if isinstance(room_id, str) else "",
                    "status": self._effective_room_status(room) if room else "missing",
                    "requiresPassword": bool(room.get("requiresPassword")),
                    "locked": bool(room.get("locked")),
                    "discoverable": bool(room.get("discoverable", True)),
                    "createdAt": _api_time(registry.get("createdAt")),
                }
            )
        result.sort(key=lambda item: item["permanentName"].lower())
        return {"success": True, "permanentRooms": result}

    async def delete_permanent(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        """Deletes a permanent room. Only its creator can do this."""
        self._require_web_client(body)
        raw_name = body.get("permanentName") if body.get("permanentName") is not None else body.get("name")
        permanent_name, permanent_key = _normalize_permanent_name(raw_name)
        registry_snapshot = await self.store.get(f"permanentNames/{permanent_key}")
        if registry_snapshot.data is None:
            raise ApiError(404, "ROOM_NOT_FOUND", "No permanent room has that name.")
        registry = registry_snapshot.data
        if registry.get("ownerUid") != uid:
            raise ApiError(403, "FORBIDDEN", "Only the creator can delete this permanent room.")
        now = self.now()
        writes: list[Write] = [
            Write("delete", f"permanentNames/{permanent_key}", update_time=registry_snapshot.update_time)
        ]
        room_id = registry.get("roomId")
        if isinstance(room_id, str) and ROOM_ID_RE.match(room_id):
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is not None:
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"status": "ended", "updatedAt": now, "memberIds": []},
                        mask=["status", "updatedAt", "memberIds"],
                        update_time=room_snapshot.update_time,
                    )
                )
            writes.append(Write("delete", f"roomSecrets/{room_id}"))
        try:
            await self.store.commit(writes)
        except StoreError as exc:
            if exc.code in ("FAILED_PRECONDITION", "ABORTED"):
                raise ApiError(409, "CONFLICT", "The permanent room changed at the same time. Try again.") from None
            raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not delete the permanent room. Try again.") from None
        if isinstance(room_id, str) and ROOM_ID_RE.match(room_id):
            await self._purge_room_subcollections(room_id)
        return {
            "success": True,
            "permanentName": registry.get("name") if isinstance(registry.get("name"), str) else permanent_name,
            "deleted": True,
        }

    async def resolve(self, uid: str, query: Mapping[str, list[str]]) -> dict[str, Any]:
        def first(name: str) -> Optional[str]:
            values = query.get(name)
            if isinstance(values, list) and values and isinstance(values[0], str):
                return values[0].strip() or None
            if isinstance(values, str):
                return values.strip() or None
            return None

        name = first("name") or first("permanentName")
        room_id_param = first("roomId") or first("room")
        if name:
            room_id, room, _ = await self._resolve_room_reference({"permanentName": name})
            self._raise_if_room_closed(room)
            return {
                "success": True,
                "resolvedBy": "permanentName",
                "roomId": room_id,
                "room": self._room_summary(room_id, room),
            }
        if room_id_param:
            if not ROOM_ID_RE.match(room_id_param):
                raise ApiError(400, "INVALID_REQUEST", "The room ID is not valid.")
            room, _ = await self._get_room(room_id_param)
            member_ids = room.get("memberIds") if isinstance(room.get("memberIds"), list) else []
            allowed = (
                bool(room.get("discoverable", True))
                or room.get("createdBy") == uid
                or uid in member_ids
            )
            if not allowed:
                raise ApiError(403, "FORBIDDEN", "You are not allowed to see this room.")
            self._raise_if_room_closed(room)
            return {
                "success": True,
                "resolvedBy": "roomId",
                "roomId": room_id_param,
                "room": self._room_summary(room_id_param, room),
            }
        raise ApiError(400, "INVALID_REQUEST", "Provide roomId or name.")

    # -- access helpers ----------------------------------------------------

    def _raise_if_room_closed(self, room: Mapping[str, Any]) -> None:
        status = self._effective_room_status(room)
        if status == "ended":
            raise ApiError(410, "ROOM_ENDED", "This room has ended.")
        if status == "cancelled":
            raise ApiError(410, "ROOM_CANCELLED", "This room was cancelled.")

    def _check_room_open_for_join(self, room: Mapping[str, Any]) -> None:
        status = self._effective_room_status(room)
        if status == "ended":
            raise ApiError(410, "ROOM_ENDED", "This room has ended.")
        if status == "cancelled":
            raise ApiError(410, "ROOM_CANCELLED", "This room was cancelled.")

    def _client_type(self, body: Mapping[str, Any]) -> str:
        value = body.get("clientType", "web")
        if value is None:
            value = "web"
        if value not in ("web", "android"):
            raise ApiError(400, "INVALID_REQUEST", "clientType must be web or android.")
        return str(value)

    def _require_web_client(self, body: Mapping[str, Any]) -> None:
        if body.get("clientType") == "android":
            raise ApiError(
                403,
                "FORBIDDEN",
                "Android streaming clients cannot create rooms, reserve names, or change host settings.",
            )

    def _check_streamer_identity(self, uid: str, body: Mapping[str, Any], client_type: str) -> None:
        host_uid = body.get("hostUid")
        if client_type == "android":
            if not isinstance(host_uid, str) or not host_uid or host_uid != uid:
                raise ApiError(
                    403,
                    "INVALID_STREAMER_IDENTITY",
                    "hostUid must match the signed-in Firebase user ID.",
                )
        elif host_uid is not None and host_uid != uid:
            raise ApiError(
                403,
                "INVALID_STREAMER_IDENTITY",
                "hostUid must match the signed-in Firebase user ID.",
            )

    async def _verify_room_password(self, room_id: str, password: Any, uid: str) -> bool:
        snapshot = await self.store.get(f"roomSecrets/{room_id}")
        secret = snapshot.data
        if secret is None:
            return False
        if not isinstance(password, str) or not password:
            return False
        salt = secret.get("salt")
        expected = secret.get("hash")
        iterations = secret.get("iterations")
        if not isinstance(salt, str) or not isinstance(expected, str):
            return False
        if isinstance(iterations, bool) or not isinstance(iterations, int) or iterations < 1000:
            iterations = PBKDF2_ITERATIONS
        if not self._allow(f"pwd:{uid}", self.password_rate_max):
            raise ApiError(429, "RATE_LIMITED", "Too many password attempts. Wait a minute and try again.")
        try:
            actual = await _hash_password(password, salt, iterations)
        except (ValueError, TypeError):
            return False
        return hmac.compare_digest(actual, expected)


    # -- join, rejoin, leave -----------------------------------------------

    async def _resolve_join_target(
        self, body: Mapping[str, Any]
    ) -> tuple[str, dict[str, Any], Optional[dict[str, Any]]]:
        room_id, room, _ = await self._resolve_room_reference(body)
        return room_id, room, None

    async def join(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        client_type = self._client_type(body)
        self._check_streamer_identity(uid, body, client_type)
        room_id, room, _schedule = await self._resolve_join_target(body)
        self._check_room_open_for_join(room)
        is_host = room.get("createdBy") == uid
        role = "streamer" if client_type == "android" else ("host" if is_host else "viewer")
        participant_snapshot = await self.store.get(self._participant_path(room_id, uid))
        existing = participant_snapshot.data
        if existing is not None and existing.get("status") == "removed":
            raise ApiError(403, "SESSION_REVOKED", "The host removed this participant from the room.")
        display_name = _normalize_display_name(
            body.get("displayName") if body.get("displayName") is not None else (existing or {}).get("displayName")
        )
        if client_type == "web" and is_host and body.get("displayName") is None and existing is None:
            display_name = "Host"
        existing_status = (existing or {}).get("status") or "active"
        has_session = existing is not None and existing_status in ("active", "disconnected", "waiting")
        if room.get("locked") and not has_session:
            raise ApiError(403, "ROOM_LOCKED", "This room is locked. The host must unlock it before you can join.")
        needs_password = bool(room.get("requiresPassword")) and not has_session
        if needs_password:
            password = body.get("password")
            if not isinstance(password, str) or not password:
                raise ApiError(403, "INVALID_ROOM_PASSWORD", "This room requires a password.")
            if not await self._verify_room_password(room_id, password, uid):
                raise ApiError(403, "INVALID_ROOM_PASSWORD", "The supplied room password is incorrect.")

        if existing is not None:
            status = existing_status
            existing_role = existing.get("role") if isinstance(existing.get("role"), str) else role
            if status == "waiting":
                if room.get("requiresApproval"):
                    return self._waiting_response(room_id, room, uid, existing_role)
                return await self._resume(room_id, uid, existing_role, display_name)
            return await self._resume(room_id, uid, existing_role, display_name)

        if room.get("requiresApproval"):
            now = self.now()
            participant: dict[str, Any] = {
                "uid": uid,
                "displayName": display_name,
                "role": role,
                "clientType": client_type,
                "status": "waiting",
                "joinedAt": now,
                "updatedAt": now,
                "lastSeenAt": now,
                "cameraOn": False,
                "micOn": False,
                "screenSharing": False,
            }
            if client_type == "android":
                participant["hostUid"] = uid
            try:
                await self.store.commit([Write("create", self._participant_path(room_id, uid), participant)])
            except StoreError as exc:
                if exc.code != "ALREADY_EXISTS":
                    raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not save the join request. Try again.") from None
            return self._waiting_response(room_id, room, uid, role)

        return await self._add_new_member(room_id, uid, role, display_name, client_type)

    async def _add_new_member(
        self, room_id: str, uid: str, role: str, display_name: str, client_type: str
    ) -> dict[str, Any]:
        now = self.now()
        for attempt in range(3):
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is None:
                raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
            room = room_snapshot.data
            self._check_room_open_for_join(room)
            member_ids = room.get("memberIds") if isinstance(room.get("memberIds"), list) else []
            if uid in member_ids:
                new_members = list(member_ids)
            elif len(member_ids) >= MAX_ROOM_MEMBERS:
                raise ApiError(409, "ROOM_FULL", f"The room is full ({MAX_ROOM_MEMBERS} participants maximum).")
            else:
                new_members = [*member_ids, uid]
            participant: dict[str, Any] = {
                "uid": uid,
                "displayName": display_name,
                "role": role,
                "clientType": client_type,
                "status": "active",
                "joinedAt": now,
                "updatedAt": now,
                "lastSeenAt": now,
                "cameraOn": False,
                "micOn": False,
                "screenSharing": False,
            }
            if client_type == "android":
                participant["hostUid"] = uid
            writes = [
                Write(
                    "update",
                    self._room_path(room_id),
                    {"memberIds": new_members, "updatedAt": now},
                    mask=["memberIds", "updatedAt"],
                    update_time=room_snapshot.update_time,
                ),
                Write("create", self._participant_path(room_id, uid), participant),
            ]
            try:
                await self.store.commit(writes)
                return self._joined_response(room_id, {**room, "memberIds": new_members}, uid, role)
            except StoreError as exc:
                if exc.code in ("ALREADY_EXISTS", "FAILED_PRECONDITION", "ABORTED") and attempt < 2:
                    continue
                if exc.code == "ALREADY_EXISTS":
                    return await self._resume(room_id, uid, role, display_name)
                raise ApiError(409, "CONFLICT", "The room changed while joining. Try again.") from None
        raise ApiError(409, "CONFLICT", "The room changed while joining. Try again.")

    async def _resume(self, room_id: str, uid: str, role: str, display_name: str) -> dict[str, Any]:
        now = self.now()
        for attempt in range(3):
            participant_snapshot = await self.store.get(self._participant_path(room_id, uid))
            if participant_snapshot.data is None:
                raise ApiError(403, "SESSION_EXPIRED", "No existing session was found. Join the room first.")
            participant = participant_snapshot.data
            if participant.get("status") == "removed":
                raise ApiError(403, "SESSION_REVOKED", "The host removed this participant from the room.")
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is None:
                raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
            room = room_snapshot.data
            self._check_room_open_for_join(room)
            member_ids = room.get("memberIds") if isinstance(room.get("memberIds"), list) else []
            need_membership = uid not in member_ids
            if need_membership and len(member_ids) >= MAX_ROOM_MEMBERS:
                raise ApiError(409, "ROOM_FULL", f"The room is full ({MAX_ROOM_MEMBERS} participants maximum).")
            writes: list[Write] = []
            updated_room = room
            if need_membership:
                new_members = [*member_ids, uid]
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"memberIds": new_members, "updatedAt": now},
                        mask=["memberIds", "updatedAt"],
                        update_time=room_snapshot.update_time,
                    )
                )
                updated_room = {**room, "memberIds": new_members}
            patch = {
                "status": "active",
                "displayName": display_name,
                "lastSeenAt": now,
                "updatedAt": now,
                "disconnectedAt": None,
            }
            if participant.get("status") == "waiting":
                patch["approvedAt"] = now
            writes.append(
                Write(
                    "update",
                    self._participant_path(room_id, uid),
                    patch,
                    mask=list(patch.keys()),
                    update_time=participant_snapshot.update_time,
                )
            )
            try:
                await self.store.commit(writes)
                return self._joined_response(room_id, updated_room, uid, role)
            except StoreError as exc:
                if exc.code in ("FAILED_PRECONDITION", "ABORTED") and attempt < 2:
                    continue
                raise ApiError(409, "CONFLICT", "The session changed while reconnecting. Try again.") from None
        raise ApiError(409, "CONFLICT", "The session changed while reconnecting. Try again.")

    async def rejoin(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        client_type = self._client_type(body)
        self._check_streamer_identity(uid, body, client_type)
        room_id, room, _schedule = await self._resolve_room_reference(body)
        self._check_room_open_for_join(room)
        participant_snapshot = await self.store.get(self._participant_path(room_id, uid))
        if participant_snapshot.data is None:
            raise ApiError(403, "SESSION_EXPIRED", "No existing session was found. Join the room first.")
        participant = participant_snapshot.data
        status = participant.get("status") or "active"
        if status == "removed":
            raise ApiError(403, "SESSION_REVOKED", "The host removed this participant from the room.")
        role = participant.get("role") if isinstance(participant.get("role"), str) else (
            "streamer" if client_type == "android" else ("host" if room.get("createdBy") == uid else "viewer")
        )
        display_name = _normalize_display_name(participant.get("displayName"))
        if status == "waiting" and room.get("requiresApproval"):
            return self._waiting_response(room_id, room, uid, role)
        return await self._resume(room_id, uid, role, display_name)

    async def leave(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        try:
            room_id, room, room_snapshot = await self._resolve_room_reference(body)
        except ApiError as exc:
            if exc.code == "ROOM_NOT_FOUND":
                return {"success": True, "roomId": body.get("roomId"), "left": True}
            raise
        participant_path = self._participant_path(room_id, uid)
        participant_snapshot = await self.store.get(participant_path)
        if participant_snapshot.data is None:
            return {"success": True, "roomId": room_id, "left": True}
        if participant_snapshot.data.get("status") == "removed":
            # Keep the removal record so a removed participant cannot rejoin.
            return {"success": True, "roomId": room_id, "left": True}
        now = self.now()
        for attempt in range(3):
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is None:
                await self.store.commit([Write("delete", participant_path)])
                return {"success": True, "roomId": room_id, "left": True}
            member_ids = room_snapshot.data.get("memberIds")
            member_ids = member_ids if isinstance(member_ids, list) else []
            writes = [Write("delete", participant_path)]
            if uid in member_ids:
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"memberIds": [member for member in member_ids if member != uid], "updatedAt": now},
                        mask=["memberIds", "updatedAt"],
                        update_time=room_snapshot.update_time,
                    )
                )
            try:
                await self.store.commit(writes)
                break
            except StoreError as exc:
                if exc.code in ("FAILED_PRECONDITION", "ABORTED") and attempt < 2:
                    continue
                if exc.code == "NOT_FOUND":
                    break
                raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not leave the room. Try again.") from None
        await self._delete_signals_for(room_id, uid)
        return {"success": True, "roomId": room_id, "left": True}

    async def _delete_signals_for(self, room_id: str, uid: str) -> None:
        try:
            signals = await self.store.list(self._signals_path(room_id))
        except StoreError:
            return
        writes = [
            Write("delete", f"rooms/{room_id}/signals/{signal_id}")
            for signal_id, signal in signals
            if signal.get("from") == uid or signal.get("to") == uid
        ]
        if not writes:
            return
        try:
            for index in range(0, len(writes), 400):
                await self.store.commit(writes[index : index + 400])
        except StoreError:
            pass

    async def _delete_collection(self, collection_path: str) -> None:
        """Best-effort delete of every document in one subcollection."""
        try:
            docs = await self.store.list(collection_path)
        except StoreError:
            return
        writes = [Write("delete", f"{collection_path}/{doc_id}") for doc_id, _data in docs]
        if not writes:
            return
        try:
            for index in range(0, len(writes), 400):
                await self.store.commit(writes[index : index + 400])
        except StoreError:
            pass

    async def _purge_room_subcollections(self, room_id: str) -> None:
        """Removes signals, chat messages, and participant docs of a closed room."""
        for name in ("signals", "messages", "participants"):
            await self._delete_collection(f"rooms/{room_id}/{name}")


    # -- host controls -----------------------------------------------------

    async def _require_host(self, uid: str, body: Mapping[str, Any]) -> tuple[str, dict[str, Any], Snapshot]:
        room_id = body.get("roomId")
        if not isinstance(room_id, str) or not ROOM_ID_RE.match(room_id.strip()):
            raise ApiError(400, "INVALID_REQUEST", "A valid roomId is required.")
        room_id = room_id.strip()
        snapshot = await self.store.get(self._room_path(room_id))
        if snapshot.data is None:
            raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
        if snapshot.data.get("createdBy") != uid:
            raise ApiError(403, "FORBIDDEN", "Only the room host can do this.")
        return room_id, snapshot.data, snapshot

    async def update_settings(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        room_id, room, room_snapshot = await self._require_host(uid, body)
        now = self.now()
        patch: dict[str, Any] = {"updatedAt": now}
        if "locked" in body:
            patch["locked"] = _bool_field(body, "locked", bool(room.get("locked")))
        if "discoverable" in body:
            patch["discoverable"] = _bool_field(body, "discoverable", bool(room.get("discoverable", True)))
        if "requiresApproval" in body:
            patch["requiresApproval"] = _bool_field(
                body, "requiresApproval", bool(room.get("requiresApproval"))
            )
        if "disconnectTimeoutSeconds" in body:
            patch["disconnectTimeoutSeconds"] = _timeout_field(
                body, int(room.get("disconnectTimeoutSeconds") or DEFAULT_DISCONNECT_TIMEOUT)
            )
        writes: list[Write] = []
        if len(patch) > 1:
            writes.append(
                Write(
                    "update",
                    self._room_path(room_id),
                    patch,
                    mask=list(patch.keys()),
                    update_time=room_snapshot.update_time,
                )
            )
        if "password" in body:
            password = body.get("password")
            if password is None or password == "":
                patch["requiresPassword"] = False
                writes.append(Write("delete", f"roomSecrets/{room_id}"))
            else:
                validated = _validate_password_value(password)
                patch["requiresPassword"] = True
                salt = secrets.token_hex(16)
                writes.append(
                    Write(
                        "update",
                        f"roomSecrets/{room_id}",
                        {
                            "salt": salt,
                            "hash": await _hash_password(validated, salt),
                            "iterations": PBKDF2_ITERATIONS,
                            "createdAt": now,
                        },
                    )
                )
            if not any(write.path == self._room_path(room_id) for write in writes):
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"requiresPassword": patch["requiresPassword"], "updatedAt": now},
                        mask=["requiresPassword", "updatedAt"],
                        update_time=room_snapshot.update_time,
                    )
                )
            else:
                writes[0] = Write(
                    "update",
                    self._room_path(room_id),
                    {**patch, "updatedAt": now},
                    mask=list(patch.keys()),
                    update_time=room_snapshot.update_time,
                )
        try:
            await self.store.commit(writes)
        except StoreError as exc:
            if exc.code in ("FAILED_PRECONDITION", "ABORTED"):
                raise ApiError(409, "CONFLICT", "The room settings changed at the same time. Try again.") from None
            raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not update the room settings. Try again.") from None
        return {
            "success": True,
            "roomId": room_id,
            "room": self._room_summary(room_id, {**room, **patch}),
        }

    async def end_room(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        room_id, room, room_snapshot = await self._require_host(uid, body)
        if room.get("type") == "permanent":
            permanent_key = room.get("permanentNameKey")
            registry = (
                (await self.store.get(f"permanentNames/{permanent_key}")).data
                if isinstance(permanent_key, str) and permanent_key
                else None
            )
            if registry is None or registry.get("ownerUid") != uid:
                raise ApiError(403, "FORBIDDEN", "Only the creator can end this permanent room.")
        now = self.now()
        writes = [
            Write(
                "update",
                self._room_path(room_id),
                {"status": "ended", "updatedAt": now, "memberIds": []},
                mask=["status", "updatedAt", "memberIds"],
                update_time=room_snapshot.update_time,
            )
        ]
        if room.get("type") != "permanent":
            # Permanent room passwords are kept in roomSecrets for reopen.
            writes.append(Write("delete", f"roomSecrets/{room_id}"))
        try:
            await self.store.commit(writes)
        except StoreError:
            raise ApiError(409, "CONFLICT", "The room changed at the same time. Try again.") from None
        await self._purge_room_subcollections(room_id)
        return {"success": True, "roomId": room_id, "status": "ended"}

    @staticmethod
    def _target_uid(body: Mapping[str, Any]) -> str:
        for key in ("uid", "participantId", "hostUid"):
            value = body.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        raise ApiError(400, "INVALID_REQUEST", "Provide the participant uid.")

    async def approve_participant(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        room_id, _room, _snapshot = await self._require_host(uid, body)
        target = self._target_uid(body)
        now = self.now()
        for attempt in range(3):
            participant_snapshot = await self.store.get(self._participant_path(room_id, target))
            if participant_snapshot.data is None:
                raise ApiError(404, "PARTICIPANT_NOT_FOUND", "The participant does not exist.")
            participant = participant_snapshot.data
            if (participant.get("status") or "active") != "waiting":
                raise ApiError(400, "INVALID_REQUEST", "This participant is not waiting for approval.")
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is None:
                raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
            member_ids = room_snapshot.data.get("memberIds") if isinstance(room_snapshot.data.get("memberIds"), list) else []
            writes: list[Write] = []
            if target not in member_ids:
                if len(member_ids) >= MAX_ROOM_MEMBERS:
                    raise ApiError(409, "ROOM_FULL", f"The room is full ({MAX_ROOM_MEMBERS} participants maximum).")
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"memberIds": [*member_ids, target], "updatedAt": now},
                        mask=["memberIds", "updatedAt"],
                        update_time=room_snapshot.update_time,
                    )
                )
            patch = {"status": "active", "approvedAt": now, "updatedAt": now, "lastSeenAt": now}
            writes.append(
                Write(
                    "update",
                    self._participant_path(room_id, target),
                    patch,
                    mask=list(patch.keys()),
                    update_time=participant_snapshot.update_time,
                )
            )
            try:
                await self.store.commit(writes)
                return {"success": True, "roomId": room_id, "uid": target, "status": "approved"}
            except StoreError as exc:
                if exc.code in ("FAILED_PRECONDITION", "ABORTED") and attempt < 2:
                    continue
                raise ApiError(409, "CONFLICT", "The participant changed at the same time. Try again.") from None
        raise ApiError(409, "CONFLICT", "The participant changed at the same time. Try again.")

    async def reject_participant(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        room_id, _room, _snapshot = await self._require_host(uid, body)
        target = self._target_uid(body)
        participant_snapshot = await self.store.get(self._participant_path(room_id, target))
        if participant_snapshot.data is None:
            raise ApiError(404, "PARTICIPANT_NOT_FOUND", "The participant does not exist.")
        if (participant_snapshot.data.get("status") or "active") != "waiting":
            raise ApiError(400, "INVALID_REQUEST", "This participant is not waiting for approval.")
        try:
            await self.store.commit(
                [
                    Write(
                        "update",
                        self._participant_path(room_id, target),
                        {"status": "removed", "updatedAt": self.now()},
                        mask=["status", "updatedAt"],
                        update_time=participant_snapshot.update_time,
                    )
                ]
            )
        except StoreError:
            raise ApiError(409, "CONFLICT", "The participant changed at the same time. Try again.") from None
        return {"success": True, "roomId": room_id, "uid": target, "status": "rejected"}

    async def remove_participant(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        room_id, _room, _snapshot = await self._require_host(uid, body)
        target = self._target_uid(body)
        if target == uid:
            raise ApiError(400, "INVALID_REQUEST", "The host cannot remove themselves. End the room instead.")
        now = self.now()
        for attempt in range(3):
            participant_snapshot = await self.store.get(self._participant_path(room_id, target))
            if participant_snapshot.data is None:
                raise ApiError(404, "PARTICIPANT_NOT_FOUND", "The participant does not exist.")
            if participant_snapshot.data.get("status") == "removed":
                return {"success": True, "roomId": room_id, "uid": target, "status": "removed"}
            room_snapshot = await self.store.get(self._room_path(room_id))
            if room_snapshot.data is None:
                raise ApiError(404, "ROOM_NOT_FOUND", "The room does not exist.")
            member_ids = room_snapshot.data.get("memberIds") if isinstance(room_snapshot.data.get("memberIds"), list) else []
            writes = [
                Write(
                    "update",
                    self._participant_path(room_id, target),
                    {"status": "removed", "updatedAt": now},
                    mask=["status", "updatedAt"],
                    update_time=participant_snapshot.update_time,
                )
            ]
            if target in member_ids:
                writes.append(
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"memberIds": [member for member in member_ids if member != target], "updatedAt": now},
                        mask=["memberIds", "updatedAt"],
                        update_time=room_snapshot.update_time,
                    )
                )
            try:
                await self.store.commit(writes)
                await self._delete_signals_for(room_id, target)
                return {"success": True, "roomId": room_id, "uid": target, "status": "removed"}
            except StoreError as exc:
                if exc.code in ("FAILED_PRECONDITION", "ABORTED") and attempt < 2:
                    continue
                raise ApiError(409, "CONFLICT", "The participant changed at the same time. Try again.") from None
        raise ApiError(409, "CONFLICT", "The participant changed at the same time. Try again.")


    # -- room creation and permanent rooms ---------------------------------

    def _host_participant_doc(self, uid: str, display_name: str, now: float) -> dict[str, Any]:
        return {
            "uid": uid,
            "displayName": display_name,
            "role": "host",
            "clientType": "web",
            "status": "active",
            "joinedAt": now,
            "updatedAt": now,
            "lastSeenAt": now,
            "cameraOn": False,
            "micOn": False,
            "screenSharing": False,
        }

    async def _password_secret_doc(self, password: str, now: float) -> dict[str, Any]:
        salt = secrets.token_hex(16)
        return {
            "salt": salt,
            "hash": await _hash_password(password, salt),
            "iterations": PBKDF2_ITERATIONS,
            "createdAt": now,
        }

    async def create_room(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        title = _normalize_title(body.get("title"))
        room_type = body.get("type", "temporary") or "temporary"
        if room_type not in ("temporary", "permanent"):
            raise ApiError(400, "INVALID_REQUEST", "type must be temporary or permanent.")
        permanent_name: Optional[str] = None
        permanent_key: Optional[str] = None
        if room_type == "permanent":
            permanent_name, permanent_key = _normalize_permanent_name(body.get("permanentName"))
        password = body.get("password")
        new_password: Optional[str] = None
        if password is not None and password != "":
            new_password = _validate_password_value(password)
        discoverable = _bool_field(body, "discoverable", True)
        locked = _bool_field(body, "locked", False)
        requires_approval = _bool_field(body, "requiresApproval", False)
        timeout = _timeout_field(body, DEFAULT_DISCONNECT_TIMEOUT)
        display_name = _normalize_display_name(body.get("displayName") or "Host")
        now = self.now()
        for attempt in range(3):
            room_id = _generate_room_id()
            room: dict[str, Any] = {
                "title": title,
                "createdBy": uid,
                "createdAt": now,
                "updatedAt": now,
                "memberIds": [uid],
                "type": room_type,
                "status": "active",
                "discoverable": discoverable,
                "locked": locked,
                "requiresApproval": requires_approval,
                "requiresPassword": new_password is not None,
                "disconnectTimeoutSeconds": timeout,
            }
            if room_type == "permanent":
                room["permanentName"] = permanent_name
                room["permanentNameKey"] = permanent_key
            writes = [
                Write("create", self._room_path(room_id), room),
                Write("create", self._participant_path(room_id, uid), self._host_participant_doc(uid, display_name, now)),
            ]
            if new_password is not None:
                writes.append(Write("create", f"roomSecrets/{room_id}", await self._password_secret_doc(new_password, now)))
            if room_type == "permanent" and permanent_key is not None:
                writes.append(
                    Write(
                        "create",
                        f"permanentNames/{permanent_key}",
                        {
                            "name": permanent_name,
                            "nameKey": permanent_key,
                            "roomId": room_id,
                            "ownerUid": uid,
                            "createdAt": now,
                        },
                    )
                )
            try:
                await self.store.commit(writes)
                return self._joined_response(room_id, room, uid, "host")
            except StoreError as exc:
                if exc.code == "ALREADY_EXISTS":
                    if room_type == "permanent":
                        raise ApiError(409, "PERMANENT_NAME_TAKEN", "That permanent room name is already taken.") from None
                    if attempt < 2:
                        continue
                raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not create the room. Try again.") from None
        raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not create the room. Try again.")

    async def reopen_permanent(self, uid: str, body: Mapping[str, Any]) -> dict[str, Any]:
        self._require_web_client(body)
        raw_name = body.get("permanentName") if body.get("permanentName") is not None else body.get("name")
        permanent_name, permanent_key = _normalize_permanent_name(raw_name)
        registry_snapshot = await self.store.get(f"permanentNames/{permanent_key}")
        if registry_snapshot.data is None:
            raise ApiError(404, "ROOM_NOT_FOUND", "No permanent room has that name.")
        registry = registry_snapshot.data
        if registry.get("ownerUid") != uid:
            raise ApiError(403, "FORBIDDEN", "Only the owner can open a new session for this permanent room.")
        old_room_id = registry.get("roomId")
        old_room: dict[str, Any] = {}
        old_room_update_time: Optional[str] = None
        if isinstance(old_room_id, str) and ROOM_ID_RE.match(old_room_id):
            old_snapshot = await self.store.get(self._room_path(old_room_id))
            old_room = old_snapshot.data or {}
            old_room_update_time = old_snapshot.update_time
        old_secret = (await self.store.get(f"roomSecrets/{old_room_id}")).data if old_room_id else None
        now = self.now()
        display_name = _normalize_display_name(body.get("displayName") or "Host")
        for attempt in range(3):
            room_id = _generate_room_id()
            room: dict[str, Any] = {
                "title": old_room.get("title") if isinstance(old_room.get("title"), str) else permanent_name,
                "createdBy": uid,
                "createdAt": now,
                "updatedAt": now,
                "memberIds": [uid],
                "type": "permanent",
                "status": "active",
                "permanentName": registry.get("name") if isinstance(registry.get("name"), str) else permanent_name,
                "permanentNameKey": permanent_key,
                "discoverable": bool(old_room.get("discoverable", True)),
                "locked": bool(old_room.get("locked", False)),
                "requiresApproval": bool(old_room.get("requiresApproval", False)),
                "requiresPassword": bool(old_room.get("requiresPassword")) and old_secret is not None,
                "disconnectTimeoutSeconds": int(
                    old_room.get("disconnectTimeoutSeconds") or DEFAULT_DISCONNECT_TIMEOUT
                ),
            }
            writes = [
                Write("create", self._room_path(room_id), room),
                Write("create", self._participant_path(room_id, uid), self._host_participant_doc(uid, display_name, now)),
                Write(
                    "update",
                    f"permanentNames/{permanent_key}",
                    {"roomId": room_id, "updatedAt": now},
                    mask=["roomId", "updatedAt"],
                    update_time=registry_snapshot.update_time,
                ),
            ]
            if old_secret is not None and room["requiresPassword"]:
                writes.append(
                    Write(
                        "create",
                        f"roomSecrets/{room_id}",
                        {
                            "salt": old_secret.get("salt"),
                            "hash": old_secret.get("hash"),
                            "iterations": old_secret.get("iterations", PBKDF2_ITERATIONS),
                            "createdAt": now,
                        },
                    )
                )
            old_room_closed = isinstance(old_room_id, str) and ROOM_ID_RE.match(old_room_id) and bool(old_room)
            if old_room_closed:
                old_write = Write(
                    "update",
                    self._room_path(old_room_id),
                    {"status": "ended", "updatedAt": now, "memberIds": []},
                    mask=["status", "updatedAt", "memberIds"],
                )
                if old_room_update_time:
                    old_write = Write(
                        "update",
                        self._room_path(old_room_id),
                        {"status": "ended", "updatedAt": now, "memberIds": []},
                        mask=["status", "updatedAt", "memberIds"],
                        update_time=old_room_update_time,
                    )
                else:
                    old_write.exists = True
                writes.append(old_write)
                if old_secret is not None:
                    writes.append(Write("delete", f"roomSecrets/{old_room_id}"))
            try:
                await self.store.commit(writes)
                if isinstance(old_room_id, str) and ROOM_ID_RE.match(old_room_id) and old_room:
                    await self._purge_room_subcollections(old_room_id)
                return self._joined_response(room_id, room, uid, "host")
            except StoreError as exc:
                if exc.code == "ALREADY_EXISTS" and attempt < 2:
                    continue
                if exc.code in ("FAILED_PRECONDITION", "ABORTED"):
                    raise ApiError(409, "CONFLICT", "The permanent room changed at the same time. Try again.") from None
                raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not open a new permanent room session. Try again.") from None
        raise ApiError(503, "SERVICE_UNAVAILABLE", "Could not open a new permanent room session. Try again.")


    # -- disconnect timeout sweep ------------------------------------------

    async def _end_idle_room(self, room_id: str) -> bool:
        """Ends an active room that has no active participants. Returns True if ended."""
        room_snapshot = await self.store.get(self._room_path(room_id))
        if room_snapshot.data is None:
            return False
        if self._effective_room_status(room_snapshot.data) != "active":
            return False
        try:
            active = await self.store.query(
                f"rooms/{room_id}/participants",
                filters=[("status", "EQUAL", "active")],
                limit=MAX_ROOM_MEMBERS,
            )
        except StoreError:
            return False
        if active:
            return False
        try:
            await self.store.commit(
                [
                    Write(
                        "update",
                        self._room_path(room_id),
                        {"status": "ended", "updatedAt": self.now(), "memberIds": []},
                        mask=["status", "updatedAt", "memberIds"],
                        update_time=room_snapshot.update_time,
                    )
                ]
            )
        except StoreError:
            return False
        return True

    async def sweep_disconnects(self) -> dict[str, Any]:
        swept = 0
        purged = 0
        ended = 0
        now = self.now()
        # Purge ended/cancelled temporary rooms past the retention window.
        for status_value in ("ended", "cancelled"):
            try:
                closed_rooms = await self.store.query(
                    "rooms",
                    filters=[("status", "EQUAL", status_value), ("type", "EQUAL", "temporary")],
                )
            except StoreError:
                continue
            for room_id, room in closed_rooms:
                updated_at = room.get("updatedAt")
                if not isinstance(updated_at, (int, float)) or isinstance(updated_at, bool):
                    continue
                if updated_at + TEMP_ROOM_RETENTION_SECONDS >= now:
                    continue
                await self._purge_room_subcollections(room_id)
                try:
                    await self.store.commit(
                        [
                            Write("delete", self._room_path(room_id)),
                            Write("delete", f"roomSecrets/{room_id}"),
                        ]
                    )
                    purged += 1
                except StoreError:
                    pass
        active_rooms = await self.store.query("rooms", filters=[("status", "EQUAL", "active")])
        for room_id, room in active_rooms:
            if self._effective_room_status(room) != "active":
                continue
            timeout = room.get("disconnectTimeoutSeconds") or DEFAULT_DISCONNECT_TIMEOUT
            if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout < 1:
                timeout = DEFAULT_DISCONNECT_TIMEOUT
            try:
                participants = await self.store.query(
                    f"rooms/{room_id}/participants",
                    filters=[("status", "EQUAL", "active")],
                )
            except StoreError:
                continue
            # Reconcile memberIds that have no participant document (for example
            # after a failed client fallback). Those uids could never be swept.
            known_uids = {target for target, _participant in participants}
            member_ids = room.get("memberIds") if isinstance(room.get("memberIds"), list) else []
            ghosts = [member for member in member_ids if member not in known_uids]
            if ghosts:
                try:
                    fresh_room = await self.store.get(self._room_path(room_id))
                    fresh_ids = (
                        fresh_room.data.get("memberIds")
                        if fresh_room.data is not None and isinstance(fresh_room.data.get("memberIds"), list)
                        else []
                    )
                    remaining = [member for member in fresh_ids if member in known_uids]
                    if remaining != fresh_ids:
                        await self.store.commit(
                            [
                                Write(
                                    "update",
                                    self._room_path(room_id),
                                    {"memberIds": remaining, "updatedAt": now},
                                    mask=["memberIds", "updatedAt"],
                                    update_time=fresh_room.update_time,
                                )
                            ]
                        )
                except StoreError:
                    pass
            disconnected = 0
            latest_seen: Optional[float] = None
            for target, participant in participants:
                last_seen = participant.get("lastSeenAt")
                if not isinstance(last_seen, (int, float)) or isinstance(last_seen, bool):
                    continue
                if latest_seen is None or last_seen > latest_seen:
                    latest_seen = last_seen
                if last_seen + timeout >= self.now():
                    continue
                for attempt in range(2):
                    now = self.now()
                    participant_snapshot = await self.store.get(self._participant_path(room_id, target))
                    if participant_snapshot.data is None:
                        break
                    current = participant_snapshot.data
                    current_last_seen = current.get("lastSeenAt")
                    if (
                        (current.get("status") or "active") != "active"
                        or not isinstance(current_last_seen, (int, float))
                        or current_last_seen + timeout >= now
                    ):
                        break
                    room_snapshot = await self.store.get(self._room_path(room_id))
                    if room_snapshot.data is None:
                        break
                    member_ids = room_snapshot.data.get("memberIds")
                    member_ids = member_ids if isinstance(member_ids, list) else []
                    writes = [
                        Write(
                            "update",
                            self._participant_path(room_id, target),
                            {"status": "disconnected", "disconnectedAt": current_last_seen, "updatedAt": now},
                            mask=["status", "disconnectedAt", "updatedAt"],
                            update_time=participant_snapshot.update_time,
                        )
                    ]
                    if target in member_ids:
                        writes.append(
                            Write(
                                "update",
                                self._room_path(room_id),
                                {
                                    "memberIds": [member for member in member_ids if member != target],
                                    "updatedAt": now,
                                },
                                mask=["memberIds", "updatedAt"],
                                update_time=room_snapshot.update_time,
                            )
                        )
                    try:
                        await self.store.commit(writes)
                        swept += 1
                        disconnected += 1
                        await self._delete_signals_for(room_id, target)
                        break
                    except StoreError as exc:
                        if exc.code in ("FAILED_PRECONDITION", "ABORTED") and attempt == 0:
                            continue
                        break
            if disconnected == len(known_uids):
                # Every active participant is now disconnected. End the room
                # when it has stayed empty for the grace period.
                room_updated_at = room.get("updatedAt")
                idle_since: Optional[float] = latest_seen
                if isinstance(room_updated_at, (int, float)) and not isinstance(
                    room_updated_at, bool
                ):
                    if idle_since is None or room_updated_at > idle_since:
                        idle_since = room_updated_at
                if idle_since is None or now - idle_since >= EMPTY_ROOM_GRACE_SECONDS:
                    if await self._end_idle_room(room_id):
                        ended += 1
        return {"success": True, "swept": swept, "purged": purged, "ended": ended}

    # -- HTTP dispatch -----------------------------------------------------

    async def handle(
        self,
        uid: str,
        method: str,
        path: str,
        query: Mapping[str, list[str]],
        body_text: str,
    ) -> tuple[int, dict[str, Any]]:
        try:
            if not self._allow(f"api:{uid}", self.api_rate_max):
                raise ApiError(429, "RATE_LIMITED", "Too many requests. Wait a minute and try again.")
            method = method.upper()
            body: dict[str, Any] = _parse_json_object(body_text) if method == "POST" else {}
            payload: dict[str, Any]
            if method == "GET" and path == "/api/v1/rooms/active":
                payload = await self.list_active(uid)
            elif method == "GET" and path == "/api/v1/rooms/permanent":
                payload = await self.list_permanent(uid)
            elif method == "POST" and path == "/api/v1/rooms/permanent/delete":
                payload = await self.delete_permanent(uid, body)
            elif method == "GET" and path == "/api/v1/rooms/resolve":
                payload = await self.resolve(uid, query)
            elif method == "POST" and path == "/api/v1/rooms/join":
                payload = await self.join(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/rejoin":
                payload = await self.rejoin(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/leave":
                payload = await self.leave(uid, body)
            elif method == "POST" and path == "/api/v1/rooms":
                payload = await self.create_room(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/settings":
                payload = await self.update_settings(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/end":
                payload = await self.end_room(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/permanent/reopen":
                payload = await self.reopen_permanent(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/participants/approve":
                payload = await self.approve_participant(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/participants/reject":
                payload = await self.reject_participant(uid, body)
            elif method == "POST" and path == "/api/v1/rooms/participants/remove":
                payload = await self.remove_participant(uid, body)
            else:
                raise ApiError(404, "NOT_FOUND", "Unknown API endpoint.")
            return 200, payload
        except ApiError as exc:
            return exc.status, {"success": False, "error": {"code": exc.code, "message": exc.message}}
        except StoreError as exc:
            print(f"[turn-worker] room API store error: {exc.code}")
            return 503, {
                "success": False,
                "error": {
                    "code": "SERVICE_UNAVAILABLE",
                    "message": "The room service is temporarily unavailable. Try again.",
                },
            }


def build_room_api(
    env: Any,
    fetcher: Fetcher,
    now: Optional[Callable[[], float]] = None,
    worker_url: Optional[str] = None,
) -> Optional[RoomApi]:
    project_id = _env_value(env, "FIREBASE_PROJECT_ID")
    service_account = _env_value(env, "FIREBASE_SERVICE_ACCOUNT")
    if not project_id or not service_account:
        return None
    auth = FirebaseAdminAuth(service_account, fetcher, now=now)
    if not auth.configured():
        return None
    store = FirestoreRestStore(project_id, auth, fetcher)
    resolved_url = worker_url if worker_url is not None else (_env_value(env, "WORKER_URL") or "")
    return RoomApi(project_id, store, now=now, worker_url=resolved_url)

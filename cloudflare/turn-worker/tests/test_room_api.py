"""Tests for the Android streaming backend API (room service).

These tests run in CPython with an in-memory Firestore fake, a fake Google
OAuth endpoint, and a disposable test-only RSA key. They use no real
Firebase or Cloudflare credentials and make no network requests.
"""

import base64
import copy
import hashlib
import importlib.util
import json
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "main.py"
_spec = importlib.util.spec_from_file_location("turn_worker_main_api", SRC)
worker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(worker)

# Same disposable 2048-bit RSA key as test_worker.py (test signatures only).
TEST_N = int(
    "b852f2c227ebbc201eaa2263cf24a44e872a603d84f502074a7d7e6c7a3bca87"
    "38fd7a4497068bf5e3b001276d0bba1d24f1f80ab6122b0d4c0d679457a4b800"
    "2ccd15416e65efd51ff903c6f90c633d5032df8da985a412daa7e177cedf826"
    "d9d0df97eff3e871825055471065ac05e79e4ce2c5a0a48575c5392c2bb6471"
    "438449cbaa9a51e5c4cb9b948299e20cc40ce7b1315c9bec1ed533e530901b1"
    "2ea499a0d8aee2f2217e6d5448b18b8b0ebf2c0375885619170d5ff9e63bad2"
    "68696bcff9f00793eb07bb8eef6c5065dc8333aded540160950d96eef5ec21f"
    "e0b8c65b4614188da36a1c2919e229ad486964e0b63a60600ba5d60a40fb03"
    "899dad1",
    16,
)
TEST_D = int(
    "1bed49659c59cd9f8a35d9cf087ff33b08a4a57f3ca9487ce54edd3c3f4ad6d5"
    "250fd69a14cdc39fe636f0fdd1ba40a110cb6e7ae4fa1cb6bf8a9a6271e2fd9"
    "3dd35d75e1a056cd07c2f24e0dd3400c735e2f75705d3bf37b21454876bfb164"
    "e5848d93fe2194dab9d5450e66d018bfae47a03b8d98d8c475c303760b4b6b3"
    "a836914aca6d6bb6a5b5ff4ba0cd2949ab3b71218d6d22c80c9cc9e0181b30a"
    "fda9055de36763e2108577f4c602ae51d31a449f720470955c08ff7d54ea068"
    "6e99fc76524d928588fe6148c7586f4048a79e03228fcb6593ab9b2d8571342"
    "bf1c5139181fefa60a567b8d99b54d6cb4a0fa0e9570ce72cc8a719149fc01e"
    "9fe06f",
    16,
)
TEST_E = 65537
PROJECT_ID = "demo-project"
ADMIN_EMAIL = "backend@demo-project.iam.gserviceaccount.com"
NOW = 1_700_000_000.0
HOST = "host-user"
STREAMER = "streamer-device-1"
VIEWER = "viewer-user"


class FakeClock:
    def __init__(self, value=NOW):
        self.value = value

    def __call__(self):
        return self.value


class MemoryStore:
    """In-memory stand-in for FirestoreRestStore with the same write rules."""

    def __init__(self):
        self.docs = {}
        self.versions = {}
        self.counter = 0

    def _next_version(self):
        self.counter += 1
        return f"v{self.counter}"

    def seed(self, path, data):
        self.docs[path] = copy.deepcopy(data)
        self.versions[path] = self._next_version()

    async def get(self, path):
        data = self.docs.get(path)
        if data is None:
            return worker.Snapshot(None)
        return worker.Snapshot(copy.deepcopy(data), self.versions.get(path))

    async def list(self, collection_path):
        prefix = collection_path.rstrip("/") + "/"
        items = []
        for path in sorted(self.docs):
            if not path.startswith(prefix):
                continue
            rest = path[len(prefix) :]
            if "/" in rest:
                continue
            items.append((rest, copy.deepcopy(self.docs[path])))
        return items

    async def query(self, collection_path, filters=None, limit=None):
        items = await self.list(collection_path)
        for field, op, value in filters or []:
            if op != "EQUAL":
                raise AssertionError(f"unsupported test filter op {op}")
            items = [
                (doc_id, data)
                for doc_id, data in items
                if field in data and data.get(field) == value
            ]
        if limit is not None:
            items = items[:limit]
        return items

    async def commit(self, writes):
        new_docs = copy.deepcopy(self.docs)
        new_versions = dict(self.versions)
        touched = []
        for write in writes:
            if write.op == "create":
                if write.path in new_docs:
                    raise worker.StoreError("ALREADY_EXISTS")
                new_docs[write.path] = copy.deepcopy(write.data or {})
            elif write.op == "update":
                if write.update_time is not None and new_versions.get(write.path) != write.update_time:
                    raise worker.StoreError("FAILED_PRECONDITION")
                if write.exists is True and write.path not in new_docs:
                    raise worker.StoreError("NOT_FOUND")
                if write.exists is False and write.path in new_docs:
                    raise worker.StoreError("ALREADY_EXISTS")
                if write.mask is not None:
                    current = copy.deepcopy(new_docs.get(write.path) or {})
                    for key in write.mask:
                        if key in (write.data or {}):
                            current[key] = copy.deepcopy(write.data[key])
                    new_docs[write.path] = current
                else:
                    new_docs[write.path] = copy.deepcopy(write.data or {})
            elif write.op == "delete":
                if write.update_time is not None and new_versions.get(write.path) != write.update_time:
                    raise worker.StoreError("FAILED_PRECONDITION")
                new_docs.pop(write.path, None)
            else:
                raise AssertionError(f"unknown write op {write.op}")
            touched.append(write.path)
        self.docs = new_docs
        self.versions = new_versions
        for path in touched:
            if path in self.docs:
                self.versions[path] = self._next_version()
            else:
                self.versions.pop(path, None)


def der_int(value):
    raw = value.to_bytes(max(1, (value.bit_length() + 7) // 8), "big")
    if raw[0] & 0x80:
        raw = b"\x00" + raw
    return b"\x02" + der_len(len(raw)) + raw


def der_len(length):
    if length < 0x80:
        return bytes([length])
    raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def test_private_key_der():
    # version, n, e, d, p, q, dp, dq, qinv (CRT values unused by the signer).
    body = b"".join(der_int(value) for value in (0, TEST_N, TEST_E, TEST_D, 0, 0, 0, 0, 0))
    return b"\x30" + der_len(len(body)) + body


def test_private_key_pem():
    encoded = base64.b64encode(test_private_key_der()).decode("ascii")
    return f"-----BEGIN RSA PRIVATE KEY-----\n{encoded}\n-----END RSA PRIVATE KEY-----\n"


def test_private_key_pem_pkcs8():
    # Google service-account keys use PKCS#8: version, AlgorithmIdentifier, OCTET STRING.
    inner = test_private_key_der()
    algorithm = bytes.fromhex("300d06092a864886f70d0101010500")
    octet = b"\x04" + der_len(len(inner)) + inner
    body = der_int(0) + algorithm + octet
    der = b"\x30" + der_len(len(body)) + body
    encoded = base64.b64encode(der).decode("ascii")
    return f"-----BEGIN PRIVATE KEY-----\n{encoded}\n-----END PRIVATE KEY-----\n"


def service_account_json(private_key_pem=None):
    return json.dumps(
        {
            "type": "service_account",
            "project_id": PROJECT_ID,
            "client_email": ADMIN_EMAIL,
            "private_key": private_key_pem or test_private_key_pem(),
        }
    )


class AdminFetcher:
    """Fake fetcher for the Google OAuth token endpoint and Firestore REST."""

    def __init__(self):
        self.calls = []
        self.firestore_routes = {}
        self.token_calls = 0

    async def __call__(self, url, method, headers, body):
        self.calls.append({"url": url, "method": method, "headers": headers, "body": body})
        if url == worker.GOOGLE_TOKEN_URL:
            self.token_calls += 1
            return worker.FetchResult(
                200, {}, json.dumps({"access_token": "admin-access-token", "expires_in": 3600})
            )
        route = (method, url)
        if route in self.firestore_routes:
            return self.firestore_routes[route]
        raise AssertionError(f"Unexpected fetch URL in test: {method} {url}")

    def firestore_calls(self):
        return [call for call in self.calls if call["url"] != worker.GOOGLE_TOKEN_URL]


def make_api(clock=None, worker_url="https://worker.example"):
    store = MemoryStore()
    clock = clock or FakeClock()
    api = worker.RoomApi(PROJECT_ID, store, now=clock, worker_url=worker_url)
    return api, store, clock


async def create_room(api, uid=HOST, **overrides):
    body = {"title": "Standup", "displayName": "Host", **overrides}
    return await api.create_room(uid, body)


class AdminAuthTests(unittest.IsolatedAsyncioTestCase):
    async def test_accepts_pkcs8_service_account_key(self):
        fetcher = AdminFetcher()
        pkcs8_json = service_account_json(test_private_key_pem_pkcs8())
        auth = worker.FirebaseAdminAuth(pkcs8_json, fetcher)
        self.assertTrue(auth.configured())
        self.assertEqual(await auth.access_token(), "admin-access-token")
        self.assertEqual(fetcher.token_calls, 1)

    async def test_signs_service_account_jwt_and_caches_access_token(self):
        fetcher = AdminFetcher()
        clock = FakeClock()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=clock)
        self.assertTrue(auth.configured())

        token = await auth.access_token()
        self.assertEqual(token, "admin-access-token")
        self.assertEqual(fetcher.token_calls, 1)
        await auth.access_token()
        self.assertEqual(fetcher.token_calls, 1)

        token_call = fetcher.calls[0]
        assertion = dict(
            part.split("=", 1) for part in token_call["body"].split("&")  # noqa: C416
        )
        assertion_value = assertion["assertion"].replace("%2E", ".")
        # urllib.parse.urlencode encodes dots? It does not; decode the rest defensively.
        import urllib.parse

        assertion_value = urllib.parse.unquote(assertion["assertion"])
        header_b64, payload_b64, signature_b64 = assertion_value.split(".")
        header = worker._decode_jwt_json(header_b64)
        payload = worker._decode_jwt_json(payload_b64)
        self.assertEqual(header["alg"], "RS256")
        self.assertEqual(payload["iss"], ADMIN_EMAIL)
        self.assertEqual(payload["scope"], worker.DATSTORE_SCOPE)
        self.assertEqual(payload["aud"], worker.GOOGLE_TOKEN_URL)
        signature = worker._b64url_decode(signature_b64)
        self.assertTrue(
            worker._verify_rs256(f"{header_b64}.{payload_b64}", signature, TEST_N, TEST_E)
        )
        self.assertNotIn("private_key", json.dumps(token_call))

    async def test_unconfigured_admin_reports_not_configured(self):
        auth = worker.FirebaseAdminAuth(None, AdminFetcher())
        self.assertFalse(auth.configured())
        with self.assertRaises(worker.StoreError) as context:
            await auth.access_token()
        self.assertEqual(context.exception.code, "ADMIN_NOT_CONFIGURED")


class FirestoreRestStoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_commit_encodes_create_precondition_and_timestamps(self):
        fetcher = AdminFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        fetcher.firestore_routes[("POST", base + ":commit")] = worker.FetchResult(
            200, {}, json.dumps({"status": "COMMITTED"})
        )
        await store.commit(
            [
                worker.Write(
                    "create",
                    "rooms/room-1",
                    {
                        "title": "Standup",
                        "memberIds": ["alice"],
                        "createdAt": NOW,
                        "discoverable": True,
                        "disconnectTimeoutSeconds": 60,
                    },
                )
            ]
        )
        call = fetcher.firestore_calls()[0]
        self.assertEqual(call["headers"]["Authorization"], "Bearer admin-access-token")
        payload = json.loads(call["body"])
        write = payload["writes"][0]
        self.assertEqual(write["currentDocument"], {"exists": False})
        self.assertEqual(
            write["update"]["name"],
            f"projects/{PROJECT_ID}/databases/(default)/documents/rooms/room-1",
        )
        fields = write["update"]["fields"]
        self.assertEqual(fields["memberIds"], {"arrayValue": {"values": [{"stringValue": "alice"}]}})
        self.assertEqual(fields["discoverable"], {"booleanValue": True})
        self.assertEqual(fields["disconnectTimeoutSeconds"], {"integerValue": "60"})
        self.assertRegex(fields["createdAt"]["timestampValue"], r"^\d{4}-\d{2}-\d{2}T")

    async def test_get_decodes_documents_and_missing_returns_none(self):
        fetcher = AdminFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        fetcher.firestore_routes[("GET", base + "/rooms/room-1")] = worker.FetchResult(
            200,
            {},
            json.dumps(
                {
                    "name": "projects/demo/databases/(default)/documents/rooms/room-1",
                    "updateTime": "2026-01-01T00:00:00Z",
                    "fields": {
                        "title": {"stringValue": "Standup"},
                        "memberIds": {"arrayValue": {"values": [{"stringValue": "alice"}]}},
                        "requiresPassword": {"booleanValue": False},
                        "createdAt": {"timestampValue": "2023-11-14T22:13:20.000Z"},
                    },
                }
            ),
        )
        fetcher.firestore_routes[("GET", base + "/rooms/missing")] = worker.FetchResult(404, {}, "{}")
        snapshot = await store.get("rooms/room-1")
        self.assertEqual(snapshot.data["title"], "Standup")
        self.assertEqual(snapshot.data["memberIds"], ["alice"])
        self.assertFalse(snapshot.data["requiresPassword"])
        self.assertAlmostEqual(snapshot.data["createdAt"], NOW, places=2)
        self.assertEqual(snapshot.update_time, "2026-01-01T00:00:00Z")
        self.assertIsNone((await store.get("rooms/missing")).data)

    async def test_commit_maps_firestore_errors(self):
        fetcher = AdminFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        fetcher.firestore_routes[("POST", base + ":commit")] = worker.FetchResult(
            409, {}, json.dumps({"error": {"status": "FAILED_PRECONDITION"}})
        )
        with self.assertRaises(worker.StoreError) as context:
            await store.commit([worker.Write("delete", "rooms/room-1")])
        self.assertEqual(context.exception.code, "FAILED_PRECONDITION")


class WorkerCoreApiAuthTests(unittest.IsolatedAsyncioTestCase):
    async def test_api_requires_bearer_token_before_calling_the_room_service(self):
        core, _fetcher, _kv, _env, _clock = make_core()
        response = await core.handle(
            worker.RequestData(method="GET", path="/api/v1/rooms/active", headers={})
        )
        self.assertEqual(response.status, 401)
        payload = json.loads(response.body)
        self.assertFalse(payload["success"])
        self.assertEqual(payload["error"]["code"], "UNAUTHENTICATED")

    async def test_api_returns_service_unavailable_without_service_account(self):
        core, _fetcher, _kv, _env, _clock = make_core()

        class FakeVerifier:
            async def verify(self, token):
                return {"sub": "alice"}

        core._verifier = FakeVerifier()
        response = await core.handle(
            worker.RequestData(
                method="GET",
                path="/api/v1/rooms/active",
                headers={"authorization": "Bearer test-token"},
            )
        )
        self.assertEqual(response.status, 503)
        payload = json.loads(response.body)
        self.assertEqual(payload["error"]["code"], "SERVICE_UNAVAILABLE")

    async def test_api_routes_authenticated_request_and_rejects_bad_json(self):
        core, _fetcher, _kv, _env, _clock = make_core()
        api, store, _clock = make_api(worker_url="https://worker.example")

        class FakeVerifier:
            async def verify(self, token):
                return {"sub": HOST}

        core._verifier = FakeVerifier()
        core._rooms = api
        core._rooms_built = True
        response = await core.handle(
            worker.RequestData(
                method="POST",
                path="/api/v1/rooms",
                headers={"authorization": "Bearer test-token", "content-type": "application/json"},
                body="{not json",
            )
        )
        self.assertEqual(response.status, 400)
        self.assertEqual(json.loads(response.body)["error"]["code"], "INVALID_REQUEST")

        response = await core.handle(
            worker.RequestData(
                method="POST",
                path="/api/v1/rooms",
                headers={"authorization": "Bearer test-token"},
                body=json.dumps({"title": "Room", "displayName": "Host"}),
            )
        )
        self.assertEqual(response.status, 200)
        payload = json.loads(response.body)
        self.assertTrue(payload["success"])
        self.assertIn(f"rooms/{payload['roomId']}", store.docs)
        self.assertEqual(payload["signaling"]["roomPath"], f"rooms/{payload['roomId']}")
        self.assertEqual(payload["room"]["displayName"], "Room")


def android_join(api, room_id, uid=STREAMER, **overrides):
    body = {
        "roomId": room_id,
        "clientType": "android",
        "hostUid": uid,
        "displayName": "Android Streamer",
        **overrides,
    }
    return api.join(uid, body)


class AccessFlowTests(unittest.IsolatedAsyncioTestCase):
    async def test_capacity_full_and_locked_room_rules(self):
        api, store, _clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        for index in range(7):
            joined = await android_join(api, room_id, uid=f"android-{index}")
            self.assertEqual(joined["status"], "joined")
        room = store.docs[f"rooms/{room_id}"]
        self.assertEqual(len(room["memberIds"]), 8)
        with self.assertRaises(worker.ApiError) as context:
            await android_join(api, room_id, uid="android-extra")
        self.assertEqual(context.exception.code, "ROOM_FULL")
        # An existing participant can still rejoin when the room is full.
        rejoin = await api.rejoin("android-0", {"roomId": room_id, "clientType": "android", "hostUid": "android-0"})
        self.assertEqual(rejoin["status"], "joined")

        locked = await create_room(api, title="Locked room")
        locked_id = locked["roomId"]
        await api.update_settings(HOST, {"roomId": locked_id, "locked": True})
        with self.assertRaises(worker.ApiError) as context:
            await api.join(VIEWER, {"roomId": locked_id, "displayName": "Viewer"})
        self.assertEqual(context.exception.code, "ROOM_LOCKED")
        # The host already has a session and can resume it.
        resumed = await api.rejoin(HOST, {"roomId": locked_id})
        self.assertEqual(resumed["status"], "joined")
        await api.update_settings(HOST, {"roomId": locked_id, "locked": False})
        self.assertEqual((await api.join(VIEWER, {"roomId": locked_id}))["status"], "joined")

    async def test_permanent_room_resolves_case_insensitively_and_reopen_changes_id(self):
        api, store, _clock = make_api()
        created = await create_room(api, type="permanent", permanentName="Studio")
        room_id = created["roomId"]
        self.assertEqual(created["room"]["type"], "permanent")
        self.assertEqual(created["room"]["permanentName"], "Studio")

        resolved = await api.resolve(VIEWER, {"name": ["sTuDiO"]})
        self.assertEqual(resolved["roomId"], room_id)
        self.assertEqual(resolved["room"]["permanentName"], "Studio")

        with self.assertRaises(worker.ApiError) as context:
            await create_room(api, uid=VIEWER, type="permanent", permanentName="STUDIO")
        self.assertEqual(context.exception.code, "PERMANENT_NAME_TAKEN")

        joined = await api.join(
            STREAMER,
            {
                "permanentName": "studio",
                "clientType": "android",
                "hostUid": STREAMER,
                "displayName": "Android Streamer",
            },
        )
        self.assertEqual(joined["roomId"], room_id)
        self.assertEqual(joined["participantId"], STREAMER)
        self.assertEqual(joined["role"], "streamer")

        with self.assertRaises(worker.ApiError) as context:
            await api.reopen_permanent(VIEWER, {"permanentName": "Studio"})
        self.assertEqual(context.exception.code, "FORBIDDEN")

        reopened = await api.reopen_permanent(HOST, {"permanentName": "Studio", "displayName": "Host"})
        new_room_id = reopened["roomId"]
        self.assertNotEqual(new_room_id, room_id)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["status"], "ended")
        self.assertEqual(store.docs["permanentNames/studio"]["roomId"], new_room_id)
        resolved_again = await api.resolve(VIEWER, {"name": ["Studio"]})
        self.assertEqual(resolved_again["roomId"], new_room_id)
        with self.assertRaises(worker.ApiError) as context:
            await android_join(api, room_id)
        self.assertEqual(context.exception.code, "ROOM_ENDED")

    async def test_permanent_name_validation_and_ownership(self):
        api, _store, _clock = make_api()
        for bad_name in ("", "a", "has space", "bad/name", "x" * 33, "-dash"):
            with self.assertRaises(worker.ApiError) as context:
                await create_room(api, type="permanent", permanentName=bad_name)
            self.assertEqual(context.exception.code, "INVALID_REQUEST")
        await create_room(api, type="permanent", permanentName="My_Room-1")
        resolved = await api.resolve(VIEWER, {"name": ["my_room-1"]})
        self.assertTrue(resolved["success"])

    async def test_password_room_never_exposes_secret_and_rate_limits_guesses(self):
        api, store, _clock = make_api()
        created = await create_room(api, password="open-sesame")
        room_id = created["roomId"]
        self.assertTrue(created["room"]["requiresPassword"])
        self.assertNotIn("open-sesame", json.dumps(created))
        secret = store.docs[f"roomSecrets/{room_id}"]
        self.assertNotEqual(secret["hash"], "open-sesame")
        self.assertNotIn("hash", json.dumps(await api.resolve(VIEWER, {"roomId": [room_id]})))
        listing = json.dumps(await api.list_active(VIEWER))
        self.assertNotIn(secret["hash"], listing)
        self.assertNotIn("open-sesame", listing)

        with self.assertRaises(worker.ApiError) as context:
            await api.join(VIEWER, {"roomId": room_id})
        self.assertEqual(context.exception.code, "INVALID_ROOM_PASSWORD")
        with self.assertRaises(worker.ApiError) as context:
            await api.join(VIEWER, {"roomId": room_id, "password": "wrong"})
        self.assertEqual(context.exception.code, "INVALID_ROOM_PASSWORD")
        joined = await api.join(STREAMER, {"roomId": room_id, "password": "open-sesame", "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(joined["status"], "joined")

        for _ in range(8):
            with self.assertRaises(worker.ApiError) as context:
                await api.join("guesser", {"roomId": room_id, "password": "nope"})
            self.assertEqual(context.exception.code, "INVALID_ROOM_PASSWORD")
        with self.assertRaises(worker.ApiError) as context:
            await api.join("guesser", {"roomId": room_id, "password": "nope"})
        self.assertEqual(context.exception.code, "RATE_LIMITED")
        with self.assertRaises(worker.ApiError) as context:
            await api.join("guesser", {"roomId": room_id, "password": "open-sesame"})
        self.assertEqual(context.exception.code, "RATE_LIMITED")


class SessionLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_host_approval_waiting_state_approve_and_reject(self):
        api, store, _clock = make_api()
        created = await create_room(api, requiresApproval=True)
        room_id = created["roomId"]
        waiting = await api.join(
            STREAMER,
            {"roomId": room_id, "clientType": "android", "hostUid": STREAMER, "displayName": "Phone"},
        )
        self.assertEqual(waiting["status"], "waiting")
        self.assertTrue(waiting["approval"]["required"])
        self.assertNotIn("signaling", waiting)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST])
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["status"], "waiting")
        again = await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(again["status"], "waiting")

        with self.assertRaises(worker.ApiError) as context:
            await api.approve_participant(STREAMER, {"roomId": room_id, "uid": STREAMER})
        self.assertEqual(context.exception.code, "FORBIDDEN")

        approved = await api.approve_participant(HOST, {"roomId": room_id, "uid": STREAMER})
        self.assertEqual(approved["status"], "approved")
        self.assertIn(STREAMER, store.docs[f"rooms/{room_id}"]["memberIds"])
        joined = await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(joined["status"], "joined")
        self.assertIn("signaling", joined)
        self.assertEqual(joined["participantId"], STREAMER)
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["role"], "streamer")

        waiting_viewer = await api.join(VIEWER, {"roomId": room_id, "displayName": "Viewer"})
        self.assertEqual(waiting_viewer["status"], "waiting")
        rejected = await api.reject_participant(HOST, {"roomId": room_id, "uid": VIEWER})
        self.assertEqual(rejected["status"], "rejected")
        for call in (
            api.join(VIEWER, {"roomId": room_id}),
            api.rejoin(VIEWER, {"roomId": room_id}),
        ):
            with self.assertRaises(worker.ApiError) as context:
                await call
            self.assertEqual(context.exception.code, "SESSION_REVOKED")

    async def test_host_remove_and_end_room_block_auto_reconnect(self):
        api, store, _clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        joined = await android_join(api, room_id)
        self.assertEqual(joined["status"], "joined")
        store.seed(
            f"rooms/{room_id}/signals/sig-1",
            {"from": STREAMER, "to": HOST, "type": "offer", "sdp": "v=0", "createdAt": NOW},
        )
        store.seed(
            f"rooms/{room_id}/signals/sig-2",
            {"from": HOST, "to": STREAMER, "type": "candidate", "candidate": "c", "createdAt": NOW},
        )
        with self.assertRaises(worker.ApiError) as context:
            await api.remove_participant(VIEWER, {"roomId": room_id, "uid": STREAMER})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        removed = await api.remove_participant(HOST, {"roomId": room_id, "uid": STREAMER})
        self.assertEqual(removed["status"], "removed")
        self.assertNotIn(STREAMER, store.docs[f"rooms/{room_id}"]["memberIds"])
        self.assertNotIn(f"rooms/{room_id}/signals/sig-1", store.docs)
        self.assertNotIn(f"rooms/{room_id}/signals/sig-2", store.docs)
        with self.assertRaises(worker.ApiError) as context:
            await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(context.exception.code, "SESSION_REVOKED")
        with self.assertRaises(worker.ApiError) as context:
            await android_join(api, room_id)
        self.assertEqual(context.exception.code, "SESSION_REVOKED")
        # Leaving must not clear the removal record.
        left = await api.leave(STREAMER, {"roomId": room_id})
        self.assertTrue(left["left"])
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["status"], "removed")
        with self.assertRaises(worker.ApiError) as context:
            await android_join(api, room_id)
        self.assertEqual(context.exception.code, "SESSION_REVOKED")

        other = await create_room(api, title="Second")
        other_id = other["roomId"]
        await android_join(api, other_id)
        with self.assertRaises(worker.ApiError) as context:
            await api.end_room(VIEWER, {"roomId": other_id})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        ended = await api.end_room(HOST, {"roomId": other_id})
        self.assertEqual(ended["status"], "ended")
        self.assertEqual(store.docs[f"rooms/{other_id}"]["status"], "ended")
        for call in (
            api.rejoin(STREAMER, {"roomId": other_id, "clientType": "android", "hostUid": STREAMER}),
            android_join(api, other_id),
        ):
            with self.assertRaises(worker.ApiError) as context:
                await call
            self.assertEqual(context.exception.code, "ROOM_ENDED")
        active_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(other_id, active_ids)

    async def test_rejoin_with_same_host_uid_is_idempotent(self):
        api, store, clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        first = await android_join(api, room_id, displayName="Phone")
        self.assertEqual(first["status"], "joined")
        joined_at = store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["joinedAt"]
        clock.value += 20
        second = await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        clock.value += 20
        third = await api.join(
            STREAMER,
            {"roomId": room_id, "clientType": "android", "hostUid": STREAMER, "displayName": "Phone"},
        )
        self.assertEqual(second["status"], "joined")
        self.assertEqual(third["status"], "joined")
        participants = [
            path for path in store.docs if path.startswith(f"rooms/{room_id}/participants/") and path.count("/") == 3
        ]
        self.assertEqual(len(participants), 2)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST, STREAMER])
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["joinedAt"], joined_at)
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["lastSeenAt"], NOW + 40)

    async def test_disconnect_timeout_sweep_and_reconnect_with_same_host_uid(self):
        api, store, clock = make_api()
        created = await create_room(api, disconnectTimeoutSeconds=60)
        room_id = created["roomId"]
        await android_join(api, room_id)
        store.seed(
            f"rooms/{room_id}/signals/sig-1",
            {"from": STREAMER, "to": HOST, "type": "offer", "sdp": "v=0", "createdAt": NOW},
        )
        clock.value = NOW + 30
        await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual((await api.sweep_disconnects())["swept"], 0)

        clock.value = NOW + 80
        await api.rejoin(HOST, {"roomId": room_id})
        clock.value = NOW + 95
        swept = await api.sweep_disconnects()
        self.assertEqual(swept["swept"], 1)
        participant = store.docs[f"rooms/{room_id}/participants/{STREAMER}"]
        self.assertEqual(participant["status"], "disconnected")
        self.assertEqual(participant["disconnectedAt"], NOW + 30)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST])
        self.assertNotIn(f"rooms/{room_id}/signals/sig-1", store.docs)
        # A second sweep does not repeat the disconnect.
        self.assertEqual((await api.sweep_disconnects())["swept"], 0)

        clock.value = NOW + 120
        rejoined = await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(rejoined["status"], "joined")
        self.assertEqual(rejoined["participantId"], STREAMER)
        participant = store.docs[f"rooms/{room_id}/participants/{STREAMER}"]
        self.assertEqual(participant["status"], "active")
        self.assertIsNone(participant["disconnectedAt"])
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST, STREAMER])
        participants = [
            path for path in store.docs if path.startswith(f"rooms/{room_id}/participants/") and path.count("/") == 3
        ]
        self.assertEqual(len(participants), 2)
        # Fresh heartbeat protects the reconnected participant from a stale sweep.
        clock.value = NOW + 130
        self.assertEqual((await api.sweep_disconnects())["swept"], 0)
        self.assertEqual(store.docs[f"rooms/{room_id}/participants/{STREAMER}"]["status"], "active")

    async def test_leave_removes_presence_and_is_idempotent(self):
        api, store, _clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        await android_join(api, room_id)
        store.seed(
            f"rooms/{room_id}/signals/sig-1",
            {"from": STREAMER, "to": HOST, "type": "offer", "sdp": "v=0", "createdAt": NOW},
        )
        result = await api.leave(STREAMER, {"roomId": room_id})
        self.assertTrue(result["left"])
        self.assertNotIn(f"rooms/{room_id}/participants/{STREAMER}", store.docs)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST])
        self.assertNotIn(f"rooms/{room_id}/signals/sig-1", store.docs)
        again = await api.leave(STREAMER, {"roomId": room_id})
        self.assertTrue(again["left"])
        with self.assertRaises(worker.ApiError) as context:
            await api.rejoin(STREAMER, {"roomId": room_id, "clientType": "android", "hostUid": STREAMER})
        self.assertEqual(context.exception.code, "SESSION_EXPIRED")

    async def test_private_room_discovery_resolution_and_android_host_restrictions(self):
        api, store, _clock = make_api()
        created = await create_room(api, title="Private", discoverable=False)
        room_id = created["roomId"]
        viewer_rooms = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(room_id, viewer_rooms)
        host_rooms = [item["roomId"] for item in (await api.list_active(HOST))["rooms"]]
        self.assertIn(room_id, host_rooms)
        with self.assertRaises(worker.ApiError) as context:
            await api.resolve(VIEWER, {"roomId": [room_id]})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        self.assertEqual((await api.resolve(HOST, {"roomId": [room_id]}))["roomId"], room_id)
        # Locked private rooms require host access; joining is not bypassed.
        await api.update_settings(HOST, {"roomId": room_id, "locked": True})
        with self.assertRaises(worker.ApiError) as context:
            await api.join(VIEWER, {"roomId": room_id})
        self.assertEqual(context.exception.code, "ROOM_LOCKED")

        with self.assertRaises(worker.ApiError) as context:
            await api.create_room(STREAMER, {"clientType": "android", "title": "Not allowed"})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        for method, body in (
            (api.update_settings, {"roomId": room_id, "locked": False}),
            (api.end_room, {"roomId": room_id}),
            (api.approve_participant, {"roomId": room_id, "uid": VIEWER}),
            (api.remove_participant, {"roomId": room_id, "uid": VIEWER}),
            (api.reopen_permanent, {"permanentName": "Studio"}),
        ):
            with self.assertRaises(worker.ApiError) as context:
                await method(STREAMER, {**body, "clientType": "android"})
            self.assertEqual(context.exception.code, "FORBIDDEN")
        self.assertEqual(store.docs[f"rooms/{room_id}"]["createdBy"], HOST)

    async def test_settings_are_host_only_and_validate_values(self):
        api, store, _clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        with self.assertRaises(worker.ApiError) as context:
            await api.update_settings(VIEWER, {"roomId": room_id, "disconnectTimeoutSeconds": 120})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        updated = await api.update_settings(
            HOST,
            {
                "roomId": room_id,
                "disconnectTimeoutSeconds": 120,
                "requiresApproval": True,
                "discoverable": False,
                "password": "newpass1",
            },
        )
        self.assertEqual(updated["room"]["disconnectTimeoutSeconds"], 120)
        self.assertTrue(updated["room"]["requiresApproval"])
        self.assertFalse(updated["room"]["discoverable"])
        self.assertTrue(updated["room"]["requiresPassword"])
        self.assertTrue(updated["room"]["locked"] is False)
        hash_value = store.docs[f"roomSecrets/{room_id}"]["hash"]
        self.assertNotEqual(hash_value, "newpass1")
        cleared = await api.update_settings(HOST, {"roomId": room_id, "password": None, "requiresApproval": False})
        self.assertFalse(cleared["room"]["requiresPassword"])
        self.assertNotIn(f"roomSecrets/{room_id}", store.docs)
        joined = await api.join(VIEWER, {"roomId": room_id})
        self.assertEqual(joined["status"], "joined")
        for bad in (
            {"roomId": room_id, "disconnectTimeoutSeconds": 5},
            {"roomId": room_id, "disconnectTimeoutSeconds": 99999},
            {"roomId": room_id, "locked": "yes"},
            {"roomId": room_id, "password": "abc"},
        ):
            with self.assertRaises(worker.ApiError) as context:
                await api.update_settings(HOST, bad)
            self.assertEqual(context.exception.code, "INVALID_REQUEST")


class PermanentRoomManagementTests(unittest.IsolatedAsyncioTestCase):
    async def test_active_list_shows_only_started_rooms_with_active_participant(self):
        api, _store, clock = make_api()
        temporary = await create_room(api, title="Started")
        temporary_id = temporary["roomId"]
        permanent = await create_room(api, type="permanent", permanentName="Lobby")
        permanent_id = permanent["roomId"]
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertIn(temporary_id, started_ids)
        # A created (started) permanent room is live, so it is listed.
        self.assertIn(permanent_id, started_ids)

        # A room with no active participant is not listed.
        left = await api.leave(HOST, {"roomId": temporary_id})
        self.assertTrue(left["left"])
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(temporary_id, started_ids)
        self.assertIn(permanent_id, started_ids)
        left = await api.leave(HOST, {"roomId": permanent_id})
        self.assertTrue(left["left"])
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(permanent_id, started_ids)

    async def test_active_list_hides_rooms_with_stale_heartbeat(self):
        api, store, clock = make_api()
        created = await create_room(api, title="Abandoned", disconnectTimeoutSeconds=60)
        room_id = created["roomId"]
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertIn(room_id, started_ids)
        clock.value = NOW + 61
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(room_id, started_ids)
        # A fresh heartbeat makes the room visible again before any sweep runs.
        await api.rejoin(HOST, {"roomId": room_id})
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertIn(room_id, started_ids)
        # A participant without a timestamp does not keep the room listed.
        store.docs[f"rooms/{room_id}/participants/{HOST}"].pop("lastSeenAt")
        started_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertNotIn(room_id, started_ids)

    async def test_permanent_list_is_owner_only_and_delete_frees_name(self):
        api, store, _clock = make_api()
        await create_room(api, uid=HOST, type="permanent", permanentName="HostHall", password="pw1234")
        await create_room(api, uid=VIEWER, type="permanent", permanentName="ViewerHall")
        host_list = await api.list_permanent(HOST)
        self.assertEqual([item["permanentName"] for item in host_list["permanentRooms"]], ["HostHall"])
        self.assertTrue(host_list["permanentRooms"][0]["requiresPassword"])
        viewer_list = await api.list_permanent(VIEWER)
        self.assertEqual([item["permanentName"] for item in viewer_list["permanentRooms"]], ["ViewerHall"])

        with self.assertRaises(worker.ApiError) as context:
            await api.delete_permanent(VIEWER, {"permanentName": "HostHall"})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        self.assertIn("permanentNames/hosthall", store.docs)

        with self.assertRaises(worker.ApiError) as context:
            await api.delete_permanent(HOST, {"permanentName": "HostHall", "clientType": "android"})
        self.assertEqual(context.exception.code, "FORBIDDEN")

        deleted = await api.delete_permanent(HOST, {"permanentName": "HostHall"})
        self.assertTrue(deleted["deleted"])
        self.assertNotIn("permanentNames/hosthall", store.docs)
        with self.assertRaises(worker.ApiError) as context:
            await api.resolve(VIEWER, {"name": ["HostHall"]})
        self.assertEqual(context.exception.code, "ROOM_NOT_FOUND")
        with self.assertRaises(worker.ApiError) as context:
            await api.delete_permanent(HOST, {"permanentName": "HostHall"})
        self.assertEqual(context.exception.code, "ROOM_NOT_FOUND")
        # The freed name can be reserved again.
        await create_room(api, uid=VIEWER, type="permanent", permanentName="hosthall")
        self.assertEqual(store.docs["permanentNames/hosthall"]["ownerUid"], VIEWER)

    async def test_end_room_revokes_membership_and_clears_history(self):
        api, store, _clock = make_api()
        created = await create_room(api, password="pw1234")
        room_id = created["roomId"]
        await android_join(api, room_id, password="pw1234")
        store.seed(f"rooms/{room_id}/messages/m1", {"uid": HOST, "displayName": "Host", "text": "hi", "createdAt": NOW})
        store.seed(f"rooms/{room_id}/signals/sig-1", {"from": HOST, "to": STREAMER, "type": "offer", "sdp": "v=0", "createdAt": NOW})
        ended = await api.end_room(HOST, {"roomId": room_id})
        self.assertEqual(ended["status"], "ended")
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [])
        self.assertNotIn(f"roomSecrets/{room_id}", store.docs)
        self.assertNotIn(f"rooms/{room_id}/messages/m1", store.docs)
        self.assertNotIn(f"rooms/{room_id}/signals/sig-1", store.docs)
        self.assertNotIn(f"rooms/{room_id}/participants/{HOST}", store.docs)

    async def test_delete_permanent_clears_members_and_subcollections(self):
        api, store, _clock = make_api()
        created = await create_room(api, uid=HOST, type="permanent", permanentName="GoneHall", password="pw1234")
        room_id = created["roomId"]
        await api.join(VIEWER, {"roomId": room_id, "password": "pw1234"})
        store.seed(f"rooms/{room_id}/messages/m1", {"uid": HOST, "displayName": "Host", "text": "secret", "createdAt": NOW})
        deleted = await api.delete_permanent(HOST, {"permanentName": "GoneHall"})
        self.assertTrue(deleted["deleted"])
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [])
        self.assertNotIn(f"roomSecrets/{room_id}", store.docs)
        self.assertNotIn(f"rooms/{room_id}/messages/m1", store.docs)
        self.assertNotIn(f"rooms/{room_id}/participants/{VIEWER}", store.docs)

    async def test_reopen_permanent_revokes_old_session_and_secret(self):
        api, store, _clock = make_api()
        created = await create_room(api, uid=HOST, type="permanent", permanentName="SecretHall", password="pw1234")
        old_id = created["roomId"]
        await api.join(VIEWER, {"roomId": old_id, "password": "pw1234"})
        store.seed(f"rooms/{old_id}/messages/m1", {"uid": HOST, "displayName": "Host", "text": "old", "createdAt": NOW})
        reopened = await api.reopen_permanent(HOST, {"permanentName": "SecretHall", "displayName": "Host"})
        new_id = reopened["roomId"]
        self.assertNotEqual(new_id, old_id)
        self.assertNotIn(f"roomSecrets/{old_id}", store.docs)
        self.assertIn(f"roomSecrets/{new_id}", store.docs)
        self.assertEqual(store.docs[f"rooms/{old_id}"]["memberIds"], [])
        self.assertNotIn(f"rooms/{old_id}/messages/m1", store.docs)
        self.assertNotIn(f"rooms/{old_id}/participants/{VIEWER}", store.docs)
        self.assertTrue(store.docs[f"rooms/{new_id}"]["requiresPassword"])

    async def test_disconnect_sweep_removes_ghost_members(self):
        api, store, _clock = make_api()
        created = await create_room(api)
        room_id = created["roomId"]
        store.docs[f"rooms/{room_id}"]["memberIds"] = [HOST, "ghost-user"]
        result = await api.sweep_disconnects()
        self.assertEqual(result["swept"], 0)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [HOST])
        active_ids = [item["roomId"] for item in (await api.list_active(VIEWER))["rooms"]]
        self.assertIn(room_id, active_ids)

    async def test_permanent_room_end_is_creator_only_and_keeps_name(self):
        api, store, _clock = make_api()
        created = await create_room(api, uid=HOST, type="permanent", permanentName="KeepName")
        room_id = created["roomId"]
        with self.assertRaises(worker.ApiError) as context:
            await api.end_room(VIEWER, {"roomId": room_id})
        self.assertEqual(context.exception.code, "FORBIDDEN")
        ended = await api.end_room(HOST, {"roomId": room_id})
        self.assertEqual(ended["status"], "ended")
        self.assertEqual(store.docs["permanentNames/keepname"]["ownerUid"], HOST)
        reopened = await api.reopen_permanent(HOST, {"permanentName": "KeepName"})
        self.assertNotEqual(reopened["roomId"], room_id)


class FirestoreQueryTests(unittest.IsolatedAsyncioTestCase):
    async def test_query_builds_structured_query_and_decodes_documents(self):
        fetcher = AdminFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        doc_name = f"projects/{PROJECT_ID}/databases/(default)/documents/rooms/room-1"
        fetcher.firestore_routes[("POST", base + ":runQuery")] = worker.FetchResult(
            200,
            {},
            json.dumps(
                [
                    {
                        "document": {
                            "name": doc_name,
                            "fields": {
                                "status": {"stringValue": "active"},
                                "updatedAt": {"timestampValue": "2023-11-14T22:13:20.000Z"},
                            },
                        }
                    },
                    {"readTime": "2023-11-14T22:13:20.000Z"},
                ]
            ),
        )
        rows = await store.query(
            "rooms",
            filters=[("status", "EQUAL", "active"), ("type", "EQUAL", "temporary")],
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][0], "room-1")
        self.assertEqual(rows[0][1]["status"], "active")
        self.assertAlmostEqual(rows[0][1]["updatedAt"], NOW, places=2)
        call = fetcher.firestore_calls()[0]
        self.assertEqual(call["method"], "POST")
        query = json.loads(call["body"])["structuredQuery"]
        self.assertEqual(query["from"], [{"collectionId": "rooms"}])
        composite = query["where"]["compositeFilter"]
        self.assertEqual(composite["op"], "AND")
        self.assertEqual(
            composite["filters"][0],
            {
                "fieldFilter": {
                    "field": {"fieldPath": "status"},
                    "op": "EQUAL",
                    "value": {"stringValue": "active"},
                }
            },
        )
        self.assertEqual(
            composite["filters"][1]["fieldFilter"]["field"], {"fieldPath": "type"}
        )

    async def test_query_uses_parent_path_for_subcollection_and_maps_quota_error(self):
        fetcher = AdminFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        sub_url = base + "/rooms/room-1:runQuery"
        fetcher.firestore_routes[("POST", sub_url)] = worker.FetchResult(
            200,
            {},
            json.dumps(
                [
                    {
                        "document": {
                            "name": f"projects/{PROJECT_ID}/databases/(default)/documents/rooms/room-1/participants/u1",
                            "fields": {"status": {"stringValue": "active"}},
                        }
                    }
                ]
            ),
        )
        rows = await store.query(
            "rooms/room-1/participants",
            filters=[("status", "EQUAL", "active")],
            limit=8,
        )
        self.assertEqual(rows, [("u1", {"status": "active"})])
        query = json.loads(fetcher.firestore_calls()[0]["body"])["structuredQuery"]
        self.assertEqual(query["from"], [{"collectionId": "participants"}])
        self.assertEqual(query["limit"], 8)
        self.assertEqual(query["where"]["fieldFilter"]["value"], {"stringValue": "active"})

        fetcher.firestore_routes[("POST", base + ":runQuery")] = worker.FetchResult(
            429,
            {},
            json.dumps({"error": {"code": 429, "status": "RESOURCE_EXHAUSTED"}}),
        )
        with self.assertRaises(worker.StoreError) as context:
            await store.query("rooms", filters=[("status", "EQUAL", "active")])
        self.assertEqual(context.exception.code, "RESOURCE_EXHAUSTED")


    async def test_query_falls_back_to_single_filter_when_composite_rejected(self):
        base = worker.FIRESTORE_BASE.format(project=PROJECT_ID)
        query_url = base + ":runQuery"
        doc_prefix = f"projects/{PROJECT_ID}/databases/(default)/documents/rooms/"

        class RejectFirstFetcher(AdminFetcher):
            def __init__(self):
                super().__init__()
                self.query_bodies = []

            async def __call__(self, url, method, headers, body):
                if url == query_url and method == "POST":
                    self.calls.append(
                        {"url": url, "method": method, "headers": headers, "body": body}
                    )
                    self.query_bodies.append(json.loads(body)["structuredQuery"])
                    if len(self.query_bodies) == 1:
                        return worker.FetchResult(
                            400,
                            {},
                            json.dumps(
                                {
                                    "error": {
                                        "code": 400,
                                        "status": "FAILED_PRECONDITION",
                                        "message": "The query requires an index.",
                                    }
                                }
                            ),
                        )
                    return worker.FetchResult(
                        200,
                        {},
                        json.dumps(
                            [
                                {
                                    "document": {
                                        "name": doc_prefix + "temp-1",
                                        "fields": {
                                            "status": {"stringValue": "ended"},
                                            "type": {"stringValue": "temporary"},
                                        },
                                    }
                                },
                                {
                                    "document": {
                                        "name": doc_prefix + "perm-1",
                                        "fields": {
                                            "status": {"stringValue": "ended"},
                                            "type": {"stringValue": "permanent"},
                                        },
                                    }
                                },
                            ]
                        ),
                    )
                return await super().__call__(url, method, headers, body)

        fetcher = RejectFirstFetcher()
        auth = worker.FirebaseAdminAuth(service_account_json(), fetcher, now=FakeClock())
        store = worker.FirestoreRestStore(PROJECT_ID, auth, fetcher)
        rows = await store.query(
            "rooms",
            filters=[("status", "EQUAL", "ended"), ("type", "EQUAL", "temporary")],
        )
        self.assertEqual([doc_id for doc_id, _ in rows], ["temp-1"])
        self.assertEqual(len(fetcher.query_bodies), 2)
        self.assertIn("compositeFilter", fetcher.query_bodies[0]["where"])
        fallback = fetcher.query_bodies[1]
        self.assertEqual(fallback["where"]["fieldFilter"]["field"], {"fieldPath": "status"})
        self.assertNotIn("limit", fallback)

        # Limit and remaining filters still apply to the fallback result.
        fetcher.query_bodies.clear()
        rows = await store.query(
            "rooms",
            filters=[("status", "EQUAL", "ended"), ("type", "EQUAL", "temporary")],
            limit=1,
        )
        self.assertEqual([doc_id for doc_id, _ in rows], ["temp-1"])
        self.assertNotIn("limit", fetcher.query_bodies[1])

        # Quota errors must not trigger the fallback (it would cost more reads).
        quota = AdminFetcher()
        quota.firestore_routes[("POST", query_url)] = worker.FetchResult(
            429,
            {},
            json.dumps({"error": {"code": 429, "status": "RESOURCE_EXHAUSTED"}}),
        )
        quota_store = worker.FirestoreRestStore(
            PROJECT_ID,
            worker.FirebaseAdminAuth(service_account_json(), quota, now=FakeClock()),
            quota,
        )
        with self.assertRaises(worker.StoreError) as context:
            await quota_store.query(
                "rooms",
                filters=[("status", "EQUAL", "ended"), ("type", "EQUAL", "temporary")],
            )
        self.assertEqual(context.exception.code, "RESOURCE_EXHAUSTED")
        self.assertEqual(len(quota.firestore_calls()), 1)


class IdleRoomSweepTests(unittest.IsolatedAsyncioTestCase):
    async def test_sweep_ends_empty_room_after_grace_period(self):
        api, store, clock = make_api()
        created = await create_room(api, disconnectTimeoutSeconds=60)
        room_id = created["roomId"]
        clock.value = NOW + 61
        result = await api.sweep_disconnects()
        self.assertEqual(result["swept"], 1)
        self.assertEqual(result["ended"], 0)
        self.assertEqual(
            store.docs[f"rooms/{room_id}/participants/{HOST}"]["status"], "disconnected"
        )
        self.assertEqual(store.docs[f"rooms/{room_id}"]["status"], "active")
        # An empty room stays open during the grace period.
        clock.value = NOW + 61 + worker.EMPTY_ROOM_GRACE_SECONDS - 1
        result = await api.sweep_disconnects()
        self.assertEqual(result["ended"], 0)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["status"], "active")
        clock.value = NOW + 61 + worker.EMPTY_ROOM_GRACE_SECONDS
        result = await api.sweep_disconnects()
        self.assertEqual(result["ended"], 1)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["status"], "ended")
        self.assertEqual(store.docs[f"rooms/{room_id}"]["memberIds"], [])
        self.assertEqual((await api.list_active(VIEWER))["rooms"], [])

    async def test_sweep_keeps_room_with_active_participant(self):
        api, store, clock = make_api()
        created = await create_room(api, disconnectTimeoutSeconds=60)
        room_id = created["roomId"]
        clock.value = NOW + worker.EMPTY_ROOM_GRACE_SECONDS + 100
        await api.rejoin(HOST, {"roomId": room_id})
        result = await api.sweep_disconnects()
        self.assertEqual(result["ended"], 0)
        self.assertEqual(store.docs[f"rooms/{room_id}"]["status"], "active")

    async def test_sweep_purges_old_closed_temporary_rooms_only(self):
        api, store, clock = make_api()
        closed = await create_room(api, title="Closed")
        closed_id = closed["roomId"]
        permanent = await create_room(api, uid=HOST, type="permanent", permanentName="KeepHall")
        permanent_id = permanent["roomId"]
        await api.end_room(HOST, {"roomId": closed_id})
        await api.end_room(HOST, {"roomId": permanent_id})
        store.seed(f"rooms/{closed_id}/messages/m1", {"uid": HOST, "text": "hi"})
        clock.value = NOW + worker.TEMP_ROOM_RETENTION_SECONDS + 1
        result = await api.sweep_disconnects()
        self.assertEqual(result["purged"], 1)
        self.assertNotIn(f"rooms/{closed_id}", store.docs)
        self.assertNotIn(f"roomSecrets/{closed_id}", store.docs)
        self.assertNotIn(f"rooms/{closed_id}/messages/m1", store.docs)
        self.assertIn(f"rooms/{permanent_id}", store.docs)


# ROOM_API_TEST_INSERT_POINT


def make_core(fetcher=None, kv=None, env=None, clock=None, **kwargs):
    from test_worker import FakeClock as BaseClock, FakeFetcher, FakeKv, make_env

    class _Adapter:
        pass

    core_fetcher = fetcher or FakeFetcher()
    core_kv = kv if kv is not None else FakeKv()
    core_env = env if env is not None else make_env()
    core_clock = clock or BaseClock()
    core = worker.WorkerCore(core_env, core_fetcher, core_kv, now=core_clock, **kwargs)
    return core, core_fetcher, core_kv, core_env, core_clock


if __name__ == "__main__":
    unittest.main()

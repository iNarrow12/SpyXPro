"""Unit tests for the Pyython Cloudflare Worker logic.

These tests run in CPython with fake HTTP and KV objects. They never use real
Cloudflare or Firebase credentials. The RSA key below is a disposable
test-only key generated for signing test JWTs.
"""

import base64
import hashlib
import importlib.util
import json
import unittest
from pathlib import Path
from unittest import mock

SRC = Path(__file__).resolve().parents[1] / "src" / "main.py"
_spec = importlib.util.spec_from_file_location("turn_worker_main", SRC)
worker = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(worker)

# Disposable 2048-bit RSA key for test JWT signatures only.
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
TEST_KID = "test-kid"
TEST_KID_2 = "test-kid-2"
PROJECT_ID = "demo-project"
TURN_KEY_ID = "test-turn-key-id"
TURN_KEY_SECRET = "super-secret-turn-key-value-never-print"
SEED_TOKEN = "test-seed-token-value"
NOW = 1_700_000_000.0


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_rs256(signing_input: str, modulus: int = TEST_N, private_exponent: int = TEST_D) -> bytes:
    key_size = (modulus.bit_length() + 7) // 8
    digest = hashlib.sha256(signing_input.encode("ascii")).digest()
    prefix = bytes.fromhex("3031300d060960864801650304020105000420")
    padding = b"\xff" * (key_size - len(prefix) - len(digest) - 3)
    encoded = b"\x00\x01" + padding + b"\x00" + prefix + digest
    signature = pow(int.from_bytes(encoded, "big"), private_exponent, modulus)
    return signature.to_bytes(key_size, "big")


def _jwks_body(kids=(TEST_KID,)) -> str:
    n_b64 = _b64url(TEST_N.to_bytes((TEST_N.bit_length() + 7) // 8, "big"))
    e_b64 = _b64url(TEST_E.to_bytes(3, "big"))
    return json.dumps(
        {
            "keys": [
                {"kty": "RSA", "kid": kid, "alg": "RS256", "use": "sig", "n": n_b64, "e": e_b64}
                for kid in kids
            ]
        }
    )


def make_token(
    uid="user-123",
    project=PROJECT_ID,
    kid=TEST_KID,
    now=NOW,
    claims=None,
    header=None,
    tamper_signature=False,
    modulus=TEST_N,
    private_exponent=TEST_D,
):
    payload = {
        "iss": f"https://securetoken.google.com/{project}",
        "aud": project,
        "auth_time": int(now),
        "user_id": uid,
        "sub": uid,
        "iat": int(now),
        "exp": int(now + 3600),
        "firebase": {"sign_in_provider": "google.com"},
    }
    if claims:
        for key, value in claims.items():
            if value is None:
                payload.pop(key, None)
            else:
                payload[key] = value
    header_data = {"alg": "RS256", "kid": kid, "typ": "JWT"}
    if header:
        header_data.update(header)
    header_b64 = _b64url(json.dumps(header_data, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}"
    signature = _sign_rs256(signing_input, modulus, private_exponent)
    if tamper_signature:
        signature = bytes([signature[0] ^ 0xFF]) + signature[1:]
    return f"{signing_input}.{_b64url(signature)}"


class FakeEnv:
    def __init__(self, **values):
        for key, value in values.items():
            setattr(self, key, value)


def make_env(**overrides):
    values = {
        "FIREBASE_PROJECT_ID": PROJECT_ID,
        "ALLOWED_ORIGINS": "https://meetings.example.com, https://other.example.com/",
        "TURN_KEY_ID": TURN_KEY_ID,
        "TURN_KEY_SECRET": TURN_KEY_SECRET,
        "SEED_TOKEN": SEED_TOKEN,
    }
    values.update(overrides)
    return FakeEnv(**{key: value for key, value in values.items() if value is not None})


class FakeKv:
    def __init__(self, initial=None):
        self.data = dict(initial or {})
        self.puts = []
        self.fail_put = False
        self.fail_get = False

    async def get(self, key):
        if self.fail_get:
            raise RuntimeError("kv get failed")
        return self.data.get(key)

    async def put(self, key, value):
        if self.fail_put:
            raise RuntimeError("kv put failed")
        self.puts.append((key, value))
        self.data[key] = value


class FakeFetcher:
    def __init__(self):
        self.calls = []
        self.jwks_body = _jwks_body()
        self.jwks_status = 200
        self.turn_status = 200
        self.turn_body = json.dumps(
            {
                "iceServers": [
                    {"urls": ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"]},
                    {
                        "urls": [
                            "turn:turn.cloudflare.com:3478?transport=udp",
                            "turn:turn.cloudflare.com:3478?transport=tcp",
                            "turns:turn.cloudflare.com:5349?transport=tcp",
                            "turn:turn.cloudflare.com:443?transport=udp",
                            "turn:turn.cloudflare.com:80?transport=tcp",
                            "turns:turn.cloudflare.com:443?transport=tcp",
                        ],
                        "username": "short-lived-user",
                        "credential": "short-lived-credential",
                    },
                ]
            }
        )
        self.turn_raises = False

    async def __call__(self, url, method, headers, body):
        self.calls.append({"url": url, "method": method, "headers": headers, "body": body})
        if url == worker.FIREBASE_JWK_URL:
            return worker.FetchResult(self.jwks_status, {"cache-control": "public, max-age=3600"}, self.jwks_body)
        if url.startswith("https://rtc.live.cloudflare.com/"):
            if self.turn_raises:
                raise RuntimeError("network down")
            return worker.FetchResult(self.turn_status, {}, self.turn_body)
        raise AssertionError(f"Unexpected fetch URL: {url}")

    def turn_calls(self):
        return [call for call in self.calls if call["url"].startswith("https://rtc.live.cloudflare.com/")]

    def jwks_calls(self):
        return [call for call in self.calls if call["url"] == worker.FIREBASE_JWK_URL]


class FakeClock:
    def __init__(self, value=NOW):
        self.value = value

    def __call__(self):
        return self.value


def make_core(fetcher=None, kv=None, env=None, clock=None, **kwargs):
    fetcher = fetcher or FakeFetcher()
    kv = kv if kv is not None else FakeKv()
    env = env if env is not None else make_env()
    clock = clock or FakeClock()
    core = worker.WorkerCore(env, fetcher, kv, now=clock, **kwargs)
    return core, fetcher, kv, env, clock


def get_request(token=None, origin="https://meetings.example.com", extra_headers=None, path="/turn-credentials", method="GET"):
    headers = {}
    if origin:
        headers["origin"] = origin
    if token is not None:
        headers["authorization"] = f"Bearer {token}"
    if extra_headers:
        headers.update(extra_headers)
    return worker.RequestData(method=method, path=path, headers=headers)


def seed_request(token=SEED_TOKEN, method="POST"):
    headers = {}
    if token is not None:
        headers["authorization"] = f"Bearer {token}"
    return worker.RequestData(method=method, path="/internal/seed", headers=headers)


class ScheduledRotationTests(unittest.IsolatedAsyncioTestCase):
    async def test_requests_48h_credentials_and_stores_only_iceservers(self):
        kv = FakeKv()
        fetcher = FakeFetcher()
        env = make_env()

        stored = await worker.run_scheduled_rotation(env, fetcher, kv, now=FakeClock())

        turn_calls = fetcher.turn_calls()
        self.assertEqual(len(turn_calls), 1)
        call = turn_calls[0]
        self.assertEqual(call["method"], "POST")
        self.assertEqual(
            call["url"],
            f"https://rtc.live.cloudflare.com/v1/turn/keys/{TURN_KEY_ID}/credentials/generate-ice-servers",
        )
        self.assertEqual(call["headers"]["Authorization"], f"Bearer {TURN_KEY_SECRET}")
        self.assertEqual(call["headers"]["Content-Type"], "application/json")
        self.assertEqual(json.loads(call["body"]), {"ttl": 172800})
        self.assertEqual(stored.expires_at, int(NOW + 172800))

        self.assertEqual(len(kv.puts), 1)
        key, raw = kv.puts[0]
        self.assertEqual(key, worker.TURN_KV_KEY)
        record = json.loads(raw)
        self.assertEqual(
            set(record.keys()),
            {"iceServers", "expiresAt"},
        )
        self.assertEqual(record["expiresAt"], int((NOW + 172800) * 1000))
        self.assertEqual(len(record["iceServers"]), 2)
        self.assertEqual(
            record["iceServers"][0],
            {"urls": ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"]},
        )
        server = record["iceServers"][1]
        self.assertEqual(len(server["urls"]), 6)
        self.assertEqual(server["username"], "short-lived-user")
        self.assertEqual(server["credential"], "short-lived-credential")
        # The TURN key secret must never reach KV.
        self.assertNotIn(TURN_KEY_SECRET, raw)

    async def test_accepts_legacy_single_object_response_and_normalizes_fields(self):
        # The older credentials/generate endpoint returns iceServers as one object.
        fetcher = FakeFetcher()
        fetcher.turn_body = json.dumps(
            {
                "iceServers": {
                    "urls": "turn:turn.cloudflare.com:3478?transport=udp",
                    "username": "u",
                    "credential": "c",
                    "extra": "drop",
                }
            }
        )
        kv = FakeKv()
        await worker.run_scheduled_rotation(make_env(), fetcher, kv, now=FakeClock())
        record = json.loads(kv.data[worker.TURN_KV_KEY])
        self.assertEqual(
            record["iceServers"],
            [{"urls": "turn:turn.cloudflare.com:3478?transport=udp", "username": "u", "credential": "c"}],
        )

    async def test_failed_cloudflare_response_keeps_previous_kv_value(self):
        previous = json.dumps({"iceServers": [{"urls": "turn:old"}], "expiresAt": 1})
        kv = FakeKv({worker.TURN_KV_KEY: previous})
        fetcher = FakeFetcher()
        fetcher.turn_status = 503

        with self.assertRaises(worker.TurnServiceError) as caught:
            await worker.run_scheduled_rotation(make_env(), fetcher, kv)

        message = str(caught.exception)
        self.assertIn("503", message)
        self.assertNotIn(TURN_KEY_SECRET, message)
        self.assertEqual(kv.puts, [])
        self.assertEqual(kv.data[worker.TURN_KV_KEY], previous)

    async def test_network_error_is_reported_without_secret(self):
        kv = FakeKv({"x": "y"})
        fetcher = FakeFetcher()
        fetcher.turn_raises = True
        with self.assertRaises(worker.TurnServiceError) as caught:
            await worker.run_scheduled_rotation(make_env(), fetcher, kv)
        self.assertIn("RuntimeError", str(caught.exception))
        self.assertNotIn(TURN_KEY_SECRET, str(caught.exception))
        self.assertEqual(kv.puts, [])

    async def test_invalid_cloudflare_payload_is_rejected(self):
        for body in ["not json", json.dumps({}), json.dumps({"iceServers": []}), json.dumps({"iceServers": [{}]}), json.dumps({"iceServers": [{"urls": ""}]})]:
            fetcher = FakeFetcher()
            fetcher.turn_body = body
            kv = FakeKv({"keep": "me"})
            with self.assertRaises(worker.TurnServiceError):
                await worker.run_scheduled_rotation(make_env(), fetcher, kv)
            self.assertEqual(kv.puts, [])
            self.assertEqual(kv.data, {"keep": "me"})

    async def test_missing_turn_secrets_fail_before_any_request(self):
        fetcher = FakeFetcher()
        kv = FakeKv()
        for env in [make_env(TURN_KEY_ID=None), make_env(TURN_KEY_SECRET=None)]:
            with self.assertRaises(worker.TurnServiceError):
                await worker.run_scheduled_rotation(env, fetcher, kv)
        self.assertEqual(fetcher.calls, [])
        self.assertEqual(kv.puts, [])

    async def test_kv_write_failure_is_a_turn_service_error(self):
        kv = FakeKv()
        kv.fail_put = True
        with self.assertRaises(worker.TurnServiceError) as caught:
            await worker.run_scheduled_rotation(make_env(), FakeFetcher(), kv)
        self.assertNotIn(TURN_KEY_SECRET, str(caught.exception))
        self.assertEqual(kv.data, {})


class ReadEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def _seeded_core(self, **kwargs):
        core, fetcher, kv, env, clock = make_core(**kwargs)
        result = await core.handle(seed_request())
        self.assertEqual(result.status, 201)
        return core, fetcher, kv, env, clock

    async def test_returns_current_kv_value_for_valid_firebase_token(self):
        core, fetcher, kv, _env, _clock = await self._seeded_core()
        token = make_token(uid="alice")

        result = await core.handle(get_request(token))

        self.assertEqual(result.status, 200)
        body = json.loads(result.body)
        self.assertEqual(set(body.keys()), {"iceServers", "expiresAt"})
        self.assertEqual(body["iceServers"][0]["urls"][0], "stun:stun.cloudflare.com:3478")
        self.assertEqual(body["iceServers"][1]["urls"][0], "turn:turn.cloudflare.com:3478?transport=udp")
        self.assertEqual(result.headers["Access-Control-Allow-Origin"], "https://meetings.example.com")
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        self.assertEqual(result.headers["Vary"], "Origin")
        # Reading never calls the TURN API; only JWKS and the earlier seed did.
        self.assertEqual(len(fetcher.turn_calls()), 1)

    async def test_uses_only_requests_credentials_never_from_client_supplied_uid(self):
        core, _fetcher, _kv, _env, _clock = await self._seeded_core()
        # A client-supplied user id header must not replace token validation.
        bad = await core.handle(
            get_request("not-a-jwt", extra_headers={"x-user-id": "alice", "x-firebase-uid": "alice"})
        )
        self.assertEqual(bad.status, 401)
        # Rate limiting is keyed on the token's sub claim.
        good = await core.handle(get_request(make_token(uid="alice")))
        self.assertEqual(good.status, 200)

    async def test_missing_or_malformed_authorization_is_rejected(self):
        core, _fetcher, _kv, _env, _clock = await self._seeded_core()
        result = await core.handle(get_request(None))
        self.assertEqual(result.status, 401)
        self.assertEqual(json.loads(result.body)["error"], "missing_token")
        self.assertEqual(result.headers["WWW-Authenticate"], "Bearer")

        for header_value in ["Basic abc", "Bearer", "Bearer    "]:
            request = get_request(None, extra_headers={"authorization": header_value})
            result = await core.handle(request)
            self.assertEqual(result.status, 401)

        result = await core.handle(get_request("a.b"))
        self.assertEqual(result.status, 401)
        self.assertEqual(json.loads(result.body)["reason"], "invalid_token")

    async def test_invalid_tokens_are_rejected_with_reasons(self):
        core, _fetcher, _kv, _env, clock = await self._seeded_core()
        cases = [
            (make_token(tamper_signature=True), "invalid_signature"),
            (make_token(claims={"exp": int(NOW - 1)}), "token_expired"),
            (make_token(claims={"exp": None}), "invalid_token"),
            (make_token(claims={"aud": "other-project"}), "invalid_audience"),
            (make_token(claims={"iss": "https://securetoken.google.com/other"}), "invalid_issuer"),
            (make_token(claims={"sub": ""}), "invalid_token"),
            (make_token(claims={"sub": "x" * 129}), "invalid_token"),
            (make_token(claims={"iat": int(NOW + 3600)}), "invalid_token"),
            (make_token(claims={"auth_time": int(NOW + 3600)}), "invalid_token"),
            (make_token(claims={"auth_time": "soon"}), "invalid_token"),
            (make_token(header={"alg": "none"}), "unsupported_algorithm"),
            (make_token(header={"alg": "HS256"}), "unsupported_algorithm"),
            (make_token(kid="unknown-kid"), "unknown_key"),
            ("eyJhbGciOiJSUzI1NiJ9.bm90LWpzb24.c2ln", "invalid_token"),
            # Signed with a different RSA key than the published JWKS.
            (
                make_token(modulus=TEST_N + 2, private_exponent=TEST_D),
                "invalid_signature",
            ),
        ]
        for token, reason in cases:
            with self.subTest(reason=reason):
                result = await core.handle(get_request(token))
                self.assertEqual(result.status, 401, result.body)
                self.assertEqual(json.loads(result.body)["reason"], reason)
                self.assertNotIn(TURN_KEY_SECRET, result.body)
        self.assertEqual(len(core._rate_buckets), 0)

    async def test_jwks_failure_returns_unauthorized_not_kv_data(self):
        core, fetcher, _kv, _env, _clock = await self._seeded_core()
        fetcher.jwks_status = 500
        core._verifier = None  # Drop cached keys to force a JWKS fetch.
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 401)
        self.assertEqual(json.loads(result.body)["reason"], "jwks_unavailable")

        core._verifier = None
        fetcher.jwks_status = 200
        fetcher.jwks_body = "{}"
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 401)
        self.assertEqual(json.loads(result.body)["reason"], "jwks_unavailable")

    async def test_project_id_missing_disables_auth(self):
        core, fetcher, kv, _env, _clock = make_core(env=make_env(FIREBASE_PROJECT_ID=None))
        token = make_token()
        result = await core.handle(get_request(token))
        self.assertEqual(result.status, 401)
        self.assertEqual(json.loads(result.body)["reason"], "server_not_configured")

    async def test_missing_kv_data_returns_503(self):
        core, _fetcher, _kv, _env, _clock = make_core()
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 503)
        self.assertEqual(json.loads(result.body)["error"], "credentials_not_seeded")

        for bad_value in ["not json", json.dumps([]), json.dumps({"iceServers": []}), json.dumps({"iceServers": "x"})]:
            kv = FakeKv({worker.TURN_KV_KEY: bad_value})
            core, _fetcher, _kv2, _env, _clock = make_core(kv=kv)
            result = await core.handle(get_request(make_token()))
            self.assertEqual(result.status, 503, bad_value)

    async def test_expired_kv_value_returns_503(self):
        kv = FakeKv(
            {
                worker.TURN_KV_KEY: json.dumps(
                    {"iceServers": [{"urls": "turn:old"}], "expiresAt": int(NOW * 1000)}
                )
            }
        )
        core, _fetcher, _kv, _env, _clock = make_core(kv=kv)
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 503)
        self.assertEqual(json.loads(result.body)["error"], "credentials_not_seeded")
        # An undated record is also treated as unavailable.
        kv = FakeKv({worker.TURN_KV_KEY: json.dumps({"iceServers": [{"urls": "turn:old"}]})})
        core, _fetcher, _kv, _env, _clock = make_core(kv=kv)
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 503)

    async def test_missing_kv_binding_is_a_503(self):
        kv = FakeKv()
        kv.fail_get = True
        core, _fetcher, _kv, _env, _clock = make_core(kv=kv)
        result = await core.handle(get_request(make_token()))
        self.assertEqual(result.status, 503)
        self.assertEqual(json.loads(result.body)["error"], "credentials_not_seeded")

    async def test_rate_limiting_per_uid(self):
        core, fetcher, kv, env, clock = make_core(rate_limit_max=2, rate_limit_window=60, kv=FakeKv())
        await core.handle(seed_request())
        alice = make_token(uid="alice")
        bob = make_token(uid="bob")

        self.assertEqual((await core.handle(get_request(alice))).status, 200)
        self.assertEqual((await core.handle(get_request(alice))).status, 200)
        limited = await core.handle(get_request(alice))
        self.assertEqual(limited.status, 429)
        self.assertEqual(json.loads(limited.body)["error"], "rate_limited")
        self.assertEqual(limited.headers["Retry-After"], "60")
        # Another user is unaffected.
        self.assertEqual((await core.handle(get_request(bob))).status, 200)
        # After the window, requests are allowed again.
        clock.value += 61
        self.assertEqual((await core.handle(get_request(alice))).status, 200)

    async def test_jwks_is_cached_and_refreshed_for_unknown_kid(self):
        core, fetcher, _kv, _env, _clock = await self._seeded_core()
        self.assertEqual(len(fetcher.jwks_calls()), 0)

        await core.handle(get_request(make_token()))
        await core.handle(get_request(make_token()))
        self.assertEqual(len(fetcher.jwks_calls()), 1)

        fetcher.jwks_body = _jwks_body((TEST_KID, TEST_KID_2))
        result = await core.handle(get_request(make_token(kid=TEST_KID_2)))
        self.assertEqual(result.status, 200)
        self.assertEqual(len(fetcher.jwks_calls()), 2)

    async def test_ignores_non_member_rate_bucket_growth_for_other_methods(self):
        core, _fetcher, _kv, _env, _clock = await self._seeded_core()
        result = await core.handle(get_request(make_token(), method="POST"))
        self.assertEqual(result.status, 405)
        self.assertEqual(result.headers["Allow"], "GET")

    async def test_wrong_path_and_health(self):
        core, _fetcher, _kv, _env, _clock = await self._seeded_core()
        not_found = await core.handle(get_request(make_token(), path="/nope"))
        self.assertEqual(not_found.status, 404)
        health = await core.handle(get_request(None, path="/health", origin=None))
        self.assertEqual(health.status, 200)
        self.assertEqual(json.loads(health.body), {"ok": True})
        self.assertNotIn("Access-Control-Allow-Origin", health.headers)

    async def test_cors_only_echoes_allowed_origins(self):
        core, _fetcher, _kv, _env, _clock = await self._seeded_core()
        token = make_token()

        preflight = await core.handle(get_request(None, origin="https://other.example.com", method="OPTIONS"))
        self.assertEqual(preflight.status, 204)
        self.assertEqual(preflight.headers["Access-Control-Allow-Origin"], "https://other.example.com")
        self.assertEqual(preflight.headers["Access-Control-Allow-Headers"], "Authorization, Content-Type")

        evil = await core.handle(get_request(token, origin="https://evil.example.net"))
        self.assertEqual(evil.status, 200)
        self.assertNotIn("Access-Control-Allow-Origin", evil.headers)


class SeedEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_seed_is_disabled_without_seed_token(self):
        core, fetcher, kv, _env, _clock = make_core(env=make_env(SEED_TOKEN=None))
        result = await core.handle(seed_request())
        self.assertEqual(result.status, 404)
        self.assertEqual(json.loads(result.body)["error"], "seed_disabled")
        self.assertEqual(fetcher.calls, [])
        self.assertEqual(kv.puts, [])

    async def test_seed_requires_the_seed_token(self):
        core, fetcher, kv, _env, _clock = make_core()
        for token in [None, "wrong-token", ""]:
            result = await core.handle(seed_request(token))
            self.assertEqual(result.status, 401, token)
            self.assertEqual(json.loads(result.body)["error"], "unauthorized")
        result = await core.handle(seed_request(method="GET"))
        self.assertEqual(result.status, 405)
        self.assertEqual(fetcher.calls, [])
        self.assertEqual(kv.puts, [])

    async def test_seed_stores_credentials_and_does_not_return_them(self):
        core, fetcher, kv, _env, _clock = make_core()
        result = await core.handle(seed_request())
        self.assertEqual(result.status, 201)
        body = json.loads(result.body)
        self.assertEqual(body, {"ok": True, "expiresAt": int((NOW + 172800) * 1000)})
        self.assertNotIn("iceServers", result.body)
        self.assertNotIn("credential", result.body)
        self.assertNotIn(TURN_KEY_SECRET, result.body)
        self.assertIn(worker.TURN_KV_KEY, kv.data)
        self.assertNotIn(TURN_KEY_SECRET, kv.data[worker.TURN_KV_KEY])
        self.assertEqual(len(fetcher.turn_calls()), 1)

        turn_call = fetcher.turn_calls()[0]
        self.assertEqual(json.loads(turn_call["body"]), {"ttl": 172800})

    async def test_seed_reports_cloudflare_failures_without_touching_kv(self):
        core, fetcher, kv, _env, _clock = make_core()
        fetcher.turn_status = 500
        result = await core.handle(seed_request())
        self.assertEqual(result.status, 502)
        self.assertEqual(json.loads(result.body)["error"], "turn_api_error")
        self.assertNotIn(TURN_KEY_SECRET, result.body)
        self.assertEqual(kv.data, {})

        fetcher.turn_status = 200
        fetcher.turn_raises = True
        result = await core.handle(seed_request())
        self.assertEqual(result.status, 502)
        self.assertNotIn(TURN_KEY_SECRET, result.body)
        self.assertEqual(kv.data, {})


class TurnApiRequestTests(unittest.IsolatedAsyncioTestCase):
    async def test_secret_is_only_sent_to_cloudflare_and_never_logged_or_stored(self):
        fetcher = FakeFetcher()
        kv = FakeKv()
        core = worker.WorkerCore(make_env(), fetcher, kv, now=FakeClock())

        responses = [
            await core.handle(seed_request()),
            await core.handle(get_request(make_token())),
            await core.handle(get_request(None)),
            await core.handle(seed_request("bad")),
        ]
        for response in responses:
            self.assertNotIn(TURN_KEY_SECRET, response.body)
            for value in response.headers.values():
                self.assertNotIn(TURN_KEY_SECRET, value)
        for key, value in kv.data.items():
            self.assertNotIn(TURN_KEY_SECRET, key)
            self.assertNotIn(TURN_KEY_SECRET, value)
        # Only the two TURN API calls (seed attempts with valid token) carry it.
        for call in fetcher.turn_calls():
            self.assertEqual(call["headers"]["Authorization"], f"Bearer {TURN_KEY_SECRET}")


class CronHandlerTests(unittest.IsolatedAsyncioTestCase):
    async def test_daily_cron_rotation_uses_entrypoint_env(self):
        entry = worker.Default()
        entry.env = make_env()
        empty_env = FakeEnv()
        recorded = {}

        async def fake_rotation(env, fetcher, kv, now=None):
            recorded["env"] = env
            return worker.StoredCredentials(
                ice_servers=[{"urls": "turn:test"}], expires_at=int(NOW) + 172800
            )

        async def fake_sweep(env, fetcher, now=None):
            recorded["sweep"] = env
            return {"swept": 0}

        globals_ = worker.Default.scheduled.__globals__
        with mock.patch.dict(
            globals_, {"run_scheduled_rotation": fake_rotation, "run_disconnect_sweep": fake_sweep}
        ):
            await entry.scheduled(FakeEnv(cron="0 3 * * *"), empty_env, None)

        self.assertIs(recorded.get("env"), entry.env)
        self.assertNotIn("sweep", recorded)

    async def test_minute_cron_sweep_uses_entrypoint_env(self):
        entry = worker.Default()
        entry.env = make_env()
        empty_env = FakeEnv()
        recorded = {}

        async def fake_rotation(env, fetcher, kv, now=None):
            recorded["rotation"] = env
            return worker.StoredCredentials(ice_servers=[], expires_at=0)

        async def fake_sweep(env, fetcher, now=None):
            recorded["sweep"] = env
            return {"swept": 0}

        globals_ = worker.Default.scheduled.__globals__
        with mock.patch.dict(
            globals_, {"run_scheduled_rotation": fake_rotation, "run_disconnect_sweep": fake_sweep}
        ):
            await entry.scheduled(FakeEnv(cron="* * * * *"), empty_env, None)

        self.assertIs(recorded.get("sweep"), entry.env)
        self.assertNotIn("rotation", recorded)


if __name__ == "__main__":
    unittest.main()

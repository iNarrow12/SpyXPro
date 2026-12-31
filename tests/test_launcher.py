"""Unit tests for the root deployment launcher (main.py).

All subprocess calls, HTTP calls, and tool lookups are mocked. No real
deployment happens in these tests.
"""

import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("deploy_launcher", ROOT / "main.py")
launcher = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(launcher)

API_TOKEN = "cf-api-token-SECRET-abc123"
TURN_KEY_SECRET = "turn-key-SECRET-xyz789"
TURN_KEY_ID = "turn-key-id-123"
SEED_TOKEN = "seed-token-SECRET-456"
WORKER_URL = "https://turn-worker.example.workers.dev"
PROJECT_ID = "demo-project"
KV_ID = "kv1234567890abcdef1234567890abcd"

WRANGLER_TEMPLATE = """{
  // Worker config template with comments.
  "name": "turn-worker",
  "main": "src/main.py",
  "compatibility_date": "2026-12-22",
  "compatibility_flags": ["python_workers"],
  "vars": {
    "FIREBASE_PROJECT_ID": "REPLACE_WITH_FIREBASE_PROJECT_ID",
    "ALLOWED_ORIGINS": "REPLACE_WITH_FIREBASE_HOSTING_ORIGINS"
  },
  "kv_namespaces": [
    { "binding": "TURN_KV", "id": "REPLACE_WITH_KV_NAMESPACE_ID" }
  ],
  "triggers": {
    "crons": ["0 3 * * *", "* * * * *"]
  }
}
"""


def make_cred(*, kv_namespace_id="", seed_token=SEED_TOKEN, **overrides):
    cred = {
        "_comment": "local test credentials",
        "firebase": {
            "projectId": PROJECT_ID,
            "serviceAccountFile": "sa-key.json",
            "hosting": {
                "apiKey": "public-api-key",
                "authDomain": f"{PROJECT_ID}.firebaseapp.com",
                "storageBucket": f"{PROJECT_ID}.firebasestorage.app",
                "messagingSenderId": "123456789012",
                "appId": "1:123456789012:web:abcdefabcdefabcdef",
            },
        },
        "cloudflare": {
            "accountId": "cf-account-123",
            "apiToken": API_TOKEN,
            "workerName": "turn-worker",
            "workerUrl": WORKER_URL,
            "turnKeyId": TURN_KEY_ID,
            "turnKeySecret": TURN_KEY_SECRET,
            "kvNamespaceId": kv_namespace_id,
            "firebaseProjectId": PROJECT_ID,
            "allowedOrigins": f"https://{PROJECT_ID}.web.app/, https://{PROJECT_ID}.firebaseapp.com",
            "seedToken": seed_token,
        },
    }
    for dotted_key, value in overrides.items():
        section, key = dotted_key.split("__", 1)
        cred[section][key] = value
    return cred


def write_file(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_project(tmp: Path, cred=None, include_lockfile=True, include_cred=True) -> Path:
    write_file(tmp / "package.json", json.dumps({"name": "app", "scripts": {"build": "vite build"}}))
    if include_lockfile:
        write_file(tmp / "package-lock.json", json.dumps({"lockfileVersion": 3}))
    write_file(tmp / "index.html", "<html><body><div id=\"root\"></div></body></html>")
    write_file(tmp / "src" / "main.tsx", "console.log('hello')\n")
    write_file(tmp / "firebase.json", json.dumps({"hosting": {"public": "dist"}}))
    write_file(tmp / "firestore.rules", "rules_version = '2';\n")
    write_file(tmp / "cloudflare" / "turn-worker" / "src" / "main.py", "# worker source\n")
    write_file(tmp / "cloudflare" / "turn-worker" / "pyproject.toml", "[project]\nname = 'turn-worker'\n")
    write_file(tmp / "cloudflare" / "turn-worker" / "wrangler.jsonc", WRANGLER_TEMPLATE)
    write_file(
        tmp / "sa-key.json",
        json.dumps(
            {
                "type": "service_account",
                "project_id": PROJECT_ID,
                "client_email": f"api@{PROJECT_ID}.iam.gserviceaccount.com",
                "private_key": "-----BEGIN PRIVATE KEY-----\nFAKEKEYDATA\n-----END PRIVATE KEY-----\n",
            }
        ),
    )
    if include_cred:
        write_file(
            tmp / "cred.json",
            json.dumps(cred if cred is not None else make_cred(kv_namespace_id=KV_ID), indent=2),
        )
    return tmp


class FakeRunner:
    def __init__(self):
        self.calls = []
        self.rules = []
        self.default = launcher.CommandResult(0, "", "")
        self.on(["firebase", "login:list"], launcher.CommandResult(0, "Logged in as dev@example.com\n", ""))

    def on(self, matcher, result=None, exc=None):
        if isinstance(matcher, (list, tuple)):
            prefix = tuple(matcher)
            predicate = lambda args: tuple(args[: len(prefix)]) == prefix
        else:
            predicate = matcher
        self.rules.append((predicate, result, exc))
        return self

    def run(self, args, cwd, env=None, input_text=None):
        record = {
            "args": list(args),
            "cwd": Path(cwd),
            "env": dict(env) if env is not None else None,
            "input": input_text,
        }
        self.calls.append(record)
        for predicate, result, exc in self.rules:
            if predicate(record["args"]):
                if exc is not None:
                    raise exc
                if callable(result):
                    return result(record)
                return self.default if result is None else result
        return self.default

    def commands(self):
        return [call["args"] for call in self.calls if call["args"][:2] != ["firebase", "login:list"]]

    def find(self, *prefix):
        return [call for call in self.calls if tuple(call["args"][: len(prefix)]) == tuple(prefix)]


class FakePost:
    def __init__(self, status=201, body='{"ok": true}'):
        self.status = status
        self.body = body
        self.calls = []
        self.exc = None

    def __call__(self, url, headers, timeout):
        self.calls.append({"url": url, "headers": headers, "timeout": timeout})
        if self.exc is not None:
            raise self.exc
        return self.status, self.body


def run_launcher(root, runner=None, post=None, argv=None, which=None, environ=None):
    runner = runner or FakeRunner()
    post = post if post is not None else FakePost()
    out, err = io.StringIO(), io.StringIO()
    instance = launcher.Launcher(
        root=root,
        runner=runner,
        which=which or (lambda name: f"/fake/bin/{name}"),
        post=post,
        now=lambda: "2026-12-25T00:00:00Z",
        environ={"PATH": "/fake/bin", "KEEP_ME": "1"} if environ is None else environ,
    )
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = instance.run([] if argv is None else argv)
    return code, out.getvalue(), err.getvalue(), runner, post


def read_state(root: Path):
    state_path = root / ".deploy" / "state.json"
    return json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else None


class CliAndPreflightTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_rejects_arguments_without_touching_anything(self):
        make_project(self.root)
        code, out, err, runner, _post = run_launcher(self.root, argv=["deploy"])
        self.assertEqual(code, 2)
        self.assertIn("takes no command-line arguments", err)
        self.assertEqual(runner.calls, [])

    def test_missing_cred_json_is_a_clear_error(self):
        make_project(self.root, include_cred=False)
        code, _out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 1)
        self.assertIn("cred.json was not found", err)
        self.assertEqual(runner.calls, [])

    def test_invalid_cred_json_is_rejected(self):
        make_project(self.root, include_cred=False)
        write_file(self.root / "cred.json", "{ not json")
        code, _out, err, _runner, _post = run_launcher(self.root)
        self.assertEqual(code, 1)
        self.assertIn("not valid JSON", err)

    def test_placeholder_template_values_are_rejected_and_never_echoed(self):
        template = json.loads((ROOT / "cred.example.json").read_text(encoding="utf-8"))
        make_project(self.root, include_cred=False)
        write_file(self.root / "cred.json", json.dumps(template))
        code, out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 1)
        self.assertIn("Invalid cred.json", err)
        for field in [
            "firebase.projectId",
            "firebase.hosting.apiKey",
            "firebase.hosting.appId",
            "cloudflare.accountId",
            "cloudflare.apiToken",
            "cloudflare.workerUrl",
            "cloudflare.turnKeyId",
            "cloudflare.turnKeySecret",
            "cloudflare.firebaseProjectId",
            "cloudflare.allowedOrigins",
        ]:
            self.assertIn(field, err)
        self.assertNotIn("least-privilege-cloudflare-api-token", err + out)
        self.assertNotIn("your-cloudflare-turn-key-secret", err + out)
        self.assertEqual(runner.calls, [])

    def test_missing_sections_and_fields_are_listed(self):
        with self.assertRaises(launcher.LauncherError) as caught:
            launcher.validate_credentials({})
        message = str(caught.exception)
        self.assertIn("firebase.projectId is missing", message)
        self.assertIn("cloudflare.turnKeySecret is missing", message)

    def test_project_mismatch_and_bad_urls_are_rejected(self):
        cred = make_cred(
            cloudflare__firebaseProjectId="other-project",
            cloudflare__workerUrl="http://turn-worker.example.workers.dev",
            cloudflare__allowedOrigins="http://evil.example.com",
            cloudflare__workerName="Bad_Name",
        )
        with self.assertRaises(launcher.LauncherError) as caught:
            launcher.validate_credentials(cred)
        message = str(caught.exception)
        self.assertIn("cloudflare.firebaseProjectId must equal firebase.projectId", message)
        self.assertIn("cloudflare.workerUrl must be an https:// URL", message)
        self.assertIn("cloudflare.allowedOrigins must contain https:// origins", message)
        self.assertIn("cloudflare.workerName must use lowercase", message)

    def test_valid_config_is_normalized_and_localhost_dev_origin_is_allowed(self):
        cred = make_cred(cloudflare__allowedOrigins="https://a.example.com/, http://localhost:5173 ")
        config = launcher.validate_credentials(cred)
        self.assertEqual(config["cloudflare"]["allowedOrigins"], ["https://a.example.com", "http://localhost:5173"])
        self.assertEqual(config["cloudflare"]["workerUrl"], WORKER_URL)
        self.assertEqual(config["cloudflare"]["seedToken"], SEED_TOKEN)

    def test_missing_tools_are_reported_before_any_command(self):
        make_project(self.root)
        code, _out, err, runner, _post = run_launcher(
            self.root, which=lambda name: None if name == "uv" else f"/fake/bin/{name}"
        )
        self.assertEqual(code, 1)
        self.assertIn("Missing required tools", err)
        self.assertIn("uv", err)
        self.assertIn("docs.astral.sh/uv", err)
        self.assertEqual(runner.calls, [])

    def test_firebase_not_logged_in_stops_deployment(self):
        make_project(self.root)
        runner = FakeRunner()
        runner.rules = []
        runner.on(["firebase", "login:list"], launcher.CommandResult(1, "", "No authorized accounts"))
        code, _out, err, runner, post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("firebase login", err)
        self.assertEqual(runner.commands(), [])
        self.assertEqual(post.calls, [])
        self.assertIsNone(read_state(self.root))

    def test_missing_worker_files_are_reported(self):
        make_project(self.root)
        (self.root / "cloudflare" / "turn-worker" / "src" / "main.py").unlink()
        code, _out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 1)
        self.assertIn("Required project files are missing", err)
        self.assertEqual(runner.commands(), [])

    def test_runner_exception_is_converted_to_clear_error(self):
        make_project(self.root)
        runner = FakeRunner()
        runner.on(["uv", "run", "pywrangler", "deploy"], exc=FileNotFoundError("uv"))
        code, _out, err, _runner, _post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("Could not run uv", err)


class FullDeployTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        make_project(self.root, cred=make_cred(kv_namespace_id=KV_ID))

    def tearDown(self):
        self._tmp.cleanup()

    def test_first_deploy_runs_worker_secrets_seed_and_hosting_in_order(self):
        code, out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)

        commands = runner.commands()
        self.assertEqual(
            commands,
            [
                ["uv", "run", "pywrangler", "deploy"],
                ["npx", "--yes", "wrangler", "secret", "put", "TURN_KEY_ID"],
                ["npx", "--yes", "wrangler", "secret", "put", "TURN_KEY_SECRET"],
                ["npx", "--yes", "wrangler", "secret", "put", "SEED_TOKEN"],
                ["npx", "--yes", "wrangler", "secret", "put", "FIREBASE_SERVICE_ACCOUNT"],
                ["npm", "ci"],
                ["npm", "run", "build"],
                [
                    "firebase",
                    "deploy",
                    "--only",
                    "hosting,firestore:rules",
                    "--project",
                    PROJECT_ID,
                ],
            ],
        )

        # Worker deploy and secret commands run in the Worker directory with
        # the Cloudflare token and account id in the environment.
        worker_calls = runner.find("uv", "run", "pywrangler", "deploy") + runner.find("npx")
        self.assertEqual(len(worker_calls), 5)
        for call in worker_calls:
            self.assertEqual(call["cwd"], self.root / "cloudflare" / "turn-worker")
            self.assertEqual(call["env"]["CLOUDFLARE_API_TOKEN"], API_TOKEN)
            self.assertEqual(call["env"]["CLOUDFLARE_ACCOUNT_ID"], "cf-account-123")

        # Secret values go through stdin, never into arguments.
        secret_inputs = {call["args"][-1]: call["input"] for call in runner.find("npx")}
        self.assertEqual(
            {key: value for key, value in secret_inputs.items() if key != "FIREBASE_SERVICE_ACCOUNT"},
            {"TURN_KEY_ID": TURN_KEY_ID, "TURN_KEY_SECRET": TURN_KEY_SECRET, "SEED_TOKEN": SEED_TOKEN},
        )
        self.assertIn("client_email", secret_inputs["FIREBASE_SERVICE_ACCOUNT"])
        for call in worker_calls:
            for value in (API_TOKEN, TURN_KEY_SECRET, SEED_TOKEN, "FAKEKEYDATA"):
                self.assertNotIn(value, " ".join(call["args"]))

        # Build gets the public VITE_* values and the Worker endpoint URL.
        build_call = runner.find("npm", "run", "build")[0]
        self.assertEqual(build_call["env"]["VITE_FIREBASE_PROJECT_ID"], PROJECT_ID)
        self.assertEqual(build_call["env"]["VITE_FIREBASE_API_KEY"], "public-api-key")
        self.assertEqual(build_call["env"]["VITE_TURN_CONFIG_URL"], WORKER_URL + "/turn-credentials")
        self.assertEqual(build_call["env"]["VITE_API_BASE_URL"], WORKER_URL + "/api/v1")
        self.assertEqual(build_call["env"]["KEEP_ME"], "1")

        # Seed uses the protected endpoint with the seed token.
        self.assertEqual(len(post.calls), 1)
        seed_call = post.calls[0]
        self.assertEqual(seed_call["url"], WORKER_URL + "/internal/seed")
        self.assertEqual(seed_call["headers"]["Authorization"], f"Bearer {SEED_TOKEN}")

        # wrangler.jsonc was rendered with non-secret deploy values.
        rendered = (self.root / "cloudflare" / "turn-worker" / "wrangler.jsonc").read_text(encoding="utf-8")
        config = json.loads(rendered)
        self.assertEqual(config["kv_namespaces"], [{"binding": "TURN_KV", "id": KV_ID}])
        self.assertEqual(config["vars"]["FIREBASE_PROJECT_ID"], PROJECT_ID)
        self.assertEqual(
            config["vars"]["ALLOWED_ORIGINS"],
            f"https://{PROJECT_ID}.web.app,https://{PROJECT_ID}.firebaseapp.com",
        )
        self.assertEqual(config["vars"]["WORKER_URL"], WORKER_URL)
        self.assertEqual(config["triggers"]["crons"], ["0 3 * * *", "* * * * *"])
        self.assertNotIn("// Worker config template", rendered)
        self.assertNotIn(TURN_KEY_SECRET, rendered)
        self.assertNotIn(API_TOKEN, rendered)

        # State is recorded only with hashes and non-secret metadata.
        state = read_state(self.root)
        self.assertTrue(state["worker"]["seeded"])
        self.assertEqual(state["worker"]["kvNamespaceId"], KV_ID)
        self.assertEqual(state["worker"]["deployedAt"], "2026-12-25T00:00:00Z")
        self.assertEqual(state["hosting"]["projectId"], PROJECT_ID)
        self.assertEqual(len(state["worker"]["hash"]), 64)
        self.assertEqual(len(state["hosting"]["hash"]), 64)
        state_text = (self.root / ".deploy" / "state.json").read_text(encoding="utf-8")
        for secret in (API_TOKEN, TURN_KEY_SECRET, SEED_TOKEN, TURN_KEY_ID, "FAKEKEYDATA"):
            self.assertNotIn(secret, state_text)
            self.assertNotIn(secret, out + err)

    def test_second_run_without_changes_does_nothing(self):
        run_launcher(self.root)
        state_before = read_state(self.root)
        runner2 = FakeRunner()
        post2 = FakePost()
        code, out, err, runner2, post2 = run_launcher(self.root, runner=runner2, post=post2)
        self.assertEqual(code, 0, err)
        self.assertIn("Nothing changed", out)
        self.assertEqual(runner2.commands(), [])
        self.assertEqual(post2.calls, [])
        self.assertEqual(read_state(self.root), state_before)

    def test_frontend_change_deploys_only_hosting_and_rules(self):
        run_launcher(self.root)
        write_file(self.root / "src" / "main.tsx", "console.log('changed')\n")
        code, _out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(
            runner.commands(),
            [
                ["npm", "ci"],
                ["npm", "run", "build"],
                ["firebase", "deploy", "--only", "hosting,firestore:rules", "--project", PROJECT_ID],
            ],
        )
        self.assertEqual(post.calls, [])
        self.assertEqual(len(runner.find("uv")), 0)

    def test_worker_change_deploys_worker_and_secrets_but_not_hosting_or_seed(self):
        run_launcher(self.root)
        write_file(self.root / "cloudflare" / "turn-worker" / "src" / "main.py", "# changed worker\n")
        code, _out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(
            runner.commands(),
            [
                ["uv", "run", "pywrangler", "deploy"],
                ["npx", "--yes", "wrangler", "secret", "put", "TURN_KEY_ID"],
                ["npx", "--yes", "wrangler", "secret", "put", "TURN_KEY_SECRET"],
                ["npx", "--yes", "wrangler", "secret", "put", "SEED_TOKEN"],
                ["npx", "--yes", "wrangler", "secret", "put", "FIREBASE_SERVICE_ACCOUNT"],
            ],
        )
        self.assertEqual(post.calls, [])
        self.assertEqual(runner.find("npm"), [])
        self.assertEqual(runner.find("firebase", "deploy"), [])

    def test_changing_worker_vars_from_cred_triggers_worker_deploy(self):
        run_launcher(self.root)
        cred = make_cred(kv_namespace_id=KV_ID, cloudflare__allowedOrigins="https://new.example.com")
        write_file(self.root / "cred.json", json.dumps(cred))
        code, _out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(len(runner.find("uv", "run", "pywrangler", "deploy")), 1)
        self.assertEqual(runner.find("firebase", "deploy"), [])

    def test_missing_package_lock_uses_npm_install(self):
        (self.root / "package-lock.json").unlink()
        code, _out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(runner.find("npm", "install")[0]["args"], ["npm", "install"])

    def test_hosting_deploy_failure_keeps_worker_state_and_reports_redacted_output(self):
        runner = FakeRunner()
        runner.on(
            ["firebase", "deploy"],
            launcher.CommandResult(1, f"error: leaked {API_TOKEN}", "deploy failed"),
        )
        code, out, err, _runner, _post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("Deploying Firebase Hosting and Firestore rules failed (exit code 1)", err)
        self.assertNotIn(API_TOKEN, out + err)
        self.assertIn("***REDACTED***", err)
        state = read_state(self.root)
        self.assertIn("worker", state)
        self.assertTrue(state["worker"]["seeded"])
        self.assertNotIn("hosting", state)

    def test_worker_deploy_failure_records_nothing_further(self):
        runner = FakeRunner()
        runner.on(
            ["uv", "run", "pywrangler", "deploy"],
            launcher.CommandResult(1, "", f"auth failed for token {API_TOKEN}"),
        )
        code, out, err, runner, post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("Deploying the Cloudflare Worker failed (exit code 1)", err)
        self.assertNotIn(API_TOKEN, out + err)
        self.assertIsNone(read_state(self.root))
        self.assertEqual(runner.find("npx"), [])
        self.assertEqual(runner.find("npm"), [])
        self.assertEqual(post.calls, [])

    def test_secret_put_failure_stops_before_seeding_and_state(self):
        runner = FakeRunner()
        runner.on(
            ["npx", "--yes", "wrangler", "secret", "put", "TURN_KEY_SECRET"],
            launcher.CommandResult(1, "", f"bad secret {TURN_KEY_SECRET}"),
        )
        code, out, err, runner, post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("Setting the Worker secret TURN_KEY_SECRET failed", err)
        self.assertNotIn(TURN_KEY_SECRET, out + err)
        self.assertIsNone(read_state(self.root))
        self.assertEqual(post.calls, [])

    def test_seed_failure_retries_on_next_run_without_redeploying(self):
        post = FakePost(status=503, body=f"not seeded for token {SEED_TOKEN}")
        code, out, err, runner, post = run_launcher(self.root, post=post)
        self.assertEqual(code, 1)
        self.assertIn("Worker seed failed with HTTP 503", err)
        self.assertNotIn(SEED_TOKEN, out + err)
        state = read_state(self.root)
        self.assertFalse(state["worker"]["seeded"])
        self.assertNotIn("hosting", state)

        # Nothing changed in files, but the seed is still missing.
        runner2 = FakeRunner()
        post2 = FakePost()
        code, _out, err, runner2, post2 = run_launcher(self.root, runner=runner2, post=post2)
        self.assertEqual(code, 0, err)
        self.assertEqual(runner2.find("uv"), [])
        self.assertEqual(len(runner2.find("npx", "--yes", "wrangler", "secret", "put")), 4)
        self.assertEqual(len(post2.calls), 1)
        # Hosting was never deployed in the failed first run, so it is deployed now.
        self.assertEqual(len(runner2.find("firebase", "deploy")), 1)
        state = read_state(self.root)
        self.assertTrue(state["worker"]["seeded"])
        self.assertIn("hosting", state)

    def test_seed_endpoint_unreachable_is_a_clear_error(self):
        post = FakePost()
        post.exc = ConnectionError("refused")
        code, _out, err, _runner, _post = run_launcher(self.root, post=post)
        self.assertEqual(code, 1)
        self.assertIn("Could not reach the Worker seed endpoint", err)
        self.assertIn(WORKER_URL, err)

    def test_kv_namespace_is_created_and_saved_when_missing(self):
        make_project(self.root, cred=make_cred(kv_namespace_id=""))
        runner = FakeRunner()
        runner.on(
            ["npx", "--yes", "wrangler", "kv", "namespace", "create", "TURN_KV"],
            launcher.CommandResult(
                0,
                f'[[kv_namespaces]]\nbinding = "TURN_KV"\nid = "{KV_ID}"\n',
                "",
            ),
        )
        code, out, err, runner, _post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 0, err)
        cred_after = json.loads((self.root / "cred.json").read_text(encoding="utf-8"))
        self.assertEqual(cred_after["cloudflare"]["kvNamespaceId"], KV_ID)
        self.assertIn("Created the TURN_KV namespace", out)
        rendered = json.loads((self.root / "cloudflare" / "turn-worker" / "wrangler.jsonc").read_text(encoding="utf-8"))
        self.assertEqual(rendered["kv_namespaces"][0]["id"], KV_ID)
        self.assertEqual(read_state(self.root)["worker"]["kvNamespaceId"], KV_ID)
        # The generated id is not a secret, but the API token stays out of output.
        self.assertNotIn(API_TOKEN, out + err)

    def test_kv_namespace_creation_failure_is_reported(self):
        make_project(self.root, cred=make_cred(kv_namespace_id=""))
        runner = FakeRunner()
        runner.on(
            ["npx", "--yes", "wrangler", "kv", "namespace", "create", "TURN_KV"],
            launcher.CommandResult(1, "", "boom"),
        )
        code, _out, err, runner, post = run_launcher(self.root, runner=runner)
        self.assertEqual(code, 1)
        self.assertIn("Could not create the TURN_KV KV namespace", err)
        self.assertEqual(runner.find("uv"), [])
        self.assertEqual(post.calls, [])
        # cred.json is unchanged when the id cannot be determined.
        cred_after = json.loads((self.root / "cred.json").read_text(encoding="utf-8"))
        self.assertEqual(cred_after["cloudflare"]["kvNamespaceId"], "")

    def test_kv_namespace_without_id_is_reported(self):
        self.assertEqual(launcher.parse_kv_namespace_id("created namespace but no id here"), None)
        self.assertEqual(
            launcher.parse_kv_namespace_id(json.dumps({"kv_namespaces": [{"binding": "TURN_KV", "id": KV_ID}]})),
            KV_ID,
        )
        self.assertEqual(launcher.parse_kv_namespace_id(f'id = "{KV_ID}"'), KV_ID)

    def test_generated_seed_token_is_saved_in_cred_and_used_redacted(self):
        make_project(self.root, cred=make_cred(kv_namespace_id=KV_ID, seed_token=""))
        code, out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        cred_after = json.loads((self.root / "cred.json").read_text(encoding="utf-8"))
        generated = cred_after["cloudflare"]["seedToken"]
        self.assertGreaterEqual(len(generated), 32)
        self.assertNotIn(generated, out + err)
        seed_inputs = {call["args"][-1]: call["input"] for call in runner.find("npx")}
        self.assertEqual(seed_inputs["SEED_TOKEN"], generated)
        self.assertEqual(post.calls[0]["headers"]["Authorization"], f"Bearer {generated}")
        self.assertIn("Generated a new SEED_TOKEN", out)


    def test_service_account_file_is_uploaded_as_secret_and_redacted(self):
        private_key = "-----BEGIN PRIVATE KEY-----\nSECRETKEYDATA\n-----END PRIVATE KEY-----\n"
        write_file(
            self.root / "sa-key.json",
            json.dumps(
                {
                    "type": "service_account",
                    "project_id": PROJECT_ID,
                    "client_email": f"api@{PROJECT_ID}.iam.gserviceaccount.com",
                    "private_key": private_key,
                }
            ),
        )
        cred = make_cred(kv_namespace_id=KV_ID)
        cred["firebase"]["serviceAccountFile"] = "sa-key.json"
        write_file(self.root / "cred.json", json.dumps(cred))
        code, out, err, runner, _post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        secret_inputs = {call["args"][-1]: call["input"] for call in runner.find("npx")}
        self.assertEqual(
            secret_inputs["FIREBASE_SERVICE_ACCOUNT"],
            (self.root / "sa-key.json").read_text(encoding="utf-8"),
        )
        self.assertNotIn("SECRETKEYDATA", out + err)
        rendered = (self.root / "cloudflare" / "turn-worker" / "wrangler.jsonc").read_text(encoding="utf-8")
        self.assertNotIn("SECRETKEYDATA", rendered)
        state_text = (self.root / ".deploy" / "state.json").read_text(encoding="utf-8")
        self.assertNotIn("SECRETKEYDATA", state_text)

    def test_missing_service_account_file_fails_before_any_deploy(self):
        cred = make_cred(kv_namespace_id=KV_ID)
        cred["firebase"]["serviceAccountFile"] = "missing-key.json"
        write_file(self.root / "cred.json", json.dumps(cred))
        code, _out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 1)
        self.assertIn("serviceAccountFile", err)
        self.assertEqual(runner.commands(), [])
        self.assertEqual(post.calls, [])


class SecretChangeDetectionTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = make_project(Path(self._tmp.name))

    def tearDown(self):
        self._tmp.cleanup()

    def test_rotating_turn_secret_redeploys_worker_and_uploads_secrets(self):
        code, _out, err, _runner, _post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        cred = make_cred(kv_namespace_id=KV_ID, cloudflare__turnKeySecret="new-turn-SECRET-999")
        write_file(self.root / "cred.json", json.dumps(cred))
        code, out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(len(runner.find("uv", "run", "pywrangler", "deploy")), 1)
        secret_inputs = {
            call["args"][-1]: call["input"] for call in runner.find("npx", "--yes", "wrangler", "secret", "put")
        }
        self.assertEqual(secret_inputs["TURN_KEY_SECRET"], "new-turn-SECRET-999")
        self.assertNotIn("new-turn-SECRET-999", out + err)
        self.assertEqual(runner.find("firebase", "deploy"), [])
        self.assertEqual(post.calls, [])

    def test_changing_service_account_file_redeploys_worker(self):
        code, _out, err, _runner, _post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        sa = json.loads((self.root / "sa-key.json").read_text(encoding="utf-8"))
        sa["private_key"] = "-----BEGIN PRIVATE KEY-----\nROTATEDKEYDATA\n-----END PRIVATE KEY-----\n"
        write_file(self.root / "sa-key.json", json.dumps(sa))
        code, out, err, runner, post = run_launcher(self.root)
        self.assertEqual(code, 0, err)
        self.assertEqual(len(runner.find("uv", "run", "pywrangler", "deploy")), 1)
        self.assertNotIn("ROTATEDKEYDATA", out + err)
        state_text = (self.root / ".deploy" / "state.json").read_text(encoding="utf-8")
        self.assertNotIn("ROTATEDKEYDATA", state_text)
        self.assertEqual(runner.find("firebase", "deploy"), [])
        self.assertEqual(post.calls, [])


class HelperTests(unittest.TestCase):
    def test_strip_jsonc_removes_comments_but_keeps_strings(self):
        text = '{\n  // comment\n  "url": "https://example.com/a//b",\n  "x": 1 // trailing\n}\n'
        stripped = launcher.strip_jsonc(text)
        data = json.loads(stripped)
        self.assertEqual(data, {"url": "https://example.com/a//b", "x": 1})

    def test_render_worker_config_fills_values_and_preserves_cron(self):
        config = launcher.validate_credentials(make_cred(kv_namespace_id=KV_ID))
        rendered = launcher.render_worker_config(WRANGLER_TEMPLATE, config, KV_ID)
        data = json.loads(rendered)
        self.assertEqual(data["name"], "turn-worker")
        self.assertEqual(data["main"], "src/main.py")
        self.assertIn("python_workers", data["compatibility_flags"])
        self.assertEqual(data["vars"]["FIREBASE_PROJECT_ID"], PROJECT_ID)
        self.assertEqual(data["kv_namespaces"], [{"binding": "TURN_KV", "id": KV_ID}])
        self.assertEqual(data["vars"]["WORKER_URL"], WORKER_URL)
        self.assertEqual(data["triggers"]["crons"], ["0 3 * * *", "* * * * *"])
        # Rendering is idempotent.
        self.assertEqual(launcher.render_worker_config(rendered, config, KV_ID), rendered)

    def test_redact_text_replaces_all_secret_occurrences(self):
        text = "token=abc123 and again abc123 plus other"
        self.assertEqual(
            launcher.redact_text(text, ["abc123", "", "nomatch"]),
            "token=***REDACTED*** and again ***REDACTED*** plus other",
        )

    def test_change_detection_hash_ignores_cache_files_and_tracks_config(self):
        with tempfile.TemporaryDirectory() as tmp_name:
            root = make_project(Path(tmp_name))
            config = launcher.validate_credentials(make_cred(kv_namespace_id=KV_ID))
            first = launcher.compute_worker_hash(root, config)
            first_app = launcher.compute_app_hash(root, config)
            write_file(root / "cloudflare" / "turn-worker" / "src" / "__pycache__" / "main.cpython-315.pyc", "x")
            self.assertEqual(launcher.compute_worker_hash(root, config), first)
            self.assertEqual(launcher.compute_app_hash(root, config), first_app)

            # Non-secret Worker config values change the Worker hash only.
            other = launcher.validate_credentials(
                make_cred(kv_namespace_id=KV_ID, cloudflare__allowedOrigins="https://new.example.com")
            )
            self.assertNotEqual(launcher.compute_worker_hash(root, other), first)
            self.assertEqual(launcher.compute_app_hash(root, other), first_app)

            # Rendering wrangler.jsonc does not change the Worker hash.
            rendered = launcher.render_worker_config(WRANGLER_TEMPLATE, config, KV_ID)
            write_file(root / "cloudflare" / "turn-worker" / "wrangler.jsonc", rendered)
            self.assertEqual(launcher.compute_worker_hash(root, config), first)

            # Worker URL changes both hashes (the app uses it and the Worker returns it in API responses).
            new_url = launcher.validate_credentials(make_cred(kv_namespace_id=KV_ID, cloudflare__workerUrl="https://w2.example.workers.dev"))
            self.assertNotEqual(launcher.compute_worker_hash(root, new_url), first)
            self.assertNotEqual(launcher.compute_app_hash(root, new_url), first_app)

            write_file(root / "src" / "main.tsx", "changed")
            self.assertNotEqual(launcher.compute_app_hash(root, config), first_app)
            self.assertEqual(launcher.compute_worker_hash(root, config), first)


if __name__ == "__main__":
    unittest.main()

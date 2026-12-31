#!/usr/bin/env python3
"""Local, no-argument deployment launcher for Firebase Video Meetings.

Usage (from the project root):

    python main.py

This file is NOT the Cloudflare Worker. The Worker code lives in
``cloudflare/turn-worker/src/main.py`` and runs on Cloudflare. This launcher
runs on your computer and deploys changed targets:

1. Cloudflare Worker (via ``uv run pywrangler deploy``) when Worker inputs or
   non-secret Worker settings change, or when the KV store still needs its
   first seed. It sets Worker secrets (``TURN_KEY_ID``, ``TURN_KEY_SECRET``,
   ``SEED_TOKEN``) and seeds ``TURN_KV`` through the protected seed endpoint.
2. Firebase Hosting and Firestore rules (via the Firebase CLI) when frontend
   or Firebase inputs change. Firebase CLI local sign-in is used; no Firebase
   service-account key is stored here.

Deployment state is saved in ``.deploy/state.json`` only after each target
succeeds. Secrets are read from ``cred.json`` (never committed). Commands run
with argument arrays (no shell), captured output is redacted before printing,
and secret values are never written to logs or state.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional

PROJECT_ROOT = Path(__file__).resolve().parent
CRED_FILE = "cred.json"
STATE_FILE = Path(".deploy") / "state.json"
WORKER_DIR = Path("cloudflare") / "turn-worker"
WORKER_MAIN = WORKER_DIR / "src" / "main.py"
WORKER_CONFIG = WORKER_DIR / "wrangler.jsonc"

APP_INPUT_FILES = [
    "index.html",
    "package.json",
    "package-lock.json",
    "vite.config.ts",
    "vitest.rules.config.ts",
    "tsconfig.json",
    "eslint.config.js",
    "firebase.json",
    "firestore.rules",
    "firestore.indexes.json",
    ".env.example",
]
APP_INPUT_DIRS = ["src", "public", "rules-tests"]
WORKER_INPUT_FILES = [
    "cloudflare/turn-worker/pyproject.toml",
]
WORKER_INPUT_DIRS = ["cloudflare/turn-worker/src"]

REQUIRED_TOOLS = {
    "node": "Install Node.js from https://nodejs.org (npm and npx ship with it).",
    "npm": "Install Node.js from https://nodejs.org (npm and npx ship with it).",
    "npx": "Install Node.js from https://nodejs.org (npm and npx ship with it).",
    "uv": "Install uv from https://docs.astral.sh/uv/ (runs pywrangler for the Python Worker).",
    "firebase": "Install the Firebase CLI: npm install -g firebase-tools",
}

_PLACEHOLDER_PREFIXES = ("your-", "REPLACE_WITH", "least-privilege")
_PLACEHOLDER_EXACT = {
    "public-web-api-key",
    "000000000000",
    "1:000000000000:web:0000000000000000000000",
    "https://turn-worker.your-subdomain.workers.dev",
}
_PLACEHOLDER_SUBSTRINGS = ("your-firebase-project-id", "your-subdomain", "your-cloudflare")
_WORKER_NAME_PATTERN = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
_WORKER_URL_PATTERN = re.compile(r"^https://[A-Za-z0-9.-]+(:\d+)?(/[A-Za-z0-9._~/-]*)?$")
_KV_ID_PATTERN = re.compile(r"""["']?id["']?\s*[:=]\s*["']([A-Za-z0-9_-]{16,64})["']""")


class LauncherError(Exception):
    """A clear, user-facing deployment error."""


@dataclass
class CommandResult:
    returncode: int
    stdout: str = ""
    stderr: str = ""


class SubprocessRunner:
    """Runs commands with argument arrays (never a shell)."""

    def run(
        self,
        args: list[str],
        cwd: Path,
        env: Optional[dict[str, str]] = None,
        input_text: Optional[str] = None,
    ) -> CommandResult:
        if os.name == "nt":
            # On Windows, npm, npx and firebase are .CMD files. CreateProcess needs the
            # resolved path (with extension) to start them without a shell.
            resolved = shutil.which(args[0])
            if resolved:
                args = [resolved, *args[1:]]
        try:
            completed = subprocess.run(
                args,
                cwd=str(cwd),
                env=env,
                input=input_text,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                shell=False,
                check=False,
            )
        except FileNotFoundError:
            return CommandResult(127, "", f"Command not found: {args[0]}")
        except OSError as exc:
            return CommandResult(126, "", f"Could not run {args[0]}: {type(exc).__name__}")
        return CommandResult(completed.returncode, completed.stdout or "", completed.stderr or "")


def redact_text(text: str, secret_values: list[str]) -> str:
    """Replaces every known secret value in text with a marker."""
    result = str(text)
    for secret in secret_values:
        if secret:
            result = result.replace(secret, "***REDACTED***")
    return result


# ---------------------------------------------------------------------------
# Credentials
# ---------------------------------------------------------------------------


def _is_placeholder(value: Any) -> bool:
    if not isinstance(value, str):
        return True
    text = value.strip()
    if not text:
        return True
    if text in _PLACEHOLDER_EXACT:
        return True
    if any(text.startswith(prefix) for prefix in _PLACEHOLDER_PREFIXES):
        return True
    return any(marker in text for marker in _PLACEHOLDER_SUBSTRINGS)


def load_credentials(root: Path) -> dict[str, Any]:
    path = root / CRED_FILE
    if not path.is_file():
        raise LauncherError(
            "cred.json was not found. Copy cred.example.json to cred.json and fill in your values."
        )
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise LauncherError("cred.json is not valid JSON. Fix the file and try again.") from None
    if not isinstance(raw, dict):
        raise LauncherError("cred.json must contain a JSON object.")
    return raw


def save_credentials(root: Path, raw: dict[str, Any]) -> None:
    path = root / CRED_FILE
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(raw, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def validate_credentials(raw: dict[str, Any]) -> dict[str, Any]:
    """Validates cred.json and returns a normalized config. Never echoes secrets."""
    problems: list[str] = []

    firebase_raw = raw.get("firebase") if isinstance(raw.get("firebase"), dict) else {}
    hosting_raw = (
        firebase_raw.get("hosting") if isinstance(firebase_raw.get("hosting"), dict) else {}
    )
    cloudflare_raw = raw.get("cloudflare") if isinstance(raw.get("cloudflare"), dict) else {}

    def require(section: dict[str, Any], section_name: str, key: str, label: str) -> str:
        value = section.get(key)
        if not isinstance(value, str) or not value.strip():
            problems.append(f"{label} is missing.")
            return ""
        if _is_placeholder(value):
            problems.append(f"{label} still has the example placeholder value.")
            return ""
        return value.strip()

    project_id = require(firebase_raw, "firebase", "projectId", "firebase.projectId")
    hosting = {
        "apiKey": require(hosting_raw, "firebase.hosting", "apiKey", "firebase.hosting.apiKey"),
        "authDomain": require(hosting_raw, "firebase.hosting", "authDomain", "firebase.hosting.authDomain"),
        "storageBucket": require(
            hosting_raw, "firebase.hosting", "storageBucket", "firebase.hosting.storageBucket"
        ),
        "messagingSenderId": require(
            hosting_raw, "firebase.hosting", "messagingSenderId", "firebase.hosting.messagingSenderId"
        ),
        "appId": require(hosting_raw, "firebase.hosting", "appId", "firebase.hosting.appId"),
    }

    account_id = require(cloudflare_raw, "cloudflare", "accountId", "cloudflare.accountId")
    api_token = require(cloudflare_raw, "cloudflare", "apiToken", "cloudflare.apiToken")
    worker_name = require(cloudflare_raw, "cloudflare", "workerName", "cloudflare.workerName")
    worker_url = require(cloudflare_raw, "cloudflare", "workerUrl", "cloudflare.workerUrl")
    turn_key_id = require(cloudflare_raw, "cloudflare", "turnKeyId", "cloudflare.turnKeyId")
    turn_key_secret = require(cloudflare_raw, "cloudflare", "turnKeySecret", "cloudflare.turnKeySecret")
    cf_project_id = require(
        cloudflare_raw, "cloudflare", "firebaseProjectId", "cloudflare.firebaseProjectId"
    )
    origins_raw = require(cloudflare_raw, "cloudflare", "allowedOrigins", "cloudflare.allowedOrigins")

    if worker_name and not _WORKER_NAME_PATTERN.match(worker_name):
        problems.append("cloudflare.workerName must use lowercase letters, digits, and hyphens.")
    if worker_url and not _WORKER_URL_PATTERN.match(worker_url):
        problems.append("cloudflare.workerUrl must be an https:// URL of the deployed Worker.")
    if project_id and cf_project_id and project_id != cf_project_id:
        problems.append(
            "cloudflare.firebaseProjectId must equal firebase.projectId (the Worker verifies ID tokens for that project)."
        )

    allowed_origins: list[str] = []
    if origins_raw:
        for item in origins_raw.split(","):
            origin = item.strip().rstrip("/")
            if not origin:
                continue
            if not (
                origin.startswith("https://")
                or origin.startswith("http://localhost")
                or origin.startswith("http://127.0.0.1")
            ):
                problems.append(
                    "cloudflare.allowedOrigins must contain https:// origins (localhost/127.0.0.1 http is allowed for development)."
                )
            allowed_origins.append(origin)
        if not allowed_origins:
            problems.append("cloudflare.allowedOrigins must list at least one origin.")

    kv_namespace_id = cloudflare_raw.get("kvNamespaceId")
    kv_namespace_id = kv_namespace_id.strip() if isinstance(kv_namespace_id, str) else ""
    seed_token = cloudflare_raw.get("seedToken")
    seed_token = seed_token.strip() if isinstance(seed_token, str) else ""
    if seed_token and _is_placeholder(seed_token):
        problems.append("cloudflare.seedToken still has a placeholder value. Leave it empty to generate one.")

    if problems:
        lines = "\n".join(f" - {problem}" for problem in problems)
        raise LauncherError(f"Invalid cred.json:\n{lines}")

    service_account_file = firebase_raw.get("serviceAccountFile")
    service_account_file = service_account_file.strip() if isinstance(service_account_file, str) else ""
    if service_account_file and _is_placeholder(service_account_file):
        service_account_file = ""

    return {
        "firebase": {
            "projectId": project_id,
            "hosting": hosting,
            "serviceAccountFile": service_account_file,
        },
        "cloudflare": {
            "accountId": account_id,
            "apiToken": api_token,
            "workerName": worker_name,
            "workerUrl": worker_url.rstrip("/"),
            "turnKeyId": turn_key_id,
            "turnKeySecret": turn_key_secret,
            "kvNamespaceId": kv_namespace_id,
            "firebaseProjectId": cf_project_id,
            "allowedOrigins": allowed_origins,
            "seedToken": seed_token,
        },
    }


# ---------------------------------------------------------------------------
# Worker config helpers
# ---------------------------------------------------------------------------


def strip_jsonc(text: str) -> str:
    """Removes // line comments outside JSON strings."""
    lines: list[str] = []
    for line in text.splitlines():
        in_string = False
        escaped = False
        cut = len(line)
        for index, char in enumerate(line):
            if escaped:
                escaped = False
                continue
            if in_string and char == "\\":
                escaped = True
                continue
            if char == '"':
                in_string = not in_string
                continue
            if not in_string and char == "/" and index + 1 < len(line) and line[index + 1] == "/":
                cut = index
                break
        lines.append(line[:cut])
    return "\n".join(lines)


def render_worker_config(template_text: str, config: dict[str, Any], kv_namespace_id: str) -> str:
    """Fills non-secret deploy values into the Worker's wrangler config."""
    data = json.loads(strip_jsonc(template_text))
    if not isinstance(data, dict):
        raise LauncherError("cloudflare/turn-worker/wrangler.jsonc must contain a JSON object.")
    cloudflare = config["cloudflare"]
    data["name"] = cloudflare["workerName"]
    data["main"] = "src/main.py"
    flags = data.get("compatibility_flags")
    if not isinstance(flags, list):
        flags = []
    if "python_workers" not in flags:
        flags.append("python_workers")
    data["compatibility_flags"] = flags
    variables = data.get("vars") if isinstance(data.get("vars"), dict) else {}
    variables["FIREBASE_PROJECT_ID"] = cloudflare["firebaseProjectId"]
    variables["ALLOWED_ORIGINS"] = ",".join(cloudflare["allowedOrigins"])
    variables["WORKER_URL"] = cloudflare["workerUrl"]
    data["vars"] = variables
    data["kv_namespaces"] = [{"binding": "TURN_KV", "id": kv_namespace_id}]
    triggers = data.get("triggers") if isinstance(data.get("triggers"), dict) else {}
    crons = triggers.get("crons") if isinstance(triggers.get("crons"), list) else []
    for expression in ("0 3 * * *", "* * * * *"):
        if expression not in crons:
            crons.append(expression)
    triggers["crons"] = crons
    data["triggers"] = triggers
    return json.dumps(data, indent=2) + "\n"


def parse_kv_namespace_id(output: str) -> Optional[str]:
    """Extracts a KV namespace id from wrangler's JSON or TOML-style output."""
    text = (output or "").strip()
    try:
        data = json.loads(text)
        found = _find_id_in_json(data)
        if found:
            return found
    except ValueError:
        pass
    match = _KV_ID_PATTERN.search(text)
    return match.group(1) if match else None


def _find_id_in_json(value: Any) -> Optional[str]:
    if isinstance(value, dict):
        candidate = value.get("id")
        if isinstance(candidate, str) and re.fullmatch(r"[A-Za-z0-9_-]{16,64}", candidate):
            return candidate
        for item in value.values():
            found = _find_id_in_json(item)
            if found:
                return found
    elif isinstance(value, list):
        for item in value:
            found = _find_id_in_json(item)
            if found:
                return found
    return None


# ---------------------------------------------------------------------------
# Change detection
# ---------------------------------------------------------------------------


def _iter_input_files(root: Path, files: list[str], directories: list[str]) -> list[Path]:
    collected: list[Path] = []
    for name in files:
        path = root / name
        if path.is_file():
            collected.append(path)
    for name in directories:
        base = root / name
        if base.is_dir():
            for path in base.rglob("*"):
                if not path.is_file():
                    continue
                if "__pycache__" in path.parts or path.suffix == ".pyc":
                    continue
                collected.append(path)
    unique = {path.resolve(): path for path in collected}
    return sorted(unique.values(), key=lambda path: path.relative_to(root).as_posix())


def compute_tree_hash(
    root: Path,
    files: list[str],
    directories: list[str],
    extra: list[str] | tuple[str, ...] = (),
) -> str:
    digest = hashlib.sha256()
    for path in _iter_input_files(root, files, directories):
        relative = path.relative_to(root).as_posix()
        digest.update(relative.encode("utf-8") + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
        digest.update(b"\n")
    for item in extra:
        digest.update(b"config\0" + str(item).encode("utf-8") + b"\n")
    return digest.hexdigest()


def compute_worker_hash(root: Path, config: dict[str, Any]) -> str:
    """Hashes Worker sources plus the effective (non-secret) Worker config.

    wrangler.jsonc is normalized before hashing so that filling in the
    non-secret deploy values, or removing comments, does not cause an extra
    deploy. The KV namespace id is ignored because it does not change behavior.
    """
    cloudflare = config["cloudflare"]
    firebase = config["firebase"]
    config_path = root / WORKER_CONFIG
    normalized_config = ""
    if config_path.is_file():
        template_text = config_path.read_text(encoding="utf-8")
        try:
            data = json.loads(strip_jsonc(template_text))
        except ValueError:
            data = None
        if isinstance(data, dict):
            data["name"] = cloudflare["workerName"]
            data["main"] = "src/main.py"
            variables = data.get("vars") if isinstance(data.get("vars"), dict) else {}
            variables["FIREBASE_PROJECT_ID"] = cloudflare["firebaseProjectId"]
            variables["ALLOWED_ORIGINS"] = ",".join(cloudflare["allowedOrigins"])
            variables["WORKER_URL"] = cloudflare["workerUrl"]
            data["vars"] = variables
            data["kv_namespaces"] = [{"binding": "TURN_KV", "id": "IGNORED_IN_HASH"}]
            normalized_config = json.dumps(data, sort_keys=True)
        else:
            normalized_config = template_text
    # Secret values are hashed (never stored or printed) so rotating the TURN
    # key, the seed token, or the service-account key triggers an upload.
    service_account_hash = "missing"
    relative = firebase.get("serviceAccountFile") or ""
    if relative:
        path = Path(relative)
        if not path.is_absolute():
            path = root / path
        try:
            service_account_hash = hashlib.sha256(path.read_bytes()).hexdigest()
        except OSError:
            service_account_hash = "missing"
    secret_digests = [
        "turnKeyId:" + hashlib.sha256((cloudflare.get("turnKeyId") or "").encode("utf-8")).hexdigest(),
        "turnKeySecret:" + hashlib.sha256((cloudflare.get("turnKeySecret") or "").encode("utf-8")).hexdigest(),
        "seedToken:" + hashlib.sha256((cloudflare.get("seedToken") or "").encode("utf-8")).hexdigest(),
        "serviceAccount:" + service_account_hash,
    ]
    extra = [normalized_config, *secret_digests]
    return compute_tree_hash(root, WORKER_INPUT_FILES, WORKER_INPUT_DIRS, extra)


def compute_app_hash(root: Path, config: dict[str, Any]) -> str:
    firebase = config["firebase"]
    cloudflare = config["cloudflare"]
    extra = [
        firebase["projectId"],
        firebase["hosting"]["apiKey"],
        firebase["hosting"]["authDomain"],
        firebase["hosting"]["storageBucket"],
        firebase["hosting"]["messagingSenderId"],
        firebase["hosting"]["appId"],
        cloudflare["workerUrl"],
    ]
    return compute_tree_hash(root, APP_INPUT_FILES, APP_INPUT_DIRS, extra)


# ---------------------------------------------------------------------------
# External HTTP helpers
# ---------------------------------------------------------------------------


def http_post(url: str, headers: dict[str, str], timeout: float = 30.0) -> tuple[int, str]:
    # Cloudflare's edge rejects Python's default user agent (error 1010).
    request_headers = {"User-Agent": "webrtc-zoom-launcher/1.0", **headers}
    request = urllib.request.Request(url, data=b"", headers=request_headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return int(response.status), response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read().decode("utf-8", errors="replace")
        except Exception:
            body = ""
        return int(exc.code), body


# ---------------------------------------------------------------------------
# Launcher
# ---------------------------------------------------------------------------


class Launcher:
    def __init__(
        self,
        root: Path = PROJECT_ROOT,
        runner: Any = None,
        which: Optional[Callable[[str], Optional[str]]] = None,
        post: Optional[Callable[[str, dict[str, str], float], tuple[int, str]]] = None,
        now: Optional[Callable[[], str]] = None,
        environ: Optional[dict[str, str]] = None,
    ) -> None:
        self.root = Path(root)
        self.runner = runner or SubprocessRunner()
        self.which = which or shutil.which
        self.post = post or http_post
        self.now = now or (lambda: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
        self.environ = dict(os.environ if environ is None else environ)
        self.state_path = self.root / STATE_FILE
        self.secrets: list[str] = []

    # -- output and secrets ------------------------------------------------

    def redact(self, text: str) -> str:
        return redact_text(str(text), self.secrets)

    def _print(self, message: str) -> None:
        print(self.redact(message))

    def _register_secrets(self, config: dict[str, Any]) -> None:
        cloudflare = config["cloudflare"]
        for value in (
            cloudflare.get("apiToken"),
            cloudflare.get("turnKeySecret"),
            cloudflare.get("seedToken"),
            cloudflare.get("turnKeyId"),
        ):
            if isinstance(value, str) and value and value not in self.secrets:
                self.secrets.append(value)

    # -- state -------------------------------------------------------------

    def load_state(self) -> dict[str, Any]:
        if not self.state_path.is_file():
            return {}
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def save_state(self, state: dict[str, Any]) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.state_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        temporary.replace(self.state_path)

    # -- preflight ---------------------------------------------------------

    def _uv_fallback(self) -> Optional[str]:
        """Finds uv installed by pip --user (its Scripts folder is often not on PATH)."""
        candidates: list[Path] = []
        appdata = self.environ.get("APPDATA")
        if appdata:
            version = f"Python{sys.version_info.major}{sys.version_info.minor}"
            candidates.append(Path(appdata) / "Python" / version / "Scripts" / "uv.exe")
            candidates.append(Path(appdata) / "Python" / "Scripts" / "uv.exe")
        candidates.append(Path.home() / ".local" / "bin" / "uv")
        candidates.append(Path.home() / ".local" / "bin" / "uv.exe")
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate)
        return None

    def check_tools(self) -> None:
        missing = [
            name
            for name in REQUIRED_TOOLS
            if not self.which(name) and not (name == "uv" and self._uv_fallback())
        ]
        if missing:
            details = "\n".join(f" - {name}: {REQUIRED_TOOLS[name]}" for name in missing)
            raise LauncherError(f"Missing required tools:\n{details}")

    def check_firebase_auth(self) -> None:
        result = self.run_capture(
            [self.tool("firebase"), "login:list"],
            cwd=self.root,
            env=self.environ,
            show_command=False,
        )
        combined = f"{result.stdout}\n{result.stderr}"
        if result.returncode != 0 or "Logged in as" not in combined:
            raise LauncherError(
                "The Firebase CLI is not signed in. Run `firebase login` in a terminal, then run `python main.py` again."
            )

    def tool(self, name: str) -> str:
        if name == "uv" and not self.which("uv"):
            fallback = self._uv_fallback()
            if fallback:
                return fallback
        return name

    # -- command execution -------------------------------------------------

    def run_capture(
        self,
        args: list[str],
        cwd: Path,
        env: Optional[dict[str, str]] = None,
        input_text: Optional[str] = None,
        show_command: bool = True,
    ) -> CommandResult:
        if any(ord(char) < 32 for arg in args for char in arg):
            raise LauncherError("Refusing to run a command with control characters.")
        if show_command:
            self._print(f"$ {' '.join(args)}")
        try:
            if input_text is None:
                return self.runner.run(args, cwd, env, None)
            return self.runner.run(args, cwd, env, input_text)
        except LauncherError:
            raise
        except Exception as exc:
            raise LauncherError(
                f"Could not run {args[0]}: {type(exc).__name__}. Is it installed and on PATH?"
            ) from None

    def run_checked(
        self,
        args: list[str],
        cwd: Path,
        description: str,
        env: Optional[dict[str, str]] = None,
        input_text: Optional[str] = None,
    ) -> CommandResult:
        result = self.run_capture(args, cwd=cwd, env=env, input_text=input_text)
        if result.returncode != 0:
            output = self._output_tail(result)
            detail = f"\n{output}" if output else ""
            raise LauncherError(f"{description} failed (exit code {result.returncode}).{detail}")
        if result.stdout.strip():
            self._print(self._tail(result.stdout).rstrip())
        return result

    def _tail(self, text: str, limit: int = 1500) -> str:
        clean = text.strip()
        if len(clean) <= limit:
            return clean
        return clean[-limit:]

    def _output_tail(self, result: CommandResult) -> str:
        combined = "\n".join(part for part in (result.stdout.strip(), result.stderr.strip()) if part)
        return self.redact(self._tail(combined))

    # -- environment for subprocesses --------------------------------------

    def cloudflare_env(self, config: dict[str, Any]) -> dict[str, str]:
        cloudflare = config["cloudflare"]
        return {
            **self.environ,
            "CLOUDFLARE_API_TOKEN": cloudflare["apiToken"],
            "CLOUDFLARE_ACCOUNT_ID": cloudflare["accountId"],
        }

    def hosting_env(self, config: dict[str, Any]) -> dict[str, str]:
        firebase = config["firebase"]
        hosting = firebase["hosting"]
        cloudflare = config["cloudflare"]
        return {
            **self.environ,
            "VITE_FIREBASE_API_KEY": hosting["apiKey"],
            "VITE_FIREBASE_AUTH_DOMAIN": hosting["authDomain"],
            "VITE_FIREBASE_PROJECT_ID": firebase["projectId"],
            "VITE_FIREBASE_STORAGE_BUCKET": hosting["storageBucket"],
            "VITE_FIREBASE_MESSAGING_SENDER_ID": hosting["messagingSenderId"],
            "VITE_FIREBASE_APP_ID": hosting["appId"],
            "VITE_TURN_CONFIG_URL": cloudflare["workerUrl"] + "/turn-credentials",
            "VITE_API_BASE_URL": cloudflare["workerUrl"] + "/api/v1",
        }

    # -- credential helpers ------------------------------------------------

    def service_account_json(self, config: dict[str, Any]) -> str:
        """Loads the Firebase service-account JSON from firebase.serviceAccountFile."""
        relative = config["firebase"].get("serviceAccountFile") or ""
        if not relative:
            raise LauncherError(
                "firebase.serviceAccountFile is required for deployment. Create a Firebase service-account key "
                "(Firebase console > Project settings > Service accounts > Generate new private key), save it "
                "outside git, and put its path in cred.json as firebase.serviceAccountFile. The Worker uploads it "
                "as the secret FIREBASE_SERVICE_ACCOUNT for the Android room API."
            )
        path = Path(relative)
        if not path.is_absolute():
            path = self.root / path
        if not path.is_file():
            raise LauncherError(
                "firebase.serviceAccountFile was not found. Put a Firebase service-account JSON key at that path, "
                "or leave the field empty to deploy without the Android room API."
            )
        try:
            text = path.read_text(encoding="utf-8")
            data = json.loads(text)
        except (OSError, ValueError):
            raise LauncherError("firebase.serviceAccountFile is not valid JSON.") from None
        if not isinstance(data, dict) or not data.get("client_email") or not data.get("private_key"):
            raise LauncherError(
                "firebase.serviceAccountFile must be a Firebase service-account JSON key with client_email and private_key."
            )
        private_key = data.get("private_key")
        if isinstance(private_key, str) and private_key and private_key not in self.secrets:
            self.secrets.append(private_key)
        return text

    def ensure_seed_token(self, raw: dict[str, Any], config: dict[str, Any]) -> str:
        existing = config["cloudflare"].get("seedToken") or ""
        if existing:
            return existing
        token = secrets.token_urlsafe(32)
        cloudflare_raw = raw.setdefault("cloudflare", {})
        if not isinstance(cloudflare_raw, dict):
            raise LauncherError("cred.json has an invalid cloudflare section.")
        cloudflare_raw["seedToken"] = token
        save_credentials(self.root, raw)
        config["cloudflare"]["seedToken"] = token
        self._register_secrets(config)
        self._print("Generated a new SEED_TOKEN for the Worker seed endpoint and saved it in cred.json.")
        return token

    def persist_kv_namespace(self, raw: dict[str, Any], config: dict[str, Any], kv_id: str) -> None:
        cloudflare_raw = raw.setdefault("cloudflare", {})
        if not isinstance(cloudflare_raw, dict):
            raise LauncherError("cred.json has an invalid cloudflare section.")
        cloudflare_raw["kvNamespaceId"] = kv_id
        save_credentials(self.root, raw)
        config["cloudflare"]["kvNamespaceId"] = kv_id

    # -- deploy steps ------------------------------------------------------

    def check_project_files(self) -> None:
        missing: list[str] = []
        for relative in ("package.json", "firebase.json", "firestore.rules", "index.html"):
            if not (self.root / relative).is_file():
                missing.append(relative)
        if not (self.root / WORKER_MAIN).is_file() or not (self.root / WORKER_CONFIG).is_file():
            missing.append(str(WORKER_MAIN))
        if missing:
            raise LauncherError(
                "Required project files are missing: " + ", ".join(missing) + ". Run the launcher from the repository root."
            )

    def create_kv_namespace(self, config: dict[str, Any]) -> str:
        result = self.run_capture(
            [self.tool("npx"), "--yes", "wrangler", "kv", "namespace", "create", "TURN_KV"],
            cwd=self.root / WORKER_DIR,
            env=self.cloudflare_env(config),
        )
        if result.returncode != 0:
            raise LauncherError(
                "Could not create the TURN_KV KV namespace with wrangler. "
                "Create it in the Cloudflare dashboard and put its id in cloudflare.kvNamespaceId in cred.json."
            )
        kv_id = parse_kv_namespace_id(result.stdout + "\n" + result.stderr)
        if not kv_id:
            raise LauncherError(
                "wrangler did not print a KV namespace id. Create the namespace in the Cloudflare dashboard "
                "and put its id in cloudflare.kvNamespaceId in cred.json."
            )
        return kv_id

    def write_worker_config(self, config: dict[str, Any], kv_id: str) -> None:
        config_path = self.root / WORKER_CONFIG
        template = config_path.read_text(encoding="utf-8")
        rendered = render_worker_config(template, config, kv_id)
        if rendered != template:
            config_path.write_text(rendered, encoding="utf-8")
            self._print(f"Updated {WORKER_CONFIG.as_posix()} with the Worker name, vars, and KV namespace binding.")

    def seed_kv(self, config: dict[str, Any], seed_token: str) -> None:
        url = config["cloudflare"]["workerUrl"] + "/internal/seed"
        self._print(f"$ POST {url} (protected first-deployment seed)")
        try:
            status, body = self.post(url, {"Authorization": f"Bearer {seed_token}", "Content-Type": "application/json"}, 30.0)
        except Exception as exc:
            raise LauncherError(
                f"Could not reach the Worker seed endpoint ({type(exc).__name__}). "
                f"Check that cloudflare.workerUrl ({config['cloudflare']['workerUrl']}) is the deployed Worker URL and reachable."
            ) from None
        if status != 201:
            snippet = self.redact(self._tail(str(body), 300)) if body else ""
            suffix = f" Response: {snippet}" if snippet else ""
            raise LauncherError(f"Worker seed failed with HTTP {status}.{suffix}")
        self._print("Seeded TURN_KV with the first short-lived TURN credentials.")

    def deploy_worker(
        self,
        config: dict[str, Any],
        raw: dict[str, Any],
        state: dict[str, Any],
        worker_hash: str,
        worker_changed: bool,
    ) -> None:
        worker_dir = self.root / WORKER_DIR
        previous = state.get("worker") if isinstance(state.get("worker"), dict) else {}
        kv_id = config["cloudflare"]["kvNamespaceId"] or previous.get("kvNamespaceId") or ""
        if not kv_id:
            kv_id = self.create_kv_namespace(config)
            self.persist_kv_namespace(raw, config, kv_id)
            self._print("Created the TURN_KV namespace and saved its id in cred.json.")
        self.write_worker_config(config, kv_id)

        if worker_changed:
            self.run_checked(
                [self.tool("uv"), "run", "pywrangler", "deploy"],
                cwd=worker_dir,
                env=self.cloudflare_env(config),
                description="Deploying the Cloudflare Worker",
            )

        seed_token = self.ensure_seed_token(raw, config)
        # A generated SEED_TOKEN is part of the Worker hash now.
        worker_hash = compute_worker_hash(self.root, config)
        secret_values = [
            ("TURN_KEY_ID", config["cloudflare"]["turnKeyId"]),
            ("TURN_KEY_SECRET", config["cloudflare"]["turnKeySecret"]),
            ("SEED_TOKEN", seed_token),
        ]
        service_account = self.service_account_json(config)
        secret_values.append(("FIREBASE_SERVICE_ACCOUNT", service_account))
        for name, value in secret_values:
            self.run_checked(
                [self.tool("npx"), "--yes", "wrangler", "secret", "put", name],
                cwd=worker_dir,
                env=self.cloudflare_env(config),
                input_text=value,
                description=f"Setting the Worker secret {name}",
            )

        worker_state = {
            "hash": worker_hash,
            "deployedAt": previous.get("deployedAt") if not worker_changed else self.now(),
            "kvNamespaceId": kv_id,
            "seeded": bool(previous.get("seeded", False)),
        }
        state["worker"] = worker_state
        self.save_state(state)

        if not worker_state["seeded"]:
            self.seed_kv(config, seed_token)
            worker_state["seeded"] = True
            self.save_state(state)

    def deploy_hosting(self, config: dict[str, Any], state: dict[str, Any], app_hash: str) -> None:
        project_id = config["firebase"]["projectId"]
        install_args = ["ci"] if (self.root / "package-lock.json").is_file() else ["install"]
        self.run_checked(
            [self.tool("npm"), *install_args],
            cwd=self.root,
            env=self.environ,
            description="Installing frontend dependencies",
        )
        self.run_checked(
            [self.tool("npm"), "run", "build"],
            cwd=self.root,
            env=self.hosting_env(config),
            description="Building the frontend",
        )
        self.run_checked(
            [
                self.tool("firebase"),
                "deploy",
                "--only",
                "hosting,firestore:rules",
                "--project",
                project_id,
            ],
            cwd=self.root,
            env=self.environ,
            description="Deploying Firebase Hosting and Firestore rules",
        )
        state["hosting"] = {
            "hash": app_hash,
            "deployedAt": self.now(),
            "projectId": project_id,
        }
        self.save_state(state)

    # -- main flow ---------------------------------------------------------

    def deploy(self) -> None:
        raw = load_credentials(self.root)
        config = validate_credentials(raw)
        self._register_secrets(config)
        self.check_tools()
        self.check_project_files()
        self.check_firebase_auth()
        # Validate the optional service-account file before any deployment starts.
        self.service_account_json(config)

        state = self.load_state()
        worker_state = state.get("worker") if isinstance(state.get("worker"), dict) else {}
        hosting_state = state.get("hosting") if isinstance(state.get("hosting"), dict) else {}

        worker_hash = compute_worker_hash(self.root, config)
        app_hash = compute_app_hash(self.root, config)
        worker_changed = worker_state.get("hash") != worker_hash
        needs_seed = not bool(worker_state.get("seeded", False))
        hosting_changed = hosting_state.get("hash") != app_hash

        if not worker_changed and not needs_seed and not hosting_changed:
            self._print("Nothing changed. The Worker and Firebase Hosting are up to date.")
            return

        if worker_changed or needs_seed:
            self.deploy_worker(config, raw, state, worker_hash, worker_changed)
        if hosting_changed:
            self.deploy_hosting(config, state, app_hash)
        self._print("Deployment finished.")

    def run(self, argv: list[str]) -> int:
        if argv:
            print(
                "Error: python main.py takes no command-line arguments. Run it without arguments.",
                file=sys.stderr,
            )
            return 2
        try:
            self.deploy()
        except LauncherError as exc:
            print(f"Error: {self.redact(str(exc))}", file=sys.stderr)
            return 1
        except KeyboardInterrupt:
            print("Deployment cancelled.", file=sys.stderr)
            return 130
        return 0


def main(argv: Optional[list[str]] = None) -> int:
    arguments = sys.argv[1:] if argv is None else argv
    return Launcher().run(arguments)


if __name__ == "__main__":
    sys.exit(main())

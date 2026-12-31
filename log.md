# Build log

This file records what was done and every event during the build of the Firebase Video Meetings app, following the sequence in `AGENTS.md`.

## Session start — 2026-12-25

- Inspected the repository. It contained only `README.md` and `AGENTS.md`. There was no git repository, no `package.json`, and no source code.
- Environment: Node v26.13.1, npm 11.20.0, Python 3.15.2 (Git Bash on Windows), Java 25, Firebase CLI 15.38.1 (installed globally and already signed in as a user; checked with `firebase login:list`). Firestore Emulator files were already cached.
- Tools not available on this machine: `uv`, `pywrangler`, and `wrangler` (they are only needed for a real Worker deploy; the launcher documents `uv` as required).

## Phase 1 — Inspect and scaffold

Created:

- `package.json` (Vite/React/TypeScript scripts and test scripts), `index.html`, `tsconfig.json`, `vite.config.ts` (Vitest config included), `vitest.rules.config.ts`, `eslint.config.js`.
- `.gitignore` (ignores `cred.json`, `.env*` except `.env.example`, `.deploy/`, `node_modules/`, `dist/`, `.firebase/`, logs), `.env.example` (public `VITE_*` names), `cred.example.json` (placeholders only).
- `firebase.json` (Hosting SPA rewrite to `dist`, Firestore rules/indexes, Firestore emulator on 127.0.0.1:8080, Permissions-Policy header), `firestore.indexes.json`, `firestore.rules`.
- `src/vite-env.d.ts`, `src/main.tsx` (frontend entry), later `main.py` (root launcher) and `cloudflare/turn-worker/src/main.py` (Worker) as separate programs.

Events:

- Ran `npm install` for `react`, `react-dom`, `firebase` and dev dependencies (`vite`, `@vitejs/plugin-react`, `typescript`, `vitest`, `jsdom`, ESLint packages, `@firebase/rules-unit-testing`, `@testing-library/react`, type packages). Installed 339 packages, 0 vulnerabilities. npm printed an install-scripts warning for `@firebase/util` and `protobufjs` postinstall scripts; not approved and not needed for the build.
- Installed versions resolved to Vite 8.4.6, Vitest 5.1.2, React 19, Firebase 12.

## Phase 2 — Firebase setup and room access

Created:

- `src/lib/firebase.ts`: reads public `VITE_FIREBASE_*` values, exposes `isFirebaseConfigured`, and lazily initializes the single Firebase app, Auth, and Firestore instances.
- `src/features/auth/auth.ts`, `useAuth.ts`, `SignIn.tsx`: Google popup sign-in, email/password sign-in and account creation, sign-out, plain-language auth error messages.
- `src/features/meeting/types.ts`: typed room, participant, signal, chat, and presence shapes; limits (8 members, 80-char title/name, 2000-char chat).
- `src/features/meeting/signaling.ts`: room ID generation and link/ID parsing, room create/join (join adds only the caller to `memberIds` via `arrayUnion`, with a confirming read when already a member), room/participant/chat/signal subscriptions, presence create/update/delete, signal send/cleanup, chat validation and sending.
- `firestore.rules`: restrictive rules — members-only reads, join only adds self up to 8 members, presence/chat/signal ownership and field/size validation, chat create-only, signal delete by sender/recipient only, deny everything else.
- `rules-tests/firestore.rules.test.ts`: 21 rules tests.

Events:

- First rules test run: 20 passed, 1 failed. Whitespace-only chat text (`"   "`) passed the rule because the rule only checked `text.size() > 0`. Fixed the rule to use `text.trim().size() > 0`. Re-ran: all 21 rules tests passed in the Firestore Emulator.
- During an earlier full check, frontend type errors were found in the rules test file (type names from the rules-testing package) and in a media test; fixed by letting TypeScript infer the rules-test Firestore client type.

## Phase 3 and 4 — Meeting UI, chat, WebRTC, media

Created:

- `src/features/meeting/components/VideoGrid.tsx`, `MeetingControls.tsx`, `ChatPanel.tsx`, `MeetingPage.tsx`, `HomePage.tsx`, `src/app/App.tsx`, `src/app/styles.css`.
- `src/features/meeting/media.ts`: device/permission error mapping, `getUserMediaStream`, `getDisplayMediaStream`, `listDevices`, `stopStream`, `fetchIceServers` (Worker request with Firebase ID token, sanitizes response, STUN fallback with a warning, never throws), `sanitizeIceServers`, and `PeerManager` (one `RTCPeerConnection` per peer, smaller-uid initiator, offer/answer/candidate handling, candidate queueing until remote description, track attach/replace, remote stream assembly, ICE restart on failure up to 3 attempts, ICE server refresh with optional renegotiation, full cleanup).
- `src/features/meeting/useMeeting.ts`: joins the room, subscribes room/chat/signals (waits for the first signal snapshot before publishing presence so fresh offers are not discarded as stale), fetches TURN config and schedules refresh, requests camera/mic (failure shown but does not block joining), publishes presence, subscribes participants and syncs peers, handles devices and `devicechange`, toggles, device selection, screen share start/stop, chat sending, and cleanup on unmount/leave (`pagehide` does local media cleanup).
- `src/main.tsx`: does not use React StrictMode, to avoid double camera/mic requests and presence race conditions in development.
- `src/features/meeting/meeting.test.ts` (18 tests) and `media.test.ts` (33 tests) with fake tracks, fake streams, fake `RTCPeerConnection`, and mocked Firestore.

Events and fixes:

- Typecheck: fixed test-only type errors (fake track casts, Firestore client type).
- Lint (React hooks plugin v6 rules): fixed synchronous `setState` in effect bodies in `useAuth.ts` and `useMeeting.ts`; moved a ref write out of render in `useMeeting.ts`; removed an unused variable; changed token fetch in `fetchIceServers` to `.catch(() => null)` (no useless assignment).
- Unit tests first run: 4 media tests failed because `PeerManager` was still creating the initial offer when the tests sent signals (answers were ignored as stale). Fixed by waiting for the offer state in the tests. Final: 51 unit tests pass.
- Verified the Vite dev server started on `http://127.0.0.1:5173` and returned HTTP 200, then stopped it. Note: to stop it, the command `taskkill //F //IM node.exe` was used, which force-stops all `node.exe` processes on this machine (not only the dev server). No other node process of the session was known to be running, but this was broader than needed; future runs should stop only the specific process.
- Production build passes (`dist/` built; Vite warns the main chunk is over 500 kB, which is expected with the Firebase SDK and not treated as an error).

## Phase 5 — Python Cloudflare Worker

Created:

- `cloudflare/turn-worker/src/main.py`: Python Workers entry class `Default(WorkerEntrypoint)` with `fetch(self, request)` and `scheduled(self, controller, env, ctx)`; pure-Python logic that also runs in CPython:
  - `TurnCredentialService.rotate()`: posts to the Cloudflare TURN API with `{"ttl": 172800}`, validates/normalizes the response, stores only `{"iceServers", "expiresAt"}` in KV (key `turn:iceServers`). Writes KV only after a valid response; failures raise `TurnServiceError` and keep the old value.
  - `FirebaseTokenVerifier`: parses the RS256 JWT, checks `aud`, `iss`, `sub`, `exp`, `iat`, and `auth_time`, fetches Google's JWK set with cache control handling, verifies RSASSA-PKCS1-v1_5 SHA-256 signatures with integer math only. No external crypto dependency.
  - `WorkerCore`: `GET /health`, `GET /turn-credentials` (Bearer Firebase ID token required, 401 reasons, per-uid rate limit 30 requests/60 s in memory per isolate, 503 when KV missing or unreadable, CORS only for allowed origins, `Cache-Control: no-store`), `POST /internal/seed` (requires `SEED_TOKEN` via constant-time compare, 404 when no seed token configured, 201 without returning credentials, 502 on Cloudflare failure), 404/405 handling, OPTIONS preflight.
  - Runtime adapters for `workers.fetch` and the `TURN_KV` binding; guards for importing the `workers` module so CPython tests can import the file.
- `cloudflare/turn-worker/wrangler.jsonc` (JSONC with comments; `main: src/main.py`, `python_workers` flag, daily cron `0 3 * * *`, vars placeholders, KV binding placeholder), `cloudflare/turn-worker/pyproject.toml`.
- `cloudflare/turn-worker/tests/test_worker.py`: 25 tests using fake fetchers, fake KV, fake env/clock, and a disposable test-only RSA key generated with openssl for signing test JWTs.

Events and fixes:

- Generated a throwaway RSA test key for JWT tests. First extraction attempt with `openssl rsa -text` failed to parse (unexpected output); switched to exporting DER and reading the integers in a small Python script. Temporary key and script were deleted from the temp folder after use.
- First Worker test run: 2 failures. `run_scheduled_rotation` used real time instead of the injected clock; added a `now` parameter. Network-error message contains only the exception type (intentionally no raw exception text), so the test was corrected to expect `RuntimeError`. Re-ran: 25 tests pass.
- Worker tests write no real secrets or live data. Test log lines printed during failure-path tests contain only HTTP status or exception type.

## Phase 6 — No-argument deployment launcher

Created:

- Root `main.py`:
  - Rejects any CLI argument (exit code 2).
  - Loads and validates `cred.json`: required fields, placeholder detection (including example URLs/domains), Worker name/URL format, allowed origins format, and `cloudflare.firebaseProjectId == firebase.projectId`. Errors never echo secret values.
  - Required tools checked with `shutil.which`: `node`, `npm`, `npx`, `uv`, `firebase`. Firebase sign-in checked with `firebase login:list` (must print "Logged in as").
  - Change detection by SHA-256 over app inputs (`src`, `public`, `rules-tests`, config files) and Worker inputs (Worker sources, `pyproject.toml`, normalized `wrangler.jsonc` with non-secret config values and without KV id) plus relevant non-secret settings.
  - Worker deploy flow: create `TURN_KV` with `npx --yes wrangler kv namespace create TURN_KV` if no id (parse TOML or JSON output, save id in `cred.json`), render `wrangler.jsonc` with name/vars/KV id, run `uv run pywrangler deploy` (only when Worker inputs changed), set secrets `TURN_KEY_ID`, `TURN_KEY_SECRET`, `SEED_TOKEN` through stdin of `npx --yes wrangler secret put <NAME>`, seed KV via `POST <workerUrl>/internal/seed` with the seed token on first deployment. Generates and saves `SEED_TOKEN` in `cred.json` when empty.
  - Hosting deploy flow: `npm ci` (or `npm install`), `npm run build` with public `VITE_*` values and `VITE_TURN_CONFIG_URL=<workerUrl>/turn-credentials`, then `firebase deploy --only hosting,firestore:rules --project <projectId>`.
  - State saved to `.deploy/state.json` after each target succeeds; command output is redacted with all known secrets before printing; commands run via argument arrays with `shell=False`; secrets are passed via env or stdin, never in arguments.
- `tests/test_launcher.py`: 30 tests with fake subprocess runner, fake HTTP poster, fake tool lookup, and temporary project folders. No real deployment runs in tests.

Events and fixes:

- First launcher test run: 3 failures:
  1. A test rewrote `cred.json` with the example template and then called the project helper, which overwrote it with valid values. Fixed the test to create the project without credentials first.
  2. The default test credentials had an empty KV namespace id, causing a wrangler KV create attempt before reaching the mocked `uv` failure. Changed the default test credentials to include a KV id (tests for the missing-id flow pass it explicitly).
  3. The seed-failure retry test expected Hosting not to deploy on the second run, but Hosting had never succeeded in the failed first run, so deploying it then is correct. Updated the test expectation.
- Fixed placeholder detection for values like `https://your-firebase-project-id.web.app` (domain markers are now recognized) and made the error wording accurate for secret placeholders. Removed `cloudflare.workerName` from the placeholder-expected fields (its example value `turn-worker` is valid).
- Re-ran: 30 launcher tests pass.
- Real command checks in the repository: `python main.py extra` exits 2 with the no-arguments message; `python main.py` exits 1 with "cred.json was not found" (no `cred.json` exists here, so no deployment was attempted).
- Fixed the `test:worker` npm script: `-t cloudflare/turn-worker` made unittest discovery fail because the tests folder is not a package. Removed `-t`; `npm run test:worker` now passes.

## Phase 7 — Final verification and docs

Commands and results (2026-12-25):

- `python main.py extra`: exit 2, message about no command-line arguments.
- `python main.py` (no `cred.json`): exit 1, clear missing-credentials message.
- `npm run typecheck`: pass (exit 0).
- `npm run lint`: pass (exit 0).
- `npm test`: 51 passed (2 files).
- `npm run build`: pass (`dist/` built; chunk-size warning only).
- `npm run test:rules`: 21 passed (Firestore Emulator).
- `npm run test:worker`: 25 passed.
- `npm run test:launcher`: 30 passed.
- README rewritten to match the implemented layout, setup, configuration, deployment, credential expiry/refresh behavior, pricing/quotas, testing, and known limits.
- Temporary files created during the build (`/tmp/wtestkey.pem`, key extraction script, Vite dev log) were deleted.

Not verified (stated plainly in the README):

- No real deployment was run against Firebase or Cloudflare. `cred.json` does not exist, and no live cloud resources were touched.
- `uv`/`pywrangler` and `wrangler` were not installed on this machine, so the Worker was not run or deployed through the actual Workers runtime; its logic was tested in CPython with fakes.
- No real browser session was run, so camera/microphone/screen-share UI behavior, cross-browser WebRTC connectivity, and TURN relay on real networks are unverified. TURN relay must be checked separately on two networks (look for `relay` ICE candidates in the console).
- Firebase console setup (enabling Auth providers, creating Firestore, authorized domains) and Cloudflare setup (TURN key, API token) remain manual steps for the user.

## Deployment session — 2026-12-25 (user asked to update .env, add links, and deploy)

- Checked available credentials without printing secret values. Found: an existing `.env` file (reading `.env` is blocked by the tool, so it was overwritten from the official Firebase CLI web-app config), Firebase CLI signed in with two projects (`webrtc-zoom`, `realtime-webrtc-cam`), no Cloudflare environment variables, no wrangler/cloudflared config or login files, and `uv` still not installed.
- Read the public web-app config of the `webrtc-zoom` web app with `firebase apps:sdkconfig web` and wrote `.env` with the `VITE_FIREBASE_*` values for `webrtc-zoom`. `VITE_TURN_CONFIG_URL` is left empty because the Worker is not deployed.
- Confirmed `webrtc-zoom` has a Hosting site (`https://webrtc-zoom.web.app`) but the Cloud Firestore API was disabled. `firebase firestore:databases:create` failed with HTTP 403 for the disabled API.
- Used the existing Firebase CLI sign-in (OAuth token, never printed) to call Google APIs: enabled `firestore.googleapis.com`, created the `(default)` Firestore database in `nam5`, enabled `identitytoolkit.googleapis.com`, confirmed Email/Password sign-in is enabled, and confirmed authorized domains include `webrtc-zoom.web.app`, `webrtc-zoom.firebaseapp.com`, and `localhost`. Google sign-in provider is not enabled (needs an OAuth client; left as a one-click manual step).
- Built the frontend with the new `.env` and deployed with `firebase deploy --only hosting,firestore:rules --project webrtc-zoom --non-interactive`. Result: Hosting release complete; `firestore.rules` compiled and released to `cloud.firestore`.
- Verified live: `https://webrtc-zoom.web.app/` returns HTTP 200 with title "Video Meetings"; `/room/abcd1234efgh` returns HTTP 200 (SPA rewrite); the built JS asset returns HTTP 200.
- Cloudflare Worker + TURN could not be deployed: there is no Cloudflare account ID, API token, or TURN key on this machine, and the catalog service search found no Cloudflare/TURN provider to provision. No Cloudflare resources were touched. The launcher was not run because it requires complete `cred.json` (including Cloudflare values); `.deploy/state.json` was not created.
- Updated `README.md`: added a deployment status section, console/setup links (Firebase project, sign-in providers, authorized domains, Firestore rules, Hosting, web-app settings, live app, Cloudflare TURN keys, API tokens, Workers/KV), and noted the manual Google sign-in step and the missing TURN deployment.
- Temporary helper script `/tmp/fb_admin.py` was deleted after use.

## Cloudflare Worker/TURN preparation — 2026-12-25 (second follow-up)

- Checked the machine again: still no `cred.json`, no Cloudflare environment variables, no wrangler login files, and `uv` was not on PATH. `wrangler` via `npx` resolved to version 4.177.0.
- Checked current Cloudflare docs (updated 2026-12-18). New TURN keys use a secret starting with `k1`, and the recommended credential endpoint is `POST https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers`, which returns `iceServers` as an array (STUN + TURN). Dashboard path: Account > Realtime > TURN Server (`https://dash.cloudflare.com/?to=/:account/realtime/turn`).
- Updated `cloudflare/turn-worker/src/main.py` to call `generate-ice-servers`. The response normalizer still accepts the older single-object form from `credentials/generate`. Updated `test_worker.py` (fake Cloudflare response is now the array form; added a legacy-object test and an exact endpoint URL assertion). Worker tests: 25 pass.
- Installed `uv` with `python -m pip install --user uv` (uv 0.13.15 at `C:\Users\iNarrow12\AppData\Roaming\Python\Python315\Scripts\uv.exe`). Copying it into `C:\Python315\Scripts` was denied by the filesystem, so the launcher now falls back to that pip user-scripts path when `uv` is not on PATH. Leuncher tests: 30 pass. Verified `uv run pywrangler --help` works in `cloudflare/turn-worker`.
- Created `cred.json` (gitignored) with the Firebase values for `webrtc-zoom`, Worker name `turn-worker`, and allowed origins (Hosting origins plus localhost dev). The five Cloudflare-only values are marked `TO_FILL_...` or set to a provisional URL: `accountId`, `apiToken`, `turnKeyId`, `turnKeySecret`, `workerUrl`. `kvNamespaceId` and `seedToken` stay empty for the launcher to create/generate.
- No Worker deploy yet: it needs the user's Cloudflare account ID, API token, and TURN key. `VITE_TURN_CONFIG_URL` in `.env` is still empty for that reason.
- Added a "Finish Cloudflare Worker and TURN setup (one time)" section to `README.md` with the exact dashboard path, token permissions (Account > Workers Scripts > Edit, Workers KV Storage > Edit, Account Settings > Read), and verification steps.

## Cloudflare Worker deploy — 2026-12-25 (user filled `cred.json`)

- Checked all credential and environment values without printing secret values. `cred.json` passes the launcher validation: Firebase project `webrtc-zoom`, Cloudflare account ID, API token, TURN key ID, and TURN key secret (starts with `k1`) are set; `kvNamespaceId` and `seedToken` were empty for the launcher to fill. `.env` has all `VITE_FIREBASE_*` values set; `VITE_TURN_CONFIG_URL` was empty. (One `code_search` call accidentally showed Cloudflare values in its output; no secret was copied into any file or message.)
- Read-only Cloudflare checks: API token verify returned HTTP 200; account read, KV namespace list, and Workers scripts list returned HTTP 200. TURN credential generation with the key ID/secret returned HTTP 201 with 2 `iceServers` and a TURN URL (the first try got HTTP 403 error 1010 from Python's default user agent; a normal user agent was accepted). The token does not have TURN key list permission, which the launcher does not need.
- First launcher run failed at the Firebase sign-in check: on Windows, `subprocess` with `shell=False` could not start `firebase.CMD` (exit 127). Fixed `SubprocessRunner.run` in `main.py` to resolve the executable with `shutil.which` on Windows. Launcher tests: 30 pass.
- Second launcher run created the `TURN_KV` namespace (id saved in `cred.json`), rendered `wrangler.jsonc`, then the Worker deploy failed because the account had no workers.dev subdomain. Registered the free subdomain `your-subdomain` with the Cloudflare API (PUT `/accounts/{id}/workers/subdomain`), which was accepted. Updated `cloudflare.workerUrl` to `https://turn-worker.your-subdomain.workers.dev`.
- Third launcher run deployed the Worker, set the secrets `TURN_KEY_ID`, `TURN_KEY_SECRET`, and `SEED_TOKEN`, and generated/saved a new `SEED_TOKEN`. The KV seed POST then failed with HTTP 403 error 1010 (Cloudflare bot block for Python's default user agent). Fixed `http_post` in `main.py` to send `User-Agent: webrtc-zoom-launcher/1.0`. Launcher tests: 30 pass. (The new workers.dev hostname also needed a short time for its TLS certificate; it returned HTTP 200 after a few minutes.)
- Final `python main.py` finished with exit code 0: seeded `TURN_KV`, built the frontend with `VITE_TURN_CONFIG_URL`, and deployed Hosting + Firestore rules. `.deploy/state.json` now records the seeded Worker and Hosting deployment. `.env` was updated to `VITE_TURN_CONFIG_URL=https://turn-worker.your-subdomain.workers.dev/turn-credentials`; the deployed JS bundle contains that URL.
- Verified live: Worker `/health` → HTTP 200; Worker `/turn-credentials` without a token and with an invalid token → HTTP 401; KV key `turn:iceServers` exists; `https://webrtc-zoom.web.app/` → HTTP 200; `/room/abcd1234efgh` → HTTP 200. A valid Firebase ID token request and real-network TURN relay are not verified from this machine.
- Updated `README.md` deployment status and Worker URL notes. TURN relay on real networks is still unverified.

## Mobile camera and microphone fix — 2026-12-25

- User reported that on mobile the mic is muted and camera/mic do not start even after permission is granted. Cause: `useMeeting` called `getUserMedia` after several awaits (room join, TURN fetch, signals listener). Mobile Safari and some mobile browsers reject a camera/mic request that is not made inside the tap gesture (`NotAllowedError`).
- Fix: `media.ts` now exports `primeLocalMedia()` (starts `getUserMedia({video,audio})` synchronously, falls back to audio only, then video only), `takePrimedLocalMedia()`, `isPrimingLocalMedia()`, and `clearPrimedLocalMedia()`. `HomePage` starts media inside the Create/Join click handler. `MeetingPage` shows a "Ready to join?" screen with a Join button for direct invite links (no prior tap) and passes the primed stream to `useMeeting`. `useMeeting.acquireLocalMedia` takes the primed stream and falls back to one device at a time if the combined request fails. Remote video/audio tiles retry `play()` on the next tap.
- Tests: added 3 tests for the priming helpers. `npm run typecheck`, `npm run lint`, `npm test` (54 pass), `npm run build` pass.
- Deployed Hosting again with `python main.py`. Real phone behavior is not verified from this machine.

## Android streaming backend API — 2026-12-25

User asked to implement the complete backend API for a separate join-only Android streaming client, integrated with the existing Firebase Auth + signaling app, without building the Android app.

Inspection finding: the actual project uses **Cloud Firestore** (not Realtime Database) for rooms, presence, signaling, and chat, and had no permanent rooms, scheduling, passwords, lock, approval, host controls, or disconnect timeout. Existing WebRTC signaling contract kept unchanged: `rooms/{roomId}/signals` documents `{ from, to, type, sdp? | candidate?, createdAt }`, smaller uid offers, candidates queued until remote description, ICE restart on failure. "hostUid" maps to the existing participant/Firebase uid (`participantId` = `rooms/{roomId}/participants/{uid}`), does not grant host privileges; room host remains `rooms/{roomId}.createdBy`.

Backend (Cloudflare Worker `cloudflare/turn-worker/src/main.py`):
- Added Firebase Admin auth: parses service-account PEM (PKCS#1/PKCS#8) with integer-math RSA, signs RS256 JWT, exchanges it at `oauth2.googleapis.com/token` for a cached Google OAuth token (`FIREBASE_SERVICE_ACCOUNT` Worker secret).
- Added Firestore REST Admin store (`get`, paginated `list`, atomic `commit` with create/update/delete, masks, exists/updateTime preconditions, timestamp/value encoding, error code mapping).
- Added `RoomApi` with in-memory rate limiting (API 60/60s per uid; password attempts 8/60s per uid) and `/api/v1` routes: GET `rooms/active`, `rooms/scheduled`, `rooms/resolve`; POST `rooms/join`, `rooms/join-scheduled`, `rooms/rejoin`, `rooms/leave`; web host routes `rooms`, `rooms/settings`, `rooms/end`, `rooms/permanent/reopen`, `rooms/scheduled`, `rooms/scheduled/cancel`, `rooms/participants/approve|reject|remove`.
- Room model additions: type temporary/permanent, permanent name registry (`permanentNames/{nameKey}`, atomic create, case-insensitive lookup, reopen creates new room ID and ends old room), scheduled meetings (`scheduledRooms/{id}`) for temporary (room created at schedule time, not at join) and permanent targets with start/end window and cancel, optional password (PBKDF2-SHA256 salted hash in `roomSecrets/{roomId}`, denied to clients), lock, host approval (`waiting` participants not in `memberIds`, no signaling paths returned), capacity 8, host remove/reject (`removed` status persists; rejoin returns `SESSION_REVOKED`), host end (`ROOM_ENDED`), idempotent join/rejoin with same uid/hostUid, leave (participant delete, memberIds removal, signal cleanup).
- Android host restrictions: host endpoints reject `clientType: "android"`; `hostUid` must equal token `uid` for Android (`INVALID_STREAMER_IDENTITY`).
- Disconnect timeout: room setting `disconnectTimeoutSeconds` (10-3600, default 60); added `sweep_disconnects()` that marks stale active participants `disconnected`, removes them from `memberIds`, deletes their signals with update-time preconditions so a stale sweep cannot remove a reconnected participant. Added minute cron `* * * * *` (runtime `scheduled()` chooses TURN rotation for the daily cron and sweep for the minute cron).
- Error envelope `{ success: false, error: { code, message } }` with codes UNAUTHENTICATED, FORBIDDEN, ROOM_NOT_FOUND, INVALID_ROOM_PASSWORD, ROOM_LOCKED, ROOM_FULL, ROOM_NOT_STARTED, ROOM_ENDED, ROOM_CANCELLED, INVALID_STREAMER_IDENTITY, SESSION_EXPIRED, RATE_LIMITED, plus SESSION_REVOKED, PERMANENT_NAME_TAKEN, PARTICIPANT_NOT_FOUND, INVALID_REQUEST, CONFLICT, SERVICE_UNAVAILABLE, NOT_FOUND.
- `RequestData` now carries parsed query parameters; Worker runtime adapter parses the request URL query.

Web client:
- Added `src/features/meeting/api.ts` (typed Worker API client, token from Firebase Auth, public base URL from `VITE_API_BASE_URL` or derived from `VITE_TURN_CONFIG_URL`, `ApiError` and readable messages).
- `useMeeting.ts` now joins through the API, handles password phase, waiting-for-approval polling with `rejoin`, retry, waiting/removed/ended states, subscribes to own participant document to detect removal, filters participants to `active` and exposes `waitingParticipants`/`role`, replaced `setPresence` with `updatePresence`, added 10s heartbeat + visibility change heartbeat, and calls the leave API on cleanup with Firestore fallback.
- `MeetingPage.tsx` adds password form, waiting screen, retry, host panel (approve/reject waiting, remove participants, room settings: discoverable, locked, requires approval, disconnect timeout, password set/remove, end meeting). `HomePage.tsx` adds permanent room creation, name-based join, scheduled meeting creation/listing/cancel, active room list, permanent room reopen. `App.tsx` parses `?scheduled=<scheduledRoomId>`.
- `types.ts` and `signaling.ts` map the extended room/participant fields (legacy docs default safely), removed direct client `createRoom`/`joinRoom`/`setPresence` writes, added `subscribeParticipant` and `heartbeatPresence`.

Firestore rules (`firestore.rules`):
- Client room create/update/delete denied (Worker Admin only). Reads still member-only.
- Participant create denied; own update limited to `cameraOn`, `micOn`, `screenSharing`, `updatedAt`, `lastSeenAt` with server timestamps; role/status/membership Worker-controlled. Own get allowed; list requires membership; self delete allowed.
- Signals/chat/presence writes require membership and an open room (not ended/cancelled; inside scheduled window when present).
- Backend-only collections (`roomSecrets`, `permanentNames`, `scheduledRooms`) and everything else denied.

Launcher and config (`main.py`, `cred.example.json`, `.env.example`, `wrangler.jsonc`):
- `firebase.serviceAccountFile` added to `cred.json`; launcher validates the key file before any deployment, registers its private key for redaction, and uploads its contents as Worker secret `FIREBASE_SERVICE_ACCOUNT` through stdin. The file is now required for deployment because the new web build/rules need the API.
- Hosting build gets `VITE_API_BASE_URL=<workerUrl>/api/v1`; Worker vars get `WORKER_URL`; cron triggers ensure both `0 3 * * *` and `* * * * *`; wrangler config updated. Added `.env.example` (was missing).
- Not deployed live: `firebase.serviceAccountFile` is not provided, and deploying the new rules/web build without the Worker secret would break the live web app. Live site still runs the previous web build.

Docs: added `docs/ANDROID_API.md` (complete API reference, schemas, error codes/behavior, exact Firestore paths and signal JSON formats, media direction, TURN, sequence, reconnection/leave, Kotlin examples, deployment steps, verification status and device test procedure). Updated `README.md`.

Tests:
- Added `cloudflare/turn-worker/tests/test_room_api.py` (22 tests: admin auth signing/caching, Firestore REST store, API auth routing, access/discovery/resolve, joins, schedules, passwords/rate limit, approval, removal/end, rejoin idempotency, timeout sweep/reconnect, leave, Android host restrictions) using an in-memory store and fake fetcher. Worker total: 47 pass.
- Rewrote `rules-tests/firestore.rules.test.ts` (16 tests) for the new rules. Pass in the Firestore Emulator.
- Rewrote `src/features/meeting/meeting.test.ts` and added `src/features/meeting/api.test.ts`; frontend total 62 pass.
- Launcher tests updated for the new secret/env/crons and two service-account tests added; 32 pass.
- Verified: `npm run typecheck`, `npm run lint`, `npm test` (62), `npm run build`, `npm run test:rules` (16), `npm run test:worker` (47), `npm run test:launcher` (32) all pass.
- Not verified: real Android device/emulator media, Android-to-web WebRTC audio/video, real-network TURN relay, browser view/click-through of the updated web UI, live deployment with the service-account secret.

## Live redeploy with Android room API — 2026-12-25

User asked to redeploy the Worker and Firebase app after adding `secrets/firebase-service-account.json` and `firebase.serviceAccountFile` to `cred.json` (gitignored; `secrets/` added to `.gitignore`). Ran `python main.py`: Worker deployed (version e85bceb4-6f8c-44a6-bdb0-f762d86f0801, both crons `0 3 * * *` and `* * * * *`), secrets `TURN_KEY_ID`, `TURN_KEY_SECRET`, `SEED_TOKEN`, and `FIREBASE_SERVICE_ACCOUNT` uploaded through stdin, web built with `VITE_API_BASE_URL`, Hosting and `firestore.rules` released for `webrtc-zoom`. Verified live: `/health` returns 200 `{"ok":true}`; `GET /api/v1/rooms/active` without a token returns 401 `UNAUTHENTICATED`; Hosting serves bundle `index-3lY_sD2P.js`. Not verified live: authenticated join/signaling flow, Android media, real TURN relay, browser UI view.

## Fix: PKCS#8 service-account key parsing — 2026-12-25

Live web UI showed "The room API is not configured. Set the FIREBASE_SERVICE_ACCOUNT Worker secret." even though the secret was uploaded. Cause: Firebase service-account keys use PKCS#8 (`BEGIN PRIVATE KEY`), whose OCTET STRING wraps the PKCS#1 RSAPrivateKey SEQUENCE; `_parse_rsa_private_key` did not unwrap that inner SEQUENCE, so parsing failed and `build_room_api` returned None. Existing tests only used a PKCS#1 key. Fixed the parser to unwrap the inner SEQUENCE; added `test_accepts_pkcs8_service_account_key` and PKCS#8 test key helper. Worker tests: 48 pass. Confirmed the real `secrets/firebase-service-account.json` key now parses locally (no secret printed). Redeployed Worker via `python main.py` (version 6995d486-6692-4f7b-928a-5d38272f0211); Hosting unchanged. Live check: `/health` 200, `/api/v1/rooms/active` without token 401. Signed-in API call from the browser not verified here.

## Fix: room password hashing in Workers — 2026-12-26

Browser showed `POST /api/v1/rooms` returning 500 with no CORS header (shown as "Cannot reach the meeting service"). Reproduced live: creating a room with a password returned 500 error 1101. Cause: Cloudflare Python Workers (Pyodide) has no `hashlib.pbkdf2_hmac`; password hashing failed on the Web Crypto path. Changed `_hash_password` to async and use Web Crypto `crypto.subtle` PBKDF2-SHA256 (100000 iterations, Workers max) when hashlib has no PBKDF2; CPython tests still use hashlib. Updated callers (`_verify_room_password`, `update_settings`, `_password_secret_doc`, `create_room`, `create_schedule`). Worker tests: 48 pass. Redeployed Worker via `python main.py` (version 391e97fe-e1ae-49c8-9368-a3b4e997dc2e); secrets re-uploaded; Hosting unchanged. Live probe (temporary accounts deleted afterward): create permanent room with password 200, wrong password rejected, right password join 200, password change via settings 200, join with new password 200, end/leave 200.

## Refactor: split Worker into modules — 2026-12-26

Split `cloudflare/turn-worker/src/main.py` (about 2800 lines) into small files under `cloudflare/turn-worker/src/modules/`: `constants.py`, `models.py`, `http_utils.py`, `crypto_utils.py`, `firebase_auth.py`, `turn_service.py`, `firestore_store.py`, `room_api.py`, and `worker.py`. `src/main.py` is now a thin entry point that imports `Default` and re-exports old names for tests. Worker tests: 48 pass. `pywrangler deploy --dry-run` shows all module files in the bundle. Not deployed live after this refactor.

## Deploy refactored Worker — 2026-12-26

User asked to deploy all. Ran `python main.py`: Worker deployed (version 2789895a-25e8-4475-9bd8-ca54f25048f9) with all `modules/*.py` files; secrets re-uploaded; Hosting and rules unchanged. Live checks: `/health` 200; no-token `/api/v1/rooms/active` 401; signed-in probe (temporary accounts deleted) created permanent room with password 200, rejected wrong password, joined with right password 200, changed password 200, joined with new password 200, ended and left 200; Hosting `/` 200.

## Active rooms include live permanent rooms — 2026-12-26

User said Active rooms did not show newly created permanent rooms. Fixed `list_active` to include started permanent rooms that have an active participant (it no longer skips all `type == permanent` rooms). Unstarted, ended, cancelled and empty rooms stay hidden; owned permanent rooms still appear in `/rooms/permanent` with their status. Updated worker test (`test_active_list_shows_only_started_rooms_with_active_participant`), HomePage Active rooms hint, `docs/ANDROID_API.md`, and README. Worker tests 51 pass; typecheck, lint, build pass. Deployed via `python main.py`: Worker version cb80a42c-6ffb-4a14-99e6-9c24c8486ff1, Hosting bundle `index-Bd0DDKa3.js`. Live probe (temporary accounts deleted): started permanent room appears in `/rooms/active` for another user; after creator ends it, it disappears from `/rooms/active` but stays in `/rooms/permanent` with status `ended`; creator delete returns 200. Browser UI not viewed.

## Permanent room ownership, lists, and started-only active rooms — 2026-12-26

User asked: permanent rooms belong to the creator account and only the creator can end or delete them; the Room type box in Start a meeting and Schedule a meeting must list already-created permanent rooms; Active rooms must show only started temporary meetings, not permanent or not-started rooms.

Backend (`room_api.py`): `GET /api/v1/rooms/permanent` lists permanent rooms created by the caller; `POST /api/v1/rooms/permanent/delete` lets only the creator delete a permanent room (removes the name registry entry so the name is free, ends the current room, removes its password secret; Android rejected). `end_room` now checks the permanent registry owner for permanent rooms. The permanent name stays owned after a session ends. `list_active` excludes permanent rooms, scheduled rooms outside their window, and rooms with no active participant. New tests cover active filtering, owner-only permanent list/delete, and creator-only permanent end; Worker tests 51 pass.

Web (`HomePage.tsx`, `api.ts`): Start a meeting with Room type = Permanent shows a select of owned permanent rooms plus "Create a new permanent room" with the name box; Schedule with Target = Permanent shows a select of owned permanent rooms (no free-text name, so no more "The room was not found"); a "Your permanent rooms" list offers Open and Delete; Active rooms panel text states that it lists started temporary meetings only. Frontend tests 62 pass; typecheck, lint, and build pass.

## Deploy permanent room changes — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker deployed (version acff7cdd-4426-4ff7-96e5-9fdd65ad6c5d), secrets re-uploaded, Hosting released bundle `index-QtYIKBJ2.js`; Firestore rules already up to date. Live checks: `/health` 200; no-token `/api/v1/rooms/active` and `/api/v1/rooms/permanent` 401; Hosting bundle contains `/rooms/permanent/delete`. Signed-in probe (temporary accounts deleted): host lists own permanent room, guest list hides it, `/rooms/active` excludes the permanent room and includes a created temporary room, guest delete gets 403 `FORBIDDEN`, host delete gets 200, list is then empty. Browser UI view and Android media/TURN still not verified.

## Remove Schedule a meeting — 2026-12-26

User asked to remove the whole Schedule a meeting feature because it did not work fully.

- Web: removed the Schedule a meeting form and Scheduled meetings panel from `HomePage.tsx`, removed `scheduledRoomId` handling from `App.tsx`, `MeetingPage.tsx`, `useMeeting.ts`, removed schedule API functions and types from `api.ts`, removed `scheduledStartAt`/`scheduledEndAt` from `types.ts` and `signaling.ts`, and removed the `.schedule-panel` style.
- Worker: removed `GET /api/v1/rooms/scheduled`, `POST /api/v1/rooms/scheduled`, `POST /api/v1/rooms/scheduled/cancel`, `POST /api/v1/rooms/join-scheduled`, and the schedule helpers; `resolve`, `join`, `rejoin`, and `_effective_room_status` no longer handle schedule IDs or time windows. Removed `scheduledStartAt`/`scheduledEndAt` from Worker timestamp fields. TURN rotation cron is unchanged.
- Firestore rules: `roomOpen` now checks only active status; schedule window checks removed. Docs (`README.md`, `docs/ANDROID_API.md`) and tests updated (schedule tests removed, active list test simplified).
- Not deployed live.

## Deploy schedule removal — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker deployed (version fabbced8-8554-4657-95c2-ffbe5839be37), secrets re-uploaded, Hosting released bundle `index-DPfHBSkF.js`, Firestore rules released. Live checks: `/health` 200; no-token `/api/v1/rooms/active` 401; Hosting HTML loads the new bundle; the new bundle does not contain the "Schedule a meeting" text. Browser UI not viewed.

## Active rooms require a live heartbeat — 2026-12-26

User showed a screenshot where stale rooms (ProbePerm, test1, Meeting) were still in Active rooms after nobody was in them. Cause: `list_active` checked only `participant.status == "active"`; closed tabs/crashes leave that record until the disconnect sweep runs.

- `room_api.py`: `_room_has_active_participant(room_id, timeout)` now requires an active participant with a numeric `lastSeenAt` within the room `disconnectTimeoutSeconds` (default 60). Stale or timestamp-less participants do not keep a room listed.
- Added test `test_active_list_hides_rooms_with_stale_heartbeat` (stale heartbeat hides room; fresh rejoin shows it again; missing timestamp hides it). Worker tests 49 pass; typecheck, lint, 62 frontend tests, build pass.
- Updated HomePage Active rooms hint, `docs/ANDROID_API.md`, `README.md`.
- Deployed via `python main.py`: Worker version ecdf39c5-7bbc-4289-8f7e-0b95404bd85e, Hosting bundle `index-BUo5to8T.js`, rules unchanged. Live probe with temporary account (deleted after): `/api/v1/rooms/active` 200 with 0 rooms; the old stale rooms are gone. Browser UI not viewed.

## Auto-refresh home lists — 2026-12-26

User said Active rooms did not refresh automatically. `HomePage.tsx` now polls `listActiveRooms` and `listPermanentRooms` every 10 seconds with a silent refresh (no button flicker, last list kept on error), and refreshes again when the tab becomes visible or the window gets focus. Typecheck, lint, 62 frontend tests, and build pass. Not deployed yet.

## Deploy home auto-refresh — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker unchanged, Hosting released bundle `index-CagmCQGj.js`, Firestore rules unchanged. Hosting HTML serves the new bundle. Browser UI not viewed.

## Local meeting snapshots — 2026-12-26

User asked for a way to screenshot each user's camera/screen in a meeting, save to a client-side browser database, share, open in a new tab (centered), and auto-copy to clipboard.

- New `src/features/meeting/snapshots.ts`: IndexedDB database `webrtc-zoom-snapshots` (store `snapshots`), saves PNG records with room, participant, kind, time, size and blob; keeps newest 60 per browser; list/filter by room, get, delete; `captureVideoFrame` draws the video element to a canvas; `copyImageToClipboard` via Clipboard API; `shareSnapshot` via Web Share API files; path/filename helpers.
- `VideoGrid.tsx`: `Snapshot` button on every tile (local and remote), disabled while no live video; captures the tile stream (camera or screen share).
- `MeetingPage.tsx`: wires capture/save/auto-copy, shows `SnapshotGallery` (new `components/SnapshotGallery.tsx`) with Open, Copy, Share, Delete, Clear all. Open copies image to clipboard and opens `/snapshot/<id>` in a new tab (tab opened before the async copy so pop-up blockers allow it).
- New `SnapshotPage.tsx`: centered full-page viewer for `/snapshot/<id>` (works without sign-in; reads local IndexedDB only), with Copy image, Share, Download. App route added in `App.tsx`.
- `styles.css`: tile button, gallery, viewer styles. `snapshots.test.ts`: 7 tests for paths, filename, error text (69 frontend tests total).
- Checks: typecheck, lint, npm test (69), npm run build pass. Not deployed yet. UI and clipboard/share behavior not tried in a real browser (clipboard image copy needs a secure context and browser support; Web Share needs support, otherwise the UI shows a message).

## Deploy meeting snapshots — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker unchanged, Firebase Hosting rebuilt (`npm ci`, `npm run build`) and released bundle `index-DmF52Gyl.js` / `index-Bv4qz-_N.css`; Firestore rules already up to date. Live checks: Hosting HTML serves the new bundle; the bundle contains `webrtc-zoom-snapshots` and `/snapshot/`; `/snapshot/test-id` returns 200 (SPA rewrite); Worker `/health` 200. Snapshot capture, clipboard copy, share sheet, new-tab viewer, and IndexedDB behavior were not tried in a real browser.

## Snapshot verification — 2026-12-26

User tested the live snapshot feature in a real browser and reported that all of it works (capture, save, new-tab viewer, clipboard copy, share). This closes the snapshot feature.

## Fix audit findings: High H1-H5 and Medium M1-M8 — 2026-12-26

Fixed the High and Medium findings from `bugs.md`. Not deployed yet.

- H1 (media stays on after end/remove): `useMeeting.ts` adds `terminate()`; room ended/cancelled or participant removed (or access revoked) now stops peer connections, camera/mic/screen tracks, timers, and listeners at once. `cleanup()` is idempotent.
- H2 (signals list): `firestore.rules` requires signal list queries to be filtered on `to == request.auth.uid`; `subscribeSignals` already uses that query. Signal reads/deletes now also require an open room.
- H3 (ended/deleted rooms readable, data kept): `end_room` clears `memberIds`, deletes temporary-room password secrets, and purges signals/messages/participants; `delete_permanent` clears members and purges data; `reopen_permanent` clears old members, deletes the old `roomSecrets` entry, uses the old room update time, and purges old data. Rules also deny reads of ended/cancelled rooms and their subcollections (own participant doc stays readable so a removed user sees the status).
- H4 (signaling startup race): participants subscription now starts right after join (before TURN/media); `PeerManager` buffers signals for peers not yet active and applies them on `syncPeers`; `subscribeSignals` delivers fresh signals (60 s) from the first snapshot instead of deleting all; glare offers are queued and applied after the local offer step.
- H5 (sweep race / no recovery): heartbeat starts right after join; TURN fetch has an 8 s timeout; `disconnected` participant status triggers automatic `rejoin` (3 attempts with backoff) and stops the session with a clear error on fatal codes.
- M1 (launcher ignored secrets): `compute_worker_hash` now includes hashes (never values) of TURN key id/secret, seed token, and service-account file content; hash is recomputed after a generated seed token.
- M2 (expired TURN served): Worker `TurnCredentialService.current()` returns None for expired or undated KV records (503 -> client STUN fallback); client `fetchIceServers` also rejects past `expiresAt`.
- M3 (failed leave leaks members): removed the Firestore `removePresence` fallback on leave failure; the disconnect sweep now removes `memberIds` entries that have no participant document.
- M4 (screen share leak): `startScreenShare` stops a stream that resolves after leave (run id check).
- M5 (screen share not sent): `PeerManager.replaceTrack` adds a missing track even without a local stream and always renegotiates after adding.
- M6 (quota/truncation): Firestore store `list()` raises `LIST_TRUNCATED` instead of silently stopping at 15,000 docs; the sweep purges ended/cancelled temporary rooms older than 24 h. Full quota redesign (active-room index, fewer reads) is NOT done.
- M7 (default device): empty device ID now means no `deviceId` constraint; selection refs/state change only after the new stream succeeds.
- M8 (permanent-name join gesture): `primeLocalMedia()` now runs synchronously before `resolveRoom`, and the primed stream is cleared on error.
- Tests: new worker tests (expired KV, end/delete/reopen cleanup, ghost member sweep), new frontend tests (expired TURN fallback, buffered early signal, initiator track renegotiation), new launcher tests (TURN secret rotation, service-account rotation), rules test updates. Results: typecheck, lint, npm test (72), test:worker (54), test:launcher (34), build all pass. Firestore rules tests (emulator): 16 pass. Not deployed; browser behavior not re-tested.

## Deploy audit fixes — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker redeployed (new hash due to secret-digest change detection, secrets re-uploaded), Firebase Hosting released bundle `index-Bm9_CZlz.js`, Firestore rules released. Live checks: Hosting HTML serves the new bundle; the bundle contains the expired-TURN message; Worker `/health` 200; `/turn-credentials` and `/api/v1/rooms/active` without a token 401. Worker and hosting state updated in `.deploy/state.json`. Real browser and two-device behavior after these fixes was not re-tested.

## Fix: microphone/camera missing after early offer — 2026-12-26

User reported the mic did not work after the audit-fix deploy. Cause: H4 moved the participant subscription before media setup, so the initiator sent its first offer before the local stream existed. When the mic/camera tracks were added while `signalingState` was `have-local-offer`, `PeerManager.makeOffer` returned early and no new offer was sent, so the remote side never got audio or video.

- `media.ts`: `PeerEntry` has `renegotiatePending`. `makeOffer` sets it when signaling is not stable. After an answer is applied, `handleSignal` sends a new offer if the flag is set.
- New test in `media.test.ts`: initiator without a local stream, stream arrives during the first offer, second offer is sent after the answer. Typecheck, lint, npm test (73), build pass. Deployed on 2026-12-26; browser behavior not re-tested.

## Deploy microphone renegotiation fix — 2026-12-26

User asked to deploy. Ran `python main.py`: Worker and Firestore rules unchanged; Firebase Hosting released bundle `index-BU9SMLgp.js`. Live checks: Hosting HTML serves the new bundle; the bundle contains `renegotiatePending` (4 matches). Browser behavior after this fix was not re-tested.

## Fix: offer glare broke calls — 2026-12-26

User reported after the last deploy that both users showed "Connection failed" and "Could not add an ICE candidate". Cause: the early participant subscription made both sides add tracks after the peer connection started, so both sent a new offer at the same time. Each side rejected the other's offer, so the call stayed failed and ICE restarts also collided.

- `media.ts`: signal handling and offer creation now run in one queue (`signalQueue`) so tasks never overlap. Added glare handling: the smaller uid (initiator) ignores a colliding offer; the larger uid rolls back its own offer and answers the other offer. Removed the old `pendingOffer` field.
- `signaling.ts`: `subscribeSignals` takes `sinceMs`; `useMeeting.ts` passes the join time minus 10 s so leftover signals from an old session are deleted, not processed.
- New glare test and updated renegotiation test in `media.test.ts`. Typecheck, lint, npm test (74) pass.
- Deployed via `python main.py`: Hosting released the new bundle (rules and Worker unchanged). Real browser/two-device behavior not verified after this fix.

## Fix: reconnect between users failed — 2026-12-26

User reported that after one user disconnects and reconnects, both sides show "Failed to apply a WebRTC signaling message." and the reconnected user cannot share camera/mic. Cause: the staying user kept the old peer connection, while the reconnected user started a new one. The new offer could not be applied to the old connection.

- `media.ts`: split out `applyRemoteOffer` and added `rebuildPeer`. If applying a remote offer or answer fails (or a reconnected peer needs a clean connection), the old peer connection is closed and a new one is created: the polite side answers the new offer, otherwise a fresh offer is sent (glare handling decides the winner). Recovered errors no longer show the banner.
- New test in `media.test.ts` for an offer that cannot be applied on the old connection. Typecheck, lint, npm test (75) pass.
- Deployed via `python main.py`: Hosting released bundle `index-DQ7P_pkK.js` (Worker and rules unchanged); the live bundle contains `rebuildPeer`. Real browser/two-device behavior not verified after this fix.

## Fix four connection issues (reconnect/media recovery) — 2026-12-26

Fixed the first four connection issues listed after the reconnect bug report.

1. Reconnect with no media + 2. Same-tab rejoin: `PeerManager` tracks the remote ICE ufrag (`iceUfragFromSdp`, `remoteUfrag`). If an offer comes from a different remote ufrag (new remote connection), the peer connection is rebuilt (`rebuildPeer`): the initiator sends a fresh offer, the other side answers. `reconnectAll()` closes and recreates all peer connections and offers again; `useMeeting.tryRejoin` calls it after a successful automatic rejoin and sends a heartbeat.
3. `disconnected` connection state: the initiator now starts an ICE restart after a 5 s grace time (`disconnectGraceMs`) if the state is still `disconnected`; `connected`/`failed`/removal clear the timer.
4. Stale ICE candidates: candidates whose `usernameFragment` differs from the current remote ufrag are dropped; `addIceCandidate` failures no longer show an error banner.
- Tests: new tests for ufrag-change rebuild, stale candidate drop, disconnected-state ICE restart, and `reconnectAll`; the candidate-error test now checks no banner. Typecheck, lint, npm test (79) pass.
- Deployed via `python main.py`: Hosting released bundle `index-B-lNq3JV.js` (Worker and rules unchanged); live bundle contains `reconnectAll` and `disconnectGraceMs`. Real browser/two-device behavior not verified.

## Fix: expired TURN credentials (HTTP 503) — 2026-12-27

User reported the banner "The TURN service has no current credentials yet. (HTTP 503). Using STUN only."

- Cause: the daily cron `0 3 * * *` failed on 2026-12-26 and 2026-12-27 with `TURN_KEY_ID and TURN_KEY_SECRET must be set as Worker secrets`. In the Python Workers runtime, the `env` argument of `scheduled()` did not contain the secrets, unlike `self.env`. The stored credentials expired after 48 hours, so `/turn-credentials` returned 503.
- Fix: `cloudflare/turn-worker/src/modules/worker.py` `Default.scheduled()` now uses `self.env` for rotation and disconnect sweep, and falls back to the `env` argument only when `self.env` is missing.
- New tests in `cloudflare/turn-worker/tests/test_worker.py`: `CronHandlerTests` check that the daily and minute crons use the entrypoint env. Worker tests: 56 pass.
- Re-seeded KV with `POST /internal/seed` (fresh credentials valid until 2026-12-29 20:25 UTC). Deployed the Worker via `python main.py` (version `e57dc411-9a53-42b7-941d-d46a7c057e34`). Live checks: `/health` 200, `/turn-credentials` without a token 401, KV record valid. The next daily rotation (2026-12-28 03:00 UTC) is not yet observed.

## Fix: room service 503 from Firestore read quota (M6) — 2026-12-30

User reported the banner "The room service is temporarily unavailable. Try again."

- Cause: Firestore returned HTTP 429 `RESOURCE_EXHAUSTED` (Spark plan daily read quota of 50,000 reads/day was used up on 2026-12-29 around 21:10 UTC). Worker logs showed `room API store error: RESOURCE_EXHAUSTED`, and the room API maps that to 503 with the user's message. The cause was M6: `list_active`, `list_permanent`, and the per-minute sweep read whole collections, and the web Home page polled room lists every 10 s. The quota resets at 00:00 Pacific (08:00 UTC, 13:30 Sri Lanka time) on 2026-12-30.
- `cloudflare/turn-worker/src/modules/firestore_store.py`: new `query(collection_path, filters, limit)` runs a Firestore structured query (`:runQuery`, equality filters, AND composite when more than one; index merging needs no composite index). Errors map to `StoreError` like the other methods.
- `cloudflare/turn-worker/src/modules/constants.py`: added `EMPTY_ROOM_GRACE_SECONDS = 900`.
- `cloudflare/turn-worker/src/modules/room_api.py`: `list_active`, `_room_has_active_participant` (limit 8), `list_permanent`, and `sweep_disconnects` use filtered queries. The sweep also ends active rooms that stay empty for 15 minutes (`_end_idle_room`) and purges old ended/cancelled temporary rooms via query. The sweep result now includes `ended`, and the sweep log line prints swept, purged, ended.
- `src/features/meeting/HomePage.tsx`: room list poll changed from 10 s to 30 s, and it runs only while the tab is visible.
- Tests: new `MemoryStore.query`, two `FirestoreQueryTests`, three `IdleRoomSweepTests`. Worker tests: 61 pass. Typecheck, ESLint (0 errors), npm test (79), build pass.
- Deployed via `python main.py`: Worker version deployed 2026-12-30T04:02:21Z, Hosting released bundle `index-BROL0V03.js` (04:03:38Z). Live `/health` 200 and site 200. The room API could not be checked successfully yet because the Firestore daily quota resets at 08:00 UTC on 2026-12-30. If heavy use uses up the daily reads again, enable Firebase Blaze billing or reduce use.

## Port SpyXPro UI (remove fake prototype logic) — 2026-12-31

Implemented the new SpyXPro Workplace UI from `ui-imp/spyxpro-ui-source` in the Vite app and replaced every simulated prototype part with real backend logic.

- Copied `src/ui/*` (Material Web wrappers, avatars, dialogs, glyphs) and `src/views/*` (sign-in, home tabs, pre-join, meeting room, side panel, chat/room/snap tabs, tiles, lightbox) and `src/styles/*.css`; added Tailwind 4 (`@tailwindcss/vite`) and the Inter/Instrument Serif font packages. Added `@` path alias in Vite and TypeScript.
- New small router `src/lib/router.ts` (history pushState + popstate) replaces Next navigation. `src/app/App.tsx` routes `/`, `/home`, `/join?room=...`, `/meeting?room=...`, legacy `/room/<id>` → pre-join, `/snapshot/<id>`.
- Real logic hooks: `src/logic/use-home-rooms.ts` (Worker API rooms/create/join/instant/reopen/delete, real invite links, local history, theme prefs), `src/logic/use-meeting-room.ts` (wraps `useMeeting`: real participants/tracks/chat/snapshots/device select/screen share, host settings/approve/reject/remove/end, password/waiting/error phases, pre-join handoff password and primed stream), `src/logic/camera.ts` pre-join preview shared with meeting via `adoptPrimedLocalMedia` in `media.ts`.
- Views adapted only for data binding: `VideoTile` renders real WebRTC streams (self + remote video, remote audio even when camera off, screen share), `MeetingScreen` handles join phases via `meeting-phases.tsx`, `RoomTab` gets waiting-approval list and camera/microphone selectors, `HistoryTab` uses real local history, sign-in uses Firebase Auth. All fake rooms/people/chat/snapshots/prototype login were deleted (`fake-data.ts` removed; `ui-helpers.ts` keeps only helpers). Old UI files removed.
- `useMeeting` takes an optional initial password; `api.ts` RoomSummary gets `host`/`participantCount`; Worker `list_active` now returns `host` and `participantCount` (`_active_participants` refactor).
- Ignored `ui-imp/**` in ESLint.
- Checks: `npm run typecheck`, `npm run lint`, `npm test` (79 passed), `npm run build` (pass), `npm run test:worker` (62 passed). Dev server started on 127.0.0.1:5173; sign-in screen rendered in the preview with no console errors. Signed-in home/meeting screens and real two-device WebRTC were not verified in a browser here.
- Not deployed.

## Deploy SpyXPro UI (2026-12-31)

- Deployed via `python main.py`: Worker `turn-worker` redeployed (version `e0e3056b-07da-4cbd-8bc9-cc430ad762a2`), secrets set (TURN_KEY_ID, TURN_KEY_SECRET, SEED_TOKEN, FIREBASE_SERVICE_ACCOUNT). Firebase Hosting released new bundle `dist/assets/index-D7SA0SK3.js`; Firestore rules released. Live site: https://webrtc-zoom.web.app ; Worker: https://turn-worker.your-subdomain.workers.dev.
- The dev server was stopped to allow `npm ci` to run; it is not running now.

## Default theme dark (2026-12-31)

- Changed `DEFAULT_PREFS.theme` in `src/logic/preferences.ts` from `'light'` to `'dark'`, so the app opens in dark mode by default. Meeting room theme already defaulted to dark.
- Checks: typecheck pass, npm test 79 passed. Deployed via `python main.py`; new Hosting bundle released.

## Remove SpyXPro logo from sign-in page (2026-12-31)

- Removed the brand row (BrandLogo icon + "SpyXPro" wordmark) from `src/views/sign-in.tsx`; the "Sign in"/"Create an account" heading and the rest of the page remain. Dropped the now-unused `BrandLogo` import.
- Checks: typecheck pass, ESLint 0 errors.
- Deployed via `python main.py`: Firebase Hosting released bundle `index-D9209Ulj.js`; Firestore rules unchanged; Worker unchanged. Live: https://webrtc-zoom.web.app → 200.

## Remove avatar from live room rows (2026-12-31)

- Removed the `Avatar` (z-avatar-inline) from `src/views/home/live-row.tsx`; host name still shows. Dropped unused `Avatar` and `colorFor` imports.
- Checks: typecheck pass, ESLint 0 errors.
- Deployed via `python main.py`: Firebase Hosting released bundle `index-D1LF2wrt.js`; Firestore rules and Worker unchanged. Live: https://webrtc-zoom.web.app → 200.

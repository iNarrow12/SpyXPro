<div align="center">

<img src="img/banner.png" alt="SpyXPro banner" width="720">

# SpyXPro

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%7C%20Firestore%20%7C%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-peer--to--peer-6b5cf6?logo=webrtc&logoColor=white)](https://developer.mozilla.org/en-US/docs/WebRTC_API)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-TypeScript-646CFF?logo=vite&logoColor=white)](https://vitejs.dev/)

</div>

**Real-time video and audio meeting app for situations where you cannot talk out loud. Built for security teams using an invisible covert earpiece and a camera for live communication.**

---


A real-time video and audio meeting app for situations where you cannot talk out loud. It is built for security teams using an invisible covert earpiece and a camera for live communication. It uses Firebase Authentication for sign-in, Cloud Firestore for rooms, presence, WebRTC signaling, and chat, Firebase Hosting for the web app, and WebRTC for live audio, video, and screen sharing. A Python Cloudflare Worker rotates and serves Cloudflare TURN credentials.

Scope: a simple WebRTC mesh for one-to-one and small calls, up to 8 participants per room (enforced in code and Firestore rules). Every participant connects to every other participant. TURN helps with restrictive NATs and firewalls, but it does not make a mesh scalable. Large meetings need an SFU, which is not included.

There is also an Android streaming backend API for a join-only Android client. See [docs/ANDROID_API.md](docs/ANDROID_API.md) for endpoints, schemas, error codes, and test steps. The Android app itself is not in this repo.

## Table of contents

- [Features](#features)
- [Deployment status](#deployment-status-webrtc-zoom)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Firestore data model and Security Rules](#firestore-data-model-and-security-rules)
- [Web UI (SpyXPro)](#web-ui-spyxpro)
- [Local development](#local-development)
- [Configuration values](#configuration-values)
- [One-command deployment](#one-command-deployment)
- [Android streaming backend API](#android-streaming-backend-api)
- [TURN credential rotation, expiry, and refresh](#turn-credential-rotation-expiry-and-refresh)
- [Costs and quotas](#costs-and-quotas)
- [WebRTC notes and limits](#webrtc-notes-and-limits)
- [Security checklist](#security-checklist)
- [Testing summary](#testing-summary)

---

## Features

- Sign in with Google or email/password (Firebase Authentication).
- Create a meeting with a random room ID, or join by room ID or invite link (`/room/<id>`).
- Participant grid with local preview and remote streams, plus names and mic/screen badges.
- Room-scoped live chat. Messages are create-only for room members, up to 2000 characters.
- Snapshots: a Snapshot button on each video tile saves the current frame as a PNG in the browser's IndexedDB (never uploaded). The Snapshots gallery offers Open, Copy, Share, and Delete. The newest 60 snapshots are kept per browser.
- Camera and microphone controls, device selection, screen sharing with `getDisplayMedia()`.
- WebRTC offer/answer and ICE candidate exchange through Firestore, with Cloudflare STUN plus TURN from the Worker.
- TURN config refresh before credentials expire, with ICE restart for existing connections.
- Clear loading, permission, device, network, and Firebase errors in the UI.
- Discoverable active rooms, permanent room names (case-insensitive, reserved atomically, reopen to a new room ID), and temporary or permanent rooms.
- Optional room passwords (stored only as salted PBKDF2 hashes in a backend-only collection), room lock, host approval, and host controls.
- Host-controlled disconnect timeout (10-3600 seconds, default 60). A Worker cron sweep marks timed-out participants as disconnected and removes their tile, while keeping the stable `hostUid` so a streamer can reconnect later.
- JSON HTTP API under `/api/v1` for Android streamers and the web client: Firebase ID token auth, join/rejoin/leave, active room list, resolve, permanent names, and host actions. Android clients are join-only.
- Cleanup of tracks, peer connections, listeners, presence, and signals on leave or page hide.

## Deployment status (webrtc-zoom)

- Firebase Hosting: https://webrtc-zoom.web.app (deployed, SPA rewrite active so `/room/<id>` links work).
- Firestore: `(default)` database in `nam5`; rules compiled and released.
- Authentication: Email/Password sign-in and authorized domains are configured. Google sign-in is not enabled yet; the Google button shows an explicit "not enabled" error until you enable it in the Firebase console.
- Cloudflare Worker and TURN: deployed at https://turn-worker.inarrow12.workers.dev. The `TURN_KV` namespace exists and is seeded. Worker secrets `TURN_KEY_ID`, `TURN_KEY_SECRET`, and `SEED_TOKEN` are set. `VITE_TURN_CONFIG_URL` points at the Worker and is in the deployed build. `GET /health` returns 200; `GET /turn-credentials` without a valid Firebase token returns 401. TURN relay on real networks is still unverified.
- Launcher state: `.deploy/state.json` records the deployed Worker (seeded) and Hosting. Run `python main.py` again after changing app or Worker inputs.
- Android room API: code, web client, and rules are implemented and tested locally, but not deployed live yet. Deployment now needs `firebase.serviceAccountFile` in `cred.json`, then run `python main.py`. See [docs/ANDROID_API.md](docs/ANDROID_API.md) section 11.

### Console and setup links

| Task | Link |
| --- | --- |
| Firebase project overview | https://console.firebase.google.com/project/webrtc-zoom/overview |
| Enable Google sign-in | https://console.firebase.google.com/project/webrtc-zoom/authentication/providers |
| Authorized domains | https://console.firebase.google.com/project/webrtc-zoom/authentication/settings |
| Firestore data and rules | https://console.firebase.google.com/project/webrtc-zoom/firestore/rules |
| Hosting dashboard | https://console.firebase.google.com/project/webrtc-zoom/hosting |
| Firebase web app settings | https://console.firebase.google.com/project/webrtc-zoom/settings/general |
| Live app | https://webrtc-zoom.web.app |
| Cloudflare TURN keys | https://dash.cloudflare.com/?to=/:account/realtime/turn |
| Cloudflare API tokens | https://dash.cloudflare.com/profile/api-tokens |
| Cloudflare Workers and KV | https://dash.cloudflare.com/?to=/:account/workers-and-pages |

### Finish Cloudflare Worker and TURN setup (one time)

1. Create the TURN key in the Cloudflare dashboard under Realtime > TURN Server. Copy the key ID (`uid`) and the secret (shown once, starts with `k1`). Put them in `cred.json` as `cloudflare.turnKeyId` and `cloudflare.turnKeySecret`.
2. Create a least-privilege API token under My Profile > API Tokens > Create Custom Token with these Account permissions: Workers Scripts (Edit), Workers KV Storage (Edit), Account Settings (Read). Set Account Resources to your account. Copy the token once and put it in `cred.json` as `cloudflare.apiToken`.
3. Copy your account ID from the dashboard and put it in `cred.json` as `cloudflare.accountId`.
4. Set the Worker URL. This project uses the `inarrow12` workers.dev subdomain, so the URL is `https://turn-worker.inarrow12.workers.dev`. For a new account, deploy once so wrangler prints the URL, then put it in `cred.json` as `cloudflare.workerUrl`. Leave `kvNamespaceId` and `seedToken` empty; the launcher creates them.
5. Run `python main.py`. It deploys the Worker, sets the secrets, creates the KV namespace, seeds KV, builds the app, and deploys Hosting and rules.
6. Check relay (optional). Open the live app, sign in, join a room, and confirm the console log `[meeting] ICE configuration source: worker` appears, not `stun-fallback`.

## How it works

- Firebase Authentication manages sign-in. Every room action requires a signed-in user.
- Cloud Firestore stores rooms, participant presence, short-lived signaling documents, and chat messages. It does not carry media.
- WebRTC carries audio, video, and screen-share media directly between browsers, or through TURN when a direct path fails.
- The Cloudflare Worker (`cloudflare/turn-worker/src/main.py`, Python Workers runtime) runs a daily UTC cron at 03:00 that calls the Cloudflare TURN API with `ttl=172800` seconds (48 hours) and stores only the short-lived `iceServers` value plus its expiry in `TURN_KV`. A failed rotation keeps the previous value. `GET /turn-credentials` validates the caller's Firebase ID token server-side, applies a per-user rate limit, and returns the current KV value. It never generates credentials and never trusts a client-supplied user ID. `POST /internal/seed` is the protected first-deployment path and requires the `SEED_TOKEN` secret. `GET /health` returns `{"ok": true}`. Worker secrets: `TURN_KEY_ID`, `TURN_KEY_SECRET`, `SEED_TOKEN`. Vars: `FIREBASE_PROJECT_ID`, `ALLOWED_ORIGINS`. Binding: `TURN_KV`.
- Root `main.py` is a local, no-argument deployment launcher, separate from the Worker program.

Group-size scope: the mesh is intended for small calls only.

## Project structure

```
.
├── AGENTS.md
├── README.md
├── log.md
├── main.py
├── cred.example.json
├── .env.example
├── .gitignore
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── index.html
├── package.json
├── vite.config.ts
├── vitest.rules.config.ts
├── eslint.config.js
├── rules-tests/
├── tests/
├── docs/
├── src/
└── cloudflare/
    └── turn-worker/
```

## Firestore data model and Security Rules

The signaling contract stays compatible with the original web client: same paths, same field names, same offer/answer/candidate documents.

- `rooms/{roomId}`: title, createdBy, createdAt, updatedAt, memberIds[], type (temporary/permanent), status (active/ended/cancelled), permanentName?, permanentNameKey?, discoverable, locked, requiresApproval, requiresPassword, disconnectTimeoutSeconds
- `rooms/{roomId}/participants/{uid}`: uid, displayName, role (host/viewer/streamer), clientType (web/android), status (active/waiting/disconnected/removed), joinedAt, updatedAt, lastSeenAt, cameraOn, micOn, screenSharing, hostUid?, approvedAt?
- `rooms/{roomId}/signals/{signalId}`: from, to, type (offer/answer/candidate), sdp? or candidate?, createdAt
- `rooms/{roomId}/messages/{messageId}`: uid, displayName, text, createdAt
- Backend-only (denied to all clients): `roomSecrets/{roomId}` (password salt/hash/iterations), `permanentNames/{nameKey}`

Rules summary:

- Rooms are created and changed only by the Worker backend. Clients cannot create rooms, change membership, change settings, reserve names, or delete rooms. Room reads require membership.
- Only active members may read participants, signals, chat, and write signaling/chat. Waiting, disconnected, and removed participants are not in memberIds and cannot signal, chat, or update presence.
- Clients update only their own participant document, and only cameraOn, micOn, screenSharing, updatedAt, and lastSeenAt. Both timestamps must be the server time. Role, status, membership, and admission are Worker-controlled. A client may get its own participant document and delete its own presence.
- Signals: sender must be the caller, recipient must be another member, fields are validated (sdp up to 30000, candidate up to 2000), updates denied, and only sender or recipient may get/delete a signal.
- Chat: members only, uid must match auth.uid, 1-2000 non-whitespace characters, exact fields, create-only.
- Signaling, chat, and presence updates are denied when the room is ended or cancelled.
- `roomSecrets`, `permanentNames`, and every other path are denied to clients.

Chat messages are kept until you delete them. Set a Firestore TTL policy on `createdAt` in the messages collection group if you need automatic retention. Presence is removed on leave; if a browser crashes, a stale presence document can remain until removed.

## Web UI (SpyXPro)

The frontend uses the SpyXPro Workplace UI: React views, Material Web controls, Tailwind 4 styles. The UI visuals and layout are kept as designed. Only the prototype's simulated logic was replaced with real logic:

- Sign-in: real Firebase Auth (Google, email/password, password reset).
- Home: real permanent rooms, active rooms, create/join/instant meeting through the Worker API, invite links, local recent-meeting history, settings.
- Pre-join: real camera preview handed to the meeting so the camera is not opened twice. Password entry for protected rooms.
- Meeting: real meeting room with live remote video/audio, mic/camera/screen share, chat, snapshots (IndexedDB), device selection, host settings/approval/remove/end, and joining/waiting/password/error phase screens.
- Routes: `/` and `/home` (Workplace shell), `/join?room=...` (pre-join), `/meeting?room=...` (meeting), legacy invite links `/room/<id>` open pre-join, `/snapshot/<id>` opens a saved snapshot.
- Worker active-room list now also returns host display name and participantCount.

New dependencies: tailwindcss, @tailwindcss/vite, @fontsource-variable/inter, @fontsource/instrument-serif.

## Local development

Requirements: Node.js 20+ (with npm/npx) and a modern browser. localhost is a secure context for camera/microphone/screen capture.

1. Install dependencies: `npm install`
2. Create `.env.local` from `.env.example` and fill in the Firebase web-app values (public) and later `VITE_TURN_CONFIG_URL`.
3. Create a Firebase project, enable Authentication (Google and Email/Password providers), and create a Firestore database. The app targets the Spark plan and uses no Cloud Functions.
4. Start the app: `npm run dev` (serves http://127.0.0.1:5173).
5. Firestore rules against the emulator: `npm run test:rules`.

Scripts:

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server on 127.0.0.1:5173 |
| `npm run build` | Type-check and production build to dist/ |
| `npm run preview` | Preview the production build |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm test` | Vitest unit tests |
| `npm run test:rules` | Firestore Security Rules tests in the Firebase Emulator |
| `npm run test:worker` | Python Worker unit tests |
| `npm run test:launcher` | Launcher unit tests |

For TURN in local development, add `http://localhost:5173` and `http://127.0.0.1:5173` to `cloudflare.allowedOrigins` and put the deployed Worker URL plus `/turn-credentials` in `.env.local` as `VITE_TURN_CONFIG_URL`. Without it, the app falls back to Cloudflare STUN and shows a warning banner.

## Configuration values

Frontend environment variables (all `VITE_*` values are public; never put secrets there):

```
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_TURN_CONFIG_URL=https://turn-worker.inarrow12.workers.dev/turn-credentials
VITE_API_BASE_URL=https://turn-worker.inarrow12.workers.dev/api/v1
```

`VITE_API_BASE_URL` is optional: when empty, the client derives `<turn-worker-origin>/api/v1` from `VITE_TURN_CONFIG_URL`.

`cred.json` (copy `cred.example.json`; gitignored; never commit):

- `firebase.projectId`: Firebase project ID.
- `firebase.serviceAccountFile`: optional in the template, required for deployment. Path to a Firebase Admin service-account JSON key. Save it outside git. The launcher uploads its content as the Worker secret `FIREBASE_SERVICE_ACCOUNT`.
- `firebase.hosting.{apiKey, authDomain, storageBucket, messagingSenderId, appId}`: public web-app settings; the launcher passes them to the build as `VITE_*`.
- `cloudflare.accountId`: Cloudflare account ID.
- `cloudflare.apiToken`: least-privilege Cloudflare API token.
- `cloudflare.workerName`: Worker name (use `turn-worker` to match wrangler.jsonc).
- `cloudflare.workerUrl`: deployed Worker URL, e.g. `https://turn-worker.your-subdomain.workers.dev`.
- `cloudflare.turnKeyId` and `cloudflare.turnKeySecret`: Cloudflare TURN key.
- `cloudflare.kvNamespaceId`: optional. Leave empty and the launcher creates the `TURN_KV` namespace.
- `cloudflare.firebaseProjectId`: must equal `firebase.projectId`.
- `cloudflare.allowedOrigins`: comma-separated origins allowed by CORS.
- `cloudflare.seedToken`: optional. Leave empty and the launcher generates a random value on first Worker deployment.

No Firebase service-account secret value is stored in `cred.json`; Firebase deploys use the Firebase CLI's local sign-in. The separate Firebase Admin service-account key is referenced by path and uploaded only as the Cloudflare Worker secret `FIREBASE_SERVICE_ACCOUNT`. It never goes to the frontend, Firestore, source, or config files. The target is still the Spark plan; this adds no Cloud Functions.

## One-command deployment

Required tools on PATH: Node.js (`node`, `npm`, `npx`), uv (https://docs.astral.sh/uv/, runs pywrangler for the Python Worker), and the Firebase CLI (`npm install -g firebase-tools`). Sign in once with `firebase login`. Cloudflare authentication uses `cloudflare.apiToken` and `cloudflare.accountId` from `cred.json`.

```
python main.py
```

- Takes no command-line arguments (arguments are rejected with exit code 2).
- Validates `cred.json`, `firebase.serviceAccountFile`, required tools, Firebase sign-in, and project files before deploying. Missing or invalid input prints a clear error and exits nonzero.
- Worker target (deployed when Worker files, non-secret settings, or wrangler config change, or when KV still needs its first seed): creates the `TURN_KV` namespace if needed, writes Worker name, Firebase project ID, Worker URL, allowed origins, KV binding id, and both cron triggers into `wrangler.jsonc`, runs `uv run pywrangler deploy`, sets the secrets through stdin, and on first deployment calls `POST <workerUrl>/internal/seed`.
- Firebase target (deployed when frontend, Firebase config, or TURN/API URL settings change): `npm ci` (or `npm install` without a lockfile), `npm run build` with the public `VITE_*` values, then `firebase deploy --only hosting,firestore:rules`.
- Records success in `.deploy/state.json` (gitignored) only after each target succeeds. Hashes drive change detection, so an unchanged project prints "Nothing changed".
- Commands are invoked with argument arrays (no shell). Captured output is shown with secret values redacted.
- Manual steps still needed once: create the Firebase project and Firestore database, enable Google and Email/Password sign-in, add your Hosting domain to authorized domains, and generate a Firebase Admin service-account key. In the Cloudflare dashboard: create the TURN key and the API token.

## Android streaming backend API

The Android streaming client is a join-only client using the same Firebase Auth and Firestore signaling contract as the web app. The backend lives in the existing Cloudflare Python Worker.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/v1/rooms/active` | Started temporary and permanent rooms with a live participant |
| GET | `/api/v1/rooms/resolve` | Resolve a room ID or permanent name |
| GET | `/api/v1/rooms/permanent` | List permanent rooms created by the caller |
| POST | `/api/v1/rooms/permanent/delete` | Creator deletes a permanent room |
| POST | `/api/v1/rooms/join` | Join an immediate or permanent room |
| POST | `/api/v1/rooms/rejoin` | Idempotent reconnect with the same stable hostUid |
| POST | `/api/v1/rooms/leave` | Explicit leave |
| POST | `/api/v1/rooms`, `/rooms/settings`, `/rooms/end`, `/rooms/permanent/reopen`, `/rooms/participants/approve`, `/rooms/participants/reject`, `/rooms/participants/remove` | Web host operations; rejected for clientType "android" |

Every request uses `Authorization: Bearer <firebase_id_token>`. The Worker validates the token server-side and derives the user ID from `sub`. Rooms support temporary/permanent types, permanent names, optional passwords (PBKDF2-SHA256 hash in `roomSecrets/{roomId}`), lock, host approval, capacity 8, host remove/reject, and host end. The Worker needs the secret `FIREBASE_SERVICE_ACCOUNT`; if missing, `/api/v1/...` returns 503. Full reference: [docs/ANDROID_API.md](docs/ANDROID_API.md).

## TURN credential rotation, expiry, and refresh

- The Worker's TURN rotation cron runs once per day at 03:00 UTC. A second cron runs the disconnect sweep every minute. It requests credentials from Cloudflare with `ttl=172800` seconds (48 hours) and stores only the short-lived `iceServers` result plus expiry in `TURN_KV`. With daily rotation and a 48-hour TTL there is a 24-hour overlap.
- If Cloudflare fails or returns invalid data, the Worker keeps the previous KV value and logs the failure.
- The app calls `GET /turn-credentials` with the signed-in user's Firebase ID token before creating peer connections. If the endpoint is missing, rejects the token, is rate limited, or has no KV value, the app falls back to public STUN and shows a warning banner.
- Shared credentials can be copied: the `iceServers` value returned to a client is visible to that client and can be used until it expires.
- Rotation does not update open connections: rotating KV affects new requests only. Already-open connections keep using the credentials they were created with. To handle calls longer than the credential lifetime, the app schedules a config refresh (at most 24 hours after fetch, and before expiresAt minus 1 hour), applies the new servers to existing peer connections, and the initiating side restarts ICE with a fresh offer.
- Rate limiting on the read endpoint is in-memory per Worker isolate (30 requests per user per 60 seconds). Cloudflare may run multiple isolates, so this is a reasonable limit, not a global quota.

## Costs and quotas

- Firebase Spark plan: Authentication, Firestore, and Hosting have free quotas; exceeding them requires the paid Blaze plan. This app adds no Cloud Functions.
- Cloudflare Workers Free and KV have free-tier limits. Check current limits before relying on them for a large audience.
- Standalone Cloudflare TURN data may be chargeable. Cloudflare currently charges for TURN traffic when TURN is used without its Realtime SFU. This app does not make the complete service free. See Cloudflare TURN pricing and credential generation docs.

## WebRTC notes and limits

- Serve the app over HTTPS in production. localhost and 127.0.0.1 are allowed for development.
- Camera and microphone permission is requested on the tap or click that joins a room, because mobile browsers (mostly iOS Safari) reject requests after async work. Invite links open a "Ready to join?" screen with a Join button. The app asks for camera and microphone together; if that fails, it tries each device alone. Denied permission, missing devices, busy devices, and unsupported browsers are shown as explicit messages; joining still works without media and "Retry camera and mic" is offered.
- Screen sharing uses `getDisplayMedia()` and stops the captured track when the browser's "Stop sharing" control or the app button ends it, restoring the camera track for peers.
- Offer glare is avoided by a rule: for each pair, the participant with the smaller uid makes the initial offer; the other side answers. ICE candidates that arrive before the remote description are queued. A failed connection triggers an ICE-restart offer from the initiator (up to 3 attempts).
- The web client refreshes presence (`updatedAt`/`lastSeenAt`) every 10 seconds and on tab visibility changes.
- Cleanup on leave/unmount closes all peer connections, stops all tracks (including screen share), calls the leave API, removes the user's presence as a fallback, and detaches Firestore listeners. `pagehide` does a best-effort local cleanup.
- The app does not use React StrictMode in development, because its double-mount would request the camera/microphone twice and race presence writes.
- TURN relay behavior was not verified on a real network. The TURN request, fallback, candidate-type logging, and ICE-restart paths are unit-tested with fakes. To verify relay yourself: create a TURN key, deploy the Worker and app, join from two networks with restrictive NAT/firewall, and confirm the browser console logs ICE candidates of type `relay` and that media still connects.

## Security checklist

- Authenticated users only; Firestore rules validate room membership for reads and writes. Clients cannot create rooms or change room settings, membership, or permanent names; only the Worker Admin path can.
- Client-supplied user IDs are not trusted. The Worker derives identity from the verified Firebase ID token.
- Passwords are stored only as salted PBKDF2-SHA256 hashes in `roomSecrets/{roomId}` (denied to clients) and checked with constant-time comparison and per-user rate limiting (8 attempts per 60 seconds).
- Field, type, and size validation in both Firestore rules and the Worker. Room and permanent-name creation are atomic Firestore commits with existence preconditions.
- Signals are short-lived and deleted after processing. Chat is create-only and bounded in size. Removed and timed-out participants have pending signals deleted.
- No Cloud Functions. No Firebase service-account secret in the repo, frontend, Firestore, KV, Worker config, or source. The service-account JSON is referenced by a gitignored path and uploaded only as the Worker secret `FIREBASE_SERVICE_ACCOUNT`.
- `cred.json` and the service-account key file are gitignored; only `cred.example.json` with placeholders is committed.
- Limitation: without Firebase App Check or device attestation, the backend cannot cryptographically distinguish an Android app from a browser using the same Firebase account. Android endpoints reject `clientType: "android"` on host operations and Firestore rules deny client room writes. Use separate streamer accounts and enable App Check for stronger separation.

## Testing summary

| Suite | Command | Covers |
| --- | --- | --- |
| Frontend unit tests | `npm test` | API client, room membership, room ID/link parsing, chat validation, presence, media errors, device handling, TURN fetch, PeerManager offers/answers/candidates, glare handling, ICE restart, peer cleanup |
| Firestore rules | `npm run test:rules` | Unauthenticated access, client room create/update/delete denial, backend-only collections denied, member-only reads, participant update restrictions, self-only presence delete, ended-room write denial, chat validation, signal validation, unknown collections |
| Worker | `npm run test:worker` | TURN rotation plus room API: Admin JWT, Firestore REST, API auth, active room listing, resolve, join, permanent names, passwords, approval, lock, capacity, host remove/end, rejoin, disconnect sweep, leave, Android restrictions |
| Launcher | `npm run test:launcher` | CLI arguments, missing/invalid cred.json, missing tools, Firebase sign-in check, change detection, deploy ordering, KV namespace creation, seed token, service-account validation/upload/redaction, command failures, state recorded only after success |

Not verified: the updated web UI was not viewed in a browser; no Android device or emulator was available, so Android camera/audio, Android-to-web WebRTC media, and TURN relay on real networks are untested; and the new API build was not deployed live (needs `firebase.serviceAccountFile`). See [docs/ANDROID_API.md](docs/ANDROID_API.md) section 12 for a reproducible device test procedure.
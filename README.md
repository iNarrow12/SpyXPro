<div align="center">

<img src="img/banner.png" alt="SPYXPRO logo" width="720">

</div>

<div align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%7C%20Firestore%20%7C%20Hosting-FFCA28?logo=firebase&logoColor=black)](https://firebase.google.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-peer--to--peer-6b5cf6?logo=webrtc&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vitejs.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

</div>

**Real-time video and audio meeting app for situations where you cannot talk out loud. Built for security teams using an invisible covert earpiece and a camera for live communication. used to cheat in exams**

---

## Table of contents

- [Demo](#demo)
- [Overview](#overview)
- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Cleanup](#cleanup)
- [Limitations](#limitations)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [Credits](#credits)
- [License](#license)

---

## Demo

Full demo of SPYXPRO in action (local file — click the poster to play):

<div align="center">

<a href="img/video.mp4"><img src="img/video.gif" alt="Watch the SPYXPRO demo video" width="720"></a>

</div>

---

## Overview

SPYXPRO has no custom REST server of its own for media. Its backend surface is:

- **Firebase Auth** — accounts and sign-in (Google and email/password)
- **Cloud Firestore** — rooms, participants, presence, signaling, chat, and security rules
- **WebRTC** — the actual audio, video, and screen-share media, sent directly between browsers (or through TURN)
- **A Python Cloudflare Worker** — rotates and serves Cloudflare TURN credentials, plus a JSON HTTP API for Android streamers and the web client
- **Firebase Hosting** — serves the web app as a single-page app

The Android streaming client is a join-only client that uses the same Firebase Auth and Firestore signaling contract. See [docs/ANDROID_API.md](docs/ANDROID_API.md) for endpoints, schemas, error codes, and test steps. The Android app itself is not in this repo.

### Scope

A simple WebRTC mesh for one-to-one and small calls, up to 8 participants per room (enforced in code and Firestore rules). Every participant connects to every other participant. TURN helps with restrictive NATs and firewalls, but it does not make a mesh scalable. Large meetings need an SFU, which is not included.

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

---

## Requirements

| Requirement | Notes |
| --- | --- |
| Modern browser | Camera, microphone, WebRTC, IndexedDB, and Web Crypto are used. |
| Secure context | HTTPS, or `localhost` on the same device. Mobile camera/mic and password proofs do not work over plain LAN HTTP. |
| Node.js 20+ and npm | Needed for the dev server, build, and tests. |
| Python 3 + uv | Needed by `main.py` to deploy the Cloudflare Worker via pywrangler. |
| Firebase CLI | Needed for Firebase deploy. Install with `npm install -g firebase-tools`. |
| Firebase project | Email/Password and Google Authentication, plus a Firestore database. |
| Cloudflare account | For TURN keys, the Worker, and KV. |
| Internet access | The Firebase JS SDK is loaded from gstatic.com; restrictive networks may need TURN. |

---

## Installation

```bash
git clone https://github.com/iNarrow12/SpyXPro.git
cd SpyXPro
npm install
```

Then point the app at **your own** Firebase project:

1. `firebase login`
2. Create a Firebase project, enable Authentication (Google and Email/Password providers), and create a Firestore database.
3. Copy `cred.example.json` to `cred.json` and fill in your values (see [Configuration](#configuration)).
4. Create `.env.local` from `.env.example` for local development.

---

## Quick start

```bash
npm run dev
```

This starts the Vite dev server at `http://127.0.0.1:5173`. Then:

1. Open `http://localhost:5173`, create an account, and sign in.
2. Create a meeting or join one by room ID.
3. Allow camera and microphone access.
4. Open a second browser profile and join the same room to test.

Stop the server any time with `Ctrl+C`.

Firestore rules against the emulator:

```bash
npm run test:rules
```

---

## Usage

### Home

- Sign in, create an instant meeting, create a permanent room, or join by room ID or invite link.
- View active rooms and your recent meetings.
- Open Settings for device and room options.

### Pre-join

- Enter a room password for protected rooms.
- Preview your camera before joining.
- Join with a chosen display name.

### Meeting

- Live remote video and audio grid, mic/camera/screen-share controls.
- Room-scoped chat.
- Snapshots saved locally in IndexedDB (never uploaded), with a gallery.
- Host controls: lock, approval, remove participant, end meeting, disconnect timeout.
- Device selection and permission/error messages.

### Snapshots

- The Snapshot button on each video tile saves the current frame as a PNG in the browser's IndexedDB.
- The Snapshots gallery offers Open, Copy, Share, and Delete. The newest 60 snapshots are kept per browser.

---

## How it works

```
Browser (React) ──Firestore──▶ Cloud Firestore ◀──Firestore── Browser (React)
        │                      rooms, participants, signals, chat, presence        │
        │                                                                           │
        └────────── WebRTC media (audio + video + screen share, direct peer mesh) ───┘
                              │
                              └── Cloudflare TURN (via Worker) for restrictive NATs
```

1. **Sign-in.** Firebase Authentication manages accounts. Every room action requires a signed-in user.
2. **Rooms.** Cloud Firestore stores rooms, participant presence, short-lived signaling documents, and chat messages. It does not carry media. Rooms are created and changed only by the Worker backend.
3. **Signaling.** WebRTC offer/answer and ICE candidates are exchanged through Firestore. For each pair, the participant with the smaller uid makes the initial offer.
4. **Media.** WebRTC carries audio, video, and screen-share media directly between browsers, or through TURN when a direct path fails.
5. **TURN.** The Cloudflare Worker rotates credentials daily and serves them through `GET /turn-credentials` after validating the caller's Firebase ID token.
6. **Cleanup.** On leave or page hide, tracks, peer connections, listeners, presence, and signals are cleaned up.

---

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
├── cloudflare/
│   └── turn-worker/
└── img/
```

---

## Configuration

Frontend environment variables (all `VITE_*` values are public; never put secrets there):

```
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_TURN_CONFIG_URL=https://turn-worker.your-subdomain.workers.dev/turn-credentials
VITE_API_BASE_URL=https://turn-worker.your-subdomain.workers.dev/api/v1
```

`VITE_API_BASE_URL` is optional: when empty, the client derives `<turn-worker-origin>/api/v1` from `VITE_TURN_CONFIG_URL`.

`cred.json` (copy `cred.example.json`; gitignored; never commit):

- `firebase.projectId`: Firebase project ID.
- `firebase.serviceAccountFile`: optional in the template, required for deployment. Path to a Firebase Admin service-account JSON key.
- `firebase.hosting.{apiKey, authDomain, storageBucket, messagingSenderId, appId}`: public web-app settings.
- `cloudflare.accountId`: Cloudflare account ID.
- `cloudflare.apiToken`: least-privilege Cloudflare API token.
- `cloudflare.workerName`: Worker name (use `turn-worker`).
- `cloudflare.workerUrl`: deployed Worker URL.
- `cloudflare.turnKeyId` and `cloudflare.turnKeySecret`: Cloudflare TURN key.
- `cloudflare.kvNamespaceId`: optional; the launcher creates `TURN_KV`.
- `cloudflare.firebaseProjectId`: must equal `firebase.projectId`.
- `cloudflare.allowedOrigins`: comma-separated origins allowed by CORS.
- `cloudflare.seedToken`: optional; the launcher generates one on first deploy.

No Firebase service-account secret value is stored in `cred.json`. The service-account JSON is referenced by path and uploaded only as the Cloudflare Worker secret `FIREBASE_SERVICE_ACCOUNT`.

---

## Deployment

Required tools on PATH: Node.js (`node`, `npm`, `npx`), uv, and the Firebase CLI (`npm install -g firebase-tools`). Sign in once with `firebase login`.

```bash
python main.py
```

- Takes no command-line arguments.
- Validates `cred.json`, tools, Firebase sign-in, and project files before deploying.
- Deploys the Worker (creates KV, sets secrets, seeds on first run) and Firebase (build + hosting + rules).
- Records success in `.deploy/state.json` (gitignored). Hashes drive change detection.

Manual steps still needed once: create the Firebase project and Firestore database, enable Google and Email/Password sign-in, add your Hosting domain to authorized domains, and generate a Firebase Admin service-account key. In Cloudflare: create the TURN key and the API token.

---

## Cleanup

- Stop the dev server with `Ctrl+C`.
- Snapshots: use Clear in the Snapshots gallery, or clear site data (IndexedDB). Snapshots never leave the browser.
- Emulator data: delete `.firebase/emulator-data/` and restart.
- Dependencies: delete `node_modules/` and reinstall with `npm install`.

---

## Limitations

- **Mesh, not SFU.** Up to 8 participants per room. Every participant connects to every other participant. Large meetings need an SFU, which is not included.
- **TURN relay unverified.** TURN request, fallback, candidate-type logging, and ICE-restart paths are unit-tested with fakes. Real-network relay must be verified by you.
- **No Cloud Functions.** The backend is the Cloudflare Worker; Firebase stays on the Spark plan.

---

## Security notes

- Authenticated users only; Firestore rules validate room membership for reads and writes. Clients cannot create rooms or change room settings, membership, or permanent names; only the Worker Admin path can.
- Client-supplied user IDs are not trusted. The Worker derives identity from the verified Firebase ID token.
- Passwords are stored only as salted PBKDF2-SHA256 hashes in `roomSecrets/{roomId}` (denied to clients) and checked with constant-time comparison and per-user rate limiting.
- Field, type, and size validation in both Firestore rules and the Worker. Room and permanent-name creation are atomic Firestore commits with existence preconditions.
- Signals are short-lived and deleted after processing. Chat is create-only and bounded in size.
- No Firebase service-account secret in the repo, frontend, Firestore, KV, Worker config, or source.
- `cred.json` and the service-account key file are gitignored; only `cred.example.json` with placeholders is committed.
- Without Firebase App Check or device attestation, the backend cannot cryptographically distinguish an Android app from a browser using the same Firebase account. Android endpoints reject `clientType: "android"` on host operations and Firestore rules deny client room writes.

---

## Troubleshooting

- **Camera unavailable on a phone:** use the deployed HTTPS site. Mobile camera and Web Crypto require a secure context.
- **Viewer stuck waiting:** the host is offline, the request was denied, or the password was wrong.
- **Connect fails across networks:** TURN credentials may have expired. Refresh them via the Worker.
- **`permission_denied` from Firestore:** auth missing, wrong UID/path, or rules blocked the write. Check `firestore.rules`.
- **Old page still showing:** hard-refresh. Hosting sends no-cache headers for HTML/JS/CSS.
- **`npm run test:rules` will not start:** install Java and put it on `PATH`.

---

## Credits

- **Firebase** — Authentication, Firestore, Hosting, and the local Emulator Suite
- **WebRTC** — browser peer-connection and media APIs
- **Cloudflare** — TURN and Workers
- **React, Vite, Tailwind, Material Web** — frontend stack
- **SpyXPro UI** — the Workplace UI design

SPYXPRO is an independent project and is not affiliated with or endorsed by Firebase/Google, Cloudflare, or any referenced vendor.

---

## License

MIT — see [LICENSE](https://github.com/iNarrow12/SpyXPro/blob/main/LICENSE.txt).

<div align="center">

© 2026 SPYXPRO. All rights reserved.

</div>

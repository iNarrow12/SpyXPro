# Agent build instructions

Build the meeting app described in `README.md` in small, testable steps. The README and this file describe the target; they are not evidence that the app or deployment scripts already exist.

## Product requirements

- Frontend: Vite, React, and TypeScript.
- Firebase: Authentication, Firestore, and Hosting. Target Firebase Spark; do not add Cloud Functions.
- Meetings: create/join by room link or ID, show participants, and provide in-room text chat.
- Media: WebRTC camera, microphone, device selection, screen sharing, and cleanup when leaving.
- NAT traversal: Cloudflare TURN. Firebase stores app data and signaling, not media.
- Group-size scope: implement a simple WebRTC mesh for one-to-one and small calls. TURN does not make mesh scalable; do not claim large-meeting support without an SFU.
- Deployment: a root `main.py` runs locally with `python main.py`, takes no user-supplied CLI arguments, and deploys changed targets. The Cloudflare Worker is a separate Python program in `cloudflare/turn-worker/` and runs on Cloudflare.

## Security and cost requirements

- Never commit, print, or expose credentials. Add `cred.json` to `.gitignore`; commit only `cred.example.json` with placeholders.
- Treat every `VITE_*` value as public. Never put Cloudflare deployment tokens, TURN key secrets, Firebase service-account keys, or other privileged secrets in frontend variables, Firestore, or the Worker source/config.
- Store the Cloudflare TURN key secret as a Cloudflare Worker secret. Use Firebase CLI local authentication for Firebase deploys; do not add a service-account key just to avoid login setup.
- Authenticate and authorize requests to the Worker endpoint with Firebase ID tokens. Validate tokens server-side; do not trust client-supplied user IDs. Apply reasonable request validation and rate limiting.
- Rotate shared TURN credentials once per 24 hours using a Cloudflare Cron Trigger and store only the short-lived `iceServers` result in KV. Request a 48-hour TTL to leave an overlap between rotations. The Worker endpoint serves the current value; it does not generate credentials on every meeting join. Provide a secure initial KV seed during first deployment.
- Explain that credentials visible to clients can be copied until expiry, and that already-open WebRTC connections are not automatically updated by a KV rotation. Handle refresh for calls that can outlast the credentials.
- Cloudflare Workers Free and Firebase Spark have quotas. Standalone Cloudflare TURN data may be chargeable; do not promise that the complete app is free.
- Never deploy, rotate real credentials, or modify live cloud resources unless the user explicitly asks. Prefer local tests, emulators, and mocked deployment tests.

## Build sequence

Complete one phase at a time. After each phase, run the smallest relevant tests and report what was implemented, verified, and left for the user to configure.

1. **Inspect and scaffold**
   - Inspect the repository and preserve existing user work.
   - Scaffold the Vite/React/TypeScript app, standard package scripts, `.gitignore`, `.env.example`, Firebase Hosting configuration, and Firestore rules.
   - Keep `src/main.tsx` (frontend entry), root `main.py` (local deploy launcher), and `cloudflare/turn-worker/src/main.py` (Cloudflare runtime) distinct.
   - Verify the frontend installs, starts, and builds.

2. **Firebase setup and room access**
   - Initialize the Firebase client once in `src/lib/firebase.ts`.
   - Add sign-in and create/join room flows.
   - Define Firestore room, participant-presence, signaling, and chat document shapes in typed feature code.
   - Write restrictive Firestore Security Rules and test access with the Firebase Emulator Suite. Users must not read/write rooms they do not belong to.

3. **Meeting UI and chat**
   - Add the meeting page, participant/video grid, controls, and room-scoped live chat.
   - Show loading, permission, network, and Firebase errors explicitly.
   - Add focused tests for room membership and chat behavior.

4. **WebRTC and media**
   - Isolate media/device handling from Firestore signaling code.
   - Implement offer/answer and ICE-candidate exchange, remote-track rendering, camera/microphone toggles, device selection, and screen sharing.
   - Clean up listeners, tracks, and peer connections on leave, failure, and component unmount.
   - Test permissions, missing devices, rejected signaling, reconnects, and cleanup. Verify TURN relay separately from direct ICE connections.

5. **Python Cloudflare Worker**
   - Implement `cloudflare/turn-worker/src/main.py` using the Python Workers runtime and configure `pyproject.toml`/`wrangler.jsonc`.
   - Add a daily UTC `scheduled()` handler that requests credentials from Cloudflare with `ttl=172800` seconds and stores the result in KV.
   - Add a read endpoint that validates Firebase ID tokens and returns the current `iceServers` value. Add a protected initial-seed path for first deployment; do not expose an unauthenticated credential-generation endpoint.
   - Test the schedule, failed Cloudflare responses, missing KV data, invalid auth, and successful response without using real secrets.

6. **No-argument deployment launcher**
   - Implement root `main.py` to validate `cred.json`, required tools, and project configuration before starting deployment. Missing/invalid input must produce a clear error and nonzero exit.
   - Have it deploy the Worker when Worker inputs change, build/deploy Firebase Hosting when app inputs change, seed KV securely on first deployment, and record deployment state only after successful deploys.
   - Invoke tools using argument arrays (not shell-interpolated command strings), capture useful output, never print secrets, and fail clearly on errors. The user-facing invocation remains `python main.py`; required tools and Firebase/Cloudflare authentication must be documented.
   - Unit-test change detection, missing credentials, command failures, and secret redaction with mocked subprocess calls. Do not run a real deployment during tests.

7. **Final verification and docs**
   - Run the frontend type-check, lint, tests, and production build; run Worker tests and Firestore rule tests.
   - Update `README.md` to match implemented paths, setup, deployment, expiry, pricing, and any remaining manual console steps.
   - Report any unverified real-network TURN behavior and any external costs plainly.

## Implementation practices

- Log all the audits and commits to the log.md
- Read existing files before editing; make focused changes and do not overwrite user changes.
- Reuse the existing project patterns and dependencies. Add only dependencies needed for a requirement.
- Keep UI, Firebase access, media/WebRTC, signaling, and deployment concerns separated.
- Do not invent successful deployment or connectivity results. If real credentials or external services are unavailable, test locally and state the limitation.

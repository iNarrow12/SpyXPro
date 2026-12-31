# Android streaming backend API and integration guide

This guide describes the backend integration for a join-only Android streaming client. It is based on the code in this repository:

- HTTP API: Cloudflare Python Worker `cloudflare/turn-worker/src/main.py` (routes under `/api/v1/...`)
- Auth: Firebase Authentication ID tokens (validated by the Worker)
- Signaling and media signaling: **Cloud Firestore** (the existing web client contract, kept unchanged)
- TURN: existing Worker `GET /turn-credentials`

## 1. Important note about the signaling database

The web meeting app in this project uses **Cloud Firestore** for rooms, presence, WebRTC signaling, and chat. It does not use the Firebase Realtime Database. There is no RTDB URL, RTDB rules file, or RTDB code in this repository.

So the Android client uses:

- HTTP calls to the Worker API for discovery, joining, rejoining, and leaving.
- The Firebase Auth ID token of the signed-in Firebase user.
- The **same Firestore paths and JSON document formats** that the web client uses for signaling.

No separate Android signaling protocol exists. This keeps Android and web clients interoperable.

## 2. Base URL and configuration

| Item | Value |
| --- | --- |
| API base URL | `https://turn-worker.your-subdomain.workers.dev/api/v1` (from `cloudflare.workerUrl` in `cred.json`; the launcher also builds `VITE_API_BASE_URL`) |
| TURN endpoint | `https://turn-worker.your-subdomain.workers.dev/turn-credentials` |
| Firebase project ID | `webrtc-zoom` |
| Firestore database | `(default)` |
| Firestore project settings | Standard Firebase Android app config (`google-services.json`) |

Before the API works in production, the Worker must be deployed with these Worker secrets:

- `FIREBASE_SERVICE_ACCOUNT`: Firebase service-account JSON key (server-side Firestore Admin access)
- `TURN_KEY_ID`, `TURN_KEY_SECRET`, `SEED_TOKEN` (existing TURN setup)

See section 11 for deployment. The web client uses the same API, so the Worker secret and the new Firestore rules must be deployed together with the new web build.

## 3. Authentication and identity

Every `/api/v1/...` request needs:

```http
Authorization: Bearer <firebase_id_token>
Accept: application/json
```

For `POST` requests also send:

```http
Content-Type: application/json
```

The Worker verifies the token signature and claims server-side (`aud`, `iss`, `sub`, `exp`, `iat`, `auth_time`) against Google's public keys. It never trusts a `uid`, `hostUid`, role, owner flag, or permission from the request body.

### Streamer identity (`hostUid`)

- The Firebase user ID (`sub` claim, same as `FirebaseAuth.getInstance().currentUser.uid`) is the stable identity. Call it `uid`.
- For `clientType: "android"`, the request must include `hostUid` and it **must equal `uid`**. A different value returns `403 INVALID_STREAMER_IDENTITY`.
- Existing project contract mapping: there was no `hostUid` field before. The API maps `hostUid` to the existing participant ID (`participantId`) and Firestore participant document ID, which are both the Firebase `uid`:
  - `hostUid` (Android request field) == `uid` == `participantId` == `rooms/{roomId}/participants/{uid}`
  - The participant document also stores `hostUid: uid`, `role: "streamer"`, `clientType: "android"` for Android streamers.
- `hostUid` does **not** grant meeting-host privileges. The room host is always `rooms/{roomId}.createdBy` (the account that created the room). Android streamers get role `streamer`; they cannot create rooms, reserve permanent names, or change host settings.

### Role rules enforced by the backend

- Android (`clientType: "android"`) is rejected with `403 FORBIDDEN` on room creation, permanent name reopen, settings, ending rooms, and participant approval/removal.
- Firestore Security Rules deny all client room creation and room updates. Rooms are created and changed only by the Worker.
- Firestore Security Rules allow signaling/chat/presence writes only for room members of an open room. Waiting participants are not members until the host approves them.

Limitation: without Firebase App Check or device attestation, the backend cannot cryptographically tell an Android app from a browser that uses the same Firebase account. The Android guide and API only expose join-only operations to Android, and Android accounts do not own rooms unless the same account used the web app. For stronger separation, use separate streamer accounts and enable Firebase App Check.

## 4. Response format and error codes

Success responses have `"success": true`.

Error responses use:

```json
{
  "success": false,
  "error": {
    "code": "INVALID_ROOM_PASSWORD",
    "message": "The supplied room password is incorrect."
  }
}
```

| HTTP | Code | When | Android client behavior |
| --- | --- | --- | --- |
| 400 | `INVALID_REQUEST` | Bad JSON, missing or invalid field | Fix the request; do not retry automatically |
| 401 | `UNAUTHENTICATED` | Missing, expired, or invalid Firebase ID token | Refresh the ID token (`getIdToken(true)`), retry once |
| 403 | `INVALID_ROOM_PASSWORD` | Password missing or incorrect | Ask for the password or show an error; do not retry with the same password |
| 403 | `ROOM_LOCKED` | Host locked the room; caller has no existing session | Stop joining; show locked |
| 403 | `FORBIDDEN` | Not allowed (host-only action, private room access, Android host attempt) | Stop; show error |
| 403 | `INVALID_STREAMER_IDENTITY` | `hostUid` missing or not equal to the signed-in `uid` | Fix identity; stop |
| 403 | `SESSION_EXPIRED` | `rejoin` called but no participant session exists | Call `join` again with the same `hostUid` |
| 403 | `SESSION_REVOKED` | Host removed or rejected this streamer | **Stop reconnecting.** Show "removed by host" |
| 404 | `ROOM_NOT_FOUND` | Bad room ID/name, or no permanent room with that name | Stop; show not found |
| 404 | `PARTICIPANT_NOT_FOUND` | Host action on a missing participant | Refresh participant list |
| 404 | `NOT_FOUND` | Unknown endpoint path | Fix URL |
| 409 | `ROOM_FULL` | Room already has 8 participants | Stop; show full |
| 409 | `PERMANENT_NAME_TAKEN` | Requested permanent name already reserved (case-insensitive) | Choose another name |
| 409 | `CONFLICT` | Concurrent change; request can be retried | Retry with backoff |
| 410 | `ROOM_ENDED` | Room ended | **Stop reconnecting.** Show ended |
| 410 | `ROOM_CANCELLED` | Room was cancelled | **Stop reconnecting.** Show cancelled |
| 429 | `RATE_LIMITED` | Too many API requests or wrong passwords | Wait (`Retry-After` style: 60 seconds) and retry |
| 503 | `SERVICE_UNAVAILABLE` | Backend temporary failure, or `FIREBASE_SERVICE_ACCOUNT` not set | Retry with backoff; check deployment if permanent |

Rate limits (in memory per Worker isolate, not a global quota): 60 API requests per user per 60 seconds, and 8 password attempts per user per 60 seconds. Cloudflare may run several isolates.

## 5. Endpoint reference

Room summary object (`RoomSummary`):

```json
{
  "roomId": "abcd1234efgh",
  "displayName": "Studio",
  "type": "permanent",
  "permanentName": "Studio",
  "requiresPassword": true,
  "requiresApproval": false,
  "status": "active",
  "locked": false,
  "discoverable": true,
  "disconnectTimeoutSeconds": 60
}
```

- `type`: `temporary` or `permanent`.
- `permanentName` appears only for permanent rooms.
- `status`: `active`, `ended`, `cancelled`.
- Passwords, hashes, salts, and signaling data are never returned.

### 5.1 `GET /api/v1/rooms/active`

Lists discoverable started meetings (temporary and permanent), plus started rooms where the caller is a member or owner. A room appears here only while at least one active participant has a heartbeat (`lastSeenAt`) within the room disconnect timeout. A permanent room appears here only while its session is live. All owned permanent rooms, including unstarted and ended ones, are in `GET /api/v1/rooms/permanent`. Stale, empty, and ended/cancelled rooms are excluded.

Response:

```json
{
  "success": true,
  "rooms": [ { "roomId": "abcd1234efgh", "displayName": "Standup", "type": "temporary", "requiresPassword": false, "status": "active" } ]
}
```

### 5.2 `GET /api/v1/rooms/resolve`

Query parameters (use one):

- `?name=Studio` — permanent room name, case-insensitive
- `?roomId=abcd1234efgh` — current room ID

Responses:

```json
{
  "success": true,
  "resolvedBy": "permanentName",
  "roomId": "abcd1234efgh",
  "room": { "roomId": "abcd1234efgh", "displayName": "Studio", "type": "permanent", "permanentName": "Studio", "requiresPassword": true, "requiresApproval": false, "status": "active" }
}
```

Access: permanent names can be resolved by any signed-in user. A private (non-discoverable) room ID can be resolved only by its host or members; otherwise `403 FORBIDDEN`. Resolving never bypasses password, lock, or approval, and after a permanent room gets a new room ID the name resolves to the new ID.

### 5.3 `POST /api/v1/rooms/join`

Request (Android streamer):

```json
{
  "roomId": "abcd1234efgh",
  "hostUid": "stable-firebase-uid",
  "displayName": "Android Streamer",
  "password": "optional-room-password",
  "clientType": "android"
}
```

Join by permanent name instead of room ID:

```json
{
  "permanentName": "Studio",
  "hostUid": "stable-firebase-uid",
  "displayName": "Android Streamer",
  "clientType": "android"
}
```

Caller rules for this endpoint:

- `hostUid` must equal the token `uid` when `clientType` is `android`.
- The room must exist and be open (`active`).
- Password is required when the room has one, unless the same `uid` already has an active, disconnected, or waiting session for this room.
- Locked rooms reject callers without an existing session (`ROOM_LOCKED`).
- Room capacity is 8 active members (`ROOM_FULL`).
- If the host requires approval, a new caller gets a waiting response and is **not** added to `memberIds`. No signaling paths are returned until approved.
- Repeated joins with the same `uid`/`hostUid` are idempotent: no duplicate participant document and no duplicate `memberIds` entry. An active or disconnected participant is resumed.

Joined response:

```json
{
  "success": true,
  "roomId": "abcd1234efgh",
  "participantId": "stable-firebase-uid",
  "role": "streamer",
  "status": "joined",
  "room": { "roomId": "abcd1234efgh", "displayName": "Studio", "type": "permanent", "permanentName": "Studio", "requiresPassword": true, "requiresApproval": false, "status": "active", "disconnectTimeoutSeconds": 60 },
  "signaling": {
    "protocol": "firestore",
    "projectId": "webrtc-zoom",
    "roomPath": "rooms/abcd1234efgh",
    "participantPath": "rooms/abcd1234efgh/participants/stable-firebase-uid",
    "participantsPath": "rooms/abcd1234efgh/participants",
    "signalsPath": "rooms/abcd1234efgh/signals",
    "messagesPath": "rooms/abcd1234efgh/messages",
    "iceServersEndpoint": "https://turn-worker.your-subdomain.workers.dev/turn-credentials",
    "apiBaseUrl": "https://turn-worker.your-subdomain.workers.dev/api/v1"
  }
}
```

Waiting response (host approval required):

```json
{
  "success": true,
  "roomId": "abcd1234efgh",
  "participantId": "stable-firebase-uid",
  "role": "streamer",
  "status": "waiting",
  "room": { "...": "RoomSummary" },
  "approval": { "required": true, "status": "waiting" }
}
```

While waiting, poll `POST /api/v1/rooms/rejoin` every 2-5 seconds with the same identity. Do not join signaling or open the Firestore listeners until the response has `"status": "joined"`.

### 5.4 `POST /api/v1/rooms/rejoin`

Reconnect after a network interruption or app restart. Use the same `uid`/`hostUid`.

Request (one of `roomId` or `permanentName`):

```json
{
  "roomId": "abcd1234efgh",
  "hostUid": "stable-firebase-uid",
  "clientType": "android"
}
```

Behavior:

- Restores the existing participant session for the same `uid` (`status` becomes `active`, `lastSeenAt` is refreshed). It does not create a duplicate participant.
- Rejoin does not require the room password or approval when an existing non-removed session exists. If no session exists, it returns `403 SESSION_EXPIRED`; call `join` instead.
- If the host removed/rejected the participant: `403 SESSION_REVOKED`. Stop reconnecting.
- If the room ended or was cancelled: `410 ROOM_ENDED` / `410 ROOM_CANCELLED`. Stop reconnecting.
- If the participant is still waiting for approval: returns the waiting response again.
- A disconnected participant (after the host's disconnect timeout) can rejoin with the same `hostUid`; the same participant document is restored and re-added to `memberIds` if there is room.

### 5.5 `POST /api/v1/rooms/leave`

Request:

```json
{ "roomId": "abcd1234efgh" }
```

(`permanentName` is also accepted.) Response:

```json
{ "success": true, "roomId": "abcd1234efgh", "left": true }
```

Removes the caller's Firestore participant document, removes the caller from `memberIds`, and deletes the caller's pending signaling documents. Idempotent. A host removal record is kept, so a removed participant cannot use `leave` to clear the removal.

### 5.6 Web host endpoints (not for Android)

These are used by the web app. They reject `clientType: "android"` and verify room ownership (`rooms/{roomId}.createdBy == token uid`), except where noted.

| Endpoint | Body | Notes |
| --- | --- | --- |
| `POST /api/v1/rooms` | `{ title, type: "temporary" \| "permanent", permanentName?, password?, displayName?, discoverable?, requiresApproval?, disconnectTimeoutSeconds? }` | Creates the room, reserves the permanent name atomically, creates the host participant. Returns the joined response shape |
| `POST /api/v1/rooms/settings` | `{ roomId, locked?, discoverable?, requiresApproval?, disconnectTimeoutSeconds?, password? }` | `password: null` or `""` removes the password. Range 10-3600 seconds for timeout |
| `GET /api/v1/rooms/permanent` | — | Lists permanent rooms created by the caller (`permanentName`, `roomId`, `status`, `requiresPassword`, `locked`, `discoverable`, `createdAt`) |
| `POST /api/v1/rooms/permanent/delete` | `{ permanentName }` | Creator only. Deletes the permanent name registry entry (the name becomes free), ends the current room, and removes its password secret |
| `POST /api/v1/rooms/end` | `{ roomId }` | Sets room status to `ended`. For a permanent room, only its creator can end the current session; the permanent name stays owned |
| `POST /api/v1/rooms/permanent/reopen` | `{ permanentName, displayName? }` | Owner only. Ends the old room, creates a new room ID, atomically updates the permanent name registry |
| `POST /api/v1/rooms/participants/approve` | `{ roomId, uid }` | Host only. Waiting participant becomes active and is added to `memberIds` |
| `POST /api/v1/rooms/participants/reject` | `{ roomId, uid }` | Host only. Waiting participant gets status `removed` |
| `POST /api/v1/rooms/participants/remove` | `{ roomId, uid }` | Host only. Participant gets status `removed`, is removed from `memberIds`, pending signals are deleted, and future rejoin returns `SESSION_REVOKED` |

Permanent room name format: 2-32 characters, letters, digits, hyphen, underscore; must start with a letter or digit. Names are compared case-insensitively (`Studio` and `STUDIO` are the same name) and reserved atomically.

## 6. Firestore signaling contract (unchanged, shared with the web client)

All paths are under the Firestore `(default)` database of the Firebase project.

### 6.1 Documents

`rooms/{roomId}` — room metadata (read-only for members):

```text
title: string
createdBy: string (host uid)
createdAt: timestamp
updatedAt: timestamp
memberIds: string[] (active member uids, max 8)
type: 'temporary' | 'permanent'
status: 'active' | 'ended' | 'cancelled'
permanentName?: string
permanentNameKey?: string (lowercase)
discoverable: boolean
locked: boolean
requiresApproval: boolean
requiresPassword: boolean
disconnectTimeoutSeconds: number
```

`rooms/{roomId}/participants/{uid}` — presence (created by the Worker join API):

```text
uid: string
displayName: string
role: 'host' | 'viewer' | 'streamer'
clientType: 'web' | 'android'
status: 'active' | 'waiting' | 'disconnected' | 'removed'
joinedAt: timestamp
updatedAt: timestamp
lastSeenAt: timestamp
cameraOn: boolean
micOn: boolean
screenSharing: boolean
hostUid?: string (Android streamers; equals uid)
approvedAt?: timestamp
```

The Android client may update **only** these fields on its own participant document:
`cameraOn`, `micOn`, `screenSharing`, `updatedAt`, `lastSeenAt`.
`updatedAt` and `lastSeenAt` must be `FieldValue.serverTimestamp()` and both must be present in every update (Firestore rules require `== request.time`). The Android client cannot create, delete, or change its role/status. Only the Worker changes status and membership.

`rooms/{roomId}/signals/{signalId}` — short-lived WebRTC signaling:

- Offer: `{ from: uid, to: peerUid, type: 'offer', sdp: string, createdAt: serverTimestamp }`
- Answer: `{ from: uid, to: peerUid, type: 'answer', sdp: string, createdAt: serverTimestamp }`
- Candidate: `{ from: uid, to: peerUid, type: 'candidate', candidate: JSON string, createdAt: serverTimestamp }`

Limits enforced by rules: `sdp` 1-30000 chars, `candidate` 1-2000 chars, `from == auth.uid`, `to` is another room member, no extra fields, create-only (no updates).

The `candidate` string is the JSON form of a WebRTC ICE candidate (same as the web client `RTCIceCandidate.toJSON()`), for example:

```json
"{\"candidate\":\"candidate:1234 1 udp 2122260223 192.0.2.10 50000 typ host\",\"sdpMid\":\"0\",\"sdpMLineIndex\":0,\"usernameFragment\":\"abcd\"}"
```

`rooms/{roomId}/messages/{messageId}` — chat: `{ uid, displayName, text, createdAt }`. Android may ignore chat (it is optional for the streamer), but the path stays available.

Backend-only collections, denied to all clients by Firestore rules: `roomSecrets/{roomId}`, `permanentNames/{nameKey}`.

### 6.2 Reading participants and signals

After a `joined` response, the caller is a member of `memberIds`, so Firestore rules allow:

- Listen to `rooms/{roomId}/participants` (all participants). Use only participants with `status == 'active'` as peers; ignore `waiting`, `disconnected`, and `removed`.
- Query signals addressed to the streamer:

```text
collection: rooms/{roomId}/signals
where('to', '==', uid)
limit(50)
```

Web-compatible behavior: when the signal listener starts, any documents that already exist are stale. Delete them without processing. For each new document, process it once, then delete it. The web client uses the same rule.

### 6.3 Offer, answer, candidate, glare, and renegotiation

- Glare avoidance: for each pair, the participant with the **smaller uid** creates the initial offer (`myUid < peerUid`); the other side answers. This is identical to the web client.
- On receiving `type: 'offer'`: if the streamer has no local description yet for that peer, or if it already has an active connection, call `setRemoteDescription(offer)`, drain queued candidates, create an answer, `setLocalDescription(answer)`, and send the answer to `from`.
- On receiving `type: 'answer'`: apply it if the streamer is waiting for an answer and the answer comes from the expected peer. Ignore stale answers.
- On receiving `type: 'candidate'`: if the remote description is not set yet, queue it; otherwise call `addIceCandidate`. Candidates may arrive before the offer/answer.
- The web client can send ICE-restart offers after a connection failure (up to 3 attempts), so the Android client must accept renegotiation offers from the web peer at any time, not only the first offer. The IPeerConnection implementation should replace the remote description and answer according to standard WebRTC renegotiation.
- When the streamer is the smaller uid, it creates the initial offer after both participants appear in the active participant list and after it has added its local camera track/transceivers.
- Signal documents are deleted when processed; the clients also delete their own pending signals on leave. The Worker deletes pending signals for removed or timed-out participants.

### 6.4 Media direction

Required Android streamer behavior:

- Android -> web viewer: camera **video**. Add the camera video track with `sendonly`/`sendrecv` semantics, and do not add the Android microphone track to the peer connection.
- Web viewer -> Android: microphone **audio**. The web client adds its camera and microphone tracks automatically. The Android client must be able to receive audio even when it is the offerer. With the Android WebRTC library, add a receive-only audio transceiver before creating the offer:

```kotlin
pc.addTransceiver(
    MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO,
    RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY)
)
pc.addTrack(cameraVideoTrack, streamId)
```

When Android is the answerer, the web offer already contains audio and video m-lines; the Android client answers with its camera video track and leaves audio receiving enabled. On the remote `onTrack` callback, play/route remote audio tracks (for example to the speaker or earpiece as required), and ignore remote video if the streamer does not display it.

Screen sharing is web-only. Android does not need to signal screen sharing; the participant flag `screenSharing` stays `false` for streamers.

### 6.5 TURN and ICE configuration

Before creating peer connections, call the existing TURN endpoint with the same Firebase ID token:

```http
GET https://turn-worker.your-subdomain.workers.dev/turn-credentials
Authorization: Bearer <firebase_id_token>
```

Response:

```json
{
  "iceServers": [
    { "urls": ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
    { "urls": ["turn:turn.cloudflare.com:3478?transport=udp", "..."], "username": "short-lived-user", "credential": "short-lived-credential" }
  ],
  "expiresAt": 1790000000000
}
```

- Pass these entries to every `PeerConnection` as `RTCIceServer` (urls, username, credential).
- Fallback when the endpoint fails: use public STUN `stun:stun.cloudflare.com:3478`.
- Credentials are shared and short-lived (Worker rotates them daily, 48-hour TTL). They can be copied by any client that sees them until they expire. Refresh them before `expiresAt` (for example, 1 hour before), and use the new servers for new connections.
- Already-open connections keep the old credentials. If the connection fails after a refresh, create a new peer connection / ICE restart with the refreshed ICE servers.
- Error responses from `/turn-credentials`: `401` invalid/missing token, `429` rate limited (30 requests per user per 60 seconds), `503` credentials not seeded yet.

## 7. Sequence: authentication to sending video and receiving audio

1. Sign in the Firebase user on Android (Email/Password or another enabled provider) and get an ID token: `FirebaseAuth.getInstance().currentUser?.getIdToken(false)`. Refresh with `getIdToken(true)` before expiry or after `401`.
2. Call `GET /api/v1/rooms/active` or `GET /api/v1/rooms/resolve` to find a room. Or use a room ID or permanent name that the user already has.
3. Call `POST /api/v1/rooms/join` (temporary or permanent room), with `clientType: "android"` and `hostUid` equal to the Firebase `uid`.
4. If `status == "waiting"`: poll `POST /api/v1/rooms/rejoin` every 2-5 seconds until `status == "joined"` or an error arrives (`SESSION_REVOKED`, `ROOM_ENDED`, `ROOM_CANCELLED`, `ROOM_LOCKED`, etc.). Do not open Firestore listeners or start media while waiting.
5. Open the camera and microphone permission, then start capturing the camera. Add the camera video track to each peer connection. Add a receive-only audio transceiver if the streamer offers.
6. Call `GET /turn-credentials` with the ID token and apply the returned `iceServers`.
7. Open Firestore listeners:
   - Own participant document: `rooms/{roomId}/participants/{uid}` to detect removal (`status == "removed"`).
   - Room document `rooms/{roomId}` to detect `status == "ended"`.
   - Participants collection `rooms/{roomId}/participants`; active participants other than `uid` are peers.
   - Signals query `where('to', '==', uid).limit(50)`; first snapshot documents are stale and deleted; later documents are processed and deleted.
   - Optional chat listener `rooms/{roomId}/messages`.
8. Create one `RTCPeerConnection` per active peer. The smaller uid creates the initial offer. Exchange offers/answers/candidates through `rooms/{roomId}/signals` using the exact JSON formats above.
9. Send heartbeat/presence updates every 10 seconds while joined (see section 8). Update `cameraOn` when the camera track changes.
10. When the app stops or the user taps Stop: close all peer connections, stop tracks, remove listeners, and call `POST /api/v1/rooms/leave`.

## 8. Reconnection, disconnect timeout, and removal

The host controls the **Disconnect timeout (seconds)** setting of the room (10-3600 seconds, default 60). The web room settings panel can change it.

- Presence is server-authoritative in `lastSeenAt` timestamps. Android should refresh it every 10 seconds by updating its participant document with `updatedAt` and `lastSeenAt` set to `FieldValue.serverTimestamp()` (and current `cameraOn`, `micOn`, `screenSharing`). Rules require both timestamps and allow no other status/role changes. `POST /api/v1/rooms/rejoin` also refreshes `lastSeenAt` and can be used as a heartbeat.
- A brief network interruption leaves the participant document `active`. The web client keeps the tile during this period. It does not show repeated "Connecting..." banners.
- A Cloudflare Cron Trigger runs every minute and sweeps rooms. For each `active` participant whose `lastSeenAt + disconnectTimeoutSeconds < now`, the Worker sets `status = "disconnected"`, records `disconnectedAt`, removes the uid from `memberIds`, and deletes the participant's pending signals. The web participant list shows only `active` participants, so the tile disappears after the timeout.
- Each sweep re-reads the participant and room before writing and uses Firestore update-time preconditions, so a stale sweep cannot remove a participant who reconnected with a fresh heartbeat.
- Reconnect during the timeout: call `POST /api/v1/rooms/rejoin` with the same `hostUid`. The existing session is restored; no duplicate participant is created. Rebuild peer connections from the current active participant list and signaling (old peer connections and signals may be gone).
- Reconnect after the timeout: the participant is `disconnected`; `rejoin` restores the same participant document (status `active`, same `joinedAt`, re-added to `memberIds` if the room has space) with the same `hostUid`. If the room is full at that moment, `409 ROOM_FULL` is returned.
- Host removal or rejection: the participant status becomes `removed` and stays recorded. `rejoin` and `join` return `403 SESSION_REVOKED`. The Android app must stop automatic reconnection and must not try another identity or account.
- Room closed/ended by host: `join` and `rejoin` return `410 ROOM_ENDED`. Room cancelled: `410 ROOM_CANCELLED`. Stop reconnecting.
- Password-protected room: after an existing session is removed, a new `join` needs the password again (`INVALID_ROOM_PASSWORD` otherwise).
- Idempotency: always use the same Firebase account and the same `hostUid` (= `uid`) across app restarts, device reboots, and reconnects. Never invent a new `hostUid` on each connection. One Android device should use one streamer account.

Suggested reconnect loop: on network loss, wait 1s, 2s, 4s... (cap at 30s), call `rejoin`; if it returns `SESSION_EXPIRED`, call `join` again; on `SESSION_REVOKED`, `ROOM_ENDED`, `ROOM_CANCELLED`, or `FORBIDDEN`, stop and show the final reason; on `429`, wait 60 seconds.

## 9. Minimal Kotlin integration example

Dependencies shown: Firebase Auth, Cloud Firestore, OkHttp, org.json, coroutines, Android WebRTC (`org.webrtc`). Error handling is shortened for readability.

```kotlin
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.ktx.auth
import com.google.firebase.firestore.DocumentChange
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ktx.firestore
import com.google.firebase.ktx.Firebase
import kotlinx.coroutines.suspendCoroutine
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class ApiException(val status: Int, val code: String, message: String) : Exception(message)

class MeetingApi(
    private val baseUrl: String = "https://turn-worker.your-subdomain.workers.dev/api/v1"
) {
    private val http = OkHttpClient()

    // 1. Get a Firebase ID token. Force refresh on HTTP 401.
    private suspend fun idToken(force: Boolean = false): String = suspendCoroutine { cont ->
        val user = Firebase.auth.currentUser
        if (user == null) {
            cont.resumeWith(Result.failure(IllegalStateException("Sign in first")))
            return@suspendCoroutine
        }
        user.getIdToken(force).addOnCompleteListener { task ->
            val token = task.result?.token
            if (task.isSuccessful && token != null) cont.resumeWith(Result.success(token))
            else cont.resumeWith(Result.failure(task.exception ?: IllegalStateException("No token")))
        }
    }

    private suspend fun request(method: String, path: String, body: JSONObject? = null, forceToken: Boolean = false): JSONObject {
        val token = idToken(forceToken)
        val builder = Request.Builder()
            .url(baseUrl + path)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
        if (method == "GET") {
            builder.get()
        } else {
            val payload = (body ?: JSONObject()).toString()
            builder.post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
        }
        http.newCall(builder.build()).execute().use { response ->
            val text = response.body?.string().orEmpty()
            val json = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
            if (!response.isSuccessful || json.optBoolean("success", true).not()) {
                val error = json.optJSONObject("error")
                val code = error?.optString("code") ?: "SERVICE_UNAVAILABLE"
                val message = error?.optString("message") ?: "HTTP ${'$'}{response.code}"
                if (response.code == 401 && !forceToken) return request(method, path, body, forceToken = true)
                throw ApiException(response.code, code, message)
            }
            return json
        }
    }

    // 2. List accessible active rooms.
    suspend fun listActiveRooms(): JSONObject = request("GET", "/rooms/active")

    suspend fun resolvePermanentName(name: String): JSONObject =
        request("GET", "/rooms/resolve?name=${'$'}{java.net.URLEncoder.encode(name, "UTF-8")}")

    // 3. Join a room by permanent name (or use roomId instead of permanentName).
    suspend fun joinByPermanentName(hostUid: String, name: String, password: String? = null): JSONObject {
        val body = JSONObject()
            .put("permanentName", name)
            .put("hostUid", hostUid)
            .put("displayName", "Android Streamer")
            .put("clientType", "android")
        if (!password.isNullOrEmpty()) body.put("password", password)
        return request("POST", "/rooms/join", body)
    }

    // 4. Reconnect with the same stable hostUid. Returns status "joined" or "waiting".
    suspend fun rejoin(roomId: String, hostUid: String): JSONObject = request(
        "POST", "/rooms/rejoin",
        JSONObject().put("roomId", roomId).put("hostUid", hostUid).put("clientType", "android")
    )

    // 5. Explicit leave.
    suspend fun leave(roomId: String): JSONObject =
        request("POST", "/rooms/leave", JSONObject().put("roomId", roomId))
}
```

Firestore signaling setup after the join response has `status == "joined"`:

```kotlin
val uid = Firebase.auth.currentUser!!.uid      // participantId == hostUid == uid
val db = Firebase.firestore
val roomRef = db.collection("rooms").document(roomId)
val participantsRef = roomRef.collection("participants")
val myParticipantRef = participantsRef.document(uid)
val signalsRef = roomRef.collection("signals")

// Watch own participant (detect host removal).
myParticipantRef.addSnapshotListener { snapshot, _ ->
    if (snapshot?.getString("status") == "removed") stopEverything(reason = "removed by host")
}

// Watch room status (detect end).
roomRef.addSnapshotListener { snapshot, _ ->
    if (snapshot?.getString("status") == "ended") stopEverything(reason = "room ended")
}

// Watch active peers. Ignore waiting/disconnected/removed participants.
participantsRef.addSnapshotListener { snapshot, _ ->
    val peers = snapshot?.documents
        ?.filter { it.id != uid && it.getString("status") == "active" }
        ?.map { it.id } ?: emptyList()
    syncPeerConnections(peers)   // create/close RTCPeerConnection per peer
}

// Watch signals addressed to this streamer. The first snapshot is stale: delete it.
var firstSignalSnapshot = true
signalsRef.whereEqualTo("to", uid).limit(50).addSnapshotListener { snapshot, _ ->
    snapshot?.documentChanges?.forEach { change ->
        if (change.type == DocumentChange.Type.ADDED) {
            val data = change.document.data
            if (!firstSignalSnapshot) handleSignal(data)   // offer/answer/candidate
            change.document.reference.delete()
        }
    }
    firstSignalSnapshot = false
}

// Send signaling with the exact existing format. Always use server timestamps.
fun sendSignal(peerUid: String, type: String, sdp: String? = null, candidateJson: String? = null) {
    val data = mutableMapOf<String, Any>(
        "from" to uid,
        "to" to peerUid,
        "type" to type,
        "createdAt" to FieldValue.serverTimestamp()
    )
    if (type == "candidate") data["candidate"] = candidateJson!! else data["sdp"] = sdp!!
    signalsRef.add(data)
}

// Presence heartbeat every 10 seconds. Only these five fields are allowed.
fun heartbeat(cameraOn: Boolean) {
    myParticipantRef.update(
        mapOf(
            "cameraOn" to cameraOn,
            "micOn" to false,
            "screenSharing" to false,
            "updatedAt" to FieldValue.serverTimestamp(),
            "lastSeenAt" to FieldValue.serverTimestamp()
        )
    )
}
```

Peer connection sketch (Android WebRTC library):

```kotlin
// For each active peer: smaller uid offers first.
fun syncPeerConnections(peerUids: List<String>) {
    // Close connections for peers that disappeared (except while actively reconnecting).
    // For each new peer uid: fetch /turn-credentials iceServers, build PeerConnection.
    // Add receive-only audio so the viewer's microphone audio arrives, then send camera video.
}

fun createPeer(peerUid: String, iceServers: List<PeerConnection.IceServer>): PeerConnection {
    val config = PeerConnection.RTCConfiguration(iceServers)
    val pc = peerConnectionFactory.createPeerConnection(config, object : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            sendSignal(peerUid, "candidate", candidateJson = candidateToJson(candidate))
        }
        override fun onTrack(transceiver: RtpTransceiver) {
            // Remote audio track from the web viewer: attach/play it.
        }
        // ... other observer callbacks ...
    })!!
    pc.addTransceiver(
        MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO,
        RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY)
    )
    pc.addTrack(cameraVideoTrack, streamId)
    if (uid < peerUid) {
        // Create offer, setLocalDescription, send {"type":"offer","sdp":...}.
    }
    return pc
}

fun handleSignal(data: Map<String, Any?>) {
    val from = data["from"] as? String ?: return
    val type = data["type"] as? String ?: return
    // offer -> setRemoteDescription, drain queued candidates, create+send answer
    // answer -> setRemoteDescription if expected
    // candidate -> addIceCandidate, or queue until remote description is set
}
```

Reconnect loop sketch:

```kotlin
suspend fun reconnectLoop(api: MeetingApi, roomId: String, hostUid: String) {
    var delayMs = 1_000L
    while (shouldStayConnected) {
        try {
            val result = api.rejoin(roomId, hostUid)
            when (result.optString("status")) {
                "joined" -> { delayMs = 1_000L; rebuildPeersFromActiveParticipants(); return }
                "waiting" -> { /* still waiting for host approval */ }
            }
            delay(delayMs)
        } catch (e: ApiException) {
            when (e.code) {
                "SESSION_EXPIRED" -> joinAgainWithSameHostUid(api, roomId, hostUid)
                "SESSION_REVOKED", "ROOM_ENDED", "ROOM_CANCELLED", "FORBIDDEN" -> {
                    shouldStayConnected = false
                    showFinalError(e.code, e.message)
                }
                "ROOM_NOT_STARTED" -> delay(5_000)
                "RATE_LIMITED" -> delay(60_000)
                else -> { delay(delayMs); delayMs = (delayMs * 2).coerceAtMost(30_000L) }
            }
        } catch (e: Exception) {
            delay(delayMs); delayMs = (delayMs * 2).coerceAtMost(30_000L)
        }
    }
}
```

## 10. Required Firebase and Android configuration

- Firebase project: `webrtc-zoom`.
- Add an Android app to the Firebase project in the Firebase console, use the package name you choose, and download `google-services.json` into your Android project. These values are public client configuration.
- Enable a sign-in provider for the Android app (Email/Password is already enabled on the project; Google sign-in needs to be enabled once in the console if you want it).
- Create Firestore database `(default)` if it does not exist (already created for `webrtc-zoom`).
- Do not put a service-account key in the Android app. The service account is only the Cloudflare Worker secret `FIREBASE_SERVICE_ACCOUNT`.
- Firestore rules in `firestore.rules` must be deployed (the launcher deploys them with Hosting). No extra Firestore composite indexes are needed for the Android-client queries shown here.

## 11. Deployment steps

1. In the Firebase console, open **Project settings > Service accounts > Firebase Admin SDK**, click **Generate new private key** for project `webrtc-zoom`, and save the JSON file outside git (for example `secrets/firebase-service-account.json`, added to `.gitignore`).
2. In `cred.json` (gitignored), set `firebase.serviceAccountFile` to that path (relative to the project root or absolute). Keep the other existing Firebase and Cloudflare values.
3. Run `python main.py` from the project root (no arguments). It deploys, when inputs changed:
   - Worker code from `cloudflare/turn-worker/src/main.py` with updated vars (`WORKER_URL`, project ID, allowed origins, KV binding) and crons (`0 3 * * *` for TURN rotation and `* * * * *` for the disconnect sweep).
   - Worker secrets: `TURN_KEY_ID`, `TURN_KEY_SECRET`, `SEED_TOKEN`, and `FIREBASE_SERVICE_ACCOUNT` (uploaded through stdin; never printed or stored in state or config).
   - Firebase Hosting build with `VITE_API_BASE_URL=<workerUrl>/api/v1` and `VITE_TURN_CONFIG_URL=<workerUrl>/turn-credentials`, plus `firestore.rules`.
   The launcher now **requires** `firebase.serviceAccountFile`; deployment fails before any live change if it is empty or invalid, because the new web client and rules need the room API.
4. The Worker is reachable at `https://turn-worker.your-subdomain.workers.dev`. Verify:
   - `GET https://turn-worker.your-subdomain.workers.dev/health` returns `{"ok": true}`.
   - `GET .../api/v1/rooms/active` without a token returns HTTP 401 `UNAUTHENTICATED`.
   - With a signed-in user's Firebase ID token, the same request returns HTTP 200 with `rooms`.
5. Deploying the Worker code, the `FIREBASE_SERVICE_ACCOUNT` secret, the new web build, and `firestore.rules` must happen together. The old deployed web build uses direct Firestore room writes, which the new rules deny; the new web build uses the API, which needs the Worker secret. The launcher handles this as one deployment.

Local web development: put the deployed Worker URLs in `.env.local` (`VITE_TURN_CONFIG_URL`, `VITE_API_BASE_URL`) and run `npm run dev`. The Worker CORS allow-list must include `http://localhost:5173` and `http://127.0.0.1:5173` (they are in the current `cred.json` allowed origins).

## 12. Verification status and reproducible device test

What was verified in this repository:

- Worker backend logic with CPython unit tests and an in-memory Firestore fake: 22 new tests covering Admin JWT signing/token caching, Firestore REST value encoding and error mapping, API auth routing, active room listing, resolve (case-insensitive permanent names, private access), temporary and permanent joins, permanent room management, password rejection and rate limiting, approval waiting/approve/reject, lock, capacity, host removal, room end, idempotent rejoin, disconnect sweep and reconnect, leave, and Android host restrictions.
- Firestore rules tests in the Firebase Emulator: 16 tests covering client room create/update denial, backend-only collections, member-only reads, participant update restrictions and heartbeat fields, ended-room write denial, chat and signaling validation.
- Frontend unit tests (62), typecheck, lint, production build; launcher tests (32) including service-account secret upload/redaction and required-file failure.

What was **not** verified:

- No Android device or emulator was available here. The Android cameras, microphone audio reception, Android WebRTC negotiation, TURN relay on real networks, and end-to-end Android-to-web media are untested.
- No real browser session was used for the updated UI; the web UI changes were not viewed in a browser.
- A live deployment with the new API has not been run from this machine because `firebase.serviceAccountFile` was not provided. The deployed site still runs the previous web build until you add the service-account key and run `python main.py`.

Reproducible device test procedure:

1. Deploy with the steps in section 11. Confirm the two health checks.
2. In the web app, sign in as a host, create a temporary room (test once with a password, once with "Require host approval"), and keep the room open.
3. In the Android app, sign in as a different streamer account. List active rooms, join the room with the same `hostUid` (= Firebase uid), and allow camera/microphone. Confirm: the join response is `joined`, the host approves if approval is on, and the Android video tile appears on the web page.
4. Speak into the web viewer's microphone and confirm the audio plays on the Android device. Confirm the web viewer does not hear Android microphone audio (Android sends camera video only).
5. On a strict network, check that the connection still works through TURN (relay candidates). This requires the TURN key/Worker setup already documented in `README.md`.
6. Reconnect test: turn on airplane mode for 20 seconds (less than the timeout). Turn it off. Confirm `rejoin` returns `joined` with the same participant ID, and no duplicate participant appears in the web participant list.
7. Timeout test: set the room disconnect timeout to 10 seconds, turn on airplane mode for 30 seconds, and confirm the tile disappears from the web page. Turn off airplane mode and confirm `rejoin` with the same `hostUid` restores the streamer (if the room still has space).
8. Removal test: on the web host panel, click Remove on the Android participant. Confirm the Android app receives `SESSION_REVOKED` and stops reconnecting. Confirm `join` and `rejoin` both return `SESSION_REVOKED`.
9. Permanent room test: create a permanent room in the web app, call `resolve?name=<name>` and `join` with `permanentName` on Android, then reopen the permanent room from the web and confirm the name resolves to the new room ID and the old room ID returns `ROOM_ENDED` on join.
10. Wrong-password test: confirm a wrong password returns `403 INVALID_ROOM_PASSWORD`, nine wrong attempts within a minute return `429 RATE_LIMITED`, and the correct password returns `joined`.
11. Web regression: sign in with two web browsers and confirm normal web-to-web camera/audio/chat still works with the new build and rules.

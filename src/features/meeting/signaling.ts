import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Firestore,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore'
import {
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ROOM_MEMBERS,
  MAX_ROOM_TITLE_LENGTH,
  SIGNAL_PAGE_SIZE,
} from './types'
import type { ChatMessage, Participant, PresencePatch, Room, SignalMessage } from './types'

export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/

const ROOM_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const ROOM_ID_LENGTH = 12

/** Creates a random, URL-safe room ID. */
export function generateRoomId(): string {
  const bytes = new Uint8Array(ROOM_ID_LENGTH)
  crypto.getRandomValues(bytes)
  let id = ''
  for (const byte of bytes) {
    id += ROOM_ID_ALPHABET[byte % ROOM_ID_ALPHABET.length]
  }
  return id
}

/**
 * Accepts a bare room ID, a full room link (https://host/room/<id>), or a
 * relative room path (/room/<id>). Returns the room ID, or null if invalid.
 */
export function parseRoomIdInput(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (ROOM_ID_PATTERN.test(value)) return value
  let url: URL
  try {
    url = new URL(value, 'https://meeting.invalid')
  } catch {
    return null
  }
  if (url.origin !== 'https://meeting.invalid' && !/^https?:$/.test(url.protocol)) return null
  const match = /^\/room\/([A-Za-z0-9_-]{4,64})\/?$/.exec(url.pathname)
  return match ? match[1] : null
}

/** Returns the room ID when the browser path is /room/<id>, else null. */
export function roomIdFromPath(pathname: string): string | null {
  const match = /^\/room\/([A-Za-z0-9_-]{4,64})\/?$/.exec(pathname)
  return match ? match[1] : null
}

export function roomLink(roomId: string, origin: string = window.location.origin): string {
  return `${origin}/room/${roomId}`
}

export function normalizeRoomTitle(title: string): string {
  const clean = title.trim().slice(0, MAX_ROOM_TITLE_LENGTH)
  return clean || 'Meeting'
}

export function normalizeDisplayName(name: string | null | undefined): string {
  const clean = (name ?? '').trim().slice(0, MAX_DISPLAY_NAME_LENGTH)
  return clean || 'Guest'
}

export function isRoomMember(data: unknown, uid: string): boolean {
  if (typeof data !== 'object' || data === null) return false
  const memberIds = (data as { memberIds?: unknown }).memberIds
  return Array.isArray(memberIds) && memberIds.includes(uid)
}

export function isRoomFull(memberIds: readonly string[]): boolean {
  return memberIds.length >= MAX_ROOM_MEMBERS
}

/** True when the user may join: already a member, or the room has space. */
export function canJoinRoom(memberIds: readonly string[], uid: string): boolean {
  return memberIds.includes(uid) || !isRoomFull(memberIds)
}

function toMillis(value: unknown): number {
  if (value && typeof value === 'object' && 'toMillis' in value) {
    const toMillisFn = (value as Timestamp).toMillis
    if (typeof toMillisFn === 'function') return toMillisFn.call(value)
  }
  return 0
}

function toTimestamp(value: unknown): Timestamp | null {
  return value && typeof value === 'object' && 'toMillis' in value ? (value as Timestamp) : null
}

export function toRoom(id: string, data: unknown): Room {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  const timeout = raw.disconnectTimeoutSeconds
  return {
    id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : 'Meeting',
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : '',
    createdAt: toTimestamp(raw.createdAt),
    memberIds: Array.isArray(raw.memberIds) ? raw.memberIds.filter((id): id is string => typeof id === 'string') : [],
    type: raw.type === 'permanent' ? 'permanent' : 'temporary',
    permanentName: typeof raw.permanentName === 'string' ? raw.permanentName : null,
    status: raw.status === 'ended' || raw.status === 'cancelled' ? raw.status : 'active',
    discoverable: raw.discoverable !== false,
    locked: raw.locked === true,
    requiresApproval: raw.requiresApproval === true,
    requiresPassword: raw.requiresPassword === true,
    disconnectTimeoutSeconds:
      typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 ? timeout : 60,
  }
}

export function toParticipant(uid: string, data: unknown): Participant {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  const role = raw.role === 'host' || raw.role === 'streamer' ? raw.role : 'viewer'
  const status =
    raw.status === 'waiting' || raw.status === 'disconnected' || raw.status === 'removed' ? raw.status : 'active'
  return {
    uid,
    displayName: typeof raw.displayName === 'string' && raw.displayName ? raw.displayName : 'Guest',
    joinedAt: toTimestamp(raw.joinedAt),
    cameraOn: raw.cameraOn === true,
    micOn: raw.micOn === true,
    screenSharing: raw.screenSharing === true,
    updatedAt: toTimestamp(raw.updatedAt),
    role,
    clientType: raw.clientType === 'android' ? 'android' : 'web',
    status,
    hostUid: typeof raw.hostUid === 'string' ? raw.hostUid : null,
    lastSeenAt: toTimestamp(raw.lastSeenAt),
    disconnectedAt: toTimestamp(raw.disconnectedAt),
  }
}

export function sortParticipants(participants: Participant[]): Participant[] {
  return [...participants].sort((a, b) => {
    const diff = toMillis(a.joinedAt) - toMillis(b.joinedAt)
    return diff !== 0 ? diff : a.uid.localeCompare(b.uid)
  })
}

export function toSignal(id: string, data: unknown): SignalMessage | null {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  const { from, to, type } = raw
  if (typeof from !== 'string' || typeof to !== 'string') return null
  if (type !== 'offer' && type !== 'answer' && type !== 'candidate') return null
  const signal: SignalMessage = { id, from, to, type, createdAt: toTimestamp(raw.createdAt) }
  if (typeof raw.sdp === 'string') signal.sdp = raw.sdp
  if (typeof raw.candidate === 'string') signal.candidate = raw.candidate
  return signal
}

export function toChatMessage(id: string, data: unknown): ChatMessage | null {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  if (typeof raw.text !== 'string' || typeof raw.uid !== 'string') return null
  return {
    id,
    uid: raw.uid,
    displayName: typeof raw.displayName === 'string' && raw.displayName ? raw.displayName : 'Guest',
    text: raw.text.slice(0, MAX_CHAT_MESSAGE_LENGTH),
    createdAt: toTimestamp(raw.createdAt),
  }
}

export function subscribeRoom(
  db: Firestore,
  roomId: string,
  onRoom: (room: Room | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'rooms', roomId),
    (snapshot) => onRoom(snapshot.exists() ? toRoom(snapshot.id, snapshot.data()) : null),
    (error) => onError(error),
  )
}

export function subscribeParticipants(
  db: Firestore,
  roomId: string,
  onParticipants: (participants: Participant[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, 'rooms', roomId, 'participants'),
    (snapshot) => {
      const list = snapshot.docs.map((item) => toParticipant(item.id, item.data()))
      onParticipants(sortParticipants(list))
    },
    (error) => onError(error),
  )
}

/** Watches the signed-in user's own participant document (status, removal). */
export function subscribeParticipant(
  db: Firestore,
  roomId: string,
  uid: string,
  onParticipant: (participant: Participant | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'rooms', roomId, 'participants', uid),
    (snapshot) => onParticipant(snapshot.exists() ? toParticipant(snapshot.id, snapshot.data()) : null),
    (error) => onError(error),
  )
}

/**
 * Updates the signed-in user's media flags and heartbeat. The participant
 * document itself is created by the Worker join API, not by the browser.
 */
export async function updatePresence(db: Firestore, roomId: string, uid: string, patch: PresencePatch): Promise<void> {
  const payload: PresencePatch & {
    updatedAt: ReturnType<typeof serverTimestamp>
    lastSeenAt: ReturnType<typeof serverTimestamp>
  } = { updatedAt: serverTimestamp(), lastSeenAt: serverTimestamp() }
  if (patch.cameraOn !== undefined) payload.cameraOn = patch.cameraOn
  if (patch.micOn !== undefined) payload.micOn = patch.micOn
  if (patch.screenSharing !== undefined) payload.screenSharing = patch.screenSharing
  await updateDoc(doc(db, 'rooms', roomId, 'participants', uid), payload)
}

export async function heartbeatPresence(db: Firestore, roomId: string, uid: string): Promise<void> {
  await updateDoc(doc(db, 'rooms', roomId, 'participants', uid), {
    updatedAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
  })
}

export async function removePresence(db: Firestore, roomId: string, uid: string): Promise<void> {
  await deleteDoc(doc(db, 'rooms', roomId, 'participants', uid))
}

/** Writes one WebRTC signaling message for another room member. */
export async function sendSignal(
  db: Firestore,
  roomId: string,
  signal: Omit<SignalMessage, 'id' | 'createdAt'>,
): Promise<void> {
  const payload: Record<string, unknown> = {
    from: signal.from,
    to: signal.to,
    type: signal.type,
    createdAt: serverTimestamp(),
  }
  if (signal.type === 'candidate') {
    payload.candidate = signal.candidate ?? ''
  } else {
    payload.sdp = signal.sdp ?? ''
  }
  await addDoc(collection(db, 'rooms', roomId, 'signals'), payload)
}

/** Signals older than this are discarded when the listener starts. */
const STALE_SIGNAL_MS = 60_000

/**
 * Listens for signaling messages addressed to `uid` (the query is filtered on
 * `to == uid`, which the Firestore rules require). On the first snapshot,
 * fresh signals are delivered and old leftovers are deleted. Every delivered
 * message is deleted after it is passed to `onSignal`.
 */
export function subscribeSignals(
  db: Firestore,
  roomId: string,
  uid: string,
  onSignal: (signal: SignalMessage) => void,
  onError: (error: Error) => void,
  onReady?: () => void,
  sinceMs: number = Date.now() - STALE_SIGNAL_MS,
): Unsubscribe {
  const signalsQuery = query(
    collection(db, 'rooms', roomId, 'signals'),
    where('to', '==', uid),
    limit(SIGNAL_PAGE_SIZE),
  )
  let ready = false
  return onSnapshot(
    signalsQuery,
    (snapshot) => {
      for (const change of snapshot.docChanges()) {
        if (change.type === 'removed') continue
        const signal = toSignal(change.doc.id, change.doc.data())
        // Signals written before this join are leftovers from an old session.
        const fresh = signal ? toMillis(signal.createdAt) >= sinceMs : false
        if (signal && (ready || fresh)) onSignal(signal)
        void deleteDoc(change.doc.ref).catch(() => undefined)
      }
      if (!ready) {
        ready = true
        onReady?.()
      }
    },
    (error) => {
      onReady?.()
      onError(error)
    },
  )
}

/** Best-effort removal of stale signal documents written by this user. */
export async function clearSignals(db: Firestore, roomId: string, uid: string): Promise<void> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'rooms', roomId, 'signals'), where('from', '==', uid), limit(SIGNAL_PAGE_SIZE)),
    )
    await Promise.all(snapshot.docs.map((item) => deleteDoc(item.ref).catch(() => undefined)))
  } catch {
    // Best effort only; stale signals are deleted when they are read.
  }
}

export function subscribeMessages(
  db: Firestore,
  roomId: string,
  onMessages: (messages: ChatMessage[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const messagesQuery = query(
    collection(db, 'rooms', roomId, 'messages'),
    orderBy('createdAt', 'desc'),
    limit(100),
  )
  return onSnapshot(
    messagesQuery,
    (snapshot) => {
      const list = snapshot.docs
        .map((item) => toChatMessage(item.id, item.data()))
        .filter((item): item is ChatMessage => item !== null)
        .reverse()
      onMessages(list)
    },
    (error) => onError(error),
  )
}

/** Returns an error message, or null when the text is valid. */
export function validateChatText(text: string): string | null {
  const clean = text.trim()
  if (!clean) return 'Type a message before sending.'
  if (clean.length > MAX_CHAT_MESSAGE_LENGTH) {
    return `Messages can be at most ${MAX_CHAT_MESSAGE_LENGTH} characters.`
  }
  return null
}

export async function sendChatMessage(
  db: Firestore,
  roomId: string,
  sender: { uid: string; displayName: string },
  text: string,
): Promise<void> {
  const error = validateChatText(text)
  if (error) throw new Error(error)
  await addDoc(collection(db, 'rooms', roomId, 'messages'), {
    uid: sender.uid,
    displayName: normalizeDisplayName(sender.displayName),
    text: text.trim(),
    createdAt: serverTimestamp(),
  })
}

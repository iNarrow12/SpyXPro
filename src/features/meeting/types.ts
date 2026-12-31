import type { Timestamp } from 'firebase/firestore'

/** Maximum participants in a mesh call. Mesh is for one-to-one and small groups. */
export const MAX_ROOM_MEMBERS = 8
export const MAX_ROOM_TITLE_LENGTH = 80
export const MAX_DISPLAY_NAME_LENGTH = 80
export const MAX_CHAT_MESSAGE_LENGTH = 2000
export const CHAT_PAGE_SIZE = 100
export const SIGNAL_PAGE_SIZE = 50
export const DEFAULT_DISCONNECT_TIMEOUT_SECONDS = 60

export type RoomType = 'temporary' | 'permanent'
export type RoomStatus = 'active' | 'ended' | 'cancelled'
export type ParticipantRole = 'host' | 'viewer' | 'streamer'
export type ParticipantStatus = 'active' | 'waiting' | 'disconnected' | 'removed'
export type ClientType = 'web' | 'android'

export interface Room {
  id: string
  title: string
  createdBy: string
  createdAt: Timestamp | null
  memberIds: string[]
  type: RoomType
  permanentName: string | null
  status: RoomStatus
  discoverable: boolean
  locked: boolean
  requiresApproval: boolean
  requiresPassword: boolean
  disconnectTimeoutSeconds: number
}

export interface Participant {
  uid: string
  displayName: string
  joinedAt: Timestamp | null
  cameraOn: boolean
  micOn: boolean
  screenSharing: boolean
  updatedAt: Timestamp | null
  role: ParticipantRole
  clientType: ClientType
  status: ParticipantStatus
  hostUid: string | null
  lastSeenAt: Timestamp | null
  disconnectedAt: Timestamp | null
}

export type SignalType = 'offer' | 'answer' | 'candidate'

/** A short-lived WebRTC signaling document under rooms/{roomId}/signals. */
export interface SignalMessage {
  id?: string
  from: string
  to: string
  type: SignalType
  /** Offer or answer SDP. Present for type 'offer' and 'answer'. */
  sdp?: string
  /** JSON string of RTCIceCandidateInit. Present for type 'candidate'. */
  candidate?: string
  createdAt?: Timestamp | null
}

/** A room-scoped chat message under rooms/{roomId}/messages. */
export interface ChatMessage {
  id: string
  uid: string
  displayName: string
  text: string
  createdAt: Timestamp | null
}

export interface PresenceInput {
  uid: string
  displayName: string
  cameraOn: boolean
  micOn: boolean
  screenSharing: boolean
}

export interface PresencePatch {
  cameraOn?: boolean
  micOn?: boolean
  screenSharing?: boolean
}

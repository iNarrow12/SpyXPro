/* Shared types + tuning constants for the SpyXPro UI components. */

export type P = {
  id: string
  name: string
  self?: boolean
  video: boolean
  mic: boolean
  color: string
  /** True while this participant is sharing their screen. */
  screen?: boolean
  /** Live remote stream for this participant (null for yourself). */
  stream?: MediaStream | null
}

export type Msg = { id: string; name: string; text: string; time: string; self?: boolean }

export type Snap = { id: string; name: string; src: string; time: string; kind: string }

export type RoomSettings = {
  timeout: string
  hasPassword: boolean
  discoverable: boolean
  locked: boolean
  approval: boolean
  /** New password typed in the room panel, or null to remove it. */
  password?: string | null
}

export const TIMEOUT_MIN = 10
export const TIMEOUT_MAX = 3600
export const PASSWORD_MIN = 4
export const PASSWORD_MAX = 128

/* ---------- home-area types ---------- */

export type ActiveRoom = { id: string; title: string; host: string; count: number }

export type PermRoom = {
  name: string
  status: 'active' | 'ended'
  password: boolean
}

export type CreatePayload = {
  title: string
  roomType: 'temporary' | 'permanent'
  permName: string
  password: boolean
  /** Actual password text (empty when no password). Never put in a URL. */
  passwordValue: string
  timeout: string
  discoverable: boolean
}

export type HistoryEntry = {
  id: string
  title: string
  day: string
  time: string
  duration?: string
  host?: string
}

export type PanelTab = 'chat' | 'room' | 'snap'

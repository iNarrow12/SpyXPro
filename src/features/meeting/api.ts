import { getFirebaseAuth } from '../../lib/firebase'

/** Public backend API client for the Cloudflare Worker room API. */

export interface ApiErrorShape {
  code: string
  message: string
}

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export interface RoomSummary {
  roomId: string
  displayName: string
  type: 'temporary' | 'permanent'
  permanentName?: string
  requiresPassword: boolean
  requiresApproval?: boolean
  status: 'active' | 'ended' | 'cancelled'
  locked?: boolean
  discoverable?: boolean
  disconnectTimeoutSeconds?: number
  /** Host display name (active-room list only). */
  host?: string
  /** Number of active participants (active-room list only). */
  participantCount?: number
}

export interface SignalingInfo {
  protocol: 'firestore'
  projectId: string
  roomPath: string
  participantPath: string
  participantsPath: string
  signalsPath: string
  messagesPath: string
  iceServersEndpoint?: string
  apiBaseUrl?: string
}

export interface JoinResponse {
  success: true
  roomId: string
  participantId: string
  role: 'host' | 'viewer' | 'streamer'
  status: 'joined' | 'waiting'
  room: RoomSummary
  signaling?: SignalingInfo
  approval?: { required: boolean; status: string }
}

export interface ActiveRoomsResponse {
  success: true
  rooms: RoomSummary[]
}

export interface PermanentRoomSummary {
  permanentName: string
  roomId: string
  status: 'active' | 'ended' | 'cancelled' | 'missing'
  requiresPassword: boolean
  locked: boolean
  discoverable: boolean
  createdAt: string | null
}

export interface PermanentRoomsResponse {
  success: true
  permanentRooms: PermanentRoomSummary[]
}

export interface ResolveResponse {
  success: true
  resolvedBy: 'permanentName' | 'roomId'
  roomId: string
  room: RoomSummary
}

export interface CreateRoomInput {
  title: string
  type?: 'temporary' | 'permanent'
  permanentName?: string
  password?: string
  displayName?: string
  discoverable?: boolean
  requiresApproval?: boolean
  disconnectTimeoutSeconds?: number
}

export interface JoinRoomInput {
  roomId?: string
  permanentName?: string
  password?: string
  displayName?: string
  clientType?: 'web' | 'android'
  hostUid?: string
}

export interface RejoinInput {
  roomId?: string
  permanentName?: string
  password?: string
  displayName?: string
  clientType?: 'web' | 'android'
  hostUid?: string
}

export interface UpdateRoomSettingsInput {
  roomId: string
  locked?: boolean
  discoverable?: boolean
  requiresApproval?: boolean
  disconnectTimeoutSeconds?: number
  /** A new password, or null/empty string to remove the password. */
  password?: string | null
}

export interface ApiDeps {
  token?: string | null
  fetchImpl?: typeof fetch
  baseUrl?: string
}

type EnvRecord = Record<string, string | undefined>

/** Resolves the API base URL from VITE_API_BASE_URL or VITE_TURN_CONFIG_URL. */
export function getApiBaseUrl(env: EnvRecord = import.meta.env): string {
  const explicit = env.VITE_API_BASE_URL
  if (explicit && explicit.trim()) return explicit.trim().replace(/\/+$/, '')
  const turnUrl = env.VITE_TURN_CONFIG_URL
  if (turnUrl && turnUrl.trim()) {
    try {
      return `${new URL(turnUrl.trim()).origin}/api/v1`
    } catch {
      return ''
    }
  }
  return ''
}

async function currentToken(): Promise<string | null> {
  try {
    const user = getFirebaseAuth().currentUser
    return user ? await user.getIdToken() : null
  } catch {
    return null
  }
}

async function apiRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; query?: Record<string, string | undefined> } = {},
  deps: ApiDeps = {},
): Promise<T> {
  const baseUrl = (deps.baseUrl ?? getApiBaseUrl()).replace(/\/+$/, '')
  if (!baseUrl) {
    throw new ApiError(0, 'SERVICE_UNAVAILABLE', 'The meeting service URL is not configured (VITE_API_BASE_URL).')
  }
  const token = deps.token !== undefined ? deps.token : await currentToken()
  if (!token) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in again to use the meeting service.')
  }
  const fetchImpl = deps.fetchImpl ?? fetch
  const url = new URL(`${baseUrl}${path}`)
  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value) url.searchParams.set(key, value)
    }
  }
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  let bodyText: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    bodyText = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetchImpl(url.toString(), { method, headers, body: bodyText })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the meeting service. Check your network and try again.')
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    if (!response.ok) {
      throw new ApiError(response.status, 'SERVICE_UNAVAILABLE', `The meeting service returned HTTP ${response.status}.`)
    }
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The meeting service returned invalid data.')
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The meeting service returned invalid data.')
  }
  const record = payload as Record<string, unknown>
  if (!response.ok || record.success === false) {
    const error = (typeof record.error === 'object' && record.error !== null ? record.error : {}) as Record<string, unknown>
    const code = typeof error.code === 'string' && error.code ? error.code : 'SERVICE_UNAVAILABLE'
    const message =
      typeof error.message === 'string' && error.message
        ? error.message
        : `The meeting service returned HTTP ${response.status}.`
    throw new ApiError(response.status, code, message)
  }
  return payload as T
}

/** Converts any API/network failure into a readable message for the UI. */
export function describeApiError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error && error.message ? error.message : 'Unknown meeting service error.'
  }
  switch (error.code) {
    case 'UNAUTHENTICATED':
      return 'Your sign-in expired or the service rejected your token. Sign in again.'
    case 'INVALID_ROOM_PASSWORD':
      return error.message || 'The room password is incorrect.'
    case 'ROOM_LOCKED':
      return 'This room is locked by the host.'
    case 'ROOM_FULL':
      return 'The room is full (8 participants maximum).'
    case 'ROOM_NOT_STARTED':
      return 'This meeting has not started yet.'
    case 'ROOM_ENDED':
      return 'This meeting has ended.'
    case 'ROOM_CANCELLED':
      return 'This meeting was cancelled.'
    case 'ROOM_NOT_FOUND':
      return 'The room was not found.'
    case 'SESSION_REVOKED':
      return 'The host removed you from this room.'
    case 'SESSION_EXPIRED':
      return 'Your session expired. Join the room again.'
    case 'INVALID_STREAMER_IDENTITY':
      return 'The streamer identity does not match your signed-in account.'
    case 'RATE_LIMITED':
      return 'Too many attempts. Wait a minute and try again.'
    case 'FORBIDDEN':
      return error.message || 'You do not have permission to do this.'
    case 'PERMANENT_NAME_TAKEN':
      return error.message || 'That permanent room name is already taken.'
    case 'SERVICE_UNAVAILABLE':
      return error.message || 'The meeting service is not available right now.'
    case 'NETWORK_ERROR':
      return error.message || 'Cannot reach the meeting service. Check your network and try again.'
    default:
      return error.message || 'The meeting service returned an error.'
  }
}

// -- endpoints ---------------------------------------------------------------

export function listActiveRooms(deps?: ApiDeps): Promise<ActiveRoomsResponse> {
  return apiRequest<ActiveRoomsResponse>('/rooms/active', {}, deps)
}

export function listPermanentRooms(deps?: ApiDeps): Promise<PermanentRoomsResponse> {
  return apiRequest<PermanentRoomsResponse>('/rooms/permanent', {}, deps)
}

export function deletePermanentRoom(
  permanentName: string,
  deps?: ApiDeps,
): Promise<{ success: true; permanentName: string; deleted: boolean }> {
  return apiRequest('/rooms/permanent/delete', { method: 'POST', body: { permanentName, clientType: 'web' } }, deps)
}

export function resolveRoom(
  params: { name?: string; roomId?: string },
  deps?: ApiDeps,
): Promise<ResolveResponse> {
  return apiRequest<ResolveResponse>('/rooms/resolve', { query: params }, deps)
}

export function createRoom(input: CreateRoomInput, deps?: ApiDeps): Promise<JoinResponse> {
  return apiRequest<JoinResponse>('/rooms', { method: 'POST', body: { ...input, clientType: 'web' } }, deps)
}

export function joinRoom(input: JoinRoomInput, deps?: ApiDeps): Promise<JoinResponse> {
  return apiRequest<JoinResponse>('/rooms/join', { method: 'POST', body: { ...input, clientType: 'web' } }, deps)
}

export function rejoinRoom(input: RejoinInput, deps?: ApiDeps): Promise<JoinResponse> {
  return apiRequest<JoinResponse>('/rooms/rejoin', { method: 'POST', body: { ...input, clientType: 'web' } }, deps)
}

export function leaveRoom(roomId: string, deps?: ApiDeps): Promise<{ success: true; left: boolean }> {
  return apiRequest<{ success: true; left: boolean }>('/rooms/leave', { method: 'POST', body: { roomId } }, deps)
}

export function updateRoomSettings(
  input: UpdateRoomSettingsInput,
  deps?: ApiDeps,
): Promise<{ success: true; roomId: string; room: RoomSummary }> {
  return apiRequest('/rooms/settings', { method: 'POST', body: { ...input, clientType: 'web' } }, deps)
}

export function endRoom(roomId: string, deps?: ApiDeps): Promise<{ success: true; roomId: string; status: string }> {
  return apiRequest('/rooms/end', { method: 'POST', body: { roomId, clientType: 'web' } }, deps)
}

export function reopenPermanentRoom(
  permanentName: string,
  deps?: ApiDeps,
  displayName?: string,
): Promise<JoinResponse> {
  return apiRequest<JoinResponse>(
    '/rooms/permanent/reopen',
    { method: 'POST', body: { permanentName, clientType: 'web', ...(displayName ? { displayName } : {}) } },
    deps,
  )
}

export function approveParticipant(
  roomId: string,
  uid: string,
  deps?: ApiDeps,
): Promise<{ success: true; uid: string; status: string }> {
  return apiRequest('/rooms/participants/approve', { method: 'POST', body: { roomId, uid, clientType: 'web' } }, deps)
}

export function rejectParticipant(
  roomId: string,
  uid: string,
  deps?: ApiDeps,
): Promise<{ success: true; uid: string; status: string }> {
  return apiRequest('/rooms/participants/reject', { method: 'POST', body: { roomId, uid, clientType: 'web' } }, deps)
}

export function removeParticipant(
  roomId: string,
  uid: string,
  deps?: ApiDeps,
): Promise<{ success: true; uid: string; status: string }> {
  return apiRequest('/rooms/participants/remove', { method: 'POST', body: { roomId, uid, clientType: 'web' } }, deps)
}

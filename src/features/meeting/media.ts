import type { SignalMessage } from './types'

/** Public STUN fallback. TURN credentials come from the Cloudflare Worker. */
export const DEFAULT_STUN_URLS = ['stun:stun.cloudflare.com:3478']
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: DEFAULT_STUN_URLS }]

export type MediaErrorCode =
  | 'permission-denied'
  | 'no-device'
  | 'device-busy'
  | 'unsupported'
  | 'cancelled'
  | 'unknown'

export class MediaError extends Error {
  readonly code: MediaErrorCode

  constructor(code: MediaErrorCode, message: string) {
    super(message)
    this.name = 'MediaError'
    this.code = code
  }
}

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    return String((error as { name: unknown }).name)
  }
  return ''
}

/** Converts a browser media error into a MediaError with a clear message. */
export function describeMediaError(error: unknown): MediaError {
  if (error instanceof MediaError) return error
  switch (errorName(error)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new MediaError(
        'permission-denied',
        'Camera or microphone access was denied. Allow access in the browser address bar and try again.',
      )
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new MediaError(
        'no-device',
        'No camera or microphone matches the request. Check that a device is connected and selected.',
      )
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new MediaError('device-busy', 'The camera or microphone is busy or could not be started.')
    case 'TypeError':
      return new MediaError(
        'unsupported',
        'This browser does not support the requested media. Use a recent browser on HTTPS or localhost.',
      )
    default:
      return new MediaError(
        'unknown',
        error instanceof Error && error.message ? `Media error: ${error.message}` : 'Could not access camera or microphone.',
      )
  }
}

export function describeScreenShareError(error: unknown): string {
  const name = errorName(error)
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'Screen sharing was cancelled or blocked by the browser.'
  }
  if (name === 'NotFoundError') return 'No screen was available to share.'
  return describeMediaError(error).message
}

function mediaDevices(): MediaDevices | null {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) return null
  return navigator.mediaDevices
}

export async function getUserMediaStream(constraints: MediaStreamConstraints): Promise<MediaStream> {
  const devices = mediaDevices()
  if (!devices || typeof devices.getUserMedia !== 'function') {
    throw new MediaError(
      'unsupported',
      'Camera and microphone need a secure page (HTTPS or localhost) and a browser with getUserMedia support.',
    )
  }
  try {
    return await devices.getUserMedia(constraints)
  } catch (error) {
    throw describeMediaError(error)
  }
}

// Mobile browsers (mostly iOS Safari) reject getUserMedia when it runs after
// async work instead of inside the tap handler. primeLocalMedia() starts the
// request immediately in the tap handler; useMeeting.ts takes the result.

let primedMedia: MediaStream | null = null
let primedRequest: Promise<MediaStream | null> | null = null
let primeGeneration = 0

/** True while a primed stream is being requested or kept for the next screen. */
export function isPrimingLocalMedia(): boolean {
  return primedMedia !== null || primedRequest !== null
}

/** Starts camera and microphone. Call this synchronously inside a click or tap handler. */
export function primeLocalMedia(): void {
  if (primedMedia || primedRequest) return
  const devices = mediaDevices()
  if (!devices || typeof devices.getUserMedia !== 'function') return
  const generation = primeGeneration
  let request: Promise<MediaStream>
  try {
    // No await before this call: the tap's user gesture must still be valid.
    request = devices.getUserMedia({ video: true, audio: true })
  } catch {
    return
  }
  const settled = request
    .catch(() => devices.getUserMedia({ audio: true }))
    .catch(() => devices.getUserMedia({ video: true }))
    .catch(() => null)
  primedRequest = settled
  void settled.then((stream) => {
    if (primedRequest === settled) primedRequest = null
    if (!stream) return
    if (generation !== primeGeneration || primedMedia) {
      stopStream(stream)
      return
    }
    primedMedia = stream
  })
}

/** Waits for the primed stream and hands it over once. */
export async function takePrimedLocalMedia(): Promise<MediaStream | null> {
  const pending = primedRequest
  if (pending) await pending.catch(() => null)
  const stream = primedMedia
  primedMedia = null
  return stream
}

/**
 * Hands a stream that was already captured (for example the pre-join
 * preview) to the meeting, so the camera is not requested a second time.
 */
export function adoptPrimedLocalMedia(stream: MediaStream | null): void {
  if (!stream) return
  primeGeneration += 1
  primedRequest = null
  const previous = primedMedia
  if (previous && previous !== stream) stopStream(previous)
  primedMedia = stream
}

/** Stops and drops a primed stream that will not be used. */
export function clearPrimedLocalMedia(): void {
  primeGeneration += 1
  primedRequest = null
  const stream = primedMedia
  primedMedia = null
  if (stream) stopStream(stream)
}

export async function getDisplayMediaStream(): Promise<MediaStream> {
  const devices = mediaDevices()
  if (!devices || typeof devices.getDisplayMedia !== 'function') {
    throw new MediaError('unsupported', 'Screen sharing is not supported in this browser.')
  }
  try {
    return await devices.getDisplayMedia({ video: true, audio: false })
  } catch (error) {
    throw new MediaError('cancelled', describeScreenShareError(error))
  }
}

export interface AudioVideoDevices {
  cameras: MediaDeviceInfo[]
  microphones: MediaDeviceInfo[]
}

export async function listDevices(): Promise<AudioVideoDevices> {
  const devices = mediaDevices()
  if (!devices || typeof devices.enumerateDevices !== 'function') {
    return { cameras: [], microphones: [] }
  }
  const all = await devices.enumerateDevices()
  return {
    cameras: all.filter((device) => device.kind === 'videoinput'),
    microphones: all.filter((device) => device.kind === 'audioinput'),
  }
}

export function stopStream(stream: MediaStream | null | undefined): void {
  if (!stream) return
  for (const track of stream.getTracks()) {
    try {
      track.stop()
    } catch {
      // The track may already be stopped.
    }
  }
}

// TURN configuration fetched from the Cloudflare Worker.

export interface TurnConfigResult {
  iceServers: RTCIceServer[]
  /** Epoch milliseconds when the Worker's TURN credentials expire, if known. */
  expiresAt: number | null
  source: 'worker' | 'stun-fallback'
  warning: string | null
  /** Delay before the app should fetch the configuration again. */
  retryAfterMs: number
}

export interface FetchIceServersOptions {
  url?: string
  getToken: () => Promise<string | null>
  fetchImpl?: typeof fetch
  now?: () => number
}

const FALLBACK_RETRY_MS = 30 * 60 * 1000
const MAX_TURN_REFRESH_MS = 24 * 60 * 60 * 1000
const REFRESH_MARGIN_MS = 60 * 60 * 1000
const ICE_FETCH_TIMEOUT_MS = 8000

/**
 * Keeps only the fields needed for RTCPeerConnection. TURN credentials from
 * the Worker are short-lived and shared by design; they are never logged.
 */
export function sanitizeIceServers(value: unknown): RTCIceServer[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) return null
  const servers: RTCIceServer[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null
    const raw = item as Record<string, unknown>
    let urls: string | string[]
    if (typeof raw.urls === 'string' && raw.urls.length > 0) {
      urls = raw.urls
    } else if (Array.isArray(raw.urls) && raw.urls.length > 0 && raw.urls.every((url) => typeof url === 'string')) {
      urls = raw.urls as string[]
    } else {
      return null
    }
    const server: RTCIceServer = { urls }
    if (typeof raw.username === 'string') server.username = raw.username
    if (typeof raw.credential === 'string') server.credential = raw.credential
    servers.push(server)
  }
  return servers
}

function parseExpiresAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function refreshDelay(expiresAt: number | null, now: number): number {
  if (expiresAt === null) return 6 * 60 * 60 * 1000
  const delay = expiresAt - now - REFRESH_MARGIN_MS
  return Math.max(60_000, Math.min(MAX_TURN_REFRESH_MS, delay))
}

/**
 * Fetches the current TURN iceServers from the Worker using a Firebase ID
 * token. On any failure it falls back to public STUN and returns a warning
 * that the UI must show. It never throws.
 */
export async function fetchIceServers(options: FetchIceServersOptions): Promise<TurnConfigResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  const fallback = (warning: string): TurnConfigResult => ({
    iceServers: DEFAULT_ICE_SERVERS.map((server) => ({ urls: server.urls })),
    expiresAt: null,
    source: 'stun-fallback',
    warning,
    retryAfterMs: FALLBACK_RETRY_MS,
  })

  if (!options.url) {
    return fallback('TURN is not configured (VITE_TURN_CONFIG_URL is empty). Calls may fail across strict NATs or firewalls.')
  }

  const token = await options.getToken().catch(() => null)
  if (!token) {
    return fallback('No sign-in token is available for the TURN service. Using STUN only.')
  }

  let response: Response
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    response = await Promise.race([
      fetchImpl(options.url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ICE_FETCH_TIMEOUT_MS)
      }),
    ])
  } catch {
    return fallback('Cannot reach the TURN service. Check your network. Using STUN only.')
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }

  if (!response.ok) {
    const hint =
      response.status === 401 || response.status === 403
        ? 'The TURN service rejected your sign-in token.'
        : response.status === 429
          ? 'The TURN service is rate limiting requests. Try again shortly.'
          : response.status === 503
            ? 'The TURN service has no current credentials yet.'
            : 'The TURN service returned an error.'
    return fallback(`${hint} (HTTP ${response.status}). Using STUN only.`)
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    return fallback('The TURN service returned invalid data. Using STUN only.')
  }

  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const iceServers = sanitizeIceServers(record.iceServers)
  if (!iceServers) {
    return fallback('The TURN service returned no usable ICE servers. Using STUN only.')
  }
  const expiresAt = parseExpiresAt(record.expiresAt)
  const currentTime = now()
  if (expiresAt !== null && expiresAt <= currentTime) {
    return fallback('The TURN credentials have expired. Using STUN only until new credentials are available.')
  }
  return {
    iceServers,
    expiresAt,
    source: 'worker',
    warning: null,
    retryAfterMs: refreshDelay(expiresAt, currentTime),
  }
}

// Peer connections (WebRTC mesh for one-to-one and small calls).

type TrackKind = 'audio' | 'video'

export interface PeerManagerOptions {
  myUid: string
  /** Sends one signaling message through Firestore. */
  sendSignal: (signal: Omit<SignalMessage, 'id' | 'createdAt'>) => Promise<void>
  onRemoteStream: (peerId: string, stream: MediaStream) => void
  onRemoteStreamRemoved: (peerId: string) => void
  onConnectionState: (peerId: string, state: RTCPeerConnectionState) => void
  onIceCandidateType?: (peerId: string, candidateType: string) => void
  onError?: (message: string, error?: unknown) => void
  /** Test hook. Defaults to the browser RTCPeerConnection. */
  createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection
  /** Delay before an ICE restart after the connection state is `disconnected`. */
  disconnectGraceMs?: number
}

interface PeerEntry {
  pc: RTCPeerConnection
  stream: MediaStream
  senders: Partial<Record<TrackKind, RTCRtpSender>>
  pendingCandidates: RTCIceCandidateInit[]
  remoteDescriptionSet: boolean
  /** ICE user fragment of the current remote connection. */
  remoteUfrag: string | null
  initiator: boolean
  makingOffer: boolean
  renegotiatePending: boolean
  restartAttempts: number
  disconnectTimer: number | null
  connectTimer: number | null
  closing: boolean
}

const DEFAULT_DISCONNECT_GRACE_MS = 5000

/**
 * Time to wait for a new connection to reach `connected`. A signaling message
 * can be lost (for example the first offer is written before the other client
 * listens), so a peer that stays unconnected starts a fresh offer itself.
 */
const CONNECT_WATCHDOG_MS = 8000

function iceUfragFromSdp(sdp?: string): string | null {
  const match = /a=ice-ufrag:(\S+)/.exec(sdp ?? '')
  return match ? match[1] : null
}

/** Signals for a peer that is not in the active list yet are held briefly. */
const MAX_PENDING_SIGNALS_PER_PEER = 100

function newMediaStream(): MediaStream {
  const Ctor = (globalThis as { MediaStream?: typeof MediaStream }).MediaStream
  if (!Ctor) {
    throw new MediaError('unsupported', 'MediaStream is not supported in this browser.')
  }
  return new Ctor()
}

function trackKind(track: MediaStreamTrack): TrackKind | null {
  return track.kind === 'audio' || track.kind === 'video' ? track.kind : null
}

const MAX_RESTART_ATTEMPTS = 3

/**
 * Manages one RTCPeerConnection per remote participant for a simple WebRTC
 * mesh. It knows nothing about Firestore: signals go out through sendSignal
 * and come in through handleSignal.
 */
export class PeerManager {
  private readonly peers = new Map<string, PeerEntry>()
  private activePeers = new Set<string>()
  private pendingSignals = new Map<string, SignalMessage[]>()
  private localStream: MediaStream | null = null
  private iceServers: RTCIceServer[]
  private closed = false
  private readonly disconnectGraceMs: number
  /** Serializes signal handling and offer creation so tasks never overlap. */
  private signalQueue: Promise<void> = Promise.resolve()

  constructor(private readonly options: PeerManagerOptions) {
    this.iceServers = DEFAULT_ICE_SERVERS.map((server) => ({ urls: server.urls }))
    this.disconnectGraceMs = options.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS
  }

  /** The smaller uid offers first for a new pair. This avoids offer glare. */
  isInitiator(peerId: string): boolean {
    return this.options.myUid < peerId
  }

  private queueTask(task: () => Promise<void>): Promise<void> {
    const run = this.signalQueue.then(task)
    this.signalQueue = run.catch(() => undefined)
    return run
  }

  setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream
    if (this.closed) return
    for (const peerId of this.peers.keys()) {
      void this.queueTask(async () => {
        const entry = this.peers.get(peerId)
        if (!entry || entry.closing) return
        const added = await this.syncLocalTracks(entry)
        if (added) await this.performOffer(peerId)
      }).catch((error: unknown) => this.report('Could not share local media with a participant.', error))
    }
  }

  setIceServers(servers: RTCIceServer[]): void {
    this.iceServers = servers
  }

  /**
   * Applies refreshed ICE servers. When `renegotiate` is true, existing
   * connections switch to the new servers and the initiator restarts ICE so
   * long calls do not rely on expired TURN credentials.
   */
  applyIceServers(servers: RTCIceServer[], renegotiate: boolean): void {
    this.iceServers = servers
    if (this.closed || !renegotiate) return
    for (const [peerId, entry] of this.peers) {
      if (entry.closing) continue
      try {
        if (typeof entry.pc.setConfiguration === 'function') {
          entry.pc.setConfiguration({ iceServers: servers })
        }
      } catch (error) {
        this.report('Could not apply refreshed ICE servers.', error)
      }
      if (entry.initiator) void this.makeOffer(peerId, true)
    }
  }

  /** Connects to the given peers and closes connections to peers that left. */
  syncPeers(peerIds: string[]): void {
    if (this.closed) return
    const next = new Set(peerIds.filter((id) => id && id !== this.options.myUid))
    this.activePeers = next
    for (const existing of [...this.peers.keys()]) {
      if (!next.has(existing)) this.removePeer(existing)
    }
    for (const peerId of next) {
      if (!this.peers.has(peerId)) {
        const entry = this.createPeer(peerId)
        if (entry.initiator) void this.makeOffer(peerId)
      }
      const buffered = this.pendingSignals.get(peerId)
      if (buffered) {
        this.pendingSignals.delete(peerId)
        for (const signal of buffered) {
          void this.handleSignal(signal)
        }
      }
    }
  }

  /**
   * Rebuilds every peer connection after this client rejoined the room
   * (for example after the disconnect sweep removed it). Both sides send a
   * fresh offer; glare handling picks the winning one.
   */
  reconnectAll(): void {
    if (this.closed) return
    for (const peerId of [...this.peers.keys()]) this.removePeer(peerId)
    for (const peerId of this.activePeers) {
      this.createPeer(peerId)
      void this.makeOffer(peerId)
    }
  }

  /**
   * Replaces or clears one outgoing track on every connection. A null track
   * stops sending that kind of media.
   */
  replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void> {
    return this.queueTask(async () => {
      for (const [peerId, entry] of this.peers) {
        if (entry.closing) continue
        try {
          const sender = entry.senders[kind]
          if (sender) {
            await sender.replaceTrack(track)
          } else if (track) {
            // Use the screen stream when there is no camera/mic stream yet.
            const stream = this.localStream ?? newMediaStream()
            entry.senders[kind] = entry.pc.addTrack(track, stream)
            // Any side that adds a new track must renegotiate.
            await this.performOffer(peerId)
          }
        } catch (error) {
          this.report(`Could not update the outgoing ${kind} track.`, error)
        }
      }
    })
  }

  closePeer(peerId: string): void {
    this.removePeer(peerId)
  }

  /** Closes every peer connection and releases all handlers. Idempotent. */
  closeAll(): void {
    this.closed = true
    for (const peerId of [...this.peers.keys()]) {
      this.removePeer(peerId)
    }
    this.activePeers.clear()
    this.pendingSignals.clear()
    this.localStream = null
    this.signalQueue = Promise.resolve()
  }

  isClosed(): boolean {
    return this.closed
  }

  peerIds(): string[] {
    return [...this.peers.keys()]
  }

  /** Handles one signaling message addressed to this user, in arrival order. */
  handleSignal(signal: SignalMessage): Promise<void> {
    if (this.closed) return Promise.resolve()
    return this.queueTask(() => this.processSignal(signal))
  }

  private async processSignal(signal: SignalMessage): Promise<void> {
    if (this.closed) return
    const peerId = signal.from
    if (!peerId || peerId === this.options.myUid) return
    if (!this.activePeers.has(peerId)) {
      // The participant list may not be loaded yet. Hold the signal and
      // process it when syncPeers() adds this peer.
      const buffered = this.pendingSignals.get(peerId) ?? []
      if (buffered.length < MAX_PENDING_SIGNALS_PER_PEER) {
        buffered.push(signal)
        this.pendingSignals.set(peerId, buffered)
      }
      return
    }

    if (signal.type === 'offer' || signal.type === 'answer') {
      if (!signal.sdp) {
        this.report('Received a signaling message without SDP.')
        return
      }
      let entry = this.peers.get(peerId)
      if (!entry) entry = this.createPeer(peerId)
      const pc = entry.pc
      try {
        if (signal.type === 'offer') {
          const incomingUfrag = iceUfragFromSdp(signal.sdp)
          if (
            entry.remoteDescriptionSet &&
            entry.remoteUfrag &&
            incomingUfrag &&
            incomingUfrag !== entry.remoteUfrag
          ) {
            // The remote peer made a new connection (it reconnected). Rebuild
            // our side instead of trying to reuse the old connection.
            await this.rebuildPeer(peerId, entry.initiator ? null : signal)
            return
          }
          const collision = entry.makingOffer || pc.signalingState !== 'stable'
          if (collision) {
            if (entry.initiator) {
              // Impolite side (smaller uid): ignore the other offer. The polite
              // side rolls back its own offer and accepts this one.
              return
            }
            // Polite side: roll back our local offer and accept theirs.
            try {
              if (pc.signalingState !== 'stable') {
                await pc.setLocalDescription({ type: 'rollback' })
              }
            } catch (error) {
              this.report('Could not roll back a WebRTC offer.', error)
            }
          }
          try {
            await this.applyRemoteOffer(entry, peerId, signal)
          } catch (error) {
            // The remote peer may have reconnected with a new connection, so
            // the old one cannot accept its offer. Rebuild and try again.
            if (this.closed || entry.closing) {
              this.report('Failed to apply a WebRTC signaling message.', error)
              return
            }
            await this.rebuildPeer(peerId, signal)
          }
        } else {
          if (pc.signalingState !== 'have-local-offer') return // Stale or duplicate answer.
          try {
            await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp })
            entry.remoteDescriptionSet = true
            await this.flushCandidates(entry)
            if (entry.renegotiatePending) {
              // Tracks were added while the first offer was in flight. Send a
              // new offer now that signaling is stable again so the remote
              // side receives the microphone and camera.
              entry.renegotiatePending = false
              await this.performOffer(peerId)
            }
          } catch (error) {
            if (this.closed || entry.closing) {
              this.report('Failed to apply a WebRTC signaling message.', error)
              return
            }
            await this.rebuildPeer(peerId, null)
          }
        }
      } catch (error) {
        this.report('Failed to apply a WebRTC signaling message.', error)
      }
      return
    }

    if (signal.type === 'candidate') {
      if (!signal.candidate) return
      let candidate: RTCIceCandidateInit
      try {
        candidate = JSON.parse(signal.candidate) as RTCIceCandidateInit
      } catch {
        this.report('Received an invalid ICE candidate.')
        return
      }
      if (!candidate || typeof candidate.candidate !== 'string') {
        this.report('Received an invalid ICE candidate.')
        return
      }
      let entry = this.peers.get(peerId)
      if (!entry) entry = this.createPeer(peerId)
      const candidateUfrag =
        typeof candidate.usernameFragment === 'string' ? candidate.usernameFragment : null
      if (entry.remoteUfrag && candidateUfrag && candidateUfrag !== entry.remoteUfrag) {
        // Candidate from an old connection; drop it quietly.
        return
      }
      if (entry.remoteDescriptionSet) {
        await this.addCandidate(entry, candidate)
      } else {
        entry.pendingCandidates.push(candidate)
      }
    }
  }

  private createPeer(peerId: string): PeerEntry {
    const configuration: RTCConfiguration = { iceServers: this.iceServers }
    const pc = this.options.createPeerConnection
      ? this.options.createPeerConnection(configuration)
      : new RTCPeerConnection(configuration)
    const stream = newMediaStream()
    const entry: PeerEntry = {
      pc,
      stream,
      senders: {},
      pendingCandidates: [],
      remoteDescriptionSet: false,
      remoteUfrag: null,
      initiator: this.isInitiator(peerId),
      makingOffer: false,
      renegotiatePending: false,
      restartAttempts: 0,
      disconnectTimer: null,
      connectTimer: null,
      closing: false,
    }
    this.peers.set(peerId, entry)

    pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) return
      const candidate = event.candidate
      if (candidate.type) this.options.onIceCandidateType?.(peerId, candidate.type)
      void this.send({
        from: this.options.myUid,
        to: peerId,
        type: 'candidate',
        candidate: JSON.stringify({
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
          usernameFragment: candidate.usernameFragment,
        }),
      }).catch((error: unknown) => this.report('Could not send an ICE candidate.', error))
    }

    pc.ontrack = (event: RTCTrackEvent) => {
      if (entry.closing) return
      const tracks = entry.stream.getTracks()
      if (event.track && !tracks.includes(event.track)) {
        entry.stream.addTrack(event.track)
      }
      this.options.onRemoteStream(peerId, entry.stream)
    }

    pc.onconnectionstatechange = () => {
      if (entry.closing) return
      const state = pc.connectionState
      this.options.onConnectionState(peerId, state)
      if (state === 'connected') {
        entry.restartAttempts = 0
        this.clearDisconnectTimer(entry)
        this.clearConnectTimer(entry)
      } else if (state === 'disconnected') {
        // A short drop may recover alone; if not, restart ICE after a grace time.
        if (entry.initiator && entry.disconnectTimer === null) {
          entry.disconnectTimer = window.setTimeout(() => {
            entry.disconnectTimer = null
            if (entry.closing || this.closed) return
            if (entry.pc.connectionState !== 'disconnected') return
            if (entry.restartAttempts >= MAX_RESTART_ATTEMPTS) return
            entry.restartAttempts += 1
            this.report('The connection to a participant was lost. Retrying with an ICE restart.')
            void this.makeOffer(peerId, true)
          }, this.disconnectGraceMs)
        }
      } else if (state === 'failed') {
        this.clearDisconnectTimer(entry)
        if (entry.restartAttempts >= MAX_RESTART_ATTEMPTS) {
          this.report('The connection to a participant failed after several retries.')
          return
        }
        entry.restartAttempts += 1
        this.report('The connection to a participant failed. Retrying with an ICE restart.')
        void this.makeOffer(peerId, true)
      }
    }

    // If the first offer or answer never arrives, start a new one instead of
    // showing an empty tile forever.
    entry.connectTimer = window.setTimeout(() => {
      entry.connectTimer = null
      if (entry.closing || this.closed) return
      if (entry.pc.connectionState === 'connected') return
      if (entry.restartAttempts >= MAX_RESTART_ATTEMPTS) return
      entry.restartAttempts += 1
      void this.makeOffer(peerId, true)
    }, CONNECT_WATCHDOG_MS)

    return entry
  }

  private removePeer(peerId: string): void {
    const entry = this.peers.get(peerId)
    if (!entry) return
    entry.closing = true
    this.clearDisconnectTimer(entry)
    this.clearConnectTimer(entry)
    this.peers.delete(peerId)
    entry.pc.onicecandidate = null
    entry.pc.ontrack = null
    entry.pc.onconnectionstatechange = null
    try {
      entry.pc.close()
    } catch {
      // Already closed.
    }
    this.options.onRemoteStreamRemoved(peerId)
  }

  private async syncLocalTracks(entry: PeerEntry): Promise<boolean> {
    let added = false
    const stream = this.localStream
    if (!stream) return false
    for (const track of stream.getTracks()) {
      if (track.readyState === 'ended') continue
      const kind = trackKind(track)
      if (!kind) continue
      const sender = entry.senders[kind]
      if (sender) {
        if (sender.track !== track) await sender.replaceTrack(track)
      } else {
        entry.senders[kind] = entry.pc.addTrack(track, stream)
        added = true
      }
    }
    return added
  }

  private makeOffer(peerId: string, iceRestart = false): Promise<void> {
    return this.queueTask(() => this.performOffer(peerId, iceRestart))
  }

  /** Creates and sends one offer. Call only from inside a queued task. */
  /** Applies a remote offer and sends the answer. Call from a queued task. */
  private async applyRemoteOffer(entry: PeerEntry, peerId: string, signal: SignalMessage): Promise<void> {
    const pc = entry.pc
    await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp })
    entry.remoteDescriptionSet = true
    entry.remoteUfrag = iceUfragFromSdp(signal.sdp)
    entry.renegotiatePending = false
    await this.syncLocalTracks(entry)
    await this.flushCandidates(entry)
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    const sdp = pc.localDescription?.sdp ?? answer.sdp
    if (!sdp) throw new Error('The answer has no SDP.')
    await this.send({ from: this.options.myUid, to: peerId, type: 'answer', sdp })
  }

  /**
   * Closes a broken connection and starts a clean one for the same peer.
   * When `offer` is given, the rebuilt connection answers that offer.
   * Otherwise a fresh offer is sent (both sides may do this; glare handling
   * picks the side that wins). Call from a queued task.
   */
  private async rebuildPeer(peerId: string, offer: SignalMessage | null): Promise<void> {
    this.removePeer(peerId)
    const fresh = this.createPeer(peerId)
    try {
      if (offer && !fresh.initiator) {
        await this.applyRemoteOffer(fresh, peerId, offer)
      } else {
        await this.performOffer(peerId)
      }
    } catch (error) {
      this.report('Failed to apply a WebRTC signaling message.', error)
    }
  }

  private async performOffer(peerId: string, iceRestart = false): Promise<void> {
    const entry = this.peers.get(peerId)
    if (!entry || entry.closing || this.closed || entry.makingOffer) return
    const pc = entry.pc
    if (pc.signalingState !== 'stable') {
      // Renegotiate after the pending offer/answer step finishes.
      entry.renegotiatePending = true
      return
    }
    entry.makingOffer = true
    try {
      await this.syncLocalTracks(entry)
      const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined)
      if (entry.closing || this.closed) return
      await pc.setLocalDescription(offer)
      const sdp = pc.localDescription?.sdp ?? offer.sdp
      if (!sdp) throw new Error('The offer has no SDP.')
      await this.send({ from: this.options.myUid, to: peerId, type: 'offer', sdp })
    } catch (error) {
      this.report('Could not start the connection to a participant.', error)
    } finally {
      entry.makingOffer = false
    }
  }

  private async flushCandidates(entry: PeerEntry): Promise<void> {
    const queued = entry.pendingCandidates.splice(0)
    for (const candidate of queued) {
      await this.addCandidate(entry, candidate)
    }
  }

  private clearDisconnectTimer(entry: PeerEntry): void {
    if (entry.disconnectTimer !== null) {
      window.clearTimeout(entry.disconnectTimer)
      entry.disconnectTimer = null
    }
  }

  private clearConnectTimer(entry: PeerEntry): void {
    if (entry.connectTimer !== null) {
      window.clearTimeout(entry.connectTimer)
      entry.connectTimer = null
    }
  }

  private async addCandidate(entry: PeerEntry, candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await entry.pc.addIceCandidate(candidate)
    } catch {
      // Stale or late candidates are harmless; do not show an error banner.
    }
  }

  private async send(signal: Omit<SignalMessage, 'id' | 'createdAt'>): Promise<void> {
    await this.options.sendSignal(signal)
  }

  private report(message: string, error?: unknown): void {
    this.options.onError?.(message, error)
  }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { getFirebaseAuth, getFirebaseDb } from '../../lib/firebase'
import {
  ApiError,
  describeApiError,
  joinRoom as joinRoomApi,
  leaveRoom as leaveRoomApi,
  rejoinRoom,
  type JoinResponse,
} from './api'
import {
  DEFAULT_ICE_SERVERS,
  MediaError,
  PeerManager,
  describeMediaError,
  describeScreenShareError,
  fetchIceServers,
  getDisplayMediaStream,
  getUserMediaStream,
  listDevices,
  stopStream,
  takePrimedLocalMedia,
  type TurnConfigResult,
} from './media'
import {
  clearSignals,
  heartbeatPresence,
  sendChatMessage,
  sendSignal,
  subscribeMessages,
  subscribeParticipant,
  subscribeParticipants,
  subscribeRoom,
  subscribeSignals,
  updatePresence,
  validateChatText,
} from './signaling'
import type { ChatMessage, Participant, PresencePatch, Room } from './types'

export interface MeetingUser {
  uid: string
  displayName: string
}

export type MeetingPhase = 'joining' | 'waiting' | 'password' | 'joined' | 'error'

export interface MeetingError {
  title: string
  detail: string
  canRetry: boolean
}

export interface UseMeetingResult {
  phase: MeetingPhase
  error: MeetingError | null
  room: Room | null
  participants: Participant[]
  waitingParticipants: Participant[]
  role: 'host' | 'viewer' | 'streamer' | null
  messages: ChatMessage[]
  localVideoStream: MediaStream | null
  remoteStreams: Record<string, MediaStream>
  connectionStates: Record<string, RTCPeerConnectionState>
  cameraOn: boolean
  micOn: boolean
  screenSharing: boolean
  cameras: MediaDeviceInfo[]
  microphones: MediaDeviceInfo[]
  selectedCameraId: string
  selectedMicrophoneId: string
  screenShareSupported: boolean
  mediaError: string | null
  turnWarning: string | null
  realtimeError: string | null
  toggleCamera: () => Promise<void>
  toggleMic: () => Promise<void>
  selectCamera: (deviceId: string) => Promise<void>
  selectMicrophone: (deviceId: string) => Promise<void>
  retryMedia: () => Promise<void>
  startScreenShare: () => Promise<void>
  stopScreenShare: () => Promise<void>
  sendChat: (text: string) => Promise<string | null>
  submitPassword: (password: string) => void
  retryJoin: () => void
  dismissMediaError: () => void
  dismissRealtimeError: () => void
}

const FATAL_JOIN_CODES = new Set([
  'SESSION_REVOKED',
  'ROOM_ENDED',
  'ROOM_CANCELLED',
  'FORBIDDEN',
  'ROOM_NOT_FOUND',
  'PERMANENT_NAME_TAKEN',
])

function isFatalJoinError(error: unknown): boolean {
  return error instanceof ApiError && FATAL_JOIN_CODES.has(error.code)
}

export function describeFirestoreError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : ''
  if (code.includes('permission-denied')) {
    return 'Firestore denied access. Check room membership and Security Rules.'
  }
  if (code.includes('unavailable')) {
    return 'Network problem: cannot reach Firestore. Check your connection and try again.'
  }
  if (code.includes('failed-precondition')) {
    return 'Firestore needs setup (an index or configuration). Check the browser console.'
  }
  if (code.includes('unauthenticated')) {
    return 'Your sign-in expired. Sign in again.'
  }
  if (code.includes('resource-exhausted')) {
    return 'Firebase quota or rate limit reached. Wait and try again.'
  }
  return error instanceof Error && error.message ? error.message : 'Unknown Firebase error.'
}

function liveTracks(stream: MediaStream | null, kind: 'audio' | 'video'): MediaStreamTrack[] {
  if (!stream) return []
  const tracks = kind === 'video' ? stream.getVideoTracks() : stream.getAudioTracks()
  return tracks.filter((track) => track.readyState !== 'ended')
}

/**
 * Coordinates joining and leaving a room, presence, chat, local media,
 * TURN configuration, and peer connections. Firestore access lives in
 * signaling.ts; browser media code lives in media.ts.
 */
export function useMeeting(
  roomId: string,
  user: MeetingUser,
  initialPassword = '',
): UseMeetingResult {
  const [phase, setPhase] = useState<MeetingPhase>('joining')
  const [error, setError] = useState<MeetingError | null>(null)
  const [room, setRoom] = useState<Room | null>(null)
  const [participants, setParticipants] = useState<Participant[]>([])
  const [waitingParticipants, setWaitingParticipants] = useState<Participant[]>([])
  const [role, setRole] = useState<'host' | 'viewer' | 'streamer' | null>(null)
  const [joinAttempt, setJoinAttempt] = useState(0)
  const passwordRef = useRef(initialPassword)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null)
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({})
  const [connectionStates, setConnectionStates] = useState<Record<string, RTCPeerConnectionState>>({})
  const [cameraOn, setCameraOn] = useState(false)
  const [micOn, setMicOn] = useState(false)
  const [screenSharing, setScreenSharing] = useState(false)
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([])
  const [selectedCameraId, setSelectedCameraId] = useState('')
  const [selectedMicrophoneId, setSelectedMicrophoneId] = useState('')
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [turnWarning, setTurnWarning] = useState<string | null>(null)
  const [realtimeError, setRealtimeError] = useState<string | null>(null)

  const peerManagerRef = useRef<PeerManager | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const screenStreamRef = useRef<MediaStream | null>(null)
  const screenSharingRef = useRef(false)
  const cameraIdRef = useRef('')
  const microphoneIdRef = useRef('')
  const runIdRef = useRef(0)
  const presenceRef = useRef(false)
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS)
  const userRef = useRef(user)

  useEffect(() => {
    userRef.current = user
  }, [user])

  const screenShareSupported =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function'

  const patchPresence = useCallback(
    (patch: PresencePatch) => {
      if (!presenceRef.current) return
      void updatePresence(getFirebaseDb(), roomId, userRef.current.uid, patch).catch((err: unknown) => {
        console.warn('[meeting] Could not update presence.', err)
      })
    },
    [roomId],
  )

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await listDevices()
      setCameras(devices.cameras)
      setMicrophones(devices.microphones)
    } catch (err) {
      console.warn('[meeting] Could not list media devices.', err)
    }
  }, [])

  /** Requests camera and/or microphone and merges the tracks into the local stream. */
  const acquireLocalMedia = useCallback(
    async (options?: { video?: boolean; audio?: boolean }): Promise<MediaStream | null> => {
      const runId = runIdRef.current
      const wantVideo = options?.video ?? true
      const wantAudio = options?.audio ?? true
      if (!wantVideo && !wantAudio) return null
      const constraints: MediaStreamConstraints = {}
      if (wantVideo) {
        constraints.video = cameraIdRef.current ? { deviceId: { exact: cameraIdRef.current } } : true
      }
      if (wantAudio) {
        constraints.audio = microphoneIdRef.current ? { deviceId: { exact: microphoneIdRef.current } } : true
      }
      try {
        let fresh: MediaStream | null = null
        let partialError: string | null = null
        if (!cameraIdRef.current && !microphoneIdRef.current) {
          // Use the stream that the tap on the previous screen already started.
          fresh = await takePrimedLocalMedia()
        }
        if (!fresh) {
          try {
            fresh = await getUserMediaStream(constraints)
          } catch (err) {
            // Some phones cannot open camera and microphone together.
            // Try each device alone and keep what works.
            if (wantVideo && wantAudio) {
              try {
                fresh = await getUserMediaStream({ video: constraints.video })
              } catch {
                fresh = null
              }
              if (!fresh) {
                try {
                  fresh = await getUserMediaStream({ audio: constraints.audio })
                } catch {
                  fresh = null
                }
              }
              if (fresh) partialError = describeMediaError(err).message
            }
            if (!fresh) throw err
          }
        }
        if (!fresh) return null
        if (runIdRef.current !== runId) {
          stopStream(fresh)
          return null
        }
        const previous = localStreamRef.current
        let combined: MediaStream
        if (previous) {
          for (const kind of ['video', 'audio'] as const) {
            const freshTrack = kind === 'video' ? fresh.getVideoTracks()[0] : fresh.getAudioTracks()[0]
            if (!freshTrack) continue
            const oldTracks = kind === 'video' ? previous.getVideoTracks() : previous.getAudioTracks()
            for (const old of oldTracks) {
              previous.removeTrack(old)
              old.stop()
            }
            previous.addTrack(freshTrack)
          }
          for (const track of fresh.getTracks()) {
            if (!previous.getTracks().includes(track)) track.stop()
          }
          combined = previous
        } else {
          combined = fresh
        }
        localStreamRef.current = combined
        peerManagerRef.current?.setLocalStream(combined)
        if (!screenSharingRef.current) setLocalVideoStream(combined)
        const nextCameraOn = liveTracks(combined, 'video').some((track) => track.enabled)
        const nextMicOn = liveTracks(combined, 'audio').some((track) => track.enabled)
        setCameraOn(nextCameraOn)
        setMicOn(nextMicOn)
        setMediaError(partialError)
        patchPresence({ cameraOn: nextCameraOn, micOn: nextMicOn })
        void refreshDevices()
        return combined
      } catch (err) {
        if (runIdRef.current !== runId) return null
        const mediaErr = describeMediaError(err)
        setMediaError(mediaErr.message)
        setCameraOn(liveTracks(localStreamRef.current, 'video').some((track) => track.enabled))
        setMicOn(liveTracks(localStreamRef.current, 'audio').some((track) => track.enabled))
        return null
      }
    },
    [patchPresence, refreshDevices],
  )

  const toggleCamera = useCallback(async () => {
    const track = liveTracks(localStreamRef.current, 'video')[0]
    if (track) {
      track.enabled = !track.enabled
      setCameraOn(track.enabled)
      patchPresence({ cameraOn: track.enabled })
      return
    }
    const hasAudio = liveTracks(localStreamRef.current, 'audio').length > 0
    await acquireLocalMedia({ video: true, audio: !hasAudio })
  }, [acquireLocalMedia, patchPresence])

  const toggleMic = useCallback(async () => {
    const track = liveTracks(localStreamRef.current, 'audio')[0]
    if (track) {
      track.enabled = !track.enabled
      setMicOn(track.enabled)
      patchPresence({ micOn: track.enabled })
      return
    }
    const hasVideo = liveTracks(localStreamRef.current, 'video').length > 0
    await acquireLocalMedia({ video: !hasVideo, audio: true })
  }, [acquireLocalMedia, patchPresence])

  const retryMedia = useCallback(async () => {
    await acquireLocalMedia({ video: true, audio: true })
  }, [acquireLocalMedia])

  const selectCamera = useCallback(
    async (deviceId: string) => {
      const runId = runIdRef.current
      try {
        // An empty device ID means the browser default device.
        const constraints: MediaStreamConstraints = {
          video: deviceId ? { deviceId: { exact: deviceId } } : true,
        }
        const fresh = await getUserMediaStream(constraints)
        if (runIdRef.current !== runId) {
          stopStream(fresh)
          return
        }
        const track = fresh.getVideoTracks()[0]
        if (!track) {
          stopStream(fresh)
          setMediaError('The selected camera returned no video track.')
          return
        }
        for (const extra of fresh.getTracks()) {
          if (extra !== track) extra.stop()
        }
        cameraIdRef.current = deviceId
        setSelectedCameraId(deviceId)
        const local = localStreamRef.current
        if (local) {
          for (const old of local.getVideoTracks()) {
            local.removeTrack(old)
            old.stop()
          }
          local.addTrack(track)
          if (!screenSharingRef.current) {
            await peerManagerRef.current?.replaceTrack('video', track)
          }
        } else {
          localStreamRef.current = fresh
          peerManagerRef.current?.setLocalStream(fresh)
        }
        const active = localStreamRef.current
        if (!screenSharingRef.current) {
          setLocalVideoStream(active)
          setCameraOn(track.enabled)
          patchPresence({ cameraOn: track.enabled })
        }
        setMediaError(null)
        void refreshDevices()
      } catch (err) {
        if (runIdRef.current !== runId) return
        // Keep the previous camera selection when the switch fails.
        setMediaError(describeMediaError(err).message)
      }
    },
    [patchPresence, refreshDevices],
  )

  const selectMicrophone = useCallback(
    async (deviceId: string) => {
      const runId = runIdRef.current
      try {
        // An empty device ID means the browser default device.
        const constraints: MediaStreamConstraints = {
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        }
        const fresh = await getUserMediaStream(constraints)
        if (runIdRef.current !== runId) {
          stopStream(fresh)
          return
        }
        const track = fresh.getAudioTracks()[0]
        if (!track) {
          stopStream(fresh)
          setMediaError('The selected microphone returned no audio track.')
          return
        }
        for (const extra of fresh.getTracks()) {
          if (extra !== track) extra.stop()
        }
        microphoneIdRef.current = deviceId
        setSelectedMicrophoneId(deviceId)
        const local = localStreamRef.current
        if (local) {
          for (const old of local.getAudioTracks()) {
            local.removeTrack(old)
            old.stop()
          }
          local.addTrack(track)
          await peerManagerRef.current?.replaceTrack('audio', track)
        } else {
          localStreamRef.current = fresh
          peerManagerRef.current?.setLocalStream(fresh)
        }
        setMicOn(track.enabled)
        patchPresence({ micOn: track.enabled })
        setMediaError(null)
        void refreshDevices()
      } catch (err) {
        if (runIdRef.current !== runId) return
        // Keep the previous microphone selection when the switch fails.
        setMediaError(describeMediaError(err).message)
      }
    },
    [patchPresence, refreshDevices],
  )

  const stopScreenShare = useCallback(async () => {
    const stream = screenStreamRef.current
    if (!stream) return
    screenStreamRef.current = null
    screenSharingRef.current = false
    for (const track of stream.getVideoTracks()) track.onended = null
    stopStream(stream)
    setScreenSharing(false)
    const cameraTrack = liveTracks(localStreamRef.current, 'video')[0] ?? null
    try {
      await peerManagerRef.current?.replaceTrack('video', cameraTrack)
    } catch (err) {
      console.warn('[meeting] Could not restore the camera after screen sharing.', err)
    }
    setLocalVideoStream(localStreamRef.current)
    patchPresence({ screenSharing: false })
  }, [patchPresence])

  const startScreenShare = useCallback(async () => {
    if (screenStreamRef.current) return
    const runId = runIdRef.current
    try {
      const stream = await getDisplayMediaStream()
      if (runIdRef.current !== runId) {
        // The meeting was left while the screen picker was open.
        stopStream(stream)
        return
      }
      const track = stream.getVideoTracks()[0]
      if (!track) {
        stopStream(stream)
        setMediaError('Screen sharing returned no video track.')
        return
      }
      for (const extra of stream.getTracks()) {
        if (extra !== track) extra.stop()
      }
      screenStreamRef.current = stream
      screenSharingRef.current = true
      track.onended = () => {
        void stopScreenShare()
      }
      await peerManagerRef.current?.replaceTrack('video', track)
      setLocalVideoStream(stream)
      setScreenSharing(true)
      setMediaError(null)
      patchPresence({ screenSharing: true })
    } catch (err) {
      setMediaError(err instanceof MediaError ? err.message : describeScreenShareError(err))
    }
  }, [patchPresence, stopScreenShare])

  const sendChat = useCallback(
    async (text: string): Promise<string | null> => {
      const validation = validateChatText(text)
      if (validation) return validation
      try {
        await sendChatMessage(
          getFirebaseDb(),
          roomId,
          { uid: userRef.current.uid, displayName: userRef.current.displayName },
          text,
        )
        return null
      } catch (err) {
        return `Message not sent. ${describeFirestoreError(err)}`
      }
    },
    [roomId],
  )

  const dismissMediaError = useCallback(() => setMediaError(null), [])
  const dismissRealtimeError = useCallback(() => setRealtimeError(null), [])

  useEffect(() => {
    const db = getFirebaseDb()
    const auth = getFirebaseAuth()
    const uid = user.uid
    const displayName = user.displayName
    runIdRef.current += 1
    let cancelled = false
    const unsubs: Array<() => void> = []
    let refreshTimer: number | null = null
    let cleanedUp = false

    presenceRef.current = false

    const peerManager = new PeerManager({
      myUid: uid,
      sendSignal: (signal) => sendSignal(db, roomId, signal),
      onRemoteStream: (peerId, stream) => {
        if (!cancelled) setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }))
      },
      onRemoteStreamRemoved: (peerId) => {
        if (!cancelled) {
          setRemoteStreams((prev) => {
            const next = { ...prev }
            delete next[peerId]
            return next
          })
        }
      },
      onConnectionState: (peerId, state) => {
        console.info(`[meeting] peer ${peerId} connection state: ${state}`)
        if (!cancelled) setConnectionStates((prev) => ({ ...prev, [peerId]: state }))
      },
      onIceCandidateType: (peerId, type) => {
        console.info(`[meeting] ICE candidate for peer ${peerId}: ${type}`)
      },
      onError: (message) => {
        console.warn(`[meeting] ${message}`)
        if (!cancelled) setRealtimeError(message)
      },
    })
    peerManagerRef.current = peerManager
    peerManager.setIceServers(iceServersRef.current)
    if (localStreamRef.current) peerManager.setLocalStream(localStreamRef.current)

    const getToken = async (): Promise<string | null> => {
      const current = auth.currentUser
      return current ? current.getIdToken() : null
    }

    const applyIce = (result: TurnConfigResult) => {
      if (cancelled) return
      const changed = JSON.stringify(result.iceServers) !== JSON.stringify(iceServersRef.current)
      iceServersRef.current = result.iceServers
      peerManager.applyIceServers(result.iceServers, changed && result.source === 'worker')
      setTurnWarning(result.warning)
      console.info(`[meeting] ICE configuration source: ${result.source}`)
    }

    const refreshIce = async () => {
      if (cancelled) return
      const next = await fetchIceServers({ url: import.meta.env.VITE_TURN_CONFIG_URL, getToken })
      if (cancelled) return
      applyIce(next)
      scheduleRefresh(next.retryAfterMs)
    }

    const scheduleRefresh = (delayMs: number) => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        void refreshIce()
      }, delayMs)
    }

    const cleanup = async () => {
      if (cleanedUp) return
      cleanedUp = true
      cancelled = true
      runIdRef.current += 1
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer)
        refreshTimer = null
      }
      for (const unsub of unsubs.splice(0)) {
        try {
          unsub()
        } catch {
          // Listener already detached.
        }
      }
      if (peerManagerRef.current === peerManager) peerManagerRef.current = null
      peerManager.closeAll()
      stopStream(screenStreamRef.current)
      screenStreamRef.current = null
      screenSharingRef.current = false
      stopStream(localStreamRef.current)
      localStreamRef.current = null
      presenceRef.current = false
      try {
        // The API removes presence, membership, and pending signals. If this
        // call fails, the participant document stays so the disconnect sweep
        // can clean it up (deleting it here would leave a ghost memberIds slot).
        await leaveRoomApi(roomId)
      } catch (err) {
        console.warn('[meeting] Could not call the leave API.', err)
      }
      try {
        await clearSignals(db, roomId, uid)
      } catch {
        // Best effort.
      }
    }

    /** Stops the session at once and shows a final error (ended or removed). */
    const terminate = (title: string, detail: string) => {
      if (cancelled) return
      setError({ title, detail, canRetry: false })
      setPhase('error')
      void cleanup()
    }

    let rejoining = false
    /** Recovers automatically after the disconnect sweep removed membership. */
    const tryRejoin = async () => {
      if (cancelled || rejoining) return
      rejoining = true
      for (let attempt = 0; attempt < 3 && !cancelled; attempt += 1) {
        if (attempt > 0) {
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 1000 * 2 ** (attempt - 1))
          })
        }
        if (cancelled) break
        try {
          const result = await rejoinRoom({ roomId, displayName })
          if (cancelled) break
          if (result.status === 'joined') {
            rejoining = false
            // Rebuild peer connections so stale ones are not reused.
            peerManager.reconnectAll()
            heartbeatPresence(db, roomId, uid).catch(() => undefined)
            return
          }
        } catch (err) {
          if (cancelled) break
          if (
            err instanceof ApiError &&
            (err.code === 'ROOM_ENDED' ||
              err.code === 'ROOM_CANCELLED' ||
              err.code === 'SESSION_REVOKED' ||
              err.code === 'SESSION_EXPIRED' ||
              err.code === 'FORBIDDEN' ||
              err.code === 'ROOM_NOT_FOUND' ||
              err.code === 'ROOM_FULL')
          ) {
            rejoining = false
            const title = err.code === 'SESSION_REVOKED' ? 'Removed from room' : 'Meeting ended'
            terminate(title, describeApiError(err))
            return
          }
        }
      }
      rejoining = false
      if (!cancelled) {
        setRealtimeError(
          'You were disconnected from the meeting. Check your network, then leave and join again.',
        )
      }
    }

    const requestJoin = async (): Promise<JoinResponse | null> => {
      const password = passwordRef.current || undefined
      return joinRoomApi({ roomId, password, displayName })
    }

    const failJoin = (err: unknown) => {
      setError({
        title: 'Cannot join this room',
        detail: describeApiError(err),
        canRetry: !isFatalJoinError(err),
      })
      setPhase('error')
    }

    const waitForApproval = async (): Promise<JoinResponse | null> => {
      while (!cancelled) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 3000)
        })
        if (cancelled) return null
        try {
          const result = await rejoinRoom({ roomId, displayName })
          if (cancelled) return null
          if (result.status === 'joined') return result
        } catch (err) {
          if (cancelled) return null
          if (
            !(err instanceof ApiError) ||
            err.code === 'RATE_LIMITED' ||
            err.code === 'NETWORK_ERROR' ||
            err.code === 'SERVICE_UNAVAILABLE'
          ) {
            continue
          }
          failJoin(err)
          return null
        }
      }
      return null
    }

    const start = async () => {
      // Signals written before this join belong to an old session; allow a
      // small clock-skew margin for offers written right after the join.
      const signalsSinceMs = Date.now() - 10_000
      // 1. Join through the Worker API. The API registers membership and presence.
      let joined: JoinResponse | null
      try {
        joined = await requestJoin()
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && err.code === 'INVALID_ROOM_PASSWORD') {
          setPhase('password')
          return
        }
        failJoin(err)
        return
      }
      if (cancelled || !joined) return
      if (joined.status === 'waiting') {
        if (!cancelled) setPhase('waiting')
        joined = await waitForApproval()
        if (cancelled || !joined) return
      }
      if (!cancelled) setRole(joined.role)

      // 2. Room metadata. The member can read the room after the API join.
      unsubs.push(
        subscribeRoom(
          db,
          roomId,
          (nextRoom) => {
            if (cancelled) return
            setRoom(nextRoom)
            if (nextRoom && (nextRoom.status === 'ended' || nextRoom.status === 'cancelled')) {
              terminate('Meeting ended', 'The host ended this meeting.')
            }
          },
          (err) => {
            if (cancelled) return
            // Access is revoked when a meeting ends or the user is removed.
            terminate(
              'Meeting ended',
              `You no longer have access to this meeting. The host may have ended it or removed you. ${describeFirestoreError(err)}`,
            )
          },
        ),
      )
      unsubs.push(
        subscribeParticipant(
          db,
          roomId,
          uid,
          (me) => {
            if (cancelled || !me) return
            if (me.status === 'removed') {
              terminate('Removed from room', 'The host removed you from this meeting.')
            } else if (me.status === 'disconnected') {
              void tryRejoin()
            }
          },
          () => undefined,
        ),
      )

      // 3. Room chat.
      unsubs.push(
        subscribeMessages(
          db,
          roomId,
          (nextMessages) => {
            if (!cancelled) setMessages(nextMessages)
          },
          (err) => {
            if (!cancelled) setRealtimeError(`Could not load chat. ${describeFirestoreError(err)}`)
          },
        ),
      )

      // 3b. Participants and peer connections start before media/TURN setup, so
      //     activePeers is filled before signaling messages arrive.
      unsubs.push(
        subscribeParticipants(
          db,
          roomId,
          (nextParticipants) => {
            if (cancelled) return
            const active = nextParticipants.filter((participant) => participant.status === 'active')
            setParticipants(active)
            setWaitingParticipants(nextParticipants.filter((participant) => participant.status === 'waiting'))
            peerManager.syncPeers(
              active.filter((participant) => participant.uid !== uid).map((participant) => participant.uid),
            )
          },
          (err) => {
            if (cancelled) return
            const code = String((err as { code?: unknown }).code ?? '')
            if (code.includes('permission-denied')) {
              terminate('Meeting ended', 'You no longer have access to this meeting.')
              return
            }
            setRealtimeError(`Could not load participants. ${describeFirestoreError(err)}`)
          },
        ),
      )

      // 3c. Heartbeat starts right after join, so long TURN or permission
      //     prompts cannot let the disconnect sweep remove this participant.
      presenceRef.current = true
      const heartbeat = () => {
        if (cancelled || !presenceRef.current) return
        void heartbeatPresence(db, roomId, uid).catch(() => undefined)
      }
      heartbeat()
      const heartbeatTimer = window.setInterval(heartbeat, 10_000)
      unsubs.push(() => window.clearInterval(heartbeatTimer))
      const onVisibility = () => {
        if (document.visibilityState === 'visible') heartbeat()
      }
      document.addEventListener('visibilitychange', onVisibility)
      unsubs.push(() => document.removeEventListener('visibilitychange', onVisibility))

      // 4. TURN configuration from the Cloudflare Worker (STUN fallback on error).
      const ice = await fetchIceServers({ url: import.meta.env.VITE_TURN_CONFIG_URL, getToken })
      if (cancelled) return
      applyIce(ice)
      scheduleRefresh(ice.retryAfterMs)

      // 5. Signaling listener. Wait for the first snapshot so no fresh offer is
      //    discarded as stale. Presence is published only after this point.
      await new Promise<void>((resolve) => {
        let settled = false
        const timer = window.setTimeout(() => {
          if (!settled) {
            settled = true
            resolve()
          }
        }, 5000)
        const ready = () => {
          if (settled) return
          settled = true
          window.clearTimeout(timer)
          resolve()
        }
        const unsub = subscribeSignals(
          db,
          roomId,
          uid,
          (signal) => {
            void peerManager.handleSignal(signal)
          },
          (err) => {
            if (!cancelled) setRealtimeError(`Signaling failed. ${describeFirestoreError(err)}`)
            ready()
          },
          ready,
          signalsSinceMs,
        )
        unsubs.push(unsub)
      })
      if (cancelled) return

      // 6. Local camera and microphone. Failure is shown but does not block joining.
      const stream = await acquireLocalMedia({ video: true, audio: true })
      if (cancelled) {
        stopStream(stream)
        return
      }

      // 7. Publish media presence. The API already created the participant document.
      try {
        await updatePresence(db, roomId, uid, {
          cameraOn: liveTracks(stream, 'video').some((track) => track.enabled),
          micOn: liveTracks(stream, 'audio').some((track) => track.enabled),
          screenSharing: false,
        })
      } catch (err) {
        if (!cancelled) setRealtimeError(`Could not publish your presence. ${describeFirestoreError(err)}`)
      }
      if (cancelled) return

      // 8. Device list and hot-plug updates.
      void refreshDevices()
      const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
      if (mediaDevices && typeof mediaDevices.addEventListener === 'function') {
        const onDeviceChange = () => {
          void refreshDevices()
        }
        mediaDevices.addEventListener('devicechange', onDeviceChange)
        unsubs.push(() => mediaDevices.removeEventListener('devicechange', onDeviceChange))
      }

      // Best-effort local cleanup when the page is closed or refreshed.
      const onPageHide = () => {
        peerManager.closeAll()
        stopStream(localStreamRef.current)
        stopStream(screenStreamRef.current)
      }
      window.addEventListener('pagehide', onPageHide)
      unsubs.push(() => window.removeEventListener('pagehide', onPageHide))

      if (!cancelled) setPhase('joined')
    }

    void start()

    return () => {
      void cleanup()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, user.uid, user.displayName, joinAttempt])

  const submitPassword = useCallback((password: string) => {
    passwordRef.current = password
    setError(null)
    setPhase('joining')
    setJoinAttempt((value) => value + 1)
  }, [])

  const retryJoin = useCallback(() => {
    setError(null)
    setPhase('joining')
    setJoinAttempt((value) => value + 1)
  }, [])

  return {
    phase,
    error,
    room,
    participants,
    waitingParticipants,
    role,
    messages,
    localVideoStream,
    remoteStreams,
    connectionStates,
    cameraOn,
    micOn,
    screenSharing,
    cameras,
    microphones,
    selectedCameraId,
    selectedMicrophoneId,
    screenShareSupported,
    mediaError,
    turnWarning,
    realtimeError,
    toggleCamera,
    toggleMic,
    selectCamera,
    selectMicrophone,
    retryMedia,
    startScreenShare,
    stopScreenShare,
    sendChat,
    submitPassword,
    retryJoin,
    dismissMediaError,
    dismissRealtimeError,
  }
}

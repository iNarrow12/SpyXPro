'use client'

/* All meeting-room state and behaviour, separated from the visuals.
   `MeetingScreen` (src/views/meeting/meeting-screen.tsx) consumes this hook
   and renders the room. This hook is wired to the real backend: Firebase
   Auth, the Worker API, Firestore signaling and WebRTC (useMeeting). */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getFirebaseAuth } from '@/lib/firebase'
import { useRouter } from '@/lib/router'
import { getDisplayName } from '@/features/auth/auth'
import { useMeeting } from '@/features/meeting/useMeeting'
import {
  approveParticipant,
  describeApiError,
  endRoom,
  rejectParticipant,
  removeParticipant as removeParticipantApi,
  updateRoomSettings,
} from '@/features/meeting/api'
import {
  captureVideoFrame,
  copyImageToClipboard,
  deleteSnapshot,
  describeSnapshotError,
  listSnapshots,
  saveSnapshot,
  shareSnapshot,
  snapshotFilename,
  type CapturedFrame,
  type SnapshotRecord,
} from '@/features/meeting/snapshots'
import { copyText } from '@/logic/clipboard'
import { useElementSize } from '@/logic/use-element-size'
import { computeGrid } from '@/logic/meeting-grid'
import { useCopiedFlag } from '@/logic/use-copied-flag'
import { inviteUrl } from '@/logic/invite-links'
import { loadPrefs } from '@/logic/preferences'
import { getProtoUser } from '@/logic/session-user'
import { takeJoinHandoff } from '@/logic/handoff'
import { colorFor, nowTime, uid as makeId } from '@/logic/ui-helpers'
import {
  PASSWORD_MAX,
  TIMEOUT_MAX,
  TIMEOUT_MIN,
  type Msg,
  type P,
  type PanelTab,
  type RoomSettings,
  type Snap,
} from '@/logic/types'

function clockTime(value: unknown): string {
  const stamp = value as { toDate?: () => Date } | null | undefined
  const date = stamp?.toDate ? stamp.toDate() : null
  if (!date) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function useMeetingRoom() {
  const router = useRouter()
  const [query] = useState(() => new URLSearchParams(window.location.search))
  const [handoff] = useState(() => takeJoinHandoff())
  const roomId = query.get('room') ?? ''

  const auth = getFirebaseAuth()
  const authUser = auth.currentUser
  const uid = authUser?.uid ?? ''
  const name = authUser ? getDisplayName(authUser) : (getProtoUser() ?? 'Guest')

  const meeting = useMeeting(roomId, { uid, displayName: name }, handoff.password ?? '')
  const ready = meeting.phase === 'joined'

  const [clock, setClock] = useState('')
  const mirror = useMemo(() => loadPrefs().mirror, [])
  const [mode, setMode] = useState<'grid' | 'spotlight'>('grid')
  const [spotlightId, setSpotlightId] = useState<string | null>(null)
  const [flashId, setFlashId] = useState<string | null>(null)
  const [snapshots, setSnapshots] = useState<Snap[]>([])
  const [lightbox, setLightbox] = useState<Snap | null>(null)
  const [toasts, setToasts] = useState<{ id: string; text: string }[]>([])
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<PanelTab>('chat')
  const [unread, setUnread] = useState(0)
  const [inviteCopied, flashInviteCopied] = useCopiedFlag()

  /* meeting theme — whole room flips light/dark, default dark */
  const [meetTheme, setMeetTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = window.localStorage.getItem('meetTheme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      /* storage blocked */
    }
    return 'dark'
  })
  const toggleMeetTheme = useCallback(() => {
    setMeetTheme((t) => {
      const next = t === 'dark' ? 'light' : 'dark'
      try {
        window.localStorage.setItem('meetTheme', next)
      } catch {
        /* storage blocked */
      }
      return next
    })
  }, [])

  const room = meeting.room
  /* Draft settings come from the real room; edits live in a local draft
     until saved, then fall back to the room data again. */
  const roomSettings = useMemo<RoomSettings>(
    () =>
      room
        ? {
            timeout: String(room.disconnectTimeoutSeconds),
            hasPassword: room.requiresPassword,
            discoverable: room.discoverable,
            locked: room.locked,
            approval: room.requiresApproval,
            password: undefined,
          }
        : {
            timeout: query.get('to') || '60',
            hasPassword: query.get('password') === '1',
            discoverable: query.get('disc') !== '0',
            locked: false,
            approval: false,
          },
    [room, query],
  )
  const [settingsDraft, setSettingsDraft] = useState<RoomSettings | null>(null)
  const settings = settingsDraft ?? roomSettings
  const setSettings = setSettingsDraft

  /* ---------- toast + timer helpers ---------- */
  const toastTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const toast = useCallback((text: string) => {
    const id = makeId()
    setToasts((ts) => [...ts, { id, text }].slice(-3))
    const timer = setTimeout(() => {
      toastTimers.current.delete(timer)
      setToasts((ts) => ts.filter((t) => t.id !== id))
    }, 3400)
    toastTimers.current.add(timer)
  }, [])
  useEffect(() => {
    const timers = toastTimers.current
    return () => timers.forEach((t) => clearTimeout(t))
  }, [])

  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current)
    },
    [],
  )

  /* ---------- guards ---------- */
  useEffect(() => {
    if (!roomId) router.replace('/home')
  }, [roomId, router])

  useEffect(() => {
    if (!ready) return
    return () => {
      /* useMeeting cleans up tracks, peers, presence and listeners on unmount */
    }
  }, [ready])

  const title = room?.title ?? handoff.title ?? query.get('title') ?? 'Meeting'
  useEffect(() => {
    if (!ready) return
    document.title = `${title} — SpyXPro`
  }, [ready, title])

  /* ---------- meeting clock (the time is shown next to the code) ---------- */
  useEffect(() => {
    if (!ready) return
    const tick = () => setClock(nowTime())
    tick()
    const id = setInterval(tick, 15000)
    return () => clearInterval(id)
  }, [ready])

  /* ---------- surface real backend errors as toasts ---------- */
  const shownErrorRef = useRef<string | null>(null)
  useEffect(() => {
    const message = meeting.mediaError || meeting.realtimeError || meeting.turnWarning
    if (!message) {
      shownErrorRef.current = null
      return
    }
    if (message !== shownErrorRef.current) {
      shownErrorRef.current = message
      toast(message)
    }
  }, [meeting.mediaError, meeting.realtimeError, meeting.turnWarning, toast])

  /* ---------- derived participants ---------- */
  const display: P[] = useMemo(() => {
    const self: P = {
      id: uid || 'self',
      name,
      self: true,
      video: meeting.cameraOn,
      mic: meeting.micOn,
      color: colorFor(name),
      screen: meeting.screenSharing,
      stream: null,
    }
    const remotes: P[] = meeting.participants
      .filter((participant) => participant.uid !== uid)
      .map((participant) => ({
        id: participant.uid,
        name: participant.displayName,
        video: participant.cameraOn,
        mic: participant.micOn,
        color: colorFor(participant.displayName),
        screen: participant.screenSharing,
        stream: meeting.remoteStreams[participant.uid] ?? null,
      }))
    return [self, ...remotes]
  }, [
    uid,
    name,
    meeting.cameraOn,
    meeting.micOn,
    meeting.screenSharing,
    meeting.participants,
    meeting.remoteStreams,
  ])

  const waiting: P[] = useMemo(
    () =>
      meeting.waitingParticipants.map((participant) => ({
        id: participant.uid,
        name: participant.displayName,
        video: false,
        mic: false,
        color: colorFor(participant.displayName),
      })),
    [meeting.waitingParticipants],
  )

  const main = display.find((p) => p.id === (spotlightId ?? null)) ?? display[0]

  /* In spotlight mode the control-bar snapshot captures whoever is featured. */
  const snapTarget =
    mode === 'spotlight' ? main : (display.find((p) => p.self) ?? display[0])

  const [gridRef, gridSize] = useElementSize<HTMLDivElement>([mode, ready])
  const grid = useMemo(
    () => computeGrid(display.length, gridSize.w, gridSize.h),
    [display.length, gridSize.w, gridSize.h],
  )

  /* ---------- chat ---------- */
  const messages: Msg[] = useMemo(
    () =>
      meeting.messages.map((message) => ({
        id: message.id,
        name: message.displayName,
        text: message.text,
        time: clockTime(message.createdAt),
        self: message.uid === uid,
      })),
    [meeting.messages, uid],
  )

  const panelOpenRef = useRef(false)
  const tabRef = useRef<PanelTab>('chat')
  useEffect(() => {
    panelOpenRef.current = panelOpen
  }, [panelOpen])
  useEffect(() => {
    tabRef.current = panelTab
  }, [panelTab])

  const seenMessagesRef = useRef(-1)
  useEffect(() => {
    if (seenMessagesRef.current === -1) {
      seenMessagesRef.current = messages.length
      return
    }
    if (messages.length > seenMessagesRef.current) {
      const fresh = messages.slice(seenMessagesRef.current).filter((m) => !m.self)
      if (fresh.length && (!panelOpenRef.current || tabRef.current !== 'chat')) {
        setUnread((u) => u + fresh.length)
      }
    }
    seenMessagesRef.current = messages.length
  }, [messages])

  function sendChat(text: string) {
    void meeting.sendChat(text).then((error) => {
      if (error) toast(error)
    })
  }

  /* ---------- keyboard shortcuts (m / v / c / Esc) ---------- */
  const micRef = useRef(meeting.micOn)
  const camRef = useRef(meeting.cameraOn)
  const toggleMicRef = useRef(meeting.toggleMic)
  const toggleCamRef = useRef(meeting.toggleCamera)
  useEffect(() => {
    micRef.current = meeting.micOn
    camRef.current = meeting.cameraOn
    toggleMicRef.current = meeting.toggleMic
    toggleCamRef.current = meeting.toggleCamera
  }, [meeting.micOn, meeting.cameraOn, meeting.toggleMic, meeting.toggleCamera])

  const setMicOn = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    const prev = micRef.current
    const next = typeof value === 'function' ? value(prev) : value
    if (next !== prev) void toggleMicRef.current()
  }, [])
  const setCamOn = useCallback((value: boolean | ((prev: boolean) => boolean)) => {
    const prev = camRef.current
    const next = typeof value === 'function' ? value(prev) : value
    if (next !== prev) void toggleCamRef.current()
  }, [])

  useEffect(() => {
    if (!ready) return
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const key = e.key.toLowerCase()
      const target = e.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (key === 'escape') {
        if (!document.querySelector('.dialog-backdrop') && panelOpenRef.current) {
          setPanelOpen(false)
        }
        return
      }
      if (typing) return
      if (document.querySelector('.dialog-backdrop')) return
      if (key === 'm') {
        e.preventDefault()
        setMicOn((v) => !v)
      } else if (key === 'v') {
        e.preventDefault()
        setCamOn((v) => !v)
      } else if (key === 'c') {
        e.preventDefault()
        setPanelOpen((open) => {
          if (open && tabRef.current === 'chat') return false
          setPanelTab('chat')
          setUnread(0)
          return true
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ready, setMicOn, setCamOn])

  /* ---------- screen share ---------- */
  const screen = meeting.screenSharing
  const startScreenRef = useRef(meeting.startScreenShare)
  const stopScreenRef = useRef(meeting.stopScreenShare)
  useEffect(() => {
    startScreenRef.current = meeting.startScreenShare
    stopScreenRef.current = meeting.stopScreenShare
  }, [meeting.startScreenShare, meeting.stopScreenShare])

  function toggleScreen() {
    if (screen) {
      void stopScreenRef.current()
    } else {
      void startScreenRef.current()
    }
  }

  /* ---------- snapshots ---------- */
  const selfVideoRef = useRef<HTMLVideoElement | null>(null)
  const recordsRef = useRef<Map<string, SnapshotRecord>>(new Map())
  const urlsRef = useRef<string[]>([])

  const setSelfVideo = useCallback((el: HTMLVideoElement | null) => {
    selfVideoRef.current = el
  }, [])

  const toSnap = useCallback((record: SnapshotRecord): Snap => {
    const url = URL.createObjectURL(record.blob)
    urlsRef.current.push(url)
    recordsRef.current.set(record.id, record)
    return {
      id: record.id,
      name: record.participantName,
      src: url,
      time: new Date(record.createdAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
      kind: record.kind === 'screen' ? 'Screen' : 'Camera',
    }
  }, [])

  useEffect(() => {
    if (!roomId) return
    let cancelled = false
    listSnapshots(roomId)
      .then((records) => {
        if (cancelled) return
        setSnapshots(records.map(toSnap))
      })
      .catch(() => undefined)
    const urls = urlsRef.current
    return () => {
      cancelled = true
      for (const url of urls) URL.revokeObjectURL(url)
      urlsRef.current = []
    }
  }, [roomId, toSnap])

  async function frameFromStream(source: MediaStream): Promise<CapturedFrame | null> {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = source
    try {
      await new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          resolve()
        }
        video.onloadedmetadata = finish
        video.oncanplay = finish
        window.setTimeout(finish, 1500)
      })
      await video.play().catch(() => undefined)
      await new Promise((resolve) => window.setTimeout(resolve, 120))
      return await captureVideoFrame(video)
    } catch {
      return null
    } finally {
      video.srcObject = null
    }
  }

  async function capture(p: P) {
    if (!p) return
    setFlashId(p.id)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashId(null), 700)

    let frame: CapturedFrame | null = null
    try {
      if (p.self) {
        const video = selfVideoRef.current
        if (video && video.videoWidth > 0 && video.readyState >= 2) {
          frame = await captureVideoFrame(video)
        } else if (meeting.localVideoStream) {
          frame = await frameFromStream(meeting.localVideoStream)
        }
      } else if (p.stream) {
        frame = await frameFromStream(p.stream)
      }
    } catch (error) {
      toast(describeSnapshotError(error))
      return
    }
    if (!frame) {
      toast(`No video to capture for ${p.name}`)
      return
    }

    try {
      const record = await saveSnapshot({
        roomId,
        roomTitle: title,
        uid: p.id,
        participantName: p.name,
        kind: p.screen ? 'screen' : 'camera',
        width: frame.width,
        height: frame.height,
        blob: frame.blob,
      })
      const snap = toSnap(record)
      setSnapshots((s) => [snap, ...s].slice(0, 60))
      const copied = await copyImageToClipboard(frame.blob)
      toast(`Snapshot of ${p.name} saved${copied.ok ? ' and copied to clipboard' : ''}`)
    } catch (error) {
      toast(describeSnapshotError(error))
    }
  }

  function openPanel(tab: PanelTab) {
    setPanelTab(tab)
    setPanelOpen(true)
    if (tab === 'chat') setUnread(0)
  }

  const openSnap = useCallback((s: Snap) => setLightbox(s), [])
  const closeLightbox = useCallback(() => setLightbox(null), [])

  async function copySnap(s: Snap) {
    const record = recordsRef.current.get(s.id)
    if (!record) {
      toast('Snapshot copied to clipboard')
      return
    }
    const result = await copyImageToClipboard(record.blob)
    toast(result.ok ? 'Snapshot copied to clipboard' : result.message)
  }

  async function shareSnap(s: Snap) {
    const record = recordsRef.current.get(s.id)
    if (!record) return
    const result = await shareSnapshot(record)
    if (result === 'shared') toast('Snapshot shared')
    else if (result === 'cancelled') return
    else if (result === 'unsupported')
      toast('Sharing is not supported here — use Copy or Download')
    else toast('Could not share the snapshot. Try Copy instead.')
  }

  function downloadSnap(s: Snap) {
    const record = recordsRef.current.get(s.id)
    try {
      const a = document.createElement('a')
      a.href = s.src
      a.download = record
        ? snapshotFilename(record)
        : `snapshot-${s.name.toLowerCase().replace(/\s+/g, '-')}.png`
      document.body.appendChild(a)
      a.click()
      a.remove()
      toast('Snapshot downloaded')
    } catch {
      toast('Could not download the snapshot')
    }
  }

  async function deleteSnap(s: Snap) {
    try {
      await deleteSnapshot(s.id)
      recordsRef.current.delete(s.id)
      URL.revokeObjectURL(s.src)
      setSnapshots((ss) => ss.filter((x) => x.id !== s.id))
      if (lightbox?.id === s.id) setLightbox(null)
      toast('Snapshot deleted')
    } catch (error) {
      toast(describeSnapshotError(error))
    }
  }

  async function clearSnaps() {
    try {
      for (const snapshot of snapshots) {
        await deleteSnapshot(snapshot.id)
        recordsRef.current.delete(snapshot.id)
        URL.revokeObjectURL(snapshot.src)
      }
      setSnapshots([])
      setLightbox(null)
      toast('All snapshots cleared')
    } catch (error) {
      toast(describeSnapshotError(error))
    }
  }

  /* ---------- host actions ---------- */
  async function copyInvite() {
    const ok = await copyText(inviteUrl(roomId, title, room?.requiresPassword ?? settings.hasPassword))
    if (ok) {
      flashInviteCopied()
      toast('Invite link copied')
    } else {
      toast('Could not copy the link')
    }
  }

  async function approve(id: string) {
    try {
      await approveParticipant(roomId, id)
      toast('Participant approved')
    } catch (error) {
      toast(describeApiError(error))
    }
  }

  async function reject(id: string) {
    try {
      await rejectParticipant(roomId, id)
      toast('Participant rejected')
    } catch (error) {
      toast(describeApiError(error))
    }
  }

  async function removeParticipant(id: string) {
    const target = display.find((p) => p.id === id)
    try {
      await removeParticipantApi(roomId, id)
      if (target) toast(`${target.name} was removed from the meeting`)
    } catch (error) {
      toast(describeApiError(error))
    }
  }

  async function saveRoomSettings() {
    const timeoutText = settings.timeout.trim()
    const timeout = Number(timeoutText)
    if (
      !/^\d+$/.test(timeoutText) ||
      !Number.isInteger(timeout) ||
      timeout < TIMEOUT_MIN ||
      timeout > TIMEOUT_MAX
    ) {
      toast(`Disconnect timeout must be between ${TIMEOUT_MIN} and ${TIMEOUT_MAX} seconds.`)
      return
    }
    if (settings.password && settings.password.length > PASSWORD_MAX) {
      toast(`Password must be at most ${PASSWORD_MAX} characters.`)
      return
    }
    try {
      await updateRoomSettings({
        roomId,
        locked: settings.locked,
        discoverable: settings.discoverable,
        requiresApproval: settings.approval,
        disconnectTimeoutSeconds: Math.round(timeout),
        ...(settings.password ? { password: settings.password } : settings.password === null ? { password: null } : {}),
      })
      setSettingsDraft(null)
      toast('Room settings saved')
    } catch (error) {
      toast(describeApiError(error))
    }
  }

  async function endMeeting() {
    try {
      await endRoom(roomId)
    } catch (error) {
      toast(describeApiError(error))
      return
    }
    leave()
  }

  function leave() {
    router.push('/home')
  }

  function submitPassword(password: string) {
    meeting.submitPassword(password)
  }

  return {
    /* phase + identity + room */
    phase: meeting.phase,
    error: meeting.error,
    ready,
    roomId,
    title,
    name,
    isHost: !!room && room.createdBy === uid,
    /* stage */
    display,
    main,
    snapTarget,
    gridRef,
    grid,
    stream: meeting.localVideoStream,
    mirror,
    speakingId: null as string | null,
    flashId,
    mode,
    setMode,
    spotlightId,
    setSpotlightId,
    /* media */
    micOn: meeting.micOn,
    setMicOn,
    camOn: meeting.cameraOn,
    setCamOn,
    screen,
    toggleScreen,
    setSelfVideo,
    /* panel + chat */
    panelOpen,
    setPanelOpen,
    panelTab,
    setPanelTab,
    unread,
    setUnread,
    messages,
    snapshots,
    sendChat,
    openPanel,
    /* settings + host */
    settings,
    setSettings,
    waiting,
    approve,
    reject,
    removeParticipant,
    saveRoomSettings,
    endMeeting,
    /* devices */
    cameras: meeting.cameras,
    microphones: meeting.microphones,
    selectedCameraId: meeting.selectedCameraId,
    selectedMicrophoneId: meeting.selectedMicrophoneId,
    selectCamera: meeting.selectCamera,
    selectMicrophone: meeting.selectMicrophone,
    retryMedia: meeting.retryMedia,
    /* chrome */
    clock,
    toasts,
    meetTheme,
    toggleMeetTheme,
    toast,
    /* actions */
    capture,
    leave,
    copyInvite,
    inviteCopied,
    openSnap,
    closeLightbox,
    copySnap,
    shareSnap,
    downloadSnap,
    deleteSnap,
    clearSnaps,
    lightbox,
    setLightbox,
    /* phase actions */
    submitPassword,
    retryJoin: meeting.retryJoin,
  }
}

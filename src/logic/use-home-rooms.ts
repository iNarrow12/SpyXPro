'use client'

/* Home-area state: permanent rooms, live rooms, joining, invite links and
   the theme preference. The visuals live in src/views/home/*. This hook
   talks to the real Worker API and Firebase instead of fake data. */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ApiError,
  createRoom,
  deletePermanentRoom,
  describeApiError,
  joinRoom,
  listActiveRooms,
  listPermanentRooms,
  reopenPermanentRoom,
  resolveRoom,
} from '@/features/meeting/api'
import { parseRoomIdInput } from '@/features/meeting/signaling'
import { copyText } from '@/logic/clipboard'
import { inviteUrl, parseJoinInput } from '@/logic/invite-links'
import { addHistoryEntry, loadHistory, makeHistoryEntry } from '@/logic/history'
import { applyTheme, loadPrefs, savePrefs, type Theme } from '@/logic/preferences'
import { getProtoUser } from '@/logic/session-user'
import type { ActiveRoom, CreatePayload, HistoryEntry, PermRoom } from '@/logic/types'

export function useHomeRooms(toast: (msg: string) => void) {
  const [permRooms, setPermRooms] = useState<PermRoom[]>([])
  const [activeRooms, setActiveRooms] = useState<ActiveRoom[]>([])
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory())
  const [theme, setThemeState] = useState<Theme>(() => loadPrefs().theme)
  const [updated, setUpdated] = useState('')
  const [spinning, setSpinning] = useState(false)

  const refreshLists = useCallback(async (silent = false) => {
    if (!silent) setSpinning(true)
    try {
      const [active, permanent] = await Promise.all([listActiveRooms(), listPermanentRooms()])
      setActiveRooms(
        active.rooms.map((room) => ({
          id: room.roomId,
          title: room.displayName || 'Meeting',
          host: room.host ?? 'Host',
          count: room.participantCount ?? 1,
        })),
      )
      setPermRooms(
        permanent.permanentRooms.map((room) => ({
          name: room.permanentName,
          status: room.status === 'active' ? 'active' : 'ended',
          password: room.requiresPassword,
        })),
      )
      setUpdated(
        new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      )
    } catch (err) {
      if (!silent) toast(describeApiError(err))
    } finally {
      setSpinning(false)
    }
  }, [toast])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshLists()
    }, 0)
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshLists(true)
    }, 30_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshLists(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [refreshLists])

  const push = useCallback((to: string) => {
    if (window.location.pathname + window.location.search === to) return
    window.history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, [])

  const markRoomActive = useCallback((roomName: string) => {
    setPermRooms((rooms) => {
      const idx = rooms.findIndex((r) => r.name.toLowerCase() === roomName.toLowerCase())
      if (idx === -1 || rooms[idx].status === 'active') return rooms
      const copy = [...rooms]
      copy[idx] = { ...copy[idx], status: 'active' }
      return copy
    })
  }, [])

  const remember = useCallback((roomId: string, title: string) => {
    const entry = makeHistoryEntry(roomId, title, getProtoUser() ?? undefined)
    setHistory(addHistoryEntry(entry))
  }, [])

  const refreshAfterJoin = useCallback(() => {
    window.setTimeout(() => void refreshLists(true), 1500)
  }, [refreshLists])

  function manualRefresh() {
    if (spinning) return
    void refreshLists(false)
  }

  function openJoin(
    room: string,
    title: string,
    password = false,
    create = false,
    extra?: { to?: string; disc?: boolean },
  ) {
    const params = new URLSearchParams({
      room,
      title,
      password: password ? '1' : '0',
    })
    if (create) params.set('create', '1')
    if (extra?.to) params.set('to', extra.to)
    if (extra?.disc === false) params.set('disc', '0')
    markRoomActive(room)
    remember(room, title)
    refreshAfterJoin()
    push(`/join?${params.toString()}`)
  }

  /** Opens an owned permanent room: resumes it, or reopens it when it ended. */
  async function openOwnedPermanentRoom(name: string, password = false) {
    const displayName = getProtoUser() ?? undefined
    try {
      let roomId = ''
      let title = name
      try {
        const joined = await joinRoom({ permanentName: name, displayName })
        roomId = joined.roomId
        title = joined.room.displayName || name
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.code === 'ROOM_ENDED' || err.code === 'ROOM_CANCELLED' || err.code === 'ROOM_NOT_STARTED')
        ) {
          const reopened = await reopenPermanentRoom(name, undefined, displayName)
          roomId = reopened.roomId
          title = reopened.room.displayName || name
        } else {
          throw err
        }
      }
      openJoin(roomId, title, password, true)
    } catch (err) {
      toast(describeApiError(err))
    }
  }

  /** Joins a room by room ID, invite link, or permanent name. */
  function joinByValue(raw: string): string | null {
    const value = raw.trim()
    if (!value) return 'Enter a room ID or paste an invite link.'
    const target = parseJoinInput(value, permRooms)
    if (!target) return 'That link does not include a room ID.'

    if (target.perm) {
      void openOwnedPermanentRoom(target.room, target.password)
      return null
    }

    // A bare room ID (or /room/<id> link) can open straight away.
    const directId = parseRoomIdInput(target.room)
    if (directId) {
      openJoin(directId, target.title, target.password, target.create, {
        to: target.to,
        disc: target.disc,
      })
      return null
    }

    // Otherwise treat the value as a permanent room name and resolve it.
    void (async () => {
      try {
        const resolved = await resolveRoom({ name: target.room })
        openJoin(
          resolved.roomId,
          resolved.room.displayName || target.title,
          resolved.room.requiresPassword,
          false,
        )
      } catch (err) {
        toast(describeApiError(err))
      }
    })()
    return null
  }

  async function copyInviteLink(room: string, title: string, password = false) {
    const ok = await copyText(inviteUrl(room, title, password))
    toast(ok ? 'Invite link copied' : 'Could not copy the link')
  }

  /** "New meeting" form submit — creates the room through the API, then joins. */
  async function createMeeting(p: CreatePayload) {
    const displayName = getProtoUser() ?? undefined
    const timeout = Number(p.timeout)
    try {
      const created = await createRoom({
        title: p.title.trim(),
        type: p.roomType,
        ...(p.roomType === 'permanent' ? { permanentName: p.permName.trim() } : {}),
        ...(p.passwordValue ? { password: p.passwordValue } : {}),
        displayName,
        discoverable: p.discoverable,
        requiresApproval: false,
        disconnectTimeoutSeconds: Number.isFinite(timeout) ? Math.round(timeout) : 60,
      })
      const createdTitle =
        created.room.displayName || p.title.trim() || (p.roomType === 'permanent' ? p.permName.trim() : 'Meeting')
      await refreshLists(true)
      openJoin(created.roomId, createdTitle, false, true, {
        to: p.timeout,
        disc: p.discoverable,
      })
      if (p.roomType === 'permanent') toast(`Permanent room “${p.permName.trim()}” is ready`)
    } catch (err) {
      toast(describeApiError(err))
    }
  }

  /** Starts an instant temporary meeting. */
  async function startInstant() {
    const displayName = getProtoUser() ?? undefined
    try {
      const created = await createRoom({
        title: '',
        type: 'temporary',
        displayName,
        discoverable: true,
        requiresApproval: false,
        disconnectTimeoutSeconds: 60,
      })
      openJoin(created.roomId, created.room.displayName || 'Instant meeting', false, true)
    } catch (err) {
      toast(describeApiError(err))
    }
  }

  async function deletePermRoom(name: string) {
    try {
      await deletePermanentRoom(name)
      setPermRooms((rooms) => rooms.filter((r) => r.name !== name))
      toast(`Deleted “${name}”`)
      void refreshLists(true)
    } catch (err) {
      toast(describeApiError(err))
    }
  }

  const changeTheme = useCallback((next: Theme) => {
    setThemeState(next)
    applyTheme(next)
    const p = loadPrefs()
    p.theme = next
    savePrefs(p)
  }, [])

  const spinRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (spinRef.current) clearTimeout(spinRef.current)
    },
    [],
  )

  return {
    permRooms,
    activeRooms,
    history,
    markRoomActive,
    spinning,
    updated,
    manualRefresh,
    openJoin,
    openOwnedPermanentRoom,
    joinByValue,
    copyInviteLink,
    createMeeting,
    startInstant,
    deletePermRoom,
    theme,
    changeTheme,
  }
}

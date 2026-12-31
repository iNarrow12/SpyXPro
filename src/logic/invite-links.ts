import type { PermRoom } from './types'

export type JoinTarget = {
  room: string
  title: string
  password: boolean
  create: boolean
  to?: string
  disc?: boolean
  perm?: boolean
}

/** Builds a shareable invite link for a room (opens the pre-join screen). */
export function inviteUrl(room: string, title: string, password = false): string {
  const params = new URLSearchParams({
    room,
    title,
    password: password ? '1' : '0',
  })
  return `${window.location.origin}/join?${params.toString()}`
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    /* try relative / host-only forms below */
  }
  try {
    if (/^(\/|www\.)/i.test(value)) {
      return new URL(value.startsWith('www.') ? `https://${value}` : value, window.location.origin)
    }
  } catch {
    /* not a URL */
  }
  return null
}

/**
 * Accepts a bare room ID, permanent name, invite path (/join?..., /room/<id>,
 * /meeting?...), or a pasted link. Returns the join target, or null when the
 * input is empty or looks like a link without a room in it.
 */
export function parseJoinInput(raw: string, knownRooms: PermRoom[]): JoinTarget | null {
  const value = raw.trim()
  if (!value) return null

  const url = parseUrl(value)
  if (url) {
    const qRoom = url.searchParams.get('room')?.trim() ?? ''
    const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p))
    const roomIdx = parts.findIndex((p) => p === 'room' || p === 'join' || p === 'meeting')
    const pathRoom = roomIdx >= 0 ? parts[roomIdx + 1] ?? '' : ''
    const roomRaw = qRoom || pathRoom
    if (!roomRaw) return null

    const known = knownRooms.find((p) => p.name.toLowerCase() === roomRaw.toLowerCase())
    const title = url.searchParams.get('title')?.trim() || (known ? known.name : 'Meeting')
    const toRaw = url.searchParams.get('to')
    const toNum = toRaw ? Number(toRaw) : NaN
    const to = Number.isInteger(toNum) && toNum >= 10 && toNum <= 3600 ? String(toNum) : undefined
    const discParam = url.searchParams.get('disc')

    return {
      room: known ? known.name : roomRaw,
      title,
      password: known ? known.password : url.searchParams.get('password') === '1',
      create: url.searchParams.get('create') === '1',
      to,
      disc: discParam === null ? undefined : discParam !== '0',
      perm: known ? true : url.searchParams.get('perm') === '1',
    }
  }

  const known = knownRooms.find((p) => p.name.toLowerCase() === value.toLowerCase())
  if (known) {
    return { room: known.name, title: known.name, password: known.password, create: false, perm: true }
  }
  return { room: value, title: 'Meeting', password: false, create: false }
}

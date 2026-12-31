import { useState } from 'react'

/* Small shared UI helpers (avatars, ids, time, query string). No fake rooms
   or fake people live here anymore: all data comes from the real backend. */

/** Warm editorial avatar palette — no violet, no indigo. */
export const AVATAR_COLORS = [
  '#a63d2f',
  '#c2410c',
  '#a16207',
  '#3d6b35',
  '#1a6b44',
  '#0e7490',
  '#bf4e7a',
  '#7a5c3e',
]

export function colorFor(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 997
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((p) => (p[0] ?? '').toUpperCase()).join('') || '?'
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export function nowTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Read window.location.search once on the client. */
export function useQuery(): URLSearchParams | null {
  const [q] = useState<URLSearchParams | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search),
  )
  return q
}

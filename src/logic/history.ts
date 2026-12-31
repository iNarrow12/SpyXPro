import type { HistoryEntry } from './types'

/** Local list of recently joined/created meetings (stored in this browser only). */

const HISTORY_KEY = 'spyxpro-history'
const MAX_HISTORY = 20

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const entries: HistoryEntry[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.id !== 'string' || typeof row.title !== 'string') continue
      entries.push({
        id: row.id,
        title: row.title,
        day: typeof row.day === 'string' ? row.day : '',
        time: typeof row.time === 'string' ? row.time : '',
        host: typeof row.host === 'string' ? row.host : undefined,
      })
    }
    return entries
  } catch {
    return []
  }
}

export function saveHistory(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)))
  } catch {
    /* storage blocked — keep in memory only */
  }
}

export function makeHistoryEntry(id: string, title: string, host?: string): HistoryEntry {
  const now = new Date()
  return {
    id,
    title: title || 'Meeting',
    day: now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    host,
  }
}

export function addHistoryEntry(entry: HistoryEntry): HistoryEntry[] {
  const existing = loadHistory().filter((item) => item.id !== entry.id)
  const next = [entry, ...existing].slice(0, MAX_HISTORY)
  saveHistory(next)
  return next
}

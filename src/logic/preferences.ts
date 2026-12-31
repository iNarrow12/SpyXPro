export type Quality = 'auto' | 'high' | 'saver'
export type Theme = 'light' | 'dark'

export type Prefs = {
  camDefault: boolean
  micDefault: boolean
  mirror: boolean
  quality: Quality
  theme: Theme
}

export const DEFAULT_PREFS: Prefs = {
  camDefault: true,
  micDefault: true,
  mirror: true,
  quality: 'auto',
  theme: 'dark',
}

const PREFS_KEY = 'meet-proto-prefs'

function isQuality(value: unknown): value is Quality {
  return value === 'auto' || value === 'high' || value === 'saver'
}

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark'
}

/** Sets the color theme on the document root. */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (theme === 'dark') {
    root.setAttribute('data-theme', 'dark')
    root.style.colorScheme = 'dark'
  } else {
    root.removeAttribute('data-theme')
    root.style.removeProperty('color-scheme')
    if (root.getAttribute('style') === '') root.removeAttribute('style')
  }
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS }
    const p = parsed as Record<string, unknown>
    return {
      camDefault: typeof p.camDefault === 'boolean' ? p.camDefault : DEFAULT_PREFS.camDefault,
      micDefault: typeof p.micDefault === 'boolean' ? p.micDefault : DEFAULT_PREFS.micDefault,
      mirror: typeof p.mirror === 'boolean' ? p.mirror : DEFAULT_PREFS.mirror,
      quality: isQuality(p.quality) ? p.quality : DEFAULT_PREFS.quality,
      theme: isTheme(p.theme) ? p.theme : DEFAULT_PREFS.theme,
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    /* storage blocked — keep in memory only */
  }
}

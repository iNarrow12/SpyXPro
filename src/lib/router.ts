import { useCallback, useEffect, useMemo, useState } from 'react'

/** Tiny client-side router shared by the ported SpyXPro views. */

function notify(): void {
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (typeof window === 'undefined') return
  if (window.location.pathname + window.location.search === to) return
  if (options.replace) window.history.replaceState({}, '', to)
  else window.history.pushState({}, '', to)
  notify()
}

export function usePathname(): string {
  const [pathname, setPathname] = useState(() => window.location.pathname)
  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  return pathname
}

export function useRouter() {
  const push = useCallback((to: string) => navigate(to), [])
  const replace = useCallback((to: string) => navigate(to, { replace: true }), [])
  return useMemo(() => ({ push, replace }), [push, replace])
}

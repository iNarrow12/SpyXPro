import { useEffect, useState } from 'react'
import { onAuthStateChanged, type Auth, type User } from 'firebase/auth'

export interface AuthState {
  user: User | null
  loading: boolean
}

/** Subscribes to Firebase Authentication state. Pass null when Firebase is not configured. */
export function useAuth(auth: Auth | null): AuthState {
  const [state, setState] = useState<AuthState>(() => ({
    user: auth ? auth.currentUser : null,
    loading: auth !== null && auth.currentUser === null,
  }))

  useEffect(() => {
    if (!auth) return
    const unsubscribe = onAuthStateChanged(
      auth,
      (nextUser) => setState({ user: nextUser, loading: false }),
      () => setState((previous) => ({ ...previous, loading: false })),
    )
    return unsubscribe
  }, [auth])

  return state
}

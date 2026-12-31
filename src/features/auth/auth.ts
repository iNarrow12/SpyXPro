import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from 'firebase/auth'

export function getDisplayName(user: User | null): string {
  if (!user) return 'Guest'
  const name = user.displayName?.trim() || user.email?.split('@')[0] || ''
  return name.slice(0, 80) || 'Guest'
}

export function describeAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : ''
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in was cancelled.'
    case 'auth/popup-blocked':
      return 'The browser blocked the sign-in popup. Allow popups and try again.'
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled. Enable it in the Firebase console under Authentication.'
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Wrong email or password.'
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Sign in instead.'
    case 'auth/weak-password':
      return 'The password is too weak. Use at least 6 characters.'
    case 'auth/invalid-email':
      return 'The email address is not valid.'
    case 'auth/missing-password':
      return 'Type your password.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a moment and try again.'
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.'
    case 'auth/unauthorized-domain':
      return 'This domain is not allowed for sign-in. Add it in the Firebase console under Authentication, Settings, Authorized domains.'
    default:
      return error instanceof Error && error.message ? `Sign-in failed: ${error.message}` : 'Sign-in failed.'
  }
}

export async function signInWithGoogle(auth: Auth): Promise<User> {
  const result = await signInWithPopup(auth, new GoogleAuthProvider())
  return result.user
}

export async function signInWithEmail(auth: Auth, email: string, password: string): Promise<User> {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password)
  return result.user
}

export async function signUpWithEmail(
  auth: Auth,
  email: string,
  password: string,
  displayName: string,
): Promise<User> {
  const result = await createUserWithEmailAndPassword(auth, email.trim(), password)
  const cleanName = displayName.trim().slice(0, 80)
  if (cleanName) {
    await updateProfile(result.user, { displayName: cleanName })
  }
  return result.user
}

export async function signOutUser(auth: Auth): Promise<void> {
  await signOut(auth)
}

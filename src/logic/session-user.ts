/**
 * Display-name helper backed by Firebase Authentication. The prototype kept
 * a fake name in browser storage; the real app uses the signed-in user.
 */
import { updateProfile } from 'firebase/auth'
import { getFirebaseAuth } from '../lib/firebase'
import { getDisplayName, signOutUser } from '../features/auth/auth'

export function getProtoUser(): string | null {
  const auth = getFirebaseAuth()
  const user = auth.currentUser
  return user ? getDisplayName(user) : null
}

export async function setProtoUser(name: string): Promise<void> {
  const user = getFirebaseAuth().currentUser
  if (!user) return
  const next = name.trim().slice(0, 80)
  if (!next) return
  await updateProfile(user, { displayName: next })
}

export async function clearProtoUser(): Promise<void> {
  await signOutUser(getFirebaseAuth())
}

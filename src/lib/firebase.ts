import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { getFirestore, type Firestore } from 'firebase/firestore'

/**
 * Reads the public Firebase web-app settings from Vite environment variables.
 * Every VITE_* value is public; never put secrets here.
 * Returns null when the app has not been configured yet.
 */
export function readFirebaseConfig(env: Record<string, string | undefined> = import.meta.env): FirebaseOptions | null {
  const apiKey = env.VITE_FIREBASE_API_KEY
  const authDomain = env.VITE_FIREBASE_AUTH_DOMAIN
  const projectId = env.VITE_FIREBASE_PROJECT_ID
  const storageBucket = env.VITE_FIREBASE_STORAGE_BUCKET
  const messagingSenderId = env.VITE_FIREBASE_MESSAGING_SENDER_ID
  const appId = env.VITE_FIREBASE_APP_ID
  if (!apiKey || !authDomain || !projectId || !storageBucket || !messagingSenderId || !appId) {
    return null
  }
  return { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId }
}

export const firebaseConfig = readFirebaseConfig()
export const isFirebaseConfigured = firebaseConfig !== null

let appInstance: FirebaseApp | null = null
let authInstance: Auth | null = null
let dbInstance: Firestore | null = null

/** Returns the single Firebase app instance, initializing it once. */
export function getFirebaseApp(): FirebaseApp {
  if (!firebaseConfig) {
    throw new Error('Firebase is not configured. Copy .env.example to .env.local and fill in the VITE_FIREBASE_* values.')
  }
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig)
  }
  return appInstance
}

export function getFirebaseAuth(): Auth {
  if (!authInstance) {
    authInstance = getAuth(getFirebaseApp())
  }
  return authInstance
}

export function getFirebaseDb(): Firestore {
  if (!dbInstance) {
    dbInstance = getFirestore(getFirebaseApp())
  }
  return dbInstance
}

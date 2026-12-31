import { useEffect, useMemo } from 'react'
import { getFirebaseAuth, isFirebaseConfigured } from '../lib/firebase'
import { useAuth } from '../features/auth/useAuth'
import { usePathname, useRouter } from '../lib/router'
import { SignInView } from '../views/sign-in'
import { HomeScreen } from '../views/home/home-screen'
import { PreJoinScreen } from '../views/join/prejoin-screen'
import { MeetingScreen } from '../views/meeting/meeting-screen'
import { SnapshotPage } from '../views/snapshot-page'
import { roomIdFromPath } from '../features/meeting/signaling'
import { snapshotIdFromPath } from '../features/meeting/snapshots'
import { BrandLogo } from '../ui/brand'

function SetupMessage() {
  return (
    <main className="min-h-screen grid place-items-center px-4" style={{ background: 'var(--bg)' }}>
      <section className="card p-8 max-w-[440px] text-center flex flex-col items-center gap-3">
        <BrandLogo size={48} />
        <h1 className="text-[22px] font-medium">Firebase is not configured</h1>
        <p className="text-[14px]" style={{ color: 'var(--text-3)' }}>
          Copy <code>.env.example</code> to <code>.env.local</code> and fill in the{' '}
          <code>VITE_FIREBASE_*</code> values from your Firebase web app settings. Then restart the dev
          server or rebuild the app.
        </p>
      </section>
    </main>
  )
}

function LoadingScreen() {
  return (
    <main
      className="min-h-screen grid place-items-center"
      style={{ background: 'var(--bg)' }}
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-3">
        <span
          className="w-9 h-9 rounded-full border-[3px] animate-spin"
          style={{ borderColor: 'var(--border)', borderTopColor: 'var(--brand)' }}
        />
        <span className="text-sm" style={{ color: 'var(--text-3)' }}>
          Checking sign-in…
        </span>
      </div>
    </main>
  )
}

function Redirect({ to }: { to: string }) {
  const router = useRouter()
  useEffect(() => {
    router.replace(to)
  }, [router, to])
  return <LoadingScreen />
}

export default function App() {
  const configured = isFirebaseConfigured
  const auth = configured ? getFirebaseAuth() : null
  const pathname = usePathname()
  const { user, loading } = useAuth(auth)

  const snapshotId = useMemo(() => snapshotIdFromPath(pathname), [pathname])
  const legacyRoomId = useMemo(() => roomIdFromPath(pathname), [pathname])
  const search = typeof window !== 'undefined' ? window.location.search : ''
  const queryRoom = useMemo(() => new URLSearchParams(search).get('room'), [search])
  const queryPassword = useMemo(() => {
    const value = new URLSearchParams(search).get('password')
    return value === '1'
  }, [search])

  // Snapshots live in this browser only, so the viewer needs no sign-in.
  if (snapshotId) return <SnapshotPage key={snapshotId} snapshotId={snapshotId} />

  if (!configured) return <SetupMessage />
  if (loading) return <LoadingScreen />
  if (!user) return <SignInView />

  // Old invite links (/room/<id>) open the new pre-join screen.
  if (legacyRoomId) {
    const params = new URLSearchParams({ room: legacyRoomId, title: 'Meeting' })
    return <Redirect to={`/join?${params.toString()}`} />
  }

  if (pathname === '/join') {
    if (!queryRoom) return <Redirect to="/home" />
    return <PreJoinScreen key={queryRoom} />
  }

  if (pathname === '/meeting') {
    if (!queryRoom) return <Redirect to="/home" />
    return (
      <MeetingScreen
        key={`${queryRoom}:${queryPassword ? 'pw' : ''}:${user.uid}`}
      />
    )
  }

  // "/" and "/home" (and any unknown path) show the Workplace shell.
  return <HomeScreen key={user.uid} />
}

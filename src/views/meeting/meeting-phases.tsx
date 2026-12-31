'use client'

/* Join-phase screens (joining, waiting for approval, password, error) shown
   before the meeting room. Uses the same SpyXPro visual language. */

import { useState } from 'react'
import { ArrowLeft, Lock, RefreshCw } from 'lucide-react'

function PhaseShell({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="min-h-screen grid place-items-center px-4 py-10 ambient"
      style={{ background: 'var(--bg)' }}
    >
      <div className="w-full max-w-[420px] animate-[fadeInUp_0.3s_var(--ease)_both]">
        <div className="card p-7 sm:p-8 flex flex-col gap-4 text-center">{children}</div>
      </div>
    </main>
  )
}

function Spinner() {
  return (
    <span
      className="w-10 h-10 rounded-full border-[3px] animate-spin mx-auto"
      style={{ borderColor: 'var(--blue-container)', borderTopColor: 'var(--blue-fill)' }}
    />
  )
}

export function JoiningScreen({ roomId }: { roomId: string }) {
  return (
    <PhaseShell>
      <Spinner />
      <div>
        <h1 className="text-[20px] font-medium">Joining meeting…</h1>
        <p className="text-[13.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>
          Connecting to the room — allow camera and microphone access if your browser asks.
        </p>
      </div>
      {roomId && (
        <div className="flex justify-center">
          <span className="chip">
            <span className="truncate">Room: {roomId}</span>
          </span>
        </div>
      )}
    </PhaseShell>
  )
}

export function WaitingScreen({ onLeave }: { onLeave: () => void }) {
  return (
    <PhaseShell>
      <Spinner />
      <div>
        <h1 className="text-[20px] font-medium">Waiting for approval</h1>
        <p className="text-[13.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>
          The host must approve your request before you can join this room. Keep this page open.
        </p>
      </div>
      <button type="button" className="btn btn-outlined w-full" onClick={onLeave}>
        <ArrowLeft size={17} />
        Back to home
      </button>
    </PhaseShell>
  )
}

export function PasswordScreen({
  error,
  onSubmit,
  onLeave,
}: {
  error?: string | null
  onSubmit: (password: string) => void
  onLeave: () => void
}) {
  const [password, setPassword] = useState('')
  function submit() {
    if (password) onSubmit(password)
  }
  return (
    <PhaseShell>
      <span className="m3-icon-badge mx-auto" style={{ width: 56, height: 56, borderRadius: 16 }}>
        <Lock size={24} />
      </span>
      <div>
        <h1 className="text-[20px] font-medium">Password required</h1>
        <p className="text-[13.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>
          This room is protected by a password. Enter it to join.
        </p>
      </div>
      <form
        className="flex flex-col gap-3 text-left"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <input
          className="input"
          type="password"
          placeholder="Room password"
          aria-label="Room password"
          value={password}
          maxLength={128}
          autoFocus
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p className="text-[12.5px] px-1" role="alert" style={{ color: 'var(--red)' }}>
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-fill btn-cta w-full" disabled={!password}>
          Join room
        </button>
        <button type="button" className="btn btn-outlined w-full" onClick={onLeave}>
          <ArrowLeft size={17} />
          Back to home
        </button>
      </form>
    </PhaseShell>
  )
}

export function ErrorScreen({
  title,
  detail,
  canRetry,
  onRetry,
  onLeave,
}: {
  title: string
  detail?: string
  canRetry?: boolean
  onRetry?: () => void
  onLeave: () => void
}) {
  return (
    <PhaseShell>
      <div>
        <h1 className="text-[20px] font-medium">{title}</h1>
        {detail && (
          <p className="text-[13.5px] mt-1.5" style={{ color: 'var(--text-3)' }}>
            {detail}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {canRetry && onRetry && (
          <button type="button" className="btn btn-fill btn-cta w-full" onClick={onRetry}>
            <RefreshCw size={16} />
            Try again
          </button>
        )}
        <button type="button" className="btn btn-outlined w-full" onClick={onLeave}>
          <ArrowLeft size={17} />
          Back to home
        </button>
      </div>
    </PhaseShell>
  )
}

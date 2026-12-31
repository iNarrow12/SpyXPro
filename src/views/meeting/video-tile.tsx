'use client'

/* Participant video tile — live camera/screen stream or avatar. */

import { useCallback } from 'react'
import { Camera, MicOff, Monitor } from 'lucide-react'
import { Avatar } from '@/ui/avatar'
import type { P } from '@/logic/types'

export function VideoTile({
  p,
  speaking = false,
  fill = false,
  small = false,
  selected = false,
  screen = false,
  flashing = false,
  mirror = true,
  selfStream = null,
  stream = null,
  onSelfVideo,
  onSnapshot,
  onPick,
}: {
  p: P
  speaking?: boolean
  fill?: boolean
  small?: boolean
  selected?: boolean
  screen?: boolean
  flashing?: boolean
  mirror?: boolean
  selfStream?: MediaStream | null
  stream?: MediaStream | null
  onSelfVideo?: (el: HTMLVideoElement | null) => void
  onSnapshot?: () => void
  onPick?: () => void
}) {
  const source = p.self ? selfStream : stream
  const showScreen = screen
  const showVideo = p.video || showScreen
  const showStream = showVideo && !!source

  const bindSelfVideo = useCallback(
    (el: HTMLVideoElement | null) => {
      if (el && source && el.srcObject !== source) {
        el.srcObject = source
        void el.play().catch(() => undefined)
      }
      if (p.self) onSelfVideo?.(el)
    },
    [source, p.self, onSelfVideo],
  )

  const bindRemoteAudio = useCallback(
    (el: HTMLVideoElement | null) => {
      if (el && stream && el.srcObject !== stream) {
        el.srcObject = stream
        void el.play().catch(() => undefined)
      }
    },
    [stream],
  )

  const flip = mirror && p.self && !showScreen

  return (
    <div
      className={[
        'tile',
        small ? 'small' : '',
        speaking ? 'speaking' : '',
        onPick ? 'cursor-pointer transition-transform hover:scale-[1.02]' : '',
      ].join(' ')}
      style={{
        ...(fill ? { aspectRatio: 'auto', width: '100%', height: '100%' } : {}),
        ...(selected ? { outline: '2px solid var(--blue)', outlineOffset: -2 } : {}),
      }}
      onClick={onPick}
    >
      {showScreen && !source ? (
        <div className="absolute inset-0 grid place-items-center" style={{ background: '#202124' }}>
          <div className="relative flex flex-col items-center gap-1.5 px-2 text-center" style={{ color: '#fff' }}>
            <Monitor size={small ? 22 : 34} />
            <span className="text-xs font-medium px-2">
              {p.self ? 'You are sharing your screen' : `${p.name}'s screen`}
            </span>
          </div>
        </div>
      ) : showStream ? (
        <video
          ref={p.self ? bindSelfVideo : bindRemoteAudio}
          autoPlay
          muted={!!p.self}
          playsInline
          className={`absolute inset-0 w-full h-full ${showScreen ? 'object-contain' : 'object-cover'}`}
          style={{ transform: flip ? 'scaleX(-1)' : undefined, background: '#202124' }}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <Avatar name={p.name} color={p.color} size={small ? 34 : 88} />
        </div>
      )}

      {/* Keep remote audio playing when the camera is off (avatar is shown). */}
      {!p.self && stream && !showStream && (
        <video
          ref={bindRemoteAudio}
          autoPlay
          playsInline
          aria-hidden="true"
          className="absolute w-px h-px opacity-0 pointer-events-none"
        />
      )}

      {flashing && <span className="flash-layer" />}

      {!small && p.video && !showScreen && (
        <span className="absolute top-3 left-3 live-dot" title="Live" style={{ opacity: 0.9 }} />
      )}

      {showScreen && showStream && (
        <span
          className="absolute top-3 left-3 chip"
          style={{ height: 24, fontSize: 11, background: 'rgba(32,33,36,0.72)', color: '#fff' }}
        >
          <Monitor size={12} />
          <span>{p.self ? 'You are sharing your screen' : `${p.name}'s screen`}</span>
        </span>
      )}

      <span className="tile-name" style={small ? { fontSize: 11, padding: '2px 8px', bottom: 8, left: 8 } : {}}>
        {!p.mic && <MicOff size={small ? 11 : 13} />}
        <span>
          {p.name}
          {p.self ? ' (you)' : ''}
        </span>
      </span>

      {onSnapshot && (
        <button
          type="button"
          className="tile-snap"
          style={small ? { width: 26, height: 26, top: 6, right: 6 } : undefined}
          title={`Snapshot ${p.name}`}
          aria-label={`Snapshot ${p.name}`}
          onClick={(e) => {
            e.stopPropagation()
            onSnapshot()
          }}
        >
          <Camera size={small ? 13 : 16} />
        </button>
      )}
    </div>
  )
}

'use client'

import { useEffect, useState } from 'react'
import { loadPrefs } from './preferences'

export type CameraStatus = 'pending' | 'ok' | 'denied'

type CameraSnapshot = { stream: MediaStream | null; status: CameraStatus }

/**
 * One shared local camera+mic stream for the pre-join preview.
 * The meeting takes this stream over (adoptPrimedLocalMedia) when you join,
 * so the camera is not opened twice. A stream is kept briefly after the last
 * consumer unmounts so the join → meeting change is seamless, then stopped.
 * Call stopLocalCamera() for an immediate shutdown (leaving/sign-out).
 */
const IDLE_STOP_MS = 2500

let stream: MediaStream | null = null
let status: CameraStatus = 'pending'
let generation = 0
let inFlight: Promise<void> | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<(snap: CameraSnapshot) => void>()

function snapshot(): CameraSnapshot {
  return { stream, status }
}

function emit(): void {
  const snap = snapshot()
  listeners.forEach((listener) => listener(snap))
}

function cancelIdleStop(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleStop(): void {
  if (listeners.size > 0 || (!stream && !inFlight)) return
  cancelIdleStop()
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (listeners.size === 0) stopLocalCamera()
  }, IDLE_STOP_MS)
}

/** Stops the shared stream and invalidates any in-flight camera request. */
export function stopLocalCamera(): void {
  cancelIdleStop()
  generation += 1
  inFlight = null
  const current = stream
  stream = null
  status = 'pending'
  if (current) current.getTracks().forEach((t) => t.stop())
  emit()
}

/**
 * Gives the preview stream to the meeting without stopping it. Called right
 * before navigating to the meeting screen.
 */
export function detachLocalCamera(): MediaStream | null {
  cancelIdleStop()
  generation += 1
  inFlight = null
  const current = stream
  stream = null
  status = 'pending'
  emit()
  return current
}

/**
 * Called when a screen unmounts: stops the camera on the next tick unless a
 * new consumer subscribed in the meantime while still releasing it right
 * away on a real unmount.
 */
export function releaseLocalCamera(): void {
  setTimeout(() => {
    if (listeners.size === 0) stopLocalCamera()
  }, 0)
}

function videoConstraintsForQuality(): MediaTrackConstraints | boolean {
  const quality = loadPrefs().quality
  if (quality === 'high') return { width: { ideal: 1280 }, height: { ideal: 720 } }
  if (quality === 'saver') return { width: { ideal: 640 }, height: { ideal: 360 } }
  return true
}

function startAcquisition(): void {
  if (stream || inFlight) return
  const gen = generation
  status = 'pending'
  emit()

  inFlight = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported')
      const request = navigator.mediaDevices.getUserMedia({
        video: videoConstraintsForQuality(),
        audio: true,
      })
      // Don't let a late rejection surface as an unhandled error.
      request.catch(() => undefined)

      const timedOut = Symbol('timedOut')
      const result = await Promise.race([
        request,
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), 4500)
        }),
      ])
      if (timer) clearTimeout(timer)

      if (result === timedOut) {
        request
          .then((late) => late.getTracks().forEach((t) => t.stop()))
          .catch(() => undefined)
        if (gen === generation) {
          inFlight = null
          status = 'denied'
          emit()
        }
        return
      }

      if (gen !== generation) {
        result.getTracks().forEach((t) => t.stop())
        return
      }

      stream = result
      inFlight = null
      status = 'ok'
      emit()
    } catch {
      if (timer) clearTimeout(timer)
      if (gen === generation) {
        inFlight = null
        status = 'denied'
        emit()
      }
    }
  })()
}

/**
 * Subscribes to the shared local camera stream. Pass enabled=false to wait
 * until route guards have passed before touching the camera.
 */
export function useLocalCamera(enabled = true) {
  const [snap, setSnap] = useState<CameraSnapshot>({ stream: null, status: 'pending' })

  useEffect(() => {
    if (!enabled) return
    cancelIdleStop()
    listeners.add(setSnap)
    // Sync with the shared camera store (external system).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSnap(snapshot())
    startAcquisition()
    return () => {
      listeners.delete(setSnap)
      if (listeners.size === 0) scheduleIdleStop()
    }
  }, [enabled])

  return snap
}

/** One-shot handoff from the pre-join screen to the meeting screen. */

export type JoinHandoff = {
  roomId?: string
  title?: string
  password?: string
  micOn?: boolean
  camOn?: boolean
}

let current: JoinHandoff = {}

export function setJoinHandoff(next: JoinHandoff): void {
  current = { ...next }
}

export function takeJoinHandoff(): JoinHandoff {
  const value = current
  current = {}
  return value
}

export function peekJoinHandoff(): JoinHandoff {
  return current
}

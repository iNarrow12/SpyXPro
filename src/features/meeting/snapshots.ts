/**
 * Local meeting snapshots. Images stay in this browser's IndexedDB and are
 * never uploaded to the server.
 */

const DB_NAME = 'webrtc-zoom-snapshots'
const DB_VERSION = 1
const STORE_NAME = 'snapshots'

/** Oldest snapshots are removed when the browser holds more than this many. */
export const MAX_SNAPSHOTS = 60

export type SnapshotKind = 'camera' | 'screen'

export interface SnapshotRecord {
  id: string
  roomId: string
  roomTitle: string
  uid: string
  participantName: string
  kind: SnapshotKind
  createdAt: number
  mime: string
  width: number
  height: number
  blob: Blob
}

export type NewSnapshot = Omit<SnapshotRecord, 'id' | 'createdAt' | 'mime'>

export type SnapshotTarget = {
  uid: string
  participantName: string
  kind: SnapshotKind
}

export interface CapturedFrame {
  blob: Blob
  width: number
  height: number
}

export type ShareResult = 'shared' | 'cancelled' | 'unsupported' | 'failed'

const SNAPSHOT_PATH_PATTERN = /^\/snapshot\/([A-Za-z0-9-]{8,64})\/?$/

/** Returns the snapshot ID when the browser path is /snapshot/<id>, else null. */
export function snapshotIdFromPath(pathname: string): string | null {
  const match = SNAPSHOT_PATH_PATTERN.exec(pathname)
  return match ? match[1] : null
}

export function snapshotPagePath(id: string): string {
  return `/snapshot/${id}`
}

export function snapshotFilename(record: Pick<SnapshotRecord, 'participantName' | 'createdAt' | 'kind'>): string {
  const safeName =
    record.participantName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'participant'
  const stamp = new Date(record.createdAt).toISOString().replace(/[:.]/g, '-')
  return `snapshot-${safeName}-${record.kind}-${stamp}.png`
}

export function describeSnapshotError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'The snapshot failed. Try again.'
}

function createSnapshotId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function openSnapshotDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser cannot store snapshots (IndexedDB is not available).'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open the snapshot database.'))
    request.onblocked = () => reject(new Error('The snapshot database is blocked by another tab. Close it and try again.'))
  })
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('The snapshot database request failed.'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('The snapshot database transaction failed.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('The snapshot database transaction was cancelled.'))
  })
}

async function listFromDb(db: IDBDatabase): Promise<SnapshotRecord[]> {
  const transaction = db.transaction(STORE_NAME, 'readonly')
  const records = await requestResult(transaction.objectStore(STORE_NAME).getAll() as IDBRequest<SnapshotRecord[]>)
  return records.sort((a, b) => b.createdAt - a.createdAt)
}

async function trimSnapshots(db: IDBDatabase): Promise<void> {
  const all = await listFromDb(db)
  const excess = all.slice(MAX_SNAPSHOTS)
  if (excess.length === 0) return
  const transaction = db.transaction(STORE_NAME, 'readwrite')
  const store = transaction.objectStore(STORE_NAME)
  for (const record of excess) store.delete(record.id)
  await transactionDone(transaction)
}

export async function saveSnapshot(input: NewSnapshot): Promise<SnapshotRecord> {
  const record: SnapshotRecord = {
    ...input,
    id: createSnapshotId(),
    createdAt: Date.now(),
    mime: input.blob.type || 'image/png',
  }
  const db = await openSnapshotDb()
  try {
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    const done = transactionDone(transaction)
    transaction.objectStore(STORE_NAME).put(record)
    await done
    await trimSnapshots(db)
  } finally {
    db.close()
  }
  return record
}

/** Lists snapshots newest first. Optionally filters to one room. */
export async function listSnapshots(roomId?: string): Promise<SnapshotRecord[]> {
  const db = await openSnapshotDb()
  try {
    const all = await listFromDb(db)
    return roomId ? all.filter((record) => record.roomId === roomId) : all
  } finally {
    db.close()
  }
}

export async function getSnapshot(id: string): Promise<SnapshotRecord | null> {
  const db = await openSnapshotDb()
  try {
    const transaction = db.transaction(STORE_NAME, 'readonly')
    const record = await requestResult(transaction.objectStore(STORE_NAME).get(id) as IDBRequest<SnapshotRecord | undefined>)
    return record ?? null
  } finally {
    db.close()
  }
}

export async function deleteSnapshot(id: string): Promise<void> {
  const db = await openSnapshotDb()
  try {
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    const done = transactionDone(transaction)
    transaction.objectStore(STORE_NAME).delete(id)
    await done
  } finally {
    db.close()
  }
}

/** Grabs the current video frame as a PNG image. */
export function captureVideoFrame(video: HTMLVideoElement): Promise<CapturedFrame> {
  return new Promise((resolve, reject) => {
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height || video.readyState < 2) {
      reject(new Error('The video is not ready yet. Try again in a moment.'))
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) {
      reject(new Error('Could not draw the video frame.'))
      return
    }
    try {
      context.drawImage(video, 0, 0, width, height)
    } catch {
      reject(new Error('Could not capture the video frame.'))
      return
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Could not encode the snapshot image.'))
        return
      }
      resolve({ blob, width, height })
    }, 'image/png')
  })
}

/** Copies a PNG image to the system clipboard. */
export async function copyImageToClipboard(blob: Blob): Promise<{ ok: boolean; message: string }> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (typeof ClipboardItem === 'undefined' || !clipboard || typeof clipboard.write !== 'function') {
    return { ok: false, message: 'This browser cannot copy images to the clipboard. Use Open to view it instead.' }
  }
  try {
    const png = blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': png })])
    return { ok: true, message: 'Snapshot copied to clipboard.' }
  } catch {
    return { ok: false, message: 'Could not copy the snapshot. Click the page and try Copy again.' }
  }
}

/** Opens the system share sheet with the image file when the browser supports it. */
export async function shareSnapshot(
  record: Pick<SnapshotRecord, 'blob' | 'participantName' | 'createdAt' | 'kind'>,
): Promise<ShareResult> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return 'unsupported'
  const file = new File([record.blob], snapshotFilename(record), { type: record.blob.type || 'image/png' })
  const data: ShareData = { files: [file], title: `Snapshot of ${record.participantName}` }
  if (typeof navigator.canShare !== 'function' || !navigator.canShare(data)) return 'unsupported'
  try {
    await navigator.share(data)
    return 'shared'
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    return 'failed'
  }
}

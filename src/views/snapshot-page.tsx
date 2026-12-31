'use client'

import { useEffect, useState } from 'react'
import { Camera, Copy, Download, Share2 } from 'lucide-react'
import {
  copyImageToClipboard,
  describeSnapshotError,
  getSnapshot,
  shareSnapshot,
  snapshotFilename,
  type SnapshotRecord,
} from '@/features/meeting/snapshots'
import { BrandLogo } from '@/ui/brand'

interface SnapshotPageProps {
  snapshotId: string
}

function formatWhen(createdAt: number): string {
  try {
    return new Date(createdAt).toLocaleString()
  } catch {
    return ''
  }
}

/**
 * Full-page snapshot viewer. Opened at /snapshot/<id>; the image is centered
 * on the screen. Data comes from this browser's IndexedDB only.
 */
export function SnapshotPage({ snapshotId }: SnapshotPageProps) {
  const [record, setRecord] = useState<SnapshotRecord | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | null = null
    getSnapshot(snapshotId)
      .then((found) => {
        if (cancelled) return
        if (!found) {
          setError(
            'Snapshot not found in this browser. Snapshots stay on the device that saved them.',
          )
          return
        }
        objectUrl = URL.createObjectURL(found.blob)
        setRecord(found)
        setImageUrl(objectUrl)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(describeSnapshotError(err))
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [snapshotId])

  useEffect(() => {
    if (!record) return
    document.title = `Snapshot of ${record.participantName} — SpyXPro`
  }, [record])

  async function handleCopy() {
    if (!record) return
    const result = await copyImageToClipboard(record.blob)
    setStatus(result.ok ? 'Image copied to clipboard.' : result.message)
  }

  async function handleShare() {
    if (!record) return
    const result = await shareSnapshot(record)
    if (result === 'shared') setStatus('Snapshot shared.')
    else if (result === 'cancelled') setStatus(null)
    else if (result === 'unsupported')
      setStatus('Sharing is not supported in this browser. Use Copy or Download instead.')
    else setStatus('Could not share the snapshot. Try Copy instead.')
  }

  if (error) {
    return (
      <main className="min-h-screen grid place-items-center px-4" style={{ background: 'var(--bg)' }}>
        <section className="card p-8 max-w-[440px] text-center flex flex-col items-center gap-3">
          <BrandLogo size={48} />
          <h1 className="text-[22px] font-medium">Snapshot not available</h1>
          <p className="text-[14px]" style={{ color: 'var(--red)' }}>
            {error}
          </p>
          <p className="text-[13px]" style={{ color: 'var(--text-3)' }}>
            Return to the meeting to take a new snapshot.
          </p>
        </section>
      </main>
    )
  }

  return (
    <main
      className="min-h-[100dvh] flex flex-col"
      style={{ background: 'var(--bg)', color: 'var(--text)' }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-3 min-w-0">
          <span className="m3-icon-badge" style={{ width: 40, height: 40 }}>
            <Camera size={20} />
          </span>
          <div className="min-w-0">
            {record ? (
              <>
                <h1 className="text-[16px] font-semibold truncate">Snapshot of {record.participantName}</h1>
                <p className="text-[12.5px] truncate" style={{ color: 'var(--text-3)' }}>
                  {formatWhen(record.createdAt)} · {record.kind === 'screen' ? 'Screen share' : 'Camera'}
                  {record.width && record.height ? ` · ${record.width} × ${record.height}` : ''}
                </p>
              </>
            ) : (
              <h1 className="text-[16px] font-semibold">Loading snapshot…</h1>
            )}
          </div>
        </div>
        {record && (
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-outlined btn-sm" onClick={() => void handleCopy()}>
              <Copy size={15} />
              Copy
            </button>
            <button type="button" className="btn btn-outlined btn-sm" onClick={() => void handleShare()}>
              <Share2 size={15} />
              Share
            </button>
            {imageUrl && (
              <a className="btn btn-fill btn-sm" href={imageUrl} download={snapshotFilename(record)}>
                <Download size={15} />
                Download
              </a>
            )}
          </div>
        )}
      </header>
      {status && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 pointer-events-none px-4 w-full flex justify-center">
          <div className="toast" role="status">
            {status}
          </div>
        </div>
      )}
      <div className="flex-1 grid place-items-center p-5">
        {imageUrl && record ? (
          <img
            src={imageUrl}
            alt={`Snapshot of ${record.participantName}`}
            className="max-w-full max-h-[calc(100dvh-120px)] object-contain rounded-xl"
            style={{ boxShadow: 'var(--shadow-1)' }}
          />
        ) : (
          <div className="flex flex-col items-center gap-3" aria-busy="true">
            <span
              className="w-9 h-9 rounded-full border-[3px] animate-spin"
              style={{ borderColor: 'var(--border)', borderTopColor: 'var(--brand)' }}
            />
            <p className="text-sm" style={{ color: 'var(--text-3)' }}>
              Loading snapshot…
            </p>
          </div>
        )}
      </div>
    </main>
  )
}

import { describe, expect, it } from 'vitest'
import {
  describeSnapshotError,
  snapshotFilename,
  snapshotIdFromPath,
  snapshotPagePath,
} from './snapshots'

describe('snapshot paths', () => {
  it('reads the snapshot id from /snapshot/<id>', () => {
    expect(snapshotIdFromPath('/snapshot/3f2a9c1e-7b4d-4f0a-9d2e-1a2b3c4d5e6f')).toBe(
      '3f2a9c1e-7b4d-4f0a-9d2e-1a2b3c4d5e6f',
    )
    expect(snapshotIdFromPath('/snapshot/3f2a9c1e-7b4d-4f0a-9d2e-1a2b3c4d5e6f/')).toBe(
      '3f2a9c1e-7b4d-4f0a-9d2e-1a2b3c4d5e6f',
    )
  })

  it('rejects other paths and bad ids', () => {
    expect(snapshotIdFromPath('/')).toBeNull()
    expect(snapshotIdFromPath('/room/abcd1234')).toBeNull()
    expect(snapshotIdFromPath('/snapshot/short')).toBeNull()
    expect(snapshotIdFromPath('/snapshot/bad id with spaces')).toBeNull()
    expect(snapshotIdFromPath('/snapshot/../../etc/passwd')).toBeNull()
  })

  it('builds the viewer path', () => {
    expect(snapshotPagePath('abc-123')).toBe('/snapshot/abc-123')
  })
})

describe('snapshot filename', () => {
  it('makes a safe filename from the participant name and time', () => {
    const name = snapshotFilename({
      participantName: 'Sara / Phone #1',
      kind: 'camera',
      createdAt: Date.UTC(2026, 11, 26, 15, 4, 5),
    })
    expect(name).toBe('snapshot-sara-phone-1-camera-2026-12-26T15-04-05-000Z.png')
  })

  it('falls back to participant when the name has no safe characters', () => {
    const name = snapshotFilename({ participantName: '!!!', kind: 'screen', createdAt: 0 })
    expect(name).toBe('snapshot-participant-screen-1970-01-01T00-00-00-000Z.png')
  })
})

describe('describeSnapshotError', () => {
  it('uses the error message when present', () => {
    expect(describeSnapshotError(new Error('The video is not ready yet.'))).toBe('The video is not ready yet.')
  })

  it('returns a generic message for other values', () => {
    expect(describeSnapshotError('boom')).toBe('The snapshot failed. Try again.')
  })
})

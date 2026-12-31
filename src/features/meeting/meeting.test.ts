import { beforeEach, describe, expect, it, vi } from 'vitest'

const firestoreMocks = vi.hoisted(() => ({
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  getDocs: vi.fn(),
  collection: vi.fn((...segments: unknown[]) => ({
    path: segments.filter((segment) => typeof segment === 'string').join('/'),
  })),
  doc: vi.fn((...segments: unknown[]) => ({
    path: segments.filter((segment) => typeof segment === 'string').join('/'),
  })),
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
  arrayUnion: vi.fn((value: unknown) => ({ __arrayUnion: value })),
  query: vi.fn((...args: unknown[]) => ({ __query: args })),
  where: vi.fn((...args: unknown[]) => ({ __where: args })),
  limit: vi.fn((value: number) => ({ __limit: value })),
  orderBy: vi.fn((...args: unknown[]) => ({ __orderBy: args })),
  onSnapshot: vi.fn(),
}))

vi.mock('firebase/firestore', () => firestoreMocks)
vi.mock('../../lib/firebase', () => ({
  getFirebaseAuth: vi.fn(() => ({ currentUser: null })),
  getFirebaseDb: vi.fn(() => ({})),
}))

import {
  canJoinRoom,
  generateRoomId,
  heartbeatPresence,
  isRoomFull,
  isRoomMember,
  normalizeDisplayName,
  normalizeRoomTitle,
  parseRoomIdInput,
  roomIdFromPath,
  sendChatMessage,
  toChatMessage,
  toParticipant,
  toRoom,
  updatePresence,
  validateChatText,
} from './signaling'
import { MAX_CHAT_MESSAGE_LENGTH, MAX_ROOM_MEMBERS } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fakeDb = {} as any

describe('room IDs and links', () => {
  it('generates URL-safe room IDs of the expected length', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 20; i += 1) {
      const id = generateRoomId()
      expect(id).toMatch(/^[a-z2-9]{12}$/)
      ids.add(id)
    }
    expect(ids.size).toBeGreaterThan(15)
  })

  it('accepts a bare room ID', () => {
    expect(parseRoomIdInput('abcd1234efgh')).toBe('abcd1234efgh')
    expect(parseRoomIdInput('  room_AB-12  ')).toBe('room_AB-12')
  })

  it('accepts a full room link and a relative room path', () => {
    expect(parseRoomIdInput('https://meetings.example.com/room/abcd1234efgh')).toBe('abcd1234efgh')
    expect(parseRoomIdInput('https://meetings.example.com/room/abcd1234efgh/')).toBe('abcd1234efgh')
    expect(parseRoomIdInput('/room/abcd1234efgh')).toBe('abcd1234efgh')
  })

  it('rejects empty, short, and unrelated input', () => {
    expect(parseRoomIdInput('')).toBeNull()
    expect(parseRoomIdInput('   ')).toBeNull()
    expect(parseRoomIdInput('abc')).toBeNull()
    expect(parseRoomIdInput('has spaces')).toBeNull()
    expect(parseRoomIdInput('https://meetings.example.com/other/abcd1234efgh')).toBeNull()
    expect(parseRoomIdInput('https://meetings.example.com/room/ab')).toBeNull()
    expect(parseRoomIdInput('room$bad')).toBeNull()
  })

  it('extracts a room ID only from /room/<id> paths', () => {
    expect(roomIdFromPath('/room/abcd1234efgh')).toBe('abcd1234efgh')
    expect(roomIdFromPath('/')).toBeNull()
    expect(roomIdFromPath('/room/bad id')).toBeNull()
  })
})

describe('room membership rules (client side helpers)', () => {
  it('checks membership by uid', () => {
    expect(isRoomMember({ memberIds: ['alice', 'bob'] }, 'bob')).toBe(true)
    expect(isRoomMember({ memberIds: ['alice'] }, 'bob')).toBe(false)
    expect(isRoomMember(null, 'bob')).toBe(false)
    expect(isRoomMember({}, 'bob')).toBe(false)
  })

  it('treats a room with 8 members as full', () => {
    const eight = Array.from({ length: MAX_ROOM_MEMBERS }, (_, index) => `user-${index}`)
    expect(isRoomFull(eight.slice(0, 7))).toBe(false)
    expect(isRoomFull(eight)).toBe(true)
    expect(canJoinRoom(eight, 'newcomer')).toBe(false)
    expect(canJoinRoom(eight, 'user-0')).toBe(true)
    expect(canJoinRoom(eight.slice(0, 7), 'newcomer')).toBe(true)
  })
})

describe('normalization and document mapping', () => {
  it('normalizes titles and display names', () => {
    expect(normalizeRoomTitle('  Team standup  ')).toBe('Team standup')
    expect(normalizeRoomTitle('   ')).toBe('Meeting')
    expect(normalizeRoomTitle('x'.repeat(200))).toHaveLength(80)
    expect(normalizeDisplayName('  Alice  ')).toBe('Alice')
    expect(normalizeDisplayName('')).toBe('Guest')
    expect(normalizeDisplayName(null)).toBe('Guest')
  })

  it('maps legacy and extended room documents with safe defaults', () => {
    const joinedAt = { toMillis: () => 1000 }
    const legacy = toRoom('room-1', {
      title: 'Standup',
      createdBy: 'alice',
      createdAt: joinedAt,
      memberIds: ['alice', 'bob', 42],
    })
    expect(legacy).toEqual({
      id: 'room-1',
      title: 'Standup',
      createdBy: 'alice',
      createdAt: joinedAt,
      memberIds: ['alice', 'bob'],
      type: 'temporary',
      permanentName: null,
      status: 'active',
      discoverable: true,
      locked: false,
      requiresApproval: false,
      requiresPassword: false,
      disconnectTimeoutSeconds: 60,
    })

    const permanent = toRoom('room-2', {
      title: 'Studio',
      createdBy: 'alice',
      createdAt: joinedAt,
      memberIds: ['alice'],
      type: 'permanent',
      permanentName: 'Studio',
      status: 'ended',
      discoverable: false,
      locked: true,
      requiresApproval: true,
      requiresPassword: true,
      disconnectTimeoutSeconds: 120,
    })
    expect(permanent).toMatchObject({
      type: 'permanent',
      permanentName: 'Studio',
      status: 'ended',
      discoverable: false,
      locked: true,
      requiresApproval: true,
      requiresPassword: true,
      disconnectTimeoutSeconds: 120,
    })
  })

  it('maps participant documents including role, client type, status, and heartbeat', () => {
    const joinedAt = { toMillis: () => 1000 }
    const participant = toParticipant('bob', {
      displayName: 'Bob',
      joinedAt,
      cameraOn: true,
      micOn: 1,
      screenSharing: false,
      updatedAt: joinedAt,
      role: 'streamer',
      clientType: 'android',
      status: 'disconnected',
      hostUid: 'bob',
      lastSeenAt: joinedAt,
      disconnectedAt: joinedAt,
    })
    expect(participant).toMatchObject({
      uid: 'bob',
      displayName: 'Bob',
      cameraOn: true,
      micOn: false,
      screenSharing: false,
      role: 'streamer',
      clientType: 'android',
      status: 'disconnected',
      hostUid: 'bob',
      lastSeenAt: joinedAt,
      disconnectedAt: joinedAt,
    })
    expect(toParticipant('carol', null)).toMatchObject({
      uid: 'carol',
      displayName: 'Guest',
      cameraOn: false,
      role: 'viewer',
      clientType: 'web',
      status: 'active',
      hostUid: null,
    })
  })
})

describe('chat behavior', () => {
  it('validates chat text', () => {
    expect(validateChatText('')).toBe('Type a message before sending.')
    expect(validateChatText('   \n  ')).toBe('Type a message before sending.')
    expect(validateChatText('hello')).toBeNull()
    expect(validateChatText('x'.repeat(MAX_CHAT_MESSAGE_LENGTH))).toBeNull()
    expect(validateChatText('x'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1))).toMatch(/at most 2000/)
  })

  it('maps chat documents and drops malformed ones', () => {
    const createdAt = { toMillis: () => 5 }
    expect(toChatMessage('m1', { uid: 'alice', displayName: 'Alice', text: 'hi', createdAt })).toEqual({
      id: 'm1',
      uid: 'alice',
      displayName: 'Alice',
      text: 'hi',
      createdAt,
    })
    expect(toChatMessage('m2', { uid: 'alice' })).toBeNull()
    expect(toChatMessage('m3', { text: 'hi' })).toBeNull()
    expect(toChatMessage('m4', { uid: 'alice', text: 'x' })).toMatchObject({ displayName: 'Guest' })
  })

  it('sends a trimmed message with the signed-in uid and no extra fields', async () => {
    firestoreMocks.addDoc.mockReset()
    firestoreMocks.addDoc.mockResolvedValue({ id: 'm1' })

    await sendChatMessage(fakeDb, 'room-1', { uid: 'alice', displayName: '  Alice  ' }, '  hello there  ')

    expect(firestoreMocks.addDoc).toHaveBeenCalledTimes(1)
    const [collectionRef, payload] = firestoreMocks.addDoc.mock.calls[0]
    expect(collectionRef).toEqual({ path: 'rooms/room-1/messages' })
    expect(payload).toEqual({
      uid: 'alice',
      displayName: 'Alice',
      text: 'hello there',
      createdAt: 'SERVER_TIMESTAMP',
    })
  })

  it('rejects invalid chat text without writing to Firestore', async () => {
    firestoreMocks.addDoc.mockReset()
    await expect(
      sendChatMessage(fakeDb, 'room-1', { uid: 'alice', displayName: 'Alice' }, '   '),
    ).rejects.toThrow('Type a message before sending.')
    await expect(
      sendChatMessage(fakeDb, 'room-1', { uid: 'alice', displayName: 'Alice' }, 'x'.repeat(2001)),
    ).rejects.toThrow(/at most 2000/)
    expect(firestoreMocks.addDoc).not.toHaveBeenCalled()
  })
})

describe('presence updates (Worker creates participants, clients update flags and heartbeat)', () => {
  beforeEach(() => {
    for (const mock of Object.values(firestoreMocks)) {
      if (typeof mock === 'function' && 'mockReset' in mock) mock.mockReset()
    }
  })

  it('writes only the signed-in uid media flags, timestamps, and lastSeenAt', async () => {
    firestoreMocks.updateDoc.mockResolvedValue(undefined)
    await updatePresence(fakeDb, 'room-1', 'alice', { cameraOn: true, micOn: false })
    expect(firestoreMocks.updateDoc).toHaveBeenCalledWith({ path: 'rooms/room-1/participants/alice' }, {
      cameraOn: true,
      micOn: false,
      updatedAt: 'SERVER_TIMESTAMP',
      lastSeenAt: 'SERVER_TIMESTAMP',
    })
    expect(firestoreMocks.setDoc).not.toHaveBeenCalled()
  })

  it('sends a heartbeat with updatedAt and lastSeenAt only', async () => {
    firestoreMocks.updateDoc.mockResolvedValue(undefined)
    await heartbeatPresence(fakeDb, 'room-1', 'alice')
    expect(firestoreMocks.updateDoc).toHaveBeenCalledWith({ path: 'rooms/room-1/participants/alice' }, {
      updatedAt: 'SERVER_TIMESTAMP',
      lastSeenAt: 'SERVER_TIMESTAMP',
    })
  })
})

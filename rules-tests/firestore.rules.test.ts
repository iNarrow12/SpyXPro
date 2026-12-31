import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from 'vitest'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'

const ROOM_ID = 'room-1'
const PROJECT_ID = 'demo-meetings'

let testEnv: RulesTestEnvironment

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: '127.0.0.1',
      port: 8080,
      rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
    },
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

beforeEach(async () => {
  await testEnv.clearFirestore()
})

afterEach(async () => {
  await testEnv.clearFirestore()
})

function dbFor(uid: string, extra: Record<string, unknown> = {}) {
  return testEnv.authenticatedContext(uid, { email: `${uid}@example.com`, ...extra }).firestore()
}

function anonDb() {
  return testEnv.unauthenticatedContext().firestore()
}

/** Seeds a document without Security Rules, as the trusted Worker backend would. */
async function seedDoc(path: string, data: Record<string, unknown>) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), path), data)
  })
}

/** Seeds a room without Security Rules, as the trusted Worker backend would. */
async function seedRoom(
  roomId = ROOM_ID,
  members: string[] = ['alice'],
  createdBy = 'alice',
  overrides: Record<string, unknown> = {},
) {
  await seedDoc(`rooms/${roomId}`, {
    title: 'Seeded room',
    createdBy,
    createdAt: new Date(),
    memberIds: members,
    type: 'temporary',
    status: 'active',
    discoverable: true,
    locked: false,
    requiresApproval: false,
    requiresPassword: false,
    disconnectTimeoutSeconds: 60,
    ...overrides,
  })
}

async function seedParticipant(roomId = ROOM_ID, uid = 'alice', overrides: Record<string, unknown> = {}) {
  await seedDoc(`rooms/${roomId}/participants/${uid}`, {
    uid,
    displayName: 'Alice',
    role: uid === 'alice' ? 'host' : 'viewer',
    clientType: 'web',
    status: 'active',
    joinedAt: new Date(),
    updatedAt: new Date(),
    lastSeenAt: new Date(),
    cameraOn: false,
    micOn: false,
    screenSharing: false,
    ...overrides,
  })
}

function roomPayload(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Standup',
    createdBy: 'alice',
    createdAt: serverTimestamp(),
    memberIds: ['alice'],
    ...overrides,
  }
}

function signalPayload(from: string, to: string, overrides: Record<string, unknown> = {}) {
  return {
    from,
    to,
    type: 'offer',
    sdp: 'v=0 offer',
    createdAt: serverTimestamp(),
    ...overrides,
  }
}

function messagePayload(uid: string, text = 'Hello', overrides: Record<string, unknown> = {}) {
  return {
    uid,
    displayName: 'Alice',
    text,
    createdAt: serverTimestamp(),
    ...overrides,
  }
}

function presenceUpdate(overrides: Record<string, unknown> = {}) {
  return {
    cameraOn: true,
    micOn: true,
    screenSharing: false,
    updatedAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
    ...overrides,
  }
}

describe('rooms are backend-managed', () => {
  it('rejects client room creation, settings changes, membership edits, and deletion', async () => {
    const alice = dbFor('alice')
    await assertFails(setDoc(doc(alice, 'rooms', ROOM_ID), roomPayload()))
    await seedRoom(ROOM_ID, ['alice'])
    await assertFails(updateDoc(doc(alice, 'rooms', ROOM_ID), { title: 'Renamed' }))
    await assertFails(updateDoc(doc(alice, 'rooms', ROOM_ID), { memberIds: arrayUnion('bob') }))
    await assertFails(updateDoc(doc(alice, 'rooms', ROOM_ID), { locked: false, discoverable: false }))
    await assertFails(updateDoc(doc(alice, 'rooms', ROOM_ID), { disconnectTimeoutSeconds: 5 }))
    await assertFails(deleteDoc(doc(alice, 'rooms', ROOM_ID)))
    // A non-member cannot add themselves to memberIds (joins go through the API).
    await assertFails(updateDoc(doc(dbFor('bob'), 'rooms', ROOM_ID), { memberIds: arrayUnion('bob') }))
  })

  it('rejects unauthenticated reads and non-member room reads', async () => {
    await seedRoom(ROOM_ID, ['alice'])
    await assertFails(getDoc(doc(anonDb(), 'rooms', ROOM_ID)))
    await assertFails(getDoc(doc(dbFor('bob'), 'rooms', ROOM_ID)))
    await assertSucceeds(getDoc(doc(dbFor('alice'), 'rooms', ROOM_ID)))
  })

  it('denies access to backend-only collections', async () => {
    const alice = dbFor('alice')
    for (const path of [
      'roomSecrets/room-1',
      'permanentNames/studio',
      'users/alice',
    ]) {
      await assertFails(getDoc(doc(alice, path)))
      await assertFails(setDoc(doc(alice, path), { ownerUid: 'alice', roomId: 'room-1' }))
    }
  })
})

describe('room subcollections for non-members', () => {
  it('rejects reads and writes from users who are not room members', async () => {
    await seedRoom(ROOM_ID, ['alice'])
    await seedParticipant()
    await seedDoc(`rooms/${ROOM_ID}/messages/m1`, {
      uid: 'alice',
      displayName: 'Alice',
      text: 'secret',
      createdAt: new Date(),
    })
    await seedDoc(`rooms/${ROOM_ID}/signals/s1`, {
      from: 'alice',
      to: 'alice',
      type: 'offer',
      sdp: 'secret',
      createdAt: new Date(),
    })

    const mallory = dbFor('mallory')
    await assertFails(getDoc(doc(mallory, `rooms/${ROOM_ID}/participants/alice`)))
    await assertFails(getDocs(collection(mallory, `rooms/${ROOM_ID}/participants`)))
    await assertFails(getDocs(collection(mallory, `rooms/${ROOM_ID}/messages`)))
    await assertFails(getDocs(query(collection(mallory, `rooms/${ROOM_ID}/messages`), limit(10))))
    await assertFails(getDocs(collection(mallory, `rooms/${ROOM_ID}/signals`)))

    await assertFails(setDoc(doc(mallory, `rooms/${ROOM_ID}/participants/mallory`), presenceUpdate()))
    await assertFails(addDoc(collection(mallory, `rooms/${ROOM_ID}/messages`), messagePayload('mallory')))
    await assertFails(addDoc(collection(mallory, `rooms/${ROOM_ID}/signals`), signalPayload('mallory', 'alice')))
    await assertFails(updateDoc(doc(mallory, `rooms/${ROOM_ID}/participants/alice`), presenceUpdate()))
  })
})

describe('participant presence', () => {
  beforeEach(async () => {
    await seedRoom(ROOM_ID, ['alice', 'bob'])
    await seedParticipant(ROOM_ID, 'alice')
    await seedParticipant(ROOM_ID, 'bob', { role: 'reader' })
  })

  it('lets a member read participants and update only their own media flags', async () => {
    const alice = dbFor('alice')
    await assertSucceeds(getDocs(collection(alice, `rooms/${ROOM_ID}/participants`)))
    await assertSucceeds(updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), presenceUpdate()))
    await assertSucceeds(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), {
        micOn: false,
        updatedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      }),
    )
    await assertSucceeds(getDoc(doc(dbFor('bob'), `rooms/${ROOM_ID}/participants/bob`)))
  })

  it('rejects writing another member presence, creating presence, or spoofed fields', async () => {
    const alice = dbFor('alice')
    await assertFails(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/bob`), presenceUpdate()),
    )
    await assertFails(
      setDoc(doc(alice, `rooms/${ROOM_ID}/participants/carol`), {
        uid: 'carol',
        displayName: 'Carol',
        role: 'viewer',
        clientType: 'web',
        status: 'active',
        cameraOn: false,
        micOn: false,
        screenSharing: false,
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      }),
    )
    await assertFails(updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), { status: 'removed' }))
    await assertFails(updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), { role: 'host' }))
    await assertFails(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), { displayName: 'New name' }),
    )
    await assertFails(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), { cameraOn: 'yes' }),
    )
    await assertFails(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), {
        cameraOn: true,
        updatedAt: new Date(),
        lastSeenAt: serverTimestamp(),
      }),
    )
    await assertFails(
      updateDoc(doc(alice, `rooms/${ROOM_ID}/participants/alice`), {
        cameraOn: true,
        updatedAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        role: 'viewer',
      }),
    )
  })

  it('lets a member delete only their own presence', async () => {
    await assertFails(deleteDoc(doc(dbFor('bob'), `rooms/${ROOM_ID}/participants/alice`)))
    await assertSucceeds(deleteDoc(doc(dbFor('alice'), `rooms/${ROOM_ID}/participants/alice`)))
  })

  it('rejects presence and signaling writes after the room ended', async () => {
    await seedRoom('room-ended', ['alice'], 'alice', { status: 'ended' })
    await seedParticipant('room-ended', 'alice')
    const alice = dbFor('alice')
    await assertFails(getDocs(collection(alice, 'rooms/room-ended/participants')))
    await assertFails(getDoc(doc(alice, 'rooms/room-ended')))
    await assertFails(getDocs(collection(alice, 'rooms/room-ended/messages')))
    await assertFails(updateDoc(doc(alice, 'rooms/room-ended/participants/alice'), presenceUpdate()))
    await assertFails(
      addDoc(collection(alice, 'rooms/room-ended/signals'), signalPayload('alice', 'alice')),
    )
    await assertFails(
      addDoc(collection(alice, 'rooms/room-ended/messages'), messagePayload('alice', 'Hi')),
    )
  })
})

describe('room chat', () => {
  beforeEach(async () => {
    await seedRoom(ROOM_ID, ['alice', 'bob'])
  })

  it('lets members send and read messages', async () => {
    const alice = dbFor('alice')
    await assertSucceeds(addDoc(collection(alice, `rooms/${ROOM_ID}/messages`), messagePayload('alice', 'Hello team')))
    await assertSucceeds(getDocs(collection(dbFor('bob'), `rooms/${ROOM_ID}/messages`)))
  })

  it('rejects spoofed uid, extra fields, empty, and oversized messages', async () => {
    const alice = dbFor('alice')
    const messages = collection(alice, `rooms/${ROOM_ID}/messages`)
    await assertFails(addDoc(messages, messagePayload('bob', 'Spoofed')))
    await assertFails(addDoc(messages, messagePayload('alice', 'Hi', { role: 'admin' })))
    await assertFails(addDoc(messages, messagePayload('alice', '')))
    await assertFails(addDoc(messages, messagePayload('alice', '   ')))
    await assertFails(addDoc(messages, messagePayload('alice', 'x'.repeat(2001))))
    await assertFails(addDoc(messages, messagePayload('alice', 'Hi', { createdAt: new Date() })))
    await assertFails(addDoc(messages, messagePayload('alice', 'x'.repeat(2000), { displayName: '' })))
    await assertSucceeds(addDoc(messages, messagePayload('alice', 'x'.repeat(2000))))
  })

  it('does not let clients edit or delete chat messages', async () => {
    await seedDoc(`rooms/${ROOM_ID}/messages/m1`, {
      uid: 'alice',
      displayName: 'Alice',
      text: 'Original',
      createdAt: new Date(),
    })
    const alice = dbFor('alice')
    await assertFails(updateDoc(doc(alice, `rooms/${ROOM_ID}/messages/m1`), { text: 'Edited' }))
    await assertFails(deleteDoc(doc(alice, `rooms/${ROOM_ID}/messages/m1`)))
    await assertFails(deleteDoc(doc(dbFor('bob'), `rooms/${ROOM_ID}/messages/m1`)))
  })
})

describe('WebRTC signaling', () => {
  beforeEach(async () => {
    await seedRoom(ROOM_ID, ['alice', 'bob', 'carol'])
  })

  it('lets a member send an offer, answer, or candidate to another member', async () => {
    const alice = dbFor('alice')
    const signals = collection(alice, `rooms/${ROOM_ID}/signals`)
    await assertSucceeds(addDoc(signals, signalPayload('alice', 'bob')))
    await assertSucceeds(
      addDoc(signals, signalPayload('alice', 'bob', { type: 'answer', sdp: 'v=0 answer' })),
    )
    await assertSucceeds(
      addDoc(signals, {
        from: 'alice',
        to: 'bob',
        type: 'candidate',
        candidate: '{"candidate":"candidate:1","sdpMid":"0","sdpMLineIndex":0}',
        createdAt: serverTimestamp(),
      }),
    )
  })

  it('lets the recipient list and delete signals addressed to them', async () => {
    await seedDoc(`rooms/${ROOM_ID}/signals/s1`, {
      from: 'alice',
      to: 'bob',
      type: 'offer',
      sdp: 'v=0',
      createdAt: new Date(),
    })
    const bob = dbFor('bob')
    await assertSucceeds(
      getDocs(query(collection(bob, `rooms/${ROOM_ID}/signals`), where('to', '==', 'bob'), limit(50))),
    )
    await assertSucceeds(getDoc(doc(bob, `rooms/${ROOM_ID}/signals/s1`)))
    await assertFails(getDoc(doc(dbFor('carol'), `rooms/${ROOM_ID}/signals/s1`)))
    await assertFails(deleteDoc(doc(dbFor('carol'), `rooms/${ROOM_ID}/signals/s1`)))
    await assertSucceeds(deleteDoc(doc(bob, `rooms/${ROOM_ID}/signals/s1`)))
  })

  it('rejects an unfiltered signal list by any member', async () => {
    await seedDoc(`rooms/${ROOM_ID}/signals/s1`, {
      from: 'alice',
      to: 'bob',
      type: 'offer',
      sdp: 'v=0',
      createdAt: new Date(),
    })
    await assertFails(getDocs(collection(dbFor('carol'), `rooms/${ROOM_ID}/signals`)))
    await assertFails(
      getDocs(query(collection(dbFor('bob'), `rooms/${ROOM_ID}/signals`), where('to', '==', 'alice'))),
    )
  })

  it('rejects spoofed senders, non-members, self-addressed, and bad payloads', async () => {
    const alice = dbFor('alice')
    const signals = collection(alice, `rooms/${ROOM_ID}/signals`)
    await assertFails(addDoc(signals, signalPayload('bob', 'alice')))
    await assertFails(addDoc(signals, signalPayload('alice', 'mallory')))
    await assertFails(addDoc(signals, signalPayload('alice', 'alice')))
    await assertFails(addDoc(signals, signalPayload('alice', 'bob', { type: 'bogus' })))
    await assertFails(addDoc(signals, signalPayload('alice', 'bob', { sdp: '' })))
    await assertFails(addDoc(signals, signalPayload('alice', 'bob', { sdp: 'x'.repeat(30001) })))
    await assertFails(addDoc(signals, signalPayload('alice', 'bob', { extra: true })))
    await assertFails(addDoc(signals, signalPayload('alice', 'bob', { createdAt: new Date() })))
    await assertFails(
      addDoc(signals, signalPayload('alice', 'bob', { type: 'candidate', candidate: 'x'.repeat(2001) })),
    )
    await assertFails(
      addDoc(signals, signalPayload('alice', 'bob', { type: 'candidate', sdp: 'v=0' })),
    )
  })

  it('does not let clients update signal documents', async () => {
    await seedDoc(`rooms/${ROOM_ID}/signals/s1`, {
      from: 'alice',
      to: 'bob',
      type: 'offer',
      sdp: 'v=0',
      createdAt: new Date(),
    })
    await assertFails(updateDoc(doc(dbFor('alice'), `rooms/${ROOM_ID}/signals/s1`), { sdp: 'changed' }))
  })
})

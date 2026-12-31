import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_STUN_URLS,
  MediaError,
  PeerManager,
  clearPrimedLocalMedia,
  describeMediaError,
  fetchIceServers,
  getDisplayMediaStream,
  getUserMediaStream,
  isPrimingLocalMedia,
  listDevices,
  primeLocalMedia,
  sanitizeIceServers,
  stopStream,
  takePrimedLocalMedia,
  type PeerManagerOptions,
} from './media'
import type { SignalMessage } from './types'

class FakeTrack {
  kind: string
  enabled = true
  readyState: 'live' | 'ended' = 'live'
  stopCount = 0
  onended: (() => void) | null = null

  constructor(kind: 'audio' | 'video') {
    this.kind = kind
  }

  stop() {
    this.stopCount += 1
    this.readyState = 'ended'
  }
}

class FakeMediaStream {
  private tracks: FakeTrack[]

  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks]
  }

  getTracks(): FakeTrack[] {
    return [...this.tracks]
  }

  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((track) => track.kind === 'video')
  }

  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((track) => track.kind === 'audio')
  }

  addTrack(track: FakeTrack) {
    this.tracks.push(track)
  }

  removeTrack(track: FakeTrack) {
    this.tracks = this.tracks.filter((item) => item !== track)
  }
}

class FakeSender {
  track: FakeTrack | null
  replaced: Array<FakeTrack | null> = []

  constructor(track: FakeTrack) {
    this.track = track
  }

  async replaceTrack(track: FakeTrack | null) {
    this.replaced.push(track)
    this.track = track
  }
}

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = []

  signalingState: RTCSignalingState = 'stable'
  connectionState: RTCPeerConnectionState = 'new'
  localDescription: { type: string; sdp: string } | null = null
  remoteDescription: { type: string; sdp: string } | null = null
  onicecandidate: ((event: unknown) => void) | null = null
  ontrack: ((event: unknown) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  configuration: RTCConfiguration
  senders: FakeSender[] = []
  addedCandidates: RTCIceCandidateInit[] = []
  failAddCandidate = false
  failNextRemoteOffer = false
  closed = false
  offers: RTCOfferOptions[] = []
  iceConfigurationUpdates: RTCConfiguration[] = []

  constructor(configuration: RTCConfiguration) {
    this.configuration = configuration
    FakeRTCPeerConnection.instances.push(this)
  }

  addTrack(track: FakeTrack) {
    const sender = new FakeSender(track)
    this.senders.push(sender)
    return sender
  }

  getSenders() {
    return this.senders
  }

  async createOffer(options?: RTCOfferOptions) {
    this.offers.push(options ?? {})
    return { type: 'offer', sdp: 'offer-sdp' }
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'answer-sdp' }
  }

  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable'
  }

  async setRemoteDescription(description: { type: string; sdp: string }) {
    if (description.type === 'offer' && this.failNextRemoteOffer) {
      this.failNextRemoteOffer = false
      throw new Error('Failed to set remote offer sdp')
    }
    this.remoteDescription = description
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable'
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (this.failAddCandidate) throw new Error('bad candidate')
    this.addedCandidates.push(candidate)
  }

  setConfiguration(configuration: RTCConfiguration) {
    this.configuration = configuration
    this.iceConfigurationUpdates.push(configuration)
  }

  close() {
    this.closed = true
    this.connectionState = 'closed'
  }

  emitCandidate(candidate: { candidate: string; type?: string; sdpMid?: string; sdpMLineIndex?: number }) {
    this.onicecandidate?.({ candidate })
  }

  emitTrack(track: FakeTrack) {
    this.ontrack?.({ track })
  }

  emitConnectionState(state: RTCPeerConnectionState) {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }
}

function installBrowserGlobals(mediaDevices: Partial<MediaDevices> | null) {
  const globalObject = globalThis as unknown as Record<string, unknown>
  globalObject.MediaStream = FakeMediaStream
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: mediaDevices,
  })
}

function setMediaDevices(mediaDevices: Partial<MediaDevices> | null) {
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: mediaDevices,
  })
}

function makeStream(tracks: FakeTrack[] = [new FakeTrack('video'), new FakeTrack('audio')]): MediaStream {
  return new FakeMediaStream(tracks) as unknown as MediaStream
}

function makeManager(
  myUid: string,
  sendSignalImpl?: (signal: Omit<SignalMessage, 'id' | 'createdAt'>) => Promise<void>,
  extraOptions?: Partial<PeerManagerOptions>,
) {
  const sendSignal = vi.fn(sendSignalImpl ?? (async () => undefined))
  const remoteStreams = new Map<string, MediaStream>()
  const removed: string[] = []
  const states: Array<[string, RTCPeerConnectionState]> = []
  const iceTypes: Array<[string, string]> = []
  const errors: string[] = []
  const manager = new PeerManager({
    myUid,
    sendSignal,
    ...extraOptions,
    onRemoteStream: (peerId, stream) => remoteStreams.set(peerId, stream),
    onRemoteStreamRemoved: (peerId) => {
      removed.push(peerId)
      remoteStreams.delete(peerId)
    },
    onConnectionState: (peerId, state) => states.push([peerId, state]),
    onIceCandidateType: (peerId, type) => iceTypes.push([peerId, type]),
    onError: (message) => errors.push(message),
    createPeerConnection: (configuration) => new FakeRTCPeerConnection(configuration) as unknown as RTCPeerConnection,
  })
  return { manager, sendSignal, remoteStreams, removed, states, iceTypes, errors }
}

function lastPc(): FakeRTCPeerConnection {
  const pc = FakeRTCPeerConnection.instances[FakeRTCPeerConnection.instances.length - 1]
  if (!pc) throw new Error('No fake RTCPeerConnection was created')
  return pc
}

beforeEach(() => {
  FakeRTCPeerConnection.instances = []
  installBrowserGlobals(null)
})

afterEach(() => {
  clearPrimedLocalMedia()
  vi.restoreAllMocks()
})

describe('media error messages', () => {
  it('maps browser permission and device errors', () => {
    const denied = describeMediaError(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    expect(denied).toBeInstanceOf(MediaError)
    expect(denied.code).toBe('permission-denied')
    expect(denied.message).toMatch(/denied/i)

    expect(describeMediaError({ name: 'NotFoundError' }).code).toBe('no-device')
    expect(describeMediaError({ name: 'NotReadableError' }).code).toBe('device-busy')
    expect(describeMediaError({ name: 'OverconstrainedError' }).code).toBe('no-device')
    expect(describeMediaError({ name: 'TypeError' }).code).toBe('unsupported')
    expect(describeMediaError(new Error('boom')).code).toBe('unknown')
    expect(describeMediaError(new MediaError('cancelled', 'stop')).message).toBe('stop')
  })
})

describe('local media', () => {
  it('fails clearly when getUserMedia is not available', async () => {
    await expect(getUserMediaStream({ video: true })).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('reports a denied permission as a MediaError', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    setMediaDevices({ getUserMedia })
    await expect(getUserMediaStream({ video: true, audio: true })).rejects.toMatchObject({
      code: 'permission-denied',
    })
  })

  it('reports a missing device as a MediaError', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(Object.assign(new Error('none'), { name: 'NotFoundError' }))
    setMediaDevices({ getUserMedia })
    await expect(getUserMediaStream({ audio: true })).rejects.toMatchObject({ code: 'no-device' })
  })

  it('returns the stream when permission is granted', async () => {
    const stream = makeStream()
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    setMediaDevices({ getUserMedia })
    await expect(getUserMediaStream({ video: true, audio: true })).resolves.toBe(stream)
    expect(getUserMedia).toHaveBeenCalledWith({ video: true, audio: true })
  })

  it('lists cameras and microphones, ignoring other devices', async () => {
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Front' },
      { kind: 'audioinput', deviceId: 'mic-1', label: 'Desk' },
      { kind: 'audiooutput', deviceId: 'spk-1', label: 'Speakers' },
    ])
    setMediaDevices({ enumerateDevices })
    const devices = await listDevices()
    expect(devices.cameras.map((device) => device.deviceId)).toEqual(['cam-1'])
    expect(devices.microphones.map((device) => device.deviceId)).toEqual(['mic-1'])
  })

  it('returns empty device lists when enumeration is unavailable', async () => {
    await expect(listDevices()).resolves.toEqual({ cameras: [], microphones: [] })
  })

  it('stops every track when a stream is released', () => {
    const video = new FakeTrack('video')
    const audio = new FakeTrack('audio')
    stopStream(makeStream([video, audio]))
    expect(video.stopCount).toBe(1)
    expect(audio.stopCount).toBe(1)
    expect(() => stopStream(null)).not.toThrow()
  })

  it('starts camera and microphone at once in the tap handler and hands the stream over once', async () => {
    const stream = makeStream()
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    setMediaDevices({ getUserMedia })

    primeLocalMedia()
    expect(getUserMedia).toHaveBeenCalledWith({ video: true, audio: true })
    expect(isPrimingLocalMedia()).toBe(true)
    // A second tap does not start a second request.
    primeLocalMedia()
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    await expect(takePrimedLocalMedia()).resolves.toBe(stream)
    expect(isPrimingLocalMedia()).toBe(false)
    await expect(takePrimedLocalMedia()).resolves.toBeNull()
  })

  it('falls back to audio, then video, when the combined request fails', async () => {
    const audioOnly = makeStream([new FakeTrack('audio')])
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
      .mockResolvedValueOnce(audioOnly)
    setMediaDevices({ getUserMedia })

    primeLocalMedia()
    await expect(takePrimedLocalMedia()).resolves.toBe(audioOnly)
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: true })
  })

  it('stops a primed stream that is never used', async () => {
    const video = new FakeTrack('video')
    const audio = new FakeTrack('audio')
    const stream = makeStream([video, audio])
    setMediaDevices({ getUserMedia: vi.fn().mockResolvedValue(stream) })

    primeLocalMedia()
    await vi.waitFor(() => expect(isPrimingLocalMedia()).toBe(true))
    clearPrimedLocalMedia()

    await vi.waitFor(() => expect(video.stopCount).toBe(1))
    expect(audio.stopCount).toBe(1)
    expect(isPrimingLocalMedia()).toBe(false)
  })

  it('supports screen sharing and reports a cancelled picker', async () => {
    setMediaDevices({ getDisplayMedia: vi.fn().mockResolvedValue(makeStream([new FakeTrack('video')])) })
    await expect(getDisplayMediaStream()).resolves.toBeTruthy()

    setMediaDevices({ getDisplayMedia: vi.fn().mockRejectedValue({ name: 'NotAllowedError' }) })
    await expect(getDisplayMediaStream()).rejects.toMatchObject({
      code: 'cancelled',
      message: expect.stringMatching(/cancelled or blocked/i),
    })
  })
})

describe('TURN configuration fetching', () => {
  it('falls back to STUN when no Worker URL is configured', async () => {
    const result = await fetchIceServers({ url: '', getToken: async () => 'token' })
    expect(result.source).toBe('stun-fallback')
    expect(result.iceServers).toEqual([{ urls: DEFAULT_STUN_URLS }])
    expect(result.warning).toMatch(/TURN is not configured/)
  })

  it('falls back to STUN without a token', async () => {
    const fetchImpl = vi.fn()
    const result = await fetchIceServers({
      url: 'https://turn.example.workers.dev',
      getToken: async () => null,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(result.source).toBe('stun-fallback')
    expect(result.warning).toMatch(/token/i)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sends the ID token as a Bearer token and keeps only ICE server fields', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478'] },
          { urls: 'turn:turn.cloudflare.com:3478?transport=udp', username: 'u', credential: 'secret-temp', extra: 'drop me' },
        ],
        expiresAt: 2000,
        extra: 'ignored',
      }),
    })
    const now = 1000
    const result = await fetchIceServers({
      url: 'https://turn.example.workers.dev',
      getToken: async () => 'id-token',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    })
    expect(fetchImpl).toHaveBeenCalledWith('https://turn.example.workers.dev', {
      method: 'GET',
      headers: { Authorization: 'Bearer id-token', Accept: 'application/json' },
    })
    expect(result.source).toBe('worker')
    expect(result.warning).toBeNull()
    expect(result.expiresAt).toBe(2000)
    expect(result.iceServers).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: 'turn:turn.cloudflare.com:3478?transport=udp', username: 'u', credential: 'secret-temp' },
    ])
    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to STUN on HTTP errors, network errors, and invalid data', async () => {
    const token = async () => 'id-token'
    const url = 'https://turn.example.workers.dev'

    const unauthorized = await fetchIceServers({
      url,
      getToken: token,
      fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) }) as unknown as typeof fetch,
    })
    expect(unauthorized.source).toBe('stun-fallback')
    expect(unauthorized.warning).toMatch(/401/)

    const rateLimited = await fetchIceServers({
      url,
      getToken: token,
      fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }) as unknown as typeof fetch,
    })
    expect(rateLimited.warning).toMatch(/rate limiting/)

    const unreachable = await fetchIceServers({
      url,
      getToken: token,
      fetchImpl: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch,
    })
    expect(unreachable.source).toBe('stun-fallback')
    expect(unreachable.warning).toMatch(/Cannot reach/)

    const badJson = await fetchIceServers({
      url,
      getToken: token,
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('bad') } }) as unknown as typeof fetch,
    })
    expect(badJson.warning).toMatch(/invalid data/)

    const emptyServers = await fetchIceServers({
      url,
      getToken: token,
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ iceServers: [] }) }) as unknown as typeof fetch,
    })
    expect(emptyServers.warning).toMatch(/no usable ICE servers/)
  })

  it('falls back to STUN when Worker credentials are already expired', async () => {
    const result = await fetchIceServers({
      url: 'https://turn.example.workers.dev',
      getToken: async () => 'id-token',
      fetchImpl: vi
        .fn()
        .mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ iceServers: [{ urls: 'stun:x' }], expiresAt: 500 }),
        }) as unknown as typeof fetch,
      now: () => 1000,
    })
    expect(result.source).toBe('stun-fallback')
    expect(result.warning).toMatch(/expired/i)
  })

  it('validates ICE server shapes', () => {
    expect(sanitizeIceServers(null)).toBeNull()
    expect(sanitizeIceServers([])).toBeNull()
    expect(sanitizeIceServers([{ urls: '' }])).toBeNull()
    expect(sanitizeIceServers([{ urls: ['turn:x'] }, { nope: true }])).toBeNull()
    expect(sanitizeIceServers([{ urls: ['stun:x'], username: 5 }])).toEqual([{ urls: ['stun:x'] }])
  })
})

describe('PeerManager signaling', () => {
  it('the smaller uid initiates and sends an offer with local tracks', async () => {
    const { manager, sendSignal } = makeManager('alice')
    const stream = makeStream()
    manager.setLocalStream(stream)
    manager.syncPeers(['bob'])

    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith({ from: 'alice', to: 'bob', type: 'offer', sdp: 'offer-sdp' })
    })
    const pc = lastPc()
    expect(pc.senders).toHaveLength(2)
    expect(pc.localDescription).toEqual({ type: 'offer', sdp: 'offer-sdp' })
  })

  it('the larger uid waits, then answers an offer with local tracks attached', async () => {
    const { manager, sendSignal } = makeManager('bob')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['alice'])
    await Promise.resolve()
    expect(sendSignal).not.toHaveBeenCalled()

    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'remote-offer' })
    expect(sendSignal).toHaveBeenCalledWith({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    const pc = lastPc()
    expect(pc.remoteDescription).toEqual({ type: 'offer', sdp: 'remote-offer' })
    expect(pc.localDescription).toEqual({ type: 'answer', sdp: 'answer-sdp' })
    expect(pc.senders).toHaveLength(2)
  })

  it('queues ICE candidates that arrive before the remote description', async () => {
    const { manager } = makeManager('alice')
    manager.syncPeers(['bob'])
    const pc = lastPc()
    await vi.waitFor(() => expect(pc.signalingState).toBe('have-local-offer'))
    const candidate = { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 }

    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'candidate', candidate: JSON.stringify(candidate) })
    expect(pc.addedCandidates).toHaveLength(0)

    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    expect(pc.addedCandidates).toEqual([candidate])
  })

  it('adds candidates directly once the remote description is set', async () => {
    const { manager } = makeManager('alice')
    manager.syncPeers(['bob'])
    const pc = lastPc()
    await vi.waitFor(() => expect(pc.signalingState).toBe('have-local-offer'))
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })

    const candidate = { candidate: 'candidate:2', sdpMid: '0', sdpMLineIndex: 0 }
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'candidate', candidate: JSON.stringify(candidate) })
    expect(pc.addedCandidates).toEqual([candidate])
  })

  it('rejects malformed candidates and candidate errors without throwing', async () => {
    const { manager, errors } = makeManager('alice')
    manager.syncPeers(['bob'])
    const pc = lastPc()
    await vi.waitFor(() => expect(pc.signalingState).toBe('have-local-offer'))
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })

    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'candidate', candidate: 'not-json' })
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'candidate', candidate: '{"nope":1}' })
    expect(errors.filter((message) => /invalid ICE candidate/.test(message))).toHaveLength(2)

    pc.failAddCandidate = true
    await manager.handleSignal({
      from: 'bob',
      to: 'alice',
      type: 'candidate',
      candidate: JSON.stringify({ candidate: 'candidate:3', sdpMid: '0', sdpMLineIndex: 0 }),
    })
    expect(errors.some((message) => /Could not add an ICE candidate/.test(message))).toBe(false)
  })

  it('ignores offers and answers without SDP, own signals, and unknown peers', async () => {
    const { manager, sendSignal, errors } = makeManager('alice')
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    sendSignal.mockClear()

    await manager.handleSignal({ from: 'alice', to: 'alice', type: 'offer', sdp: 'x' })
    await manager.handleSignal({ from: 'carol', to: 'alice', type: 'offer', sdp: 'x' })
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'offer' })
    expect(sendSignal).not.toHaveBeenCalled()
    expect(errors.some((message) => /without SDP/.test(message))).toBe(true)
    expect(FakeRTCPeerConnection.instances).toHaveLength(1)
  })

  it('ignores a stale answer when no local offer is pending', async () => {
    const { manager } = makeManager('bob')
    manager.syncPeers(['alice'])
    const pc = lastPc()
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'answer', sdp: 'stale' })
    expect(pc.remoteDescription).toBeNull()
  })

  it('sends local ICE candidates and logs only their type', async () => {
    const { manager, sendSignal, iceTypes } = makeManager('alice')
    manager.syncPeers(['bob'])
    const pc = lastPc()
    pc.emitCandidate({ candidate: 'candidate:relay 1 udp 1 1.2.3.4 3478 typ relay', type: 'relay', sdpMid: '0', sdpMLineIndex: 0 })

    expect(iceTypes).toEqual([['bob', 'relay']])
    expect(sendSignal).toHaveBeenCalledWith({
      from: 'alice',
      to: 'bob',
      type: 'candidate',
      candidate: JSON.stringify({
        candidate: 'candidate:relay 1 udp 1 1.2.3.4 3478 typ relay',
        sdpMid: '0',
        sdpMLineIndex: 0,
        usernameFragment: undefined,
      }),
    })
  })

  it('reports a rejected signaling write and keeps running', async () => {
    const sendSignal = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }))
      .mockResolvedValue(undefined)
    const { manager, errors } = makeManager('alice', sendSignal)
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])

    await vi.waitFor(() => {
      expect(errors.some((message) => /Could not start the connection/.test(message))).toBe(true)
    })
    expect(manager.peerIds()).toEqual(['bob'])
  })

  it('renders remote tracks into one stream per peer', async () => {
    const { manager, remoteStreams } = makeManager('bob')
    manager.syncPeers(['alice'])
    const pc = lastPc()
    const remoteVideo = new FakeTrack('video')
    const remoteAudio = new FakeTrack('audio')

    pc.emitTrack(remoteVideo)
    pc.emitTrack(remoteAudio)
    pc.emitTrack(remoteVideo)

    const stream = remoteStreams.get('alice')
    expect(stream).toBeTruthy()
    expect(stream?.getTracks()).toEqual([remoteVideo, remoteAudio] as unknown as MediaStreamTrack[])
  })

  it('replaces the outgoing video track, for example when screen sharing starts', async () => {
    const { manager } = makeManager('alice')
    const camera = new FakeTrack('video')
    const audio = new FakeTrack('audio')
    manager.setLocalStream(makeStream([camera, audio]))
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(lastPc().senders).toHaveLength(2))

    const screen = new FakeTrack('video')
    await manager.replaceTrack('video', screen as unknown as MediaStreamTrack)
    const pc = lastPc()
    const videoSender = pc.senders.find((sender) => sender.track?.kind === 'video')
    expect(videoSender?.replaced).toEqual([screen])
    expect(videoSender?.track).toBe(screen)

    await manager.replaceTrack('video', camera as unknown as MediaStreamTrack)
    expect(videoSender?.track).toBe(camera)
  })

  it('adds a missing track kind later and renegotiates', async () => {
    const { manager, sendSignal } = makeManager('bob')
    manager.syncPeers(['alice'])
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'remote-offer' })
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'answer', sdp: 'ignored-for-answer-state' })
    sendSignal.mockClear()

    const camera = new FakeTrack('video')
    manager.setLocalStream(makeStream([camera]))
    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith(
        expect.objectContaining({ from: 'bob', to: 'alice', type: 'offer' }),
      )
    })
  })

  it('restarts ICE on failed connections as the initiator, up to three times', async () => {
    const { manager, sendSignal, errors } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const pc = lastPc()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    sendSignal.mockClear()

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      pc.emitConnectionState('failed')
      await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(attempt))
      expect(pc.offers[pc.offers.length - 1]).toEqual({ iceRestart: true })
      await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    }
    pc.emitConnectionState('failed')
    await Promise.resolve()
    expect(sendSignal).toHaveBeenCalledTimes(3)
    expect(errors.some((message) => /failed after several retries/.test(message))).toBe(true)
  })

  it('clears the restart counter after a successful connection', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const pc = lastPc()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    pc.emitConnectionState('failed')
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(2))
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    pc.emitConnectionState('connected')
    sendSignal.mockClear()
    pc.emitConnectionState('failed')
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
  })

  it('applies refreshed ICE servers and renegotiates with an ICE restart', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const pc = lastPc()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    sendSignal.mockClear()

    const newServers: RTCIceServer[] = [{ urls: 'turn:new.example:3478', username: 'u2', credential: 'c2' }]
    manager.applyIceServers(newServers, true)

    expect(pc.iceConfigurationUpdates).toEqual([{ iceServers: newServers }])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    expect(pc.offers[pc.offers.length - 1]).toEqual({ iceRestart: true })
  })

  it('does not touch connections when ICE servers refresh without renegotiation', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const pc = lastPc()
    const newServers: RTCIceServer[] = [{ urls: 'turn:new.example:3478' }]
    manager.applyIceServers(newServers, false)
    expect(pc.iceConfigurationUpdates).toHaveLength(0)
    expect(sendSignal).toHaveBeenCalledTimes(1)
  })

  it('closes peer connections for participants who leave and reports streams removed', async () => {
    const { manager, removed, states } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob', 'carol'])
    await vi.waitFor(() => expect(manager.peerIds()).toHaveLength(2))
    const [bobPc, carolPc] = FakeRTCPeerConnection.instances
    bobPc.emitConnectionState('connected')
    expect(states).toContainEqual(['bob', 'connected'])

    manager.syncPeers(['carol'])
    expect(bobPc.closed).toBe(true)
    expect(carolPc.closed).toBe(false)
    expect(removed).toEqual(['bob'])
    expect(manager.peerIds()).toEqual(['carol'])
  })

  it('cleans up every connection, handler, and stream on closeAll', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob', 'carol'])
    await vi.waitFor(() => expect(manager.peerIds()).toHaveLength(2))
    const pcs = [...FakeRTCPeerConnection.instances]

    manager.closeAll()

    for (const pc of pcs) {
      expect(pc.closed).toBe(true)
      expect(pc.onicecandidate).toBeNull()
      expect(pc.ontrack).toBeNull()
      expect(pc.onconnectionstatechange).toBeNull()
    }
    expect(manager.peerIds()).toEqual([])
    expect(manager.isClosed()).toBe(true)
    expect(() => manager.closeAll()).not.toThrow()

    sendSignal.mockClear()
    manager.syncPeers(['dave'])
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'offer', sdp: 'late' })
    await manager.replaceTrack('video', new FakeTrack('video') as unknown as MediaStreamTrack)
    expect(sendSignal).not.toHaveBeenCalled()
    expect(FakeRTCPeerConnection.instances).toHaveLength(2)
  })

  it('buffers signals from a peer that is not active yet and applies them after syncPeers', async () => {
    const { manager, sendSignal } = makeManager('bob')
    manager.setLocalStream(makeStream())
    manager.syncPeers([])
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'early-offer' })
    expect(sendSignal).not.toHaveBeenCalled()

    manager.syncPeers(['alice'])
    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    })
  })

  it('initiator adds a new video track and renegotiates even without a local stream', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    sendSignal.mockClear()

    const screen = new FakeTrack('video')
    await manager.replaceTrack('video', screen as unknown as MediaStreamTrack)
    expect(lastPc().senders).toHaveLength(1)
    expect(sendSignal).toHaveBeenCalledWith(expect.objectContaining({ from: 'alice', to: 'bob', type: 'offer' }))
  })

  it('renegotiates after the first answer when the microphone arrived while the first offer was in flight', async () => {
    const { manager, sendSignal } = makeManager('alice')
    // The initiator connects before it has its camera/microphone stream.
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    expect(lastPc().senders).toHaveLength(0)

    // The mic stream arrives while the first offer has no answer yet.
    manager.setLocalStream(makeStream())
    await vi.waitFor(() => expect(lastPc().senders).toHaveLength(2))
    expect(sendSignal).toHaveBeenCalledTimes(1)

    sendSignal.mockClear()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith(expect.objectContaining({ from: 'alice', to: 'bob', type: 'offer' }))
    })
  })

  it('resolves offer glare: the larger uid rolls back and answers, the smaller uid ignores the other offer', async () => {
    const alice = makeManager('alice')
    const bob = makeManager('bob')
    alice.manager.setLocalStream(makeStream())
    alice.manager.syncPeers(['bob'])
    bob.manager.syncPeers(['alice'])
    // Bob adds media after the peer exists, so both sides send an offer.
    bob.manager.setLocalStream(makeStream())
    await vi.waitFor(() => {
      expect(alice.sendSignal).toHaveBeenCalledWith(expect.objectContaining({ type: 'offer' }))
      expect(bob.sendSignal).toHaveBeenCalledWith(expect.objectContaining({ type: 'offer' }))
    })
    const aliceOffer = alice.sendSignal.mock.calls.find(([signal]) => signal.type === 'offer')?.[0]
    const bobOffer = bob.sendSignal.mock.calls.find(([signal]) => signal.type === 'offer')?.[0]
    expect(aliceOffer?.sdp).toBeTruthy()
    expect(bobOffer?.sdp).toBeTruthy()

    // Polite side (bob) rolls back its offer and answers alice's offer.
    bob.sendSignal.mockClear()
    await bob.manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: aliceOffer?.sdp })
    expect(bob.sendSignal).toHaveBeenCalledWith({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })

    // Impolite side (alice) ignores bob's colliding offer.
    alice.sendSignal.mockClear()
    await alice.manager.handleSignal({ from: 'bob', to: 'alice', type: 'offer', sdp: bobOffer?.sdp })
    expect(alice.sendSignal).not.toHaveBeenCalled()
  })

  it('rebuilds the connection when an offer from a reconnected peer cannot be applied', async () => {
    const { manager, sendSignal, errors } = makeManager('bob')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['alice'])
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'old-offer' })
    const oldPc = lastPc()
    expect(oldPc.remoteDescription).toEqual({ type: 'offer', sdp: 'old-offer' })
    sendSignal.mockClear()

    // Alice reconnected with a new connection; the old one rejects her offer.
    oldPc.failNextRemoteOffer = true
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'new-offer' })

    expect(oldPc.closed).toBe(true)
    expect(FakeRTCPeerConnection.instances).toHaveLength(2)
    expect(lastPc().remoteDescription).toEqual({ type: 'offer', sdp: 'new-offer' })
    expect(sendSignal).toHaveBeenCalledWith({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    expect(errors.some((message) => /Failed to apply/.test(message))).toBe(false)
  })

  it('rebuilds the connection when an offer comes from a new remote connection (ufrag change)', async () => {
    const { manager, sendSignal, errors } = makeManager('bob')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['alice'])
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'v=0\r\na=ice-ufrag:old' })
    const oldPc = lastPc()
    sendSignal.mockClear()

    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'v=0\r\na=ice-ufrag:new' })

    expect(oldPc.closed).toBe(true)
    expect(FakeRTCPeerConnection.instances).toHaveLength(2)
    expect(lastPc().remoteDescription).toEqual({ type: 'offer', sdp: 'v=0\r\na=ice-ufrag:new' })
    expect(sendSignal).toHaveBeenCalledWith({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    expect(errors.some((message) => /Failed to apply/.test(message))).toBe(false)
  })

  it('drops ICE candidates from an old connection without an error banner', async () => {
    const { manager, errors } = makeManager('bob')
    manager.syncPeers(['alice'])
    await manager.handleSignal({ from: 'alice', to: 'bob', type: 'offer', sdp: 'v=0\r\na=ice-ufrag:new' })
    const pc = lastPc()
    await manager.handleSignal({
      from: 'alice',
      to: 'bob',
      type: 'candidate',
      candidate: JSON.stringify({ candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'old' }),
    })
    expect(pc.addedCandidates).toHaveLength(0)
    expect(errors).toEqual([])
  })

  it('restarts ICE after the connection stays disconnected for the grace time', async () => {
    const { manager, sendSignal } = makeManager('alice', undefined, { disconnectGraceMs: 5 })
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const pc = lastPc()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    sendSignal.mockClear()

    pc.emitConnectionState('disconnected')
    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith(expect.objectContaining({ from: 'alice', to: 'bob', type: 'offer' }))
    })
    expect(pc.offers[pc.offers.length - 1]).toEqual({ iceRestart: true })
  })

  it('reconnectAll rebuilds every peer connection and sends a fresh offer', async () => {
    const { manager, sendSignal } = makeManager('alice')
    manager.setLocalStream(makeStream())
    manager.syncPeers(['bob'])
    await vi.waitFor(() => expect(sendSignal).toHaveBeenCalledTimes(1))
    const oldPc = lastPc()
    await manager.handleSignal({ from: 'bob', to: 'alice', type: 'answer', sdp: 'answer-sdp' })
    sendSignal.mockClear()

    manager.reconnectAll()

    expect(oldPc.closed).toBe(true)
    expect(FakeRTCPeerConnection.instances).toHaveLength(2)
    await vi.waitFor(() => {
      expect(sendSignal).toHaveBeenCalledWith(expect.objectContaining({ from: 'alice', to: 'bob', type: 'offer' }))
    })
  })

  it('ignores a signaling message from a peer that is not in the room', async () => {
    const { manager, sendSignal } = makeManager('bob')
    manager.syncPeers(['alice'])
    sendSignal.mockClear()
    await manager.handleSignal({ from: 'mallory', to: 'bob', type: 'offer', sdp: 'evil' })
    expect(sendSignal).not.toHaveBeenCalled()
    expect(manager.peerIds()).toEqual(['alice'])
  })
})

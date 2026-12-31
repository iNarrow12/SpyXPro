import { describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/firebase', () => ({
  getFirebaseAuth: vi.fn(() => ({ currentUser: null })),
}))

import {
  ApiError,
  approveParticipant,
  createRoom,
  describeApiError,
  getApiBaseUrl,
  joinRoom,
  deletePermanentRoom,
  listActiveRooms,
  listPermanentRooms,
  rejoinRoom,
  resolveRoom,
  updateRoomSettings,
  type ApiDeps,
} from './api'

const baseUrl = 'https://worker.example/api/v1'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function makeDeps(response: Response): { deps: ApiDeps; fetchMock: ReturnType<typeof vi.fn> } {
  const fetchMock = vi.fn(async () => response)
  return {
    deps: { token: 'test-token', fetchImpl: fetchMock as unknown as typeof fetch, baseUrl },
    fetchMock,
  }
}

function callArgs(fetchMock: ReturnType<typeof vi.fn>) {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
  return { url, init, body: init.body ? JSON.parse(String(init.body)) : undefined }
}

describe('API base URL', () => {
  it('uses VITE_API_BASE_URL and strips trailing slashes', () => {
    expect(getApiBaseUrl({ VITE_API_BASE_URL: 'https://worker.example/api/v1///' })).toBe(
      'https://worker.example/api/v1',
    )
  })

  it('derives the API URL from the TURN Worker URL when needed', () => {
    expect(
      getApiBaseUrl({ VITE_TURN_CONFIG_URL: 'https://turn-worker.example.workers.dev/turn-credentials' }),
    ).toBe('https://turn-worker.example.workers.dev/api/v1')
    expect(getApiBaseUrl({})).toBe('')
  })
})

describe('authenticated API requests', () => {
  it('lists active rooms with the Bearer token', async () => {
    const { deps, fetchMock } = makeDeps(jsonResponse({ success: true, rooms: [] }))
    const result = await listActiveRooms(deps)
    expect(result.rooms).toEqual([])
    const { url, init } = callArgs(fetchMock)
    expect(url).toBe(`${baseUrl}/rooms/active`)
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-token')
  })

  it('passes resolve query parameters', async () => {
    const { deps, fetchMock } = makeDeps(
      jsonResponse({ success: true, resolvedBy: 'permanentName', roomId: 'abc12345', room: {} }),
    )
    await resolveRoom({ name: 'Studio' }, deps)
    const { url } = callArgs(fetchMock)
    expect(url).toBe(`${baseUrl}/rooms/resolve?name=Studio`)
  })

  it('creates a web room and joins with the expected bodies', async () => {
    const joined = {
      success: true,
      roomId: 'room-1',
      participantId: 'alice',
      role: 'host',
      status: 'joined',
      room: { roomId: 'room-1', displayName: 'Meeting', type: 'temporary', requiresPassword: false, status: 'active' },
    }
    const createdDeps = makeDeps(jsonResponse(joined))
    await createRoom({ title: 'Standup', type: 'permanent', permanentName: 'Studio', password: 'secret' }, createdDeps.deps)
    expect(callArgs(createdDeps.fetchMock).body).toMatchObject({
      title: 'Standup',
      type: 'permanent',
      permanentName: 'Studio',
      password: 'secret',
      clientType: 'web',
    })

    const joinDeps = makeDeps(jsonResponse(joined))
    await joinRoom({ roomId: 'room-1', password: 'secret', displayName: 'Alice' }, joinDeps.deps)
    const joinCall = callArgs(joinDeps.fetchMock)
    expect(joinCall.url).toBe(`${baseUrl}/rooms/join`)
    expect(joinCall.body).toEqual({
      roomId: 'room-1',
      password: 'secret',
      displayName: 'Alice',
      clientType: 'web',
    })
  })

  it('calls rejoin, settings, approve, lists, and leaves', async () => {
    const ok = jsonResponse({ success: true })
    const rejoin = makeDeps(ok)
    await rejoinRoom({ roomId: 'room-1', displayName: 'A' }, rejoin.deps)
    expect(callArgs(rejoin.fetchMock).url).toBe(`${baseUrl}/rooms/rejoin`)

    const settings = makeDeps(ok)
    await updateRoomSettings({ roomId: 'room-1', password: null, disconnectTimeoutSeconds: 120 }, settings.deps)
    expect(callArgs(settings.fetchMock).body).toEqual({
      roomId: 'room-1',
      password: null,
      disconnectTimeoutSeconds: 120,
      clientType: 'web',
    })

    const approve = makeDeps(ok)
    await approveParticipant('room-1', 'uid-2', approve.deps)
    expect(callArgs(approve.fetchMock).url).toBe(`${baseUrl}/rooms/participants/approve`)
    expect(callArgs(approve.fetchMock).body).toEqual({ roomId: 'room-1', uid: 'uid-2', clientType: 'web' })

    const permanentList = makeDeps(jsonResponse({ success: true, permanentRooms: [] }))
    await listPermanentRooms(permanentList.deps)
    expect(callArgs(permanentList.fetchMock).url).toBe(`${baseUrl}/rooms/permanent`)

    const permanentDelete = makeDeps(jsonResponse({ success: true, permanentName: 'Studio', deleted: true }))
    await deletePermanentRoom('Studio', permanentDelete.deps)
    expect(callArgs(permanentDelete.fetchMock).url).toBe(`${baseUrl}/rooms/permanent/delete`)
    expect(callArgs(permanentDelete.fetchMock).body).toEqual({ permanentName: 'Studio', clientType: 'web' })
  })

  it('does not call fetch without a token', async () => {
    const fetchMock = vi.fn()
    await expect(
      listActiveRooms({ token: null, fetchImpl: fetchMock as unknown as typeof fetch, baseUrl }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('error handling', () => {
  it('turns a JSON error envelope into an ApiError with code and message', async () => {
    const { deps } = makeDeps(
      jsonResponse(
        {
          success: false,
          error: { code: 'INVALID_ROOM_PASSWORD', message: 'The supplied room password is incorrect.' },
        },
        403,
      ),
    )
    const error = await listActiveRooms(deps).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 403,
      code: 'INVALID_ROOM_PASSWORD',
      message: 'The supplied room password is incorrect.',
    })
    expect(describeApiError(error)).toBe('The supplied room password is incorrect.')
  })

  it('maps network failures to NETWORK_ERROR', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('offline')
    })
    const error = await listActiveRooms({
      token: 't',
      fetchImpl: fetchMock as unknown as typeof fetch,
      baseUrl,
    }).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('NETWORK_ERROR')
  })

  it('maps common error codes to readable messages', () => {
    expect(describeApiError(new ApiError(403, 'ROOM_LOCKED', 'locked'))).toMatch(/locked/)
    expect(describeApiError(new ApiError(409, 'ROOM_FULL', 'full'))).toMatch(/full/)
    expect(describeApiError(new ApiError(409, 'ROOM_NOT_STARTED', 'not started'))).toMatch(/not started/)
    expect(describeApiError(new ApiError(410, 'ROOM_ENDED', 'ended'))).toMatch(/ended/)
    expect(describeApiError(new ApiError(429, 'RATE_LIMITED', 'slow down'))).toMatch(/Too many attempts/)
    expect(describeApiError(new ApiError(403, 'SESSION_REVOKED', 'removed'))).toMatch(/removed/)
    expect(describeApiError(new ApiError(503, 'SERVICE_UNAVAILABLE', 'The room API is not configured.'))).toMatch(
      /not configured/,
    )
  })
})

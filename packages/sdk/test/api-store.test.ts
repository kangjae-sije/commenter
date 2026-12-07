import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiStore, DENIED_KEY, subOf } from '../src/api-store.ts'
import { StoreError } from '../src/store.ts'
import { fakeApi, jwt, reply, sseStream, type Call } from './fake-api.ts'

const API = 'https://api.test'
const TOKEN_KEY = 'accessToken'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

function make(onReset = vi.fn()) {
  return { store: createApiStore({ apiUrl: `${API}/`, project: 'f', tokenKey: TOKEN_KEY, onReset }), onReset }
}

const status = async (p: Promise<unknown>): Promise<number> => {
  try {
    await p
    return -1
  } catch (e) {
    expect(e).toBeInstanceOf(StoreError)
    return (e as StoreError).status
  }
}

/** 교환마다 c1, c2, ... 토큰을 주고 나머지는 handler에 맡긴다. */
function api(handler: (c: Call) => Response | Promise<Response> = () => reply(200, [])) {
  let n = 0
  return fakeApi((c) => (c.path === '/auth/exchange' ? reply(200, { token: `c${++n}`, hmacKey: 'k', userId: 'u1' }) : handler(c)))
}

describe('ERP 토큰', () => {
  it('payload의 sub만 읽고, 없거나 못 읽으면 undefined', () => {
    expect(subOf(jwt('user-1'))).toBe('user-1')
    expect(jwt('~~~')).toContain('-') // base64url(+ → -, 패딩 없음)도 읽힌다
    expect(subOf(jwt('~~~'))).toBe('~~~')
    expect(subOf(null)).toBeUndefined()
    expect(subOf('not-a-jwt')).toBeUndefined()
    expect(subOf(`e30.${btoa('{}')}.s`)).toBeUndefined()
  })
})

describe('API 저장소: 교환(T4)', () => {
  it('ERP 토큰으로 교환하고 이후 요청은 commenter 토큰을 쓴다', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = api(() => reply(200, { count: 3 }))
    const { store } = make()
    expect(await store.exchange()).toEqual({ userId: 'u1', hmacKey: 'k' })
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/auth/exchange', auth: `Bearer ${jwt('A')}`, body: { project: 'f' } })
    expect(await store.unreadCount()).toBe(3)
    expect(calls[1]).toMatchObject({ method: 'GET', path: '/unread-count', auth: 'Bearer c1' })
  })

  it('401이면 그때의 ERP 토큰으로 한 번만 다시 교환해 재시도한다(동시 401도 교환 하나)', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = api((c) => (c.auth === 'Bearer c1' ? reply(401) : reply(200, { count: 1 })))
    const { store, onReset } = make()
    await store.exchange()
    expect(await Promise.all([store.unreadCount(), store.unreadCount()])).toEqual([1, 1])
    expect(calls.filter((c) => c.path === '/auth/exchange')).toHaveLength(2)
    expect(calls.filter((c) => c.auth === 'Bearer c2')).toHaveLength(2)
    expect(onReset).not.toHaveBeenCalled()
  })

  it('다시 교환한 토큰도 401이면 더 바꾸지 않고 401을 던진다', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = api(() => reply(401))
    const { store } = make()
    await store.exchange()
    expect(await status(store.unreadCount())).toBe(401)
    expect(calls.filter((c) => c.path === '/auth/exchange')).toHaveLength(2)
    expect(calls.filter((c) => c.path === '/unread-count')).toHaveLength(2)
  })

  it('다시 교환이 403이면 sub를 적고 세션을 버린다(onReset)', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    let n = 0
    fakeApi((c) => (c.path === '/auth/exchange' ? (n++ ? reply(403) : reply(200, { token: 'c1', hmacKey: 'k', userId: 'u1' })) : reply(401)))
    const { store, onReset } = make()
    await store.exchange()
    expect(await status(store.unreadCount())).toBe(403)
    expect(sessionStorage.getItem(DENIED_KEY)).toBe('A')
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  it('403을 받은 sub는 이 탭 세션 동안 다시 교환하지 않고, sub가 바뀌면 다시 교환한다(D15)', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = fakeApi(() => reply(403, { statusCode: 403, message: 'not a member' }))
    expect(await status(make().store.exchange())).toBe(403)
    expect(sessionStorage.getItem(DENIED_KEY)).toBe('A')
    expect(await status(make().store.exchange())).toBe(403)
    expect(calls).toHaveLength(1)
    localStorage.setItem(TOKEN_KEY, jwt('B'))
    await status(make().store.exchange())
    expect(calls).toHaveLength(2)
    expect(calls[1]!.auth).toBe(`Bearer ${jwt('B')}`)
  })

  it('ERP 토큰이 없으면 요청 없이 401', async () => {
    const calls = api()
    expect(await status(make().store.exchange())).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('계정 전환: 요청 직전 sub가 바뀌었거나 토큰이 없어졌으면 보내지 않고 onReset(4-1)', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = api()
    const { store, onReset } = make()
    await store.exchange()
    localStorage.setItem(TOKEN_KEY, jwt('B'))
    expect(await status(store.createComment('t1', { body: 'hi', clientOpId: crypto.randomUUID() }))).toBe(401)
    localStorage.removeItem(TOKEN_KEY)
    expect(await status(store.deleteComment('c1'))).toBe(401)
    expect(onReset).toHaveBeenCalledTimes(2)
    expect(calls.map((c) => c.path)).toEqual(['/auth/exchange'])
  })
})

describe('API 저장소: 요청과 상태 코드', () => {
  it('경로·메서드·본문은 API 표 그대로', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const calls = api((c) => (c.path.endsWith('/read') ? reply(204) : reply(c.method === 'POST' && c.path === '/threads' ? 201 : 200, c.path.startsWith('/threads?') ? { items: [] } : {})))
    const { store } = make()
    await store.exchange()
    await store.queryThreads([{ screenKey: '/orders?tab=a&b', recordId: '7' }])
    await store.listThreads({ status: 'open', mine: true, cursor: 'x/1' })
    await store.listThreads({ mine: false })
    await store.updateThread('t 1', { status: 'resolved' })
    await store.markRead('t1')
    await store.updateComment('c1', { body: 'x' })
    await store.deleteComment('c1')
    await store.members('김 민')
    expect(calls.slice(1).map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /threads/query',
      'GET /threads?status=open&mine=true&cursor=x%2F1',
      'GET /threads',
      'PATCH /threads/t%201',
      'POST /threads/t1/read',
      'PATCH /comments/c1',
      'DELETE /comments/c1',
      'GET /members?q=%EA%B9%80+%EB%AF%BC',
    ])
    expect(calls[1]!.body).toEqual([{ screenKey: '/orders?tab=a&b', recordId: '7' }])
    expect(calls[4]!.body).toEqual({ status: 'resolved' })
  })

  it('실패는 StoreError(status): 네트워크 0, 5xx·409·413·404 그대로, 오류 본문 message를 싣는다', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    const codes = [503, 409, 413, 404]
    let i = 0
    api(() => {
      if (i === codes.length) throw new TypeError('Failed to fetch')
      const s = codes[i++]!
      return reply(s, { statusCode: s, message: `m${s}` })
    })
    const { store } = make()
    await store.exchange()
    for (const s of codes) {
      const e = await store.createComment('t1', { body: 'x', clientOpId: crypto.randomUUID() }).catch((x: unknown) => x)
      expect(e).toBeInstanceOf(StoreError)
      expect(e).toMatchObject({ status: s, message: `m${s}` })
    }
    expect(await status(store.unreadCount())).toBe(0)
  })

  it('2xx인데 JSON이 아니면 StoreError(0)(오류 격리 횟수에 들지 않는다)', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    api(() => new Response('<html>', { status: 200 }))
    const { store } = make()
    await store.exchange()
    expect(await status(store.unreadCount())).toBe(0)
  })
})

describe('API 저장소: SSE', () => {
  it('이벤트를 구독자에게 넘기고, 다시 붙으면 다시 조회하라고 알린다. 마지막 구독을 끊으면 연결을 닫는다', async () => {
    localStorage.setItem(TOKEN_KEY, jwt('A'))
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const streams: ReturnType<typeof sseStream>[] = []
    const calls = api((c) => {
      const s = sseStream(c.signal)
      streams.push(s)
      return s.response
    })
    const { store } = make()
    await store.exchange()
    const got: [string, string | undefined][] = []
    const off = store.subscribe((e, id) => got.push([e, id]))
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    expect(calls[1]).toMatchObject({ method: 'GET', path: '/events', auth: 'Bearer c1' })
    streams[0]!.push('event: comment.created\ndata: {"threadId":"t1"}\n\n')
    await vi.waitFor(() => expect(got).toEqual([['comment.created', 't1']]))
    streams[0]!.close() // 서버가 끊음(JWT 만료 등) → 1초 뒤 다시 붙고 다시 조회
    await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 })
    await vi.waitFor(() => expect(got.at(-1)).toEqual(['thread.updated', undefined]))
    off()
    expect(calls.at(-1)!.signal!.aborted).toBe(true)
  })
})

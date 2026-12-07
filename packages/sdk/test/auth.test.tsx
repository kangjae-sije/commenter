import type { Comment, Thread } from '@commenter/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DENIED_KEY } from '../src/api-store.ts'
import { startApi } from '../src/auth.ts'
import { fakeApi, jwt, reply, sseStream, type Call } from './fake-api.ts'

const opts = { project: 'f', tokenKey: 'accessToken', apiUrl: 'https://api.test' }
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

const hosts = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-commenter-host]')]
const $ = <T extends Element = HTMLElement>(id: string): T | null =>
  hosts()[0]?.shadowRoot?.querySelector<T>(`[data-testid="${id}"]`) ?? null

async function until<T>(fn: () => T | null | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100))
const click = (el: Element, x = 0, y = 0): boolean =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y }))
const focusWindow = (): boolean => window.dispatchEvent(new FocusEvent('focus'))
const tokenChanged = (): boolean => window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }))

function boot(): void {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  localStorage.setItem('i18nextLng', 'ko')
  cleanups.push(startApi(opts))
}

/** ERP sub마다 commenter 토큰 c-<sub>, userId u-<sub>. 403 목록의 sub는 거절. SSE는 열어 둔다. extra가 먼저 답할 수 있다. */
function server(denied: string[] = [], extra: (c: Call) => Response | undefined | Promise<Response | undefined> = () => undefined) {
  const streams: { auth: string | null; signal: AbortSignal }[] = []
  const calls = fakeApi(async (c) => {
    const r = await extra(c)
    if (r) return r
    if (c.path === '/auth/exchange') {
      const sub = JSON.parse(atob(c.auth!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))).sub as string
      return denied.includes(sub) ? reply(403) : reply(200, { token: `c-${sub}`, hmacKey: 'k', userId: `u-${sub}` })
    }
    if (c.path.startsWith('/members')) return reply(200, [])
    if (c.path === '/unread-count') return reply(200, { count: 0 })
    if (c.path === '/threads/query') return reply(200, [])
    if (c.path.startsWith('/threads?')) return reply(200, { items: [] })
    if (c.path === '/events') {
      streams.push({ auth: c.auth, signal: c.signal! })
      return sseStream(c.signal).response
    }
    return reply(404)
  })
  return { calls, streams, exchanges: () => calls.filter((c) => c.path === '/auth/exchange') }
}

/** 대상 고르기로 새 스레드 초안을 열고 본문을 친다. */
async function draft(text: string): Promise<HTMLTextAreaElement> {
  const erp = document.createElement('div')
  erp.innerHTML = '<button id="b" style="margin:100px">Approve</button>'
  document.body.append(erp)
  cleanups.push(() => erp.remove())
  click(await until(() => $('commenter-toggle')))
  click(await until(() => $('commenter-new')))
  await until(() => $('commenter-pick-banner'))
  const r = erp.querySelector('#b')!.getBoundingClientRect()
  click(erp.querySelector('#b')!, r.x + 3, r.y + 3)
  const input = await until(() => $<HTMLTextAreaElement>('commenter-input'))
  input.value = text
  input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
  await until(() => !$<HTMLButtonElement>('commenter-post')!.disabled)
  return input
}

describe('API 모드 수명(T4)', () => {
  it('ERP 토큰이 없으면 UI 없이 기다렸다가, 창 포커스 때 토큰이 있으면 교환하고 띄운다', async () => {
    const api = server()
    boot()
    await settle()
    expect(hosts()).toHaveLength(0)
    expect(api.calls).toHaveLength(0)
    localStorage.setItem('accessToken', jwt('A'))
    focusWindow()
    await until(() => $('commenter-toggle'))
    expect(api.exchanges()).toHaveLength(1)
    await until(() => api.streams.length)
    expect(api.streams[0]!.auth).toBe('Bearer c-A')
    focusWindow() // 같은 sub면 다시 교환하지 않는다
    await settle()
    expect(api.exchanges()).toHaveLength(1)
  })

  it('403: UI를 그리지 않고 sub를 적는다. 포커스해도 다시 교환하지 않고, sub가 바뀌면 다시 교환한다(D15)', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    const api = server(['A'])
    boot()
    await until(() => api.exchanges().length === 1 && hosts().length === 0)
    expect(sessionStorage.getItem(DENIED_KEY)).toBe('A')
    focusWindow()
    tokenChanged()
    await settle()
    expect(api.exchanges()).toHaveLength(1)
    expect(hosts()).toHaveLength(0)
    localStorage.setItem('accessToken', jwt('B'))
    focusWindow()
    await until(() => $('commenter-toggle'))
    expect(api.exchanges().map((c) => c.auth)).toEqual([`Bearer ${jwt('A')}`, `Bearer ${jwt('B')}`])
  })

  it('계정 전환(storage 이벤트): UI·초안·SSE를 모두 버리고 새 sub로 다시 교환해 새 토큰만 쓴다(4-1)', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    const api = server()
    boot()
    await draft('A가 쓰던 초안')
    const oldHost = hosts()[0]
    await until(() => api.streams.length === 1)
    const before = api.calls.length

    localStorage.setItem('accessToken', jwt('B'))
    tokenChanged()
    expect(hosts()).not.toContain(oldHost) // 동기로 뗀다: 초안·스레드 캐시는 UI와 함께 사라진다
    await until(() => api.streams[0]!.signal.aborted) // 구독 해제는 Preact 11 useEffect 정리라 다음 프레임
    await until(() => $('commenter-toggle'))
    await until(() => api.streams.length === 2)
    expect(api.streams[1]!.auth).toBe('Bearer c-B')
    expect(hosts()).toHaveLength(1)
    expect(hosts()[0]!.shadowRoot!.textContent).not.toContain('A가 쓰던 초안')
    expect($('commenter-input')).toBeNull()
    const after = api.calls.slice(before)
    expect(after[0]).toMatchObject({ path: '/auth/exchange', auth: `Bearer ${jwt('B')}` })
    expect(after.slice(1).every((c) => c.auth === 'Bearer c-B')).toBe(true)
  })

  it('토큰이 없어지면(로그아웃) UI를 떼고, 쓰기 직전에 sub가 바뀐 것을 알면 보내지 않고 새 sub로 다시 시작한다', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    const api = server()
    boot()
    const input = await draft('보내지 않을 초안')
    localStorage.setItem('accessToken', jwt('B')) // 같은 탭의 쓰기는 storage 이벤트가 오지 않는다
    click($('commenter-post')!)
    await until(() => !input.isConnected && $('commenter-toggle'))
    expect(api.calls.some((c) => c.path === '/threads')).toBe(false)
    expect(api.exchanges().at(-1)!.auth).toBe(`Bearer ${jwt('B')}`)

    localStorage.removeItem('accessToken')
    focusWindow()
    expect(hosts()).toHaveLength(0)
  })

  it('등록이 5xx면 본문을 남기고 "다시 시도"는 같은 clientOpId로 한 번만 등록한다. SSE 이벤트가 오면 안 읽음 수를 다시 받는다', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    let posts = 0
    const thread: Thread = {
      id: 't1',
      screenKey: '/',
      scope: 'screen',
      anchor: { v: 2 },
      context: {},
      status: 'open',
      askedOutside: false,
      createdById: 'u-A',
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      commentCount: 1,
      unread: false,
      preview: 'keep me',
    }
    const comment: Comment = { id: 'c1', threadId: 't1', authorId: 'u-A', kind: 'text', body: 'keep me', mentions: [], createdAt: thread.createdAt }
    let sse: ReturnType<typeof sseStream> | undefined
    const api = server([], (c) => {
      if (c.path === '/threads' && c.method === 'POST') return posts++ ? reply(201, { thread, comment }) : reply(503, { statusCode: 503, message: 'down' })
      if (c.path === '/threads/t1/comments') return reply(200, { comments: [comment] })
      if (c.path === '/threads/t1/read') return reply(204)
      if (c.path === '/events') return (sse = sseStream(c.signal)).response
      return undefined
    })
    boot()
    const input = await draft('keep me')
    click($('commenter-post')!)
    const retry = await until(() => $('commenter-retry'))
    expect(input.value).toBe('keep me')
    click(retry)
    await until(() => $('commenter-comment')?.textContent?.includes('keep me'))
    const creates = api.calls.filter((c) => c.path === '/threads' && c.method === 'POST')
    expect(creates).toHaveLength(2)
    expect((creates[0]!.body as { clientOpId: string }).clientOpId).toBe((creates[1]!.body as { clientOpId: string }).clientOpId)

    const unread = (): number => api.calls.filter((c) => c.path === '/unread-count').length
    const n = unread()
    sse!.push('event: comment.created\ndata: {"threadId":"t1"}\n\n')
    await until(() => unread() > n)
  })

  it('교환 중 로그아웃 → 같은 sub로 다시 로그인: 늦게 온 첫 교환은 UI·SSE를 만들지 않고 둘째 세션만 산다(L3)', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    let release!: () => void
    const first = new Promise<void>((r) => (release = r))
    let n = 0
    const api = server([], async (c) => {
      if (c.path !== '/auth/exchange' || n++) return undefined
      await first
      return reply(200, { token: 'c-old', hmacKey: 'k', userId: 'u-A' })
    })
    boot()
    await until(() => api.exchanges().length === 1)
    localStorage.removeItem('accessToken')
    tokenChanged()
    localStorage.setItem('accessToken', jwt('A'))
    tokenChanged()
    await until(() => $('commenter-toggle'))
    await until(() => api.streams.length === 1)
    release()
    await settle()
    await settle()
    expect(hosts()).toHaveLength(1)
    expect(api.streams.map((s) => s.auth)).toEqual(['Bearer c-A'])
    expect(api.calls.some((c) => c.auth === 'Bearer c-old')).toBe(false)
  })

  it('구성원 목록은 맵에 없는 작성자가 보일 때만 다시 읽고, 읽는 중에 이벤트가 더 와도 한 번이다', async () => {
    localStorage.setItem('accessToken', jwt('A'))
    const A = { id: 'u-A', name: 'Minji', orgName: 'F', role: 'client' }
    const X = { id: 'u-X', name: 'Xavier', orgName: 'Vendor', role: 'vendor' }
    let known = [A]
    let hold = Promise.resolve()
    let showX = false
    let sse: ReturnType<typeof sseStream> | undefined
    const now = new Date().toISOString()
    const api = server([], async (c) => {
      if (c.path.startsWith('/members')) {
        await hold
        return reply(200, known)
      }
      if (c.path === '/threads/query') {
        const screenKey = (c.body as { screenKey: string }[])[0]!.screenKey
        const th: Thread = { id: 'tx', screenKey, scope: 'screen', anchor: { v: 2 }, context: {}, status: 'open', askedOutside: false, createdById: 'u-X', createdAt: now, lastActivityAt: now, commentCount: 1, unread: false, preview: 'hi' }
        return reply(200, showX ? [th] : [])
      }
      if (c.path === '/events') return (sse = sseStream(c.signal)).response
      return undefined
    })
    const count = (path: string): number => api.calls.filter((c) => c.path.startsWith(path)).length
    const event = (): void => sse!.push('event: thread.updated\ndata: {"threadId":"tx"}\n\n')
    boot()
    click(await until(() => $('commenter-toggle'))) // 댓글 모드: 보이는 화면을 조회한다
    await until(() => sse && count('/threads/query'))
    const unread = count('/unread-count')
    event()
    await until(() => count('/unread-count') > unread)
    await settle()
    expect(count('/members')).toBe(1) // 아는 사람뿐이면 이벤트마다 다시 읽지 않는다

    let release!: () => void
    hold = new Promise((r) => (release = r))
    known = [A, X]
    showX = true
    event()
    await until(() => count('/members') === 2)
    event()
    await settle()
    event()
    await settle()
    expect(count('/members')).toBe(2) // 읽는 중이면 합친다
    release()
    await until(() => $('commenter-list-item')?.textContent?.includes('Xavier'))
    event()
    await settle()
    expect(count('/members')).toBe(2)
  })
})

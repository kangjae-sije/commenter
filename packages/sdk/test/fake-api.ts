import { vi } from 'vitest'

export type Call = { method: string; path: string; auth: string | null; body: unknown; signal?: AbortSignal }

/** 테스트용 ERP JWT(서명 없음). SDK는 payload의 sub만 읽는다. */
export const jwt = (sub: string): string =>
  ['e30', btoa(JSON.stringify({ sub, typ: 'access' })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'), 'sig'].join('.')

export const reply = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** 열린 SSE 응답. push로 보내고 close로 끝낸다. 요청이 abort되면 실제 fetch처럼 본문 읽기가 실패한다. */
export function sseStream(signal?: AbortSignal) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) })
  const enc = new TextEncoder()
  signal?.addEventListener('abort', () => {
    try {
      ctl.error(new DOMException('aborted', 'AbortError'))
    } catch {
      // 이미 닫힘
    }
  })
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    push: (text: string) => ctl.enqueue(enc.encode(text)),
    close: () => ctl.close(),
  }
}

/** 전역 fetch를 바꿔 /v1 호출을 route로 돌린다. 호출 기록을 돌려준다. afterEach에서 vi.unstubAllGlobals(). */
export function fakeApi(route: (c: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const u = new URL(url)
    const c: Call = {
      method: init.method ?? 'GET',
      path: u.pathname.replace(/^\/v1/, '') + u.search,
      auth: new Headers(init.headers).get('authorization'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      ...(init.signal ? { signal: init.signal } : {}),
    }
    calls.push(c)
    return route(c)
  })
  return calls
}

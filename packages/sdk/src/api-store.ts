import type {
  Comment,
  CommentListResponse,
  CreateThreadResponse,
  ErrorResponse,
  ExchangeResponse,
  Member,
  SseEvent,
  Thread,
  ThreadListResponse,
  UnreadCountResponse,
} from '@commenter/contracts'
import { connectEvents } from './sse.ts'
import { StoreError, type Store } from './store.ts'

/** 403을 받은 ERP 토큰의 sub(D15). 이 탭 세션 동안 같은 sub로는 다시 교환하지 않는다. */
export const DENIED_KEY = 'commenter:denied'

export const isDenied = (sub: string): boolean => sessionStorage.getItem(DENIED_KEY) === sub

/** ERP JWT payload의 sub. 서명은 보지 않는다(교환 때 API가 검증한다). 토큰이 없거나 못 읽으면 undefined. */
export function subOf(token: string | null): string | undefined {
  try {
    const { sub } = JSON.parse(atob(token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }
    return typeof sub === 'string' && sub ? sub : undefined
  } catch {
    return undefined
  }
}

export type ApiStoreOptions = {
  apiUrl: string
  project: string
  /** ERP 액세스 토큰이 든 localStorage 키. */
  tokenKey: string
  /** 세션을 버려야 한다: 계정이 바뀌었거나(4-1) 다시 교환이 401·403으로 거절됐다. 받은 쪽이 UI까지 모두 떼고 다시 시작한다. */
  onReset: () => void
}

/**
 * /v1 fetch 저장소(T4). commenter 토큰은 이 인스턴스 메모리에만 있다(HMAC 키는 교환 응답으로 엔진에 바로 넘긴다).
 * 요청마다 ERP 토큰의 sub가 교환 때와 같은지 보고, 401이면 그때의 ERP 토큰으로 한 번만 다시 교환해 재시도한다.
 * 실패는 StoreError(status, 네트워크는 0)로 던진다. UI는 본문을 남기고 "다시 시도"를 보여준다.
 */
export function createApiStore(o: ApiStoreOptions): Store {
  const base = `${o.apiUrl.replace(/\/+$/, '')}/v1`
  const listeners = new Set<(event: SseEvent, threadId?: string) => void>()
  let sub: string | undefined
  let token: string | undefined
  let renewing: Promise<unknown> | undefined
  let stopEvents: (() => void) | undefined

  /** fetch 한 번. 네트워크 실패는 StoreError(0), 2xx가 아니면 StoreError(status, 응답 message). */
  async function http(path: string, bearer: string, init: RequestInit = {}): Promise<Response> {
    let res: Response
    try {
      res = await fetch(base + path, {
        ...init,
        headers: { authorization: `Bearer ${bearer}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      })
    } catch (e) {
      throw new StoreError(0, String(e))
    }
    if (res.ok) return res
    const body = (await res.json().catch(() => null)) as ErrorResponse | null
    throw new StoreError(res.status, body?.message)
  }

  async function exchange(): Promise<ExchangeResponse> {
    const erp = localStorage.getItem(o.tokenKey)
    const s = subOf(erp)
    if (!s) throw new StoreError(401, 'no ERP token')
    if (isDenied(s)) throw new StoreError(403)
    try {
      const res = await http('/auth/exchange', erp!, { method: 'POST', body: JSON.stringify({ project: o.project }) })
      const r = (await res.json()) as ExchangeResponse
      sub = s
      token = r.token
      return r
    } catch (e) {
      if (e instanceof StoreError && e.status === 403) sessionStorage.setItem(DENIED_KEY, s)
      throw e
    }
  }

  /** 계정 전환(4-1): ERP 토큰이 없어졌거나 sub가 바뀌었으면 다른 사람의 토큰으로 보내지 않고 세션을 버린다. */
  function checkAccount(): void {
    if (subOf(localStorage.getItem(o.tokenKey)) === sub) return
    o.onReset()
    throw new StoreError(401, 'account changed')
  }

  async function send(path: string, init?: RequestInit): Promise<Response> {
    if (!token) throw new StoreError(401, 'not exchanged')
    checkAccount()
    const used = token
    try {
      return await http(path, used, init)
    } catch (e) {
      if (!(e instanceof StoreError) || e.status !== 401) throw e
    }
    checkAccount()
    if (token === used) {
      // 동시에 받은 401은 같은 교환 하나를 기다린다
      renewing ??= exchange()
        .catch((e: unknown) => {
          if (e instanceof StoreError && (e.status === 401 || e.status === 403)) o.onReset()
          throw e
        })
        .finally(() => (renewing = undefined))
      await renewing
    }
    return http(path, token, init)
  }

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await send(path, init)
    return (await res.json().catch(() => Promise.reject(new StoreError(0, 'bad response')))) as T
  }

  const body = (data: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(data) })
  const id = encodeURIComponent

  const emit = (event: SseEvent, threadId?: string): void => {
    for (const cb of [...listeners]) cb(event, threadId)
  }

  return {
    async exchange() {
      const { userId, hmacKey } = await exchange()
      return { userId, hmacKey }
    },
    queryThreads: (contexts) => json<Thread[]>('/threads/query', body(contexts)),
    listThreads: ({ status, mine, cursor }) => {
      const q = new URLSearchParams()
      if (status) q.set('status', status)
      if (mine) q.set('mine', 'true')
      if (cursor) q.set('cursor', cursor)
      return json<ThreadListResponse>(`/threads?${q}`)
    },
    createThread: (req) => json<CreateThreadResponse>('/threads', body(req)),
    updateThread: (threadId, req) => json<Thread>(`/threads/${id(threadId)}`, body(req, 'PATCH')),
    listComments: (threadId) => json<CommentListResponse>(`/threads/${id(threadId)}/comments`),
    createComment: (threadId, req) => json<Comment>(`/threads/${id(threadId)}/comments`, body(req)),
    updateComment: (commentId, req) => json<Comment>(`/comments/${id(commentId)}`, body(req, 'PATCH')),
    deleteComment: (commentId) => json<Comment>(`/comments/${id(commentId)}`, { method: 'DELETE' }),
    markRead: async (threadId) => void (await send(`/threads/${id(threadId)}/read`, { method: 'POST' })),
    unreadCount: async () => (await json<UnreadCountResponse>('/unread-count')).count,
    members: (q) => json<Member[]>(`/members?${new URLSearchParams({ q })}`),
    subscribe(cb) {
      listeners.add(cb)
      stopEvents ??= connectEvents({
        open: (signal) => send('/events', { signal }),
        onEvent: emit,
        onReconnect: () => emit('thread.updated'),
      })
      return () => {
        listeners.delete(cb)
        if (listeners.size) return
        stopEvents?.()
        stopEvents = undefined
      }
    },
  }
}

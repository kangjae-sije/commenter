import type {
  Comment,
  CreateCommentRequest,
  CreateThreadRequest,
  ScreenContext,
  SseEvent,
  Thread,
} from '@commenter/contracts'

export type Member = { id: string; name: string; orgName: string; role: 'client' | 'vendor' }

/**
 * 스레드 + 첫 댓글 앞부분(핀 aria-label "댓글: 작성자, 본문 앞부분"과 목록에 쓴다).
 * contracts의 ThreadSchema에는 없다: W3에서 API 응답에 넣을지 정해야 한다.
 */
export type ThreadItem = Thread & { preview: string }

export type ListFilter = { status?: 'open' | 'resolved'; mine?: boolean; cursor?: string }

/**
 * API 표(/v1)를 그대로 옮긴 데이터 경계. W2는 메모리 구현, W3는 fetch 구현으로 바꾼다.
 * 실패는 StoreError(status 0 = 네트워크)로 던진다.
 */
export interface Store {
  /** POST /auth/exchange. W3에서 ERP 토큰 → commenter 토큰 교환(T4)이 여기 들어간다. */
  exchange(): Promise<{ userId: string; hmacKey: string }>
  /** POST /threads/query (최대 5개). */
  queryThreads(contexts: ScreenContext[]): Promise<ThreadItem[]>
  /** GET /threads?status=&mine=&cursor= */
  listThreads(filter: ListFilter): Promise<{ items: ThreadItem[]; next?: string }>
  /** POST /threads. 같은 clientOpId면 처음 만든 것을 돌려준다. */
  createThread(req: CreateThreadRequest): Promise<{ thread: ThreadItem; comment: Comment }>
  /** PATCH /threads/:id (확정·재개, 구성원 누구나 D26). */
  updateThread(id: string, req: { status: Thread['status'] }): Promise<ThreadItem>
  /** GET /threads/:id/comments. lastReadAt은 새 댓글 배경(new_BG)용으로 contracts에 없는 값이다. */
  listComments(threadId: string): Promise<{ comments: Comment[]; lastReadAt?: string }>
  /** POST /threads/:id/comments. 확정된 스레드면 409. */
  createComment(threadId: string, req: CreateCommentRequest): Promise<Comment>
  /** PATCH /comments/:id (작성자만). */
  updateComment(id: string, req: { body: string }): Promise<Comment>
  /** DELETE /comments/:id (작성자만, 본문·멘션을 비우고 deletedAt). */
  deleteComment(id: string): Promise<Comment>
  /** POST /threads/:id/read */
  markRead(threadId: string): Promise<void>
  /** GET /unread-count */
  unreadCount(): Promise<number>
  /** GET /members?q= */
  members(q: string): Promise<Member[]>
  /** GET /events (SSE). 이벤트가 오면 SDK가 보이는 화면과 안 읽음 수를 다시 조회한다. */
  subscribe(cb: (event: SseEvent, threadId?: string) => void): () => void
}

export class StoreError extends Error {
  constructor(
    readonly status: number,
    message = `store error ${status}`,
  ) {
    super(message)
  }
}

/** 멘션 토큰 `@[이름](userId)`. */
export const MENTION = /@\[([^\]\n]{1,80})\]\(([\w-]{1,64})\)/g

/** UUID v4. crypto.randomUUID는 보안 컨텍스트(https)에서만 있어 http dev 호스트를 위해 직접 만든다. */
export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

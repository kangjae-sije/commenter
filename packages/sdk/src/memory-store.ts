import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { Comment, SseEvent, Thread } from '@commenter/contracts'
import { MENTION, StoreError, uuid, type Member, type Store, type ThreadItem } from './store.ts'

/** 쓰기 실패 흉내(E2E용): 'down'이면 쓰기 전에 503, 'lost'면 쓰고 나서 응답 유실(status 0). */
export const FAIL_KEY = 'commenter:mem:fail'
/** W2 현재 사용자 선택: 구성원 id(m1~m4). 없으면 m1, 모르는 값이면 403(구성원 아님 → UI 없음). */
export const USER_KEY = 'commenter:mem:user'
const PAGE = 50
const HMAC_KEY = 'w2-memory-hmac-key'

type StoredThread = Omit<Thread, 'commentCount' | 'unread' | 'preview'>
type Db = { threads: StoredThread[]; comments: Comment[]; reads: Record<string, Record<string, string>> }

export type MemoryStoreOptions = { project: string; storage?: Storage; win?: Window }

/** W2 가짜 구성원. 고객사 배지는 프로젝트 키(F·GT·GL), 개발사는 Vendor. */
export function fakeMembers(project: string): Member[] {
  const org = project.toUpperCase()
  return [
    { id: 'm1', name: '김민지', orgName: org, role: 'client' },
    { id: 'm2', name: '박서준', orgName: org, role: 'client' },
    { id: 'm3', name: '이도윤', orgName: 'Vendor', role: 'vendor' },
    { id: 'm4', name: '최유나', orgName: 'Vendor', role: 'vendor' },
  ]
}

/**
 * localStorage에 저장하는 메모리 저장소. 같은 origin의 탭·iframe이 같은 데이터를 본다(다른 탭 변경은 storage 이벤트).
 * 현재 사용자는 localStorage[USER_KEY]로 고른다. ERP 토큰(tokenKey)은 W3 교환(T4)에서 쓴다.
 * shortcut: 탭 간 동시 쓰기는 잠금 없이 마지막 쓰기가 이긴다. W3 API로 바꾸면 사라진다.
 */
export function createMemoryStore(options: MemoryStoreOptions): Store {
  const storage = options.storage ?? localStorage
  const win = options.win ?? window
  const key = `commenter:mem:v1:${options.project}`
  const members = fakeMembers(options.project)
  const listeners = new Set<(event: SseEvent, threadId?: string) => void>()
  let me: string | undefined

  const load = (): Db => {
    try {
      const db = JSON.parse(storage.getItem(key) ?? 'null') as Db | null
      if (db?.threads && db.comments && db.reads) return db
    } catch {
      // 깨진 값이면 비운다
    }
    return { threads: [], comments: [], reads: {} }
  }
  const save = (db: Db): void => storage.setItem(key, JSON.stringify(db))
  const now = (): string => new Date().toISOString()
  const fault = (): string | null => storage.getItem(FAIL_KEY)
  const emit = (event: SseEvent, threadId?: string): void => {
    for (const cb of [...listeners]) cb(event, threadId)
  }

  function user(): string {
    if (!me) throw new StoreError(401)
    return me
  }

  /** 쓰기 한 번: 실패 흉내 → 읽기 → 바꾸기 → 저장 → 응답 유실 흉내. */
  function write<T>(fn: (db: Db, uid: string) => T): T {
    const uid = user()
    if (fault() === 'down') throw new StoreError(503)
    const db = load()
    const result = fn(db, uid)
    save(db)
    if (fault() === 'lost') throw new StoreError(0, 'response lost')
    return result
  }

  function thread(db: Db, id: string): StoredThread {
    const t = db.threads.find((x) => x.id === id)
    if (!t) throw new StoreError(404)
    return t
  }

  function ownComment(db: Db, id: string, uid: string): Comment {
    const c = db.comments.find((x) => x.id === id)
    if (!c) throw new StoreError(404)
    if (c.authorId !== uid || c.kind !== 'text') throw new StoreError(403)
    if (c.deletedAt) throw new StoreError(404)
    if (thread(db, c.threadId).status === 'resolved') throw new StoreError(409) // 확정된 스레드는 재개 전까지 읽기 전용(D26)
    return c
  }

  function checkBody(body: string): void {
    if (!body.trim() || body.length > 5000) throw new StoreError(400)
  }

  /** 본문의 멘션 토큰 중 구성원인 userId만 남긴다. */
  function mentionsOf(body: string): string[] {
    const ids = new Set<string>()
    for (const m of body.matchAll(MENTION)) if (members.some((x) => x.id === m[2])) ids.add(m[2]!)
    return [...ids]
  }

  function view(db: Db, t: StoredThread, uid: string): ThreadItem {
    const comments = db.comments.filter((c) => c.threadId === t.id)
    const texts = comments.filter((c) => c.kind === 'text')
    const involved = t.createdById === uid || comments.some((c) => c.authorId === uid || c.mentions.includes(uid))
    const read = db.reads[uid]?.[t.id]
    return {
      ...t,
      commentCount: texts.filter((c) => !c.deletedAt).length,
      unread: involved && (!read || t.lastActivityAt > read),
      preview: (texts[0]?.body ?? '').slice(0, 80),
    }
  }

  function touch(db: Db, t: StoredThread, uid: string, at: string): void {
    t.lastActivityAt = at
    ;(db.reads[uid] ??= {})[t.id] = at // 내가 만들거나 쓰면 내 읽음도 그 시각으로(같은 트랜잭션)
  }

  function addComment(db: Db, threadId: string, uid: string, kind: Comment['kind'], body: string, clientOpId?: string): Comment {
    const c: Comment = {
      id: uuid(),
      threadId,
      authorId: uid,
      kind,
      body,
      mentions: kind === 'text' ? mentionsOf(body) : [],
      ...(clientOpId ? { clientOpId } : {}),
      createdAt: now(),
    }
    db.comments.push(c)
    return c
  }

  const byOp = (db: Db, uid: string, clientOpId: string): Comment | undefined =>
    db.comments.find((c) => c.authorId === uid && c.clientOpId === clientOpId)

  const onStorage = (e: StorageEvent): void => {
    if (e.key === key) emit('thread.updated')
  }

  return {
    async exchange() {
      const id = storage.getItem(USER_KEY)
      const member = id ? members.find((m) => m.id === id) : members[0]
      if (!member) throw new StoreError(403)
      me = member.id
      return { userId: member.id, hmacKey: HMAC_KEY }
    },

    async queryThreads(contexts) {
      if (!contexts.length || contexts.length > 5) throw new StoreError(400)
      const uid = user()
      const db = load()
      return db.threads
        .filter((t) => contexts.some((c) => c.screenKey === t.screenKey && (!t.recordKey || t.recordKey === c.recordId)))
        .map((t) => view(db, t, uid))
    },

    async listThreads({ status, mine, cursor }) {
      const uid = user()
      const db = load()
      const all = db.threads
        .map((t) => view(db, t, uid))
        .filter((t) => !status || t.status === status)
        .filter((t) => !mine || t.createdById === uid || db.comments.some((c) => c.threadId === t.id && c.authorId === uid))
        .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1))
      const start = Number(cursor) || 0
      const items = all.slice(start, start + PAGE)
      return start + PAGE < all.length ? { items, next: String(start + PAGE) } : { items }
    },

    async createThread(req) {
      checkBody(req.body)
      if (new TextEncoder().encode(JSON.stringify(req.anchor)).length > ANCHOR_LIMITS.anchorBytes) throw new StoreError(413)
      const result = write((db, uid) => {
        const prev = byOp(db, uid, req.clientOpId)
        if (prev) return { thread: view(db, thread(db, prev.threadId), uid), comment: prev, created: false }
        const at = now()
        const t: StoredThread = {
          id: uuid(),
          screenKey: req.anchor.screen.key,
          ...(req.anchor.screen.title ? { screenTitle: req.anchor.screen.title } : {}),
          scope: req.anchor.scope,
          ...(req.recordKey ? { recordKey: req.recordKey } : {}),
          anchor: req.anchor,
          context: req.context,
          status: 'open',
          askedOutside: false,
          createdById: uid,
          createdAt: at,
          lastActivityAt: at,
        }
        db.threads.push(t)
        const comment = addComment(db, t.id, uid, 'text', req.body, req.clientOpId)
        touch(db, t, uid, comment.createdAt)
        return { thread: view(db, t, uid), comment, created: true }
      })
      if (result.created) emit('thread.created', result.thread.id)
      return { thread: result.thread, comment: result.comment }
    },

    async updateThread(id, { status, askedOutside }) {
      if (!status && askedOutside === undefined) throw new StoreError(400)
      const result = write((db, uid) => {
        const t = thread(db, id)
        if (askedOutside !== undefined && members.find((m) => m.id === uid)?.role !== 'vendor') throw new StoreError(403) // D22
        let changed = false
        if (status && t.status !== status) {
          const c = addComment(db, id, uid, status === 'resolved' ? 'confirmed' : 'reopened', '')
          t.status = status
          if (status === 'resolved') {
            t.resolvedById = uid
            t.resolvedAt = c.createdAt
          } else {
            delete t.resolvedById
            delete t.resolvedAt
          }
          touch(db, t, uid, c.createdAt)
          changed = true
        }
        // 표시만 바꾼다: API처럼 lastActivityAt(안 읽음)은 그대로
        if (askedOutside !== undefined && t.askedOutside !== askedOutside) {
          t.askedOutside = askedOutside
          changed = true
        }
        return { item: view(db, t, uid), changed }
      })
      if (result.changed) emit('thread.updated', id)
      return result.item
    },

    async listComments(threadId) {
      const uid = user()
      const db = load()
      thread(db, threadId)
      const read = db.reads[uid]?.[threadId]
      return { comments: db.comments.filter((c) => c.threadId === threadId), ...(read ? { lastReadAt: read } : {}) }
    },

    async createComment(threadId, req) {
      checkBody(req.body)
      const result = write((db, uid) => {
        const t = thread(db, threadId)
        const prev = byOp(db, uid, req.clientOpId)
        if (prev) return { comment: prev, created: false }
        if (t.status === 'resolved') throw new StoreError(409)
        const comment = addComment(db, threadId, uid, 'text', req.body, req.clientOpId)
        touch(db, t, uid, comment.createdAt)
        return { comment, created: true }
      })
      if (result.created) emit('comment.created', threadId)
      return result.comment
    },

    async updateComment(id, { body }) {
      checkBody(body)
      const c = write((db, uid) => {
        const c = ownComment(db, id, uid)
        c.body = body
        c.mentions = mentionsOf(body)
        c.editedAt = now()
        return c
      })
      emit('thread.updated', c.threadId)
      return c
    },

    async deleteComment(id) {
      const c = write((db, uid) => {
        const c = ownComment(db, id, uid)
        c.body = ''
        c.mentions = []
        c.deletedAt = now()
        return c
      })
      emit('thread.updated', c.threadId)
      return c
    },

    async markRead(threadId) {
      const uid = user()
      const db = load()
      const t = thread(db, threadId)
      const read = db.reads[uid]?.[threadId]
      if (read && read >= t.lastActivityAt) return // 바뀐 게 없으면 쓰지 않는다(탭 사이 storage 이벤트 핑퐁 방지)
      ;(db.reads[uid] ??= {})[threadId] = now()
      save(db)
    },

    async unreadCount() {
      const uid = user()
      const db = load()
      return db.threads.filter((t) => view(db, t, uid).unread).length
    },

    async members(q) {
      user()
      const s = q.trim().toLowerCase()
      return members.filter((m) => !s || m.name.toLowerCase().includes(s) || m.orgName.toLowerCase().includes(s))
    },

    subscribe(cb) {
      if (!listeners.size) win.addEventListener('storage', onStorage)
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
        if (!listeners.size) win.removeEventListener('storage', onStorage)
      }
    },
  }
}

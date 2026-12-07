import type { Anchor, CreateThreadRequest } from '@commenter/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStore, FAIL_KEY, USER_KEY } from '../src/memory-store.ts'
import { StoreError, uuid, type Store } from '../src/store.ts'


afterEach(() => localStorage.clear())

async function as(user: string, project = 'f'): Promise<Store> {
  localStorage.setItem(USER_KEY, user)
  const store = createMemoryStore({ project })
  await store.exchange()
  return store
}

function anchor(key: string, scope: 'screen' | 'record' = 'screen'): Anchor {
  return { v: 1, screen: { key, title: 'Orders' }, scope, target: { kind: 'element', el: { tag: 'button', attrs: {}, path: [], sibling: 0, text: 'Save' } }, offset: { x: 0.5, y: 0.5 } }
}

const req = (key: string, body = 'hello', extra: Partial<CreateThreadRequest> = {}): CreateThreadRequest => ({
  anchor: anchor(key),
  context: { screenTitle: 'Orders', targetText: 'Save' },
  body,
  clientOpId: uuid(),
  ...extra,
})

const status = async (p: Promise<unknown>): Promise<number> => {
  try {
    await p
    return -1
  } catch (e) {
    return (e as StoreError).status
  }
}

describe('메모리 저장소', () => {
  it('현재 사용자: USER_KEY 값의 구성원, 없으면 m1, 모르는 값이면 403', async () => {
    const store = createMemoryStore({ project: 'f' })
    expect((await store.exchange()).userId).toBe('m1')
    localStorage.setItem(USER_KEY, 'm3')
    expect((await store.exchange()).userId).toBe('m3')
    localStorage.setItem(USER_KEY, 'stranger')
    expect(await status(store.exchange())).toBe(403)
  })

  it('스레드 + 첫 댓글 생성, 같은 clientOpId는 처음 것을 돌려준다', async () => {
    const store = await as('m1')
    const r = req('/orders')
    const a = await store.createThread(r)
    const b = await store.createThread({ ...r, body: 'retry' })
    expect(b.thread.id).toBe(a.thread.id)
    expect(b.comment.id).toBe(a.comment.id)
    expect((await store.listThreads({})).items).toHaveLength(1)
    expect(a.thread).toMatchObject({ screenKey: '/orders', screenTitle: 'Orders', scope: 'screen', status: 'open', commentCount: 1, preview: 'hello' })
  })

  it('화면 컨텍스트로 조회: recordKey가 있으면 같은 recordId에서만', async () => {
    const store = await as('m1')
    await store.createThread(req('/orders'))
    await store.createThread(req('/orders/:id', 'A only', { anchor: anchor('/orders/:id', 'record'), recordKey: 'A' }))
    await store.createThread(req('/orders/:id', 'all records'))
    const a = await store.queryThreads([{ screenKey: '/orders/:id', recordId: 'A' }])
    const b = await store.queryThreads([{ screenKey: '/orders/:id', recordId: 'B' }])
    expect(a.map((t) => t.preview).sort()).toEqual(['A only', 'all records'])
    expect(b.map((t) => t.preview)).toEqual(['all records'])
    expect(await status(store.queryThreads([]))).toBe(400)
  })

  it('확정은 누구나(D26), 확정된 스레드에는 쓰기·수정 409, 재개하면 다시 된다', async () => {
    const m1 = await as('m1')
    const { thread, comment } = await m1.createThread(req('/orders'))
    const m3 = await as('m3')
    const resolved = await m3.updateThread(thread.id, { status: 'resolved' })
    expect(resolved).toMatchObject({ status: 'resolved', resolvedById: 'm3' })
    expect(await status(m3.createComment(thread.id, { body: 'late', clientOpId: uuid() }))).toBe(409)
    const m1again = await as('m1')
    expect(await status(m1again.updateComment(comment.id, { body: 'edit' }))).toBe(409)
    await m3.updateThread(thread.id, { status: 'open' })
    await m3.createComment(thread.id, { body: 'back', clientOpId: uuid() })
    const kinds = (await m3.listComments(thread.id)).comments.map((c) => c.kind)
    expect(kinds).toEqual(['text', 'confirmed', 'reopened', 'text'])
  })

  it('수정·삭제는 작성자만, 삭제는 본문·멘션을 비우고 deletedAt만 남긴다', async () => {
    const m1 = await as('m1')
    const { thread, comment } = await m1.createThread(req('/orders', 'hi @[이도윤](m3) and @[누구](nobody)'))
    expect(comment.mentions).toEqual(['m3']) // 구성원 userId만 남긴다
    const m2 = await as('m2')
    expect(await status(m2.updateComment(comment.id, { body: 'hack' }))).toBe(403)
    expect(await status(m2.deleteComment(comment.id))).toBe(403)
    const mine = await as('m1')
    const edited = await mine.updateComment(comment.id, { body: 'edited-body' })
    expect(edited.editedAt).toBeTruthy()
    const deleted = await mine.deleteComment(comment.id)
    expect(deleted).toMatchObject({ body: '', mentions: [] })
    expect(deleted.deletedAt).toBeTruthy()
    const stored = (await mine.listComments(thread.id)).comments[0]!
    expect(stored.body).toBe('')
    expect(JSON.stringify(localStorage)).not.toContain('edited-body')
  })

  it('안 읽음: 참여했거나 멘션된 스레드 중 마지막 활동이 내 읽음보다 뒤', async () => {
    const m1 = await as('m1')
    const { thread } = await m1.createThread(req('/orders', 'ping @[최유나](m4)'))
    expect(await m1.unreadCount()).toBe(0) // 내가 만들면 내 읽음도 올라간다
    const m4 = await as('m4')
    expect(await m4.unreadCount()).toBe(1) // 멘션됨
    const m2 = await as('m2')
    expect(await m2.unreadCount()).toBe(0) // 관계없음
    await new Promise((r) => setTimeout(r, 5))
    await m4.createComment(thread.id, { body: 'reply', clientOpId: uuid() })
    expect(await m4.unreadCount()).toBe(0)
    const m1again = await as('m1')
    expect(await m1again.unreadCount()).toBe(1)
    await m1again.markRead(thread.id)
    expect(await m1again.unreadCount()).toBe(0)
  })

  it('전체 목록: 상태·내 것 필터와 커서', async () => {
    const m1 = await as('m1')
    const ids: string[] = []
    for (let i = 0; i < 55; i++) ids.push((await m1.createThread(req(`/s${i}`))).thread.id)
    await m1.updateThread(ids[0]!, { status: 'resolved' })
    const first = await m1.listThreads({})
    expect(first.items).toHaveLength(50)
    const second = await m1.listThreads({ cursor: first.next! })
    expect(second.items).toHaveLength(5)
    expect(second.next).toBeUndefined()
    expect((await m1.listThreads({ status: 'resolved' })).items.map((t) => t.id)).toEqual([ids[0]])
    const m2 = await as('m2')
    expect((await m2.listThreads({ mine: true })).items).toHaveLength(0)
  })

  it('두 탭(인스턴스)이 같은 데이터를 보고, 다른 탭의 변경을 storage 이벤트로 알린다', async () => {
    const a = await as('m1')
    const b = createMemoryStore({ project: 'f' })
    await b.exchange()
    const seen = vi.fn()
    const off = b.subscribe(seen)
    await a.createThread(req('/orders'))
    expect((await b.listThreads({})).items).toHaveLength(1)
    window.dispatchEvent(new StorageEvent('storage', { key: 'commenter:mem:v1:f' })) // 다른 탭에서 온 것처럼
    expect(seen).toHaveBeenCalledWith('thread.updated', undefined)
    off()
    expect((await (await as('m1', 'gt')).listThreads({})).items).toHaveLength(0) // 프로젝트별로 나뉜다
  })

  it('실패 흉내: down이면 저장하지 않고 503, lost면 저장 후 0 → 같은 clientOpId로 다시 하면 스레드 1개', async () => {
    const store = await as('m1')
    const r = req('/orders')
    localStorage.setItem(FAIL_KEY, 'down')
    expect(await status(store.createThread(r))).toBe(503)
    expect((await store.listThreads({})).items).toHaveLength(0)
    localStorage.setItem(FAIL_KEY, 'lost')
    expect(await status(store.createThread(r))).toBe(0)
    localStorage.removeItem(FAIL_KEY)
    await store.createThread(r)
    expect((await store.listThreads({})).items).toHaveLength(1)
  })

  it('본문 검증: 빈 본문 400, 앵커 16KB 초과 413', async () => {
    const store = await as('m1')
    expect(await status(store.createThread(req('/orders', '   ')))).toBe(400)
    const big = anchor('/orders')
    ;(big.target as { el: { text: string } }).el.text = 'x'.repeat(17_000)
    expect(await status(store.createThread(req('/orders', 'ok', { anchor: big })))).toBe(413)
  })

  it('askedOutside: vendor만 켜고 끄며(client 403, 빈 요청 400), lastActivityAt은 그대로, 바뀔 때만 thread.updated(D22)', async () => {
    const client = await as('m1')
    const { thread } = await client.createThread(req('/a'))
    expect(await status(client.updateThread(thread.id, { askedOutside: true }))).toBe(403)
    expect(await status(client.updateThread(thread.id, {}))).toBe(400)
    const vendor = await as('m3')
    const events: [string, string | undefined][] = []
    const off = vendor.subscribe((e, id) => events.push([e, id]))
    const on = await vendor.updateThread(thread.id, { askedOutside: true })
    expect(on).toMatchObject({ askedOutside: true, status: 'open', lastActivityAt: thread.lastActivityAt })
    await vendor.updateThread(thread.id, { askedOutside: true })
    expect(events).toEqual([['thread.updated', thread.id]])
    expect((await vendor.updateThread(thread.id, { askedOutside: false })).askedOutside).toBe(false)
    expect((await client.listThreads({})).items[0]!.askedOutside).toBe(false)
    off()
  })
})

import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ANCHOR_LIMITS } from '@commenter/contracts'
import { EventBus, type BusEvent } from '../../src/events/event-bus.ts'
import { RetentionService } from '../../src/retention.service.ts'
import { ThreadsService } from '../../src/threads/threads.service.ts'
import { anchor, newThread, startHarness, waitFor, type Harness } from './harness.ts'

type Client = Awaited<ReturnType<Harness['login']>>
let h: Harness
let f: Awaited<ReturnType<Harness['project']>>
let gt: Awaited<ReturnType<Harness['project']>>
let a: Client
let b: Client
let c: Client
let v: Client
let g: Client
const events: BusEvent[] = []

beforeAll(async () => {
  h = await startHarness()
  f = await h.project('f')
  gt = await h.project('gt')
  for (const id of ['a', 'b', 'c']) await h.member(f, id, { org: 'F' })
  await h.member(f, 'v', { role: 'vendor', org: 'Vendor' })
  await h.member(f, 'never-logged-in')
  await h.member(gt, 'g', { org: 'GT' })
  ;[a, b, c, v, g] = await Promise.all([h.login(f, 'a'), h.login(f, 'b'), h.login(f, 'c'), h.login(f, 'v'), h.login(gt, 'g')])
  h.app.get(EventBus).subscribe(f.id, 'dev', (e) => events.push(e))
})
afterAll(() => h.stop())

const mention = (cl: Client, name = 'x') => `@[${name}](${cl.userId})`
const eventsFor = (threadId: string) => events.filter((e) => e.threadId === threadId)

describe('threads', () => {
  it('creates a thread with its first comment and returns preview, count and read state', async () => {
    const res = await a.call('POST', '/threads', newThread('주문 저장이 안 돼요'))
    expect(res.status).toBe(201)
    const { thread, comment } = res.body
    expect(thread).toMatchObject({
      screenKey: '/orders',
      screenTitle: '주문',
      scope: 'screen',
      status: 'open',
      askedOutside: false,
      createdById: a.userId,
      commentCount: 1,
      unread: false,
      preview: '주문 저장이 안 돼요',
      context: { targetText: '저장' },
    })
    expect(comment).toMatchObject({ threadId: thread.id, authorId: a.userId, kind: 'text', body: '주문 저장이 안 돼요', mentions: [] })
    await waitFor(() => eventsFor(thread.id).length === 1)
    expect(eventsFor(thread.id)[0]!.event).toBe('thread.created')
  })

  it('returns the first thread for a retried clientOpId: one row, one SSE event, one Slack call', async () => {
    const req = newThread('재시도')
    const first = await a.call('POST', '/threads', req)
    const second = await a.call('POST', '/threads', req)
    expect(second.status).toBe(201)
    expect(second.body.thread.id).toBe(first.body.thread.id)
    expect(second.body.comment.id).toBe(first.body.comment.id)
    expect(await h.prisma.thread.count({ where: { comments: { some: { clientOpId: req.clientOpId } } } })).toBe(1)
    await waitFor(() => h.slack.calls.some((t) => t.includes('재시도')))
    await new Promise((r) => setTimeout(r, 200))
    expect(h.slack.calls.filter((t) => t.includes('재시도'))).toHaveLength(1)
    expect(eventsFor(first.body.thread.id)).toHaveLength(1)
  })

  it('rolls back a racing duplicate as a whole: concurrent same clientOpId leaves one thread and one comment', async () => {
    const req = newThread('동시')
    const results = await Promise.all([a.call('POST', '/threads', req), a.call('POST', '/threads', req), a.call('POST', '/threads', req)])
    expect(results.map((r) => r.status)).toEqual([201, 201, 201])
    expect(new Set(results.map((r) => r.body.thread.id)).size).toBe(1)
    expect(await h.prisma.thread.count({ where: { projectId: f.id, comments: { some: { body: '동시' } } } })).toBe(1)
    expect(await h.prisma.comment.count({ where: { body: '동시' } })).toBe(1)
  })

  it('leaves neither thread nor comment when the transaction fails midway (comment insert hits the clientOpId unique)', async () => {
    const req = newThread('중간 실패')
    const first = await a.call('POST', '/threads', req)
    const before = await h.prisma.thread.count({ where: { projectId: f.id } })
    // 사전 조회를 한 번 놓치게 해 Thread insert 뒤 Comment insert가 유일 제약으로 실패하게 만든다
    const spy = vi.spyOn(ThreadsService.prototype as unknown as { byOp: () => Promise<null> }, 'byOp').mockResolvedValueOnce(null)
    const retry = await a.call('POST', '/threads', req)
    expect(spy).toHaveBeenCalledTimes(2) // 놓친 사전 조회 + 유일 제약 실패 뒤 다시 조회
    spy.mockRestore()
    expect(retry.status).toBe(201)
    expect(retry.body.thread.id).toBe(first.body.thread.id)
    expect(await h.prisma.thread.count({ where: { projectId: f.id } })).toBe(before)
    expect(await h.prisma.comment.count({ where: { body: '중간 실패' } })).toBe(1)
  })

  it('formats Slack messages as [KEY·env] screen › target — author: body', async () => {
    await a.call('POST', '/threads', newThread(`슬랙 ${mention(b, '박')} 확인`))
    await waitFor(() => h.slack.calls.some((t) => t.includes('슬랙')))
    expect(h.slack.calls.find((t) => t.includes('슬랙'))).toBe(`[${f.key.toUpperCase()}·dev] 주문 › 저장 — name-a: 슬랙 @박 확인`)
  })

  it('escapes Slack mrkdwn control characters in every interpolated value', async () => {
    const evil = await h.project('evil')
    await h.member(evil, 'mallory', { org: 'F' })
    const m = await h.login(evil, 'mallory')
    await h.prisma.user.update({ where: { id: m.userId }, data: { name: '<!here>' } })
    await m.call(
      'POST',
      '/threads',
      newThread('<!channel> urgent <https://evil.test/login|ERP 재로그인> & more', {
        anchor: anchor('/x', { screen: { key: '/x', title: '<@U123>' } }),
        context: { targetText: '<!everyone>' },
      }),
    )
    await waitFor(() => h.slack.calls.some((t) => t.includes('urgent')))
    const text = h.slack.calls.find((t) => t.includes('urgent'))!
    expect(text).not.toMatch(/[<>]/)
    expect(text).toBe(
      `[${evil.key.toUpperCase()}·dev] &lt;@U123&gt; › &lt;!everyone&gt; — &lt;!here&gt;: &lt;!channel&gt; urgent &lt;https://evil.test/login|ERP 재로그인&gt; &amp; more`,
    )
  })

  it('answers 201 even when the Slack webhook fails or hangs', async () => {
    const { body: created } = await a.call('POST', '/threads', newThread('웹훅 장애'))
    const id = created.thread.id
    for (const mode of ['error', 'hang'] as const) {
      h.slack.state.mode = mode
      const started = Date.now()
      const res = await a.call('POST', `/threads/${id}/comments`, { body: `${mode} ${mention(b)}`, clientOpId: randomUUID() })
      expect(res.status).toBe(201)
      expect(Date.now() - started).toBeLessThan(400)
      await waitFor(() => h.slack.calls.some((t) => t.includes(mode)))
    }
    h.slack.state.mode = 'ok'
  })

  it('rejects anchors over 16KB with 413 and malformed bodies with 400', async () => {
    const big = anchor()
    big.screen.title = 'x'.repeat(ANCHOR_LIMITS.context)
    const huge = { ...big, target: { kind: 'element', el: { tag: 'div', attrs: {}, path: [], sibling: 0 } }, pad: 'x'.repeat(ANCHOR_LIMITS.anchorBytes) }
    expect((await a.call('POST', '/threads', { ...newThread(), anchor: huge })).status).toBe(413)
    const bad = await a.call('POST', '/threads', { ...newThread(), clientOpId: 'nope' })
    expect(bad.status).toBe(400)
    expect(bad.body.issues[0].path).toEqual(['clientOpId'])
    expect((await a.call('POST', '/threads', newThread(''))).status).toBe(400)
    expect((await a.call('POST', '/threads', newThread('x'.repeat(5001)))).status).toBe(400)
  })

  it('queries by screen key and keeps record threads on their record', async () => {
    const key = `/orders/:id-${randomUUID()}`
    const screen = await a.call('POST', '/threads', newThread('화면', { anchor: anchor(key) }))
    const rec1 = await a.call('POST', '/threads', newThread('레코드1', { anchor: anchor(key, { scope: 'record' }), recordKey: '1' }))
    const q = async (recordId?: string) =>
      ((await b.call('POST', '/threads/query', [{ screenKey: key, ...(recordId ? { recordId } : {}) }])).body as { id: string }[]).map((t) => t.id)
    expect(await q('1')).toEqual([screen.body.thread.id, rec1.body.thread.id])
    expect(await q('2')).toEqual([screen.body.thread.id])
    expect(await q()).toEqual([screen.body.thread.id])
    expect((await b.call('POST', '/threads/query', [])).status).toBe(400)
    expect((await b.call('POST', '/threads/query', Array(6).fill({ screenKey: key }))).status).toBe(400)
  })

  it('isolates projects: another project token gets 404 and never sees the thread', async () => {
    const { body } = await a.call('POST', '/threads', newThread('F 전용'))
    const id = body.thread.id
    expect((await g.call('GET', `/threads/${id}/comments`)).status).toBe(404)
    expect((await g.call('POST', `/threads/${id}/comments`, { body: '침입', clientOpId: randomUUID() })).status).toBe(404)
    expect((await g.call('PATCH', `/threads/${id}`, { status: 'resolved' })).status).toBe(404)
    expect((await g.call('POST', `/threads/${id}/read`)).status).toBe(404)
    expect((await g.call('PATCH', `/comments/${body.comment.id}`, { body: '수정' })).status).toBe(404)
    expect((await g.call('DELETE', `/comments/${body.comment.id}`)).status).toBe(404)
    expect((await g.call('GET', '/threads')).body.items.map((t: { id: string }) => t.id)).not.toContain(id)
    expect((await g.call('POST', '/threads/query', [{ screenKey: '/orders' }])).body).toEqual([])
    expect((await g.call('GET', '/members')).body.map((m: { id: string }) => m.id)).toEqual([g.userId])
    // f에서 g를 멘션해도 g에게는 안 읽음이 생기지 않는다(멘션 필터 + 프로젝트 범위)
    await a.call('POST', `/threads/${id}/comments`, { body: `${mention(g)} 봐요`, clientOpId: randomUUID() })
    expect((await g.call('GET', '/unread-count')).body).toEqual({ count: 0 })
    expect(await h.prisma.comment.count({ where: { mentions: { has: g.userId } } })).toBe(0)
  })
})

describe('environment isolation (same project, other env)', () => {
  it('scopes every thread and comment route to the token env', async () => {
    const p = await h.project('envs', { dev: {}, prod: {} })
    await h.member(p, 'ea', { envs: ['dev', 'prod'] })
    await h.member(p, 'eb', { envs: ['dev', 'prod'] })
    await h.member(p, 'dev-only', { envs: ['dev'] })
    const [ea, ebDev, ebProd] = await Promise.all([h.login(p, 'ea'), h.login(p, 'eb'), h.login(p, 'eb', 'prod')])
    await h.login(p, 'dev-only')
    const { body } = await ea.call('POST', '/threads', newThread(`dev 전용 ${mention(ebDev)}`))
    const id = body.thread.id
    const cid = body.comment.id
    expect((await ebDev.call('GET', '/unread-count')).body).toEqual({ count: 1 })

    expect((await ebProd.call('GET', `/threads/${id}/comments`)).status).toBe(404)
    expect((await ebProd.call('POST', `/threads/${id}/comments`, { body: 'prod', clientOpId: randomUUID() })).status).toBe(404)
    expect((await ebProd.call('PATCH', `/threads/${id}`, { status: 'resolved' })).status).toBe(404)
    expect((await ebProd.call('POST', `/threads/${id}/read`)).status).toBe(404)
    expect((await ebProd.call('DELETE', `/comments/${cid}`)).status).toBe(404)
    expect((await ebProd.call('GET', '/threads')).body.items).toEqual([])
    expect((await ebProd.call('POST', '/threads/query', [{ screenKey: '/orders' }])).body).toEqual([])
    expect((await ebProd.call('GET', '/unread-count')).body).toEqual({ count: 0 })
    const prodMembers = (await ebProd.call('GET', '/members')).body.map((m: { name: string }) => m.name).sort()
    expect(prodMembers).toEqual(['name-ea', 'name-eb'])
    const { body: own } = await ebDev.call('POST', `/threads/${id}/comments`, { body: '내 dev 댓글', clientOpId: randomUUID() })
    expect((await ebProd.call('PATCH', `/comments/${own.id}`, { body: 'prod에서 수정' })).status).toBe(404)
    expect((await h.prisma.thread.findUniqueOrThrow({ where: { id } })).status).toBe('open')
  })
})

describe('comments', () => {
  it('lets only the author edit or delete, and delete blanks body and mentions in the DB', async () => {
    const { body } = await a.call('POST', '/threads', newThread(`원문 ${mention(b)}`))
    const cid = body.comment.id
    expect(body.comment.mentions).toEqual([b.userId])
    expect((await b.call('PATCH', `/comments/${cid}`, { body: '남의 글' })).status).toBe(403)
    expect((await b.call('DELETE', `/comments/${cid}`)).status).toBe(403)

    const edited = await a.call('PATCH', `/comments/${cid}`, { body: `고침 ${mention(c)}` })
    expect(edited.status).toBe(200)
    expect(edited.body).toMatchObject({ body: `고침 ${mention(c)}`, mentions: [c.userId] })
    expect(edited.body.editedAt).toBeTruthy()

    const deleted = await a.call('DELETE', `/comments/${cid}`)
    expect(deleted.status).toBe(200)
    expect(deleted.body).toMatchObject({ body: '', mentions: [] })
    const row = await h.prisma.comment.findUniqueOrThrow({ where: { id: cid } })
    expect(row).toMatchObject({ body: '', mentions: [] })
    expect(row.deletedAt).toBeInstanceOf(Date)
    expect((await a.call('PATCH', `/comments/${cid}`, { body: '되살리기' })).status).toBe(404)

    const list = await b.call('GET', `/threads/${body.thread.id}/comments`)
    expect(list.body.comments[0]).toMatchObject({ id: cid, body: '', mentions: [] })
    const [view] = (await b.call('POST', '/threads/query', [{ screenKey: '/orders' }])).body.filter((t: { id: string }) => t.id === body.thread.id)
    expect(view).toMatchObject({ commentCount: 0, preview: '' })
  })

  it('keeps only same-project member ids in mentions', async () => {
    const body = `${mention(b)} ${mention(g)} @[유령](no-such-user) ${mention(b)}`
    const { body: created } = await a.call('POST', '/threads', newThread(body))
    expect(created.comment.mentions).toEqual([b.userId])
    expect(created.comment.body).toBe(body)
  })

  it('makes a resolved thread read-only (409) until reopened; resolve/reopen add timeline items', async () => {
    const { body } = await a.call('POST', '/threads', newThread('확정 대상'))
    const id = body.thread.id
    const resolved = await b.call('PATCH', `/threads/${id}`, { status: 'resolved' })
    expect(resolved.body).toMatchObject({ status: 'resolved', resolvedById: b.userId })
    expect((await c.call('PATCH', `/threads/${id}`, { status: 'resolved' })).status).toBe(200) // 이미 확정: 바뀌지 않음
    expect((await a.call('POST', `/threads/${id}/comments`, { body: '늦은 댓글', clientOpId: randomUUID() })).status).toBe(409)
    expect((await a.call('PATCH', `/comments/${body.comment.id}`, { body: '고침' })).status).toBe(409)
    expect((await a.call('DELETE', `/comments/${body.comment.id}`)).status).toBe(409)

    const reopened = await c.call('PATCH', `/threads/${id}`, { status: 'open' })
    expect(reopened.body.status).toBe('open')
    expect(reopened.body.resolvedById).toBeUndefined()
    expect((await a.call('POST', `/threads/${id}/comments`, { body: '재개 후', clientOpId: randomUUID() })).status).toBe(201)
    const kinds = (await a.call('GET', `/threads/${id}/comments`)).body.comments.map((x: { kind: string }) => x.kind)
    expect(kinds).toEqual(['text', 'confirmed', 'reopened', 'text'])
    expect(eventsFor(id).map((e) => e.event)).toEqual(['thread.created', 'thread.updated', 'thread.updated', 'comment.created'])
  })

  it('lets only vendors mark askedOutside', async () => {
    const { body } = await a.call('POST', '/threads', newThread('밖에서 물음'))
    expect((await a.call('PATCH', `/threads/${body.thread.id}`, { askedOutside: true })).status).toBe(403)
    const res = await v.call('PATCH', `/threads/${body.thread.id}`, { askedOutside: true })
    expect(res.status).toBe(200)
    expect(res.body.askedOutside).toBe(true)
    expect((await v.call('PATCH', `/threads/${body.thread.id}`, {})).status).toBe(400)
  })

  it('returns the same comment for a retried clientOpId on POST /threads/:id/comments', async () => {
    const { body } = await a.call('POST', '/threads', newThread('답글 재시도'))
    const req = { body: '한 번만', clientOpId: randomUUID() }
    const one = await b.call('POST', `/threads/${body.thread.id}/comments`, req)
    const two = await b.call('POST', `/threads/${body.thread.id}/comments`, req)
    expect(two.body.id).toBe(one.body.id)
    expect(eventsFor(body.thread.id).filter((e) => e.event === 'comment.created')).toHaveLength(1)
  })
})

describe('unread', () => {
  it('counts involved threads with activity after my last read', async () => {
    const p = await h.project('unread')
    for (const id of ['ua', 'ub', 'uc', 'ud']) await h.member(p, id)
    const [ua, ub, uc, ud] = await Promise.all([h.login(p, 'ua'), h.login(p, 'ub'), h.login(p, 'uc'), h.login(p, 'ud')])
    const count = async (cl: Client) => (await cl.call('GET', '/unread-count')).body.count as number
    const unreadOf = async (cl: Client, id: string) =>
      ((await cl.call('POST', '/threads/query', [{ screenKey: '/orders' }])).body as { id: string; unread: boolean }[]).find((t) => t.id === id)!.unread

    const { body } = await ua.call('POST', '/threads', newThread('안 읽음 규칙'))
    const id = body.thread.id
    expect(await count(ua)).toBe(0) // 내 작성은 읽음
    expect(await count(ub)).toBe(0) // 참여 안 함
    expect(await unreadOf(ub, id)).toBe(false)

    await ua.call('POST', `/threads/${id}/comments`, { body: `${mention(ub)} 봐주세요`, clientOpId: randomUUID() })
    expect(await count(ub)).toBe(1) // 멘션됨, ThreadRead 없음
    expect(await unreadOf(ub, id)).toBe(true)
    expect((await ub.call('GET', `/threads/${id}/comments`)).body.lastReadAt).toBeUndefined()

    expect((await ub.call('POST', `/threads/${id}/read`)).status).toBe(204)
    expect(await count(ub)).toBe(0)
    expect((await ub.call('GET', `/threads/${id}/comments`)).body.lastReadAt).toBeTruthy()

    await uc.call('POST', `/threads/${id}/comments`, { body: '참여', clientOpId: randomUUID() })
    expect(await count(uc)).toBe(0) // 방금 쓴 사람
    expect(await count(ua)).toBe(1) // 만든 사람, 새 활동
    expect(await count(ub)).toBe(1) // 멘션된 적 있음, 새 활동
    expect(await count(ud)).toBe(0) // 관계없음
    expect(await unreadOf(ua, id)).toBe(true)
  })
})

describe('GET /threads', () => {
  it('pages by recent activity with an opaque cursor and filters by status and mine', async () => {
    const p = await h.project('paging')
    await h.member(p, 'pa')
    await h.member(p, 'pb')
    const [pa, pb] = await Promise.all([h.login(p, 'pa'), h.login(p, 'pb')])
    const ids: string[] = []
    for (let i = 0; i < 52; i++) ids.push((await pa.call('POST', '/threads', newThread(`t${i}`))).body.thread.id)
    const mine = (await pb.call('POST', '/threads', newThread('pb의 것'))).body.thread.id
    await pa.call('PATCH', `/threads/${ids[0]}`, { status: 'resolved' })

    const first = await pb.call('GET', '/threads')
    expect(first.body.items).toHaveLength(50)
    expect(first.body.items[0].id).toBe(ids[0]) // 확정이 가장 최근 활동
    expect(first.body.next).toBeTruthy()
    const second = await pb.call('GET', `/threads?cursor=${encodeURIComponent(first.body.next)}`)
    expect(second.body.next).toBeUndefined()
    const all = [...first.body.items, ...second.body.items].map((t: { id: string }) => t.id)
    expect(all).toHaveLength(53)
    expect(new Set(all)).toEqual(new Set([...ids, mine]))

    expect((await pb.call('GET', '/threads?mine=true')).body.items.map((t: { id: string }) => t.id)).toEqual([mine])
    expect((await pb.call('GET', '/threads?status=resolved')).body.items.map((t: { id: string }) => t.id)).toEqual([ids[0]])
    expect((await pb.call('GET', '/threads?cursor=garbage')).status).toBe(400)
    expect((await pb.call('GET', '/threads?status=closed')).status).toBe(400)
  })
})

describe('GET /members', () => {
  it('lists exchanged members of this project and searches name and org', async () => {
    const all = (await a.call('GET', '/members')).body as { id: string; name: string; orgName: string; role: string }[]
    expect(all.map((m) => m.id).sort()).toEqual([a, b, c, v].map((x) => x.userId).sort())
    expect(all.find((m) => m.id === v.userId)).toEqual({ id: v.userId, name: 'name-v', orgName: 'Vendor', role: 'vendor' })
    expect((await a.call('GET', '/members?q=VEND')).body.map((m: { id: string }) => m.id)).toEqual([v.userId])
    expect((await a.call('GET', '/members?q=name-b')).body.map((m: { id: string }) => m.id)).toEqual([b.userId])
  })
})

describe('retention batch', () => {
  it('deletes threads resolved longer ago than retentionDays, with their comments and reads', async () => {
    const p = await h.project('retention')
    await h.member(p, 'ra')
    const ra = await h.login(p, 'ra')
    const old = (await ra.call('POST', '/threads', newThread('오래된 확정'))).body.thread.id
    const recent = (await ra.call('POST', '/threads', newThread('최근 확정'))).body.thread.id
    const open = (await ra.call('POST', '/threads', newThread('열림'))).body.thread.id
    for (const id of [old, recent]) await ra.call('PATCH', `/threads/${id}`, { status: 'resolved' })
    const day = 86_400_000
    await h.prisma.thread.update({ where: { id: old }, data: { resolvedAt: new Date(Date.now() - 181 * day) } })
    await h.prisma.thread.update({ where: { id: open }, data: { createdAt: new Date(Date.now() - 400 * day) } })

    expect(await h.app.get(RetentionService).purge()).toBeGreaterThanOrEqual(1)
    const left = await h.prisma.thread.findMany({ where: { projectId: p.id }, select: { id: true } })
    expect(left.map((t) => t.id).sort()).toEqual([recent, open].sort())
    expect(await h.prisma.comment.count({ where: { threadId: old } })).toBe(0)
    expect(await h.prisma.threadRead.count({ where: { threadId: old } })).toBe(0)
  })
})

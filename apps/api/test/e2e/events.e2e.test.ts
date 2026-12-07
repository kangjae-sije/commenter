import { randomUUID } from 'node:crypto'
import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TOKEN_ISSUER } from '../../src/auth/auth.guard.ts'
import { newThread, startHarness, waitFor, type Harness } from './harness.ts'

let h: Harness
let f: Awaited<ReturnType<Harness['project']>>
let gt: Awaited<ReturnType<Harness['project']>>

beforeAll(async () => {
  h = await startHarness({ heartbeatMs: 200, memberCacheMs: 100 })
  f = await h.project('f', { dev: {}, prod: {} })
  gt = await h.project('gt')
  await h.member(f, 'a', { envs: ['dev', 'prod'] })
  await h.member(f, 'b', { envs: ['dev', 'prod'] })
  await h.member(gt, 'g')
  for (const id of ['r1', 'r2', 'cap']) await h.member(f, id, { envs: ['dev', 'prod'] })
})
afterAll(() => h.stop())

/** fetch 스트림으로 SSE를 읽는다(SDK와 같은 방식, Authorization 헤더). */
async function connect(token: string) {
  const ctrl = new AbortController()
  const res = await fetch(`${h.base}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal })
  const state = { text: '', closed: false }
  const done = (async () => {
    const decoder = new TextDecoder()
    try {
      for await (const chunk of res.body!) state.text += decoder.decode(chunk as Uint8Array, { stream: true })
    } catch {
      // abort
    }
    state.closed = true
  })()
  return { res, state, done, close: () => ctrl.abort() }
}

describe('GET /v1/events', () => {
  it('delivers comment.created to another client of the same project and env within 2s', async () => {
    const a = await h.login(f, 'a')
    const b = await h.login(f, 'b')
    const bProd = await h.login(f, 'b', 'prod')
    const g = await h.login(gt, 'g')
    const [sb, sProd, sg] = await Promise.all([connect(b.token), connect(bProd.token), connect(g.token)])
    expect(sb.res.status).toBe(200)
    expect(sb.res.headers.get('content-type')).toContain('text/event-stream')

    const { body } = await a.call('POST', '/threads', newThread('실시간'))
    const id = body.thread.id
    const started = Date.now()
    await a.call('POST', `/threads/${id}/comments`, { body: '새 댓글', clientOpId: randomUUID() })
    await waitFor(() => sb.state.text.includes('event: comment.created'), 2000)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(sb.state.text).toContain(`event: thread.created\ndata: {"threadId":"${id}"}\n\n`)
    expect(sb.state.text).toContain(`event: comment.created\ndata: {"threadId":"${id}"}\n\n`)
    await new Promise((r) => setTimeout(r, 100))
    expect(sProd.state.text).not.toContain('event:') // 같은 프로젝트라도 다른 환경
    expect(sg.state.text).not.toContain('event:') // 다른 프로젝트
    for (const s of [sb, sProd, sg]) s.close()
  })

  it('sends comment-line heartbeats', async () => {
    const b = await h.login(f, 'b')
    const s = await connect(b.token)
    await waitFor(() => s.state.text.includes(': ping\n\n'), 1500)
    s.close()
  })

  it('closes the stream when the commenter JWT expires', async () => {
    const b = await h.login(f, 'b')
    const exp = Math.floor(Date.now() / 1000) + 2
    const short = await new SignJWT({ pid: f.id, env: 'dev' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(TOKEN_ISSUER)
      .setSubject(b.userId)
      .setExpirationTime(exp)
      .sign(new TextEncoder().encode(h.config.jwtSecret))
    const s = await connect(short)
    expect(s.res.status).toBe(200)
    await s.done
    expect(Date.now()).toBeGreaterThanOrEqual(exp * 1000 - 50)
    expect(Date.now()).toBeLessThan(exp * 1000 + 1500)
    expect(s.state.closed).toBe(true)
  })

  it('caps concurrent streams per user at 10 (429 above) and frees a slot when one closes', async () => {
    const u = await h.login(f, 'cap')
    const streams = []
    for (let i = 0; i < 10; i++) streams.push(await connect(u.token))
    expect(streams.map((s) => s.res.status)).toEqual(Array(10).fill(200))
    const over = await fetch(`${h.base}/events`, { headers: { Authorization: `Bearer ${u.token}` } })
    expect(over.status).toBe(429)
    streams[0]!.close()
    await streams[0]!.done
    // 서버가 끊김을 알아채는 데 잠깐 걸린다
    let again = await connect(u.token)
    for (let i = 0; again.res.status !== 200 && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 50))
      again = await connect(u.token)
    }
    expect(again.res.status).toBe(200)
    for (const s of [...streams, again]) s.close()
  })

  it('stops serving a removed member: REST gets 401 and the open stream closes on the next heartbeat', async () => {
    const r1 = await h.login(f, 'r1')
    const r2 = await h.login(f, 'r2', 'prod')
    expect((await r1.call('GET', '/unread-count')).status).toBe(200)
    const s = await connect(r2.token)
    await waitFor(() => s.state.text.includes(': ping'), 1500)

    // r1: 구성원 행 삭제(member:remove), r2: prod 환경만 회수
    await h.prisma.projectMember.deleteMany({ where: { projectId: f.id, loginId: 'r1' } })
    await h.prisma.projectMember.updateMany({ where: { projectId: f.id, loginId: 'r2' }, data: { envs: ['dev'] } })
    await new Promise((r) => setTimeout(r, 150)) // 구성원 확인 캐시(100ms)가 지나도록
    expect((await r1.call('GET', '/unread-count')).status).toBe(401)
    expect((await r1.call('POST', '/threads', newThread('회수 후'))).status).toBe(401)
    await s.done
    expect(s.state.closed).toBe(true)
    expect((await fetch(`${h.base}/events`, { headers: { Authorization: `Bearer ${r2.token}` } })).status).toBe(401)
  })

  it('requires a commenter token', async () => {
    expect((await fetch(`${h.base}/events`)).status).toBe(401)
  })
})

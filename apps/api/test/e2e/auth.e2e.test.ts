import { createHmac } from 'node:crypto'
import { generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startHarness, type Harness } from './harness.ts'

let h: Harness
let f: Awaited<ReturnType<Harness['project']>>
let gt: Awaited<ReturnType<Harness['project']>>

beforeAll(async () => {
  h = await startHarness()
  f = await h.project('f', { dev: {}, prod: {} })
  gt = await h.project('gt')
  await h.member(f, 'f-dev-only', { envs: ['dev'] })
  await h.member(f, 'f-both', { envs: ['dev', 'prod'], role: 'vendor', org: 'Vendor' })
  await h.member(gt, 'gt-user', { org: 'GT' })
})
afterAll(() => h.stop())

describe('POST /v1/auth/exchange', () => {
  it('exchanges a valid ERP token for a commenter token, HMAC key and user id', async () => {
    const res = await h.exchangeRaw({ origin: f.origins.dev, erp: await h.iam.token('f-dev-only'), project: f.key })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { token: string; hmacKey: string; userId: string }
    expect(body.hmacKey).toBe(createHmac('sha256', h.config.hmacSecret).update(f.id).digest('hex'))
    const user = await h.prisma.user.findUniqueOrThrow({ where: { id: body.userId } })
    expect(user).toMatchObject({ issuer: h.iam.issuer, sub: 'sub-f-dev-only', loginId: 'f-dev-only', name: 'name-f-dev-only' })
    const m = await h.prisma.projectMember.findFirstOrThrow({ where: { projectId: f.id, loginId: 'f-dev-only' } })
    expect(m.userId).toBe(body.userId)
    expect((await h.call(body.token, 'GET', '/unread-count')).body).toEqual({ count: 0 })
  })

  it('rejects a bad signature, an expired token and a refresh token with 401', async () => {
    const other = await generateKeyPair('RS256')
    const cases = [
      await h.iam.token('f-dev-only', { key: other.privateKey }),
      await h.iam.token('f-dev-only', { exp: Math.floor(Date.now() / 1000) - 60 }),
      await h.iam.token('f-dev-only', { typ: 'refresh' }),
      await h.iam.token('f-dev-only', { issuer: 'https://other-iam.test' }),
    ]
    for (const erp of cases) {
      expect((await h.exchangeRaw({ origin: f.origins.dev, erp, project: f.key })).status).toBe(401)
    }
    expect((await h.exchangeRaw({ origin: f.origins.dev, project: f.key })).status).toBe(401)
  })

  it('pins ERP tokens to asymmetric algorithms: RS512, alg:none and HS256-with-the-public-JWK get 401', async () => {
    expect((await h.exchangeRaw({ origin: f.origins.dev, erp: await h.iam.token('f-dev-only'), project: f.key })).status).toBe(200)
    const rs512 = await h.iam.token('f-dev-only', { alg: 'RS512' })
    expect((await h.exchangeRaw({ origin: f.origins.dev, erp: rs512, project: f.key })).status).toBe(401)

    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const claims = { iss: h.iam.issuer, sub: 'sub-f-dev-only', typ: 'access', exp: Math.floor(Date.now() / 1000) + 300, user: { login_id: 'f-dev-only' } }
    const none = `${b64({ alg: 'none' })}.${b64(claims)}.`
    const input = `${b64({ alg: 'HS256', kid: 'k1' })}.${b64(claims)}`
    const confused = `${input}.${createHmac('sha256', JSON.stringify(h.iam.publicJwk)).update(input).digest('base64url')}`
    for (const erp of [none, confused]) expect((await h.exchangeRaw({ origin: f.origins.dev, erp, project: f.key })).status).toBe(401)
  })

  it('returns 503 when the JWKS endpoint answers with an error status', async () => {
    const broken = await h.project('broken', { dev: { jwksUrl: h.iam.errorUrl } })
    await h.member(broken, 'f-dev-only')
    const res = await h.exchangeRaw({ origin: broken.origins.dev, erp: await h.iam.token('f-dev-only'), project: broken.key })
    expect(res.status).toBe(503)
  })

  it('rejects unregistered or missing Origin and a project key that does not own the Origin with 403', async () => {
    const erp = await h.iam.token('f-dev-only')
    expect((await h.exchangeRaw({ origin: 'http://evil.test', erp, project: f.key })).status).toBe(403)
    expect((await h.exchangeRaw({ erp, project: f.key })).status).toBe(403)
    expect((await h.exchangeRaw({ origin: gt.origins.dev, erp, project: f.key })).status).toBe(403)
  })

  it('rejects a valid IAM user who is not a project member with 403', async () => {
    const erp = await h.iam.token('nobody')
    expect((await h.exchangeRaw({ origin: f.origins.dev, erp, project: f.key })).status).toBe(403)
  })

  it('blocks a GT member using a valid token with a forged F Origin and project key (403)', async () => {
    const erp = await h.iam.token('gt-user')
    expect((await h.exchangeRaw({ origin: gt.origins.dev, erp, project: gt.key })).status).toBe(200)
    expect((await h.exchangeRaw({ origin: f.origins.dev, erp, project: f.key })).status).toBe(403)
  })

  it("rejects a dev-only member on the prod Origin (403) but lets an envs ['dev','prod'] member in", async () => {
    expect((await h.exchangeRaw({ origin: f.origins.prod, erp: await h.iam.token('f-dev-only'), project: f.key })).status).toBe(403)
    const res = await h.exchangeRaw({ origin: f.origins.prod, erp: await h.iam.token('f-both'), project: f.key })
    expect(res.status).toBe(200)
  })

  it('returns 503 when the JWKS endpoint does not answer in time', async () => {
    const slow = await h.project('slow', { dev: { jwksUrl: h.iam.hangUrl } })
    await h.member(slow, 'f-dev-only')
    const started = Date.now()
    const res = await h.exchangeRaw({ origin: slow.origins.dev, erp: await h.iam.token('f-dev-only'), project: slow.key })
    expect(res.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('limits exchange to 30 requests per minute per IP (429 after)', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) {
      statuses.push((await h.exchangeRaw({ origin: 'http://evil.test', project: f.key, ip: '192.0.2.7' })).status)
    }
    expect(statuses.slice(0, 30).every((s) => s === 403)).toBe(true)
    expect(statuses[30]).toBe(429)
    // 다른 IP는 영향 없음
    expect((await h.exchangeRaw({ origin: 'http://evil.test', project: f.key, ip: '192.0.2.8' })).status).toBe(403)
  })
})

describe('per-IP limit', () => {
  it('throttles requests with invalid tokens per IP before authentication (429 after 600/min)', async () => {
    const get = (ip: string) => fetch(`${h.base}/unread-count`, { headers: { Authorization: 'Bearer x', 'X-Forwarded-For': ip } })
    const statuses: number[] = []
    for (let i = 0; i < 601; i++) statuses.push((await get('198.51.100.9')).status)
    expect(statuses.slice(0, 600).every((s) => s === 401)).toBe(true)
    expect(statuses[600]).toBe(429)
    expect((await get('198.51.100.10')).status).toBe(401)
  })
})

describe('commenter token', () => {
  it('is required on every /v1 route (401 without or with a forged token)', async () => {
    expect((await fetch(`${h.base}/unread-count`)).status).toBe(401)
    expect((await h.call('not-a-jwt', 'GET', '/unread-count')).status).toBe(401)
    const { token } = await h.login(f, 'f-dev-only')
    const [head, , sig] = token.split('.')
    const forged = `${head}.${Buffer.from(JSON.stringify({ sub: 'x', pid: gt.id, env: 'dev', iss: 'commenter', exp: 9e9 })).toString('base64url')}.${sig}`
    expect((await h.call(forged, 'GET', '/unread-count')).status).toBe(401)
  })

  it('rejects alg:none and tokens without the commenter issuer', async () => {
    const { userId } = await h.login(f, 'f-dev-only')
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const claims = { sub: userId, pid: f.id, env: 'dev', exp: Math.floor(Date.now() / 1000) + 300 }
    expect((await h.call(`${b64({ alg: 'none' })}.${b64({ ...claims, iss: 'commenter' })}.`, 'GET', '/unread-count')).status).toBe(401)
    const key = new TextEncoder().encode(h.config.jwtSecret)
    const noIss = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).sign(key)
    expect((await h.call(noIss, 'GET', '/unread-count')).status).toBe(401)
    const withIss = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuer('commenter').sign(key)
    expect((await h.call(withIss, 'GET', '/unread-count')).status).toBe(200)
  })

  it('does not advertise the framework (no X-Powered-By)', async () => {
    expect((await fetch(`${h.base}/unread-count`)).headers.get('x-powered-by')).toBeNull()
  })
})

describe('CORS', () => {
  it('allows only registered ProjectOrigin origins', async () => {
    const preflight = (origin: string) =>
      fetch(`${h.base}/threads/query`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
      })
    expect((await preflight(f.origins.dev!)).headers.get('access-control-allow-origin')).toBe(f.origins.dev)
    expect((await preflight('http://evil.test')).headers.get('access-control-allow-origin')).toBeNull()
  })
})

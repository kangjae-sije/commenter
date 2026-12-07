import 'reflect-metadata'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { INestApplication } from '@nestjs/common'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import type { Anchor, CreateThreadRequest } from '@commenter/contracts'
import { createApp } from '../../src/app.ts'
import { Config } from '../../src/config.ts'
import { PrismaService } from '../../src/prisma.service.ts'
import { TEST_DATABASE_URL } from './env.ts'

/** 로컬 HTTP 서버 하나. handler가 응답하지 않으면 매달린다(타임아웃 시험). */
export async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; server: Server }> {
  const server = createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

export function close(server: Server): Promise<void> {
  server.closeAllConnections()
  return new Promise((r) => server.close(() => r()))
}

/**
 * ERP IAM 흉내: 키 쌍을 실행 때 만들고 /jwks로 공개키를, /hang으로 응답 없는 JWKS를, /500으로 오류 JWKS를 낸다.
 * JWK에 alg를 적지 않는다(적지 않는 IAM도 있다): 허용 알고리즘 고정은 API가 해야 한다.
 */
export async function startIam() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', use: 'sig' }
  // 허용 목록 밖 알고리즘(RS512) 시험용 두 번째 키
  const rs512 = await generateKeyPair('RS512')
  const jwk512 = { ...(await exportJWK(rs512.publicKey)), kid: 'k2', use: 'sig' }
  const { url, server } = await listen((req, res) => {
    if (req.url === '/hang') return // 응답하지 않음
    if (req.url === '/500') return void res.writeHead(500).end()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys: [jwk, jwk512] }))
  })
  const issuer = `${url}/iam`
  /** ERP 액세스 토큰과 같은 모양: iss, sub, typ, user.login_id, exp. */
  async function token(
    loginId: string,
    o: { typ?: string; exp?: number; key?: CryptoKey; issuer?: string; name?: string; alg?: 'RS256' | 'RS512' } = {},
  ): Promise<string> {
    return new SignJWT({ typ: o.typ ?? 'access', user: { login_id: loginId, name: o.name ?? `name-${loginId}` } })
      .setProtectedHeader(o.alg === 'RS512' ? { alg: 'RS512', kid: 'k2' } : { alg: 'RS256', kid: 'k1' })
      .setIssuer(o.issuer ?? issuer)
      .setSubject(`sub-${loginId}`)
      .setIssuedAt()
      .setExpirationTime(o.exp ?? Math.floor(Date.now() / 1000) + 300)
      .sign(o.key ?? (o.alg === 'RS512' ? rs512.privateKey : privateKey))
  }
  return { issuer, jwksUrl: `${url}/jwks`, hangUrl: `${url}/hang`, errorUrl: `${url}/500`, publicJwk: jwk, token, server }
}

/** Slack incoming webhook 흉내. mode로 200·500·응답 없음을 고른다. */
export async function startSlack() {
  const calls: string[] = []
  const state = { mode: 'ok' as 'ok' | 'error' | 'hang' }
  const { url, server } = await listen((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      calls.push((JSON.parse(body) as { text: string }).text)
      if (state.mode === 'hang') return
      res.writeHead(state.mode === 'ok' ? 200 : 500).end()
    })
  })
  return { url, calls, state, server }
}

export type Harness = Awaited<ReturnType<typeof startHarness>>

/**
 * 테스트 파일 하나의 세계: IAM, Slack, 실제 Postgres에 붙은 API(임의 포트).
 * 프로젝트 키와 origin에 임의 접미사를 붙여 파일끼리 데이터가 섞이지 않는다.
 */
export async function startHarness(overrides: Partial<Config> = {}) {
  const iam = await startIam()
  const slack = await startSlack()
  const config = Object.assign(new Config(), {
    databaseUrl: TEST_DATABASE_URL,
    jwtSecret: randomBytes(32).toString('hex'),
    hmacSecret: randomBytes(32).toString('hex'),
    trustProxyHops: 1,
    jwksTimeoutMs: 500,
    slackTimeoutMs: 500,
    ...overrides,
  })
  const app: INestApplication = await createApp(config, ['error'])
  await app.listen(0, '127.0.0.1')
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1`
  const prisma = app.get(PrismaService)
  const run = randomBytes(3).toString('hex')

  /** 프로젝트와 환경별 origin을 만든다. 모든 프로젝트가 같은 IAM을 쓴다(같은 IAM의 다른 고객사 사용자 시험). */
  async function project(name: string, envs: Record<string, { jwksUrl?: string }> = { dev: {} }) {
    const key = `${name}-${run}`
    const p = await prisma.project.create({ data: { key, name: name.toUpperCase(), slackWebhookUrl: slack.url } })
    const origins: Record<string, string> = {}
    for (const [env, o] of Object.entries(envs)) {
      origins[env] = `http://${env}.${key}.test`
      await prisma.projectOrigin.create({
        data: { projectId: p.id, origin: origins[env], env, iamIssuer: iam.issuer, iamJwksUrl: o.jwksUrl ?? iam.jwksUrl },
      })
    }
    return { ...p, origins }
  }

  async function member(p: { id: string }, loginId: string, o: { role?: 'client' | 'vendor'; envs?: string[]; org?: string } = {}) {
    await prisma.projectMember.create({
      data: { projectId: p.id, issuer: iam.issuer, loginId, role: o.role ?? 'client', orgName: o.org ?? 'F', envs: o.envs ?? ['dev'] },
    })
  }

  /** POST /auth/exchange. 요청마다 다른 IP(X-Forwarded-For)라 IP 제한에 걸리지 않는다. */
  function exchangeRaw(o: { origin?: string; erp?: string; project: string; ip?: string }) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': o.ip ?? randomIp() }
    if (o.origin) headers.Origin = o.origin
    if (o.erp) headers.Authorization = `Bearer ${o.erp}`
    return fetch(`${base}/auth/exchange`, { method: 'POST', headers, body: JSON.stringify({ project: o.project }) })
  }

  /** 구성원 등록이 된 loginId로 교환해 API 클라이언트를 만든다. */
  async function login(p: { key: string; origins: Record<string, string> }, loginId: string, env = 'dev') {
    const res = await exchangeRaw({ origin: p.origins[env], erp: await iam.token(loginId), project: p.key })
    if (res.status !== 200) throw new Error(`exchange ${loginId}: ${res.status} ${await res.text()}`)
    const body = (await res.json()) as { token: string; userId: string; hmacKey: string }
    return { ...body, call: (method: string, path: string, data?: unknown) => call(body.token, method, path, data) }
  }

  async function call(token: string, method: string, path: string, data?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as any }
  }

  async function stop(): Promise<void> {
    await app.close()
    await Promise.all([close(iam.server), close(slack.server)])
  }

  return { app, base, config, prisma, iam, slack, project, member, exchangeRaw, login, call, stop }
}

const randomIp = (): string => `10.${rand()}.${rand()}.${rand()}`
const rand = (): number => Math.floor(Math.random() * 254) + 1

export function anchor(screenKey = '/orders', o: Partial<Anchor> = {}): Anchor {
  return {
    v: 1,
    screen: { key: screenKey, title: '주문' },
    scope: 'screen',
    target: { kind: 'element', el: { tag: 'button', name: '저장', attrs: {}, path: ['div', 'button'], sibling: 0 } },
    offset: { x: 0.5, y: 0.5 },
    ...o,
  }
}

export function newThread(body = '첫 댓글', o: Partial<CreateThreadRequest> = {}): CreateThreadRequest {
  return { anchor: anchor(), context: { targetText: '저장' }, body, clientOpId: randomUUID(), ...o }
}

export const waitFor = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

import { execFileSync, spawn } from 'node:child_process'
import { randomUUID, sign } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { resolve } from 'node:path'
import { LIST } from '../e2e/helpers.ts'

// Real-API E2E (W3): the built API on a fixed port, a test IAM (JWKS) and a fake Slack webhook served by global-setup.ts.

export const PORTS = { playground: 5189, api: 3291, iam: 3292, slack: 3293 }
export const ORIGIN = `http://127.0.0.1:${PORTS.playground}`
export const API = `http://127.0.0.1:${PORTS.api}`
export const IAM = `http://127.0.0.1:${PORTS.iam}`
export const SLACK = `http://127.0.0.1:${PORTS.slack}`
export const ISSUER = `${IAM}/iam`
export const PROJECT = 'f'
export const TOKEN_KEY = 'accessToken' // the playground loader's tokenKey
export const API_DIR = resolve(import.meta.dirname, '../../api')
export const API_LOG = resolve(import.meta.dirname, '../test-results/api-e2e.log')
/** Own database, separate from the API e2e one (commenter_test), so the two suites never truncate each other. */
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgresql://commenter:commenter@127.0.0.1:54329/commenter_pw_test'
if (!new URL(DATABASE_URL).pathname.endsWith('_test')) throw new Error('E2E_DATABASE_URL must point at a *_test database')

/** Project f members (client org F, Vendor) and a member of another project (cross-tenant). d1 may use dev only. */
export const USERS = {
  c1: { name: 'Minji', project: PROJECT, role: 'client', org: 'F', envs: 'dev,prod' },
  c2: { name: 'Seojun', project: PROJECT, role: 'client', org: 'F', envs: 'dev,prod' },
  v1: { name: 'Doyun', project: PROJECT, role: 'vendor', org: 'Vendor', envs: 'dev,prod' },
  d1: { name: 'Yuna', project: PROJECT, role: 'client', org: 'F', envs: 'dev' },
  x1: { name: 'Other', project: 'other', role: 'client', org: 'O', envs: 'dev' },
} as const
export const OTHER_ORIGIN = 'https://other.test' // admin.ts accepts https, or http only on loopback

/** Playground URL in API mode. The Activity shell (not `/`) so the SDK runs in the top document. */
export const app = (project: string = PROJECT): string => `${ORIGIN}${LIST}?project=${project}&apiUrl=${encodeURIComponent(API)}`

/** ERP access token shape (iss, sub, typ, user.login_id, exp), RS256 with the key global-setup generated for this run. */
export function erpToken(loginId: string): string {
  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const name = (USERS as Record<string, { name: string }>)[loginId]?.name ?? loginId
  const head = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64({
    iss: ISSUER,
    sub: `sub-${loginId}`,
    typ: 'access',
    user: { login_id: loginId, name },
    iat: now,
    exp: now + 3600,
  })}`
  return `${head}.${sign('RSA-SHA256', Buffer.from(head), process.env.E2E_IAM_KEY!).toString('base64url')}`
}

/** API client for setup and checks, logged in like the SDK (Origin = playground). Own X-Forwarded-For so the browser's exchange limit is untouched. */
export async function apiAs(loginId: string) {
  const res = await fetch(`${API}/v1/auth/exchange`, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${erpToken(loginId)}`,
      'Content-Type': 'application/json',
      'X-Forwarded-For': `10.9.${Math.floor(Math.random() * 254) + 1}.${Math.floor(Math.random() * 254) + 1}`,
    },
    body: JSON.stringify({ project: PROJECT }),
  })
  if (res.status !== 200) throw new Error(`exchange ${loginId}: ${res.status} ${await res.text()}`)
  const { token, userId } = (await res.json()) as { token: string; userId: string }
  async function call<T = any>(method: string, path: string, data?: unknown): Promise<T> {
    const r = await fetch(`${API}/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`)
    return (await r.json()) as T
  }
  return { userId, call }
}

/** A screen-scope thread on another screen (only the unread count sees it). */
export const thread = (body: string) => ({
  anchor: {
    v: 1,
    screen: { key: '/elsewhere', title: 'Elsewhere' },
    scope: 'screen',
    target: { kind: 'element', el: { tag: 'button', name: 'Save', attrs: {}, path: ['div', 'button'], sibling: 0 } },
    offset: { x: 0.5, y: 0.5 },
  },
  context: { targetText: 'Save' },
  body,
  clientOpId: randomUUID(),
})

export const slackPosts = async (): Promise<string[]> => (await fetch(`${SLACK}/posts`)).json() as Promise<string[]>

const dbEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL, TEST_DATABASE_URL: DATABASE_URL })
/** Node with the API package's modules (Prisma client, adapter). Not Playwright's env: its loader options must not leak in. */
const node = (args: string[]): string => execFileSync(process.execPath, args, { cwd: API_DIR, env: dbEnv(), encoding: 'utf8', stdio: 'pipe' })

/** The API e2e reset (migrate deploy + TRUNCATE, refuses a database not named *_test). Never `prisma migrate reset`. */
export const resetDb = (): void => void node(['--input-type=module', '-e', "import setup from './test/e2e/reset-db.ts'; await setup()"])

/** One SQL statement on the test database. */
export function sql(statement: string): void {
  node([
    '--input-type=module',
    '-e',
    `import { PrismaPg } from '@prisma/adapter-pg'
     import { PrismaClient } from './src/generated/prisma/client.ts'
     const p = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
     try { await p.$executeRawUnsafe(process.argv[1]) } finally { await p.$disconnect() }`,
    statement,
  ])
}

/** The API's admin script (project:add / member:add). */
export const admin = (...args: string[]): string => node(['src/scripts/admin.ts', ...args])

/** Polls until cond is true (deterministic wait, no fixed sleep). */
export async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

function listening(port: number): number[] {
  try {
    return execFileSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)
  } catch {
    return [] // lsof exits 1 when nothing listens
  }
}

/** Kills whatever LISTENs on the port (SIGKILL: like a crash, open SSE streams drop at once). */
export async function stopPort(port: number): Promise<void> {
  for (const pid of listening(port)) process.kill(pid, 'SIGKILL')
  await until(() => listening(port).length === 0, `port ${port} to close`)
}

/** Starts the built API (apps/api/dist) detached, so a restart from a test outlives that worker; teardown stops it by port. */
export async function startApi(): Promise<void> {
  mkdirSync(resolve(API_LOG, '..'), { recursive: true })
  const log = openSync(API_LOG, 'a')
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: API_DIR,
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      ...dbEnv(),
      PORT: String(PORTS.api),
      JWT_SECRET: process.env.E2E_JWT_SECRET,
      HMAC_SECRET: process.env.E2E_HMAC_SECRET,
      TRUST_PROXY_HOPS: '1', // apiAs() sends its own X-Forwarded-For; the browser has none and counts as 127.0.0.1
    },
  })
  closeSync(log)
  let exit: number | null | undefined
  child.on('exit', (code) => (exit = code))
  child.unref()
  await until(async () => {
    if (exit !== undefined) throw new Error(`API exited with ${exit}, see ${API_LOG}`)
    return (await fetch(`${API}/v1/unread-count`).catch(() => null))?.status === 401
  }, 'API to listen')
}

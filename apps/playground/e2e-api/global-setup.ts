import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { admin, ISSUER, ORIGIN, OTHER_ORIGIN, PORTS, resetDb, SLACK, startApi, stopPort, USERS, IAM } from './support.ts'

async function listen(port: number, handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler)
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
  return server
}

/**
 * Test IAM (key pair made per run, /jwks) and fake Slack webhook (POST counts, GET /posts lists them) live in this process;
 * workers sign ERP tokens with E2E_IAM_KEY. Then: build the API, reset + seed the *_test database, start the API.
 */
export default async function setup(): Promise<() => Promise<void>> {
  await stopPort(PORTS.api) // dedicated port: a killed run can leave its detached API behind
  execFileSync('pnpm', ['--filter', '@commenter/api', 'build'], { stdio: 'pipe' })

  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  process.env.E2E_IAM_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  process.env.E2E_JWT_SECRET = randomBytes(32).toString('hex') // kept for the run: an API restart keeps issued tokens valid
  process.env.E2E_HMAC_SECRET = randomBytes(32).toString('hex')
  const jwks = JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] })
  const iam = await listen(PORTS.iam, (_req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(jwks))
  const posts: string[] = []
  const slack = await listen(PORTS.slack, (req, res) => {
    if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(posts))
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      posts.push((JSON.parse(body) as { text: string }).text)
      res.writeHead(200).end()
    })
  })

  resetDb()
  const iamArgs = ['--issuer', ISSUER, '--jwks-url', `${IAM}/jwks`, '--slack-webhook', SLACK]
  admin('project:add', '--key', 'f', '--name', 'F', '--origin', ORIGIN, '--env', 'dev', ...iamArgs)
  admin('project:add', '--key', 'other', '--name', 'Other', '--origin', OTHER_ORIGIN, '--env', 'dev', ...iamArgs)
  for (const [id, u] of Object.entries(USERS)) {
    admin('member:add', '--project', u.project, '--issuer', ISSUER, '--login-id', id, '--role', u.role, '--org', u.org, '--envs', u.envs)
  }
  await startApi()

  return async () => {
    await stopPort(PORTS.api)
    for (const s of [iam, slack]) {
      s.closeAllConnections()
      await new Promise((r) => s.close(r))
    }
  }
}

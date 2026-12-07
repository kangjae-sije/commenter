import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '../../src/generated/prisma/client.ts'
import { TEST_DATABASE_URL } from './env.ts'

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) })
afterAll(() => prisma.$disconnect())

/** 관리 스크립트를 실제로 실행한다(테스트 DB). */
function admin(...args: string[]): { ok: boolean; out: string } {
  const r = spawnSync(process.execPath, ['src/scripts/admin.ts', ...args], {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { PATH: process.env.PATH, DATABASE_URL: TEST_DATABASE_URL },
    encoding: 'utf8',
  })
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` }
}

const run = randomBytes(3).toString('hex')
const iam = ['--issuer', 'https://iam.test', '--jwks-url', 'https://iam.test/jwks']
const SLACK = 'https://hooks.slack.com/services/T000/B000/xyz'
const project = (key: string, origin: string, ...extra: string[]) =>
  admin('project:add', '--key', key, '--name', key, '--origin', origin, '--env', 'dev', ...iam, ...extra)

describe('admin script', () => {
  it('accepts only Slack incoming-webhook URLs (or a loopback test hook)', async () => {
    expect(project(`s1-${run}`, `https://s1-${run}.test`, '--slack-webhook', 'https://evil.test/hook').ok).toBe(false)
    expect(project(`s1-${run}`, `https://s1-${run}.test`, '--slack-webhook', 'http://hooks.slack.com/services/x').ok).toBe(false)
    expect(project(`s1-${run}`, `https://s1-${run}.test`, '--slack-webhook', SLACK).ok).toBe(true)
    expect(project(`s2-${run}`, `https://s2-${run}.test`, '--slack-webhook', 'http://127.0.0.1:3293').ok).toBe(true)
  })

  it('keeps an existing webhook when project:add runs again without --slack-webhook', async () => {
    expect(project(`k-${run}`, `https://k-${run}.test`, '--slack-webhook', SLACK).ok).toBe(true)
    expect(project(`k-${run}`, `https://k2-${run}.test`).ok).toBe(true)
    expect((await prisma.project.findUniqueOrThrow({ where: { key: `k-${run}` } })).slackWebhookUrl).toBe(SLACK)
  })

  it('rejects opaque and non-https origins except loopback http', async () => {
    for (const bad of ['null', 'file:///tmp/x', `http://o-${run}.test`, 'ftp://x.test']) {
      expect(project(`o-${run}`, bad).ok, bad).toBe(false)
    }
    for (const good of [`https://o-${run}.test`, 'http://localhost:5199', 'http://127.0.0.1:5199', 'http://[::1]:5199']) {
      expect(project(`o-${run}`, good).ok, good).toBe(true)
    }
  })

  it('refuses to move an origin to another project unless --move is given', async () => {
    const origin = `https://m-${run}.test`
    expect(project(`ma-${run}`, origin).ok).toBe(true)
    const moved = project(`mb-${run}`, origin)
    expect(moved.ok).toBe(false)
    expect(moved.out).toContain('--move')
    const owner = async () => (await prisma.projectOrigin.findUniqueOrThrow({ where: { origin }, include: { project: true } })).project.key
    expect(await owner()).toBe(`ma-${run}`)
    expect(project(`mb-${run}`, origin, '--move').ok).toBe(true)
    expect(await owner()).toBe(`mb-${run}`)
  })

  it('member:add then member:remove deletes the membership', async () => {
    expect(project(`r-${run}`, `https://r-${run}.test`).ok).toBe(true)
    const who = ['--project', `r-${run}`, '--issuer', 'https://iam.test', '--login-id', 'gone']
    expect(admin('member:add', ...who, '--role', 'client', '--org', 'F', '--envs', 'dev').ok).toBe(true)
    expect(await prisma.projectMember.count({ where: { project: { key: `r-${run}` } } })).toBe(1)
    expect(admin('member:remove', ...who).ok).toBe(true)
    expect(await prisma.projectMember.count({ where: { project: { key: `r-${run}` } } })).toBe(0)
    expect(admin('member:remove', ...who).ok).toBe(false)
  })
})

// 운영 DB 접근 권한이 있는 사람만 실행하는 관리 스크립트(관리 화면 없음, 설계 문서 인증 7단계).
//   pnpm --filter api project:add --key f --name F --origin <url> --env dev --issuer <iss> --jwks-url <url> [--slack-webhook <url>] [--move]
//   pnpm --filter api member:add --project f --issuer <iss> --login-id <id> --role client|vendor --org <name> --envs dev,prod
//   pnpm --filter api member:remove --project f --issuer <iss> --login-id <id>
import { parseArgs } from 'node:util'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.ts'

const [command, ...rest] = process.argv.slice(2)
const strings = ['key', 'name', 'origin', 'env', 'issuer', 'jwks-url', 'slack-webhook', 'project', 'login-id', 'role', 'org', 'envs']
const { values } = parseArgs({
  args: rest,
  options: { ...Object.fromEntries(strings.map((k) => [k, { type: 'string' as const }])), move: { type: 'boolean' as const } },
})
const v = values as Record<string, string | boolean | undefined>

function need(k: string): string {
  const x = v[k]
  if (typeof x !== 'string' || !x) throw new Error(`--${k} is required`)
  return x
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']
const isLoopbackHttp = (u: URL): boolean => u.protocol === 'http:' && LOOPBACK.includes(u.hostname)

/** https origin만 받는다. 로컬 개발용 http://localhost·127.0.0.1·[::1]만 예외. 'null'(file:, data:)은 거부. */
function origin(raw: string): string {
  const u = new URL(raw)
  if (u.origin === 'null' || !(u.protocol === 'https:' || isLoopbackHttp(u))) throw new Error(`--origin must be https (or http loopback): ${raw}`)
  return u.origin
}

/** Slack incoming webhook만 받는다(API가 이 주소로 POST한다). 로컬 테스트용 http 루프백 훅은 예외. */
function slackWebhook(raw: string): string {
  const u = new URL(raw)
  if (!(raw.startsWith('https://hooks.slack.com/') || isLoopbackHttp(u))) throw new Error('--slack-webhook must start with https://hooks.slack.com/')
  return u.href
}

const url = process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL is required')
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) })

try {
  if (command === 'project:add') {
    const key = need('key')
    const o = origin(need('origin'))
    // --slack-webhook을 주지 않으면 기존 웹훅을 그대로 둔다
    const slack = typeof v['slack-webhook'] === 'string' ? { slackWebhookUrl: slackWebhook(v['slack-webhook']) } : {}
    const project = await prisma.project.upsert({
      where: { key },
      create: { key, name: need('name'), ...slack },
      update: { name: need('name'), ...slack },
    })
    const existing = await prisma.projectOrigin.findUnique({ where: { origin: o } })
    if (existing && existing.projectId !== project.id && !v.move) {
      throw new Error(`origin ${o} belongs to another project; pass --move to move it`)
    }
    const data = { projectId: project.id, env: need('env'), iamIssuer: need('issuer'), iamJwksUrl: new URL(need('jwks-url')).href }
    await prisma.projectOrigin.upsert({ where: { origin: o }, create: { origin: o, ...data }, update: data })
    console.log(`project ${key}: origin ${o} (${data.env})`)
  } else if (command === 'member:add' || command === 'member:remove') {
    const project = await prisma.project.findUnique({ where: { key: need('project') } })
    if (!project) throw new Error(`project ${need('project')} not found (run project:add first)`)
    const id = { projectId: project.id, issuer: need('issuer'), loginId: need('login-id') }
    if (command === 'member:remove') {
      // 발급된 토큰은 API의 구성원 확인 캐시(60초) 안에 401이 되고, 열린 SSE는 다음 하트비트에 끊긴다
      const { count } = await prisma.projectMember.deleteMany({ where: id })
      if (!count) throw new Error(`member ${id.loginId} not found in ${project.key}`)
      console.log(`member ${id.loginId} removed from ${project.key}`)
    } else {
      const role = need('role')
      if (role !== 'client' && role !== 'vendor') throw new Error('--role must be client or vendor')
      const envs = need('envs').split(',').map((s) => s.trim()).filter(Boolean)
      if (!envs.length) throw new Error('--envs is empty')
      await prisma.projectMember.upsert({
        where: { projectId_issuer_loginId: id },
        create: { ...id, role, orgName: need('org'), envs },
        update: { role, orgName: need('org'), envs },
      })
      console.log(`member ${id.loginId} → ${project.key} [${envs.join(',')}] ${role}`)
    }
  } else {
    throw new Error('usage: admin.ts project:add|member:add|member:remove --...')
  }
} finally {
  await prisma.$disconnect()
}

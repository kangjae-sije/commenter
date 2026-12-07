import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.ts'
import { Config } from '../../src/config.ts'
import { TEST_DATABASE_URL } from './env.ts'

async function start(databaseUrl: string) {
  const config = Object.assign(new Config(), {
    databaseUrl,
    jwtSecret: randomBytes(32).toString('hex'),
    hmacSecret: randomBytes(32).toString('hex'),
  })
  const app = await createApp(config, false)
  await app.listen(0, '127.0.0.1')
  return { app, base: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}` }
}

describe('GET /healthz', () => {
  let up: Awaited<ReturnType<typeof start>>
  let down: Awaited<ReturnType<typeof start>>
  beforeAll(async () => {
    up = await start(TEST_DATABASE_URL)
    // 닫힌 포트: 연결이 바로 거부된다
    down = await start('postgresql://commenter:commenter@127.0.0.1:1/commenter')
  })
  afterAll(async () => {
    await up.app.close()
    await down.app.close()
  })

  it('returns 200 { ok: true } without auth when the DB answers', async () => {
    const res = await fetch(`${up.base}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('is not behind the throttler', async () => {
    const statuses = await Promise.all(Array.from({ length: 20 }, () => fetch(`${up.base}/healthz`).then((r) => r.status)))
    expect(new Set(statuses)).toEqual(new Set([200]))
  })

  it('returns 503 when the DB is down', async () => {
    const res = await fetch(`${down.base}/healthz`)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false })
  })
})

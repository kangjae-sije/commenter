import { BadRequestException, PayloadTooLargeException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { ANCHOR_LIMITS, UpdateThreadRequestSchema } from '@commenter/contracts'
import { Config } from '../../src/config.ts'
import { RxjsEventBus, type BusEvent } from '../../src/events/event-bus.ts'
import { AnchorSizePipe, ZodPipe } from '../../src/http.ts'
import { mentionIds } from '../../src/threads/mentions.ts'

describe('mentionIds', () => {
  it('extracts unique user ids from @[name](id) tokens and ignores malformed ones', () => {
    expect(mentionIds('@[김](u-1) 안녕 @[박](u_2) @[김](u-1) @[](x) @[이](a b) @이름')).toEqual(['u-1', 'u_2'])
    expect(mentionIds('')).toEqual([])
  })
})

describe('RxjsEventBus', () => {
  it('delivers only to subscribers of the same project and env, until unsubscribed', () => {
    const bus = new RxjsEventBus()
    const got: BusEvent[] = []
    const off = bus.subscribe('p1', 'dev', (e) => got.push(e))
    bus.publish({ projectId: 'p1', env: 'dev', event: 'thread.created', threadId: 't1' })
    bus.publish({ projectId: 'p1', env: 'prod', event: 'thread.created', threadId: 't2' })
    bus.publish({ projectId: 'p2', env: 'dev', event: 'thread.created', threadId: 't3' })
    off()
    bus.publish({ projectId: 'p1', env: 'dev', event: 'comment.created', threadId: 't4' })
    expect(got.map((e) => e.threadId)).toEqual(['t1'])
  })
})

describe('pipes', () => {
  it('ZodPipe returns parsed data or a 400 with issue paths', () => {
    const pipe = new ZodPipe(UpdateThreadRequestSchema)
    expect(pipe.transform({ status: 'resolved' })).toEqual({ status: 'resolved' })
    try {
      pipe.transform({ status: 'nope' })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException)
      expect((e as BadRequestException).getResponse()).toMatchObject({ statusCode: 400, issues: [{ path: ['status'] }] })
    }
  })

  it('AnchorSizePipe throws 413 only when the anchor JSON exceeds 16KB', () => {
    const pipe = new AnchorSizePipe()
    const ok = { anchor: { pad: 'x'.repeat(ANCHOR_LIMITS.anchorBytes - 20) } }
    expect(pipe.transform(ok)).toBe(ok)
    expect(() => pipe.transform({ anchor: { pad: '가'.repeat(ANCHOR_LIMITS.anchorBytes / 3 + 10) } })).toThrow(PayloadTooLargeException)
    expect(pipe.transform(null)).toBeNull()
  })
})

describe('Config.fromEnv', () => {
  const env = { DATABASE_URL: 'postgresql://x', JWT_SECRET: 'a'.repeat(64), HMAC_SECRET: 'b'.repeat(64) }

  it('accepts secrets of at least 32 bytes', () => {
    expect(Config.fromEnv(env).jwtSecret).toBe(env.JWT_SECRET)
  })

  it('refuses short or placeholder secrets', () => {
    for (const bad of ['short', 'x'.repeat(31), 'change-me-long-random-but-still-a-placeholder-value']) {
      expect(() => Config.fromEnv({ ...env, JWT_SECRET: bad })).toThrow(/JWT_SECRET/)
      expect(() => Config.fromEnv({ ...env, HMAC_SECRET: bad })).toThrow(/HMAC_SECRET/)
    }
  })
})

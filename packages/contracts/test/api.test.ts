import { describe, expect, it } from 'vitest'
import { SSE_EVENTS as limitsEvents } from '../src/limits.ts'
import {
  ExchangeResponseSchema,
  SSE_EVENTS,
  ThreadListQuerySchema,
  ThreadSchema,
  UpdateThreadRequestSchema,
} from '../src/index.ts'

const thread = {
  id: 't1',
  screenKey: '/orders',
  scope: 'screen',
  anchor: { v: 2 },
  context: {},
  status: 'open',
  askedOutside: false,
  createdById: 'u1',
  createdAt: '2026-12-04T00:00:00.000Z',
  lastActivityAt: '2026-12-04T00:00:00.000Z',
  commentCount: 1,
  unread: false,
  preview: '첫 댓글',
}

describe('API DTO', () => {
  it('ThreadSchema requires preview and accepts unknown anchor versions', () => {
    expect(ThreadSchema.safeParse(thread).success).toBe(true)
    const { preview: _, ...noPreview } = thread
    expect(ThreadSchema.safeParse(noPreview).success).toBe(false)
  })

  it('ThreadListQuerySchema parses mine as a boolean string', () => {
    expect(ThreadListQuerySchema.parse({ mine: 'true', status: 'open' })).toEqual({ mine: true, status: 'open' })
    expect(ThreadListQuerySchema.parse({ mine: 'false' })).toEqual({ mine: false })
    expect(ThreadListQuerySchema.safeParse({ mine: 'maybe' }).success).toBe(false)
    expect(ThreadListQuerySchema.safeParse({ status: 'closed' }).success).toBe(false)
  })

  it('UpdateThreadRequestSchema needs status or askedOutside', () => {
    expect(UpdateThreadRequestSchema.safeParse({ status: 'resolved' }).success).toBe(true)
    expect(UpdateThreadRequestSchema.safeParse({ askedOutside: true }).success).toBe(true)
    expect(UpdateThreadRequestSchema.safeParse({}).success).toBe(false)
  })

  it('ExchangeResponseSchema carries userId', () => {
    expect(ExchangeResponseSchema.safeParse({ token: 'a', hmacKey: 'b' }).success).toBe(false)
    expect(ExchangeResponseSchema.safeParse({ token: 'a', hmacKey: 'b', userId: 'u1' }).success).toBe(true)
  })

  it('SSE event names come from the zod-free limits module', () => {
    expect(SSE_EVENTS).toBe(limitsEvents)
  })
})

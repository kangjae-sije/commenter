import { afterEach, describe, expect, it, vi } from 'vitest'
import { backoff, connectEvents, DEAD_MS } from '../src/sse.ts'
import { sseStream } from './fake-api.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('SSE 클라이언트', () => {
  it('조각난 줄·CRLF를 이어 읽고, ping 주석·모르는 이벤트·깨진 data는 버린다', async () => {
    const s = sseStream()
    const events: [string, string][] = []
    const stop = connectEvents({ open: async () => s.response, onEvent: (e, id) => events.push([e, id]), onReconnect: vi.fn() })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    s.push(': ping\n\nevent: comment.cre')
    s.push('ated\ndata: {"threadId":"t1"}\n')
    s.push('\n: ping\n\nevent: unknown\ndata: {"threadId":"x"}\n\n')
    s.push('event: thread.updated\ndata: not json\n\n')
    s.push('event: thread.updated\r\ndata: {"threadId":"t2"}\r\n\r\n')
    await vi.waitFor(() => expect(events).toEqual([['comment.created', 't1'], ['thread.updated', 't2']]))
    stop()
  })

  it('지터는 ±20%, 기본 간격은 1초에서 두 배씩 30초까지', () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.999999).mockReturnValue(0.5)
    expect(backoff(0)).toBe(800)
    expect(Math.round(backoff(0))).toBe(1200)
    expect([0, 1, 2, 3, 4, 5, 9].map(backoff)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000])
  })

  it('실패하면 1·2·4·8·16·30초 뒤 다시 붙고 다시 조회를 알린다. 바이트를 받은 뒤 끊기면 간격은 1초부터', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    let ok = false
    let opens = 0
    const s = sseStream()
    const onReconnect = vi.fn()
    const stop = connectEvents({
      open: async () => {
        opens++
        if (!ok) throw new Error('down')
        return s.response
      },
      onEvent: vi.fn(),
      onReconnect,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toBe(1)
    for (const wait of [1000, 2000, 4000, 8000, 16000, 30000]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      const before = opens
      await vi.advanceTimersByTimeAsync(1)
      expect(opens).toBe(before + 1)
    }
    ok = true
    await vi.advanceTimersByTimeAsync(30000)
    expect(opens).toBe(8)
    expect(onReconnect).toHaveBeenCalledTimes(1) // 처음 연결이 아니므로 보이는 화면·안 읽음 수를 다시 조회
    ok = false
    s.push(': ping\n\n')
    s.close()
    await vi.advanceTimersByTimeAsync(999)
    expect(opens).toBe(8)
    await vi.advanceTimersByTimeAsync(1)
    expect(opens).toBe(9) // 받았다가 끊기면 다시 1초부터
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(opens).toBe(9) // 멈춘 뒤에는 다시 붙지 않는다
  })

  it('붙자마자 아무것도 없이 끊기면 간격을 돌리지 않는다(재연결 폭주 방지)', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    let opens = 0
    const stop = connectEvents({
      open: async () => {
        opens++
        const s = sseStream()
        s.close()
        return s.response
      },
      onEvent: vi.fn(),
      onReconnect: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000 - 1)
    expect(opens).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(opens).toBe(4)
    stop()
  })

  it('ping이 오는 동안은 살아 있고, 60초 동안 아무것도 안 오면 끊고 다시 붙는다', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const signals: AbortSignal[] = []
    const streams: ReturnType<typeof sseStream>[] = []
    const stop = connectEvents({
      open: async (signal) => {
        signals.push(signal)
        const s = sseStream(signal)
        streams.push(s)
        return s.response
      },
      onEvent: vi.fn(),
      onReconnect: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(25_000)
    streams[0]!.push(': ping\n\n')
    await vi.advanceTimersByTimeAsync(25_000)
    streams[0]!.push(': ping\n\n')
    await vi.advanceTimersByTimeAsync(DEAD_MS - 1)
    expect(signals[0]!.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signals[0]!.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(signals).toHaveLength(2)
    stop()
    expect(signals[1]!.aborted).toBe(true)
  })
})

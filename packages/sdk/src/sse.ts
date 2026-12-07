import type { SseEvent } from '@commenter/contracts'
import { SSE_EVENTS } from '@commenter/contracts/limits'

/** 하트비트가 25초마다 오므로 60초 동안 아무것도 안 오면 죽은 연결로 본다. */
export const DEAD_MS = 60_000

/** 다시 붙기 전 기다릴 시간: 1초에서 두 배씩 30초까지, ±20% 지터(문서 "SSE"). */
export const backoff = (attempt: number): number => Math.min(30_000, 1000 * 2 ** attempt) * (0.8 + Math.random() * 0.4)

export type EventsOptions = {
  /** 인증된 GET /v1/events. 실패하면 던진다. */
  open: (signal: AbortSignal) => Promise<Response>
  onEvent: (event: SseEvent, threadId: string) => void
  /** 끊겼다 다시 붙었다. 놓친 이벤트는 다시 오지 않으므로 보이는 화면과 안 읽음 수를 다시 조회한다(Last-Event-ID 없음). */
  onReconnect: () => void
}

/**
 * fetch 스트림으로 읽는 SSE(EventSource는 Authorization 헤더를 못 보낸다). 끊기거나 죽으면 백오프로 다시 붙는다.
 * 매번 open을 새로 부르므로 다시 교환한 뒤에는 새 토큰으로 붙는다. 돌려준 함수로 멈춘다.
 */
export function connectEvents(o: EventsOptions): () => void {
  let stopped = false
  let ctrl: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined

  const safe = (fn: () => void): void => {
    try {
      fn()
    } catch (e) {
      console.error('[commenter]', e) // SSE 처리도 오류 격리(문서 "SDK 오류 격리")
    }
  }

  const dispatch = (event: string, data: string): void => {
    if (!data || !(SSE_EVENTS as readonly string[]).includes(event)) return
    safe(() => {
      const { threadId } = JSON.parse(data) as { threadId?: unknown }
      if (typeof threadId === 'string') o.onEvent(event as SseEvent, threadId)
    })
  }

  /** 본문을 줄 단위로 읽는다. 주석 줄(`: ping`)은 버리지만 받은 바이트는 모두 살아 있다는 신호다. */
  async function read(body: ReadableStream<Uint8Array>, alive: () => void): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let event = ''
    let data: string[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      alive()
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r\n|\r|\n/)
      buf = lines.pop()!
      for (const line of lines) {
        if (!line) {
          dispatch(event, data.join('\n'))
          event = ''
          data = []
          continue
        }
        if (line[0] === ':') continue
        const i = line.indexOf(':')
        const field = i < 0 ? line : line.slice(0, i)
        const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
    }
  }

  async function loop(): Promise<void> {
    let attempt = 0
    for (let n = 0; !stopped; n++) {
      const c = (ctrl = new AbortController())
      let dead: ReturnType<typeof setTimeout> | undefined
      const alive = (): void => {
        clearTimeout(dead)
        dead = setTimeout(() => c.abort(), DEAD_MS)
      }
      try {
        alive()
        const res = await o.open(c.signal)
        if (n) safe(o.onReconnect)
        // 간격은 바이트(ping 포함)를 받아야 처음으로 돌린다: 붙자마자 끊는 프록시면 1초마다 다시 붙고 다시 조회하지 않게
        if (res.body)
          await read(res.body, () => {
            attempt = 0
            alive()
          })
      } catch {
        // 끊김·네트워크·인증 실패: 아래에서 기다렸다 다시 붙는다
      } finally {
        clearTimeout(dead)
        c.abort()
      }
      if (stopped) return
      await new Promise<void>((r) => {
        wake = r
        timer = setTimeout(r, backoff(attempt++))
      })
    }
  }

  void loop()
  return () => {
    stopped = true
    ctrl?.abort()
    clearTimeout(timer)
    wake?.()
  }
}

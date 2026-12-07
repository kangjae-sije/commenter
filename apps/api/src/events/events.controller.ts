import { Controller, Get, HttpException, HttpStatus, Res } from '@nestjs/common'
import type { Response } from 'express'
import { Membership } from '../auth/auth.guard.ts'
import { Config } from '../config.ts'
import { AuthCtx, type Auth } from '../http.ts'
import { EventBus } from './event-bus.ts'

/**
 * GET /v1/events. SDK는 Authorization 헤더 때문에 fetch 스트림으로 읽는다.
 * 25초 하트비트(주석 줄), commenter JWT 만료 시각에 끊는다. 놓친 이벤트는 다시 보내지 않는다(재연결 뒤 SDK가 다시 조회).
 * 사용자당 동시 연결은 Config.sseMaxPerUser개(넘으면 429). 구성원에서 빠지면 다음 하트비트에 끊는다.
 */
@Controller()
export class EventsController {
  private readonly open = new Map<string, number>()

  constructor(
    private readonly bus: EventBus,
    private readonly membership: Membership,
    private readonly config: Config,
  ) {}

  @Get('events')
  events(@AuthCtx() auth: Auth, @Res() res: Response): void {
    const n = this.open.get(auth.userId) ?? 0
    if (n >= this.config.sseMaxPerUser) throw new HttpException('too many event streams', HttpStatus.TOO_MANY_REQUESTS)
    this.open.set(auth.userId, n + 1)

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write(': connected\n\n')
    const unsubscribe = this.bus.subscribe(auth.projectId, auth.env, (e) => {
      res.write(`event: ${e.event}\ndata: ${JSON.stringify({ threadId: e.threadId })}\n\n`)
    })
    const ping = setInterval(() => {
      this.membership.active(auth).then(
        (ok) => {
          if (res.writableEnded) return
          if (ok) res.write(': ping\n\n')
          else res.end()
        },
        () => undefined, // DB 오류면 이번 하트비트만 건너뛴다
      )
    }, this.config.heartbeatMs)
    const expire = setTimeout(() => res.end(), Math.max(0, auth.exp * 1000 - Date.now()))
    // 클라이언트가 끊거나 만료·회수로 end()하면 모두 res 'close'로 온다
    res.on('close', () => {
      unsubscribe()
      clearInterval(ping)
      clearTimeout(expire)
      const left = (this.open.get(auth.userId) ?? 1) - 1
      if (left > 0) this.open.set(auth.userId, left)
      else this.open.delete(auth.userId)
    })
  }
}

import { Injectable } from '@nestjs/common'
import { filter, Subject } from 'rxjs'
import type { SseEvent } from '@commenter/contracts'

export type BusEvent = { projectId: string; env: string; event: SseEvent; threadId: string }

/**
 * SSE 이벤트 전달 경계(D13). v1은 API 1대라 프로세스 안 RxJS 구현을 쓴다.
 * 인스턴스를 늘리기 전에 Postgres LISTEN/NOTIFY 구현으로 바꾼다(TODOS.md).
 */
export abstract class EventBus {
  /** 트랜잭션 커밋 뒤에만 부른다. */
  abstract publish(event: BusEvent): void
  /** 프로젝트·환경 단위로 받는다. 돌려준 함수로 해지한다. */
  abstract subscribe(projectId: string, env: string, cb: (event: BusEvent) => void): () => void
}

@Injectable()
export class RxjsEventBus extends EventBus {
  private readonly subject = new Subject<BusEvent>()

  publish(event: BusEvent): void {
    this.subject.next(event)
  }

  subscribe(projectId: string, env: string, cb: (event: BusEvent) => void): () => void {
    const sub = this.subject.pipe(filter((e) => e.projectId === projectId && e.env === env)).subscribe(cb)
    return () => sub.unsubscribe()
  }
}

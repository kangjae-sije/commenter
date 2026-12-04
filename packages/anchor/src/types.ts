import type { Anchor, AnchorContext, ScreenContext } from '@commenter/contracts'

export type EngineOptions = {
  /** 행 지문 HMAC 키(토큰 교환 응답). 문자열은 UTF-8 바이트로 쓴다. */
  hmacKey: string | Uint8Array
  langKey?: string
  keepQuery?: string[]
  shellSelector?: string
  /** SDK 호스트 선택자. 그 안의 변경·이벤트·요소는 무시한다. */
  ignoreSelector?: string
  /** 진입점에서 잡은 예외를 받는다. 기본은 console.error. */
  onError?: (error: unknown) => void
}

export type Point = { x: number; y: number }
export type Rect = { x: number; y: number; width: number; height: number }

/** 대상 결정(pick) 결과. element는 고른 요소(cell이면 td/th, row면 tr). offset은 대상 사각형 안 0~1 좌표. */
export type Target = {
  kind: 'element' | 'cell' | 'row'
  element: Element
  doc: Document
  offset?: Point
}

export type PickResult =
  | { ok: true; target: Target; rect: Rect }
  | { ok: false; reason: 'grid' | 'none'; rect?: Rect }

export type CaptureResult =
  | { ok: true; anchor: Anchor; context: AnchorContext; recordId?: string }
  | { ok: false; reason: 'indistinct' | 'grid' | 'too-large' }

export type CaptureOptions = { scope?: 'screen' | 'record' }

export type ResolveStatus = 'found' | 'degraded' | 'ambiguous' | 'pending' | 'missing' | 'other-lang'

export type Resolution = {
  status: ResolveStatus
  /** found면 대상, degraded면 행의 첫 보이는 셀. */
  element?: Element
  /** 최상위 창 좌표의 핀 위치. 스크롤 영역 밖이거나 숨은 문서면 null. */
  pin?: Point | null
}

export type TrackedThread = {
  id: string
  anchor: Anchor
  /** 있으면 recordId가 같은 문서에서만 찾는다(D18, R2-2). */
  recordKey?: string
}

export type ScreenInfo = ScreenContext & { title?: string }
export type ScreensEvent = { revision: number; contexts: ScreenInfo[] }

export type PickHandlers = {
  onHover?: (result: PickResult | null) => void
  onPick: (result: PickResult) => void
  onCancel?: () => void
}

export type AnchorEngine = {
  attach(win: Window): void
  pick(point: Point): PickResult
  capture(target: Target, options?: CaptureOptions): CaptureResult
  track(threads: TrackedThread[]): void
  onScreens(cb: (event: ScreensEvent) => void): () => void
  onChange(cb: (results: ReadonlyMap<string, Resolution>) => void): () => void
  /** 대상 고르기 모드. 붙인 모든 창에 capture 단계 리스너를 건다. null이면 끈다. */
  setPicking(handlers: PickHandlers | null): void
  detach(): void
}

/** 콘솔·순수 함수용 옵션(엔진 옵션의 일부). */
export type FnOptions = Pick<EngineOptions, 'hmacKey' | 'langKey' | 'keepQuery' | 'shellSelector' | 'ignoreSelector'> & {
  /** 핀 좌표의 기준 창. 기본은 문서의 최상위 창. */
  root?: Window
}

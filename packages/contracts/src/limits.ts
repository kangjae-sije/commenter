// zod 없는 런타임 상수. 브라우저 번들(anchor, sdk)은 여기서 가져와 zod를 싣지 않는다(SDK 60KB gzip 예산).

/** 앵커 크기 상한(입력 검증 > 앵커 크기 상한). SDK는 캡처 때 자르고 API는 넘으면 413. */
export const ANCHOR_LIMITS = {
  columns: 60,
  text: 80,
  path: 6,
  context: 200,
  anchorBytes: 16 * 1024,
} as const

export const DEFAULT_KEEP_QUERY = ['tab', 'view', 'category', 'tabStatus']
export const DEFAULT_LANG_KEY = 'i18nextLng'

/**
 * GET /v1/events 이벤트 이름. 메시지는 `event: <이름>\ndata: {"threadId":"..."}\n\n`(data는 SseEventData).
 * 하트비트는 25초마다 주석 줄 `: ping\n\n`이고 SDK 파서는 무시한다.
 */
export const SSE_EVENTS = ['thread.created', 'thread.updated', 'comment.created'] as const

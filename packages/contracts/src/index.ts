import { z } from 'zod'
import { ANCHOR_LIMITS, SSE_EVENTS } from './limits.ts'

export { ANCHOR_LIMITS, DEFAULT_KEEP_QUERY, DEFAULT_LANG_KEY, SSE_EVENTS } from './limits.ts'

const text = z.string().max(ANCHOR_LIMITS.text)
const hmacHex = z.string().regex(/^[0-9a-f]{16}$/)

export const ElementSigSchema = z.object({
  tag: z.string().min(1).max(40),
  role: z.string().max(40).optional(),
  name: text.optional(),
  text: text.optional(),
  label: text.optional(),
  id: text.optional(),
  attrs: z
    .object({ type: text, name: text, placeholder: text, href: z.string().max(ANCHOR_LIMITS.context) })
    .partial()
    .strict(),
  landmark: text.optional(),
  path: z.array(z.string().max(ANCHOR_LIMITS.text)).max(ANCHOR_LIMITS.path),
  sibling: z.number().int().min(0),
})

export const TableSigSchema = z.object({
  headers: z.array(text).max(ANCHOR_LIMITS.columns),
  landmark: text.optional(),
  nth: z.number().int().min(0),
})

export const RowSigSchema = z.object({
  cells: z
    .record(text, hmacHex)
    .refine((c) => Object.keys(c).length <= ANCHOR_LIMITS.columns, 'too many cells'),
  keyHeaders: z.array(text).max(ANCHOR_LIMITS.columns),
})

export const ColumnSigSchema = z.object({ header: text, index: z.number().int().min(0) })

export const AnchorTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('element'), el: ElementSigSchema }),
  z.object({ kind: z.literal('cell'), table: TableSigSchema, row: RowSigSchema, column: ColumnSigSchema }),
  z.object({ kind: z.literal('row'), table: TableSigSchema, row: RowSigSchema }),
])

const unit = z.number().min(0).max(1)

export const AnchorSchema = z
  .object({
    v: z.literal(1),
    screen: z.object({ key: z.string().min(1).max(ANCHOR_LIMITS.context), title: z.string().max(ANCHOR_LIMITS.context).optional() }),
    lang: z.string().max(40).optional(),
    scope: z.enum(['screen', 'record']),
    container: z.object({ kind: z.literal('dialog'), title: text }).optional(),
    target: AnchorTargetSchema,
    offset: z.object({ x: unit, y: unit }),
  })
  .refine((a) => new TextEncoder().encode(JSON.stringify(a)).length <= ANCHOR_LIMITS.anchorBytes, 'anchor too large')

/** 찾지 못했을 때 패널에 보여줄 평문 맥락. */
export const AnchorContextSchema = z.object({
  screenTitle: z.string().max(ANCHOR_LIMITS.context).optional(),
  targetText: z.string().max(ANCHOR_LIMITS.context).optional(),
  columnHeader: z.string().max(ANCHOR_LIMITS.context).optional(),
  rowSummary: z.array(z.string().max(ANCHOR_LIMITS.context)).max(3).optional(),
})

export type ElementSig = z.infer<typeof ElementSigSchema>
export type TableSig = z.infer<typeof TableSigSchema>
export type RowSig = z.infer<typeof RowSigSchema>
export type ColumnSig = z.infer<typeof ColumnSigSchema>
export type AnchorTarget = z.infer<typeof AnchorTargetSchema>
export type Anchor = z.infer<typeof AnchorSchema>
export type AnchorContext = z.infer<typeof AnchorContextSchema>

// ---- API DTO (/v1). 문서의 API 표와 데이터 모델에 적힌 만큼만 ----

/** 엔진 onScreens의 화면 컨텍스트이자 POST /threads/query 본문 항목. */
export const ScreenContextSchema = z.object({
  screenKey: z.string().min(1).max(ANCHOR_LIMITS.context),
  recordId: z.string().max(ANCHOR_LIMITS.context).optional(),
})
export const ThreadQueryRequestSchema = z.array(ScreenContextSchema).min(1).max(5)

export const ExchangeRequestSchema = z.object({ project: z.string().min(1).max(40) })
/** token은 commenter JWT(1시간, Authorization: Bearer로 /v1 전체에 쓴다), userId는 현재 사용자. */
export const ExchangeResponseSchema = z.object({ token: z.string(), hmacKey: z.string(), userId: z.string() })

export const CommentKindSchema = z.enum(['text', 'confirmed', 'reopened'])
export const ThreadStatusSchema = z.enum(['open', 'resolved'])
const body = z.string().min(1).max(5000)

export const CommentSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  authorId: z.string(),
  kind: CommentKindSchema,
  body: z.string().max(5000),
  mentions: z.array(z.string()),
  clientOpId: z.uuid().optional(),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().optional(),
  deletedAt: z.iso.datetime().optional(),
})

export const ThreadSchema = z.object({
  id: z.string(),
  screenKey: z.string(),
  screenTitle: z.string().optional(),
  scope: z.enum(['screen', 'record']),
  recordKey: z.string().optional(),
  anchor: z.unknown(), // 모르는 v도 받아 패널에 "새 버전에서 작성됨"으로 보여준다(R2-8)
  context: AnchorContextSchema,
  status: ThreadStatusSchema,
  askedOutside: z.boolean(),
  createdById: z.string(),
  resolvedById: z.string().optional(),
  resolvedAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
  lastActivityAt: z.iso.datetime(),
  commentCount: z.number().int().min(0),
  unread: z.boolean(),
  /** 첫 text 댓글 본문 앞 80자(핀 aria-label, 목록). 지워졌으면 빈 문자열. */
  preview: z.string(),
})

export const CreateThreadRequestSchema = z.object({
  anchor: AnchorSchema,
  context: AnchorContextSchema,
  recordKey: z.string().max(ANCHOR_LIMITS.context).optional(),
  body,
  clientOpId: z.uuid(),
})
export const CreateCommentRequestSchema = z.object({ body, clientOpId: z.uuid() })
export const UpdateCommentRequestSchema = z.object({ body })
/** status: 확정·재개(구성원 누구나, D26). askedOutside: vendor만(D22), client가 보내면 403. */
export const UpdateThreadRequestSchema = z
  .object({ status: ThreadStatusSchema.optional(), askedOutside: z.boolean().optional() })
  .refine((r) => r.status !== undefined || r.askedOutside !== undefined, 'empty update')

/** GET /threads 쿼리. cursor는 직전 응답의 next를 그대로 보낸다(불투명 문자열). */
export const ThreadListQuerySchema = z.object({
  status: ThreadStatusSchema.optional(),
  mine: z.stringbool().optional(),
  cursor: z.string().max(200).optional(),
})
/** GET /threads 응답. 최근 활동순 50개씩, next가 없으면 마지막 페이지. */
export const ThreadListResponseSchema = z.object({ items: z.array(ThreadSchema), next: z.string().optional() })
/** POST /threads 응답. 같은 clientOpId면 처음 만든 스레드·댓글. */
export const CreateThreadResponseSchema = z.object({ thread: ThreadSchema, comment: CommentSchema })
/** GET /threads/:id/comments 응답. lastReadAt은 새 댓글 배경용 내 읽음 시각(없으면 한 번도 안 읽음). */
export const CommentListResponseSchema = z.object({ comments: z.array(CommentSchema), lastReadAt: z.iso.datetime().optional() })
export const UnreadCountResponseSchema = z.object({ count: z.number().int().min(0) })

export const MemberRoleSchema = z.enum(['client', 'vendor'])
/** GET /members?q= 항목. 첫 교환을 마친 구성원만. orgName은 회사 배지 글자. */
export const MemberSchema = z.object({ id: z.string(), name: z.string(), orgName: z.string(), role: MemberRoleSchema })
export const MembersQuerySchema = z.object({ q: z.string().max(80).optional() })

export const SseEventDataSchema = z.object({ threadId: z.string() })
/** 오류 응답 본문(Nest 기본 형식). 400 검증 실패는 issues에 zod 오류 목록. */
export const ErrorResponseSchema = z.object({
  statusCode: z.number().int(),
  message: z.string(),
  error: z.string().optional(),
  issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })).optional(),
})

export type ScreenContext = z.infer<typeof ScreenContextSchema>
export type ExchangeRequest = z.infer<typeof ExchangeRequestSchema>
export type ExchangeResponse = z.infer<typeof ExchangeResponseSchema>
export type Comment = z.infer<typeof CommentSchema>
export type Thread = z.infer<typeof ThreadSchema>
export type CreateThreadRequest = z.infer<typeof CreateThreadRequestSchema>
export type CreateCommentRequest = z.infer<typeof CreateCommentRequestSchema>
export type UpdateCommentRequest = z.infer<typeof UpdateCommentRequestSchema>
export type UpdateThreadRequest = z.infer<typeof UpdateThreadRequestSchema>
export type ThreadListQuery = z.infer<typeof ThreadListQuerySchema>
export type ThreadListResponse = z.infer<typeof ThreadListResponseSchema>
export type CreateThreadResponse = z.infer<typeof CreateThreadResponseSchema>
export type CommentListResponse = z.infer<typeof CommentListResponseSchema>
export type UnreadCountResponse = z.infer<typeof UnreadCountResponseSchema>
export type MemberRole = z.infer<typeof MemberRoleSchema>
export type Member = z.infer<typeof MemberSchema>
export type SseEventData = z.infer<typeof SseEventDataSchema>
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>
export type SseEvent = (typeof SSE_EVENTS)[number]

/** `Commenter.init` 옵션(고객사 쪽 설치). */
export type InitOptions = {
  project: string
  tokenKey: string
  apiUrl?: string
  keepQuery?: string[]
  shellSelector?: string
  langKey?: string
}

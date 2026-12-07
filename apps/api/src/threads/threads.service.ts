import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import type {
  AnchorContext,
  Comment as CommentDto,
  CommentListResponse,
  CreateCommentRequest,
  CreateThreadRequest,
  CreateThreadResponse,
  Member,
  ScreenContext,
  Thread as ThreadDto,
  ThreadListQuery,
  ThreadListResponse,
  UpdateThreadRequest,
} from '@commenter/contracts'
import { EventBus } from '../events/event-bus.ts'
import { Prisma, type Comment } from '../generated/prisma/client.ts'
import type { Auth } from '../http.ts'
import { PrismaService } from '../prisma.service.ts'
import { SlackService } from '../slack.service.ts'
import { mentionIds } from './mentions.ts'

const PAGE = 50
type Tx = Prisma.TransactionClient

/** 목록 표시용으로 스레드와 함께 읽는 것: 첫 text 댓글(preview), 내 읽음, 지워지지 않은 text 댓글 수. */
const includeFor = (userId: string) =>
  ({
    comments: { where: { kind: 'text' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { body: true } },
    reads: { where: { userId }, select: { lastReadAt: true } },
    _count: { select: { comments: { where: { kind: 'text', deletedAt: null } } } },
  }) satisfies Prisma.ThreadInclude
type ThreadRow = Prisma.ThreadGetPayload<{ include: ReturnType<typeof includeFor> }>

const scopeOf = (auth: Auth) => ({ projectId: auth.projectId, env: auth.env })
const isUnique = (e: unknown): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'

/**
 * packages/sdk/src/memory-store.ts와 같은 의미를 DB로 옮긴 것.
 * 쓰기는 각각 $transaction 하나이고, SSE·Slack은 커밋 뒤 새로 만들었을 때만 보낸다(clientOpId 재시도는 보내지 않음).
 */
@Injectable()
export class ThreadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly slack: SlackService,
  ) {}

  async query(auth: Auth, contexts: ScreenContext[]): Promise<ThreadDto[]> {
    const rows = await this.prisma.thread.findMany({
      where: {
        ...scopeOf(auth),
        OR: contexts.map((c) => ({
          screenKey: c.screenKey,
          OR: [{ recordKey: null }, ...(c.recordId ? [{ recordKey: c.recordId }] : [])],
        })),
      },
      include: includeFor(auth.userId),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    return this.views(auth, rows)
  }

  async list(auth: Auth, q: ThreadListQuery): Promise<ThreadListResponse> {
    const uid = auth.userId
    const and: Prisma.ThreadWhereInput[] = []
    if (q.mine) and.push({ OR: [{ createdById: uid }, { comments: { some: { authorId: uid } } }] })
    if (q.cursor) {
      const [at, id] = decodeCursor(q.cursor)
      and.push({ OR: [{ lastActivityAt: { lt: at } }, { lastActivityAt: at, id: { lt: id } }] })
    }
    const rows = await this.prisma.thread.findMany({
      where: { ...scopeOf(auth), ...(q.status ? { status: q.status } : {}), AND: and },
      include: includeFor(uid),
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
    })
    const items = await this.views(auth, rows.slice(0, PAGE))
    const last = rows[PAGE - 1]
    return rows.length > PAGE && last ? { items, next: encodeCursor(last.lastActivityAt, last.id) } : { items }
  }

  async create(auth: Auth, req: CreateThreadRequest): Promise<CreateThreadResponse> {
    const uid = auth.userId
    const prev = await this.byOp(uid, req.clientOpId)
    if (prev) return this.replay(auth, prev)
    const mentions = await this.mentions(auth, req.body)
    let created: { threadId: string; comment: Comment }
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const at = new Date()
        const t = await tx.thread.create({
          data: {
            ...scopeOf(auth),
            screenKey: req.anchor.screen.key,
            screenTitle: req.anchor.screen.title ?? null,
            scope: req.anchor.scope,
            recordKey: req.recordKey ?? null,
            anchor: req.anchor as Prisma.InputJsonValue,
            context: req.context as Prisma.InputJsonValue,
            createdById: uid,
            createdAt: at,
            lastActivityAt: at,
          },
        })
        const comment = await tx.comment.create({
          data: { threadId: t.id, authorId: uid, kind: 'text', body: req.body, mentions, clientOpId: req.clientOpId, createdAt: at },
        })
        await touchRead(tx, uid, t.id, at)
        return { threadId: t.id, comment }
      })
    } catch (e) {
      // 같은 clientOpId가 동시에 두 번 오면 늦은 쪽은 유일 제약에서 통째로 되돌려지고 먼저 만든 것을 돌려준다
      const won = isUnique(e) ? await this.byOp(uid, req.clientOpId) : null
      if (won) return this.replay(auth, won)
      throw e
    }
    this.bus.publish({ ...scopeOf(auth), event: 'thread.created', threadId: created.threadId })
    this.slack.notify(created.threadId, uid, req.body)
    return { thread: await this.view(auth, created.threadId), comment: toComment(created.comment) }
  }

  async update(auth: Auth, id: string, req: UpdateThreadRequest): Promise<ThreadDto> {
    const uid = auth.userId
    await this.thread(auth, id)
    if (req.askedOutside !== undefined) {
      const me = await this.prisma.projectMember.findFirst({ where: { projectId: auth.projectId, userId: uid } })
      if (me?.role !== 'vendor') throw new ForbiddenException('askedOutside is vendor-only')
    }
    const { changed, resolved } = await this.prisma.$transaction(async (tx) => {
      let changed = false
      let resolved = false
      if (req.status) {
        const at = new Date()
        const done = req.status === 'resolved'
        // 상태가 실제로 바뀐 요청만 확정·재개 항목을 남긴다(동시에 두 명이 확정해도 한 번)
        const r = await tx.thread.updateMany({
          where: { id, status: { not: req.status } },
          data: { status: req.status, resolvedById: done ? uid : null, resolvedAt: done ? at : null, lastActivityAt: at },
        })
        if (r.count) {
          await tx.comment.create({ data: { threadId: id, authorId: uid, kind: done ? 'confirmed' : 'reopened', createdAt: at } })
          await touchRead(tx, uid, id, at)
          changed = true
          resolved = done
        }
      }
      if (req.askedOutside !== undefined) {
        const r = await tx.thread.updateMany({ where: { id, askedOutside: !req.askedOutside }, data: { askedOutside: req.askedOutside } })
        changed ||= r.count > 0
      }
      return { changed, resolved }
    })
    if (changed) this.bus.publish({ ...scopeOf(auth), event: 'thread.updated', threadId: id })
    if (resolved) this.slack.notify(id, uid, '해결함')
    return this.view(auth, id)
  }

  async comments(auth: Auth, threadId: string): Promise<CommentListResponse> {
    await this.thread(auth, threadId)
    const [rows, read] = await Promise.all([
      this.prisma.comment.findMany({ where: { threadId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.threadRead.findUnique({ where: { userId_threadId: { userId: auth.userId, threadId } } }),
    ])
    return { comments: rows.map(toComment), ...(read ? { lastReadAt: read.lastReadAt.toISOString() } : {}) }
  }

  async addComment(auth: Auth, threadId: string, req: CreateCommentRequest): Promise<CommentDto> {
    const uid = auth.userId
    await this.thread(auth, threadId)
    const prev = await this.byOp(uid, req.clientOpId)
    if (prev) return this.replayComment(threadId, prev)
    const mentions = await this.mentions(auth, req.body)
    let comment: Comment
    try {
      comment = await this.prisma.$transaction(async (tx) => {
        const at = new Date()
        // 열린 스레드일 때만 lastActivityAt을 올린다. 0행이면 확정된 스레드(재개 전까지 읽기 전용, D26)
        const r = await tx.thread.updateMany({ where: { id: threadId, status: 'open' }, data: { lastActivityAt: at } })
        if (!r.count) throw new ConflictException('thread is resolved')
        const c = await tx.comment.create({
          data: { threadId, authorId: uid, kind: 'text', body: req.body, mentions, clientOpId: req.clientOpId, createdAt: at },
        })
        await touchRead(tx, uid, threadId, at)
        return c
      })
    } catch (e) {
      const won = isUnique(e) ? await this.byOp(uid, req.clientOpId) : null
      if (won) return this.replayComment(threadId, won)
      throw e
    }
    this.bus.publish({ ...scopeOf(auth), event: 'comment.created', threadId })
    if (mentions.length) this.slack.notify(threadId, uid, req.body)
    return toComment(comment)
  }

  async editComment(auth: Auth, id: string, body: string): Promise<CommentDto> {
    const c = await this.ownComment(auth, id)
    const mentions = await this.mentions(auth, body)
    const updated = await this.prisma.comment.update({ where: { id }, data: { body, mentions, editedAt: new Date() } })
    this.bus.publish({ ...scopeOf(auth), event: 'thread.updated', threadId: c.threadId })
    return toComment(updated)
  }

  /** 본문·멘션을 비우고 deletedAt만 남긴다(D14). 행은 스레드와 함께 지워진다. */
  async deleteComment(auth: Auth, id: string): Promise<CommentDto> {
    const c = await this.ownComment(auth, id)
    const updated = await this.prisma.comment.update({ where: { id }, data: { body: '', mentions: [], deletedAt: new Date() } })
    this.bus.publish({ ...scopeOf(auth), event: 'thread.updated', threadId: c.threadId })
    return toComment(updated)
  }

  async markRead(auth: Auth, threadId: string): Promise<void> {
    await this.thread(auth, threadId)
    await touchRead(this.prisma, auth.userId, threadId, new Date())
  }

  /** 내가 만들었거나, 댓글을 썼거나, 멘션된 스레드 중 lastActivityAt > lastReadAt(읽음 행 없음 = 안 읽음). views의 unread와 같은 규칙. */
  async unreadCount(auth: Auth): Promise<number> {
    const uid = auth.userId
    const [row] = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM "Thread" t
      LEFT JOIN "ThreadRead" r ON r."threadId" = t.id AND r."userId" = ${uid}
      WHERE t."projectId" = ${auth.projectId} AND t.env = ${auth.env}
        AND (r."lastReadAt" IS NULL OR t."lastActivityAt" > r."lastReadAt")
        AND (t."createdById" = ${uid} OR EXISTS (
          SELECT 1 FROM "Comment" c
          WHERE c."threadId" = t.id AND (c."authorId" = ${uid} OR c.mentions @> ARRAY[${uid}]::text[])
        ))`
    return row?.count ?? 0
  }

  /** 멘션 후보: 이 환경에 들어올 수 있고 첫 교환을 마친(userId 있음) 구성원. */
  async members(auth: Auth, q = ''): Promise<Member[]> {
    const s = q.trim()
    const rows = await this.prisma.projectMember.findMany({
      where: {
        projectId: auth.projectId,
        envs: { has: auth.env },
        userId: { not: null },
        ...(s
          ? { OR: [{ orgName: { contains: s, mode: 'insensitive' } }, { user: { name: { contains: s, mode: 'insensitive' } } }] }
          : {}),
      },
      include: { user: true },
      orderBy: { addedAt: 'asc' },
      take: 200,
    })
    return rows.flatMap((m) => (m.user ? [{ id: m.user.id, name: m.user.name, orgName: m.orgName, role: m.role }] : []))
  }

  private async thread(auth: Auth, id: string) {
    const t = await this.prisma.thread.findFirst({ where: { id, ...scopeOf(auth) } })
    if (!t) throw new NotFoundException()
    return t
  }

  private async view(auth: Auth, id: string): Promise<ThreadDto> {
    const row = await this.prisma.thread.findUniqueOrThrow({ where: { id }, include: includeFor(auth.userId) })
    return (await this.views(auth, [row]))[0]!
  }

  private async views(auth: Auth, rows: ThreadRow[]): Promise<ThreadDto[]> {
    if (!rows.length) return []
    const uid = auth.userId
    const mine = await this.prisma.comment.findMany({
      where: { threadId: { in: rows.map((t) => t.id) }, OR: [{ authorId: uid }, { mentions: { has: uid } }] },
      select: { threadId: true },
      distinct: ['threadId'],
    })
    const involved = new Set(mine.map((c) => c.threadId))
    return rows.map((t) => toThread(t, t.createdById === uid || involved.has(t.id)))
  }

  private byOp(authorId: string, clientOpId: string): Promise<Comment | null> {
    return this.prisma.comment.findUnique({ where: { authorId_clientOpId: { authorId, clientOpId } } })
  }

  private async replay(auth: Auth, prev: Comment): Promise<CreateThreadResponse> {
    await this.thread(auth, prev.threadId).catch(() => {
      throw new ConflictException('clientOpId already used')
    })
    return { thread: await this.view(auth, prev.threadId), comment: toComment(prev) }
  }

  private replayComment(threadId: string, prev: Comment): CommentDto {
    if (prev.threadId !== threadId) throw new ConflictException('clientOpId already used')
    return toComment(prev)
  }

  private async ownComment(auth: Auth, id: string): Promise<Comment> {
    const c = await this.prisma.comment.findUnique({ where: { id }, include: { thread: true } })
    if (!c || c.thread.projectId !== auth.projectId || c.thread.env !== auth.env) throw new NotFoundException()
    if (c.authorId !== auth.userId || c.kind !== 'text') throw new ForbiddenException()
    if (c.deletedAt) throw new NotFoundException()
    if (c.thread.status === 'resolved') throw new ConflictException('thread is resolved')
    return c
  }

  /** 본문의 멘션 토큰 중 같은 프로젝트·환경 구성원의 userId만 남긴다. 나머지는 평문으로 둔다. */
  private async mentions(auth: Auth, body: string): Promise<string[]> {
    const ids = mentionIds(body)
    if (!ids.length) return []
    const found = await this.prisma.projectMember.findMany({
      where: { projectId: auth.projectId, envs: { has: auth.env }, userId: { in: ids } },
      select: { userId: true },
    })
    const ok = new Set(found.map((m) => m.userId))
    return ids.filter((id) => ok.has(id))
  }
}

/** 내가 만들거나 쓰면 같은 트랜잭션에서 내 읽음도 그 시각으로 올린다. */
function touchRead(tx: Tx, userId: string, threadId: string, at: Date) {
  return tx.threadRead.upsert({
    where: { userId_threadId: { userId, threadId } },
    create: { userId, threadId, lastReadAt: at },
    update: { lastReadAt: at },
  })
}

function toThread(t: ThreadRow, involved: boolean): ThreadDto {
  const read = t.reads[0]?.lastReadAt
  return {
    id: t.id,
    screenKey: t.screenKey,
    ...(t.screenTitle != null ? { screenTitle: t.screenTitle } : {}),
    scope: t.scope,
    ...(t.recordKey != null ? { recordKey: t.recordKey } : {}),
    anchor: t.anchor,
    context: t.context as AnchorContext,
    status: t.status,
    askedOutside: t.askedOutside,
    createdById: t.createdById,
    ...(t.resolvedById != null ? { resolvedById: t.resolvedById } : {}),
    ...(t.resolvedAt ? { resolvedAt: t.resolvedAt.toISOString() } : {}),
    createdAt: t.createdAt.toISOString(),
    lastActivityAt: t.lastActivityAt.toISOString(),
    commentCount: t._count.comments,
    unread: involved && (!read || t.lastActivityAt > read),
    preview: (t.comments[0]?.body ?? '').slice(0, 80),
  }
}

function toComment(c: Comment): CommentDto {
  return {
    id: c.id,
    threadId: c.threadId,
    authorId: c.authorId,
    kind: c.kind,
    body: c.body,
    mentions: c.mentions,
    ...(c.clientOpId ? { clientOpId: c.clientOpId } : {}),
    createdAt: c.createdAt.toISOString(),
    ...(c.editedAt ? { editedAt: c.editedAt.toISOString() } : {}),
    ...(c.deletedAt ? { deletedAt: c.deletedAt.toISOString() } : {}),
  }
}

const encodeCursor = (at: Date, id: string): string => Buffer.from(JSON.stringify([at.toISOString(), id])).toString('base64url')

function decodeCursor(cursor: string): [Date, string] {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[]
    const d = new Date(at as string)
    if (typeof id === 'string' && !Number.isNaN(d.getTime())) return [d, id]
  } catch {
    // 아래 400
  }
  throw new BadRequestException('invalid cursor')
}

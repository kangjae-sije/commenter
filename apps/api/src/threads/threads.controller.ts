import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common'
import {
  CreateCommentRequestSchema,
  CreateThreadRequestSchema,
  MembersQuerySchema,
  ThreadListQuerySchema,
  ThreadQueryRequestSchema,
  UpdateCommentRequestSchema,
  UpdateThreadRequestSchema,
  type Comment,
  type CommentListResponse,
  type CreateCommentRequest,
  type CreateThreadRequest,
  type CreateThreadResponse,
  type Member,
  type ScreenContext,
  type Thread,
  type ThreadListQuery,
  type ThreadListResponse,
  type UnreadCountResponse,
  type UpdateThreadRequest,
} from '@commenter/contracts'
import { AnchorSizePipe, AuthCtx, ZodPipe, type Auth } from '../http.ts'
import { ThreadsService } from './threads.service.ts'

/** 설계 문서 API 표(/v1). 범위는 모두 토큰의 pid·env. */
@Controller()
export class ThreadsController {
  constructor(private readonly threads: ThreadsService) {}

  @Post('threads/query')
  @HttpCode(200)
  query(@AuthCtx() auth: Auth, @Body(new ZodPipe(ThreadQueryRequestSchema)) body: ScreenContext[]): Promise<Thread[]> {
    return this.threads.query(auth, body)
  }

  @Get('threads')
  list(@AuthCtx() auth: Auth, @Query(new ZodPipe(ThreadListQuerySchema)) q: ThreadListQuery): Promise<ThreadListResponse> {
    return this.threads.list(auth, q)
  }

  @Post('threads')
  create(
    @AuthCtx() auth: Auth,
    @Body(AnchorSizePipe, new ZodPipe(CreateThreadRequestSchema)) body: CreateThreadRequest,
  ): Promise<CreateThreadResponse> {
    return this.threads.create(auth, body)
  }

  @Patch('threads/:id')
  update(
    @AuthCtx() auth: Auth,
    @Param('id') id: string,
    @Body(new ZodPipe(UpdateThreadRequestSchema)) body: UpdateThreadRequest,
  ): Promise<Thread> {
    return this.threads.update(auth, id, body)
  }

  @Get('threads/:id/comments')
  comments(@AuthCtx() auth: Auth, @Param('id') id: string): Promise<CommentListResponse> {
    return this.threads.comments(auth, id)
  }

  @Post('threads/:id/comments')
  addComment(
    @AuthCtx() auth: Auth,
    @Param('id') id: string,
    @Body(new ZodPipe(CreateCommentRequestSchema)) body: CreateCommentRequest,
  ): Promise<Comment> {
    return this.threads.addComment(auth, id, body)
  }

  @Post('threads/:id/read')
  @HttpCode(204)
  markRead(@AuthCtx() auth: Auth, @Param('id') id: string): Promise<void> {
    return this.threads.markRead(auth, id)
  }

  @Patch('comments/:id')
  editComment(
    @AuthCtx() auth: Auth,
    @Param('id') id: string,
    @Body(new ZodPipe(UpdateCommentRequestSchema)) body: { body: string },
  ): Promise<Comment> {
    return this.threads.editComment(auth, id, body.body)
  }

  @Delete('comments/:id')
  deleteComment(@AuthCtx() auth: Auth, @Param('id') id: string): Promise<Comment> {
    return this.threads.deleteComment(auth, id)
  }

  @Get('unread-count')
  async unreadCount(@AuthCtx() auth: Auth): Promise<UnreadCountResponse> {
    return { count: await this.threads.unreadCount(auth) }
  }

  @Get('members')
  members(@AuthCtx() auth: Auth, @Query(new ZodPipe(MembersQuerySchema)) q: { q?: string }): Promise<Member[]> {
    return this.threads.members(auth, q.q)
  }
}

import { Injectable, Logger } from '@nestjs/common'
import { Config } from './config.ts'
import { PrismaService } from './prisma.service.ts'
import { MENTION } from './threads/mentions.ts'

/**
 * 프로젝트에 Slack incoming webhook이 있으면 새 스레드, 멘션이 있는 댓글, 해결을 올린다.
 * 커밋 뒤에 기다리지 않고 부르며(3초 타임아웃), 실패는 로그만 남긴다.
 * 형식: `[F·dev] 화면 제목 › 대상 — 작성자: 본문 앞 120자`
 */
@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: Config,
  ) {}

  notify(threadId: string, authorId: string, text: string): void {
    void this.send(threadId, authorId, text).catch((e: unknown) => this.logger.warn(`slack notify failed: ${String(e)}`))
  }

  private async send(threadId: string, authorId: string, text: string): Promise<void> {
    const thread = await this.prisma.thread.findUnique({ where: { id: threadId }, include: { project: true } })
    const url = thread?.project.slackWebhookUrl
    if (!thread || !url) return
    const author = await this.prisma.user.findUnique({ where: { id: authorId }, select: { name: true } })
    const ctx = thread.context as { targetText?: string; columnHeader?: string }
    const target = ctx.columnHeader ?? ctx.targetText ?? thread.screenKey
    const body = text.replace(MENTION, '@$1').slice(0, 120)
    const parts = [thread.project.key.toUpperCase(), thread.env, thread.screenTitle ?? thread.screenKey, target, author?.name ?? '?', body].map(mrkdwn)
    const line = `[${parts[0]}·${parts[1]}] ${parts[2]} › ${parts[3]} — ${parts[4]}: ${parts[5]}`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: line }),
      signal: AbortSignal.timeout(this.config.slackTimeoutMs),
    })
    if (!res.ok) throw new Error(`status ${res.status}`)
  }
}

/** Slack mrkdwn 제어 문자(&, <, >)를 이스케이프한다. 안 하면 본문의 <!channel>·<url|글자>가 그대로 동작한다. */
const mrkdwn = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

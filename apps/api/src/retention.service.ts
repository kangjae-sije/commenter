import { Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { PrismaService } from './prisma.service.ts'

/**
 * 해결된 지 프로젝트 retentionDays(기본 180일)가 지난 스레드를 매일 지운다. 댓글·읽음은 cascade.
 * shortcut: API 1대 전제라 잠금 없이 돈다. 인스턴스를 늘리기 전에 advisory lock(TODOS.md).
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name)

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purge(): Promise<number> {
    const n = await this.prisma.$executeRaw`
      DELETE FROM "Thread" t USING "Project" p
      WHERE t."projectId" = p.id AND t.status = 'resolved'
        AND t."resolvedAt" < (now() AT TIME ZONE 'UTC') - make_interval(days => p."retentionDays")`
    if (n) this.logger.log(`retention: deleted ${n} resolved threads`)
    return n
  }
}

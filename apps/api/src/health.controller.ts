import { Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { SkipThrottle } from '@nestjs/throttler'
import { Public } from './http.ts'
import { PrismaService } from './prisma.service.ts'

/** 배포 헬스체크. 인증·요청 제한 없이 DB에 SELECT 1만 보낸다. 접두사 v1 없이 /healthz. */
@Controller('healthz')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  @SkipThrottle({ ip: true, default: true })
  async check(): Promise<{ ok: true }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`
    } catch {
      throw new ServiceUnavailableException({ ok: false })
    }
    return { ok: true }
  }
}

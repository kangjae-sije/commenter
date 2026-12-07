import 'reflect-metadata'
import { Injectable, Module, type DynamicModule } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import { ScheduleModule } from '@nestjs/schedule'
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler'
import { AuthController } from './auth/auth.controller.ts'
import { AuthGuard, Membership } from './auth/auth.guard.ts'
import { AuthService } from './auth/auth.service.ts'
import { Config } from './config.ts'
import { EventBus, RxjsEventBus } from './events/event-bus.ts'
import { EventsController } from './events/events.controller.ts'
import { HealthController } from './health.controller.ts'
import { PUBLIC, type AuthedRequest } from './http.ts'
import { PrismaService } from './prisma.service.ts'
import { RetentionService } from './retention.service.ts'
import { SlackService } from './slack.service.ts'
import { ThreadsController } from './threads/threads.controller.ts'
import { ThreadsService } from './threads/threads.service.ts'

/** ThrottlerModule의 이름 붙은 쓰로틀러 중 names만 센다. 인증 앞뒤에 가드를 따로 두기 위해서다. */
abstract class NamedThrottlerGuard extends ThrottlerGuard {
  protected abstract readonly names: string[]

  override async onModuleInit(): Promise<void> {
    await super.onModuleInit()
    this.throttlers = this.throttlers.filter((t) => this.names.includes(t.name ?? 'default'))
  }
}

/** 모든 요청을 IP로 센다(인증 전이라 잘못된 토큰도 센다). */
@Injectable()
class IpThrottlerGuard extends NamedThrottlerGuard {
  protected readonly names = ['ip']
}

/** 인증 뒤에는 사용자, 인증 전(/auth/exchange)에는 IP로 센다. AuthGuard가 먼저 돌아 req.auth를 채운다. */
@Injectable()
class UserThrottlerGuard extends NamedThrottlerGuard {
  protected readonly names = ['default']
}

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    const isPublic = (handler: object): boolean => Reflect.getMetadata(PUBLIC, handler) === true
    return {
      module: AppModule,
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [
            { name: 'ip', ttl: 60_000, limit: config.ipLimit, getTracker: (req: Pick<AuthedRequest, 'auth' | 'ip'>) => req.ip ?? 'unknown' },
            {
              name: 'default',
              ttl: 60_000,
              limit: (ctx) => (isPublic(ctx.getHandler()) ? config.exchangeLimit : config.userLimit),
              getTracker: (req: Pick<AuthedRequest, 'auth' | 'ip'>) => req.auth?.userId ?? req.ip ?? 'unknown',
            },
          ],
        }),
        ScheduleModule.forRoot(),
      ],
      controllers: [AuthController, ThreadsController, EventsController, HealthController],
      providers: [
        { provide: Config, useValue: config },
        { provide: EventBus, useClass: RxjsEventBus },
        PrismaService,
        Membership,
        AuthService,
        ThreadsService,
        SlackService,
        RetentionService,
        // 등록 순서대로 돈다: IP 제한 → 인증(구성원 확인) → 사용자 제한
        { provide: APP_GUARD, useClass: IpThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
      ],
    }
  }
}

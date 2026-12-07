import { NestFactory } from '@nestjs/core'
import type { LogLevel } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.ts'
import { Config } from './config.ts'
import { PrismaService } from './prisma.service.ts'

const ORIGIN_CACHE_MS = 60_000

/** main과 e2e가 같은 설정으로 앱을 만든다. */
export async function createApp(config: Config, logger: LogLevel[] | false = ['log', 'warn', 'error']): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(config), { bodyParser: false, logger })
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxyHops)
  app.useBodyParser('json', { limit: '64kb' })
  app.setGlobalPrefix('v1', { exclude: ['healthz'] })

  // CORS는 ProjectOrigin에 등록된 origin만. DB 조회 결과를 1분 캐시한다.
  const prisma = app.get(PrismaService)
  let cache: { at: number; origins: Set<string> } | undefined
  const allowed = async (origin: string): Promise<boolean> => {
    if (!cache || Date.now() - cache.at > ORIGIN_CACHE_MS) {
      const rows = await prisma.projectOrigin.findMany({ select: { origin: true } })
      cache = { at: Date.now(), origins: new Set(rows.map((r) => r.origin)) }
    }
    return cache.origins.has(origin)
  }
  app.enableCors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, false)
      allowed(origin).then((ok) => cb(null, ok), (e: Error) => cb(e))
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  })
  return app
}

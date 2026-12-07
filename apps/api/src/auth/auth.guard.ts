import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { jwtVerify } from 'jose'
import { Config } from '../config.ts'
import { PUBLIC, type Auth, type AuthedRequest } from '../http.ts'
import { PrismaService } from '../prisma.service.ts'

export const TOKEN_ISSUER = 'commenter'

/**
 * 토큰의 사용자가 아직 그 프로젝트·환경의 구성원인지. 구성원에서 빼거나 envs에서 환경을 빼면(회수) 거짓.
 * 확인된 결과만 Config.memberCacheMs 동안 캐시한다(요청마다 DB를 치지 않게).
 */
@Injectable()
export class Membership {
  private readonly checked = new Map<string, number>()

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: Config,
  ) {}

  async active(auth: Auth): Promise<boolean> {
    const key = `${auth.projectId}\n${auth.env}\n${auth.userId}`
    const at = this.checked.get(key)
    if (at !== undefined && Date.now() - at < this.config.memberCacheMs) return true
    const m = await this.prisma.projectMember.findFirst({
      where: { projectId: auth.projectId, userId: auth.userId, envs: { has: auth.env } },
      select: { projectId: true },
    })
    if (m) this.checked.set(key, Date.now())
    else this.checked.delete(key)
    return m !== null
  }
}

/**
 * Authorization: Bearer <commenter JWT>를 확인하고 req.auth를 채운다. 구성원에서 빠졌으면 401
 * (SDK는 401이면 한 번 다시 교환하고, 교환이 403이면 UI를 내린다). 전역 가드: IP 제한 → 인증 → 사용자 제한 순.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly key: Uint8Array

  constructor(
    private readonly reflector: Reflector,
    private readonly membership: Membership,
    config: Config,
  ) {
    this.key = new TextEncoder().encode(config.jwtSecret)
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true
    const req = ctx.switchToHttp().getRequest<AuthedRequest>()
    const token = bearer(req)
    if (!token) throw new UnauthorizedException()
    let auth: Auth
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'], issuer: TOKEN_ISSUER })
      const { sub, pid, env, exp } = payload
      if (typeof sub !== 'string' || typeof pid !== 'string' || typeof env !== 'string' || typeof exp !== 'number') throw new Error('claims')
      auth = { userId: sub, projectId: pid, env, exp }
    } catch {
      throw new UnauthorizedException()
    }
    if (!(await this.membership.active(auth))) throw new UnauthorizedException('membership revoked')
    req.auth = auth
    return true
  }
}

export function bearer(req: AuthedRequest): string | undefined {
  const h = req.headers.authorization
  return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : undefined
}

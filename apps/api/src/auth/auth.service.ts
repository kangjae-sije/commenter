import { createHmac } from 'node:crypto'
import { ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common'
import { createRemoteJWKSet, errors, jwtVerify, SignJWT, type JWTPayload } from 'jose'
import type { ExchangeResponse } from '@commenter/contracts'
import { Config } from '../config.ts'
import { PrismaService } from '../prisma.service.ts'
import { TOKEN_ISSUER } from './auth.guard.ts'

type ErpPayload = JWTPayload & { typ?: unknown; user?: { login_id?: unknown; name?: unknown } }

/** ERP 토큰은 비대칭 서명만 받는다(JWKS에 alg가 없어도 HS·none·다른 RSA 해시로 바꿔치기 못 하게). */
const ERP_ALGS = ['RS256', 'PS256', 'ES256', 'EdDSA']

/**
 * JWKS를 못 받으면 IAM 장애로 503, 토큰 자체가 틀리면 401.
 * 타임아웃, 연결 실패(jose 밖 오류), 200이 아닌 응답(jose 일반 오류 ERR_JOSE_GENERIC), 깨진 JWKS가 장애다.
 */
function iamDown(e: unknown): boolean {
  if (!(e instanceof errors.JOSEError)) return true
  return e instanceof errors.JWKSTimeout || e instanceof errors.JWKSInvalid || e.code === 'ERR_JOSE_GENERIC'
}

@Injectable()
export class AuthService {
  private readonly jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>()
  private readonly key: Uint8Array

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: Config,
  ) {
    this.key = new TextEncoder().encode(config.jwtSecret)
  }

  /** 행 지문용 키. DB에 저장하지 않고 HMAC(서버 비밀, projectId)로 매번 계산한다. */
  hmacKey(projectId: string): string {
    return createHmac('sha256', this.config.hmacSecret).update(projectId).digest('hex')
  }

  /**
   * ERP 액세스 토큰 → commenter 토큰. Origin은 브라우저 오용 방지일 뿐이고(위조 가능),
   * 인가는 ProjectMember (issuer, loginId) 등록과 envs다.
   */
  async exchange(origin: string | undefined, erpToken: string | undefined, projectKey: string): Promise<ExchangeResponse> {
    const reg = origin
      ? await this.prisma.projectOrigin.findUnique({ where: { origin }, include: { project: true } })
      : null
    if (!reg || reg.project.key !== projectKey) throw new ForbiddenException('origin not registered for project')
    if (!erpToken) throw new UnauthorizedException()

    const erp = await this.verifyErp(erpToken, reg.iamIssuer, reg.iamJwksUrl)
    const loginId = erp.user?.login_id
    if (typeof loginId !== 'string' || !loginId) throw new UnauthorizedException('login_id missing')

    const member = await this.prisma.projectMember.findUnique({
      where: { projectId_issuer_loginId: { projectId: reg.projectId, issuer: reg.iamIssuer, loginId } },
    })
    if (!member || !member.envs.includes(reg.env)) throw new ForbiddenException('not a member')

    const name = typeof erp.user?.name === 'string' && erp.user.name ? erp.user.name : loginId
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.upsert({
        where: { issuer_sub: { issuer: reg.iamIssuer, sub: erp.sub! } },
        create: { issuer: reg.iamIssuer, sub: erp.sub!, name, loginId },
        update: { name, loginId, lastSeenAt: new Date() },
      })
      await tx.projectMember.update({
        where: { projectId_issuer_loginId: { projectId: reg.projectId, issuer: reg.iamIssuer, loginId } },
        data: { userId: u.id },
      })
      return u
    })

    const token = await new SignJWT({ pid: reg.projectId, env: reg.env })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(TOKEN_ISSUER)
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + this.config.tokenTtlSec)
      .sign(this.key)
    return { token, hmacKey: this.hmacKey(reg.projectId), userId: user.id }
  }

  private async verifyErp(token: string, issuer: string, jwksUrl: string): Promise<ErpPayload> {
    let jwks = this.jwks.get(jwksUrl)
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: this.config.jwksTimeoutMs })
      this.jwks.set(jwksUrl, jwks)
    }
    try {
      const { payload } = await jwtVerify<ErpPayload>(token, jwks, { issuer, algorithms: ERP_ALGS, requiredClaims: ['exp', 'sub'] })
      if (payload.typ !== 'access') throw new UnauthorizedException('not an access token')
      return payload
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e
      if (iamDown(e)) throw new ServiceUnavailableException('iam unavailable')
      throw new UnauthorizedException()
    }
  }
}

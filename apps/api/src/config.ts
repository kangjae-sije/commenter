/** 환경 변수에서 읽는 서버 설정. e2e는 값을 직접 넣어 createApp에 준다. */
export class Config {
  databaseUrl!: string
  /** commenter JWT 서명 비밀(HS256). */
  jwtSecret!: string
  /** 행 지문 HMAC 키의 서버 비밀. 바꾸면 기존 지문이 모두 어긋나므로 바꾸지 않는다. */
  hmacSecret!: string
  /** 앞단 프록시 수. 교환 IP 제한이 X-Forwarded-For를 몇 단계 믿을지. */
  trustProxyHops = 0
  tokenTtlSec = 3600
  jwksTimeoutMs = 5000
  slackTimeoutMs = 3000
  heartbeatMs = 25_000
  /** 구성원 확인 캐시. 회수(member:remove, envs 변경)는 이 시간 안에 반영되고, 열린 SSE는 그다음 하트비트에 끊긴다. */
  memberCacheMs = 60_000
  /** 사용자당 동시 SSE 연결 수. */
  sseMaxPerUser = 10
  /** 인증 전 /auth/exchange의 IP당 분당 요청 수. */
  exchangeLimit = 30
  /** 인증 뒤 사용자·경로당 분당 요청 수. */
  userLimit = 300
  /** 모든 요청(잘못된 토큰 포함)의 IP·경로당 분당 요청 수. 인증보다 먼저 센다. */
  ipLimit = 600

  static fromEnv(env: NodeJS.ProcessEnv = process.env): Config {
    const need = (k: string): string => {
      const v = env[k]
      if (!v) throw new Error(`${k} is required`)
      return v
    }
    /** 32바이트 미만이거나 .env.example 자리표시자(change-me…)면 시작하지 않는다. */
    const secret = (k: string): string => {
      const v = need(k)
      if (Buffer.byteLength(v) < 32 || v.startsWith('change-me')) {
        throw new Error(`${k} must be at least 32 random bytes (e.g. openssl rand -hex 32), not a placeholder`)
      }
      return v
    }
    return Object.assign(new Config(), {
      databaseUrl: need('DATABASE_URL'),
      jwtSecret: secret('JWT_SECRET'),
      hmacSecret: secret('HMAC_SECRET'),
      trustProxyHops: Number(env.TRUST_PROXY_HOPS ?? 0),
    })
  }
}

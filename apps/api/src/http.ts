import {
  BadRequestException,
  createParamDecorator,
  Injectable,
  PayloadTooLargeException,
  SetMetadata,
  type ExecutionContext,
  type PipeTransform,
} from '@nestjs/common'
import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { ZodType } from 'zod'

/** commenter JWT에서 꺼낸 요청 범위. 모든 쿼리는 projectId·env로 좁힌다(클라이언트가 보낸 프로젝트 id는 믿지 않는다). */
export type Auth = { userId: string; projectId: string; env: string; exp: number }
export type AuthedRequest = { auth?: Auth; headers: Record<string, string | string[] | undefined>; ip?: string }

export const PUBLIC = 'commenter:public'
/** 인증 가드를 건너뛴다(/auth/exchange). */
export const Public = (): MethodDecorator => SetMetadata(PUBLIC, true)

export const AuthCtx = createParamDecorator((_: unknown, ctx: ExecutionContext): Auth => {
  return ctx.switchToHttp().getRequest<AuthedRequest>().auth!
})

/** contracts의 zod 스키마로 검증한다. 실패는 400 { issues }. */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const r = this.schema.safeParse(value)
    if (r.success) return r.data
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: 'invalid request',
      issues: r.error.issues.map((i) => ({
        path: i.path.filter((p): p is string | number => typeof p !== 'symbol'),
        message: i.message,
      })),
    })
  }
}

/** 앵커 JSON이 16KB를 넘으면 zod 검증 전에 413(SDK는 캡처 때 자른다). */
@Injectable()
export class AnchorSizePipe implements PipeTransform {
  transform(value: unknown): unknown {
    const anchor = (value as { anchor?: unknown } | null)?.anchor
    if (anchor !== undefined && Buffer.byteLength(JSON.stringify(anchor)) > ANCHOR_LIMITS.anchorBytes) {
      throw new PayloadTooLargeException('anchor too large')
    }
    return value
  }
}

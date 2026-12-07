import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common'
import { ExchangeRequestSchema, type ExchangeRequest, type ExchangeResponse } from '@commenter/contracts'
import { Public, ZodPipe } from '../http.ts'
import { AuthService } from './auth.service.ts'

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** 인증 전이라 쓰로틀러는 IP로 센다(분당 Config.exchangeLimit, app.module.ts). */
  @Post('exchange')
  @Public()
  @HttpCode(200)
  exchange(
    @Headers('origin') origin: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(ExchangeRequestSchema)) body: ExchangeRequest,
  ): Promise<ExchangeResponse> {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined
    return this.auth.exchange(origin, token, body.project)
  }
}

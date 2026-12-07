# @commenter/api

commenter SDK의 서버(NestJS 12, Prisma 7, Postgres). ERP 액세스 토큰을 commenter JWT로 교환하고(`/v1/auth/exchange`), 프로젝트·환경 범위의 스레드·댓글·읽음 표시를 저장하며, SSE(`/v1/events`)로 변경을 알리고, 프로젝트에 Slack 웹훅이 있으면 알림을 보낸다. 설계는 `docs/designs/commenter-sdk.md`.

## 로컬 개발

저장소 루트에서 실행한다. Node 24 이상, pnpm 필요.

```sh
pnpm install
docker compose up -d --wait            # Postgres, 호스트 포트 54329 (또는 pnpm --filter @commenter/api db:up)
cp apps/api/.env.example apps/api/.env # JWT_SECRET, HMAC_SECRET을 openssl rand -hex 32 값으로 바꾼다
pnpm --filter @commenter/api db:migrate
node --env-file=apps/api/.env --watch apps/api/src/main.ts   # 개발 서버(타입 제거로 TS를 바로 실행)
```

빌드해서 띄우려면 `pnpm --filter @commenter/api build && pnpm --filter @commenter/api start`.
스키마를 바꿀 때는 `pnpm --filter @commenter/api db:migrate:dev`.

## 테스트

- `pnpm --filter @commenter/api test`: 단위 테스트(DB 불필요).
- `pnpm --filter @commenter/api test:e2e`: 실제 Postgres가 필요하다(위 `docker compose up`). 별도 DB `commenter_test`를 실행마다 비우고 마이그레이션한다. 다른 DB를 쓰려면 `TEST_DATABASE_URL`(이름이 `_test`로 끝나야 한다).
- `pnpm --filter @commenter/api typecheck`

## 환경 변수

| 이름 | 필수 | 설명 |
|---|---|---|
| `DATABASE_URL` | 예 | Postgres 연결 문자열. |
| `PORT` | 아니오 | 수신 포트, 기본 3000. Railway가 넣어 준다. |
| `JWT_SECRET` | 예 | commenter JWT 서명 비밀(HS256). 32바이트 이상. 바꾸면 발급된 토큰만 무효가 된다. 만들기: `openssl rand -hex 32` |
| `HMAC_SECRET` | 예 | 행 지문 HMAC 키의 서버 비밀. 32바이트 이상. **바꾸면 기존 행 지문이 모두 어긋나므로 바꾸지 않는다.** 만들기: `openssl rand -hex 32` |
| `TRUST_PROXY_HOPS` | 아니오 | `X-Forwarded-For`를 덧붙이는 앞단 프록시 수와 정확히 같게. 기본 0. Railway는 1. 더 크게 잡으면 클라이언트가 IP를 꾸며 IP 요청 제한을 피한다. |

비밀이 32바이트 미만이거나 `change-me`로 시작하면 API는 시작하지 않는다. 그 밖의 값(토큰 TTL, 요청 제한, SSE 한도 등)은 `src/config.ts`의 기본값이며 환경 변수로 바꾸지 않는다.

## 헬스체크

`GET /healthz`(접두사 `/v1` 없음): 인증·요청 제한 없이 `SELECT 1`을 보내 성공이면 `200 {"ok":true}`, DB가 응답하지 않으면 `503`.

## Railway 배포

설정은 `apps/api/railway.json`(Dockerfile 빌더, 헬스체크 `/healthz`, 배포 전 `prisma migrate deploy`, 복제본 1)과 `apps/api/Dockerfile`이다. Dockerfile을 쓰는 이유: 빌드 컨텍스트가 저장소 루트여야 워크스페이스 `@commenter/contracts`(TS 소스를 그대로 실행)가 들어가고, Node 24·pnpm 11·Prisma 스키마 엔진용 openssl을 이미지가 고정하기 때문이다. 이 이미지는 로컬에서 빌드해 마이그레이션과 `/healthz` 200까지 확인했다.

사람이 할 일:

1. Railway 프로젝트에 이 저장소 GitHub 서비스를 만든다. **Root Directory는 비워 둔다(저장소 루트).**
2. 서비스 Settings, Config-as-code 경로를 `/apps/api/railway.json`으로 지정한다.
3. 같은 프로젝트에 Postgres를 추가한다.
4. API 서비스 Variables에 넣는다:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`(참조 변수)
   - `JWT_SECRET`, `HMAC_SECRET` = 각각 `openssl rand -hex 32` 결과
   - `TRUST_PROXY_HOPS` = `1`
5. 배포한다. 배포 전 단계에서 마이그레이션이 돌고, `/healthz`가 200이어야 트래픽이 넘어간다.
6. Settings, Networking에서 커스텀 도메인을 붙이고 DNS(CNAME)를 설정한다. SDK의 API 주소와 고객사 CORS는 이 도메인과 `project:add`로 등록한 origin을 쓴다.
7. 아래 "운영"으로 프로젝트와 구성원을 등록한다.

## 운영

관리 화면은 없다. 운영 DB 접근 권한이 있는 사람이 `apps/api`의 스크립트를 실행한다. 로컬에서 운영 DB에 붙을 때는 Railway Postgres의 **공개** 연결 문자열(`DATABASE_PUBLIC_URL`; 내부 주소는 밖에서 안 풀린다)을 `DATABASE_URL`로 준다. 아래 값은 모두 자리표시자다.

```sh
export DATABASE_URL='<Railway Postgres 공개 연결 문자열>'

# 프로젝트와 환경별 origin 등록(같은 --key로 다시 실행하면 origin을 추가·갱신).
# origin은 https(로컬 개발용 http 루프백만 예외). --slack-webhook은 https://hooks.slack.com/ 로 시작해야 하며, 생략하면 기존 웹훅을 유지한다.
pnpm --filter @commenter/api project:add --key f --name "Project F" \
  --origin https://erp-dev.example.com --env dev \
  --issuer https://iam.example.com --jwks-url https://iam.example.com/.well-known/jwks.json \
  --slack-webhook https://hooks.slack.com/services/T000/B000/XXXX

# 이미 다른 프로젝트에 등록된 origin을 옮길 때만 --move
pnpm --filter @commenter/api project:add --key f --name "Project F" \
  --origin https://erp-dev.example.com --env dev \
  --issuer https://iam.example.com --jwks-url https://iam.example.com/.well-known/jwks.json --move

# 구성원 등록. 등록된 사람만 세션을 받는다. --envs는 허용 환경, --role은 client(고객사) 또는 vendor(개발사).
pnpm --filter @commenter/api member:add --project f \
  --issuer https://iam.example.com --login-id user01 --role client --org "F사" --envs dev,test

# 구성원 회수. 이미 열린 SSE는 구성원 확인 캐시(기본 60초) 뒤 하트비트에 끊긴다.
pnpm --filter @commenter/api member:remove --project f --issuer https://iam.example.com --login-id user01
```

구성원은 그 프로젝트·환경의 모든 스레드를 볼 수 있다(ERP 화면 권한과 무관). 고객사 책임자가 그렇게 확인한 사람만 등록한다.

- **보존:** 해결된 지 프로젝트의 `retentionDays`(기본 180일)가 지난 스레드를 매일 04:00에 지운다(댓글·읽음은 cascade). 프로젝트를 지우면 원본, 구성원, 스레드가 함께 지워진다.
- **인스턴스는 1개로 고정.** SSE 이벤트는 프로세스 안 버스로 전달되고 보존 배치에는 잠금이 없다. Railway 복제본을 늘리면 다른 인스턴스에 붙은 SSE가 이벤트를 놓치고 배치가 중복 실행된다. 늘리기 전에 `EventBus`를 Postgres LISTEN/NOTIFY로 바꾸고 advisory lock을 건다(`TODOS.md`).

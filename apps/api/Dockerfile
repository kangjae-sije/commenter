# 빌드 컨텍스트는 저장소 루트다(워크스페이스 @commenter/contracts가 필요). 설정: apps/api/railway.json
FROM node:24-slim
# prisma migrate(스키마 엔진)에 openssl이 필요하다
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN pnpm install --frozen-lockfile --filter @commenter/api...
WORKDIR /repo/apps/api
RUN pnpm run build
ENV NODE_ENV=production
# contracts는 TS 소스 그대로 올라오므로 Node 24 타입 제거로 실행한다(심볼릭 링크라 node_modules 밖 경로로 풀려 허용된다)
CMD ["node", "dist/main.js"]

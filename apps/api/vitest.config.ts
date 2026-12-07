import { defineConfig } from 'vitest/config'

// 데코레이터 메타데이터(Nest DI)는 Vite oxc 변환이 tsconfig의 experimentalDecorators·emitDecoratorMetadata를 읽어 낸다.
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.test.ts'],
          // 실제 Postgres(docker-compose.yml)의 별도 테스트 DB를 실행마다 비우고 마이그레이션한다
          globalSetup: ['test/e2e/reset-db.ts'],
          fileParallelism: false,
          testTimeout: 15_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
})

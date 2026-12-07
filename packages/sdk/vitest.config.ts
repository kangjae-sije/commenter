import { playwright } from '@vitest/browser-playwright'
import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

// anchor와 같이 Chromium headless(D19): Shadow DOM·composedPath·포커스는 실제 브라우저에서 본다.
export default mergeConfig(
  viteConfig,
  defineConfig({
    // 테스트는 빌드에 구운 기본 주소 대신 전역 값을 읽는다: vi.stubGlobal('__COMMENTER_API_URL__', url)로 바꾼다
    define: { __COMMENTER_API_URL__: 'globalThis.__COMMENTER_API_URL__' },
    test: {
      include: ['test/**/*.test.{ts,tsx}'],
      browser: {
        enabled: true,
        provider: playwright(),
        headless: true,
        viewport: { width: 1280, height: 900 },
        instances: [{ browser: 'chromium' }],
      },
    },
  }),
)

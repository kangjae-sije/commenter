import { playwright } from '@vitest/browser-playwright'
import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

// anchor와 같이 Chromium headless(D19): Shadow DOM·composedPath·포커스는 실제 브라우저에서 본다.
export default mergeConfig(
  viteConfig,
  defineConfig({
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

import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// D19: 가시성·좌표 규칙이 실제 레이아웃에 기대므로 Chromium headless에서 돈다.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      viewport: { width: 1280, height: 900 },
      instances: [{ browser: 'chromium' }],
    },
  },
})

import { defineConfig } from '@playwright/test'

const PORT = 5188

// Playwright's own Chromium (installed with the anchor package's playwright), never the user's browser.
// The web server builds the SDK bundle (and anchor console) first, then serves the playground on 127.0.0.1 only.
export default defineConfig({
  testDir: 'e2e',
  // 성능 측정(4배 CPU 감속, p95 ≤ 50ms)은 기계 부하에 흔들려서 기본 실행과 CI에서 빼고 `e2e:perf`로만 돈다
  testIgnore: process.env.PERF ? [] : ['**/perf.spec.ts'],
  outputDir: 'test-results/pw', // Playwright empties its outputDir per run; D27 shots live next to it in test-results/d27
  forbidOnly: true,
  fullyParallel: true,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `pnpm --filter @commenter/anchor --filter @sijecorp/commenter run build && pnpm exec vite --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/commenter.js`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})

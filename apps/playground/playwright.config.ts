import { defineConfig } from '@playwright/test'

const PORT = 5188

// Playwright's own Chromium (installed with the anchor package's playwright), never the user's browser.
// The web server builds the SDK bundle (and anchor console) first, then serves the playground on 127.0.0.1 only.
export default defineConfig({
  testDir: 'e2e',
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
    command: `pnpm --filter @commenter/anchor --filter @commenter/sdk run build && pnpm exec vite --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/commenter.js`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})

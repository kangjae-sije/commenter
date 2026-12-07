import { defineConfig } from '@playwright/test'
import { ORIGIN, PORTS } from './e2e-api/support.ts'

// W3: the SDK against the real API (Postgres via docker-compose.yml, `pnpm --filter @commenter/api db:up` first).
// One worker: the tests share one API process and database, and the reconnect test stops and restarts the API.
export default defineConfig({
  testDir: 'e2e-api',
  outputDir: 'test-results/pw-api',
  globalSetup: './e2e-api/global-setup.ts',
  forbidOnly: true,
  workers: 1,
  reporter: 'list',
  timeout: 60_000,
  use: {
    browserName: 'chromium',
    baseURL: ORIGIN,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `pnpm --filter @commenter/anchor --filter @sijecorp/commenter run build && pnpm exec vite --host 127.0.0.1 --port ${PORTS.playground} --strictPort`,
    url: `${ORIGIN}/commenter.js`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})

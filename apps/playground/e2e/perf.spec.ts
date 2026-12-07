import { expect, test } from '@playwright/test'

// Design "성능" target: one full re-resolve pass <= 50ms, p95 of 50 passes, CPU 4x slowdown, spinner animating.
// Headless Chromium is only a proxy for Chrome stable, so each run prints its numbers for the report.
// PERF_CPU_RATE overrides the slowdown for machines already slower than the dev machine the design assumes (CI runners).
const RATE = Number(process.env.PERF_CPU_RATE ?? 4)
const SCENARIOS = [
  { mode: 'cell', statuses: { found: 120, pending: 30 } },
  { mode: 'element', statuses: { found: 40, missing: 10 } },
]

test.describe.configure({ mode: 'serial' }) // two benches at once would slow each other

for (const s of SCENARIOS) {
  test(`${s.mode}: full re-resolve pass p95 <= 50ms at ${RATE}x CPU slowdown`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.goto(`/?bench=1&mode=${s.mode}`)
    const run = page.getByTestId('bench-run')
    await expect(run).toBeEnabled({ timeout: 60_000 }) // captures done at full speed
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE })
    await run.click()
    const out = page.getByTestId('bench-out')
    await expect(out).not.toBeEmpty({ timeout: 150_000 })
    console.log(`[perf ${RATE}x] ${await out.textContent()}`) // the report quotes this line
    const r = await page.evaluate(() => (window as any).benchResult)
    expect(r.statuses).toEqual(s.statuses) // real work: the passes resolve, not a fast missing
    expect(r.foundStable).toBe(true)
    expect(r.p95).toBeLessThanOrEqual(50)
  })
}

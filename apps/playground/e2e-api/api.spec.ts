import { expect, test as base, type BrowserContext, type Page } from '@playwright/test'
import { cell, commentMode, expectPinOn, LIST, pane, pin, sdk, seed, setStorage } from '../e2e/helpers.ts'
import { API, apiAs, app, erpToken, ORIGIN, PORTS, slackPosts, sql, startApi, stopPort, thread, TOKEN_KEY } from './support.ts'

// W3: the SDK against the real API, items W2 deferred (design doc "인증" 4·4-1, "SSE", lost response).
// Each test starts with no threads; members and users stay (seeded once by global-setup.ts).

const EXCHANGE = `${API}/v1/auth/exchange`
const EVENTS = `${API}/v1/events`
const THREADS = `${API}/v1/threads`
const HOST = '[data-commenter-host]'

/** `tab(loginId)`: a page in its own browser context (own localStorage/sessionStorage) with that user's ERP token set. */
const test = base.extend<{ tab: (loginId: string) => Promise<Page> }>({
  tab: async ({ browser }, use) => {
    const contexts: BrowserContext[] = []
    await use(async (loginId) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      contexts.push(context)
      const page = await context.newPage()
      await seed(page, { [TOKEN_KEY]: erpToken(loginId) })
      return page
    })
    for (const c of contexts) await c.close()
  },
})

test.beforeEach(() => sql('TRUNCATE "Thread" CASCADE'))

/** Opens the playground in API mode and waits until the UI is up and the SSE stream is connected. */
async function live(page: Page): Promise<Page> {
  const sse = page.waitForResponse(EVENTS)
  await page.goto(app())
  await expect(sdk(page, 'toggle')).toBeVisible()
  expect((await sse).status()).toBe(200)
  return page
}

const exchanged = (page: Page) => page.waitForResponse((r) => r.url() === EXCHANGE && r.request().method() === 'POST')
const notStarted = (page: Page) => page.waitForEvent('console', (m) => m.text().includes('[commenter] not started'))
const threadCount = async (): Promise<number> => (await (await apiAs('v1')).call('GET', '/threads')).items.length

async function draft(page: Page, row: string, body: string): Promise<void> {
  await sdk(page, 'new').click()
  await (await cell(pane(page), row, 'vendorName')).click()
  await sdk(page, 'input').fill(body)
}

test('a comment in context A shows in context B (another user) within 2 s via SSE; B unread +1', async ({ tab }) => {
  const b = await live(await tab('c2'))
  await commentMode(b)
  await expect(sdk(b, 'unread')).toHaveCount(0)
  const a = await live(await tab('c1'))
  await commentMode(a)

  await sdk(a, 'new').click()
  await (await cell(pane(a), '4', 'vendorName')).click()
  await sdk(a, 'input').pressSequentially('please check @Seo')
  await expect(sdk(a, 'mentions')).toContainText('Seojun')
  await a.keyboard.press('Enter')
  await sdk(a, 'input').pressSequentially('today')
  await sdk(a, 'post').click()
  await expect(sdk(a, 'frp')).toHaveAttribute('data-thread-id', /./)
  const id = (await sdk(a, 'frp').getAttribute('data-thread-id'))!

  await expect(pin(b, id)).toBeVisible({ timeout: 2000 })
  await expect(sdk(b, 'unread')).toHaveText('1', { timeout: 2000 })
  await expect(pin(b, id)).toHaveClass(/unread/)
  await expectPinOn(b, id, await cell(pane(b), '4', 'vendorName'))
  await expect(pin(b, id)).toHaveAttribute('aria-label', 'Comment: Minji, please check @Seojun today')
})

test('API down: post fails, draft kept, Retry shown; after a restart Retry posts once and B re-queries on SSE reconnect', async ({ tab }) => {
  const b = await live(await tab('c2'))
  await commentMode(b)
  const a = await live(await tab('c1'))
  await commentMode(a)
  // B stays disconnected until A has posted, so it can only learn of the thread by re-querying after reconnect
  await b.route(EVENTS, (r) => r.abort())

  await stopPort(PORTS.api)
  await draft(a, '2', 'Written while the API is down')
  await sdk(a, 'post').click()
  await expect(sdk(a, 'error')).toContainText('Could not post. Your text is kept.')
  await expect(sdk(a, 'retry')).toBeVisible()
  await expect(sdk(a, 'input')).toHaveValue('Written while the API is down')
  await expect(sdk(a, 'frp')).not.toHaveAttribute('data-thread-id', /./)

  await startApi()
  await sdk(a, 'retry').click()
  await expect(sdk(a, 'frp')).toHaveAttribute('data-thread-id', /./)
  await expect(sdk(a, 'error')).toHaveCount(0)
  const id = (await sdk(a, 'frp').getAttribute('data-thread-id'))!
  expect(await threadCount()).toBe(1)
  await expect(pin(b, id)).toHaveCount(0) // no live event reached B

  await b.unroute(EVENTS)
  // next reconnect attempt (backoff 1 s doubling, ±20%) → re-query of the visible screen
  await expect(pin(b, id)).toBeVisible({ timeout: 35_000 })
  await expectPinOn(b, id, await cell(pane(b), '2', 'vendorName'))
})

test('403 (not a member): no UI, window focus does not exchange again; a member token with a new sub starts the UI without reload', async ({ tab }) => {
  const page = await tab('nobody') // valid IAM token, not registered as a member
  // counts the SDK's exchange calls synchronously with the code that makes them
  await page.addInitScript((url) => {
    const w = window as unknown as { exchanges: number }
    w.exchanges = 0
    const f = window.fetch
    window.fetch = (input, init) => {
      if (String(input) === url) w.exchanges++
      return f(input, init)
    }
  }, EXCHANGE)
  const exchanges = (): Promise<number> => page.evaluate(() => (window as unknown as { exchanges: number }).exchanges)

  const denied = exchanged(page)
  const stopped = notStarted(page)
  await page.goto(app())
  expect((await denied).status()).toBe(403)
  await stopped
  await expect(page.locator(HOST)).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('commenter:denied'))).toBe('sub-nobody')
  await page.evaluate(() => dispatchEvent(new Event('focus'))) // the SDK's focus handler and any fetch it starts are synchronous
  expect(await exchanges()).toBe(1)

  await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true))
  await setStorage(page, TOKEN_KEY, erpToken('d1')) // ERP signs in as a member (new sub) in this tab
  const ok = exchanged(page)
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  expect((await ok).status()).toBe(200)
  await expect(sdk(page, 'toggle')).toBeVisible()
  expect(await exchanges()).toBe(2)
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
})

test('account switch: logout drops the UI and the draft; another member gets their own identity and unread state', async ({ tab }) => {
  const [c1, c2, v1] = await Promise.all([apiAs('c1'), apiAs('c2'), apiAs('v1')])
  await v1.call('POST', '/threads', thread(`@[Minji](${c1.userId}) @[Seojun](${c2.userId}) both`))
  await v1.call('POST', '/threads', thread(`@[Minji](${c1.userId}) only Minji`))

  const page = await live(await tab('c1'))
  await expect(sdk(page, 'unread')).toHaveText('2')
  await commentMode(page)
  await draft(page, '2', 'c1 draft, never posted')
  const erp = await page.context().newPage() // another ERP tab of the same browser: its localStorage changes fire `storage` here
  await erp.goto(`${ORIGIN}${LIST}?sdk=0`)

  await setStorage(erp, TOKEN_KEY, null) // logout
  await expect(page.locator(HOST)).toHaveCount(0)

  const ok = exchanged(page)
  await setStorage(erp, TOKEN_KEY, erpToken('c2')) // login as another member
  expect((await ok).status()).toBe(200)
  await expect(sdk(page, 'unread')).toHaveText('1')
  await expect(sdk(page, 'toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(sdk(page, 'frp')).toHaveCount(0)
  await commentMode(page)
  await sdk(page, 'new').click()
  await (await cell(pane(page), '2', 'vendorName')).click()
  await expect(sdk(page, 'input')).toHaveValue('')
  await sdk(page, 'input').fill('posted after the switch')
  await sdk(page, 'post').click()
  const comment = sdk(page, 'frp').getByTestId('commenter-comment')
  await expect(comment).toHaveCount(1)
  await expect(comment).toContainText('Seojun')
  await expect(comment).not.toContainText('Minji')
  expect((await c2.call('GET', '/threads?mine=true')).items).toHaveLength(1)
  expect((await c1.call('GET', '/threads?mine=true')).items).toHaveLength(0)
})

test('cross-tenant: a member of another project gets 403 and no UI on this origin, with this project key or its own', async ({ tab }) => {
  for (const project of ['f', 'other']) {
    const page = await tab('x1')
    const denied = exchanged(page)
    const stopped = notStarted(page)
    await page.goto(app(project))
    expect((await denied).status()).toBe(403)
    await stopped
    await expect(page.locator(HOST)).toHaveCount(0)
  }
})

test('lost response: Retry with the same clientOpId creates one thread and exactly one Slack post', async ({ tab }) => {
  const page = await live(await tab('c1'))
  await commentMode(page)
  const before = (await slackPosts()).length
  const body = `lost response ${Date.now()}`
  let saved = 0
  await page.route(THREADS, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    await r.fetch() // the API saves the thread...
    saved++
    await r.abort('connectionreset') // ...and the answer never reaches the browser
  })

  await draft(page, '2', body)
  await sdk(page, 'post').click()
  await expect(sdk(page, 'retry')).toBeVisible()
  expect(saved).toBe(1)
  await page.unroute(THREADS)
  await sdk(page, 'retry').click()
  await expect(sdk(page, 'frp')).toHaveAttribute('data-thread-id', /./)
  await expect(sdk(page, 'error')).toHaveCount(0)
  expect(await threadCount()).toBe(1)

  // barrier: resolving posts to Slack too; a duplicate post for the retried create would have been sent before it
  await sdk(page, 'frp-confirm').click()
  await expect.poll(async () => (await slackPosts()).slice(before).some((t) => t.endsWith('해결함'))).toBe(true)
  const posts = (await slackPosts()).slice(before)
  expect(posts.filter((t) => t.includes(body))).toHaveLength(1)
})

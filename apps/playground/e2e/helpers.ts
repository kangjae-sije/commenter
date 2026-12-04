import { expect, type FrameLocator, type Locator, type Page } from '@playwright/test'

// Each test runs in its own browser context, so localStorage (the W2 in-memory store) starts empty per test.

export const LIST = '/order/sales-orders'
export const ORDER_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const ORDER_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const USER_KEY = 'commenter:mem:user'
export const FAIL_KEY = 'commenter:mem:fail'

export type Root = Page | Locator | FrameLocator

/** Sets localStorage before any page script runs, only where the key is still unset (a test may change it later). */
export async function seed(page: Page, values: Record<string, string>): Promise<void> {
  await page.addInitScript((v) => {
    for (const [k, x] of Object.entries(v)) if (localStorage.getItem(k) === null) localStorage.setItem(k, x)
  }, values)
}

export const setStorage = (page: Page, key: string, value: string | null): Promise<void> =>
  page.evaluate(([k, v]) => (v === null ? localStorage.removeItem(k!) : localStorage.setItem(k!, v)), [key, value] as const)

/** SDK element by test id (Playwright CSS pierces the open shadow root). */
export const sdk = (page: Page, id: string): Locator => page.getByTestId(`commenter-${id}`)
export const pin = (page: Page, threadId: string): Locator =>
  page.locator(`[data-testid="commenter-pin"][data-thread-id="${threadId}"]`)
export const listItem = (page: Page, threadId: string): Locator =>
  page.locator(`[data-testid="commenter-list-item"][data-thread-id="${threadId}"]`)

/** Activity shell (GT/GL): the visible pane. */
export const pane = (page: Page): Locator => page.locator('section.pane:visible')
/** iframe tab shell (F): a tab document. */
export const tab = (page: Page, id = 't1'): FrameLocator => page.frameLocator(`iframe[data-tab-id="${id}"]`)

/** List cell by column key. Column order comes from the colgroup, which follows hide/move. */
export async function cell(root: Root, rowId: string, key: string): Promise<Locator> {
  const keys = await root.locator('table.erp colgroup col').evaluateAll((cols) => cols.map((c) => c.getAttribute('data-col-key')))
  const i = keys.indexOf(key)
  if (i < 0) throw new Error(`column ${key} is not visible`)
  return root.locator(`table.erp tr[data-row-id="${rowId}"]`).first().locator(':scope > td').nth(i)
}

/** Turns comment mode on. The list panel opens with it; closed by default so it does not cover the ERP. */
export async function commentMode(page: Page, { list = false } = {}): Promise<void> {
  await sdk(page, 'toggle').click()
  await expect(sdk(page, 'toggle')).toHaveAttribute('aria-pressed', 'true')
  if (!list) await sdk(page, 'list-close').click()
}

/** New comment → pick target → write → post. Returns the thread id, FRP closed. */
export async function addComment(page: Page, target: Locator, body: string, opts: { scope?: 'record' | 'screen' } = {}): Promise<string> {
  await sdk(page, 'new').click()
  await expect(sdk(page, 'pick-banner')).toBeVisible()
  await target.click()
  const frp = sdk(page, 'frp')
  await expect(frp).toBeVisible()
  if (opts.scope) await sdk(page, `scope-${opts.scope}`).click()
  await sdk(page, 'input').fill(body)
  await sdk(page, 'post').click()
  await expect(frp).toHaveAttribute('data-thread-id', /./)
  const id = (await frp.getAttribute('data-thread-id'))!
  await sdk(page, 'frp-close').click()
  await expect(frp).toBeHidden()
  return id
}

/** Pin tip (style left/top = target point in top-window coordinates) lies inside the element's box. */
export async function expectPinOn(page: Page, threadId: string, target: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const p = pin(page, threadId)
      if (!(await p.count())) return 'no pin'
      const at = await pinPoint(p)
      const b = await target.boundingBox()
      if (!b) return 'target has no box'
      const inside = at.x >= b.x - 1 && at.x <= b.x + b.width + 1 && at.y >= b.y - 1 && at.y <= b.y + b.height + 1
      return inside ? 'on' : `pin at ${at.x},${at.y}, target ${b.x},${b.y} ${b.width}x${b.height}`
    })
    .toBe('on')
}

export async function pinPoint(p: Locator): Promise<{ x: number; y: number }> {
  const style = (await p.getAttribute('style')) ?? ''
  return { x: Number(/left:\s*([-\d.]+)px/.exec(style)?.[1]), y: Number(/top:\s*([-\d.]+)px/.exec(style)?.[1]) }
}

/** Status shown for the thread in the list panel's "this screen" tab (opens the list panel). */
export async function expectStatus(page: Page, threadId: string, status: string): Promise<void> {
  if (!(await sdk(page, 'list').isVisible())) await sdk(page, 'list-open').click()
  await sdk(page, 'tab-screen').click()
  await expect(listItem(page, threadId)).toHaveAttribute('data-status', status)
}

/** Waits for a resolved status, then checks there is no pin (a bare "no pin" check passes before resolution). */
export async function expectNoPin(page: Page, threadId: string, status: string): Promise<void> {
  await expectStatus(page, threadId, status)
  await expect(pin(page, threadId)).toHaveCount(0)
}

type Db = { threads: { id: string; status: string; recordKey?: string }[]; comments: { threadId: string; kind: string }[] }
export const readDb = (page: Page, project: string): Promise<Db | null> =>
  page.evaluate((p) => JSON.parse(localStorage.getItem(`commenter:mem:v1:${p}`) ?? 'null'), project)

/** Column menu action on the list screen (toggle | left | right | wider | narrower). */
export async function colMenu(root: Root, key: string, act: 'toggle' | 'left' | 'right' | 'wider' | 'narrower'): Promise<void> {
  const menu = root.locator('.colmenu')
  if (!(await menu.isVisible())) await root.getByTestId('cols-btn').click()
  await menu.locator(`[data-act="${act}"][data-key="${key}"]`).click()
  await root.getByTestId('cols-btn').click() // close
}

/** Displayed value of every cell of a list row (tooltip text for truncated cells, control values for inputs). */
export const rowValues = (root: Root, rowId: string): Promise<string[]> =>
  root
    .locator(`table.erp tr[data-row-id="${rowId}"]`)
    .first()
    .evaluate((tr) =>
      Array.from((tr as HTMLTableRowElement).cells, (td) => {
        const tip = td.querySelector('[data-tooltip-content]')
        if (tip) return tip.getAttribute('data-tooltip-content') ?? ''
        const select = td.querySelector('select')
        if (select) return select.value
        const input = td.querySelector<HTMLInputElement>('input')
        if (input) return input.type === 'checkbox' ? String(input.checked) : input.value
        return (td.textContent ?? '').trim()
      }),
    )

/** Counts events that reach ERP-style `document` capture listeners from now on. */
export async function erpEvents(page: Page, types: string[]): Promise<() => Promise<number>> {
  await page.evaluate((ts) => {
    const w = window as unknown as { erpEvents: number }
    w.erpEvents = 0
    for (const t of ts) document.addEventListener(t, () => void w.erpEvents++, true)
  }, types)
  return () => page.evaluate(() => (window as unknown as { erpEvents: number }).erpEvents)
}

/** test id of the element focused inside the SDK shadow root ('' if focus is elsewhere), and whether it sits in `within`. */
export const sdkFocus = (page: Page, within: string): Promise<{ id: string; inside: boolean }> =>
  page.evaluate((w) => {
    const el = document.querySelector('[data-commenter-host]')?.shadowRoot?.activeElement ?? null
    return { id: el?.getAttribute('data-testid') ?? el?.tagName ?? '', inside: !!el?.closest(`[data-testid="${w}"]`) }
  }, within)

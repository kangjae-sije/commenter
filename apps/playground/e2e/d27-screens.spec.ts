import { expect, test, type Locator, type Page } from '@playwright/test'
import { addComment, cell, colMenu, commentMode, FAIL_KEY, LIST, ORDER_A, pane, pin, sdk, seed, setStorage, USER_KEY } from './helpers.ts'

// D27 sign-off captures: screens not in the Figma design, plus the Figma FRP for comparison (00).
// Korean UI (langKey i18nextLng=ko), viewport 1440x900, PNGs in apps/playground/test-results/d27/.

const PAGES = `${LIST}?mode=pages`
type Clip = { x: number; y: number; width: number; height: number }

const file = (name: string): string => `${test.info().project.testDir}/../test-results/d27/${name}`
async function snap(page: Page, name: string, clip?: Clip): Promise<void> {
  await page.screenshot({ path: file(name), animations: 'disabled', ...(clip ? { clip } : {}) })
}

/** Crop around the union of the given elements (page coordinates), with padding for the panel shadow. */
async function snapAround(page: Page, name: string, els: Locator[], pad = 24): Promise<void> {
  const boxes = await Promise.all(els.map(async (el) => (await el.boundingBox())!))
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad)
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad)
  const right = Math.min(1440, Math.max(...boxes.map((b) => b.x + b.width)) + pad)
  const bottom = Math.min(900, Math.max(...boxes.map((b) => b.y + b.height)) + pad)
  await snap(page, name, { x, y, width: right - x, height: bottom - y })
}

async function as(page: Page, user: string): Promise<void> {
  await setStorage(page, USER_KEY, user)
  await page.reload()
  await commentMode(page)
}

/** Types into the open FRP input, picking `@query` from the autocomplete first when given. */
async function write(page: Page, before: string, mention?: string, after = ''): Promise<void> {
  const input = sdk(page, 'input')
  await input.pressSequentially(before)
  if (mention) {
    await input.pressSequentially(`@${mention}`)
    await expect(sdk(page, 'mentions').locator('li[aria-selected="true"]')).toContainText(mention)
    await input.press('Enter')
    await input.pressSequentially(after)
  }
}

async function reply(page: Page, before: string, mention?: string, after = ''): Promise<void> {
  const items = sdk(page, 'frp').getByTestId('commenter-comment')
  await expect(items.first()).toBeVisible() // loaded
  const n = await items.count()
  await write(page, before, mention, after)
  await sdk(page, 'post').click()
  await expect(items).toHaveCount(n + 1)
}

/** New thread with an optional mention; leaves the FRP open on it. */
async function thread(page: Page, target: Locator, before: string, mention?: string, after = ''): Promise<string> {
  await sdk(page, 'new').click()
  await target.click()
  await write(page, before, mention, after)
  await sdk(page, 'post').click()
  await expect(sdk(page, 'frp')).toHaveAttribute('data-thread-id', /./)
  return (await sdk(page, 'frp').getAttribute('data-thread-id'))!
}

test.beforeEach(async ({ page }) => {
  await seed(page, { i18nextLng: 'ko' })
})

test('FRP (00), confirm/reopen (07), mentions (09), menu/edit/delete (10), post error (11)', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '1', 'vendorName'), '이번 주 납품 일정 확인 부탁드립니다.')
  await as(page, 'm3')
  await pin(page, id).click()
  await reply(page, '확인했습니다. 수요일 출고 예정입니다.')
  await as(page, 'm2')
  await pin(page, id).click()
  await reply(page, '', '이', ' 수량도 같이 확인해 주세요.')
  await as(page, 'm1')
  await pin(page, id).click()
  const frp = sdk(page, 'frp')
  await expect(frp.getByTestId('commenter-comment')).toHaveCount(3)
  await expect(frp.locator('.item.new')).toHaveCount(2) // others' new comments (new_BG, 10 s)
  await snapAround(page, '00-frp.png', [frp])

  await sdk(page, 'input').pressSequentially('@')
  await expect(sdk(page, 'mentions').getByRole('option')).toHaveCount(4)
  await snapAround(page, '09-mentions.png', [frp])
  await sdk(page, 'input').press('Escape')
  await sdk(page, 'input').fill('')

  await reply(page, '내일 다시 확인하겠습니다.')
  await reply(page, '임시 메모')
  const items = frp.getByTestId('commenter-comment')
  await items.nth(3).getByTestId('commenter-comment-menu').click()
  await expect(sdk(page, 'comment-edit')).toBeVisible()
  await snapAround(page, '10-comment-menu.png', [frp])
  await sdk(page, 'comment-edit').click()
  await sdk(page, 'edit-input').fill('내일 오전에 다시 확인하겠습니다.')
  await snapAround(page, '10-comment-edit.png', [frp])
  await sdk(page, 'edit-save').click()
  await expect(items.nth(3)).toContainText('(수정됨)')
  await items.nth(4).getByTestId('commenter-comment-menu').click()
  await sdk(page, 'comment-delete').click()
  await expect(sdk(page, 'comment-delete-confirm')).toBeVisible()
  // 맨 아래 댓글의 삭제 확인: 버튼 글자가 배경과 같은 색(빨강 위 빨강)이 아니고, 타임라인에 잘리지 않는다
  const del = sdk(page, 'comment-delete-confirm')
  const [fg, bg] = await del.evaluate((b) => [getComputedStyle(b).color, getComputedStyle(b).backgroundColor])
  expect(fg).not.toBe(bg)
  const delBox = (await page.locator('.ask').boundingBox())!
  const area = (await page.locator('.timeline').boundingBox())!
  expect(delBox.y + delBox.height).toBeLessThanOrEqual(area.y + area.height)
  await snapAround(page, '10-comment-delete-ask.png', [frp])
  await sdk(page, 'comment-delete-confirm').click()
  await expect(items.nth(4)).toContainText('삭제된 댓글')
  await snapAround(page, '10-edited-deleted.png', [frp])

  await setStorage(page, FAIL_KEY, 'down')
  await sdk(page, 'input').fill('등록이 실패하는 댓글')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'retry')).toBeVisible()
  await snapAround(page, '11-post-error.png', [frp])
  await setStorage(page, FAIL_KEY, null)
  await sdk(page, 'retry').click()
  await expect(sdk(page, 'error')).toHaveCount(0)

  await expect(sdk(page, 'frp-confirm')).toBeVisible()
  await snapAround(page, '07-frp-confirm.png', [frp])
  await sdk(page, 'frp-confirm').click()
  await expect(sdk(page, 'locked')).toBeVisible()
  await expect(sdk(page, 'frp-reopen')).toBeVisible()
  await snapAround(page, '07-frp-confirmed.png', [frp])
  await sdk(page, 'frp-reopen').click()
  await expect(frp.locator('[data-kind="reopened"]')).toBeVisible()
  await snapAround(page, '07-frp-reopened.png', [frp])
})

test('toggle/dock (01), pins (02), pick (03, 04), list panel (05, 06)', async ({ page }) => {
  await seed(page, { [USER_KEY]: 'm2' })
  await page.goto(PAGES)
  await snapAround(page, '01-toggle-off.png', [sdk(page, 'toggle')], 32)
  await commentMode(page)
  const root = pane(page)
  const close = () => sdk(page, 'frp-close').click()

  const t2 = await thread(page, await cell(root, '2', 'status'), '', '김', ' 상태가 출고로 바뀌어야 합니다.')
  await close()
  await thread(page, await cell(root, '3', 'vendorCode'), '거래처 코드 확인 완료')
  await sdk(page, 'frp-confirm').click()
  await expect(sdk(page, 'locked')).toBeVisible()
  await close()
  await addComment(page, await cell(root, '4', 'orderDate'), '주문일이 납기일보다 늦습니다.')
  await root.locator('.pager button[data-page="2"]').filter({ hasText: /^2$/ }).click()
  await addComment(page, await cell(root, '25', 'vendorName'), '2페이지 거래처 확인')
  await root.locator('.pager button[data-page="1"]').filter({ hasText: /^1$/ }).click()
  await root.getByTestId('panel-btn').click()
  await addComment(page, root.locator('.side-panel button'), '사이드 패널 버튼 문구 변경')
  await root.locator('h1').click()
  await page.locator(`[data-shell-nav] [data-open-path$="${ORDER_A}"]`).click() // Order A tab
  await addComment(page, pane(page).getByLabel('Vendor'), '주문 A 거래처 표기 확인')
  await page.locator('[data-shell-nav] [data-tab="1"]').click()

  await as(page, 'm1')
  const t1 = await addComment(page, await cell(root, '1', 'vendorName'), '납품처 확인 부탁드립니다.')
  await expect(pin(page, t2)).toHaveClass(/unread/)
  await expect(sdk(page, 'pin')).toHaveCount(4) // rows 1-4
  await expect(sdk(page, 'unread')).toHaveText('1')
  await snapAround(page, '01-toggle-dock.png', [sdk(page, 'toggle'), sdk(page, 'new')], 32)
  const area = [root.locator('thead'), await cell(root, '5', 'qtyOrdered'), pin(page, t1)]
  await snapAround(page, '02-pins.png', area, 8)

  await sdk(page, 'new').click()
  await (await cell(root, '7', 'vendorName')).hover()
  await expect(sdk(page, 'pick-outline')).toBeVisible()
  await snap(page, '03-pick-hover.png', { x: 0, y: 0, width: 1440, height: 460 })
  const grid = root.getByTestId('native-grid')
  await grid.locator('[role=gridcell]').nth(5).hover()
  await expect(sdk(page, 'pick-outline')).toHaveClass(/blocked/)
  await snapAround(page, '03-pick-grid.png', [grid], 40)
  await grid.locator('[role=gridcell]').nth(5).click()
  await expect(sdk(page, 'toast')).toBeVisible()
  await snapAround(page, '04-pick-toast.png', [grid, sdk(page, 'toast')], 40)
  await page.keyboard.press('Escape')

  await root.evaluate(() => window.scrollTo(0, 0))
  await colMenu(root, 'orderDate', 'toggle') // row 4's commented column hidden → degraded
  await sdk(page, 'list-open').click()
  const list = sdk(page, 'list')
  for (const g of ['found', 'degraded', 'pending', 'missing']) await expect(sdk(page, `group-${g}`)).toBeVisible()
  await snapAround(page, '05-list-screen.png', [list])
  await sdk(page, 'tab-all').click()
  await expect(list.locator('.group')).toHaveCount(2) // list screen + order detail
  await snapAround(page, '06-list-all.png', [list])
  await sdk(page, 'filter-open').click()
  await expect(sdk(page, 'filter-open')).toHaveAttribute('aria-pressed', 'true')
  await snapAround(page, '06-list-all-filtered.png', [list])
})

test('asked outside SDK (12): vendor toggle + badge, client badge only, list row badge', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const root = pane(page)
  const id = await addComment(page, await cell(root, '1', 'vendorName'), '납품처가 지난주와 다릅니다. 확인 부탁드립니다.')
  await addComment(page, await cell(root, '2', 'status'), '상태 표기 확인 부탁드립니다.')
  const frp = sdk(page, 'frp')

  await as(page, 'm3')
  await pin(page, id).click()
  await expect(frp.getByTestId('commenter-comment')).toHaveCount(1)
  await expect(sdk(page, 'frp-asked-outside')).toHaveAttribute('aria-pressed', 'false')
  await sdk(page, 'frp-asked-outside').click()
  await expect(sdk(page, 'frp-asked-outside')).toHaveAttribute('aria-pressed', 'true')
  await expect(sdk(page, 'asked-outside')).toHaveText('SDK 밖에서 다시 물음')
  await snapAround(page, '12-asked-outside-vendor.png', [frp])

  await as(page, 'm1')
  await pin(page, id).click()
  await expect(sdk(page, 'asked-outside')).toBeVisible()
  await expect(sdk(page, 'frp-asked-outside')).toHaveCount(0) // client: 배지만, 켜는 버튼 없음
  await snapAround(page, '12-asked-outside-client.png', [frp])

  await sdk(page, 'frp-close').click()
  await sdk(page, 'list-open').click()
  const list = sdk(page, 'list')
  await expect(list.getByTestId('commenter-list-item')).toHaveCount(2)
  await expect(sdk(page, 'list-asked-outside')).toHaveCount(1)
  await snapAround(page, '12-asked-outside-list.png', [list])
})

test('scope chips on a detail-screen element (08)', async ({ page }) => {
  await page.goto(`/orders/${ORDER_A}`)
  await commentMode(page)
  const target = pane(page).getByLabel('Vendor')
  await sdk(page, 'new').click()
  await target.click()
  await expect(sdk(page, 'scope-record')).toBeVisible()
  await sdk(page, 'input').fill('이 주문만 거래처가 다릅니다.')
  await snapAround(page, '08-scope-chips.png', [target, sdk(page, 'frp')])
  await sdk(page, 'scope-record').click()
  await expect(sdk(page, 'scope-record')).toHaveAttribute('aria-pressed', 'true')
  await snapAround(page, '08-scope-chips-record.png', [target, sdk(page, 'frp')])
})

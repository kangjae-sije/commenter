import { expect, test } from '@playwright/test'
import {
  addComment, cell, colMenu, commentMode, expectPinOn, FAIL_KEY, LIST, pane, pin, readDb, sdk, seed, setStorage, USER_KEY,
} from './helpers.ts'

// Thread lifecycle on the W2 in-memory store. Test plan: Critical Path 1, Edge Case 9, Key Interaction 7 (W2 stand-in:
// a second page of the same origin + storage event instead of a second browser + SSE); design e2e list (lost response).

const PAGES = `${LIST}?mode=pages`

test('critical path: cell comment → another member sorts, pages and moves columns, sees it on the same cell, replies, confirms', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '3', 'buyer'), 'Is this buyer right?')

  await setStorage(page, USER_KEY, 'm3') // vendor member
  await page.reload()
  await commentMode(page)
  const root = pane(page)
  await root.locator('th[data-col-key="orderNo"] .sort-btn').click()
  await root.locator('th[data-col-key="orderNo"] .sort-btn').click() // descending: PO-00003 → page 10
  await colMenu(root, 'buyer', 'left')
  await root.locator('.pager button[data-page="10"]').filter({ hasText: '10' }).click()
  const moved = await cell(root, '3', 'buyer')
  await moved.scrollIntoViewIfNeeded()
  await expectPinOn(page, id, moved)
  await expect(pin(page, id)).not.toHaveClass(/unread/) // m3 is not involved yet

  await pin(page, id).click()
  const frp = sdk(page, 'frp')
  await expect(frp.getByTestId('commenter-comment')).toHaveCount(1)
  const box = (await frp.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual((await sdk(page, 'new').boundingBox())!.y) // opened above the dock
  await expect(frp.getByTestId('commenter-comment').first()).toContainText('Is this buyer right?')
  await sdk(page, 'input').fill('Fixed, it was Team B')
  await sdk(page, 'post').click()
  await expect(frp.getByTestId('commenter-comment')).toHaveCount(2)
  await sdk(page, 'frp-confirm').click()
  await expect(frp.locator('[data-kind="confirmed"]')).toBeVisible()
  await expect(sdk(page, 'locked')).toHaveText('Comments disabled for confirmed threads.')
  await expect(sdk(page, 'input')).toHaveCount(0)
  await sdk(page, 'frp-close').click()
  await expect(pin(page, id)).toHaveClass(/resolved/)

  await setStorage(page, USER_KEY, 'm1') // the author sees the reply as unread
  await page.reload()
  await expect(sdk(page, 'unread')).toHaveText('1')
  await commentMode(page)
  const original = await cell(pane(page), '3', 'buyer')
  await original.scrollIntoViewIfNeeded() // Buyer starts right of the scroll area, where pins are hidden
  await expectPinOn(page, id, original)
  await expect(pin(page, id)).toHaveClass(/unread/)
  await pin(page, id).click()
  await expect(sdk(page, 'frp').getByTestId('commenter-comment')).toHaveCount(3)
  await expect(sdk(page, 'unread')).toHaveCount(0) // opening marks it read
  await expect(pin(page, id)).not.toHaveClass(/unread/)
})

test('post fails (store down): body and target kept, "Retry" posts it once the store is back', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const target = await cell(pane(page), '2', 'vendorName')
  await sdk(page, 'new').click()
  await target.click()
  await sdk(page, 'input').fill('Do not lose me')
  await setStorage(page, FAIL_KEY, 'down')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'error')).toContainText('Could not post. Your text is kept.')
  await expect(sdk(page, 'input')).toHaveValue('Do not lose me')
  await expect(sdk(page, 'frp')).not.toHaveAttribute('data-thread-id', /./)
  expect((await readDb(page, 'gt'))?.threads ?? []).toHaveLength(0)

  await setStorage(page, FAIL_KEY, null)
  await sdk(page, 'retry').click()
  await expect(sdk(page, 'frp')).toHaveAttribute('data-thread-id', /./)
  await expect(sdk(page, 'error')).toHaveCount(0)
  await expect(sdk(page, 'input')).toHaveValue('')
  const id = (await sdk(page, 'frp').getAttribute('data-thread-id'))!
  await sdk(page, 'frp-close').click()
  await expectPinOn(page, id, target)
  expect((await readDb(page, 'gt'))!.threads).toHaveLength(1)
})

test('response lost after saving: "Retry" does not duplicate the thread or the reply', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  await sdk(page, 'new').click()
  await (await cell(pane(page), '2', 'vendorName')).click()
  await sdk(page, 'input').fill('Saved but the answer is lost')
  await setStorage(page, FAIL_KEY, 'lost')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'retry')).toBeVisible()
  await setStorage(page, FAIL_KEY, null)
  await sdk(page, 'retry').click()
  await expect(sdk(page, 'frp')).toHaveAttribute('data-thread-id', /./)
  let db = (await readDb(page, 'gt'))!
  expect(db.threads).toHaveLength(1)
  expect(db.comments).toHaveLength(1)

  await sdk(page, 'input').fill('reply, also lost')
  await setStorage(page, FAIL_KEY, 'lost')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'retry')).toBeVisible()
  await setStorage(page, FAIL_KEY, null)
  await sdk(page, 'retry').click()
  await expect(sdk(page, 'frp').getByTestId('commenter-comment')).toHaveCount(2)
  db = (await readDb(page, 'gt'))!
  expect(db.comments).toHaveLength(2)
})

test('another page (storage event as the SSE stand-in): new thread with a mention shows there within 2 s, unread +1', async ({ context }) => {
  const a = await context.newPage()
  await a.goto(LIST) // m1 (unset user)
  await expect(sdk(a, 'toggle')).toBeVisible()
  await setStorage(a, USER_KEY, 'm2') // pages opened from now on are m2; page a keeps its exchanged m1
  const b = await context.newPage()
  await b.goto(LIST)
  await commentMode(b)
  await expect(sdk(b, 'unread')).toHaveCount(0)

  await commentMode(a)
  const target = await cell(pane(a), '4', 'vendorName')
  await sdk(a, 'new').click()
  await target.click()
  await sdk(a, 'input').pressSequentially('please check @박')
  await expect(sdk(a, 'mentions')).toContainText('박서준')
  await a.keyboard.press('Enter')
  await sdk(a, 'input').pressSequentially('오늘 확인')
  await expect(sdk(a, 'input')).toHaveValue('please check @박서준 오늘 확인')
  await sdk(a, 'post').click()
  await expect(sdk(a, 'frp')).toHaveAttribute('data-thread-id', /./)
  const id = (await sdk(a, 'frp').getAttribute('data-thread-id'))!

  await expect(pin(b, id)).toBeVisible({ timeout: 2000 })
  await expect(sdk(b, 'unread')).toHaveText('1', { timeout: 2000 })
  await expect(pin(b, id)).toHaveClass(/unread/)
  await expectPinOn(b, id, await cell(pane(b), '4', 'vendorName'))
  await expect(pin(b, id)).toHaveAttribute('aria-label', 'Comment: 김민지, please check @박서준 오늘 확인')
})

test('not a project member (unknown user id = 403 stand-in): no SDK UI at all', async ({ page }) => {
  await seed(page, { [USER_KEY]: 'outsider' })
  const notStarted = page.waitForEvent('console', (m) => m.text().includes('[commenter] not started'))
  await page.goto(LIST)
  await notStarted
  await expect(sdk(page, 'toggle')).toHaveCount(0)
  await expect(page.locator('[data-commenter-host]')).toHaveCount(1) // empty host only
  expect(await page.locator('[data-commenter-host]').evaluate((h) => h.shadowRoot!.querySelectorAll('button').length)).toBe(0)
})

test('own comments: menu → edit shows "(edited)", delete leaves "Deleted comment"; others get no menu; reopen unlocks', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '2', 'vendorName'), 'first')
  await pin(page, id).click()
  const frp = sdk(page, 'frp')
  const items = frp.getByTestId('commenter-comment')
  await sdk(page, 'input').fill('second')
  await sdk(page, 'post').click()
  await expect(items).toHaveCount(2)

  await items.nth(0).getByTestId('commenter-comment-menu').click()
  await sdk(page, 'comment-edit').click()
  await sdk(page, 'edit-input').fill('first, fixed')
  await sdk(page, 'edit-save').click()
  await expect(items.nth(0)).toContainText('first, fixed')
  await expect(items.nth(0)).toContainText('(edited)')

  await items.nth(1).getByTestId('commenter-comment-menu').click()
  await sdk(page, 'comment-delete').click()
  await sdk(page, 'comment-delete-confirm').click()
  await expect(items.nth(1)).toContainText('Deleted comment')
  await expect(items.nth(1).getByTestId('commenter-comment-menu')).toHaveCount(0)

  await sdk(page, 'frp-confirm').click()
  await expect(sdk(page, 'locked')).toBeVisible()
  await expect(items.nth(0).getByTestId('commenter-comment-menu')).toHaveCount(0) // read-only while confirmed
  await sdk(page, 'frp-reopen').click()
  await expect(frp.locator('[data-kind="reopened"]')).toBeVisible()
  await expect(sdk(page, 'input')).toBeVisible()
  await sdk(page, 'frp-close').click()

  await setStorage(page, USER_KEY, 'm2')
  await page.reload()
  await commentMode(page)
  await pin(page, id).click()
  await expect(sdk(page, 'frp').getByTestId('commenter-comment').first()).toContainText('first, fixed')
  await expect(sdk(page, 'comment-menu')).toHaveCount(0) // not the author
})

test('mention: text typed right after choosing a member stays after the mention, even when the next frame is late', async ({ page }) => {
  type W = { held: FrameRequestCallback[] | null; flush: () => void }
  await page.goto(LIST)
  // a busy page: hold animation frames while typing (the composer used to restore the caret on the next frame)
  await page.evaluate(() => {
    const w = window as unknown as W
    const raf = window.requestAnimationFrame.bind(window)
    w.held = null
    window.requestAnimationFrame = (cb) => (w.held ? (w.held.push(cb), 0) : raf(cb))
    w.flush = () => {
      const cbs = w.held ?? []
      w.held = null
      for (const cb of cbs) cb(performance.now())
    }
  })
  await commentMode(page)
  await sdk(page, 'new').click()
  await (await cell(pane(page), '4', 'vendorName')).click()
  const input = sdk(page, 'input')
  await input.pressSequentially('@박')
  await expect(sdk(page, 'mentions').locator('li[aria-selected="true"]')).toContainText('박서준')
  await page.evaluate(() => void ((window as unknown as W).held = []))
  await input.press('Enter')
  await input.pressSequentially('오늘')
  await page.evaluate(() => (window as unknown as W).flush()) // the late frame arrives mid-typing
  await input.pressSequentially(' 확인 부탁')
  await expect(input).toHaveValue('@박서준 오늘 확인 부탁')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'frp').getByTestId('commenter-comment')).toHaveText(/@박서준 오늘 확인 부탁/)
})

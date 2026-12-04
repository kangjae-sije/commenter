import { expect, test, type Page } from '@playwright/test'
import {
  addComment, cell, colMenu, commentMode, expectNoPin, expectPinOn, expectStatus, LIST, pane, pin, pinPoint, rowValues, sdk,
} from './helpers.ts'

// List screen in the Activity shell (GT/GL). Test plan: Key Interactions 1 and 5, Edge Cases 1-5.

const PAGES = `${LIST}?mode=pages`
const page$ = (page: Page, n: number) => pane(page).locator(`.pager button[data-page="${n}"]`).filter({ hasText: String(n) })

test('new comment: pick a cell, write, post → pin on that cell; only in comment mode; kept after reload', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const target = await cell(pane(page), '3', 'vendorName')
  const id = await addComment(page, target, 'Check this vendor')
  await expectPinOn(page, id, target)
  await expect(pin(page, id)).toHaveAttribute('aria-label', 'Comment: 김민지, Check this vendor')
  await expectStatus(page, id, 'found')

  await sdk(page, 'toggle').click() // comment mode off: no pins over normal ERP work
  await expect(pin(page, id)).toHaveCount(0)

  await page.reload()
  await commentMode(page)
  await expectPinOn(page, id, await cell(pane(page), '3', 'vendorName'))
})

test('data change: the commented row changes value → pin stays on the same cell', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const target = await cell(pane(page), '1', 'status')
  const before = await target.textContent()
  const id = await addComment(page, target, 'status?')
  await pane(page).getByTestId('change-cell').click()
  await expect(target).not.toHaveText(before!)
  await expectStatus(page, id, 'found')
  await expectPinOn(page, id, await cell(pane(page), '1', 'status'))
})

test('sort and page: row leaves the page → pending (no pin); found again on the page it moved to', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '1', 'vendorName'), 'first row')
  const sort = pane(page).locator('th[data-col-key="orderNo"] .sort-btn')

  await sort.click() // ascending: same order, header arrow text changes
  await expect(sort).toHaveText('▲')
  await expectPinOn(page, id, await cell(pane(page), '1', 'vendorName'))

  await sort.click() // descending: PO-00001 is now the last row of page 10
  await expect(sort).toHaveText('▼')
  await expectNoPin(page, id, 'pending')

  await page$(page, 10).click()
  await expect(pane(page).locator('tbody tr').last()).toHaveAttribute('data-row-id', '1')
  await expectStatus(page, id, 'found')
  const moved = await cell(pane(page), '1', 'vendorName')
  await moved.scrollIntoViewIfNeeded() // last row can sit below the scroll area, where the pin is hidden
  await expectPinOn(page, id, moved)

  await sort.click() // unsorted, back to page 1
  await page$(page, 2).click()
  await expectNoPin(page, id, 'pending')
  await page$(page, 1).click()
  await expectPinOn(page, id, await cell(pane(page), '1', 'vendorName'))
})

test('columns: move and width change → pin follows the cell; hide → degraded; show → found', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  const id = await addComment(page, await cell(root, '2', 'status'), 'status column')

  await colMenu(root, 'status', 'left')
  await expect(root.locator('colgroup col').nth(4)).toHaveAttribute('data-col-key', 'status')
  await expectPinOn(page, id, await cell(root, '2', 'status'))

  const before = await pinPoint(pin(page, id))
  await colMenu(root, 'orderNo', 'wider')
  await expect.poll(async () => (await pinPoint(pin(page, id))).x).toBeCloseTo(before.x + 30, 0)
  await expectPinOn(page, id, await cell(root, '2', 'status'))

  const edge = await root.locator('th[data-col-key="vendorCode"] .resize').boundingBox()
  await page.mouse.move(edge!.x + 2, edge!.y + 5)
  await page.mouse.down()
  await page.mouse.move(edge!.x + 62, edge!.y + 5, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await pinPoint(pin(page, id))).x).toBeCloseTo(before.x + 90, 0)
  await expectPinOn(page, id, await cell(root, '2', 'status'))

  await colMenu(root, 'status', 'toggle') // hide
  await expectStatus(page, id, 'degraded')
  await expectPinOn(page, id, root.locator('tr[data-row-id="2"] > td').first())

  await colMenu(root, 'status', 'toggle') // show
  await expectStatus(page, id, 'found')
  await expectPinOn(page, id, await cell(root, '2', 'status'))
})

test('element target that is gone (side panel closed) → missing; open again → found', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  await root.getByTestId('panel-btn').click()
  const inside = root.locator('.side-panel button')
  const id = await addComment(page, inside, 'panel button')
  await expectPinOn(page, id, inside)
  await root.locator('h1').click() // outside click closes the ERP side panel
  await expect(root.locator('.side-panel')).toBeHidden()
  await expectNoPin(page, id, 'missing')
  await sdk(page, 'list-close').click()
  await root.getByTestId('panel-btn').click()
  await expectPinOn(page, id, inside)
})

test('language switch (localStorage i18nextLng) → other-lang, no pin; switch back → found', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  const id = await addComment(page, await cell(root, '1', 'vendorName'), 'english header')
  await root.getByTestId('lang-btn').click()
  await expect(root.locator('th[data-col-key="vendorName"] .label')).toHaveText('거래처')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en') // like the clients, <html lang> stays
  await expectNoPin(page, id, 'other-lang')
  await root.getByTestId('lang-btn').click()
  await expectStatus(page, id, 'found')
  await expectPinOn(page, id, await cell(root, '1', 'vendorName'))
})

test('twin row (only the identifier differs, 28 of 30 columns equal) without the original → pending, no pin', async ({ page }) => {
  await page.goto(PAGES)
  const root = pane(page)
  const original = await rowValues(root, '10')
  await commentMode(page)
  const id = await addComment(page, await cell(root, '10', 'vendorName'), 'twin check')
  await page$(page, 4).click()
  const twin = await rowValues(root, '70')
  expect(original).toHaveLength(30)
  expect(original.map((v, i) => (v === twin[i] ? -1 : i)).filter((i) => i >= 0)).toEqual([1, 2]) // No. and Order No
  await expectNoPin(page, id, 'pending')
})

test('order no cell, other order of the same vendor (16 data columns equal) without the original → pending, no pin', async ({ page }) => {
  await page.goto(PAGES)
  const root = pane(page)
  await page$(page, 2).click()
  const original = await rowValues(root, '30')
  await commentMode(page)
  const id = await addComment(page, await cell(root, '30', 'orderNo'), 'order no cell')
  await page$(page, 8).click()
  const other = await rowValues(root, '150')
  const data = (v: string[]) => v.slice(3, 29) // the 26 data columns
  expect(data(original).filter((v, i) => v === data(other)[i])).toHaveLength(16)
  expect(original[3]).toBe(other[3]) // vendor code
  expect(original[2]).not.toBe(other[2]) // order no
  await expectNoPin(page, id, 'pending')
})

test('one-row table: capture works; narrowing the list to one row by search keeps it found', async ({ page }) => {
  await page.goto(`${LIST}?n=1`)
  await commentMode(page)
  const only = await cell(pane(page), '1', 'vendorName')
  const one = await addComment(page, only, 'single row')
  await expectPinOn(page, one, only)

  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  const id = await addComment(page, await cell(root, '4', 'buyer'), 'narrow me')
  await root.getByTestId('search').fill('PO-00004')
  await expect(root.locator('tbody tr')).toHaveCount(1)
  await expectStatus(page, id, 'found')
  await expectPinOn(page, id, await cell(root, '4', 'buyer'))
})

test('two columns with the same name, left one hidden → its comment is degraded and not pinned on the right one', async ({ page }) => {
  await page.goto(`${LIST}?flat=1`)
  const root = pane(page)
  await expect(root.locator('th[data-col-key="qtyOrdered"] .label')).toHaveText('Qty')
  await expect(root.locator('th[data-col-key="qtyShipped"] .label')).toHaveText('Qty')
  await commentMode(page)
  const id = await addComment(page, await cell(root, '1', 'qtyOrdered'), 'left qty')
  await colMenu(root, 'qtyOrdered', 'toggle')
  await expectStatus(page, id, 'degraded')
  const right = await cell(root, '1', 'qtyShipped')
  await expectPinOn(page, id, root.locator('tr[data-row-id="1"] > td').first())
  const at = await pinPoint(pin(page, id))
  const box = (await right.boundingBox())!
  expect(at.x < box.x || at.x > box.x + box.width).toBe(true)
})

test('comment mode keeps the ERP usable: scroll, sort, page, inputs, dropdown', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const root = pane(page)
  await root.locator('th[data-col-key="vendorName"] .sort-btn').click()
  await expect(root.locator('th[data-col-key="vendorName"] .sort-btn')).toHaveText('▲')
  await page$(page, 3).click()
  await expect(root.locator('.pager [aria-current="page"]')).toHaveText('3')
  const scroll = root.locator('.table-scroll')
  await scroll.hover()
  await page.mouse.wheel(0, 200)
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  const note = root.locator('.cell-input').first()
  await note.fill('typed')
  await expect(note).toHaveValue('typed')
  await root.getByTestId('dd-btn').click()
  await root.locator('.dd-menu li', { hasText: 'Bravo' }).click()
  await expect(root.getByTestId('dd-picked')).toHaveText('picked: Bravo')
})

// Fails today (anchor engine, needs routing): engine.place() treats "no IntersectionObserver result yet" as visible, so a
// freshly resolved cell that is clipped by the scroll area gets a pin drawn outside it until the first IO callback.
test('a pin is never drawn outside the scroll area, not even before the first intersection check', async ({ page }) => {
  await page.goto(PAGES)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '3', 'buyer'), 'right of the scroll area after reload')
  await page.reload() // scroll position resets: the Buyer column now sits right of the visible scroll area
  await expect(sdk(page, 'toggle')).toBeVisible()
  await page.evaluate(() => {
    const w = window as unknown as { outside: string[] }
    w.outside = []
    const area = document.querySelector('section.pane .table-scroll')!.getBoundingClientRect()
    new MutationObserver(() => {
      for (const p of document.querySelector('[data-commenter-host]')!.shadowRoot!.querySelectorAll<HTMLElement>('[data-testid="commenter-pin"]')) {
        const x = parseFloat(p.style.left)
        const y = parseFloat(p.style.top)
        if (x < area.left || x > area.right || y < area.top || y > area.bottom) w.outside.push(`${x},${y}`)
      }
    }).observe(document.querySelector('[data-commenter-host]')!.shadowRoot!, { childList: true, subtree: true, attributes: true })
  })
  await commentMode(page)
  await expectStatus(page, id, 'found')
  await expect(pin(page, id)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { outside: string[] }).outside)).toEqual([])
})

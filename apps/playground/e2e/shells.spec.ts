import { expect, test } from '@playwright/test'
import { addComment, cell, commentMode, expectPinOn, expectStatus, LIST, pane, pin, pinPoint, sdk, tab } from './helpers.ts'

// Shell scenarios. Test plan: Key Interaction 6, Edge Case 7; design e2e list (tabs, in-tab navigation, iframe scroll,
// duplicate tabs, delayTop).

test.describe('iframe tab shell (F)', () => {
  test('scrolling the list inside the iframe moves the pin; out of the scroll area it hides', async ({ page }) => {
    await page.goto('/')
    await commentMode(page)
    const t1 = tab(page)
    const target = await cell(t1, '2', 'vendorName')
    const id = await addComment(page, target, 'scroll me')
    await expectPinOn(page, id, target)
    const before = await pinPoint(pin(page, id))
    const scroll = t1.locator('.table-scroll')
    await scroll.evaluate((el) => (el.scrollTop = 30))
    await expect.poll(async () => (await pinPoint(pin(page, id))).y).toBeCloseTo(before.y - 30, 0)
    await expectPinOn(page, id, target)
    await scroll.evaluate((el) => (el.scrollTop = 300))
    await expect(pin(page, id)).toHaveCount(0)
    await expectStatus(page, id, 'found') // still found, only hidden
    await scroll.evaluate((el) => (el.scrollTop = 0))
    await expectPinOn(page, id, target)
  })

  test('tab switch hides the pin, coming back shows it again; in-tab list → detail → back', async ({ page }) => {
    await page.goto('/')
    await commentMode(page)
    const t1 = tab(page)
    const id = await addComment(page, await cell(t1, '1', 'vendorName'), 'tabs')

    await page.locator('[data-shell-nav] [data-open-path^="/orders/"]').first().click() // Order A in a new tab t2
    await expect(page.locator('iframe[data-tab-id="t2"]')).toBeVisible()
    await expect(page.locator('iframe[data-tab-id="t1"]')).toBeHidden()
    await expect(pin(page, id)).toHaveCount(0)
    await page.locator('[data-shell-nav] [data-tab="t1"]').click()
    await expectPinOn(page, id, await cell(t1, '1', 'vendorName'))

    await t1.locator('tr[data-row-id="1"] [data-open="1"]').click() // Open: detail inside the same tab
    await expect(t1.locator('h1')).toContainText('Order PO-')
    await expect(pin(page, id)).toHaveCount(0)
    await t1.getByRole('button', { name: 'Back' }).click()
    await expectPinOn(page, id, await cell(t1, '1', 'vendorName'))
  })

  test('same screen in two tabs, one visible: one set of pins, on the visible tab', async ({ page }) => {
    await page.goto('/')
    await commentMode(page)
    const id = await addComment(page, await cell(tab(page, 't1'), '1', 'vendorName'), 'duplicate')
    await page.getByTestId('dup-tab').click()
    const t2 = tab(page, 't2')
    await expect(t2.locator('tr[data-row-id="1"]')).toBeVisible()
    await expectPinOn(page, id, await cell(t2, '1', 'vendorName'))
    await expect(sdk(page, 'pin')).toHaveCount(1)
    await page.locator('[data-shell-nav] [data-tab="t1"]').click()
    await expectPinOn(page, id, await cell(tab(page, 't1'), '1', 'vendorName'))
    await expect(sdk(page, 'pin')).toHaveCount(1)
  })

  test('?delayTop=1: the tab iframe loads the SDK first, still exactly one UI (on top)', async ({ page }) => {
    // Hold the top document's script until the iframe's has run, so the order does not depend on timing.
    let release!: () => void
    const iframeFirst = new Promise<void>((r) => (release = r))
    await page.route('**/commenter.js', async (route) => {
      if (route.request().frame() === page.mainFrame()) await iframeFirst
      await route.continue()
    })
    await page.goto('/?delayTop=1')
    await expect.poll(() => page.frames().length).toBe(2)
    const inner = page.frames()[1]!
    await inner.waitForFunction(() => 'Commenter' in window) // the iframe's init() already ran
    expect(await page.evaluate(() => 'Commenter' in window)).toBe(false)
    release()
    await expect(sdk(page, 'toggle')).toBeVisible()
    await expect(inner.locator('[data-commenter-host]')).toHaveCount(0)
    await expect(page.locator('[data-commenter-host]')).toHaveCount(1)
    await commentMode(page)
    const id = await addComment(page, await cell(tab(page), '1', 'vendorName'), 'one UI')
    await expect(sdk(page, 'pin')).toHaveCount(1)
    await expectPinOn(page, id, await cell(tab(page), '1', 'vendorName'))
  })
})

test.describe('Activity shell (GT/GL)', () => {
  test('tab switch hides the pin, coming back shows it again; in-tab list → detail → back', async ({ page }) => {
    await page.goto(LIST)
    await commentMode(page)
    const id = await addComment(page, await cell(pane(page), '1', 'vendorName'), 'tabs')

    await page.locator('[data-shell-nav] [data-open-path^="/orders/"]').first().click()
    await expect(page).toHaveURL(/\/orders\//)
    await expect(pin(page, id)).toHaveCount(0)
    await page.locator('[data-shell-nav] [data-tab="1"]').click()
    await expect(page).toHaveURL(LIST)
    await expectPinOn(page, id, await cell(pane(page), '1', 'vendorName'))

    await pane(page).locator('tr[data-row-id="1"] [data-open="1"]').click()
    await expect(page).toHaveURL(/\/orders\//)
    await expect(pin(page, id)).toHaveCount(0)
    await pane(page).getByRole('button', { name: 'Back' }).click()
    await expect(page).toHaveURL(LIST)
    await expectPinOn(page, id, await cell(pane(page), '1', 'vendorName'))
  })

  test('same screen in two panes (hidden pane display:none): one pin, on the visible pane', async ({ page }) => {
    await page.goto(LIST)
    await commentMode(page)
    const id = await addComment(page, await cell(pane(page), '1', 'vendorName'), 'duplicate')
    await page.getByTestId('dup-tab').click()
    await expect(page.locator('section.pane')).toHaveCount(2)
    await expect(page.locator('section.pane[data-tab-id="2"]')).toBeVisible()
    await expectPinOn(page, id, await cell(pane(page), '1', 'vendorName'))
    await expect(sdk(page, 'pin')).toHaveCount(1)
  })
})

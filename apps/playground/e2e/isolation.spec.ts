import { expect, test } from '@playwright/test'
import { addComment, cell, commentMode, erpEvents, expectNoPin, expectPinOn, LIST, ORDER_A, pane, pin, sdk, sdkFocus } from './helpers.ts'

// SDK UI vs ERP state. Test plan: Key Interactions 2-4, Critical Path 3; design e2e list (modal, side panel, keyboard).

test('pick mode: the ERP dropdown does not react (mousedown/click blocked); the click only picks', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  const menu = root.locator('.dd-menu')
  const picked = root.getByTestId('dd-picked')

  await root.getByTestId('dd-btn').click() // opened in comment mode: ERP works normally
  await expect(menu).toBeVisible()
  await sdk(page, 'new').click() // SDK mousedown is not seen by the ERP's document mousedown (would close the menu)
  await expect(sdk(page, 'pick-banner')).toBeVisible()
  await expect(menu).toBeVisible()
  await root.locator('.dd-menu li', { hasText: 'Bravo' }).click()
  await expect(sdk(page, 'frp')).toBeVisible() // picked as the comment target
  await expect(picked).toHaveText('')
  await expect(menu).toBeVisible()
  await sdk(page, 'frp-close').click()

  await root.locator('h1').click() // comment mode: outside mousedown closes the ERP menu
  await expect(menu).toBeHidden()
  await sdk(page, 'new').click()
  await root.getByTestId('dd-btn').click() // pick mode: the ERP button does not open the menu
  await expect(sdk(page, 'frp')).toBeVisible()
  await expect(menu).toBeHidden()
  await expect(picked).toHaveText('')
})

test('modal: Esc cancels picking and keeps the ERP modal; comment inside it; typing, clicks and Esc in the FRP keep it open', async ({ page }) => {
  await page.goto(`/orders/${ORDER_A}`)
  await commentMode(page)
  await pane(page).getByTestId('open-modal').click()
  const modal = page.locator('#portal [role=dialog]')
  await expect(modal).toBeVisible()

  await sdk(page, 'new').click() // Esc with focus on the SDK button
  await page.keyboard.press('Escape')
  await expect(sdk(page, 'pick-banner')).toBeHidden()
  await expect(modal).toBeVisible()

  await sdk(page, 'new').click() // Esc with focus inside the ERP modal (engine's window capture keydown)
  await modal.getByLabel('City').focus()
  await page.keyboard.press('Escape')
  await expect(sdk(page, 'pick-banner')).toBeHidden()
  await expect(modal).toBeVisible()

  const keys = await erpEvents(page, ['keydown', 'keyup', 'keypress', 'click', 'mousedown', 'pointerdown'])
  await sdk(page, 'new').click()
  await modal.getByLabel('Street').click()
  await expect(sdk(page, 'frp')).toBeVisible()
  await sdk(page, 'input').pressSequentially('Address typo') // real key events
  await expect(sdk(page, 'input')).toHaveValue('Address typo')
  await sdk(page, 'post').click()
  await expect(sdk(page, 'frp')).toHaveAttribute('data-thread-id', /./)
  const id = (await sdk(page, 'frp').getAttribute('data-thread-id'))!
  await sdk(page, 'frp').locator('.timeline').click()
  await page.keyboard.press('Escape') // closes the FRP only
  await expect(sdk(page, 'frp')).toBeHidden()
  await expect(modal).toBeVisible()
  await sdk(page, 'list-open').click()
  await sdk(page, 'list').locator('.group h3').first().click() // blank spot of the list panel, then Esc
  await page.keyboard.press('Escape')
  await expect(sdk(page, 'list')).toBeHidden()
  await expect(modal).toBeVisible()
  expect(await keys()).toBe(0) // the ERP saw none of the SDK's (or the pick's) events
  await expectPinOn(page, id, modal.getByLabel('Street'))

  await modal.getByRole('button', { name: 'Close' }).click() // the anchor lives in the dialog: gone with it
  await expect(modal).toBeHidden()
  await expectNoPin(page, id, 'missing')
})

test('GT side panel closing on outside click (document capture) stays open while the SDK is used', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page, { list: true })
  const root = pane(page)
  const panel = root.locator('.side-panel')
  await root.getByTestId('panel-btn').click()
  await expect(panel).toBeVisible()

  await sdk(page, 'tab-all').click()
  await expect(sdk(page, 'tab-all')).toHaveAttribute('aria-selected', 'true')
  await sdk(page, 'filter-open').click()
  await expect(sdk(page, 'filter-open')).toHaveAttribute('aria-pressed', 'true')
  await sdk(page, 'list-close').click()
  await expect(panel).toBeVisible()
  const id = await addComment(page, await cell(root, '1', 'vendorName'), 'panel stays')
  await pin(page, id).click()
  await sdk(page, 'frp-close').click()
  await expect(panel).toBeVisible()

  await root.locator('h1').click() // the ERP's own outside click still works
  await expect(panel).toBeHidden()
})

test('keyboard: Tab / Shift+Tab stay inside the FRP, Enter stays in the SDK, Esc returns focus to the pin', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const id = await addComment(page, await cell(pane(page), '2', 'vendorName'), 'keyboard')
  await pin(page, id).click()
  await expect(sdk(page, 'frp')).toBeVisible()
  const events = await erpEvents(page, ['keydown', 'keyup', 'keypress', 'focusin', 'focusout'])
  const seen = new Set<string>()
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    const f = await sdkFocus(page, 'commenter-frp')
    expect(f.inside, `${key} moved focus to ${f.id}`).toBe(true)
    seen.add(f.id)
  }
  expect(seen.size).toBeGreaterThan(2) // it really cycled
  await sdk(page, 'input').focus()
  await page.keyboard.type('line 1')
  await page.keyboard.press('Enter')
  await page.keyboard.type('line 2')
  await expect(sdk(page, 'input')).toHaveValue('line 1\nline 2')
  await page.keyboard.press('Escape')
  await expect(sdk(page, 'frp')).toBeHidden()
  expect((await sdkFocus(page, 'commenter-pin')).id).toBe('commenter-pin')
  expect(await events()).toBe(0)
})

test('pick on the role=grid example: red dashed outline, toast, no FRP; identical rows are refused too', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  const root = pane(page)
  await sdk(page, 'new').click()
  const gridCell = root.locator('[role=gridcell]').first()
  await gridCell.hover()
  await expect(sdk(page, 'pick-outline')).toHaveClass(/blocked/)
  await gridCell.click()
  await expect(sdk(page, 'toast')).toHaveText('Comments are not supported in this grid.')
  await expect(sdk(page, 'frp')).toBeHidden()

  await (await cell(root, '5', 'vendorName')).click() // row 5 == row 6: the capture self-check refuses
  await expect(sdk(page, 'toast')).toHaveText('Too many similar targets. Pick another spot.')
  await expect(sdk(page, 'frp')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(sdk(page, 'pick-banner')).toBeHidden()
})

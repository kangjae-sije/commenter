import { expect, test, type Locator, type Page } from '@playwright/test'
import { addComment, cell, commentMode, expectPinOn, expectStatus, LIST, listItem, ORDER_A, pane, pin, readDb, sdk, tab, type Root } from './helpers.ts'

// Detail screens and record scope. Test plan: Edge Case 6 (record comment on A, none on B); design e2e list
// (sibling records /orders/17/lines/3 → 4).

/** On detail A: one "this record only" comment (Order No input) and one "whole screen" comment (modal button). */
async function commentA(page: Page, root: Root): Promise<{ rec: string; scr: string }> {
  const rec = await addComment(page, root.getByLabel('Order No'), 'record A only', { scope: 'record' })
  const scr = await addComment(page, root.getByTestId('open-modal'), 'every order', { scope: 'screen' })
  return { rec, scr }
}

/** B shows the screen-scope thread (proof B's threads are loaded) and not the record-scope one. */
async function expectOnlyScreen(page: Page, ids: { rec: string; scr: string }, screenTarget: Locator): Promise<void> {
  await expectStatus(page, ids.scr, 'found')
  await expect(listItem(page, ids.rec)).toHaveCount(0)
  await expect(pin(page, ids.rec)).toHaveCount(0)
  await expectPinOn(page, ids.scr, screenTarget)
  await sdk(page, 'list-close').click()
}

test('detail element target offers scope chips (default whole screen); list cells do not', async ({ page }) => {
  await page.goto(LIST)
  await commentMode(page)
  await sdk(page, 'new').click()
  await (await cell(pane(page), '1', 'vendorName')).click()
  await expect(sdk(page, 'frp')).toBeVisible()
  await expect(sdk(page, 'scope-record')).toHaveCount(0)
  await sdk(page, 'frp-close').click()

  await page.goto(`/orders/${ORDER_A}`)
  await commentMode(page)
  await sdk(page, 'new').click()
  await pane(page).getByLabel('Vendor').click()
  await expect(sdk(page, 'scope-screen')).toHaveAttribute('aria-pressed', 'true')
  await expect(sdk(page, 'scope-record')).toHaveAttribute('aria-pressed', 'false')
})

test('Activity shell: record comment on detail A has no pin on detail B (tab A ↔ tab B)', async ({ page }) => {
  await page.goto(`/orders/${ORDER_A}`)
  await commentMode(page)
  const ids = await commentA(page, pane(page))
  const db = await readDb(page, 'gt')
  expect(db!.threads.find((t) => t.id === ids.rec)?.recordKey).toBe(ORDER_A)
  expect(db!.threads.find((t) => t.id === ids.scr)?.recordKey).toBeUndefined()
  await expectPinOn(page, ids.rec, pane(page).getByLabel('Order No'))

  await page.locator('[data-shell-nav] [data-open-path$="22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]').click() // Order B tab
  await expect(page).toHaveURL(/22222222-bbbb/)
  await expectOnlyScreen(page, ids, pane(page).getByTestId('open-modal'))

  await page.locator('[data-shell-nav] [data-tab="1"]').click() // back to A
  await expectPinOn(page, ids.rec, pane(page).getByLabel('Order No'))
  await page.locator('[data-shell-nav] [data-tab="2"]').click() // B again
  await expectOnlyScreen(page, ids, pane(page).getByTestId('open-modal'))
})

test('iframe shell: record comment on detail A has no pin after moving to detail B in the same tab', async ({ page }) => {
  await page.goto('/')
  await commentMode(page)
  const t1 = tab(page)
  await t1.locator('tr[data-row-id="1"] [data-open="1"]').click() // row 1 → order A
  const ids = await commentA(page, t1)
  await expectPinOn(page, ids.rec, t1.getByLabel('Order No'))

  await t1.getByRole('button', { name: 'Back' }).click()
  await t1.locator('tr[data-row-id="2"] [data-open="2"]').click() // row 2 → order B, same tab
  await expect(t1.getByTestId('open-modal')).toBeVisible()
  await expectOnlyScreen(page, ids, t1.getByTestId('open-modal'))

  await t1.getByRole('button', { name: 'Back' }).click()
  await t1.locator('tr[data-row-id="1"] [data-open="1"]').click()
  await expectPinOn(page, ids.rec, t1.getByLabel('Order No'))
})

test('sibling record: record comment on /orders/17/lines/3 has no pin on /lines/4', async ({ page }) => {
  await page.goto('/orders/17/lines/3')
  await commentMode(page)
  const root = pane(page)
  const rec = await addComment(page, root.getByLabel('Item'), 'line 3 only', { scope: 'record' })
  const scr = await addComment(page, root.getByRole('button', { name: 'Next line' }), 'all lines')
  expect((await readDb(page, 'gt'))!.threads.find((t) => t.id === rec)?.recordKey).toBe('17/3')

  await root.getByRole('button', { name: 'Next line' }).click()
  await expect(page).toHaveURL('/orders/17/lines/4')
  await expectOnlyScreen(page, { rec, scr }, root.getByRole('button', { name: 'Next line' }))

  await root.getByRole('button', { name: 'Prev line' }).click()
  await expect(page).toHaveURL('/orders/17/lines/3')
  await expectPinOn(page, rec, root.getByLabel('Item'))
})

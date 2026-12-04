import type { Anchor } from '@commenter/contracts'
import { afterEach, expect } from 'vitest'
import { capture } from '../src/capture.ts'
import type { CaptureResult } from '../src/types.ts'

export const KEY = 'test-hmac-key'
export const opts = { hmacKey: KEY, root: window }

const mounted: Element[] = []
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove()
  localStorage.clear()
})

export function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.append(root)
  mounted.push(root)
  return root
}

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export function tableHtml(headers: string[], rows: string[][], attrs = ''): string {
  const head = headers.map((h) => `<th>${h}</th>`).join('')
  const body = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')
  return `<table ${attrs}><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

export function setRows(table: HTMLTableElement, rows: string[][]): void {
  table.tBodies[0]!.innerHTML = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')
}

/** 헤더 텍스트가 text인 열의 index번째 행 셀(0부터). */
export function cellAt(table: HTMLTableElement, row: number, col: number): HTMLTableCellElement {
  return table.tBodies[0]!.rows[row]!.cells[col]!
}

export function hideColumn(table: HTMLTableElement, col: number): void {
  for (const tr of Array.from(table.rows)) tr.cells[col]!.style.display = 'none'
}

export function moveColumn(table: HTMLTableElement, from: number, to: number): void {
  for (const tr of Array.from(table.rows)) {
    const cell = tr.cells[from]!
    tr.insertBefore(cell, tr.cells[to] ?? null)
  }
}

export function captured(result: CaptureResult): Anchor {
  expect(result).toMatchObject({ ok: true })
  if (!result.ok) throw new Error(`capture failed: ${result.reason}`)
  return result.anchor
}

export function cap(el: Element, extra: Record<string, unknown> = {}): Anchor {
  return captured(capture(el, { ...opts, ...extra }))
}

/** 같은 origin 문서를 담은 iframe. 주소는 history.replaceState로 바꾼다. */
export async function frame(path: string, html = '', parent: Document = document): Promise<HTMLIFrameElement> {
  const f = parent.createElement('iframe')
  f.src = '/test/frame.html'
  // 최상위 흉내 창은 크게, 그 안의 탭 iframe은 둘이 나란히 들어가게
  f.style.cssText = parent === document ? 'width:1200px;height:800px' : 'width:560px;height:700px'
  const loaded = new Promise((r) => f.addEventListener('load', r, { once: true }))
  ;(parent === document ? mount('') : parent.body).append(f)
  await loaded
  f.contentWindow!.history.replaceState(null, '', path)
  f.contentDocument!.body.innerHTML = html
  return f
}

import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { Point, Rect } from './types.ts'

export const GRID = '[role=grid], [role=treegrid], .dsg-container, .Spreadsheet'
export const GRID_HEADER = '[role=columnheader], .dsg-header-row'
export const DIALOG = 'dialog, [role=dialog], [aria-modal=true]'
const HEADING = 'h1, h2, h3, h4, legend, caption'

export const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()
export const clip = (s: string, n: number = ANCHOR_LIMITS.text): string => (s.length > n ? s.slice(0, n) : s)

/** 공백 정리한 텍스트. skip에 걸리는 자손 요소의 텍스트는 뺀다. */
export function textOf(root: Element, skip: string): string {
  let out = ''
  const walk = (n: Node): void => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) out += c.nodeValue
      else if (c.nodeType === 1 && !(c as Element).matches(skip)) walk(c)
    }
  }
  walk(root)
  return norm(out)
}

export function jaccard<T>(a: Iterable<T>, b: Iterable<T>): number {
  const A = new Set(a)
  const B = new Set(b)
  let inter = 0
  for (const v of A) if (B.has(v)) inter++
  const union = A.size + B.size - inter
  return union ? inter / union : 0
}

/** 정규화 후 같으면 1, 포함 관계면 0.7, 아니면 토큰 Jaccard. */
export function similarity(a: string, b: string): number {
  const x = norm(a).toLowerCase()
  const y = norm(b).toLowerCase()
  if (x === y) return 1
  if (!x || !y) return 0
  if (x.includes(y) || y.includes(x)) return 0.7
  return jaccard(x.split(' '), y.split(' '))
}

export function lcsRatio(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0
  let prev = new Array<number>(b.length + 1).fill(0)
  for (const x of a) {
    const cur = [0]
    b.forEach((y, j) => cur.push(x === y ? prev[j]! + 1 : Math.max(prev[j + 1]!, cur[j]!)))
    prev = cur
  }
  return prev[b.length]! / Math.max(a.length, b.length)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^(\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./ ]([a-z]{3,9}|\d{1,2})[-./ ]\d{2,4})\b/i

/** 식별자처럼 보이는 값: 숫자·문자가 섞인 6자 이상 코드, 6자리 이상 숫자, UUID. 금액(쉼표·소수점)과 날짜는 아니다. */
export function isIdentifier(v: string): boolean {
  if (UUID.test(v)) return true
  if (DATE.test(v)) return false
  if (/^\d{6,}$/.test(v)) return true
  return v.length >= 6 && /^[a-z0-9][a-z0-9_\-/]*$/i.test(v) && /[a-z]/i.test(v) && /\d/.test(v)
}

const BLANK = new Set(['', '0', '-', '—', 'n/a'])
export const isBlank = (v: string): boolean => BLANK.has(v.toLowerCase())

/** 네이티브가 아닌 그리드 안(헤더 행 제외)이면 true. */
export const inGrid = (el: Element): boolean => el.closest(GRID) != null && el.closest(GRID_HEADER) == null

export function dialogTitle(d: Element): string {
  const aria = norm(d.getAttribute('aria-label'))
  if (aria) return clip(aria)
  const ids = d.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  const by = norm(ids.map((id) => d.ownerDocument.getElementById(id)?.textContent ?? '').join(' '))
  return clip(by || norm(d.querySelector('h1, h2, h3, h4')?.textContent))
}

/** 가장 가까운 앞쪽 제목(h1~h4, legend, caption) 텍스트. */
export function landmarkOf(el: Element): string | undefined {
  for (let node: Element | null = el; node; node = node.parentElement) {
    for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
      const h = sib.matches(HEADING) ? sib : Array.from(sib.querySelectorAll(HEADING)).at(-1)
      const t = clip(norm(h?.textContent))
      if (t) return t
    }
  }
  return undefined
}

/** win 뷰포트 원점의 root 창 좌표. 같은 origin iframe 경계를 넘을 때마다 iframe 콘텐츠 원점을 더한다. */
export function viewportOrigin(win: Window | null, root: Window): Point {
  let x = 0
  let y = 0
  for (; win && win !== root && win.frameElement; win = win.parent) {
    const f = win.frameElement
    const fr = f.getBoundingClientRect()
    const cs = win.parent.getComputedStyle(f)
    x += fr.left + f.clientLeft + parseFloat(cs.paddingLeft)
    y += fr.top + f.clientTop + parseFloat(cs.paddingTop)
  }
  return { x, y }
}

/** root 창 좌표의 사각형. */
export function rootRect(el: Element, root: Window): Rect {
  const r = el.getBoundingClientRect()
  const o = viewportOrigin(el.ownerDocument.defaultView, root)
  return { x: r.left + o.x, y: r.top + o.y, width: r.width, height: r.height }
}

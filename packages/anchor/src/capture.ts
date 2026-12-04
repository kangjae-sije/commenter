import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { Anchor, AnchorContext, AnchorTarget } from '@commenter/contracts'
import { clip, DIALOG, dialogTitle, GRID, GRID_HEADER, isBlank, isIdentifier, norm } from './dom.ts'
import { elementSig } from './element.ts'
import { createSession, ctxOf, resolveIn, type Ctx, type Session } from './resolve.ts'
import { langOf, screenOf } from './screen-key.ts'
import { dataCellOf, isDataTable, tableLandmark, tableModel, type Column, type TableModel } from './table.ts'
import type { CaptureOptions, CaptureResult, FnOptions, Point, Target } from './types.ts'

const INTERACTIVE = 'button, a, input, select, textarea, [role=button], [role=tab], [role=menuitem], [role=checkbox], [role=switch]'

/** 대상 결정 규칙(설계 문서 "캡처"). 네이티브가 아닌 그리드 안(헤더 행 제외)이면 'grid'. */
export function decideTarget(el: Element): { kind: Target['kind']; element: Element } | 'grid' {
  if (el.closest(GRID) && !el.closest(GRID_HEADER)) return 'grid'
  const cell = dataCellOf(el)
  if (cell) {
    const tr = cell.parentElement as HTMLTableRowElement
    const model = tableModel(tr.closest('table') as HTMLTableElement, () => '') // 열 키만 쓰므로 HMAC은 필요 없다
    return columnOf(cell, model)?.key ? { kind: 'cell', element: cell } : { kind: 'row', element: tr }
  }
  const th = el.closest('th')
  if (th) return { kind: 'element', element: th }
  const interactive = el.closest(INTERACTIVE)
  if (interactive) return { kind: 'element', element: interactive }
  let node: Element | null = el
  for (let level = 0; node && level <= 3; level++, node = node.parentElement) {
    const ownText = Array.from(node.childNodes).some((n) => n.nodeType === 3 && norm(n.nodeValue))
    if (ownText || node.hasAttribute('aria-label') || node.hasAttribute('role')) return { kind: 'element', element: node }
  }
  return { kind: 'element', element: el }
}

function columnOf(cell: Element, m: TableModel): Column | undefined {
  const tr = cell.parentElement as HTMLTableRowElement
  return m.columns.find((c) => m.cell(tr, c) === cell)
}

function rowSig(m: TableModel, tr: HTMLTableRowElement, commented: string | null, ctx: Ctx) {
  const cells: Record<string, string> = {}
  const keyHeaders: string[] = []
  const summary: string[] = []
  for (const col of m.columns) {
    if (!col.key || !m.informative(col.key)) continue
    const v = m.value(tr, col)
    if (isBlank(v)) continue
    const id = isIdentifier(v)
    if (col.key === commented && !id) continue // 댓글 단 셀은 빼되, 식별자면 남긴다(D21)
    if (Object.keys(cells).length >= ANCHOR_LIMITS.columns) break
    cells[col.key] = ctx.hasher(col.key, v)
    if (id) {
      keyHeaders.push(col.key)
      if (summary.length < 3) summary.push(clip(v, ANCHOR_LIMITS.context))
    }
  }
  return { cells, keyHeaders, summary }
}

const bytes = (a: Anchor): number => new TextEncoder().encode(JSON.stringify(a)).length

/** 앵커 크기 상한(16KB, API는 넘으면 413): 식별자가 아닌 셀을 뒤에서부터 뺀다. 그래도 넘으면 false. */
function fitSize(anchor: Anchor): boolean {
  const t = anchor.target
  if (t.kind === 'element') return bytes(anchor) <= ANCHOR_LIMITS.anchorBytes
  const trimmable = Object.keys(t.row.cells).filter((k) => !t.row.keyHeaders.includes(k))
  while (bytes(anchor) > ANCHOR_LIMITS.anchorBytes) {
    const k = trimmable.pop()
    if (k === undefined) return false
    delete t.row.cells[k]
  }
  return true
}

function captureIn(target: Target, options: CaptureOptions, s: Session): CaptureResult {
  const { element, doc } = target
  const ctx = s.ctx
  const screen = screenOf(doc, ctx.keepQuery)
  const inShell = !!ctx.shellSelector && element.closest(ctx.shellSelector) != null
  const recordId = inShell ? undefined : screen.recordId
  const title = inShell ? undefined : screen.title
  const dialog = element.closest(DIALOG)
  const lang = langOf(doc, ctx.langKey)

  let anchorTarget: AnchorTarget
  let scope: Anchor['scope'] = 'record'
  const context: AnchorContext = title ? { screenTitle: title } : {}
  let expected = element

  if (target.kind === 'element') {
    const el = elementSig(element, dialog)
    anchorTarget = { kind: 'element', el }
    scope = options.scope === 'record' && recordId && element.tagName !== 'TH' ? 'record' : 'screen'
    const text = el.text ?? el.name
    if (text) context.targetText = text
  } else {
    const tr = (target.kind === 'row' ? element : element.parentElement) as HTMLTableRowElement
    const table = tr.closest('table')
    if (!isDataTable(table)) return { ok: false, reason: 'indistinct' }
    const m = s.model(table)
    const col = target.kind === 'cell' ? columnOf(element, m) : undefined
    const { cells, keyHeaders, summary } = rowSig(m, tr, col?.key ?? null, ctx)
    const tableSig = {
      headers: m.headers.slice(0, ANCHOR_LIMITS.columns),
      nth: Array.from(doc.querySelectorAll('table')).filter(isDataTable).indexOf(table),
      ...(tableLandmark(table) ? { landmark: tableLandmark(table) } : {}),
    }
    if (col?.key) {
      anchorTarget = { kind: 'cell', table: tableSig, row: { cells, keyHeaders }, column: { header: col.key, index: col.index } }
      context.columnHeader = col.key
      const v = m.value(tr, col)
      if (v) context.targetText = clip(v)
    } else {
      anchorTarget = { kind: 'row', table: tableSig, row: { cells, keyHeaders } }
      expected = tr
    }
    if (summary.length) context.rowSummary = summary
  }

  const anchor: Anchor = {
    v: 1,
    screen: { key: inShell ? '/' : screen.screenKey, ...(title ? { title } : {}) },
    ...(lang ? { lang } : {}),
    scope,
    ...(dialog ? { container: { kind: 'dialog' as const, title: dialogTitle(dialog) } } : {}),
    target: anchorTarget,
    offset: target.offset ?? { x: 0.5, y: 0.5 },
  }
  if (!fitSize(anchor)) return { ok: false, reason: 'too-large' }

  // 자기 검사: 지금 이 문서에서도 고른 요소가 found(2등과 차이 기준 통과)여야 저장한다.
  const check = resolveIn(anchor, s)
  if (check.status !== 'found' || check.element !== expected) return { ok: false, reason: 'indistinct' }
  return { ok: true, anchor, context, ...(scope === 'record' && recordId ? { recordId } : {}) }
}

export function captureTarget(target: Target, options: CaptureOptions, ctx: Ctx): CaptureResult {
  return captureIn(target, options, createSession(target.doc, ctx))
}

export function offsetIn(el: Element, point: Point): Point {
  const r = el.getBoundingClientRect()
  const f = (v: number, start: number, size: number): number => (size > 0 ? Math.min(1, Math.max(0, (v - start) / size)) : 0.5)
  return { x: f(point.x, r.left, r.width), y: f(point.y, r.top, r.height) }
}

/** 콘솔·순수 함수: 요소에서 대상을 정하고 앵커를 만든다. point는 el 창의 client 좌표. */
export function capture(el: Element, options: FnOptions & CaptureOptions & { point?: Point }): CaptureResult {
  const decided = decideTarget(el)
  if (decided === 'grid') return { ok: false, reason: 'grid' }
  const target: Target = {
    ...decided,
    doc: el.ownerDocument,
    ...(options.point ? { offset: offsetIn(decided.element, options.point) } : {}),
  }
  return captureTarget(target, options, ctxOf(options))
}

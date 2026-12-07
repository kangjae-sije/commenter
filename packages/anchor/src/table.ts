import { clip, isBlank, landmarkOf, norm, textOf } from './dom.ts'
import type { Hasher } from './hmac.ts'

/** 보이는 열. pos는 colspan을 반영한 열 위치, index는 보이는 열 중 순서. key가 null이면 빈 헤더 열. */
export type Column = { pos: number; label: string; key: string | null; index: number }

export type TableModel = {
  table: HTMLTableElement
  columns: Column[]
  /** 열 키, 보이는 순서. */
  headers: string[]
  /** 보이는 본문 행. */
  rows: HTMLTableRowElement[]
  byKey: Map<string, Column>
  labelCount(label: string): number
  cell(row: HTMLTableRowElement, col: Column): Element | undefined
  value(row: HTMLTableRowElement, col: Column): string
  /** 행 순번 열도, 선택도가 낮은 열도 아니면 true(그 시점의 표로 판정). */
  informative(key: string): boolean
  distinct(key: string): number
  /** 값의 HMAC. 정보 없는 값이면 null. */
  hash(row: HTMLTableRowElement, key: string): string | null
  /** hash(row, key) === h인 보이는 행, 표 순서. 열마다 한 번 색인을 만들어 모든 스레드가 같이 쓴다. */
  rowsWith(key: string, h: string): HTMLTableRowElement[]
}

const ARROWS = /[▲▼△▽↑↓]/g
const HEADER_SKIP = 'button, svg, input, [aria-hidden="true"]'
const SEQ_LABELS = new Set(['no', 'no.', '#', '번호', '순번'])
const CONTROL = 'input:not([type=hidden]), select, textarea'

/** 데이터 표 = `<thead>`가 있는 `<table>`. */
export const isDataTable = (el: Element | null | undefined): el is HTMLTableElement =>
  el?.tagName === 'TABLE' && (el as HTMLTableElement).tHead != null

/** el을 담은, 데이터 표 tbody의 td/th(안쪽부터 바깥으로 찾는다). */
export function dataCellOf(el: Element): HTMLTableCellElement | null {
  for (let cell = el.closest('td, th'); cell; cell = cell.parentElement?.closest('td, th') ?? null) {
    const section = cell.parentElement?.parentElement
    if (section?.tagName === 'TBODY' && isDataTable(section.parentElement)) return cell as HTMLTableCellElement
  }
  return null
}

export const tableLandmark = (table: HTMLTableElement): string | undefined =>
  clip(norm(table.caption?.textContent)) || landmarkOf(table)

/** "수량#2" → "수량" */
export const baseLabel = (key: string): string => key.replace(/#\d+$/, '')

/** colspan·rowspan을 펼친 격자: grid[행][열 위치] = 그 자리를 덮는 셀. */
function spanGrid(rows: HTMLTableRowElement[]): HTMLTableCellElement[][] {
  const grid: HTMLTableCellElement[][] = rows.map(() => [])
  rows.forEach((tr, r) => {
    let c = 0
    for (const cell of Array.from(tr.cells)) {
      while (grid[r]![c]) c++
      const cs = Math.max(1, cell.colSpan)
      const rs = cell.rowSpan > 0 ? cell.rowSpan : rows.length - r // rowspan=0은 구역 끝까지
      for (let dr = 0; dr < rs && r + dr < rows.length; dr++) for (let dc = 0; dc < cs; dc++) grid[r + dr]![c + dc] = cell
      c += cs
    }
  })
  return grid
}

/** 헤더 라벨: button·svg·input·aria-hidden 자손과 정렬 화살표를 뺀 텍스트(정렬 상태가 바뀌어도 같다). */
export const headerText = (cell: Element): string => norm(textOf(cell, HEADER_SKIP).replace(ARROWS, ''))

function headerColumns(table: HTMLTableElement): Column[] {
  const grid = spanGrid(Array.from(table.tHead!.rows))
  const width = Math.max(0, ...grid.map((g) => g.length))
  const columns: Column[] = []
  const seen = new Map<string, number>()
  for (let pos = 0; pos < width; pos++) {
    const stack = [...new Set(grid.map((g) => g[pos]).filter((c) => c != null))]
    const leaf = stack.at(-1)
    if (!leaf?.checkVisibility()) continue
    const parts = stack.map(headerText).filter(Boolean)
    const label = clip(parts.join(' › '), 76)
    const n = label ? (seen.get(label) ?? 0) + 1 : 0
    if (label) seen.set(label, n)
    columns.push({ pos, label, key: label ? (n > 1 ? `${label}#${n}` : label) : null, index: columns.length })
  }
  return columns
}

/**
 * 셀 값: 공백 정리한 텍스트, 입력·select만 담으면 그 값, 체크박스·라디오만이면 ''.
 * 잘린 셀은 data-tooltip-content를 쓴다. 단 그 속성이 셀 자신이나 셀 텍스트 전체를 감싼 래퍼에 있을 때만이다
 * (식별자 옆 정보 아이콘의 툴팁이 식별자 값을 가리지 않게).
 */
export function readCell(cell: Element): string {
  const text = textOf(cell, 'select, textarea, script, style')
  const tip = cell.hasAttribute('data-tooltip-content') ? cell : cell.firstElementChild && cell.querySelector('[data-tooltip-content]')
  const tipText = norm(tip?.getAttribute('data-tooltip-content'))
  if (tipText && (tip === cell || (text && norm(tip!.textContent) === text))) return tipText
  if (text) return text
  const controls = cell.querySelectorAll(CONTROL)
  if (controls.length !== 1) return ''
  const c = controls[0]!
  if (c.tagName === 'SELECT') return norm((c as HTMLSelectElement).selectedOptions[0]?.text)
  const type = (c as HTMLInputElement).type
  return type === 'checkbox' || type === 'radio' ? '' : norm((c as HTMLInputElement).value)
}

/** 위에서부터 1씩 늘어나는 숫자(행 순번). 식별자 길이 숫자는 순번으로 보지 않는다. */
function isSequence(values: string[]): boolean {
  return values.every((v, i) => /^\d{1,5}$/.test(v) && (i === 0 || Number(v) === Number(values[i - 1]) + 1))
}

export function tableModel(table: HTMLTableElement, hasher: Hasher): TableModel {
  const columns = headerColumns(table)
  const byKey = new Map(columns.flatMap((c) => (c.key ? [[c.key, c] as const] : [])))
  const labels = new Map<string, number>()
  for (const c of columns) if (c.label) labels.set(c.label, (labels.get(c.label) ?? 0) + 1)
  const rows = Array.from(table.tBodies).flatMap((b) => Array.from(b.rows).filter((r) => r.checkVisibility()))
  let bodyGrid: Map<HTMLTableRowElement, HTMLTableCellElement[]> | undefined
  const values = new Map<Element, string>()
  const info = new Map<string, boolean>()
  const distinct = new Map<string, number>()

  // tbody도 rowspan(묶은 주문 라인)이 있을 수 있어 헤더와 같은 격자로 열 위치를 센다
  const cell = (row: HTMLTableRowElement, col: Column): Element | undefined => {
    bodyGrid ??= new Map(
      Array.from(table.tBodies).flatMap((b) => {
        const trs = Array.from(b.rows)
        // 병합 속성이 없으면 격자 = 각 행의 셀(큰 표에서 셀마다 colSpan·rowSpan을 읽지 않는다)
        const merged = b.querySelector('td[rowspan], td[colspan], th[rowspan], th[colspan]')
        const grid = merged ? spanGrid(trs) : trs.map((tr) => Array.from(tr.cells))
        return trs.map((tr, i) => [tr, grid[i]!] as const)
      }),
    )
    return bodyGrid.get(row)?.[col.pos]
  }
  const value = (row: HTMLTableRowElement, col: Column): string => {
    const c = cell(row, col)
    if (!c) return ''
    let v = values.get(c)
    if (v === undefined) values.set(c, (v = readCell(c)))
    return v
  }
  const columnValues = (col: Column): string[] => rows.map((r) => value(r, col))
  const hash = (row: HTMLTableRowElement, key: string): string | null => {
    const col = byKey.get(key)
    const v = col ? value(row, col) : ''
    return isBlank(v) ? null : hasher(key, v)
  }
  const index = new Map<string, Map<string, HTMLTableRowElement[]>>()

  return {
    table,
    columns,
    headers: columns.flatMap((c) => (c.key ? [c.key] : [])),
    rows,
    byKey,
    labelCount: (label) => labels.get(label) ?? 0,
    cell,
    value,
    informative(key) {
      const col = byKey.get(key)
      if (!col) return false
      let ok = info.get(key)
      if (ok === undefined) {
        const vals = columnValues(col)
        const counts = new Map<string, number>()
        for (const v of vals) counts.set(v, (counts.get(v) ?? 0) + 1)
        const top = Math.max(0, ...counts.values())
        ok =
          !SEQ_LABELS.has(col.label.toLowerCase()) &&
          !(rows.length >= 3 && isSequence(vals)) &&
          !(rows.length >= 5 && top / rows.length >= 0.8)
        info.set(key, ok)
      }
      return ok
    },
    distinct(key) {
      const col = byKey.get(key)
      if (!col) return 0
      let n = distinct.get(key)
      if (n === undefined) distinct.set(key, (n = new Set(columnValues(col)).size))
      return n
    },
    hash,
    rowsWith(key, h) {
      let idx = index.get(key)
      if (!idx) {
        index.set(key, (idx = new Map()))
        for (const r of rows) {
          const v = hash(r, key)
          if (v !== null) idx.get(v)?.push(r) ?? idx.set(v, [r])
        }
      }
      return idx.get(h) ?? []
    },
  }
}

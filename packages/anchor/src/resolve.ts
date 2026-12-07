import { DEFAULT_KEEP_QUERY, DEFAULT_LANG_KEY } from '@commenter/contracts/limits'
import type { Anchor, AnchorTarget } from '@commenter/contracts'
import { DIALOG, dialogTitle, jaccard, rootRect } from './dom.ts'
import { candidatesOf, matchElement, type Candidate, type InScope } from './element.ts'
import { createHasher, type Hasher } from './hmac.ts'
import { langOf } from './screen-key.ts'
import { baseLabel, isDataTable, tableLandmark, tableModel, type TableModel } from './table.ts'
import type { FnOptions, Resolution } from './types.ts'

export type Ctx = {
  hasher: Hasher
  langKey: string
  keepQuery: readonly string[]
  shellSelector?: string
  ignoreSelector?: string
  root?: Window
}

export function ctxOf(o: FnOptions): Ctx {
  return {
    hasher: createHasher(o.hmacKey),
    langKey: o.langKey ?? DEFAULT_LANG_KEY,
    keepQuery: o.keepQuery ?? DEFAULT_KEEP_QUERY,
    shellSelector: o.shellSelector,
    ignoreSelector: o.ignoreSelector,
    root: o.root,
  }
}

/** 다시 찾기 1회(문서 하나)의 캐시. 데이터 표 목록, 표 모델, tag별 후보 특징, 제목 탐색 결과를 모든 스레드가 같이 쓴다. */
export type Session = {
  doc: Document
  ctx: Ctx
  tables(): HTMLTableElement[]
  model(table: HTMLTableElement): TableModel
  candidates(tag: string): Candidate[]
  landmarks: Map<Element, string | undefined>
}

export function createSession(doc: Document, ctx: Ctx): Session {
  const models = new Map<HTMLTableElement, TableModel>()
  const cands = new Map<string, Candidate[]>()
  let tables: HTMLTableElement[] | undefined
  return {
    doc,
    ctx,
    landmarks: new Map(),
    // 문서 전체 querySelectorAll은 큰 표에서 비싸다(스레드마다 하면 패스 시간의 1/4)
    tables: () => (tables ??= Array.from(doc.querySelectorAll('table')).filter(isDataTable)),
    model(table) {
      let m = models.get(table)
      if (!m) models.set(table, (m = tableModel(table, ctx.hasher)))
      return m
    },
    candidates(tag) {
      let c = cands.get(tag)
      if (!c) cands.set(tag, (c = candidatesOf(doc, tag, ctx.ignoreSelector)))
      return c
    },
  }
}

type RowTarget = Extract<AnchorTarget, { kind: 'cell' | 'row' }>
type Match = Omit<Resolution, 'pin'>

const MAX_STAGE1 = 50

/** 사전식 비교: a가 b보다 앞서면 true. */
function isAhead(a: number[], b: number[]): boolean {
  const i = a.findIndex((v, k) => v !== b[k])
  return i >= 0 && a[i]! > b[i]!
}
const ROW_GAP = 0.15

function matchRow(t: RowTarget, s: Session, inScope: InScope): Match {
  // 1. 표: 보이는 데이터 표 중 열 키 Jaccard ≥ 0.5인 1등. 동점이면 landmark, 그다음 nth.
  let best: { m: TableModel; rank: number[] } | undefined
  for (const [nth, table] of s.tables().entries()) {
    if (!inScope(table.closest(DIALOG)) || !table.checkVisibility()) continue
    const m = s.model(table)
    const j = jaccard(m.headers, t.table.headers)
    if (j < 0.5) continue
    const lm = t.table.landmark && tableLandmark(table) === t.table.landmark ? 1 : 0
    const rank = [j, lm, -Math.abs(nth - t.table.nth)]
    if (!best || isAhead(rank, best.rank)) best = { m, rank }
  }
  if (!best) return { status: 'missing' }
  const m = best.m

  // 2. 같은 라벨 열 개수가 저장 때와 다르면 그 라벨의 열은 매칭하지 않는다(#n 번호가 밀렸을 수 있음).
  const storedLabels = new Map<string, number>()
  for (const h of t.table.headers) storedLabels.set(baseLabel(h), (storedLabels.get(baseLabel(h)) ?? 0) + 1)
  const comparable = (key: string): boolean =>
    m.byKey.has(key) && (storedLabels.get(baseLabel(key)) ?? 0) === m.labelCount(m.byKey.get(key)!.label)
  const column = t.kind === 'cell' && comparable(t.column.header) ? m.byKey.get(t.column.header) : undefined
  const { cells, keyHeaders } = t.row
  // 저장된 식별자 열 중 하나라도 지금 비교할 수 없으면(숨김·없음·같은 라벨 개수 다름) 핀 없이 pending.
  // 남은 식별자(공유 거래처 코드 등)만으로는 쌍둥이 주문을 가르지 못한다(D21 보호, D29: 재현율보다 정밀도)
  if (keyHeaders.some((k) => !comparable(k))) return { status: 'pending' }

  // 3. 비교할 열: 저장된 셀 중 지금 표에도 있고, 지금 표 기준으로도 정보 있는 열. 5행 미만이면 선택도 규칙은 table.ts가 건너뛴다.
  const compared = Object.keys(cells).filter((k) => comparable(k) && m.informative(k))
  const veto = keyHeaders.filter((k) => k in cells)
  const passesVeto = (r: HTMLTableRowElement): boolean => veto.every((k) => m.hash(r, k) === cells[k])
  // 첫 식별자 값의 행 색인에서 꺼내 나머지 식별자로 거른다(표 순서 유지). 스레드마다 전 행을 해시하지 않는다
  const vetoRows = veto.length ? m.rowsWith(veto[0]!, cells[veto[0]!]!).filter(passesVeto) : []
  // 4. 식별자 거부권이 먼저다: 식별자가 고쳐졌거나 다른 행뿐이면 비교할 열 수와 관계없이 pending(D21)
  if (veto.length && !vetoRows.length) return { status: 'pending' }
  if (compared.length < 2) return { status: 'ambiguous' }
  const weight = (k: string): number => (keyHeaders.includes(k) ? 3 : 1)
  const total = compared.reduce((sum, k) => sum + weight(k), 0)

  // 8. 1단계: 식별자 열(없으면 선택도가 가장 높은 열 3개)만 HMAC으로 걸러낸다.
  const stage1Keys = veto.length ? [] : [...compared].sort((a, b) => m.distinct(b) - m.distinct(a)).slice(0, 3)
  const hit = new Set(stage1Keys.flatMap((k) => m.rowsWith(k, cells[k]!)))
  const survivors = veto.length ? vetoRows : m.rows.filter((r) => hit.has(r))
  if (!survivors.length) return { status: 'pending' }
  if (survivors.length > MAX_STAGE1) return { status: 'ambiguous' }

  // 5~6. 2단계: 통과 행 전부 점수(2등을 버려서 확신이 생기지 않게).
  const scored = survivors
    .map((row) => {
      const hits = compared.filter((k) => m.hash(row, k) === cells[k])
      return { row, hits: hits.length, score: hits.reduce((sum, k) => sum + weight(k), 0) / total }
    })
    .sort((a, b) => b.score - a.score)
  const [first, second] = scored as [(typeof scored)[number], ...typeof scored]
  // 거부권 열이 모두 지금 표에서 정보 없는 열이면(거래처로 걸러 모두 같은 코드 등) 식별자 없는 표의 기준으로 판정한다
  const idVisible = veto.some((k) => compared.includes(k))
  const passes = idVisible ? first.score >= 0.8 : first.hits >= 3 && first.score >= 0.9
  if (!passes) return { status: 'pending' }
  if (scored.filter((x) => x.score === first.score).length > 1) return { status: 'ambiguous' }
  if (first.score - (second?.score ?? 0) < ROW_GAP) return { status: 'ambiguous' }

  if (t.kind === 'row') return { status: 'found', element: first.row }
  const cell = column && m.cell(first.row, column)
  if (cell) return { status: 'found', element: cell }
  const firstVisible = Array.from(first.row.cells).find((c) => c.checkVisibility())
  return { status: 'degraded', element: firstVisible ?? first.row }
}

/** 범위 판정은 요소를 담은 대화상자(el.closest(DIALOG))로 한다. 후보는 그 값을 패스마다 한 번만 구해 둔다. */
function scopeOf(anchor: Anchor, doc: Document): InScope | null {
  if (!anchor.container) return (d) => d == null
  const title = anchor.container.title
  const open = Array.from(doc.querySelectorAll(DIALOG)).filter((d) => d.checkVisibility() && dialogTitle(d) === title)
  if (!open.length) return null
  return (d) => d != null && open.includes(d)
}

/** 'ko-KR' → 'ko'. 지역 표기만 다른 언어는 같은 언어로 본다. */
const primaryLang = (tag: string): string => tag.split(/[-_]/)[0]!.toLowerCase()

export function resolveIn(anchor: Anchor, s: Session): Resolution {
  const lang = langOf(s.doc, s.ctx.langKey)
  if (anchor.lang && lang && primaryLang(anchor.lang) !== primaryLang(lang)) return { status: 'other-lang' }
  const inScope = scopeOf(anchor, s.doc)
  if (!inScope) return { status: 'missing' }
  const t = anchor.target
  const r: Resolution =
    t.kind === 'element' ? matchElement(t.el, s.candidates(t.el.tag), inScope, s.landmarks) : matchRow(t, s, inScope)
  if (r.element) r.pin = pinOf(r.element, anchor.offset, s.ctx.root ?? s.doc.defaultView?.top ?? window)
  return r
}

export function pinOf(el: Element, offset: { x: number; y: number }, root: Window): { x: number; y: number } {
  const r = rootRect(el, root)
  return { x: r.x + r.width * offset.x, y: r.y + r.height * offset.y }
}

/** 콘솔·순수 함수: 문서 하나에서 앵커를 다시 찾는다. */
export function resolve(anchor: Anchor, doc: Document, options: FnOptions): Resolution {
  return resolveIn(anchor, createSession(doc, ctxOf(options)))
}

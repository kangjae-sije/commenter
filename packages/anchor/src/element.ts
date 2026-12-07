import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { ElementSig } from '@commenter/contracts'
import { clip, DIALOG, inGrid, landmarkOf, lcsRatio, norm, prep, similarity, similarityOf, textOf, type Prepped } from './dom.ts'
import { dataCellOf, headerText } from './table.ts'

const ATTRS = ['type', 'name', 'placeholder', 'href'] as const
type Attrs = ElementSig['attrs']

const WEIGHTS = { name: 3, text: 3, label: 2, id: 2, attrs: 1.5, landmark: 1.5, path: 1, sibling: 0.5 }
const FOUND = 0.75
const GAP = 0.1
const STAGE1_KEEP = 20

/** 접근 가능한 이름: aria-label, 연결된 label(aria-labelledby, label 요소), alt, title 순. */
function accessibleName(el: Element): string {
  const aria = norm(el.getAttribute('aria-label'))
  if (aria) return aria
  const ids = el.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  const by = norm(ids.map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' '))
  if (by) return by
  const labels = (el as HTMLInputElement).labels
  const label = labels ? norm(Array.from(labels, (l) => textOf(l, 'select, textarea')).join(' ')) : ''
  return label || norm(el.getAttribute('alt')) || norm(el.getAttribute('title'))
}

const isControl = (el: Element): boolean => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)

/** 입력 요소의 가까운 라벨: 자기·부모·조부모의 앞 형제 중 텍스트가 있는 첫 요소(같은 행 앞 셀, 앞 형제). */
function nearbyLabel(el: Element): string {
  let node: Element | null = el
  for (let level = 0; node && level < 3; level++, node = node.parentElement) {
    for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
      const t = textOf(sib, 'select, textarea, script, style')
      if (t) return t
    }
  }
  return ''
}

/** 안정성 필터: React useId, 숫자만, 8자 이상 hex·UUID 포함, 문서 안 중복 id는 버린다. */
function stableId(el: Element): string {
  const id = el.id
  if (!id || id.length > ANCHOR_LIMITS.text) return ''
  if (/^(:r\w*:|«r\w*»|_r_\w*_)$/.test(id) || /^\d+$/.test(id) || /[0-9a-f]{8,}/i.test(id)) return ''
  return el.ownerDocument.querySelectorAll(`[id="${CSS.escape(id)}"]`).length > 1 ? '' : id
}

function attrsOf(el: Element): Attrs {
  const out: Attrs = {}
  for (const k of ATTRS) {
    const v = el.getAttribute(k)
    if (v == null || v === '') continue
    if (k === 'href') {
      try {
        out.href = clip(new URL(v, el.ownerDocument.baseURI).pathname, ANCHOR_LIMITS.context)
      } catch {
        // 잘못된 href는 신호에서 뺀다
      }
    } else out[k] = clip(norm(v))
  }
  return out
}

function pathOf(el: Element, container: Element | null): string[] {
  const parts: string[] = []
  for (let n: Element | null = el; n && n !== container && parts.length < ANCHOR_LIMITS.path; n = n.parentElement) {
    if (n.tagName === 'BODY' || n.tagName === 'HTML') break
    const role = n.getAttribute('role')
    parts.unshift(clip(n.tagName.toLowerCase() + (role ? `[${role}]` : '')))
  }
  return parts
}

function siblingIndex(el: Element): number {
  let i = 0
  for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === el.tagName) i++
  return i
}

// 열 헤더는 열 키와 같은 규칙으로 읽어 정렬 화살표가 바뀌어도 같은 텍스트다
const textSignal = (el: Element): string => clip(el.matches('th, [role=columnheader]') ? headerText(el) : norm(el.textContent))

/** landmarks: 다시 찾기 1회 동안 제목 탐색 결과를 같이 쓰는 메모(landmarkOf). */
export function elementSig(el: Element, container: Element | null, landmarks?: Map<Element, string | undefined>): ElementSig {
  const sig: ElementSig = { tag: el.tagName.toLowerCase(), attrs: attrsOf(el), path: pathOf(el, container), sibling: siblingIndex(el) }
  const role = el.getAttribute('role')
  if (role) sig.role = clip(role, 40)
  const name = clip(accessibleName(el))
  if (name) sig.name = name
  const text = textSignal(el)
  if (text) sig.text = text
  const label = isControl(el) ? clip(nearbyLabel(el)) : ''
  if (label) sig.label = label
  const id = stableId(el)
  if (id) sig.id = id
  const landmark = landmarkOf(el, landmarks)
  if (landmark) sig.landmark = landmark
  return sig
}

/**
 * 1단계 후보 특징. 다시 찾기 1회마다 tag별로 한 번만 뽑아 모든 스레드가 같이 쓴다.
 * dialog는 범위 판정용, visible·sig는 2단계에 처음 오를 때 한 번 구해 같은 패스의 다른 스레드가 다시 쓴다.
 */
export type Candidate = {
  el: Element
  role: string
  id: string
  aria: string
  attrs: Attrs
  text: string
  textP: Prepped
  dialog: Element | null
  visible?: boolean
  sig?: ElementSig
}

/** 요소를 담은 대화상자(el.closest(DIALOG))로 판정하는 범위. */
export type InScope = (dialog: Element | null) => boolean

export function candidatesOf(doc: Document, tag: string, ignoreSelector?: string): Candidate[] {
  return Array.from(doc.getElementsByTagName(tag))
    .filter((el) => !dataCellOf(el) && !inGrid(el) && !(ignoreSelector && el.closest(ignoreSelector)))
    .map((el) => {
      const text = textSignal(el)
      return {
        el,
        role: el.getAttribute('role') ?? '',
        id: el.id,
        aria: norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt')),
        attrs: attrsOf(el),
        text,
        textP: prep(text),
        dialog: el.closest(DIALOG),
      }
    })
}

/** keys: stored에 있는 속성(스레드마다 한 번 구한다). */
function attrsSimilarity(stored: Attrs, current: Attrs, keys: readonly (typeof ATTRS)[number][]): number {
  let sum = 0
  for (const k of keys) sum += similarity(stored[k]!, current[k] ?? '')
  return sum / keys.length
}

type Scored = { el: Element; score: number }

export function matchElement(
  sig: ElementSig,
  candidates: Candidate[],
  inScope: InScope,
  landmarks?: Map<Element, string | undefined>,
): { status: 'found' | 'ambiguous' | 'missing'; element?: Element } {
  const hasAttrs = Object.keys(sig.attrs).length > 0
  const attrKeys = ATTRS.filter((k) => sig.attrs[k] != null)
  const textP = sig.text ? prep(sig.text) : undefined
  // 1단계 통과 후보와 점수(같은 순서). 후보마다 객체를 만들지 않는다
  const passed: Candidate[] = []
  const stage1: number[] = []
  for (const c of candidates) {
    if (sig.role && c.role !== sig.role) continue
    if (!inScope(c.dialog)) continue
    let s = 0
    if (sig.id) s += WEIGHTS.id * similarity(sig.id, c.id)
    if (sig.name) s += WEIGHTS.name * similarity(sig.name, c.aria)
    if (hasAttrs) s += WEIGHTS.attrs * attrsSimilarity(sig.attrs, c.attrs, attrKeys)
    if (textP) s += WEIGHTS.text * similarityOf(textP, c.textP)
    passed.push(c)
    stage1.push(s)
  }

  const scored: Scored[] = []
  // 상위 20개, 경계에서 같은 점수인 후보까지(문서 순서로 잘리지 않게) = 20등 점수 이상 전부. 후보 수천 개를 객체로
  // 정렬하지 않고 점수만 정렬해 경계를 구한다. 2단계를 도는 순서는 결과와 무관하다(1등이 동점이면 어차피 ambiguous)
  const scores = Float64Array.from(stage1).sort()
  const cut = scores.length >= STAGE1_KEEP ? scores[scores.length - STAGE1_KEEP]! : -Infinity
  for (let i = 0; i < passed.length; i++) {
    const c = passed[i]!
    if (stage1[i]! < cut || !(c.visible ??= c.el.checkVisibility())) continue
    const el = c.el
    const current = (c.sig ??= elementSig(el, c.dialog, landmarks))
    let sum = 0
    let total = 0
    const add = (w: number, sim: number): void => {
      sum += w * sim
      total += w
    }
    if (sig.name) add(WEIGHTS.name, similarity(sig.name, current.name ?? ''))
    if (textP) add(WEIGHTS.text, similarityOf(textP, c.textP)) // current.text는 비었을 때만 undefined인 c.text
    if (sig.label) add(WEIGHTS.label, similarity(sig.label, current.label ?? ''))
    if (sig.id) add(WEIGHTS.id, similarity(sig.id, el.id))
    if (hasAttrs) add(WEIGHTS.attrs, attrsSimilarity(sig.attrs, current.attrs, attrKeys))
    if (sig.landmark) add(WEIGHTS.landmark, similarity(sig.landmark, current.landmark ?? ''))
    add(WEIGHTS.path, lcsRatio(sig.path, current.path))
    add(WEIGHTS.sibling, sig.sibling === current.sibling ? 1 : 0)
    scored.push({ el, score: sum / total })
  }
  scored.sort((a, b) => b.score - a.score)
  const [first, second] = scored
  if (!first || first.score < FOUND) return { status: 'missing' }
  if (first.score - (second?.score ?? 0) < GAP) return { status: 'ambiguous' }
  return { status: 'found', element: first.el }
}

import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import type { ElementSig } from '@commenter/contracts'
import { clip, DIALOG, inGrid, landmarkOf, lcsRatio, norm, similarity, textOf } from './dom.ts'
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

export function elementSig(el: Element, container: Element | null): ElementSig {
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
  const landmark = landmarkOf(el)
  if (landmark) sig.landmark = landmark
  return sig
}

/** 1단계 후보 특징. 다시 찾기 1회마다 tag별로 한 번만 뽑아 모든 스레드가 같이 쓴다. */
export type Candidate = { el: Element; role: string; id: string; aria: string; attrs: Attrs; text: string }

export function candidatesOf(doc: Document, tag: string, ignoreSelector?: string): Candidate[] {
  return Array.from(doc.getElementsByTagName(tag))
    .filter((el) => !dataCellOf(el) && !inGrid(el) && !(ignoreSelector && el.closest(ignoreSelector)))
    .map((el) => ({
      el,
      role: el.getAttribute('role') ?? '',
      id: el.id,
      aria: norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt')),
      attrs: attrsOf(el),
      text: textSignal(el),
    }))
}

function attrsSimilarity(stored: Attrs, current: Attrs): number {
  const keys = ATTRS.filter((k) => stored[k] != null)
  return keys.reduce((sum, k) => sum + similarity(stored[k]!, current[k] ?? ''), 0) / keys.length
}

type Scored = { el: Element; score: number }

export function matchElement(sig: ElementSig, candidates: Candidate[], inScope: (el: Element) => boolean): { status: 'found' | 'ambiguous' | 'missing'; element?: Element } {
  const hasAttrs = Object.keys(sig.attrs).length > 0
  const stage1: Scored[] = []
  for (const c of candidates) {
    if (sig.role && c.role !== sig.role) continue
    if (!inScope(c.el)) continue
    let s = 0
    if (sig.id) s += WEIGHTS.id * similarity(sig.id, c.id)
    if (sig.name) s += WEIGHTS.name * similarity(sig.name, c.aria)
    if (hasAttrs) s += WEIGHTS.attrs * attrsSimilarity(sig.attrs, c.attrs)
    if (sig.text) s += WEIGHTS.text * similarity(sig.text, c.text)
    stage1.push({ el: c.el, score: s })
  }
  stage1.sort((a, b) => b.score - a.score)

  const scored: Scored[] = []
  // 상위 20개, 경계에서 같은 점수인 후보까지(문서 순서로 잘리지 않게)
  const cut = stage1[STAGE1_KEEP - 1]?.score ?? -Infinity
  for (const { el } of stage1.filter((c, i) => i < STAGE1_KEEP || c.score === cut)) {
    if (!el.checkVisibility()) continue
    const current = elementSig(el, el.closest(DIALOG))
    let sum = 0
    let total = 0
    const add = (w: number, sim: number): void => {
      sum += w * sim
      total += w
    }
    if (sig.name) add(WEIGHTS.name, similarity(sig.name, current.name ?? ''))
    if (sig.text) add(WEIGHTS.text, similarity(sig.text, current.text ?? ''))
    if (sig.label) add(WEIGHTS.label, similarity(sig.label, current.label ?? ''))
    if (sig.id) add(WEIGHTS.id, similarity(sig.id, el.id))
    if (hasAttrs) add(WEIGHTS.attrs, attrsSimilarity(sig.attrs, current.attrs))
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

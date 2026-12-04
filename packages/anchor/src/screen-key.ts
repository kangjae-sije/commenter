import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import { clip, norm } from './dom.ts'
import type { ScreenInfo } from './types.ts'

const ID_SEGMENT = /^(\d+|[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/** UUID·숫자·16자 이상 hex 세그먼트 → `:id`(원래 값은 순서대로 '/'로 이어 recordId), 쿼리는 keepQuery 키만 이름순. */
export function normalizeScreen(raw: string, keepQuery: readonly string[]): { screenKey: string; recordId?: string } {
  const url = new URL(raw, 'http://x')
  const ids: string[] = []
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((s) => {
      const value = safeDecode(s)
      if (!ID_SEGMENT.test(value)) return s
      ids.push(value)
      return ':id'
    })
  const query = [...url.searchParams].filter(([k]) => keepQuery.includes(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const qs = new URLSearchParams(query).toString()
  const screenKey = clip('/' + segments.join('/') + (qs ? `?${qs}` : ''), ANCHOR_LIMITS.context)
  return ids.length ? { screenKey, recordId: clip(ids.join('/'), ANCHOR_LIMITS.context) } : { screenKey }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * 셸 어댑터: iframe 탭 셸(같은 origin iframe + `iframe=true`·`tabId`)이면 sessionStorage
 * `iframe-nav-history-{tabId}`의 `entries[index]`, 없으면 iframe 주소에서 두 파라미터를 뺀 값.
 * 그 밖에는 문서 주소(`/#/…` hash 라우터면 hash 경로).
 */
export function screenPath(loc: Pick<Location, 'pathname' | 'search' | 'hash'>, inFrame: boolean, storage?: Storage): string {
  const params = new URLSearchParams(loc.search)
  const tabId = params.get('tabId')
  if (inFrame && params.get('iframe') === 'true' && tabId) {
    try {
      const history = JSON.parse(storage?.getItem(`iframe-nav-history-${tabId}`) ?? 'null') as {
        entries?: unknown[]
        index?: number
      } | null
      const entry = history?.entries?.[history.index ?? -1]
      if (typeof entry === 'string' && entry) return entry
    } catch {
      // 깨진 기록이면 iframe 주소로 대신한다
    }
    params.delete('iframe')
    params.delete('tabId')
    const qs = params.toString()
    return loc.pathname + (qs ? `?${qs}` : '')
  }
  if (loc.pathname === '/' && loc.hash.startsWith('#/')) return loc.hash.slice(1)
  return loc.pathname + loc.search
}

export function screenOf(doc: Document, keepQuery: readonly string[]): ScreenInfo {
  const win = doc.defaultView
  let storage: Storage | undefined
  try {
    storage = win?.sessionStorage
  } catch {
    storage = undefined
  }
  const inFrame = !!win && win.parent !== win
  const { screenKey, recordId } = normalizeScreen(screenPath(doc.location, inFrame, storage), keepQuery)
  const h1 = Array.from(doc.querySelectorAll('h1')).find((h) => h.checkVisibility() && norm(h.textContent))
  const title = clip(norm(h1?.textContent) || norm(doc.title), ANCHOR_LIMITS.context)
  return { screenKey, ...(recordId ? { recordId } : {}), ...(title ? { title } : {}) }
}

/** localStorage[langKey], 없으면 `<html lang>`. */
export function langOf(doc: Document, langKey: string): string | undefined {
  let stored: string | null = null
  try {
    stored = doc.defaultView?.localStorage.getItem(langKey) ?? null
  } catch {
    stored = null
  }
  return clip(norm(stored) || norm(doc.documentElement.lang), 40) || undefined
}

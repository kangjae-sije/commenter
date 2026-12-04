import { captureTarget, decideTarget, offsetIn } from './capture.ts'
import { rootRect, viewportOrigin } from './dom.ts'
import { PICK_BLOCK_EVENTS } from './events.ts'
import { createSession, ctxOf, pinOf, resolveIn, type Session } from './resolve.ts'
import { screenOf } from './screen-key.ts'
import type {
  AnchorEngine,
  EngineOptions,
  PickHandlers,
  PickResult,
  Point,
  Resolution,
  ResolveStatus,
  ScreenInfo,
  ScreensEvent,
  TrackedThread,
} from './types.ts'

const OBSERVED_ATTRS = ['style', 'class', 'hidden', 'aria-hidden', 'open']
const DEBOUNCE_MS = 150
const MAX_WAIT_MS = 500
const ERROR_LIMIT = 10
const ERROR_WINDOW_MS = 60_000
const RANK: Record<ResolveStatus, number> = { found: 5, degraded: 4, ambiguous: 3, pending: 2, 'other-lang': 1, missing: 0 }
const NONE: PickResult = { ok: false, reason: 'none' }

type DocState = {
  win: Window
  doc: Document
  /** 최상위 문서면 없음. */
  frame?: HTMLIFrameElement
  visible: boolean
  screen?: ScreenInfo
  /** shellSelector에 걸리는 셸 영역이 있는 문서. 화면 키 '/' 스레드도 여기서 찾는다. */
  shell: boolean
  changed: Set<Node>
  timer?: ReturnType<typeof setTimeout>
  firstAt?: number
  cleanup: (() => void)[]
  unpick?: () => void
}

/** 처리할 문서 → 바뀐 노드(null이면 문서 전체를 다시 찾는다). */
type Dirty = Map<DocState, Set<Node> | null>

export function createAnchorEngine(options: EngineOptions): AnchorEngine {
  const ctx = ctxOf(options)
  const onError = options.onError ?? ((error: unknown) => console.error('[commenter/anchor]', error))
  const docs = new Map<Document, DocState>()
  const frameListeners = new Map<HTMLIFrameElement, () => void>()
  let top: DocState | undefined
  let threads: TrackedThread[] = []
  const results = new Map<string, Resolution>()
  const resultDocs = new Map<string, Document>()
  const intersecting = new WeakMap<Element, boolean>()
  const observed = new Set<Element>()
  /** 예외를 이미 알린 스레드(스레드마다 한 번만 알린다). */
  const failed = new Set<string>()
  const screenCbs = new Set<(event: ScreensEvent) => void>()
  const changeCbs = new Set<(results: ReadonlyMap<string, Resolution>) => void>()
  let screensEvent: ScreensEvent | undefined
  let screensKey = ''
  let picking: PickHandlers | null = null
  let io: IntersectionObserver | undefined
  let ro: ResizeObserver | undefined
  let raf = 0
  const errors: number[] = []
  let disabled = false

  function report(error: unknown): void {
    try {
      onError(error)
    } catch {
      // 보고 함수의 예외까지 ERP로 새지 않게 한다
    }
  }

  /** 모든 진입점을 감싼다. 1분 안에 오류가 10번 넘게 나면 리스너·관찰을 모두 떼고 스스로 꺼진다. */
  function safe<T>(fn: () => T, fallback: T): T {
    if (disabled) return fallback
    try {
      return fn()
    } catch (error) {
      report(error)
      const now = Date.now()
      errors.push(now)
      while (errors[0]! <= now - ERROR_WINDOW_MS) errors.shift()
      if (errors.length > ERROR_LIMIT) {
        disabled = true
        teardown()
      }
      return fallback
    }
  }

  const elementOf = (n: Node | null | undefined): Element | null =>
    !n ? null : n.nodeType === 1 ? (n as Element) : n.parentElement
  const ignored = (n: Node | null | undefined): boolean =>
    !!ctx.ignoreSelector && !!elementOf(n)?.closest(ctx.ignoreSelector)
  const ignoredEvent = (e: Event): boolean => !!ctx.ignoreSelector && e.composedPath().some((n) => (n as Element).matches?.(ctx.ignoreSelector!))

  // ---- 문서 붙이기 ----

  function attachDoc(win: Window, frame?: HTMLIFrameElement): DocState {
    const s: DocState = { win, doc: win.document, frame, visible: !frame || frameVisible(frame), shell: false, changed: new Set(), cleanup: [] }
    const mo = new MutationObserver((records) => safe(() => onMutations(s, records), undefined))
    mo.observe(s.doc, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: OBSERVED_ATTRS })
    const on = (type: string, fn: () => void, opts?: AddEventListenerOptions): void => {
      const h = (): void => safe(fn, undefined)
      win.addEventListener(type, h, opts)
      s.cleanup.push(() => win.removeEventListener(type, h, opts))
    }
    on('scroll', schedulePositions, { capture: true, passive: true })
    on('resize', schedulePositions)
    on('pagehide', () => (s === top ? teardown() : detachDoc(s)))
    if (!frame) for (const type of ['popstate', 'hashchange', 'storage']) on(type, () => docs.forEach(schedule))
    s.cleanup.push(() => {
      mo.disconnect()
      clearTimeout(s.timer)
      s.unpick?.()
    })
    docs.set(s.doc, s)
    if (picking) addPick(s)
    return s
  }

  function detachDoc(s: DocState): void {
    for (const fn of s.cleanup.splice(0)) fn()
    docs.delete(s.doc)
  }

  function frameVisible(f: HTMLIFrameElement): boolean {
    const r = f.getBoundingClientRect()
    return f.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0 && r.height > 0
  }

  /** 최상위의 같은 origin iframe을 보이든 숨든 모두 붙여 둔다. 새로 붙인 문서를 돌려준다. */
  function syncFrames(): DocState[] {
    if (!top) return []
    for (const s of [...docs.values()]) if (s.frame && (!s.frame.isConnected || s.frame.contentDocument !== s.doc)) detachDoc(s)
    for (const [f, off] of frameListeners) {
      if (f.isConnected) continue
      off()
      frameListeners.delete(f)
    }
    const added: DocState[] = []
    for (const f of Array.from(top.doc.querySelectorAll('iframe'))) {
      if (!frameListeners.has(f)) {
        const onLoad = (): void => safe(() => top && schedule(top), undefined)
        f.addEventListener('load', onLoad)
        frameListeners.set(f, () => f.removeEventListener('load', onLoad))
      }
      let doc: Document | null = null
      try {
        doc = f.contentDocument
      } catch {
        doc = null // 다른 origin
      }
      if (doc?.defaultView && !docs.has(doc)) added.push(attachDoc(doc.defaultView, f))
    }
    return added
  }

  function teardown(): void {
    for (const s of [...docs.values()]) {
      try {
        detachDoc(s)
      } catch {
        // 떼는 중 오류는 무시하고 나머지를 뗀다
      }
    }
    for (const off of frameListeners.values()) off()
    frameListeners.clear()
    io?.disconnect()
    ro?.disconnect()
    observed.clear() // 다시 붙이면 새 IO/RO로 결과 요소를 모두 다시 관찰한다
    if (raf && top) top.win.cancelAnimationFrame(raf)
    raf = 0
    top = undefined
  }

  // ---- 변경 처리 ----

  function onMutations(s: DocState, records: MutationRecord[]): void {
    let any = false
    for (const r of records) {
      if (ignored(r.target)) continue
      const moved = r.type === 'childList' ? [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)] : []
      if (moved.length && moved.every(ignored)) continue // SDK 호스트를 붙이고 뗀 변경
      s.changed.add(r.target)
      any = true
    }
    if (any) schedule(s)
  }

  function schedule(s: DocState): void {
    const now = Date.now()
    s.firstAt ??= now
    clearTimeout(s.timer)
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, s.firstAt + MAX_WAIT_MS - now))
    s.timer = setTimeout(() => safe(() => processDoc(s), undefined), wait)
  }

  function processDoc(s: DocState): void {
    clearTimeout(s.timer)
    s.timer = undefined
    s.firstAt = undefined
    if (docs.get(s.doc) !== s) return
    const dirty: Dirty = new Map([[s, s.changed]])
    s.changed = new Set()
    if (s === top) {
      for (const added of syncFrames()) dirty.set(added, null)
      for (const d of docs.values()) {
        if (!d.frame) continue
        const visible = frameVisible(d.frame)
        if (visible === d.visible) continue
        d.visible = visible
        if (visible) dirty.set(d, null) // 새로 보이면 그 자리에서 다시 찾는다. 숨으면 resolveThreads가 핀만 숨긴다
      }
    }
    for (const d of dirty.keys()) refreshScreen(d)
    emitScreens()
    resolveThreads(dirty)
    emitChange()
    schedulePositions()
  }

  function refreshScreen(d: DocState): void {
    d.screen = screenOf(d.doc, ctx.keepQuery)
    d.shell = !!ctx.shellSelector && d.doc.querySelector(ctx.shellSelector) != null
  }

  function emitScreens(): void {
    const contexts: ScreenInfo[] = []
    const seen = new Set<string>()
    const add = (c: ScreenInfo): void => {
      const key = `${c.screenKey}\u0000${c.recordId ?? ''}`
      if (seen.has(key)) return
      seen.add(key)
      contexts.push(c)
    }
    for (const d of docs.values()) {
      if (!d.visible || !d.screen) continue
      add(d.screen)
      if (d.shell) add({ screenKey: '/' })
    }
    const key = [...seen].sort().join('\u0001') // iframe을 다시 붙여 문서 순서만 바뀐 것은 변경이 아니다
    if (key === screensKey) return
    screensKey = key
    screensEvent = { revision: (screensEvent?.revision ?? 0) + 1, contexts }
    for (const cb of screenCbs) cb(screensEvent)
  }

  const matches = (d: DocState, t: TrackedThread): boolean => {
    const key = t.anchor.screen.key
    const sameScreen = d.screen?.screenKey === key || (key === '/' && d.shell)
    return sameScreen && (!t.recordKey || t.recordKey === d.screen?.recordId)
  }

  /**
   * 찾은 핀을 다시 계산할지. element는 문서가 바뀔 때마다, cell/row는 핀이 꽂힌 표 안이나 그 위에서 변경이 있으면
   * (행 추가·삭제와 제자리 텍스트 변경 모두, 찾은 핀 재검사).
   */
  const touched = (t: TrackedThread, el: Element, changed: Set<Node>): boolean => {
    const table = t.anchor.target.kind === 'element' ? null : el.closest('table')
    if (!table?.isConnected) return true
    for (const n of changed) if (table.contains(n) || n.contains(table)) return true
    return false
  }

  /** 찾지 못한 스레드와 바뀐 범위에서 찾았던 스레드를 다시 찾는다. 세션(표 모델·후보 특징)은 문서별로 한 번만 만든다. */
  function resolveThreads(dirty: Dirty): void {
    const sessions = new Map<Document, Session>()
    const sessionOf = (d: DocState): Session => {
      let s = sessions.get(d.doc)
      if (!s) sessions.set(d.doc, (s = createSession(d.doc, ctx)))
      return s
    }
    for (const t of threads) {
      // 스레드 하나의 예외가 나머지를 막거나 엔진을 끄지 않게 한다. 그 스레드는 missing, 알림은 한 번만
      try {
        resolveThread(t, dirty, sessionOf)
      } catch (error) {
        setResult(t, { status: 'missing' }, undefined)
        if (!failed.has(t.id)) {
          failed.add(t.id)
          report(error)
        }
      }
    }
    syncObserved()
  }

  function resolveThread(t: TrackedThread, dirty: Dirty, sessionOf: (d: DocState) => Session): void {
    const prev = results.get(t.id)
    const prevDoc = resultDocs.get(t.id)
    const prevState = prevDoc && docs.get(prevDoc)
    const candidates = [...docs.values()].filter((d) => d.visible && matches(d, t))
    if (!candidates.length) {
      // 숨은 문서에서 찾았던 스레드는 상태를 두고 핀만 숨긴다
      setResult(t, prev && prevState && !prevState.visible ? prev : { status: 'missing' }, prevState?.doc)
      return
    }
    const settled = prev && prevState && candidates.includes(prevState) && (prev.status === 'found' || prev.status === 'degraded')
    const needs = candidates.some((d) => {
      if (!dirty.has(d)) return false
      const changed = dirty.get(d)
      return !settled || changed === null || (d === prevState && touched(t, prev.element!, changed!))
    })
    if (prev && prevState && candidates.includes(prevState) && !needs) return
    let best: Resolution = { status: 'missing' }
    let bestDoc: Document | undefined
    for (const d of candidates) {
      const r = resolveIn(t.anchor, sessionOf(d))
      if (RANK[r.status] > RANK[best.status]) {
        best = r
        bestDoc = d.doc
      }
      if (r.status === 'found') break
    }
    setResult(t, best, bestDoc)
  }

  /** IO/RO 관찰 대상을 결과에서 다시 맞춘다. 한 요소에 스레드가 여럿이면 마지막 하나가 빠질 때만 관찰을 끊는다. */
  function syncObserved(): void {
    const want = new Set<Element>()
    for (const r of results.values()) if (r.element) want.add(r.element)
    for (const el of observed) {
      if (want.has(el)) continue
      io?.unobserve(el)
      ro?.unobserve(el)
      observed.delete(el)
    }
    for (const el of want) {
      if (observed.has(el) || !io || !ro) continue
      io.observe(el)
      ro.observe(el)
      observed.add(el)
    }
  }

  function setResult(t: TrackedThread, r: Resolution, doc: Document | undefined): void {
    results.set(t.id, place(t, r, doc))
    if (doc) resultDocs.set(t.id, doc)
    else resultDocs.delete(t.id)
  }

  /** 핀 위치: 숨은 문서, 스크롤 영역 밖(IntersectionObserver), 떨어진 요소면 null. */
  function place(t: TrackedThread, r: Resolution, doc: Document | undefined): Resolution {
    if (!r.element || !top) return { status: r.status }
    const d = doc && docs.get(doc)
    // IO 첫 결과 전에는 그리지 않는다: 스크롤 영역 밖 ERP 내용 위에 핀이 잠깐 보이는 것을 막는다
    const shown = !!d?.visible && r.element.isConnected && intersecting.get(r.element) === true
    return { status: r.status, element: r.element, pin: shown ? pinOf(r.element, t.anchor.offset, top.win) : null }
  }

  // ---- 위치 갱신 ----

  function schedulePositions(): void {
    if (raf || !top) return
    raf = top.win.requestAnimationFrame(() => {
      raf = 0
      safe(updatePositions, undefined)
    })
  }

  /** 다시 찾지 않고 사각형만 읽어 핀을 옮긴다. */
  function updatePositions(): void {
    for (const t of threads) {
      const r = results.get(t.id)
      if (r?.element) results.set(t.id, place(t, r, resultDocs.get(t.id)))
    }
    emitChange()
  }

  function emitChange(): void {
    const snapshot: ReadonlyMap<string, Resolution> = new Map(results)
    for (const cb of changeCbs) cb(snapshot)
  }

  // ---- 대상 고르기 ----

  function pickElement(el: Element, local: Point): PickResult {
    if (!top || ignored(el)) return NONE
    const decided = decideTarget(el)
    if (decided === 'grid') return { ok: false, reason: 'grid', rect: rootRect(el, top.win) }
    const target = { ...decided, doc: el.ownerDocument, offset: offsetIn(decided.element, local) }
    return { ok: true, target, rect: rootRect(decided.element, top.win) }
  }

  function pickAt(p: Point): PickResult {
    if (!top) return NONE
    let el = top.doc.elementFromPoint(p.x, p.y)
    let local = p
    const inner = [...docs.values()].find((d) => d.frame && d.frame === el && d.visible)
    if (inner) {
      const o = viewportOrigin(inner.win, top.win)
      local = { x: p.x - o.x, y: p.y - o.y }
      el = inner.doc.elementFromPoint(local.x, local.y)
    }
    return el ? pickElement(el, local) : NONE
  }

  function addPick(s: DocState): void {
    const offs: (() => void)[] = []
    const opts = { capture: true, passive: false }
    const on = (type: string, fn: (e: Event) => void): void => {
      const h = (e: Event): void => safe(() => fn(e), undefined)
      s.win.addEventListener(type, h, opts)
      offs.push(() => s.win.removeEventListener(type, h, opts))
    }
    const fromEvent = (e: Event): PickResult => {
      const me = e as MouseEvent
      const el = elementOf(e.composedPath()[0] as Node | undefined)
      return el ? pickElement(el, { x: me.clientX, y: me.clientY }) : NONE
    }
    for (const type of PICK_BLOCK_EVENTS) {
      on(type, (e) => {
        if (ignoredEvent(e)) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (type === 'click') picking?.onPick(fromEvent(e))
      })
    }
    on('pointermove', (e) => {
      if (!ignoredEvent(e)) picking?.onHover?.(fromEvent(e))
    })
    on('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Escape' || ignoredEvent(e)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      picking?.onCancel?.()
    })
    s.unpick = () => {
      for (const off of offs.splice(0)) off()
      s.unpick = undefined
    }
  }

  // ---- 공개 인터페이스 ----

  const allDirty = (): Dirty => new Map([...docs.values()].map((d) => [d, null]))

  return {
    attach(win) {
      safe(() => {
        teardown()
        ctx.root = win
        io = new IntersectionObserver((entries) =>
          safe(() => {
            for (const e of entries) intersecting.set(e.target, e.isIntersecting)
            schedulePositions()
          }, undefined),
        )
        ro = new ResizeObserver(() => safe(schedulePositions, undefined))
        top = attachDoc(win)
        syncFrames()
        for (const d of docs.values()) refreshScreen(d)
        emitScreens()
        resolveThreads(allDirty())
        emitChange()
      }, undefined)
    },
    pick: (point) => safe(() => pickAt(point), NONE),
    capture: (target, opts) => safe(() => captureTarget(target, opts ?? {}, ctx), { ok: false, reason: 'indistinct' }),
    track(list) {
      safe(() => {
        // 모르는 v는 추적하지 않는다. SDK가 패널에 "새 버전에서 작성됨"으로 보여준다(R2-8)
        threads = list.filter((t) => t.anchor?.v === 1)
        const ids = new Set(threads.map((t) => t.id))
        for (const id of results.keys()) {
          if (ids.has(id)) continue
          results.delete(id)
          resultDocs.delete(id)
        }
        for (const id of failed) if (!ids.has(id)) failed.delete(id)
        if (top) resolveThreads(allDirty())
        else syncObserved()
        emitChange()
      }, undefined)
    },
    onScreens(cb) {
      screenCbs.add(cb)
      if (screensEvent) safe(() => cb(screensEvent!), undefined)
      return () => void screenCbs.delete(cb)
    },
    onChange(cb) {
      changeCbs.add(cb)
      return () => void changeCbs.delete(cb)
    },
    setPicking(handlers) {
      safe(() => {
        picking = handlers
        for (const d of docs.values()) {
          d.unpick?.()
          if (handlers) addPick(d)
        }
      }, undefined)
    },
    detach() {
      safe(() => {
        teardown()
        results.clear()
        resultDocs.clear()
        screensEvent = undefined
        screensKey = ''
      }, undefined)
    },
  }
}

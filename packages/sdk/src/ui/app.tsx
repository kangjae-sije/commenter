import type { PickResult, Point, Resolution, ScreensEvent } from '@commenter/anchor'
import type { Anchor, ScreenContext } from '@commenter/contracts'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { stringsFor } from '../i18n.ts'
import { createLru } from '../lru.ts'
import type { ThreadItem } from '../store.ts'
import { boxNear, Frp, type Box, type FrpTarget } from './frp.tsx'
import { ListPanel } from './list.tsx'
import { deepActive, EnvContext, memberOf, plainMentions, restoreFocus, type Env } from './util.tsx'

type Mode = 'off' | 'comment' | 'picking'
type FrpState = { target: FrpTarget; box: Box; back: HTMLElement | null; flash?: string }

const CACHE_SIZE = 50
const ctxKey = (c: ScreenContext): string => `${c.screenKey}\u0000${c.recordId ?? ''}`
const inContext = (th: ThreadItem, c: ScreenContext): boolean =>
  th.screenKey === c.screenKey && (!th.recordKey || th.recordKey === c.recordId)

export function App({ env, langKey }: { env: Omit<Env, 't' | 'need'>; langKey: string }) {
  const { store, engine, warn } = env
  const t = stringsFor(langKey)
  const [mode, setMode] = useState<Mode>('off')
  const [listOpen, setListOpen] = useState(false)
  const [frp, setFrp] = useState<FrpState | null>(null)
  const [threads, setThreads] = useState<ThreadItem[]>([])
  const [results, setResults] = useState<ReadonlyMap<string, Resolution>>(new Map())
  const [unread, setUnread] = useState(0)
  const [hover, setHover] = useState<PickResult | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [, setMembersSeen] = useState(0)
  const lookup = useRef({ busy: false, asked: new Set<string>(), queue: new Set<string>() })
  // 스레드 캐시: 최근 50개 (화면 키, recordId)(문서 "변경 처리" 1~2단계)
  const cache = useMemo(() => createLru<ThreadItem[]>(CACHE_SIZE), [])
  const screens = useRef<ScreensEvent | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pickBack = useRef<HTMLElement | null>(null)
  const listBack = useRef<HTMLElement | null>(null)
  const refresh = (): void => setVersion((v) => v + 1)

  /**
   * 구성원 맵은 시작 때 한 번 읽는다. 맵에 없는 작성자·멘션 id(시작 뒤 처음 로그인한 구성원)가 보일 때만 다시 읽는다.
   * 읽는 동안 들어온 id는 끝난 뒤 한 번에, 한 번 물어본 id는 다시 묻지 않는다(탈퇴한 구성원으로 요청이 반복되지 않게).
   */
  function need(ids: string[]): void {
    const l = lookup.current
    for (const id of ids) if (!l.asked.has(id)) l.queue.add(id)
    for (const id of l.queue) if (env.members.has(id)) l.queue.delete(id)
    if (l.busy || !l.queue.size) return
    l.busy = true
    for (const id of l.queue) l.asked.add(id)
    l.queue.clear()
    store
      .members('')
      .then((list) => {
        for (const m of list) env.members.set(m.id, m)
        setMembersSeen((n) => n + 1)
      })
      .catch(warn)
      .finally(() => {
        l.busy = false
        need([])
      })
  }

  /** 보이는 화면 컨텍스트의 스레드를 모아 엔진에 넘긴다. 응답이 왔을 때 화면이 바뀌었으면 버린다. */
  async function load(ev: ScreensEvent, fresh: boolean): Promise<void> {
    screens.current = ev
    const contexts: ScreenContext[] = ev.contexts
      .slice(0, 5)
      .map(({ screenKey, recordId }) => (recordId ? { screenKey, recordId } : { screenKey }))
    const missing = fresh ? contexts : contexts.filter((c) => !cache.get(ctxKey(c)))
    if (missing.length) {
      const list = await store.queryThreads(missing)
      if (screens.current !== ev) return
      for (const c of missing) cache.set(ctxKey(c), list.filter((th) => inContext(th, c)))
    }
    const byId = new Map<string, ThreadItem>()
    for (const c of contexts) for (const th of cache.get(ctxKey(c)) ?? []) byId.set(th.id, th)
    const list = [...byId.values()]
    setThreads(list)
    engine.track(list.map((th) => ({ id: th.id, anchor: th.anchor as Anchor, ...(th.recordKey ? { recordKey: th.recordKey } : {}) })))
  }

  useEffect(() => {
    const offScreens = engine.onScreens((ev) => void load(ev, false).catch(warn))
    const offChange = engine.onChange(setResults)
    const offEvents = store.subscribe(refresh)
    return () => {
      offScreens()
      offChange()
      offEvents()
    }
  }, [])

  // 저장소 이벤트(SSE 자리)·내 쓰기 뒤: 안 읽음 수와 보이는 화면 스레드를 다시 조회
  useEffect(() => {
    store.unreadCount().then(setUnread).catch(warn)
    if (mode === 'off') cache.clear()
    else if (screens.current) load(screens.current, true).catch(warn)
  }, [version])

  // 엔진은 댓글 모드에서만 붙인다(평소 ERP 작업에는 관찰·리스너가 없다)
  const on = mode !== 'off'
  useEffect(() => {
    if (!on) return
    engine.attach(window)
    return () => {
      engine.setPicking(null)
      engine.detach()
      screens.current = null
      setResults(new Map())
    }
  }, [on])

  function flash(message: string): void {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 3000)
  }

  function openFrp(target: FrpTarget, at: Point, back: HTMLElement | null, flashId?: string): void {
    setFrp({ target, box: boxNear(at), back, ...(flashId ? { flash: flashId } : {}) })
  }

  function closeFrp(): void {
    const back = frp?.back ?? null
    setFrp(null)
    restoreFocus(back)
  }

  function startPick(): void {
    pickBack.current = deepActive()
    setFrp(null)
    setMode('picking')
    engine.setPicking({ onHover: setHover, onPick, onCancel: stopPick })
  }

  function stopPick(): void {
    engine.setPicking(null)
    setHover(null)
    setMode('comment')
  }

  /** 클릭한 대상을 캡처한다. 상세 화면의 element만 "이 데이터만" 범위를 고를 수 있다(문서 228줄). */
  function onPick(r: PickResult): void {
    if (!r.ok) return flash(r.reason === 'grid' ? t.pickGrid : t.pickNone)
    const screen = engine.capture(r.target)
    if (!screen.ok) return flash(screen.reason === 'too-large' ? t.tooLarge : screen.reason === 'grid' ? t.pickGrid : t.indistinct)
    const rec = r.target.kind === 'element' ? engine.capture(r.target, { scope: 'record' }) : undefined
    const record = rec?.ok && rec.anchor.scope === 'record' ? rec : undefined
    stopPick()
    openFrp({ kind: 'draft', screen, ...(record ? { record } : {}) }, { x: r.rect.x + r.rect.width, y: r.rect.y }, pickBack.current)
  }

  function openList(): void {
    listBack.current = deepActive()
    setListOpen(true)
  }

  /** 닫으면 포커스를 연 자리로 돌린다(Esc의 keyup 등이 ERP로 가지 않게). */
  function closeList(): void {
    setListOpen(false)
    restoreFocus(listBack.current)
  }

  function toggle(): void {
    if (on) {
      if (mode === 'picking') stopPick()
      setMode('off')
      setFrp(null)
      setListOpen(false)
    } else {
      setMode('comment')
      openList()
    }
  }

  function openFromList(th: ThreadItem, el?: Element): void {
    el?.scrollIntoView({ block: 'center' })
    openFrp({ kind: 'thread', thread: th }, { x: innerWidth - 360 - 32, y: 96 }, deepActive())
  }

  const envValue: Env = { ...env, t, need }
  return (
    <EnvContext.Provider value={envValue}>
      <div
        class={`root ${mode}`}
        onKeyDown={(e) => {
          if (mode === 'picking' && e.key === 'Escape') {
            e.preventDefault()
            stopPick()
            restoreFocus(pickBack.current)
          }
        }}
      >
        {on &&
          threads.map((th) => {
            const pin = results.get(th.id)?.pin
            if (!pin) return null
            const author = memberOf(envValue, th.createdById)
            return (
              <button
                key={th.id}
                type="button"
                class={`pin${th.status === 'resolved' ? ' resolved' : ''}${th.unread ? ' unread' : ''}`}
                style={`left:${pin.x}px;top:${pin.y}px`}
                aria-label={`${t.pinLabel}${author.name}, ${plainMentions(th.preview).slice(0, 40)}`}
                data-testid="commenter-pin"
                data-thread-id={th.id}
                onClick={(e) => openFrp({ kind: 'thread', thread: th }, pin, e.currentTarget as HTMLElement)}
              >
                {author.name.slice(0, 1)}
              </button>
            )
          })}
        {mode === 'picking' && (
          <>
            <div class="banner" role="status" data-testid="commenter-pick-banner">
              {t.pickHint}
            </div>
            {hover?.rect && (
              <div
                class={`outline${hover.ok ? '' : ' blocked'}`}
                data-testid="commenter-pick-outline"
                style={`left:${hover.rect.x}px;top:${hover.rect.y}px;width:${hover.rect.width}px;height:${hover.rect.height}px`}
              />
            )}
          </>
        )}
        {on && listOpen && (
          <ListPanel threads={threads} results={results} version={version} onOpen={openFromList} onClose={closeList} />
        )}
        {frp && (
          <Frp
            key={frp.target.kind === 'thread' ? frp.target.thread.id : 'draft'}
            target={frp.target}
            box={frp.box}
            version={version}
            {...(frp.flash ? { flash: frp.flash } : {})}
            onBox={(box) => setFrp((f) => f && { ...f, box })}
            onClose={closeFrp}
            onCreated={(thread, commentId) => setFrp((f) => f && { ...f, target: { kind: 'thread', thread }, flash: commentId })}
            onRefresh={refresh}
          />
        )}
        {toast && (
          <div class="toast" role="status" data-testid="commenter-toast">
            {toast}
          </div>
        )}
        <div class="dock">
          {on && (
            <>
              <button
                type="button"
                class="btn primary"
                aria-pressed={mode === 'picking'}
                data-testid="commenter-new"
                onClick={mode === 'picking' ? stopPick : startPick}
              >
                {t.newComment}
              </button>
              <button type="button" class="btn" aria-pressed={listOpen} data-testid="commenter-list-open" onClick={listOpen ? closeList : openList}>
                {t.list}
              </button>
            </>
          )}
          <button
            type="button"
            class={`toggle${on ? ' on' : ''}`}
            aria-pressed={on}
            aria-label={unread ? `${t.toggle}, ${t.unreadLabel} ${unread}` : t.toggle}
            data-testid="commenter-toggle"
            onClick={toggle}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 3c5 0 9 3.36 9 7.5S17 18 12 18c-.9 0-1.77-.1-2.6-.3L5 20.5l1.1-3.9C4.2 15.2 3 13 3 10.5 3 6.36 7 3 12 3Z"
              />
            </svg>
            {unread > 0 && (
              <span class="count" data-testid="commenter-unread">
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </button>
        </div>
      </div>
    </EnvContext.Provider>
  )
}

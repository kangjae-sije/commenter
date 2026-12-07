import type { CaptureResult } from '@commenter/anchor'
import type { Comment } from '@commenter/contracts'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import confirmedIcon from '../assets/confirmed.svg'
import handleIcon from '../assets/handle.svg'
import reopenedIcon from '../assets/reopened.svg'
import closeIcon from '../assets/x-circle-filled.svg'
import { uuid, type ThreadItem } from '../store.ts'
import { Composer } from './composer.tsx'
import { Avatar, Badge, Body, contextText, fmtTime, memberOf, trapTab, useEnv } from './util.tsx'

export type Captured = Extract<CaptureResult, { ok: true }>
export type FrpTarget = { kind: 'thread'; thread: ThreadItem } | { kind: 'draft'; screen: Captured; record?: Captured }
export type Box = { x: number; y: number; w: number; h: number }

const MIN = { w: 360, h: 480 }
const MAX = { w: 720, h: 1024 }
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi))
/** 오른쪽 아래 도크(토글·새 댓글·목록) 높이와 여백. 목록 패널처럼 FRP도 그 위에서 열어 등록 버튼이 가려지지 않게 한다. */
const DOCK = 88

/** 기본 420×640, 최소 360×480, 최대 720×1024(Figma FRP). at 옆에 열고 화면 안, 도크 위로 맞춘다. */
export function boxNear(at: { x: number; y: number }): Box {
  const w = 420
  const h = clamp(640, Math.min(MIN.h, innerHeight - 16 - DOCK), innerHeight - 16 - DOCK)
  const x = at.x + 16 + w > innerWidth - 16 ? Math.max(16, at.x - w - 16) : at.x + 16
  return { x, y: clamp(at.y - 40, 16, innerHeight - h - DOCK), w, h }
}

type Props = {
  target: FrpTarget
  box: Box
  version: number
  /** 열릴 때 3초 강조할 내 댓글(새 스레드 첫 댓글). */
  flash?: string
  onBox: (box: Box) => void
  onClose: () => void
  onCreated: (thread: ThreadItem, commentId: string) => void
  /** 읽음 표시 등 화면 밖 상태가 바뀌었다(안 읽음 수·핀 다시 조회). */
  onRefresh: () => void
}

/** FRP: 스레드 하나(또는 새 스레드 작성)를 보여주는 떠 있는 패널. 위 손잡이로 이동, 왼쪽 손잡이로 크기 조절. */
export function Frp({ target, box, version, flash, onBox, onClose, onCreated, onRefresh }: Props) {
  const env = useEnv()
  const { store, me, t } = env
  const root = useRef<HTMLElement>(null)
  const timeline = useRef<HTMLDivElement>(null)
  const op = useRef<string | undefined>(undefined)
  const [comments, setComments] = useState<Comment[]>([])
  const [highlight, setHighlight] = useState<ReadonlySet<string>>(new Set())
  const [scope, setScope] = useState<'screen' | 'record'>('screen')
  const [error, setError] = useState(false)
  const [asked, setAsked] = useState(target.kind === 'thread' && target.thread.askedOutside)
  const thread = target.kind === 'thread' ? target.thread : undefined
  const lastSystem = comments.findLast((c) => c.kind !== 'text')
  const resolved = lastSystem ? lastSystem.kind === 'confirmed' : thread?.status === 'resolved'

  const glow = (ids: string[], ms: number): void => {
    if (!ids.length) return
    setHighlight((s) => new Set([...s, ...ids]))
    setTimeout(() => setHighlight((s) => new Set([...s].filter((id) => !ids.includes(id)))), ms)
  }

  useEffect(() => {
    if (flash) glow([flash], 3000)
  }, [])

  // 댓글 불러오기 → 남이 쓴 새 댓글 10초 강조(Figma new_BG 주석) → 읽음 표시
  useEffect(() => {
    if (!thread) return
    let live = true
    store.listComments(thread.id).then(async ({ comments: list, lastReadAt }) => {
      if (!live) return
      setComments(list)
      const fresh = list.filter((c) => !lastReadAt || c.createdAt > lastReadAt)
      glow(fresh.filter((c) => c.authorId !== me.id && c.kind === 'text').map((c) => c.id), 10_000)
      if (fresh.length || !lastReadAt) {
        await store.markRead(thread.id)
        onRefresh()
      }
    }).catch(env.warn)
    return () => {
      live = false
    }
  }, [thread?.id, version])

  // 열려 있는 동안 다른 vendor가 바꾼 askedOutside(D22): 저장소 이벤트마다 이 스레드의 화면 컨텍스트를 다시 조회한다(단건 조회 API 없음)
  const openedAt = useRef(version)
  useEffect(() => {
    if (!thread || version === openedAt.current) return
    let live = true
    store
      .queryThreads([{ screenKey: thread.screenKey, ...(thread.recordKey ? { recordId: thread.recordKey } : {}) }])
      .then((list) => {
        const th = list.find((x) => x.id === thread.id)
        if (live && th) setAsked(th.askedOutside)
      })
      .catch(env.warn)
    return () => {
      live = false
    }
  }, [version])

  useLayoutEffect(() => {
    const el = timeline.current
    if (el) el.scrollTop = el.scrollHeight
  }, [comments.length])

  async function post(body: string): Promise<void> {
    op.current ??= uuid() // 초안마다 하나, 다시 시도에도 같은 값(중복 방지)
    if (target.kind === 'draft') {
      const cap = scope === 'record' && target.record ? target.record : target.screen
      const res = await store.createThread({
        anchor: cap.anchor,
        context: cap.context,
        ...(cap.recordId ? { recordKey: cap.recordId } : {}),
        body,
        clientOpId: op.current,
      })
      op.current = undefined
      onCreated(res.thread, res.comment.id)
      return
    }
    const c = await store.createComment(target.thread.id, { body, clientOpId: op.current })
    op.current = undefined
    glow([c.id], 3000)
    onRefresh() // 저장소 이벤트를 기다리지 않고 다시 불러온다(응답 유실 뒤 다시 시도는 이벤트 없이 기존 댓글을 돌려준다)
  }

  /** vendor만: 개발사가 SDK 밖(메신저·캡처)으로 다시 물었다는 표시(D22, 시범 판정 지표). */
  function toggleAsked(): void {
    if (!thread) return
    setError(false)
    store.updateThread(thread.id, { askedOutside: !asked }).then(
      (th) => setAsked(th.askedOutside),
      (e) => {
        setError(true)
        env.warn(e)
      },
    )
  }

  function setStatus(status: 'open' | 'resolved'): void {
    if (!thread) return
    setError(false)
    store.updateThread(thread.id, { status }).catch((e) => {
      setError(true)
      env.warn(e)
    })
  }

  /** 손잡이 끌기: 포인터 캡처로 손잡이에 move/up을 모은다(pointerup은 window에서 격리되므로). */
  function drag(e: PointerEvent, apply: (b: Box, dx: number, dy: number) => Box): void {
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let last = { x: e.clientX, y: e.clientY }
    let cur = box
    const move = (ev: PointerEvent): void => {
      cur = apply(cur, ev.clientX - last.x, ev.clientY - last.y)
      last = { x: ev.clientX, y: ev.clientY }
      onBox(cur)
    }
    const up = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('lostpointercapture', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('lostpointercapture', up)
  }
  const moveBy = (b: Box, dx: number, dy: number): Box => ({
    ...b,
    x: clamp(b.x + dx, 0, innerWidth - b.w),
    y: clamp(b.y + dy, 8, innerHeight - 48),
  })
  const resizeBy = (b: Box, dx: number, dy: number): Box => {
    const w = clamp(b.w - dx, MIN.w, Math.min(MAX.w, b.x + b.w)) // 오른쪽 끝을 고정하고 왼쪽 끝을 옮긴다
    const h = clamp(b.h + dy, MIN.h, Math.min(MAX.h, innerHeight - b.y - 8))
    return { x: b.x + b.w - w, y: b.y, w, h }
  }

  const caption = contextText(thread ? thread.context : target.kind === 'draft' ? target.screen.context : undefined)
  const style = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`
  return (
    <section
      ref={root}
      class="frp"
      // 패널 안 빈 곳을 눌러도 포커스가 패널에 남아 Esc·Tab이 ERP로 가지 않는다
      tabIndex={-1}
      role="dialog"
      aria-label={t.title}
      data-testid="commenter-frp"
      data-thread-id={thread?.id}
      style={style}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        } else trapTab(e, root.current)
      }}
    >
      <button type="button" class="handle top" aria-label="Move" data-testid="commenter-frp-drag" onPointerDown={(e) => drag(e, moveBy)}>
        <img src={handleIcon} width={16} height={16} alt="" />
      </button>
      <button type="button" class="handle left" aria-label="Resize" data-testid="commenter-frp-resize" onPointerDown={(e) => drag(e, resizeBy)}>
        <img src={handleIcon} width={16} height={16} alt="" />
      </button>
      <div class="frp-main">
        <header class="frp-head">
          <div class="frp-title-row">
            <h2 class="frp-title">{t.title}</h2>
            {asked && (
              <span class="tag outside" data-testid="commenter-asked-outside">
                {t.askedOutside}
              </span>
            )}
          </div>
          <div class="frp-actions">
            {thread && me.role === 'vendor' && (
              <button type="button" class="chip" aria-pressed={asked} data-testid="commenter-frp-asked-outside" onClick={toggleAsked}>
                {t.askedOutside}
              </button>
            )}
            {thread &&
              (resolved ? (
                <button type="button" class="btn" data-testid="commenter-frp-reopen" onClick={() => setStatus('open')}>
                  {t.reopen}
                </button>
              ) : (
                <button type="button" class="btn" data-testid="commenter-frp-confirm" onClick={() => setStatus('resolved')}>
                  <img src={confirmedIcon} width={16} height={16} alt="" />
                  {t.confirm}
                </button>
              ))}
            <button type="button" class="icon-btn" aria-label={t.close} data-testid="commenter-frp-close" onClick={onClose}>
              <img src={closeIcon} width={24} height={24} alt="" />
            </button>
          </div>
        </header>
        {caption && <p class="frp-context">{caption}</p>}
        {error && (
          <p class="error" role="alert">
            {t.saveFailed}
          </p>
        )}
        {thread && comments.length ? (
          <div class="timeline" ref={timeline}>
            {comments.map((c) => (
              <Item key={c.id} c={c} highlight={highlight.has(c.id)} locked={resolved} />
            ))}
          </div>
        ) : (
          <div class="empty">{t.noContent}</div>
        )}
      </div>
      {target.kind === 'draft' && target.record && (
        <div class="scope" role="group">
          {(['record', 'screen'] as const).map((s) => (
            <button
              key={s}
              type="button"
              class="chip"
              aria-pressed={scope === s}
              data-testid={`commenter-scope-${s}`}
              onClick={() => setScope(s)}
            >
              {s === 'record' ? t.scopeRecord : t.scopeScreen}
            </button>
          ))}
        </div>
      )}
      {resolved ? (
        <div class="locked" data-testid="commenter-locked">
          {t.locked}
        </div>
      ) : (
        <Composer key={thread?.id ?? 'draft'} autoFocus onSubmit={post} />
      )}
    </section>
  )
}

/** 댓글 항목(Figma `comment contents`) 또는 확정·재개 시스템 항목. */
function Item({ c, highlight, locked }: { c: Comment; highlight: boolean; locked: boolean }) {
  const env = useEnv()
  const { store, me, t } = env
  const [menu, setMenu] = useState<'closed' | 'open' | 'ask'>('closed')
  const [editing, setEditing] = useState(false)
  const [failed, setFailed] = useState(false)
  const author = memberOf(env, c.authorId)
  const firstItem = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (menu === 'closed') return
    firstItem.current?.focus()
    // 맨 아래 댓글에서 연 메뉴·삭제 확인이 타임라인 밖에 있으면 보이게 스크롤
    firstItem.current?.closest('.menu, .ask')?.scrollIntoView({ block: 'nearest' })
  }, [menu])

  if (c.kind !== 'text') {
    const confirmed = c.kind === 'confirmed'
    return (
      <article class={`item system ${c.kind}`} data-testid="commenter-comment" data-comment-id={c.id} data-kind={c.kind}>
        <div class="sys-text">
          <div class="sys-title">
            <img src={confirmed ? confirmedIcon : reopenedIcon} width={16} height={16} alt="" />
            <strong>{confirmed ? t.confirmed : t.reopened}</strong>
            <span class="sys-by">{author.name}</span>
          </div>
          <div class="sys-sub">{confirmed ? t.confirmedSub : t.reopenedSub}</div>
        </div>
        <time>{fmtTime(c.createdAt)}</time>
      </article>
    )
  }

  const mine = c.authorId === me.id && !c.deletedAt && !locked
  const remove = (): void => {
    setFailed(false)
    store.deleteComment(c.id).catch((e) => {
      setFailed(true)
      env.warn(e)
    })
    setMenu('closed')
  }
  return (
    <article
      class={`item${highlight ? ' new' : ''}`}
      data-testid="commenter-comment"
      data-comment-id={c.id}
      data-kind="text"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menu !== 'closed') {
          e.stopPropagation()
          setMenu('closed')
        }
      }}
    >
      <div class="item-head">
        <div class="person">
          <Avatar member={author} />
          <span class="name">{author.name}</span>
          <Badge member={author} />
        </div>
        <div class="meta">
          <time>{fmtTime(c.createdAt)}</time>
          {mine && !editing && (
            <button
              type="button"
              class="icon-btn more"
              aria-label={t.more}
              aria-haspopup="menu"
              aria-expanded={menu !== 'closed'}
              data-testid="commenter-comment-menu"
              onClick={() => setMenu(menu === 'closed' ? 'open' : 'closed')}
            >
              ⋯
            </button>
          )}
        </div>
        {menu === 'open' && (
          <div class="menu" role="menu">
            <button
              ref={firstItem}
              type="button"
              role="menuitem"
              data-testid="commenter-comment-edit"
              onClick={() => {
                setEditing(true)
                setMenu('closed')
              }}
            >
              {t.edit}
            </button>
            <button type="button" role="menuitem" class="danger" data-testid="commenter-comment-delete" onClick={() => setMenu('ask')}>
              {t.delete}
            </button>
          </div>
        )}
      </div>
      <div class="item-body">
        {c.deletedAt ? (
          <p class="deleted">{t.deleted}</p>
        ) : editing ? (
          <Composer
            edit
            autoFocus
            initial={c.body}
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              await store.updateComment(c.id, { body })
              setEditing(false)
            }}
          />
        ) : (
          <p>
            <Body text={c.body} mentions={c.mentions} />
            {c.editedAt && <span class="edited"> {t.edited}</span>}
          </p>
        )}
        {failed && (
          <p class="error" role="alert">
            {t.saveFailed}
          </p>
        )}
      </div>
      {/* 떠 있는 창은 맨 아래 댓글에서 타임라인 스크롤 영역에 잘려서, 카드 안 줄로 둔다 */}
      {menu === 'ask' && (
        <div class="ask" role="group" aria-label={t.deleteAsk}>
          <p>{t.deleteAsk}</p>
          <button ref={firstItem} type="button" class="btn" onClick={() => setMenu('closed')}>
            {t.cancel}
          </button>
          <button type="button" class="btn danger" data-testid="commenter-comment-delete-confirm" onClick={remove}>
            {t.delete}
          </button>
        </div>
      )}
    </article>
  )
}

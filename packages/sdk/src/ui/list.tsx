import type { Resolution, ResolveStatus } from '@commenter/anchor'
import { useEffect, useRef, useState } from 'preact/hooks'
import closeIcon from '../assets/x-circle-filled.svg'
import type { ListFilter, ThreadItem } from '../store.ts'
import { Avatar, Badge, contextText, memberOf, plainMentions, trapTab, useEnv } from './util.tsx'

type Group = ResolveStatus | 'new-version'
const ORDER: Group[] = ['found', 'degraded', 'ambiguous', 'pending', 'missing', 'other-lang', 'new-version']

/** 모르는 앵커 v(새 메이저에서 작성)는 엔진이 추적하지 않는다: 핀 없이 "새 버전에서 작성됨"(R2-8). */
export const groupOf = (th: ThreadItem, results: ReadonlyMap<string, Resolution>): Group =>
  (th.anchor as { v?: unknown } | null)?.v !== 1 ? 'new-version' : (results.get(th.id)?.status ?? 'missing')

type Props = {
  threads: ThreadItem[]
  results: ReadonlyMap<string, Resolution>
  version: number
  onOpen: (thread: ThreadItem, element?: Element) => void
  onClose: () => void
}

/** 오른쪽 360px 목록 패널: "이 화면"(상태별) / "전체"(화면 제목별, 열림·해결·내 것). */
export function ListPanel({ threads, results, version, onOpen, onClose }: Props) {
  const { t } = useEnv()
  const root = useRef<HTMLElement>(null)
  const [tab, setTab] = useState<'screen' | 'all'>('screen')
  return (
    <section
      ref={root}
      class="list"
      // 패널 안 빈 곳을 눌러도 포커스가 패널에 남아 Esc·Tab이 ERP로 가지 않는다
      tabIndex={-1}
      role="dialog"
      aria-label={t.list}
      data-testid="commenter-list"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        } else trapTab(e, root.current)
      }}
    >
      <header class="list-head">
        <div class="tabs" role="tablist">
          {(['screen', 'all'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`commenter-tab-${k}`} onClick={() => setTab(k)}>
              {k === 'screen' ? t.tabScreen : t.tabAll}
            </button>
          ))}
        </div>
        <button type="button" class="icon-btn" aria-label={t.close} data-testid="commenter-list-close" onClick={onClose}>
          <img src={closeIcon} width={24} height={24} alt="" />
        </button>
      </header>
      <div class="list-body" role="tabpanel">
        {tab === 'screen' ? (
          <ScreenTab threads={threads} results={results} onOpen={onOpen} />
        ) : (
          <AllTab version={version} onOpen={onOpen} />
        )}
      </div>
    </section>
  )
}

function ScreenTab({ threads, results, onOpen }: Pick<Props, 'threads' | 'results' | 'onOpen'>) {
  const { t } = useEnv()
  if (!threads.length) return <p class="empty">{t.empty}</p>
  const groups = new Map<Group, ThreadItem[]>()
  for (const th of threads) {
    const g = groupOf(th, results)
    groups.set(g, [...(groups.get(g) ?? []), th])
  }
  return (
    <>
      {ORDER.filter((g) => groups.has(g)).map((g) => (
        <div key={g} class="group" data-testid={`commenter-group-${g}`}>
          <h3>
            {g === 'new-version' ? t.newVersion : t.status[g]} <span>{groups.get(g)!.length}</span>
          </h3>
          {groups.get(g)!.map((th) => {
            const el = g === 'found' || g === 'degraded' ? results.get(th.id)?.element : undefined
            return <Row key={th.id} th={th} status={g} onClick={() => onOpen(th, el)} />
          })}
        </div>
      ))}
    </>
  )
}

function AllTab({ version, onOpen }: { version: number; onOpen: Props['onOpen'] }) {
  const { store, t, warn } = useEnv()
  const [filter, setFilter] = useState<ListFilter>({})
  const [items, setItems] = useState<ThreadItem[]>([])
  const [next, setNext] = useState<string>()

  const load = (cursor?: string): void => {
    store
      .listThreads({ ...filter, ...(cursor ? { cursor } : {}) })
      .then((r) => {
        setItems((prev) => (cursor ? [...prev, ...r.items] : r.items))
        setNext(r.next)
      })
      .catch(warn)
  }
  useEffect(() => load(), [filter.status, filter.mine, version])

  const groups = new Map<string, ThreadItem[]>()
  for (const th of items) {
    const k = th.screenTitle || th.screenKey
    groups.set(k, [...(groups.get(k) ?? []), th])
  }
  const status = (s: 'open' | 'resolved'): void => setFilter({ ...filter, status: filter.status === s ? undefined : s })
  return (
    <>
      <div class="filters" role="group">
        <button type="button" class="chip" aria-pressed={filter.status === 'open'} data-testid="commenter-filter-open" onClick={() => status('open')}>
          {t.filterOpen}
        </button>
        <button type="button" class="chip" aria-pressed={filter.status === 'resolved'} data-testid="commenter-filter-resolved" onClick={() => status('resolved')}>
          {t.filterResolved}
        </button>
        <button type="button" class="chip" aria-pressed={!!filter.mine} data-testid="commenter-filter-mine" onClick={() => setFilter({ ...filter, mine: !filter.mine })}>
          {t.filterMine}
        </button>
      </div>
      {!items.length && <p class="empty">{t.empty}</p>}
      {[...groups].map(([title, list]) => (
        <div key={title} class="group">
          <h3>
            {title} <span>{list.length}</span>
          </h3>
          <p class="path">{list[0]!.screenKey}</p>
          {list.map((th) => (
            <Row key={th.id} th={th} onClick={() => onOpen(th)} />
          ))}
        </div>
      ))}
      {next && (
        <button type="button" class="btn more-btn" data-testid="commenter-more" onClick={() => load(next)}>
          {t.loadMore}
        </button>
      )}
    </>
  )
}

function Row({ th, status, onClick }: { th: ThreadItem; status?: Group; onClick: () => void }) {
  const env = useEnv()
  const { t } = env
  const author = memberOf(env, th.createdById)
  return (
    <button type="button" class="thread" data-testid="commenter-list-item" data-thread-id={th.id} data-status={status} onClick={onClick}>
      <Avatar member={author} />
      <span class="thread-main">
        <span class="thread-top">
          <span class="name">{author.name}</span>
          <Badge member={author} />
          {th.status === 'resolved' && <span class="tag">{t.confirmed}</span>}
          {th.askedOutside && (
            <span class="tag outside" data-testid="commenter-list-asked-outside">
              {t.askedOutside}
            </span>
          )}
          {th.unread && <span class="dot" aria-label={t.unreadLabel} />}
        </span>
        <span class="preview">{plainMentions(th.preview)}</span>
        <span class="ctx">{contextText(th.context)}</span>
      </span>
      <span class="count" aria-label={`${t.commentsCount} ${th.commentCount}`}>
        {th.commentCount}
      </span>
    </button>
  )
}

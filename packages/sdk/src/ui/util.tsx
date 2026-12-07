import type { AnchorEngine } from '@commenter/anchor'
import type { AnchorContext } from '@commenter/contracts'
import { createContext } from 'preact'
import { useContext } from 'preact/hooks'
import type { Guard } from '../guard.ts'
import type { Strings } from '../i18n.ts'
import { MENTION, type Member, type Store } from '../store.ts'

export type Env = {
  store: Store
  engine: AnchorEngine
  me: Member
  members: Map<string, Member>
  guard: Guard
  t: Strings
  /** 저장소 실패(StoreError)는 경고만, 그 밖의 예외는 오류 격리로 센다. */
  warn: (error: unknown) => void
  /** 맵에 없는 구성원 id를 봤다: 구성원 목록을 다시 읽는다(App, 읽는 중이면 합친다). */
  need: (ids: string[]) => void
}

export const EnvContext = createContext<Env>(null as unknown as Env)
export const useEnv = (): Env => useContext(EnvContext)

export function memberOf(env: Env, id: string): Member {
  const m = env.members.get(id)
  if (m) return m
  env.need([id]) // 시작 뒤 처음 로그인한 구성원
  return { id, name: id, orgName: '?', role: 'client' }
}

/** `YY.MM.DD HH:mm:ss`(Figma 댓글 항목). */
export function fmtTime(iso: string): string {
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getFullYear() % 100)}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 아바타 이미지가 없으므로 userId로 정한 그라디언트 원(문서 SDK UI 디자인). */
export function Avatar({ member, size = 20 }: { member: Member; size?: number }) {
  let h = 0
  for (const ch of member.id) h = (h * 31 + ch.charCodeAt(0)) % 360
  const style = `width:${size}px;height:${size}px;background:linear-gradient(135deg,hsl(${h} 85% 62%),hsl(${(h + 60) % 360} 80% 52%))`
  return (
    <span class="avatar" style={style} aria-hidden="true">
      {member.name.slice(0, 1)}
    </span>
  )
}

/** 회사 배지: 글자는 orgName, 색은 역할(client 회색, vendor 파랑 그라디언트). */
export const Badge = ({ member }: { member: Member }) => <span class={`badge ${member.role}`}>{member.orgName}</span>

/**
 * 평문 본문(HTML 없음). 서버가 인정한 멘션(comment.mentions)만 구성원 이름으로 강조한다(L4).
 * 그 밖의 토큰은 쓴 사람이 붙인 이름을 믿지 않고 `@이름` 평문으로 둔다.
 */
export function Body({ text, mentions }: { text: string; mentions: string[] }) {
  const env = useEnv()
  const out: (string | preact.JSX.Element)[] = []
  let last = 0
  for (const m of text.matchAll(MENTION)) {
    const id = m[2]!
    if (mentions.includes(id) && !env.members.has(id)) env.need([id])
    const name = mentions.includes(id) ? env.members.get(id)?.name : undefined
    out.push(text.slice(last, m.index), name ? <span class="mention">@{name}</span> : `@${m[1]}`)
    last = m.index + m[0].length
  }
  out.push(text.slice(last))
  return <>{out}</>
}

/** 토큰을 화면용 `@이름`으로(편집·미리보기). */
export const plainMentions = (text: string): string => text.replace(MENTION, '@$1')

/** 맥락 텍스트: 화면 제목 › 열 › 대상 텍스트 / 행 요약. */
export function contextText(c: AnchorContext | undefined): string {
  if (!c) return ''
  return [c.screenTitle, c.columnHeader, c.targetText ?? c.rowSummary?.join(' · ')].filter(Boolean).join(' › ')
}

const FOCUSABLE = 'button:not([disabled]),textarea:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'

/** 포커스 가두기: Tab·Shift+Tab을 패널 안에서만 돌린다(복제 이벤트의 preventDefault가 원래 이벤트에 전해진다). */
export function trapTab(e: KeyboardEvent, root: HTMLElement | null): void {
  if (e.key !== 'Tab' || !root) return
  const list = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0)
  e.preventDefault()
  if (!list.length) return
  const active = (root.getRootNode() as ShadowRoot).activeElement
  const i = list.indexOf(active as HTMLElement)
  const next = i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + list.length) % list.length
  list[next]!.focus()
}

/** 지금 포커스된 요소(Shadow root·같은 origin iframe 안까지). 패널을 닫을 때 돌려준다. */
export function deepActive(): HTMLElement | null {
  let el: Element | null = document.activeElement
  for (;;) {
    if (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    else if (el instanceof HTMLIFrameElement) {
      try {
        const inner = el.contentDocument?.activeElement
        if (!inner || inner === el.contentDocument?.body) break
        el = inner
      } catch {
        break
      }
    } else break
  }
  return el instanceof HTMLElement && el !== document.body ? el : null
}

export const restoreFocus = (el: HTMLElement | null): void => {
  if (el?.isConnected) el.focus()
}

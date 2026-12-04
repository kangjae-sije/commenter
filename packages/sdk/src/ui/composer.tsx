import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { MENTION, type Member } from '../store.ts'
import { Avatar, Badge, useEnv } from './util.tsx'

type Props = {
  /** 편집이면 기존 본문(토큰 포함). */
  initial?: string
  edit?: boolean
  autoFocus?: boolean
  /** 실패하면 던진다. 본문은 남기고 "다시 시도"를 보여준다(A3). */
  onSubmit: (body: string) => Promise<void>
  onCancel?: () => void
}

type Suggest = { start: number; items: Member[]; index: number }

const TRIGGER = /(^|\s)@([^\s@]{0,20})$/

/** 입력창(+ Post)과 @멘션 자동완성. 화면에는 `@이름`, 보낼 때 고른 이름만 `@[이름](id)` 토큰으로 바꾼다. */
export function Composer({ initial = '', edit, autoFocus, onSubmit, onCancel }: Props) {
  const { store, t } = useEnv()
  const picked = useRef(new Map<string, string>(Array.from(initial.matchAll(MENTION), (m) => [m[1]!, m[2]!])))
  const [text, setText] = useState(initial.replace(MENTION, '@$1'))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [suggest, setSuggest] = useState<Suggest | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const query = useRef(0)

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto' // 여러 줄이면 늘어나다가 CSS max-height에서 스크롤
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  useLayoutEffect(() => {
    if (autoFocus) ta.current?.focus()
  }, [])

  const encode = (s: string): string => {
    const names = [...picked.current.keys()].sort((a, b) => b.length - a.length)
    for (const name of names) s = s.split(`@${name}`).join(`@[${name}](${picked.current.get(name)})`)
    return s
  }

  async function submit(): Promise<void> {
    if (!text.trim() || busy) return
    setBusy(true)
    setFailed(false)
    try {
      await onSubmit(encode(text))
      if (!edit) {
        setText('')
        picked.current.clear()
      }
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  function detect(el: HTMLTextAreaElement): void {
    const caret = el.selectionStart
    const m = TRIGGER.exec(el.value.slice(0, caret))
    if (!m) return setSuggest(null)
    const q = m[2]!
    const id = ++query.current
    store.members(q).then(
      (items) => id === query.current && setSuggest({ start: caret - q.length - 1, items, index: 0 }),
      () => setSuggest(null),
    )
  }

  function choose(member: Member): void {
    const el = ta.current
    if (!el || !suggest) return
    const caret = el.selectionStart
    const insert = `@${member.name} `
    const next = text.slice(0, suggest.start) + insert + text.slice(caret)
    picked.current.set(member.name, member.id)
    const pos = suggest.start + insert.length
    // 값과 캐럿을 바로 바꾼다. 다음 프레임으로 미루면 그 사이 친 글자가 멘션 뒤가 아닌 끝에 붙는다
    el.value = next
    el.setSelectionRange(pos, pos)
    el.focus()
    setText(next)
    setSuggest(null)
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (suggest?.items.length) {
      const n = suggest.items.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSuggest({ ...suggest, index: (suggest.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n })
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        choose(suggest.items[suggest.index]!)
        return
      }
    }
    if (e.key === 'Escape' && (suggest || edit)) {
      e.stopPropagation() // 자동완성·편집만 닫고 패널은 그대로
      if (suggest) setSuggest(null)
      else onCancel?.()
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void submit()
    }
  }

  const empty = !text.trim()
  const listId = edit ? 'cm-mentions-edit' : 'cm-mentions'
  return (
    <div class="composer">
      {failed && (
        <div class="error" role="alert" data-testid="commenter-error">
          <span>{edit ? t.saveFailed : t.postFailed}</span>
          <button type="button" class="link" data-testid="commenter-retry" onClick={() => void submit()} disabled={busy}>
            {t.retry}
          </button>
        </div>
      )}
      {suggest && (
        <ul class="mentions" role="listbox" id={listId} data-testid="commenter-mentions">
          {suggest.items.length ? (
            suggest.items.map((m, i) => (
              <li
                key={m.id}
                role="option"
                aria-selected={i === suggest.index}
                class={i === suggest.index ? 'active' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(m)}
              >
                <Avatar member={m} />
                <span class="name">{m.name}</span>
                <Badge member={m} />
              </li>
            ))
          ) : (
            <li class="none">{t.noMembers}</li>
          )}
        </ul>
      )}
      <div class={`input${edit ? ' edit' : ''}`}>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={t.placeholder}
          aria-label={t.placeholder}
          aria-autocomplete="list"
          aria-controls={suggest ? listId : undefined}
          data-testid={edit ? 'commenter-edit-input' : 'commenter-input'}
          onInput={(e) => {
            const el = e.currentTarget
            setText(el.value)
            detect(el)
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setSuggest(null)}
        />
        {edit ? (
          <div class="edit-actions">
            <button type="button" class="btn" onClick={onCancel}>
              {t.cancel}
            </button>
            <button type="button" class="btn primary" disabled={empty || busy} data-testid="commenter-edit-save" onClick={() => void submit()}>
              {t.save}
            </button>
          </div>
        ) : (
          <button type="button" class="btn primary" disabled={empty || busy} data-testid="commenter-post" onClick={() => void submit()}>
            {t.post}
          </button>
        )}
      </div>
    </div>
  )
}

import type { Anchor } from '@commenter/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStore } from '../src/memory-store.ts'
import { start } from '../src/sdk.tsx'
import type { Store, ThreadItem } from '../src/store.ts'

const opts = { project: 'f', tokenKey: 'accessToken' }
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  localStorage.clear()
})

function boot(store: Store = createMemoryStore({ project: 'f' })) {
  localStorage.setItem('i18nextLng', 'ko')
  cleanups.push(start(opts, store))
  const shadow = (): ShadowRoot => document.querySelector('[data-commenter-host]')!.shadowRoot!
  const $ = <T extends Element = HTMLElement>(id: string): T | null => shadow().querySelector<T>(`[data-testid="${id}"]`)
  return { shadow, $ }
}

async function until<T>(fn: () => T | null | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const click = (el: Element, x = 0, y = 0): boolean =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y }))

describe('SDK 통합(메모리 저장소)', () => {
  it('모르는 앵커 v는 핀 없이 "새 버전에서 작성됨"으로 보인다(R2-8)', async () => {
    const mem = createMemoryStore({ project: 'f' })
    const future: ThreadItem = {
      id: 't-v2',
      screenKey: '/',
      scope: 'screen',
      anchor: { v: 2, somethingNew: true },
      context: { screenTitle: 'Orders', targetText: 'Save' },
      status: 'open',
      askedOutside: false,
      createdById: 'm3',
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      commentCount: 1,
      unread: false,
      preview: 'from the future',
    }
    const { $ } = boot({ ...mem, queryThreads: async (c) => [{ ...future, screenKey: c[0]!.screenKey }] })
    click(await until(() => $('commenter-toggle')))
    const group = await until(() => $('commenter-group-new-version'))
    expect(group.textContent).toContain('새 버전에서 작성됨')
    expect(group.textContent).toContain('from the future')
    expect($('commenter-pin')).toBeNull()
  })

  it('새 댓글: 고르기 → 작성 → 등록하면 핀이 꽂히고, ERP document 리스너는 SDK 클릭을 보지 못한다', async () => {
    const erp = document.createElement('div')
    erp.innerHTML = '<h1>Orders</h1><button id="save" style="margin:200px">Save order</button>'
    document.body.append(erp)
    cleanups.push(() => erp.remove())
    let erpClicks = 0
    const onDoc = (): void => void erpClicks++
    document.addEventListener('click', onDoc, true)
    cleanups.push(() => document.removeEventListener('click', onDoc, true))

    const { $ } = boot()
    click(await until(() => $('commenter-toggle')))
    click(await until(() => $('commenter-new')))
    await until(() => $('commenter-pick-banner'))
    const save = erp.querySelector('#save')!
    const r = save.getBoundingClientRect()
    click(save, r.x + 5, r.y + 5) // 대상 고르기: 엔진이 window capture로 받고 ERP에는 막는다
    expect(erpClicks).toBe(0)

    const input = await until(() => $<HTMLTextAreaElement>('commenter-input'))
    expect($<HTMLButtonElement>('commenter-post')!.disabled).toBe(true) // 비었으면 Post 비활성
    input.value = '저장 버튼 문구 확인 부탁드립니다'
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
    await until(() => !$<HTMLButtonElement>('commenter-post')!.disabled)
    click($('commenter-post')!)

    const pin = await until(() => $('commenter-pin'))
    expect(pin.getAttribute('aria-label')).toContain('저장 버튼 문구')
    expect(erpClicks).toBe(0)
    const items = await until(() => $('commenter-comment'))
    expect(items.textContent).toContain('저장 버튼 문구')
  })

  it('등록 실패 시 본문을 남기고 "다시 시도"로 한 번만 등록된다', async () => {
    const mem = createMemoryStore({ project: 'f' })
    let fail = true
    const store: Store = {
      ...mem,
      createThread: async (req) => {
        const res = await mem.createThread(req)
        if (fail) throw Object.assign(new Error('lost'), { status: 0 }) // 저장은 됐는데 응답 유실
        return res
      },
    }
    const erp = document.createElement('div')
    erp.innerHTML = '<button id="b" style="margin:100px">Approve</button>'
    document.body.append(erp)
    cleanups.push(() => erp.remove())
    const { $ } = boot(store)
    click(await until(() => $('commenter-toggle')))
    click(await until(() => $('commenter-new')))
    await until(() => $('commenter-pick-banner'))
    const b = erp.querySelector('#b')!
    const r = b.getBoundingClientRect()
    click(b, r.x + 3, r.y + 3)
    const input = await until(() => $<HTMLTextAreaElement>('commenter-input'))
    input.value = 'keep me'
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
    await until(() => !$<HTMLButtonElement>('commenter-post')!.disabled)
    click($('commenter-post')!)
    const retry = await until(() => $('commenter-retry'))
    expect($<HTMLTextAreaElement>('commenter-input')!.value).toBe('keep me')
    fail = false
    click(retry)
    await until(() => $('commenter-pin'))
    await mem.exchange()
    expect((await mem.listThreads({})).items).toHaveLength(1)
  })

  it('@멘션: 방향키·Enter로 고르면 @이름이 들어가고 토큰으로 저장된다, Tab은 패널 안에서만 돈다', async () => {
    const erp = document.createElement('div')
    erp.innerHTML = '<button id="m" style="margin:100px">Ship</button>'
    document.body.append(erp)
    cleanups.push(() => erp.remove())
    const mem = createMemoryStore({ project: 'f' })
    const { $, shadow } = boot(mem)
    click(await until(() => $('commenter-toggle')))
    click(await until(() => $('commenter-new')))
    await until(() => $('commenter-pick-banner'))
    const m = erp.querySelector('#m')!
    const r = m.getBoundingClientRect()
    click(m, r.x + 3, r.y + 3)
    const input = await until(() => $<HTMLTextAreaElement>('commenter-input'))
    input.focus()
    input.value = '확인 @이'
    input.setSelectionRange(input.value.length, input.value.length)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
    await until(() => $('commenter-mentions'))
    const key = (k: string, shift = false) => {
      const e = new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true, composed: true })
      shadow().activeElement!.dispatchEvent(e)
      return e
    }
    expect(key('Enter').defaultPrevented).toBe(true)
    await until(() => input.value === '확인 @이도윤 ')
    expect($('commenter-mentions')).toBeNull()
    click($('commenter-post')!)
    await until(() => $('commenter-pin'))
    await mem.exchange()
    const [thread] = (await mem.listThreads({})).items
    const { comments } = await mem.listComments(thread!.id)
    expect(comments[0]).toMatchObject({ body: '확인 @[이도윤](m3) ', mentions: ['m3'] })
    // 포커스 가두기: 패널의 마지막 요소에서 Tab → 첫 요소, 원래 Tab은 취소
    const frp = $('commenter-frp')!
    const focusables = [...frp.querySelectorAll<HTMLElement>('button:not([disabled]),textarea')]
    focusables.at(-1)!.focus()
    expect(key('Tab').defaultPrevented).toBe(true)
    expect(shadow().activeElement).toBe(focusables[0])
    key('Tab', true)
    expect(shadow().activeElement).toBe(focusables.at(-1))
  })

  it('목록에서 연 스레드: 내 댓글 수정·삭제(삭제된 댓글), Esc로 닫으면 포커스가 돌아온다', async () => {
    const mem = createMemoryStore({ project: 'f' })
    await mem.exchange()
    const anchor: Anchor = { v: 1, screen: { key: '/' }, scope: 'screen', target: { kind: 'element', el: { tag: 'button', attrs: {}, path: [], sibling: 0, text: 'Gone' } }, offset: { x: 0.5, y: 0.5 } }
    await mem.createThread({ anchor, context: { targetText: 'Gone' }, body: 'first draft', clientOpId: crypto.randomUUID() })
    const { $, shadow } = boot(mem)
    click(await until(() => $('commenter-toggle')))
    const row = await until(() => $<HTMLElement>('commenter-list-item'))
    expect(row.dataset.status).toBe('missing') // 대상이 없으면 못 찾음 + 맥락 텍스트
    expect(row.textContent).toContain('Gone')
    row.focus()
    click(row)
    await until(() => $('commenter-comment'))
    click($('commenter-comment-menu')!)
    click(await until(() => $('commenter-comment-edit')))
    const edit = await until(() => $<HTMLTextAreaElement>('commenter-edit-input'))
    edit.value = 'second draft'
    edit.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
    await new Promise((r) => setTimeout(r, 50)) // Preact가 새 본문으로 다시 그린 뒤 누른다
    click($('commenter-edit-save')!)
    await until(() => $('commenter-comment')!.textContent!.includes('second draft'))
    expect($('commenter-comment')!.textContent).toContain('(수정됨)')
    click($('commenter-comment-menu')!)
    click(await until(() => $('commenter-comment-delete')))
    click(await until(() => $('commenter-comment-delete-confirm')))
    await until(() => $('commenter-comment')!.textContent!.includes('삭제된 댓글'))
    $('commenter-frp')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true }))
    await until(() => !$('commenter-frp'))
    expect(shadow().activeElement).toBe($('commenter-list-item'))
  })

  it('대상 고르기는 Esc로 취소된다', async () => {
    const { $, shadow } = boot()
    click(await until(() => $('commenter-toggle')))
    const btn = await until(() => $('commenter-new'))
    click(btn)
    await until(() => $('commenter-pick-banner'))
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true }))
    await until(() => !$('commenter-pick-banner'))
    expect(shadow().querySelector('.root')!.className).toContain('comment')
  })
})


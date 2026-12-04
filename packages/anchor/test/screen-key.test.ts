import { describe, expect, it } from 'vitest'
import { langOf, normalizeScreen, screenOf, screenPath } from '../src/screen-key.ts'
import { capture } from '../src/capture.ts'
import { cap, frame, opts } from './helpers.ts'

const KEEP = ['tab', 'view', 'category', 'tabStatus']
const loc = (url: string) => new URL(url, 'http://erp.test')

describe('화면 키 정규화', () => {
  it('UUID·숫자·16자 이상 hex 세그먼트는 :id, 모든 :id 값을 이어 recordId', () => {
    expect(normalizeScreen('/orders/17/lines/3', KEEP)).toEqual({ screenKey: '/orders/:id/lines/:id', recordId: '17/3' })
    expect(normalizeScreen('/items/3fa85f64-5717-4562-b3fc-2c963f66afa6', KEEP)).toEqual({
      screenKey: '/items/:id',
      recordId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    })
    expect(normalizeScreen('/docs/0123456789abcdef01/v2', KEEP)).toEqual({ screenKey: '/docs/:id/v2', recordId: '0123456789abcdef01' })
    expect(normalizeScreen('/order/sales-orders/', KEEP)).toEqual({ screenKey: '/order/sales-orders' })
  })

  it('쿼리는 keepQuery 키만 이름순으로 남긴다', () => {
    expect(normalizeScreen('/order/sales-orders?page=3&view=grid&tab=open&q=x', KEEP).screenKey).toBe('/order/sales-orders?tab=open&view=grid')
    expect(normalizeScreen('/a?b=1&a=2', ['a', 'b']).screenKey).toBe('/a?a=2&b=1')
  })

  it('hash 라우터(/#/…)면 hash 경로를 쓴다', () => {
    expect(screenPath(loc('/#/orders/5?tab=open'), false)).toBe('/orders/5?tab=open')
    expect(screenPath(loc('/app#/orders'), false)).toBe('/app')
  })

  it('iframe 탭 셸: sessionStorage 기록의 entries[index], 없으면 iframe/tabId를 뺀 iframe 주소', () => {
    sessionStorage.setItem('iframe-nav-history-t1', JSON.stringify({ entries: ['/orders', '/orders/17?tab=lines'], index: 1 }))
    const url = loc('/orders?iframe=true&tabId=t1&tab=open')
    expect(screenPath(url, true, sessionStorage)).toBe('/orders/17?tab=lines')
    expect(screenPath(url, false, sessionStorage)).toBe('/orders?iframe=true&tabId=t1&tab=open')
    sessionStorage.setItem('iframe-nav-history-t1', '{broken')
    expect(screenPath(url, true, sessionStorage)).toBe('/orders?tab=open')
    sessionStorage.removeItem('iframe-nav-history-t1')
    expect(screenPath(url, true, sessionStorage)).toBe('/orders?tab=open')
  })

  it('screenOf: 같은 origin iframe 문서의 화면 키·recordId·제목', async () => {
    sessionStorage.setItem('iframe-nav-history-t9', JSON.stringify({ entries: ['/orders/42'], index: 0 }))
    const f = await frame('/shell?iframe=true&tabId=t9', '<h1 style="display:none">숨은 제목</h1><h1>주문 상세</h1>')
    expect(screenOf(f.contentDocument!, KEEP)).toEqual({ screenKey: '/orders/:id', recordId: '42', title: '주문 상세' })
    f.contentDocument!.body.innerHTML = ''
    expect(screenOf(f.contentDocument!, KEEP).title).toBe('frame')
    sessionStorage.removeItem('iframe-nav-history-t9')
  })

  it('langOf: localStorage[langKey], 없으면 html lang', () => {
    const prev = document.documentElement.lang
    document.documentElement.lang = 'ko'
    expect(langOf(document, 'i18nextLng')).toBe('ko')
    localStorage.setItem('i18nextLng', 'en')
    expect(langOf(document, 'i18nextLng')).toBe('en')
    document.documentElement.lang = prev
  })

  it('shellSelector 안 대상은 화면 키 /', async () => {
    const f = await frame('/orders/7?tab=open', '<nav data-shell-nav><button>주문</button></nav><main><h1>주문</h1><button>저장</button></main>')
    const doc = f.contentDocument!
    const shell = cap(doc.querySelector('nav button')!, { shellSelector: '[data-shell-nav]', scope: 'record' })
    expect(shell.screen).toEqual({ key: '/' })
    expect(shell.scope).toBe('screen')
    const result = cap(doc.querySelector('main button')!, { shellSelector: '[data-shell-nav]' })
    expect(result.screen).toEqual({ key: '/orders/:id?tab=open', title: '주문' })
    const record = capture(doc.querySelector('main button')!, { ...opts, scope: 'record' })
    expect(record).toMatchObject({ ok: true, recordId: '7', anchor: { scope: 'record' } })
  })
})

import type { Anchor } from '@commenter/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rootRect } from '../src/dom.ts'
import { createAnchorEngine } from '../src/engine.ts'
import type { AnchorEngine, PickResult, Resolution, ScreensEvent, Target } from '../src/types.ts'
import { cellAt, frame, KEY, tableHtml } from './helpers.ts'

const H = ['주문번호', '거래처', '품목', '수량']
const ROWS = [
  ['SO-1001', '한빛상사', '볼트', '12'],
  ['SO-1002', '동명산업', '너트', '30'],
  ['SO-1003', '세운기계', '와셔', '8'],
]

const engines: AnchorEngine[] = []
afterEach(() => {
  for (const e of engines.splice(0)) e.detach()
  sessionStorage.clear()
})

function setup(extra: Partial<Parameters<typeof createAnchorEngine>[0]> = {}) {
  const engine = createAnchorEngine({ hmacKey: KEY, ...extra })
  engines.push(engine)
  const screens: ScreensEvent[] = []
  let latest: ReadonlyMap<string, Resolution> = new Map()
  engine.onScreens((e) => screens.push(e))
  engine.onChange((r) => (latest = r))
  return { engine, screens, latest: () => latest }
}

function captureOk(engine: AnchorEngine, target: Target) {
  const r = engine.capture(target)
  if (!r.ok) throw new Error(`capture failed: ${r.reason}`)
  return r
}

describe('엔진: iframe 탭 셸', () => {
  it('보이는 같은 origin iframe만 대상 문서, 화면 컨텍스트·핀·탭 전환', async () => {
    const top = await frame('/', '<nav><button>메뉴</button></nav>')
    const topDoc = top.contentDocument!
    sessionStorage.setItem('iframe-nav-history-t1', JSON.stringify({ entries: ['/orders', '/orders/17'], index: 1 }))
    const tab1 = await frame('/orders?iframe=true&tabId=t1', `<h1>주문 상세</h1>${tableHtml(H, ROWS)}`, topDoc)
    const tab2 = await frame('/vendors?iframe=true&tabId=t2', '<h1>거래처</h1><button>저장</button>', topDoc)
    tab2.style.visibility = 'hidden'
    const { engine, screens, latest } = setup()
    engine.attach(top.contentWindow!)

    expect(screens.at(-1)).toEqual({
      revision: 1,
      contexts: [
        { screenKey: '/', title: 'frame' },
        { screenKey: '/orders/:id', recordId: '17', title: '주문 상세' },
      ],
    })

    const doc1 = tab1.contentDocument!
    const td = cellAt(doc1.querySelector('table')!, 1, 3)
    const captured = captureOk(engine, { kind: 'cell', element: td, doc: doc1, offset: { x: 0, y: 0 } })
    expect(captured.recordId).toBe('17')
    engine.track([
      { id: 'here', anchor: captured.anchor, recordKey: '17' },
      { id: 'other-record', anchor: captured.anchor, recordKey: '18' },
    ])
    expect(latest().get('here')).toMatchObject({ status: 'found', element: td })
    // 다른 레코드의 record 범위 스레드는 이 문서에서 찾지 않는다
    expect(latest().get('other-record')).toEqual({ status: 'missing' })
    // 핀은 최상위 창 좌표: iframe 콘텐츠 원점 + 셀 사각형 + offset
    // IO 첫 결과 전에는 핀이 없다(스크롤 영역 밖에 잠깐 그려지지 않도록)
    expect(latest().get('here')!.pin).toBeNull()
    const fr = tab1.getBoundingClientRect()
    const r = td.getBoundingClientRect()
    await vi.waitFor(() =>
      expect(latest().get('here')!.pin).toEqual({ x: fr.left + tab1.clientLeft + r.left, y: fr.top + tab1.clientTop + r.top }),
    )

    // 탭 전환: 최상위 iframe style 변경 → 숨은 문서의 핀은 숨기고, 새로 보이는 문서의 화면 키를 알린다
    tab1.style.visibility = 'hidden'
    tab2.style.visibility = ''
    await vi.waitFor(() => expect(screens.at(-1)!.contexts.map((c) => c.screenKey)).toEqual(['/', '/vendors']))
    expect(screens.at(-1)!.revision).toBe(2)
    await vi.waitFor(() => expect(latest().get('here')).toEqual({ status: 'found', element: td, pin: null }))

    tab2.style.visibility = 'hidden'
    tab1.style.visibility = ''
    await vi.waitFor(() => expect(latest().get('here')?.pin).not.toBeNull())
  })

  it('같은 화면을 두 탭에 열고 한쪽만 보이면 보이는 쪽에만 핀', async () => {
    const top = await frame('/')
    const html = `<h1>주문</h1>${tableHtml(H, ROWS)}`
    const a = await frame('/orders?iframe=true&tabId=a', html, top.contentDocument!)
    const b = await frame('/orders?iframe=true&tabId=b', html, top.contentDocument!)
    Object.assign(b.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden' })
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const td = cellAt(a.contentDocument!.querySelector('table')!, 0, 3)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'cell', element: td, doc: a.contentDocument! }).anchor }])
    expect(latest().get('t')!.element).toBe(td)
    a.style.visibility = 'hidden'
    b.style.visibility = ''
    const tdB = cellAt(b.contentDocument!.querySelector('table')!, 0, 3)
    await vi.waitFor(() => expect(latest().get('t')).toMatchObject({ status: 'found', element: tdB }))
  })

  it('iframe 안 이동(sessionStorage 기록 변경) → storage 이벤트로 화면 키가 바뀐다', async () => {
    const top = await frame('/')
    sessionStorage.setItem('iframe-nav-history-t3', JSON.stringify({ entries: ['/orders'], index: 0 }))
    const tab = await frame('/x?iframe=true&tabId=t3', '<h1>주문</h1>', top.contentDocument!)
    const { engine, screens } = setup()
    engine.attach(top.contentWindow!)
    expect(screens.at(-1)!.contexts.map((c) => c.screenKey)).toEqual(['/', '/orders'])
    // iframe 문서가 쓰면 최상위 창에 storage 이벤트가 온다
    tab.contentWindow!.sessionStorage.setItem('iframe-nav-history-t3', JSON.stringify({ entries: ['/orders', '/orders/5'], index: 1 }))
    await vi.waitFor(() => expect(screens.at(-1)!.contexts.at(-1)).toMatchObject({ screenKey: '/orders/:id', recordId: '5' }))
  })
})

describe('엔진: 한 문서(Activity 셸)', () => {
  it('shellSelector가 있으면 / 컨텍스트를 더하고, display:none 탭 요소는 후보에서 빠진다', async () => {
    const top = await frame(
      '/orders?tab=open',
      `<nav data-shell-nav><button>주문</button><button>거래처</button></nav>
       <div id="p1"><h1>주문</h1><button>조회</button></div>
       <div id="p2" style="display:none"><h1>주문</h1><button>조회</button></div>`,
    )
    const doc = top.contentDocument!
    const { engine, screens, latest } = setup({ shellSelector: '[data-shell-nav]' })
    engine.attach(top.contentWindow!)
    expect(screens.at(-1)!.contexts).toEqual([{ screenKey: '/orders?tab=open', title: '주문' }, { screenKey: '/' }])
    const shell = captureOk(engine, { kind: 'element', element: doc.querySelector('nav button')!, doc })
    expect(shell.anchor.screen.key).toBe('/')
    const pane = captureOk(engine, { kind: 'element', element: doc.querySelector('#p1 button')!, doc })
    engine.track([
      { id: 'shell', anchor: shell.anchor },
      { id: 'pane', anchor: pane.anchor },
    ])
    expect(latest().get('shell')!.status).toBe('found')
    expect(latest().get('pane')!.element).toBe(doc.querySelector('#p1 button'))
    doc.querySelector<HTMLElement>('#p1')!.style.display = 'none'
    doc.querySelector<HTMLElement>('#p2')!.style.display = ''
    await vi.waitFor(() => expect(latest().get('pane')!.element).toBe(doc.querySelector('#p2 button')))
  })

  it('핀이 꽂힌 뒤 같은 점수 행이 추가되면 핀을 거두고 ambiguous', async () => {
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'cell', element: cellAt(table, 0, 3), doc }).anchor }])
    expect(latest().get('t')!.status).toBe('found')
    table.tBodies[0]!.append(table.tBodies[0]!.rows[0]!.cloneNode(true))
    await vi.waitFor(() => expect(latest().get('t')).toEqual({ status: 'ambiguous' }))
    table.tBodies[0]!.rows[3]!.remove()
    await vi.waitFor(() => expect(latest().get('t')!.status).toBe('found'))
  })

  it('찾지 못한 스레드는 변경 처리 때마다 다시 시도한다(pending → found)', async () => {
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const anchor = captureOk(engine, { kind: 'cell', element: cellAt(table, 2, 3), doc }).anchor
    const last = table.tBodies[0]!.rows[2]!
    last.remove()
    engine.track([{ id: 't', anchor }])
    expect(latest().get('t')).toEqual({ status: 'pending' })
    table.tBodies[0]!.append(last)
    await vi.waitFor(() => expect(latest().get('t')).toMatchObject({ status: 'found', element: last.cells[3] }))
  })

  it('스크롤 영역 밖 요소는 핀을 숨기고, 보이면 다시 그린다', async () => {
    const top = await frame(
      '/orders',
      '<div id="sc" style="height:80px;overflow:auto"><div style="height:400px"></div><button id="far">맨 아래</button></div>',
    )
    const doc = top.contentDocument!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const btn = doc.querySelector('#far')!
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'element', element: btn, doc }).anchor }])
    await vi.waitFor(() => expect(latest().get('t')).toMatchObject({ status: 'found', pin: null }))
    doc.querySelector('#sc')!.scrollTop = 1000
    await vi.waitFor(() => {
      const r = rootRect(btn, top.contentWindow!)
      expect(latest().get('t')!.pin).toEqual({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
    })
  })

  it('변경 처리는 150ms 디바운스, 계속 바뀌어도 최대 500ms 안에 한 번 돈다', async () => {
    const top = await frame('/a', '<h1>A</h1><p id="tick">0</p>')
    const win = top.contentWindow!
    const doc = top.contentDocument!
    const { engine, screens } = setup()
    engine.attach(win)
    const tick = doc.querySelector('#tick')!

    let t0 = performance.now()
    win.history.replaceState(null, '', '/b')
    tick.textContent = '1'
    await vi.waitFor(() => expect(screens.at(-1)!.contexts[0]!.screenKey).toBe('/b'))
    expect(performance.now() - t0).toBeGreaterThanOrEqual(140)

    t0 = performance.now()
    win.history.replaceState(null, '', '/c')
    const timer = setInterval(() => (tick.textContent = String(performance.now())), 40)
    try {
      await vi.waitFor(() => expect(screens.at(-1)!.contexts[0]!.screenKey).toBe('/c'), { timeout: 2000 })
    } finally {
      clearInterval(timer)
    }
    const elapsed = performance.now() - t0
    expect(elapsed).toBeGreaterThanOrEqual(450)
    expect(elapsed).toBeLessThan(900)
  })
})

describe('엔진: 대상 고르기', () => {
  it('window capture로 ERP 리스너보다 먼저 받아 막고, click에서 고른다. Esc는 취소', async () => {
    const top = await frame('/')
    const tab = await frame('/orders', `<div id="sdk-host"><button id="sdk">패널</button></div>${tableHtml(H, ROWS)}`, top.contentDocument!)
    const doc = tab.contentDocument!
    const erp = vi.fn()
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown']) doc.addEventListener(type, erp, true)
    const { engine } = setup({ ignoreSelector: '#sdk-host' })
    engine.attach(top.contentWindow!)
    const picks: PickResult[] = []
    const hovers: (PickResult | null)[] = []
    const onCancel = vi.fn()
    engine.setPicking({ onPick: (r) => picks.push(r), onHover: (r) => hovers.push(r), onCancel })

    const td = cellAt(doc.querySelector('table')!, 1, 2)
    const r = td.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 4, clientY: r.top + r.height / 2 }
    const down = new MouseEvent('mousedown', at)
    td.dispatchEvent(new PointerEvent('pointermove', at))
    td.dispatchEvent(down)
    td.dispatchEvent(new MouseEvent('click', at))
    expect(down.defaultPrevented).toBe(true)
    expect(erp).not.toHaveBeenCalled()
    expect(hovers[0]).toMatchObject({ ok: true, target: { kind: 'cell', element: td } })
    expect(picks).toHaveLength(1)
    // MouseEvent는 client 좌표를 정수로 자른다
    const offset = { x: (down.clientX - r.left) / r.width, y: (down.clientY - r.top) / r.height }
    expect(picks[0]).toMatchObject({ ok: true, target: { kind: 'cell', element: td, doc, offset } })

    // SDK 호스트 안 이벤트는 막지 않는다
    doc.querySelector('#sdk')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(erp).toHaveBeenCalledTimes(1)
    expect(picks).toHaveLength(1)

    td.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(erp).toHaveBeenCalledTimes(1)

    engine.setPicking(null)
    td.dispatchEvent(new MouseEvent('mousedown', at))
    expect(erp).toHaveBeenCalledTimes(2)
  })

  it('pick(point)는 최상위 좌표에서 iframe 안 요소까지 고르고, 그리드 셀은 거부', async () => {
    const top = await frame('/')
    const tab = await frame(
      '/orders',
      `${tableHtml(H, ROWS)}<div role="grid"><div role="row"><div role="gridcell" style="height:20px">x</div></div></div>`,
      top.contentDocument!,
    )
    const doc = tab.contentDocument!
    const { engine } = setup()
    const topWin = top.contentWindow!
    engine.attach(topWin)
    const td = cellAt(doc.querySelector('table')!, 2, 0)
    const rect = rootRect(td, topWin)
    const picked = engine.pick({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
    expect(picked).toMatchObject({ ok: true, target: { kind: 'cell', element: td, doc, offset: { x: 0.5, y: 0.5 } }, rect })
    const g = rootRect(doc.querySelector('[role=gridcell]')!, topWin)
    expect(engine.pick({ x: g.x + 2, y: g.y + 2 })).toMatchObject({ ok: false, reason: 'grid' })
  })
})

describe('엔진: 오류 격리와 떼기', () => {
  it('1분 안에 오류가 10번 넘게 나면 스스로 꺼진다', async () => {
    const top = await frame('/a', '<p>x</p>')
    const onError = vi.fn()
    const { engine, screens } = setup({ onError })
    engine.attach(top.contentWindow!)
    const boom = vi.fn(() => {
      throw new Error('boom')
    })
    engine.onChange(boom)
    for (let i = 0; i < 11; i++) engine.track([])
    expect(onError).toHaveBeenCalledTimes(11)
    engine.track([])
    expect(boom).toHaveBeenCalledTimes(11)
    // 관찰도 떼어져 화면이 바뀌어도 알리지 않는다
    const before = screens.length
    top.contentWindow!.history.replaceState(null, '', '/b')
    top.contentDocument!.body.append('y')
    await new Promise((r) => setTimeout(r, 300))
    expect(screens.length).toBe(before)
  })

  it('detach 뒤에는 변경을 처리하지 않는다', async () => {
    const top = await frame('/a', '<p>x</p>')
    const { engine, screens } = setup()
    engine.attach(top.contentWindow!)
    engine.detach()
    top.contentWindow!.history.replaceState(null, '', '/b')
    top.contentDocument!.body.append('y')
    await new Promise((r) => setTimeout(r, 300))
    expect(screens).toHaveLength(1)
  })
})

describe('엔진: 리뷰 보강', () => {
  /** 같은 tr/td 노드를 재사용해 텍스트 노드만 바꾼다(가상화·페이지 재사용 렌더링). */
  const rewrite = (tr: HTMLTableRowElement, values: string[]) =>
    values.forEach((v, i) => {
      const text = tr.cells[i]!.firstChild!
      if (text.nodeValue !== v) text.nodeValue = v
    })

  it('같은 행 노드에 다른 페이지를 그리면(댓글 단 셀 값은 그대로) 핀을 다시 계산한다', async () => {
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'cell', element: cellAt(table, 0, 3), doc }).anchor }])
    expect(latest().get('t')!.status).toBe('found')
    const page2 = [
      ['SO-2001', '태성정밀', '스프링', '12'],
      ['SO-2002', '동명산업', '핀', '3'],
      ['SO-2003', '세운기계', '캡', '9'],
    ]
    Array.from(table.tBodies[0]!.rows).forEach((tr, i) => rewrite(tr, page2[i]!))
    await vi.waitFor(() => expect(latest().get('t')).toEqual({ status: 'pending' }))
  })

  it('다른 행이 제자리에서 쌍둥이로 바뀌면 핀을 거둔다', async () => {
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'cell', element: cellAt(table, 0, 3), doc }).anchor }])
    rewrite(table.tBodies[0]!.rows[2]!, ['SO-1001', '한빛상사', '볼트', '99'])
    await vi.waitFor(() => expect(latest().get('t')).toEqual({ status: 'ambiguous' }))
  })

  it('element 앵커는 문서가 바뀌면 다시 찾는다(카드 제목만 서로 바뀜)', async () => {
    const card = (n: string) => `<div class="card"><h3>${n}</h3><p>설명</p><button>편집</button></div>`
    const top = await frame('/list', ['주문 SO-1001', '주문 SO-1002', '주문 SO-1003'].map(card).join(''))
    const doc = top.contentDocument!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const buttons = doc.querySelectorAll('button')
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'element', element: buttons[1]!, doc }).anchor }])
    expect(latest().get('t')!.element).toBe(buttons[1])
    const hs = doc.querySelectorAll('h3')
    hs[0]!.firstChild!.nodeValue = '주문 SO-1002'
    hs[1]!.firstChild!.nodeValue = '주문 SO-1001'
    await vi.waitFor(() => expect(latest().get('t')!.element).toBe(buttons[0]))
  })

  it('한 요소에 스레드 둘, 하나를 빼도 남은 핀은 계속 관찰한다', async () => {
    const top = await frame('/orders', '<div id="sc" style="height:80px;overflow:auto"><button id="b">저장</button><div style="height:400px"></div></div>')
    const doc = top.contentDocument!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const anchor = captureOk(engine, { kind: 'element', element: doc.querySelector('#b')!, doc }).anchor
    engine.track([
      { id: 'a', anchor },
      { id: 'b', anchor },
    ])
    await vi.waitFor(() => expect(latest().get('b')!.pin).not.toBeNull())
    engine.track([{ id: 'b', anchor }])
    doc.querySelector('#sc')!.scrollTop = 300
    await vi.waitFor(() => expect(latest().get('b')!.pin).toBeNull())
  })

  it('다시 붙인 뒤에도 그대로인 요소를 새 IntersectionObserver가 관찰한다', async () => {
    const top = await frame('/orders', '<div id="sc" style="height:80px;overflow:auto"><button id="b">저장</button><div style="height:400px"></div></div>')
    const doc = top.contentDocument!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'element', element: doc.querySelector('#b')!, doc }).anchor }])
    await vi.waitFor(() => expect(latest().get('t')!.pin).not.toBeNull())
    engine.attach(top.contentWindow!)
    doc.querySelector('#sc')!.scrollTop = 300
    await vi.waitFor(() => expect(latest().get('t')!.pin).toBeNull())
  })

  it('스레드 하나의 예외는 그 스레드만 missing으로 두고 한 번만 알린다. v가 1이 아니면 추적하지 않는다', async () => {
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const onError = vi.fn()
    const { engine, latest } = setup({ onError })
    engine.attach(top.contentWindow!)
    const anchor = captureOk(engine, { kind: 'cell', element: cellAt(table, 0, 3), doc }).anchor
    const broken = { ...anchor, target: { kind: 'cell', table: { headers: H, nth: 0 }, row: null } } as unknown as Anchor
    const newer = { ...anchor, v: 2 } as unknown as Anchor
    const list = [
      { id: 'bad', anchor: broken },
      { id: 'good', anchor },
      { id: 'v2', anchor: newer },
    ]
    for (let i = 0; i < 12; i++) engine.track(list)
    expect(latest().get('good')!.status).toBe('found')
    expect(latest().get('bad')).toEqual({ status: 'missing' })
    expect(latest().has('v2')).toBe(false)
    expect(onError).toHaveBeenCalledOnce()
    // 엔진은 꺼지지 않았다
    table.tBodies[0]!.rows[0]!.remove()
    await vi.waitFor(() => expect(latest().get('good')!.status).toBe('pending'))
  })

  it('iframe을 다시 붙여 문서 순서가 바뀌어도 화면 집합이 같으면 revision을 올리지 않는다', async () => {
    const top = await frame('/')
    const topDoc = top.contentDocument!
    sessionStorage.setItem('iframe-nav-history-ra', JSON.stringify({ entries: ['/orders'], index: 0 }))
    sessionStorage.setItem('iframe-nav-history-rb', JSON.stringify({ entries: ['/vendors'], index: 0 }))
    const a = await frame('/test/frame.html?iframe=true&tabId=ra', '', topDoc)
    await frame('/test/frame.html?iframe=true&tabId=rb', '', topDoc)
    const { engine, screens } = setup()
    engine.attach(top.contentWindow!)
    expect(screens.at(-1)).toMatchObject({ revision: 1 })
    const reloaded = new Promise((r) => a.addEventListener('load', r, { once: true }))
    a.contentWindow!.location.reload()
    await reloaded
    await new Promise((r) => setTimeout(r, 400))
    expect(screens.at(-1)!.revision).toBe(1)
    // 다시 붙은 문서도 처리한다
    a.contentWindow!.sessionStorage.setItem('iframe-nav-history-ra', JSON.stringify({ entries: ['/orders/3'], index: 0 }))
    await vi.waitFor(() => expect(screens.at(-1)!.contexts.map((c) => c.screenKey).sort()).toEqual(['/', '/orders/:id', '/vendors']))
  })
})

describe('엔진: 패스 캐시', () => {
  it('표 목록·행 색인·후보 보임·특징·제목 캐시는 변경 처리마다 새 DOM으로 다시 만든다', async () => {
    const section = (h: string) => `<section><h2>${h}</h2><button type="button">승인</button></section>`
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(H, ROWS)}${section('결재')}${section('배송')}`)
    const doc = top.contentDocument!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const buttons = doc.querySelectorAll('button')
    engine.track([
      { id: 'cell', anchor: captureOk(engine, { kind: 'cell', element: cellAt(doc.querySelector('table')!, 0, 3), doc }).anchor },
      { id: 'el', anchor: captureOk(engine, { kind: 'element', element: buttons[1]!, doc }).anchor },
    ])
    expect(latest().get('cell')!.status).toBe('found')
    expect(latest().get('el')!.element).toBe(buttons[1])

    // 표를 새 요소로 바꾸면 새 표에서 찾는다(표 목록·표 모델)
    const fresh = doc.querySelector('table')!.cloneNode(true) as HTMLTableElement
    doc.querySelector('table')!.replaceWith(fresh)
    await vi.waitFor(() => expect(latest().get('cell')).toMatchObject({ status: 'found', element: cellAt(fresh, 0, 3) }))
    // 그 행의 주문번호를 제자리에서 고치면 pending(행 색인)
    cellAt(fresh, 0, 0).firstChild!.nodeValue = 'SO-9999'
    await vi.waitFor(() => expect(latest().get('cell')).toEqual({ status: 'pending' }))

    // 제목을 서로 바꾸면 다른 버튼(제목 메모·후보 특징)
    const hs = doc.querySelectorAll('h2')
    hs[0]!.firstChild!.nodeValue = '배송'
    hs[1]!.firstChild!.nodeValue = '결재'
    await vi.waitFor(() => expect(latest().get('el')!.element).toBe(buttons[0]))
    // 그 버튼을 숨기면 남은 버튼(후보 보임)
    buttons[0]!.style.display = 'none'
    await vi.waitFor(() => expect(latest().get('el')!.element).toBe(buttons[1]))
  })
})

describe('엔진: 숨긴 식별자 열(D29)', () => {
  it('실행 중 주문번호 열을 숨기면 핀을 거두고(pending), 다시 보이면 핀이 돌아온다', async () => {
    // 쌍둥이 주문(SO-50002)이 같은 거래처 코드를 공유한다. 주문번호 없이 거래처 코드로만 거르면 ambiguous가 된다
    const headers = ['주문번호', '거래처코드', '거래처', '품목', '수량']
    const rows = [
      ['SO-50001', 'VC1001', '한빛상사', '볼트', '12'],
      ['SO-50002', 'VC1001', '한빛상사', '볼트', '12'],
      ['SO-50003', 'VC1002', '동명산업', '너트', '30'],
    ]
    const top = await frame('/orders', `<h1>주문</h1>${tableHtml(headers, rows)}`)
    const doc = top.contentDocument!
    const table = doc.querySelector('table')!
    const { engine, latest } = setup()
    engine.attach(top.contentWindow!)
    const qty = cellAt(table, 0, 4)
    engine.track([{ id: 't', anchor: captureOk(engine, { kind: 'cell', element: qty, doc }).anchor }])
    expect(latest().get('t')).toMatchObject({ status: 'found', element: qty })
    const idCells = Array.from(table.rows, (tr) => tr.cells[0]!)
    for (const c of idCells) c.style.display = 'none'
    await vi.waitFor(() => expect(latest().get('t')).toEqual({ status: 'pending' }))
    for (const c of idCells) c.style.display = ''
    await vi.waitFor(() => expect(latest().get('t')).toMatchObject({ status: 'found', element: qty, pin: expect.any(Object) }))
  })
})

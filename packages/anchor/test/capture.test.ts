import { AnchorSchema } from '@commenter/contracts'
import { ANCHOR_LIMITS } from '@commenter/contracts/limits'
import { describe, expect, it } from 'vitest'
import { capture, decideTarget } from '../src/capture.ts'
import { isBlank, isIdentifier } from '../src/dom.ts'
import { createHasher } from '../src/hmac.ts'
import { resolve } from '../src/resolve.ts'
import { readCell, tableModel } from '../src/table.ts'
import { cap, cellAt, mount, opts, tableHtml } from './helpers.ts'

const hasher = createHasher('k')

describe('열 키', () => {
  it('정렬 화살표·버튼·svg·aria-hidden 자손을 빼고 라벨만 쓴다', () => {
    const root = mount(`<table><thead><tr>
      <th>주문번호 ▲</th>
      <th>거래처 <button>필터</button><svg><text>i</text></svg></th>
      <th><span aria-hidden="true">*</span>금액 <input type="checkbox"></th>
    </tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table>`)
    expect(tableModel(root.querySelector('table')!, hasher).headers).toEqual(['주문번호', '거래처', '금액'])
  })

  it('2줄 헤더는 그룹 › 열로 평탄화하고, 같은 이름은 왼쪽부터 #2를 붙인다', () => {
    const root = mount(`<table><thead>
      <tr><th rowspan="2">품목</th><th colspan="2">입고</th><th colspan="2">출고</th><th colspan="2">기타</th></tr>
      <tr><th>수량</th><th>금액</th><th>수량</th><th>금액</th><th>수량</th><th>수량</th></tr>
    </thead><tbody><tr><td>a</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td><td>6</td></tr></tbody></table>`)
    expect(tableModel(root.querySelector('table')!, hasher).headers).toEqual([
      '품목',
      '입고 › 수량',
      '입고 › 금액',
      '출고 › 수량',
      '출고 › 금액',
      '기타 › 수량',
      '기타 › 수량#2',
    ])
  })

  it('빈 헤더 열은 열 키가 없고, 그 열 셀을 고르면 row 앵커', () => {
    const root = mount(
      tableHtml(
        ['', '주문번호', '거래처', '상태'],
        [
          ['', 'SO-1001', '한빛상사', '접수'],
          ['', 'SO-1002', '동명산업', '출고'],
        ],
      ),
    )
    const table = root.querySelector('table')!
    expect(tableModel(table, hasher).headers).toEqual(['주문번호', '거래처', '상태'])
    cellAt(table, 0, 0).innerHTML = '<input type="checkbox">'
    const anchor = cap(cellAt(table, 0, 0).querySelector('input')!)
    expect(anchor.target.kind).toBe('row')
    expect(resolve(anchor, document, opts).element).toBe(table.tBodies[0]!.rows[0])
  })
})

describe('셀 값', () => {
  it('잘린 셀은 data-tooltip-content, 입력·select만 담으면 값, 체크박스·라디오만이면 빈 값', () => {
    const root = mount(`<table><tbody><tr>
      <td><span data-tooltip-content="아주 긴 비고 전체">아주 긴…</span></td>
      <td><input value=" 12 "></td>
      <td><select><option>A동</option><option selected>B동</option></select></td>
      <td><input type="checkbox" checked></td>
      <td><input type="radio"></td>
      <td>  여러   줄
        텍스트 </td>
    </tr></tbody></table>`)
    const cells = Array.from(root.querySelectorAll('td'))
    expect(cells.map(readCell)).toEqual(['아주 긴 비고 전체', '12', 'B동', '', '', '여러 줄 텍스트'])
  })

  it('정보 없는 값과 식별자 판정', () => {
    for (const v of ['', '0', '-', '—', 'N/A', 'n/a']) expect(isBlank(v)).toBe(true)
    for (const v of ['SO-24001', 'VC1001', '123456', '3fa85f64-5717-4562-b3fc-2c963f66afa6']) expect(isIdentifier(v)).toBe(true)
    for (const v of ['12345', '1,234,567', '1234567.50', '2024-01-15', '15-Jan-2024', '한빛상사', 'ABCDEF', 'M8']) expect(isIdentifier(v)).toBe(false)
  })
})

const ORDERS_H = ['No', '주문번호', '거래처코드', '거래처', '주문일', '상태', '품목', '수량', '금액', '창고']
const ORDERS = [
  ['1', 'SO-24001', 'VC1001', '한빛상사', '2024-01-15', '접수', '볼트', '12', '120,000', 'A동'],
  ['2', 'SO-24002', 'VC1002', '동명산업', '2024-01-16', '출고', '너트', '30', '45,000', 'A동'],
  ['3', 'SO-24003', 'VC1001', '한빛상사', '2024-01-16', '완료', '와셔', '8', '8,000', 'A동'],
  ['4', 'SO-24004', 'VC1003', '세운기계', '2024-01-17', '접수', '볼트', '5', '50,000', 'A동'],
  ['5', 'SO-24005', 'VC1004', '태성정밀', '2024-01-18', '출고', '스프링', '40', '64,000', 'A동'],
  ['6', 'SO-24006', 'VC1002', '동명산업', '2024-01-18', '완료', '너트', '30', '45,000', 'B동'],
]

describe('캡처', () => {
  it('셀 앵커: 순번 열·선택도 낮은 열·댓글 단 비식별자 열은 지문에서 빼고, 식별자 열은 keyHeaders', () => {
    const table = mount(tableHtml(ORDERS_H, ORDERS)).querySelector('table')!
    const result = capture(cellAt(table, 0, 7), opts)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const { anchor, context } = result
    expect(AnchorSchema.safeParse(anchor).success).toBe(true)
    expect(anchor.scope).toBe('record')
    if (anchor.target.kind !== 'cell') throw new Error('expected cell')
    expect(anchor.target.column).toEqual({ header: '수량', index: 7 })
    expect(anchor.target.table.headers).toEqual(ORDERS_H)
    // No(순번), 수량(댓글 단 열), 창고(6행 중 5행이 A동 = 83%)는 빠진다
    expect(Object.keys(anchor.target.row.cells).sort()).toEqual(['거래처', '거래처코드', '금액', '상태', '주문번호', '주문일', '품목'].sort())
    expect(anchor.target.row.keyHeaders).toEqual(['주문번호', '거래처코드'])
    expect(Object.values(anchor.target.row.cells).every((h) => /^[0-9a-f]{16}$/.test(h))).toBe(true)
    expect(context).toMatchObject({ targetText: '12', columnHeader: '수량', rowSummary: ['SO-24001', 'VC1001'] })
  })

  it('댓글 단 셀이 식별자면 지문과 keyHeaders에 남긴다(D21)', () => {
    const table = mount(tableHtml(ORDERS_H, ORDERS)).querySelector('table')!
    const anchor = cap(cellAt(table, 0, 1))
    if (anchor.target.kind !== 'cell') throw new Error('expected cell')
    expect(anchor.target.row.cells['주문번호']).toBe(createHasher(opts.hmacKey)('주문번호', 'SO-24001'))
    expect(anchor.target.row.keyHeaders).toContain('주문번호')
  })

  it('셀 안 버튼·입력을 클릭해도 cell, th는 screen 범위의 element', () => {
    const table = mount(tableHtml(ORDERS_H, ORDERS)).querySelector('table')!
    cellAt(table, 1, 9).innerHTML = '<button>A동</button>'
    expect(decideTarget(cellAt(table, 1, 9).querySelector('button')!)).toEqual({ kind: 'cell', element: cellAt(table, 1, 9) })
    const th = table.tHead!.rows[0]!.cells[3]!
    const anchor = cap(th, { scope: 'record' })
    expect(anchor.target.kind).toBe('element')
    expect(anchor.scope).toBe('screen')
  })

  it('같은 행 2개면 자기 검사로 거부', () => {
    const table = mount(tableHtml(ORDERS_H, [...ORDERS, ORDERS[0]!])).querySelector('table')!
    expect(capture(cellAt(table, 0, 7), opts)).toEqual({ ok: false, reason: 'indistinct' })
  })

  it('role=grid 안 셀은 캡처 거부, 그리드 헤더는 element', () => {
    const root = mount(`<div role="grid"><div role="row"><div role="columnheader">품목</div></div>
      <div role="row"><div role="gridcell"><span>볼트</span></div></div></div>
      <div class="dsg-container"><div class="dsg-header-row"><div class="dsg-cell">수량</div></div><div class="dsg-row"><div class="dsg-cell">3</div></div></div>`)
    expect(capture(root.querySelector('[role=gridcell] span')!, opts)).toEqual({ ok: false, reason: 'grid' })
    expect(capture(root.querySelector('.dsg-row .dsg-cell')!, opts)).toEqual({ ok: false, reason: 'grid' })
    const header = root.querySelector('[role=columnheader]')!
    expect(decideTarget(header)).toEqual({ kind: 'element', element: header })
    expect(cap(header).target.kind).toBe('element')
  })

  it('대상 결정: 상호작용 요소, 3단계 안 텍스트·aria-label·role 조상, 없으면 클릭한 요소', () => {
    const root = mount(`<button id="b"><svg><path d="M0 0"></path></svg></button>
      <div id="t">설명 <span><i><b id="deep"></b></i></span></div>
      <div><div><div><div><span id="none"></span></div></div></div></div>`)
    expect(decideTarget(root.querySelector('path')!)).toEqual({ kind: 'element', element: root.querySelector('#b') })
    expect(decideTarget(root.querySelector('#deep')!)).toEqual({ kind: 'element', element: root.querySelector('#t') })
    const none = root.querySelector('#none')!
    expect(decideTarget(none)).toEqual({ kind: 'element', element: none })
  })

  it('element 서명: 불안정한 id는 버리고, 접근 가능한 이름·라벨·href 경로를 담는다', () => {
    const root = mount(`<h2>주문 정보</h2>
      <button id=":r1:">a</button><button id="12345">b</button><button id="btn-3fa9c2d1e">c</button>
      <button id="dup">d</button><button id="dup">e</button>
      <label for="memo">메모</label><input id="memo" name="memo" placeholder="입력">
      <table><tr><td>거래처</td><td><input id="vendor" type="text"></td></tr></table>
      <a id="go" href="/orders/17?tab=open#x">이동</a>`)
    for (const b of Array.from(root.querySelectorAll('button'))) {
      const a = cap(b)
      if (a.target.kind !== 'element') throw new Error('expected element')
      expect(a.target.el.id).toBeUndefined()
    }
    const memo = cap(root.querySelector('#memo')!)
    if (memo.target.kind !== 'element') throw new Error('expected element')
    expect(memo.target.el).toMatchObject({ tag: 'input', id: 'memo', name: '메모', label: '메모', landmark: '주문 정보', attrs: { name: 'memo', placeholder: '입력' } })
    const vendor = cap(root.querySelector('#vendor')!)
    if (vendor.target.kind !== 'element') throw new Error('expected element')
    expect(vendor.target.el.label).toBe('거래처')
    const link = cap(root.querySelector('#go')!)
    if (link.target.kind !== 'element') throw new Error('expected element')
    expect(link.target.el.attrs.href).toBe('/orders/17')
  })

  it('point를 주면 대상 사각형 안 0~1 offset, 핀은 사각형 + offset', () => {
    const root = mount('<button id="save" style="position:absolute;left:40px;top:60px;width:100px;height:20px">저장</button>')
    const btn = root.querySelector('button')!
    const r = btn.getBoundingClientRect()
    const anchor = cap(btn, { point: { x: r.left + 25, y: r.top + 15 } })
    expect(anchor.offset).toEqual({ x: 0.25, y: 0.75 })
    const res = resolve(anchor, document, opts)
    expect(res.status).toBe('found')
    expect(res.pin).toEqual({ x: r.left + 25, y: r.top + 15 })
  })

  it('언어는 localStorage[langKey], 없으면 html lang', () => {
    const root = mount('<button id="save">저장</button>')
    localStorage.setItem('i18nextLng', 'ko')
    expect(cap(root.querySelector('button')!).lang).toBe('ko')
    localStorage.setItem('lang', 'en')
    expect(cap(root.querySelector('button')!, { langKey: 'lang' }).lang).toBe('en')
  })
})

describe('캡처(리뷰 보강)', () => {
  it('data-tooltip-content는 셀 텍스트를 감싼 잘림 래퍼에만 쓴다(정보 아이콘 툴팁은 무시)', () => {
    const root = mount(`<table><tbody><tr>
      <td>SO-24001 <span data-tooltip-content="주문번호 안내"><svg></svg></span></td>
      <td data-tooltip-content="한빛상사 본점 영업부">한빛상사 본…</td>
    </tr></tbody></table>`)
    expect(Array.from(root.querySelectorAll('td')).map(readCell)).toEqual(['SO-24001', '한빛상사 본점 영업부'])
  })

  it('앵커가 16KB를 넘으면 식별자가 아닌 셀부터 줄이고, 그래도 넘으면 too-large', () => {
    const long = (i: number) => `${'가'.repeat(70)}열${String(i).padStart(3, '0')}`
    const headers = Array.from({ length: 45 }, (_, i) => long(i))
    const rows = [0, 1].map((r) => headers.map((_, i) => `${'값'.repeat(30)}${r}-${i}`))
    const table = mount(tableHtml(headers, rows)).querySelector('table')!
    const result = capture(cellAt(table, 0, 0), opts)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(new TextEncoder().encode(JSON.stringify(result.anchor)).length).toBeLessThanOrEqual(ANCHOR_LIMITS.anchorBytes)
    expect(AnchorSchema.safeParse(result.anchor).success).toBe(true)
    expect(resolve(result.anchor, document, opts).element).toBe(cellAt(table, 0, 0))

    const ids = Array.from({ length: 60 }, (_, i) => long(i))
    const idRows = [0, 1].map((r) => ids.map((_, i) => `SO-${r}${String(i).padStart(5, '0')}`))
    const wide = mount(tableHtml(ids, idRows)).querySelector('table')!
    expect(capture(cellAt(wide, 0, 0), opts)).toEqual({ ok: false, reason: 'too-large' })
  })
})

import type { Anchor } from '@commenter/contracts'
import { describe, expect, it } from 'vitest'
import { capture } from '../src/capture.ts'
import { resolve } from '../src/resolve.ts'
import { cap, cellAt, hideColumn, mount, moveColumn, opts, setRows, tableHtml } from './helpers.ts'

const H = ['No', '주문번호', '거래처코드', '거래처', '주문일', '상태', '품목', '수량', '금액', '비고']
const ROWS = [
  ['1', 'SO-24001', 'VC1001', '한빛상사', '2024-01-15', '접수', '볼트', '12', '120,000', '급송'],
  ['2', 'SO-24002', 'VC1002', '동명산업', '2024-01-16', '출고', '너트', '30', '45,000', '-'],
  ['3', 'SO-24003', 'VC1001', '한빛상사', '2024-01-16', '완료', '와셔', '8', '8,000', ''],
  ['4', 'SO-24004', 'VC1003', '세운기계', '2024-01-17', '접수', '볼트', '5', '50,000', '재고확인'],
  ['5', 'SO-24005', 'VC1004', '태성정밀', '2024-01-18', '출고', '스프링', '40', '64,000', '-'],
  ['6', 'SO-24006', 'VC1002', '동명산업', '2024-01-18', '완료', '너트', '30', '45,000', '-'],
]
const QTY = 7

function orders(rows = ROWS, headers = H): HTMLTableElement {
  return mount(`<h2>주문 목록</h2>${tableHtml(headers, rows)}`).querySelector('table')!
}
const res = (anchor: Anchor) => resolve(anchor, document, opts)

describe('cell/row 다시 찾기', () => {
  it('그대로면 found, 핀은 셀 사각형 + offset', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    const r = res(anchor)
    expect(r.status).toBe('found')
    expect(r.element).toBe(cellAt(table, 0, QTY))
    const rect = cellAt(table, 0, QTY).getBoundingClientRect()
    expect(r.pin).toEqual({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
  })

  it('열 순서 변경 → 같은 셀', () => {
    const table = orders()
    const td = cellAt(table, 0, QTY)
    const anchor = cap(td)
    moveColumn(table, QTY, 2)
    moveColumn(table, 9, 0)
    expect(cellAt(table, 0, QTY)).not.toBe(td)
    expect(res(anchor)).toMatchObject({ status: 'found', element: td })
  })

  it('열 숨김 → degraded, 행의 첫 보이는 셀에 핀', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    hideColumn(table, QTY)
    hideColumn(table, 0)
    expect(res(anchor)).toMatchObject({ status: 'degraded', element: cellAt(table, 0, 1) })
  })

  it('댓글 단 셀 값 변경 → 같은 셀', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    cellAt(table, 0, QTY).textContent = '15'
    expect(res(anchor)).toMatchObject({ status: 'found', element: cellAt(table, 0, QTY) })
  })

  it('행이 다른 페이지로 이동 → pending', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    setRows(table, ROWS.slice(1))
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('같은 행 2개 → ambiguous', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    setRows(table, [...ROWS, ROWS[0]!])
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
  })

  it('원래 행이 없고 식별자만 다른 행(30열 중 28열 일치) → pending, 핀 없음', () => {
    const headers = ['주문번호', ...Array.from({ length: 29 }, (_, i) => `속성${i + 1}`)]
    const row = (id: string, last: string) => [id, ...Array.from({ length: 28 }, (_, i) => `값${i + 1}`), last]
    const table = orders([row('SO-30001', '끝'), row('SO-30002', '다름')], headers)
    const anchor = cap(cellAt(table, 0, 5))
    setRows(table, [row('SO-30009', '끝'), row('SO-30002', '다름')])
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('주문번호 셀에 댓글, 원래 행 없음, 같은 거래처 코드의 다른 주문 1행(16열 일치) → pending, 핀 없음', () => {
    const headers = ['주문번호', '거래처코드', ...Array.from({ length: 16 }, (_, i) => `항목${i + 1}`), '수량', '메모']
    const same = Array.from({ length: 16 }, (_, i) => `공통${i + 1}`)
    const table = orders([['SO-40001', 'VC2001', ...same, '3', '첫 주문']], headers)
    const anchor = cap(cellAt(table, 0, 0))
    setRows(table, [['SO-40002', 'VC2001', ...same, '7', '다른 주문']])
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('W1 수용(D21): 주문번호만 다른 쌍둥이 주문이 다른 페이지에 있으면 그 페이지에서 핀 없음', () => {
    const twin = (id: string) => [id, 'VC1001', '한빛상사', '2024-01-15', '접수', '볼트', '12', '120,000', '급송']
    const table = orders([twin('SO-50001'), ...ROWS.slice(1).map((r) => r.slice(1))], H.slice(1))
    const anchor = cap(cellAt(table, 0, 0))
    expect(res(anchor).status).toBe('found')
    setRows(table, [twin('SO-50002'), ...ROWS.slice(2).map((r) => r.slice(1))])
    const r = res(anchor)
    expect(r).toEqual({ status: 'pending' })
    expect(r.pin).toBeUndefined()
  })

  it('1행 표의 셀 캡처 성공, 목록을 검색으로 1행으로 줄여도 found', () => {
    const lines = mount(tableHtml(['품목', '규격', '수량', '단가', '금액'], [['볼트', 'M8', '12', '1,200', '14,400']])).querySelector('table')!
    const one = cap(cellAt(lines, 0, 2))
    expect(res(one)).toMatchObject({ status: 'found', element: cellAt(lines, 0, 2) })

    const table = orders()
    const anchor = cap(cellAt(table, 2, QTY))
    setRows(table, [ROWS[2]!])
    expect(res(anchor)).toMatchObject({ status: 'found', element: cellAt(table, 0, QTY) })
  })

  it('같은 이름 두 열 중 왼쪽을 숨김 → 왼쪽 열 댓글은 degraded, 오른쪽 열에 핀 없음', () => {
    const headers = ['주문번호', '품목', '수량', '단가', '수량', '금액']
    const rows = [
      ['SO-60001', '볼트', '10', '1,000', '8', '8,000'],
      ['SO-60002', '너트', '20', '500', '20', '10,000'],
    ]
    const table = orders(rows, headers)
    const left = cap(cellAt(table, 0, 2))
    const right = cap(cellAt(table, 0, 4))
    if (right.target.kind !== 'cell') throw new Error('expected cell')
    expect(right.target.column.header).toBe('수량#2')
    hideColumn(table, 2)
    expect(res(left)).toMatchObject({ status: 'degraded', element: cellAt(table, 0, 0) })
    expect(res(right)).toMatchObject({ status: 'degraded', element: cellAt(table, 0, 0) })
  })

  it('1단계 통과 행이 6개 이상이고 6번째가 1등과 같은 점수 → ambiguous', () => {
    const headers = ['품목', '색상', '사이즈', '창고', '수량', '비고']
    const rows = [
      ['셔츠', '파랑', 'L', 'A동', '10', '정상'],
      ['셔츠', '빨강', 'M', 'A동', '5', '정상'],
      ['셔츠', '파랑', 'S', 'B동', '7', '반품'],
      ['바지', '파랑', 'L', 'B동', '3', '정상'],
      ['셔츠', '검정', 'L', 'A동', '9', '반품'],
      ['셔츠', '파랑', 'M', 'C동', '4', '정상'],
      ['바지', '검정', 'S', 'C동', '2', '반품'],
      ['모자', '흰색', 'F', 'C동', '1', '정상'],
    ]
    const table = orders(rows, headers)
    const anchor = cap(cellAt(table, 0, 4))
    expect(res(anchor).status).toBe('found')
    const sixth = table.tBodies[0]!.rows[5]!
    sixth.cells[2]!.textContent = 'L'
    sixth.cells[3]!.textContent = 'A동'
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
  })

  it('1단계 통과 행이 50개를 넘으면 계산하지 않고 ambiguous', () => {
    const headers = ['거래처코드', '거래처', '품목', '수량', '비고']
    const base = Array.from({ length: 10 }, (_, i) => [`VC${7000 + i}`, `거래처${i}`, `품목${i}`, `${i + 1}`, `메모${i}`])
    const table = orders(base, headers)
    const anchor = cap(cellAt(table, 0, 3))
    if (anchor.target.kind !== 'cell') throw new Error('expected cell')
    expect(anchor.target.row.keyHeaders).toEqual(['거래처코드'])
    const same = Array.from({ length: 55 }, (_, i) => ['VC7000', `다른${i}`, `품목x${i}`, `${i}`, `기타${i}`])
    const other = Array.from({ length: 15 }, (_, i) => [`VC8${100 + i}`, `딴${i}`, `품목y${i}`, `${i}`, `-`])
    setRows(table, [...base, ...same, ...other])
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
  })

  it('식별자 열이 없는 표에서 빈 값·0·순번만 같은 행 → 핀 없음', () => {
    const headers = ['No', '품목', '색상', '사이즈', '할인', '비고', '수량']
    const table = orders(
      [
        ['1', '셔츠', '파랑', 'L', '0', '-', '10'],
        ['2', '바지', '검정', 'M', '5', '반품', '4'],
      ],
      headers,
    )
    const anchor = cap(cellAt(table, 0, 6))
    setRows(table, [
      ['1', '모자', '흰색', 'F', '0', '-', '10'],
      ['2', '장갑', '빨강', 'S', '0', '', '10'],
    ])
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('비교할 열이 2개 미만이면 판정하지 않는다(ambiguous)', () => {
    const table = mount(tableHtml(['품목', '규격', '단가', '수량'], [['볼트', 'M8', '1,200', '12']])).querySelector('table')!
    const anchor = cap(cellAt(table, 0, 3))
    hideColumn(table, 1)
    hideColumn(table, 2)
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
  })

  it('정렬 상태가 바뀌어 헤더 화살표가 달라져도 같은 열 키', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    table.tHead!.rows[0]!.cells[QTY]!.innerHTML = '수량 <button aria-label="정렬">▼</button>'
    table.tHead!.rows[0]!.cells[1]!.textContent = '주문번호 ↑'
    expect(res(anchor)).toMatchObject({ status: 'found', element: cellAt(table, 0, QTY) })
  })

  it('언어 전환 → other-lang', () => {
    localStorage.setItem('i18nextLng', 'ko')
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    expect(anchor.lang).toBe('ko')
    localStorage.setItem('i18nextLng', 'en')
    expect(res(anchor)).toEqual({ status: 'other-lang' })
  })

  it('표가 없는 화면 → missing', () => {
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    table.remove()
    expect(res(anchor)).toEqual({ status: 'missing' })
  })

  it('표가 여럿이면 열 키 Jaccard 1등, 동점이면 landmark', () => {
    const root = mount(`<h3>입고</h3>${tableHtml(H, ROWS)}<h3>출고</h3>${tableHtml(H, ROWS)}`)
    const second = root.querySelectorAll('table')[1]!
    // 두 표가 같아서 행 자체는 표마다 유일하다. 표는 landmark로 고른다
    const result = capture(cellAt(second, 3, QTY), opts)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.anchor.target).toMatchObject({ table: { landmark: '출고', nth: 1 } })
    expect(res(result.anchor).element).toBe(cellAt(second, 3, QTY))
  })
})

describe('cell/row 판정 기준(리뷰 보강)', () => {
  it('식별자 열이 보여도 점수 0.8 미만이면 pending(같은 거래처 코드의 다른 주문)', () => {
    const table = orders(
      [
        ['VC3001', '셔츠', '파랑', 'A동', '정상', '10'],
        ['VC3002', '바지', '검정', 'B동', '반품', '4'],
      ],
      ['거래처코드', '품목', '색상', '창고', '비고', '수량'],
    )
    const anchor = cap(cellAt(table, 0, 5))
    setRows(table, [
      ['VC3001', '셔츠', '빨강', 'C동', '반품', '2'],
      ['VC3002', '바지', '검정', 'B동', '반품', '4'],
    ])
    // 거래처코드 3 + 품목 1 = 4/7
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('식별자 열이 없으면 일치한 열이 3개 이상이어야 한다(2열 일치 1.0 → pending)', () => {
    const table = orders(
      [
        ['셔츠', '파랑', 'L', '10'],
        ['바지', '검정', 'M', '4'],
      ],
      ['품목', '색상', '사이즈', '수량'],
    )
    const anchor = cap(cellAt(table, 0, 3))
    hideColumn(table, 2)
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('식별자 열이 없으면 1등 ≥ 0.9이고 2등과 0.15 이상 차이', () => {
    const headers = [...Array.from({ length: 10 }, (_, i) => `속성${i + 1}`), '수량']
    const row0 = [...Array.from({ length: 10 }, (_, i) => `a${i + 1}`), '5']
    const row1 = [...row0.slice(0, 8), 'x9', 'x10', '7']
    const table = orders([row0, row1], headers)
    const anchor = cap(cellAt(table, 0, 10))
    // 0.9 대 0.8 → 차이 0.1
    cellAt(table, 0, 9).textContent = 'z'
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
    // 혼자 0.8 → 기준 미달
    table.tBodies[0]!.rows[1]!.remove()
    cellAt(table, 0, 8).textContent = 'z'
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('거부권 열이 모두 지금 표에서 정보 없는 열이면 식별자 없는 표의 기준으로 판정(M5)', () => {
    const table = orders(
      [
        ['VC1001', '볼트', '1,200', '12'],
        ['VC1002', '너트', '3,000', '30'],
        ['VC1003', '와셔', '800', '8'],
      ],
      ['거래처코드', '품목', '금액', '수량'],
    )
    const anchor = cap(cellAt(table, 0, 3))
    setRows(table, [
      ['VC1001', '볼트', '1,200', '50'],
      ['VC1001', '너트', '700', '3'],
      ['VC1001', '핀', '100', '1'],
      ['VC1001', '캡', '200', '2'],
      ['VC1001', '링', '300', '4'],
    ])
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('비교할 열이 2개 미만이어도 식별자가 다르면 거부권이 먼저(pending)', () => {
    const table = orders([['SO-80001', '볼트', 'M8', '12']], ['주문번호', '품목', '규격', '수량'])
    const anchor = cap(cellAt(table, 0, 3))
    hideColumn(table, 1)
    hideColumn(table, 2)
    expect(res(anchor)).toEqual({ status: 'ambiguous' })
    cellAt(table, 0, 0).textContent = 'SO-80002'
    expect(res(anchor)).toEqual({ status: 'pending' })
  })

  it('언어는 기본 하위 태그로 비교한다(ko = ko-KR, ko ≠ en-US)', () => {
    localStorage.setItem('i18nextLng', 'ko')
    const table = orders()
    const anchor = cap(cellAt(table, 0, QTY))
    localStorage.setItem('i18nextLng', 'ko-KR')
    expect(res(anchor).status).toBe('found')
    localStorage.setItem('i18nextLng', 'en-US')
    expect(res(anchor)).toEqual({ status: 'other-lang' })
  })

  it('tbody rowspan(묶은 주문 라인)도 열 위치를 맞게 센다', () => {
    const root = mount(`<table><thead><tr><th>주문번호</th><th>품목</th><th>규격</th><th>수량</th></tr></thead><tbody>
      <tr><td rowspan="2">SO-7001</td><td>볼트</td><td>M8</td><td>12</td></tr>
      <tr><td>너트</td><td>M6</td><td>30</td></tr>
      <tr><td rowspan="2">SO-7002</td><td>와셔</td><td>M4</td><td>8</td></tr>
      <tr><td>핀</td><td>M3</td><td>5</td></tr></tbody></table>`)
    const qty = root.querySelectorAll('tbody tr')[1]!.querySelectorAll('td')[2]!
    const anchor = cap(qty)
    if (anchor.target.kind !== 'cell') throw new Error('expected cell')
    expect(anchor.target.column.header).toBe('수량')
    expect(anchor.target.row.keyHeaders).toEqual(['주문번호'])
    expect(res(anchor)).toMatchObject({ status: 'found', element: qty })
  })
})

describe('숨긴 식별자 열(H2)', () => {
  it('저장된 식별자 열을 지금 비교할 수 없으면 pending, 다시 보이면 정상 판정', () => {
    const twin = (id: string) => [id, 'VC1001', '한빛상사', '2024-01-15', '접수', '볼트', '12', '120,000', '급송']
    const others = ROWS.slice(1).map((r) => r.slice(1))
    const table = orders([twin('SO-50001'), ...others], H.slice(1))
    const onId = cap(cellAt(table, 0, 0))
    const onQty = cap(cellAt(table, 0, 6))

    // 원래 주문은 다른 페이지, 쌍둥이만 있는 페이지에서 주문번호 열을 숨김
    setRows(table, [twin('SO-50002'), ...others])
    hideColumn(table, 0)
    expect(res(onId)).toEqual({ status: 'pending' })
    expect(res(onQty)).toEqual({ status: 'pending' })

    // 원래 주문과 쌍둥이가 같이 있어도 주문번호 열이 숨어 있으면 pending
    setRows(table, [twin('SO-50002'), twin('SO-50001'), ...others])
    expect(res(onId)).toEqual({ status: 'pending' })
    expect(res(onQty)).toEqual({ status: 'pending' })

    // 열을 다시 보이면 거부권이 원래 주문만 남긴다
    table.tHead!.rows[0]!.cells[0]!.style.display = ''
    expect(res(onId)).toMatchObject({ status: 'found', element: cellAt(table, 1, 0) })
    expect(res(onQty)).toMatchObject({ status: 'found', element: cellAt(table, 1, 6) })
  })
})

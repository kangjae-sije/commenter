import { describe, expect, it } from 'vitest'
import { capture } from '../src/capture.ts'
import { landmarkOf, similarity } from '../src/dom.ts'
import { resolve } from '../src/resolve.ts'
import { cap, mount, opts } from './helpers.ts'

describe('element 다시 찾기', () => {
  it('버튼 텍스트가 바뀌어도 다른 신호(id, 이름, landmark, path)로 찾는다', () => {
    const root = mount(`<section><h2>주문 정보</h2>
      <button id="save-order" type="button" aria-label="주문 저장">저장</button>
      <button id="cancel" type="button">취소</button></section>`)
    const btn = root.querySelector('#save-order')!
    const anchor = cap(btn)
    btn.textContent = 'Save'
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: btn })
  })

  it('비슷한 버튼이 여럿이면 엉뚱한 핀이 없다', () => {
    const card = (name: string) => `<div class="card"><h3>주문 ${name}</h3><p>상세</p><button>편집</button></div>`
    const root = mount(['A', 'B', 'C'].map(card).join(''))
    const b = root.querySelectorAll('button')[1]!
    const anchor = cap(b)
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: b })
    b.closest('.card')!.remove()
    const r = resolve(anchor, document, opts)
    expect(r.status).not.toBe('found')
    expect(r.element).toBeUndefined()
  })

  it('완전히 같은 버튼 둘은 캡처 때 자기 검사로 거부', () => {
    const root = mount('<div><button>삭제</button></div><div><button>삭제</button></div>')
    expect(capture(root.querySelector('button')!, opts)).toEqual({ ok: false, reason: 'indistinct' })
  })

  it('레이아웃 표(<thead> 없음) 안 요소는 element 후보에 남는다', () => {
    const root = mount('<table><tr><td>검색어</td><td><input name="q"></td><td><button>검색</button></td></tr></table>')
    const btn = root.querySelector('button')!
    const anchor = cap(btn)
    expect(anchor.target.kind).toBe('element')
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: btn })
  })

  it('데이터 표 tbody 안 요소는 element 후보가 아니다', () => {
    const root = mount(`<button class="out">확인</button>
      <table><thead><tr><th>작업</th></tr></thead><tbody><tr><td><button>확인</button></td></tr></tbody></table>`)
    const out = root.querySelector('.out')!
    const anchor = cap(out)
    out.remove()
    expect(resolve(anchor, document, opts).status).toBe('missing')
  })

  it('dialog 안 요소는 제목이 같은 열린 dialog 안에서만, 밖 요소는 dialog 밖에서만 찾는다', () => {
    const root = mount(`<button>저장</button>
      <div role="dialog" aria-modal="true"><h2>주문 수정</h2><button>저장</button></div>`)
    const [page, inDialog] = Array.from(root.querySelectorAll('button'))
    const a = cap(inDialog!)
    expect(a.container).toEqual({ kind: 'dialog', title: '주문 수정' })
    const b = cap(page!)
    expect(b.container).toBeUndefined()
    expect(resolve(a, document, opts).element).toBe(inDialog)
    expect(resolve(b, document, opts).element).toBe(page)
    const dialog = root.querySelector<HTMLElement>('[role=dialog]')!
    dialog.style.display = 'none'
    expect(resolve(a, document, opts).status).toBe('missing')
    dialog.style.display = ''
    dialog.querySelector('h2')!.textContent = '거래처 수정'
    expect(resolve(a, document, opts).status).toBe('missing')
  })

  it('display:none 영역(Activity 셸의 숨은 탭) 요소는 후보에서 빠진다', () => {
    const root = mount(`<div class="pane" id="p1"><h2>주문</h2><button>조회</button></div>
      <div class="pane" id="p2" style="display:none"><h2>주문</h2><button>조회</button></div>`)
    const visible = root.querySelector('#p1 button')!
    const anchor = cap(visible)
    expect(resolve(anchor, document, opts).element).toBe(visible)
    root.querySelector<HTMLElement>('#p1')!.style.display = 'none'
    root.querySelector<HTMLElement>('#p2')!.style.display = ''
    expect(resolve(anchor, document, opts).element).toBe(root.querySelector('#p2 button'))
  })
})

describe('element 판정 기준(리뷰 보강)', () => {
  it('1등 점수가 0.75 미만이면 missing(텍스트만 남은 버튼의 텍스트가 바뀜 → 0.6)', () => {
    const root = mount('<section><h2>주문 정보</h2><button type="button">저장</button></section>')
    const btn = root.querySelector('button')!
    const anchor = cap(btn)
    btn.textContent = '확인'
    expect(resolve(anchor, document, opts)).toEqual({ status: 'missing' })
  })

  it('열 헤더(th) 댓글은 정렬 화살표가 바뀌어도 찾는다', () => {
    const root = mount(`<h2>주문 목록</h2><table><thead><tr><th>주문번호</th><th>거래처</th><th>수량 ▲</th><th>금액</th></tr></thead>
      <tbody><tr><td>SO-1001</td><td>A</td><td>1</td><td>100</td></tr></tbody></table>`)
    const th = root.querySelectorAll('th')[2]!
    const anchor = cap(th)
    th.textContent = '수량 ▼'
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: th })
    th.innerHTML = '수량 <button aria-label="정렬">↑</button>'
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: th })
  })

  it('1단계 상위 20개 경계의 동점 후보도 2단계로 넘긴다', () => {
    const root = mount('<div id="list"><button>편집</button></div>')
    const btn = root.querySelector('button')!
    const anchor = cap(btn)
    // 1단계 점수가 같은 숨은 버튼 21개가 문서 순서로 앞에 온다
    btn.insertAdjacentHTML('beforebegin', '<button style="display:none">편집</button>'.repeat(21))
    expect(resolve(anchor, document, opts)).toMatchObject({ status: 'found', element: btn })
  })
})

describe('다시 찾기 1회 캐시', () => {
  it('제목 탐색 메모는 메모 없이 찾은 결과와 같다(어느 순서로 채워도)', () => {
    const root = mount(`<h1>주문</h1>
      <section><h2>결재</h2><button>a</button><div><button>b</button><button>c</button></div><button>d</button></section>
      <div><div><span><h3>배송</h3></span></div><button>e</button><p>설명</p><button>f</button></div>
      <section><button>g</button><legend>비고</legend><button>h</button><h4></h4><button>i</button></section>`)
    const all = Array.from(root.querySelectorAll('*'))
    const expected = new Map(all.map((el) => [el, landmarkOf(el)]))
    expect(new Set(expected.values()).size).toBeGreaterThan(3)
    for (const order of [all, [...all].reverse()]) {
      const memo = new Map<Element, string | undefined>()
      for (const el of order) expect(landmarkOf(el, memo)).toBe(expected.get(el))
    }
  })

  it('similarity: 정규화 후 같으면 1, 포함이면 0.7, 아니면 토큰 Jaccard, 한쪽만 비면 0(정규화 메모를 거쳐도 같다)', () => {
    for (let i = 0; i < 2; i++) {
      expect(similarity('Save  Order', ' save order')).toBe(1)
      expect(similarity('', '')).toBe(1)
      expect(similarity('저장', '')).toBe(0)
      expect(similarity('주문 저장', '저장')).toBe(0.7)
      expect(similarity('open po-00020', 'print po-00020')).toBeCloseTo(1 / 3)
      expect(similarity('a b c', 'c d')).toBe(0.25)
    }
  })
})

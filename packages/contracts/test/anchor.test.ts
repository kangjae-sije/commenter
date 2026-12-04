import { describe, expect, it } from 'vitest'
import { ANCHOR_LIMITS, AnchorSchema, ThreadQueryRequestSchema, type Anchor } from '../src/index.ts'

const cell: Anchor = {
  v: 1,
  screen: { key: '/orders?tab=open', title: '주문' },
  lang: 'ko',
  scope: 'record',
  target: {
    kind: 'cell',
    table: { headers: ['주문번호', '거래처'], nth: 0 },
    row: { cells: { 주문번호: '0123456789abcdef' }, keyHeaders: ['주문번호'] },
    column: { header: '거래처', index: 1 },
  },
  offset: { x: 0.5, y: 0.5 },
}

const element: Anchor = {
  v: 1,
  screen: { key: '/orders/:id' },
  scope: 'screen',
  container: { kind: 'dialog', title: '주문 수정' },
  target: { kind: 'element', el: { tag: 'button', name: '저장', attrs: { type: 'submit' }, path: ['div', 'button'], sibling: 0 } },
  offset: { x: 0, y: 1 },
}

describe('AnchorSchema', () => {
  it('accepts cell and element anchors', () => {
    expect(AnchorSchema.safeParse(cell).success).toBe(true)
    expect(AnchorSchema.safeParse(element).success).toBe(true)
  })

  it('rejects unknown v, non-hex cell hashes and offsets outside 0..1', () => {
    expect(AnchorSchema.safeParse({ ...cell, v: 2 }).success).toBe(false)
    const badHash = structuredClone(cell) as any
    badHash.target.row.cells.주문번호 = 'plain value'
    expect(AnchorSchema.safeParse(badHash).success).toBe(false)
    expect(AnchorSchema.safeParse({ ...cell, offset: { x: 1.2, y: 0 } }).success).toBe(false)
  })

  it('enforces per-field limits', () => {
    const longText = structuredClone(element) as any
    longText.target.el.text = 'x'.repeat(ANCHOR_LIMITS.text + 1)
    expect(AnchorSchema.safeParse(longText).success).toBe(false)

    const deepPath = structuredClone(element) as any
    deepPath.target.el.path = Array(ANCHOR_LIMITS.path + 1).fill('div')
    expect(AnchorSchema.safeParse(deepPath).success).toBe(false)

    const manyCells = structuredClone(cell) as any
    manyCells.target.row.cells = Object.fromEntries(
      Array.from({ length: ANCHOR_LIMITS.columns + 1 }, (_, i) => [`c${i}`, '0123456789abcdef']),
    )
    expect(AnchorSchema.safeParse(manyCells).success).toBe(false)
  })

  it('rejects anchors over 16KB even when every field is within its own limit', () => {
    const big = structuredClone(cell) as any
    // 60개 열 키 × 80자(한글 3바이트) ≈ headers만 14KB + cells 키 14KB
    const keys = Array.from({ length: ANCHOR_LIMITS.columns }, (_, i) => `${i}`.padEnd(ANCHOR_LIMITS.text, '열'))
    big.target.table.headers = keys
    big.target.row.cells = Object.fromEntries(keys.map((k) => [k, '0123456789abcdef']))
    const bytes = new TextEncoder().encode(JSON.stringify(big)).length
    expect(bytes).toBeGreaterThan(ANCHOR_LIMITS.anchorBytes)
    expect(AnchorSchema.safeParse(big).success).toBe(false)
  })
})

describe('ThreadQueryRequestSchema', () => {
  it('accepts 1..5 screen contexts', () => {
    expect(ThreadQueryRequestSchema.safeParse([{ screenKey: '/' }, { screenKey: '/orders/:id', recordId: '17/3' }]).success).toBe(true)
    expect(ThreadQueryRequestSchema.safeParse([]).success).toBe(false)
    expect(ThreadQueryRequestSchema.safeParse(Array(6).fill({ screenKey: '/' })).success).toBe(false)
  })
})

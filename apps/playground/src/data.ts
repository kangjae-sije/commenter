// Deterministic plain-text synthetic data. No real names.
export type Row = Record<string, string> & { id: string; orderNo: string }
export type Kind = 'select' | 'seq' | 'actions' | 'trunc' | 'input' | 'dropdown'
export interface Col {
  key: string
  en: string
  ko: string
  width: number
  group?: 'ordered' | 'shipped'
  kind?: Kind
  num?: boolean
}
export const GROUPS = {
  ordered: { en: 'Ordered', ko: '주문' },
  shipped: { en: 'Shipped', ko: '출고' },
}

const c = (key: string, en: string, ko: string, width = 120, extra: Partial<Col> = {}): Col => ({
  key, en, ko, width, ...extra,
})

// 30 columns: select, seq, orderNo, 26 data columns, actions (empty header)
export const COLS: Col[] = [
  c('select', 'Select', '선택', 40, { kind: 'select' }),
  c('seq', 'No.', '번호', 56, { kind: 'seq' }),
  c('orderNo', 'Order No', '주문번호', 110),
  c('vendorCode', 'Vendor Code', '거래처 코드'),
  c('vendorName', 'Vendor', '거래처', 140),
  c('status', 'Status', '상태', 90),
  c('orderDate', 'Order Date', '주문일', 100),
  c('dueDate', 'Due Date', '납기일', 100),
  c('qtyOrdered', 'Qty', '수량', 70, { group: 'ordered', num: true }),
  c('amountOrdered', 'Amount', '금액', 90, { group: 'ordered', num: true }),
  c('qtyShipped', 'Qty', '수량', 70, { group: 'shipped', num: true }),
  c('shippedDate', 'Date', '일자', 100, { group: 'shipped' }),
  c('currency', 'Currency', '통화', 80),
  c('size', 'Size', '사이즈', 100),
  c('color', 'Color', '색상', 80),
  c('warehouse', 'Warehouse', '창고', 100),
  c('buyer', 'Buyer', '담당자', 100),
  c('team', 'Team', '팀', 90),
  c('category', 'Category', '분류', 100),
  c('region', 'Region', '지역', 90),
  c('carrier', 'Carrier', '운송사', 100),
  c('tracking', 'Tracking', '운송장', 110),
  c('memo', 'Memo', '메모', 150, { kind: 'trunc' }),
  c('discount', 'Discount', '할인', 80, { num: true }),
  c('tax', 'Tax', '세금', 70, { num: true }),
  c('remark', 'Remark', '비고', 80),
  c('priority', 'Priority', '우선순위', 100, { kind: 'dropdown' }),
  c('note', 'Note', '노트', 130, { kind: 'input' }),
  c('channel', 'Channel', '채널', 90),
  c('actions', 'Actions', '작업', 80, { kind: 'actions' }),
]
export const PRIORITIES = ['Low', 'Normal', 'High']
export const STATUSES = ['Open', 'Packed', 'Shipped', 'Closed']

export const lang = () => (localStorage.getItem('i18nextLng') ?? 'en').startsWith('ko') ? 'ko' : 'en'
export const label = (x: { en: string; ko: string }) => x[lang()]
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['alpha', 'bravo', 'cargo', 'delta', 'echo', 'frame', 'gamma', 'harbor', 'index', 'joint', 'kilo', 'lumen', 'mango', 'noble', 'orbit', 'pilot']
const NAMES = ['Ari Lee', 'Bo Park', 'Cy Kim', 'Dee Han', 'Eli Cho', 'Fay Yoon']

function gen(i: number): Row {
  const r = rng(i * 7919 + 13)
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)] as T
  const num = (lo: number, hi: number) => String(lo + Math.floor(r() * (hi - lo + 1)))
  const date = () => `2026-${String(1 + Math.floor(r() * 12)).padStart(2, '0')}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`
  const sparse = () => (r() < 0.7 ? pick(['', '0', '-']) : num(1, 99))
  const vc = `V${num(100, 139)}`
  const memo = Array.from({ length: 6 + Math.floor(r() * 8) }, () => pick(WORDS)).join(' ')
  return {
    id: String(i),
    orderNo: `PO-${String(i).padStart(5, '0')}`,
    vendorCode: vc,
    vendorName: `Vendor ${vc.slice(1)}`,
    status: pick(STATUSES),
    orderDate: date(),
    dueDate: date(),
    qtyOrdered: num(1, 500),
    amountOrdered: num(1000, 99999),
    qtyShipped: num(0, 500),
    shippedDate: date(),
    currency: pick(['USD', 'EUR', 'KRW']),
    size: `${pick(['S', 'M', 'L', 'XL'])} ${num(10, 90)}x${num(10, 90)}`,
    color: pick(['red', 'blue', 'green', 'black', 'white']),
    warehouse: `WH-${num(1, 9)}`,
    buyer: pick(NAMES),
    team: `Team ${pick(['A', 'B', 'C'])}`,
    category: pick(['parts', 'tools', 'fabric', 'paper', 'boxes']),
    region: pick(['north', 'south', 'east', 'west']),
    carrier: pick(['CarrierX', 'CarrierY', 'CarrierZ']),
    tracking: `TRK${num(100000, 999999)}`,
    memo,
    discount: sparse(),
    tax: sparse(),
    remark: sparse(),
    priority: pick(PRIORITIES),
    note: r() < 0.3 ? pick(WORDS) : '',
    channel: pick(['web', 'edi', 'phone']),
  }
}

const cache = new Map<number, Row[]>()
export function getRows(n: number): Row[] {
  let rows = cache.get(n)
  if (rows) return rows
  const out = Array.from({ length: n }, (_, k) => gen(k + 1))
  const at = (i: number) => out[i - 1]
  // identical rows: row 6 == row 5 (including order number)
  if (n >= 6) out[5] = { ...at(5)!, id: '6' }
  // twin: row 70 == row 10 except order number (different page): 28 of 30 columns equal (No. and Order No differ)
  if (n >= 70) out[69] = { ...at(10)!, id: '70', orderNo: 'PO-00070' }
  // same vendor: row 150 equals row 30 on exactly 16 of the 26 data columns (vendor code first); order number and
  // the other 10 data columns differ. Those 10 come from the first generated row whose values all differ from row 30's.
  if (n >= 150) {
    const src = at(30)!
    const data = COLS.slice(3, -1).map((x) => x.key) // the 26 data columns between Order No and actions
    const rest = data.slice(16)
    let alt = at(150)!
    for (let s = 1; rest.some((k) => alt[k] === src[k]); s++) alt = gen(150 + s * 1000)
    out[149] = { ...alt, id: '150', orderNo: 'PO-00150', ...Object.fromEntries(data.slice(0, 16).map((k) => [k, src[k] ?? ''])) }
  }
  rows = out
  cache.set(n, rows)
  return rows
}

export const ORDER_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const ORDER_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export function uuidFor(id: string): string {
  if (id === '1') return ORDER_A
  if (id === '2') return ORDER_B
  const r = rng(Number(id) * 31 + 7)
  const h = (k: number) => Array.from({ length: k }, () => Math.floor(r() * 16).toString(16)).join('')
  return `${h(8)}-${h(4)}-4${h(3)}-8${h(3)}-${h(12)}`
}

export function recordFor(id: string) {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const r = rng(h)
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)] as T
  return {
    orderNo: `PO-${10000 + Math.floor(r() * 89999)}`,
    vendor: `Vendor ${100 + Math.floor(r() * 40)}`,
    status: pick(STATUSES),
    buyer: pick(NAMES),
    lines: Array.from({ length: 5 }, (_, k) => ({
      n: k + 1,
      item: `${pick(WORDS)} ${pick(WORDS)}`,
      qty: 1 + Math.floor(r() * 90),
      price: 10 + Math.floor(r() * 990),
    })),
  }
}

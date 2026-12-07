import { COLS, esc, getRows, PRIORITIES, type Col, type Row } from '../data.ts'

// window.CommenterAnchor from packages/anchor/dist/anchor.console.js
type Anchor = any
type Scenario = { title: string; html: string; prepare(A: Anchor): string; run(A: Anchor): Promise<string> }
type Tracked = { id: string; anchor: unknown }

const KEY = 'bench-hmac-key'
const SAMPLES = 50
const WARMUP = 3

// ?bench=1: T8, one resolve over a large table. &mode=cell|element: the design's performance target, full engine passes.
// A spinner animates on the main thread (rAF) in every mode.
export function mountBench(root: HTMLElement, q: URLSearchParams) {
  const mode = q.get('mode')
  const sc = mode === 'cell' ? cellPasses(root) : mode === 'element' ? elementPasses(root) : singleResolve(root, Number(q.get('n')) || 2000)
  root.innerHTML = `<div class="screen bench"><h1>Bench: ${sc.title}</h1>
    <div class="spinner" data-testid="spinner"></div>
    <p data-testid="bench-status">loading /anchor.console.js ...</p>
    <button data-testid="bench-run" disabled>Run</button>
    <pre data-testid="bench-out"></pre>
    <div class="table-scroll tall">${sc.html}</div></div>`
  const $ = (s: string) => root.querySelector<HTMLElement>(s)!
  const status = $('[data-testid=bench-status]')
  const run = $('[data-testid=bench-run]') as HTMLButtonElement

  const spin = $('.spinner')
  let deg = 0
  const tick = () => { spin.style.transform = `rotate(${(deg += 6)}deg)`; requestAnimationFrame(tick) }
  tick()

  const s = document.createElement('script')
  s.src = '/anchor.console.js'
  s.onerror = () => { status.textContent = 'build anchor first: pnpm --filter @commenter/anchor build' }
  s.onload = () => {
    if (!(window as any).CommenterAnchor) { status.textContent = 'build anchor first: pnpm --filter @commenter/anchor build (global CommenterAnchor missing)'; return }
    status.textContent = sc.prepare((window as any).CommenterAnchor)
    run.disabled = false
  }
  document.head.append(s)

  run.onclick = async () => {
    run.disabled = true
    $('[data-testid=bench-out]').textContent = await sc.run((window as any).CommenterAnchor)
    run.disabled = false
  }
}

const pct = (ts: number[]) => {
  const s = [...ts].sort((a, b) => a - b)
  const p = (x: number) => s[Math.min(s.length - 1, Math.floor(s.length * x))]!
  return { p50: p(0.5), p95: p(0.95), max: s.at(-1)! }
}
const f2 = (n: number) => n.toFixed(2)

function singleResolve(root: HTMLElement, n: number): Scenario {
  const cols = COLS.filter((c) => !c.kind || c.kind === 'trunc')
  return {
    title: 'anchor resolve',
    html: `<table class="erp"><thead><tr>${cols.map((c) => `<th>${esc(c.en)}</th>`).join('')}</tr></thead>
      <tbody>${getRows(n).map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c.key] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
    prepare: () => `ready: ${n} rows x ${cols.length} cols`,
    async run(A) {
      const opts = { hmacKey: KEY }
      const target = root.querySelector(`tbody tr:nth-child(${Math.min(1000, n)}) td:nth-child(6)`)!
      const cap = A.capture(target, opts)
      const anchor = cap?.anchor ?? cap
      for (let i = 0; i < WARMUP; i++) await A.resolve(anchor, document, opts)
      const ts: number[] = []
      let res: any
      for (let i = 0; i < SAMPLES; i++) {
        const t0 = performance.now()
        res = await A.resolve(anchor, document, opts)
        ts.push(performance.now() - t0)
        await new Promise((r) => setTimeout(r))
      }
      const p = pct(ts)
      // 시간만 재면 빠른 missing도 통과로 보이므로 결과가 원래 셀인지 같이 보여준다
      const hit = `capture=${cap?.ok === false ? cap.reason : 'ok'} status=${res?.status} sameCell=${res?.element === target}`
      return `resolve x${ts.length}: p50=${f2(p.p50)}ms p95=${f2(p.p95)}ms max=${f2(p.max)}ms ${hit}`
    },
  }
}

/**
 * One full re-resolve pass = the engine's debounced setTimeout task that ends in onChange. mutate() triggers each sampled
 * pass. The spinner's style writes also trigger passes (every 500ms, max wait); those are not sampled.
 * Result: text for the page and window.benchResult for e2e/perf.spec.ts.
 */
async function measurePasses(A: Anchor, mode: string, threads: Tracked[], mutate: (i: number) => void, info: string): Promise<string> {
  const realSetTimeout = window.setTimeout
  let emitted = false
  let waiter: ((ms: number) => void) | undefined
  window.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    realSetTimeout(() => {
      emitted = false
      const t0 = performance.now()
      fn(...args)
      const took = performance.now() - t0
      if (!emitted || !waiter) return
      const w = waiter
      waiter = undefined
      w(took)
    }, ms)) as unknown as typeof window.setTimeout

  let latest: ReadonlyMap<string, { status: string }> = new Map()
  // bytes, not the string: a fresh HMAC memo, so the first pass (track) is cold
  const engine = A.createAnchorEngine({ hmacKey: new TextEncoder().encode(KEY) })
  engine.onChange((r: typeof latest) => { emitted = true; latest = r })
  engine.attach(window)
  const t0 = performance.now()
  engine.track(threads)
  const cold = performance.now() - t0

  const ts: number[] = []
  const foundPerPass = new Set<number>()
  const count = () => {
    const out: Record<string, number> = {}
    for (const r of latest.values()) out[r.status] = (out[r.status] ?? 0) + 1
    return out
  }
  try {
    for (let i = 0; i < WARMUP + SAMPLES; i++) {
      const pass = new Promise<number>((r) => (waiter = r))
      mutate(i)
      const took = await pass
      if (i < WARMUP) continue
      ts.push(took)
      foundPerPass.add(count().found ?? 0)
    }
  } finally {
    engine.detach()
    window.setTimeout = realSetTimeout
  }
  const p = pct(ts)
  const statuses = count()
  ;(window as any).benchResult = { mode, samples: ts.length, ...p, cold, statuses, threads: threads.length, foundStable: foundPerPass.size === 1 }
  const st = Object.entries(statuses).map(([k, v]) => `${k}=${v}`).join(' ')
  return `${mode} pass x${ts.length}: p50=${f2(p.p50)}ms p95=${f2(p.p95)}ms max=${f2(p.max)}ms cold=${f2(cold)}ms | ${threads.length} threads: ${st} (found same every pass: ${foundPerPass.size === 1}) | ${info}`
}

const td = (c: Col, r: Row, seq: number): string => {
  const v = r[c.key] ?? ''
  switch (c.kind) {
    case 'select': return '<td><input type="checkbox" aria-label="select row"></td>'
    case 'seq': return `<td>${seq}</td>`
    case 'actions': return '<td><button type="button">Open</button></td>'
    case 'trunc': return `<td><span class="trunc" data-tooltip-content="${esc(v)}">${esc(v.slice(0, 18))}…</span></td>`
    case 'input': return `<td><input type="text" value="${esc(v)}"></td>`
    case 'dropdown': return `<td><select>${PRIORITIES.map((p) => `<option${p === v ? ' selected' : ''}>${p}</option>`).join('')}</select></td>`
    default: return `<td>${esc(v)}</td>`
  }
}
const th = (c: Col) => `<th>${c.kind === 'select' ? '<input type="checkbox" aria-label="select all">' : c.kind === 'actions' ? '' : esc(c.en)}</th>`

/** 150 cell threads over a 500 x 30 table: 120 found, 30 pending (captured on rows that are then removed). */
function cellPasses(root: HTMLElement): Scenario {
  const ROWS = 500
  const FOUND = 120
  const PENDING = 30
  const threads: Tracked[] = []
  let failed = 0
  return {
    title: `${FOUND + PENDING} cell threads, ${ROWS} rows x ${COLS.length} cols`,
    html: `<table class="erp"><thead><tr>${COLS.map(th).join('')}</tr></thead>
      <tbody>${getRows(ROWS + PENDING).map((r, i) => `<tr>${COLS.map((c) => td(c, r, i + 1)).join('')}</tr>`).join('')}</tbody></table>`,
    prepare(A) {
      const tbody = root.querySelector('tbody')!
      const data = COLS.flatMap((c, i) => (c.kind === 'select' || c.kind === 'seq' || c.kind === 'actions' ? [] : [i]))
      const take = (from: number, to: number, step: number, want: number) => {
        for (let r = from, got = 0; got < want && r < to; r += step) {
          const cap = A.capture(tbody.rows[r]!.cells[data[r % data.length]!]!, { hmacKey: KEY })
          if (!cap.ok) { failed++; continue }
          threads.push({ id: `c${threads.length}`, anchor: cap.anchor })
          got++
        }
      }
      take(0, ROWS, 4, FOUND)
      take(ROWS, ROWS + PENDING, 1, PENDING)
      for (const tr of Array.from(tbody.rows).slice(ROWS)) tr.remove() // table still there, rows gone: pending
      return `ready: ${threads.length} threads (capture failed ${failed}), ${tbody.rows.length} rows x ${COLS.length} cols`
    },
    // a row selection highlight: a tbody mutation, so every found cell thread is re-checked and every pending one retried
    run: (A) => measurePasses(A, 'cell', threads, (i) => root.querySelector('tbody')!.rows[(i * 37) % ROWS]!.classList.toggle('selected'),
      `${root.querySelector('tbody')!.rows.length} rows x ${COLS.length} cols, capture failed ${failed}`),
  }
}

/** 50 element threads over 2,000 same-tag candidates outside any tbody: 40 found, 10 missing (captured, then removed). */
function elementPasses(root: HTMLElement): Scenario {
  const N = 2000
  const FOUND = 40
  const MISSING = 10
  const PER = 50
  const VERBS = ['Open', 'Print', 'Copy', 'Approve', 'Hold']
  const total = N + MISSING
  const threads: Tracked[] = []
  let failed = 0
  const button = (n: number) => `<button type="button">${VERBS[n % VERBS.length]} PO-${String(n).padStart(5, '0')}</button>`
  return {
    title: `${FOUND + MISSING} element threads, ${N} button candidates`,
    html: Array.from({ length: Math.ceil(total / PER) }, (_, s) =>
      `<section class="cards"><h3>Vendor ${100 + s}</h3>${Array.from({ length: Math.min(PER, total - s * PER) }, (_, k) => button(s * PER + k + 1)).join('')}</section>`).join(''),
    prepare(A) {
      const list = Array.from(root.querySelectorAll('.cards button'))
      const step = Math.floor(total / (FOUND + MISSING))
      const picked = Array.from({ length: FOUND + MISSING }, (_, i) => list[i * step + step / 2]!)
      for (const el of picked) {
        const cap = A.capture(el, { hmacKey: KEY })
        if (!cap.ok) { failed++; continue }
        threads.push({ id: `e${threads.length}`, anchor: cap.anchor })
      }
      picked.forEach((el, i) => i % ((FOUND + MISSING) / MISSING) === 0 && el.remove()) // every 5th: missing
      return `ready: ${threads.length} threads (capture failed ${failed}), ${root.querySelectorAll('.cards button').length} candidates`
    },
    // an "active" state on one card button: any DOM change re-resolves every element thread
    run: (A) => {
      const list = Array.from(root.querySelectorAll('.cards button'))
      return measurePasses(A, 'element', threads, (i) => list[(i * 37) % list.length]!.classList.toggle('active'),
        `${document.getElementsByTagName('button').length} buttons in document (${list.length} cards + Run), capture failed ${failed}`)
    },
  }
}

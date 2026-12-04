import { COLS, esc, getRows } from '../data.ts'

// T8: resolve-time measurement over a large table with a spinner animating (main-thread rAF).
export function mountBench(root: HTMLElement, q: URLSearchParams) {
  const n = Number(q.get('n')) || 2000
  const cols = COLS.filter((c) => !c.kind || c.kind === 'trunc')
  root.innerHTML = `<div class="screen bench"><h1>Bench: anchor resolve</h1>
    <div class="spinner" data-testid="spinner"></div>
    <p data-testid="bench-status">loading /anchor.console.js ...</p>
    <button data-testid="bench-run" disabled>Run</button>
    <pre data-testid="bench-out"></pre>
    <div class="table-scroll tall"><table class="erp"><thead><tr>${cols.map((c) => `<th>${esc(c.en)}</th>`).join('')}</tr></thead>
    <tbody>${getRows(n).map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c.key] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`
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
    status.textContent = `ready: ${n} rows x ${cols.length} cols`
    run.disabled = false
  }
  document.head.append(s)

  run.onclick = async () => {
    const A = (window as any).CommenterAnchor
    const opts = { hmacKey: 'bench-hmac-key' }
    const target = root.querySelector(`tbody tr:nth-child(${Math.min(1000, n)}) td:nth-child(6)`)!
    const cap = A.capture(target, opts)
    const anchor = cap?.anchor ?? cap
    for (let i = 0; i < 3; i++) await A.resolve(anchor, document, opts) // warm-up
    const ts: number[] = []
    let res: any
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now()
      res = await A.resolve(anchor, document, opts)
      ts.push(performance.now() - t0)
      await new Promise((r) => setTimeout(r))
    }
    ts.sort((a, b) => a - b)
    const p = (x: number) => ts[Math.min(ts.length - 1, Math.floor(ts.length * x))]!.toFixed(2)
    // 시간만 재면 빠른 missing도 통과로 보이므로 결과가 원래 셀인지 같이 보여준다
    const hit = `capture=${cap?.ok === false ? cap.reason : 'ok'} status=${res?.status} sameCell=${res?.element === target}`
    $('[data-testid=bench-out]').textContent = `resolve x${ts.length}: p50=${p(0.5)}ms p95=${p(0.95)}ms max=${ts.at(-1)!.toFixed(2)}ms ${hit}`
  }
}

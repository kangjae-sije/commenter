import { COLS, GROUPS, PRIORITIES, STATUSES, esc, getRows, label, lang, recordFor, uuidFor, type Row } from './data.ts'

export interface Nav {
  push(path: string): void
  back(): void
  canBack(): boolean
}

const cleanups = new WeakMap<HTMLElement, () => void>()

export function renderScreen(el: HTMLElement, path: string, nav: Nav) {
  cleanups.get(el)?.()
  el.replaceChildren()
  const u = new URL(path, location.origin)
  const m = u.pathname.match(/^\/orders\/([^/]+)(?:\/lines\/([^/]+))?\/?$/)
  const off = m?.[2] ? line(el, m[1]!, m[2], nav) : m ? detail(el, m[1]!, nav) : list(el, u.searchParams, nav)
  cleanups.set(el, off)
}

const PAGE = 20
const T = {
  title: { en: 'Sales Orders', ko: '판매 주문' },
  cols: { en: 'Columns', ko: '열' },
  change: { en: 'Change cell value', ko: '셀 값 바꾸기' },
  panel: { en: 'Side panel', ko: '사이드 패널' },
  dropdown: { en: 'Dropdown', ko: '드롭다운' },
  open: { en: 'Open', ko: '열기' },
  search: { en: 'Search order no', ko: '주문번호 검색' },
}
const tt = (k: keyof typeof T) => label(T[k])

function list(el: HTMLElement, q: URLSearchParams, nav: Nav): () => void {
  const pages = q.get('mode') === 'pages'
  const flat = q.get('flat') === '1' // one header row: the two "Qty" columns get the same label
  const all = getRows(Number(q.get('n')) || 200)
  let sort: { key: string; dir: 1 | -1 } | null = null
  let search = ''
  const cols = COLS.map((x) => ({ ...x, hidden: false, w: x.width }))
  type C = (typeof cols)[number]
  let page = 1
  let shown = PAGE
  const offs: Array<() => void> = []

  el.innerHTML = `
    <div class="screen list">
      <h1 data-i18n="title"></h1>
      <div class="toolbar">
        <button data-act="cols" data-testid="cols-btn"></button>
        <button data-act="lang" data-testid="lang-btn"></button>
        <button data-act="change" data-testid="change-cell"></button>
        <button data-act="panel" data-testid="panel-btn"></button>
        <span class="dd"><button data-act="dd" data-testid="dd-btn"></button>
          <ul class="dd-menu" hidden><li>Alpha</li><li>Bravo</li><li>Charlie</li></ul></span>
        <span data-testid="dd-picked"></span>
        <input type="search" data-testid="search">
      </div>
      <div class="colmenu" hidden></div>
      <div class="table-scroll"><table class="erp"><colgroup></colgroup><thead></thead><tbody></tbody></table></div>
      <div class="pager"></div>
      <aside class="side-panel" hidden><h2>Side panel</h2><p>Closes on outside click (document capture).</p><button>Inside button</button></aside>
      <h2>Native grid</h2>
      <div role="grid" aria-label="Native grid example" class="grid" data-testid="native-grid"></div>
    </div>`
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!
  const table = $<HTMLTableElement>('table')
  const scroll = $('.table-scroll')
  const menu = $('.colmenu')
  const panel = $('.side-panel')
  const ddMenu = $('.dd-menu')

  const sorted = () => {
    const rows = search ? all.filter((r) => r.orderNo.toLowerCase().includes(search)) : all
    if (!sort) return rows
    const { key, dir } = sort
    const num = COLS.find((x) => x.key === key)?.num
    return [...rows].sort((a, b) => {
      const x = a[key] ?? '', y = b[key] ?? ''
      return dir * (num ? Number(x || 0) - Number(y || 0) : x.localeCompare(y))
    })
  }
  const view = () => {
    const s = sorted()
    return pages ? s.slice((page - 1) * PAGE, page * PAGE).map((r, i) => [r, (page - 1) * PAGE + i + 1] as const)
      : s.slice(0, shown).map((r, i) => [r, i + 1] as const)
  }

  const cell = (c: C, r: Row, seq: number) => {
    const v = r[c.key] ?? ''
    switch (c.kind) {
      case 'select': return '<td><input type="checkbox" aria-label="select row"></td>'
      case 'seq': return `<td>${seq}</td>`
      case 'actions': return `<td><button data-open="${r.id}">${tt('open')}</button></td>`
      case 'trunc': return `<td><span class="trunc" data-tooltip-content="${esc(v)}">${esc(v.slice(0, 18))}…</span></td>`
      case 'input': return `<td><input type="text" class="cell-input" value="${esc(v)}"></td>`
      case 'dropdown': return `<td><select class="cell-select">${PRIORITIES.map((p) => `<option${p === v ? ' selected' : ''}>${p}</option>`).join('')}</select></td>`
      default: return `<td>${esc(v)}</td>`
    }
  }
  const rowsHtml = (rs: ReadonlyArray<readonly [Row, number]>) => {
    const vis = cols.filter((x) => !x.hidden)
    return rs.map(([r, seq]) => `<tr data-row-id="${r.id}">${vis.map((x) => cell(x, r, seq)).join('')}</tr>`).join('')
  }
  const renderBody = () => { table.tBodies[0]!.innerHTML = rowsHtml(view()) }

  const head = () => {
    const vis = cols.filter((x) => !x.hidden)
    const grouped = !flat && vis.some((x) => x.group)
    const arrow = (x: C) => (sort?.key === x.key ? (sort.dir === 1 ? '▲' : '▼') : '↕')
    const inner = (x: C) =>
      x.kind === 'select' ? '<input type="checkbox" class="select-all" aria-label="select all">'
        : x.kind === 'actions' ? ''
          : `<span class="label">${esc(label(x))}</span>` +
            (x.kind === 'seq' ? '' : `<button class="sort-btn" data-sort="${x.key}"><span class="sort-arrow">${arrow(x)}</span></button>`) +
            '<span class="resize" data-resize="' + x.key + '"></span>'
    const th = (x: C, span = '') => `<th data-col-key="${x.key}"${span}>${inner(x)}</th>`
    let r1 = ''
    let r2 = ''
    for (let i = 0; i < vis.length; ) {
      const x = vis[i]!
      if (!x.group || !grouped) { r1 += th(x, grouped ? ' rowspan="2"' : ''); i++; continue }
      let j = i
      while (vis[j]?.group === x.group) { r2 += th(vis[j]!); j++ }
      r1 += `<th colspan="${j - i}" class="group">${label(GROUPS[x.group])}</th>`
      i = j
    }
    table.tHead!.innerHTML = `<tr>${r1}</tr>${grouped ? `<tr>${r2}</tr>` : ''}`
    table.querySelector('colgroup')!.innerHTML = vis.map((x) => `<col data-col-key="${x.key}" style="width:${x.w}px">`).join('')
    table.style.width = `${vis.reduce((s, x) => s + x.w, 0)}px`
  }

  const pager = () => {
    const total = Math.max(1, Math.ceil(sorted().length / PAGE))
    const from = Math.max(1, Math.min(page - 4, total - 9))
    const nums = Array.from({ length: Math.min(10, total) }, (_, i) => from + i)
    $('.pager').innerHTML = pages
      ? `<button data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>&lt;</button>` +
        nums.map((p) => `<button data-page="${p}"${p === page ? ' class="cur" aria-current="page"' : ''}>${p}</button>`).join('') +
        `<button data-page="${page + 1}" ${page >= total ? 'disabled' : ''}>&gt;</button>`
      : ''
  }

  const colMenu = () => {
    menu.innerHTML = cols.map((x) => `<div class="cm-row"><label><input type="checkbox" data-act="toggle" data-key="${x.key}"${x.hidden ? '' : ' checked'}> ${esc(label(x))}${x.group ? ` (${label(GROUPS[x.group])})` : ''}</label>
      <button data-act="left" data-key="${x.key}">◀</button><button data-act="right" data-key="${x.key}">▶</button>
      <button data-act="wider" data-key="${x.key}">+</button><button data-act="narrower" data-key="${x.key}">-</button></div>`).join('')
  }

  const grid = () => {
    const rs = all.slice(0, 4)
    $('.grid').innerHTML = `<div role="row">${['Order No', 'Vendor', 'Status', 'Qty'].map((h) => `<div role="columnheader">${h}</div>`).join('')}</div>` +
      rs.map((r) => `<div role="row">${[r.orderNo, r.vendorName, r.status, r.qtyOrdered].map((v) => `<div role="gridcell">${esc(v ?? '')}</div>`).join('')}</div>`).join('')
  }

  const i18n = () => {
    el.querySelectorAll<HTMLElement>('[data-i18n]').forEach((n) => { n.textContent = label(T.title) })
    el.querySelector('[data-act=cols]')!.textContent = tt('cols')
    el.querySelector('[data-act=lang]')!.textContent = lang() === 'ko' ? 'KO → EN' : 'EN → KO'
    el.querySelector('[data-act=change]')!.textContent = tt('change')
    el.querySelector('[data-act=panel]')!.textContent = tt('panel')
    el.querySelector('[data-act=dd]')!.textContent = tt('dropdown')
    const box = el.querySelector<HTMLInputElement>('[data-testid=search]')!
    box.placeholder = box.ariaLabel = tt('search')
  }
  const full = () => { i18n(); head(); renderBody(); pager(); colMenu(); grid() }
  full()

  // side panel: closes on outside click via document capture and stops propagation (GT behaviour)
  const outsidePanel = (e: Event) => {
    if (panel.contains(e.target as Node)) return
    e.stopPropagation()
    panel.hidden = true
    document.removeEventListener('click', outsidePanel, true)
  }
  // dropdown: closes on document mousedown outside
  const outsideDd = (e: Event) => {
    if ((e.target as HTMLElement).closest('.dd')) return
    ddMenu.hidden = true
    document.removeEventListener('mousedown', outsideDd)
  }
  offs.push(() => { document.removeEventListener('click', outsidePanel, true); document.removeEventListener('mousedown', outsideDd) })

  const swap = (key: string, d: number) => {
    const i = cols.findIndex((x) => x.key === key)
    const j = i + d
    if (j < 0 || j >= cols.length) return
    ;[cols[i], cols[j]] = [cols[j]!, cols[i]!]
  }

  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-sort],[data-page],[data-open],.dd-menu li')
    if (!t) return
    const { act, key, sort: sk, page: pg, open } = t.dataset
    if (t.matches('.dd-menu li')) { $('[data-testid=dd-picked]').textContent = `picked: ${t.textContent}`; ddMenu.hidden = true; return }
    if (open) return nav.push(`/orders/${uuidFor(open)}`)
    if (pg) { page = Number(pg); renderBody(); pager(); scroll.scrollTop = 0; return }
    if (sk) {
      sort = sort?.key !== sk ? { key: sk, dir: 1 } : sort.dir === 1 ? { key: sk, dir: -1 } : null
      shown = PAGE; page = 1; scroll.scrollTop = 0
      head(); renderBody(); pager(); return
    }
    switch (act) {
      case 'cols': menu.hidden = !menu.hidden; break
      case 'lang': localStorage.setItem('i18nextLng', lang() === 'ko' ? 'en' : 'ko'); window.dispatchEvent(new Event('pg-lang')); break
      case 'change': {
        const r = all[0]!
        r.status = STATUSES[(STATUSES.indexOf(r.status ?? '') + 1) % STATUSES.length]!
        r.qtyOrdered = String(Number(r.qtyOrdered) + 1)
        renderBody(); break
      }
      case 'panel': panel.hidden = false; document.addEventListener('click', outsidePanel, true); break
      case 'dd': ddMenu.hidden = false; document.addEventListener('mousedown', outsideDd); break
      case 'toggle': cols.find((x) => x.key === key)!.hidden = !(t as HTMLInputElement).checked; head(); renderBody(); break
      case 'left': case 'right': swap(key!, act === 'left' ? -1 : 1); head(); renderBody(); colMenu(); break
      case 'wider': case 'narrower': { const x = cols.find((c2) => c2.key === key)!; x.w = Math.max(30, x.w + (act === 'wider' ? 30 : -30)); head(); break }
    }
  })

  // search: filters by order number, rows are replaced
  el.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement
    if (!t.matches('[data-testid=search]')) return
    search = t.value.trim().toLowerCase()
    shown = PAGE; page = 1; scroll.scrollTop = 0
    renderBody(); pager()
  })

  // drag-resize
  el.addEventListener('mousedown', (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>('[data-resize]')
    if (!h) return
    e.preventDefault()
    const x = cols.find((c2) => c2.key === h.dataset.resize)!
    const x0 = e.clientX, w0 = x.w
    const move = (ev: MouseEvent) => { x.w = Math.max(30, w0 + ev.clientX - x0); head() }
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up) }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', up)
  })

  // infinite scroll: append rows without touching existing nodes
  scroll.addEventListener('scroll', () => {
    if (pages || shown >= all.length || scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 100) return
    const s = sorted().slice(shown, shown + PAGE).map((r, i) => [r, shown + i + 1] as const)
    shown += PAGE
    table.tBodies[0]!.insertAdjacentHTML('beforeend', rowsHtml(s))
  })

  const onLang = () => full()
  window.addEventListener('pg-lang', onLang)
  offs.push(() => window.removeEventListener('pg-lang', onLang))
  return () => offs.forEach((f) => f())
}

function openModal() {
  const portal = document.getElementById('portal')!
  const close = () => { portal.replaceChildren(); document.removeEventListener('keydown', onKey) }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
  portal.innerHTML = `<div class="backdrop" data-testid="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <h1 id="modal-title">Shipping address</h1>
    <label>Street <input type="text"></label><label>City <input type="text"></label>
    <button data-close>Close</button></div></div>`
  portal.firstElementChild!.addEventListener('click', (e) => {
    if (e.target === e.currentTarget || (e.target as HTMLElement).closest('[data-close]')) close()
  })
  document.addEventListener('keydown', onKey)
  return close
}

function detail(el: HTMLElement, id: string, nav: Nav): () => void {
  const r = recordFor(id)
  el.innerHTML = `<div class="screen detail">
    <div class="toolbar"><button data-act="back" ${nav.canBack() ? '' : 'disabled'}>Back</button>
      <button data-act="modal" data-testid="open-modal">Edit shipping address</button></div>
    <h1>Order ${r.orderNo}</h1>
    <table class="layout"><tr><td><label>Order No <input type="text" value="${r.orderNo}"></label></td>
      <td><label>Vendor <input type="text" value="${r.vendor}"></label></td></tr>
      <tr><td><label>Status <input type="text" value="${r.status}"></label></td>
      <td><label>Buyer <input type="text" value="${r.buyer}"></label></td></tr></table>
    <h2>Order lines</h2>
    <table class="erp lines"><thead><tr><th>Line</th><th>Item</th><th>Qty</th><th>Price</th><th></th></tr></thead>
      <tbody>${r.lines.map((l) => `<tr><td>${l.n}</td><td>${esc(l.item)}</td><td>${l.qty}</td><td>${l.price}</td><td><button data-line="${l.n}">Open</button></td></tr>`).join('')}</tbody></table></div>`
  let close: (() => void) | undefined
  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-line]')
    if (t?.dataset.line) nav.push(`/orders/${id}/lines/${t.dataset.line}`)
    else if (t?.dataset.act === 'back') nav.back()
    else if (t?.dataset.act === 'modal') close = openModal()
  })
  return () => close?.()
}

function line(el: HTMLElement, id: string, n: string, nav: Nav): () => void {
  const r = recordFor(id)
  const k = Number(n) || 1
  const l = r.lines[(k - 1) % r.lines.length]!
  el.innerHTML = `<div class="screen line"><div class="toolbar"><button data-act="back" ${nav.canBack() ? '' : 'disabled'}>Back</button>
    <button data-to="${Math.max(1, k - 1)}">Prev line</button><button data-to="${k + 1}">Next line</button></div>
    <h1>Order ${r.orderNo} line ${k}</h1>
    <label>Item <input type="text" value="${esc(l.item)}"></label>
    <label>Qty <input type="text" value="${l.qty}"></label></div>`
  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-to]')
    if (t?.dataset.to) nav.push(`/orders/${id}/lines/${t.dataset.to}`)
    else if (t?.dataset.act === 'back') nav.back()
  })
  return () => {}
}

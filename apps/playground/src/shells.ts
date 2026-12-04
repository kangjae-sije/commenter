import { ORDER_A, ORDER_B } from './data.ts'
import { renderScreen, type Nav } from './screens.ts'

const LIST = '/order/sales-orders'
const MENU = [
  { label: 'Orders', path: LIST },
  { label: 'Orders (pages)', path: `${LIST}?mode=pages` },
  { label: 'Order A', path: `/orders/${ORDER_A}` },
  { label: 'Order B', path: `/orders/${ORDER_B}` },
]
const title = (p: string) => p.split('?')[0]!.split('/').filter(Boolean).slice(-2).join('/') || 'home'
const menuHtml = () => MENU.map((m) => `<button data-open-path="${m.path}">${m.label}</button>`).join('')

// ---- iframe tab shell (F structure): top document at `/`, tabs are same-origin iframes ----
interface History { entries: string[]; index: number }
const histKey = (id: string) => `iframe-nav-history-${id}`
const readHist = (id: string): History | null => {
  try { return JSON.parse(sessionStorage.getItem(histKey(id)) ?? 'null') } catch { return null }
}

export function mountIframeShell(root: HTMLElement) {
  const st: { tabs: string[]; active: string; seq: number } =
    JSON.parse(sessionStorage.getItem('pg-shell') ?? 'null') ?? { tabs: [], active: '', seq: 0 }
  const save = () => sessionStorage.setItem('pg-shell', JSON.stringify(st))
  root.innerHTML = `<div class="shell"><nav data-shell-nav class="shell-nav"><span class="menu">${menuHtml()}
    <button data-act="dup" data-testid="dup-tab">Duplicate tab</button></span><div class="tabs"></div></nav><div class="frames"></div></div>`
  const tabsEl = root.querySelector<HTMLElement>('.tabs')!
  const frames = root.querySelector<HTMLElement>('.frames')!
  const iframes = new Map<string, HTMLIFrameElement>()
  const cur = (id: string) => { const h = readHist(id); return h ? h.entries[h.index] ?? LIST : LIST }

  const render = () => {
    for (const id of st.tabs) {
      let f = iframes.get(id)
      if (!f) {
        f = document.createElement('iframe')
        f.src = `/?iframe=true&tabId=${id}`
        f.dataset.tabId = id
        f.title = `tab ${id}`
        frames.append(f)
        iframes.set(id, f)
      }
      f.style.visibility = id === st.active ? 'visible' : 'hidden'
    }
    for (const [id, f] of iframes) if (!st.tabs.includes(id)) { f.remove(); iframes.delete(id) }
    tabsEl.innerHTML = st.tabs.map((id) => `<span class="tab${id === st.active ? ' active' : ''}"><button data-tab="${id}">${id}: ${title(cur(id))}</button><button data-close-tab="${id}" aria-label="close ${id}">x</button></span>`).join('')
  }
  const add = (path: string) => {
    const id = `t${++st.seq}`
    sessionStorage.setItem(histKey(id), JSON.stringify({ entries: [path], index: 0 }))
    st.tabs.push(id); st.active = id; save(); render()
  }
  root.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-open-path],[data-tab],[data-close-tab],[data-act]')
    if (!t) return
    if (t.dataset.openPath) add(t.dataset.openPath)
    else if (t.dataset.tab) { st.active = t.dataset.tab; save(); render() }
    else if (t.dataset.closeTab) {
      const id = t.dataset.closeTab
      st.tabs = st.tabs.filter((x) => x !== id)
      sessionStorage.removeItem(histKey(id))
      if (st.active === id) st.active = st.tabs.at(-1) ?? ''
      save(); render()
    } else if (t.dataset.act === 'dup' && st.active) add(cur(st.active))
  })
  window.addEventListener('storage', () => render()) // iframe navigation writes sessionStorage
  if (!st.tabs.length) add(LIST); else render()
}

// tab document: `/?iframe=true&tabId=…`, in-memory router backed by sessionStorage
export function mountTabDoc(root: HTMLElement, tabId: string) {
  const own = new URLSearchParams(location.search)
  own.delete('iframe'); own.delete('tabId')
  const fallback = location.pathname === '/' && !own.size ? LIST : location.pathname + (own.size ? `?${own}` : '')
  const h: History = readHist(tabId) ?? { entries: [fallback], index: 0 }
  const save = () => sessionStorage.setItem(histKey(tabId), JSON.stringify(h))
  const nav: Nav = {
    push(p) { h.entries = h.entries.slice(0, h.index + 1); h.entries.push(p); h.index++; save(); show() },
    back() { if (h.index > 0) { h.index--; save(); show() } },
    canBack: () => h.index > 0,
  }
  const show = () => renderScreen(root, h.entries[h.index] ?? LIST, nav)
  save()
  show()
}

// ---- Activity shell (GT/GL structure): one document, top URL = active tab path, hidden panes display:none ----
export function mountActivityShell(root: HTMLElement) {
  interface Tab { id: number; stack: string[]; pane: HTMLElement }
  const tabs: Tab[] = []
  let active: Tab | undefined
  let seq = 0
  root.innerHTML = `<div class="shell"><nav data-shell-nav class="shell-nav"><span class="menu">${menuHtml()}
    <button data-act="dup" data-testid="dup-tab">Duplicate tab</button></span><div class="tabs"></div></nav><div class="panes"></div></div>`
  const tabsEl = root.querySelector<HTMLElement>('.tabs')!
  const panes = root.querySelector<HTMLElement>('.panes')!
  const top = (t: Tab) => t.stack.at(-1) ?? LIST

  const sync = () => {
    for (const t of tabs) t.pane.style.display = t === active ? 'block' : 'none'
    if (active) history.replaceState(null, '', top(active))
    tabsEl.innerHTML = tabs.map((t) => `<span class="tab${t === active ? ' active' : ''}"><button data-tab="${t.id}">${t.id}: ${title(top(t))}</button><button data-close-tab="${t.id}" aria-label="close ${t.id}">x</button></span>`).join('')
  }
  const open = (path: string) => {
    const t: Tab = { id: ++seq, stack: [path], pane: document.createElement('section') }
    t.pane.className = 'pane'
    t.pane.dataset.tabId = String(t.id)
    panes.append(t.pane)
    const nav: Nav = {
      push: (p) => { t.stack.push(p); renderScreen(t.pane, p, nav); sync() },
      back: () => { if (t.stack.length > 1) { t.stack.pop(); renderScreen(t.pane, top(t), nav); sync() } },
      canBack: () => t.stack.length > 1,
    }
    renderScreen(t.pane, path, nav)
    tabs.push(t); active = t; sync()
  }
  root.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-open-path],[data-tab],[data-close-tab],[data-act]')
    if (!t) return
    if (t.dataset.openPath) open(t.dataset.openPath)
    else if (t.dataset.tab) { active = tabs.find((x) => String(x.id) === t.dataset.tab); sync() }
    else if (t.dataset.closeTab) {
      const i = tabs.findIndex((x) => String(x.id) === t.dataset.closeTab)
      tabs[i]?.pane.remove(); tabs.splice(i, 1)
      if (!tabs.includes(active!)) active = tabs.at(-1)
      sync()
    } else if (t.dataset.act === 'dup' && active) open(top(active))
  })
  open(location.pathname + location.search)
}

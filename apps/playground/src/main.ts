import './style.css'
import { mountBench } from './bench/bench.ts'
import { mountActivityShell, mountIframeShell, mountTabDoc } from './shells.ts'

const q = new URLSearchParams(location.search)
const root = document.getElementById('app')!
const tabId = q.get('tabId')

if (q.get('bench') === '1') mountBench(root, q)
else if (q.get('iframe') === 'true' && tabId) mountTabDoc(root, tabId)
else if (location.pathname === '/') mountIframeShell(root)
else mountActivityShell(root)

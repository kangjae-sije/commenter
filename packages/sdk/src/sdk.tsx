import { createAnchorEngine } from '@commenter/anchor'
import type { InitOptions } from '@commenter/contracts'
import { DEFAULT_LANG_KEY } from '@commenter/contracts/limits'
import { options, render } from 'preact'
import { useErrorBoundary } from 'preact/hooks'
import { createGuard, type Guard } from './guard.ts'
import { isolateEvents } from './isolate.ts'
import { createMemoryStore } from './memory-store.ts'
import { StoreError, type Store } from './store.ts'
import css from './styles.css?inline'
import { App } from './ui/app.tsx'
import type { Env } from './ui/util.tsx'

export const HOST_ATTR = 'data-commenter-host'

let active: Guard | undefined
const prevVnode = options.vnode
// Preact는 이벤트 핸들러 예외를 잡지 않는다. DOM 요소의 on* 핸들러를 모두 오류 격리로 감싼다(A2).
options.vnode = (vnode) => {
  const guard = active
  if (guard && typeof vnode.type === 'string') {
    const props = vnode.props as Record<string, unknown>
    for (const key in props) {
      const fn = props[key]
      if (key[0] === 'o' && key[1] === 'n' && typeof fn === 'function') props[key] = guard.wrap(fn as (...a: unknown[]) => unknown)
    }
  }
  prevVnode?.(vnode)
}

function Root({ env, langKey }: { env: Omit<Env, 't'>; langKey: string }) {
  const [error] = useErrorBoundary(env.guard.report)
  return error ? null : <App env={env} langKey={langKey} />
}

/**
 * SDK 인스턴스 하나를 띄운다: Shadow DOM 호스트, 이벤트 격리, 저장소, 엔진, UI. 돌려준 함수로 모두 뗀다.
 * store는 테스트·W3에서 바꿔 끼운다(기본은 W2 메모리 저장소).
 */
export function start(opts: InitOptions, store: Store = createMemoryStore({ project: opts.project })): () => void {
  const cleanup: (() => void)[] = []
  const destroy = (): void => {
    for (const fn of cleanup.splice(0).reverse()) {
      try {
        fn()
      } catch {
        // 나머지를 계속 뗀다
      }
    }
    if (active === guard) active = undefined
  }
  const guard = createGuard(destroy)
  active = guard
  const warn = (e: unknown): void => (e instanceof StoreError ? console.warn('[commenter]', e) : guard.report(e))

  guard.run(() => {
    const host = document.createElement('div')
    host.setAttribute(HOST_ATTR, '')
    host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647'
    const shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = css
    const mount = document.createElement('div')
    shadow.append(style, mount)
    document.body.append(host)
    cleanup.push(() => host.remove())
    cleanup.push(isolateEvents(window, host, guard.report))

    store
      .exchange()
      .then(async ({ userId, hmacKey }) => {
        const list = await store.members('')
        if (guard.disabled) return
        const members = new Map(list.map((m) => [m.id, m]))
        const me = members.get(userId) ?? { id: userId, name: userId, orgName: '?', role: 'client' as const }
        const engine = createAnchorEngine({
          hmacKey,
          ...(opts.langKey ? { langKey: opts.langKey } : {}),
          ...(opts.keepQuery ? { keepQuery: opts.keepQuery } : {}),
          ...(opts.shellSelector ? { shellSelector: opts.shellSelector } : {}),
          ignoreSelector: `[${HOST_ATTR}]`,
          onError: guard.report,
        })
        cleanup.push(() => engine.detach())
        cleanup.push(() => render(null, mount))
        guard.run(() => render(<Root env={{ store, engine, me, members, guard, warn }} langKey={opts.langKey ?? DEFAULT_LANG_KEY} />, mount), undefined)
      })
      .catch((e) => {
        // 구성원이 아니거나(403) 토큰이 없으면 UI를 그리지 않는다(문서 "인증" 4)
        console.warn('[commenter] not started', e)
      })
  }, undefined)
  return destroy
}

import type { InitOptions } from '@commenter/contracts'
import { createApiStore, isDenied, subOf } from './api-store.ts'
import { start } from './sdk.tsx'

/**
 * API 모드 수명(T4, 문서 "인증" 4·4-1). ERP 토큰이 있고 403을 받은 sub가 아니면 교환하고 UI를 띄운다.
 * 토큰이 없거나 교환이 실패하면 UI 없이 창 포커스·storage 이벤트 때 다시 시도한다.
 * tokenKey의 storage 이벤트와 창 포커스 때 sub가 바뀌었거나 토큰이 없어졌으면 UI·스레드 캐시·초안·commenter 토큰·HMAC 키·SSE를
 * 모두 버리고(저장소 인스턴스째 버린다) 새 sub로 다시 교환한다. 쓰기 직전 확인은 저장소가 한다(onReset).
 */
export function startApi(opts: InitOptions & { apiUrl: string }): () => void {
  let stop: (() => void) | undefined
  let sub: string | undefined
  let current: object | undefined

  function halt(): void {
    const s = stop
    stop = sub = current = undefined
    s?.()
  }

  function sync(): void {
    try {
      const next = subOf(localStorage.getItem(opts.tokenKey))
      if (stop && next === sub) return
      halt()
      if (!next || isDenied(next)) return
      const store = createApiStore({
        ...opts,
        onReset: () => {
          if (current !== store) return // 이미 버린 세션의 늦은 응답
          halt()
          sync()
        },
      })
      current = store
      sub = next
      stop = start(opts, store, () => current === store && halt())
    } catch (e) {
      console.error('[commenter]', e)
    }
  }

  const onStorage = (e: StorageEvent): void => {
    if (e.key === opts.tokenKey || e.key === null) sync()
  }
  addEventListener('focus', sync)
  addEventListener('storage', onStorage)
  sync()
  return () => {
    removeEventListener('focus', sync)
    removeEventListener('storage', onStorage)
    halt()
  }
}

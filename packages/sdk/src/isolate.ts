import { SHIELD_EVENTS } from '@commenter/anchor'

/**
 * ERP 이벤트와 분리(E1, T3). 최상위 window capture는 ERP의 document capture보다 먼저 돈다.
 * SDK 호스트 안에서 난 이벤트는 stopImmediatePropagation만 하고(기본 동작은 그대로),
 * 같은 이벤트를 composed:false로 복제해 원래 대상에 다시 보낸다. 복제는 Shadow root 밖으로 나가지 않으므로
 * ERP 리스너는 못 보고 SDK 핸들러만 받는다. 복제가 defaultPrevented면 원래 이벤트도 취소한다(Tab·Enter 등).
 */
export function isolateEvents(win: Window, host: Element, onError: (error: unknown) => void): () => void {
  const handler = (e: Event): void => {
    try {
      const path = e.composedPath()
      if (!path.includes(host)) return
      e.stopImmediatePropagation()
      const target = path[0]
      if (!target || target === host) return // 호스트 자체로 보내면 light DOM으로 버블링된다
      const init: Record<string, unknown> = {}
      // 이벤트 getter는 프로토타입에 있어 spread로 안 복사된다. for-in은 상속된 속성까지 돈다
      for (const key in e) {
        const value = (e as unknown as Record<string, unknown>)[key]
        if (typeof value !== 'function') init[key] = value
      }
      init.composed = false
      const clone = new (e.constructor as typeof Event)(e.type, init)
      target.dispatchEvent(clone)
      if (clone.defaultPrevented) e.preventDefault()
    } catch (error) {
      onError(error)
    }
  }
  for (const type of SHIELD_EVENTS) win.addEventListener(type, handler, true)
  return () => {
    for (const type of SHIELD_EVENTS) win.removeEventListener(type, handler, true)
  }
}

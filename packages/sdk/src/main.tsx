import type { InitOptions } from '@commenter/contracts'
import { pickMode } from './mode.ts'

let started = false

/** 실행 주체 판정: 같은 origin 최상위가 있으면 iframe 인스턴스는 아무것도 하지 않는다(문서 "고객사 쪽 설치"). */
function isTop(): boolean {
  if (window === window.top) return true
  try {
    return !window.top!.document // 같은 origin이면 접근된다 → iframe은 쉰다
  } catch {
    return true // 다른 origin에 임베드됨: 스스로 최상위 역할
  }
}

/** `Commenter.init({ project, tokenKey, ... })`. 저장소는 pickMode(mode.ts)가 고른다. 예외는 ERP로 새지 않는다. */
export function init(options: InitOptions): void {
  try {
    if (started || !isTop()) return
    const run = pickMode(options)
    if (!run) return
    started = true
    if (document.body) run()
    else document.addEventListener('DOMContentLoaded', run, { once: true })
  } catch (error) {
    console.error('[commenter]', error)
  }
}

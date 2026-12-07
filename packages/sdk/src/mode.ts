import type { InitOptions } from '@commenter/contracts'
import { startApi } from './auth.ts'
import { start } from './sdk.tsx'

/** 빌드 때 COMMENTER_API_URL을 굽는다(vite.config.ts define). 없이 빌드하면 undefined. */
declare const __COMMENTER_API_URL__: string | undefined

/**
 * init이 띄울 것을 고른다: apiUrl, 없으면 빌드에 구운 운영 주소. `'memory'`면 메모리 저장소(playground·E2E).
 * 주소가 없으면 오류만 남기고 undefined: 가짜 저장소로 조용히 넘어가지 않는다.
 */
export function pickMode(options: InitOptions): (() => void) | undefined {
  const apiUrl = options.apiUrl || __COMMENTER_API_URL__
  if (!apiUrl) {
    console.error('[commenter] init: no apiUrl, and this build has no default API URL (built without COMMENTER_API_URL). Nothing is shown.')
    return undefined
  }
  return () => void (apiUrl === 'memory' ? start(options) : startApi({ ...options, apiUrl }))
}

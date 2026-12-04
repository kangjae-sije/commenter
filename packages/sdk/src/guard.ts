const LIMIT = 10
const WINDOW_MS = 60_000

export type Guard = {
  /** 콘솔에만 남기고 센다. 1분 안에 10번을 넘으면 onDisable을 한 번 부른다. */
  report(error: unknown): void
  run<T>(fn: () => T, fallback: T): T
  wrap<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R | undefined
  readonly disabled: boolean
}

/** SDK 오류 격리(A2): 모든 진입점을 감싸 ERP로 예외가 새지 않게 하고, 연속 실패면 SDK를 스스로 끈다. */
export function createGuard(onDisable: () => void, now: () => number = Date.now): Guard {
  const times: number[] = []
  let disabled = false

  function report(error: unknown): void {
    if (disabled) return
    try {
      console.error('[commenter]', error)
    } catch {
      // console이 막힌 환경
    }
    const t = now()
    times.push(t)
    while (times[0]! <= t - WINDOW_MS) times.shift()
    if (times.length <= LIMIT) return
    disabled = true
    try {
      onDisable()
    } catch {
      // 끄는 중 오류는 삼킨다
    }
  }

  function run<T>(fn: () => T, fallback: T): T {
    if (disabled) return fallback
    try {
      return fn()
    } catch (error) {
      report(error)
      return fallback
    }
  }

  return {
    report,
    run,
    wrap: (fn) => (...args) => run(() => fn(...args), undefined),
    get disabled() {
      return disabled
    },
  }
}

import { describe, expect, it, vi } from 'vitest'
import { createGuard } from '../src/guard.ts'
import { createLru } from '../src/lru.ts'

describe('오류 격리(A2)', () => {
  it('1분 안 10번까지는 켜져 있고 11번째에 한 번만 꺼진다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let now = 0
    const onDisable = vi.fn()
    const guard = createGuard(onDisable, () => now)
    const boom = guard.wrap(() => {
      throw new Error('x')
    })
    for (let i = 0; i < 10; i++) boom()
    expect(guard.disabled).toBe(false)
    expect(onDisable).not.toHaveBeenCalled()
    boom()
    expect(guard.disabled).toBe(true)
    boom()
    expect(onDisable).toHaveBeenCalledTimes(1)
    expect(guard.run(() => 1, 0)).toBe(0) // 꺼지면 아무것도 돌리지 않는다
  })

  it('1분이 지난 오류는 세지 않는다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let now = 0
    const guard = createGuard(vi.fn(), () => now)
    for (let i = 0; i < 30; i++) {
      now += 7_000 // 1분에 8~9번
      guard.report(new Error('x'))
    }
    expect(guard.disabled).toBe(false)
  })

  it('예외를 삼키고 대신 값을 돌려준다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const guard = createGuard(vi.fn())
    expect(guard.run(() => JSON.parse('{'), 'fallback')).toBe('fallback')
  })
})

describe('LRU 스레드 캐시', () => {
  it('최근 50개만 남기고, 읽으면 최근으로 올린다', () => {
    const lru = createLru<number>(50)
    for (let i = 0; i < 50; i++) lru.set(`k${i}`, i)
    expect(lru.get('k0')).toBe(0) // k0을 최근으로
    lru.set('k50', 50)
    expect(lru.size).toBe(50)
    expect(lru.get('k1')).toBeUndefined() // 가장 오래된 것이 빠진다
    expect(lru.get('k0')).toBe(0)
    expect(lru.get('k50')).toBe(50)
  })
})

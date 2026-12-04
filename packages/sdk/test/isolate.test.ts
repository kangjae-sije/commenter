import { afterEach, describe, expect, it, vi } from 'vitest'
import { isolateEvents } from '../src/isolate.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function setup() {
  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'open' })
  const button = document.createElement('button')
  const input = document.createElement('textarea')
  shadow.append(button, input)
  const outside = document.createElement('button')
  document.body.append(host, outside)
  const onError = vi.fn()
  const off = isolateEvents(window, host, onError)
  // GT SidePanel 방식: document capture click이 전파를 막고 패널을 닫는다 / useClickOutside: document mousedown
  const docClick = vi.fn((e: Event) => e.stopPropagation())
  const docMousedown = vi.fn()
  const docKeydown = vi.fn()
  document.addEventListener('click', docClick, true)
  document.addEventListener('mousedown', docMousedown)
  document.addEventListener('keydown', docKeydown, true)
  cleanups.push(() => {
    off()
    host.remove()
    outside.remove()
    document.removeEventListener('click', docClick, true)
    document.removeEventListener('mousedown', docMousedown)
    document.removeEventListener('keydown', docKeydown, true)
  })
  return { host, shadow, button, input, outside, onError, docClick, docMousedown, docKeydown, off }
}

const mouse = (type: string) => new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: 12, clientY: 34 })

describe('이벤트 격리(T3)', () => {
  it('SDK 안 클릭·mousedown은 ERP document 리스너에 닿지 않고 SDK 핸들러는 받는다', () => {
    const s = setup()
    const onClick = vi.fn()
    const onDown = vi.fn()
    s.button.addEventListener('click', onClick)
    s.button.addEventListener('mousedown', onDown)
    s.button.dispatchEvent(mouse('mousedown'))
    s.button.dispatchEvent(mouse('click'))
    expect(s.docClick).not.toHaveBeenCalled()
    expect(s.docMousedown).not.toHaveBeenCalled()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onDown).toHaveBeenCalledTimes(1)
    const clone = onClick.mock.calls[0]![0] as MouseEvent
    expect(clone.composed).toBe(false)
    expect([clone.clientX, clone.clientY]).toEqual([12, 34]) // 좌표 등 init 값을 복사한다
    expect(s.onError).not.toHaveBeenCalled()
  })

  it('복제 이벤트의 preventDefault를 원래 이벤트에 전한다(Tab·Enter 기본 동작 취소)', () => {
    const s = setup()
    s.input.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Tab') e.preventDefault()
    })
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, composed: true })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true })
    s.input.dispatchEvent(tab)
    s.input.dispatchEvent(enter)
    expect(tab.defaultPrevented).toBe(true)
    expect(enter.defaultPrevented).toBe(false) // preventDefault는 SDK가 원할 때만
    expect(s.docKeydown).not.toHaveBeenCalled()
  })

  it('SDK 밖 이벤트는 건드리지 않는다', () => {
    const s = setup()
    s.outside.dispatchEvent(mouse('click'))
    expect(s.docClick).toHaveBeenCalledTimes(1)
  })

  it('떼면 더는 막지 않는다', () => {
    const s = setup()
    s.off()
    s.button.dispatchEvent(mouse('click'))
    expect(s.docClick).toHaveBeenCalledTimes(1)
  })
})

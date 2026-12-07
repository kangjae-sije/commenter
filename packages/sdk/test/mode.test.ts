import { afterEach, describe, expect, it, vi } from 'vitest'
import { startApi } from '../src/auth.ts'
import { pickMode } from '../src/mode.ts'
import { start } from '../src/sdk.tsx'

// init은 테스트 iframe에서 isTop()이 false라 쉬므로, 저장소 선택(pickMode)을 직접 본다.
vi.mock('../src/sdk.tsx', () => ({ start: vi.fn() }))
vi.mock('../src/auth.ts', () => ({ startApi: vi.fn() }))

const opts = { project: 'f', tokenKey: 'accessToken' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(start).mockClear()
  vi.mocked(startApi).mockClear()
})

describe('pickMode: apiUrl 기본값', () => {
  it("apiUrl: 'memory'는 메모리 저장소로 띄운다", () => {
    pickMode({ ...opts, apiUrl: 'memory' })!()
    expect(start).toHaveBeenCalledWith({ ...opts, apiUrl: 'memory' })
    expect(startApi).not.toHaveBeenCalled()
  })

  it('apiUrl이 없으면 빌드에 구운 주소로 API 모드를 띄우고, 직접 준 apiUrl이 우선한다', () => {
    vi.stubGlobal('__COMMENTER_API_URL__', 'https://api.example.test')
    pickMode(opts)!()
    expect(startApi).toHaveBeenLastCalledWith({ ...opts, apiUrl: 'https://api.example.test' })
    pickMode({ ...opts, apiUrl: 'https://other.example.test' })!()
    expect(startApi).toHaveBeenLastCalledWith({ ...opts, apiUrl: 'https://other.example.test' })
    expect(start).not.toHaveBeenCalled()
  })

  it('apiUrl도 구운 주소도 없으면 오류를 남기고 아무것도 띄우지 않는다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(pickMode(opts)).toBeUndefined()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('no apiUrl'))
    expect(start).not.toHaveBeenCalled()
    expect(startApi).not.toHaveBeenCalled()
  })
})

import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

/** (열 키, 값) → HMAC-SHA-256 앞 64비트 16진수. */
export type Hasher = (column: string, value: string) => string

const enc = new TextEncoder()
const byKey = new Map<string, Hasher>()

export function createHasher(key: string | Uint8Array): Hasher {
  if (typeof key === 'string') {
    const cached = byKey.get(key)
    if (cached) return cached
  }
  const base = hmac.create(sha256, typeof key === 'string' ? enc.encode(key) : key)
  const memo = new Map<string, string>()
  const hasher: Hasher = (column, value) => {
    const msg = column + '\u0000' + value
    let h = memo.get(msg)
    if (h === undefined) {
      // shortcut: memo is dropped wholesale at 100k pairs; switch to LRU if long sessions thrash it
      if (memo.size >= 100_000) memo.clear()
      h = bytesToHex(base.clone().update(enc.encode(msg)).digest().subarray(0, 8))
      memo.set(msg, h)
    }
    return h
  }
  if (typeof key === 'string') byKey.set(key, hasher)
  return hasher
}

/** 최근에 쓴 max개만 남기는 캐시. Map의 삽입 순서를 사용 순서로 쓴다. */
export function createLru<V>(max: number) {
  const map = new Map<string, V>()
  return {
    get(key: string): V | undefined {
      const v = map.get(key)
      if (v === undefined) return undefined
      map.delete(key)
      map.set(key, v)
      return v
    },
    set(key: string, value: V): void {
      map.delete(key)
      map.set(key, value)
      while (map.size > max) map.delete(map.keys().next().value!)
    },
    clear: () => map.clear(),
    get size() {
      return map.size
    },
  }
}

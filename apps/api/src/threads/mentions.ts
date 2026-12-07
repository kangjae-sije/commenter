/** 멘션 토큰 `@[이름](userId)`. packages/sdk/src/store.ts의 MENTION과 같은 형식. */
export const MENTION = /@\[([^\]\n]{1,80})\]\(([\w-]{1,64})\)/g

export function mentionIds(body: string): string[] {
  return [...new Set(Array.from(body.matchAll(MENTION), (m) => m[2]!))]
}

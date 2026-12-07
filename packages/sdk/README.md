# @commenter/sdk

Browser SDK: Preact + Shadow DOM, one IIFE `dist/commenter.js`, global `Commenter.init(options)` (`InitOptions` from contracts).
Build `pnpm --filter @commenter/sdk build`, test `pnpm --filter @commenter/sdk test` (Vitest browser mode, Chromium).

## Modes

`init({ apiUrl })` picks the data source once at start:

| `apiUrl` | Store | Auth | Live updates |
|---|---|---|---|
| set | `src/api-store.ts`: fetch to `<apiUrl>/v1` | `src/auth.ts` (T4, below) | SSE over a fetch stream (`src/sse.ts`) |
| absent | `src/memory-store.ts`: localStorage, W2 playground/E2E | `commenter:mem:user` (below) | `storage` events between tabs |

Both implement `Store` (`src/store.ts`, one method per `/v1` endpoint, contracts types). Failures are `StoreError(status)`, `0` =
network; the composer keeps the draft and shows "retry" (same `clientOpId`) for any failure.

### API mode

- Auth (design doc "인증" 4, 4-1, D15): read the ERP token from `localStorage[tokenKey]`, decode `sub` from the JWT payload (not
  verified), `POST /v1/auth/exchange` with `Authorization: Bearer <ERP token>` and `{ project }`. The commenter token stays in
  the store instance, the HMAC key goes straight to the anchor engine; nothing is persisted.
- No token or a failed exchange: no UI; retried on window `focus` and on a `storage` event for `tokenKey`.
- `403`: the `sub` is written to `sessionStorage['commenter:denied']`; this tab never exchanges that `sub` again (a new `sub` or a
  new tab does).
- `401` on any call: one re-exchange with the current ERP token (concurrent 401s share it), then one retry. A re-exchange that
  gets `401`/`403` drops the session.
- Account switch: on `storage` for `tokenKey`, window `focus` and before every request, the current `sub` is compared with the
  exchanged one. If it changed or the token is gone, the UI, thread cache, drafts, commenter token, HMAC key and SSE are dropped
  (the whole store instance is thrown away) and a new exchange starts.
- SSE (`GET /v1/events`): `event:`/`data: {"threadId"}` messages, `: ping` comments ignored. More than 60 s without bytes = dead.
  Reconnect with backoff 1 s doubling to 30 s, ±20% jitter, reset after a successful connect. Each reconnect re-queries the
  visible screen contexts and the unread count (no `Last-Event-ID`) and uses the current (re-exchanged) token.

### Memory mode (no `apiUrl`)

localStorage keys (playground / E2E):

| Key | Value |
|---|---|
| `commenter:mem:user` | current user: `m1`, `m2` (client, badge = project key), `m3`, `m4` (vendor). Unset = `m1`. Unknown id = 403, no UI |
| `commenter:mem:fail` | `down`: writes fail with 503 before saving. `lost`: writes save, then fail (lost response; retry must not duplicate) |
| `commenter:mem:v1:<project>` | the data |

## Test ids

Inside the open shadow root of `[data-commenter-host]`: `commenter-toggle`, `commenter-unread`, `commenter-new`,
`commenter-list-open`, `commenter-pin` (`data-thread-id`), `commenter-pick-banner`, `commenter-pick-outline`,
`commenter-frp` (`data-thread-id`), `commenter-frp-drag`, `commenter-frp-resize`, `commenter-frp-close`,
`commenter-frp-confirm`, `commenter-frp-reopen`, `commenter-frp-asked-outside` (vendor only, `aria-pressed`),
`commenter-asked-outside` (FRP header badge), `commenter-list-asked-outside` (list row badge), `commenter-input`, `commenter-post`, `commenter-error`, `commenter-retry`,
`commenter-locked`, `commenter-scope-record`, `commenter-scope-screen`, `commenter-mentions`, `commenter-comment`
(`data-comment-id`, `data-kind`), `commenter-comment-menu`, `commenter-comment-edit`, `commenter-comment-delete`,
`commenter-comment-delete-confirm`, `commenter-edit-input`, `commenter-edit-save`, `commenter-list`, `commenter-list-close`,
`commenter-tab-screen`, `commenter-tab-all`, `commenter-group-<status>`, `commenter-list-item` (`data-thread-id`,
`data-status`), `commenter-filter-open`, `commenter-filter-resolved`, `commenter-filter-mine`, `commenter-more`,
`commenter-toast`.

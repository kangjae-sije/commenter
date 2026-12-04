# @commenter/sdk

Browser SDK: Preact + Shadow DOM, one IIFE `dist/commenter.js`, global `Commenter.init(options)` (`InitOptions` from contracts).
Build `pnpm --filter @commenter/sdk build`, test `pnpm --filter @commenter/sdk test` (Vitest browser mode, Chromium).

## W2: in-memory store

No API yet. `src/memory-store.ts` implements the `Store` interface (`src/store.ts`, one method per `/v1` endpoint) on
localStorage, so tabs and iframes of one origin share data. W3 replaces it with a fetch client; `Store.exchange()` is the
token-exchange seam (T4).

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
`commenter-frp-confirm`, `commenter-frp-reopen`, `commenter-input`, `commenter-post`, `commenter-error`, `commenter-retry`,
`commenter-locked`, `commenter-scope-record`, `commenter-scope-screen`, `commenter-mentions`, `commenter-comment`
(`data-comment-id`, `data-kind`), `commenter-comment-menu`, `commenter-comment-edit`, `commenter-comment-delete`,
`commenter-comment-delete-confirm`, `commenter-edit-input`, `commenter-edit-save`, `commenter-list`, `commenter-list-close`,
`commenter-tab-screen`, `commenter-tab-all`, `commenter-group-<status>`, `commenter-list-item` (`data-thread-id`,
`data-status`), `commenter-filter-open`, `commenter-filter-resolved`, `commenter-filter-mine`, `commenter-more`,
`commenter-toast`.

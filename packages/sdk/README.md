# @sijecorp/commenter

Browser SDK: Preact + Shadow DOM, one IIFE `dist/commenter.js`, global `Commenter.init(options)` (`InitOptions` from contracts).
Build `pnpm --filter @sijecorp/commenter build`, test `pnpm --filter @sijecorp/commenter test` (Vitest browser mode, Chromium).

Pre-1.0: versions stay `0.x` until the pilot is over, and a `0.x` minor may break things. The dev alias is therefore `@0`; it
becomes `@1` with 1.0. Releases: [RELEASING.md](../../RELEASING.md).

## Install

Only in the client's `index.html`. The API accepts requests only from origins registered for the project.

dev, test and demo hosts: the major alias (new releases arrive without touching `index.html`; the alias cache can lag a week):

```html
<script
  src="https://cdn.jsdelivr.net/npm/@sijecorp/commenter@0/dist/commenter.js"
  async
  onload="Commenter.init({ project: 'f', tokenKey: 'accessToken' })"
></script>
```

Production hosts: exact version + SRI, so a changed file is refused by the browser and nothing new arrives until `index.html`
changes. Every GitHub release carries this snippet with its `integrity` filled in:

```html
<script
  src="https://cdn.jsdelivr.net/npm/@sijecorp/commenter@0.1.0/dist/commenter.js"
  integrity="sha384-…"
  crossorigin="anonymous"
  async
  onload="Commenter.init({ project: 'f', tokenKey: 'accessToken' })"
></script>
```

The client's `index.html` decides which hosts load it, with a hostname condition. One tag for every host:

```html
<script>
  (function () {
    var host = location.hostname
    var prod = host === 'erp.example.com'
    if (!prod && !/^(dev|test|demo)\.erp\.example\.com$/.test(host)) return // any other host: no SDK
    var s = document.createElement('script')
    s.src = 'https://cdn.jsdelivr.net/npm/@sijecorp/commenter@' + (prod ? '0.1.0' : '0') + '/dist/commenter.js'
    if (prod) {
      s.integrity = 'sha384-…' // from the GitHub release of that version
      s.crossOrigin = 'anonymous'
    }
    s.async = true
    s.onload = function () {
      Commenter.init({ project: 'f', tokenKey: 'accessToken' })
    }
    document.head.appendChild(s)
  })()
</script>
```

In an iframe tab shell (F) the same tag also runs in every tab document; those instances stay idle while a same-origin top
document exists, whatever the load order.

### `init` options

| Option | Required | Default | Meaning |
|---|---|---|---|
| `project` | yes | | project key registered in the API (e.g. `'f'`) |
| `tokenKey` | yes | | localStorage key that holds the ERP access token |
| `apiUrl` | no | production API URL baked in at build time (`COMMENTER_API_URL`) | `'memory'` = in-memory store (playground, E2E). A build without `COMMENTER_API_URL` has no default: `init` without `apiUrl` logs a console error and shows nothing |
| `keepQuery` | no | `['tab','view','category','tabStatus']` | query keys that stay part of the screen key |
| `shellSelector` | no | none | CSS selector of the shell (menu, tab bar). Comments on targets inside it get screen key `/` and show on every screen. GT: `'[data-shell-nav]'` |
| `langKey` | no | `'i18nextLng'` | localStorage key with the current language; `document.documentElement.lang` when empty |

## Modes

`init({ apiUrl })` picks the data source once at start (`src/mode.ts`):

| `apiUrl` | Store | Auth | Live updates |
|---|---|---|---|
| a URL, or absent with a baked default | `src/api-store.ts`: fetch to `<apiUrl>/v1` | `src/auth.ts` (T4, below) | SSE over a fetch stream (`src/sse.ts`) |
| `'memory'` | `src/memory-store.ts`: localStorage, W2 playground/E2E | `commenter:mem:user` (below) | `storage` events between tabs |
| absent, no baked default | none: console error, no UI | | |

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

### Memory mode (`apiUrl: 'memory'`)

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

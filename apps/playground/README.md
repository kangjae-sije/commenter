# playground

Mock ERP for testing the comment SDK (DOM shape only; no `@sijecorp/*`). Clients are F (iframe tab shell), GT/GL (Activity shell).
Run: `pnpm --filter @commenter/playground dev` (port 5173). Synthetic plain-text data only.

## URLs

| URL | Reproduces |
|---|---|
| `/` | iframe tab shell (F). Tabs = same-origin iframes `/?iframe=true&tabId=tN`, hidden tabs `visibility:hidden`, memory router in sessionStorage `iframe-nav-history-{tabId}` = `{entries,index}`. "Duplicate tab" opens the same screen in two tabs. |
| `/?delayTop=1` | top document loads its SDK script 1.5 s late, so tab iframe scripts load first |
| `/?iframe=true&tabId=t1` | a bare tab document (path from sessionStorage, else own URL, else the list) |
| `/order/sales-orders` | Activity shell (GT/GL): top URL = active tab path (`replaceState`), hidden panes `display:none`, nav marked `data-shell-nav` (use as `shellSelector`). Menu/Duplicate open the same screen in two panes. |
| `/order/sales-orders?mode=pages` | list with numbered pagination (default is infinite scroll inside `.table-scroll`) |
| `/order/sales-orders?n=1000` | change row count (default 200, page size 20); `?n=1` is a one-row table |
| `/order/sales-orders?flat=1` | one header row: the two "Qty" columns get the same label (`Qty`, `Qty#2`) |
| `/orders/<uuid-or-number>` | detail: `/orders/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa` (A), `/orders/22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb` (B); label+input layout table (no `<thead>`), lines table, `#portal` modal (role=dialog, h1, Esc / backdrop closes) |
| `/orders/<id>/lines/<n>` | sibling-record screen (`/lines/3` to `/lines/4` via Prev/Next) |
| `/?bench=1[&n=2000]` | T8: loads `/anchor.console.js`, resolve p50/p95 over a big table with a rAF spinner; shows a "build anchor first" message if the file is missing |
| any URL + `sdk=0` | do not load `/commenter.js` |
| any URL + `apiUrl=<origin>` | SDK uses the real API (`init({ apiUrl })`) with the ERP token in `localStorage.accessToken`; without it the loader passes `apiUrl: 'memory'` (in-memory store) |

`/anchor.console.js` and `/commenter.js` are served read-only from `packages/anchor/dist/anchor.console.js` and `packages/sdk/dist/commenter.js` (404 until built; dev/preview only).

## List screen (30 columns)

select (empty header, select-all), No. (row seq), Order No, 26 data columns, actions (empty header, Open button).
- Sort: header sort button, arrow text changes (`↕ ▲ ▼`). Rows are replaced on sort/page/column change.
- Columns menu: hide, move left/right, width +/-; also drag the header edge to resize.
- Size column (`M 40x30`), 2-row header (Ordered/Shipped groups, each with "Qty"), truncated Memo cell (`data-tooltip-content` holds full text), Priority select and Note input per row, sparse `''`/`0`/`-` columns (Discount, Tax, Remark).
- Data quirks: row 6 is identical to row 5 (same order no); row 70 is a twin of row 10: 28 of 30 columns equal, only No. and Order No differ (page 4 vs page 1); row 150 equals row 30 on exactly 16 of the 26 data columns (vendor code first), Order No and the other 10 differ (page 8 vs page 2).
- Search box: filters rows by order number (rows are replaced), e.g. down to one row.
- "Change cell value": changes Status and Qty (Ordered) of row PO-00001.
- Language button: toggles localStorage `i18nextLng` (en/ko), headers translate, `<html lang="en">` stays.
- Side panel: closes on outside click via `document` capture `click` (stops propagation). Dropdown: closes on `document` `mousedown` outside; picking an item prints `picked: ...`.
- `[role=grid]` div grid at the bottom.

## E2E (Playwright)

`pnpm --filter @commenter/playground e2e` (Playwright's own Chromium, 1440x900). The web server builds anchor + sdk, then
serves the playground on `127.0.0.1:5188`. Each test has its own browser context, so the localStorage store starts empty.
Specs in `e2e/`: `list` (pins after data/sort/page/column/language changes, edge-case rows), `isolation` (SDK vs ERP
modal, side panel, dropdown, keyboard), `shells` (iframe and Activity shells), `detail` (record scope), `threads`
(lifecycle, failures, second page, mentions), `d27-screens` (sign-off captures into `test-results/d27/`, Korean UI).

`pnpm --filter @commenter/playground e2e:api` (`e2e-api/`, W3): the SDK against the real API. Needs Postgres
(`pnpm --filter @commenter/api db:up`). Global setup builds the API, starts a test IAM (JWKS, key pair per run, `:3292`) and a
fake Slack webhook (`:3293`), resets and seeds `commenter_pw_test` (`E2E_DATABASE_URL`, must end in `_test`) with the API's
admin script, then starts the API on `:3291`; the playground runs on `:5189`. One worker; each test starts with no threads.

`pnpm --filter @commenter/playground e2e:perf` (`e2e/perf.spec.ts`): the design's performance target, one full engine pass
p95 ≤ 50ms at 4x CPU slowdown (`PERF_CPU_RATE`), for 150 cell threads over 500×30 and 50 element threads over 2,000
buttons (also at `/?bench=1&mode=cell|element`). Machine load moves these numbers, so it is not part of `e2e` or CI; run it on a
quiet machine before a release that touches `packages/anchor`.

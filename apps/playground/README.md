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
| `/order/sales-orders?n=1000` | change row count (default 200, page size 20) |
| `/orders/<uuid-or-number>` | detail: `/orders/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa` (A), `/orders/22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb` (B); label+input layout table (no `<thead>`), lines table, `#portal` modal (role=dialog, h1, Esc / backdrop closes) |
| `/orders/<id>/lines/<n>` | sibling-record screen (`/lines/3` to `/lines/4` via Prev/Next) |
| `/?bench=1[&n=2000]` | T8: loads `/anchor.console.js`, resolve p50/p95 over a big table with a rAF spinner; shows a "build anchor first" message if the file is missing |
| any URL + `sdk=0` | do not load `/commenter.js` |

`/anchor.console.js` and `/commenter.js` are served read-only from `packages/anchor/dist/anchor.console.js` and `packages/sdk/dist/commenter.js` (404 until built; dev/preview only).

## List screen (30 columns)

select (empty header, select-all), No. (row seq), Order No, 26 data columns, actions (empty header, Open button).
- Sort: header sort button, arrow text changes (`↕ ▲ ▼`). Rows are replaced on sort/page/column change.
- Columns menu: hide, move left/right, width +/-; also drag the header edge to resize.
- Size column (`M 40x30`), 2-row header (Ordered/Shipped groups, each with "Qty"), truncated Memo cell (`data-tooltip-content` holds full text), Priority select and Note input per row, sparse `''`/`0`/`-` columns (Discount, Tax, Remark).
- Data quirks: row 6 is identical to row 5 (same order no); row 70 is a twin of row 10 (only order no differs; page 4 vs page 1); row 150 shares vendor code + 15 more columns with row 30 (16 equal data columns).
- "Change cell value": changes Status and Qty (Ordered) of row PO-00001.
- Language button: toggles localStorage `i18nextLng` (en/ko), headers translate, `<html lang="en">` stays.
- Side panel: closes on outside click via `document` capture `click` (stops propagation). Dropdown: closes on `document` `mousedown` outside; picking an item prints `picked: ...`.
- `[role=grid]` div grid at the bottom.

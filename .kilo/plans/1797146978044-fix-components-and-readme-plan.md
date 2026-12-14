# IPL Matchup Lab — Component Fix Plan + README Summary

**Repo:** `ipl-matchup-lab` (Node ≥20, `"type":"module"`, zero npm dependencies)
**Goal:** Repair every broken component, restore a runnable app, make the tests
test the real code, remove dead code, and add `README.md` summarizing the project.
**Mode note:** This is a plan only. An implementation-capable agent must make the
edits, then a human (or the agent) switches out of plan mode to execute it.

---

## 1. What the project is (one-paragraph summary for the README)

IPL Matchup Lab is a lightweight, no-build-step single-page web app for IPL
ball-by-ball analytics. The browser loads DuckDB-WASM, queries the TigZig
`ball_by_ball_ipl.parquet` file directly over HTTPS (Range requests, CORS),
and answers five analyses client-side — Batter vs Bowler, Phase Splits
(Powerplay/Middle/Death), Season Trends, Batter vs Team, Bowler vs Team —
rendering tables + Chart.js charts. A ~80-line Node static server (`server.js`)
serves the files locally; the same files under `docs/` serve GitHub Pages.
No backend API, no database server, no API key.

## 2. Current state — verified evidence (do not trust QA_REPORT.md / STATE.json)

`QA_REPORT.md` (2026-12-12) and `STATE.json` ("released / all 28 tests pass /
production-ready") predate the last commit and are **false for HEAD**:

| # | Component | Evidence | Severity |
|---|-----------|----------|----------|
| C1 | `public/index.html`, `docs/index.html` | Not HTML at all — JavaScript pasted in (2,899 lines, starts `// IPL Matchup Lab …`). No `<html>`, no `<script src="app.js">`, no DOM ids. The app cannot start. | Critical |
| C2 | `public/app.js`, `docs/app.js` | 5,664 lines: the same store/signals block duplicated ~10×. Duplicate top-level `const PARQUET_URL`, `const queryCache`, `const db`, `function num`… → `SyntaxError`, nothing runs. | Critical |
| C3 | `public/app.js` tail (HEAD) | Calls `mounted()` (l.5664), `run()` (l.5648), `renderChart()` (l.5630) — none are defined anywhere in the file. Preact `h`/`render` imported (l.216) but never used; UI code is manual `innerHTML` DOM writes instead. | Critical |
| C4 | HEAD commit `90ae6ec` | "Complete rewrite to Preact" inflated 4 files by ~16.6k lines and corrupted both `index.html`s. `git show --stat HEAD` is the detection point. Previous commit `7cf853f` is a complete, coherent Petite-Vue frontend (complete `mounted/run/renderChart/toChartData`). | Critical |
| C5 | SQL builder (all recent copies) | `sql.replace(/\?/g, () => `'${batter||bowler}'`)` fills **every** `?` with the batter (or bowler) — Batter-vs-Bowler sends `striker='V Kohli' AND bowler='V Kohli'` → always empty. Batter/bowler values are **not** quote-escaped (season is) → names with `'` break/inject SQL. | Critical |
| C6 | Q1 dismissal SQL (`app.js:27`) | `player_dismissed = striker AND other… IS NULL OR player_dismissed = striker AND LOWER(wicket_type)<>'run out'` — precedence-dependent and inconsistent with every other query's dismissal rule and with `index.js` `BATTER_DISMISSED`. | High |
| C7 | `initDB` in HEAD copies | `await db.registerFileURL(…)` where `db` is a signal object (`.value` holds the instance) in most copies; local `const conn` shadows the `conn` signal. Some copies use `dbInstance` correctly — copies disagree. | High |
| C8 | `checkFreshness` in HEAD copies | `const etag = response.headers.get('etag')` shadows the `etag` signal, then compares `etag !== etag.value` (string vs `undefined`) — freshness detection never works as intended. Also `playersCache = {…}` reassigned on a `const` in some copies → `TypeError`. | High |
| C9 | `index.js` (root) | Dead Option B server: CommonJS (`require/module.exports/__dirname`) in a `"type":"module"` package, requires `axios`+`lru-cache` absent from `package.json` (`"dependencies": {}`), calls the TigZig live SQL API that `ARCHITECTURE.md:30` documents as DEPRECATED/REJECTED. Crashes on load; `scripts/verify.sh:8` still syntax-checks it. | High |
| C10 | Tests `tests/*.test.js` | Test **copies**, not the app: `sql.test.js` redefines its own `SQL_QUERIES`/`buildSQL` (diverges from `app.js`: no `season_trends_bowler`, different Q1 dismissal rule, different binding logic); `cache.test.js` tests a mock `TTLCache`; `server.test.js` re-implements the server inline. They pass while the real app is broken — false confidence behind the "28/28 pass" claim. | High |
| C11 | `server.js` CSP vs frontend | CSP allows only `cdn.jsdelivr.net` (+ `api.tigzig.com` connect). HEAD frontend imports from `esm.sh` → blocked by CSP. Also no `worker-src` for the DuckDB-WASM worker. `server.js` is otherwise the healthiest component (traversal guard, 405s, headers, `HEAD` still sends a body — harmless, Node suppresses it). | Medium |
| C12 | `public/sw.js` vs frontend | Precaches `alpinejs@3.14.1` (unused since the Alpine→Petite-Vue→Preact churn) and misses the actually-used assets (`petite-vue`, `esm.sh` Preact if kept). Cache name `v3` must bump on any asset change, or users keep the broken shell. | Medium |
| C13 | `public/` vs `docs/` | Byte-identical today (`git diff --no-index public docs` = empty) — including the corruption. Two hand copies = the drift mechanism. | Medium |
| C14 | Docs/status files | `PROJECT.md` still says "Phase 1 — awaiting sign-off"; `STATE.json` says released/production-ready; `ARCHITECTURE.md` specifies Alpine.js (superseded twice: Petite-Vue `7cf853f`, Preact attempt `90ae6ec`). No `README.md` exists. | Low |
| C15 | `scripts/run_build.sh` | Machine-specific builder script (hardcoded `/home/ubuntu/…`, hermes/opencode calls) embedding the stale Option B prompt (axios/lru-cache/deprecated endpoint). Not a project asset. | Low |

### Decisions already made (do not re-litigate)

1. **Frontend = restore Petite-Vue** from `7cf853f` as the single clean copy,
   then fix its inherited bugs. Not Preact, not Alpine.
2. **Delete root `index.js`** (recoverable from git history). `server.js` +
   Option A (DuckDB-WASM in browser) is the only architecture.
3. **`docs/` is generated**: `public/` is the sole source; a sync script copies
   `public/* → docs/*` for GitHub Pages.

---

## 3. Ordered fix tasks by component

Execute in order; each step ends with its check passing before moving on.

### Task 1 — Restore the frontend shell: `public/index.html`
- Restore `git show 7cf853f:public/index.html` content (real HTML, Pico.css,
  Chart.js, Petite-Vue, DuckDB-WASM module script, `<div id="app">` form,
  `<noscript>` block).
- **Fix the base-path bug:** remove `<base href="/ipl-matchup-lab/">` (breaks
  local `server.js` at `http://localhost:3000/`). Use purely relative paths
  (`src="app.js"`, `register('sw.js')`) so the same files work at `/` locally
  and under `/ipl-matchup-lab/` on Pages with no `<base>` at all.
- Check: file starts with `<!doctype html>`; contains `id="app"`, the four
  selects/button/canvas the Petite-Vue template binds to.

### Task 2 — Restore + de-duplicate the frontend logic: `public/app.js`
- Restore `git show 7cf853f:public/app.js` as the **one** copy (~660 lines:
  constants → `SQL_QUERIES` → store → app object → `createApp(app).mount('#app')`).
  Delete all Preact/`esm.sh` imports and the HEAD manual-DOM tail
  (its `innerHTML` table/dropdown rendering is also an XSS-smell the
  Petite-Vue `v-text` templates avoid — restoring removes it for free).
- Verify `initDB` uses the local instance: `await db.registerFileURL(…)` where
  `db` is the `AsyncDuckDB` instance (correct in `7cf853f`), and
  `checkFreshness` compares against `this.etag`/`this.lastMod`
  (correct in `7cf853f` — no signal-shadowing bug there).
- Remove the duplicate `destroyChart()` definition and the unused `num()` copy
  if both remain after restore.
- **DuckDB load race:** `index.html` sets `window.duckdb` from a
  `type="module"` script while `app.js` (classic, deferred) may run first.
  In `mounted()`/`initDB`, wait/poll briefly for `window.duckdb` (or convert
  the duckdb import into `app.js` as a module import). Pick one; do not leave
  the race.
- Check: `node --check public/app.js` passes; grep finds exactly one
  `const PARQUET_URL`, one `createApp(app).mount`.

### Task 3 — Fix the SQL layer (highest-value logic fixes)
Extract pure SQL logic into a DOM-free ES module so tests can import the real
thing (see Task 6):
- Create `public/queries.js` exporting `SQL_QUERIES`, `ANALYSIS_LABELS`,
  `ANALYSIS_FIELD_CONFIG`, `escapeSqlString`, `isValidSeason`,
  `makeCacheKey`, `buildSQL`. `app.js` imports from it; tests import it too.
- **Fix `buildSQL` placeholder binding:** positional replacement in order
  (batter, bowler) — Q1's two `?`s get batter then bowler; single-param
  analyses get their one value. Escape **every** interpolated string with
  `escapeSqlString` (batter, bowler, season), not just season.
- **Validate required params per analysis** inside/before `buildSQL`
  (Q1 needs both; `batter_vs_team` needs batter; `bowler_vs_team` needs
  bowler; `phase_splits`/`season_trends` need batter XOR bowler — batter
  wins if both set; document that precedence in the UI label/help text).
- **Fix Q1 dismissal rule** to match the documented definition used by all
  other queries: `(player_dismissed = striker OR other_player_dismissed = striker)`,
  parenthesized. (Run-out handling for the *batter* dismissal count follows
  PREBUILD B4/DAT-02; bowler wickets keep `LOWER(wicket_type) <> 'run out'`.)
- Keep the corrected definitions consistent everywhere: legal balls =
  `wides IS NULL AND noballs IS NULL`; bowler runs conceded adds
  wides/no-balls via `COALESCE`; phases 0-based `0-5 / 6-14 / 15-19` on `over_no`.
- Check: new unit tests in Task 6 pass, incl. Q1 binding and `O'Brien` escaping.

### Task 4 — `server.js`: make it importable, honest CSP
- Refactor to export a `createServer()` factory and only `listen()` when run
  directly (ESM main-module check via `import.meta.url`), mirroring the old
  `index.js` pattern. This lets tests exercise the **real** server.
- CSP: with Petite-Vue restored, allowed origins are `cdn.jsdelivr.net`
  (Pico, Chart.js, petite-vue, DuckDB-WASM) — remove/confirm no `esm.sh`.
  Add `worker-src 'self' blob: https://cdn.jsdelivr.net` for the DuckDB worker;
  keep `connect-src 'self' https://api.tigzig.com https://cdn.jsdelivr.net`.
  Verify zero CSP violations in the browser console during Task 9 smoke test.
- Minor: for `HEAD`, end with no body explicitly; keep traversal guard,
  403/404/405 behavior, security headers as-is (they are correct).
- Check: `node --check server.js`; `npm start` serves `/`, `/app.js`, `/sw.js`.

### Task 5 — `public/sw.js`: match the real asset list
- Replace the stale Alpine CDN entry with the actual assets:
  petite-vue iife, pico css, chart.umd, `@duckdb/duckdb-wasm@1.29.0/+esm`
  (all `cdn.jsdelivr.net`). Bump `CACHE_NAME` to `ipl-matchup-lab-v4`
  (any bump < v4 risks serving the broken cached shell).
- Keep: network-first for `/app.js` + `/index.html`, network-only for
  `api.tigzig.com` (never cache Parquet/Range responses). Register with a
  relative path so it works under the Pages subpath.
- Check: first load → reload offline still shows the shell (Task 9).

### Task 6 — Tests: test the real code, add regression tests
- `tests/sql.test.js`: delete the copied `SQL_QUERIES`/`buildSQL`; import from
  `../public/queries.js`. Keep existing assertions, add:
  - Q1 binds batter **and** bowler distinctly (`striker='V Kohli' AND bowler='J Bumrah'`);
  - `O'Brien`-style escaping for batter and bowler;
  - `season_trends` with bowler selects the bowler template (BUG-03 regression);
  - unknown analysis incl. `'toString'`/`'constructor'` is rejected (whitelist `Set`, not object lookup).
- `tests/cache.test.js`: test the real cache helpers/key function from
  `queries.js` (and the store's TTL Map logic if extracted there); drop the mock class.
- `tests/server.test.js`: delete the inline copy-server; import `createServer`
  from `../server.js`, listen on port 0. Add: `POST /` → 405;
  `GET /index.html` body starts with `<!doctype html>` and contains `IPL Matchup Lab`
  **inside `<title>`/markup** (the old regex matched a JS comment — tighten it).
- Add a smoke assertion: `public/app.js` contains exactly one
  `createApp(app).mount` and no `esm.sh` (guards against re-corruption).
- Check: `npm test` green against real modules.

### Task 7 — Remove dead code + generate `docs/`
- Delete root `index.js`; remove its line from `scripts/verify.sh`
  (`node --check index.js` → `node --check server.js` + `node --check public/app.js`).
- Delete (or move to an `archive/` note) `scripts/run_build.sh` — machine-specific,
  embeds the deprecated Option B prompt. `scripts/verify.sh` stays.
- Add `scripts/sync-docs.sh`: `cp public/index.html public/app.js public/queries.js public/sw.js docs/`
  (use `mkdir -p`/`cp -f`, `set -euo pipefail`). Add npm script `"sync:docs"`.
  Run it; `git diff --no-index public docs` must be empty afterward.
  Note: Windows-hosted — the script is bash; run it via Git Bash/WSL, or make
  the npm script use a tiny Node copy script (`scripts/sync-docs.mjs`) for
  cross-platform use. Prefer the Node version.
- `verify.sh` gains: `diff -r public docs` must be empty (after sync), plus the
  existing secret scan and `npm test`.
- Check: `docs/` identical to `public/`; no references to `index.js` remain
  (`grep -r "index.js" --exclude-dir=node_modules .` only in history/docs).

### Task 8 — Write `README.md` (project summary)
Create `README.md` at repo root with exactly these sections, generated from
the *fixed* code (no aspirational claims):
1. **Title + one-liner** — IPL Matchup Lab: browser-side DuckDB-WASM analytics
   over TigZig IPL ball-by-ball data; no build step, no backend, no API key.
2. **Features** — table of the 5 analyses (inputs → outputs/metrics) + phase
   definitions (Powerplay 0-5, Middle 6-14, Death 15-19, 0-based `over_no`).
3. **Metric definitions** — legal balls, batter dismissals, bowler wickets
   (excl. run outs), runs conceded incl. extras, strike rate/economy/average.
4. **Quick start** — prerequisites Node ≥20; `npm start` → `http://localhost:3000`;
   `npm run dev` (watch); `npm test`; `scripts/verify.sh`.
5. **How it works** — diagram/`mermaid` or ASCII:
   Browser (Petite-Vue + Pico + Chart.js) → DuckDB-WASM Worker →
   `read_parquet('ipl.parquet')` → TigZig HTTPS Range requests;
   `server.js` local static host; in-memory TTL caches (queries 5 min,
   players 1 h) + ETag/Last-Modified freshness HEAD check; service worker.
6. **Project structure** — annotated tree (`server.js`, `public/{index.html,
   app.js, queries.js, sw.js}`, generated `docs/`, `tests/`, `scripts/`,
   `ARCHITECTURE.md`), noting `docs/` is generated — edit `public/` only.
7. **Data source & attribution** — TigZig Open Cricket Database
   (`ball_by_ball_ipl.parquet`, Cricsheet origin, refreshed twice daily),
   ODC-BY-1.0 license + required attribution line.
8. **Deployment** — local Node static server; GitHub Pages from `docs/`
   (run `npm run sync:docs` first); any static host works, no env config
   beyond optional `PORT` for `server.js`.
9. **Tech stack (pinned)** — DuckDB-WASM `@1.29.0` (MVP bundle, jsDelivr),
   Petite-Vue `0.4.1`, Pico.css `2`, Chart.js `4.4.3`, Node http static server,
   `node:test`. Explicitly: no npm runtime dependencies, no build step.
10. **Testing** — what each suite covers now that tests import real modules.
11. **Known limitations** — modern browser + internet/CDN required; first load
    downloads WASM bundle; queries run on client CPU; only the IPL
    ball-by-ball Parquet is used.
12. **Related docs** — links to `ARCHITECTURE.md` (Option A rationale) with a
    note that `GRILL_REPORT.md`/`QA_REPORT.md`/`RE_GRILL_REPORT.md`/
    `PREBUILD_*.md` are dated pre-rewrite reports and describe earlier states.
Also fix the stale one-liners in `PROJECT.md` (Phase 1 → released/Option A)
and `STATE.json` notes after the fix is verified — or supersede both by
pointing readers to `README.md`. Do not leave "production-ready / 28 tests pass"
claims until Task 9 passes.

### Task 9 — Validation (all must pass before calling it fixed)
Automated:
- `node --check server.js && node --check public/app.js && node --check public/queries.js`
- `npm test` (real-module suites incl. new regression tests)
- `bash scripts/verify.sh` (Git Bash/WSL on Windows) — syntax + tests + secret scan + `public/`≡`docs/`
- `git diff --no-index public docs` empty

Manual browser smoke (record results; fix and re-run on any failure):
- `npm start`, open `http://localhost:3000` — player dropdowns populate,
  no console errors, no CSP violations.
- Run **all 5 analyses** with real names from the dropdowns (e.g. a known
  batter vs a known bowler from the data, season filter on/off) —
  table + chart render; Batter-vs-Bowler returns non-empty rows for a real pair.
- Repeat a run → served from cache (subtitle shows `cached`).
- Reload offline → shell loads from service worker (data queries may fail gracefully).
- Security spot-checks: `GET /../server.js` → 403, `POST /` → 405,
  `GET /nonexistent.html` → 404.
- Pages-path check: serve `docs/` under a subpath locally (or after push,
  check the Pages URL) — relative assets resolve, SW registers.

## 4. Risks / failure modes to watch during implementation

- **DuckDB-WASM CDN load race** (`window.duckdb` timing) — the likeliest
  residual bug after restore; Task 2's wait handles it, Task 9 must confirm.
- **TigZig availability/CORS/Range changes** — external dependency; if the
  Parquet fetch fails, the app must show the error box (it does), not hang.
  Out of scope: offline Parquet fallback (documented Option B pivot in
  `ARCHITECTURE.md` is the contingency, not part of this fix).
- **Stale service-worker cache** on existing users' browsers — the `v4` bump
  plus network-first for `app.js`/`index.html` is the mitigation; call it out
  in the commit message.
- **Windows shell**: `scripts/*.sh` need Git Bash/WSL; prefer the Node-based
  `sync-docs.mjs` so `npm run sync:docs` works in PowerShell too.

## 5. Out of scope

- Reviving Option B (`index.js`, server-side SQL API) or Option C (SQLite).
- Preact/Alpine rewrites; any bundler/build step; DuckDB `threads` bundle
  (COOP/COEP) upgrade.
- New analyses, new datasets, auth, accounts, persistence.
- Rewriting the historical reports (`GRILL/QA/PREBUILD_*`, `architecture-diagram.html`) —
  README links them with a dated-superseded caveat only.

## 6. Acceptance criteria

- [ ] `public/index.html` is valid HTML shell; app loads locally and from `docs/` Pages path.
- [ ] `public/app.js` single copy, `node --check` clean, no duplicate declarations, no `esm.sh`.
- [ ] All 5 analyses return correct results in browser smoke test (Q1 binds both players).
- [ ] `tests/` import real modules; `npm test` green; regression tests for C1/C2/C5 present.
- [ ] Root `index.js` gone; no dangling references; `verify.sh` checks `server.js`.
- [ ] `docs/` generated from `public/`, `diff -r` empty, sync script committed.
- [ ] `README.md` exists with all 12 sections, accurate to the fixed code.
- [ ] `sw.js` cache bumped with the real asset list; `server.js` CSP clean in console.
- [ ] Commit message calls out the SW cache bump and the `90ae6ec` corruption repair.

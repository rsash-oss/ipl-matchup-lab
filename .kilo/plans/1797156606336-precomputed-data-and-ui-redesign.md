# IPL Matchup Lab — Rebuild Plan: Precomputed Data + New UI

## 0. Diagnosis (why landing page loads but nothing works)

Verified against code + live TigZig manifest (2026-12-13: `ball_by_ball_ipl.parquet` = 921,880 B, 295,732 rows, refreshed daily — link is healthy):

1. `public/index.html:24` loads `app.js` as a classic script, but `public/app.js:4` uses ES-module `import` → SyntaxError, app never mounts. Static HTML/Pico render, so page *looks* alive.
2. Even past that, `app.js:306,309,328,386` calls `this.$store.*` (Alpine leftover); Petite-Vue provides no `$store` → init throws immediately.
3. Boot is serial and fragile: poll ≤5s for `window.duckdb` (set by inline module via `+esm`) → WASM instantiate → redundant `CREATE VIEW ... read_parquet(URL)` on top of `registerFileURL` (`app.js:105-111`) → runtime `HEAD` freshness → 3 separate full-parquet `DISTINCT` scans before any dropdown populates. No staged progress, no retry, no timeout recovery.
4. `public/app.js` never executed by tests (`tests/server.test.js:85-91` only regex-matches `createApp(app).mount`) → false-green QA/RE_GRILL reports.
5. HTML invalid (`<main>`/`<div id="app">` unclosed, `index.html:161-164`); chart canvas has no fixed-height container while Chart.js uses `maintainAspectRatio:false`.

**Conclusion:** runtime DuckDB-WASM-over-remote-Parquet is the flaw. Dataset is tiny (900 KB) with only 5 fixed aggregations — query engine in browser is unnecessary cost/risk.

## 1. Core functionality to preserve (metric semantics locked)

From `public/queries.js` + README — keep exactly, move SQL to build time:
- Analyses: Batter-vs-Bowler (H2H), Phase Splits (PP ov0-5/Mid 6-14/Death 15-19), Season Trends, Batter-vs-Team, Bowler-vs-Team.
- Legal balls: `wides IS NULL AND noballs IS NULL` (denominators for SR/economy/RPO).
- Batter dismissals: `player_dismissed = striker OR other_player_dismissed = striker`.
- Bowler wickets: `wicket_type NOT NULL AND LOWER(wicket_type) <> 'run out'`; bowler runs conceded includes wides/no-balls.
- Rates: SR `runs*100/legal`, economy `runs_conc*6/legal`, average `runs/dismissals|wickets`, all `NULLIF`-guarded, `ROUND(...,2)`.

## 2. Design decisions (binding)

| # | Decision |
|---|---|
| D1 | **Build-time precompute only.** Browser never fetches TigZig, never loads DuckDB/WASM/Petite-Vue. Runtime = static shell + JSON shards + Chart.js. |
| D2 | Build script `scripts/build-data.mjs` (Node ESM) downloads Parquet once to `.cache/ipl.parquet` (gitignored), aggregates with `@duckdb/node-api` (**devDependency, exact-pinned**), reusing existing SQL moved to `scripts/sql.mjs` with local-file path substituted for `ipl.parquet`. |
| D3 | Output shards in `public/data/` (committed, synced to `docs/`): `manifest.json` {sourceUrl, etag, lastModified, generatedAt, sourceRows, file list}, `players.json` {batters, bowlers, seasons} (loaded first), `head-to-head.json` (map `batter\|bowler`→row, all-seasons), `phase.json` {batter:{name:[3]}, bowler:{name:[3]}}, `trends.json` {batter:{name:[per-season]}, bowler:{...}}, `vs-team.json` {batter:{name:[rows]}, bowler:{name:[rows]}}. Minified, keys sorted. |
| D4 | **Season simplification (deliberate):** Phase/Vs-Team/H2H precomputed all-seasons (selector hidden on those tabs); Trends keeps per-season rows with optional client-side highlight/filter. Legacy per-season filter on phase/vs-team is dropped — rates recomputed from summed counters would be the future path, out of scope here. |
| D5 | Freshness: default `npm run build:data` does `HEAD` first, skips download/regen if ETag matches `manifest.json` (`--force` bypasses). UI shows manifest `generatedAt` + coverage as data badge. Upstream refreshes twice daily; staleness is visible, not hidden. |
| D6 | UI: vanilla ES-module app, no framework. Drop Pico + Petite-Vue; small custom `styles.css` (CSS vars, dark theme, responsive). Keep Chart.js 4.4.3 CDN as progressive enhancement (table renders even if CDN fails). |
| D7 | `server.js` kept (static only); CSP trimmed (remove `api.tigzig.com`, worker-src DuckDB). `sw.js` rewritten (bump cache name to force clean): precache shell+`players.json`, stale-while-revalidate for data shards, no TigZig/DuckDB branches. |
| D8 | `docs/` still generated for GitHub Pages; `scripts/sync-docs.mjs` extended from 4-file list to recursive `public/`→`docs/` copy. All runtime paths relative. |

## 3. UI specification

- **Header:** title/subtitle + data badge from manifest (`295,732 deliveries · seasons 2007/08–YYYY · updated <date> · TigZig/Cricsheet, ODC-BY-1.0` with source link).
- **Analysis tabs** (`role=tablist`, 5 tabs) instead of dropdown. Controls change per tab — irrelevant fields are *hidden*, not disabled:
  - H2H: Batter combobox + Bowler combobox. Phase/Trends: Batter|Bowler segmented toggle + one combobox (Trends adds season highlight select). Batter-vs-Team: batter only. Bowler-vs-Team: bowler only.
- **Combobox:** text input + native `<datalist>` over players list, validated against loaded list; invalid name → inline error, never silent empty query.
- **Default state:** H2H tab, batter `V Kohli`, bowler `JJ Bumrah`, auto-runs as soon as `head-to-head.json` loads — first paint shows insight, not empty form.
- **Results panel:** KPI cards row (per-analysis metrics from row) → chart (`div.chart-wrap{height:320px}`, canvas fills; destroy-before-create retained) → table (sticky header, numeric right-aligned) → definition footnote (legal-ball/dismissal rules, one line each).
- **States:** skeleton shimmer on controls until `players.json` (~instant); spinner + label inside results panel during first shard fetch only (memory-cached after); per-panel error with **Retry** button (form stays usable); empty-result message suggesting other player. `aria-live=polite` result summary, labelled controls, visible focus, `prefers-reduced-motion` respected.
- **Mobile:** single column, tabs horizontally scrollable, KPI grid 2-col.

## 4. Implementation tasks (ordered)

1. **Build pipeline** — `scripts/sql.mjs` (SQL from `public/queries.js`, local-path param, D4 grains, plus `DESCRIBE` assert of expected columns to fail loudly on TigZig schema drift); `scripts/build-data.mjs` (HEAD/etag skip, retry×3 + timeout on download, one DuckDB session, deterministic shard writes, manifest last, console summary of rows/bytes per file, non-zero exit on 0-row players/shards); pin `@duckdb/node-api` in `devDependencies`; add `"build:data"` script. Run it; commit generated `public/data/*.json`.
2. **Runtime data layer** — `public/data-client.js`: fetch `data/manifest.json` then `players.json` immediately; lazy-load other shards on first need; in-memory Map cache; fetch-impl injectable for tests; typed errors with retry info. `public/format.js`: `prettyHeader/formatValue` moved from `queries.js`; numeric formatter returns number-or-null (no `num()` string bug).
3. **UI rewrite** — replace `public/index.html` (valid markup, `<script type="module" src="app.js">`, no inline module/Petite-Vue/Pico), `public/app.js` (vanilla render functions, tabs/comboboxes/KPI/chart/table, all §3 states), new `public/styles.css`. Delete `public/queries.js`.
4. **SW + server** — rewrite `public/sw.js` per D7; trim CSP in `server.js` (keep traversal/method/MIME guards unchanged).
5. **Docs sync** — recursive copy in `scripts/sync-docs.mjs`; run `npm run sync:docs`.
6. **Tests** — replace SQL/cache suites: `tests/data.test.js` (manifest⇄shards consistency: every bowler/batter key exists in players, trends sorted, phase=3 rows, H2H Kohli–Bumrah balls>0, file-size budgets: players <60 KB raw, total data <3 MB raw — warn/fail threshold 5 MB), `tests/format.test.js`, updated `tests/server.test.js` smoke (module script tag present; no `duckdb`/`petite-vue`/`$store` strings in `public/`; `GET /data/players.json` 200). Remove obsolete `sql.test.js`/`cache.test.js` coverage (SQL now exercised by build + data tests).
7. **Docs** — README: new pipeline diagram + “refresh data” instructions + freshness semantics + attribution. Banner at top of `ARCHITECTURE.md`: superseded by this plan (do not delete history).
8. **Optional stretch (only after 1–7 green):** `.github/workflows/refresh-data.yml` — twice-daily cron, `npm run build:data` (etag-skip keeps it cheap), sync docs, commit-if-changed.

## 5. Risks & contingencies

- `@duckdb/node-api` native install fails on Windows → fallback: pure-JS aggregation in build script from `ball_by_ball_ipl.csv.gz` (same metric definitions, golden-checked against §6 spot values). Decide at task 1, don't do both.
- `head-to-head.json` oversize → pre-agreed: shard by batter initial letter; UI loads one shard. Triggered only if >5 MB raw budget breached.
- TigZig schema drift → `DESCRIBE` assert fails build loudly instead of shipping empty UI.
- Chart.js CDN down → table/KPIs still render, chart area shows inline notice.
- Stale snapshot → manifest badge + etag-skip refresh script; optional GH Action (task 8) closes gap.

## 6. Validation

1. `npm run build:data` against live link: logs `295,732` source rows; shard sizes within budget.
2. `npm test` green (new suites); `node scripts/sync-docs.mjs` parity `docs/` == `public/`.
3. `npm start`, browser checklist: cold load — controls populated from `players.json` without any DB step; default H2H auto-renders KPI+chart+table; all 5 tabs render; invalid combobox name errors inline; Trends highlight works; shard fetch failure shows Retry panel; reload offline works from SW.
4. Spot-check vs direct SQL on `.cache` parquet: Kohli–Bumrah balls/runs/SR; Bumrah Death economy; Dhoni season-trend runs for one season — must match committed JSON.
5. Curl smoke: `/`, `/app.js`, `/data/players.json`, `/data/manifest.json` → 200 + correct MIME; `POST /` → 405.

## 7. Out of scope

Live/at-runtime TigZig queries, backend API, accounts, new analyses, per-season Phase/Vs-Team filters, vendoring Chart.js. Rollback: revert commit — `docs/` generation path unchanged, SW cache-name bump clears old caches on activate.

# IPL Matchup Lab

Precomputed IPL ball-by-ball analytics — the browser never queries a database. A build script aggregates the TigZig Parquet once into small JSON shards; the runtime is a static shell + shards + Chart.js.

## Features

Five analyses, all computed at build time from the same SQL/metric definitions the old runtime used:

| # | Analysis | Inputs | Outputs / metrics |
|---|----------|--------|-------------------|
| 1 | Batter vs Bowler | Batter + Bowler | Matches, balls faced, runs, dismissals, strike rate |
| 2 | Phase Splits | Batter or bowler | Powerplay / Middle / Death: matches, balls, runs (or runs conceded), dismissals/wickets, strike rate/economy (+ average for bowlers) |
| 3 | Season Trends | Batter or bowler, optional season highlight | One row per season: matches, balls, runs (or runs conceded), dismissals/wickets, strike rate, average/economy |
| 4 | Batter vs Team | Batter | Opponent team: matches, balls faced, runs, dismissals, strike rate, average |
| 5 | Bowler vs Team | Bowler | Opponent team: matches, balls bowled, runs conceded, wickets, economy, average, strike rate |

**Phase definitions** (`over_no` is 0-based): Powerplay 0–5, Middle 6–14, Death 15–19.

**Season simplification (deliberate):** Head-to-head, Phase Splits and Vs-Team are precomputed over *all seasons* (there is no season selector on those tabs). Season Trends keeps one row per season; its season selector only highlights a season in the chart/table. A per-season Phase/Vs-Team filter would require recomputing rates from summed counters and is out of scope.

## Metric definitions

- **Legal balls**: deliveries where `wides IS NULL AND noballs IS NULL`. Used for balls-faced denominators, strike rate, economy, and runs-per-over.
- **Batter dismissals**: `(player_dismissed = striker OR other_player_dismissed = striker)` — all dismissal types credited to the selected batter.
- **Bowler wickets**: `wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out'` — run outs excluded.
- **Bowler runs conceded**: `runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)` — includes wides and no-balls.
- **Strike rate**: `runs * 100.0 / legal_balls`. **Economy**: `runs_conceded * 6.0 / legal_balls`. **Average**: `runs_conceded / wickets` (bowler) or `runs / dismissals` (batter). All rates are `NULLIF`-guarded and rounded to 2 decimals in SQL.

## Quick start

Prerequisites: Node.js ≥ 20.

```bash
npm start          # static server → http://localhost:3000  (PORT env optional)
npm run dev        # auto-restart on change
npm test           # node:test suites (data shards, format/data-client, server smoke)
bash scripts/verify.sh   # syntax + tests + secret scan + docs/public parity (Git Bash / WSL)
```

No install is needed to *run* the app (zero runtime dependencies). `npm install` is only needed to *refresh data* (devDependency `@duckdb/node-api`, exact-pinned).

## Refreshing the data

```bash
npm install          # once (devDependency only)
npm run build:data   # HEAD-check upstream; download + regenerate only if changed
npm run sync:docs    # copy public/ → docs/ for GitHub Pages
```

- `scripts/build-data.mjs` sends a `HEAD` request first. If the ETag still matches `public/data/manifest.json` it skips the download/regeneration (`--force` bypasses: `npm run build:data -- --force`).
- Downloads (with retry ×3 and timeouts) go to gitignored `.cache/ipl.parquet`; aggregation runs in one in-memory DuckDB session via `@duckdb/node-api` and the SQL in `scripts/sql.mjs`. A `DESCRIBE` assertion fails the build loudly if upstream column names drift.
- Shards are written minified with sorted keys; `manifest.json` is written last. A zero-row shard aborts the build without writing empty UI data.
- **Windows note:** if Node refuses to load the native DuckDB binary (Application Control / Mark-of-the-Web), run once:
  `Unblock-File node_modules\@duckdb\node-bindings-win32-x64\duckdb.node`

### Freshness semantics

Upstream refreshes twice daily. The committed snapshot's age is always visible, never hidden: the header badge shows delivery count, season range, and `generatedAt` from `manifest.json`. Run `npm run build:data` to pull newer data; until then the app serves the committed snapshot (the service worker stale-while-revalidates shards).

### Head-to-head shard encoding

There are ~31k batter×bowler pairs, so head-to-head is sharded by batter initial (`public/data/head-to-head/<A-Z>.json`); the UI loads only the shard it needs. Keys are `batter|bowler`; values are compact arrays `[matches, balls_faced, runs, dismissals, strike_rate]` (the key already encodes batter/bowler). `public/data-client.js` (`H2H_FIELDS`, `decodeHeadToHeadRow`) mirrors this order and expands values back to full row objects for rendering.

## How it works

```mermaid
flowchart LR
    Parquet["TigZig ball_by_ball_ipl.parquet"] -->|build-data.mjs<br/>HEAD/etag-skip, DuckDB Node| Shards["public/data/*.json<br/>(committed snapshot)"]
    Shards --> Browser["Browser<br/>vanilla module + Chart.js<br/>(no DB engine, no remote data)"]
    Server["server.js<br/>local static host"] -->|serves| Browser
    SW["Service worker (v5)<br/>shell precache + SWR shards"] --> Browser
```

1. `npm run build:data` aggregates the Parquet into `public/data/` shards (players, per-letter head-to-head, phase, trends, vs-team) plus `manifest.json`.
2. The browser loads `index.html` → `app.js` (ES module) fetches `data/manifest.json` + `data/players.json` immediately, lazy-loads other shards on first use, and caches them in memory.
3. Controls populate from `players.json`; the default view (V Kohli vs JJ Bumrah) auto-renders KPI cards, chart and table as soon as its shard arrives.
4. `server.js` statically hosts `public/` locally; `docs/` is a recursive generated copy for GitHub Pages (`npm run sync:docs`).

## Project structure

`public/` is the sole source of truth; `docs/` is generated.

```
ipl-matchup-lab/
├── package.json              # "type":"module"; @duckdb/node-api is a devDependency (build only)
├── server.js                 # Node http static server; createServer() factory
├── public/                   # sole source (edited here)
│   ├── index.html            # valid shell: tabs + combobox form + results regions; module script
│   ├── app.js                # vanilla UI: tabs, validation, KPIs, Chart.js, table, states
│   ├── data-client.js        # shard loader: lazy fetch, memory cache, typed errors, H2H decode
│   ├── format.js             # prettyHeader / formatValue / toNumber
│   ├── styles.css            # custom dark theme (CSS vars, responsive, reduced-motion)
│   ├── sw.js                 # service worker v5: shell precache, SWR for /data/
│   └── data/                 # committed precomputed shards + manifest.json
├── docs/                     # generated recursive copy of public/ (GitHub Pages)
├── scripts/
│   ├── build-data.mjs        # download + aggregate + write shards (npm run build:data)
│   ├── sql.mjs               # build-time SQL (locked metric semantics) + schema guard list
│   ├── sync-docs.mjs         # recursive public/ -> docs/ copy (npm run sync:docs)
│   └── verify.sh             # syntax + tests + secret scan + parity
└── tests/
    ├── data.test.js          # manifest⇄shard consistency, spot values, size budgets
    ├── format.test.js        # format.js + data-client units (cache, typed errors, decode)
    └── server.test.js        # real createServer smoke incl. /data/*.json and legacy-string scan
```

Edit `public/` only, then run `npm run sync:docs`.

## Data source & attribution

- **TigZig Open Cricket Database** — `ball_by_ball_ipl.parquet` (921,880 B, 295,732 rows at last build)
- Origin: Cricsheet (cricsheet.org), refreshed twice daily
- License: **ODC-BY-1.0** — attribution required:

> Data sourced from the TigZig Open Cricket Database, derived from Cricsheet, licensed under ODC-BY-1.0.

## Deployment

- **Local**: `npm start` → `http://localhost:3000` (optional `PORT`).
- **GitHub Pages**: serve from `docs/` — run `npm run build:data` (to refresh) and `npm run sync:docs`, then enable Pages from `docs/`. All asset paths are relative, so the same files work at `/` locally and under a subpath on Pages.
- **Any static host** works — runtime has no dependencies beyond the Chart.js CDN (progressive enhancement: KPIs/table render even if it fails).

## Tech stack

| Layer | Choice | Notes |
|-------|--------|-------|
| Data build | `@duckdb/node-api` (exact-pinned devDependency) | build-time only, never shipped to the browser |
| UI | vanilla ES modules | no framework, no build step for the browser bundle |
| Styling | custom `styles.css` | CSS vars, dark theme, responsive |
| Charts | Chart.js `4.4.3` | CDN, progressive enhancement |
| Static server | Node `http` | `server.js`, CSP trimmed to same-origin + Chart.js CDN |
| Tests | `node:test` | `tests/` |

## Testing

- `tests/data.test.js` — manifest⇄shard consistency (player keys, phase subsets/order, trends sorted, vs-team ordering), golden spot values (Kohli–Bumrah 110 balls / 164 runs / SR 149.09; Bumrah Death economy 8.19; Dhoni 2007/08 runs 414), size budgets (players <60 KB; total <5 MB, warned above 3 MB).
- `tests/format.test.js` — `format.js` helpers (incl. number-or-null `toNumber`) and `data-client.js` units with an injected fake fetch (caching, typed retryable errors evicted for retry, H2H decode).
- `tests/server.test.js` — real `createServer` on port 0: 200/404/405/403, MIME types, `/data/players.json` + `/data/manifest.json`, trimmed CSP, traversal guard, and a scan asserting no legacy runtime strings remain under `public/`.

Run with `npm test`.

## Known limitations

- Snapshot data: freshness depends on running `npm run build:data` (visible via the header badge).
- Phase/Vs-Team are all-seasons only (see the season simplification note above).
- Chart.js comes from a CDN; without it you still get KPIs and tables.
- Comboboxes require an exact (case-insensitively canonicalised) player name from the loaded lists.

## Related docs

- `ARCHITECTURE.md` — dated pre-rewrite architecture report, kept for history; superseded by this README and the rebuild plan in `.kilo/plans/`.
- `GRILL_REPORT.md`, `QA_REPORT.md`, `RE_GRILL_REPORT.md`, `PREBUILD_*.md` — dated historical reports.

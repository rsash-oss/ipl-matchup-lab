# IPL Matchup Lab — Architecture Proposal (v2: Local-First)

> **Superseded (2026-12-13):** This document describes the retired browser-side query-engine design. It has been superseded by the precomputed-data rebuild (`.kilo/plans/1797156606336-precomputed-data-and-ui-redesign.md`): build-time aggregation into JSON shards via `scripts/build-data.mjs`, with no runtime database engine in the browser. Kept for history — do not implement from this document. See `README.md` for the current architecture.

**Project slug:** `ipl-matchup-lab`
**Phase:** Architecture → awaiting human sign-off
**Owner / Role:** ProductLab-Architect

---

## 1. Requirements Summary

| Requirement | Detail |
|-------------|--------|
| Stack | Lightweight single-page web app (no heavy framework / no build step preferred) |
| Data source | TigZig Open Cricket Database — **bulk downloads only** (live SQL API deprecated) |
| Primary file | `ball_by_ball_ipl.parquet` (902 KB, 295,732 rows) via HTTPS with Range + CORS |
| Full DB option | `cricket_all_tables.duckdb.zip` (15.9 MB, all tables + views) |
| Update frequency | Twice daily (Cricsheet source) |
| Analyses | 1. Batter vs Bowler  2. Phase Splits (PP 1-6 / Middle 7-15 / Death 16-20)  3. Season Trends  4. Batter vs Team  5. Bowler vs Team |
| Performance | < 1s query response (p50), < 2s p95 |
| Concurrency | Max 2 concurrent background downloads/processing (TigZig rate limit: 3k/min, 25k/day) |
| Caching | TTL cache for query results + file freshness tracking |
| UI | Alpine.js + Pico.css + Chart.js (CDN) — reactive, classless, charting; **no build step** |

---

## 2. Critical Discovery: TigZig New Delivery Model

| Aspect | Detail |
|--------|--------|
| **Live SQL API** | `POST https://db-mcp.tigzig.com/v1/query/duckdb` — **DEPRECATED**, returns `{"error":{"code":"REJECTED","message":"Rejected."}}` |
| **Bulk download index** | `https://db-mcp.tigzig.com/downloads` (JSON manifest) |
| **File URL pattern** | `https://api.tigzig.com/cricket/v1/download/{filename}` |
| **IPL Parquet** | `ball_by_ball_ipl.parquet` — **902 KB**, 295,732 rows |
| **IPL CSV.gz** | `ball_by_ball_ipl.csv.gz` — 3.3 MB |
| **Full DuckDB DB** | `cricket_all_tables.duckdb.zip` — **15.9 MB**, all tables + split views |
| **Full SQLite DB** | `cricket_all_tables.sqlite.gz` — 99 MB |
| **Range requests** | ✅ **Supported** (HTTP 206 Partial Content) |
| **CORS** | ✅ `access-control-allow-origin: *` |
| **Rate limits** | 3,000 req/min, 25,000 req/day (generous) |
| **License** | ODC-BY-1.0 (attribution required) |
| **Data freshness** | Refreshed twice daily; `Last-Modified` / `ETag` headers for cache validation |

> **Key implication:** The 902 KB IPL Parquet is small enough to download entirely on startup, but also supports efficient Range reads for DuckDB WASM. The pre-built DuckDB database (15.9 MB) offers 1.1–5× faster queries than raw Parquet.

---

## 3. System Diagram

A dark-themed SVG architecture diagram is provided alongside this document:

- **File:** `architecture-diagram.html` (standalone, open in any browser)
- **Components vary by option** — see Option diagrams below

---

## 4. Option A: **DuckDB WASM (Browser-Side Query Engine)** — *Default Recommendation*

Run DuckDB entirely in the browser via WebAssembly. Query the remote `ball_by_ball_ipl.parquet` directly over HTTPS using HTTP Range requests — **no server-side query layer needed**.

### Dependencies (all CDN, no npm install for query engine)

| Package | Purpose | Delivery |
|---------|---------|----------|
| `@duckdb/duckdb-wasm` | WASM DuckDB + Web Worker | jsDelivr CDN (~6–10 MB gzipped base bundle) |
| Alpine.js | UI reactivity | CDN |
| Pico.css | Styling | CDN |
| Chart.js | Charts | CDN |

### File Layout

```
/home/ubuntu/projects/ipl-matchup-lab/
├── package.json              # Only for static server (optional)
├── server.js                 # Tiny static file server (Node http) — ~50 lines
├── public/
│   ├── index.html            # Single-page UI
│   ├── app.js                # Alpine.js component + DuckDB WASM init + query logic
│   └── sw.js                 # Optional: Service Worker for WASM/Parquet caching
└── ARCHITECTURE.md
```

### How It Works

1. **Startup**: Browser loads `index.html` → Alpine.js mounts → `app.js` initializes DuckDB WASM (Web Worker, `base` bundle).
2. **Data access**: Register remote Parquet via `db.registerFileURL('ipl.parquet', 'https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet', HTTP, false)` with `forceFullHTTPReads: false`.
3. **Query**: User selects analysis → Alpine builds SQL → DuckDB WASM executes in Web Worker → only required column chunks/row groups transferred via Range requests → results returned as Arrow/JS objects → charts render.
4. **Caching**: 
   - **Query results**: In-memory TTL cache (Alpine store, 5 min default)
   - **WASM bundle**: Browser cache (CDN `Cache-Control: immutable`)
   - **Parquet chunks**: Browser HTTP cache (TigZig sends `max-age=43200`, `ETag`)
   - **Data freshness**: On app load, `HEAD` the Parquet URL → compare `ETag`/`Last-Modified` → if changed, invalidate local caches.
5. **Concurrency**: Natural browser limit (single Web Worker). Background downloads (if any) limited to 2 via simple queue.

### SQL Queries (against `read_parquet('ipl.parquet')`)

```sql
-- Q1: Batter vs Bowler
SELECT striker AS batter, bowler,
  COUNT(*) AS balls_faced, SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / COUNT(*), 2) AS strike_rate
FROM read_parquet('ipl.parquet')
WHERE striker = ? AND bowler = ? [AND season = ?]
GROUP BY striker, bowler;

-- Q2: Phase Splits (over_no 0-based: PP 0-5, Mid 6-14, Death 15-19)
SELECT CASE
  WHEN over_no BETWEEN 0 AND 5 THEN 'Powerplay (1-6)'
  WHEN over_no BETWEEN 6 AND 14 THEN 'Middle (7-15)'
  WHEN over_no BETWEEN 15 AND 19 THEN 'Death (16-20)'
  END AS phase,
  COUNT(*) AS balls, SUM(runs_off_bat) AS runs,
  ROUND(SUM(runs_off_bat) * 6.0 / COUNT(*), 2) AS runs_per_over
FROM read_parquet('ipl.parquet')
WHERE (striker = ? OR bowler = ?) [AND season = ?]
GROUP BY 1 ORDER BY MIN(over_no);

-- Q3: Season Trends
SELECT season, COUNT(*) AS balls, SUM(runs_off_bat) AS runs,
  ROUND(SUM(runs_off_bat) * 100.0 / COUNT(*), 2) AS strike_rate
FROM read_parquet('ipl.parquet')
WHERE striker = ? [AND season = ?]
GROUP BY season ORDER BY season;

-- Q4: Batter vs Team
SELECT bowling_team AS opponent_team, COUNT(*) AS balls_faced,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / COUNT(*), 2) AS strike_rate
FROM read_parquet('ipl.parquet')
WHERE striker = ? [AND season = ?]
GROUP BY bowling_team ORDER BY runs DESC;

-- Q5: Bowler vs Team
SELECT batting_team AS opponent_team, COUNT(*) AS balls_bowled,
  SUM(runs_off_bat + COALESCE(wides,0) + COALESCE(noballs,0)) AS runs_conceded,
  SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END) AS wickets,
  ROUND(SUM(runs_off_bat + COALESCE(wides,0) + COALESCE(noballs,0)) * 6.0 / COUNT(*), 2) AS economy
FROM read_parquet('ipl.parquet')
WHERE bowler = ? [AND season = ?]
GROUP BY batting_team ORDER BY wickets DESC;
```

### Pros

| ✅ | Zero server-side query logic — **simplest backend** (static file server only) |
| ✅ | No Node.js native dependencies — runs on any static host (GitHub Pages, Netlify, Vercel, Cloudflare Pages) |
| ✅ | TigZig Range + CORS support verified — **remote Parquet queries work** |
| ✅ | 902 KB Parquet is tiny — even full download is < 1s on broadband |
| ✅ | Natural horizontal scaling — each browser does its own query work |
| ✅ | Data always fresh — reads directly from source, no stale server cache |
| ✅ | Web Worker keeps UI responsive during queries |
| ✅ | Matches "no build step" requirement perfectly |

### Cons

| ⚠️ | WASM bundle ~6–10 MB gzipped (one-time, cached) |
| ⚠️ | First query slower (WASM init + Parquet metadata fetch ~500–800ms) |
| ⚠️ | Requires modern browser (Wasm exception handling, SharedArrayBuffer not needed for `base` bundle) |
| ⚠️ | Large result sets (>10k rows) cross Wasm→JS boundary — keep queries aggregated (we do) |
| ⚠️ | Depends on TigZig uptime / Range/CORS continuity (mitigated: can fallback to local download) |

### TigZig Compatibility

- **Range requests**: Verified working (HTTP 206, `accept-ranges: bytes`)
- **CORS**: `access-control-allow-origin: *` verified
- **Rate limits**: 3k/min — browser-driven queries stay well under
- **Data freshness**: `ETag` + `Last-Modified` headers enable client-side freshness checks

---

## 5. Option B: **Node.js + `@duckdb/node-api` (Server-Side DuckDB)** — *Alternative*

Run DuckDB natively in Node.js on the server. Download the **pre-built DuckDB database** (`cricket_all_tables.duckdb.zip`, 15.9 MB) on startup / schedule, unzip, and query locally. Exposes `/api/query` JSON endpoints like the original architecture.

### Dependencies

| Package | Purpose | Version |
|---------|---------|---------|
| `@duckdb/node-api` | Official DuckDB Node.js bindings (Neo API) | ^1.x |
| `axios` | HTTP download of DB file | ^1.7.x |
| `lru-cache` | In-memory TTL cache | ^10/11.x |
| `unzipper` / `zlib` | Unzip `.duckdb.zip` | built-in / ^0.10.x |

### File Layout

```
/home/ubuntu/projects/ipl-matchup-lab/
├── package.json
├── index.js                 # Node HTTP server + DuckDB + download + cache + concurrency
├── data/                    # Downloaded DB file (gitignored)
│   └── cricket.duckdb
├── public/
│   ├── index.html
│   └── app.js               # Alpine.js (fetches /api/query, /api/players)
└── ARCHITECTURE.md
```

### How It Works

1. **Startup**: `index.js` checks `data/cricket.duckdb` exists and is fresh (compare `HEAD` ETag of `cricket_all_tables.duckdb.zip` vs stored). If missing/stale → download (stream + unzip) → open DB.
2. **Query**: Browser calls `/api/query?analysis=...` → server builds SQL → `@duckdb/node-api` executes → JSON response.
3. **Caching**: 
   - Query results: `lru-cache` TTL (5 min)
   - DB file: refreshed on schedule (twice daily via cron or startup check)
   - Player lists: cached 1 hour
4. **Concurrency**: Semaphore (max 2) — though local DuckDB is fast enough that contention is minimal.
5. **Player dropdowns**: `SELECT DISTINCT striker FROM ball_by_ball_ipl` etc. (cached).

### SQL Queries (against local DuckDB tables/views)

Same as original architecture but table is `ball_by_ball_ipl` (physical table) or `ball_by_ball_ipl` view in the pre-built DB. The pre-built DB includes split views (`ball_by_ball_t20_men`, etc.) and `match_info`, `match_players`, `people`.

### Pros

| ✅ | **Best query performance** — pre-built DB 1.1–5× faster than Parquet |
| ✅ | Full SQL, joins, window functions, no Wasm overhead |
| ✅ | Works offline after DB download (no TigZig dependency at query time) |
| ✅ | Familiar server-side architecture — easy to debug, log, monitor |
| ✅ | Can serve multiple clients from one DB — efficient resource use |
| ✅ | No WASM bundle download for clients |

### Cons

| ⚠️ | 15.9 MB download + unzip on startup / refresh (once per 12h) |
| ⚠️ | Native binary dependency (`@duckdb/node-api` downloads prebuilt binaries) |
| ⚠️ | Server must have disk space (~50 MB for DB + unzip temp) |
| ⚠️ | Single server = single point of failure / scaling limit |
| ⚠️ | More complex deployment (Node process, not static hosting) |

---

## 6. Option C: **Node.js + `better-sqlite3` + SQLite Download** — *Fallback*

Download `cricket_all_tables.sqlite.gz` (99 MB), decompress, query with `better-sqlite3`.

### Dependencies

| Package | Purpose |
|---------|---------|
| `better-sqlite3` | Fast synchronous SQLite driver |
| `axios` + `zlib` | Download + decompress |

### Pros

| ✅ | `better-sqlite3` is extremely fast (10–100× faster than `sqlite3`/`sqlite` packages) |
| ✅ | SQLite is universal, no native DuckDB binary needed |
| ✅ | Works offline after download |

### Cons

| ⚠️ | **99 MB download** (vs 15.9 MB DuckDB) — 6× larger |
| ⚠️ | No pre-built views for splits — must write SQL manually |
| ⚠️ | Native compilation (`better-sqlite3` needs `node-gyp` / Python / build tools) |
| ⚠️ | Query performance slightly behind DuckDB for analytical workloads |

---

## 7. Comparison & Recommendation

| Criterion | **Option A: DuckDB WASM** | **Option B: Node.js + DuckDB** | **Option C: Node.js + SQLite** |
|-----------|---------------------------|--------------------------------|--------------------------------|
| **Backend complexity** | Static file server only (~50 lines) | Node server + DB lifecycle | Node server + DB lifecycle |
| **Deployment target** | **Any static host** (Pages, Netlify, GH Pages) | Node.js host (VM, Railway, Fly.io) | Node.js host |
| **Query latency (p50)** | ~200–500 ms (after warm) | **~50–150 ms** | ~80–200 ms |
| **First-load cost** | WASM ~6–10 MB gzipped | 15.9 MB DB download (server) | 99 MB DB download (server) |
| **Data freshness** | **Always live** (reads source) | 12h max staleness (scheduled refresh) | 12h max staleness |
| **Offline capable** | ❌ (needs TigZig) | ✅ (after DB download) | ✅ (after DB download) |
| **Concurrency scaling** | **Infinite** (client-side) | Limited by server CPU | Limited by server CPU |
| **Native deps** | None | `@duckdb/node-api` (prebuilt) | `better-sqlite3` (compile) |
| **Build step** | **None** | `npm install` only | `npm install` + compile |
| **TigZig dependency** | At query time | At refresh time only | At refresh time only |
| **Rate limit risk** | Distributed (per browser) | Centralized (server IP) | Centralized (server IP) |
| **Best for** | **Simplicity, static hosting, always-fresh** | **Performance, offline, controlled env** | SQLite-only environments |

### 🏆 **Recommended Default: Option A (DuckDB WASM)**

**Rationale:**
1. **Zero server query logic** — the entire analytical engine runs in the browser. The backend is a trivial static file server.
2. **Always-fresh data** — no staleness window, no refresh logic, no cron jobs.
3. **Infinite horizontal scaling** — each user's browser does the work; no server CPU contention.
4. **Static hosting ready** — deploy to GitHub Pages, Cloudflare Pages, Netlify, Vercel with zero config.
5. **TigZig Range + CORS verified** — the remote Parquet query path works today.
6. **902 KB Parquet is tiny** — even a full download is sub-second; Range reads make aggregated queries faster.
7. **Matches all original requirements** — no build step, Alpine.js UI, 5 analyses, phase splits, season trends, TTL cache.

> **Risk mitigation**: If TigZig ever drops Range/CORS support, Option A can fall back to downloading the Parquet file to the browser (Cache API / IndexedDB) or switch to Option B with minimal UI changes (same SQL, same JSON API shape).

---

## 8. Caching & Freshness Strategy (Option A)

| Layer | Mechanism | TTL / Trigger |
|-------|-----------|---------------|
| **WASM bundle** | Browser HTTP cache (jsDelivr `Cache-Control: immutable`) | 1 year |
| **Parquet metadata / chunks** | Browser HTTP cache (TigZig `max-age=43200`, `ETag`) | 12h / revalidation |
| **Query results** | In-memory Alpine store (Map + timestamps) | 5 min (`CACHE_TTL_SECONDS`) |
| **Player lists** | In-memory Alpine store | 1 hour (`PLAYERS_TTL_SECONDS`) |
| **Data freshness check** | `HEAD https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet` on app load | Compare `ETag`/`Last-Modified` vs stored → invalidate all caches if changed |

**Concurrency limiter** (for any background prefetch): Simple async queue (max 2) — not needed for user queries (each browser independent).

---

## 9. UI Specification (Single Page — Unchanged)

| Section | Element | Tech |
|---------|---------|------|
| Player selection | Two dropdowns (batter, bowler) populated from `/api/players` (Option B) or local Parquet scan (Option A) | Alpine.js |
| Analysis type | Dropdown — 5 analyses | Alpine.js |
| Season filter | Dropdown (all / 2008…latest) | Alpine.js |
| Head-to-head stats | Table: balls, runs, dismissals, SR | Alpine.js `x-for` |
| Phase breakdown | Three cards: Powerplay / Middle / Death runs + run rate | Alpine.js |
| Season trend | Line/bar chart: runs per season | Chart.js |
| **Batter vs Team** | Bar chart: runs/SR vs each opponent | Chart.js |
| **Bowler vs Team** | Bar chart: wickets/economy vs each opponent | Chart.js |

**Frontend Stack (all CDN, no build):**

```html
<!-- Pico.css (classless, dark-mode ready) -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.min.css">

<!-- Shoelace (Web Components for select, table, card, tabs) -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@shoelace-style/shoelace@2.19.1/cdn/themes/light.css">
<script type="module" src="https://cdn.jsdelivr.net/npm/@shoelace-style/shoelace@2.19.1/cdn/shoelace-autoloader.js"></script>

<!-- Alpine.js (reactivity) -->
<script defer src="https://cdn.jsdelivr.net/npm/alpinejs@3.14.1/dist/cdn.min.js"></script>

<!-- Chart.js (charts) -->
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js"></script>

<!-- DuckDB WASM (Option A only) -->
<script type="module">
  import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';
  // ... init in app.js
</script>
```

---

## 10. Environment Variables (Option A)

| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `3000` | Static server port |
| `CACHE_TTL_SECONDS` | `300` | Query result TTL |
| `PLAYERS_TTL_SECONDS` | `3600` | Player list TTL |
| `PARQUET_URL` | `https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet` | Remote Parquet (override for testing) |
| `DUCKDB_WASM_BUNDLE` | `base` | `base` (single-thread) or `threads` (multi-thread, needs COOP/COEP) |

---

## 11. Setup Steps (Option A — Default)

```bash
cd /home/ubuntu/projects/ipl-matchup-lab

# 1. Minimal package.json for static server only
cat > package.json <<'EOF'
{
  "name": "ipl-matchup-lab",
  "version": "2.0.0",
  "type": "module",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  },
  "dependencies": {}
}
EOF

# 2. Create tiny static server (server.js) — ~50 lines, serves public/
# 3. Create public/index.html + public/app.js (DuckDB WASM + Alpine + Chart.js)
# 4. Run
npm start
# open http://localhost:3000
```

### Test Strategy

1. **Unit**: DuckDB WASM init → register Parquet → `SELECT count(*)` returns 295,732
2. **Integration**: Each of 5 analyses returns expected columns + non-empty rows for known players
3. **Performance**: 10 sequential queries → p50 < 500ms, p95 < 1s (after warm)
4. **Cache**: Repeat query → served from in-memory cache (no network)
5. **Freshness**: Simulate ETag change → caches invalidate
6. **UI**: Open `index.html`, select batter + bowler + analysis → tables/charts render
7. **Concurrency**: Open 5 tabs, run queries simultaneously → all succeed (client-side)

---

## 12. Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| TigZig drops Range/CORS support | Low | High | Fallback: download Parquet to browser Cache API / IndexedDB on first load; or switch to Option B |
| WASM bundle too large for slow connections | Medium | Medium | Base bundle ~6 MB gzipped; cached forever; show loading spinner; consider `threads` bundle only for COOP/COEP hosts |
| Browser memory pressure (Wasm linear memory) | Low | Medium | Queries are aggregated (< 100 rows returned); avoid `SELECT *`; destroy chart before new query |
| TigZig rate limit (3k/min) | Very Low | Low | Distributed across browsers; UI-driven queries only |
| `ball_by_ball_ipl` schema changes | Low | Medium | TigZig manifest includes schema; `DESCRIBE` on first load logs columns; surface errors clearly |
| DuckDB WASM bug in browser | Low | Medium | Pin WASM version (`@duckdb/duckdb-wasm@1.29.0`); test in Chrome/Firefox/Safari |
| No API key / public endpoint | N/A | N/A | No credentials to manage; ODC-BY license requires attribution (add footer link) |

---

## 13. Next Steps

1. **Ashish reviews ARCHITECTURE.md** and selects Option A (recommended), B, or C.
2. On approval: `ProductLab-Architect` updates `STATE.json` to `architecture_approved`, `ACTIVE_PROJECTS.md` selected stack, and instructs Ashish to proceed in `#engineering` with **ProductLab-Builder**.
3. **ProductLab-Builder** implements per this architecture (Option A: static server + DuckDB WASM frontend).

---

## 14. Appendix: TigZig Manifest Summary (as of 2026-12-12)

```json
{
  "generated_at": "2026-12-12T06:25:26Z",
  "files": {
    "ball_by_ball_ipl.parquet": { "size_bytes": 923615, "size_human": "902.0 KB", "row_count": 295732 },
    "ball_by_ball_ipl.csv.gz": { "size_bytes": 3491344, "size_human": "3.3 MB", "row_count": 295732 },
    "cricket_all_tables.duckdb.zip": { "size_bytes": 16621280, "size_human": "15.9 MB", "row_count": 5481081 },
    "cricket_all_tables.sqlite.gz": { "size_bytes": 103759793, "size_human": "99.0 MB", "row_count": 5481081 }
  },
  "data_source": "Cricsheet (cricsheet.org), refreshed twice daily",
  "license": "ODC-BY-1.0"
}
```

---

*Prepared by ProductLab-Architect — `#architecture` channel. Ready for human sign-off.*
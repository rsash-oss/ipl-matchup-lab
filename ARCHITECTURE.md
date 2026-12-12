# IPL Matchup Lab — Architecture Proposal (v1)

**Project slug:** `ipl-matchup-lab`
**Phase:** Architecture → awaiting human sign-off
**Owner / Role:** ProductLab-Architect

---

## 1. Requirements Summary

| Requirement | Detail |
|-------------|--------|
| Stack | Lightweight Node.js single-page web app (no heavy framework / no build step) |
| Data source | TigZig Open Cricket Database API — `ball_by_ball_ipl` table via DuckDB SQL endpoint |
| Endpoint | `POST https://db-mcp.tigzig.com/v1/query/duckdb` (JSON body `{ sql, format }`) — no API key, no signup |
| Alternative | `GET https://db-mcp.tigzig.com/v1/query/duckdb?sql=...` |
| Analysis 1 | Batter vs Bowler head-to-head stats (GROUP BY striker, bowler) |
| Analysis 2 | Phase splits — Powerplay (overs 1-6), Middle (overs 7-15), Death (overs 16-20) |
| Analysis 3 | Season-by-season trends |
| **Analysis 4** | **Batter vs Team — runs, balls, SR, dismissals vs each opponent team** |
| **Analysis 5** | **Bowler vs Team — wickets, economy, average, SR vs each opponent team** |
| Caching | In-memory TTL cache (configurable TTL, default 5 minutes) |
| Concurrency | Max 2 concurrent outbound API requests (matches TigZig per-IP cap) |
| UI | Single-page: batter + bowler dropdowns, stats tables, phase breakdown, season trend chart, team-vs charts |
| Frontend | **Alpine.js + Pico.css + Chart.js (CDN)** — reactive, classless styling, charts; **no build step** |

**TigZig guardrails (from openapi.json):** 3,500-char SQL max, 1,000 rows per answer, read-only SELECT only, 60 req/min per IP, max 2 concurrent queries per IP.

---

## 2. System Diagram

A dark-themed SVG architecture diagram is provided alongside this document:

- **File:** `architecture-diagram.html` (standalone, open in any browser)
- **Components:** Browser UI → Node.js proxy/cache → DuckDB SQL API → TigZig `ball_by_ball_ipl`

```
+-------------+          +--------------------------+          +------------------------------+
|  Browser UI |  HTTP    |  Node.js + Express       |  HTTPS   |  TigZig DuckDB SQL API     |
|  (Alpine.js | ---------> |  • TTL cache (5 min)   | ---------> |  POST /v1/query/duckdb   |
|   + Pico)   |          |  • concurrency limiter   |          |  ball_by_ball_ipl table    |
+-------------+          +--------------------------+          +------------------------------+
```

---

## 3. Option 1: Vanilla Node.js `http` + `axios` + `lru-cache` (RECOMMENDED — Default)

No Express, no frameworks beyond Axios for HTTP and `lru-cache` for TTL caching. The server serves a single `index.html` and exposes two JSON endpoints: `/api/query` (proxies to TigZig) and `/api/players` (distinct batters/bowlers for dropdowns).

### Dependencies

| Package | Purpose | Version |
|---------|---------|---------|
| `axios` | HTTP client to TigZig API | ^1.7.x |
| `lru-cache` | In-memory TTL cache with max size + TTL | ^10.x / ^11.x |

### File layout

```
/home/ubuntu/projects/ipl-matchup-lab/
├── package.json
├── index.js                 # Node HTTP server + cache + concurrency limiter
├── public/
│   ├── index.html           # Single-page UI (Alpine.js + Pico.css + Chart.js via CDN)
│   └── app.js               # Alpine.js components + Chart.js charts
└── ARCHITECTURE.md
```

### How it works

1. Browser sends `{ batter, bowler, analysisType, season }` to `GET /api/query?batter=X&bowler=Y&analysis=batter_vs_bowler&season=2023`.
2. Server builds a cache key from the params, checks `lru-cache` (TTL 5 min, configurable via `CACHE_TTL_SECONDS` env).
3. On cache miss, acquires one of 2 concurrency slots, POSTs aggregated SQL to TigZig DuckDB endpoint, stores result in cache, returns JSON.
4. Browser renders stats tables, phase breakdown, season trend chart, and team-vs charts (Chart.js loaded via CDN, Alpine.js handles reactivity).
5. `/api/players` returns distinct batters and bowlers for the dropdowns (cached separately).

### Pros

- **Zero build step** — run `node index.js` and open `localhost:3000`
- **Smallest dependency footprint** (2 runtime deps)
- Direct control over cache TTL and concurrency (max 2 in-flight TigZig calls)
- No framework magic; easy to debug and extend
- Serves static UI from `public/`, so no separate frontend server
- Modern UI with Alpine.js reactivity + Pico.css styling — minimal boilerplate

### Cons

- Manual route handling (no Express router conveniences)
- Manual static-file serving (`fs.readFile` with mime types)

### TigZig compatibility

- Uses POST to `/v1/query/duckdb` — fits within 3,500-char SQL limit; all analysis done via aggregated `GROUP BY` SQL so each answer is small (well under 1,000 rows)
- Concurrency capped at 2 — matches TigZig per-IP concurrency cap exactly
- 60 req/min per IP respected naturally by UI-driven (user-initiated) queries

---

## 4. Option 2: Express + `node-fetch` + `cache-manager` + `ejs`

Lightweight Express server with EJS templating (optional, can serve static HTML instead), `node-fetch` for HTTP, and `cache-manager` with `memory-store` for TTL caching.

### Dependencies

| Package | Purpose | Version |
|---------|---------|---------|
| `express` | Web framework + static file serving | ^4.19.x |
| `node-fetch` | HTTP client to TigZig API | ^3.3.x |
| `cache-manager` | TTL cache abstraction with multiple stores | ^5.x |
| `cache-manager-memory-store` | In-memory store for cache-manager | ^3.x |
| `ejs` | Optional server-side rendering (can be omitted) | ^3.1.x |

### File layout

```
/home/ubuntu/projects/ipl-matchup-lab/
├── package.json
├── server.js                # Express app, routes, cache, concurrency limiter
├── views/
│   └── index.ejs            # Single-page UI template (optional)
├── public/
│   └── app.js               # Alpine.js + Pico.css + Chart.js (CDN)
└── ARCHITECTURE.md
```

### How it works

Same data flow as Option 1, but Express handles routing, static serving, and optional EJS rendering. `cache-manager` wraps the memory store with a consistent TTL API. A simple `Promise`-based semaphore limits concurrent TigZig calls to 2.

### Pros

- Express gives routing, middleware, static serving, and error handling out of the box
- `cache-manager` is a well-maintained cache abstraction (easy to swap memory store for Redis later if needed)
- EJS available if server-side rendering of player lists is desired later
- Larger community / more tutorials than vanilla `http`

### Cons

- **Heavier dependency footprint** (5 runtime deps vs 2)
- Express is unmaintained (last major release 2014, security-only maintenance) — acceptable for a lightweight internal tool but less future-proof
- More abstraction layers to debug for a single-page app

### TigZig compatibility

- Same as Option 1 — POST to DuckDB endpoint, concurrency 2, aggregated SQL keeps responses small

---

## 5. Comparison & Recommendation

| Criterion | Option 1 (Vanilla + axios + lru-cache) | Option 2 (Express + node-fetch + cache-manager) |
|-----------|----------------------------------------|-------------------------------------------------|
| Runtime dependencies | 2 | 5 |
| Build step | None | None |
| Framework magic | Minimal | Moderate |
| Cache control | Direct (`lru-cache` TTL) | Via abstraction (`cache-manager`) |
| Concurrency limiter | Hand-rolled (2 slots) | Hand-rolled (2 slots) |
| Static serving | Manual `fs` | Express built-in |
| Future-proofing | High (stdlib + maintained libs) | Moderate (Express unmaintained) |
| Ease of debugging | High | Moderate |
| **Recommendation** | **DEFAULT** | Alternative |

### Recommended default: Option 1

It best matches the requirement for a **lightweight, no-build-step Node.js app**. Two dependencies, direct cache/TTL control, explicit concurrency limiting, and no framework maintenance concerns. For a single-page cricket stats tool, Express's routing and middleware conveniences are not worth the extra dependency weight.

---

## 6. SQL Queries (against TigZig `ball_by_ball_ipl`)

All five analyses use aggregated `GROUP BY` SQL so each API response is small (well under 1,000 rows), respecting TigZig's row cap.

### Q1 — Batter vs Bowler head-to-head

```sql
SELECT
  striker AS batter,
  bowler,
  COUNT(*) AS balls_faced,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / COUNT(*), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE season = '2023'   -- optional season filter
GROUP BY striker, bowler
ORDER BY runs DESC
LIMIT 50;
```

### Q2 — Phase splits (Powerplay 1-6 / Middle 7-15 / Death 16-20)

```sql
SELECT
  CASE
    WHEN over BETWEEN 1 AND 6 THEN 'Powerplay (1-6)'
    WHEN over BETWEEN 7 AND 15 THEN 'Middle (7-15)'
    WHEN over BETWEEN 16 AND 20 THEN 'Death (16-20)'
  END AS phase,
  COUNT(*) AS balls,
  SUM(runs_off_bat) AS runs,
  ROUND(SUM(runs_off_bat) * 6.0 / COUNT(*), 2) AS runs_per_over
FROM ball_by_ball_ipl
WHERE (striker = 'V Kohli' OR bowler = 'J Bumrah')
GROUP BY 1;
```

### Q3 — Season-by-season trends

```sql
SELECT
  season,
  COUNT(*) AS matches,
  COUNT(*) AS balls,
  SUM(runs_off_bat) AS runs,
  ROUND(AVG(SUM(runs_off_bat)) OVER (), 2) AS avg_runs_per_season  -- window, optional
FROM ball_by_ball_ipl
WHERE striker = 'V Kohli' OR bowler = 'J Bumrah'
GROUP BY season
ORDER BY season;
```

### Q4 — Batter vs Team

```sql
SELECT
  bowling_team AS opponent_team,
  COUNT(*) AS balls_faced,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / COUNT(*), 2) AS strike_rate,
  ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END), 0), 2) AS average
FROM ball_by_ball_ipl
WHERE striker = 'V Kohli' AND season = '2023'  -- optional season filter
GROUP BY bowling_team
ORDER BY runs DESC;
```

### Q5 — Bowler vs Team

```sql
SELECT
  batting_team AS opponent_team,
  COUNT(*) AS balls_bowled,
  SUM(runs_off_bat) AS runs_conceded,
  SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END) AS wickets,
  ROUND(SUM(runs_off_bat) * 6.0 / COUNT(*), 2) AS economy,
  ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END), 0), 2) AS average,
  ROUND(COUNT(*) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE bowler = 'J Bumrah' AND season = '2023'  -- optional season filter
GROUP BY batting_team
ORDER BY wickets DESC;
```

> **Note:** DuckDB endpoint is faster than Postgres for big aggregations over `ball_by_ball_ipl`. All queries are read-only SELECT, well under 3,500 characters, and return far fewer than 1,000 rows.

---

## 7. Caching & Concurrency Design

### In-memory TTL cache

- Key: `${analysisType}:${batter}:${bowler}:${season}`
- TTL: `CACHE_TTL_SECONDS` env var, default `300` (5 minutes)
- Max entries: 500 (evicts LRU when full)
- Separate cache for player lists (`/api/players`)

### Max-2-concurrency limiter

- Simple counter-based semaphore in Node memory
- If 2 TigZig requests are in-flight, additional callers queue (FIFO) with a short timeout
- Matches TigZig's per-IP concurrency cap exactly — prevents `400 REJECTED` errors

### Cache invalidation

- TTL-based expiration only (data refreshes twice daily on TigZig side; 5-min TTL is a good trade-off)
- Manual `/api/cache/clear` endpoint for admin use (optional)

---

## 8. UI Specification (single page)

| Section | Element | Tech |
|---------|---------|------|
| Player selection | Two `<sl-select>` dropdowns (batter, bowler) populated from `/api/players` | Alpine.js `x-data` + fetch |
| Analysis type | `<sl-select>` — Batter vs Bowler, Phase Splits, Season Trends, **Batter vs Team**, **Bowler vs Team** | Alpine.js |
| Season filter | `<sl-select>` for season (all / 2008…latest) | Alpine.js |
| Head-to-head stats | `<sl-table>`: balls, runs, dismissals, SR | Alpine.js `x-for` render |
| Phase breakdown | Three `<sl-card>`: Powerplay / Middle / Death runs + run rate | Alpine.js |
| Season trend | Line chart: runs per season | Chart.js via CDN |
| **Batter vs Team** | Bar chart: runs/SR vs each opponent team | Chart.js via CDN |
| **Bowler vs Team** | Bar chart: wickets/economy vs each opponent team | Chart.js via CDN |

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
```

- Single `index.html` served from `public/`
- All CSS/JS loaded via CDN — no npm install for frontend
- Responsive, dark-theme friendly (Pico + Shoelace support dark mode natively)
- Alpine.js handles all reactivity: dropdown changes → fetch → render tables/charts

---

## 9. Environment Variables

| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `3000` | HTTP listen port |
| `CACHE_TTL_SECONDS` | `300` | In-memory cache TTL (5 min) |
| `TIGZIG_BASE_URL` | `https://db-mcp.tigzig.com/v1/query/duckdb` | DuckDB SQL endpoint |
| `MAX_CONCURRENT` | `2` | Max concurrent TigZig API calls |

---

## 10. Setup Steps (Option 1 — default)

```bash
cd /home/ubuntu/projects/ipl-matchup-lab
npm init -y
npm install axios lru-cache
# create index.js, public/index.html, public/app.js
node index.js
# open http://localhost:3000
```

### Test strategy

1. **Unit:** `node -e` smoke test of cache TTL (set, get, expire after TTL)
2. **Integration:** Hit `/api/query?batter=V Kohli&bowler=J Bumrah&analysis=batter_vs_bowler` → expect 200 JSON with `columns`, `rows`, `truncated: false`
3. **New analyses:** Test `/api/query?batter=V Kohli&analysis=batter_vs_team` and `/api/query?bowler=J Bumrah&analysis=bowler_vs_team`
4. **Concurrency:** Fire 5 simultaneous `/api/query` requests → verify at most 2 TigZig POSTs in flight (server logs)
5. **Cache:** Repeat same query twice → second call served from cache (no TigZig call)
6. **UI:** Open `index.html`, select batter + bowler + analysis type → tables and Chart.js charts render without errors

---

## 11. Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| TigZig rate limit (60 req/min) | UI-driven queries only; aggregated SQL keeps each call cheap; 5-min cache reduces repeat calls |
| TigZig concurrency cap (2) | Hard semaphore in server; queue extras |
| SQL > 3,500 chars | All queries are short aggregated GROUP BY; enforce server-side length check |
| 1,000-row cap | GROUP BY reduces rows; add `LIMIT` to every query; read `truncated` flag |
| `ball_by_ball_ipl` schema changes | TigZig docs say wrong table/column returns 400 with real schema — server logs and surfaces error |
| No API key, public endpoint | No credentials to manage; data is read-only public |

---

## 12. Next Steps

1. **Ashish reviews ARCHITECTURE.md** and selects Option 1 (recommended) or Option 2.
2. On approval: `ProductLab-Architect` updates `STATE.json` to `architecture_approved`, `ACTIVE_PROJECTS.md` selected stack, and instructs Ashish to proceed in `#engineering` with **ProductLab-Builder**.
3. **ProductLab-Builder** implements per this architecture (no Docker, no build step).

---

*Prepared by ProductLab-Architect — `#architecture` channel. Ready for human sign-off.*
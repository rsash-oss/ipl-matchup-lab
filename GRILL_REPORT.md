# Adversarial Grilling Review Report — IPL Matchup Lab

**Project:** `ipl-matchup-lab`  
**Review Type:** Hostile / Adversarial Grilling Security & Robustness Audit  
**Review Date:** 2026-12-12  
**Reviewer:** ProductLab-Architect (Adversarial Security & QA Review)  
**Overall Verdict:** ❌ **FAILED — 3 CRITICAL, 3 HIGH, 4 MEDIUM, 2 LOW ISSUES FOUND**  

---

## Executive Summary

An adversarial grilling review was conducted across 10 attack vectors:
1. Input Validation & SQL Injection
2. XSS & HTML Injection
3. Edge Cases & Boundary Conditions
4. Caching Edge Cases
5. Network & API Failures
6. Browser Compatibility & WASM
7. Memory & Performance
8. Security Headers & HTTPS
9. Data Integrity & SQL Correctness
10. Service Worker Edge Cases

The audit uncovered **3 Critical** vulnerabilities and **3 High** severity bugs that completely break application execution and stability, along with **4 Medium** and **2 Low** issues. 

**Most Notably:**
1. **Server Remote Denial of Service (DoS):** An unhandled `URIError` on `decodeURIComponent(url.pathname)` crashes the Node.js server process on requests like `curl http://localhost:3000/%`.
2. **Total UI Output Failure (Data Structure Mismatch):** In `app.js`, DuckDB query results are mapped into arrays of values (`[ ['V Kohli', 'JJ Bumrah', ...] ]`), but `index.html` and `toChartData()` access fields by column name strings (`row[col]`, `r['runs']`). Consequently, **every single table cell displays `—` and every single chart renders all zeroes**.
3. **Parquet File Missing in DuckDB WASM:** All queries in `SQL_QUERIES` reference `read_parquet('ipl.parquet')`, but `registerFileURL` was commented out and only a view `ipl_parquet` was created. All queries in the browser fail with `IO Error: Cannot open file "ipl.parquet"`.
4. **Season Trends Broken for Bowlers:** No bowler query template exists for `season_trends`, resulting in queries querying `WHERE striker = ''` and returning zero rows.

Per the adversarial test protocol, the application **FAILS** the grilling audit. These issues must be resolved by the builder before release.

---

## Issue Summary Matrix

| ID | Title | Severity | Attack Vector | Status |
|---|---|---|---|---|
| **SEC-01** | Remote Server Crash / DoS via Malformed URL Path | **CRITICAL** | Security / Edge Cases | Confirmed & Reproduced |
| **BUG-01** | Total UI Rendering Breakdown: Array vs Object Mismatch | **CRITICAL** | Data Integrity / UI | Confirmed & Verified |
| **BUG-02** | Remote Parquet Unreachable: Missing File Registration | **CRITICAL** | Query Engine / Network | Confirmed & Verified |
| **BUG-03** | Season Trends Query Template Missing for Bowlers | **HIGH** | SQL Correctness / Edge Cases | Confirmed & Verified |
| **SEC-02** | Unhandled Exceptions and Lack of Input Sanitization in `buildSQL` | **HIGH** | Input Validation / Robustness | Confirmed & Verified |
| **SEC-03** | Complete Absence of Security Headers & Unrestricted HTTP Methods | **HIGH** | Security Headers | Confirmed & Verified |
| **BUG-04** | Form Selections Not Disabled During Active Query Execution | **MEDIUM** | Edge Cases / UI State | Confirmed |
| **PERF-01** | Unbounded In-Memory Cache without Eviction (Memory Leak) | **MEDIUM** | Memory & Performance | Confirmed |
| **DAT-01** | Undefeated Batter Average Plotted as 0 on Charts | **MEDIUM** | Data Integrity / Charting | Confirmed |
| **NET-01** | Incomplete Service Worker Offline Caching for CDN Assets | **MEDIUM** | Service Worker / Offline | Confirmed |
| **UX-01** | Missing `<noscript>` Graceful Degradation Warning | **LOW** | Browser Compatibility | Confirmed |
| **DAT-02** | Batter vs Bowler Head-to-Head Dismissals Include Run Outs | **LOW** | Data Integrity | Confirmed |

---

## Detailed Vulnerability & Defect Reports

### SEC-01 [CRITICAL]: Remote Server Crash / DoS via Malformed URL Path

- **Severity:** CRITICAL
- **Component:** `server.js` (lines 24–28)
- **Attack Vector:** Edge Cases / Security Vulnerabilities / DoS
- **Description:**  
  `server.js` decodes the request pathname using `decodeURIComponent(url.pathname)` without a `try...catch` block. When a malformed percentage encoding is provided (such as `/%`, `/%c0%ae`, or `/%ff`), `decodeURIComponent` throws an unhandled `URIError: URI malformed`. In Node.js 16+, unhandled rejections in async HTTP request handlers terminate the Node process immediately.
- **Reproduction Steps:**
  1. Start server: `node server.js`
  2. Send request: `curl http://localhost:3000/%`
  3. Observe server process dies with exit code 1 / unhandled rejection. Any subsequent curl commands fail with `Connection refused`.
- **Expected Behavior:** Server catches `URIError`, responds with HTTP 400 Bad Request, and continues running.
- **Actual Behavior:** Server crashes completely.
- **Suggested Fix:**
  Wrap URL resolution in `server.js` in a `try...catch`:
  ```javascript
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch (err) {
    res.writeHead(400, { 'content-type': 'text/plain' });
    return res.end('Bad Request: Malformed URL');
  }
  ```

---

### BUG-01 [CRITICAL]: Total UI Rendering Breakdown: Array vs Object Mismatch

- **Severity:** CRITICAL
- **Component:** `public/app.js` (line 289) & `public/index.html` (line 143)
- **Attack Vector:** Data Integrity / UI / Memory
- **Description:**  
  In `public/app.js`, line 289 converts Arrow Table results into arrays of arrays:
  ```javascript
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => columns.map(col => row[col]));
  ```
  However, both `public/index.html` and `toChartData()` in `public/app.js` treat each row as a key-value object:
  - `index.html` line 143: `<td x-text="formatValue(row[col])"></td>` where `col` is a string (e.g. `'runs'`). On an array, `row['runs']` is `undefined`, causing every single table cell to render as `'—'`.
  - `app.js` line 554: `Object.prototype.hasOwnProperty.call(first, 'runs')` returns `false` on an array, causing the chart renderer to always assume bowling metrics.
  - `app.js` line 565 & 572: `rows.map(r => num(r[primaryKey]))` accesses `r['runs']` which is `undefined`, causing `num(undefined)` to evaluate to `0`.
  - `app.js` line 588: `first.runs`, `first.balls_faced`, `first.dismissals` on Q1 are all `undefined`, plotting `[0, 0, 0]`.
- **Reproduction Steps:**
  1. Query any valid player matchup.
  2. Inspect the resulting HTML table and chart.
  3. Every table cell is `'—'` and the chart renders flat zero bars.
- **Expected Behavior:** Table displays actual numerical statistics and player names; charts plot real metric values.
- **Actual Behavior:** Table displays only dashes; charts display only zeroes.
- **Suggested Fix:**
  In `public/app.js`, map query results to row objects with named properties:
  ```javascript
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });
  ```

---

### BUG-02 [CRITICAL]: Remote Parquet Unreachable: Missing File Registration

- **Severity:** CRITICAL
- **Component:** `public/app.js` (lines 28–135, 216–224)
- **Attack Vector:** Query Engine / SQL / Network
- **Description:**  
  In `public/app.js`, all 9 SQL queries in `SQL_QUERIES` specify:
  `FROM read_parquet('ipl.parquet')`
  However, in `initDB()`:
  - A view `ipl_parquet` is created: `CREATE OR REPLACE VIEW ipl_parquet AS SELECT * FROM read_parquet('${PARQUET_URL}')`.
  - The line to register `ipl.parquet` in DuckDB virtual filesystem (`conn.registerFileURL(...)`) was commented out.
  - DuckDB WASM has no registered virtual file named `'ipl.parquet'`, so when `loadPlayers()` or any user query executes, DuckDB WASM throws:
    `IO Error: Cannot open file "ipl.parquet": No such file or directory`
- **Reproduction Steps:**
  1. Initialize DuckDB WASM and run `loadPlayers()`.
  2. Query throws file not found error.
- **Expected Behavior:** DuckDB successfully reads the Parquet data either from registered virtual file `'ipl.parquet'` or from view `ipl_parquet`.
- **Actual Behavior:** Query fails with `Cannot open file "ipl.parquet"`.
- **Suggested Fix:**
  Either register the file on `this.db`:
  ```javascript
  await this.db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);
  ```
  OR update all `SQL_QUERIES` to query `FROM ipl_parquet`.

---

### BUG-03 [HIGH]: Season Trends Query Template Missing for Bowlers

- **Severity:** HIGH
- **Component:** `public/app.js` (lines 73–84, 361–362)
- **Attack Vector:** SQL Correctness / Edge Cases / Boundary Conditions
- **Description:**  
  `SQL_QUERIES` only includes a batter version of `season_trends`:
  ```sql
  season_trends: `
    SELECT season, COUNT(DISTINCT match_id) AS matches, ...
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? {season_filter}
    GROUP BY season ORDER BY season
  `
  ```
  In `validateSelection()`:
  `if ((a === 'phase_splits' || a === 'season_trends') && !this.batter && !this.bowler)`
  Selecting a bowler (e.g. `bowler = 'JJ Bumrah', batter = ''`) passes validation.
  However, in `buildSQL()`:
  `else if (analysis === 'season_trends' || analysis === 'batter_vs_team') { bindValues.push(batter); }`
  This binds `striker = ''`, executing a query for an empty batter name. The query returns zero rows without error.
- **Reproduction Steps:**
  1. Select Bowler: `JJ Bumrah` (leave Batter empty).
  2. Select Analysis: `Season Trends`.
  3. Click `Analyze`.
- **Expected Behavior:** Displays season-by-season overs, wickets, runs conceded, economy, and average for JJ Bumrah.
- **Actual Behavior:** Returns "No data for this selection" because it queried `WHERE striker = ''`.
- **Suggested Fix:**
  Add `season_trends_batter` and `season_trends_bowler` templates to `SQL_QUERIES`, update `buildSQL` to select template based on `batter ? ... : ...`, and bind bowler when batter is absent.

---

### SEC-02 [HIGH]: Unhandled Exceptions and Lack of Input Sanitization in `buildSQL`

- **Severity:** HIGH
- **Component:** `public/app.js` (lines 339–375)
- **Attack Vector:** Input Validation / SQL Injection / Robustness
- **Description:**  
  1. **Unhandled TypeError on undefined params:** If `batter` or `bowler` is undefined in `params`, `val.replace(...)` crashes with `Cannot read properties of undefined (reading 'replace')`.
  2. **Unhandled TypeError on numeric season:** If `season` is passed as a number (e.g. `{ season: 2023 }`), `season.replace` crashes with `season.replace is not a function`.
  3. **Prototype Pollution / Object Method Lookup:** `template = SQL_QUERIES[analysis]`. If `analysis` is `'toString'`, `'constructor'`, or `'valueOf'`, `template` resolves to a function, bypassing `if (!template)` and throwing `template.replace is not a function`.
  4. **Missing Season Format Validation:** `season` is not validated against IPL season pattern `^\d{4}(/\d{2,4})?$`.
- **Reproduction Steps:**
  - `buildSQL('toString', { batter: 'V Kohli' })` -> throws `template.replace is not a function`
  - `buildSQL('batter_vs_team', { bowler: 'JJ Bumrah' })` -> throws `Cannot read properties of undefined (reading 'replace')`
  - `buildSQL('batter_vs_team', { batter: 'V Kohli', season: 2023 })` -> throws `season.replace is not a function`
- **Expected Behavior:** Graceful validation error or safe type coercion without runtime crashes.
- **Suggested Fix:**
  Validate `analysis` against an explicit `Set`, coerce parameters to strings with defaults, and validate `season` format before interpolation.

---

### SEC-03 [HIGH]: Complete Absence of Security Headers & Unrestricted HTTP Methods

- **Severity:** HIGH
- **Component:** `server.js` (lines 20–46)
- **Attack Vector:** Security Headers & HTTPS / Method Handling
- **Description:**  
  1. `server.js` omits essential HTTP security headers:
     - `X-Content-Type-Options: nosniff` (leaves browser open to MIME type confusion)
     - `X-Frame-Options: SAMEORIGIN` / `DENY` (clickjacking exposure)
     - `Referrer-Policy: strict-origin-when-cross-origin`
     - `Content-Security-Policy`
  2. `server.js` does not check `req.method`. Requests using `POST`, `PUT`, `DELETE`, `PATCH` on static endpoints succeed with HTTP 200 instead of returning HTTP 405 Method Not Allowed.
  3. `server.js` sets no `Cache-Control` header on served static files.
- **Reproduction Steps:**
  - `curl -X POST -I http://localhost:3000/app.js` -> returns `HTTP/1.1 200 OK`
  - `curl -I http://localhost:3000/` -> lacks `X-Content-Type-Options`, `X-Frame-Options`, `Content-Security-Policy`.
- **Expected Behavior:** Only `GET` and `HEAD` allowed (405 for others); standard security headers attached to every response.
- **Suggested Fix:**
  Add method check and standard security headers in `server.js`.

---

### BUG-04 [MEDIUM]: Form Selections Not Disabled During Active Query Execution

- **Severity:** MEDIUM
- **Component:** `public/index.html` (lines 59, 69)
- **Attack Vector:** Edge Cases / UI State Concurrency
- **Description:**  
  In `index.html`:
  - `analysis` and `season` selects have `:disabled="loading"`.
  - However, `batter` and `bowler` selects have `:disabled="loadingPlayers || initializing"`. They are NOT disabled during query loading (`loading = true`).
  A user can change the batter or bowler dropdown while a query is in-flight, leaving the UI dropdown out of sync with the rendered chart/table.
- **Suggested Fix:**
  Change `:disabled="loadingPlayers || initializing"` to `:disabled="loading || loadingPlayers || initializing"` on both batter and bowler selects.

---

### PERF-01 [MEDIUM]: Unbounded In-Memory Cache without Eviction (Memory Leak)

- **Severity:** MEDIUM
- **Component:** `public/app.js` (lines 173, 274–294)
- **Attack Vector:** Memory & Performance / Cache Stampede
- **Description:**  
  `this.queryCache` is an instance of `new Map()`. It does not implement a maximum size cap (LRU) or periodic cleanup. Expired entries are not deleted unless queried again. Repeated queries over long sessions will cause unbounded heap memory growth.
- **Suggested Fix:**
  Implement a bounded LRU/TTL cache or cap `queryCache` size (e.g. 100 entries, evicting oldest).

---

### DAT-01 [MEDIUM]: Undefeated Batter Average Plotted as 0 on Charts

- **Severity:** MEDIUM
- **Component:** `public/app.js` (lines 155–158, 558–579)
- **Attack Vector:** Data Integrity / Charting
- **Description:**  
  When a batter has 0 dismissals, SQL produces `NULL` for `average`. In `app.js`:
  ```javascript
  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  ```
  `Number(null)` evaluates to `0`, which is finite. Therefore, `num(null)` returns `0`. Undefeated batters are plotted on the chart as having an average of 0 (a duck) instead of null/omitted.
- **Suggested Fix:**
  Return `null` for `null` or `undefined` inputs so Chart.js skips or handles missing data points correctly:
  ```javascript
  function num(value) {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  ```

---

### NET-01 [MEDIUM]: Incomplete Service Worker Offline Caching for CDN Assets

- **Severity:** MEDIUM
- **Component:** `public/sw.js` (lines 5–9, 71–72)
- **Attack Vector:** Service Worker / Offline Mode
- **Description:**  
  `sw.js` only caches local assets (`/`, `/index.html`, `/app.js`). It delegates all CDN resources (`cdn.jsdelivr.net`) to `fetch(event.request)` without fallback or offline caching. When loaded offline, the HTML loads from SW cache but fails to load Pico.css, Alpine.js, Chart.js, and DuckDB WASM, rendering a completely broken page.
- **Suggested Fix:**
  Add CDN asset URLs or local vendored fallbacks to the cache list, or provide offline fallback messaging.

---

### UX-01 [LOW]: Missing `<noscript>` Graceful Degradation Warning

- **Severity:** LOW
- **Component:** `public/index.html`
- **Attack Vector:** Browser Compatibility
- **Description:**  
  If JavaScript is disabled, the page renders empty selects and dead buttons with no message explaining that JavaScript is required.
- **Suggested Fix:**
  Add a `<noscript>` banner informing users that JavaScript is required for IPL Matchup Lab.

---

### DAT-02 [LOW]: Batter vs Bowler Head-to-Head Dismissals Include Run Outs

- **Severity:** LOW
- **Component:** `public/app.js` (line 26)
- **Attack Vector:** Data Integrity
- **Description:**  
  Q1 head-to-head counts dismissals as:
  `SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals`
  This includes run outs, which in cricket statistics are not credited to the bowler as bowler dismissals. In contrast, Q2 and Q5 correctly exclude run outs (`LOWER(wicket_type) <> 'run out'`).
- **Suggested Fix:**
  Exclude run outs in Q1 or provide a clarification note in the table header.

---

## Conclusion & Gate Status

- **Zero Critical Issues:** ❌ FAILED (3 Critical)
- **Zero High Issues:** ❌ FAILED (3 High)
- **Verdict:** **REJECTED — MUST BE REPAIRED BY BUILDER**

All Critical and High issues have been documented with concrete reproduction steps and suggested code fixes. The builder must patch these issues and provide verification before re-submission.

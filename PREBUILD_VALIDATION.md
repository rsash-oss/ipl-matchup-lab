# IPL Matchup Lab — Pre-Build Validation Report

**Slug:** `ipl-matchup-lab`
**Status at validation:** `awaiting_build_approval` (no application code written)
**Validated:** 2026-12-11 (live checks, Node v22.23.5 / npm 10.9.9)
**Verdict:** Dependencies OK to build with, but **4 blocking SQL/spec bugs must be fixed in the build prompt** — otherwise Q2 fails at runtime and Q1/Q3/Q4/Q5 return wrong numbers.

---

## 1. Dependencies — validated in a scratch install

Scratch test (`/tmp/ipl-validate`, not in the project): `npm install axios@^1.7.0 lru-cache@^10.0.0`

| Check | Result |
|---|---|
| axios | Resolves to latest 1.x in registry, `required('axios').get` works (CJS) |
| lru-cache | Resolves to 10.4.3, `new LRUCache({max, ttl})` set/get works (CJS) |
| `npm audit` | **0 vulnerabilities** |
| Node compat | Node v22.23.5 satisfies lru-cache v11 engines (`20 \|\| >=22`) |
| CDN assets | Pico.css 2, Shoelace 2.19.1 (css + autoloader), Alpine 3.14.1, Chart.js 4.4.3 — **all HTTP 200** |

**Dependency pitfalls to enforce in build:**
- Arch says `lru-cache ^10.x / ^11.x` ambiguously — **pin one** (recommend `^11` or `^10`, not floating) and commit `package-lock.json`.
- `require('lru-cache/package.json')` throws `ERR_PACKAGE_PATH_NOT_EXPORTED` (v10 exports map) — don't read its version that way in code/tests.
- lru-cache TTL is in **milliseconds** — `CACHE_TTL_SECONDS * 1000`. Passing seconds directly = 0.3s cache (silent bug).
- Decide CJS vs ESM (`"type":"module"`) up front; axios/lru-cache interop differs.

## 2. TigZig endpoint — PROJECT.md is wrong, ARCHITECTURE.md is right

Live-tested:

- ❌ `POST https://db-mcp.tigzig.com/api/v1/sql` (PROJECT.md) → **400 REJECTED**
- ✅ `POST https://db-mcp.tigzig.com/v1/query/duckdb` body `{sql, format:"json"}` (ARCHITECTURE.md) → **200**
- Response shape: `{format, columns:[...], rows:[[..],..] (arrays, not objects), row_count, truncated}` — frontend must map arrays→objects by `columns`.
- Live schema (`SELECT * ... LIMIT 1`): `match_id, season, start_date, venue, innings, ball, batting_team, bowling_team, striker, non_striker, bowler, runs_off_bat, extras, wides, noballs, byes, legbyes, penalty, wicket_type, player_dismissed, other_wicket_type, other_player_dismissed, match_type, over_no, delivery_in_over, actual_delivery, non_boundary, fielder_1..3, gender, team_type`

## 3. Blocking bugs in the ARCHITECTURE.md SQL (live-tested)

### 🔴 B1 — Q2 references a non-existent `over` column → HTTP 400 SQL_ERROR
`Referenced column "over" not found`. Real column is **`over_no`, 0-based (0–19, verified MIN/MAX)**.
Correct phases on `over_no`: Powerplay `0–5`, Middle `6–14`, Death `15–19`.
Arch's `1–6 / 7–15 / 16–20` is both the wrong name and off-by-one.

### 🔴 B2 — Q3 `matches` is actually balls
`SELECT season, COUNT(*) AS matches, COUNT(*) AS balls ...` — live result: `2007/08 → matches=168, balls=168`.
Fix: `COUNT(DISTINCT match_id) AS matches`.

### 🔴 B3 — Balls/SR/economy denominators include wides & no-balls
`COUNT(*)` counts wides (9,876) and no-balls (1,226) of 295,732 deliveries (~3.7%).
SR and economy are understated; runs conceded uses only `runs_off_bat`, excluding `extras` (wide/no-ball penalties) — second deflation.
Fix: legal balls = rows where `wides IS NULL AND noballs IS NULL`; bowler runs conceded should include attributable extras; document the definition in UI.

### 🔴 B4 — Dismissals/wickets count run-outs against the wrong player
`wicket_type IS NOT NULL` includes `'run out'` (1,194 of ~13k) where `player_dismissed` may be the non-striker, and a run-out is **not** a bowler wicket. `other_wicket_type` (second wicket same ball) is ignored entirely.
Fix: separate (a) batter dismissals: `player_dismissed = striker` (+ `other_player_dismissed`), (b) bowler wickets: exclude `'run out'`.

### 🟠 B5 — Q1 as written is not a head-to-head
No batter/bowler `WHERE` — returns global top-50 by runs, so "V Kohli vs J Bumrah" UI could show other matchups. Build must filter `striker = ? AND bowler = ?` (and handle squint/small samples: SR on 1 ball).
Similarly Q2's `striker = X OR bowler = Y` mixes two populations — filter per selected analysis.

### 🟠 B6 — Season values are strings like `2007/08`, `2009/10`, up to `2026` (verified)
UI must populate seasons from `SELECT DISTINCT season ... ORDER BY season`, not assume `2008…latest` integers. `season = '2023'` string equality works.

### 🟠 B7 — SQL injection / breakage via player names
Interpolating `batter`/`bowler`/`season` from query params into SQL: a name with `'` breaks the query (and crafted input = injection against a read-only-but-rate-limited public endpoint). Must escape `''`-doubling + validate season regex + ideally whitelist names from `/api/players`.

## 4. Server/runtime bugs to pre-empt in the build

- **Semaphore leak:** release the concurrency slot in `finally` on *every* path, or 2 failed requests deadlock the server. Add an axios **timeout** — without one, 2 hung TigZig calls hold both slots forever.
- **Queue timeout:** arch's "short timeout" on queued callers will spuriously fail under normal bursts — make it generous/configurable and return a clean 503/429 JSON.
- **Manual static serving:** path-traversal guard (`../`), MIME types, and 404 handling required — classic vanilla-`http` bug.
- **Cache key:** normalize case/whitespace, include *all* params; cache `/api/players` separately with longer TTL or dropdown loads eat the 60 req/min budget.
- **Error surfacing:** TigZig 400 (`SQL_ERROR`/`REJECTED`) must be logged server-side and returned as JSON, not a 500 HTML stack trace to the browser.
- **Frontend inconsistency:** §1/§8 list "Alpine + Pico + Chart.js" but the UI table/code uses Shoelace `<sl-select>/<sl-table>/<sl-card>`. Pick one stack in the build (Shoelace verified live, but it's a 4th CDN dep — decide explicitly).

## 5. Recommendation

**Safe to approve build** once the build prompt incorporates B1–B7 fixes above. No dependency changes needed: Option 1 (vanilla Node + axios + lru-cache) as selected. No application code was written during this validation; `STATE.json` remains `awaiting_build_approval`, pending Ashish's "Go ahead".

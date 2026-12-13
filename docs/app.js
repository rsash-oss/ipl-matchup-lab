// IPL Matchup Lab — DuckDB WASM Frontend (Option A) with Preact + Signals
// All CDN imports: Preact, @preact/signals, Pico.css, Chart.js, DuckDB WASM @1.29.0

// ============================================================================
// CONSTANTS & CONFIGURATION
// ============================================================================

const PARQUET_URL = 'https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet';
const CACHE_TTL = 5 * 60 * 1000;      // 5 minutes for query results
const PLAYERS_TTL = 60 * 60 * 1000;   // 1 hour for player lists
const DUCKDB_BUNDLE = 'mvp';           // MVP (base) bundle - universal compatibility
const MAX_CACHE_ENTRIES = 100;         // PERF-01: Bound cache size

// ============================================================================
// SQL QUERIES (Corrected per PREBUILD_ANALYSIS_REPORT.md)
// ============================================================================

const SQL_QUERIES = {
  // Q1: Batter vs Bowler (head-to-head)
  batter_vs_bowler: `
    SELECT
      striker AS batter,
      bowler,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls_faced,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker AND other_player_dismissed IS NULL OR player_dismissed = striker AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END) AS dismissals,
      ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? AND bowler = ? {season_filter}
    GROUP BY striker, bowler
  `,

  // Q2: Phase Splits - Batter version (over_no is 0-based: Powerplay 0-5, Middle 6-14, Death 15-19)
  phase_splits_batter: `
    SELECT
      CASE
        WHEN over_no BETWEEN 0 AND 5 THEN 'Powerplay (0-5)'
        WHEN over_no BETWEEN 6 AND 14 THEN 'Middle (6-14)'
        WHEN over_no BETWEEN 15 AND 19 THEN 'Death (15-19)'
      END AS phase,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
      ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
      ROUND(SUM(runs_off_bat) * 6.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS runs_per_over
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? {season_filter}
    GROUP BY 1 ORDER BY MIN(over_no)
  `,

  // Q2: Phase Splits - Bowler version
  phase_splits_bowler: `
    SELECT
      CASE
        WHEN over_no BETWEEN 0 AND 5 THEN 'Powerplay (0-5)'
        WHEN over_no BETWEEN 6 AND 14 THEN 'Middle (6-14)'
        WHEN over_no BETWEEN 15 AND 19 THEN 'Death (15-19)'
      END AS phase,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls,
      SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) AS runs_conceded,
      SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END) AS wickets,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) * 6.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS economy,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS average,
      ROUND(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS strike_rate
    FROM read_parquet('ipl.parquet')
    WHERE bowler = ? {season_filter}
    GROUP BY 1 ORDER BY MIN(over_no)
  `,

  // Q3: Season Trends - Batter version
  season_trends_batter: `
    SELECT
      season,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
      ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
      ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END), 0), 2) AS average
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? {season_filter}
    GROUP BY season ORDER BY season
  `,

  // Q3: Season Trends - Bowler version (BUG-03 fix)
  season_trends_bowler: `
    SELECT
      season,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls,
      SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) AS runs_conceded,
      SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END) AS wickets,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) * 6.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS economy,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS average,
      ROUND(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS strike_rate
    FROM read_parquet('ipl.parquet')
    WHERE bowler = ? {season_filter}
    GROUP BY season ORDER BY season
  `,

  // Q4: Batter vs Team
  batter_vs_team: `
    SELECT
      bowling_team AS opponent_team,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls_faced,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
      ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
      ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END), 0), 2) AS average
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? {season_filter}
    GROUP BY bowling_team ORDER BY runs DESC
  `,

  // Q5: Bowler vs Team
  bowler_vs_team: `
    SELECT
      batting_team AS opponent_team,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls_bowled,
      SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) AS runs_conceded,
      SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END) AS wickets,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) * 6.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS economy,
      ROUND(SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0)) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS average,
      ROUND(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END), 0), 2) AS strike_rate
    FROM read_parquet('ipl.parquet')
    WHERE bowler = ? {season_filter}
    GROUP BY batting_team ORDER BY wickets DESC
  `,

  // Player list queries
  players_batters: `
    SELECT DISTINCT striker AS name
    FROM read_parquet('ipl.parquet')
    WHERE striker IS NOT NULL
    ORDER BY name
  `,
  players_bowlers: `
    SELECT DISTINCT bowler AS name
    FROM read_parquet('ipl.parquet')
    WHERE bowler IS NOT NULL
    ORDER BY name
  `,
  players_seasons: `
    SELECT DISTINCT season AS name
    FROM read_parquet('ipl.parquet')
    WHERE season IS NOT NULL
    ORDER BY name
  `
};

// ============================================================================
// ANALYSIS METADATA
// ============================================================================

const ANALYSIS_LABELS = {
  batter_vs_bowler: 'Batter vs Bowler',
  phase_splits: 'Phase Splits (PP / Middle / Death)',
  season_trends: 'Season Trends',
  batter_vs_team: 'Batter vs Team',
  bowler_vs_team: 'Bowler vs Team',
};

const ALLOWED_ANALYSES = new Set(Object.keys(ANALYSIS_LABELS));

// ============================================================================
// FIELD ENABLE/DISABLE CONFIG (Reactive Filter Pattern)
// ============================================================================

const ANALYSIS_FIELD_CONFIG = {
  batter_vs_bowler: { batter: true,  bowler: true,  season: false },
  phase_splits:     { batter: true,  bowler: true,  season: true  },
  season_trends:    { batter: true,  bowler: true,  season: true  },
  batter_vs_team:   { batter: true,  bowler: false, season: true  },
  bowler_vs_team:   { batter: false, bowler: true,  season: true  },
};

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// MAIN APP (Preact + Signals)
// ============================================================================

import { h, render } from 'https://esm.sh/preact@10.19.3';
import { signal, computed, effect } from 'https://esm.sh/@preact/signals@1.2.3';

// ============================================================================
// MAIN APP (Preact + Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    if (!dbInstance) {
      throw new Error('DuckDB instance is null - instantiation failed');
    }
    await dbInstance.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
});

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    if (!dbInstance) {
      throw new Error('DuckDB instance is null - instantiation failed');
    }
    await dbInstance.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
});

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
});

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
});

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
});

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// SHARED STORE (Signals)
// ============================================================================

// DuckDB state
const db = signal(null);
const conn = signal(null);
const initialized = signal(false);
const initializing = signal(false);
const initError = signal(null);

// Caches
const queryCache = new Map();     // key -> { data, expiry }
const playersCache = signal(null);        // { batters, bowlers, seasons, expiry }

// Freshness tracking
const etag = signal(null);
const lastMod = signal(null);

// ----------------------------------------------------------
// DuckDB WASM Initialization
// ----------------------------------------------------------
async function initDB() {
  if (initialized.value) return;
  if (initializing.value) {
    while (initializing.value && !initialized.value) {
      await new Promise(r => setTimeout(r, 50));
    }
    return;
  }

  initializing.value = true;
  initError.value = null;

  try {
    const duckdb = window.duckdb;
    if (!duckdb) {
      throw new Error('DuckDB WASM not loaded. Check network/CDN.');
    }

    // Select MVP bundle (universal, no COOP/COEP needed)
    const bundles = await duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles, { mainModule: DUCKDB_BUNDLE });

    // Create worker and instantiate DuckDB
    const worker = await duckdb.createWorker(bundle.mainWorker);
    const logger = new duckdb.ConsoleLogger();
    const dbInstance = new duckdb.AsyncDuckDB(logger, worker);
    await dbInstance.instantiate(bundle.mainModule, bundle.pthreadWorker);

    // Create connection
    const conn = await dbInstance.connect();

    // Register remote Parquet file in DuckDB virtual filesystem
    await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

    // Also create a convenience view
    await conn.query(`
      CREATE OR REPLACE VIEW ipl_parquet AS
      SELECT * FROM read_parquet('${PARQUET_URL}')
    `);

    db.value = dbInstance;
    conn.value = conn;
    initialized.value = true;
    console.log('[iplLab] DuckDB WASM initialized successfully');
  } catch (err) {
    initError.value = err.message;
    console.error('[iplLab] Initialization failed:', err);
    throw err;
  } finally {
    initializing.value = false;
  }
}

// ----------------------------------------------------------
// Freshness Check (HEAD request for ETag/Last-Modified)
// ----------------------------------------------------------
async function checkFreshness() {
  try {
    const response = await fetch(PARQUET_URL, { method: 'HEAD' });
    const etag = response.headers.get('etag');
    const lastMod = response.headers.get('last-modified');

    const changed = (etag && etag !== etag.value) || (lastMod && lastMod !== lastMod.value);

    if (changed) {
      console.log('[iplLab] Data freshness changed, invalidating caches');
      queryCache.clear();
      playersCache.value = null;
      etag.value = etag;
      lastMod.value = lastMod;
    } else if (!etag.value || !lastMod.value) {
      // First load - store the headers
      etag.value = etag;
      lastMod.value = lastMod;
    }
  } catch (err) {
    console.warn('[iplLab] Freshness check failed:', err.message);
  }
}

// ----------------------------------------------------------
// SQL Execution with TTL Cache
// ----------------------------------------------------------
const queryCache = new Map();

async function query(sql, cacheKey, ttl = CACHE_TTL) {
  if (!conn.value) {
    throw new Error('Database not initialized');
  }

  // Check cache
  const cached = queryCache.get(cacheKey);
  if (cached && cached.expiry > Date.now()) {
    console.log('[iplLab] Cache hit:', cacheKey);
    return { ...cached.data, cached: true };
  }

  console.log('[iplLab] Executing query:', cacheKey);
  const start = performance.now();
  const result = await conn.value.query(sql);
  const elapsed = performance.now() - start;
  console.log(`[iplLab] Query took ${elapsed.toFixed(0)}ms`);

  // Convert Arrow Table rows to named objects (not arrays)
  const columns = result.schema.fields.map(f => f.name);
  const rows = result.toArray().map(row => {
    const obj = {};
    for (const col of columns) obj[col] = row[col];
    return obj;
  });

  const payload = { columns, rows, row_count: rows.length };

  // PERF-01: Bound cache with LRU eviction (cap at MAX_CACHE_ENTRIES)
  if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    queryCache.delete(oldestKey);
  }
  queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

  return { ...payload, cached: false };
}

// ----------------------------------------------------------
// Player Lists with TTL Cache
// ----------------------------------------------------------
const playersCache = { data: null, expiry: 0 };

async function loadPlayers() {
  const cached = playersCache;
  if (cached.data && cached.expiry > Date.now()) {
    console.log('[iplLab] Players cache hit');
    return cached.data;
  }

  console.log('[iplLab] Loading player lists...');
  const [batters, bowlers, seasons] = await Promise.all([
    query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
    query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
    query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
  ]);

  const payload = {
    batters: batters.rows.map(r => r.name),
    bowlers: bowlers.rows.map(r => r.name),
    seasons: seasons.rows.map(r => r.name),
  };

  playersCache.data = payload;
  playersCache.expiry = Date.now() + PLAYERS_TTL;
  return payload;
}

// ----------------------------------------------------------
// Cache Key Generation
// ----------------------------------------------------------
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season)
  ].join('|');
}

// ----------------------------------------------------------
// Build SQL with Parameter Binding (safe interpolation)
// ----------------------------------------------------------
function buildSQL(analysis, params) {
  // SEC-02: Validate analysis against explicit whitelist
  if (typeof analysis !== 'string' || !ALLOWED_ANALYSES.has(analysis)) {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Coerce params to strings with safe defaults
  const batter = params.batter != null ? String(params.batter) : '';
  const bowler = params.bowler != null ? String(params.bowler) : '';
  const season = params.season != null ? String(params.season) : '';

  // Validate season format before interpolation
  let seasonFilter = '';
  if (season) {
    if (!/^\d{4}(\/\d{2,4})?$/.test(season)) {
      throw new Error(`Invalid season format: ${season}`);
    }
    seasonFilter = `AND season = '${season.replace(/'/g, "''")}'`;
  }

  // Select the correct template based on analysis and batter/bowler
  let template;
  if (analysis === 'batter_vs_bowler') {
    template = SQL_QUERIES.batter_vs_bowler;
  } else if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else if (analysis === 'season_trends') {
    template = batter ? SQL_QUERIES.season_trends_batter : SQL_QUERIES.season_trends_bowler;
  } else if (analysis === 'batter_vs_team') {
    template = SQL_QUERIES.batter_vs_team;
  } else if (analysis === 'bowler_vs_team') {
    template = SQL_QUERIES.bowler_vs_team;
  } else {
    throw new Error(`Unknown analysis: ${analysis}`);
  }

  // Replace placeholders
  let sql = template.replace('{season_filter}', seasonFilter || '');
  sql = sql.replace(/\?/g, () => `'${batter || bowler}'`);
  return sql;
}

// ----------------------------------------------------------
// DuckDB Termination
// ----------------------------------------------------------
function terminate() {
  if (db.value) {
    db.value.terminate();
    db.value = null;
    conn.value = null;
    initialized.value = false;
  }
}

// ============================================================================
// MAIN APP COMPONENT (Preact + Signals)
// ============================================================================

// State signals
const players = signal({ batters: [], bowlers: [], seasons: [] });
const batter = signal('');
const bowler = signal('');
const season = signal('');
const analysis = signal('batter_vs_bowler');
const analyses = signal(
  Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label }))
);
const loadingPlayers = signal(true);
const loading = signal(false);
const initializing = signal(true);
const error = signal('');
const result = signal(null);
const chart = signal(null);
const chartCanvas = signal(null);

// Computed
const hasData = computed(() => Boolean(result.value && result.value.rows && result.value.rows.length));

const resultTitle = computed(() => result.value ? ANALYSIS_LABELS[result.value.analysis] : '');

const resultSubtitle = computed(() => {
  if (!result.value) return '';
  const p = result.value.params || {};
  const bits = [];
  if (p.batter) bits.push(`Batter: ${p.batter}`);
  if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
  bits.push(`Season: ${p.season || 'All'}`);
  bits.push(`${result.value.row_count} row(s)`);
  if (result.value.cached) bits.push('cached');
  return bits.join(' · ');
}

// Reactive field enable/disable
function isFieldEnabled(field) {
  const config = ANALYSIS_FIELD_CONFIG[analysis.value];
  return config ? config[field] : true;
}

const batterDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('batter'));
const bowlerDisabled = computed(() => loading.value || loadingPlayers.value || initializing.value || !isFieldEnabled('bowler'));
const seasonDisabled = computed(() => loading.value || !isFieldEnabled('season'));

// Watch analysis to clear disabled fields
effect(() => {
  const currentAnalysis = analysis.value;
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].batter) batter.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].bowler) bowler.value = '';
  if (!ANALYSIS_FIELD_CONFIG[currentAnalysis].season) season.value = '';
  error.value = '';
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

function prettyHeader(col) {
  return col
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
  }
  return String(value);
}

// ============================================================================
// MAIN APP ENTRY POINT
// ============================================================================

// DOM elements
const batterSelect = document.getElementById('batter-select');
const bowlerSelect = document.getElementById('bowler-select');
const seasonSelect = document.getElementById('season-select');
const analysisSelect = document.getElementById('analysis-select');
const runBtn = document.getElementById('run-btn');
const btnText = document.getElementById('btn-text');
const btnLoading = document.getElementById('btn-loading');
const btnInit = document.getElementById('btn-init');
const loadingPlayersEl = document.getElementById('loading-players');
const initDbEl = document.getElementById('init-db');
const errorBox = document.getElementById('error-box');
const errorText = document.getElementById('error-text');
const resultsArticle = document.getElementById('results-article');
const noData = document.getElementById('no-data');
const resultsContent = document.getElementById('results-content');
const resultTitleEl = document.getElementById('result-title');
const resultSubtitleEl = document.getElementById('result-subtitle');
const tableHead = document.getElementById('table-head');
const tableBody = document.getElementById('table-body');

// Reactive UI update function
function updateUI() {
  // Populate batter dropdown
  batterSelect.innerHTML = '<option value="">— Select batter —</option>' +
    players.value.batters.map(name => `<option value="${name}">${name}</option>`).join('');

  // Populate bowler dropdown
  bowlerSelect.innerHTML = '<option value="">— Select bowler —</option>' +
    players.value.bowlers.map(name => `<option value="${name}">${name}</option>`).join('');

  // Populate season dropdown
  seasonSelect.innerHTML = '<option value="">All seasons</option>' +
    players.value.seasons.map(s => `<option value="${s}">${s}</option>`).join('');

  // Populate analysis dropdown
  analysisSelect.innerHTML = analyses.value.map(a => `<option value="${a.value}">${a.label}</option>`).join('');

  // Disabled states
  batterSelect.disabled = batterDisabled.value;
  bowlerSelect.disabled = bowlerDisabled.value;
  seasonSelect.disabled = seasonDisabled.value;

  // Loading states
  loadingPlayersEl.hidden = !loadingPlayers.value;
  initDbEl.hidden = !initializing.value;

  // Button state
  if (loading.value) {
    runBtn.disabled = true;
    document.getElementById('btn-text').hidden = true;
    btnLoading.hidden = false;
    document.getElementById('btn-init').hidden = true;
  } else if (initializing.value) {
    runBtn.disabled = true;
    document.getElementById('btn-text').hidden = true;
    btnLoading.hidden = true;
    document.getElementById('btn-init').hidden = false;
  } else {
    runBtn.disabled = false;
    document.getElementById('btn-text').hidden = false;
    btnLoading.hidden = true;
    document.getElementById('btn-init').hidden = true;
  }

  // Error
  if (error.value) {
    errorBox.hidden = false;
    document.getElementById('error-text').textContent = error.value;
  } else {
    errorBox.hidden = true;
  }

  // Results
  if (result.value) {
    resultsArticle.hidden = false;
    if (hasData.value) {
      noData.hidden = true;
      document.getElementById('results-content').hidden = false;
      document.getElementById('result-title').textContent = resultTitle.value;
      resultSubtitleEl.textContent = resultSubtitle.value;

      // Table
      tableHead.innerHTML = result.value.columns.map(col => `<th scope="col">${prettyHeader(col)}</th>`).join('');
      tableBody.innerHTML = result.value.rows.map(row =>
        '<tr>' + result.value.columns.map(col => `<td>${formatValue(row[col])}</td>`).join('') + '</tr>'
      ).join('');

      // Chart
      renderChart();
    } else {
      noData.hidden = false;
      document.getElementById('results-content').hidden = true;
    }
  } else {
    document.getElementById('results-article').hidden = true;
  }

  // Disabled states
  batterSelect.disabled = batterDisabled.value;
  bowlerSelect.disabled = bowlerDisabled.value;
  seasonSelect.disabled = seasonDisabled.value;
}

// Event listeners
document.getElementById('query-form').addEventListener('submit', (e) => {
  e.preventDefault();
  run();
});

// Bind select values to signals
document.getElementById('batter-select').addEventListener('change', () => { batter.value = batterSelect.value; });
document.getElementById('bowler-select').addEventListener('change', () => { bowler.value = bowlerSelect.value; });
document.getElementById('season-select').addEventListener('change', () => { season.value = seasonSelect.value; });
document.getElementById('analysis-select').addEventListener('change', () => { analysis.value = analysisSelect.value; });

// Subscribe to signals for reactive UI updates
effect(() => { updateUI(); });

// Initial render
updateUI();

// Initialize app
mounted();
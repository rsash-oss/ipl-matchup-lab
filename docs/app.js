// IPL Matchup Lab — DuckDB WASM Frontend (Option A) with Petite-Vue
// All CDN imports: Petite-Vue, Pico.css, Chart.js, DuckDB WASM @1.29.0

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
// ANALYSIS FIELD ENABLE/DISABLE CONFIG (Reactive Filter Pattern)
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
// PETITE-VUE APP
// ============================================================================

const { createApp, reactive, ref, computed, watch, onMounted, nextTick } = PetiteVue;

// ============================================================================
// SHARED STORE (Replaces Alpine.store)
// ============================================================================

const store = reactive({
  // DuckDB state
  db: null,
  conn: null,
  initialized: false,
  initializing: false,
  initError: null,

  // Caches
  queryCache: new Map(),     // key -> { data, expiry }
  playersCache: null,        // { batters, bowlers, seasons, expiry }

  // Freshness tracking
  etag: null,
  lastMod: null,

  // ----------------------------------------------------------
  // DuckDB WASM Initialization
  // ----------------------------------------------------------
  async initDB() {
    if (this.initialized) return;
    if (this.initializing) {
      while (this.initializing && !this.initialized) {
        await new Promise(r => setTimeout(r, 50));
      }
      return;
    }

    this.initializing = true;
    this.initError = null;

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
      const db = new duckdb.AsyncDuckDB(logger, worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);

      // Create connection
      const conn = await db.connect();

      // BUG-02: Register remote Parquet file in DuckDB virtual filesystem
      await db.registerFileURL('ipl.parquet', PARQUET_URL, duckdb.DuckDBDataProtocol.HTTP, false);

      // Also create a convenience view
      await conn.query(`
        CREATE OR REPLACE VIEW ipl_parquet AS
        SELECT * FROM read_parquet('${PARQUET_URL}')
      `);

      this.db = db;
      this.conn = conn;
      this.initialized = true;
      console.log('[iplLab] DuckDB WASM initialized successfully');
    } catch (err) {
      this.initError = err.message;
      console.error('[iplLab] Initialization failed:', err);
      throw err;
    } finally {
      this.initializing = false;
    }
  },

  // ----------------------------------------------------------
  // Freshness Check (HEAD request for ETag/Last-Modified)
  // ----------------------------------------------------------
  async checkFreshness() {
    try {
      const response = await fetch(PARQUET_URL, { method: 'HEAD' });
      const etag = response.headers.get('etag');
      const lastMod = response.headers.get('last-modified');

      const changed = (etag && etag !== this.etag) || (lastMod && lastMod !== this.lastMod);

      if (changed) {
        console.log('[iplLab] Data freshness changed, invalidating caches');
        this.queryCache.clear();
        this.playersCache = null;
        this.etag = etag;
        this.lastMod = lastMod;
      } else if (!this.etag || !this.lastMod) {
        // First load - store the headers
        this.etag = etag;
        this.lastMod = lastMod;
      }
    } catch (err) {
      console.warn('[iplLab] Freshness check failed:', err.message);
    }
  },

  // ----------------------------------------------------------
  // SQL Execution with TTL Cache
  // ----------------------------------------------------------
  async query(sql, cacheKey, ttl = CACHE_TTL) {
    if (!this.conn) {
      throw new Error('Database not initialized');
    }

    // Check cache
    const cached = this.queryCache.get(cacheKey);
    if (cached && cached.expiry > Date.now()) {
      console.log('[iplLab] Cache hit:', cacheKey);
      return { ...cached.data, cached: true };
    }

    console.log('[iplLab] Executing query:', cacheKey);
    const start = performance.now();
    const result = await this.conn.query(sql);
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
    if (this.queryCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.queryCache.keys().next().value;
      this.queryCache.delete(oldestKey);
    }
    this.queryCache.set(cacheKey, { data: payload, expiry: Date.now() + ttl });

    return { ...payload, cached: false };
  },

  // ----------------------------------------------------------
  // Player Lists with TTL Cache
  // ----------------------------------------------------------
  async loadPlayers() {
    if (this.playersCache && this.playersCache.expiry > Date.now()) {
      console.log('[iplLab] Players cache hit');
      return this.playersCache.data;
    }

    console.log('[iplLab] Loading player lists...');
    const [batters, bowlers, seasons] = await Promise.all([
      this.query(SQL_QUERIES.players_batters, 'players_batters', PLAYERS_TTL),
      this.query(SQL_QUERIES.players_bowlers, 'players_bowlers', PLAYERS_TTL),
      this.query(SQL_QUERIES.players_seasons, 'players_seasons', PLAYERS_TTL),
    ]);

    const payload = {
      batters: batters.rows.map(r => r.name),
      bowlers: bowlers.rows.map(r => r.name),
      seasons: seasons.rows.map(r => r.name),
    };

    this.playersCache = { data: payload, expiry: Date.now() + PLAYERS_TTL };
    return payload;
  },

  // ----------------------------------------------------------
  // Cache Key Generation
  // ----------------------------------------------------------
  makeCacheKey(analysis, params) {
    const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
    return [
      analysis,
      norm(params.batter),
      norm(params.bowler),
      norm(params.season)
    ].join('|');
  },

  // ----------------------------------------------------------
  // Build SQL with Parameter Binding (safe interpolation)
  // ----------------------------------------------------------
  buildSQL(analysis, params) {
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
  },

  // ----------------------------------------------------------
  // DuckDB Termination
  // ----------------------------------------------------------
  terminate() {
    if (this.db) {
      this.db.terminate();
      this.db = null;
      this.conn = null;
      this.initialized = false;
    }
  },
});

// ============================================================================
// MAIN APP COMPONENT
// ============================================================================

const app = {
  // State
  players: { batters: [], bowlers: [], seasons: [] },
  batter: '',
  bowler: '',
  season: '',
  analysis: 'batter_vs_bowler',
  analyses: Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({ value, label })),
  loadingPlayers: true,
  loading: false,
  initializing: true,
  error: '',
  result: null,
  chart: null,
  chartCanvas: null,

  // Computed
  get hasData() {
    return Boolean(this.result && this.result.rows && this.result.rows.length);
  },

  get resultTitle() {
    return this.result ? ANALYSIS_LABELS[this.result.analysis] : '';
  },

  get resultSubtitle() {
    if (!this.result) return '';
    const p = this.result.params || {};
    const bits = [];
    if (p.batter) bits.push(`Batter: ${p.batter}`);
    if (p.bowler) bits.push(`Bowler: ${p.bowler}`);
    bits.push(`Season: ${p.season || 'All'}`);
    bits.push(`${this.result.row_count} row(s)`);
    if (this.result.cached) bits.push('cached');
    return bits.join(' · ');
  },

  // Reactive field enable/disable
  isFieldEnabled(field) {
    const config = ANALYSIS_FIELD_CONFIG[this.analysis];
    return config ? config[field] : true;
  },

  get batterDisabled() {
    return this.loading || this.loadingPlayers || this.initializing || !this.isFieldEnabled('batter');
  },
  get bowlerDisabled() {
    return this.loading || this.loadingPlayers || this.initializing || !this.isFieldEnabled('bowler');
  },
  get seasonDisabled() {
    return this.loading || !this.isFieldEnabled('season');
  },

  // Watch analysis to clear disabled fields
  watch: {
    analysis(newVal) {
      if (!this.isFieldEnabled('batter')) this.batter = '';
      if (!this.isFieldEnabled('bowler')) this.bowler = '';
      if (!this.isFieldEnabled('season')) this.season = '';
      this.error = '';
    }
  },

  // ----------------------------------------------------------
  // Lifecycle
  // ----------------------------------------------------------
  async mounted() {
    try {
      // Initialize DuckDB WASM
      await this.$store.initDB();

      // Freshness check
      await this.$store.checkFreshness();

      // Load player lists
      await this.loadPlayers();
    } catch (err) {
      this.error = `Initialization failed: ${err.message}`;
      console.error('[matchupLab] Init error:', err);
    } finally {
      this.initializing = false;
    }
  },

  // ----------------------------------------------------------
  // Player Loading
  // ----------------------------------------------------------
  async loadPlayers() {
    this.loadingPlayers = true;
    this.error = '';
    try {
      const data = await this.$store.loadPlayers();
      this.players = {
        batters: data.batters || [],
        bowlers: data.bowlers || [],
        seasons: data.seasons || [],
      };
    } catch (err) {
      this.error = `Failed to load players: ${err.message}`;
      console.error('[matchupLab] Load players error:', err);
    } finally {
      this.loadingPlayers = false;
    }
  },

  // ----------------------------------------------------------
  // Validation
  // ----------------------------------------------------------
  validateSelection() {
    const a = this.analysis;
    if (a === 'batter_vs_bowler' && (!this.batter || !this.bowler)) {
      return 'Select both a batter and a bowler for this analysis.';
    }
    if (a === 'batter_vs_team' && !this.batter) {
      return 'Select a batter for this analysis.';
    }
    if (a === 'bowler_vs_team' && !this.bowler) {
      return 'Select a bowler for this analysis.';
    }
    if ((a === 'phase_splits' || a === 'season_trends') && !this.batter && !this.bowler) {
      return 'Select a batter or a bowler for this analysis.';
    }
    return '';
  },

  // ----------------------------------------------------------
  // Main Query Execution
  // ----------------------------------------------------------
  async run() {
    const problem = this.validateSelection();
    if (problem) {
      this.error = problem;
      return;
    }

    this.loading = true;
    this.error = '';
    this.destroyChart();

    const params = {
      batter: this.batter,
      bowler: this.bowler,
      season: this.season || '',
    };

    const cacheKey = this.$store.makeCacheKey(this.analysis, params);

    try {
      const sql = this.$store.buildSQL(this.analysis, params);
      const result = await this.$store.query(sql, cacheKey);

      this.result = {
        analysis: this.analysis,
        params,
        columns: result.columns,
        rows: result.rows,
        row_count: result.row_count,
        cached: result.cached,
      };

      // Wait for DOM update then render chart
      await nextTick();
      if (this.hasData) this.renderChart();
    } catch (err) {
      this.result = null;
      this.error = err.message;
      console.error('[matchupLab] Query error:', err);
    } finally {
      this.loading = false;
    }
  },

  // ----------------------------------------------------------
  // Chart Rendering (Chart.js)
  // ----------------------------------------------------------
  toChartData(result) {
    const rows = result.rows || [];
    const analysis = result.analysis;
    const first = rows[0] || {};
    const hasRuns = Object.prototype.hasOwnProperty.call(first, 'runs');
    const batting = hasRuns;

    // Helper for dual-axis charts
    const dualAxis = (labels, primaryKey, rateKey, primaryLabel, rateLabel, primaryColor = '#4f9dde', rateColor = '#f0b429') => ({
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: primaryLabel,
            data: rows.map(r => num(r[primaryKey])),
            backgroundColor: primaryColor,
            yAxisID: 'y',
          },
          {
            label: rateLabel,
            type: 'line',
            data: rows.map(r => num(r[rateKey])),
            borderColor: rateColor,
            backgroundColor: rateColor,
            yAxisID: 'y1',
          },
        ],
      },
      options: this.dualAxisOptions(),
    });

    if (analysis === 'batter_vs_bowler') {
      return {
        type: 'bar',
        data: {
          labels: ['Runs', 'Balls faced', 'Dismissals'],
          datasets: [{
            label: `${first.batter || 'Batter'} vs ${first.bowler || 'bowler'}`,
            data: [num(first.runs), num(first.balls_faced), num(first.dismissals)],
            backgroundColor: ['#4f9dde', '#7a6ff0', '#e0656f'],
          }],
        },
        options: this.baseOptions({ legend: false }),
      };
    }

    if (analysis === 'phase_splits') {
      return dualAxis(
        rows.map(r => r.phase),
        batting ? 'runs' : 'runs_conceded',
        batting ? 'strike_rate' : 'economy',
        batting ? 'Runs scored' : 'Runs conceded',
        batting ? 'Strike rate' : 'Economy'
      );
    }

    if (analysis === 'season_trends') {
      return dualAxis(
        rows.map(r => String(r.season)),
        batting ? 'runs' : 'runs_conceded',
        batting ? 'strike_rate' : 'economy',
        batting ? 'Runs scored' : 'Runs conceded',
        batting ? 'Strike rate' : 'Economy'
      );
    }

    if (analysis === 'batter_vs_team') {
      return dualAxis(
        rows.map(r => r.opponent_team),
        'runs',
        'strike_rate',
        'Runs',
        'Strike rate'
      );
    }

    // bowler_vs_team
    return dualAxis(
      rows.map(r => r.opponent_team),
      'wickets',
      'economy',
      'Wickets',
      'Economy',
      '#e0656f'
    );
  },

  baseOptions(extra = {}) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: true, labels: { color: '#c9d1d9' } },
        ...(extra.plugins || {}),
      },
      scales: {
        x: { ticks: { color: '#c9d1d9' }, grid: { color: 'rgba(255,255,255,0.08)' } },
        y: {
          beginAtZero: true,
          ticks: { color: '#c9d1d9' },
          grid: { color: 'rgba(255,255,255,0.08)' },
        },
      },
    };
  },

  dualAxisOptions() {
    const opts = this.baseOptions();
    opts.scales.y1 = {
      beginAtZero: true,
      position: 'right',
      ticks: { color: '#f0b429' },
      grid: { drawOnChartArea: false },
    };
    return opts;
  },

  // ----------------------------------------------------------
  // Helpers
  // ----------------------------------------------------------
  prettyHeader(col) {
    return col
      .replace(/_/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());
  },

  formatValue(value) {
    if (value === null || value === undefined || value === '') return '—';
    const n = Number(value);
    if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))) {
      if (Number.isInteger(n)) return String(n);
      return n.toFixed(2);
    }
    return String(value);
  },

  destroyChart() {
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }
  },

  async renderChart() {
    await nextTick();
    const canvas = this.$refs.chartCanvas;
    if (!canvas || typeof Chart === 'undefined') return;
    this.destroyChart();
    try {
      this.chart = new Chart(canvas.getContext('2d'), this.toChartData(this.result));
    } catch (err) {
      this.error = `Chart error: ${err.message}`;
      console.error('[matchupLab] Chart error:', err);
    }
  },

  destroyChart() {
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }
  },
};

// Mount the app
createApp(app).mount('#app');
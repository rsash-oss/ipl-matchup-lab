'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const { LRUCache } = require('lru-cache');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_SQL_LENGTH = 3500;

const config = {
  port: toInt(process.env.PORT, 3000),
  cacheTtlMs: toTtlMs(process.env.CACHE_TTL_SECONDS, 300),
  playersTtlMs: toTtlMs(process.env.PLAYERS_TTL_SECONDS, 3600),
  maxConcurrent: toInt(process.env.MAX_CONCURRENT, 2),
  axiosTimeoutMs: toInt(process.env.AXIOS_TIMEOUT_MS, 15000),
  queueTimeoutMs: toInt(process.env.QUEUE_TIMEOUT_MS, 30000),
  tigzigUrl:
    process.env.TIGZIG_BASE_URL ||
    'https://db-mcp.tigzig.com/v1/query/duckdb',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const LEGAL_BALL = '(wides IS NULL AND noballs IS NULL)';
const BATTER_DISMISSED =
  '(player_dismissed = striker OR other_player_dismissed = striker)';
const BOWLER_WICKET =
  "(wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out')";
const BOWLER_RUNS =
  '(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0))';
const PHASE_CASE = `CASE
    WHEN over_no BETWEEN 0 AND 5 THEN 'Powerplay (0-5)'
    WHEN over_no BETWEEN 6 AND 14 THEN 'Middle (6-14)'
    WHEN over_no BETWEEN 15 AND 19 THEN 'Death (15-19)'
    ELSE 'Other' END`;

const ANALYSES = new Set([
  'batter_vs_bowler',
  'phase_splits',
  'season_trends',
  'batter_vs_team',
  'bowler_vs_team',
]);

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

class SemaphoreTimeoutError extends Error {
  constructor(message) {
    super(message || 'Timed out waiting for an upstream query slot');
    this.name = 'SemaphoreTimeoutError';
    this.status = 503;
  }
}

/**
 * FIFO concurrency limiter. A slot is only released via the releaser, and the
 * server always calls it from a `finally` block.
 */
class Semaphore {
  constructor(max, queueTimeoutMs) {
    this.max = Math.max(1, max);
    this.queueTimeoutMs = Math.max(1, queueTimeoutMs);
    this.active = 0;
    this.queue = [];
  }

  acquire() {
    return new Promise((resolve, reject) => {
      if (this.active < this.max) {
        this.active += 1;
        resolve(this._makeReleaser());
        return;
      }

      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        reject(new SemaphoreTimeoutError());
      }, this.queueTimeoutMs);
      this.queue.push(entry);
    });
  }

  _makeReleaser() {
    let released = false;
    return () => {
      if (released) return;
      released = true;

      const next = this.queue.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(this._makeReleaser());
      } else {
        this.active -= 1;
      }
    };
  }

  async run(fn) {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toTtlMs(seconds, fallbackSeconds) {
  const s = Number.parseFloat(seconds);
  const effective = Number.isFinite(s) && s >= 0 ? s : fallbackSeconds;
  return Math.max(1, Math.round(effective * 1000));
}

function escapeSqlString(value) {
  return String(value).replace(/'/g, "''");
}

function isValidSeason(value) {
  return typeof value === 'string' && /^\d{4}(\/\d{2,4})?$/.test(value);
}

function resolveFromList(value, list) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !Array.isArray(list)) return null;
  if (list.includes(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  return list.find((item) => item.toLowerCase() === lower) || null;
}

function seasonClause(season) {
  return season ? ` AND season = '${escapeSqlString(season)}'` : '';
}

function buildQuery(analysis, params) {
  const { batter = '', bowler = '', season = '' } = params || {};

  if (!ANALYSES.has(analysis)) {
    throw new HttpError(400, `Unsupported analysis type: ${analysis}`);
  }
  if (season && !isValidSeason(season)) {
    throw new HttpError(400, `Invalid season format: ${season}`);
  }

  const b = escapeSqlString(batter);
  const w = escapeSqlString(bowler);
  const sc = seasonClause(season);

  switch (analysis) {
    case 'batter_vs_bowler':
      return `SELECT
  striker AS batter,
  bowler,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls_faced,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN ${BATTER_DISMISSED} THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE striker = '${b}' AND bowler = '${w}'${sc}
GROUP BY striker, bowler`;

    case 'phase_splits':
      if (batter) {
        return `SELECT
  ${PHASE_CASE} AS phase,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN ${BATTER_DISMISSED} THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE striker = '${b}'${sc}
GROUP BY 1
ORDER BY MIN(over_no)`;
      }
      return `SELECT
  ${PHASE_CASE} AS phase,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls,
  SUM(${BOWLER_RUNS}) AS runs_conceded,
  SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END) AS wickets,
  ROUND(SUM(${BOWLER_RUNS}) * 6.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS economy
FROM ball_by_ball_ipl
WHERE bowler = '${w}'${sc}
GROUP BY 1
ORDER BY MIN(over_no)`;

    case 'season_trends':
      if (batter) {
        return `SELECT
  season,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN ${BATTER_DISMISSED} THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE striker = '${b}'${sc}
GROUP BY season
ORDER BY season`;
      }
      return `SELECT
  season,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls,
  SUM(${BOWLER_RUNS}) AS runs_conceded,
  SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END) AS wickets,
  ROUND(SUM(${BOWLER_RUNS}) * 6.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS economy,
  ROUND(SUM(${BOWLER_RUNS}) / NULLIF(SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END), 0), 2) AS average,
  ROUND(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE bowler = '${w}'${sc}
GROUP BY season
ORDER BY season`;

    case 'batter_vs_team':
      return `SELECT
  bowling_team AS opponent_team,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls_faced,
  SUM(runs_off_bat) AS runs,
  SUM(CASE WHEN ${BATTER_DISMISSED} THEN 1 ELSE 0 END) AS dismissals,
  ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
  ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN ${BATTER_DISMISSED} THEN 1 ELSE 0 END), 0), 2) AS average
FROM ball_by_ball_ipl
WHERE striker = '${b}'${sc}
GROUP BY bowling_team
ORDER BY runs DESC`;

    case 'bowler_vs_team':
      return `SELECT
  batting_team AS opponent_team,
  COUNT(DISTINCT match_id) AS matches,
  SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) AS balls_bowled,
  SUM(${BOWLER_RUNS}) AS runs_conceded,
  SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END) AS wickets,
  ROUND(SUM(${BOWLER_RUNS}) * 6.0 / NULLIF(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END), 0), 2) AS economy,
  ROUND(SUM(${BOWLER_RUNS}) / NULLIF(SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END), 0), 2) AS average,
  ROUND(SUM(CASE WHEN ${LEGAL_BALL} THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN ${BOWLER_WICKET} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
FROM ball_by_ball_ipl
WHERE bowler = '${w}'${sc}
GROUP BY batting_team
ORDER BY wickets DESC`;

    default:
      throw new HttpError(400, `Unsupported analysis type: ${analysis}`);
  }
}

function mapRows(columns, rows) {
  if (!Array.isArray(columns) || !Array.isArray(rows)) return [];
  return rows.map((row) => {
    const out = {};
    for (let i = 0; i < columns.length; i += 1) out[columns[i]] = row[i];
    return out;
  });
}

function makeCacheKey(analysis, params) {
  const norm = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [
    analysis,
    norm(params.batter),
    norm(params.bowler),
    norm(params.season),
  ].join('|');
}

function createCache(ttlMs) {
  return new LRUCache({ max: 500, ttl: ttlMs });
}

const queryCache = createCache(config.cacheTtlMs);
const playersCache = createCache(config.playersTtlMs);
const semaphore = new Semaphore(config.maxConcurrent, config.queueTimeoutMs);

let playersInFlight = null;

async function queryTigZig(sql) {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new HttpError(400, 'SQL query is empty');
  }
  if (sql.length > MAX_SQL_LENGTH) {
    throw new HttpError(400, `SQL exceeds ${MAX_SQL_LENGTH} character limit`);
  }

  return semaphore.run(async () => {
    let response;
    try {
      response = await axios.post(
        config.tigzigUrl,
        { sql, format: 'json' },
        {
          timeout: config.axiosTimeoutMs,
          headers: { 'content-type': 'application/json' },
          validateStatus: () => true,
        }
      );
    } catch (err) {
      if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
        throw new HttpError(504, 'TigZig request timed out', err.message);
      }
      throw new HttpError(502, 'TigZig request failed', err.message);
    }

    const data = response.data;
    if (response.status < 200 || response.status >= 300) {
      const upstream =
        (data && (data.error || data.message || data.detail)) ||
        `HTTP ${response.status}`;
      console.error(
        `[tigzig] rejected status=${response.status} sql=${sql.slice(0, 300)}`
      );
      throw new HttpError(502, 'TigZig rejected the query', upstream);
    }
    if (!data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) {
      throw new HttpError(502, 'Unexpected TigZig response shape');
    }

    return {
      columns: data.columns,
      rows: data.rows,
      row_count:
        typeof data.row_count === 'number' ? data.row_count : data.rows.length,
      truncated: Boolean(data.truncated),
    };
  });
}

async function loadPlayers() {
  const [batters, bowlers, seasons] = await Promise.all([
    queryTigZig(
      'SELECT DISTINCT striker AS name FROM ball_by_ball_ipl WHERE striker IS NOT NULL ORDER BY name LIMIT 1000'
    ),
    queryTigZig(
      'SELECT DISTINCT bowler AS name FROM ball_by_ball_ipl WHERE bowler IS NOT NULL ORDER BY name LIMIT 1000'
    ),
    queryTigZig(
      'SELECT DISTINCT season AS name FROM ball_by_ball_ipl WHERE season IS NOT NULL ORDER BY name LIMIT 1000'
    ),
  ]);

  const names = (result) =>
    mapRows(result.columns, result.rows)
      .map((r) => r.name)
      .filter((n) => typeof n === 'string' && n.trim());

  const payload = {
    batters: names(batters).sort((a, b) => a.localeCompare(b)),
    bowlers: names(bowlers).sort((a, b) => a.localeCompare(b)),
    seasons: names(seasons).sort((a, b) => a.localeCompare(b)),
  };
  playersCache.set('players', payload);
  return payload;
}

function getPlayers() {
  const cached = playersCache.get('players');
  if (cached) return Promise.resolve(cached);
  if (!playersInFlight) {
    playersInFlight = loadPlayers().finally(() => {
      playersInFlight = null;
    });
  }
  return playersInFlight;
}

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, details, type) {
  sendJson(res, status, {
    error: {
      type: type || (status >= 500 ? 'server_error' : 'bad_request'),
      message,
      ...(details ? { details } : {}),
    },
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function collectParams(req, url) {
  const params = {};
  for (const [key, value] of url.searchParams.entries()) params[key] = value;

  if (req.method === 'POST') {
    const raw = await readBody(req, 16 * 1024);
    if (raw.trim()) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'Request body must be valid JSON');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(400, 'Request body must be a JSON object');
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== undefined && value !== null) params[key] = String(value);
      }
    }
  }
  return params;
}

async function handleQuery(req, res, url) {
  const params = await collectParams(req, url);
  const analysis = (params.analysis || '').trim();

  if (!analysis) throw new HttpError(400, 'analysis is required');
  if (!ANALYSES.has(analysis)) {
    throw new HttpError(400, `Unsupported analysis type: ${analysis}`);
  }

  const players = await getPlayers();

  let batter = '';
  let bowler = '';
  let season = '';

  if (params.batter != null && String(params.batter).trim() !== '') {
    batter = resolveFromList(String(params.batter), players.batters);
    if (!batter) {
      throw new HttpError(400, 'Unknown batter (not in /api/players list)');
    }
  }
  if (params.bowler != null && String(params.bowler).trim() !== '') {
    bowler = resolveFromList(String(params.bowler), players.bowlers);
    if (!bowler) {
      throw new HttpError(400, 'Unknown bowler (not in /api/players list)');
    }
  }
  if (
    params.season != null &&
    String(params.season).trim() !== '' &&
    String(params.season).trim() !== 'all'
  ) {
    season = String(params.season).trim();
    if (!isValidSeason(season)) {
      throw new HttpError(400, `Invalid season format: ${season}`);
    }
    if (players.seasons.length && !players.seasons.includes(season)) {
      throw new HttpError(400, `Unknown season: ${season}`);
    }
  }

  if (analysis === 'batter_vs_bowler' && (!batter || !bowler)) {
    throw new HttpError(400, 'batter and bowler are required for this analysis');
  }
  if (analysis === 'batter_vs_team' && !batter) {
    throw new HttpError(400, 'batter is required for this analysis');
  }
  if (analysis === 'bowler_vs_team' && !bowler) {
    throw new HttpError(400, 'bowler is required for this analysis');
  }
  if (analysis === 'phase_splits' && !batter && !bowler) {
    throw new HttpError(400, 'Select a batter or a bowler for phase splits');
  }
  if (analysis === 'season_trends' && !batter && !bowler) {
    throw new HttpError(400, 'Select a batter or a bowler for season trends');
  }

  const sql = buildQuery(analysis, { batter, bowler, season });
  const key = makeCacheKey(analysis, { batter, bowler, season });
  const cached = queryCache.get(key);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  const result = await queryTigZig(sql);
  const payload = {
    analysis,
    params: { batter, bowler, season },
    columns: result.columns,
    rows: mapRows(result.columns, result.rows),
    row_count: result.row_count,
    truncated: result.truncated,
    cached: false,
  };
  queryCache.set(key, payload);
  sendJson(res, 200, payload);
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/players') {
    if (req.method !== 'GET') {
      sendError(res, 405, 'Method not allowed', null, 'method_not_allowed');
      return;
    }
    const players = await getPlayers();
    sendJson(res, 200, players);
    return;
  }

  if (url.pathname === '/api/query') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      sendError(res, 405, 'Method not allowed', null, 'method_not_allowed');
      return;
    }
    await handleQuery(req, res, url);
    return;
  }

  if (url.pathname === '/api/cache/clear') {
    if (req.method !== 'POST') {
      sendError(res, 405, 'Method not allowed', null, 'method_not_allowed');
      return;
    }
    queryCache.clear();
    sendJson(res, 200, { cleared: true });
    return;
  }

  sendError(res, 404, 'API route not found', null, 'not_found');
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed', null, 'method_not_allowed');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendError(res, 400, 'Malformed URL path');
    return;
  }
  if (decoded.includes('\0')) {
    sendError(res, 400, 'Malformed URL path');
    return;
  }

  const relative = decoded === '/' ? '/index.html' : decoded;
  const resolved = path.resolve(PUBLIC_DIR, '.' + relative);
  if (
    resolved !== PUBLIC_DIR &&
    !resolved.startsWith(PUBLIC_DIR + path.sep)
  ) {
    sendError(res, 403, 'Forbidden');
    return;
  }

  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    sendError(res, 404, 'Not found');
    return;
  }
  if (!stat.isFile()) {
    sendError(res, 404, 'Not found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'content-type': contentType,
    'content-length': stat.size,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }

  try {
    const data = await fs.promises.readFile(resolved);
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    sendError(res, 500, 'Failed to read file');
  }
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendError(res, 400, 'Invalid request URL');
    return;
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(
        res,
        err.status,
        err.message,
        err.details,
        err.status === 400
          ? 'bad_request'
          : err.status === 503
            ? 'queue_timeout'
            : err.status === 504
              ? 'upstream_timeout'
              : 'upstream_error'
      );
      return;
    }
    if (err instanceof SemaphoreTimeoutError) {
      sendError(res, 503, err.message, null, 'queue_timeout');
      return;
    }
    console.error('[server] unhandled error:', err);
    if (!res.headersSent) {
      sendError(res, 500, 'Internal server error');
    } else {
      res.destroy();
    }
  }
}

function createServer() {
  return http.createServer(handleRequest);
}

if (require.main === module) {
  const server = createServer();
  server.listen(config.port, () => {
    console.log(
      `IPL Matchup Lab listening on http://localhost:${config.port} (cache TTL ${config.cacheTtlMs}ms, max concurrent ${config.maxConcurrent})`
    );
  });

  const shutdown = (signal) => {
    console.log(`[server] ${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = {
  ANALYSES,
  LEGAL_BALL,
  Semaphore,
  SemaphoreTimeoutError,
  HttpError,
  buildQuery,
  createCache,
  createServer,
  escapeSqlString,
  handleRequest,
  isValidSeason,
  makeCacheKey,
  mapRows,
  resolveFromList,
  toTtlMs,
  config,
};

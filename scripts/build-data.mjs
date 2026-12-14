// scripts/build-data.mjs — Precompute IPL shards from TigZig Parquet (plan §2/§4.1).
// Browser never touches TigZig/DuckDB: this script is the only place both appear.
// Usage: npm run build:data [-- --force]

import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildQueries, EXPECTED_COLUMNS } from './sql.mjs';

export const SOURCE_URL = 'https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet';
export const SHARD_FILES = ['players.json', 'phase.json', 'trends.json', 'vs-team.json'];
export const H2H_DIR = 'head-to-head';
// H2H values are compact arrays (plan §5 oversize contingency: 31k pairs).
// Field order is the SQL column order minus batter/bowler, which the
// `batter|bowler` key already encodes. data-client.js mirrors this order.
export const H2H_FIELDS = ['matches', 'balls_faced', 'runs', 'dismissals', 'strike_rate'];

const ROOT = join(import.meta.dirname, '..');
const CACHE_DIR = join(ROOT, '.cache');
const PARQUET_PATH = join(CACHE_DIR, 'ipl.parquet');
const DATA_DIR = join(ROOT, 'public', 'data');
const MANIFEST_PATH = join(DATA_DIR, 'manifest.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, options, { timeoutMs = 30000, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: ctrl.signal });
      clearTimeout(timer);
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        console.warn(`[build-data] request failed (attempt ${attempt}/${retries}): ${err.message} — retrying…`);
        await sleep(1000 * attempt);
      }
    }
  }
  throw lastErr;
}

async function headSource() {
  const res = await fetchWithRetry(SOURCE_URL, { method: 'HEAD' }, { timeoutMs: 15000 });
  if (!res.ok) throw new Error(`HEAD ${SOURCE_URL} returned ${res.status}`);
  return { etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
}

async function downloadParquet() {
  const res = await fetchWithRetry(SOURCE_URL, {}, { timeoutMs: 60000 });
  if (!res.ok || !res.body) throw new Error(`GET ${SOURCE_URL} returned ${res.status}`);
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${PARQUET_PATH}.tmp`;
  const out = createWriteStream(tmp);
  await new Promise((resolve, reject) => {
    Readable.fromWeb(res.body).pipe(out);
    out.on('error', reject);
    out.on('finish', resolve);
  });
  await rename(tmp, PARQUET_PATH);
  const { size } = await stat(PARQUET_PATH);
  return size;
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  } catch {
    return null;
  }
}

async function shardsPresent(manifest) {
  if (!manifest || !Array.isArray(manifest.files)) return false;
  for (const f of manifest.files) {
    try {
      await stat(join(DATA_DIR, f));
    } catch {
      return false;
    }
  }
  return true;
}

function toPlain(value) {
  if (typeof value === 'bigint') return Number(value);
  return value;
}

function rowsToObjects(reader) {
  const cols = reader.columnNames();
  return reader.getRows().map((row) => {
    const obj = {};
    cols.forEach((c, i) => {
      obj[c] = toPlain(row[i]);
    });
    return obj;
  });
}

function sortedGroup(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  const out = {};
  for (const key of [...map.keys()].sort()) out[key] = map.get(key);
  return out;
}

function stripPlayer(row) {
  const { player, ...rest } = row;
  return rest;
}

async function queryAll(conn, sql) {
  const reader = await conn.runAndReadAll(sql);
  return rowsToObjects(reader);
}

async function buildShards({ etag, lastModified }) {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  try {
    const queries = buildQueries(PARQUET_PATH);

    // Schema-drift guard: fail loudly instead of shipping empty UI (plan §5).
    const described = await queryAll(conn, queries.describe);
    const present = new Set(described.map((r) => r.column_name));
    const missing = EXPECTED_COLUMNS.filter((c) => !present.has(c));
    if (missing.length) {
      throw new Error(`Parquet schema drift: missing columns ${missing.join(', ')}`);
    }

    const sourceRows = Number((await queryAll(conn, queries.source_rows))[0].n);
    const batters = (await queryAll(conn, queries.players_batters)).map((r) => r.name);
    const bowlers = (await queryAll(conn, queries.players_bowlers)).map((r) => r.name);
    const seasons = (await queryAll(conn, queries.players_seasons)).map((r) => r.name);
    const h2hRows = await queryAll(conn, queries.head_to_head);
    const phaseBatter = await queryAll(conn, queries.phase_batter);
    const phaseBowler = await queryAll(conn, queries.phase_bowler);
    const trendsBatter = await queryAll(conn, queries.trends_batter);
    const trendsBowler = await queryAll(conn, queries.trends_bowler);
    const vsTeamBatter = await queryAll(conn, queries.batter_vs_team);
    const vsTeamBowler = await queryAll(conn, queries.bowler_vs_team);

    const nonEmpty = { batters, bowlers, seasons, h2hRows, phaseBatter, phaseBowler, trendsBatter, trendsBowler, vsTeamBatter, vsTeamBowler };
    for (const [name, val] of Object.entries(nonEmpty)) {
      if (!val.length) throw new Error(`Zero-row result for ${name} — refusing to write empty shards`);
    }

    // Letter-sharded H2H (plan §5): public/data/head-to-head/<INITIAL>.json,
    // key `batter|bowler` -> compact array in H2H_FIELDS order.
    const h2hByLetter = new Map();
    for (const row of h2hRows) {
      const letter = row.batter.charAt(0).toUpperCase();
      if (!h2hByLetter.has(letter)) h2hByLetter.set(letter, {});
      h2hByLetter.get(letter)[`${row.batter}|${row.bowler}`] = H2H_FIELDS.map((f) => row[f]);
    }
    const sortedLetter = (obj) => {
      const out = {};
      for (const k of Object.keys(obj).sort()) out[k] = obj[k];
      return out;
    };
    for (const letter of h2hByLetter.keys()) h2hByLetter.set(letter, sortedLetter(h2hByLetter.get(letter)));

    const groupStripped = (rows) => {
      const grouped = sortedGroup(rows, (r) => r.player);
      for (const k of Object.keys(grouped)) grouped[k] = grouped[k].map(stripPlayer);
      return grouped;
    };

    const shards = {
      'players.json': { batters, bowlers, seasons },
      'phase.json': { batter: groupStripped(phaseBatter), bowler: groupStripped(phaseBowler) },
      'trends.json': { batter: groupStripped(trendsBatter), bowler: groupStripped(trendsBowler) },
      'vs-team.json': { batter: groupStripped(vsTeamBatter), bowler: groupStripped(vsTeamBowler) },
    };

    await mkdir(DATA_DIR, { recursive: true });
    const summary = [];
    const writtenFiles = [];
    for (const file of SHARD_FILES) {
      const json = JSON.stringify(shards[file]);
      await writeFile(join(DATA_DIR, file), json);
      summary.push({ file, bytes: Buffer.byteLength(json) });
      writtenFiles.push(file);
    }
    const h2hWritten = [];
    for (const letter of [...h2hByLetter.keys()].sort()) {
      const rel = `${H2H_DIR}/${letter}.json`;
      const json = JSON.stringify(h2hByLetter.get(letter));
      await mkdir(join(DATA_DIR, H2H_DIR), { recursive: true });
      await writeFile(join(DATA_DIR, rel), json);
      summary.push({ file: rel, bytes: Buffer.byteLength(json) });
      writtenFiles.push(rel);
      h2hWritten.push(letter);
    }
    console.log(`[build-data] head-to-head letter shards: ${h2hWritten.join(' ')}`);

    const manifest = {
      sourceUrl: SOURCE_URL,
      etag,
      lastModified,
      generatedAt: new Date().toISOString(),
      sourceRows,
      files: writtenFiles,
    };
    const manifestJson = JSON.stringify(manifest);
    await writeFile(MANIFEST_PATH, manifestJson);
    summary.push({ file: 'manifest.json', bytes: Buffer.byteLength(manifestJson) });

    return { manifest, summary };
  } finally {
    try { conn.closeSync(); } catch { /* ignore */ }
    try { instance.closeSync(); } catch { /* ignore */ }
  }
}

async function main(argv = process.argv.slice(2)) {
  const force = argv.includes('--force') || argv.includes('-f');

  const { etag, lastModified } = await headSource();
  const existing = await readManifest();

  if (!force && existing && etag && existing.etag === etag && (await shardsPresent(existing))) {
    console.log(`[build-data] source ETag unchanged (${etag}); shards up to date — skipping (use --force to regenerate)`);
    return;
  }

  console.log(`[build-data] downloading ${SOURCE_URL} …`);
  const bytes = await downloadParquet();
  console.log(`[build-data] downloaded ${bytes.toLocaleString('en-US')} bytes to .cache/ipl.parquet`);

  const { manifest, summary } = await buildShards({ etag, lastModified });
  console.log(`[build-data] source rows: ${manifest.sourceRows.toLocaleString('en-US')}`);
  for (const s of summary) {
    console.log(`[build-data] public/data/${s.file}: ${s.bytes.toLocaleString('en-US')} bytes`);
  }
  const total = summary.reduce((a, s) => a + s.bytes, 0);
  console.log(`[build-data] done — ${summary.length} files, ${total.toLocaleString('en-US')} bytes total`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error('[build-data] failed:', err.message);
    process.exit(1);
  });
}

export { main as buildData };

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeHeadToHeadRow, H2H_FIELDS } from '../public/data-client.js';

const DATA_DIR = new URL('../public/data/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

async function readJson(rel) {
  return JSON.parse(await readFile(join(DATA_DIR, rel), 'utf8'));
}

let manifest;
let players;
let phase;
let trends;
let vsTeam;

await Promise.all([readJson('manifest.json'), readJson('players.json'), readJson('phase.json'), readJson('trends.json'), readJson('vs-team.json')])
  .then(([m, p, ph, tr, vt]) => {
    manifest = m;
    players = p;
    phase = ph;
    trends = tr;
    vsTeam = vt;
  });

const batterSet = new Set(players.batters);
const bowlerSet = new Set(players.bowlers);

test('data: manifest fields are populated and source rows match the known snapshot', () => {
  assert.equal(manifest.sourceUrl, 'https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet');
  assert.ok(manifest.etag, 'etag present');
  assert.ok(manifest.lastModified, 'lastModified present');
  assert.ok(!Number.isNaN(Date.parse(manifest.generatedAt)), 'generatedAt parses');
  assert.equal(manifest.sourceRows, 295732);
});

test('data: manifest file list matches shards on disk', async () => {
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0);
  for (const required of ['players.json', 'phase.json', 'trends.json', 'vs-team.json']) {
    assert.ok(manifest.files.includes(required), `manifest lists ${required}`);
  }
  assert.ok(manifest.files.some((f) => f.startsWith('head-to-head/')), 'manifest lists letter shards');
  for (const file of manifest.files) {
    const info = await stat(join(DATA_DIR, file));
    assert.ok(info.isFile(), `${file} exists`);
  }
});

test('data: players lists are non-empty and sorted', () => {
  for (const key of ['batters', 'bowlers', 'seasons']) {
    assert.ok(Array.isArray(players[key]) && players[key].length > 0, `${key} non-empty`);
    assert.deepEqual(players[key], [...players[key]].sort(), `${key} sorted`);
  }
  assert.ok(batterSet.has('V Kohli'));
  assert.ok(bowlerSet.has('JJ Bumrah'));
  assert.equal(players.seasons[0], '2007/08');
});

test('data: every shard player key exists in players.json', () => {
  for (const [shardName, shard] of [['phase', phase], ['trends', trends], ['vs-team', vsTeam]]) {
    for (const key of Object.keys(shard.batter)) assert.ok(batterSet.has(key), `${shardName}.batter ${key}`);
    for (const key of Object.keys(shard.bowler)) assert.ok(bowlerSet.has(key), `${shardName}.bowler ${key}`);
  }
});

test('data: phase rows are ordered PP/Middle/Death subsets (exactly 3 for Kohli and Bumrah)', () => {
  const order = ['Powerplay (0-5)', 'Middle (6-14)', 'Death (15-19)'];
  for (const name of Object.keys(phase.batter)) {
    const rows = phase.batter[name];
    assert.ok(rows.length >= 1 && rows.length <= 3, `${name} phase rows 1..3`);
    assert.deepEqual(rows.map((r) => r.phase), order.filter((p) => rows.some((r) => r.phase === p)), `${name} phase order`);
  }
  for (const name of Object.keys(phase.bowler)) {
    const rows = phase.bowler[name];
    assert.ok(rows.length >= 1 && rows.length <= 3, `${name} phase rows 1..3`);
    assert.deepEqual(rows.map((r) => r.phase), order.filter((p) => rows.some((r) => r.phase === p)), `${name} phase order`);
  }
  assert.equal(phase.batter['V Kohli'].length, 3);
  assert.equal(phase.bowler['JJ Bumrah'].length, 3);
  const death = phase.bowler['JJ Bumrah'].find((r) => r.phase === 'Death (15-19)');
  assert.equal(death.balls, 1423);
  assert.equal(death.economy, 8.19);
});

test('data: trends rows are sorted by season ascending', () => {
  for (const shard of [trends.batter, trends.bowler]) {
    for (const [name, rows] of Object.entries(shard)) {
      const seasons = rows.map((r) => r.season);
      assert.deepEqual(seasons, [...seasons].sort(), `${name} trends sorted`);
    }
  }
  const dhoni2008 = trends.batter['MS Dhoni'].find((r) => r.season === '2007/08');
  assert.equal(dhoni2008.runs, 414);
  assert.equal(dhoni2008.balls, 310);
});

test('data: vs-team rows are ordered by runs/wickets descending', () => {
  for (const rows of Object.values(vsTeam.batter)) {
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].runs >= rows[i].runs, 'batter runs desc');
  }
  for (const rows of Object.values(vsTeam.bowler)) {
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].wickets >= rows[i].wickets, 'bowler wickets desc');
  }
});

test('data: head-to-head letter shards decode Kohli-Bumrah spot values', async () => {
  const vShard = await readJson('head-to-head/V.json');
  const raw = vShard['V Kohli|JJ Bumrah'];
  assert.ok(Array.isArray(raw), 'compact array encoding');
  assert.equal(raw.length, H2H_FIELDS.length);
  const row = decodeHeadToHeadRow('V Kohli', 'JJ Bumrah', raw);
  assert.equal(row.batter, 'V Kohli');
  assert.equal(row.bowler, 'JJ Bumrah');
  assert.equal(row.balls_faced, 110);
  assert.equal(row.runs, 164);
  assert.equal(row.dismissals, 5);
  assert.equal(row.strike_rate, 149.09);
});

test('data: every head-to-head key is in the right letter shard with known players', async () => {
  const entries = await readdir(join(DATA_DIR, 'head-to-head'));
  assert.ok(entries.length > 0);
  let total = 0;
  for (const entry of entries) {
    assert.match(entry, /^[A-Z]\.json$/, 'letter shard filename');
    const letter = entry.charAt(0);
    const shard = await readJson(`head-to-head/${entry}`);
    for (const key of Object.keys(shard)) {
      const [batter, bowler] = key.split('|');
      assert.equal(batter.charAt(0).toUpperCase(), letter, `${key} in ${letter} shard`);
      assert.ok(batterSet.has(batter), `${key} batter known`);
      assert.ok(bowlerSet.has(bowler), `${key} bowler known`);
      total += 1;
    }
  }
  assert.ok(total > 10000, `expected >10k H2H pairs, got ${total}`);
});

test('data: size budgets — players <60KB raw, total <5MB raw (warn above 3MB)', async () => {
  const all = [];
  async function walk(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
      else all.push(rel);
    }
  }
  await walk(DATA_DIR, '');
  let total = 0;
  for (const rel of all) {
    total += (await stat(join(DATA_DIR, rel))).size;
  }
  const playersBytes = (await stat(join(DATA_DIR, 'players.json'))).size;
  assert.ok(playersBytes < 60 * 1024, `players.json ${playersBytes} bytes < 60KB`);
  if (total > 3 * 1024 * 1024) {
    console.warn(`[data.test] total data ${total} bytes exceeds 3MB warn threshold (fail threshold 5MB)`);
  }
  assert.ok(total < 5 * 1024 * 1024, `total data ${total} bytes < 5MB`);
});

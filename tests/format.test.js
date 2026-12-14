import test from 'node:test';
import assert from 'node:assert/strict';
import { prettyHeader, formatValue, toNumber } from '../public/format.js';
import { createDataClient, DataClientError, decodeHeadToHeadRow } from '../public/data-client.js';

test('format: prettyHeader converts snake_case to Title Case', () => {
  assert.equal(prettyHeader('balls_faced'), 'Balls Faced');
  assert.equal(prettyHeader('strike_rate'), 'Strike Rate');
  assert.equal(prettyHeader('opponent_team'), 'Opponent Team');
  assert.equal(prettyHeader('runs'), 'Runs');
});

test('format: formatValue handles null, integers, decimals and strings', () => {
  assert.equal(formatValue(null), '—');
  assert.equal(formatValue(undefined), '—');
  assert.equal(formatValue(''), '—');
  assert.equal(formatValue(3), '3');
  assert.equal(formatValue(0), '0');
  assert.equal(formatValue(5.678), '5.68');
  assert.equal(formatValue(149.09), '149.09');
  assert.equal(formatValue('V Kohli'), 'V Kohli');
});

test('format: toNumber returns number-or-null, never a string', () => {
  assert.equal(toNumber(null), null);
  assert.equal(toNumber(undefined), null);
  assert.equal(toNumber(''), null);
  assert.equal(toNumber('abc'), null);
  assert.equal(toNumber(NaN), null);
  assert.equal(toNumber(5), 5);
  assert.equal(typeof toNumber(5), 'number');
  assert.equal(toNumber(5.678), 5.678);
  assert.equal(toNumber('12.5'), 12.5);
  assert.equal(typeof toNumber('12.5'), 'number');
  assert.equal(toNumber('149.09'), 149.09);
});

test('data-client: decodeHeadToHeadRow maps compact arrays in field order', () => {
  const row = decodeHeadToHeadRow('V Kohli', 'JJ Bumrah', [18, 110, 164, 5, 149.09]);
  assert.deepEqual(row, {
    batter: 'V Kohli',
    bowler: 'JJ Bumrah',
    matches: 18,
    balls_faced: 110,
    runs: 164,
    dismissals: 5,
    strike_rate: 149.09,
  });
  assert.equal(decodeHeadToHeadRow('V Kohli', 'JJ Bumrah', [1, 2]), null);
  assert.equal(decodeHeadToHeadRow('V Kohli', 'JJ Bumrah', null), null);
});

test('data-client: lazy shards are memory-cached (one fetch per shard)', async () => {
  let calls = 0;
  const seen = [];
  const fakeFetch = async (url) => {
    calls += 1;
    seen.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => {
        if (url.includes('players')) return { batters: ['V Kohli'], bowlers: ['JJ Bumrah'], seasons: ['2024'] };
        if (url.includes('V.json')) return { 'V Kohli|JJ Bumrah': [18, 110, 164, 5, 149.09] };
        return {};
      },
    };
  };
  const client = createDataClient(fakeFetch);
  await client.loadPlayers();
  await client.loadPlayers();
  const h2h = await client.getHeadToHead('V Kohli', 'JJ Bumrah');
  await client.getHeadToHead('V Kohli', 'JJ Bumrah');
  assert.equal(calls, 2);
  assert.deepEqual(seen, ['data/players.json', 'data/head-to-head/V.json']);
  assert.equal(h2h.runs, 164);
});

test('data-client: HTTP failures throw typed retryable errors and are not cached', async () => {
  let attempts = 0;
  const fakeFetch = async () => {
    attempts += 1;
    if (attempts === 1) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ batters: [], bowlers: [], seasons: [] }) };
  };
  const client = createDataClient(fakeFetch);
  await assert.rejects(() => client.loadPlayers(), (err) => {
    assert.ok(err instanceof DataClientError);
    assert.equal(err.status, 503);
    assert.equal(err.retryable, true);
    return true;
  });
  // Retry hits the network again (failed promise was evicted) and succeeds.
  const players = await client.loadPlayers();
  assert.deepEqual(players.batters, []);
  assert.equal(attempts, 2);
});

test('data-client: getHeadToHead returns null for unrecorded pairs', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const client = createDataClient(fakeFetch);
  assert.equal(await client.getHeadToHead('V Kohli', 'JJ Bumrah'), null);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ANALYSES,
  LEGAL_BALL,
  HttpError,
  buildQuery,
  escapeSqlString,
  isValidSeason,
  makeCacheKey,
  mapRows,
  resolveFromList,
} = require('../index.js');

test('escapeSqlString doubles single quotes', () => {
  assert.equal(escapeSqlString("O'Brien"), "O''Brien");
  assert.equal(escapeSqlString("a''b"), "a''''b");
  assert.equal(escapeSqlString(5), '5');
});

test('isValidSeason accepts IPL season strings and rejects junk', () => {
  for (const value of ['2007/08', '2009/10', '2023', '2026']) {
    assert.equal(isValidSeason(value), true, value);
  }
  for (const value of ['2007/8', "2023'; --", '2023 OR 1=1', 'abc', '', null]) {
    assert.equal(isValidSeason(value), false, String(value));
  }
});

test('resolveFromList returns canonical whitelisted names', () => {
  const list = ['V Kohli', "O'Brien"];
  assert.equal(resolveFromList('V Kohli', list), 'V Kohli');
  assert.equal(resolveFromList('v kohli', list), 'V Kohli');
  assert.equal(resolveFromList("O'Brien", list), "O'Brien");
  assert.equal(resolveFromList('Nobody', list), null);
});

test('buildQuery rejects unknown analyses', () => {
  assert.throws(
    () => buildQuery('drop_tables', {}),
    (err) => err instanceof HttpError && err.status === 400
  );
  assert.deepEqual(
    [...ANALYSES].sort(),
    [
      'batter_vs_bowler',
      'batter_vs_team',
      'bowler_vs_team',
      'phase_splits',
      'season_trends',
    ]
  );
});

test('Q1 filters both striker and bowler and uses legal-ball denominator', () => {
  const sql = buildQuery('batter_vs_bowler', {
    batter: 'V Kohli',
    bowler: 'J Bumrah',
    season: '2023',
  });
  assert.match(sql, /striker = 'V Kohli'/);
  assert.match(sql, /bowler = 'J Bumrah'/);
  assert.match(sql, /AND season = '2023'/);
  assert.ok(sql.includes(LEGAL_BALL));
  assert.match(sql, /COUNT\(DISTINCT match_id\) AS matches/);
  assert.ok(sql.length <= 3500);
});

test('Q2 uses 0-based over_no phase boundaries', () => {
  const sql = buildQuery('phase_splits', { batter: 'V Kohli' });
  assert.match(sql, /over_no BETWEEN 0 AND 5/);
  assert.match(sql, /over_no BETWEEN 6 AND 14/);
  assert.match(sql, /over_no BETWEEN 15 AND 19/);
  assert.doesNotMatch(sql, /\bover BETWEEN\b/);
  assert.match(sql, /striker = 'V Kohli'/);
});

test('Q2 bowler branch excludes run outs and includes extras in conceded runs', () => {
  const sql = buildQuery('phase_splits', { bowler: 'J Bumrah' });
  assert.match(sql, /LOWER\(wicket_type\) <> 'run out'/);
  assert.match(sql, /COALESCE\(wides, 0\)/);
  assert.match(sql, /COALESCE\(noballs, 0\)/);
  assert.match(sql, /bowler = 'J Bumrah'/);
});

test('Q3 counts distinct matches, not deliveries', () => {
  const sql = buildQuery('season_trends', { batter: 'V Kohli' });
  assert.match(sql, /COUNT\(DISTINCT match_id\) AS matches/);
  assert.match(sql, /GROUP BY season/);
});

test('Q4/Q5 filter the requested player and escape quotes', () => {
  const batterSql = buildQuery('batter_vs_team', { batter: "O'Brien" });
  assert.match(batterSql, /striker = 'O''Brien'/);
  assert.match(batterSql, /bowling_team AS opponent_team/);

  const bowlerSql = buildQuery('bowler_vs_team', { bowler: "O'Brien" });
  assert.match(bowlerSql, /bowler = 'O''Brien'/);
  assert.match(bowlerSql, /batting_team AS opponent_team/);
  assert.match(bowlerSql, /LOWER\(wicket_type\) <> 'run out'/);
});

test('buildQuery rejects malformed seasons', () => {
  assert.throws(
    () => buildQuery('batter_vs_team', { batter: 'V Kohli', season: "2023'" }),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('mapRows converts array rows using the columns list', () => {
  const rows = mapRows(['a', 'b'], [
    [1, 'two'],
    [3, null],
  ]);
  assert.deepEqual(rows, [
    { a: 1, b: 'two' },
    { a: 3, b: null },
  ]);
});

test('makeCacheKey normalizes case and whitespace and includes every param', () => {
  const key = makeCacheKey('batter_vs_bowler', {
    batter: '  V Kohli ',
    bowler: ' J Bumrah',
    season: '2023',
  });
  assert.equal(key, 'batter_vs_bowler|v kohli|j bumrah|2023');
  assert.notEqual(
    key,
    makeCacheKey('batter_vs_bowler', {
      batter: 'V Kohli',
      bowler: 'J Bumrah',
      season: '',
    })
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';

// Import the SQL query templates from app.js (we'll extract them for testing)
const SQL_QUERIES = {
  // Q1: Batter vs Bowler (head-to-head)
  batter_vs_bowler: `
    SELECT
      striker AS batter,
      bowler,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls_faced,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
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

  // Q3: Season Trends
  season_trends: `
    SELECT
      season,
      COUNT(DISTINCT match_id) AS matches,
      SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END) AS balls,
      SUM(runs_off_bat) AS runs,
      SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
      ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN wides IS NULL AND noballs IS NULL THEN 1 ELSE 0 END), 0), 2) AS strike_rate
    FROM read_parquet('ipl.parquet')
    WHERE striker = ? {season_filter}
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

// Escape function (from app.js)
function escapeSqlString(value) {
  return String(value).replace(/'/g, "''");
}

function isValidSeason(value) {
  return typeof value === 'string' && /^\d{4}(\/\d{2,4})?$/.test(value);
}

// Build SQL function (from app.js store)
function buildSQL(analysis, params) {
  const { batter, bowler, season } = params;
  const seasonFilter = season ? `AND season = '${escapeSqlString(season)}'` : '';

  // Select the correct template for phase_splits based on batter/bowler
  let template;
  if (analysis === 'phase_splits') {
    template = batter ? SQL_QUERIES.phase_splits_batter : SQL_QUERIES.phase_splits_bowler;
  } else {
    template = SQL_QUERIES[analysis];
  }
  if (!template) throw new Error(`Unknown analysis: ${analysis}`);

  // Replace placeholders safely
  let sql = template.replace('{season_filter}', seasonFilter);

  // Bind parameters in order (batter, bowler)
  const bindValues = [];
  if (analysis === 'batter_vs_bowler') {
    bindValues.push(batter, bowler);
  } else if (analysis === 'phase_splits') {
    bindValues.push(batter || bowler);
  } else if (analysis === 'season_trends' || analysis === 'batter_vs_team') {
    bindValues.push(batter);
  } else if (analysis === 'bowler_vs_team') {
    bindValues.push(bowler);
  }

  // Simple positional replacement (?, ?) -> values
  let idx = 0;
  sql = sql.replace(/\?/g, () => {
    const val = bindValues[idx++];
    return `'${escapeSqlString(val)}'`;
  });

  return sql;
}

// Cache key function
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [analysis, norm(params.batter), norm(params.bowler), norm(params.season)].join('|');
}

// ============================================================================
// TESTS
// ============================================================================

test('SQL: Q1 Batter vs Bowler uses read_parquet and correct columns', () => {
  const sql = buildSQL('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '2023' });
  assert.match(sql, /read_parquet\('ipl\.parquet'\)/);
  assert.match(sql, /striker = 'V Kohli'/);
  assert.match(sql, /bowler = 'J Bumrah'/);
  assert.match(sql, /AND season = '2023'/);
  assert.match(sql, /COUNT\(DISTINCT match_id\) AS matches/);
  assert.match(sql, /wides IS NULL AND noballs IS NULL/);
  assert.match(sql, /player_dismissed = striker OR other_player_dismissed = striker/);
  assert.match(sql, /strike_rate/);
});

test('SQL: Q2 Phase Splits batter uses 0-based over_no boundaries and batter metrics', () => {
  const sql = buildSQL('phase_splits', { batter: 'V Kohli' });
  assert.match(sql, /over_no BETWEEN 0 AND 5/);
  assert.match(sql, /over_no BETWEEN 6 AND 14/);
  assert.match(sql, /over_no BETWEEN 15 AND 19/);
  assert.doesNotMatch(sql, /\bover BETWEEN\b/);
  assert.match(sql, /Powerplay \(0-5\)/);
  assert.match(sql, /Middle \(6-14\)/);
  assert.match(sql, /Death \(15-19\)/);
  assert.match(sql, /runs_per_over/);
  assert.match(sql, /striker = 'V Kohli'/);
  assert.match(sql, /SUM\(runs_off_bat\) AS runs/); // batter uses runs_off_bat as runs
  assert.match(sql, /strike_rate/);
  assert.doesNotMatch(sql, /runs_conceded/);
  assert.doesNotMatch(sql, /economy/);
});

test('SQL: Q2 Phase Splits bowler excludes run outs and includes extras', () => {
  const sql = buildSQL('phase_splits', { bowler: 'J Bumrah' });
  assert.match(sql, /LOWER\(wicket_type\) <> 'run out'/);
  assert.match(sql, /COALESCE\(wides, 0\)/);
  assert.match(sql, /COALESCE\(noballs, 0\)/);
  assert.match(sql, /bowler = 'J Bumrah'/);
  assert.match(sql, /runs_conceded/);
  assert.match(sql, /economy/);
  assert.match(sql, /average/);
  assert.match(sql, /strike_rate/);
  assert.doesNotMatch(sql, /runs AS runs/);
});

test('SQL: Q3 Season Trends counts distinct matches', () => {
  const sql = buildSQL('season_trends', { batter: 'V Kohli', season: '2023' });
  assert.match(sql, /COUNT\(DISTINCT match_id\) AS matches/);
  assert.match(sql, /GROUP BY season/);
  assert.match(sql, /ORDER BY season/);
  assert.match(sql, /AND season = '2023'/);
});

test('SQL: Q4 Batter vs Team includes average and strike_rate', () => {
  const sql = buildSQL('batter_vs_team', { batter: "O'Brien" });
  assert.match(sql, /striker = 'O''Brien'/);
  assert.match(sql, /bowling_team AS opponent_team/);
  assert.match(sql, /strike_rate/);
  assert.match(sql, /average/);
  assert.match(sql, /ORDER BY runs DESC/);
});

test('SQL: Q5 Bowler vs Team includes economy, average, strike_rate', () => {
  const sql = buildSQL('bowler_vs_team', { bowler: "O'Brien" });
  assert.match(sql, /bowler = 'O''Brien'/);
  assert.match(sql, /batting_team AS opponent_team/);
  assert.match(sql, /economy/);
  assert.match(sql, /average/);
  assert.match(sql, /strike_rate/);
  assert.match(sql, /ORDER BY wickets DESC/);
  assert.match(sql, /runs_off_bat \+ COALESCE\(wides, 0\) \+ COALESCE\(noballs, 0\)/);
});

test('SQL: Season filter is omitted when not provided', () => {
  const sql = buildSQL('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '' });
  assert.doesNotMatch(sql, /AND season =/);
});

test('SQL: Single quotes are escaped in parameters', () => {
  const sql = buildSQL('batter_vs_team', { batter: "O'Brien" });
  assert.match(sql, /striker = 'O''Brien'/);
});

test('isValidSeason accepts IPL season strings and rejects junk', () => {
  for (const value of ['2007/08', '2009/10', '2023', '2026']) {
    assert.equal(isValidSeason(value), true, value);
  }
  for (const value of ['2007/8', "2023'; --", '2023 OR 1=1', 'abc', '', null]) {
    assert.equal(isValidSeason(value), false, String(value));
  }
});

test('makeCacheKey normalizes case and whitespace', () => {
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

test('makeCacheKey includes all parameters', () => {
  const key1 = makeCacheKey('phase_splits', { batter: 'V Kohli', bowler: '', season: '2023' });
  const key2 = makeCacheKey('phase_splits', { batter: 'V Kohli', bowler: '', season: '2024' });
  assert.notEqual(key1, key2);
});

test('All 5 analysis types have SQL templates', () => {
  const expected = ['batter_vs_bowler', 'phase_splits_batter', 'phase_splits_bowler', 'season_trends', 'batter_vs_team', 'bowler_vs_team'];
  for (const analysis of expected) {
    assert.ok(SQL_QUERIES[analysis], `Missing SQL for ${analysis}`);
    assert.match(SQL_QUERIES[analysis], /read_parquet\('ipl\.parquet'\)/);
  }
});

test('Player list queries exist', () => {
  assert.ok(SQL_QUERIES.players_batters);
  assert.ok(SQL_QUERIES.players_bowlers);
  assert.ok(SQL_QUERIES.players_seasons);
  assert.match(SQL_QUERIES.players_batters, /DISTINCT striker AS name/);
  assert.match(SQL_QUERIES.players_bowlers, /DISTINCT bowler AS name/);
  assert.match(SQL_QUERIES.players_seasons, /DISTINCT season AS name/);
});
// scripts/sql.mjs — Build-time SQL for precomputing IPL Matchup Lab shards.
// Moved from public/queries.js (runtime DuckDB-WASM queries are gone).
// Metric semantics are locked (plan §1) and must not change here:
//   legal balls: wides IS NULL AND noballs IS NULL
//   batter dismissals: player_dismissed = striker OR other_player_dismissed = striker
//   bowler wickets: wicket_type NOT NULL AND LOWER(wicket_type) <> 'run out'
//   bowler runs conceded includes wides/no-balls; rates NULLIF-guarded, ROUND(...,2)

export const EXPECTED_COLUMNS = [
  'match_id',
  'season',
  'batting_team',
  'bowling_team',
  'striker',
  'bowler',
  'runs_off_bat',
  'wides',
  'noballs',
  'wicket_type',
  'player_dismissed',
  'other_player_dismissed',
  'over_no',
];

function escapePath(p) {
  return String(p).replace(/\\/g, '/').replace(/'/g, "''");
}

export function parquetRef(parquetPath) {
  return `read_parquet('${escapePath(parquetPath)}')`;
}

// Phase CASE shared by both phase queries (over_no is 0-based).
const PHASE_CASE = `
      CASE
        WHEN over_no BETWEEN 0 AND 5 THEN 'Powerplay (0-5)'
        WHEN over_no BETWEEN 6 AND 14 THEN 'Middle (6-14)'
        WHEN over_no BETWEEN 15 AND 19 THEN 'Death (15-19)'
      END AS phase`;

// All-seasons grains (plan D4): no {season_filter} anywhere except trends,
// which keeps one row per season.
export function buildQueries(parquetPath) {
  const src = parquetRef(parquetPath);
  const legal = 'wides IS NULL AND noballs IS NULL';
  const batDismissal = '(player_dismissed = striker OR other_player_dismissed = striker)';
  const bowlRuns = 'SUM(runs_off_bat + COALESCE(wides, 0) + COALESCE(noballs, 0))';
  const bowlWickets = "SUM(CASE WHEN wicket_type IS NOT NULL AND LOWER(wicket_type) <> 'run out' THEN 1 ELSE 0 END)";

  return {
    describe: `DESCRIBE SELECT * FROM ${src}`,

    source_rows: `SELECT COUNT(*) AS n FROM ${src}`,

    players_batters: `
      SELECT DISTINCT striker AS name FROM ${src}
      WHERE striker IS NOT NULL ORDER BY name`,

    players_bowlers: `
      SELECT DISTINCT bowler AS name FROM ${src}
      WHERE bowler IS NOT NULL ORDER BY name`,

    players_seasons: `
      SELECT DISTINCT season AS name FROM ${src}
      WHERE season IS NOT NULL ORDER BY name`,

    head_to_head: `
      SELECT
        striker AS batter,
        bowler,
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls_faced,
        SUM(runs_off_bat) AS runs,
        SUM(CASE WHEN ${batDismissal} THEN 1 ELSE 0 END) AS dismissals,
        ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS strike_rate
      FROM ${src}
      WHERE striker IS NOT NULL AND bowler IS NOT NULL
      GROUP BY striker, bowler
      ORDER BY striker, bowler`,

    phase_batter: `
      SELECT
        striker AS player, ${PHASE_CASE},
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls,
        SUM(runs_off_bat) AS runs,
        SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
        ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
        ROUND(SUM(runs_off_bat) * 6.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS runs_per_over
      FROM ${src}
      WHERE striker IS NOT NULL AND over_no BETWEEN 0 AND 19
      GROUP BY striker, phase
      ORDER BY striker, MIN(over_no)`,

    phase_bowler: `
      SELECT
        bowler AS player, ${PHASE_CASE},
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls,
        ${bowlRuns} AS runs_conceded,
        ${bowlWickets} AS wickets,
        ROUND(${bowlRuns} * 6.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS economy,
        ROUND(${bowlRuns} / NULLIF(${bowlWickets}, 0), 2) AS average,
        ROUND(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) / NULLIF(${bowlWickets}, 0), 2) AS strike_rate
      FROM ${src}
      WHERE bowler IS NOT NULL AND over_no BETWEEN 0 AND 19
      GROUP BY bowler, phase
      ORDER BY bowler, MIN(over_no)`,

    trends_batter: `
      SELECT
        striker AS player,
        season,
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls,
        SUM(runs_off_bat) AS runs,
        SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
        ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
        ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN ${batDismissal} THEN 1 ELSE 0 END), 0), 2) AS average
      FROM ${src}
      WHERE striker IS NOT NULL
      GROUP BY striker, season
      ORDER BY striker, season`,

    trends_bowler: `
      SELECT
        bowler AS player,
        season,
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls,
        ${bowlRuns} AS runs_conceded,
        ${bowlWickets} AS wickets,
        ROUND(${bowlRuns} * 6.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS economy,
        ROUND(${bowlRuns} / NULLIF(${bowlWickets}, 0), 2) AS average,
        ROUND(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) / NULLIF(${bowlWickets}, 0), 2) AS strike_rate
      FROM ${src}
      WHERE bowler IS NOT NULL
      GROUP BY bowler, season
      ORDER BY bowler, season`,

    batter_vs_team: `
      SELECT
        striker AS player,
        bowling_team AS opponent_team,
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls_faced,
        SUM(runs_off_bat) AS runs,
        SUM(CASE WHEN player_dismissed = striker OR other_player_dismissed = striker THEN 1 ELSE 0 END) AS dismissals,
        ROUND(SUM(runs_off_bat) * 100.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS strike_rate,
        ROUND(SUM(runs_off_bat) / NULLIF(SUM(CASE WHEN ${batDismissal} THEN 1 ELSE 0 END), 0), 2) AS average
      FROM ${src}
      WHERE striker IS NOT NULL
      GROUP BY striker, bowling_team
      ORDER BY striker, runs DESC, opponent_team`,

    bowler_vs_team: `
      SELECT
        bowler AS player,
        batting_team AS opponent_team,
        COUNT(DISTINCT match_id) AS matches,
        SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) AS balls_bowled,
        ${bowlRuns} AS runs_conceded,
        ${bowlWickets} AS wickets,
        ROUND(${bowlRuns} * 6.0 / NULLIF(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END), 0), 2) AS economy,
        ROUND(${bowlRuns} / NULLIF(${bowlWickets}, 0), 2) AS average,
        ROUND(SUM(CASE WHEN ${legal} THEN 1 ELSE 0 END) / NULLIF(${bowlWickets}, 0), 2) AS strike_rate
      FROM ${src}
      WHERE bowler IS NOT NULL
      GROUP BY bowler, batting_team
      ORDER BY bowler, wickets DESC, opponent_team`,
  };
}

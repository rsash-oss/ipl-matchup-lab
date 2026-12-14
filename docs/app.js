// IPL Matchup Lab — vanilla ES-module UI over precomputed JSON shards.
// No framework, no query engine, no runtime remote-data access (plan D1/D6).

import { createDataClient } from './data-client.js';
import { prettyHeader, formatValue, toNumber } from './format.js';

const SOURCE_URL = 'https://api.tigzig.com/cricket/v1/download/ball_by_ball_ipl.parquet';

const ANALYSIS_LABELS = {
  batter_vs_bowler: 'Batter vs Bowler',
  phase_splits: 'Phase Splits',
  season_trends: 'Season Trends',
  batter_vs_team: 'Batter vs Team',
  bowler_vs_team: 'Bowler vs Team',
};

const FIELD_VISIBILITY = {
  batter_vs_bowler: ['field-batter', 'field-bowler'],
  phase_splits: ['field-kind', 'field-single'],
  season_trends: ['field-kind', 'field-single', 'field-season'],
  batter_vs_team: ['field-batter-team'],
  bowler_vs_team: ['field-bowler-team'],
};
const ALL_FIELDS = Object.values(FIELD_VISIBILITY).flat();

const client = createDataClient();

const state = {
  analysis: 'batter_vs_bowler',
  kind: 'batter',
  batter: 'V Kohli',
  bowler: 'JJ Bumrah',
  seasonHighlight: '',
  players: null,
  chart: null,
  current: null, // { analysis, kind, name, batter, bowler, rows }
};

const $ = (id) => document.getElementById(id);
const els = {};
let runToken = 0;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function populateDatalist(datalistEl, names) {
  datalistEl.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
}

function setFieldError(inputEl, errorEl, message) {
  if (message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    inputEl.setAttribute('aria-invalid', 'true');
  } else {
    errorEl.textContent = '';
    errorEl.hidden = true;
    inputEl.removeAttribute('aria-invalid');
  }
}

// Validate typed/picked name against the loaded list; canonicalize case.
function validateName(inputEl, errorEl, list, label) {
  const raw = inputEl.value.trim();
  if (!raw) {
    setFieldError(inputEl, errorEl, `Please select a ${label}.`);
    return null;
  }
  const exact = list.find((n) => n === raw);
  if (exact) {
    inputEl.value = exact;
    setFieldError(inputEl, errorEl, '');
    return exact;
  }
  const folded = list.find((n) => n.toLowerCase() === raw.toLowerCase());
  if (folded) {
    inputEl.value = folded;
    setFieldError(inputEl, errorEl, '');
    return folded;
  }
  setFieldError(inputEl, errorEl, `"${raw}" is not a recognised ${label}. Pick a name from the suggestions.`);
  return null;
}

function showState(which) {
  els.loading.hidden = which !== 'loading';
  els.errorPanel.hidden = which !== 'error';
  els.empty.hidden = which !== 'empty';
  els.body.hidden = which !== 'body';
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function rate2(numerator, denominator) {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 100) / 100;
}

function sumRows(rows, key) {
  return rows.reduce((acc, r) => acc + (toNumber(r[key]) || 0), 0);
}

function kpisFor(current) {
  const { analysis, kind, rows } = current;
  const batting = analysis === 'batter_vs_bowler' || analysis === 'batter_vs_team' || kind === 'batter';
  if (analysis === 'batter_vs_bowler') {
    const r = rows[0];
    return [
      ['Balls faced', formatValue(r.balls_faced)],
      ['Runs', formatValue(r.runs)],
      ['Dismissals', formatValue(r.dismissals)],
      ['Strike rate', formatValue(r.strike_rate)],
    ];
  }
  const balls = sumRows(rows, 'balls') || sumRows(rows, 'balls_faced') || sumRows(rows, 'balls_bowled');
  if (batting) {
    const runs = sumRows(rows, 'runs');
    return [
      ['Balls', formatValue(balls)],
      ['Runs', formatValue(runs)],
      ['Dismissals', formatValue(sumRows(rows, 'dismissals'))],
      ['Strike rate', formatValue(rate2(runs * 100, balls))],
    ];
  }
  const conceded = sumRows(rows, 'runs_conceded');
  return [
    ['Balls', formatValue(balls)],
    ['Runs conceded', formatValue(conceded)],
    ['Wickets', formatValue(sumRows(rows, 'wickets'))],
    ['Economy', formatValue(rate2(conceded * 6, balls))],
  ];
}

function summaryFor(current) {
  const { analysis, kind, name, batter, bowler, rows } = current;
  if (analysis === 'batter_vs_bowler') {
    const r = rows[0];
    return `${batter} vs ${bowler}: ${formatValue(r.balls_faced)} balls faced, ${formatValue(r.runs)} runs, ${formatValue(r.dismissals)} dismissals, strike rate ${formatValue(r.strike_rate)}.`;
  }
  const label = ANALYSIS_LABELS[analysis];
  const who = analysis === 'batter_vs_team' || analysis === 'bowler_vs_team' ? name : `${name} (${kind})`;
  return `${who} — ${label}: ${rows.length} row(s) shown below.`;
}

function titleFor(current) {
  const { analysis, kind, name, batter, bowler } = current;
  if (analysis === 'batter_vs_bowler') return `${batter} vs ${bowler}`;
  if (analysis === 'phase_splits') return `${name} — Phase Splits (${kind === 'batter' ? 'batter' : 'bowler'})`;
  if (analysis === 'season_trends') return `${name} — Season Trends (${kind === 'batter' ? 'batter' : 'bowler'})`;
  if (analysis === 'batter_vs_team') return `${name} vs Teams (batter)`;
  return `${name} vs Teams (bowler)`;
}

function renderKpis(current) {
  els.kpis.innerHTML = kpisFor(current)
    .map(([label, value]) => `<div class="kpi"><div class="kpi-value">${escapeHtml(value)}</div><div class="kpi-label">${escapeHtml(label)}</div></div>`)
    .join('');
}

function renderTable(current) {
  const rows = current.rows;
  const columns = Object.keys(rows[0]);
  els.tableHead.innerHTML = columns
    .map((c) => `<th class="${typeof rows[0][c] === 'number' ? 'num' : ''}">${escapeHtml(prettyHeader(c))}</th>`)
    .join('');
  els.tableRows.innerHTML = rows
    .map((row) => {
      const highlighted = current.analysis === 'season_trends' && state.seasonHighlight && row.season === state.seasonHighlight;
      const cells = columns
        .map((c) => `<td class="${typeof row[c] === 'number' ? 'num' : ''}">${escapeHtml(formatValue(row[c]))}</td>`)
        .join('');
      return `<tr${highlighted ? ' class="highlight"' : ''}>${cells}</tr>`;
    })
    .join('');
}

function baseOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: { legend: { display: true, labels: { color: '#e6edf3' } } },
    scales: {
      x: { ticks: { color: '#e6edf3' }, grid: { color: 'rgba(255,255,255,0.08)' } },
      y: { beginAtZero: true, ticks: { color: '#e6edf3' }, grid: { color: 'rgba(255,255,255,0.08)' } },
    },
  };
}

function dualAxisOptions() {
  const opts = baseOptions();
  opts.scales.y1 = {
    beginAtZero: true,
    position: 'right',
    ticks: { color: '#f0b429' },
    grid: { drawOnChartArea: false },
  };
  return opts;
}

function buildChartConfig(current) {
  const { analysis, kind, rows, batter, bowler } = current;
  const batting = analysis === 'batter_vs_bowler' || analysis === 'batter_vs_team' || kind === 'batter';
  const first = rows[0] || {};

  const dual = (labels, primaryKey, rateKey, primaryLabel, rateLabel, primaryColor = '#4f9dde') => {
    let colors = primaryColor;
    if (analysis === 'season_trends' && state.seasonHighlight) {
      colors = rows.map((r) => (r.season === state.seasonHighlight ? '#f0b429' : primaryColor));
    }
    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: primaryLabel, data: rows.map((r) => toNumber(r[primaryKey])), backgroundColor: colors, yAxisID: 'y' },
          { label: rateLabel, type: 'line', data: rows.map((r) => toNumber(r[rateKey])), borderColor: '#f0b429', backgroundColor: '#f0b429', yAxisID: 'y1' },
        ],
      },
      options: dualAxisOptions(),
    };
  };

  if (analysis === 'batter_vs_bowler') {
    return {
      type: 'bar',
      data: {
        labels: ['Runs', 'Balls faced', 'Dismissals'],
        datasets: [
          {
            label: `${first.batter || batter} vs ${first.bowler || bowler}`,
            data: [toNumber(first.runs), toNumber(first.balls_faced), toNumber(first.dismissals)],
            backgroundColor: ['#4f9dde', '#7a6ff0', '#e0656f'],
          },
        ],
      },
      options: { ...baseOptions(), plugins: { legend: { display: false } } },
    };
  }
  if (analysis === 'phase_splits') {
    return dual(rows.map((r) => r.phase), batting ? 'runs' : 'runs_conceded', batting ? 'strike_rate' : 'economy', batting ? 'Runs scored' : 'Runs conceded', batting ? 'Strike rate' : 'Economy');
  }
  if (analysis === 'season_trends') {
    return dual(rows.map((r) => String(r.season)), batting ? 'runs' : 'runs_conceded', batting ? 'strike_rate' : 'economy', batting ? 'Runs scored' : 'Runs conceded', batting ? 'Strike rate' : 'Economy');
  }
  if (analysis === 'batter_vs_team') {
    return dual(rows.map((r) => r.opponent_team), 'runs', 'strike_rate', 'Runs', 'Strike rate');
  }
  return dual(rows.map((r) => r.opponent_team), 'wickets', 'economy', 'Wickets', 'Economy', '#e0656f');
}

function destroyChart() {
  if (state.chart) {
    state.chart.destroy();
    state.chart = null;
  }
}

function renderChart(current) {
  destroyChart();
  if (typeof Chart === 'undefined') {
    els.chartNotice.hidden = false;
    return;
  }
  els.chartNotice.hidden = true;
  const canvas = els.chart;
  if (!canvas) return;
  try {
    state.chart = new Chart(canvas.getContext('2d'), buildChartConfig(current));
  } catch {
    els.chartNotice.hidden = false;
  }
}

function renderResults(current) {
  state.current = current;
  els.resultTitle.textContent = titleFor(current);
  if (!current.rows.length) {
    els.resultSummary.textContent = '';
    destroyChart();
    els.empty.textContent = current.emptyMessage;
    showState('empty');
    return;
  }
  els.resultSummary.textContent = summaryFor(current);
  renderKpis(current);
  renderTable(current);
  showState('body');
  renderChart(current);
}

// ---------------------------------------------------------------------------
// Running an analysis
// ---------------------------------------------------------------------------

async function run() {
  if (!state.players) return;
  const token = ++runToken;
  const analysis = state.analysis;
  const players = state.players;
  let current;

  try {
    if (analysis === 'batter_vs_bowler') {
      const batter = validateName(els.batterInput, els.batterError, players.batters, 'batter');
      const bowler = validateName(els.bowlerInput, els.bowlerError, players.bowlers, 'bowler');
      if (!batter || !bowler) return;
      state.batter = batter;
      state.bowler = bowler;
      showState('loading');
      const row = await client.getHeadToHead(batter, bowler);
      if (token !== runToken) return;
      current = {
        analysis, kind: 'batter', batter, bowler, name: batter,
        rows: row ? [row] : [],
        emptyMessage: `No recorded meetings between ${batter} and ${bowler} in this data. Try a different batter or bowler.`,
      };
    } else if (analysis === 'phase_splits' || analysis === 'season_trends') {
      const kind = state.kind;
      const list = kind === 'batter' ? players.batters : players.bowlers;
      const name = validateName(els.singleInput, els.singleError, list, kind);
      if (!name) return;
      state[kind] = name;
      showState('loading');
      const rows = analysis === 'phase_splits' ? await client.getPhase(kind, name) : await client.getTrends(kind, name);
      if (token !== runToken) return;
      current = {
        analysis, kind, name, batter: state.batter, bowler: state.bowler, rows,
        emptyMessage: `No ${ANALYSIS_LABELS[analysis].toLowerCase()} data for ${name}. Try another player.`,
      };
    } else if (analysis === 'batter_vs_team') {
      const name = validateName(els.batterTeamInput, els.batterTeamError, players.batters, 'batter');
      if (!name) return;
      state.batter = name;
      showState('loading');
      const rows = await client.getVsTeam('batter', name);
      if (token !== runToken) return;
      current = {
        analysis, kind: 'batter', name, batter: name, bowler: state.bowler, rows,
        emptyMessage: `No vs-team data for ${name}. Try another batter.`,
      };
    } else {
      const name = validateName(els.bowlerTeamInput, els.bowlerTeamError, players.bowlers, 'bowler');
      if (!name) return;
      state.bowler = name;
      showState('loading');
      const rows = await client.getVsTeam('bowler', name);
      if (token !== runToken) return;
      current = {
        analysis, kind: 'bowler', name, batter: state.batter, bowler: name, rows,
        emptyMessage: `No vs-team data for ${name}. Try another bowler.`,
      };
    }
  } catch (err) {
    if (token !== runToken) return;
    destroyChart();
    els.errorText.textContent = `Could not load data for this analysis (${err.message}). Check your connection and retry — the controls above remain usable.`;
    showState('error');
    return;
  }

  renderResults(current);
}

// ---------------------------------------------------------------------------
// Tab / control wiring
// ---------------------------------------------------------------------------

function syncInputsForTab() {
  els.batterInput.value = state.batter;
  els.bowlerInput.value = state.bowler;
  els.batterTeamInput.value = state.batter;
  els.bowlerTeamInput.value = state.bowler;
  syncSingleInput();
}

function syncSingleInput() {
  const kind = state.kind;
  els.singleLabel.textContent = kind === 'batter' ? 'Batter' : 'Bowler';
  els.singleInput.value = state[kind];
  const list = kind === 'batter' ? state.players?.batters : state.players?.bowlers;
  if (list) populateDatalist(els.singleList, list);
  document.querySelectorAll('input[name="player-kind"]').forEach((radio) => {
    radio.checked = radio.value === kind;
  });
}

function switchTab(analysis) {
  state.analysis = analysis;
  document.querySelectorAll('#tabs [role="tab"]').forEach((tab) => {
    const selected = tab.dataset.analysis === analysis;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected) els.tabPanel.setAttribute('aria-labelledby', tab.id);
  });
  const visible = FIELD_VISIBILITY[analysis] || [];
  for (const id of ALL_FIELDS) $(id).hidden = !visible.includes(id);
  for (const errId of ['error-batter', 'error-bowler', 'error-single', 'error-batter-team', 'error-bowler-team']) {
    $(errId).hidden = true;
  }
  syncInputsForTab();
}

function wireEvents() {
  const tabs = [...document.querySelectorAll('#tabs [role="tab"]')];
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      switchTab(tab.dataset.analysis);
      void run();
    });
  });
  els.tabs.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const idx = tabs.findIndex((t) => t.dataset.analysis === state.analysis);
    const next = event.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    tabs[next].focus();
    switchTab(tabs[next].dataset.analysis);
    void run();
  });

  document.querySelectorAll('input[name="player-kind"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.kind = radio.value;
      syncSingleInput();
      void run();
    });
  });

  for (const input of [els.batterInput, els.bowlerInput, els.singleInput, els.batterTeamInput, els.bowlerTeamInput]) {
    input.addEventListener('change', () => void run());
  }

  els.seasonHighlight.addEventListener('change', () => {
    state.seasonHighlight = els.seasonHighlight.value;
    if (state.current && state.current.analysis === 'season_trends' && state.current.rows.length) {
      renderTable(state.current);
      renderChart(state.current);
    }
  });

  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run();
  });

  els.resultsRetry.addEventListener('click', () => void run());
  els.bootRetry.addEventListener('click', () => void boot());
}

// ---------------------------------------------------------------------------
// Boot: players first (skeleton until then), manifest for the badge.
// ---------------------------------------------------------------------------

function renderBadge(manifest, players) {
  if (!manifest) {
    els.badge.innerHTML = `Data: <a href="${escapeHtml(SOURCE_URL)}" target="_blank" rel="noopener">TigZig/Cricsheet, ODC-BY-1.0</a>`;
    return;
  }
  const seasons = players?.seasons || [];
  const range = seasons.length ? `${seasons[0]}–${seasons[seasons.length - 1]}` : '—';
  const when = manifest.generatedAt ? new Date(manifest.generatedAt) : null;
  const dateText = when && !Number.isNaN(when.getTime())
    ? when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : String(manifest.generatedAt || '').slice(0, 10);
  const rows = typeof manifest.sourceRows === 'number' ? manifest.sourceRows.toLocaleString('en-US') : '—';
  const href = manifest.sourceUrl || SOURCE_URL;
  els.badge.innerHTML =
    `${escapeHtml(rows)} deliveries · seasons ${escapeHtml(range)} · updated ${escapeHtml(dateText)} · ` +
    `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">TigZig/Cricsheet, ODC-BY-1.0</a>`;
}

async function boot() {
  els.bootError.hidden = true;
  let players;
  try {
    players = await client.loadPlayers();
  } catch (err) {
    els.bootErrorText.textContent = `Could not load the player list (${err.message}). Check your connection and retry.`;
    els.bootError.hidden = false;
    els.skeleton.hidden = false;
    return;
  }
  state.players = {
    batters: players.batters || [],
    bowlers: players.bowlers || [],
    seasons: players.seasons || [],
  };

  let manifest = null;
  try {
    manifest = await client.loadManifest();
  } catch {
    manifest = null;
  }

  populateDatalist(els.batterList, state.players.batters);
  populateDatalist(els.bowlerList, state.players.bowlers);
  populateDatalist(els.batterTeamList, state.players.batters);
  populateDatalist(els.bowlerTeamList, state.players.bowlers);
  els.seasonHighlight.innerHTML =
    '<option value="">None</option>' +
    state.players.seasons.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

  els.skeleton.hidden = true;
  els.form.hidden = false;
  renderBadge(manifest, state.players);
  switchTab(state.analysis);
  void run();
}

function main() {
  els.badge = $('data-badge');
  els.skeleton = $('controls-skeleton');
  els.bootError = $('boot-error');
  els.bootErrorText = $('boot-error-text');
  els.bootRetry = $('boot-retry');
  els.form = $('controls');
  els.tabs = $('tabs');
  els.tabPanel = $('tab-panel');
  els.batterInput = $('batter-input');
  els.batterList = $('batter-list');
  els.batterError = $('error-batter');
  els.bowlerInput = $('bowler-input');
  els.bowlerList = $('bowler-list');
  els.bowlerError = $('error-bowler');
  els.singleLabel = $('single-label');
  els.singleInput = $('single-input');
  els.singleList = $('single-list');
  els.singleError = $('error-single');
  els.batterTeamInput = $('batter-team-input');
  els.batterTeamList = $('batter-team-list');
  els.batterTeamError = $('error-batter-team');
  els.bowlerTeamInput = $('bowler-team-input');
  els.bowlerTeamList = $('bowler-team-list');
  els.bowlerTeamError = $('error-bowler-team');
  els.seasonHighlight = $('season-highlight');
  els.resultTitle = $('result-title');
  els.resultSummary = $('result-summary');
  els.loading = $('results-loading');
  els.errorPanel = $('results-error');
  els.errorText = $('results-error-text');
  els.resultsRetry = $('results-retry');
  els.empty = $('results-empty');
  els.body = $('results-body');
  els.kpis = $('kpis');
  els.chart = $('chart');
  els.chartNotice = $('chart-notice');
  els.tableHead = $('result-head');
  els.tableRows = $('result-rows');

  wireEvents();
  void boot();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

main();

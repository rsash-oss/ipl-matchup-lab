'use strict';

const ANALYSIS_LABELS = {
  batter_vs_bowler: 'Batter vs Bowler',
  phase_splits: 'Phase Splits',
  season_trends: 'Season Trends',
  batter_vs_team: 'Batter vs Team',
  bowler_vs_team: 'Bowler vs Team',
};

const NUMERIC_COLUMNS = new Set([
  'matches',
  'balls',
  'balls_faced',
  'balls_bowled',
  'runs',
  'runs_conceded',
  'dismissals',
  'wickets',
  'strike_rate',
  'economy',
  'average',
]);

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toChartData(result) {
  const rows = result.rows || [];
  const analysis = result.analysis;
  const first = rows[0] || {};
  const hasRuns = Object.prototype.hasOwnProperty.call(first, 'runs');
  const batting = hasRuns;

  if (analysis === 'batter_vs_bowler') {
    return {
      type: 'bar',
      data: {
        labels: ['Runs', 'Balls faced', 'Dismissals'],
        datasets: [
          {
            label: `${first.batter || 'Batter'} vs ${first.bowler || 'bowler'}`,
            data: [num(first.runs), num(first.balls_faced), num(first.dismissals)],
            backgroundColor: ['#4f9dde', '#7a6ff0', '#e0656f'],
          },
        ],
      },
      options: baseOptions({ legend: false }),
    };
  }

  if (analysis === 'phase_splits') {
    const labels = rows.map((r) => r.phase);
    const primary = batting ? 'runs' : 'runs_conceded';
    const rate = batting ? 'strike_rate' : 'economy';
    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: batting ? 'Runs scored' : 'Runs conceded',
            data: rows.map((r) => num(r[primary])),
            backgroundColor: '#4f9dde',
            yAxisID: 'y',
          },
          {
            label: batting ? 'Strike rate' : 'Economy',
            type: 'line',
            data: rows.map((r) => num(r[rate])),
            borderColor: '#f0b429',
            backgroundColor: '#f0b429',
            yAxisID: 'y1',
          },
        ],
      },
      options: dualAxisOptions(),
    };
  }

  if (analysis === 'season_trends') {
    const labels = rows.map((r) => String(r.season));
    const primary = batting ? 'runs' : 'runs_conceded';
    const rate = batting ? 'strike_rate' : 'economy';
    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: batting ? 'Runs scored' : 'Runs conceded',
            data: rows.map((r) => num(r[primary])),
            backgroundColor: '#4f9dde',
            yAxisID: 'y',
          },
          {
            label: batting ? 'Strike rate' : 'Economy',
            type: 'line',
            data: rows.map((r) => num(r[rate])),
            borderColor: '#f0b429',
            backgroundColor: '#f0b429',
            yAxisID: 'y1',
          },
        ],
      },
      options: dualAxisOptions(),
    };
  }

  if (analysis === 'batter_vs_team') {
    return {
      type: 'bar',
      data: {
        labels: rows.map((r) => r.opponent_team),
        datasets: [
          {
            label: 'Runs',
            data: rows.map((r) => num(r.runs)),
            backgroundColor: '#4f9dde',
            yAxisID: 'y',
          },
          {
            label: 'Strike rate',
            type: 'line',
            data: rows.map((r) => num(r.strike_rate)),
            borderColor: '#f0b429',
            backgroundColor: '#f0b429',
            yAxisID: 'y1',
          },
        ],
      },
      options: dualAxisOptions(),
    };
  }

  return {
    type: 'bar',
    data: {
      labels: rows.map((r) => r.opponent_team),
      datasets: [
        {
          label: 'Wickets',
          data: rows.map((r) => num(r.wickets)),
          backgroundColor: '#e0656f',
          yAxisID: 'y',
        },
        {
          label: 'Economy',
          type: 'line',
          data: rows.map((r) => num(r.economy)),
          borderColor: '#f0b429',
          backgroundColor: '#f0b429',
          yAxisID: 'y1',
        },
      ],
    },
    options: dualAxisOptions(),
  };
}

function baseOptions(extra) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: {
      legend: { display: true, labels: { color: '#c9d1d9' } },
      ...((extra && extra.plugins) || {}),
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

document.addEventListener('alpine:init', () => {
  Alpine.data('matchupLab', () => ({
    players: { batters: [], bowlers: [], seasons: [] },
    batter: '',
    bowler: '',
    season: '',
    analysis: 'batter_vs_bowler',
    analyses: Object.entries(ANALYSIS_LABELS).map(([value, label]) => ({
      value,
      label,
    })),
    loadingPlayers: true,
    loading: false,
    error: '',
    result: null,
    chart: null,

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

    async init() {
      await this.loadPlayers();
    },

    async loadPlayers() {
      this.loadingPlayers = true;
      this.error = '';
      try {
        const data = await this.fetchJson('/api/players');
        this.players = {
          batters: data.batters || [],
          bowlers: data.bowlers || [],
          seasons: data.seasons || [],
        };
      } catch (err) {
        this.error = err.message;
      } finally {
        this.loadingPlayers = false;
      }
    },

    async fetchJson(url, options) {
      let response;
      try {
        response = await fetch(url, options);
      } catch (err) {
        throw new Error(`Network error: ${err.message}`);
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const detail =
          payload && payload.error
            ? `${payload.error.message}${
                payload.error.details ? ` (${payload.error.details})` : ''
              }`
            : `HTTP ${response.status}`;
        throw new Error(detail);
      }
      return payload;
    },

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
      if (
        (a === 'phase_splits' || a === 'season_trends') &&
        !this.batter &&
        !this.bowler
      ) {
        return 'Select a batter or a bowler for this analysis.';
      }
      return '';
    },

    async run() {
      const problem = this.validateSelection();
      if (problem) {
        this.error = problem;
        return;
      }

      this.loading = true;
      this.error = '';
      this.destroyChart();

      const qs = new URLSearchParams({ analysis: this.analysis });
      if (this.batter) qs.set('batter', this.batter);
      if (this.bowler) qs.set('bowler', this.bowler);
      if (this.season) qs.set('season', this.season);

      try {
        const data = await this.fetchJson(`/api/query?${qs.toString()}`);
        this.result = data;
        await this.$nextTick();
        if (this.hasData) this.renderChart();
      } catch (err) {
        this.result = null;
        this.error = err.message;
      } finally {
        this.loading = false;
      }
    },

    prettyHeader(col) {
      return col
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
    },

    formatValue(value) {
      if (value === null || value === undefined || value === '') return '—';
      const n = Number(value);
      if (
        typeof value === 'number' ||
        (typeof value === 'string' && value.trim() !== '' && Number.isFinite(n))
      ) {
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

    renderChart() {
      const canvas = this.$refs.chartCanvas;
      if (!canvas || typeof Chart === 'undefined') return;
      this.destroyChart();
      try {
        this.chart = new Chart(canvas.getContext('2d'), toChartData(this.result));
      } catch (err) {
        this.error = `Chart error: ${err.message}`;
      }
    },
  }));
});

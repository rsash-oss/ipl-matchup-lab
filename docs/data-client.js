// public/data-client.js — Runtime data layer over precomputed JSON shards.
// Browser never fetches the remote dataset and never runs a query engine;
// shards are lazy-loaded on first need and memory-cached. Fetch impl is
// injectable for tests.

export const H2H_FIELDS = ['matches', 'balls_faced', 'runs', 'dismissals', 'strike_rate'];

export function decodeHeadToHeadRow(batter, bowler, value) {
  if (!Array.isArray(value) || value.length !== H2H_FIELDS.length) return null;
  const row = { batter, bowler };
  H2H_FIELDS.forEach((field, i) => {
    row[field] = value[i];
  });
  return row;
}

export class DataClientError extends Error {
  constructor(message, { url = null, status = null, cause = null } = {}) {
    super(message);
    this.name = 'DataClientError';
    this.url = url;
    this.status = status;
    this.cause = cause;
    this.retryable = status === null || status >= 500;
  }
}

export function createDataClient(fetchImpl = (...args) => fetch(...args), baseUrl = 'data/') {
  const cache = new Map();

  async function fetchJson(relPath) {
    const url = `${baseUrl}${relPath}`;
    let response;
    try {
      response = await fetchImpl(url);
    } catch (err) {
      throw new DataClientError(`Failed to fetch ${url}: ${err.message}`, { url, cause: err });
    }
    if (!response.ok) {
      throw new DataClientError(`Failed to fetch ${url} (HTTP ${response.status})`, {
        url,
        status: response.status,
      });
    }
    try {
      return await response.json();
    } catch (err) {
      throw new DataClientError(`Invalid JSON from ${url}: ${err.message}`, { url, cause: err });
    }
  }

  function loadShard(relPath) {
    if (!cache.has(relPath)) {
      const promise = fetchJson(relPath).catch((err) => {
        cache.delete(relPath);
        throw err;
      });
      cache.set(relPath, promise);
    }
    return cache.get(relPath);
  }

  return {
    loadManifest: () => loadShard('manifest.json'),
    loadPlayers: () => loadShard('players.json'),
    loadPhase: () => loadShard('phase.json'),
    loadTrends: () => loadShard('trends.json'),
    loadVsTeam: () => loadShard('vs-team.json'),

    async getHeadToHead(batter, bowler) {
      const letter = String(batter).charAt(0).toUpperCase();
      const shard = await loadShard(`head-to-head/${letter}.json`);
      const value = shard[`${batter}|${bowler}`];
      if (value === undefined) return null;
      const row = decodeHeadToHeadRow(batter, bowler, value);
      if (!row) {
        throw new DataClientError(`Malformed head-to-head entry for ${batter} vs ${bowler}`, {
          url: `${baseUrl}head-to-head/${letter}.json`,
        });
      }
      return row;
    },

    async getPhase(kind, name) {
      const shard = await loadShard('phase.json');
      return shard[kind]?.[name] ?? [];
    },

    async getTrends(kind, name) {
      const shard = await loadShard('trends.json');
      return shard[kind]?.[name] ?? [];
    },

    async getVsTeam(kind, name) {
      const shard = await loadShard('vs-team.json');
      return shard[kind]?.[name] ?? [];
    },

    clearCache() {
      cache.clear();
    },
  };
}

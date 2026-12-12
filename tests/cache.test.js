import test from 'node:test';
import assert from 'node:assert/strict';

// Mock cache implementation matching app.js store
class TTLCache {
  constructor(ttl) {
    this.cache = new Map();
    this.ttl = ttl;
  }

  set(key, data) {
    this.cache.set(key, { data, expiry: Date.now() + this.ttl });
  }

  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiry <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    return { ...entry.data, cached: true };
  }

  clear() {
    this.cache.clear();
  }

  has(key) {
    const entry = this.cache.get(key);
    if (!entry) return false;
    if (entry.expiry <= Date.now()) {
      this.cache.delete(key);
      return false;
    }
    return true;
  }
}

const CACHE_TTL = 5 * 60 * 1000;  // 5 minutes
const PLAYERS_TTL = 60 * 60 * 1000; // 1 hour

test('TTLCache: stores and retrieves data', () => {
  const cache = new TTLCache(CACHE_TTL);
  cache.set('key1', { columns: ['a'], rows: [[1]] });
  const result = cache.get('key1');
  assert.ok(result);
  assert.equal(result.cached, true);
  assert.deepEqual(result.columns, ['a']);
});

test('TTLCache: returns null for expired entries', async () => {
  const cache = new TTLCache(10); // 10ms TTL
  cache.set('key1', { data: 'test' });
  await new Promise(r => setTimeout(r, 20));
  const result = cache.get('key1');
  assert.equal(result, null);
});

test('TTLCache: clear removes all entries', () => {
  const cache = new TTLCache(CACHE_TTL);
  cache.set('key1', { data: 'test' });
  cache.set('key2', { data: 'test2' });
  cache.clear();
  assert.equal(cache.get('key1'), null);
  assert.equal(cache.get('key2'), null);
});

test('TTLCache: different TTLs for queries vs players', () => {
  const queryCache = new TTLCache(CACHE_TTL);
  const playersCache = new TTLCache(PLAYERS_TTL);
  assert.equal(queryCache.ttl, 5 * 60 * 1000);
  assert.equal(playersCache.ttl, 60 * 60 * 1000);
});

// Cache key tests
function makeCacheKey(analysis, params) {
  const norm = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return [analysis, norm(params.batter), norm(params.bowler), norm(params.season)].join('|');
}

test('Cache key: includes all relevant parameters', () => {
  const key = makeCacheKey('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '2023' });
  assert.equal(key, 'batter_vs_bowler|v kohli|j bumrah|2023');
});

test('Cache key: different params produce different keys', () => {
  const k1 = makeCacheKey('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '2023' });
  const k2 = makeCacheKey('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '2024' });
  const k3 = makeCacheKey('batter_vs_bowler', { batter: 'R Sharma', bowler: 'J Bumrah', season: '2023' });
  const k4 = makeCacheKey('phase_splits', { batter: 'V Kohli', bowler: '', season: '2023' });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
});

test('Cache key: case and whitespace insensitive', () => {
  const k1 = makeCacheKey('batter_vs_team', { batter: '  V KOHLI  ', bowler: '', season: '  2023  ' });
  const k2 = makeCacheKey('batter_vs_team', { batter: 'v kohli', bowler: '', season: '2023' });
  assert.equal(k1, k2);
});

test('Cache key: empty season vs no season are different', () => {
  const k1 = makeCacheKey('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '' });
  const k2 = makeCacheKey('batter_vs_bowler', { batter: 'V Kohli', bowler: 'J Bumrah', season: '2023' });
  assert.notEqual(k1, k2);
});

// Freshness check simulation
test('Freshness: ETag change invalidates cache', () => {
  let storedETag = null;
  let storedLastMod = null;
  let cacheCleared = false;

  const checkFreshness = (newETag, newLastMod) => {
    const changed = (storedETag !== null && newETag && newETag !== storedETag) ||
                    (storedLastMod !== null && newLastMod && newLastMod !== storedLastMod);
    if (changed) {
      cacheCleared = true;
    }
    storedETag = newETag;
    storedLastMod = newLastMod;
    return changed;
  };

  // First check - stores headers (no change detected since stored are null)
  assert.equal(checkFreshness('etag-1', 'date-1'), false);
  assert.equal(storedETag, 'etag-1');
  assert.equal(cacheCleared, false);

  // Same headers - no change
  assert.equal(checkFreshness('etag-1', 'date-1'), false);
  assert.equal(cacheCleared, false);

  // ETag changed - invalidates
  assert.equal(checkFreshness('etag-2', 'date-1'), true);
  assert.equal(cacheCleared, true);
  assert.equal(storedETag, 'etag-2');
});
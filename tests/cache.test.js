'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const { createCache, toTtlMs } = require('../index.js');

test('toTtlMs converts seconds to milliseconds', () => {
  assert.equal(toTtlMs(300), 300000);
  assert.equal(toTtlMs('0.3'), 300);
  assert.equal(toTtlMs(undefined, 5), 5000);
  assert.equal(toTtlMs('nonsense', 5), 5000);
  assert.ok(toTtlMs(0) >= 1);
});

test('cache serves values before TTL and expires after TTL', async () => {
  const cache = createCache(120);
  cache.set('k', { answer: 42 });
  assert.deepEqual(cache.get('k'), { answer: 42 });

  await delay(220);
  assert.equal(cache.get('k'), undefined);
});

test('cache honours per-entry TTL in milliseconds', async () => {
  const cache = createCache(10_000);
  cache.set('short', 'v', { ttl: 80 });
  assert.equal(cache.get('short'), 'v');
  await delay(180);
  assert.equal(cache.get('short'), undefined);
});

test('cache evicts least-recently-used entries when max is reached', () => {
  const cache = createCache(60_000);
  for (let i = 0; i < 600; i += 1) cache.set(`key-${i}`, i);
  assert.ok(cache.size <= 500);
  assert.equal(cache.get('key-0'), undefined);
  assert.equal(cache.get('key-599'), 599);
});

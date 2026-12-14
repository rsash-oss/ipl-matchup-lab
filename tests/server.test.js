import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server.js';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

function request(server, path, options) {
  const { port } = server.address();
  return fetch(`http://127.0.0.1:${port}${path}`, options);
}

test('static server: serves index.html', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const index = await request(server, '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  const body = await index.text();
  assert.match(body, /^<!doctype html>/);
  assert.match(body, /<title>IPL Matchup Lab<\/title>/);
  assert.match(body, /IPL Matchup Lab/);
  assert.match(body, /id="app"/);
});

test('static server: POST / returns 405', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const res = await request(server, '/', { method: 'POST' });
  assert.equal(res.status, 405);
  assert.match(res.headers.get('allow'), /GET, HEAD/);
});

test('static server: path traversal guard blocks ..', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const traversal = await request(server, '/%2e%2e%2fserver.js');
  assert.equal(traversal.status, 403);
  assert.match(await traversal.text(), /Forbidden/);
});

test('static server: null byte in path blocked', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const nullByte = await request(server, '/index.html%00.js');
  assert.equal(nullByte.status, 403);
});

test('static server: returns 404 for missing files', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const missing = await request(server, '/nonexistent.html');
  assert.equal(missing.status, 404);
});

test('static server: serves app.js with correct MIME type', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const js = await request(server, '/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);
});

test('static server: serves sw.js with correct MIME type', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const sw = await request(server, '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /text\/javascript/);
});

test('static server: serves data shards as JSON', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const players = await request(server, '/data/players.json');
  assert.equal(players.status, 200);
  assert.match(players.headers.get('content-type'), /application\/json/);
  const parsed = JSON.parse(await players.text());
  assert.ok(Array.isArray(parsed.batters) && parsed.batters.length > 0);
  assert.ok(Array.isArray(parsed.bowlers) && parsed.bowlers.length > 0);

  const manifest = await request(server, '/data/manifest.json');
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type'), /application\/json/);
});

test('static server: CSP no longer allows remote dataset or workers', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const res = await request(server, '/');
  const csp = res.headers.get('content-security-policy') || '';
  assert.doesNotMatch(csp, /api\.tigzig\.com/);
  assert.doesNotMatch(csp, /worker-src/);
  await res.text();
});

// Smoke: index.html loads app.js as a module; no legacy runtime strings in public/.
test('smoke: module script present; no duckdb/petite-vue/$store strings in public/', async () => {
  const indexHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /<script\s+type="module"\s+src="app\.js"\s*>/);
  assert.doesNotMatch(indexHtml, /petite-vue/i);

  const publicDir = new URL('../public', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.push(full);
    }
  }
  await walk(publicDir);
  assert.ok(files.length > 0);
  for (const file of files) {
    const content = await readFile(file, 'utf8');
    assert.doesNotMatch(content, /duckdb/i, `${file} must not reference duckdb`);
    assert.doesNotMatch(content, /petite-vue/i, `${file} must not reference petite-vue`);
    assert.doesNotMatch(content, /\$store/, `${file} must not reference $store`);
  }
});

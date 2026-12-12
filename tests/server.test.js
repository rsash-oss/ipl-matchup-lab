'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createServer } = require('../index.js');

function request(server, path, options) {
  const { port } = server.address();
  return fetch(`http://127.0.0.1:${port}${path}`, options);
}

test('static server smoke test: index, traversal guard, API 404', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const index = await request(server, '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(await index.text(), /IPL Matchup Lab/);

  const traversal = await request(server, '/%2e%2e%2findex.js');
  assert.equal(traversal.status, 403);

  const api404 = await request(server, '/api/does-not-exist');
  assert.equal(api404.status, 404);
  const body = await api404.json();
  assert.equal(body.error.type, 'not_found');

  const missing = await request(server, '/missing.html');
  assert.equal(missing.status, 404);
});

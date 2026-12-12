import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';

// Copy of server.js logic for testing
const PUBLIC_DIR = join(process.cwd(), 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createTestServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    // Security: path traversal guard
    let path = decodeURIComponent(url.pathname);
    if (path.includes('\0') || path.includes('..')) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    path = path === '/' ? '/index.html' : path;
    const filePath = resolve(PUBLIC_DIR, '.' + path);
    if (!filePath.startsWith(PUBLIC_DIR + sep)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    try {
      const data = await readFile(filePath);
      const contentType = MIME_TYPES[extname(filePath)] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': contentType });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
}

function request(server, path, options) {
  const { port } = server.address();
  return fetch(`http://127.0.0.1:${port}${path}`, options);
}

test('static server: serves index.html', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const index = await request(server, '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(await index.text(), /IPL Matchup Lab/);
});

test('static server: path traversal guard blocks ..', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const traversal = await request(server, '/%2e%2e%2fserver.js');
  assert.equal(traversal.status, 403);
  assert.match(await traversal.text(), /Forbidden/);
});

test('static server: null byte in path blocked', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const nullByte = await request(server, '/index.html%00.js');
  assert.equal(nullByte.status, 403);
});

test('static server: returns 404 for missing files', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const missing = await request(server, '/nonexistent.html');
  assert.equal(missing.status, 404);
});

test('static server: serves app.js with correct MIME type', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const js = await request(server, '/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);
});

test('static server: serves sw.js with correct MIME type', async (t) => {
  const server = createTestServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const sw = await request(server, '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /text\/javascript/);
});
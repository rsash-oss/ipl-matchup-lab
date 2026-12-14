import { pathToFileURL } from 'node:url';
import { createServer as httpCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';

const PORT = process.env.PORT || 3000;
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

// SEC-03: Standard security headers applied to every response
// Precomputed-data architecture: only same-origin shards + Chart.js CDN.
// No TigZig fetch, no DuckDB workers at runtime (plan D7).
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy':
    "default-src 'self'; " +
    "script-src 'self' https://cdn.jsdelivr.net; " +
    "style-src 'self'; " +
    "connect-src 'self'; " +
    "img-src 'self' data:; " +
    "font-src 'self';",
  'Cache-Control': 'no-cache',
};

// SEC-03: Only GET and HEAD are allowed for static file serving
const ALLOWED_METHODS = new Set(['GET', 'HEAD']);

function createServer() {
  return httpCreateServer(async (req, res) => {
    // SEC-03: Reject methods other than GET/HEAD with 405
    if (!ALLOWED_METHODS.has(req.method)) {
      res.writeHead(405, {
        'Allow': 'GET, HEAD',
        ...SECURITY_HEADERS,
        'content-type': 'text/plain',
      });
      return res.end('Method Not Allowed');
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      res.writeHead(400, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
      return res.end('Bad Request');
    }

    // SEC-01: Catch URIError from malformed percent-encoding (e.g. /%)
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
      return res.end('Bad Request: Malformed URL');
    }

    // Security: path traversal guard
    if (path.includes('\0') || path.includes('..')) {
      res.writeHead(403, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
      return res.end('Forbidden');
    }
    path = path === '/' ? '/index.html' : path;
    const filePath = resolve(PUBLIC_DIR, '.' + path);
    if (!filePath.startsWith(PUBLIC_DIR + sep)) {
      res.writeHead(403, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
      return res.end('Forbidden');
    }

    try {
      const data = await readFile(filePath);
      const contentType = MIME_TYPES[extname(filePath)] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': contentType, ...SECURITY_HEADERS });
      res.end(data);
    } catch {
      res.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain' });
      res.end('Not found');
    }
  });
}

// Only listen when run directly (ESM main-module check), mirroring index.js pattern.
// pathToFileURL normalizes Windows paths so this check works cross-platform.
if (pathToFileURL(process.argv[1]).href === import.meta.url) {
  createServer().listen(PORT, () => console.log(`Server on http://localhost:${PORT}`));
}

export { createServer };

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function inside(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

function sendText(response, status, text) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(text);
}

/** A local preview server, not a production hosting service. */
export function createStaticServer({ root = projectRoot, redirectRoot = true } = {}) {
  const base = path.resolve(root);
  return createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      sendText(response, 405, 'Method not allowed');
      return;
    }
    let pathname;
    try {
      // Parse the raw path before URL dot-segment normalization so traversal
      // attempts cannot silently become a different, permitted pathname.
      pathname = decodeURIComponent((request.url || '/').split('?')[0]);
      if (!pathname.startsWith('/') || pathname.includes('\0') || pathname.includes('\\')
        || pathname.split('/').some((part) => part === '..' || part === '.')) {
        sendText(response, 403, 'Forbidden');
        return;
      }
    } catch {
      sendText(response, 400, 'Bad request');
      return;
    }
    if (pathname === '/' && redirectRoot) {
      response.writeHead(302, { Location: '/pwa/', 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    if (pathname.split('/').some((part) => part.startsWith('.'))) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    let candidate = path.resolve(base, `.${pathname}`);
    if (!inside(base, candidate)) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    try {
      const realBase = await realpath(base);
      candidate = await realpath(candidate);
      if (!inside(realBase, candidate)) {
        sendText(response, 403, 'Forbidden');
        return;
      }
      let details = await stat(candidate);
      if (details.isDirectory()) {
        if (!pathname.endsWith('/')) {
          response.writeHead(301, { Location: `${pathname}/` });
          response.end();
          return;
        }
        candidate = await realpath(path.join(candidate, 'index.html'));
        if (!inside(realBase, candidate)) {
          sendText(response, 403, 'Forbidden');
          return;
        }
        details = await stat(candidate);
      }
      if (!details.isFile()) {
        sendText(response, 404, 'Not found');
        return;
      }
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(candidate).toLowerCase()] || 'application/octet-stream',
        'Content-Length': details.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      if (request.method === 'HEAD') response.end();
      else createReadStream(candidate).on('error', () => response.destroy()).pipe(response);
    } catch (error) {
      sendText(response, error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : 500,
        error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'Not found' : 'Server error');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid TCP port.');
  const server = createStaticServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`Static preview listening on 0.0.0.0:${server.address().port}`);
  });
}

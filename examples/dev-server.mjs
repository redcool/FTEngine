// dev-server.mjs — FTEngine/examples 零依赖静态验证服务器（仅用于本地浏览器实机验收）。

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPE_BY_EXTENSION = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
});

const engineRootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listenPort = Number(process.env.PORT || 4181);

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url || '/', `http://127.0.0.1:${listenPort}`);
    if (requestUrl.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    const relativePath =
      requestUrl.pathname === '/'
        ? 'examples/box-render-demo.html'
        : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
    const resolvedPath = path.resolve(engineRootDirectory, relativePath);

    if (!resolvedPath.startsWith(engineRootDirectory)) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }

    const fileBytes = await readFile(resolvedPath);
    const extension = path.extname(resolvedPath).toLowerCase();
    response.writeHead(200, {
      'Content-Type': MIME_TYPE_BY_EXTENSION[extension] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(fileBytes);
  } catch (error) {
    const statusCode = error && error.code === 'ENOENT' ? 404 : 500;
    response.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(statusCode === 404 ? 'Not Found' : `Server Error: ${error.message}`);
  }
});

server.listen(listenPort, '127.0.0.1', () => {
  process.stdout.write(
    `FTEngine examples server ready at http://127.0.0.1:${listenPort}/examples/box-render-demo.html\n`
  );
});

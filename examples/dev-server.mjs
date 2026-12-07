// dev-server.mjs — FTEngine/examples 零依赖静态验证服务器（仅用于本地浏览器实机验收）。
// 支持只读挂载同级 ../SharedAssets（/shared-assets/*）与 --no-commercial 干净降级验收模式。

import http from 'node:http';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPE_BY_EXTENSION = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
});

const engineRootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sharedAssetsDirectory = path.resolve(engineRootDirectory, '../SharedAssets');
const noCommercialMode =
  process.argv.includes('--no-commercial') || process.env.NO_COMMERCIAL === '1';
const listenPort = Number(process.env.PORT || 4181);

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isPathWithinDirectory(targetPath, baseDirectory) {
  const normalizedBase = baseDirectory.endsWith(path.sep)
    ? baseDirectory
    : `${baseDirectory}${path.sep}`;
  return targetPath === baseDirectory || targetPath.startsWith(normalizedBase);
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url || '/', `http://127.0.0.1:${listenPort}`);
    if (requestUrl.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    if (requestUrl.pathname === '/__demo-capabilities.json') {
      const rigMapFullPath = path.resolve(
        sharedAssetsDirectory,
        'reports/synty-mech-71bone-rig-map.json'
      );
      const hasRigMap = !noCommercialMode && (await fileExists(rigMapFullPath));
      const payload = JSON.stringify({
        noCommercialMode,
        sharedAssetsAvailable: hasRigMap,
        rigMap71Path: hasRigMap ? '/shared-assets/reports/synty-mech-71bone-rig-map.json' : null,
      });
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(payload);
      return;
    }

    if (requestUrl.pathname.startsWith('/shared-assets/')) {
      if (noCommercialMode) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('SharedAssets disabled (--no-commercial)');
        return;
      }
      const sharedRelativePath = decodeURIComponent(
        requestUrl.pathname.slice('/shared-assets/'.length)
      ).replace(/^\/+/, '');
      const resolvedSharedPath = path.resolve(sharedAssetsDirectory, sharedRelativePath);
      if (!isPathWithinDirectory(resolvedSharedPath, sharedAssetsDirectory)) {
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Forbidden');
        return;
      }
      const fileBytes = await readFile(resolvedSharedPath);
      const extension = path.extname(resolvedSharedPath).toLowerCase();
      response.writeHead(200, {
        'Content-Type': MIME_TYPE_BY_EXTENSION[extension] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      response.end(fileBytes);
      return;
    }

    const relativePath =
      requestUrl.pathname === '/'
        ? 'examples/box-render-demo.html'
        : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
    const resolvedPath = path.resolve(engineRootDirectory, relativePath);

    if (!isPathWithinDirectory(resolvedPath, engineRootDirectory)) {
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
    `FTEngine examples server ready at http://127.0.0.1:${listenPort}/examples/character-camera-rig-demo.html (noCommercial=${noCommercialMode})\n`
  );
});

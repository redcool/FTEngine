// dev-server.mjs — FTEngine/examples 零依赖静态验证服务器（仅用于本地浏览器实机验收 · <=390L）。
// 支持只读挂载同级 ../SharedAssets（/shared-assets/*）与 --no-commercial 干净降级验收模式。

import http from 'node:http';
import { readdirSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildInjectedImportMapEntries,
  injectOrMergeImportMapIntoHtml,
  normalizeVirtualMounts,
  resolveVirtualMountFilePath,
} from '../../FTCommonTools/static-dev-server/VirtualMountAndImportMap.js';

const MIME_TYPE_BY_EXTENSION = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ktx2': 'image/ktx2',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.bin': 'application/octet-stream',
  '.ftaud': 'application/octet-stream',
  '.ftvg': 'application/octet-stream',
  '.ftvm': 'application/octet-stream',
});

const engineRootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const examplesDirectory = path.resolve(engineRootDirectory, 'examples');
const sharedAssetsDirectory = path.resolve(engineRootDirectory, '../SharedAssets');
const commonToolsDirectory = path.resolve(engineRootDirectory, '../FTCommonTools');
const foundationDirectory = path.resolve(engineRootDirectory, 'foundation');
// 自动扫描 FTEngine/foundation/* 全部子目录：浏览器经 /@ft-common/<mod>/* 加载时，
// 模块内部相对跳转至兄弟基础库（如 ../pbr-core、../config-system、../render-pipeline）同样自动命中真源，永不因新增基础核而漏配 404。
const FOUNDATION_REDIRECT_MOUNTS = Object.fromEntries(
  readdirSync(foundationDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => [`/@ft-common/${entry.name}`, path.join(foundationDirectory, entry.name)])
);
const virtualMounts = normalizeVirtualMounts(
  {
    ...FOUNDATION_REDIRECT_MOUNTS,
    '/@ft-common': commonToolsDirectory,
    '/@ft-engine': engineRootDirectory,
  },
  engineRootDirectory
);
const injectedImportMap = buildInjectedImportMapEntries(true, virtualMounts);
const vendorSearchRoots = [
  path.resolve(engineRootDirectory, 'vendor'),
  path.resolve(engineRootDirectory, '../FeiTuGameWorld/vendor'),
  path.resolve(engineRootDirectory, '../FeiTuGamePrj_rpg/vendor'),
];
const noCommercialMode =
  process.argv.includes('--no-commercial') || process.env.NO_COMMERCIAL === '1';

function resolveListenPort() {
  const portFlagIndex = process.argv.indexOf('--port');
  if (portFlagIndex >= 0 && process.argv[portFlagIndex + 1] != null) {
    const cliPort = Number(process.argv[portFlagIndex + 1]);
    if (Number.isFinite(cliPort) && cliPort >= 0) return cliPort;
  }
  if (process.env.PORT !== undefined && process.env.PORT !== '') {
    const envPort = Number(process.env.PORT);
    if (Number.isFinite(envPort) && envPort >= 0) return envPort;
  }
  return 4181;
}

const listenPort = resolveListenPort();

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
      const hlodGridFullPath = path.resolve(
        sharedAssetsDirectory,
        'hlod/wasteland-grid-3x3/hlod-grid-manifest.json'
      );
      const soulsSliceManifestPath = path.resolve(
        sharedAssetsDirectory,
        'glb/souls-dark-slice/manifest.json'
      );
      const water2BakedManifestPath = path.resolve(
        sharedAssetsDirectory,
        'water/blender-ocean-baked/manifest.json'
      );
      const hasRigMap = !noCommercialMode && (await fileExists(rigMapFullPath));
      const hasHlodGrid = !noCommercialMode && (await fileExists(hlodGridFullPath));
      const hasSoulsSlice = !noCommercialMode && (await fileExists(soulsSliceManifestPath));
      const hasWater2Baked = !noCommercialMode && (await fileExists(water2BakedManifestPath));
      const powerTexMap = {
        noise4layers: 'powerTextures/noise4layers.png',
        noise3layers: 'powerTextures/noise3layers.png',
        fractalSimplex: 'powerTextures/Fractal_Simplex_grayscale.png',
        flowSpeedNoise: 'powerTextures/Flow Speed Noise.png',
        windwakerFoam: 'powerTextures/WindwakerFoam.png',
      };
      let hasPowerTextures = !noCommercialMode;
      if (hasPowerTextures) {
        for (const rel of Object.values(powerTexMap)) {
          if (!(await fileExists(path.resolve(sharedAssetsDirectory, rel)))) {
            hasPowerTextures = false;
            break;
          }
        }
      }
      const powerTextureUrls = hasPowerTextures
        ? Object.fromEntries(
            Object.entries(powerTexMap).map(([k, rel]) => [
              k,
              `/shared-assets/${rel.split('/').map(encodeURIComponent).join('/')}`,
            ])
          )
        : null;
      const nanite5120Path = path.resolve(engineRootDirectory, 'tmp/v0810-assets/rock-5120.ftvm');
      const nanite20480Path = path.resolve(engineRootDirectory, 'tmp/v0800-assets/rock-sphere-20480.ftvg');
      const chunksManifestPath = path.resolve(engineRootDirectory, 'tmp/v0810-assets/scene-chunks/chunk-manifest.json');
      const hasNanite5120 = !noCommercialMode && (await fileExists(nanite5120Path));
      const hasNanite20480 = !noCommercialMode && (await fileExists(nanite20480Path));
      const hasChunksManifest = !noCommercialMode && (await fileExists(chunksManifestPath));
      const srpStatueRelMap = {
        stanford_lucy: 'tmp/external-nanite-benchmarks/ftvm/stanford_lucy.ftvm',
        stanford_dragon: 'tmp/external-nanite-benchmarks/ftvm/stanford_dragon.ftvm',
        stanford_buddha: 'tmp/external-nanite-benchmarks/ftvm/stanford_buddha.ftvm',
        stanford_armadillo: 'tmp/external-nanite-benchmarks/ftvm/stanford_armadillo.ftvm',
        ph_gothic_statue: 'tmp/external-nanite-benchmarks/ftvm/ph_gothic_statue.ftvm',
      };
      let hasSrpStatues = !noCommercialMode;
      if (hasSrpStatues) {
        for (const rel of Object.values(srpStatueRelMap)) {
          if (!(await fileExists(path.resolve(engineRootDirectory, rel)))) {
            hasSrpStatues = false;
            break;
          }
        }
      }
      const srpStatueUrls = hasSrpStatues
        ? Object.fromEntries(Object.entries(srpStatueRelMap).map(([k, rel]) => [k, `/${rel}`]))
        : null;
      const payload = JSON.stringify({
        noCommercialMode,
        sharedAssetsAvailable: hasRigMap || hasHlodGrid || hasSoulsSlice || hasWater2Baked || hasPowerTextures,
        soulsDarkSliceAvailable: hasSoulsSlice,
        soulsDarkSliceManifestPath: hasSoulsSlice ? '/shared-assets/glb/souls-dark-slice/manifest.json' : null,
        water2BakedAvailable: hasWater2Baked,
        water2BakedManifestPath: hasWater2Baked ? '/shared-assets/water/blender-ocean-baked/manifest.json' : null,
        powerTexturesAvailable: hasPowerTextures,
        powerTextureUrls,
        rigMap71Path: hasRigMap ? '/shared-assets/reports/synty-mech-71bone-rig-map.json' : null,
        hlodGridAvailable: hasHlodGrid,
        hlodGridManifestPath: hasHlodGrid
          ? '/shared-assets/hlod/wasteland-grid-3x3/hlod-grid-manifest.json'
          : null,
        srpStatuesAvailable: hasSrpStatues,
        srpStatueUrls,
        naniteRock5120Url: hasNanite5120 ? '/tmp/v0810-assets/rock-5120.ftvm' : null,
        virtualMeshRock5120Url: hasNanite5120 ? '/tmp/v0810-assets/rock-5120.ftvm' : null,
        virtualMeshChunksManifestUrl: hasChunksManifest ? '/tmp/v0810-assets/scene-chunks/chunk-manifest.json' : null,
        naniteRock20480Url: hasNanite20480 ? '/tmp/v0800-assets/rock-sphere-20480.ftvg' : null,
      });
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(payload);
      return;
    }

    // 只读本地挂载开源 Three.js / JSM 依赖（/vendor/three/* 与 /vendor/jsm/*），零复制二进制入 FTEngine 仓
    if (requestUrl.pathname.startsWith('/vendor/three/') || requestUrl.pathname.startsWith('/vendor/jsm/')) {
      const vendorRelPath = decodeURIComponent(requestUrl.pathname.slice('/vendor/'.length)).replace(/^\/+/, '');
      for (const root of vendorSearchRoots) {
        const resolvedVendorPath = path.resolve(root, vendorRelPath);
        if (!isPathWithinDirectory(resolvedVendorPath, root)) continue;
        if (await fileExists(resolvedVendorPath)) {
          const fileBytes = await readFile(resolvedVendorPath);
          const extension = path.extname(resolvedVendorPath).toLowerCase();
          response.writeHead(200, {
            'Content-Type': MIME_TYPE_BY_EXTENSION[extension] || 'application/octet-stream',
            'Cache-Control': 'no-store',
          });
          response.end(fileBytes);
          return;
        }
      }
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Vendor asset not found');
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

    // 根路径与 /index.html / /examples[/] 统一 302 重定向至规范大厅路径 /examples/index.html，保留查询参数
    if (
      requestUrl.pathname === '/' ||
      requestUrl.pathname === '/index.html' ||
      requestUrl.pathname === '/examples' ||
      requestUrl.pathname === '/examples/'
    ) {
      response.writeHead(302, {
        Location: `/examples/index.html${requestUrl.search}`,
        'Cache-Control': 'no-store',
      });
      response.end();
      return;
    }

    const decodedPathname = decodeURIComponent(requestUrl.pathname);

    // 零拷贝只读虚拟挂载 /@ft-common/* 与 /@ft-engine/*（带严格 403 越界守门）
    const virtualMatch = resolveVirtualMountFilePath(decodedPathname, virtualMounts);
    if (virtualMatch.matched) {
      if (virtualMatch.forbidden) {
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Forbidden');
        return;
      }
      const fileBytes = await readFile(virtualMatch.resolvedPath);
      const extension = path.extname(virtualMatch.resolvedPath).toLowerCase();
      response.writeHead(200, {
        'Content-Type': MIME_TYPE_BY_EXTENSION[extension] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      response.end(fileBytes);
      return;
    }

    // 兼容兜底：直接访问 /xxx-demo.html（遗漏 /examples/ 前缀）且 examples/xxx-demo.html 存在时，302 跳转规范路径
    if (/^\/[^/]+\.html$/i.test(decodedPathname)) {
      const candidateExampleName = decodedPathname.slice(1);
      const candidateExampleFull = path.resolve(examplesDirectory, candidateExampleName);
      if (
        isPathWithinDirectory(candidateExampleFull, examplesDirectory) &&
        (await fileExists(candidateExampleFull))
      ) {
        response.writeHead(302, {
          Location: `/examples/${encodeURIComponent(candidateExampleName)}${requestUrl.search}`,
          'Cache-Control': 'no-store',
        });
        response.end();
        return;
      }
    }

    const relativePath = decodedPathname.replace(/^\/+/, '');
    const resolvedPath = path.resolve(engineRootDirectory, relativePath);

    if (!isPathWithinDirectory(resolvedPath, engineRootDirectory)) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }

    const extension = path.extname(resolvedPath).toLowerCase();
    if (extension === '.html' && injectedImportMap) {
      const rawHtml = await readFile(resolvedPath, 'utf8');
      let mergedHtml = injectOrMergeImportMapIntoHtml(rawHtml, injectedImportMap);
      // 统一为所有示例 HTML 显式挂载无锁帧桥接器（默认尊重 VSync defaultUncapped=false，仅 ?uncapped=1 或 Alt+U 开启无锁；L0 模块本身零导入副作用）
      if (
        decodedPathname.startsWith('/examples/') &&
        !mergedHtml.includes('FtUncappedRafBridge.js') &&
        mergedHtml.includes('</head>')
      ) {
        mergedHtml = mergedHtml.replace(
          '</head>',
          `  <script type="module">import { installFtUncappedRafBridge } from '/@ft-engine/foundation/render-pipeline/FtUncappedRafBridge.js'; installFtUncappedRafBridge(window, { defaultUncapped: false });</script>\n</head>`
        );
      }
      response.writeHead(200, {
        'Content-Type': MIME_TYPE_BY_EXTENSION['.html'],
        'Cache-Control': 'no-store',
      });
      response.end(mergedHtml);
      return;
    }

    const fileBytes = await readFile(resolvedPath);
    const contentType = MIME_TYPE_BY_EXTENSION[extension] || 'application/octet-stream';
    const rangeHeader = String(request.headers.range || '');
    const rangeMatch = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
    if (rangeMatch && fileBytes.byteLength > 0) {
      const start = Math.max(0, Math.min(fileBytes.byteLength - 1, Number(rangeMatch[1])));
      const end = rangeMatch[2] !== ''
        ? Math.max(start, Math.min(fileBytes.byteLength - 1, Number(rangeMatch[2])))
        : fileBytes.byteLength - 1;
      const chunk = fileBytes.subarray(start, end + 1);
      response.writeHead(206, {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${fileBytes.byteLength}`,
        'Content-Length': String(chunk.byteLength),
        'Cache-Control': 'no-store',
      });
      response.end(chunk);
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(fileBytes.byteLength),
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
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : listenPort;
  process.stdout.write(
    `FTEngine examples server ready at http://127.0.0.1:${actualPort}/examples/index.html (Demo Hub, noCommercial=${noCommercialMode})\n`
  );
});

// Decision155AsyncLoaderIntegration.test.mjs — 决策 #155 Wave 2 实战接入(v0920/v1120/v1150) + --release 保留核/剥离 editor + --no-commercial 0-404 回归单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtAsyncAssetLoader, FT_ASYNC_PRIORITIES } from '../async-loader/index.js';
import { loadFtPowerTextures } from '../rendering/water/FtPowerTexturesLoader.js';
import { SHOWCASE_DOMAINS, flattenShowcaseFeatures } from '../examples/showcase-catalog.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const readRel = (rel) => fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');

test('D155-W2-01 [C1/C2/C3]: v0920 / v1120 / v1150 完整接入 FtAsyncAssetLoader、分帧上传、FtLoadingFlowChannel 与宋韵敦煌主题', () => {
  const v0920 = readRel('examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
  assert.match(v0920, /from\s+['"]\.\.\/async-loader\/index\.js['"]/);
  assert.match(v0920, /createFtAsyncAssetLoader\s*\(/);
  assert.match(v0920, /vmAsyncLoader\.updateCameraState\s*\(/);
  assert.match(v0920, /vmAsyncLoader\.pumpMainThreadUploads\s*\(\s*1\.5\s*\)/);
  assert.match(v0920, /getAsyncLoaderTelemetry/);
  assert.match(v0920, /bypassCache:\s*true/);

  const v1120 = readRel('examples/v1120-ftwater2-crest-fft-and-baked-demo.html');
  assert.match(v1120, /from\s+['"]\.\.\/async-loader\/index\.js['"]/);
  assert.match(v1120, /createFtAsyncAssetLoader\s*\(/);
  assert.match(v1120, /waterAsyncLoader\.pumpMainThreadUploads\s*\(\s*1\.5\s*\)/);
  assert.match(v1120, /decodeType:\s*['"]ftwater_bin['"]/);
  assert.match(v1120, /waterAsyncLoader\.cancel\s*\(\s*['"]water_baked_bin['"]\s*\)/);
  assert.match(v1120, /getAsyncLoaderTelemetry/);

  const texLoaderSrc = readRel('rendering/water/FtPowerTexturesLoader.js');
  assert.match(texLoaderSrc, /decodeType:\s*['"]image_bitmap['"]/);
  assert.match(texLoaderSrc, /useBudgetUpload/);

  const v1150 = readRel('examples/v1150-async-streaming-loader-demo.html');
  assert.match(v1150, /data-ft-theme="song_dunhuang"/);
  assert.match(v1150, /FT_UI_DEFAULT_THEME_ID/);
  assert.match(v1150, /createFtThemeSelector/);
  assert.match(v1150, /createFtLoadingFlowOverlay/);
  assert.match(v1150, /createFtShowcaseHost/);
  assert.match(v1150, /createV1150StreamingDemoRuntime/);
  assert.match(v1150, /window\.__FT_V1150_API__/);

  const runtimeSrc = readRel('examples/async-streaming/V1150StreamingDemoRuntime.js');
  assert.match(runtimeSrc, /createFtAsyncAssetLoader/);
  assert.match(runtimeSrc, /pumpMainThreadUploads/);
  assert.match(runtimeSrc, /updateCameraState/);
  assert.match(runtimeSrc, /FT_ASYNC_STRATEGY_IDS\.CAMERA_PROXIMITY/);
  assert.match(runtimeSrc, /FT_ASYNC_STRATEGY_IDS\.FIFO_BASELINE/);
  assert.match(runtimeSrc, /evictUntilWithinBudget/);
});

test('D155-W2-02 [C4]: showcase-catalog.js (保持 8 大域) 与 examples/index.html 规范登记 v1150', () => {
  assert.equal(SHOWCASE_DOMAINS.length, 8, 'SHOWCASE_DOMAINS 必须稳守 8 大产品能力域');
  const flat = flattenShowcaseFeatures();
  const entry = flat.find((f) => f.id === 'async-streaming-loader');
  assert.ok(entry, 'showcase-catalog.js 必须登记 async-streaming-loader');
  assert.equal(entry.href, './v1150-async-streaming-loader-demo.html');
  assert.equal(entry.domainId, 'physics-ai-systems');

  const indexHtml = readRel('examples/index.html');
  assert.ok(indexHtml.includes('./v1150-async-streaming-loader-demo.html'), 'examples/index.html 必须包含 v1150 入口卡');
});

test('D155-W2-03 [C2/C4]: --no-commercial 零 404（loadFtPowerTextures + FtAsyncAssetLoader 商业路径 0 网络请求）', async () => {
  let fetchCalls = 0;
  const loader = createFtAsyncAssetLoader({
    forceWorkerFallback: true,
    noCommercialMode: true,
    fetchImpl: async (url) => {
      fetchCalls += 1;
      throw new Error(`--no-commercial 严禁请求商业资产网络: ${url}`);
    },
  });

  const mockThree = {
    RepeatWrapping: 1000, LinearFilter: 1006, LinearMipmapLinearFilter: 1008, RGBAFormat: 1023, UnsignedByteType: 1009,
    DataTexture: class { constructor(data, w, h) { this.image = { data, width: w, height: h }; } dispose() {} },
    Texture: class { constructor(img) { this.image = img; } dispose() {} },
  };
  const texRes = await loadFtPowerTextures({
    THREE: mockThree,
    noCommercial: true,
    asyncLoader: loader,
    useBudgetUpload: true,
  });
  assert.equal(texRes.loadedRealCount, 0);
  assert.equal(texRes.sharedRequests, 0);
  assert.equal(texRes.source, 'procedural_fallback');
  assert.equal(Object.keys(texRes.textures).length, 5);

  const bakedFallback = await loader.enqueue({
    url: '/shared-assets/water/blender-ocean-baked/calm_coastal_disp.ftwater.bin',
    decodeType: 'ftwater_bin',
    priority: FT_ASYNC_PRIORITIES.PREFETCH,
  });
  assert.equal(bakedFallback.usedProceduralFallback, true);
  assert.equal(bakedFallback.networkFetched, false);
  assert.equal(fetchCalls, 0, '--no-commercial 商业路径网络请求次数必须严格为 0');

  loader.dispose();
});

test('D155-W2-04 [C4]: --release 发包实证 async-loader/ 属核心运行时保留，editor/ 严格 0 B 物理剥离', async () => {
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d155-w2-release-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'async-loader'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'ui-core'), { recursive: true });

    for (const file of fs.readdirSync(path.join(ENGINE_ROOT, 'async-loader'))) {
      if (file.endsWith('.js')) {
        fs.copyFileSync(path.join(ENGINE_ROOT, 'async-loader', file), path.join(src, 'FTEngine', 'async-loader', file));
      }
    }
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'ui-core', 'FtLoadingFlowOverlay.js'),
      path.join(src, 'FTEngine', 'editor', 'ui-core', 'FtLoadingFlowOverlay.js'),
    );
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(
      path.join(src, 'main.js'),
      "import { createFtAsyncAssetLoader } from './FTEngine/async-loader/index.js';\nconsole.log(typeof createFtAsyncAssetLoader);\n",
    );

    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd155-async-loader-release-check',
        productName: 'FTEngine D155 Release Audit',
        appIdentifier: 'com.feitu.d155audit',
        version: '0.11.5.0',
        semverVersion: '0.11.5',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });

    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'async-loader', 'FtAsyncAssetLoader.js')), true, '--release 必须完整保留核心运行时 async-loader/');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'async-loader', 'FtAsyncDecodeWorker.js')), true, '--release 必须完整保留 Worker 脚本');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 未通过: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D155-W2-05 [C5]: Wave 2 全量新增/修改文件行数预算 + 0 动态 innerHTML + 0 空 catch + 0 硬编码盘符', () => {
  const driveRe = /\b[A-Za-z]:[\\/]|file:\/\/\/[A-Za-z]:/i;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const checks = [
    ['examples/v1150-async-streaming-loader-demo.html', 400, true],
    ['examples/async-streaming/V1150StreamingDemoRuntime.js', 340, true],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420, true],
    ['rendering/water/FtPowerTexturesLoader.js', 230, true],
    ['examples/showcase-catalog.js', 340, true],
    ['async-loader/FtAsyncDecodeWorker.js', 180, true],
    ['async-loader/FtAsyncWorkerPool.js', 240, true],
    ['async-loader/FtAsyncAssetLoader.js', 280, true],
    ['tests/Decision155AsyncLoaderCore.test.mjs', 280, false],
    ['tests/Decision155AsyncLoaderIntegration.test.mjs', 240, false],
  ];
  for (const [rel, maxLines, forbidInnerHtml] of checks) {
    const src = readRel(rel);
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数(${lines})超过预算 ${maxLines}L`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 严禁硬编码盘符`);
    if (forbidInnerHtml) assert.equal(/\.innerHTML\b/.test(src), false, `${rel} 严禁 .innerHTML`);
  }
});

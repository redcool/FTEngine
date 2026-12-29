// V0750ShowcaseAndHonestPresentedFps.test.mjs — FTEngine v0.7.5.0 八大功能全景展示台 + 诚实真上屏 FPS（rAF）专项单测。
// 覆盖：
//   1. showcase-catalog.js：8 大产品能力域、22 个独立可测试模块 ID 唯一、全部 href 真实存在于 examples/（0 死链）；
//   2. runPresentedRafBenchmarkAsync & detectLikelyVsyncCap：诚实区分真实上屏 FPS (rAF) 与纯 GPU 硅片耗时 ms，0 readPixels；
//   3. 双击 .bat 启动器完备：正常版 + 解除 60FPS 锁版（独立隔离 --user-data-dir + --disable-frame-rate-limit --disable-gpu-vsync，严禁 taskkill）；
//   4. v0.7.5.0 全仓版本对齐 + 新增/改动文件规模与 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SHOWCASE_DOMAINS,
  SHOWCASE_ENGINE_STATS,
  flattenShowcaseFeatures,
} from '../examples/showcase-catalog.js';
import {
  detectLikelyVsyncCap,
  runPresentedRafBenchmarkAsync,
} from '../profiler/UncappedGpuBenchmark.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const EXAMPLES_DIR = path.join(ENGINE_ROOT, 'examples');

test('TC-V075-01: 全景展示台目录严格包含 8 大产品能力域、22+ 唯一模块且全部指向真实 Demo 文件（0 死链）', () => {
  assert.equal(SHOWCASE_DOMAINS.length, 8);
  assert.ok(SHOWCASE_ENGINE_STATS.length >= 4);

  const flat = flattenShowcaseFeatures();
  assert.ok(flat.length >= 22, `精选独立可测试模块应 >=22，实测 ${flat.length}`);

  const ids = new Set();
  for (const feat of flat) {
    assert.equal(ids.has(feat.id), false, `重复功能 ID: ${feat.id}`);
    ids.add(feat.id);
    assert.ok(feat.title && feat.summary && feat.paramsHint, `功能 ${feat.id} 缺少说明字段`);
    assert.ok(Array.isArray(feat.metrics) && feat.metrics.length >= 2, `功能 ${feat.id} 缺少卖点标签`);
    const fileName = path.posix.basename(String(feat.href || '').split(/[?#]/)[0]);
    const targetPath = path.join(EXAMPLES_DIR, fileName);
    assert.equal(fs.existsSync(targetPath), true, `展示台模块 ${feat.id} 死链: ${feat.href}`);
  }

  // 确认 showcase.html 与 examples/index.html 均存在且互链
  const showcaseHtml = fs.readFileSync(path.join(EXAMPLES_DIR, 'showcase.html'), 'utf8');
  assert.ok(showcaseHtml.includes('./showcase-catalog.js'));
  assert.ok(showcaseHtml.includes('__ftShowcase'));
  const hubHtml = fs.readFileSync(path.join(EXAMPLES_DIR, 'index.html'), 'utf8');
  assert.ok(hubHtml.includes('./showcase.html'));
});

test('TC-V075-02: runPresentedRafBenchmarkAsync 诚实区分真上屏 FPS (rAF) 与纯 GPU 硅片耗时（0 readPixels）', async () => {
  assert.equal(detectLikelyVsyncCap(60.0, 0.2), true, '60 FPS 且硅片仅 0.2ms 应识别为 VSync 限帧');
  assert.equal(detectLikelyVsyncCap(144.0, 0.3), true, '144 FPS 且硅片仅 0.3ms 应识别为 144Hz VSync');
  assert.equal(detectLikelyVsyncCap(520.0, 0.2), false, '520 FPS 为真无上限呈递');
  assert.equal(detectLikelyVsyncCap(59.5, 14.5), false, '硅片已占 14.5ms 属真 GPU 瓶颈而非 VSync 锁');

  let renders = 0;
  const mockRenderer = {
    domElement: { width: 1280, height: 720 },
    info: { render: { calls: 16, triangles: 4618 }, programs: [{}, {}, {}, {}, {}, {}, {}] },
    getPixelRatio: () => 1,
    getContext: () => ({
      RENDERER: 0x1f01,
      QUERY_RESULT_AVAILABLE: 0x8867,
      QUERY_RESULT: 0x8866,
      getExtension: (n) => (n === 'EXT_disjoint_timer_query_webgl2' ? { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb } : { UNMASKED_RENDERER_WEBGL: 0x9246 }),
      getParameter: (p) => (p === 0x8fbb ? false : 'NVIDIA GeForce RTX 5090 (Mock)'),
      createQuery: () => ({ id: Math.random() }),
      beginQuery() {},
      endQuery() {},
      deleteQuery() {},
      getQueryParameter: (_q, p) => (p === 0x8867 ? true : 180000), // 0.18ms 硅片
    }),
    render: () => { renders += 1; },
  };
  const rep = await runPresentedRafBenchmarkAsync({
    renderer: mockRenderer,
    scene: {},
    camera: { aspect: 16 / 9 },
    durationMs: 160,
    warmupFrames: 3,
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.syncMode, 'presented_raf');
  assert.ok(rep.frames >= 5 && renders >= 8);
  assert.ok(rep.presentedFps > 0);
  assert.equal(rep.gpuTimerSource, 'timer_query');
  assert.ok(Math.abs(rep.hardwareGpuAvgMs - 0.18) < 0.01);
});

test('TC-V075-03: 双击 .bat 启动器完备（正常版 + 隔离解锁 60FPS 锁版，零 taskkill 干扰日常浏览器）', () => {
  const normalBat = fs.readFileSync(path.join(ENGINE_ROOT, '启动_FTEngine全景展示台.bat'), 'utf8');
  const uncappedBat = fs.readFileSync(path.join(ENGINE_ROOT, '启动_FTEngine全景展示台_解除60FPS锁.bat'), 'utf8');
  assert.ok(normalBat.includes('/examples/showcase.html'));
  assert.ok(uncappedBat.includes('/examples/showcase.html'));
  assert.ok(uncappedBat.includes('--disable-frame-rate-limit'));
  assert.ok(uncappedBat.includes('--disable-gpu-vsync'));
  assert.ok(uncappedBat.includes('--user-data-dir='));
  assert.equal(/taskkill/i.test(uncappedBat), false, '严禁任何 taskkill 杀掉用户现有浏览器');
});

test('TC-V075-04: v0.7.5.0 版本对齐 + 新增/改动文件规模与 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[789]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['examples/showcase-catalog.js', 340],
    ['profiler/UncappedGpuBenchmark.js', 360],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

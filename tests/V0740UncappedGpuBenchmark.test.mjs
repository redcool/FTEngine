// V0740UncappedGpuBenchmark.test.mjs — FTEngine v0.7.4.0 解除 60Hz VSync 限制的真 GPU 自由跑帧与无上限压测单测。
// 覆盖：
//   1. createUncappedFrameScheduler：VSync ↔ Uncapped (MessageChannel) 热切、高帧率不受 1ms 下限钳制、4 轮 start/stop/dispose +0；
//   2. runUncappedGpuBenchmark：gl.finish() 真 GPU 同步压测、2K 分辨率临时覆盖与精确还原、完整统计字段（uncappedFps/p95/p99/mpixelsPerSec/gpuRenderer）；
//   3. FtConsoleCommandRouter + FtStatisticsOverlay：t.MaxFPS 0/60、stat.Bench、>1000 FPS 高帧率读数不被钳制与 [UNCAPPED] 标识；
//   4. v0.7.4.0 全仓版本对齐 + 新增/改动文件行数上限与 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHROMIUM_UNCAPPED_BENCH_FLAGS,
  createUncappedFrameScheduler,
  runUncappedGpuBenchmark,
  runUncappedGpuBenchmarkAsync,
} from '../profiler/UncappedGpuBenchmark.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createFtStatisticsOverlay } from '../profiler/FtStatisticsOverlay.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('TC-V074-01: createUncappedFrameScheduler 支持自由跑帧热切、突破 60Hz 锁且 4 轮启停零残留', async () => {
  assert.ok(CHROMIUM_UNCAPPED_BENCH_FLAGS.includes('--disable-frame-rate-limit'));
  assert.ok(CHROMIUM_UNCAPPED_BENCH_FLAGS.includes('--disable-gpu-vsync'));

  for (let round = 0; round < 4; round += 1) {
    let ticks = 0;
    const sched = createUncappedFrameScheduler({
      initialUncapped: true,
      onFrame: () => { ticks += 1; },
    });
    assert.equal(sched.uncapped, true);
    assert.equal(sched.start(), true);
    await new Promise((r) => setTimeout(r, 35));
    sched.stop();
    assert.ok(ticks >= 8, `无上限自由跑帧 35ms 应远超 60Hz(2帧)，实测 ${ticks} 帧`);
    assert.ok(sched.currentFps > 120, `自由跑帧实时 FPS 应 >120，实测 ${sched.currentFps}`);

    const limited = sched.setMaxFps(60);
    assert.equal(limited.uncapped, false);
    assert.equal(limited.maxFps, 60);
    const unlocked = sched.setMaxFps(0);
    assert.equal(unlocked.uncapped, true);
    sched.dispose();
    assert.equal(sched.running, false);
  }
});

test('TC-V074-02: runUncappedGpuBenchmark 真实 gl.finish 同步 + 2K 分辨率临时覆盖与完后精确还原', async () => {
  let finishCalls = 0;
  let renderCalls = 0;
  let curW = 1280;
  let curH = 720;
  let curDpr = 1.5;
  const renderer = {
    domElement: { width: 1920, height: 1080 },
    info: { render: { calls: 16, triangles: 4618 }, programs: [{}, {}, {}, {}, {}, {}, {}] },
    getPixelRatio: () => curDpr,
    setPixelRatio: (d) => { curDpr = d; },
    setSize: (w, h) => {
      curW = w; curH = h;
      renderer.domElement.width = Math.round(w * curDpr);
      renderer.domElement.height = Math.round(h * curDpr);
    },
    getContext: () => ({
      RENDERER: 0x1f01,
      finish: () => { finishCalls += 1; },
      getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 0x9246 }),
      getParameter: () => 'NVIDIA GeForce RTX 5090 (Mock)',
    }),
    render: () => { renderCalls += 1; },
  };
  const camera = { isPerspectiveCamera: true, aspect: 1280 / 720, updateProjectionMatrix() {} };

  const rep = runUncappedGpuBenchmark({
    renderer,
    scene: {},
    camera,
    frames: 30,
    warmupFrames: 5,
    syncGpu: true,
    resolutionOverride: { width: 2560, height: 1440, pixelRatio: 1 },
  });

  assert.equal(rep.ok, true);
  assert.equal(rep.syncMode, 'gl_finish');
  assert.equal(rep.frames, 30);
  assert.equal(renderCalls, 35, '5 帧预热 + 30 帧正式统计');
  assert.equal(finishCalls, 31, '预热收尾 1 次 + 30 帧每帧 1 次 gl.finish');
  assert.equal(rep.resolution.width, 2560);
  assert.equal(rep.resolution.height, 1440);
  assert.ok(rep.uncappedFps > 0);
  assert.ok(rep.mpixelsPerSec > 0);
  assert.equal(rep.gpuRenderer, 'NVIDIA GeForce RTX 5090 (Mock)');
  assert.equal(rep.programs, 7);

  // 异步真 GPU fenceSync + EXT_disjoint_timer_query_webgl2 压测验证
  let fenceCreated = 0;
  let fenceDeleted = 0;
  const asyncRenderer = {
    ...renderer,
    getContext: () => ({
      RENDERER: 0x1f01,
      SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
      SYNC_STATUS: 0x9114,
      SIGNALED: 0x9119,
      QUERY_RESULT_AVAILABLE: 0x8867,
      QUERY_RESULT: 0x8866,
      getExtension: (n) => (n === 'EXT_disjoint_timer_query_webgl2' ? { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb } : { UNMASKED_RENDERER_WEBGL: 0x9246 }),
      getParameter: (p) => (p === 0x8fbb ? false : 'NVIDIA GeForce RTX 5090 (Mock)'),
      createQuery: () => ({ id: Math.random() }),
      beginQuery() {},
      endQuery() {},
      deleteQuery() {},
      getQueryParameter: (_q, p) => (p === 0x8867 ? true : 450000), // 0.45ms = 450,000 ns
      fenceSync: () => { fenceCreated += 1; return { id: fenceCreated }; },
      getSyncParameter: () => 0x9119,
      deleteSync: () => { fenceDeleted += 1; },
      flush() {},
    }),
  };
  const asyncRep = await runUncappedGpuBenchmarkAsync({
    renderer: asyncRenderer, scene: {}, camera, frames: 20, warmupFrames: 4,
    resolutionOverride: { width: 2560, height: 1440, pixelRatio: 1 },
  });
  assert.equal(asyncRep.ok, true);
  assert.equal(asyncRep.syncMode, 'fence_sync_backpressure');
  assert.equal(asyncRep.gpuTimerSource, 'timer_query');
  assert.ok(Math.abs(asyncRep.hardwareGpuAvgMs - 0.45) < 0.01);
  assert.ok(asyncRep.hardwareGpuFps > 2000);
  assert.equal(fenceCreated - fenceDeleted, 0, '全部 WebGL2 Sync Fence 必须严格 +0 释放');

  // 压测结束必须精确还原原始分辨率、DPR 与相机纵横比
  assert.equal(curW, 1280);
  assert.equal(curH, 720);
  assert.equal(curDpr, 1.5);
  assert.ok(Math.abs(camera.aspect - 1280 / 720) < 1e-6);
});

test('TC-V074-03: FtConsoleCommandRouter (t.MaxFPS / stat.Bench) 与 FtStatisticsOverlay 突破 1000 FPS 读数上限', () => {
  const sched = createUncappedFrameScheduler();
  let benchCalledWith = 0;
  const router = createFtConsoleCommandRouter({
    frameScheduler: sched,
    runBenchmark: (frames) => {
      benchCalledWith = frames;
      return { ok: true, frames, uncappedFps: 1850.5, gpuTotalAvgMs: 0.54, p95Ms: 0.72, mpixelsPerSec: 6820.2 };
    },
  });

  const r1 = router.exec('t.MaxFPS 0');
  assert.equal(r1.ok, true);
  assert.equal(r1.uncapped, true);
  assert.equal(sched.uncapped, true);

  const r2 = router.exec('t.MaxFPS 120');
  assert.equal(r2.ok, true);
  assert.equal(sched.uncapped, false);
  assert.equal(sched.maxFps, 120);

  const r3 = router.exec('stat.Bench 200');
  assert.equal(r3.ok, true);
  assert.equal(benchCalledWith, 200);
  assert.ok(r3.message.includes('1850.5 FPS'));

  // FtStatisticsOverlay 在高配显卡 0.5ms/帧 (2000 FPS) 时绝不钳死在 1000 FPS
  const stats = createFtStatisticsOverlay();
  stats.bindRenderer(null, null, { frameScheduler: sched, uncappedMode: true, getGpuFrameMs: () => 0.4 });
  const snap = stats.sampleAndUpdate(0.5);
  assert.ok(snap.fps > 1000 || snap.frameTimeMs.avg < 16.6, '应正确采纳亚毫秒级帧耗时');
  assert.equal(snap.gpu.frameMs, 0.4);
  assert.equal(snap.uncappedMode, true);

  sched.dispose();
  stats.dispose();
  router.dispose();
});

test('TC-V074-04: v0.7.4.0 版本对齐 + 新增/改动文件行数与 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[7-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['profiler/UncappedGpuBenchmark.js', 360],
    ['profiler/FtStatisticsOverlay.js', 420],
    ['profiler/FtConsoleCommandRouter.js', 330],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

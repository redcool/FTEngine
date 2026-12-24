// StageR2CoreProfilerQuality.test.mjs — 决策 #54 Stage R2（FTEngine v0.1.1.0）引擎底座全量自动化硬门禁单测。
// 覆盖：
//   1. GraphicsCapabilityProbe 三级探测（WebGPU -> WebGL2 -> 中文不支持友好提示 + ?backend 覆盖）+ WEBGL_lose_context 失上下文重建（+0/+0 + graphics:context_restored 事件）；
//   2. core/ 基础设施：EngineEventBus 优先级与 dispose、FrameStageScheduler 9 阶段固定顺序与域耗时、SchemaMigration 链式升级与 localStorage 截断/损坏脏档恢复（护航 ft_rpg_save_v1）；
//   3. WorkerJobSystem 硬红线：零 SharedArrayBuffer 源码扫描 + Worker 脚本零 bare specifier（禁 'three'）+ Transferable 归还池 + 主线程回退 + AbortToken 取消；
//   4. AssetStreamingScheduler：P0~P3 优先级 + AbortToken + <=2.0ms 主线程 GPU 上传切片 + preferLod0Only 防 50 骨人形回退 LOD1 + --no-commercial 零 fetch 零 404 + 共享图集 LRU 引用计数保护；
//   5. profiler/ 完整 6 组零 GC window.__ftProfiler.getSnapshot()（schemaVersion: 2 + 同引用零分配 + 真 Canvas getBoundingClientRect()）；
//   6. quality/ 四档协同矩阵（含 interiorMinAmbientFloor 保护）+ 预分配零重建 DRS（2 轮 Low->Med->High->Ultra->Low + DRS 波动 rtRebuildCount===0 显存 +0/+0 + HUD 1.0x CSS 不受影响）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENGINE_EVENTS,
  FRAME_STAGES,
  STREAM_PRIORITIES,
  WORKER_MODES,
  createAbortToken,
  createAssetStreamingScheduler,
  createEngineEventBus,
  createFrameStageScheduler,
  createSchemaMigrator,
  createWorkerJobSystem,
  loadAndRecoverFromStorage,
  parseAndRecoverStoragePayload,
} from '../core/index.js';
import {
  FT_PROFILER_SCHEMA_VERSION,
  createFtProfiler,
} from '../profiler/index.js';
import {
  QUALITY_TIERS,
  createDynamicResolutionScaler,
  createQualityController,
  recommendQualityTier,
} from '../quality/index.js';
import {
  GRAPHICS_BACKENDS,
  UNSUPPORTED_DEVICE_USER_MESSAGE,
  attachContextLossHandlers,
  probeGraphicsCapabilities,
} from '../rendering/device/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('StageR2-1: GraphicsCapabilityProbe 三级探测、?backend 覆盖与失上下文恢复（+0/+0 + graphics:context_restored）', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  assert.ok(vp.length === 4 && (vp[0] > 0 || vp[1] > 1 || (vp[1] === 1 && vp[2] >= 1)), `package.json 版本应 >= 0.1.1.0，当前为 ${pkg.version}`);

  // 1) WebGPU 满足硬上限时优先选中 WebGPU
  const mockWebGpuNav = {
    gpu: {
      async requestAdapter() {
        return { limits: { maxStorageBuffersPerShaderStage: 8, maxTextureDimension3D: 256 } };
      },
    },
  };
  const gpuRes = await probeGraphicsCapabilities({ navigatorObj: mockWebGpuNav, locationSearch: '' });
  assert.equal(gpuRes.supported, true);
  assert.equal(gpuRes.backend, GRAPHICS_BACKENDS.WEBGPU);

  // 2) ?backend=webgl2 强制降级 WebGL2
  const forcedGl2 = await probeGraphicsCapabilities({
    navigatorObj: mockWebGpuNav,
    locationSearch: '?backend=webgl2',
    webgl2ProbeFn: () => ({ supported: true, limits: { maxTextureImageUnits: 16, maxTextureSize: 4096 }, hasLoseContextExtension: true }),
  });
  assert.equal(forcedGl2.supported, true);
  assert.equal(forcedGl2.backend, GRAPHICS_BACKENDS.WEBGL2);
  assert.equal(forcedGl2.overrideApplied, 'webgl2');

  // 3) WebGPU/WebGL2 均不可用时返回清晰中文不支持提示且零异常
  const unsup = await probeGraphicsCapabilities({
    navigatorObj: {},
    documentObj: null,
    webgl2ProbeFn: () => ({ supported: false, reason: 'no_webgl2' }),
  });
  assert.equal(unsup.supported, false);
  assert.equal(unsup.backend, GRAPHICS_BACKENDS.UNSUPPORTED);
  assert.equal(unsup.userMessage, UNSUPPORTED_DEVICE_USER_MESSAGE);

  // 4) WEBGL_lose_context 暂停提交 -> 恢复重建 +0/+0 -> 经 core/EngineEventBus 派发 graphics:context_restored
  const bus = createEngineEventBus();
  const profiler = createFtProfiler();
  const events = [];
  let warFogReloaded = 0;
  let vfxPoolReloaded = 0;

  bus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_LOST, (p) => events.push({ type: 'lost', p }));
  bus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, (p) => {
    events.push({ type: 'restored', p });
    if (p.reloadTargets.includes('WarFog')) warFogReloaded += 1;
    if (p.reloadTargets.includes('SharedVfxPool')) vfxPoolReloaded += 1;
  });

  let activeGpuGeos = 24;
  let activeGpuTexs = 12;
  let pausedDuringLoss = false;
  const recovery = attachContextLossHandlers({
    eventBus: bus,
    profiler,
    onContextLost: () => {
      pausedDuringLoss = recovery.submissionsPaused;
    },
    onRebuildResources: () => {
      // 原地释放旧引用并重建相同数量，净增严格 +0/+0
      const beforeG = activeGpuGeos;
      const beforeT = activeGpuTexs;
      activeGpuGeos = 24;
      activeGpuTexs = 12;
      return { geometriesDelta: activeGpuGeos - beforeG, texturesDelta: activeGpuTexs - beforeT };
    },
  });

  const diag = await recovery.simulateContextLossAndRestore({ restoreDelayMs: 5, useRealWebglExtension: false });
  assert.equal(pausedDuringLoss, true);
  assert.equal(diag.isContextLost, false);
  assert.equal(diag.submissionsPaused, false);
  assert.equal(diag.contextLostCount, 1);
  assert.equal(diag.contextRestoredCount, 1);
  assert.deepEqual(diag.lastRebuildDelta, { geometriesDelta: 0, texturesDelta: 0 });
  assert.equal(warFogReloaded, 1);
  assert.equal(vfxPoolReloaded, 1);
  assert.equal(events.length, 2);
  assert.equal(profiler.getSnapshot().contextLostCount, 1);
  assert.equal(profiler.getSnapshot().contextRestoredCount, 1);

  recovery.dispose();
  profiler.dispose();
  bus.dispose();
});

test('StageR2-2: core/ EngineEventBus + FrameStageScheduler 9 阶段顺序 + SchemaMigration 截断损坏脏档安全恢复', () => {
  // 1) EngineEventBus 优先级、once 与 dispose
  const bus = createEngineEventBus();
  const order = [];
  bus.on('evt:a', () => order.push('low'), { priority: 1 });
  bus.on('evt:a', () => order.push('high'), { priority: 10 });
  bus.once('evt:a', () => order.push('once_mid'), { priority: 5 });
  bus.emit('evt:a');
  bus.emit('evt:a');
  assert.deepEqual(order, ['high', 'once_mid', 'low', 'high', 'low']);
  bus.dispose();
  assert.equal(bus.listenerCount(), 0);

  // 2) FrameStageScheduler 严格按 9 阶段顺序执行并产出各域耗时
  const stageLog = [];
  let lastDomains = null;
  const scheduler = createFrameStageScheduler({
    onStageTimings: (_stages, domains) => {
      lastDomains = { ...domains };
    },
  });
  assert.deepEqual(FRAME_STAGES, ['input', 'fixed_physics', 'ai', 'animation', 'world', 'render_prep', 'render', 'ui', 'profiler']);
  for (const s of FRAME_STAGES) {
    scheduler.registerStageTask(s, () => stageLog.push(s));
  }
  const stepOut = scheduler.stepFrame(1 / 60);
  assert.deepEqual(stageLog, [...FRAME_STAGES]);
  assert.ok(stepOut.totalFrameMs >= 0);
  assert.ok(lastDomains && typeof lastDomains.physicsMs === 'number' && typeof lastDomains.renderMs === 'number');
  scheduler.dispose();

  // 3) SchemaMigration 链式升级 + localStorage 截断/损坏/缺字段恢复（护航 ft_rpg_save_v1）
  const migrator = createSchemaMigrator({ schemaId: 'ft_rpg_save', latestVersion: 3 })
    .registerStep(1, 2, (d) => ({ ...d, partyHp: Array.isArray(d.partyHp) ? d.partyHp : [100, 100], credits: Number(d.gold || 0) }))
    .registerStep(2, 3, (d) => ({ ...d, chapter: d.chapter || 'ch01_steel_village' }));

  const upgraded = parseAndRecoverStoragePayload(JSON.stringify({ schemaVersion: 1, gold: 450 }), {
    migrator,
    requiredFields: ['partyHp', 'credits', 'chapter'],
    fallbackFactory: () => ({ schemaVersion: 3, partyHp: [120, 120], credits: 0, chapter: 'ch01_steel_village' }),
  });
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.corrupted, false);
  assert.equal(upgraded.migrated, true);
  assert.equal(upgraded.data.schemaVersion, 3);
  assert.equal(upgraded.data.credits, 450);
  assert.equal(upgraded.data.chapter, 'ch01_steel_village');

  // 截断脏档 JSON 不抛异常，自动降级默认档并落盘 corrupt_backup
  const mockStoreData = new Map([['ft_rpg_save_v1', '{"schemaVersion":1,"gold":999,"partyHp":[100,']]);
  const mockStorage = {
    getItem: (k) => mockStoreData.get(k) ?? null,
    setItem: (k, v) => mockStoreData.set(k, v),
  };
  const recovered = loadAndRecoverFromStorage(mockStorage, 'ft_rpg_save_v1', {
    migrator,
    requiredFields: ['partyHp', 'credits', 'chapter'],
    fallbackFactory: () => ({ schemaVersion: 3, partyHp: [120, 120], credits: 50, chapter: 'ch01_steel_village' }),
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.corrupted, true);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.data.schemaVersion, 3);
  assert.equal(mockStoreData.has('ft_rpg_save_v1.corrupt_backup'), true);
});

test('StageR2-3: WorkerJobSystem 零 SAB / 禁 bare specifier 静态扫描 + Transferable 归还池 + 主线程回退 + AbortToken', async () => {
  // 1) 静态扫描规范 Module Worker 脚本（L0 真源 FTEngine/foundation 与 FTCommonTools 兼容壳）：零 SAB、严禁 bare specifier
  for (const wp of [
    path.resolve(ENGINE_ROOT, 'foundation', 'worker-job-system', 'WorkerJobPoolWorker.js'),
    path.resolve(ENGINE_ROOT, '..', 'FTCommonTools', 'worker-job-system', 'WorkerJobPoolWorker.js'),
  ]) {
    const workerSrc = fs.readFileSync(wp, 'utf8');
    assert.equal(/\bSharedArrayBuffer\b/.test(workerSrc), false, `Worker 脚本严禁依赖 SharedArrayBuffer: ${wp}`);
    assert.equal(/from\s+['"][^.\/]/.test(workerSrc), false, `Module Worker 严禁使用任何 bare specifier（如 three）: ${wp}`);
  }
  const sysSrc = fs.readFileSync(path.resolve(ENGINE_ROOT, 'foundation', 'worker-job-system', 'WorkerJobSystem.js'), 'utf8');
  assert.equal(/new\s+SharedArrayBuffer/.test(sysSrc), false, 'WorkerJobSystem 严禁创建 SharedArrayBuffer');

  // 2) Node 环境自动回退 main_fallback 并复用 Transferable ArrayBuffer 归还池
  const pool = createWorkerJobSystem({ maxWorkers: 2 });
  assert.equal(pool.getDiagnostics().workerMode, WORKER_MODES.MAIN_FALLBACK);
  assert.equal(pool.getDiagnostics().usesSharedArrayBuffer, false);

  const buf1 = pool.bufferPool.acquire(16);
  const f32 = new Float32Array(buf1);
  f32.set([1, 2, 3, 4]);
  const res = await pool.enqueue('sum_float32', { buffer: buf1 }, { transferables: [buf1] });
  assert.equal(res.sum, 10);
  assert.equal(res.count, 4);
  pool.bufferPool.release(res.returnedBuffer);
  const buf2 = pool.bufferPool.acquire(16);
  assert.equal(buf2, buf1, 'ArrayBuffer 归还池应零分配复用同一缓冲');

  // 3) AbortToken 取消在途/已中止任务并自动归还缓冲
  const token = createAbortToken();
  const bufAbort = pool.bufferPool.acquire(32);
  token.abort('chunk_unloaded');
  await assert.rejects(
    () => pool.enqueue('sum_float32', { buffer: bufAbort }, { transferables: [bufAbort], abortToken: token }),
    (err) => err?.aborted === true
  );
  assert.ok(pool.getDiagnostics().canceledJobs >= 1);
  assert.ok(pool.bufferPool.getStats().pooledBuffers >= 1);
  pool.dispose();
});

test('StageR2-4: AssetStreamingScheduler（P0~P3 / <=2.0ms 切片 / preferLod0Only / --no-commercial 零 404 / 共享图集引用计数保护）', async () => {
  const bus = createEngineEventBus();
  let budgetHits = 0;
  bus.on(ENGINE_EVENTS.STREAMING_BUDGET_HIT, () => {
    budgetHits += 1;
  });

  const scheduler = createAssetStreamingScheduler({
    eventBus: bus,
    maxMainThreadUploadMs: 2.0,
    maxCacheBytes: 1024,
    noCommercialMode: true,
  });

  // 1) --no-commercial 商业路径 0 网络请求、0 404 直出程序化回退，且 preferLod0Only 强锁 LOD0
  const heroRes = await scheduler.requestAsset({
    assetId: 'char_hero_50bone',
    url: '/shared-assets/characters/SK_Hero_50Bone.glb',
    lodLevel: 2,
    preferLod0Only: true,
    priority: STREAM_PRIORITIES.P0_CRITICAL,
  });
  assert.equal(heroRes.usedProceduralFallback, true);
  assert.equal(heroRes.lodLevel, 0, 'preferLod0Only 必须强制锁定 LOD0 保护 50 骨人形');
  assert.equal(scheduler.getDiagnostics().networkFetchCount, 0);

  // 2) 非商业程序化资产：P0 优先于 P3 上传，且单帧硬预算 <= 2.0ms 切片分帧上传
  scheduler.setNoCommercialMode(false);
  const uploadOrder = [];
  const pLow = scheduler
    .requestAsset({
      assetId: 'prop_far_rock',
      url: '/procedural/rock.bin',
      priority: STREAM_PRIORITIES.P3_BACKGROUND,
      estimatedBytes: 256,
      simulatedUploadMs: 1.2,
    })
    .then((r) => {
      uploadOrder.push(r.assetId);
      return r;
    });
  const pCrit = scheduler
    .requestAsset({
      assetId: 'atlas_shared_common',
      url: '/procedural/shared_atlas.bin',
      priority: STREAM_PRIORITIES.P0_CRITICAL,
      isSharedAtlas: true,
      estimatedBytes: 512,
      simulatedUploadMs: 1.2,
    })
    .then((r) => {
      uploadOrder.push(r.assetId);
      return r;
    });
  const pAbortToken = createAbortToken();
  const pCanceled = scheduler.requestAsset({
    assetId: 'prop_stale_chunk',
    url: '/procedural/stale.bin',
    priority: STREAM_PRIORITIES.P2_NORMAL,
    abortToken: pAbortToken,
  });

  // 等待 Worker 解码入主线程上传队列
  await new Promise((r) => setTimeout(r, 15));
  pAbortToken.abort('player_teleported');
  await assert.rejects(() => pCanceled, (err) => err?.aborted === true);

  // 第 1 帧 <=2.0ms 预算仅上传高优先级 P0（1.2ms），第 2 项 P3（1.2ms -> 总 2.4ms > 2.0ms）顺延至第 2 帧
  const frame1 = scheduler.processMainThreadUploadQueue(2.0);
  assert.equal(frame1.uploadedCount, 1);
  assert.equal(frame1.budgetHit, true);
  assert.ok(frame1.remainingQueue >= 1);
  assert.ok(budgetHits >= 1);

  const frame2 = scheduler.processMainThreadUploadQueue(2.0);
  assert.equal(frame2.uploadedCount, 1);
  assert.equal(frame2.remainingQueue, 0);

  await Promise.all([pCrit, pLow]);
  assert.deepEqual(uploadOrder, ['atlas_shared_common', 'prop_far_rock']);

  // 3) LRU 淘汰保护：atlas_shared_common refCount > 0 严禁被误淘汰；释放 prop_far_rock (refCount===0) 可正常淘汰
  scheduler.releaseAsset('prop_far_rock');
  const evicted = scheduler.evictLru(512);
  assert.ok(evicted >= 1);
  assert.ok(scheduler.getAssetEntry('atlas_shared_common'), 'refCount > 0 的共享公共图集严禁被 LRU 误卸载');
  assert.equal(scheduler.getAssetEntry('prop_far_rock'), null, 'refCount === 0 的冷资源应被 LRU 正常回收');

  scheduler.dispose();
  bus.dispose();
});

test('StageR2-5: profiler/ 完整 6 组零 GC window.__ftProfiler.getSnapshot()（schemaVersion: 2 + 真 Canvas getBoundingClientRect）', () => {
  const mockCanvas = {
    width: 1280,
    height: 766,
    getBoundingClientRect: () => ({ width: 1280, height: 766 }),
  };
  const mockWin = {};
  const profiler = createFtProfiler({ canvas: mockCanvas });
  profiler.attachToWindow(mockWin);

  assert.ok(mockWin.__ftProfiler);
  assert.equal(mockWin.__ftProfiler.schemaVersion, FT_PROFILER_SCHEMA_VERSION);
  assert.equal(FT_PROFILER_SCHEMA_VERSION, 2);

  for (let i = 0; i < 30; i += 1) {
    profiler.recordFrame(15.5 + (i % 4) * 0.6);
  }
  profiler.recordRenderStats({
    backend: 'webgl2',
    qualityPreset: 'high',
    drsScale: 0.9,
    resolutionScale: 0.9,
    drawCalls: 42,
    triangles: 68400,
    activeTextureUnits: 14,
    normalMrtMode: 'full',
    aaMode: 'taa',
    terrainTextureMode: 'splat4_orm',
  });
  profiler.recordMemory({ geometries: 18, textures: 9, programs: 6, textureSlotsUsed: 14 });
  profiler.markSoakBaseline();
  profiler.recordStreaming({ mainThreadUploadMs: 0.85, queuedJobs: 2, canceledJobs: 1, workerMode: 'main_fallback', activeChunks: 9 });
  profiler.recordOriginShift(3);
  profiler.recordAi({ activeCount: 24, lodBuckets: { near: 6, mid: 10, far: 8 }, activeTokenHolders: 2, maxTokens: 3, stuckRecoveries: 0, flowFieldRebuildMs: 0.42 });
  profiler.recordDomains({ physicsMs: 0.72, aiMs: 0.38, renderMs: 4.15, audioMs: 0.12, streamingMs: 0.85, workerQueueDepth: 2 });
  profiler.recordStability({ contextLostCount: 1, contextRestoredCount: 1, runtimeDomAllocations: 0, warningCount: 0, errorCount: 0 });
  profiler.recordExtension('suppressedOverheadInFogCount', 4);
  profiler.recordExtension('lastPlayerDitherOpacity', 0.65);

  const snapA = mockWin.__ftProfiler.getSnapshot();
  const snapB = mockWin.__ftProfiler.getSnapshot();
  assert.equal(snapA, snapB, 'getSnapshot() 必须零 GC 原地复用同一快照对象引用');
  assert.equal(snapA.schemaVersion, 2);

  // 逐组校验全部 6 组强契约字段
  assert.equal(snapA.backend, 'webgl2');
  assert.equal(snapA.qualityPreset, 'high');
  assert.equal(snapA.drsScale, 0.9);
  assert.ok(snapA.fps > 40 && snapA.frameTimeMs.p99 >= snapA.frameTimeMs.p95 && snapA.frameTimeMs.p95 >= snapA.frameTimeMs.avg);
  assert.equal(snapA.drawCalls, 42);
  assert.equal(snapA.activeTextureUnits, 14);
  assert.deepEqual(snapA.soakDelta, { geometriesDelta: 0, texturesDelta: 0 });
  assert.equal(snapA.viewport.cssW, 1280);
  assert.equal(snapA.viewport.cssH, 766);
  assert.equal(snapA.viewport.pixelMatch1to1, true);
  assert.equal(snapA.streaming.mainThreadUploadMs, 0.85);
  assert.equal(snapA.originShiftCount, 3);
  assert.equal(snapA.ai.activeTokenHolders, 2);
  assert.equal(snapA.domains.physicsMs, 0.72);
  assert.equal(snapA.contextRestoredCount, 1);
  assert.equal(snapA.runtimeDomAllocations, 0);
  assert.equal(snapA.extensions.suppressedOverheadInFogCount, 4);

  profiler.dispose();
  assert.equal(mockWin.__ftProfiler, undefined);
});

test('StageR2-6: quality/ 四档协同矩阵 + 预分配零重建 DRS（2 轮全切档 + DRS 波动 rtRebuildCount===0 显存 +0/+0 + HUD 1.0x 不受影响）', () => {
  const bus = createEngineEventBus();
  let rtCreateCount = 0;
  let rtDisposeCount = 0;

  const drs = createDynamicResolutionScaler({
    maxWidth: 1920,
    maxHeight: 1080,
    cssWidth: 1280,
    cssHeight: 800,
    hysteresisFrames: 3,
    stepSize: 0.05,
    eventBus: bus,
    renderTargetFactory: (w, h) => {
      rtCreateCount += 1;
      return {
        width: w,
        height: h,
        dispose() {
          rtDisposeCount += 1;
        },
      };
    },
  });

  const qc = createQualityController({
    initialTier: QUALITY_TIERS.LOW,
    eventBus: bus,
    drsScaler: drs,
  });

  assert.equal(recommendQualityTier({ isSteamDeck: true }), QUALITY_TIERS.MEDIUM);
  assert.equal(recommendQualityTier({ isMobile: true, maxTextureSize: 2048 }), QUALITY_TIERS.LOW);
  assert.equal(recommendQualityTier({ backend: 'webgpu', hardwareConcurrency: 12, maxTextureSize: 8192 }), QUALITY_TIERS.ULTRA);

  // 2 轮完整 Low -> Medium -> High -> Ultra -> Low 切档 + DRS 高压降采样与恢复波动
  const tiersCycle = [
    QUALITY_TIERS.LOW,
    QUALITY_TIERS.MEDIUM,
    QUALITY_TIERS.HIGH,
    QUALITY_TIERS.ULTRA,
    QUALITY_TIERS.LOW,
    QUALITY_TIERS.MEDIUM,
    QUALITY_TIERS.HIGH,
    QUALITY_TIERS.ULTRA,
    QUALITY_TIERS.LOW,
  ];
  for (const tier of tiersCycle) {
    const preset = qc.setTier(tier);
    assert.ok(preset.interiorMinAmbientFloor >= 0.14, `${tier} 档必须保护室内可读亮度下限`);
    // 模拟连续高负载触发 DRS 降频
    for (let f = 0; f < 4; f += 1) drs.updateFromFrameTime(24.0);
    // 模拟负载回落触发 DRS 回升
    for (let f = 0; f < 4; f += 1) drs.updateFromFrameTime(9.5);
  }

  const drsState = drs.getState();
  assert.equal(rtCreateCount, 1, 'DRS 必须一次性预分配上限 RT，绝不因切档/波动重建');
  assert.equal(rtDisposeCount, 0, '运行期切档/DRS 波动严禁 dispose RT');
  assert.equal(drsState.rtAllocationCount, 1);
  assert.equal(drsState.rtRebuildCount, 0);
  assert.ok(drsState.drsScale >= 0.75 && drsState.drsScale <= 1.0);
  assert.equal(drsState.hudLogicalViewport.cssWidth, 1280);
  assert.equal(drsState.hudLogicalViewport.cssHeight, 800);
  assert.equal(drsState.hudLogicalViewport.scale, 1.0);
  assert.equal(drsState.hudLogicalViewport.affectedByDrs, false, 'UI/HUD CSS 逻辑视口严禁受 DRS 缩放影响');

  drs.dispose();
  assert.equal(rtDisposeCount, 1, 'dispose() 应精准释放唯一预分配 RT 归零');
  assert.equal(drs.getState().activeRtCount, 0);
  qc.dispose();
  bus.dispose();
});

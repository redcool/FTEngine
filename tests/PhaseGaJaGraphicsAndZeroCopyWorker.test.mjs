// PhaseGaJaGraphicsAndZeroCopyWorker.test.mjs — 决策 #66 Wave 1（FTEngine v0.4.0.0）全量专项验收单测。
// 严格覆盖圆桌 M-20261214-GRAPHICS-JOBS 全部 7 条强制实施条款：
//   1. DAG 零循环下沉（rendering/common/Ktx2HeaderAndFormatGuard.js）+ 0 向上 ../ 重导出 + 全新建/修改文件 <=450L；
//   2. FTGraphics（Phase G-A）：renderBackend/computeBackend 诚实拆口、createFTGraphicsSync、r170 bindRenderTarget+Pass1 NoToneMapping、
//      vkFormat 同构守门+unpackAlignment=1+0 额外槽、0-VRAM 休眠 4 轮 +0/+0、幂等失上下文与 FtProfiler 内生 DC、Compute 合批与 Instanced/Indirect；
//   3. WorkerJobPoolWorker try/finally 100% 归还缓冲 + TransferableBufferPool 4MiB/32MiB 封顶 + Slab 防误 detach + 移动惰性 <=2 核 + --no-commercial；
//   4. P0-1 整包零拷贝 KTX2 解码（实跑 SharedAssets 全量 35 张 .ktx2，copiedBytes===0，4/4 LUT 16,384B，Worker 与 main_fallback 逐字节一致）；
//   5. P0-2 2.5D FlowField Ping-Pong 零拷贝 + 同帧 dirtyRect 合并 + originShiftEpoch/generationId 先归还后丢弃；
//   6. 跨仓只读验证 2 段子域 core/worker-jobs 与 rendering/graphics 闭包零膨胀与 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createEngineEventBus,
  ENGINE_EVENTS,
  createWorkerJobSystem,
  createAbortToken,
  createTransferableBufferPool,
  TRANSFERABLE_POOL_MAX_SINGLE_BYTES,
  TRANSFERABLE_POOL_MAX_TOTAL_BYTES,
} from '../core/index.js';
import { handleWorkerJobMessage } from '../core/WorkerJobPoolWorker.js';
import {
  assertOwnedZeroCopyView,
  createZeroCopyJobChannel,
  runKtx2WholeDecodeKernel,
  runFlowFieldSectorKernel,
} from '../core/worker-jobs/index.js';
import { createFtProfiler } from '../profiler/index.js';
import {
  KTX2_VK_FORMATS,
  SAFE_BLEND_INTENTS,
  estimateTextureVramBytes,
  guardKtx2TextureFormat,
  parseKtx2HeaderAndMetadata,
  resolveAstcBlockFromVkFormat,
} from '../rendering/common/index.js';
import {
  FT_GRAPHICS_VERSION,
  COMPUTE_BACKENDS,
  createFTGraphics,
  createFTGraphicsSync,
} from '../rendering/graphics/index.js';
import {
  buildRuntimeTestKtx2Buffer,
  createKtx2RuntimeTranscoder,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const SHARED_ASSETS_KTX2 = path.join(WORKSPACE_ROOT, 'SharedAssets', 'textures-ktx2');

function countLines(rel) {
  return fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
}

test('W1-1 [条款#2/#4]: KTX2 下沉 common 零循环 + 0 向上 ../ + 全文件 <=450L + v0.4.0.0 版本对齐', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[4-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);
  assert.equal(pkg.exports['./rendering/graphics'], './rendering/graphics/index.js');
  assert.equal(pkg.exports['./core/worker-jobs'], './core/worker-jobs/index.js');

  // 严格 0 向上 ../ 重导出
  const gfxIdx = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/graphics/index.js'), 'utf8');
  const jobIdx = fs.readFileSync(path.join(ENGINE_ROOT, 'core/worker-jobs/index.js'), 'utf8');
  assert.doesNotMatch(gfxIdx, /\.\.\//, 'rendering/graphics/index.js 严禁包含 ../');
  assert.doesNotMatch(jobIdx, /\.\.\//, 'core/worker-jobs/index.js 严禁包含 ../');

  // core/worker-jobs/* 全部文件严格 0 向上 ../ 依赖（DI 注入防拉爆 core/）
  for (const fname of ['index.js', 'Ktx2BinaryCodec.js', 'BuiltinComputeKernels.js', 'ZeroCopyJobChannel.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, 'core/worker-jobs', fname), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]\.\.\//, `core/worker-jobs/${fname} 严禁向上导入 ../`);
    assert.ok(countLines(`core/worker-jobs/${fname}`) <= 420, `core/worker-jobs/${fname} 须 <= 420L`);
  }

  // rendering/graphics/* 严禁导入任何上层渲染子域
  for (const fname of ['index.js', 'FtGraphicsContext.js', 'FtGraphicsTargetsAndPass.js', 'FtGraphicsResources.js', 'FtGraphicsComputeAndBatch.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/graphics', fname), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]\.\.\/(?:pbr|post-process|water|sky|terrain|foliage|box-render|vfx|meshlet|shadows|reflections|pipeline)\//);
    assert.ok(countLines(`rendering/graphics/${fname}`) <= 450, `rendering/graphics/${fname} 须 <= 450L`);
  }

  assert.ok(countLines('rendering/common/Ktx2HeaderAndFormatGuard.js') <= 450);
  assert.ok(countLines('rendering/pbr/Ktx2RuntimeTranscoder.js') <= 450);
  assert.ok(countLines('core/WorkerJobSystem.js') <= 450);
  assert.ok(countLines('core/WorkerJobPoolWorker.js') <= 450);

  // KTX2 守门工具在 common 可独立调用
  const g1 = guardKtx2TextureFormat({ sourceVkFormat: KTX2_VK_FORMATS.VK_FORMAT_R8G8B8A8_UNORM, targetFormat: 'bc7-rgba' });
  assert.equal(g1.effectiveCompressed, false);
  assert.equal(g1.sourceFormatMismatch, true);
  assert.equal(resolveAstcBlockFromVkFormat(KTX2_VK_FORMATS.VK_FORMAT_ASTC_6x6_UNORM_BLOCK), '6x6');
  assert.equal(estimateTextureVramBytes(256, 16, 'rgba8-unorm', 1, 1), 16384);
});

test('W1-2 [条款#3]: FTGraphics 双轨诚实拆口、同步工厂、r170 Subrect、0-VRAM 休眠、失上下文幂等与 Profiler 内生', async () => {
  // 模拟 Three.js WebGLRenderer + r170 shadowMap + DPR=2 + 真实 WebGPU Compute Adapter/Device
  let lastBoundTarget = null;
  const mockViewportLog = [];
  const mockRenderer = {
    isWebGLRenderer: true,
    toneMapping: 4, // ACESFilmic
    info: { render: { calls: 12, triangles: 4800 } },
    getPixelRatio: () => 2,
    setRenderTarget(rt) { lastBoundTarget = rt; },
    setViewport(x, y, w, h) { mockViewportLog.push(['vp', x, y, w, h]); },
    setScissor(x, y, w, h) { mockViewportLog.push(['sc', x, y, w, h]); },
    setScissorTest(flag) { mockViewportLog.push(['st', flag]); },
  };
  let disposedTargets = 0;
  let disposedTextures = 0;
  const mockTHREE = {
    NoToneMapping: 0,
    NormalBlending: 1,
    AdditiveBlending: 2,
    LinearFilter: 1006,
    NearestFilter: 1003,
    ClampToEdgeWrapping: 1001,
    HalfFloatType: 1016,
    UnsignedByteType: 1009,
    UnsignedIntType: 1012,
    DepthFormat: 1026,
    RedFormat: 1028,
    RGBAFormat: 1023,
    GLSL3: '300 es',
    DepthTexture: class { constructor(w, h) { this.w = w; this.h = h; } dispose() { disposedTextures += 1; } },
    WebGLRenderTarget: class {
      constructor(w, h) {
        this.width = w; this.height = h;
        this.viewport = { x: 0, y: 0, z: w, w: h, set(x, y, ww, hh) { this.x = x; this.y = y; this.z = ww; this.w = hh; } };
        this.scissor = { x: 0, y: 0, z: w, w: h, set(x, y, ww, hh) { this.x = x; this.y = y; this.z = ww; this.w = hh; } };
        this.scissorTest = false;
        this.texture = { generateMipmaps: true };
      }
      dispose() { disposedTargets += 1; }
    },
    DataTexture: class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; this.unpackAlignment = 4; } dispose() { disposedTextures += 1; } },
    DataArrayTexture: class { constructor(d, w, h, l) { this.data = d; this.width = w; this.height = h; this.depth = l; this.unpackAlignment = 4; } dispose() { disposedTextures += 1; } },
    ShaderMaterial: class { constructor(p) { Object.assign(this, p); } dispose() {} },
    InstancedMesh: class {
      constructor(g, m, c) { this.count = c; this.instanceMatrix = { array: new Float32Array(c * 16), needsUpdate: false, setUsage() {}, clearUpdateRanges() {}, addUpdateRange(o, n) { this.lastRange = [o, n]; } }; }
      dispose() {}
    },
  };

  let dispatchedWorkgroups = 0;
  let computePassesCreated = 0;
  const mockGpuDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
  };
  const mockEncoder = {
    beginComputePass() {
      computePassesCreated += 1;
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups(x, y, z) { dispatchedWorkgroups += x * y * z; },
        end() {},
      };
    },
  };
  const mockWebGpuNav = {
    gpu: {
      async requestAdapter() {
        return {
          limits: { maxStorageBuffersPerShaderStage: 8, maxTextureDimension3D: 256 },
          features: new Set(['texture-compression-bc']),
          async requestDevice() { return mockGpuDevice; },
        };
      },
    },
  };

  const bus = createEngineEventBus();
  const profiler = createFtProfiler();
  let lostEvents = 0;
  let restoredEvents = 0;
  bus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_LOST, () => { lostEvents += 1; });
  bus.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, () => { restoredEvents += 1; });

  // 1) 异步创建：传入 WebGLRenderer + 可用 WebGPU 时，renderBackend 必须诚实报 'webgl2'，computeBackend 报 'webgpu'
  const gfx = await createFTGraphics({
    THREE: mockTHREE,
    renderer: mockRenderer,
    navigatorObj: mockWebGpuNav,
    eventBus: bus,
    profiler,
    deviceProfile: { isMobile: true, isIos: true },
    maxWidth: 390,
    maxHeight: 844,
  });
  assert.equal(gfx.renderBackend, 'webgl2', '外部传 WebGLRenderer 时 renderBackend 必须诚实报 webgl2');
  assert.equal(gfx.computeBackend, COMPUTE_BACKENDS.WEBGPU);

  // 2) 同步工厂：零等待立即可用（兼容双游同步单测）
  const syncGfx = createFTGraphicsSync({ THREE: mockTHREE, renderer: mockRenderer });
  assert.equal(syncGfx.renderBackend, 'webgl2');
  assert.equal(syncGfx.computeBackend, COMPUTE_BACKENDS.CPU_FALLBACK);
  syncGfx.dispose();

  // 3) r170 离屏物理 subrect（390×844 × 0.75 = 292×633）+ Pass 1 NoToneMapping 托管与主屏逻辑视口恢复
  const rt = gfx.createRenderTarget({ id: 'scene_rt', width: 390, height: 844, depth: true, halfFloat: true });
  assert.equal(rt.hasDepthTexture, true);
  const subOut = {};
  gfx.computeTargetSubrectInto({ maxWidth: 390, maxHeight: 844, baseWidth: 390, baseHeight: 844, drsScale: 0.75 }, subOut);
  assert.deepEqual(subOut.viewport, { x: 0, y: 0, width: 292, height: 633 });

  const bindOut = {};
  gfx.bindRenderTarget(rt, { physicalWidth: 292, physicalHeight: 633, disableToneMapping: true }, bindOut);
  assert.equal(bindOut.appliedPhysicalSubrect, true);
  assert.equal(rt.threeTarget.viewport.z, 292);
  assert.equal(rt.threeTarget.viewport.w, 633);
  assert.equal(rt.threeTarget.scissorTest, true);
  assert.equal(mockRenderer.toneMapping, 0, 'Pass 1 应托管关闭 ToneMapping');
  assert.equal(lastBoundTarget, rt.threeTarget);

  gfx.bindRenderTarget(null, { logicalWidth: 390, logicalHeight: 844 }, bindOut);
  assert.equal(bindOut.isOffscreen, false);
  assert.equal(mockRenderer.toneMapping, 4, '切回主屏后必须自动恢复原 ToneMapping');
  assert.deepEqual(mockViewportLog[mockViewportLog.length - 2], ['vp', 0, 0, 390, 844]);

  // 4) 纹理 vkFormat 同构守门 + unpackAlignment=1 + 0 额外纹理槽 + 0 伤冷铁与移动禁硬件 AdditiveBlending
  const lutTex = gfx.createTexture2D({
    id: 'lut_strip', width: 256, height: 16, format: 'bc7-rgba',
    sourceVkFormat: KTX2_VK_FORMATS.VK_FORMAT_R8G8B8A8_UNORM, isLut: true,
  });
  assert.equal(lutTex.format, 'rgba8-unorm', 'RGBA8 源禁伪装压缩格式');
  assert.equal(lutTex.sourceFormatMismatch, true);
  assert.equal(lutTex.unpackAlignment, 1);
  assert.equal(lutTex.threeTexture.unpackAlignment, 1);

  const coldIron = gfx.resolveBlending(SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE);
  const mobSpark = gfx.resolveBlending(SAFE_BLEND_INTENTS.LOCAL_SPARK, { allowDesktopControlledAdditive: true });
  assert.equal(coldIron.hardwareAdditiveForbidden, true);
  assert.equal(coldIron.blending, mockTHREE.NormalBlending);
  assert.equal(mobSpark.hardwareAdditiveForbidden, true, '移动端必须硬禁硬件 AdditiveBlending');
  assert.equal(mobSpark.blending, mockTHREE.NormalBlending);

  const budget = gfx.recordPassTextureBudget({ forward: 14, water: 4, box: 3, post: 5 });
  assert.equal(budget.extraTextureSlotsUsed, 0);
  assert.equal(budget.withinLimit, true);

  // 5) 0-VRAM 休眠（suspendResource/resumeResource）+ 4 轮启停 +0/+0
  const baseVram = gfx.getTotalVramBytes();
  assert.ok(baseVram > 0);
  for (let round = 0; round < 4; round += 1) {
    gfx.suspendResource('lut_strip');
    rt.suspend();
    assert.equal(lutTex.vramBytes, 0);
    assert.equal(rt.vramBytes, 0);
    gfx.resumeResource('lut_strip');
    rt.resume();
    assert.equal(gfx.getTotalVramBytes(), baseVram);
  }

  // 6) 单 GPUComputePassEncoder 合批 + InstancedMesh 1-DC 脏区间提交
  gfx.beginComputeBatch(mockEncoder, 'test_batch');
  const c1 = gfx.dispatchCompute({ kernelId: 'k1', wgsl: '@compute @workgroup_size(64) fn main() {}', dispatchCount: 128 });
  const c2 = gfx.dispatchCompute({ kernelId: 'k2', wgsl: '@compute @workgroup_size(64) fn main() {}', dispatchCount: 64 });
  gfx.endComputeBatch();
  assert.equal(computePassesCreated, 1, '两次核派发必须合批在 1 个 GPUComputePassEncoder');
  assert.equal(c1.mode, 'webgpu');
  assert.equal(c1.batched, true);
  assert.equal(c2.batched, true);
  assert.equal(dispatchedWorkgroups, 3);

  const batch = gfx.createGeometryBatch({ id: 'squad_batch', geometry: {}, material: {}, maxInstances: 64 });
  batch.setInstanceMatrixRaw(5, new Float32Array(16).fill(1));
  batch.setInstanceMatrixRaw(8, new Float32Array(16).fill(1));
  const subSummary = gfx.submitBatch(batch);
  assert.equal(subSummary.drawCalls, 1);
  assert.equal(subSummary.dirtyOffset, 5);
  assert.equal(subSummary.dirtyCount, 4);

  // 7) 幂等失上下文 0->1 + 内生 DC 直写 FtProfiler + dispose 彻底清零
  gfx.simulateContextLost();
  gfx.simulateContextLost(); // 重复丢失保持幂等 1 次
  assert.equal(lostEvents, 1);
  gfx.simulateContextRestored();
  assert.equal(restoredEvents, 1);

  gfx.beginFrame();
  gfx.recordRenderPassStats({ phase: 'scene', rendererObj: mockRenderer });
  gfx.recordRenderPassStats({ phase: 'post', drawCalls: 4, triangles: 8 });
  gfx.endFrame();
  const snap = profiler.getSnapshot();
  assert.equal(snap.drawCalls, 16);
  assert.equal(snap.extensions.sceneDrawCalls, 12);
  assert.equal(snap.extensions.totalDrawCalls, 16);
  assert.equal(snap.extensions.sceneTriangles, 4800);

  gfx.dispose();
  assert.equal(gfx.getTotalVramBytes(), 0);
  assert.ok(disposedTargets >= 1 && disposedTextures >= 1);
});

test('W1-3 [条款#4]: Worker try/finally 100% 归还缓冲 + 4MiB/32MiB 封顶 + Slab 防误 detach + 移动惰性 <=2 + --no-commercial', async () => {
  // 1) WorkerJobPoolWorker try/finally：成功、抛错、非法任务 100% 归还输入 ArrayBuffer
  const bufErr = new ArrayBuffer(256);
  let errReply = null;
  let errTransfers = null;
  handleWorkerJobMessage({ jobId: 7, taskType: 'non_existent_kernel', payload: { buffer: bufErr } }, (rep, tr) => {
    errReply = rep;
    errTransfers = tr;
  });
  assert.equal(errReply.ok, false);
  assert.equal(errTransfers.length, 1);
  assert.equal(errTransfers[0], bufErr, '抛错路径必须在 finally 中 100% 归还输入 ArrayBuffer');

  // 2) TransferableBufferPool 4MiB 单块 & 32MiB 总池封顶
  assert.equal(TRANSFERABLE_POOL_MAX_SINGLE_BYTES, 4 * 1024 * 1024);
  assert.equal(TRANSFERABLE_POOL_MAX_TOTAL_BYTES, 32 * 1024 * 1024);
  const pool = createTransferableBufferPool();
  const hugeOceanFallback = new ArrayBuffer(21 * 1024 * 1024); // 21 MiB PC 64 帧海面 RGBA8
  assert.equal(pool.release(hugeOceanFallback), false, '> 4MiB 超大块不得驻留归还池');
  assert.equal(pool.getStats().oversizedRejectedCount, 1);
  assert.equal(pool.getStats().pooledBytes, 0);

  // 塞入 9 块 4 MiB：前 8 块（32 MiB）入池，第 9 块被总池上限拒绝
  for (let i = 0; i < 8; i += 1) {
    assert.equal(pool.release(new ArrayBuffer(4 * 1024 * 1024)), true);
  }
  assert.equal(pool.release(new ArrayBuffer(4 * 1024 * 1024)), false, '总池必须严格封顶 <= 32 MiB');
  assert.equal(pool.getStats().pooledBytes, 32 * 1024 * 1024);

  // 3) 共享大 slab subarray 强校验拒绝误 detach
  const slab = new ArrayBuffer(4096);
  const sub = new Float32Array(slab, 64, 16);
  assert.throws(() => assertOwnedZeroCopyView(sub, 'shared_slab_sub'), /共享大 slab/);
  assert.equal(assertOwnedZeroCopyView(new Float32Array(new ArrayBuffer(64))).byteLength, 64);

  // 4) 移动端惰性拉起且线程上限 <= 2 核
  const mobWorkerSys = createWorkerJobSystem({ isMobile: true, maxWorkers: 8 });
  const mobDiag = mobWorkerSys.getDiagnostics();
  assert.equal(mobDiag.isMobile, true);
  assert.equal(mobDiag.lazyStart, true);
  assert.equal(mobDiag.workersInitialized, false);
  assert.ok(mobDiag.maxWorkers <= 2, `移动端 Worker 上限必须 <= 2，实得 ${mobDiag.maxWorkers}`);

  // 5) --no-commercial 主线程前置硬短路绝不派 Worker 商业 URL
  const ch = createZeroCopyJobChannel({ workerJobSystem: mobWorkerSys, noCommercialMode: true });
  const shortRes = await ch.dispatchKtx2WholeDecode({
    rawKtx2Buffer: buildRuntimeTestKtx2Buffer({ width: 8, height: 8 }),
    assetUrl: '/shared-assets/textures-ktx2/ocean/ocean_64f.ktx2',
  });
  assert.equal(shortRes.shortCircuited, true);
  assert.equal(shortRes.usedProceduralFallback, true);
  assert.equal(ch.getDiagnostics().noCommercialShortCircuits, 1);
  assert.equal(mobWorkerSys.getDiagnostics().completedJobs, 0, '--no-commercial 绝不得派发 Worker');
  mobWorkerSys.dispose();
});

test('W1-4 [条款#5]: P0-1 整包零拷贝 KTX2 解码实跑 SharedAssets 全量 35 张 .ktx2（copiedBytes===0 + 4/4 LUT 16,384B）', async () => {
  const ktxFiles = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith('.ktx2')) ktxFiles.push(p);
    }
  }
  walk(SHARED_ASSETS_KTX2);
  assert.ok(ktxFiles.length >= 35, `预期至少 35 张 SharedAssets .ktx2，实得 ${ktxFiles.length}`);

  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const channel = createZeroCopyJobChannel({ workerJobSystem: workerSys, noCommercialMode: false });
  const pcTranscoder = createKtx2RuntimeTranscoder({
    capabilities: { bc7: true, bc5: true, astc: false, etc2: false },
    zeroCopyChannel: channel,
  });

  let lutCount = 0;
  let astcGuardedOnPc = 0;

  for (const absPath of ktxFiles) {
    const fileBytes = fs.readFileSync(absPath);
    // 拷贝一份独立 ArrayBuffer 模拟 fetch().arrayBuffer() 独占所有权输入
    const ownedBuf = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    const parsed = parseKtx2HeaderAndMetadata(ownedBuf);

    const res = await pcTranscoder.transcodeKtx2(ownedBuf);
    assert.equal(res.usedZeroCopyWholeDecode, true);
    assert.equal(res.copiedBytes, 0);
    assert.ok(res.packedLevelsBuf instanceof ArrayBuffer);
    assert.equal(res.levels.length, res.levelOffsets.length);

    // 验证与直接内核执行逐字节一致
    const directBuf = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    const direct = runKtx2WholeDecodeKernel({
      rawKtx2Buffer: directBuf,
      capabilities: { bc7: true, bc5: true, astc: false, etc2: false },
    }).value;
    assert.deepEqual(new Uint8Array(res.packedLevelsBuf), new Uint8Array(direct.packedLevelsBuf));

    if (absPath.includes(`${path.sep}luts${path.sep}`) || absPath.includes('/luts/')) {
      lutCount += 1;
      assert.equal(res.isBlockCompressed, false);
      assert.equal(res.levels[0].byteLength, 16384, `${path.basename(absPath)} 必须完整还原 16,384B RGBA8`);
      const lutBytes = res.levels[0].data;
      assert.notEqual(lutBytes[0], lutBytes[lutBytes.length - 4], 'ZLIB 解压后的 LUT 必须包含真实色阶而非灰块');
    }

    if (resolveAstcBlockFromVkFormat(parsed.vkFormat)) {
      astcGuardedOnPc += 1;
      assert.equal(res.isBlockCompressed, false, '原生 ASTC 在无 WASM PC 端严禁错拷为 BC7');
      assert.equal(res.sourceFormatMismatch, true);
    }

    // 归还缓冲池验证（>4MiB 自动跳过驻池）
    channel.releaseBufferSafely(res.packedLevelsBuf);
    channel.releaseBufferSafely(res.returnedRawBuffer);
  }

  assert.equal(lutCount, 4, '必须验证全部 4 张 LUT');
  assert.ok(astcGuardedOnPc >= 9, `必须拦截全部原生 ASTC，实测 ${astcGuardedOnPc}`);
  assert.equal(channel.getDiagnostics().copiedBytes, 0);
  workerSys.dispose();
});

test('W1-5 [条款#6]: P0-2 2.5D FlowField Ping-Pong 零拷贝 + 同帧 dirtyRect 合并 + 漂移/切场先还缓冲后丢弃', async () => {
  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const channel = createZeroCopyJobChannel({ workerJobSystem: workerSys });

  // 1) 同帧 3 颗油桶连爆合并为单次 dirtyRect
  channel.markFlowFieldDirtyRect(2, 3, 5, 6);
  channel.markFlowFieldDirtyRect(4, 1, 9, 4);
  channel.markFlowFieldDirtyRect(7, 5, 11, 10);
  assert.equal(channel.getDiagnostics().dirtyRectCoalescedCount, 2);

  // 2) 构造 16×16 扇区（中墙阻挡留通道），执行 20 轮 Ping-Pong O(1) 交换
  const pingPong = channel.createFlowFieldPingPong({ sectorId: 3, sectorCells: 16 });
  let firstCostBuf = null;

  for (let round = 0; round < 20; round += 1) {
    const costBuf = workerSys.bufferPool.acquire(16 * 16);
    if (round === 0) firstCostBuf = costBuf;
    const costView = new Uint8Array(costBuf);
    costView.fill(1);
    for (let z = 0; z < 14; z += 1) costView[z * 16 + 8] = 255; // 竖墙留 z=14,15 门洞

    const res = await pingPong.dispatchSectorRebuild({ costGridView: costView, goalLocalX: 14, goalLocalZ: 2 });
    assert.equal(res.swapped, true);
    assert.equal(res.copiedBytes, 0);
    assert.ok(res.reachableCells >= 240);
    if (round === 0) {
      assert.deepEqual(res.dirtyRect, { minX: 2, minZ: 1, maxX: 11, maxZ: 10, mergedCount: 3 });
    }
    // 校验墙左侧 (2,2) 方向向量必须非零且单位长度
    const idx = (2 * 16 + 2) * 2;
    const len = Math.hypot(pingPong.frontView[idx], pingPong.frontView[idx + 1]);
    assert.ok(Math.abs(len - 1.0) < 1e-4, `FlowField 向量须归一化，实得 ${len}`);
    channel.releaseBufferSafely(res.returnedCostBuf);
  }

  assert.equal(pingPong.swapCount, 20);
  assert.ok(firstCostBuf instanceof ArrayBuffer);
  assert.ok(channel.getDiagnostics().poolReuseRate >= 0.85, `缓冲池复用率应高，实得 ${channel.getDiagnostics().poolReuseRate}`);

  // 3) 模拟异步在途时发生 ±100m 漂移：过期回包必须先归还 ArrayBuffer 再丢弃
  let pendingResolve = null;
  const mockAsyncWorkerSys = {
    bufferPool: createTransferableBufferPool(),
    getDiagnostics: () => ({ workerMode: 'main_fallback' }),
    enqueue(taskType, payload) {
      return new Promise((resolve) => {
        pendingResolve = () => resolve(runFlowFieldSectorKernel(payload).value);
      });
    },
  };
  const ch2 = createZeroCopyJobChannel({ workerJobSystem: mockAsyncWorkerSys });
  const costBuf2 = mockAsyncWorkerSys.bufferPool.acquire(16 * 16);
  const flowBuf2 = mockAsyncWorkerSys.bufferPool.acquire(16 * 16 * 8);
  new Uint8Array(costBuf2).fill(1);

  const inFlightPromise = ch2.dispatchZeroCopy({
    taskType: 'rebuild_flowfield_sector',
    payload: { sectorId: 1, sectorCells: 16, costGridBuf: costBuf2, flowOutBuf: flowBuf2, goalLocalX: 8, goalLocalZ: 8 },
    buffers: [costBuf2, flowBuf2],
    guardEpoch: true,
  });
  // 在途期间发生 ±100m 原点漂移
  ch2.notifyOriginShift(100, 0, -100);
  pendingResolve();
  const staleRes = await inFlightPromise;
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.discarded, true);
  assert.equal(staleRes.buffersReturned, true);
  assert.equal(ch2.getDiagnostics().staleDiscards, 1);
  assert.equal(ch2.getDiagnostics().buffersReturnedOnDiscard, 2);
  assert.equal(mockAsyncWorkerSys.bufferPool.getStats().pooledBuffers, 2, '过期回包的 2 块缓冲必须已先归还池');

  pingPong.dispose();
  workerSys.dispose();
});

test('W1-6 [条款#4]: 跨仓只读验证 2 段子域 core/worker-jobs 与 rendering/graphics 闭包零冗余拉爆', async () => {
  const syncCorePath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'sync-ft-engine', 'SyncFtEngineCore.js');
  if (!fs.existsSync(syncCorePath)) return;
  const { resolveModuleDependencyClosure } = await import(`file:///${syncCorePath.replace(/\\/g, '/')}`);

  const jobClosure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['core/worker-jobs']);
  const jobMods = jobClosure.resolvedModules || jobClosure.modules || jobClosure;
  assert.ok(jobMods.includes('core/worker-jobs'));
  assert.equal(jobMods.includes('core'), false, 'core/worker-jobs 严禁反向拉入整座 core/');
  assert.equal(jobMods.includes('rendering'), false);
  assert.equal(jobMods.includes('editor'), false);

  const gfxClosure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['rendering/graphics']);
  const gfxMods = gfxClosure.resolvedModules || gfxClosure.modules || gfxClosure;
  assert.ok(gfxMods.includes('rendering/graphics'));
  assert.equal(gfxMods.includes('rendering/pbr'), false, 'rendering/graphics 严禁拉入 rendering/pbr');
  assert.equal(gfxMods.includes('rendering/post-process'), false);
  assert.equal(gfxMods.includes('rendering'), false);
  assert.equal(gfxMods.includes('editor'), false);
});

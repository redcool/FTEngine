// PhaseGcJcPipelineAndXpbdWorker.test.mjs — 决策 #66 Wave 3（FTEngine v0.4.2.0）专项单测：
//   W3-1: Phase G-C FtWorldRenderPipeline 原生 pipeline.graphics + attachGraphics 懒绑定 + 单次 0->1 失上下文 + 4 轮 +0/+0
//   W3-2: Phase J-C P2-5 XPBD/布料/融球 16B SoA 零拷贝 Ping-Pong + main_fallback 逐字节同源 + 漂移先还缓冲后丢弃 + 4 轮 +0/+0
//   W3-3: Phase J-C P2-5 WebGPU Compute (FTGraphics.dispatchCompute) ↔ WebGL2 Worker 双轨路由与 WGSL 契约
//   W3-4: SPEC-ENG-KISS-001 规模防膨胀 + v0.4.2.0 版本对齐 + 跨仓 2 段闭包零拉爆 + 0 KB 剥离与 Worker 裸说明符 0 违规

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENGINE_EVENTS, createEngineEventBus } from '../core/EngineEventBus.js';
import { createTransferableBufferPool, createWorkerJobSystem } from '../core/WorkerJobSystem.js';
import { handleWorkerJobMessage } from '../core/WorkerJobPoolWorker.js';
import {
  WGSL_XPBD_ZERO_COPY_STEP_COMPUTE,
  XPBD_EXECUTION_TRACKS,
  XPBD_FORCE_MODES,
  XPBD_PARTICLE_MODE_FLAGS,
  XPBD_SOA_STRIDE_BYTES,
  createXpbdZeroCopyChannel,
  runXpbdParticleStepKernel,
  writeXpbdPositionsToInstancedMatrices,
} from '../core/worker-jobs/index.js';
import { FT_GRAPHICS_VERSION, createFTGraphicsSync } from '../rendering/graphics/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockCanvas() {
  const listeners = new Map();
  return {
    width: 1280,
    height: 800,
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
}

test('W3-1 [Phase G-C]: FtWorldRenderPipeline 原生 pipeline.graphics、attachGraphics 懒绑定、单次 0->1 失上下文与 4 轮 +0/+0', async () => {
  // 1) 缺省模式：自动构建同步 FTGraphics，且 canvas 上仅挂载唯一 webglcontextlost/restored 监听
  const canvas1 = createMockCanvas();
  const bus1 = createEngineEventBus();
  let restoredBroadcasts = 0;
  bus1.on(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, () => { restoredBroadcasts += 1; });

  const pipeDefault = createFtWorldRenderPipeline({
    canvas: canvas1,
    eventBus: bus1,
    viewportWidth: 390,
    viewportHeight: 844,
  });
  assert.ok(pipeDefault.graphics, '应原生暴露只读 pipeline.graphics');
  assert.equal(pipeDefault.graphics.renderBackend, 'webgl2');
  assert.equal(pipeDefault.postProcessComposer.graphics, pipeDefault.graphics, 'postProcessComposer 应共享同一 FTGraphics');
  assert.equal(pipeDefault.ssprPass.graphics, pipeDefault.graphics, 'ssprPass 应共享同一 FTGraphics');
  assert.equal(canvas1.listeners.get('webglcontextlost')?.size, 1, 'canvas 严禁重复挂载 webglcontextlost');
  assert.equal(canvas1.listeners.get('webglcontextrestored')?.size, 1, 'canvas 严禁重复挂载 webglcontextrestored');

  const restoreRes = await pipeDefault.contextRecovery.simulateContextLossAndRestore({
    restoreDelayMs: 5,
    useRealWebglExtension: false,
  });
  assert.equal(restoredBroadcasts, 1, '单次失上下文恢复应严格 0->1 广播一次');
  assert.equal(restoreRes.lastRebuildDelta.geometriesDelta, 0);
  assert.equal(restoreRes.lastRebuildDelta.texturesDelta, 0);
  assert.ok(pipeDefault.getDiagnostics().graphics, 'getDiagnostics 应包含 graphics 快照');

  // 2) attachGraphics 懒绑定：无缝切换到外部 FTGraphics 并同步透传到子通道
  const canvas2 = createMockCanvas();
  const extGfx = createFTGraphicsSync({ canvas: canvas2, preferredBackend: 'webgl2', maxWidth: 1280, maxHeight: 800 });
  const bound = pipeDefault.attachGraphics(extGfx);
  assert.equal(bound, extGfx);
  assert.equal(pipeDefault.graphics, extGfx);
  assert.equal(pipeDefault.postProcessComposer.graphics, extGfx);
  assert.equal(pipeDefault.ssprPass.graphics, extGfx);
  assert.equal(canvas1.listeners.get('webglcontextlost')?.size || 0, 0, '切走旧内部 FTGraphics 后旧 canvas 监听应彻底解绑');

  // 3) 4 轮创建/漂移/销毁循环，外部 graphics 不被误销毁且资源归零
  pipeDefault.applyOriginShift(100, 0, -100);
  assert.deepEqual(pipeDefault.getDiagnostics().totalOriginShift, [100, 0, -100]);
  pipeDefault.dispose();
  assert.equal(extGfx.getDiagnostics().disposed, false, '外部注入的 graphics 不应随 pipeline.dispose() 被误销毁');

  for (let r = 0; r < 4; r += 1) {
    const p = createFtWorldRenderPipeline({ graphics: extGfx, viewportWidth: 1280, viewportHeight: 800 });
    p.update(1 / 60, { playerPosition: [0, 1, 0], isInterior: r % 2 === 1 });
    p.dispose();
  }
  assert.equal(extGfx.getTotalVramBytes(), 0);
  extGfx.dispose();
  assert.equal(canvas2.listeners.get('webglcontextlost')?.size || 0, 0);
  bus1.dispose();
});

test('W3-2 [Phase J-C P2-5]: 16B SoA XPBD/布料/融球零拷贝 Ping-Pong、逐字节同源、漂移先还池后丢弃与 4 轮 +0/+0', async () => {
  assert.equal(XPBD_SOA_STRIDE_BYTES, 16);
  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const xpbd = createXpbdZeroCopyChannel({ workerJobSystem: workerSys, maxParticles: 512 });

  // 初始化 256 粒子（前 128 粒子为布料网格含钉死顶行 + 后 128 粒子为粘结融球）
  const seedInfo = xpbd.seedParticles(256, (pos, vel, count) => {
    for (let i = 0; i < count; i += 1) {
      const o4 = i * 4;
      if (i < 128) {
        const col = i % 16; const row = Math.floor(i / 16);
        const pinned = row === 0;
        pos[o4] = (col - 7.5) * 0.35;
        pos[o4 + 1] = 4.0 - row * 0.35;
        pos[o4 + 2] = 0;
        pos[o4 + 3] = pinned ? 0.0 : 1.0;
        vel[o4 + 3] = XPBD_PARTICLE_MODE_FLAGS.ACTIVE | XPBD_PARTICLE_MODE_FLAGS.CLOTH | (pinned ? XPBD_PARTICLE_MODE_FLAGS.PINNED : 0);
      } else {
        const k = i - 128;
        pos[o4] = 3.0 + ((k % 8) - 3.5) * 0.25;
        pos[o4 + 1] = 2.0 + Math.floor(k / 8) * 0.22;
        pos[o4 + 2] = ((k % 4) - 1.5) * 0.25;
        pos[o4 + 3] = 1.0;
        vel[o4 + 3] = XPBD_PARTICLE_MODE_FLAGS.ACTIVE | XPBD_PARTICLE_MODE_FLAGS.METABALL;
      }
    }
  });
  assert.equal(seedInfo.particleCount, 256);

  // 布料经纬距离约束
  const pairList = [];
  for (let r = 0; r < 8; r += 1) {
    for (let c = 0; c < 16; c += 1) {
      const id = r * 16 + c;
      if (c + 1 < 16) pairList.push(id, id + 1);
      if (r + 1 < 8) pairList.push(id, id + 16);
    }
  }
  const pairsBuf = workerSys.bufferPool.acquire(pairList.length * 4);
  const pairsView = new Uint32Array(pairsBuf, 0, pairList.length);
  pairsView.set(pairList);
  const cCount = xpbd.setDistanceConstraints(new Uint32Array(pairsBuf));
  assert.ok(cCount >= 200);

  // 备份初始态用于校验 Worker 消息分发器与直调 runXpbdParticleStepKernel 逐字节一致
  const posCopyA = xpbd.posInvMass.slice();
  const velCopyA = xpbd.velFlags.slice();
  const pairsCopyA = new Uint32Array(pairsBuf).slice();

  const stepRes = await xpbd.step({
    dt: 1 / 60, substeps: 2, wind: [2.5, 0, 1.2], metaballCohesion: 0.65,
    forceField: { x: 0, y: 2.0, z: 0, radius: 6.0, strength: 18.0, mode: XPBD_FORCE_MODES.EXPLOSION },
  });
  assert.equal(stepRes.stepped, true);
  assert.equal(stepRes.copiedBytes, 0);
  assert.ok(stepRes.solvedConstraints > 0);
  assert.ok(stepRes.kineticEnergy > 0);
  // 顶行 pinned 粒子位置应严格不动
  assert.equal(stepRes.posInvMass[1], 4.0);

  // 通过真实 handleWorkerJobMessage 路径复演同输入，验证与 main_fallback 逐字节一致 + try/finally 100% 归还缓冲
  let workerReply = null;
  let workerReturnedTransfers = null;
  handleWorkerJobMessage({
    jobId: 99,
    taskType: 'p2_xpbd_step',
    payload: {
      posInvMassBuf: posCopyA.buffer,
      velFlagsBuf: velCopyA.buffer,
      constraintsBuf: pairsCopyA.buffer,
      particleCount: 256,
      constraintCount: cCount,
      dt: 1 / 60, substeps: 2, wind: [2.5, 0, 1.2], metaballCohesion: 0.65,
      forceField: { x: 0, y: 2.0, z: 0, radius: 6.0, strength: 18.0, mode: XPBD_FORCE_MODES.EXPLOSION },
    },
  }, (reply, transfers) => {
    workerReply = reply;
    workerReturnedTransfers = transfers;
  });
  assert.equal(workerReply.ok, true);
  assert.equal(workerReturnedTransfers.length, 3, '应 100% 归还全部 3 块输入/输出 ArrayBuffer');
  assert.deepEqual(
    new Uint8Array(workerReply.value.posInvMassBuf, 0, 256 * 16),
    new Uint8Array(stepRes.posInvMass.buffer, 0, 256 * 16),
    'Worker 与 main_fallback 位置输出必须逐字节一致'
  );

  // 验证 0-GC 写入 1-DC InstancedMesh 矩阵数组
  const matrices = new Float32Array(256 * 16);
  const written = writeXpbdPositionsToInstancedMatrices(stepRes.posInvMass, matrices, 256, 0.25);
  assert.equal(written, 256);
  assert.equal(matrices[12], stepRes.posInvMass[0]);
  assert.equal(matrices[13], stepRes.posInvMass[1]);
  assert.equal(matrices[14], stepRes.posInvMass[2]);

  // 漂移在途过期丢弃：先归还缓冲到池，再丢弃结果
  let resolvePending = null;
  const mockSys = {
    bufferPool: createTransferableBufferPool(),
    getDiagnostics: () => ({ workerMode: 'main_fallback' }),
    enqueue: (_task, payload) => new Promise((r) => { resolvePending = () => r(runXpbdParticleStepKernel(payload).value); }),
  };
  const xpbdStale = createXpbdZeroCopyChannel({ workerJobSystem: mockSys, maxParticles: 64 });
  xpbdStale.seedParticles(32, (p) => { for (let i = 0; i < 32; i += 1) p[i * 4 + 3] = 1; });
  const inflight = xpbdStale.step({ dt: 1 / 60 });
  xpbdStale.notifyOriginShift(100, 0, -100);
  resolvePending();
  const staleOut = await inflight;
  assert.equal(staleOut.staleDiscarded, true);
  assert.equal(mockSys.bufferPool.getStats().pooledBuffers, 3, '过期包必须先将 3 块缓冲全部归还至缓冲池');
  xpbdStale.dispose();

  // 4 轮 suspend/resume 显存/缓冲池计数 +0/+0
  xpbd.suspend();
  const pooledBaseline = workerSys.bufferPool.getStats().pooledBuffers;
  for (let r = 0; r < 4; r += 1) {
    xpbd.resume();
    xpbd.suspend();
  }
  assert.equal(workerSys.bufferPool.getStats().pooledBuffers, pooledBaseline, '4 轮启停缓冲池净增必须严格 +0');

  xpbd.dispose();
  workerSys.dispose();
});

test('W3-3 [Phase J-C Dual-Track]: WebGPU Compute (FTGraphics.dispatchCompute) 与 WebGL2 Worker 双轨无缝并轨', async () => {
  assert.match(WGSL_XPBD_ZERO_COPY_STEP_COMPUTE, /@compute\s+@workgroup_size\(64\)/);
  assert.match(WGSL_XPBD_ZERO_COPY_STEP_COMPUTE, /fn\s+xpbdZeroCopyStepMain/);

  let computeCalls = 0;
  const mockWebGpuGfx = {
    renderBackend: 'webgl2',
    computeBackend: 'webgpu',
    dispatchCompute(opts) {
      computeCalls += 1;
      assert.equal(opts.kernelId, 'xpbd_16b_soa_step');
      assert.equal(opts.wgsl, WGSL_XPBD_ZERO_COPY_STEP_COMPUTE);
      assert.ok(opts.workgroups[0] >= 2);
      return { mode: 'webgpu_compute', fallbackResult: opts.cpuFallback() };
    },
  };

  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const xpbd = createXpbdZeroCopyChannel({ workerJobSystem: workerSys, graphics: mockWebGpuGfx, maxParticles: 128 });
  xpbd.seedParticles(128, (p) => { for (let i = 0; i < 128; i += 1) { p[i * 4 + 1] = 3.0; p[i * 4 + 3] = 1.0; } });

  const gpuRes = await xpbd.step({ dt: 1 / 60, substeps: 2 });
  assert.equal(gpuRes.stepped, true);
  assert.equal(gpuRes.executionTrack, XPBD_EXECUTION_TRACKS.WEBGPU_COMPUTE);
  assert.equal(computeCalls, 1);

  // 动态切换至 WebGL2 FTGraphics -> 自动降级至 Worker/MainFallback 轨零报错
  const gl2Gfx = createFTGraphicsSync({ preferredBackend: 'webgl2' });
  xpbd.attachGraphics(gl2Gfx);
  const wglRes = await xpbd.step({ dt: 1 / 60, substeps: 2 });
  assert.equal(wglRes.stepped, true);
  assert.equal(wglRes.executionTrack, XPBD_EXECUTION_TRACKS.MAIN_FALLBACK);
  assert.equal(xpbd.getDiagnostics().gpuComputeSteps, 1);
  assert.equal(xpbd.getDiagnostics().mainFallbackSteps, 1);

  xpbd.dispose();
  gl2Gfx.dispose();
  workerSys.dispose();
});

test('W3-4 [KISS & 跨仓 0 KB 剥离与 Worker 裸说明符审计]: v0.4.2.0 对齐、不撑胖旧核、2 段闭包零膨胀与正式包体检', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[4-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const countLines = (rel) => fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
  assert.ok(countLines('core/worker-jobs/XpbdParticleKernels.js') <= 420);
  assert.ok(countLines('core/worker-jobs/XpbdZeroCopyChannel.js') <= 300);
  assert.ok(countLines('core/worker-jobs/ZeroCopyJobChannel.js') <= 420);
  assert.ok(countLines('core/worker-jobs/SpatialAndCullingKernels.js') <= 420);
  assert.ok(countLines('rendering/pipeline/PipelineSubsystemFactory.js') <= 450);
  assert.ok(countLines('rendering/post-process/ThreePostProcessComposer.js') <= 450);

  // 严守 core/worker-jobs/ 全部文件 0 向上 ../ 导入
  const wjDir = path.join(ENGINE_ROOT, 'core', 'worker-jobs');
  for (const f of fs.readdirSync(wjDir)) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(wjDir, f), 'utf8');
    assert.equal(/\bfrom\s+['"]\.\.\//.test(src), false, `core/worker-jobs/${f} 严禁向上 ../ 导入`);
  }

  // 验证 1 页纸五行直连手册已随码归仓 FTEngine/docs/rendering/
  const guidePath = path.join(ENGINE_ROOT, 'docs', 'rendering', 'FTGraphics与WorkerJobs五行业务直连手册.md');
  assert.ok(fs.existsSync(guidePath), '缺少 FTEngine/docs/rendering/FTGraphics与WorkerJobs五行业务直连手册.md');

  // 跨仓只读调用 FTCommonTools v0.0.1.43：2 段子域闭包零拉爆 + WebBundlePackager/ReleaseBundleAuditor 0 KB 剥离与 Worker 裸说明符 0 违规
  const syncCorePath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'sync-ft-engine', 'SyncFtEngineCore.js');
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  if (fs.existsSync(syncCorePath) && fs.existsSync(packagerPath) && fs.existsSync(auditorPath)) {
    const { resolveModuleDependencyClosure } = await import(`file:///${syncCorePath.replace(/\\/g, '/')}`);
    const closure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['rendering/graphics', 'core/worker-jobs']);
    const mods = closure.resolvedModules || closure.modules || closure;
    assert.ok(mods.includes('rendering/graphics'));
    assert.ok(mods.includes('core/worker-jobs'));
    assert.equal(mods.includes('editor'), false);
    assert.equal(mods.includes('Plugins/rapier3d'), false);

    // 真实打包 + ReleaseBundleAuditor 离线体检（实证 editor/Plugins 严格 0 KB 剥离 + Worker 0 bare specifier）
    const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
    const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0420-release-'));
    try {
      const srcRoot = path.join(tmpRoot, 'game');
      const outRoot = path.join(tmpRoot, 'dist');
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'core', 'worker-jobs'), { recursive: true });
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'graphics'), { recursive: true });
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
      fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
      fs.writeFileSync(
        path.join(srcRoot, 'main.js'),
        "import { createWorkerJobSystem } from '@ft/common/worker-job-system/WorkerJobSystem.js';\nexport const sys = createWorkerJobSystem;\n"
      );
      for (const f of fs.readdirSync(wjDir)) {
        if (f.endsWith('.js')) fs.copyFileSync(path.join(wjDir, f), path.join(srcRoot, 'FTEngine', 'core', 'worker-jobs', f));
      }
      fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const devOnly = true;');
      fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'Rapier3dPluginAdapter.js'), 'export const pluginOnly = true;');

      await packageReleaseWebBundle({
        projectRootDirectory: srcRoot,
        outputDirectory: outRoot,
        engineRootDirectory: ENGINE_ROOT,
        commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
        shellConfig: {
          projectId: 'v0420-signoff',
          productName: 'FTEngine v0.4.2.0 Signoff',
          appIdentifier: 'com.feitu.v0420',
          version: '0.4.2.0',
          semverVersion: '0.4.2',
          commercialMode: 'no-commercial',
          entryHtml: 'index.html',
          runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
        },
      });
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')), false, '正式包 editor/ 必须 0 KB 剥离');
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins', 'rapier3d', 'Rapier3dPluginAdapter.js')), false, '正式包未声明 Plugins/ 必须 0 KB 剥离');
      assert.equal(
        fs.existsSync(path.join(outRoot, '_ft_engine', 'foundation', 'worker-job-system', 'WorkerJobPoolWorker.js'))
          || fs.existsSync(path.join(outRoot, '_ft_common', 'worker-job-system', 'WorkerJobPoolWorker.js')),
        true,
        '零拷贝闭包应自动打入规范 WorkerJobPoolWorker.js'
      );

      const report = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
      assert.equal(report.passed, true, `ReleaseBundleAuditor 体检应全绿: ${JSON.stringify(report.issues || report)}`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
});

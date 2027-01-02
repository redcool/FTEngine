// Decision193WaterWorkerFftPerformance.test.mjs — 决策 #193 Wave 1B FTWater 异步 Worker FFT 求解 + 默认 64² 高帧低热与零空跑单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FT_WATER_FFT_WORKER_SCHEMA, buildWaterFftWorkerSource, createFtWaterFftWorkerClient } from '../rendering/water/FtWaterFftWorkerClient.js';
import { FT_WATER2_TRACKS, createFtWater2DualTrackController, packLiveStockhamFftToRgba8Into } from '../rendering/water/FtWater2DualTrackController.js';
import { buildJonswapInitialSpectrumCpu } from '../rendering/water/OceanJonswapStockhamMath.js';
import { createPersistentFoamState } from '../rendering/water/FtWaterCrestFftUpgrades.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockAsyncWorkerHarness({ runRealWorkerMath = false } = {}) {
  const instances = [];
  let createdUrls = 0, revokedUrls = 0;
  const urlApi = {
    createObjectURL() { createdUrls += 1; return `blob:ftwater-${createdUrls}`; },
    revokeObjectURL() { revokedUrls += 1; },
  };
  const workerFactory = (_url, source) => {
    const inst = {
      posted: [], transfers: [], pendingSteps: [], terminated: false, onmessage: null, onerror: null,
      postMessage(msg, transferList = []) {
        this.posted.push(msg); this.transfers.push(transferList);
        if (runRealWorkerMath || msg.type === 'step') this.pendingSteps.push(msg);
      },
      terminate() { this.terminated = true; },
      flushOne(fillByte = 177) {
        const msg = this.pendingSteps.shift();
        if (!msg || this.terminated) return false;
        if (runRealWorkerMath) { this._sandboxSelf.onmessage?.({ data: msg }); return true; }
        const d = new Uint8Array(msg.dispBuffer), n = new Uint8Array(msg.normBuffer);
        d.fill(fillByte); n.fill(128);
        this.onmessage?.({
          data: { type: 'frame', seq: msg.seq, resolution: Math.round(Math.sqrt(d.byteLength / 12)), computeMs: 0.42, maxRange: [0.31, 0.77, 1.62], dispBuffer: d.buffer, normBuffer: n.buffer },
        });
        return true;
      },
    };
    if (runRealWorkerMath) {
      inst._sandboxSelf = { onmessage: null, postMessage(out) { inst.onmessage?.({ data: out }); } };
      new Function('self', source)(inst._sandboxSelf);
    }
    instances.push(inst);
    return inst;
  };
  return { instances, workerFactory, urlApi, getUrlCounts: () => ({ createdUrls, revokedUrls }) };
}

function createMockWebGpuDeviceCounter() {
  let dispatches = 0;
  return {
    get dispatches() { return dispatches; },
    createBuffer: () => ({ destroy() {} }), createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createSampler: () => ({}), createShaderModule: () => ({}), createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}), createComputePipeline: () => ({}), createBindGroup: () => ({}),
    queue: { writeBuffer() {}, writeTexture() {} },
    createCommandEncoder: () => ({ beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatches += 1; }, end() {} }) }),
  };
}

test('D193-01: FtWaterFftWorkerClient 乒乓 Transferable、in-flight 防积压节流、参数热重建与 4 轮 +0/+0', () => {
  const h = createMockAsyncWorkerHarness();
  const resBytes = 64 * 64 * 12;
  const gpuDisp = new Uint8Array(resBytes);
  const gpuNorm = new Uint8Array(resBytes);
  const gpuRange = new Float32Array(3);

  const client = createFtWaterFftWorkerClient({
    resolution: 64, windSpeed: 12, workerFactory: h.workerFactory, urlApi: h.urlApi,
  });
  assert.equal(client.schema, FT_WATER_FFT_WORKER_SCHEMA);
  assert.equal(client.isWorkerActive(), true);
  assert.equal(h.instances.length, 1);
  const w = h.instances[0];
  assert.equal(w.posted[0].type, 'init');

  // 连续触发 5 次 step，前 1 次派发并附带 2 个 Transferable ArrayBuffer，后 4 次因 in-flight 严格节流不堆积！
  const r0 = client.requestStep(0.1, 1 / 60, gpuDisp, gpuNorm, gpuRange);
  assert.equal(r0.dispatched, true);
  assert.equal(w.transfers[w.transfers.length - 1].length, 2, '必须以 Transferable 零拷贝传递双缓冲');
  for (let i = 0; i < 4; i += 1) {
    const ri = client.requestStep(0.12 + i * 0.016, 1 / 60, gpuDisp, gpuNorm, gpuRange);
    assert.equal(ri.inFlightSkipped, true);
  }
  assert.equal(w.pendingSteps.length, 1, 'in-flight 节流后 Worker 队列严禁堆积超过 1 帧');
  assert.equal(client.consumeDirtyFlag(), false, '新帧尚未回传时脏上传标志必须为 false');

  // Worker 回传一帧后安全写入 GPU 持久缓冲（绝不 detach 调用方缓冲）且仅置脏 1 次
  assert.equal(w.flushOne(213), true);
  assert.equal(gpuDisp.byteLength, resBytes, '主线程 GPU 绑定缓冲绝不可被 detach');
  assert.equal(gpuDisp[0], 213);
  assert.ok(Math.abs(gpuRange[1] - 0.77) < 1e-5);
  assert.equal(client.consumeDirtyFlag(), true);
  assert.equal(client.consumeDirtyFlag(), false);

  // 实时热更新风速、水深与分辨率 (64 -> 128)
  const pRes = client.setParams({ windSpeed: 18.5, waterDepthMeters: 4.0, resolution: 128 });
  assert.equal(pRes.rebuilt, true);
  assert.equal(pRes.resolutionChanged, true);
  assert.equal(client.getResolution(), 128);
  assert.equal(w.posted[w.posted.length - 1].type, 'params');
  assert.equal(w.posted[w.posted.length - 1].rebuildSpectrum, true);
  client.dispose();
  assert.equal(w.terminated, true);

  // 4 轮创建/销毁 Worker + Blob URL 严格 +0/+0 零残留
  const h4 = createMockAsyncWorkerHarness();
  for (let r = 0; r < 4; r += 1) {
    const c = createFtWaterFftWorkerClient({ resolution: 64, workerFactory: h4.workerFactory, urlApi: h4.urlApi });
    c.requestStep(0.1 * r, 1 / 60, gpuDisp, gpuNorm, gpuRange);
    c.dispose();
    assert.equal(c.isWorkerActive(), false);
  }
  assert.equal(h4.instances.every((inst) => inst.terminated), true);
  const urls = h4.getUrlCounts();
  assert.equal(urls.createdUrls, 4);
  assert.equal(urls.revokedUrls, 4);
});

test('D193-02: 内联 Blob Worker 真核求解 + Controller 默认 64² 120 帧主线程中位 < 1.0ms + WebGL2 零空跑 + Node 同步兜底', () => {
  // 1) 真实内联 Blob Worker 源码沙箱执行 + 与 CPU 同源数值 1:1 校验
  const realH = createMockAsyncWorkerHarness({ runRealWorkerMath: true });
  const rDisp = new Uint8Array(64 * 64 * 12), rNorm = new Uint8Array(64 * 64 * 12), rRange = new Float32Array(3);
  const realClient = createFtWaterFftWorkerClient({ resolution: 64, windSpeed: 15.0, workerFactory: realH.workerFactory, urlApi: realH.urlApi });
  realH.instances[0].flushOne(); // init
  realClient.requestStep(1.25, 1 / 60, rDisp, rNorm, rRange);
  realH.instances[0].flushOne(); // step
  const refSpec = buildJonswapInitialSpectrumCpu({ resolution: 64, windSpeed: 15.0 });
  const refDisp = new Uint8Array(64 * 64 * 12), refNorm = new Uint8Array(64 * 64 * 12), refRange = new Float32Array(3);
  packLiveStockhamFftToRgba8Into(refSpec, 1.25, 1.18, 0.78, refDisp, refNorm, refRange, { persistentFoamState: createPersistentFoamState(64, 3), dtSeconds: 1 / 60 });
  for (let c = 0; c < 3; c += 1) assert.ok(Math.abs(rRange[c] - refRange[c]) < 1e-4, `级联 ${c} Worker 与 CPU 参考波幅须 1:1 一致`);
  let maxByteDiff = 0;
  for (let i = 0; i < rDisp.length; i += 1) maxByteDiff = Math.max(maxByteDiff, Math.abs(rDisp[i] - refDisp[i]), Math.abs(rNorm[i] - refNorm[i]));
  assert.ok(maxByteDiff <= 1, `真实 Blob Worker 像素输出与 CPU 参考最大误差须 <=1 LSB，实得 ${maxByteDiff}`);
  realClient.dispose();

  // 2) FtWater2DualTrackController 默认 64² + 异步 Worker 连续 120 帧主线程耗时压测（中位 < 1.0ms！）
  const perfH = createMockAsyncWorkerHarness();
  const mockGpu = createMockWebGpuDeviceCounter();
  const ctrl = createFtWater2DualTrackController({
    noCommercial: true, preferredTrack: FT_WATER2_TRACKS.FFT_WEBGPU,
    webgpuDevice: mockGpu, webgpuConsumeFft: false, useWorkerFft: true, workerFactory: perfH.workerFactory,
  });
  assert.equal(ctrl.getDiagnostics().liveFftBridgeResolution, 64, '安全高帧默认分辨率必须为 64');
  assert.equal(ctrl.getDiagnostics().workerFftActive, true);

  // 首帧同步极速出图并标脏一次
  ctrl.update(1 / 60, 0, 0, mockGpu.createCommandEncoder());
  assert.equal(ctrl.consumeLiveFftDirtyFlag(), true);
  assert.equal(ctrl.consumeLiveFftDirtyFlag(), false);

  // 连续 120 帧异步推进（每 2 帧 Worker 回传 1 帧），统计主线程 update 耗时中位数
  const frameMs = [];
  for (let f = 0; f < 120; f += 1) {
    const t0 = performance.now();
    ctrl.update(1 / 60, f * 0.1, 0, mockGpu.createCommandEncoder());
    frameMs.push(performance.now() - t0);
    if ((f & 1) === 1) {
      perfH.instances[0].flushOne(140 + (f % 40));
      assert.equal(ctrl.consumeLiveFftDirtyFlag(), true, 'Worker 回传新帧后 consumeLiveFftDirtyFlag 须返回 true');
    } else {
      assert.equal(ctrl.consumeLiveFftDirtyFlag(), false, '无新帧到达时禁止重复触发 GPU 纹理上传');
    }
  }
  frameMs.sort((a, b) => a - b);
  const medianMs = frameMs[Math.floor(frameMs.length / 2)];
  const diag = ctrl.getDiagnostics();
  assert.ok(medianMs < 1.0, `异步 Worker 路径连续 120 帧主线程中位耗时须 < 1.0ms，实测 ${medianMs.toFixed(3)}ms`);
  assert.equal(mockGpu.dispatches, 0, 'WebGL2 未开启 WebGPU 消费链路时严禁白跑 webgpuFft.dispatch');
  assert.equal(diag.webgpuFftDispatchedFrames, 0);
  assert.ok(diag.webgpuFftSkippedIdleDispatches >= 121);
  assert.ok(diag.mainThreadFftMs < 1.0);

  // 显式开启 WebGPU 消费链路时恢复正常 dispatch
  ctrl.setWebGpuFftConsumeEnabled(true);
  ctrl.update(1 / 60, 0, 0, mockGpu.createCommandEncoder());
  assert.ok(mockGpu.dispatches > 0 && ctrl.getDiagnostics().webgpuFftDispatchedFrames === 1);
  ctrl.dispose();

  // 3) Node 无 Worker 环境自动同步兜底零回归
  const syncCtrl = createFtWater2DualTrackController({ noCommercial: true, preferredTrack: FT_WATER2_TRACKS.FFT_WEBGPU });
  assert.equal(syncCtrl.getDiagnostics().workerFftActive, false);
  syncCtrl.update(0.5, 0, 0);
  assert.equal(syncCtrl.consumeLiveFftDirtyFlag(), true);
  const s0 = syncCtrl.sampleSurfaceCpu(3.2, -4.7);
  assert.ok(Number.isFinite(s0.height) && Number.isFinite(s0.normal.y));
  syncCtrl.dispose();
});

test('D193-03: 源码行数预算、语法合法与双零代码卫生守门', () => {
  const srcWorker = buildWaterFftWorkerSource();
  assert.doesNotThrow(() => new Function('self', srcWorker), '内联 Blob Worker 源码必须是合法可执行 JS');

  const budgets = [
    ['rendering/water/FtWaterFftWorkerClient.js', 280, true],
    ['rendering/water/FtWater2DualTrackController.js', 340, true],
    ['tests/Decision193WaterWorkerFftPerformance.test.mjs', 240, false],
  ];
  for (const [rel, cap, noDomThree] of budgets) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 <=${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 禁止空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(txt), false, `${rel} 禁止盘符路径`);
    if (!rel.startsWith('tests/')) {
      assert.equal(/\.innerHTML\b/.test(txt), false, `${rel} 禁止 .innerHTML`);
      assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(txt), false, `${rel} 禁止 Emoji`);
    }
    if (noDomThree) {
      assert.equal(/\b(document|window)\./.test(txt), false, `${rel} 禁止强耦合 DOM`);
      assert.equal(/\bTHREE\./.test(txt), false, `${rel} 禁止裸 THREE 耦合`);
    }
  }
});

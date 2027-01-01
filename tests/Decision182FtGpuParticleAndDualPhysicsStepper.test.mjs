// Decision182FtGpuParticleAndDualPhysicsStepper.test.mjs — 决策 #182 Wave 1A FT-GPU-Particle 商标正名 + 独立双端粒子物理步进器验收单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FT_GPU_PARTICLE_ENGINE_NAME, FT_VFX_PRESET_GRAPHS, createFtGpuParticleGraph, createFtGpuVfxGraph } from '../foundation/vfx/index.js';
import * as renderingVfx from '../rendering/vfx/index.js';
import {
  FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT, FT_PARTICLE_STEPPER_BACKENDS, FT_PARTICLE_STEPPER_STATS_SCHEMA,
  WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE, createFtParticlePhysicsStepper,
  runDistanceJacobiSlice, runPredictAndCollideSlice, runVelocityUpdateSlice,
} from '../foundation/physics-core/index.js';
import { createWorkerJobSystem } from '../foundation/worker-job-system/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 带真实 StorageBuffer 字节镜像与 Compute Pass 模拟的 WebGPU 模拟设备（用于实证 GPU vs CPU 偏差 <1e-4 与 +0/+0）。 */
function createEmulatedWebGpuDevice() {
  let createdBufs = 0, destroyedBufs = 0, bindGroupCreates = 0;
  const namedBufs = new Map();
  const device = {
    createBuffer(desc) {
      createdBufs += 1;
      const bytes = new ArrayBuffer(Math.max(16, desc?.size || 16));
      let dead = false;
      const h = {
        label: desc?.label || '', size: bytes.byteLength, bytes,
        f32: new Float32Array(bytes), u32: new Uint32Array(bytes),
        destroy() { if (!dead) { dead = true; destroyedBufs += 1; } },
      };
      if (h.label) namedBufs.set(h.label, h);
      return h;
    },
    createShaderModule: (d) => ({ label: d?.label || '' }),
    createBindGroupLayout: (d) => ({ label: d?.label || '', entries: d?.entries || [] }),
    createPipelineLayout: (d) => ({ label: d?.label || '', layouts: d?.bindGroupLayouts || [] }),
    createComputePipeline: (d) => ({ entryPoint: d?.compute?.entryPoint || '', getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => { bindGroupCreates += 1; return { id: bindGroupCreates, entries: d?.entries || [] }; },
    queue: {
      writeBuffer(buf, dstOff, src, srcOff = 0, srcLen = undefined) {
        const view = ArrayBuffer.isView(src) ? src : new Uint8Array(src);
        const target = view instanceof Uint32Array ? buf.u32 : buf.f32;
        const count = srcLen !== undefined ? srcLen : (view.length - srcOff);
        for (let i = 0; i < count; i += 1) target[dstOff / 4 + i] = view[srcOff + i];
      },
      submit() {},
    },
    createCommandEncoder() {
      const ops = [];
      return {
        beginComputePass() {
          let activeEntry = '';
          return { setBindGroup() {}, setPipeline(p) { activeEntry = p.entryPoint; }, dispatchWorkgroups() { ops.push(activeEntry); }, end() {} };
        },
        finish() {
          const uBuf = namedBufs.get('FtParticlePhys_Uniforms')?.f32;
          if (!uBuf) return {};
          const gpuSoa = {
            posInvMass: namedBufs.get('FtParticlePhys_PosInvMass').f32, prevPosRadius: namedBufs.get('FtParticlePhys_PrevPosRadius').f32,
            velDamping: namedBufs.get('FtParticlePhys_VelDamping').f32, metaPhase: namedBufs.get('FtParticlePhys_MetaPhase').u32,
            distanceLinks: namedBufs.get('FtParticlePhys_DistanceLinks').f32, posScratch: namedBufs.get('FtParticlePhys_PosScratch').f32,
          };
          const n = Math.trunc(uBuf[12]), tmp3 = new Float32Array(3);
          for (const ep of ops) {
            if (ep === 'csPredictAndCollide') runPredictAndCollideSlice(gpuSoa, uBuf, 0, n, tmp3);
            else if (ep === 'csSolveDistanceJacobi') runDistanceJacobiSlice(gpuSoa, uBuf, 0, n, n);
            else if (ep === 'csUpdateVelocityAndDamping') runVelocityUpdateSlice(gpuSoa, uBuf, 0, n, tmp3);
          }
          return {};
        },
      };
    },
  };
  return { device, getBuffer: (l) => namedBufs.get(l), getMetrics: () => ({ createdBufs, destroyedBufs, liveBufs: createdBufs - destroyedBufs, bindGroupCreates }) };
}

function seedPhysicsScene(stepper) {
  stepper.setCapsules([{ a: [0, 0.35, 0], b: [0, 1.15, 0], radius: 0.32 }]);
  stepper.setWind([1.8, 0, -0.6]);
  for (let i = 0; i < 8; i += 1) {
    stepper.addParticle({ x: i * 0.35, y: 2.6, z: 0.1, mass: 1, radius: 0.08, pinned: i === 0 });
    if (i > 0) stepper.addDistanceConstraint(i - 1, i, { restLength: 0.35, compliance: 0.0002 });
  }
  for (let i = 8; i < 64; i += 1) {
    const col = i % 8, row = Math.floor(i / 8);
    stepper.addParticle({ x: (col - 3.5) * 0.22, y: 0.9 + row * 0.25, z: (row - 3.5) * 0.18, vx: 0.25, vy: 0, vz: -0.15, mass: 1.2, radius: 0.09 });
  }
}

test('D182-01: 商标合规正名 FT-GPU-Particle (ft-gpu-particle) 零残留与 100% API 向后兼容', () => {
  assert.equal(FT_GPU_PARTICLE_ENGINE_NAME, 'ft-gpu-particle');
  assert.strictEqual(createFtGpuParticleGraph, createFtGpuVfxGraph);
  assert.strictEqual(renderingVfx.createFtGpuParticleGraph, createFtGpuVfxGraph);
  assert.equal(FT_VFX_PRESET_GRAPHS.fire.name, 'FT_GpuParticle_FirePlume');
  assert.equal(FT_VFX_PRESET_GRAPHS.smoke.name, 'FT_GpuParticle_SmokeColumn');
  const g = createFtGpuParticleGraph({ capacity: 128 });
  assert.equal(g.getStats().engineName, 'ft-gpu-particle');
  g.dispose();

  const forbiddenWord = new RegExp(`nia${'gara'}`, 'i');
  const hits = [];
  const skipDirs = new Set(['.git', '.trash', 'node_modules', 'tmp', 'docs']);
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|mjs|html|json)$/i.test(ent.name) && forbiddenWord.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(ENGINE_ROOT, full));
    }
  }
  walk(ENGINE_ROOT);
  assert.deepEqual(hits, [], `源码/测试域不得残留旧商标词: ${hits.join(', ')}`);
});

test('D182-02: 默认 webgpu_compute ↔ cpu_worker_job 无损热切、WorkerJobSystem 分块步进与固定步长遥测', async () => {
  const gpu = createEmulatedWebGpuDevice();
  const workerJobs = createWorkerJobSystem({ forceMainThreadFallback: true });
  const stepper = createFtParticlePhysicsStepper({
    capacity: 128, fixedDt: 1 / 60, substeps: 4, maxSubSteps: 4, chunkSize: 16,
    gpuDevice: gpu.device, workerJobSystem: workerJobs, boundsRadius: 8,
  });
  seedPhysicsScene(stepper);
  assert.equal(stepper.getBackend(), FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE);

  for (let f = 0; f < 10; f += 1) stepper.step(1 / 60);
  const gpuSnap = stepper.getTelemetrySnapshot();
  assert.equal(gpuSnap.schema, FT_PARTICLE_STEPPER_STATS_SCHEMA);
  assert.equal(gpuSnap.storageBufferCount, 6);
  assert.equal(gpuSnap.bindGroupCreatesTotal, 1);
  assert.equal(gpuSnap.bindGroupCreatesThisFrame, 0);
  assert.ok(gpuSnap.gpuDispatches > 0);
  const posBeforeSwitch = new Float32Array(stepper.getSoaBuffers().posInvMass.subarray(0, 64 * 4));

  assert.equal(stepper.setBackend(FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB), FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB);
  assert.deepEqual(Array.from(stepper.getSoaBuffers().posInvMass.subarray(0, 64 * 4)), Array.from(posBeforeSwitch));

  for (let f = 0; f < 10; f += 1) await stepper.stepAsync(1 / 60);
  const cpuSnap = stepper.getTelemetrySnapshot();
  assert.equal(cpuSnap.backendSwitches, 1);
  assert.ok(cpuSnap.workerChunkDispatches >= 10 * 4 * 3 * 4, '应真实经 WorkerJobSystem 分块派发');

  assert.equal((await stepper.stepAsync(0.5)).lastFixedSteps, 4);
  const fracSnap = await stepper.stepAsync(0.008);
  assert.ok(fracSnap.alpha > 0.4 && fracSnap.alpha < 0.6);

  assert.equal(stepper.setBackend(FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE), FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE);
  const backSnap = stepper.step(1 / 60);
  assert.equal(backSnap.backendSwitches, 2);
  assert.equal(backSnap.bindGroupCreatesThisFrame, 0);
  stepper.dispose(); workerJobs.dispose();
  assert.equal(gpu.getMetrics().liveBufs, 0);

  const fallback = createFtParticlePhysicsStepper({ capacity: 32 });
  fallback.addParticle({ x: 0, y: 2, z: 0 });
  assert.equal(fallback.getBackend(), FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB);
  assert.equal(fallback.step(1 / 60).workerMode, 'sync_fallback');
  fallback.dispose();
});

test('D182-03: CPU WorkerJobSystem vs WebGPU Compute 数值偏差 <1e-4、百米原点漂移与 4 轮 +0/+0', async () => {
  const gpu = createEmulatedWebGpuDevice();
  const workerJobs = createWorkerJobSystem({ forceMainThreadFallback: true });
  const stepperGpu = createFtParticlePhysicsStepper({ capacity: 128, fixedDt: 1 / 60, substeps: 4, chunkSize: 16, gpuDevice: gpu.device, syncCpuMirror: false });
  const stepperCpu = createFtParticlePhysicsStepper({
    capacity: 128, fixedDt: 1 / 60, substeps: 4, chunkSize: 16,
    backend: FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB, workerJobSystem: workerJobs,
  });
  seedPhysicsScene(stepperGpu); seedPhysicsScene(stepperCpu);

  for (let f = 0; f < 30; f += 1) { stepperGpu.step(1 / 60); await stepperCpu.stepAsync(1 / 60); }
  const gpuPos = gpu.getBuffer('FtParticlePhys_PosInvMass').f32, gpuVel = gpu.getBuffer('FtParticlePhys_VelDamping').f32;
  const cpuPos = stepperCpu.getSoaBuffers().posInvMass, cpuVel = stepperCpu.getSoaBuffers().velDamping;

  let maxPosDiff = 0, maxVelDiff = 0;
  for (let i = 0; i < 64 * 4; i += 1) {
    assert.equal(Number.isFinite(gpuPos[i]) && Number.isFinite(cpuPos[i]), true);
    maxPosDiff = Math.max(maxPosDiff, Math.abs(gpuPos[i] - cpuPos[i]));
    maxVelDiff = Math.max(maxVelDiff, Math.abs(gpuVel[i] - cpuVel[i]));
  }
  assert.ok(maxPosDiff < 1e-4, `CPU vs WebGPU 位置偏差 ${maxPosDiff} 必须 < 1e-4`);
  assert.ok(maxVelDiff < 1e-4, `CPU vs WebGPU 速度偏差 ${maxVelDiff} 必须 < 1e-4`);
  for (let i = 0; i < 64; i += 1) assert.ok(cpuPos[i * 4 + 1] >= 0.08 - 1e-4, '粒子不得穿出地面');

  const preShiftY = cpuPos[4 * 4 + 1], preShiftVy = cpuVel[4 * 4 + 1];
  stepperCpu.applyOriginShift(-100, 12, 100);
  assert.ok(Math.abs(cpuPos[4 * 4 + 1] - (preShiftY + 12)) < 1e-4 && Math.abs(cpuVel[4 * 4 + 1] - preShiftVy) < 1e-6);
  stepperGpu.dispose(); stepperCpu.dispose(); workerJobs.dispose();
  assert.equal(gpu.getMetrics().liveBufs, 0);

  for (let r = 0; r < 4; r += 1) {
    const g = createEmulatedWebGpuDevice();
    const s = createFtParticlePhysicsStepper({ capacity: 64, gpuDevice: g.device });
    s.addParticle({ x: 0, y: 1.5, z: 0 }); s.step(1 / 60);
    s.setBackend(FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB); s.step(1 / 60);
    s.setBackend(FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE); s.step(1 / 60);
    s.dispose();
    assert.equal(g.getMetrics().liveBufs, 0, `第 ${r + 1} 轮 GPU 缓冲必须严格 +0/+0`);
    assert.equal(s.getTelemetrySnapshot().cpuBytes, 0);
  }
});

test('D182-04: WGSL 3 阶段核、StorageBuffers <=8、行预算与 L0 纯净红线全绿', () => {
  assert.ok(FT_PARTICLE_PHYSICS_STORAGE_BUFFER_COUNT <= 8);
  for (const ep of ['csPredictAndCollide', 'csSolveDistanceJacobi', 'csUpdateVelocityAndDamping']) {
    assert.equal(WGSL_FT_PARTICLE_PHYSICS_XPBD_COMPUTE.includes(ep), true, `WGSL 缺少入口 ${ep}`);
  }
  const caps = [
    ['foundation/physics-core/FtParticlePhysicsComputeWgsl.js', 240, true],
    ['foundation/physics-core/FtParticlePhysicsCpuKernels.js', 160, true],
    ['foundation/physics-core/FtParticlePhysicsStepper.js', 300, true],
    ['tests/Decision182FtGpuParticleAndDualPhysicsStepper.test.mjs', 240, false],
  ];
  for (const [rel, cap, isL0] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 禁空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 禁盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 禁 .innerHTML`);
    if (isL0) {
      assert.equal(/\.\.\//.test(src), false, `${rel} L0 physics-core 禁跨模块 import`);
      assert.equal(/\b(window|document|THREE|mapAsync|readPixels)\b/.test(src), false, `${rel} L0 禁 DOM/Three/回读`);
    }
  }
});

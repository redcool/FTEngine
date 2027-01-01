// Decision183UnifiedParticlePhysicsRigidSoftCloth.test.mjs — 决策 #183 Wave 1A 统一粒子物理全形态（刚体/柔体/布料/水体浮力）双端核验收单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT,
  FT_PARTICLE_STEPPER_BACKENDS,
  WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE,
  createFtParticlePhysicsStepper,
  createXpbdParticleSolver,
  runDistanceJacobiSlice,
  runPredictAndCollideSlice,
  runRigidAndSoftBodiesSlice,
  runVelocityUpdateSlice,
} from '../foundation/physics-core/index.js';
import { createWorkerJobSystem } from '../foundation/worker-job-system/index.js';
import * as physicsGpu from '../physics-gpu/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 带全 8 槽 StorageBuffer 字节镜像与 4 阶段 Compute 模拟的 WebGPU 设备（实证全形态 GPU vs CPU 偏差 <1e-4 与 4 轮 +0/+0）。 */
function createFull4StageEmulatedGpuDevice() {
  let createdBufs = 0, destroyedBufs = 0, bindGroupCreates = 0;
  const namedBufs = new Map();
  const device = {
    createBuffer(desc) {
      createdBufs += 1;
      const bytes = new ArrayBuffer(Math.max(16, desc?.size || 16));
      let dead = false;
      const h = { label: desc?.label || '', size: bytes.byteLength, bytes, f32: new Float32Array(bytes), u32: new Uint32Array(bytes), destroy() { if (!dead) { dead = true; destroyedBufs += 1; } } };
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
            bodyRestAndMeta: namedBufs.get('FtParticlePhys_BodyRestAndMeta').f32, bodyStateData: namedBufs.get('FtParticlePhys_BodyStateData').f32,
          };
          const n = Math.trunc(uBuf[12]), bCount = Math.trunc(uBuf[25]), tmp3 = new Float32Array(3);
          for (const ep of ops) {
            if (ep === 'csPredictAndCollide') runPredictAndCollideSlice(gpuSoa, uBuf, 0, n, tmp3);
            else if (ep === 'csSolveDistanceJacobi') runDistanceJacobiSlice(gpuSoa, uBuf, 0, n, n);
            else if (ep === 'csSolveRigidAndSoftBodies') runRigidAndSoftBodiesSlice(gpuSoa, 0, bCount);
            else if (ep === 'csUpdateVelocityAndDamping') runVelocityUpdateSlice(gpuSoa, uBuf, 0, n, tmp3);
          }
          return {};
        },
      };
    },
  };
  return { device, getBuffer: (l) => namedBufs.get(l), getMetrics: () => ({ createdBufs, destroyedBufs, liveBufs: createdBufs - destroyedBufs, bindGroupCreates }) };
}

test('D183-01: Shape-Matching 粒子刚体箱体落水浮力稳定漂浮、水流漂移与刚体形态保真', () => {
  let samplerCalls = 0;
  const stepper = createFtParticlePhysicsStepper({ capacity: 128, fixedDt: 1 / 60, substeps: 4, groundY: -4.0 });
  stepper.setWaterCoupling({
    enabled: true, surfaceY: 1.0, buoyancyGain: 2.05, linearDrag: 2.2, quadraticDrag: 0.4,
    flowX: 1.8, flowZ: -0.35, waveAmp: 0.06, waveFreq: 0.5,
    sampler: (_x, _z, t) => { samplerCalls += 1; return { height: 1.0 + 0.03 * Math.sin(t), flowX: 1.8, flowZ: -0.35 }; },
  });
  const box = stepper.addRigidBoxCluster({ center: [0, 1.9, 0], halfExtents: [0.35, 0.35, 0.35], stiffness: 0.94, buoyant: true });
  assert.equal(box.count, 8);
  for (let f = 0; f < 120; f += 1) stepper.step(1 / 60);

  const soa = stepper.getSoaBuffers(), bs = soa.bodyStateData;
  const comX = bs[4], comY = bs[5], comZ = bs[6];
  assert.ok(samplerCalls >= 120, '水体采样回调应逐帧注入');
  assert.ok(comY >= 0.45 && comY <= 1.55, `刚体箱体应受浮力稳定漂浮于水面附近，实得 comY=${comY.toFixed(3)}`);
  assert.ok(comX > 0.35, `水流推力应推动漂浮刚体沿 +X 漂移，实得 comX=${comX.toFixed(3)}`);
  const restDiag = Math.hypot(0.35, 0.35, 0.35);
  for (const idx of box.indices) {
    const o = idx * 4, d = Math.hypot(soa.posInvMass[o] - comX, soa.posInvMass[o + 1] - comY, soa.posInvMass[o + 2] - comZ);
    assert.ok(Math.abs(d - restDiag) / restDiag < 0.08, `Shape-Matching 刚体角点距质心误差过大: ${d}`);
  }
  const qLen = Math.hypot(bs[8], bs[9], bs[10], bs[11]);
  assert.ok(Math.abs(qLen - 1.0) < 1e-3, `极分解四元数必须保持单位长度，实得 ${qLen}`);
  stepper.dispose();
});

test('D183-02: 体积保持柔体落地回弹/粘结断裂自愈 + 结构/剪切/弯曲布料迎风胶囊防穿模', () => {
  const stepper = createFtParticlePhysicsStepper({ capacity: 256, fixedDt: 1 / 60, substeps: 4, groundY: 0 });
  const soft = stepper.addSoftBodyCluster({ center: [0, 1.05, 0], radius: 0.45, volumeStiffness: 0.78, breakStrain: 1.85, healRadius: 0.75, buoyant: false });
  const soa = stepper.getSoaBuffers();
  for (const idx of soft.indices) soa.velDamping[idx * 4 + 1] = -4.2;
  for (let f = 0; f < 45; f += 1) stepper.step(1 / 60);
  const volRatio = soa.bodyStateData[soft.bodyId * 16 + 14];
  assert.ok(volRatio > 0.78 && volRatio < 1.25, `体积保持柔体触地后应回弹维持体积，实得 volRatio=${volRatio.toFixed(3)}`);

  // 验证柔体粘结键超应变断裂与靠拢自愈
  const p0 = soft.indices[0] * 4, p1 = soft.indices[1] * 4;
  const saved = [soa.posInvMass[p0], soa.posInvMass[p0 + 1], soa.posInvMass[p0 + 2]];
  soa.posInvMass[p0] = soa.posInvMass[p1] + 4.5;
  stepper.step(1 / 60);
  assert.ok(stepper.getTelemetrySnapshot().brokenBondEvents > 0, '超应变应触发粘结断裂');
  soa.posInvMass[p0] = saved[0]; soa.posInvMass[p0 + 1] = saved[1]; soa.posInvMass[p0 + 2] = saved[2];
  stepper.step(1 / 60);
  assert.ok(stepper.getTelemetrySnapshot().healedBondEvents > 0, '靠拢至 healRadius 内应触发粘结自愈');

  // 6×6 布料网格（结构+剪切+弯曲）迎强风撞击位于下摆后方的骨骼胶囊防穿模
  stepper.setWind([0, 0, 5.5]);
  stepper.setCapsules([{ a: [3.0, 1.05, 0.36], b: [3.0, 1.72, 0.36], radius: 0.26 }]);
  const cloth = stepper.addClothGrid({ cols: 6, rows: 6, spacing: 0.16, origin: [3.0, 2.15, 0], pinTopRow: true });
  assert.ok(cloth.constraintCount > 90, '布料网格应包含结构/剪切/2跳弯曲三类约束');
  for (let f = 0; f < 50; f += 1) stepper.step(1 / 60);
  for (const idx of cloth.indices) {
    const o = idx * 4, px = soa.posInvMass[o], py = soa.posInvMass[o + 1], pz = soa.posInvMass[o + 2];
    assert.equal(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz), true);
    const ty = Math.max(1.05, Math.min(1.72, py));
    const dist = Math.hypot(px - 3.0, py - ty, pz - 0.36);
    assert.ok(dist >= 0.26 + 0.06 - 1e-3, `布料粒子不得穿透骨骼胶囊，实得 dist=${dist.toFixed(4)}`);
  }
  stepper.dispose();
});

test('D183-03: 全 4 形态同场景 WebGPU Compute vs CPU WorkerJobSystem 偏差 <1e-4、8/8 StorageBuffers 与 4 轮 +0/+0', async () => {
  const buildUnifiedScene = (s) => {
    s.setWind([1.5, 0, 2.2]);
    s.setCapsules([{ a: [2.4, 0.9, 0.25], b: [2.4, 1.9, 0.25], radius: 0.26 }]);
    s.setWaterCoupling({ enabled: true, surfaceY: 0.85, buoyancyGain: 2.0, linearDrag: 2.0, quadraticDrag: 0.35, flowX: 1.4, flowZ: -0.25, waveAmp: 0.05, waveFreq: 0.6 });
    s.addRigidBoxCluster({ center: [0, 1.25, 0], halfExtents: [0.32, 0.32, 0.32], stiffness: 0.93, buoyant: true });
    s.addSoftBodyCluster({ center: [-2.0, 1.15, 0], radius: 0.42, volumeStiffness: 0.72, buoyant: true });
    s.addClothGrid({ cols: 5, rows: 5, spacing: 0.16, origin: [2.4, 2.0, 0], pinTopRow: true, buoyant: false });
  };
  const gpu = createFull4StageEmulatedGpuDevice();
  const workerJobs = createWorkerJobSystem({ forceMainThreadFallback: true });
  const stepperGpu = createFtParticlePhysicsStepper({ capacity: 128, fixedDt: 1 / 60, substeps: 4, chunkSize: 16, groundY: -2.0, gpuDevice: gpu.device, syncCpuMirror: false });
  const stepperCpu = createFtParticlePhysicsStepper({ capacity: 128, fixedDt: 1 / 60, substeps: 4, chunkSize: 16, groundY: -2.0, backend: FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB, workerJobSystem: workerJobs });
  buildUnifiedScene(stepperGpu); buildUnifiedScene(stepperCpu);

  for (let f = 0; f < 30; f += 1) { stepperGpu.step(1 / 60); await stepperCpu.stepAsync(1 / 60); }
  const gpuSnap = stepperGpu.getTelemetrySnapshot();
  assert.equal(gpuSnap.storageBufferCount, 8);
  assert.ok(gpuSnap.storageBufferCount <= FT_PARTICLE_EXTENDED_STORAGE_BUFFER_COUNT);
  assert.equal(gpuSnap.bindGroupCreatesTotal, 1);
  assert.equal(gpuSnap.bindGroupCreatesThisFrame, 0);

  const n = stepperCpu.getSoaBuffers().particleCount;
  const gpuPos = gpu.getBuffer('FtParticlePhys_PosInvMass').f32, gpuVel = gpu.getBuffer('FtParticlePhys_VelDamping').f32;
  const cpuPos = stepperCpu.getSoaBuffers().posInvMass, cpuVel = stepperCpu.getSoaBuffers().velDamping;
  let maxPosDiff = 0, maxVelDiff = 0;
  for (let i = 0; i < n * 4; i += 1) {
    assert.equal(Number.isFinite(gpuPos[i]) && Number.isFinite(cpuPos[i]), true);
    maxPosDiff = Math.max(maxPosDiff, Math.abs(gpuPos[i] - cpuPos[i]));
    maxVelDiff = Math.max(maxVelDiff, Math.abs(gpuVel[i] - cpuVel[i]));
  }
  assert.ok(maxPosDiff < 1e-4, `全形态 GPU vs CPU 位置偏差 ${maxPosDiff} 必须 < 1e-4`);
  assert.ok(maxVelDiff < 1e-4, `全形态 GPU vs CPU 速度偏差 ${maxVelDiff} 必须 < 1e-4`);
  stepperGpu.dispose(); stepperCpu.dispose(); workerJobs.dispose();
  assert.equal(gpu.getMetrics().liveBufs, 0);

  for (let r = 0; r < 4; r += 1) {
    const g = createFull4StageEmulatedGpuDevice();
    const s = createFtParticlePhysicsStepper({ capacity: 96, gpuDevice: g.device });
    buildUnifiedScene(s); s.step(1 / 60);
    s.setBackend(FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB); s.step(1 / 60);
    s.setBackend(FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE); s.step(1 / 60);
    s.dispose();
    assert.equal(g.getMetrics().liveBufs, 0, `第 ${r + 1} 轮 dispose 后 GPU 缓冲必须归零 (+0/+0)`);
    assert.equal(s.getTelemetrySnapshot().cpuBytes, 0);
  }
});

test('D183-04: XpbdParticleSolver 瘦身 <=320L 零回归、双端桥接与 L0 纪律红线全绿', () => {
  const xpbd = createXpbdParticleSolver({ maxParticles: 64, substeps: 3 });
  const dual = xpbd.createDualBackendStepper({ capacity: 64 });
  assert.equal(typeof dual.addRigidBoxCluster, 'function');
  assert.strictEqual(physicsGpu.createFtParticlePhysicsStepper, createFtParticlePhysicsStepper);
  dual.dispose();
  assert.equal(WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE.includes('csSolveRigidAndSoftBodies'), true);
  assert.equal(WGSL_FT_PARTICLE_BODY_SOLVE_COMPUTE.includes('ftExtractRotationQuat'), true);

  const caps = [
    ['foundation/physics-core/XpbdRotationAndShapeMath.js', 140, true],
    ['foundation/physics-core/XpbdFluidAndCollisionKernels.js', 240, true],
    ['foundation/physics-core/XpbdParticleSolver.js', 320, true],
    ['foundation/physics-core/FtParticlePhysicsBodyWgsl.js', 220, true],
    ['foundation/physics-core/FtParticlePhysicsBodyKernels.js', 220, true],
    ['foundation/physics-core/FtParticlePhysicsComputeWgsl.js', 240, true],
    ['foundation/physics-core/FtParticlePhysicsCpuKernels.js', 160, true],
    ['foundation/physics-core/FtParticlePhysicsStepper.js', 300, true],
    ['tests/Decision183UnifiedParticlePhysicsRigidSoftCloth.test.mjs', 240, false],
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

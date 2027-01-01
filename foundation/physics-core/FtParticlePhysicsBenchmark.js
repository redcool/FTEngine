// FtParticlePhysicsBenchmark.js — L0 统一粒子物理 1,024~10,000 粒子双端 Compute 吞吐压测核与探针（零 DOM/Three/跨模块 · <=195L）。
// 对 FtParticlePhysicsStepper 的 webgpu_compute 与 cpu_worker_job 执行完全同初始态混合四形态（刚体+柔体+布料+水体浮力粒子）对比压测，
// 输出标准 ft.physics.dual-benchmark/v1 报告（吞吐/帧耗/StorageBuffer<=8/稳态 0 BindGroup/数值偏差<1e-4/释放 +0/+0），供单测与真实 Dawn 浏览器 QA 复用。

import { createFtParticlePhysicsStepper, FT_PARTICLE_STEPPER_BACKENDS } from './FtParticlePhysicsStepper.js';

export const FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA = 'ft.physics.dual-benchmark/v1';

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const round4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;

/** 创建确定性 WebGPU Compute 探测桩设备（记录存活缓冲、BindGroup 创建、Workgroup 派发与上传字节，零外部依赖）。 */
export function createDeterministicWebGpuComputeProbeDevice() {
  let aliveBuffers = 0, totalBindGroups = 0, totalDispatches = 0, totalUploadBytes = 0, computePassCount = 0;
  const device = {
    createBuffer(desc) {
      aliveBuffers += 1;
      let destroyed = false;
      return {
        label: desc?.label || '', size: desc?.size || 0,
        destroy() { if (!destroyed) { destroyed = true; aliveBuffers -= 1; } },
      };
    },
    createShaderModule(desc) { return { kind: 'shader_module', label: desc?.label || '' }; },
    createBindGroupLayout(desc) { return { kind: 'bgl', label: desc?.label || '', entries: desc?.entries || [] }; },
    createPipelineLayout(desc) { return { kind: 'pl', label: desc?.label || '' }; },
    createComputePipeline(desc) { return { label: desc?.label || '', getBindGroupLayout: () => ({ kind: 'auto_bgl' }) }; },
    createBindGroup(desc) { totalBindGroups += 1; return { kind: 'bg', id: totalBindGroups, label: desc?.label || '' }; },
    createCommandEncoder() {
      return {
        beginComputePass() {
          computePassCount += 1;
          return {
            setPipeline() {}, setBindGroup() {},
            dispatchWorkgroups(x = 1, y = 1, z = 1) { totalDispatches += Math.max(0, x * y * z); },
            end() {},
          };
        },
        finish() { return { kind: 'cmd_buf' }; },
      };
    },
    queue: {
      writeBuffer(_buf, _off, data, dataOff = 0, size = undefined) {
        const elems = size !== undefined ? size : ((data?.length || 0) - dataOff);
        totalUploadBytes += Math.max(0, elems * (data?.BYTES_PER_ELEMENT || 1));
      },
      submit() {},
    },
  };
  return {
    device,
    getStats: () => ({ aliveBuffers, totalBindGroups, totalDispatches, totalUploadBytes, computePassCount }),
  };
}

/** 用完全确定性的混合四形态场景填充步进器（4 刚体箱 + 2 体积柔体 + 6×6 布料 + 水体浮力粒子队列）。 */
export function populateStandardMixedParticleScene(stepper, targetParticles = 1024) {
  const safeTarget = clamp(Math.trunc(Number(targetParticles) || 1024), 64, 32768);
  stepper.setWind([1.8, 0, -0.9]);
  stepper.setWaterCoupling({ enabled: true, surfaceY: 0.0, buoyancyGain: 2.0, linearDrag: 1.6, quadraticDrag: 0.25, flowX: 1.2, flowZ: 0.4, waveAmp: 0.12, waveFreq: 0.45 });
  stepper.setCapsules([{ a: [0, 0.2, 0], b: [0, 1.4, 0], radius: 0.45 }]);

  for (let i = 0; i < 4 && stepper.getTelemetrySnapshot().particleCount + 8 <= safeTarget; i += 1) {
    stepper.addRigidBoxCluster({ center: [-3.5 + i * 2.3, 0.15, -1.5], halfExtents: [0.35, 0.35, 0.35], buoyant: true });
  }
  for (let i = 0; i < 2 && stepper.getTelemetrySnapshot().particleCount + 14 <= safeTarget; i += 1) {
    stepper.addSoftBodyCluster({ center: [-1.6 + i * 3.2, 0.2, 2.0], radius: 0.5, buoyant: true });
  }
  if (stepper.getTelemetrySnapshot().particleCount + 36 <= safeTarget) {
    stepper.addClothGrid({ rows: 6, cols: 6, spacing: 0.22, origin: [-0.55, 2.4, 0], pinTopRow: true });
  }

  const remaining = Math.max(0, safeTarget - stepper.getTelemetrySnapshot().particleCount);
  const cols = Math.max(8, Math.ceil(Math.sqrt(remaining)));
  for (let k = 0; k < remaining; k += 1) {
    const gx = k % cols, gz = Math.floor(k / cols);
    const buoyant = (k & 1) === 0;
    stepper.addParticle({
      x: (gx - cols * 0.5) * 0.35,
      y: buoyant ? (-0.25 + (k % 5) * 0.08) : (0.5 + (k % 7) * 0.18),
      z: (gz - cols * 0.5) * 0.35,
      vx: ((k % 3) - 1) * 0.2, vy: 0, vz: (((k >> 2) % 3) - 1) * 0.15,
      mass: 1.0, radius: 0.12, buoyant,
    });
  }
  return stepper.getTelemetrySnapshot().particleCount;
}

/** 计算双端 SoA posInvMass 逐粒子三维欧氏偏差的最大值与均方根。 */
export function measureMaxSoaPositionDrift(posInvMassA, posInvMassB, particleCount) {
  let maxDrift = 0, sqSum = 0;
  for (let i = 0; i < particleCount; i += 1) {
    const o = i * 4;
    const dx = posInvMassA[o] - posInvMassB[o];
    const dy = posInvMassA[o + 1] - posInvMassB[o + 1];
    const dz = posInvMassA[o + 2] - posInvMassB[o + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d > maxDrift) maxDrift = d;
    sqSum += d * d;
  }
  return { maxDrift, rmsDrift: particleCount > 0 ? Math.sqrt(sqSum / particleCount) : 0 };
}

/** 运行 1,024 ~ 10,000 粒子规模的双端（WebGPU Compute vs CPU WorkerJob）吞吐、稳态 BindGroup 与数值一致性基准。 */
export async function runFtParticlePhysicsDualBenchmark({
  particleCounts = [1024, 4096, 10000],
  frames = 8,
  substeps = 2,
  chunkSize = 256,
  gpuDevice = null,
  workerJobSystem = null,
  maxAllowedDrift = 1e-4,
} = {}) {
  const safeFrames = clamp(Math.trunc(Number(frames) || 8), 2, 60);
  const safeSubsteps = clamp(Math.trunc(Number(substeps) || 2), 2, 6);
  const safeChunk = clamp(Math.trunc(Number(chunkSize) || 256), 16, 4096);
  const rows = [];

  for (let s = 0; s < particleCounts.length; s += 1) {
    const targetCount = clamp(Math.trunc(Number(particleCounts[s]) || 1024), 64, 32768);
    const ownedProbe = gpuDevice ? null : createDeterministicWebGpuComputeProbeDevice();
    const effDevice = gpuDevice || ownedProbe.device;
    const baseCfg = { capacity: targetCount, maxConstraints: Math.max(512, targetCount), substeps: safeSubsteps, chunkSize: safeChunk, groundY: -3.0 };

    const gpuStepper = createFtParticlePhysicsStepper({ ...baseCfg, backend: FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE, gpuDevice: effDevice, syncCpuMirror: true });
    const cpuStepper = createFtParticlePhysicsStepper({ ...baseCfg, backend: FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB, workerJobSystem });
    const actualCount = populateStandardMixedParticleScene(gpuStepper, targetCount);
    populateStandardMixedParticleScene(cpuStepper, targetCount);

    let steadyBgCreates = 0;
    const tGpu0 = nowMs();
    for (let f = 0; f < safeFrames; f += 1) {
      const snap = gpuStepper.step(1 / 60);
      if (f >= 1) steadyBgCreates += snap.bindGroupCreatesThisFrame;
    }
    const gpuTotalMs = Math.max(0.001, nowMs() - tGpu0);

    const tCpu0 = nowMs();
    for (let f = 0; f < safeFrames; f += 1) {
      await cpuStepper.stepAsync(1 / 60);
    }
    const cpuTotalMs = Math.max(0.001, nowMs() - tCpu0);

    const gpuSnap = gpuStepper.getTelemetrySnapshot();
    const cpuSnap = cpuStepper.getTelemetrySnapshot();
    const drift = measureMaxSoaPositionDrift(gpuStepper.getSoaBuffers().posInvMass, cpuStepper.getSoaBuffers().posInvMass, actualCount);

    gpuStepper.dispose();
    cpuStepper.dispose();
    const probeStats = ownedProbe ? ownedProbe.getStats() : null;
    const aliveBuffersAfterDispose = probeStats ? probeStats.aliveBuffers : 0;

    rows.push({
      particleCount: actualCount, frames: safeFrames, substeps: safeSubsteps,
      storageBufferCount: gpuSnap.storageBufferCount, withinStorageBudget: gpuSnap.storageBufferCount <= 8,
      steadyBindGroupCreates: steadyBgCreates,
      gpuAvgFrameMs: round4(gpuTotalMs / safeFrames),
      cpuAvgFrameMs: round4(cpuTotalMs / safeFrames),
      cpuParticlesPerSec: Math.round((actualCount * safeFrames) / (cpuTotalMs / 1000)),
      gpuDispatches: gpuSnap.gpuDispatches,
      workerChunkDispatches: cpuSnap.workerChunkDispatches,
      maxPositionDrift: drift.maxDrift, rmsPositionDrift: drift.rmsDrift,
      withinDriftTolerance: drift.maxDrift < maxAllowedDrift,
      aliveBuffersAfterDispose,
    });
  }

  const allWithinStorageBudget = rows.every((r) => r.withinStorageBudget);
  const allZeroSteadyBindGroups = rows.every((r) => r.steadyBindGroupCreates === 0);
  const allWithinNumericalDrift = rows.every((r) => r.withinDriftTolerance);
  const allZeroBufferLeaks = rows.every((r) => r.aliveBuffersAfterDispose === 0);
  const maxObservedDrift = rows.reduce((m, r) => Math.max(m, r.maxPositionDrift), 0);

  return {
    schema: FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA,
    usesRealGpuDevice: Boolean(gpuDevice),
    rows,
    summary: {
      scaleCount: rows.length,
      peakParticleCount: rows.reduce((m, r) => Math.max(m, r.particleCount), 0),
      maxObservedDrift,
      allWithinStorageBudget, allZeroSteadyBindGroups, allWithinNumericalDrift, allZeroBufferLeaks,
      verdict: (allWithinStorageBudget && allZeroSteadyBindGroups && allWithinNumericalDrift && allZeroBufferLeaks) ? 'PASS' : 'FAIL',
    },
  };
}

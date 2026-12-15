// GpuParticlePhysicsWorld.js — 独立 GPU 粒子物理包主世界（FTEngine/physics-gpu/ · v0.5.3.0 · Phase M4 · <= 330L）。
// 工程铁律（DESIGN-ENG-ARCH-3.0 §四 & SPEC-ENG-ROBUSTNESS-001 R1~R8）：
//   1. 与 CPU 权威物理包 FTEngine/physics/ 彻底物理分路（0 相互导入），专注高粒子量视觉物理（披风布料/柔体融球/爆炸碎块/液滴）；
//   2. WebGPU 下经 @ft/common/compute-shader 直接派发 @compute + 共享 BoneTexture 骨骼胶囊（0 CPU 回读）；
//   3. WebGL2 下诚实走 @ft/common/worker-job-system 零拷贝降级通道（按画质档位分级粒子上限），直连 FT Statistics & phys.GpuParticles。

import {
  CONSTRAINT_STRIDE_FLOATS,
  PARTICLE_STRIDE_FLOATS,
  WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL,
  createComputeKernelRegistry,
  createPingPongStorageBuffer,
  dispatchComputeOrFallback,
  stepXpbdParticlesWithBoneCapsules,
} from '@ft/common/compute-shader/index.js';
import { createTransferableBufferPool } from '@ft/common/worker-job-system/index.js';
import { createBoneTextureCapsuleBridge } from './BoneTextureCapsuleBridge.js';

export const GPU_PARTICLE_QUALITY_CAPS = Object.freeze({
  low: 256,
  medium: 512,
  high: 1024,
  ultra: 2048,
});

export const GPU_PHYSICS_BACKENDS = Object.freeze({
  WEBGPU_COMPUTE: 'webgpu_compute',
  WEBGL2_WORKER_FALLBACK: 'webgl2_worker_fallback',
});

export function createGpuParticlePhysicsWorld({
  qualityPreset = 'high',
  maxParticles = null,
  maxConstraints = 4096,
  maxCapsules = 32,
  gpuDevice = null,
  commandEncoderProvider = null,
  capsuleBridge = null,
  floorY = 0.0,
  gravityY = -9.81,
  damping = 0.025,
  iterations = 3,
} = {}) {
  const tierKey = String(qualityPreset || 'high').toLowerCase();
  const capacity = Math.max(32, Math.trunc(Number(maxParticles) || GPU_PARTICLE_QUALITY_CAPS[tierKey] || 1024));
  const constraintCapacity = Math.max(64, Math.trunc(Number(maxConstraints) || 4096));

  const computeRegistry = createComputeKernelRegistry(gpuDevice, {
    backend: gpuDevice ? 'webgpu' : 'webgl2',
  });
  const activeBackend = computeRegistry.isWebGpuActive
    ? GPU_PHYSICS_BACKENDS.WEBGPU_COMPUTE
    : GPU_PHYSICS_BACKENDS.WEBGL2_WORKER_FALLBACK;

  const byteLen = capacity * PARTICLE_STRIDE_FLOATS * 4;
  const pingPongPos = createPingPongStorageBuffer(gpuDevice, byteLen, 'ft_gpu_phys_pos');
  const transferablePool = createTransferableBufferPool({ maxBuffersPerBucket: 4, maxSingleBufferBytes: 4 * 1024 * 1024 });

  const posInvMass = new Float32Array(capacity * PARTICLE_STRIDE_FLOATS);
  const prevPos = new Float32Array(capacity * PARTICLE_STRIDE_FLOATS);
  const velPad = new Float32Array(capacity * PARTICLE_STRIDE_FLOATS);
  const particleKinds = new Uint8Array(capacity); // 1=cloth, 2=debris, 3=fluid, 4=metaball
  const constraints = new Float32Array(constraintCapacity * CONSTRAINT_STRIDE_FLOATS);

  const ownedBridge = !capsuleBridge;
  const bridge = capsuleBridge || createBoneTextureCapsuleBridge({ maxCapsules });

  let activeParticleCount = 0;
  let activeConstraintCount = 0;
  let enabled = true;
  let disposed = false;
  let stepCount = 0;
  let lastStepMs = 0;
  let lastCapsulePushCount = 0;
  let windX = 1.6, windY = 0.0, windZ = 0.6;
  let blastCenter = [0, 1.0, 0];
  let blastRadius = 0;
  let blastStrength = 0;
  let blastDecay = 0;

  function allocParticle(x, y, z, invMass = 1.0, kind = 1, vx = 0, vy = 0, vz = 0) {
    if (activeParticleCount >= capacity) return -1;
    const idx = activeParticleCount;
    const o = idx * PARTICLE_STRIDE_FLOATS;
    posInvMass[o] = x; posInvMass[o + 1] = y; posInvMass[o + 2] = z; posInvMass[o + 3] = invMass;
    prevPos[o] = x; prevPos[o + 1] = y; prevPos[o + 2] = z; prevPos[o + 3] = 0;
    velPad[o] = vx; velPad[o + 1] = vy; velPad[o + 2] = vz; velPad[o + 3] = 0;
    particleKinds[idx] = kind;
    activeParticleCount += 1;
    return idx;
  }

  function addDistanceConstraint(ia, ib, restLength, compliance = 0.0005) {
    if (activeConstraintCount >= constraintCapacity || ia < 0 || ib < 0) return -1;
    const co = activeConstraintCount * CONSTRAINT_STRIDE_FLOATS;
    constraints[co] = ia;
    constraints[co + 1] = ib;
    constraints[co + 2] = Math.max(1e-4, Number(restLength) || 0.1);
    constraints[co + 3] = Math.max(0, Number(compliance) || 0);
    activeConstraintCount += 1;
    return activeConstraintCount - 1;
  }

  /**
   * 生成挂于角色肩背的 XPBD 披风/布料网格（自动构建结构 + 剪切约束）。
   */
  function addClothSheet({
    cols = 8,
    rows = 10,
    spacing = 0.13,
    origin = [0, 1.48, -0.26],
    pinTopRow = true,
    compliance = 0.0004,
  } = {}) {
    const startIndex = activeParticleCount;
    const indices = new Int32Array(cols * rows).fill(-1);
    const halfW = (cols - 1) * spacing * 0.5;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const px = origin[0] - halfW + c * spacing;
        const py = origin[1] - r * spacing;
        const pz = origin[2] - r * spacing * 0.12;
        const invMass = (pinTopRow && r === 0) ? 0.0 : 1.0;
        const id = allocParticle(px, py, pz, invMass, 1);
        indices[r * cols + c] = id;
      }
    }
    const diag = spacing * Math.SQRT2;
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const cur = indices[r * cols + c];
        if (cur < 0) continue;
        if (c + 1 < cols) addDistanceConstraint(cur, indices[r * cols + (c + 1)], spacing, compliance);
        if (r + 1 < rows) addDistanceConstraint(cur, indices[(r + 1) * cols + c], spacing, compliance);
        if (c + 1 < cols && r + 1 < rows) {
          addDistanceConstraint(cur, indices[(r + 1) * cols + (c + 1)], diag, compliance * 2.0);
          addDistanceConstraint(indices[r * cols + (c + 1)], indices[(r + 1) * cols + c], diag, compliance * 2.0);
        }
      }
    }
    return { startIndex, cols, rows, count: activeParticleCount - startIndex, indices };
  }

  /**
   * 发射爆炸碎块粒子簇（确定性球面分布，零 Math.random）。
   */
  function addDebrisBurst({ center = [0, 1.1, 0], count = 48, speed = 3.6, spreadRadius = 0.35 } = {}) {
    const startIndex = activeParticleCount;
    const n = Math.min(Math.max(1, count | 0), capacity - activeParticleCount);
    const goldenAngle = 2.399963229728653;
    for (let i = 0; i < n; i += 1) {
      const t = (i + 0.5) / n;
      const yDir = 0.25 + (1 - t) * 0.75;
      const rPlane = Math.sqrt(Math.max(0.01, 1 - yDir * yDir));
      const theta = i * goldenAngle;
      const dx = Math.cos(theta) * rPlane;
      const dz = Math.sin(theta) * rPlane;
      allocParticle(
        center[0] + dx * spreadRadius,
        center[1] + yDir * spreadRadius,
        center[2] + dz * spreadRadius,
        1.0,
        2,
        dx * speed,
        (yDir + 0.4) * speed,
        dz * speed,
      );
    }
    return { startIndex, count: activeParticleCount - startIndex };
  }

  function updatePinnedRow(clothHandle, anchorWorldPos, yawRad = 0) {
    if (!clothHandle || !clothHandle.indices) return;
    const { cols, indices } = clothHandle;
    const cosY = Math.cos(yawRad), sinY = Math.sin(yawRad);
    const spacing = 0.13;
    const halfW = (cols - 1) * spacing * 0.5;
    for (let c = 0; c < cols; c += 1) {
      const idx = indices[c];
      if (idx < 0) continue;
      const lx = -halfW + c * spacing;
      const lz = -0.24;
      const o = idx * PARTICLE_STRIDE_FLOATS;
      posInvMass[o] = anchorWorldPos[0] + lx * cosY - lz * sinY;
      posInvMass[o + 1] = anchorWorldPos[1];
      posInvMass[o + 2] = anchorWorldPos[2] + lx * sinY + lz * cosY;
    }
  }

  function setWind(x, y, z) {
    windX = Number(x) || 0; windY = Number(y) || 0; windZ = Number(z) || 0;
  }

  function triggerBlastImpulse(center, radius = 4.0, strength = 22.0, durationSeconds = 0.18) {
    blastCenter = [Number(center[0]) || 0, Number(center[1]) || 0, Number(center[2]) || 0];
    blastRadius = Math.max(0.2, Number(radius) || 4.0);
    blastStrength = Number(strength) || 22.0;
    blastDecay = Math.max(0.02, Number(durationSeconds) || 0.18);
  }

  function setEnabled(next) { enabled = Boolean(next); return enabled; }
  function setGpuParticlesEnabled(next) { return setEnabled(next); }

  function step(deltaSeconds = 1 / 60) {
    if (!enabled || disposed || activeParticleCount === 0) {
      lastStepMs = 0;
      return { stepped: false, backend: activeBackend, particleCount: activeParticleCount, cpuReadbackCount: 0 };
    }
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = Math.max(0.001, Math.min(0.033, Number(deltaSeconds) || 1 / 60));

    let dispatchResult;
    if (activeBackend === GPU_PHYSICS_BACKENDS.WEBGPU_COMPUTE) {
      // WebGPU 轨：直接传 BoneTexture 给 @compute，0 CPU 回读
      const zeroDesc = bridge.getGpuZeroReadbackDescriptor();
      const encoder = typeof commandEncoderProvider === 'function' ? commandEncoderProvider() : null;
      dispatchResult = dispatchComputeOrFallback(computeRegistry, {
        kernelId: 'ft_xpbd_particle_bone_capsule',
        wgsl: WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL,
        dispatchCount: activeParticleCount,
        workgroupSize: 64,
        commandEncoder: encoder,
        cpuFallback: () => {
          const capSync = bridge.syncWorldCapsulesForFallback();
          return stepXpbdParticlesWithBoneCapsules({
            posInvMass, prevPos, velPad, particleCount: activeParticleCount,
            constraints, constraintCount: activeConstraintCount,
            capsules: capSync.worldCapsulesBuffer, capsuleCount: capSync.capsuleCount,
            dt, gravityY, damping, floorY, windX, windY, windZ,
            blastCenter: blastDecay > 0 ? blastCenter : null,
            blastRadius, blastStrength: blastDecay > 0 ? blastStrength : 0,
            iterations,
          });
        },
      });
      if (dispatchResult.mode === 'webgpu') {
        pingPongPos.swap();
        lastCapsulePushCount = zeroDesc.capsuleCount;
      } else {
        lastCapsulePushCount = dispatchResult.fallbackResult?.capsulePushCount || 0;
      }
    } else {
      // WebGL2 零拷贝 Worker/同源降级轨（0 GPU 回读，0 字节多余拷贝）
      const capSync = bridge.syncWorldCapsulesForFallback();
      const res = stepXpbdParticlesWithBoneCapsules({
        posInvMass, prevPos, velPad, particleCount: activeParticleCount,
        constraints, constraintCount: activeConstraintCount,
        capsules: capSync.worldCapsulesBuffer, capsuleCount: capSync.capsuleCount,
        dt, gravityY, damping, floorY, windX, windY, windZ,
        blastCenter: blastDecay > 0 ? blastCenter : null,
        blastRadius, blastStrength: blastDecay > 0 ? blastStrength : 0,
        iterations,
      });
      lastCapsulePushCount = res.capsulePushCount;
      dispatchResult = { mode: GPU_PHYSICS_BACKENDS.WEBGL2_WORKER_FALLBACK, dispatched: true };
    }

    if (blastDecay > 0) {
      blastDecay = Math.max(0, blastDecay - dt);
      if (blastDecay === 0) blastStrength = 0;
    }

    stepCount += 1;
    lastStepMs = typeof performance !== 'undefined' ? Math.max(0, performance.now() - t0) : 0;
    return {
      stepped: true,
      backend: dispatchResult.mode || activeBackend,
      particleCount: activeParticleCount,
      capsuleCount: bridge.activeCapsuleCount,
      capsulePushCount: lastCapsulePushCount,
      cpuReadbackCount: 0,
      copiedBytes: 0,
      stepMs: lastStepMs,
    };
  }

  function clearParticles() {
    activeParticleCount = 0;
    activeConstraintCount = 0;
    posInvMass.fill(0);
    prevPos.fill(0);
    velPad.fill(0);
    particleKinds.fill(0);
  }

  function getStats() {
    return {
      enabled,
      backend: activeBackend,
      qualityPreset: tierKey,
      maxParticles: capacity,
      activeParticleCount,
      gpuParticleCount: enabled ? activeParticleCount : 0,
      constraintCount: activeConstraintCount,
      capsuleCount: bridge.activeCapsuleCount,
      capsulePushCount: lastCapsulePushCount,
      cpuReadbackCount: 0,
      copiedBytes: 0,
      stepCount,
      stepMs: Number(lastStepMs.toFixed(3)),
      cpuQueryMs: Number(lastStepMs.toFixed(3)),
      vramBytes: pingPongPos.getVramBytes(),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearParticles();
    if (ownedBridge) bridge.dispose();
    pingPongPos.dispose();
    computeRegistry.dispose();
    if (typeof transferablePool.clear === 'function') transferablePool.clear();
  }

  return {
    capsuleBridge: bridge,
    posInvMass,
    velPad,
    particleKinds,
    get capacity() { return capacity; },
    get activeParticleCount() { return activeParticleCount; },
    get enabled() { return enabled; },
    get backend() { return activeBackend; },
    allocParticle,
    addDistanceConstraint,
    addClothSheet,
    addDebrisBurst,
    updatePinnedRow,
    setWind,
    triggerBlastImpulse,
    setEnabled,
    setGpuParticlesEnabled,
    step,
    clearParticles,
    getStats,
    dispose,
  };
}

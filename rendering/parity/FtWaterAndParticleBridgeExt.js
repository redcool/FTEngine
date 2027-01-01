// FtWaterAndParticleBridgeExt.js — FTWater 2.2 交互水体物理 × 独立双端粒子物理步进器合流扩展核（L2 · 零 DOM/零 Three · <=180L）。
// 负责在 FtEnvironmentAndFxRenderBridge 内纳管 FTWater 2.2（enableInteraction / enableWaterPhysics 双开关、浮力与流场）
// 与 FtParticlePhysicsStepper（webgpu_compute ↔ cpu_worker_job 热切、刚体/柔体/布料/水体浮力耦合），严守 <=8 StorageBuffers 与 4 轮 +0/+0。

import { createFtWaterInteractionAndPhysics, FT_WATER_BODY_PRESETS } from '../water/FtWaterInteractionAndPhysics.js';
import { FT_WATER_FLOW_PRESETS } from '../water/FtWaterFlowMap.js';
import {
  createFtParticlePhysicsStepper,
  FT_PARTICLE_STEPPER_BACKENDS,
} from '../../foundation/physics-core/FtParticlePhysicsStepper.js';

export { FT_WATER_BODY_PRESETS, FT_WATER_FLOW_PRESETS, FT_PARTICLE_STEPPER_BACKENDS };

const finite = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

/** 创建 FTWater 2.2 与双端粒子物理步进器的联合调度子模块（自动桥接水面高度/水流矢量至粒子浮力耦合）。 */
export function createFtWaterAndParticleBridgeExt(options = {}) {
  const waterOpts = options.waterOptions || {};
  const ppOpts = options.particlePhysicsOptions || {};
  let waterLevelY = finite(waterOpts.waterLevelY, 0);
  const waveAmp = Math.max(0, finite(waterOpts.waveAmp, 0.14));
  const waveFreq = Math.max(0.05, finite(waterOpts.waveFreq, 0.35));
  let elapsedSec = 0;
  let disposed = false;

  const water22 = createFtWaterInteractionAndPhysics({
    enableInteraction: waterOpts.enableInteraction !== false,
    enableWaterPhysics: waterOpts.enableWaterPhysics !== false,
    flowPreset: waterOpts.flowPreset || FT_WATER_FLOW_PRESETS.RIVER_CURRENT,
    flowStrength: finite(waterOpts.flowStrength, 0.65),
    flowSpeedMps: finite(waterOpts.flowSpeedMps, 2.8),
    ...waterOpts,
  });

  const waterSurfaceOut = { height: 0, normal: { x: 0, y: 1, z: 0 } };
  const waterSamplerOut = { height: 0, flowX: 0, flowZ: 0 };

  function sampleWaterSurface(x, z, t = elapsedSec) {
    const sx = finite(x, 0), sz = finite(z, 0);
    const wave = Math.sin(sx * waveFreq + t * 1.4) * Math.cos(sz * waveFreq * 0.85 - t * 1.1) * waveAmp;
    const ripple = water22.sampleRippleAt(sx, sz);
    const height = waterLevelY + wave + (ripple?.height || 0) * 0.16;
    const gradX = Math.cos(sx * waveFreq + t * 1.4) * waveFreq * Math.cos(sz * waveFreq * 0.85 - t * 1.1) * waveAmp + (ripple?.gradX || 0) * 0.16;
    const gradZ = -Math.sin(sx * waveFreq + t * 1.4) * Math.sin(sz * waveFreq * 0.85 - t * 1.1) * (waveFreq * 0.85) * waveAmp + (ripple?.gradZ || 0) * 0.16;
    const invLen = 1 / Math.max(1e-6, Math.hypot(-gradX, 1, -gradZ));
    waterSurfaceOut.height = height;
    waterSurfaceOut.normal.x = -gradX * invLen; waterSurfaceOut.normal.y = invLen; waterSurfaceOut.normal.z = -gradZ * invLen;
    return waterSurfaceOut;
  }
  const boundSampleWaterSurface = (x, z) => sampleWaterSurface(x, z, elapsedSec);

  const particlePhysics = createFtParticlePhysicsStepper({
    capacity: Math.trunc(finite(ppOpts.capacity, 512)),
    maxConstraints: Math.trunc(finite(ppOpts.maxConstraints, 2048)),
    backend: options.particlePhysicsBackend || ppOpts.backend || FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE,
    gpuDevice: options.gpuDevice || ppOpts.gpuDevice || null,
    workerJobSystem: options.workerJobSystem || ppOpts.workerJobSystem || null,
    groundY: finite(ppOpts.groundY, waterLevelY - 6.0),
    ...ppOpts,
    water: {
      enabled: water22.isWaterPhysicsEnabled(),
      surfaceY: waterLevelY,
      buoyancyGain: finite(ppOpts.water?.buoyancyGain, 2.05),
      linearDrag: finite(ppOpts.water?.linearDrag, 1.8),
      quadraticDrag: finite(ppOpts.water?.quadraticDrag, 0.35),
      waveAmp,
      waveFreq,
      sampler: (x, z, t) => {
        const surf = sampleWaterSurface(x, z, t);
        const flow = water22.sampleFlowAtWorld(x, z);
        waterSamplerOut.height = surf.height; waterSamplerOut.flowX = flow.vx; waterSamplerOut.flowZ = flow.vz;
        return waterSamplerOut;
      },
      ...(ppOpts.water || {}),
    },
  });

  function setWaterSwitches({ enableInteraction, enableWaterPhysics } = {}) {
    if (disposed) return { enableInteraction: false, enableWaterPhysics: false };
    if (enableInteraction !== undefined) water22.setInteractionEnabled(Boolean(enableInteraction));
    if (enableWaterPhysics !== undefined) {
      const enabled = water22.setWaterPhysicsEnabled(Boolean(enableWaterPhysics));
      particlePhysics.setWaterCoupling({ enabled });
    }
    return {
      enableInteraction: water22.isInteractionEnabled(),
      enableWaterPhysics: water22.isWaterPhysicsEnabled(),
    };
  }

  const stepFocusOpts = { focusX: null, focusZ: null };

  function step(dtSec, { cameraPos = null, commandEncoder = null } = {}) {
    if (disposed) return { bindGroupCreatesThisFrame: 0 };
    elapsedSec += dtSec;
    stepFocusOpts.focusX = cameraPos ? cameraPos[0] : null;
    stepFocusOpts.focusZ = cameraPos ? cameraPos[2] : null;
    const waterStep = water22.step(dtSec, boundSampleWaterSurface, null, stepFocusOpts);
    const particleStats = particlePhysics.step(dtSec, { commandEncoder });
    return { waterStep, particleStats, bindGroupCreatesThisFrame: particleStats.bindGroupCreatesThisFrame || 0 };
  }

  async function stepAsync(dtSec, { cameraPos = null, commandEncoder = null } = {}) {
    if (disposed) return { bindGroupCreatesThisFrame: 0 };
    elapsedSec += dtSec;
    stepFocusOpts.focusX = cameraPos ? cameraPos[0] : null;
    stepFocusOpts.focusZ = cameraPos ? cameraPos[2] : null;
    const waterStep = water22.step(dtSec, boundSampleWaterSurface, null, stepFocusOpts);
    const particleStats = await particlePhysics.stepAsync(dtSec, { commandEncoder });
    return { waterStep, particleStats, bindGroupCreatesThisFrame: particleStats.bindGroupCreatesThisFrame || 0 };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    waterLevelY += finite(dy, 0);
    water22.applyOriginShift(dx, dy, dz);
    particlePhysics.applyOriginShift(dx, dy, dz);
  }

  function getDomainSnapshot() {
    const wSt = water22.getStats();
    const pSt = particlePhysics.getTelemetrySnapshot();
    return {
      water22: {
        interactionEnabled: wSt.interactionEnabled, waterPhysicsEnabled: wSt.waterPhysicsEnabled,
        flowPreset: wSt.flowPreset, floatingBodyCount: wSt.floatingBodyCount,
        activeRippleCount: wSt.activeRippleCount, totalImpulses: wSt.totalImpulses,
        interactionStepMs: wSt.lastInteractionStepMs, physicsStepMs: wSt.lastPhysicsStepMs,
        waterLevelY, disposed: wSt.disposed,
      },
      particlePhysics: {
        requestedBackend: pSt.requestedBackend, activeBackend: pSt.activeBackend,
        particleCount: pSt.particleCount, bodyCount: pSt.bodyCount,
        rigidBodyCount: pSt.rigidBodyCount, softBodyCount: pSt.softBodyCount,
        clothConstraintCount: pSt.clothConstraintCount, waterCouplingEnabled: pSt.waterCouplingEnabled,
        storageBufferCount: pSt.storageBufferCount, backendSwitches: pSt.backendSwitches,
        gpuDispatches: pSt.gpuDispatches, workerChunkDispatches: pSt.workerChunkDispatches,
        bindGroupCreatesThisFrame: pSt.bindGroupCreatesThisFrame, cpuBytes: pSt.cpuBytes, disposed: pSt.disposed,
      },
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    water22.dispose(); particlePhysics.dispose();
  }

  return {
    water22, particlePhysics, sampleWaterSurface, setWaterSwitches,
    setWaterFlowParams: (p) => water22.setFlowParams(p),
    injectWaterImpulse: (x, z, str, rad, opts) => water22.injectWaterImpulse(x, z, str, rad, { waterY: waterLevelY, ...opts }),
    registerFloatingBody: (spec) => water22.registerFloatingBody(spec),
    setParticlePhysicsBackend: (nextBackend, opts) => particlePhysics.setBackend(nextBackend, opts),
    setWind: (windVec3) => particlePhysics.setWind(windVec3),
    step, stepAsync, applyOriginShift, getDomainSnapshot, dispose,
  };
}

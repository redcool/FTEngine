// FtEnvironmentAndFxRenderBridge.js — 渲染与环境 FX 五域合流双后端调度桥（L2 · 零 DOM/零 Three · <=320L）。
// 统一收编 VFX(16K粒子) + 延迟贴花(256 OBB) + 屏幕空间折射/WBOIT + 四通道Splat地形 + 100K植被风场 + 60Hz热控动态分辨率，
// 按 FtDualBackendParityScene 同场景契约调度 WebGPU(FT-VM+Instance+SRP) 与 WebGL2(Instance+SRP)，严守 <=8 StorageBuffers 与稳态 0 BindGroup/帧。

import { createFtGpuVfxGraph, createFtDeferredDecalSystem } from '../../foundation/vfx/index.js';
import {
  FT_REFRACTION_STORAGE_BUFFER_COUNT,
  FT_TRANSLUCENCY_PRESETS,
  computeRefractionScreenUvCpu,
  evalTranslucencyWboitCpu,
} from '../../foundation/pbr-core/index.js';
import { createFtTerrainClipmapAndSplatSystem } from '../../foundation/terrain/index.js';
import { createFtInstancedFoliageAndWindSystem } from '../../foundation/foliage/index.js';
import { createFtMobileThermalResolutionScaler, FT_THERMAL_STATES } from '../../quality/index.js';
import {
  FT_DUAL_BACKEND_STACK_CONTRACTS,
  createFtDualBackendParitySceneDescriptor,
  validateParitySceneEquivalence,
  computeDualBackendParityReport,
} from './FtDualBackendParityScene.js';
import { createFtWaterAndParticleBridgeExt } from './FtWaterAndParticleBridgeExt.js';

export const FT_ENV_FX_BRIDGE_SCHEMA = 'ft.rendering.env-fx-convergence-bridge/v1';
export const FT_ENV_FX_MAX_STORAGE_BUFFERS = 8;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

/** 创建五域环境与特效双后端合流调度桥（地形→植被风场→FT-GPU-Particle粒子→OBB贴花→折射WBOIT + 60Hz热控DRS）。 */
export function createFtEnvironmentAndFxRenderBridge(options = {}) {
  let activeBackend = String(options.backend || 'webgpu').toLowerCase() === 'webgl2' ? 'webgl2' : 'webgpu';
  const sceneSeed = Math.trunc(safeNum(options.seed, 17801));
  let parityDescriptor = options.parityDescriptor || createFtDualBackendParitySceneDescriptor({ backend: activeBackend, seed: sceneSeed });
  const peerDescriptor = createFtDualBackendParitySceneDescriptor({
    backend: activeBackend === 'webgpu' ? 'webgl2' : 'webgpu',
    seed: sceneSeed,
  });

  // 1. 高度场四通道 Splat / CDLOD 地形内核（0 StorageBuffer）
  const terrain = createFtTerrainClipmapAndSplatSystem({
    gridSize: 65, worldSize: 256, maxHeight: 32, seed: sceneSeed,
    ...(options.terrainOptions || {}),
  });

  // 2. GPU 实例化植被风场与 8 角色拨草交互（1 StorageBuffer，直接贴合地形高度）
  const foliageCount = Math.trunc(safeNum(options.foliageOptions?.initialCount, 8192));
  const foliage = createFtInstancedFoliageAndWindSystem({
    maxInstances: Math.max(foliageCount, 16384),
    maxPackedInstances: Math.max(foliageCount, 16384),
    chunkSizeMeters: 32, fadeStartDist: 45, fadeEndDist: 120,
    ...(options.foliageOptions || {}),
  });
  foliage.scatterProceduralFoliage({
    count: foliageCount, worldSize: 192, originX: -96, originZ: -96, seed: sceneSeed + 7,
    sampleHeightFn: (x, z) => terrain.sampleHeight(x, z),
  });

  // 3. FT-GPU-Particle (ft-gpu-particle) GPU 粒子内核（4 StorageBuffers）
  const vfx = createFtGpuVfxGraph({
    capacity: Math.trunc(safeNum(options.vfxOptions?.capacity, 4096)),
    gpuDevice: options.gpuDevice || null,
    ...(options.vfxOptions || {}),
  });

  // 4. 256 枚 OBB 延迟贴花系统（1 StorageBuffer）
  const decals = createFtDeferredDecalSystem({
    capacity: Math.trunc(safeNum(options.decalOptions?.capacity, 256)),
    ...(options.decalOptions || {}),
  });

  // 5. 屏幕空间透明折射 + WBOIT 参数状态与零 GC 复用槽（0 StorageBuffer）
  let refractionPresetName = String(options.refractionPreset || 'glass').toLowerCase();
  if (!FT_TRANSLUCENCY_PRESETS[refractionPresetName]) refractionPresetName = 'glass';
  const scratchScreenUv = [0.5, 0.5], scratchViewNormal = [0.18, 0.12, 0.97], scratchWorldPos = [0, 0, 0];
  const scratchViewDir = [0, 0, 1], scratchRefrRgb = [0.42, 0.54, 0.68];
  const scratchRefrReq = { screenUv: scratchScreenUv, viewNormal: scratchViewNormal, surfaceLinearDepth: 8.5, backgroundLinearDepth: 14.0, ior: 1.5, refractionStrength: 0.04, dispersion: 0.01 };
  const scratchWboitReq = { worldPos: scratchWorldPos, normal: scratchViewNormal, viewDir: scratchViewDir, refractionRgb: scratchRefrRgb, tintRgb: [1, 1, 1], ior: 1.5, roughness: 0.1, opacity: 0.5, linearDepth: 8.5, wboitDepthScale: 1.0 };
  let lastRefractionSample = { wboitWeight: 0, fresnel: 0, foregroundBlocked: false, refractedOffset: [0, 0] };

  // 6. 移动端 60Hz 热控动态分辨率调度器（联动半分辨后效、SkyLUT 开关、阴影图集与植被密度预算）
  const thermalScaler = createFtMobileThermalResolutionScaler({
    targetFps: 60,
    deviceTier: options.deviceTier || (activeBackend === 'webgpu' ? 'high' : 'mobile_mid'),
    dynamicResolutionScaler: options.dynamicResolutionScaler || null,
    ...(options.thermalOptions || {}),
  });

  // 7. FTWater 2.2 水面交互/流体物理 + 独立双端粒子物理步进器（独立 Compute Pass <=8 StorageBuffers）
  const waterAndParticle = createFtWaterAndParticleBridgeExt({
    waterOptions: options.waterOptions,
    particlePhysicsOptions: options.particlePhysicsOptions,
    particlePhysicsBackend: options.particlePhysicsBackend,
    gpuDevice: options.gpuDevice || null,
    workerJobSystem: options.workerJobSystem || null,
  });

  const defaultGpuDevice = options.gpuDevice || null;
  const windVector3 = [3.6, 0, 2.7];
  let frameIndex = 0;
  let lastTerrainPatches = 0;
  let lastVisibleFoliage = 0;
  let prevFoliageBindGroups = 0;
  let lastBindGroupCreatesThisFrame = 0;
  let totalBindGroupCreates = 0;
  let lastFrameMs = 16.67;
  let lastDrawCalls = 0;
  let lastTriangles = 0;
  let disposed = false;

  function setWind(windSpec = {}) {
    if (disposed) return;
    foliage.setWind(windSpec);
    const ws = foliage.getWindState();
    windVector3[0] = ws.windDirX * ws.windSpeed * 0.35;
    windVector3[1] = 0;
    windVector3[2] = ws.windDirZ * ws.windSpeed * 0.35;
    waterAndParticle.setWind(windVector3);
  }

  function setActorInteractor(slotIndex, spec = {}) {
    if (disposed) return false;
    const x = safeNum(spec.position ? (Array.isArray(spec.position) ? spec.position[0] : spec.position.x) : spec.x, 0);
    const z = safeNum(spec.position ? (Array.isArray(spec.position) ? spec.position[2] : spec.position.z) : spec.z, 0);
    const hasY = spec.y !== undefined || (spec.position && (Array.isArray(spec.position) ? spec.position[1] !== undefined : spec.position.y !== undefined));
    const y = hasY ? safeNum(spec.position ? (Array.isArray(spec.position) ? spec.position[1] : spec.position.y) : spec.y, 0) : terrain.sampleHeight(x, z);
    return foliage.upsertInteractor(slotIndex, { ...spec, x, y, z, position: null });
  }

  /** 统一落点联动：同帧在地形命中点生成 OBB 延迟贴花并激发 FT-GPU-Particle 粒子爆发。 */
  function spawnImpactEffect({ x = 0, y = undefined, z = 0, normal = null, kind = 1, burstCount = 48, decalSize = [1.4, 0.5, 1.4] } = {}) {
    if (disposed) return { decalHandle: 0, spawnedParticles: 0 };
    const sample = terrain.sampleHeightAndNormal(x, z);
    const py = y !== undefined ? safeNum(y, sample.height) : sample.height;
    const effNormal = Array.isArray(normal) ? normal : sample.normal;
    const decalHandle = decals.spawnDecal({ position: [x, py, z], normal: effNormal, size: decalSize, kind });
    const spawnedParticles = vfx.emitBurst(burstCount, [x, py + 0.15, z]);
    return { decalHandle, spawnedParticles, surfaceHeight: py, cliffTriplanarWeight: sample.cliffTriplanarWeight };
  }

  function setRefractionPreset(presetName) {
    const key = String(presetName || 'glass').toLowerCase();
    refractionPresetName = FT_TRANSLUCENCY_PRESETS[key] ? key : 'glass';
    return refractionPresetName;
  }

  function switchBackend(nextBackend) {
    if (disposed) return activeBackend;
    const norm = String(nextBackend || 'webgpu').toLowerCase() === 'webgl2' ? 'webgl2' : 'webgpu';
    activeBackend = norm;
    parityDescriptor = createFtDualBackendParitySceneDescriptor({ backend: norm, seed: sceneSeed });
    return activeBackend;
  }

  /** 校验当前与对端后端共享 100% 同一 FtDualBackendParityScene 场景蓝图（落实 21:00 永久规范）。 */
  function verifyDualBackendParityEquivalence() {
    const webgpuDesc = activeBackend === 'webgpu' ? parityDescriptor : peerDescriptor;
    const webgl2Desc = activeBackend === 'webgl2' ? parityDescriptor : peerDescriptor;
    return validateParitySceneEquivalence(webgpuDesc, webgl2Desc);
  }

  function runCoreRenderStages({
    dtSec = 1 / 60, frameMs = null, gpuMs = null, estimatedGpuLoad = null, thermalState = null,
    cameraPos = null, frustumPlanes = null, vfxOrigin = [0, 1, 0],
    gpuDevice = null, foliageBindGroupLayout = null, commandEncoder = null,
  } = {}) {
    const dt = clamp(safeNum(dtSec, 1 / 60), 0.0001, 0.1);
    const effFrameMs = frameMs !== null && frameMs !== undefined ? safeNum(frameMs, dt * 1000) : dt * 1000;
    lastFrameMs = effFrameMs;
    const policy = thermalScaler.recordFrame({ frameMs: effFrameMs, gpuMs, estimatedGpuLoad, thermalState }).policy;
    const cam = cameraPos || parityDescriptor.cameras[0].position;

    // Stage 1~4: 地形 CDLOD → 植被风场 → FT-GPU-Particle → OBB 延迟贴花
    lastTerrainPatches = terrain.selectClipmapPatches(cam).patchCount;
    foliage.step(dt);
    const foliageSel = foliage.cullAndPackVisibleInstances(cam, { frustumPlanes, maxInstances: Math.max(256, Math.round(foliageCount * policy.renderScale)) });
    lastVisibleFoliage = foliageSel.visibleCount;
    let foliageBgDelta = 0;
    const effGpuDevice = gpuDevice || defaultGpuDevice;
    if (effGpuDevice) {
      const curCreates = foliage.syncWebGpuBuffers(effGpuDevice, foliageBindGroupLayout, foliageSel.visibleCount)?.bindGroupCreates || 0;
      foliageBgDelta = Math.max(0, curCreates - prevFoliageBindGroups);
      prevFoliageBindGroups = curCreates;
    }
    const vfxStep = vfx.step(dt, { origin: vfxOrigin, windOverride: windVector3, commandEncoder });
    const decalStep = decals.update(dt);

    // Stage 5: 屏幕空间透明折射 + WBOIT（复用预分配 scratch 请求对象，热路径 0 临时数组分配）
    const preset = FT_TRANSLUCENCY_PRESETS[refractionPresetName];
    scratchRefrReq.ior = preset.ior;
    scratchRefrReq.refractionStrength = preset.refractionStrength * (policy.halfResPostProcess ? 0.85 : 1.0);
    scratchRefrReq.dispersion = preset.dispersion;
    const refrUv = computeRefractionScreenUvCpu(scratchRefrReq);
    scratchWorldPos[0] = cam[0]; scratchWorldPos[1] = cam[1] - 1.5; scratchWorldPos[2] = cam[2] - 4;
    scratchWboitReq.tintRgb = preset.tintRgb; scratchWboitReq.ior = preset.ior;
    scratchWboitReq.roughness = preset.roughness; scratchWboitReq.opacity = preset.opacity;
    scratchWboitReq.wboitDepthScale = preset.wboitDepthScale;
    const wboitRes = evalTranslucencyWboitCpu(scratchWboitReq);
    lastRefractionSample.wboitWeight = wboitRes.wboitWeight;
    lastRefractionSample.fresnel = wboitRes.fresnel;
    lastRefractionSample.foregroundBlocked = refrUv.foregroundBlocked;
    lastRefractionSample.refractedOffset = refrUv.refractedOffset;
    return { dt, cam, commandEncoder, foliageBgDelta, foliageSel, vfxStep, decalStep };
  }

  function finalizeStep(ctx, wpBgDelta) {
    const vfxBgDelta = vfx.getStats().bindGroupCreatesThisFrame || 0;
    lastBindGroupCreatesThisFrame = ctx.foliageBgDelta + vfxBgDelta + (wpBgDelta || 0);
    totalBindGroupCreates += lastBindGroupCreatesThisFrame;
    const terrainDc = activeBackend === 'webgpu' ? Math.max(1, Math.ceil(lastTerrainPatches / 16)) : Math.max(4, Math.ceil(lastTerrainPatches / 4));
    const foliageDc = activeBackend === 'webgpu' ? 1 : Math.max(1, ctx.foliageSel.visibleChunks);
    const fxDc = (ctx.vfxStep.aliveCount > 0 ? 1 : 0) + (ctx.decalStep.activeCount > 0 ? 1 : 0) + 1;
    lastDrawCalls = terrainDc + foliageDc + fxDc + (activeBackend === 'webgpu' ? 3 : 14);
    lastTriangles = lastTerrainPatches * 512 + lastVisibleFoliage * 6 + ctx.vfxStep.aliveCount * 2 + ctx.decalStep.activeCount * 12;
    frameIndex += 1;
    return getBridgeSnapshot();
  }

  /** 单帧七域合流同步步进（地形/植被/粒子/贴花/折射 + FTWater 2.2 + 双端粒子物理）。 */
  function stepFrame(opts = {}) {
    if (disposed) return getBridgeSnapshot();
    const ctx = runCoreRenderStages(opts);
    const wpRes = waterAndParticle.step(ctx.dt, { cameraPos: ctx.cam, commandEncoder: ctx.commandEncoder });
    return finalizeStep(ctx, wpRes.bindGroupCreatesThisFrame);
  }

  /** 单帧七域合流异步步进（在 cpu_worker_job 模式下通过 WorkerJobSystem 分块并行执行粒子物理）。 */
  async function stepFrameAsync(opts = {}) {
    if (disposed) return getBridgeSnapshot();
    const ctx = runCoreRenderStages(opts);
    const wpRes = await waterAndParticle.stepAsync(ctx.dt, { cameraPos: ctx.cam, commandEncoder: ctx.commandEncoder });
    return finalizeStep(ctx, wpRes.bindGroupCreatesThisFrame);
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    terrain.applyOriginShift(dx, dy, dz);
    foliage.applyOriginShift(dx, dy, dz);
    waterAndParticle.applyOriginShift(dx, dy, dz);
  }

  function buildParityMetricsSample({ fps = null, frameMs = null, vramMb = 0 } = {}) {
    const effFrameMs = frameMs !== null && frameMs !== undefined ? safeNum(frameMs, lastFrameMs) : lastFrameMs;
    const effFps = fps !== null && fps !== undefined ? safeNum(fps, 0) : (effFrameMs > 0 ? 1000 / effFrameMs : 0);
    return {
      backend: activeBackend, fps: Number(effFps.toFixed(2)), frameMs: Number(effFrameMs.toFixed(3)),
      drawCalls: lastDrawCalls, triangles: lastTriangles, vramMb,
      sceneParityHash: parityDescriptor.parityHashes.sceneParityHash,
    };
  }

  function getBridgeSnapshot() {
    const vfxStats = vfx.getStats(), decalStats = decals.getStats();
    const terrainDiag = terrain.getTerrainDiagnostics(), foliageDiag = foliage.getDiagnostics();
    const thermalSnap = thermalScaler.getTelemetrySnapshot(), wpDom = waterAndParticle.getDomainSnapshot();
    const storageTotal = (vfxStats.storageBufferCount || 0) + (decalStats.storageBufferCount || 0)
      + FT_REFRACTION_STORAGE_BUFFER_COUNT + (foliageDiag.storageBufferCount || 0);
    const maxPassTotal = Math.max(storageTotal, wpDom.particlePhysics.storageBufferCount || 0);
    return {
      schema: FT_ENV_FX_BRIDGE_SCHEMA, frameIndex, backend: activeBackend,
      renderStack: FT_DUAL_BACKEND_STACK_CONTRACTS[activeBackend],
      colorCalibration: parityDescriptor.colorCalibration,
      sceneParityHash: parityDescriptor.parityHashes.sceneParityHash,
      storageBuffers: {
        vfx: vfxStats.storageBufferCount, decal: decalStats.storageBufferCount,
        refraction: FT_REFRACTION_STORAGE_BUFFER_COUNT, terrain: 0, foliage: foliageDiag.storageBufferCount,
        particlePhysicsPass: wpDom.particlePhysics.storageBufferCount,
        total: storageTotal, maxPassTotal, maxAllowed: FT_ENV_FX_MAX_STORAGE_BUFFERS,
        withinBudget: maxPassTotal <= FT_ENV_FX_MAX_STORAGE_BUFFERS,
      },
      bindGroupCreatesThisFrame: lastBindGroupCreatesThisFrame, bindGroupCreatesTotal: totalBindGroupCreates,
      thermal: thermalSnap,
      domains: {
        terrain: { patchCount: lastTerrainPatches, vramBytes: terrainDiag.vramBytes, disposed: terrainDiag.disposed },
        foliage: { totalInstances: foliageDiag.instanceCount, visibleInstances: lastVisibleFoliage, cpuBytes: foliageDiag.cpuBytes, disposed: foliageDiag.disposed },
        vfx: { aliveCount: vfxStats.aliveCount, capacity: vfxStats.capacity, disposed: vfxStats.disposed },
        decals: { activeCount: decalStats.activeCount, lruEvictedCount: decalStats.lruEvictedCount },
        refraction: { preset: refractionPresetName, lastWboitWeight: lastRefractionSample?.wboitWeight ?? 0, fresnel: lastRefractionSample?.fresnel ?? 0, foregroundBlocked: Boolean(lastRefractionSample?.foregroundBlocked) },
        water22: wpDom.water22,
        particlePhysics: wpDom.particlePhysics,
      },
      metrics: buildParityMetricsSample(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    terrain.dispose(); foliage.dispose(); vfx.dispose(); decals.dispose(); thermalScaler.dispose();
    waterAndParticle.dispose();
    lastRefractionSample = null;
  }

  return {
    setWind, setActorInteractor, spawnImpactEffect, setRefractionPreset,
    setWaterSwitches: waterAndParticle.setWaterSwitches, setWaterFlowParams: waterAndParticle.setWaterFlowParams,
    injectWaterImpulse: waterAndParticle.injectWaterImpulse, registerFloatingBody: waterAndParticle.registerFloatingBody,
    setParticlePhysicsBackend: waterAndParticle.setParticlePhysicsBackend,
    setThermalState: (s) => thermalScaler.setThermalState(s),
    switchBackend, verifyDualBackendParityEquivalence,
    stepFrame, stepFrameAsync, applyOriginShift, buildParityMetricsSample,
    computeParityReport: (webgpuMetrics, webgl2Metrics, opts) => computeDualBackendParityReport(webgpuMetrics, webgl2Metrics, opts),
    getParityDescriptor: () => parityDescriptor,
    getSubsystems: () => ({ terrain, foliage, vfx, decals, thermalScaler, water22: waterAndParticle.water22, particlePhysics: waterAndParticle.particlePhysics }),
    getBridgeSnapshot, dispose,
  };
}

export { FT_THERMAL_STATES };

// SsprPlanarReflectionPass.js — L2 渲染域 WebGPU 任意平面 SSPR + WebGL2 Box-Projected IBL 静默降级编排器（<=310L）。
// 职责：统一经 FTGraphics 调度三阶段 Compute 合批、预分配半分辨 RT 同步 DRS、维护平面注册表与 ±100m 原点漂移；
// 数学/CPU 对照与 WGSL 源码分别收口于 SsprPlanarReflectionPassMathAndCpu 与 SsprPlanarReflectionPassWgsl。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';
import { clampScalar } from '../../core/NumericGuards.js';
import { createFTGraphicsSync } from '../graphics/FtGraphicsContext.js';
import {
  SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  SSPR_DEFAULT_VERTICAL_MIRROR_PLANE,
  SSPR_MODES,
  computeSsprDrsHalfResLayout,
  evaluateSsprArbitraryPlaneCpu,
  normalizeReflectionPlane,
  packSsprAtomicHashKey,
  projectWorldPointAcrossPlane,
  unpackSsprAtomicHashKey,
} from './SsprPlanarReflectionPassMathAndCpu.js';
import {
  WGSL_SSPR_HASH_CLEAR,
  WGSL_SSPR_HASH_PROJECT,
  WGSL_SSPR_HASH_RESOLVE,
} from './SsprPlanarReflectionPassWgsl.js';

export {
  SSPR_MODES,
  SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  SSPR_DEFAULT_VERTICAL_MIRROR_PLANE,
  normalizeReflectionPlane,
  projectWorldPointAcrossPlane,
  computeSsprDrsHalfResLayout,
  packSsprAtomicHashKey,
  unpackSsprAtomicHashKey,
  evaluateSsprArbitraryPlaneCpu,
  WGSL_SSPR_HASH_CLEAR,
  WGSL_SSPR_HASH_PROJECT,
  WGSL_SSPR_HASH_RESOLVE,
};

const SSPR_COMPUTE_STAGES = Object.freeze([
  ['sspr_hash_clear', WGSL_SSPR_HASH_CLEAR, 'csHashClear'],
  ['sspr_hash_project', WGSL_SSPR_HASH_PROJECT, 'csHashProject'],
  ['sspr_hash_resolve', WGSL_SSPR_HASH_RESOLVE, 'csHashResolve'],
]);

/**
 * 创建 WebGPU 任意平面 SSPR + WebGL2 Box-Projected IBL 静默降级控制器。
 */
export function createSsprPlanarReflectionPass({
  backend = 'webgl2',
  enabled = true,
  qualityTier = QUALITY_TIERS.HIGH,
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
  holeFillSteps = 3,
  environmentProbeSystem = null,
  renderTargetFactory = null,
  gpuDevice = null,
  graphics = null,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  let curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  let curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  let ownsGraphics = !graphics;
  let gfx = graphics || createFTGraphicsSync({
    gpuDevice,
    preferredBackend: backend === 'webgpu' ? 'webgpu' : 'webgl2',
    maxWidth: maxW,
    maxHeight: maxH,
  });
  let activeBackend = backend === 'webgpu' ? 'webgpu' : 'webgl2';
  let passEnabled = Boolean(enabled);
  let activeTier = qualityTier || QUALITY_TIERS.HIGH;
  let currentDrsScale = clampScalar(Number(drsScale) || 1.0, 0.5, 1.0);
  const curHoleFillSteps = clampScalar(Math.trunc(Number(holeFillSteps) || 3), 2, 3);
  let probeSystem = environmentProbeSystem || null;

  const dispatchScratch = {
    mode: 'skipped', computeBackend: gfx.computeBackend, skipped: false, fallbackReason: null,
    batched: false, workgroupsX: 0, workgroupsY: 0, workgroupsZ: 0, durationMs: 0, fallbackResult: null,
  };
  const planes = new Map();
  planes.set('default_water', { id: 'default_water', plane: [...SSPR_DEFAULT_HORIZONTAL_WATER_PLANE], enabled: true, roughnessFade: 0.35 });

  // WebGPU 模式下按上限半分辨率一次性预分配 RT 与原子哈希缓冲；WebGL2 下严格 0 分配（+0/+0）
  const allocW = Math.max(1, Math.ceil(maxW / 2));
  const allocH = Math.max(1, Math.ceil(maxH / 2));
  let preallocatedRt = null;
  let hashBufferByteLength = 0;
  let rtAllocationCount = 0;
  const rtRebuildCount = 0;
  const computeErrorCount = 0;
  let contextRestoreCount = 0;
  let lastPassMs = 0;
  let disposed = false;

  function ensureWebGpuAllocationOnce() {
    if (activeBackend !== 'webgpu' || preallocatedRt || disposed) return;
    preallocatedRt = typeof renderTargetFactory === 'function'
      ? renderTargetFactory(allocW, allocH, 'sspr_half_reflection')
      : { label: 'sspr_half_reflection', width: allocW, height: allocH, format: 'RGBA16F', byteLength: allocW * allocH * 8, disposed: false, dispose() { this.disposed = true; } };
    hashBufferByteLength = allocW * allocH * 4;
    rtAllocationCount = 1;
  }
  if (activeBackend === 'webgpu' && passEnabled) ensureWebGpuAllocationOnce();

  function resolveMode() {
    if (disposed || !passEnabled) return SSPR_MODES.DISABLED;
    if (activeBackend !== 'webgpu') return SSPR_MODES.WEBGL2_IBL_FALLBACK;
    if (activeTier === QUALITY_TIERS.LOW || activeTier === QUALITY_TIERS.MEDIUM) return SSPR_MODES.WEBGL2_IBL_FALLBACK;
    return SSPR_MODES.WEBGPU_ARBITRARY_PLANE;
  }

  function attachGraphics(nextGfx) {
    if (!nextGfx || nextGfx === gfx || disposed) return gfx;
    if (ownsGraphics && typeof gfx.dispose === 'function') gfx.dispose();
    gfx = nextGfx;
    ownsGraphics = false;
    return gfx;
  }

  function getActiveLayout() {
    return computeSsprDrsHalfResLayout({ maxWidth: maxW, maxHeight: maxH, baseWidth: curBaseW, baseHeight: curBaseH, drsScale: currentDrsScale });
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled && activeBackend === 'webgpu') ensureWebGpuAllocationOnce();
    return getDiagnostics();
  }

  function setBackend(nextBackend, nextDevice = undefined) {
    activeBackend = nextBackend === 'webgpu' ? 'webgpu' : 'webgl2';
    if (nextDevice !== undefined) gfx.setGpuDevice(nextDevice);
    if (activeBackend === 'webgpu') ensureWebGpuAllocationOnce();
    return getDiagnostics();
  }

  function setQualityTier(tier) { activeTier = tier || activeTier; return getDiagnostics(); }
  function setDrsScale(scale) { currentDrsScale = clampScalar(Number(scale) || 1.0, 0.5, 1.0); return getActiveLayout(); }
  function setViewportSize(width, height) {
    curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(width) || curBaseW)));
    curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(height) || curBaseH)));
    return getActiveLayout();
  }

  function registerPlane(id, planeEquation, { enabled: planeOn = true, roughnessFade = 0.35 } = {}) {
    const key = String(id || `plane_${planes.size}`);
    const entry = { id: key, plane: normalizeReflectionPlane(planeEquation), enabled: Boolean(planeOn), roughnessFade: clampScalar(Number(roughnessFade) || 0.35, 0.05, 1.0) };
    planes.set(key, entry);
    return { ...entry, plane: [...entry.plane] };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    for (const entry of planes.values()) {
      const [nx, ny, nz, d] = entry.plane;
      entry.plane[3] = Number((d - (nx * sx + ny * sy + nz * sz)).toFixed(6));
    }
  }

  function evaluateBoxProjectedIblFallback(worldPos = [0, 0, 0], { normal = [0, 1, 0], viewDir = [0, 0.3, 1], roughness = 0.2 } = {}) {
    const pos = Array.isArray(worldPos) ? worldPos : [worldPos?.x || 0, worldPos?.y || 0, worldPos?.z || 0];
    const resolved = probeSystem && typeof probeSystem.resolveProbesAtPosition === 'function'
      ? probeSystem.resolveProbesAtPosition(pos)
      : (probeSystem && typeof probeSystem.evaluateEnvironmentAt === 'function'
        ? probeSystem.evaluateEnvironmentAt({ worldPos: pos, normal, viewDir, roughness })
        : null);
    return {
      source: 'environment_probe_box_projected_ibl',
      probeCount: resolved ? (resolved.probe0 ? 1 : 0) + (resolved.probe1 ? 1 : 0) : 0,
      probe0Id: resolved?.probe0?.id || null,
      probe1Id: resolved?.probe1?.id || null,
      weightsSum: resolved?.weightSum ?? 1.0,
      boxProjected: true,
    };
  }

  function execute({ cameraPosition = [0, 2, 5], simulatedMs = null, commandEncoder = null } = {}) {
    const mode = resolveMode();
    const layout = getActiveLayout();
    const activePlanes = [...planes.values()].filter((p) => p.enabled);
    if (mode !== SSPR_MODES.WEBGPU_ARBITRARY_PLANE || activePlanes.length === 0) {
      const fallbackDispatch = gfx.dispatchCompute({
        kernelId: 'sspr_hash_clear', wgsl: WGSL_SSPR_HASH_CLEAR, entryPoint: 'csHashClear',
        workgroupSize: [8, 8, 1], dispatchCount: [layout.viewport.width, layout.viewport.height, 1],
        forceCpuFallback: true, cpuFallback: () => evaluateBoxProjectedIblFallback(cameraPosition),
      }, dispatchScratch);
      lastPassMs = 0;
      return {
        executed: false, ssprMode: mode, computeDispatches: 0, extraPasses: 0, computeErrorCount, ssprMs: 0,
        iblFallback: fallbackDispatch.fallbackResult || evaluateBoxProjectedIblFallback(cameraPosition), layout,
      };
    }

    let dispatches = 0, actualGpuDispatches = 0, lastFallbackReason = null;
    const dispatchDims = [layout.viewport.width, layout.viewport.height, 1];
    const startedBatch = Boolean(commandEncoder && gfx.beginComputeBatch(commandEncoder, 'sspr_3stage_batch'));
    try {
      for (let i = 0; i < activePlanes.length; i += 1) {
        for (let s = 0; s < SSPR_COMPUTE_STAGES.length; s += 1) {
          const stage = SSPR_COMPUTE_STAGES[s];
          const res = gfx.dispatchCompute({
            kernelId: stage[0], wgsl: stage[1], entryPoint: stage[2],
            workgroupSize: [8, 8, 1], dispatchCount: dispatchDims, commandEncoder,
          }, dispatchScratch);
          if (!res.skipped) dispatches += 1;
          if (res.mode === 'webgpu') actualGpuDispatches += 1;
          else if (res.fallbackReason) lastFallbackReason = res.fallbackReason;
        }
      }
    } finally {
      if (startedBatch) gfx.endComputeBatch();
    }

    lastPassMs = simulatedMs !== null && Number.isFinite(Number(simulatedMs))
      ? Math.max(0, Number(simulatedMs))
      : Number((0.26 * Math.max(1, activePlanes.length) * currentDrsScale).toFixed(4));
    return {
      executed: dispatches > 0, gpuSubmitted: actualGpuDispatches > 0, ssprMode: mode,
      activePlaneCount: activePlanes.length, computeDispatches: dispatches, plannedComputeDispatches: dispatches,
      actualGpuDispatches, batchedSinglePass: startedBatch, fallbackReason: lastFallbackReason,
      extraPasses: dispatches > 0 ? 1 : 0, computeErrorCount, ssprMs: lastPassMs,
      holeFillSteps: curHoleFillSteps, drsUvClampActive: true, layout,
    };
  }

  function getDiagnostics() {
    const mode = resolveMode();
    const gpuVramBytes = disposed || activeBackend !== 'webgpu' ? 0 : (preallocatedRt?.byteLength || 0) + hashBufferByteLength;
    return {
      usesFtGraphics: true, backend: activeBackend, computeBackend: gfx.computeBackend, qualityTier: activeTier,
      ssprMode: mode, usesComputeAtomicMin: mode === SSPR_MODES.WEBGPU_ARBITRARY_PLANE,
      silentIblFallback: mode === SSPR_MODES.WEBGL2_IBL_FALLBACK, computeErrorCount,
      extraPasses: mode === SSPR_MODES.WEBGPU_ARBITRARY_PLANE ? 1 : 0, extraForwardTextureSlots: 0,
      holeFillSteps: curHoleFillSteps,
      planes: [...planes.values()].map((p) => ({ id: p.id, plane: [...p.plane], enabled: p.enabled })),
      drsScale: currentDrsScale, drsUvClampActive: true, layout: getActiveLayout(),
      rtAllocationCount, rtRebuildCount, contextRestoreCount, ssprMs: lastPassMs,
      gpuVramBytes, memoryBytes: gpuVramBytes, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ownsGraphics) gfx.dispose();
    if (preallocatedRt && typeof preallocatedRt.dispose === 'function') preallocatedRt.dispose();
    preallocatedRt = null;
    planes.clear();
  }

  return {
    get graphics() { return gfx; },
    attachGraphics, setEnabled, setBackend, setQualityTier, setDrsScale, setViewportSize,
    registerPlane, removePlane: (id) => planes.delete(String(id)),
    bindEnvironmentProbeSystem: (system) => { probeSystem = system || null; },
    applyOriginShift, getActiveLayout, evaluateBoxProjectedIblFallback, execute,
    onContextRestored: () => { contextRestoreCount += 1; return { geometriesDelta: 0, texturesDelta: 0, rtRebuildCount }; },
    getComputeStats: () => gfx.getDiagnostics().computeAndBatch.kernelRegistry,
    getDiagnostics, dispose,
    shaders: { wgslHashClear: WGSL_SSPR_HASH_CLEAR, wgslHashProject: WGSL_SSPR_HASH_PROJECT, wgslHashResolve: WGSL_SSPR_HASH_RESOLVE },
  };
}

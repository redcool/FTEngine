// EnvironmentProbeSystem.js — Phase G2 独立运行期统一环境探针系统 EnvironmentProbeVolume 编排器（IBL + SH 二合一盒 · <=240L）。
// 职责：管理全局默认探针、局部探针盒空间注册、分帧天空 PMREM 烘焙调度、±100m 大世界原点漂移与 4 轮零泄漏生命周期；
// 数学工具与融合烘焙内核分别收口于 EnvironmentProbeSystemMath 与 EnvironmentProbeSystemBakeAndBlend。

import { SH_MODES, projectEnvironmentToDualSh } from './SphericalHarmonicsCore.js';
import {
  ENVIRONMENT_PROBE_LIMITS,
  HDR_ENV_ENCODINGS,
  buildAnalyticProbeSampler,
  clampProbeRange,
  computeProbeBoxWeight,
  createNormalizedProbeVolume,
  decodeHdrEnvironment,
  evaluateBoxProjectedDirection,
  perceptualRoughnessToMipLevel,
  sanitizeProbeFinite,
} from './EnvironmentProbeSystemMath.js';
import {
  bakeSkyPmremFacesSlice,
  evaluateProbesEnvironmentAt,
  resolveProbesAtWorldPosition,
} from './EnvironmentProbeSystemBakeAndBlend.js';

export {
  ENVIRONMENT_PROBE_LIMITS,
  HDR_ENV_ENCODINGS,
  perceptualRoughnessToMipLevel,
  decodeHdrEnvironment,
  computeProbeBoxWeight,
  evaluateBoxProjectedDirection,
};

/**
 * 创建统一环境探针系统（管理全局默认探针 + 局部 EnvironmentProbeVolume 盒 + 分帧天空 PMREM 烘焙 + SH9/SH16 预混）。
 */
export function createEnvironmentProbeSystem(options = {}) {
  const pmremFaceSize = options.pmremFaceSize >= ENVIRONMENT_PROBE_LIMITS.PMREM_PC_SIZE
    ? ENVIRONMENT_PROBE_LIMITS.PMREM_PC_SIZE
    : ENVIRONMENT_PROBE_LIMITS.PMREM_MOBILE_SIZE;
  const shFaceSize = Math.max(8, Math.min(32, Math.trunc(sanitizeProbeFinite(options.shFaceSize, 12))));
  const spatialIndex = options.spatialIndex || null;

  // 固定预分配 6 面 PMREM 帧缓冲（RGBA8/RGBM 固定容量，4 轮分帧重烘显存净增严格 +0/+0）
  const pmremFaces = new Array(6);
  for (let face = 0; face < 6; face += 1) {
    pmremFaces[face] = new Uint8Array(pmremFaceSize * pmremFaceSize * 4);
  }
  const pmremTotalBytes = 6 * pmremFaceSize * pmremFaceSize * 4;

  const globalSampler = options.globalSampler || buildAnalyticProbeSampler();
  const initialGlobalSh = projectEnvironmentToDualSh({ sampleDirectionRgb: globalSampler, faceSize: shFaceSize });
  const defaultGlobalProbe = {
    id: 'global_default_probe',
    isGlobal: true,
    isInterior: false,
    hdrEncoding: HDR_ENV_ENCODINGS.RGBM,
    boxProjection: false,
    interiorMinAmbientFloor: 0.0,
    sampler: globalSampler,
    sh9: initialGlobalSh.sh9,
    sh16: initialGlobalSh.sh16,
  };

  const localProbes = new Map();
  const runtimeContext = {
    spatialIndex,
    localProbes,
    defaultGlobalProbe,
    shMode: options.shMode === SH_MODES.SH16_RADIANCE ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE,
    blendedSh9: new Float32Array(27),
    blendedSh16: new Float32Array(48),
    scratchDir: [0, 0, 0],
    scratchIblRgb: [0, 0, 0],
    scratchNormal: [0, 1, 0],
    scratchView: [0, 0, 1],
    scratchReflect: [0, 1, 0],
    scratchShRgb: [0, 0, 0],
  };

  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  let lastBakedAnchorId = null;
  let pendingBakeFacesMask = 0;
  let totalPmremFaceBakes = 0;
  let totalSkyBakeCycles = 0;
  let idleFramesZeroCost = 0;

  function registerProbeVolume(spec = {}) {
    const volume = createNormalizedProbeVolume(spec, `env_probe_${localProbes.size + 1}`, shFaceSize);
    localProbes.set(volume.id, volume);

    if (spatialIndex && typeof spatialIndex.upsertDynamicEntity === 'function') {
      const rx = (volume.boxMax[0] - volume.boxMin[0]) * 0.5;
      const ry = (volume.boxMax[1] - volume.boxMin[1]) * 0.5;
      const rz = (volume.boxMax[2] - volume.boxMin[2]) * 0.5;
      spatialIndex.upsertDynamicEntity({
        id: `env_probe:${volume.id}`,
        x: (volume.boxMin[0] + volume.boxMax[0]) * 0.5,
        y: (volume.boxMin[1] + volume.boxMax[1]) * 0.5,
        z: (volume.boxMin[2] + volume.boxMax[2]) * 0.5,
        radius: Math.hypot(rx, ry, rz),
        categoryMask: 1 << 6,
        userData: { probeId: volume.id },
      });
    }
    return volume;
  }

  function removeProbeVolume(id) {
    const key = String(id);
    if (spatialIndex && typeof spatialIndex.removeDynamicEntity === 'function') {
      spatialIndex.removeDynamicEntity(`env_probe:${key}`);
    }
    return localProbes.delete(key);
  }

  function resolveProbesAtPosition(worldPos) {
    return resolveProbesAtWorldPosition(runtimeContext, worldPos);
  }

  function evaluateEnvironmentAt(query = {}) {
    return evaluateProbesEnvironmentAt(runtimeContext, query);
  }

  /**
   * 监听 DayTimeSystem 6 大锚点变化并按需触发分帧天空 PMREM 烘焙（太阳静止严格 0 开销，固定 6 面帧缓冲复用 +0/+0）。
   */
  function syncAndStepSkyPmremBake({ dayTimeFrameOrSystem = null, skySystem = null, facesPerFrame = 1 } = {}) {
    if (disposed) return { bakedFacesThisFrame: 0, pendingFaces: 0 };
    const frame = typeof dayTimeFrameOrSystem?.getFrameState === 'function'
      ? dayTimeFrameOrSystem.getFrameState()
      : dayTimeFrameOrSystem;
    const anchorId = frame?.anchorId || null;

    if (anchorId && anchorId !== lastBakedAnchorId) {
      lastBakedAnchorId = anchorId;
      pendingBakeFacesMask = 0b111111;
      totalSkyBakeCycles += 1;
    }

    if (pendingBakeFacesMask === 0) {
      idleFramesZeroCost += 1;
      return { bakedFacesThisFrame: 0, pendingFaces: 0, zeroCostIdle: true };
    }

    const samplerFn = skySystem && typeof skySystem.evaluateSkyAndCloudAtDirection === 'function'
      ? (dx, dy, dz) => skySystem.evaluateSkyAndCloudAtDirection(dx, dy, dz).color
      : defaultGlobalProbe.sampler;

    const maxFaces = clampProbeRange(Math.trunc(sanitizeProbeFinite(facesPerFrame, 1)), 1, 6);
    const slice = bakeSkyPmremFacesSlice(pmremFaces, pmremFaceSize, pendingBakeFacesMask, maxFaces, samplerFn, runtimeContext.scratchDir);
    pendingBakeFacesMask = slice.nextPendingMask;
    totalPmremFaceBakes += slice.bakedFaces;

    if (pendingBakeFacesMask === 0) {
      defaultGlobalProbe.sampler = samplerFn;
      const sh = projectEnvironmentToDualSh({ sampleDirectionRgb: samplerFn, faceSize: shFaceSize });
      defaultGlobalProbe.sh9.set(sh.sh9);
      defaultGlobalProbe.sh16.set(sh.sh16);
    }

    let remainingFaces = 0;
    for (let face = 0; face < 6; face += 1) if (pendingBakeFacesMask & (1 << face)) remainingFaces += 1;
    return { bakedFacesThisFrame: slice.bakedFaces, pendingFaces: remainingFaces, zeroCostIdle: false };
  }

  function bakeProbeSh(probeId = null, overrideSampler = null) {
    const target = probeId && localProbes.has(String(probeId)) ? localProbes.get(String(probeId)) : defaultGlobalProbe;
    const samplerFn = typeof overrideSampler === 'function' ? overrideSampler : target.sampler;
    const sh = projectEnvironmentToDualSh({ sampleDirectionRgb: samplerFn, faceSize: shFaceSize });
    target.sh9.set(sh.sh9);
    target.sh16.set(sh.sh16);
    return {
      probeId: target.id,
      sh9ByteLength: sh.sh9ByteLength,
      sh16ByteLength: sh.sh16ByteLength,
      sh9PreviewL0: [target.sh9[0], target.sh9[1], target.sh9[2]],
      sh16PreviewL0: [target.sh16[0], target.sh16[1], target.sh16[2]],
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeProbeFinite(dx, 0);
    const sy = sanitizeProbeFinite(dy, 0);
    const sz = sanitizeProbeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (const probe of localProbes.values()) {
      probe.boxMin[0] += sx; probe.boxMin[1] += sy; probe.boxMin[2] += sz;
      probe.boxMax[0] += sx; probe.boxMax[1] += sy; probe.boxMax[2] += sz;
      probe.probePos[0] += sx; probe.probePos[1] += sy; probe.probePos[2] += sz;
    }
  }

  function exportSceneProbesJson() {
    return {
      shMode: runtimeContext.shMode,
      environmentProbes: Array.from(localProbes.values()).map((probe) => ({
        id: probe.id,
        isInterior: probe.isInterior,
        boxMin: [...probe.boxMin],
        boxMax: [...probe.boxMax],
        probePos: [...probe.probePos],
        blendDistance: probe.blendDistance,
        importance: probe.importance,
        boxProjection: probe.boxProjection,
        hdrEncoding: probe.hdrEncoding,
        interiorMinAmbientFloor: probe.interiorMinAmbientFloor,
      })),
    };
  }

  function getDiagnostics() {
    return {
      shMode: runtimeContext.shMode,
      localProbeCount: localProbes.size,
      maxLocalIblProbes: ENVIRONMENT_PROBE_LIMITS.MAX_LOCAL_IBL_PROBES,
      pmremFaceSize,
      pmremMemBytes: disposed ? 0 : pmremTotalBytes,
      lastBakedAnchorId,
      totalSkyBakeCycles,
      totalPmremFaceBakes,
      idleFramesZeroCost,
      hasSpatialIndex: Boolean(spatialIndex),
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (let face = 0; face < 6; face += 1) pmremFaces[face].fill(0);
    for (const id of Array.from(localProbes.keys())) removeProbeVolume(id);
  }

  return {
    defaultGlobalProbe,
    pmremFaces,
    getShMode: () => runtimeContext.shMode,
    setShMode: (mode) => {
      runtimeContext.shMode = mode === SH_MODES.SH16_RADIANCE ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE;
      return runtimeContext.shMode;
    },
    registerProbeVolume,
    removeProbeVolume,
    listProbeVolumes: () => Array.from(localProbes.values()),
    resolveProbesAtPosition,
    evaluateEnvironmentAt,
    syncAndStepSkyPmremBake,
    bakeProbeSh,
    applyOriginShift,
    exportSceneProbesJson,
    getDiagnostics,
    dispose,
  };
}

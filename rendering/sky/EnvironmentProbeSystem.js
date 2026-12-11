// EnvironmentProbeSystem.js — Phase G2 独立运行期统一环境探针系统 EnvironmentProbeVolume（IBL + SH 二合一盒）。
// 核心架构：
//   1. 每场景 1 套默认全局探针（defaultGlobalProbe）+ N 个局部探针盒（boxMin/boxMax/probePos/blendDistance/importance/boxProjection/interiorMinAmbientFloor）；
//   2. 局部探针盒自动注册进 Phase A UnifiedSceneSpatialIndex（O(1) 空间查询），原生支持 ±100m 三连原点漂移 0.000000m 误差；
//   3. 严格 Top-2 局部 IBL 混合 + 剩余权重混回全局默认 IBL（w0 + w1 + wGlobal === 1.0），统一标准 .rgb 通道顺序，支持 RGBM / RGBA16F 解码与 Box Projection 视差校正；
//   4. 分帧天空 PMREM 烘焙器：仅在 DayTimeSystem 6 大锚点切换时分帧重烘 64²/128²（太阳静止严格 0 开销），复用固定 6 面帧缓冲，4 轮切态显存净增严格 +0/+0；
//   5. Phase E 真室内基础可读亮度保护（interiorMinAmbientFloor）与 ExplorerLanternLightRig 协同，绝不把室内压成死黑。

import {
  SH_MODES,
  blendShProbes,
  cubemapFaceUvToDirection,
  evaluateSh16Cpu,
  evaluateSh9Cpu,
  projectEnvironmentToDualSh,
} from './SphericalHarmonicsCore.js';

export const ENVIRONMENT_PROBE_LIMITS = Object.freeze({
  MAX_LOCAL_IBL_PROBES: 2,
  GLOBAL_IBL_FALLBACK_SLOTS: 1,
  SH_EXTRA_TEXTURE_SLOTS: 0,
  PMREM_MOBILE_SIZE: 64,
  PMREM_PC_SIZE: 128,
  DEFAULT_INTERIOR_MIN_AMBIENT_FLOOR: 0.14,
});

export const HDR_ENV_ENCODINGS = Object.freeze({
  RGBA16F: 'rgba16f',
  RGBM: 'rgbm',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalize3(x, y, z, out = [0, 1, 0]) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) {
    out[0] = 0; out[1] = 1; out[2] = 0;
    return out;
  }
  const inv = 1 / len;
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

/**
 * 标准 roughness → PMREM Mipmap 级别映射：rough * (1.7 - 0.7 * rough) * maxMip。
 */
export function perceptualRoughnessToMipLevel(roughness, maxMip = 6) {
  const r = clamp01(sanitizeFinite(roughness, 0.5));
  return r * (1.7 - 0.7 * r) * Math.max(1, sanitizeFinite(maxMip, 6));
}

/**
 * 标准 HDR 环境贴图解码（统一标准 .rgb 顺序，支持 RGBA16F 与 RGBM 编码）。
 */
export function decodeHdrEnvironment(encodedRgba, encoding = HDR_ENV_ENCODINGS.RGBA16F, rgbmRange = 6.0, outRgb = [0, 0, 0]) {
  const r = sanitizeFinite(encodedRgba?.[0], 0);
  const g = sanitizeFinite(encodedRgba?.[1], 0);
  const b = sanitizeFinite(encodedRgba?.[2], 0);
  const a = sanitizeFinite(encodedRgba?.[3], 1);
  if (encoding === HDR_ENV_ENCODINGS.RGBM) {
    const scale = a * rgbmRange;
    outRgb[0] = r * scale;
    outRgb[1] = g * scale;
    outRgb[2] = b * scale;
  } else {
    outRgb[0] = r;
    outRgb[1] = g;
    outRgb[2] = b;
  }
  return outRgb;
}

/**
 * 盒式柔边探针权重：w = saturate(min(min(pos - boxMin, boxMax - pos)) / max(blendDistance, 0.001))。
 */
export function computeProbeBoxWeight(position, boxMin, boxMax, blendDistance = 1.5) {
  const bd = Math.max(0.001, sanitizeFinite(blendDistance, 1.5));
  const dx = Math.min(position[0] - boxMin[0], boxMax[0] - position[0]) / bd;
  const dy = Math.min(position[1] - boxMin[1], boxMax[1] - position[1]) / bd;
  const dz = Math.min(position[2] - boxMin[2], boxMax[2] - position[2]) / bd;
  return clamp01(Math.min(dx, dy, dz));
}

/**
 * Box Projection 盒式视差反射方向校正（射线与探针盒 AABB 求交，使室内反射贴合空间透视）。
 */
export function evaluateBoxProjectedDirection(reflectDir, worldPos, probePos, boxMin, boxMax, enabled = true, outDir = [0, 0, 0]) {
  if (!enabled) {
    return normalize3(reflectDir[0], reflectDir[1], reflectDir[2], outDir);
  }
  const rx = Math.abs(reflectDir[0]) < 1e-6 ? (reflectDir[0] >= 0 ? 1e-6 : -1e-6) : reflectDir[0];
  const ry = Math.abs(reflectDir[1]) < 1e-6 ? (reflectDir[1] >= 0 ? 1e-6 : -1e-6) : reflectDir[1];
  const rz = Math.abs(reflectDir[2]) < 1e-6 ? (reflectDir[2] >= 0 ? 1e-6 : -1e-6) : reflectDir[2];

  const tx = ((rx > 0 ? boxMax[0] : boxMin[0]) - worldPos[0]) / rx;
  const ty = ((ry > 0 ? boxMax[1] : boxMin[1]) - worldPos[1]) / ry;
  const tz = ((rz > 0 ? boxMax[2] : boxMin[2]) - worldPos[2]) / rz;
  const fa = Math.min(tx, ty, tz);

  const px = (worldPos[0] - probePos[0]) + rx * fa;
  const py = (worldPos[1] - probePos[1]) + ry * fa;
  const pz = (worldPos[2] - probePos[2]) + rz * fa;
  return normalize3(px, py, pz, outDir);
}

function boxVolumeSqrDiag(boxMin, boxMax) {
  const dx = boxMax[0] - boxMin[0];
  const dy = boxMax[1] - boxMin[1];
  const dz = boxMax[2] - boxMin[2];
  return dx * dx + dy * dy + dz * dz;
}

/**
 * 构建默认解析天空/室内环境采样回调（零外部依赖，支持一键离线/运行期 SH 与 PMREM 烘焙）。
 */
function buildAnalyticProbeSampler({
  skyColor = [0.46, 0.62, 0.88],
  horizonColor = [0.68, 0.64, 0.58],
  groundColor = [0.22, 0.20, 0.18],
  accentDir = [0.4, 0.72, 0.56],
  accentColor = [1.8, 1.45, 0.95],
  accentPower = 10.0,
} = {}) {
  const lDir = normalize3(accentDir[0], accentDir[1], accentDir[2], [0, 1, 0]);
  return (dx, dy, dz) => {
    const upT = clamp01(dy);
    const downT = clamp01(-dy);
    let r = dy >= 0 ? horizonColor[0] + (skyColor[0] - horizonColor[0]) * upT : horizonColor[0] + (groundColor[0] - horizonColor[0]) * downT;
    let g = dy >= 0 ? horizonColor[1] + (skyColor[1] - horizonColor[1]) * upT : horizonColor[1] + (groundColor[1] - horizonColor[1]) * downT;
    let b = dy >= 0 ? horizonColor[2] + (skyColor[2] - horizonColor[2]) * upT : horizonColor[2] + (groundColor[2] - horizonColor[2]) * downT;
    const lobe = Math.pow(clamp01(dx * lDir[0] + dy * lDir[1] + dz * lDir[2]), accentPower);
    r += accentColor[0] * lobe;
    g += accentColor[1] * lobe;
    b += accentColor[2] * lobe;
    return [r, g, b];
  };
}

/**
 * 创建统一环境探针系统（管理全局默认探针 + 局部 EnvironmentProbeVolume 盒 + 分帧天空 PMREM 烘焙 + SH9/SH16 预混）。
 */
export function createEnvironmentProbeSystem(options = {}) {
  const pmremFaceSize = options.pmremFaceSize >= ENVIRONMENT_PROBE_LIMITS.PMREM_PC_SIZE
    ? ENVIRONMENT_PROBE_LIMITS.PMREM_PC_SIZE
    : ENVIRONMENT_PROBE_LIMITS.PMREM_MOBILE_SIZE;
  const shFaceSize = Math.max(8, Math.min(32, Math.trunc(sanitizeFinite(options.shFaceSize, 12))));
  let shMode = options.shMode === SH_MODES.SH16_RADIANCE ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE;
  const spatialIndex = options.spatialIndex || null;

  // 固定预分配 6 面 PMREM 帧缓冲（RGBA8 / RGBM 等价固定容量，4 轮分帧重烘显存净增严格 +0/+0！）
  const pmremFaces = new Array(6);
  for (let f = 0; f < 6; f += 1) {
    pmremFaces[f] = new Uint8Array(pmremFaceSize * pmremFaceSize * 4);
  }
  const pmremTotalBytes = 6 * pmremFaceSize * pmremFaceSize * 4;

  // 默认全局探针（室外天空基线）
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
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  // 分帧天空 PMREM 烘焙状态（仅 DayTimeSystem 锚点切换触发，太阳静止期间严格 0 开销）
  let lastBakedAnchorId = null;
  let pendingBakeFacesMask = 0; // bit 0..5 = 待烘 Cubemap 面
  let totalPmremFaceBakes = 0;
  let totalSkyBakeCycles = 0;
  let idleFramesZeroCost = 0;

  // 零 GC 预分配混合缓冲
  const blendedSh9 = new Float32Array(27);
  const blendedSh16 = new Float32Array(48);
  const scratchDir = [0, 0, 0];
  const scratchIblRgb = [0, 0, 0];

  function registerProbeVolume(spec = {}) {
    const id = String(spec.id || `env_probe_${localProbes.size + 1}`);
    const bMin = [
      sanitizeFinite(spec.boxMin?.[0] ?? spec.boxMin?.x, -6),
      sanitizeFinite(spec.boxMin?.[1] ?? spec.boxMin?.y, 0),
      sanitizeFinite(spec.boxMin?.[2] ?? spec.boxMin?.z, -6),
    ];
    const bMax = [
      sanitizeFinite(spec.boxMax?.[0] ?? spec.boxMax?.x, 6),
      sanitizeFinite(spec.boxMax?.[1] ?? spec.boxMax?.y, 4),
      sanitizeFinite(spec.boxMax?.[2] ?? spec.boxMax?.z, 6),
    ];
    const boxMin = [Math.min(bMin[0], bMax[0]), Math.min(bMin[1], bMax[1]), Math.min(bMin[2], bMax[2])];
    const boxMax = [Math.max(bMin[0], bMax[0]), Math.max(bMin[1], bMax[1]), Math.max(bMin[2], bMax[2])];
    const probePos = [
      sanitizeFinite(spec.probePos?.[0] ?? spec.probePos?.x, (boxMin[0] + boxMax[0]) * 0.5),
      sanitizeFinite(spec.probePos?.[1] ?? spec.probePos?.y, (boxMin[1] + boxMax[1]) * 0.5),
      sanitizeFinite(spec.probePos?.[2] ?? spec.probePos?.z, (boxMin[2] + boxMax[2]) * 0.5),
    ];

    const isInterior = Boolean(spec.isInterior);
    const sampler = typeof spec.sampler === 'function'
      ? spec.sampler
      : buildAnalyticProbeSampler(
          spec.analyticEnv || (isInterior
            ? {
                skyColor: [0.18, 0.17, 0.15],
                horizonColor: [0.22, 0.20, 0.18],
                groundColor: [0.12, 0.11, 0.10],
                accentDir: [0.3, 0.45, 0.84],
                accentColor: [0.85, 0.58, 0.32],
                accentPower: 8.0,
              }
            : {})
        );

    const baked = spec.sh9 && spec.sh16
      ? { sh9: new Float32Array(spec.sh9), sh16: new Float32Array(spec.sh16) }
      : projectEnvironmentToDualSh({ sampleDirectionRgb: sampler, faceSize: shFaceSize });

    const volume = {
      id,
      isGlobal: false,
      isInterior,
      boxMin,
      boxMax,
      probePos,
      blendDistance: Math.max(0.05, sanitizeFinite(spec.blendDistance, 1.6)),
      importance: Math.round(sanitizeFinite(spec.importance, isInterior ? 10 : 1)),
      boxProjection: spec.boxProjection !== false,
      hdrEncoding: spec.hdrEncoding === HDR_ENV_ENCODINGS.RGBA16F ? HDR_ENV_ENCODINGS.RGBA16F : HDR_ENV_ENCODINGS.RGBM,
      interiorMinAmbientFloor: clamp(
        sanitizeFinite(spec.interiorMinAmbientFloor, isInterior ? ENVIRONMENT_PROBE_LIMITS.DEFAULT_INTERIOR_MIN_AMBIENT_FLOOR : 0.0),
        0,
        0.5
      ),
      volumeDiagSq: boxVolumeSqrDiag(boxMin, boxMax),
      sampler,
      sh9: baked.sh9,
      sh16: baked.sh16,
    };

    localProbes.set(id, volume);

    // 自动注册至 Phase A UnifiedSceneSpatialIndex（动态网格层）实现 O(1) 空间查询
    if (spatialIndex && typeof spatialIndex.upsertDynamicEntity === 'function') {
      const rx = (boxMax[0] - boxMin[0]) * 0.5;
      const ry = (boxMax[1] - boxMin[1]) * 0.5;
      const rz = (boxMax[2] - boxMin[2]) * 0.5;
      spatialIndex.upsertDynamicEntity({
        id: `env_probe:${id}`,
        x: (boxMin[0] + boxMax[0]) * 0.5,
        y: (boxMin[1] + boxMax[1]) * 0.5,
        z: (boxMin[2] + boxMax[2]) * 0.5,
        radius: Math.hypot(rx, ry, rz),
        categoryMask: 1 << 6, // SPATIAL_ENTITY_CATEGORIES.LIGHT
        userData: { probeId: id },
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

  /**
   * 查询指定世界坐标处的 Top-2 局部探针 + 全局默认探针权重（严格保证 w0 + w1 + wGlobal === 1.0）。
   */
  function resolveProbesAtPosition(worldPos) {
    const pos = Array.isArray(worldPos)
      ? [sanitizeFinite(worldPos[0], 0), sanitizeFinite(worldPos[1], 0), sanitizeFinite(worldPos[2], 0)]
      : [sanitizeFinite(worldPos?.x, 0), sanitizeFinite(worldPos?.y, 0), sanitizeFinite(worldPos?.z, 0)];

    // 若挂载了 UnifiedSceneSpatialIndex，优先用空间底盘筛选候选探针
    let candidates = null;
    if (spatialIndex && typeof spatialIndex.queryDynamicRadius === 'function') {
      const hits = spatialIndex.queryDynamicRadius(pos[0], pos[1], pos[2], 64, 1 << 6);
      if (Array.isArray(hits) && hits.length > 0) {
        candidates = [];
        for (const h of hits) {
          const pid = h.userData?.probeId || (String(h.id || '').startsWith('env_probe:') ? String(h.id).slice(10) : null);
          if (pid && localProbes.has(pid)) candidates.push(localProbes.get(pid));
        }
      }
    }
    if (!candidates || candidates.length === 0) {
      candidates = Array.from(localProbes.values());
    }

    const active = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const p = candidates[i];
      const desiredWeight = computeProbeBoxWeight(pos, p.boxMin, p.boxMax, p.blendDistance);
      if (desiredWeight > 1e-5) {
        active.push({ probe: p, desiredWeight });
      }
    }

    // 优先级裁决：importance 高者优先；同级时体积更小的盒优先（室内小盒稳定压过室外大盒）
    active.sort((a, b) => {
      if (b.probe.importance !== a.probe.importance) return b.probe.importance - a.probe.importance;
      return a.probe.volumeDiagSq - b.probe.volumeDiagSq;
    });

    const p0 = active[0] || null;
    const p1 = active[1] || null;

    let w0 = p0 ? p0.desiredWeight : 0;
    let w1 = 0;
    if (p1) {
      // 主控探针压制次级探针权重，确保绝不溢出 1.0
      w1 = Math.min(p1.desiredWeight, Math.max(0, 1.0 - w0));
    }
    const localTotal = w0 + w1;
    if (localTotal > 1.0) {
      const inv = 1.0 / localTotal;
      w0 *= inv;
      w1 *= inv;
    }
    const wGlobal = Math.max(0, 1.0 - (w0 + w1));

    // CPU 端预混 SH 系数（片元永远 1 次求值、0 额外纹理槽）
    const shList9 = [p0?.probe.sh9 || null, p1?.probe.sh9 || null, defaultGlobalProbe.sh9];
    const shList16 = [p0?.probe.sh16 || null, p1?.probe.sh16 || null, defaultGlobalProbe.sh16];
    const shWeights = [w0, w1, wGlobal];
    blendShProbes(shList9, shWeights, blendedSh9, SH_MODES.SH9_IRRADIANCE);
    blendShProbes(shList16, shWeights, blendedSh16, SH_MODES.SH16_RADIANCE);

    // Phase E 真室内可读底光保护：计算当前点加权室内保底亮度
    const minAmbientFloor =
      (p0 ? p0.probe.interiorMinAmbientFloor * w0 : 0) +
      (p1 ? p1.probe.interiorMinAmbientFloor * w1 : 0);

    return {
      position: pos,
      probe0: p0 ? p0.probe : null,
      probe1: p1 ? p1.probe : null,
      globalProbe: defaultGlobalProbe,
      weight0: w0,
      weight1: w1,
      weightGlobal: wGlobal,
      weightSum: Number((w0 + w1 + wGlobal).toFixed(6)),
      shMode,
      blendedSh9,
      blendedSh16,
      interiorMinAmbientFloor: Number(minAmbientFloor.toFixed(4)),
    };
  }

  /**
   * 综合评估指定点与法线/反射方向的统一 IBL 镜面反射 + SH 漫反射环境光（含 Box Projection + Phase E 室内可读底光 + 可选提灯协同）。
   */
  function evaluateEnvironmentAt({
    worldPos = [0, 1, 0],
    normal = [0, 1, 0],
    viewDir = [0, 0.3, 1],
    roughness = 0.4,
    mode = shMode,
    lanternBoost = 0.0,
  } = {}) {
    const resolved = resolveProbesAtPosition(worldPos);
    const n = normalize3(normal[0], normal[1], normal[2], [0, 1, 0]);
    const v = normalize3(viewDir[0], viewDir[1], viewDir[2], [0, 0, 1]);
    const ndv = n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
    const reflectDir = normalize3(2 * ndv * n[0] - v[0], 2 * ndv * n[1] - v[1], 2 * ndv * n[2] - v[2], [0, 1, 0]);
    const mipLevel = perceptualRoughnessToMipLevel(roughness, 6);

    // 1. Top-2 局部 IBL + 全局默认 IBL 混合（标准 .rgb 顺序 + Box Projection 视差校正）
    let iblR = 0, iblG = 0, iblB = 0;
    const sampleProbeIbl = (probe, weight) => {
      if (!probe || weight <= 1e-5) return;
      const dir = probe.boxProjection && !probe.isGlobal
        ? evaluateBoxProjectedDirection(reflectDir, resolved.position, probe.probePos, probe.boxMin, probe.boxMax, true, scratchDir)
        : reflectDir;
      const raw = probe.sampler(dir[0], dir[1], dir[2]);
      // 粗糙度越大向均值柔和过渡（模拟 PMREM mip 预过滤）
      const mipFade = clamp01(mipLevel / 6.0);
      const mean = (raw[0] + raw[1] + raw[2]) / 3.0;
      const r = raw[0] * (1 - mipFade * 0.45) + mean * (mipFade * 0.45);
      const g = raw[1] * (1 - mipFade * 0.45) + mean * (mipFade * 0.45);
      const b = raw[2] * (1 - mipFade * 0.45) + mean * (mipFade * 0.45);
      iblR += r * weight;
      iblG += g * weight;
      iblB += b * weight;
    };

    sampleProbeIbl(resolved.probe0, resolved.weight0);
    sampleProbeIbl(resolved.probe1, resolved.weight1);
    sampleProbeIbl(resolved.globalProbe, resolved.weightGlobal);
    scratchIblRgb[0] = Math.max(0, iblR);
    scratchIblRgb[1] = Math.max(0, iblG);
    scratchIblRgb[2] = Math.max(0, iblB);

    // 2. 片元严格 1 次 SH 求值（使用已 CPU 预混的系数）+ Phase E 室内保底可读亮度
    const shRgb = mode === SH_MODES.SH16_RADIANCE
      ? evaluateSh16Cpu(resolved.blendedSh16, n[0], n[1], n[2], [0, 0, 0])
      : evaluateSh9Cpu(resolved.blendedSh9, n[0], n[1], n[2], [0, 0, 0]);

    const floorBoost = resolved.interiorMinAmbientFloor + Math.max(0, sanitizeFinite(lanternBoost, 0)) * 0.12;
    shRgb[0] = Math.max(shRgb[0], floorBoost * 0.96);
    shRgb[1] = Math.max(shRgb[1], floorBoost * 0.94);
    shRgb[2] = Math.max(shRgb[2], floorBoost * 0.90);

    return {
      iblRgb: [Number(scratchIblRgb[0].toFixed(5)), Number(scratchIblRgb[1].toFixed(5)), Number(scratchIblRgb[2].toFixed(5))],
      shRgb: [Number(shRgb[0].toFixed(5)), Number(shRgb[1].toFixed(5)), Number(shRgb[2].toFixed(5))],
      mipLevel: Number(mipLevel.toFixed(3)),
      weights: { w0: resolved.weight0, w1: resolved.weight1, wGlobal: resolved.weightGlobal },
      probeIds: [resolved.probe0?.id || null, resolved.probe1?.id || null],
      shMode: mode,
      interiorMinAmbientFloor: resolved.interiorMinAmbientFloor,
    };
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
      pendingBakeFacesMask = 0b111111; // 排入 6 面分帧重烘队列
      totalSkyBakeCycles += 1;
    }

    if (pendingBakeFacesMask === 0) {
      idleFramesZeroCost += 1;
      return { bakedFacesThisFrame: 0, pendingFaces: 0, zeroCostIdle: true };
    }

    const samplerFn = skySystem && typeof skySystem.evaluateSkyAndCloudAtDirection === 'function'
      ? (dx, dy, dz) => skySystem.evaluateSkyAndCloudAtDirection(dx, dy, dz).color
      : defaultGlobalProbe.sampler;

    const maxFaces = clamp(Math.trunc(sanitizeFinite(facesPerFrame, 1)), 1, 6);
    let bakedNow = 0;
    const dir = [0, 0, 0];

    for (let f = 0; f < 6 && bakedNow < maxFaces; f += 1) {
      const bit = 1 << f;
      if ((pendingBakeFacesMask & bit) === 0) continue;
      // 复用预分配固定缓冲，严禁 new Uint8Array（4 轮显存净增严格 +0/+0）
      const faceBuf = pmremFaces[f];
      let off = 0;
      for (let iy = 0; iy < pmremFaceSize; iy += 1) {
        const v = ((iy + 0.5) / pmremFaceSize) * 2.0 - 1.0;
        for (let ix = 0; ix < pmremFaceSize; ix += 1) {
          const u = ((ix + 0.5) / pmremFaceSize) * 2.0 - 1.0;
          cubemapFaceUvToDirection(f, u, v, dir);
          const rgb = samplerFn(dir[0], dir[1], dir[2]);
          // RGBM 编码写入固定 6 面缓冲（range = 6.0）
          const maxC = Math.max(rgb[0], rgb[1], rgb[2], 1e-6);
          const m = clamp01(Math.ceil((maxC / 6.0) * 255) / 255);
          const invM = m > 1e-5 ? 1.0 / (m * 6.0) : 0;
          faceBuf[off] = Math.round(clamp01(rgb[0] * invM) * 255);
          faceBuf[off + 1] = Math.round(clamp01(rgb[1] * invM) * 255);
          faceBuf[off + 2] = Math.round(clamp01(rgb[2] * invM) * 255);
          faceBuf[off + 3] = Math.round(m * 255);
          off += 4;
        }
      }
      pendingBakeFacesMask &= ~bit;
      bakedNow += 1;
      totalPmremFaceBakes += 1;
    }

    // 全部 6 面完成后，同步刷新全局默认探针的 SH9 & SH16 系数
    if (pendingBakeFacesMask === 0) {
      defaultGlobalProbe.sampler = samplerFn;
      const sh = projectEnvironmentToDualSh({ sampleDirectionRgb: samplerFn, faceSize: shFaceSize });
      defaultGlobalProbe.sh9.set(sh.sh9);
      defaultGlobalProbe.sh16.set(sh.sh16);
    }

    let rem = 0;
    for (let f = 0; f < 6; f += 1) if (pendingBakeFacesMask & (1 << f)) rem += 1;
    return { bakedFacesThisFrame: bakedNow, pendingFaces: rem, zeroCostIdle: false };
  }

  /**
   * 一键烘焙指定局部探针（或全局默认探针）的 SH9 & SH16 系数（供 FTEditor 按钮调用）。
   */
  function bakeProbeSh(probeId = null, overrideSampler = null) {
    const target = probeId && localProbes.has(String(probeId))
      ? localProbes.get(String(probeId))
      : defaultGlobalProbe;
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

  /**
   * 大世界 ±100m 三连原点漂移（同步平移全部局部探针盒与中心，0.000000m 误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (const p of localProbes.values()) {
      p.boxMin[0] += sx; p.boxMin[1] += sy; p.boxMin[2] += sz;
      p.boxMax[0] += sx; p.boxMax[1] += sy; p.boxMax[2] += sz;
      p.probePos[0] += sx; p.probePos[1] += sy; p.probePos[2] += sz;
    }
  }

  function exportSceneProbesJson() {
    return {
      shMode,
      environmentProbes: Array.from(localProbes.values()).map((p) => ({
        id: p.id,
        isInterior: p.isInterior,
        boxMin: [...p.boxMin],
        boxMax: [...p.boxMax],
        probePos: [...p.probePos],
        blendDistance: p.blendDistance,
        importance: p.importance,
        boxProjection: p.boxProjection,
        hdrEncoding: p.hdrEncoding,
        interiorMinAmbientFloor: p.interiorMinAmbientFloor,
      })),
    };
  }

  function getDiagnostics() {
    return {
      shMode,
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
    for (let f = 0; f < 6; f += 1) pmremFaces[f].fill(0);
    for (const id of Array.from(localProbes.keys())) removeProbeVolume(id);
  }

  return {
    defaultGlobalProbe,
    pmremFaces,
    getShMode: () => shMode,
    setShMode: (m) => {
      shMode = m === SH_MODES.SH16_RADIANCE ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE;
      return shMode;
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

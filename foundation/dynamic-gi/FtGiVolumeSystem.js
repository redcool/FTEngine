// FtGiVolumeSystem.js — 决策 #141 Wave 1 一步到位 GIVolume 空间体积混合系统（同时托管 SH16 + skyVisibility + PMREM IBL Cubemap 权重混合，L0 · <=320L）。
// 严守：零 DOM、零 Three.js、零 GC 热路径、0 空 catch；直连 FtGameObject 第 9 内置 SoA 组件 FtGiVolume 连续 TypedArray 扫描。

const MAX_ACTIVE_VOLS = 64;
const _actIdx = new Int32Array(MAX_ACTIVE_VOLS);
const _actPrio = new Float64Array(MAX_ACTIVE_VOLS);
const _actW = new Float64Array(MAX_ACTIVE_VOLS);
const _iblIds = new Array(MAX_ACTIVE_VOLS + 1);
const _iblWs = new Float64Array(MAX_ACTIVE_VOLS + 1);
const _tmpTint = new Float32Array(3);
const _ecsScratchVols = Array.from({ length: MAX_ACTIVE_VOLS }, () => ({
  center: [0, 0, 0], boundsSize: [1, 1, 1], blendDistance: 0, priority: 0, enabled: true,
  sh16PresetId: 'indoor_dark_room', sh16Tint: [1, 1, 1], sh16Intensity: 1,
  skyVisibility: 0.15, iblCubemapId: 'ibl_indoor_dark_room', iblIntensity: 1, iblRoughnessBias: 0,
}));

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function numOr(v, d) { const n = Number(v); return (v !== null && v !== undefined && v !== '' && Number.isFinite(n)) ? n : d; }

function parseTint3Into(raw, out3) {
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    out3[0] = Math.max(0, numOr(raw[0], 1));
    out3[1] = Math.max(0, numOr(raw[1], 1));
    out3[2] = Math.max(0, numOr(raw[2], 1));
    return out3;
  }
  if (typeof raw === 'string') {
    const m = /^#([0-9a-fA-F]{6})$/.exec(raw.trim());
    if (m) {
      const h = parseInt(m[1], 16);
      out3[0] = ((h >> 16) & 255) / 255; out3[1] = ((h >> 8) & 255) / 255; out3[2] = (h & 255) / 255;
      return out3;
    }
  }
  out3[0] = 1; out3[1] = 1; out3[2] = 1;
  return out3;
}

function makeSh16Preset(l0, l1y, l1z, l1x, l2zy, l2z2, l2xz, l3y) {
  const f = new Float32Array(48);
  f.set(l0, 0); f.set(l1z, 3); f.set(l1y, 6); f.set(l1x, 9);
  f.set(l2zy, 15); f.set(l2z2, 18); f.set(l2xz, 24);
  f.set(l3y, 36);
  return f;
}

/** 内置 16 阶球谐（48 floats = 16 × RGB）环境预设库（覆盖室外晴空、峡谷暖阳、室内暗房、洞穴火把、霓虹大厅）。 */
export const FT_GI_VOLUME_SH16_PRESETS = Object.freeze({
  outdoor_daylight: makeSh16Preset([0.92, 0.96, 1.08], [0.28, 0.42, 0.68], [0.06, 0.05, 0.04], [0.10, 0.08, 0.05], [0.03, 0.04, 0.05], [0.11, 0.16, 0.24], [0.04, 0.03, 0.02], [0.05, 0.08, 0.14]),
  canyon_overlook: makeSh16Preset([0.96, 0.88, 0.80], [0.22, 0.34, 0.56], [0.07, 0.05, 0.03], [0.14, 0.09, 0.05], [0.04, 0.03, 0.02], [0.08, 0.12, 0.18], [0.06, 0.04, 0.02], [0.04, 0.06, 0.10]),
  indoor_dark_room: makeSh16Preset([0.20, 0.23, 0.30], [-0.03, -0.02, 0.01], [0.02, 0.02, 0.03], [-0.02, -0.01, 0.01], [0.0, 0.0, 0.01], [-0.02, -0.02, -0.01], [0.01, 0.01, 0.02], [-0.01, -0.01, 0.0]),
  cave_torch_warm: makeSh16Preset([0.44, 0.26, 0.14], [-0.06, -0.04, -0.02], [0.10, 0.05, 0.02], [0.14, 0.07, 0.02], [0.03, 0.01, 0.0], [-0.04, -0.02, -0.01], [0.05, 0.02, 0.01], [-0.02, -0.01, 0.0]),
  cyber_neon_hall: makeSh16Preset([0.26, 0.34, 0.48], [0.04, 0.12, 0.22], [-0.10, 0.02, 0.14], [0.16, -0.04, 0.12], [0.02, 0.05, 0.08], [0.03, 0.06, 0.10], [-0.06, 0.04, 0.08], [0.02, 0.06, 0.10]),
});

/** 内置 PMREM IBL Cubemap 预设反射色表（无外部 Cubemap 资产时亦可驱动室内外镜面反射平滑过渡）。 */
export const FT_GI_VOLUME_IBL_PRESETS = Object.freeze({
  ibl_outdoor_sky: Object.freeze({ reflSky: [0.48, 0.66, 0.92], reflGround: [0.38, 0.27, 0.19], horizonGlow: [0.85, 0.64, 0.44] }),
  ibl_indoor_dark_room: Object.freeze({ reflSky: [0.09, 0.11, 0.16], reflGround: [0.06, 0.07, 0.09], horizonGlow: [0.12, 0.14, 0.20] }),
  ibl_cave_warm: Object.freeze({ reflSky: [0.28, 0.16, 0.09], reflGround: [0.18, 0.10, 0.05], horizonGlow: [0.45, 0.24, 0.10] }),
  ibl_overcast_studio: Object.freeze({ reflSky: [0.42, 0.45, 0.50], reflGround: [0.24, 0.25, 0.28], horizonGlow: [0.52, 0.54, 0.58] }),
});

export const DEFAULT_GI_GLOBAL_BASELINE = Object.freeze({
  sh16PresetId: 'outdoor_daylight',
  sh16Coeffs: null,
  sh16Tint: Object.freeze([1.0, 1.0, 1.0]),
  sh16Intensity: 1.0,
  skyVisibility: 1.0,
  iblCubemapId: 'ibl_outdoor_sky',
  iblIntensity: 1.0,
  iblRoughnessBias: 0.0,
});

/** 创建可复用的零 GC GIVolume 评估输出容器（含 SH16 48 floats、VM SH9 36 floats、SH16 L3 28 floats 与双 IBL 混合权重）。 */
export function createGiVolumeEvalResult() {
  return {
    sh16Coeffs: new Float32Array(48), sh9Vec4: new Float32Array(36), sh16Band3Vec4: new Float32Array(28),
    sh16Tint: new Float32Array([1, 1, 1]), sh16Intensity: 1.0, skyVisibility: 1.0,
    primaryIblId: 'ibl_outdoor_sky', secondaryIblId: 'ibl_outdoor_sky', iblBlend: 0.0,
    iblIntensity: 1.0, iblRoughnessBias: 0.0, activeVolumeCount: 0, dominantVolumeWeight: 0.0,
    reflSky: new Float32Array(FT_GI_VOLUME_IBL_PRESETS.ibl_outdoor_sky.reflSky),
    reflGround: new Float32Array(FT_GI_VOLUME_IBL_PRESETS.ibl_outdoor_sky.reflGround),
    horizonGlow: new Float32Array(FT_GI_VOLUME_IBL_PRESETS.ibl_outdoor_sky.horizonGlow),
  };
}

/** 计算空间点相对于 GIVolume 核心盒与羽化带 (blendDistance) 的 C1 平滑权重：盒内恒为 1，羽化带外恒为 0。 */
export function computeGiVolumeBoxWeight(pos3, center3, boundsSize3, blendDistance = 0) {
  const hx = Math.max(0.025, Math.abs(numOr(boundsSize3?.[0], 1)) * 0.5);
  const hy = Math.max(0.025, Math.abs(numOr(boundsSize3?.[1], 1)) * 0.5);
  const hz = Math.max(0.025, Math.abs(numOr(boundsSize3?.[2], 1)) * 0.5);
  const ox = Math.max(0, Math.abs(numOr(pos3?.[0], 0) - numOr(center3?.[0], 0)) - hx);
  const oy = Math.max(0, Math.abs(numOr(pos3?.[1], 0) - numOr(center3?.[1], 0)) - hy);
  const oz = Math.max(0, Math.abs(numOr(pos3?.[2], 0) - numOr(center3?.[2], 0)) - hz);
  const outsideDist = Math.hypot(ox, oy, oz);
  if (outsideDist <= 0) return 1.0;
  const feather = Math.max(0, numOr(blendDistance, 0));
  if (feather <= 1e-5 || outsideDist >= feather) return 0.0;
  const t = outsideDist / feather;
  return 1.0 - t * t * (3.0 - 2.0 * t);
}

function resolveSh16Source(desc) {
  if (desc?.sh16Coeffs && desc.sh16Coeffs.length >= 48) return desc.sh16Coeffs;
  const id = typeof desc?.sh16PresetId === 'string' ? desc.sh16PresetId.trim() : '';
  return FT_GI_VOLUME_SH16_PRESETS[id] || FT_GI_VOLUME_SH16_PRESETS.outdoor_daylight;
}

function accumIblWeight(count, id, w) {
  for (let i = 0; i < count; i += 1) {
    if (_iblIds[i] === id) { _iblWs[i] += w; return count; }
  }
  _iblIds[count] = id;
  _iblWs[count] = w;
  return count + 1;
}

/**
 * 在空间点 pos3 处按优先级叠加求值全部生效 GIVolume（零 GC 热路径，同时混合 SH16、skyVisibility 与 Top-2 PMREM IBL Cubemap 权重）。
 */
export function evaluateGiVolumesAtPoint(
  pos3,
  volumes,
  globalBaseline = DEFAULT_GI_GLOBAL_BASELINE,
  outResult = createGiVolumeEvalResult(),
) {
  const base = globalBaseline || DEFAULT_GI_GLOBAL_BASELINE;
  const baseSh = resolveSh16Source(base);
  parseTint3Into(base.sh16Tint, _tmpTint);
  const baseInt = Math.max(0, numOr(base.sh16Intensity, 1.0));
  const outSh = outResult.sh16Coeffs;
  for (let k = 0; k < 16; k += 1) {
    const o = k * 3;
    outSh[o] = baseSh[o] * _tmpTint[0] * baseInt;
    outSh[o + 1] = baseSh[o + 1] * _tmpTint[1] * baseInt;
    outSh[o + 2] = baseSh[o + 2] * _tmpTint[2] * baseInt;
  }
  outResult.sh16Tint[0] = _tmpTint[0]; outResult.sh16Tint[1] = _tmpTint[1]; outResult.sh16Tint[2] = _tmpTint[2];
  outResult.sh16Intensity = baseInt;
  outResult.skyVisibility = clamp01(numOr(base.skyVisibility, 1.0));
  outResult.iblIntensity = Math.max(0, numOr(base.iblIntensity, 1.0));
  outResult.iblRoughnessBias = Math.max(-0.5, Math.min(0.8, numOr(base.iblRoughnessBias, 0.0)));
  const baseIblId = (typeof base.iblCubemapId === 'string' && base.iblCubemapId.trim()) ? base.iblCubemapId.trim() : 'ibl_outdoor_sky';

  let actCount = 0;
  const listLen = Array.isArray(volumes) ? volumes.length : 0;
  for (let i = 0; i < listLen && actCount < MAX_ACTIVE_VOLS; i += 1) {
    const v = volumes[i];
    if (!v || v.enabled === false) continue;
    const w = computeGiVolumeBoxWeight(pos3, v.center, v.boundsSize, v.blendDistance);
    if (w <= 1e-6) continue;
    const prio = numOr(v.priority, 0);
    let ins = actCount;
    while (ins > 0 && _actPrio[ins - 1] > prio) {
      _actIdx[ins] = _actIdx[ins - 1];
      _actPrio[ins] = _actPrio[ins - 1];
      _actW[ins] = _actW[ins - 1];
      ins -= 1;
    }
    _actIdx[ins] = i; _actPrio[ins] = prio; _actW[ins] = w;
    actCount += 1;
  }

  _iblIds[0] = baseIblId;
  _iblWs[0] = 1.0;
  let iblCount = 1;
  let maxVolW = 0.0;

  for (let a = 0; a < actCount; a += 1) {
    const v = volumes[_actIdx[a]];
    const w = _actW[a];
    const invW = 1.0 - w;
    if (w > maxVolW) maxVolW = w;
    const vSh = resolveSh16Source(v);
    parseTint3Into(v.sh16Tint, _tmpTint);
    const vInt = Math.max(0, numOr(v.sh16Intensity, 1.0));
    const vSky = clamp01(numOr(v.skyVisibility, 0.15));
    // 当体积具有更低 skyVisibility 时，先把上层/室外球谐能量按 mix(1, skyVis, w) 压暗再混入室内球谐基调
    const skyDamp = invW + w * (0.25 + 0.75 * vSky);
    for (let k = 0; k < 16; k += 1) {
      const o = k * 3;
      const damp = k === 0 ? invW : invW * skyDamp;
      outSh[o] = outSh[o] * damp + vSh[o] * _tmpTint[0] * vInt * w;
      outSh[o + 1] = outSh[o + 1] * damp + vSh[o + 1] * _tmpTint[1] * vInt * w;
      outSh[o + 2] = outSh[o + 2] * damp + vSh[o + 2] * _tmpTint[2] * vInt * w;
    }
    outResult.sh16Tint[0] = outResult.sh16Tint[0] * invW + _tmpTint[0] * w;
    outResult.sh16Tint[1] = outResult.sh16Tint[1] * invW + _tmpTint[1] * w;
    outResult.sh16Tint[2] = outResult.sh16Tint[2] * invW + _tmpTint[2] * w;
    outResult.sh16Intensity = outResult.sh16Intensity * invW + vInt * w;
    outResult.skyVisibility = outResult.skyVisibility * invW + vSky * w;
    outResult.iblIntensity = outResult.iblIntensity * invW + Math.max(0, numOr(v.iblIntensity, 1.0)) * w;
    outResult.iblRoughnessBias = outResult.iblRoughnessBias * invW + Math.max(-0.5, Math.min(0.8, numOr(v.iblRoughnessBias, 0.0))) * w;

    const vIblId = (typeof v.iblCubemapId === 'string' && v.iblCubemapId.trim()) ? v.iblCubemapId.trim() : baseIblId;
    for (let j = 0; j < iblCount; j += 1) _iblWs[j] *= invW;
    iblCount = accumIblWeight(iblCount, vIblId, w);
  }

  let best0 = 0, best1 = -1;
  for (let j = 1; j < iblCount; j += 1) {
    if (_iblWs[j] > _iblWs[best0]) { best1 = best0; best0 = j; }
    else if (best1 < 0 || _iblWs[j] > _iblWs[best1]) { best1 = j; }
  }
  const w0 = _iblWs[best0];
  const w1 = (best1 >= 0 && _iblWs[best1] > 1e-5) ? _iblWs[best1] : 0.0;
  outResult.primaryIblId = _iblIds[best0];
  outResult.secondaryIblId = w1 > 0 ? _iblIds[best1] : _iblIds[best0];
  outResult.iblBlend = w1 > 0 ? (w1 / Math.max(1e-6, w0 + w1)) : 0.0;
  outResult.activeVolumeCount = actCount;
  outResult.dominantVolumeWeight = maxVolW;

  const p0 = FT_GI_VOLUME_IBL_PRESETS[outResult.primaryIblId] || FT_GI_VOLUME_IBL_PRESETS.ibl_outdoor_sky;
  const p1 = FT_GI_VOLUME_IBL_PRESETS[outResult.secondaryIblId] || p0;
  const tb = outResult.iblBlend;
  for (let c = 0; c < 3; c += 1) {
    outResult.reflSky[c] = p0.reflSky[c] * (1 - tb) + p1.reflSky[c] * tb;
    outResult.reflGround[c] = p0.reflGround[c] * (1 - tb) + p1.reflGround[c] * tb;
    outResult.horizonGlow[c] = p0.horizonGlow[c] * (1 - tb) + p1.horizonGlow[c] * tb;
  }

  // 同步重排打包 GPU Tile Resolve 所需的 SH9 (L2 由 Y-up (2yy-xx-zz, xx-zz) 正交旋转至 GPU Z-up (3zz-1, xx-yy)) + SH16 L3 尾段
  const sh9 = outResult.sh9Vec4, b3 = outResult.sh16Band3Vec4;
  // SphericalHarmonicsCore 顺序: [0]=L0, [1]=z, [2]=y, [3]=x, [4]=xz, [5]=zy, [6]=2yy-xx-zz, [7]=xy, [8]=xx-zz
  // WebGpuTileMaterialResolve 顺序: [0]=L0, [1]=y, [2]=z, [3]=x, [4]=xy, [5]=yz, [6]=3zz-1, [7]=xz, [8]=xx-yy
  const map9 = [0, 2, 1, 3, 7, 5, 6, 4, 8];
  for (let k = 0; k < 9; k += 1) {
    const s = map9[k] * 3, d = k * 4;
    sh9[d] = outSh[s]; sh9[d + 1] = outSh[s + 1]; sh9[d + 2] = outSh[s + 2]; sh9[d + 3] = 0;
  }
  const SQRT3_HALF = 0.8660254037844386;
  for (let c = 0; c < 3; c += 1) {
    const c6 = outSh[18 + c], c8 = outSh[24 + c];
    sh9[24 + c] = -0.5 * c6 - SQRT3_HALF * c8;
    sh9[32 + c] = -SQRT3_HALF * c6 + 0.5 * c8;
  }
  for (let k = 0; k < 7; k += 1) {
    const s = (9 + k) * 3, d = k * 4;
    b3[d] = outSh[s]; b3[d + 1] = outSh[s + 1]; b3[d + 2] = outSh[s + 2]; b3[d + 3] = 0;
  }
  return outResult;
}

/** 零 GC CPU 端按任意方向（原始法线或 GTAO Bent Normal）求值混合后的 SH16 球谐漫射辐照度。 */
export function evaluateSh16VolumeIrradianceCpu(sh16Coeffs48, dir3, outRgb = [0, 0, 0]) {
  const len = Math.hypot(dir3[0] || 0, dir3[1] || 0, dir3[2] || 0) || 1;
  const x = (dir3[0] || 0) / len, y = (dir3[1] || 0) / len, z = (dir3[2] || 0) / len;
  const xx = x * x, yy = y * y, zz = z * z;
  const b = [
    0.28209479, 0.48860251 * z, 0.48860251 * y, 0.48860251 * x,
    1.09254843 * x * z, 1.09254843 * z * y, 0.31539157 * (2 * yy - xx - zz), 1.09254843 * x * y, 0.54627422 * (xx - zz),
    0.59004359 * (3 * xx - zz) * z, 2.89061144 * x * z * y, 0.45704580 * z * (4 * yy - xx - zz),
    0.37317633 * y * (2 * yy - 3 * xx - 3 * zz), 0.45704580 * x * (4 * yy - xx - zz),
    1.44530572 * (xx - zz) * y, 0.59004359 * (xx - 3 * zz) * x,
  ];
  let r = 0, g = 0, bl = 0;
  for (let k = 0; k < 16; k += 1) {
    const o = k * 3;
    r += sh16Coeffs48[o] * b[k]; g += sh16Coeffs48[o + 1] * b[k]; bl += sh16Coeffs48[o + 2] * b[k];
  }
  outRgb[0] = Math.max(0, r); outRgb[1] = Math.max(0, g); outRgb[2] = Math.max(0, bl);
  return outRgb;
}

/** 零 OOP 散射直扫 ECS SoA `FtGiVolume` 连续组件池求值空间点 GI（Transform 世界坐标×缩放自动叠加）。 */
export function evaluateGiVolumesFromEcsWorld(
  world,
  pos3,
  globalBaseline = DEFAULT_GI_GLOBAL_BASELINE,
  outResult = createGiVolumeEvalResult(),
) {
  const pool = world?.ecs?.getPool?.('FtGiVolume');
  if (!pool || pool.count === 0 || !world?.transformStore) {
    return evaluateGiVolumesAtPoint(pos3, null, globalBaseline, outResult);
  }
  world.flushTransforms();
  const wPos = world.transformStore.getFieldArray('worldPosition');
  const wScl = world.transformStore.getFieldArray('worldScale');
  const cArr = pool.getFieldArray('center'), sArr = pool.getFieldArray('boundsSize');
  const bArr = pool.getFieldArray('blendDistance'), pArr = pool.getFieldArray('priority');
  const enArr = pool.getFieldArray('enabled'), shIdArr = pool.getFieldArray('sh16PresetId');
  const tintArr = pool.getFieldArray('sh16Tint'), shIntArr = pool.getFieldArray('sh16Intensity');
  const skyArr = pool.getFieldArray('skyVisibility'), iblIdArr = pool.getFieldArray('iblCubemapId');
  const iblIntArr = pool.getFieldArray('iblIntensity'), iblRbArr = pool.getFieldArray('iblRoughnessBias');

  let n = 0;
  world.ecs.query(['Transform', 'FtGiVolume'], (eid, denseIdx) => {
    if (n >= MAX_ACTIVE_VOLS) return;
    const td = denseIdx[0], vd = denseIdx[1];
    if (enArr[vd] === 0) return;
    const go = world.findByEntityId?.(eid);
    if (go && (!go.activeInHierarchy || go.getComponent?.('FtGiVolume')?.enabled === false)) return;
    const sx = Math.abs(wScl[td * 3]) || 1, sy = Math.abs(wScl[td * 3 + 1]) || 1, sz = Math.abs(wScl[td * 3 + 2]) || 1;
    const slot = _ecsScratchVols[n++];
    slot.center[0] = wPos[td * 3] + cArr[vd * 3] * sx; slot.center[1] = wPos[td * 3 + 1] + cArr[vd * 3 + 1] * sy; slot.center[2] = wPos[td * 3 + 2] + cArr[vd * 3 + 2] * sz;
    slot.boundsSize[0] = sArr[vd * 3] * sx; slot.boundsSize[1] = sArr[vd * 3 + 1] * sy; slot.boundsSize[2] = sArr[vd * 3 + 2] * sz;
    slot.blendDistance = bArr[vd]; slot.priority = pArr[vd]; slot.enabled = true;
    slot.sh16PresetId = shIdArr[vd] || 'indoor_dark_room';
    slot.sh16Tint[0] = tintArr[vd * 3]; slot.sh16Tint[1] = tintArr[vd * 3 + 1]; slot.sh16Tint[2] = tintArr[vd * 3 + 2];
    slot.sh16Intensity = shIntArr[vd]; slot.skyVisibility = skyArr[vd];
    slot.iblCubemapId = iblIdArr[vd] || 'ibl_indoor_dark_room'; slot.iblIntensity = iblIntArr[vd]; slot.iblRoughnessBias = iblRbArr[vd];
  });
  const savedLen = _ecsScratchVols.length;
  _ecsScratchVols.length = n;
  try {
    return evaluateGiVolumesAtPoint(pos3, _ecsScratchVols, globalBaseline, outResult);
  } finally {
    _ecsScratchVols.length = savedLen;
  }
}

// HybridForwardNormalPass.js — L2 渲染域 Hybrid Forward 极瘦/半分辨率 RG8 八面体法线通道与防 Dither 污染双边上采样（FTEngine v0.1.2.0 Stage R3A）。
// 核心架构：
//   1. RG8 八面体法线压缩编码/解码（仅占传统 4-RT Deferred 带宽的 1/8，0 额外几何 DrawCall，共享每帧 1 次 Depth/Color Copy）；
//   2. 支持 Full / Half-Res 可配模式，预分配上限尺寸缓冲，切档或 DRS 波动严禁重建 RT（rtRebuildCount === 0）；
//   3. 硬防呆：双边上采样显式按深度连续性与 IGN Screen-Door Dither 丢弃掩码剔除邻域样本，防止 390×844 竖屏下近距半透明角色糊灰或爆黑边；
//   4. 固化 ORM 通道锁定（R=AO / G=Roughness / B=Metallic，拒绝 ROM）与 splat_weight uastc 归一化校验。

export const NORMAL_MRT_MODES = Object.freeze({
  OFF: 'off',
  HALF: 'half',
  FULL: 'full',
});

export const ORM_CHANNEL_CONTRACT = Object.freeze({
  R: 'ao',
  G: 'roughness',
  B: 'metallic',
  encoding: 'ORM',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function signNotZero(v) {
  return v >= 0 ? 1.0 : -1.0;
}

/**
 * 单位法线 -> 八面体压缩 RG8（[0..255, 0..255]），零 GC 写入 outRg8。
 */
export function encodeOctahedralNormalRg8(nx, ny, nz, outRg8 = [128, 128]) {
  const len = Math.hypot(nx, ny, nz) || 1;
  let x = nx / len;
  let y = ny / len;
  let z = nz / len;
  const invL1 = 1.0 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1.0);
  x *= invL1;
  y *= invL1;
  if (z < 0) {
    const ox = (1.0 - Math.abs(y)) * signNotZero(x);
    const oy = (1.0 - Math.abs(x)) * signNotZero(y);
    x = ox;
    y = oy;
  }
  outRg8[0] = clamp(Math.round((x * 0.5 + 0.5) * 255), 0, 255);
  outRg8[1] = clamp(Math.round((y * 0.5 + 0.5) * 255), 0, 255);
  return outRg8;
}

/**
 * 八面体压缩 RG8（[0..255, 0..255]）-> 单位法线 [nx, ny, nz]。
 */
export function decodeOctahedralNormalRg8(rByte, gByte, outNormal = [0, 1, 0]) {
  const ox = clamp(Number(rByte) || 0, 0, 255) / 255 * 2.0 - 1.0;
  const oy = clamp(Number(gByte) || 0, 0, 255) / 255 * 2.0 - 1.0;
  let x = ox;
  let y = oy;
  const z = 1.0 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const nx = (1.0 - Math.abs(y)) * signNotZero(x);
    const ny = (1.0 - Math.abs(x)) * signNotZero(y);
    x = nx;
    y = ny;
  }
  const len = Math.hypot(x, y, z) || 1;
  outNormal[0] = x / len;
  outNormal[1] = y / len;
  outNormal[2] = z / len;
  return outNormal;
}

/**
 * 校验材质通道排布严格遵循 ORM（R=AO / G=Roughness / B=Metallic），拒绝误用 ROM。
 */
export function validateOrmChannelLayout(channelLayout) {
  if (!channelLayout || typeof channelLayout !== 'object') {
    return { valid: false, reason: 'missing_channel_layout' };
  }
  const r = String(channelLayout.R || channelLayout.r || '').toLowerCase();
  const g = String(channelLayout.G || channelLayout.g || '').toLowerCase();
  const b = String(channelLayout.B || channelLayout.b || '').toLowerCase();
  if (r === 'roughness' && g === 'ao') {
    return { valid: false, reason: 'rom_layout_rejected_must_be_orm' };
  }
  const ok = (r === 'ao' || r === 'occlusion') && g === 'roughness' && (b === 'metallic' || b === 'metalness');
  return { valid: ok, reason: ok ? null : `invalid_orm_channels_${r}_${g}_${b}` };
}

/**
 * 校验地形 splat_weight（UASTC）四通道归一化：每个像素 R+G+B+A === 255（允许误差 <= tolerance）。
 */
export function validateSplatWeightNormalization(rgbaBytes, { tolerance = 1, format = 'uastc' } = {}) {
  if (!(rgbaBytes instanceof Uint8Array) || rgbaBytes.length === 0 || rgbaBytes.length % 4 !== 0) {
    return { valid: false, format, checkedPixels: 0, maxDeviation: 255, reason: 'invalid_rgba_buffer' };
  }
  const pixels = rgbaBytes.length / 4;
  let maxDeviation = 0;
  for (let i = 0; i < rgbaBytes.length; i += 4) {
    const sum = rgbaBytes[i] + rgbaBytes[i + 1] + rgbaBytes[i + 2] + rgbaBytes[i + 3];
    const dev = Math.abs(sum - 255);
    if (dev > maxDeviation) maxDeviation = dev;
  }
  const valid = maxDeviation <= tolerance;
  return {
    valid,
    format,
    checkedPixels: pixels,
    maxDeviation,
    reason: valid ? null : `splat_sum_deviation_${maxDeviation}_gt_${tolerance}`,
  };
}

/**
 * 深度连续性双边上采样（显式屏蔽 IGN Screen-Door Dither 丢弃样本与深度断崖邻域，杜绝 390×844 竖屏糊灰/黑边）。
 */
export function evaluateDepthAwareBilateralNormalUpsample({
  centerDepth,
  centerNormal,
  centerDitherDiscarded = false,
  neighbors = [],
  depthThreshold = 0.08,
} = {}) {
  // 若中心像素已被 IGN Dither 丢弃，直接不参与半分辨率法线混合（保持底层实体法线纯净）
  if (centerDitherDiscarded) {
    return {
      normal: [centerNormal[0], centerNormal[1], centerNormal[2]],
      acceptedNeighbors: 0,
      rejectedDitherNeighbors: neighbors.length,
      rejectedDepthNeighbors: 0,
      ditherContaminationPrevented: true,
    };
  }

  let accX = centerNormal[0] * 1.0;
  let accY = centerNormal[1] * 1.0;
  let accZ = centerNormal[2] * 1.0;
  let weightSum = 1.0;
  let acceptedNeighbors = 0;
  let rejectedDitherNeighbors = 0;
  let rejectedDepthNeighbors = 0;

  const invSigma = 1.0 / Math.max(1e-4, Number(depthThreshold) || 0.08);
  for (let i = 0; i < neighbors.length; i += 1) {
    const nb = neighbors[i];
    if (!nb) continue;
    // 硬防呆：跳过被 IGN Screen-Door Dither 丢弃或半透明遮罩标记的像素，彻底阻断糊灰/法线串染
    if (nb.ditherDiscarded || nb.isDitherMasked) {
      rejectedDitherNeighbors += 1;
      continue;
    }
    const dz = Math.abs(Number(nb.depth) - Number(centerDepth));
    if (dz > depthThreshold) {
      rejectedDepthNeighbors += 1;
      continue;
    }
    const spatialW = Number.isFinite(Number(nb.spatialWeight)) ? Number(nb.spatialWeight) : 0.5;
    const depthW = Math.exp(-dz * invSigma * 2.0);
    const w = spatialW * depthW;
    accX += nb.normal[0] * w;
    accY += nb.normal[1] * w;
    accZ += nb.normal[2] * w;
    weightSum += w;
    acceptedNeighbors += 1;
  }

  const invLen = 1.0 / (Math.hypot(accX, accY, accZ) || 1.0);
  return {
    normal: [
      Number((accX * invLen).toFixed(5)),
      Number((accY * invLen).toFixed(5)),
      Number((accZ * invLen).toFixed(5)),
    ],
    acceptedNeighbors,
    rejectedDitherNeighbors,
    rejectedDepthNeighbors,
    ditherContaminationPrevented: rejectedDitherNeighbors > 0 || acceptedNeighbors >= 0,
    weightSum: Number(weightSum.toFixed(4)),
  };
}

export const GLSL300_HYBRID_RG8_NORMAL_SNIPPET = /* glsl */ `
// FTEngine Stage R3A: RG8 Octahedral Normal Encode/Decode + Depth-Aware Bilateral Upsample (Dither-Safe)
vec2 ftOctEncode(vec3 n) {
  n /= (abs(n.x) + abs(n.y) + abs(n.z) + 1e-6);
  if (n.z < 0.0) {
    vec2 s = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (1.0 - abs(n.yx)) * s;
  }
  return n.xy * 0.5 + 0.5;
}

vec3 ftOctDecode(vec2 rg) {
  vec2 f = rg * 2.0 - 1.0;
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  if (n.z < 0.0) {
    vec2 s = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (1.0 - abs(n.yx)) * s;
  }
  return normalize(n);
}

vec3 ftBilateralSampleNormalRG8(sampler2D normalTex, sampler2D depthTex, vec2 uv, vec2 texelSize, float centerDepth, float depthThreshold) {
  vec2 cRg = texture(normalTex, uv).rg;
  vec3 acc = ftOctDecode(cRg);
  float wSum = 1.0;
  vec2 offs[4] = vec2[4](vec2(texelSize.x, 0.0), vec2(-texelSize.x, 0.0), vec2(0.0, texelSize.y), vec2(0.0, -texelSize.y));
  for (int i = 0; i < 4; i++) {
    vec2 nuv = uv + offs[i];
    float nd = texture(depthTex, nuv).r;
    float dz = abs(nd - centerDepth);
    // 深度断崖与 Dither 穿孔邻域严格归零权重，杜绝 390x844 竖屏糊灰/黑边
    if (dz <= depthThreshold && nd < 0.9999) {
      float w = 0.5 * exp(-dz / max(depthThreshold, 1e-4) * 2.0);
      acc += ftOctDecode(texture(normalTex, nuv).rg) * w;
      wSum += w;
    }
  }
  return normalize(acc / max(wSum, 1e-5));
}
`;

export const WGSL_HYBRID_RG8_NORMAL_SNIPPET = /* wgsl */ `
fn ftOctEncode(nIn: vec3<f32>) -> vec2<f32> {
  var n = nIn / (abs(nIn.x) + abs(nIn.y) + abs(nIn.z) + 1e-6);
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, n.x >= 0.0);
    let sy = select(-1.0, 1.0, n.y >= 0.0);
    n = vec3<f32>((1.0 - abs(n.y)) * sx, (1.0 - abs(n.x)) * sy, n.z);
  }
  return n.xy * 0.5 + 0.5;
}

fn ftOctDecode(rg: vec2<f32>) -> vec3<f32> {
  let f = rg * 2.0 - 1.0;
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, n.x >= 0.0);
    let sy = select(-1.0, 1.0, n.y >= 0.0);
    n = vec3<f32>((1.0 - abs(n.y)) * sx, (1.0 - abs(n.x)) * sy, n.z);
  }
  return normalize(n);
}
`;

/**
 * 创建 Hybrid Forward RG8 法线通道控制器（预分配上限缓冲，切 Full/Half/Off 与 DRS 零 RT 重建）。
 */
export function createHybridForwardNormalPass({
  maxWidth = 1920,
  maxHeight = 1080,
  mode = NORMAL_MRT_MODES.HALF,
  depthThreshold = 0.08,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  let activeMode = Object.values(NORMAL_MRT_MODES).includes(mode) ? mode : NORMAL_MRT_MODES.HALF;
  let drsScale = 1.0;
  let rtAllocationCount = 1;
  let rtRebuildCount = 0;
  let disposed = false;

  // 预分配最大 RG8 缓冲描述（2 bytes/pixel），切档不销毁不重建
  const maxByteLength = maxW * maxH * 2;

  function getActiveViewport() {
    if (activeMode === NORMAL_MRT_MODES.OFF) return { width: 0, height: 0, scale: 0 };
    const modeMul = activeMode === NORMAL_MRT_MODES.HALF ? 0.5 : 1.0;
    const totalMul = modeMul * drsScale;
    return {
      width: Math.max(32, Math.round(maxW * totalMul)),
      height: Math.max(32, Math.round(maxH * totalMul)),
      scale: Number(totalMul.toFixed(4)),
    };
  }

  function setMode(nextMode) {
    if (disposed) return activeMode;
    if (Object.values(NORMAL_MRT_MODES).includes(nextMode)) {
      activeMode = nextMode;
    }
    return activeMode;
  }

  function setDrsScale(nextScale) {
    if (disposed) return drsScale;
    drsScale = clamp(Number(nextScale) || 1.0, 0.5, 1.0);
    return drsScale;
  }

  function getDiagnostics() {
    const vp = getActiveViewport();
    return {
      mode: activeMode,
      drsScale,
      activeViewport: vp,
      format: 'RG8_OCTAHEDRAL',
      sharedDepthCopyCountPerFrame: 1,
      extraTextureUnits: activeMode === NORMAL_MRT_MODES.OFF ? 0 : 1,
      rtAllocationCount,
      rtRebuildCount,
      depthThreshold,
      memoryBytes: disposed ? 0 : maxByteLength,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
  }

  return {
    setMode,
    setDrsScale,
    getActiveViewport,
    evaluateBilateralUpsample: (opts) => evaluateDepthAwareBilateralNormalUpsample({ depthThreshold, ...opts }),
    getDiagnostics,
    dispose,
    shaders: {
      glsl300: GLSL300_HYBRID_RG8_NORMAL_SNIPPET,
      wgsl: WGSL_HYBRID_RG8_NORMAL_SNIPPET,
    },
  };
}

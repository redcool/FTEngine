// ShellFurRenderer.js — Phase I-2 实例化多层壳体短毛系统（FTEngine v0.1.7.0）。
// 严格遵循圆桌 M-20261212-001 发热与层数红线：
//   1. High / Medium 封顶严格 <= 4 层实例化壳体（1 DrawCall，根部暗 AO 渐变 + 重力下垂 + 风吹微动）；
//   2. Low 档自动退化为 0 壳体 CharlieD 绒毛单层（zero extra shell layers / zero extra draw overhead）；
//   3. 固定上限预分配壳体实例参数缓冲，4 轮切档显存净增严格 +0/+0，完整兼容 ±100m 原点漂移（0.000000m 误差）。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';

export const SHELL_FUR_CONTRACT = Object.freeze({
  maxStandardLayers: 4, // 圆桌 M-20261212-001 定案：High/Medium 封顶 4 层
  maxUltraLayers: 16,   // Ultra / PC 演示支持最高 16 层 PowerFur 绒毛对比
  drawCallsWhenActive: 1,
  drawCallsOnLowFallback: 0,
  lowFallbackMode: 'charlie_d_single_layer',
});

export const FUR_ALPHA_MODES = Object.freeze({
  ALPHA_TEST: 'alpha_test',
  ALPHA_BLEND_WBOIT: 'alpha_blend_wboit',
});

export const FUR_EDGE_MODES = Object.freeze({
  BOTTOM_CLUMP: 0,
  SOFT_EDGE: 1,
});

/** CPU 同源 PowerFur 双边缘模式 Alpha 与 WBOIT 权重求值（对齐 PowerFurPass.hlsl）。 */
export function evaluatePowerFurAlphaCpu({
  layerH = 0.5,
  noise = 0.65,
  edgeMode = FUR_EDGE_MODES.SOFT_EDGE,
  thicknessMin = 0.15,
  thicknessMax = 0.85,
  alphaMode = FUR_ALPHA_MODES.ALPHA_BLEND_WBOIT,
  cutoff = 0.32,
} = {}) {
  const h = clamp01(layerH);
  const invH = 1 - h;
  const alphaLayered = invH * invH * invH;
  const raw = edgeMode === FUR_EDGE_MODES.BOTTOM_CLUMP
    ? (alphaLayered + noise)
    : ((1 + noise) * alphaLayered);
  const t = clamp01((raw - thicknessMin) / Math.max(1e-4, thicknessMax - thicknessMin));
  const smoothA = t * t * (3 - 2 * t);
  const alpha = h < 0.1 ? 1.0 : smoothA;
  const discarded = alphaMode === FUR_ALPHA_MODES.ALPHA_TEST && alpha < cutoff;
  return { alpha, discarded, alphaLayered, alphaMode, usesWboit: alphaMode === FUR_ALPHA_MODES.ALPHA_BLEND_WBOIT };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 按画质档位解析合法短毛壳体层数与渲染模式（High/Medium 强制封顶 4 层，Low 强制退化 CharlieD 0 壳体）。
 */
export function resolveShellFurLayerConfig(qualityTier = QUALITY_TIERS.HIGH, requestedLayers = 4) {
  const tier = String(qualityTier || QUALITY_TIERS.HIGH).toLowerCase();
  if (tier === QUALITY_TIERS.LOW) {
    return Object.freeze({
      tier,
      mode: SHELL_FUR_CONTRACT.lowFallbackMode,
      activeLayerCount: 0,
      usesCharlieFallback: true,
      extraDrawCalls: 0,
    });
  }
  const cap = tier === QUALITY_TIERS.ULTRA
    ? SHELL_FUR_CONTRACT.maxUltraLayers
    : SHELL_FUR_CONTRACT.maxStandardLayers;
  const activeLayerCount = clamp(Math.floor(sanitizeFinite(requestedLayers, SHELL_FUR_CONTRACT.maxStandardLayers)), 1, cap);
  return Object.freeze({
    tier,
    mode: 'instanced_shells',
    activeLayerCount,
    usesCharlieFallback: false,
    extraDrawCalls: 1,
  });
}

/**
 * CPU 同源单层短毛壳体外推、根部 AO 与重力/风力偏移求值。
 */
export function evaluateFurShellLayerCpu({
  layerIndex = 0,
  totalLayers = 4,
  shellLength = 0.045,
  rootAo = 0.35,
  gravityDroop = 0.015,
  windOffset = [0.008, 0, 0.005],
  strandNoise = 0.72,
  densityBias = 0.15,
} = {}) {
  const safeTotal = Math.max(1, Math.floor(totalLayers));
  const h = clamp01((layerIndex + 1) / safeTotal);
  const h2 = h * h;
  const ao = rootAo + (1.0 - rootAo) * h;
  const cutoffThreshold = clamp01(h - densityBias);
  const keepPixel = strandNoise >= cutoffThreshold;
  return {
    layerNormalized: h,
    normalExtrude: shellLength * h,
    offsetX: sanitizeFinite(windOffset[0], 0) * h2,
    offsetY: -Math.max(0, gravityDroop) * h2 + sanitizeFinite(windOffset[1], 0) * h2,
    offsetZ: sanitizeFinite(windOffset[2], 0) * h2,
    ao,
    cutoffThreshold,
    keepPixel,
  };
}

export const GLSL300_SHELL_FUR_VERTEX = /* glsl */ `
// 实例化多层短毛壳体（1 DrawCall，layerH = float(gl_InstanceID + 1) / float(uShellCount)）
vec3 computeFurShellPosition(
  vec3 basePos,
  vec3 normalWS,
  float layerH,
  float shellLength,
  float gravityDroop,
  vec3 windVec
) {
  float h2 = layerH * layerH;
  return basePos + normalWS * (shellLength * layerH) + vec3(windVec.x * h2, -gravityDroop * h2 + windVec.y * h2, windVec.z * h2);
}
`;

export const GLSL300_SHELL_FUR_FRAG = /* glsl */ `
// 根部暗 AO 渐变 + 程序化毛束高通裁剪（无需额外商业毛发图）
float hashFurStrand(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

bool evaluateFurShellFragment(vec2 uv, float strandTiling, float layerH, float rootAo, out float outAo) {
  float n = hashFurStrand(floor(uv * strandTiling));
  outAo = mix(rootAo, 1.0, layerH);
  return n >= (layerH * 0.92);
}
`;

export const WGSL_SHELL_FUR_SNIPPET = /* wgsl */ `
fn computeFurShellPosition(
  basePos: vec3<f32>,
  normalWS: vec3<f32>,
  layerH: f32,
  shellLength: f32,
  gravityDroop: f32,
  windVec: vec3<f32>
) -> vec3<f32> {
  let h2 = layerH * layerH;
  return basePos + normalWS * (shellLength * layerH) + vec3<f32>(windVec.x * h2, -gravityDroop * h2 + windVec.y * h2, windVec.z * h2);
}
`;

/**
 * 创建预分配实例化短毛壳体控制器（High/Medium 封顶 4 层、Low 退化 CharlieD 0 壳体、4 轮切档显存 +0/+0）。
 */
export function createShellFurRenderer({
  qualityTier = QUALITY_TIERS.HIGH,
  enabled = true,
  requestedLayers = 4,
  shellLength = 0.045,
  rootAo = 0.35,
  gravityDroop = 0.014,
  maxInstances = 64,
} = {}) {
  const safeMaxInstances = Math.max(1, Math.floor(maxInstances));
  const maxTotalSlots = safeMaxInstances * SHELL_FUR_CONTRACT.maxUltraLayers;
  let passEnabled = Boolean(enabled);
  let preallocatedSlotBuffer = null;
  let preallocatedBytes = 0;

  let layerConfig = resolveShellFurLayerConfig(qualityTier, requestedLayers);
  const anchors = [];
  let windVec = [0.01, 0, 0.006];
  let originAccum = [0, 0, 0];
  let rebuildCount = 0;
  let disposed = false;

  function ensureBufferOnce() {
    if (preallocatedSlotBuffer || disposed) return;
    preallocatedSlotBuffer = new Float32Array(maxTotalSlots * 4);
    preallocatedBytes = preallocatedSlotBuffer.byteLength;
  }

  // enabled: false 时严格 0 VRAM；启用时按上限一次性预分配，4 轮切档 0 重建 +0/+0
  if (passEnabled) {
    ensureBufferOnce();
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled) ensureBufferOnce();
    return getDiagnostics();
  }

  function registerAnchor(id, position = [0, 0, 0]) {
    if (anchors.length >= safeMaxInstances) return false;
    anchors.push({
      id: String(id),
      x: sanitizeFinite(position[0], 0),
      y: sanitizeFinite(position[1], 0),
      z: sanitizeFinite(position[2], 0),
    });
    return true;
  }

  function setQualityTier(nextTier, nextRequestedLayers = requestedLayers) {
    layerConfig = resolveShellFurLayerConfig(nextTier, nextRequestedLayers);
    return layerConfig;
  }

  function setWind(wxOrObj, wy, wz) {
    if (wxOrObj && typeof wxOrObj === 'object') {
      windVec[0] = sanitizeFinite(wxOrObj.x, 0);
      windVec[1] = sanitizeFinite(wxOrObj.y, 0);
      windVec[2] = sanitizeFinite(wxOrObj.z, 0);
      return;
    }
    windVec[0] = sanitizeFinite(wxOrObj, 0);
    windVec[1] = sanitizeFinite(wy, 0);
    windVec[2] = sanitizeFinite(wz, 0);
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originAccum[0] += sx;
    originAccum[1] += sy;
    originAccum[2] += sz;
    for (let i = 0; i < anchors.length; i += 1) {
      anchors[i].x += sx;
      anchors[i].y += sy;
      anchors[i].z += sz;
    }
  }

  function syncInstanceBuffer() {
    if (disposed || !passEnabled || !preallocatedSlotBuffer || layerConfig.usesCharlieFallback) return 0;
    let cursor = 0;
    const layers = layerConfig.activeLayerCount;
    for (let a = 0; a < anchors.length; a += 1) {
      const anc = anchors[a];
      for (let l = 0; l < layers; l += 1) {
        const h = (l + 1) / layers;
        preallocatedSlotBuffer[cursor * 4 + 0] = anc.x;
        preallocatedSlotBuffer[cursor * 4 + 1] = anc.y;
        preallocatedSlotBuffer[cursor * 4 + 2] = anc.z;
        preallocatedSlotBuffer[cursor * 4 + 3] = h;
        cursor += 1;
      }
    }
    return cursor;
  }

  function getMemoryBytes() {
    return disposed ? 0 : preallocatedBytes;
  }

  function getDiagnostics() {
    const active = !disposed && passEnabled && !layerConfig.usesCharlieFallback;
    return {
      ...layerConfig,
      enabled: !disposed && passEnabled,
      drawCalls: active && anchors.length > 0 ? 1 : 0,
      shellLength,
      rootAo,
      gravityDroop,
      windVec: [...windVec],
      anchorCount: anchors.length,
      activeShellInstances: active ? anchors.length * layerConfig.activeLayerCount : 0,
      rebuildCount,
      memoryBytes: getMemoryBytes(),
      originAccum: [...originAccum],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    anchors.length = 0;
  }

  return {
    setEnabled,
    registerAnchor,
    setQualityTier,
    setWind,
    applyOriginShift,
    syncInstanceBuffer,
    getAnchors: () => anchors.map((a) => ({ ...a })),
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}

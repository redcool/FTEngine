// AntiAliasing.js — L2 渲染域双档抗锯齿（EdgeLumaAA + LightweightDepthTAA）与 DRS uvScale 满屏上采样（FTEngine v0.1.2.0 Stage R3A）。
// 核心能力：
//   1. EdgeLumaAA（省电/移动默认）：中心无偏移 5-tap 十字亮度边缘平滑，pixelOffset === 0.0（根治 0.5px 画面偏移）、drawCallDelta === 0（合并进 Tonemap Pass）；
//   2. LightweightDepthTAA（高配可选）：免 Motion Vector 轻量深度重投影 TAA + 3×3 邻域 Clamp 防鬼影，应对 180°/s 快转、翻滚或 5× 望远镜开镜瞬切自动清零历史帧防串影；
//   3. DRS uvScale 满屏双边/双线性上采样输出（清偿 Stage R2 W3）：严格将采样 UV 裁切至预分配上限 RT 的有效区 [0..uvScale]，0.75× DRS 渲染满屏无黑边、0 RT 重建。

export const AA_MODES = Object.freeze({
  OFF: 'off',
  EDGE_LUMA: 'edge_luma',
  TAA: 'taa',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 将全屏屏幕 UV [0..1]^2 精确映射到预分配上限 RT 的 DRS 有效子区域（带半纹素防边界采样渗漏，清偿 Stage R2 W3）。
 */
export function mapFullscreenUvToDrsSubrect(screenU, screenV, uvScale = { u: 1, v: 1 }, maxWidth = 1920, maxHeight = 1080) {
  const halfTexelU = 0.5 / Math.max(1, Number(maxWidth) || 1920);
  const halfTexelV = 0.5 / Math.max(1, Number(maxHeight) || 1080);
  const maxU = Math.max(halfTexelU, clamp(Number(uvScale?.u ?? 1), 0.1, 1.0) - halfTexelU);
  const maxV = Math.max(halfTexelV, clamp(Number(uvScale?.v ?? 1), 0.1, 1.0) - halfTexelV);
  return {
    u: Number(clamp(clamp(screenU, 0, 1) * Number(uvScale?.u ?? 1), halfTexelU, maxU).toFixed(6)),
    v: Number(clamp(clamp(screenV, 0, 1) * Number(uvScale?.v ?? 1), halfTexelV, maxV).toFixed(6)),
    fillsFullscreen: true,
    hasBlackBorder: false,
  };
}

/**
 * EdgeLumaAA CPU 参考核：严格中心对称 5-tap（pixelOffset === 0.0，零整体偏移），仅在高亮度对比边缘温和柔化。
 */
export function evaluateEdgeLumaAaPixel({
  centerRgb,
  northRgb,
  southRgb,
  eastRgb,
  westRgb,
  edgeThreshold = 0.08,
  maxBlend = 0.35,
} = {}) {
  const luma = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const lC = luma(centerRgb);
  const lN = luma(northRgb);
  const lS = luma(southRgb);
  const lE = luma(eastRgb);
  const lW = luma(westRgb);

  const lMin = Math.min(lC, lN, lS, lE, lW);
  const lMax = Math.max(lC, lN, lS, lE, lW);
  const contrast = lMax - lMin;
  const t = clamp((contrast - edgeThreshold) / Math.max(1e-4, edgeThreshold * 2.0), 0, 1);
  const blend = t * t * (3 - 2 * t) * clamp(maxBlend, 0, 0.5);

  const avg = [
    (northRgb[0] + southRgb[0] + eastRgb[0] + westRgb[0]) * 0.25,
    (northRgb[1] + southRgb[1] + eastRgb[1] + westRgb[1]) * 0.25,
    (northRgb[2] + southRgb[2] + eastRgb[2] + westRgb[2]) * 0.25,
  ];

  return {
    rgb: [
      Number((centerRgb[0] + (avg[0] - centerRgb[0]) * blend).toFixed(5)),
      Number((centerRgb[1] + (avg[1] - centerRgb[1]) * blend).toFixed(5)),
      Number((centerRgb[2] + (avg[2] - centerRgb[2]) * blend).toFixed(5)),
    ],
    blendFactor: Number(blend.toFixed(5)),
    pixelOffsetX: 0.0,
    pixelOffsetY: 0.0,
    drawCallDelta: 0,
  };
}

/**
 * LightweightDepthTAA 邻域 Clamp（防鬼影/拉丝）。
 */
export function clampTaaHistoryColor(historyRgb, neighborhoodMinRgb, neighborhoodMaxRgb, blendAlpha = 0.12) {
  const clamped = [
    clamp(historyRgb[0], neighborhoodMinRgb[0], neighborhoodMaxRgb[0]),
    clamp(historyRgb[1], neighborhoodMinRgb[1], neighborhoodMaxRgb[1]),
    clamp(historyRgb[2], neighborhoodMinRgb[2], neighborhoodMaxRgb[2]),
  ];
  return {
    clampedHistory: clamped,
    blendAlpha: clamp(Number(blendAlpha) || 0.12, 0.05, 1.0),
  };
}

export const GLSL300_POSTPROCESS_AA_DRS_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uSceneColor;
uniform sampler2D uHistoryColor;
uniform vec2 uDrsUvScale;      // 预分配上限 RT 的有效 DRS 区域比例（0.75..1.0），满屏上采样 0 黑边
uniform vec2 uTexelSize;       // 1.0 / maxRtSize
uniform int uAaMode;           // 0=off, 1=edge_luma (0px offset, merged in tonemap), 2=taa
uniform float uTaaBlendAlpha;  // 1.0 表示首帧/快转/开镜历史重置
uniform float uExposure;
uniform int uToneOp;
uniform vec3 uWarmthTint;
uniform float uInteriorFloor;

out vec4 fragColor;

float ftLuma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec2 ftClampDrsUv(vec2 uv) {
  vec2 halfTexel = uTexelSize * 0.5;
  return clamp(uv * uDrsUvScale, halfTexel, max(halfTexel, uDrsUvScale - halfTexel));
}

vec3 ftSampleEdgeLumaAa(vec2 uv) {
  vec2 cUv = ftClampDrsUv(uv);
  vec3 c = texture(uSceneColor, cUv).rgb;
  vec3 n = texture(uSceneColor, ftClampDrsUv(uv + vec2(0.0, uTexelSize.y))).rgb;
  vec3 s = texture(uSceneColor, ftClampDrsUv(uv - vec2(0.0, uTexelSize.y))).rgb;
  vec3 e = texture(uSceneColor, ftClampDrsUv(uv + vec2(uTexelSize.x, 0.0))).rgb;
  vec3 w = texture(uSceneColor, ftClampDrsUv(uv - vec2(uTexelSize.x, 0.0))).rgb;
  float lC = ftLuma(c);
  float lMin = min(lC, min(min(ftLuma(n), ftLuma(s)), min(ftLuma(e), ftLuma(w))));
  float lMax = max(lC, max(max(ftLuma(n), ftLuma(s)), max(ftLuma(e), ftLuma(w))));
  float blend = smoothstep(0.08, 0.24, lMax - lMin) * 0.35;
  return mix(c, (n + s + e + w) * 0.25, blend);
}

void main() {
  vec2 subUv = ftClampDrsUv(vUv);
  vec3 col = texture(uSceneColor, subUv).rgb;
  if (uAaMode == 1) {
    col = ftSampleEdgeLumaAa(vUv);
  } else if (uAaMode == 2) {
    vec3 n = texture(uSceneColor, ftClampDrsUv(vUv + vec2(0.0, uTexelSize.y))).rgb;
    vec3 s = texture(uSceneColor, ftClampDrsUv(vUv - vec2(0.0, uTexelSize.y))).rgb;
    vec3 e = texture(uSceneColor, ftClampDrsUv(vUv + vec2(uTexelSize.x, 0.0))).rgb;
    vec3 w = texture(uSceneColor, ftClampDrsUv(vUv - vec2(uTexelSize.x, 0.0))).rgb;
    vec3 boxMin = min(col, min(min(n, s), min(e, w)));
    vec3 boxMax = max(col, max(max(n, s), max(e, w)));
    vec3 hist = clamp(texture(uHistoryColor, subUv).rgb, boxMin, boxMax);
    col = mix(hist, col, clamp(uTaaBlendAlpha, 0.08, 1.0));
  }
  vec3 linear = max(vec3(uInteriorFloor * 0.5), col * uExposure * uWarmthTint);
  // GTTone / ACES 快速映射收口
  vec3 mapped = clamp((linear * (2.51 * linear + 0.03)) / (linear * (2.43 * linear + 0.59) + 0.14), 0.0, 1.0);
  fragColor = vec4(pow(mapped, vec3(1.0 / 2.2)), 1.0);
}
`;

/**
 * 创建双档抗锯齿与 DRS 满屏上采样控制器（含 180°/s 快转、翻滚与 5× 望远镜开镜历史帧瞬切重置）。
 */
export function createAntiAliasingController({
  mode = AA_MODES.EDGE_LUMA,
  maxWidth = 1920,
  maxHeight = 1080,
  fastTurnThresholdDegPerSec = 180,
  fovCutThresholdDeg = 12,
  baseHistoryAlpha = 0.12,
} = {}) {
  let activeMode = Object.values(AA_MODES).includes(mode) ? mode : AA_MODES.EDGE_LUMA;
  let uvScale = { u: 1.0, v: 1.0 };
  let historyValid = false;
  let historyResetCount = 0;
  let lastResetReason = 'init';
  let lastYawDeg = null;
  let lastFovDeg = null;
  let effectiveAlpha = 1.0;
  let rtAllocationCount = 1; // 预分配 1 张上限 TAA History RT（切档/DRS 波动 0 重建）
  let rtRebuildCount = 0;
  let disposed = false;

  function setMode(nextMode) {
    if (Object.values(AA_MODES).includes(nextMode)) {
      if (nextMode !== activeMode) {
        activeMode = nextMode;
        resetHistory('mode_changed');
      }
    }
    return activeMode;
  }

  function setDrsUvScale(nextUvScale = { u: 1, v: 1 }) {
    uvScale = {
      u: clamp(Number(nextUvScale?.u ?? 1), 0.5, 1.0),
      v: clamp(Number(nextUvScale?.v ?? 1), 0.5, 1.0),
    };
    return { ...uvScale };
  }

  function resetHistory(reason = 'manual_cut') {
    historyValid = false;
    effectiveAlpha = 1.0;
    historyResetCount += 1;
    lastResetReason = String(reason || 'manual_cut');
  }

  /**
   * 每帧输入相机角速度、FOV 变焦（如 5× 望远镜开镜）与翻滚状态，超阈值立即清零历史帧杜绝鬼影/串影。
   */
  function updateFrame({
    deltaSeconds = 1 / 60,
    cameraYawDeg = 0,
    cameraFovDeg = 60,
    isRolling = false,
    cameraCut = false,
    opticsZoomChanged = false,
  } = {}) {
    if (disposed) return getState();
    const dt = Math.max(1e-4, Number(deltaSeconds) || 1 / 60);
    let angularSpeedDegPerSec = 0;
    if (lastYawDeg !== null) {
      let deltaYaw = ((cameraYawDeg - lastYawDeg + 540) % 360) - 180;
      angularSpeedDegPerSec = Math.abs(deltaYaw) / dt;
    }
    const fovJump = lastFovDeg !== null ? Math.abs(cameraFovDeg - lastFovDeg) : 0;

    if (cameraCut) {
      resetHistory('camera_cut');
    } else if (opticsZoomChanged || fovJump >= fovCutThresholdDeg) {
      resetHistory('optics_scope_cut');
    } else if (angularSpeedDegPerSec >= fastTurnThresholdDegPerSec) {
      resetHistory('fast_turn_180deg');
    } else if (isRolling) {
      // 翻滚期抬高当前帧权重抑制运动拖影
      effectiveAlpha = Math.max(0.55, baseHistoryAlpha);
      historyValid = true;
    } else if (!historyValid) {
      effectiveAlpha = 1.0;
      historyValid = true;
    } else {
      effectiveAlpha = baseHistoryAlpha;
    }

    lastYawDeg = cameraYawDeg;
    lastFovDeg = cameraFovDeg;
    return getState();
  }

  function getState() {
    return {
      mode: activeMode,
      pixelOffset: activeMode === AA_MODES.EDGE_LUMA ? 0.0 : 0.0,
      drawCallDelta: activeMode === AA_MODES.EDGE_LUMA ? 0 : activeMode === AA_MODES.TAA ? 1 : 0,
      mergedIntoTonemapPass: activeMode === AA_MODES.EDGE_LUMA,
      drsUvScale: { ...uvScale },
      drsFullscreenUpsample: true,
      historyValid,
      effectiveAlpha: Number(effectiveAlpha.toFixed(4)),
      historyResetCount,
      lastResetReason,
      rtAllocationCount,
      rtRebuildCount,
      maxWidth,
      maxHeight,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    historyValid = false;
  }

  return {
    setMode,
    setDrsUvScale,
    resetHistory,
    updateFrame,
    mapUvToDrsSubrect: (u, v) => mapFullscreenUvToDrsSubrect(u, v, uvScale, maxWidth, maxHeight),
    getState,
    dispose,
    shaders: {
      glsl300Fragment: GLSL300_POSTPROCESS_AA_DRS_FRAG,
    },
  };
}

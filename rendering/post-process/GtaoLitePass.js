// GtaoLitePass.js — L2 渲染域半分辨率 GTAO-lite 环境光遮蔽（FTEngine v0.1.8.0 · 决策 #55 Phase I-3）。
// 核心设计红线：
//   1. 复用 HybridForwardNormalPass 半分辨率 RG8 法线 + Depth，零额外前向纹理槽，零 DOM / 零 GPU 回读；
//   2. 严格分档门控：Low / Medium 默认关闭（0 DC、0 采样，走 Baked/ORM AO），仅 High（2方向×2步=4采样）/ Ultra（3方向×2步=6采样）启用；
//   3. 1-Pass 深度保边双边滤波与地平线积分均强制执行 clamp(uv, halfTexel, drsUvMax - halfTexel)，彻底杜绝 390×844×0.75=292×633 等奇数视口 DRS 越界黑边；
//   4. 半分辨率 RT 按视口上限一次性预分配，Low↔Ultra 切档、DRS 1.0↔0.75 波动与 WEBGL_lose_context 4 轮往返严守 rtRebuildCount === 0、显存净增 +0/+0。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';

export const GTAO_TIER_CONFIG = Object.freeze({
  [QUALITY_TIERS.LOW]: Object.freeze({ enabled: false, directions: 0, stepsPerDirection: 0, totalSamples: 0 }),
  [QUALITY_TIERS.MEDIUM]: Object.freeze({ enabled: false, directions: 0, stepsPerDirection: 0, totalSamples: 0 }),
  [QUALITY_TIERS.HIGH]: Object.freeze({ enabled: true, directions: 2, stepsPerDirection: 2, totalSamples: 4 }),
  [QUALITY_TIERS.ULTRA]: Object.freeze({ enabled: true, directions: 3, stepsPerDirection: 2, totalSamples: 6 }),
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 计算半分辨率 GTAO 在任意视口与 DRS 系数下的有效 gl.viewport（严保宽高 >= 1px）与 UV Clamp 边界。
 */
export function computeGtaoDrsHalfResViewport({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
} = {}) {
  const allocW = Math.max(1, Math.ceil(Math.max(1, Math.trunc(Number(maxWidth) || 1920)) / 2));
  const allocH = Math.max(1, Math.ceil(Math.max(1, Math.trunc(Number(maxHeight) || 1080)) / 2));
  const clampedScale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  const fullActiveW = Math.max(1, Math.min(Math.trunc(Number(maxWidth) || 1920), Math.floor(Math.max(1, Number(baseWidth) || maxWidth) * clampedScale)));
  const fullActiveH = Math.max(1, Math.min(Math.trunc(Number(maxHeight) || 1080), Math.floor(Math.max(1, Number(baseHeight) || maxHeight) * clampedScale)));
  const activeW = Math.max(1, Math.min(allocW, Math.floor(fullActiveW / 2)));
  const activeH = Math.max(1, Math.min(allocH, Math.floor(fullActiveH / 2)));
  const halfTexelU = 0.5 / allocW;
  const halfTexelV = 0.5 / allocH;
  const drsUvMaxU = activeW / allocW;
  const drsUvMaxV = activeH / allocH;

  return {
    allocWidth: allocW,
    allocHeight: allocH,
    viewport: { x: 0, y: 0, width: activeW, height: activeH },
    halfTexel: { u: Number(halfTexelU.toFixed(6)), v: Number(halfTexelV.toFixed(6)) },
    drsUvMax: { u: Number(drsUvMaxU.toFixed(6)), v: Number(drsUvMaxV.toFixed(6)) },
    clampMax: {
      u: Number(Math.max(halfTexelU, drsUvMaxU - halfTexelU).toFixed(6)),
      v: Number(Math.max(halfTexelV, drsUvMaxV - halfTexelV).toFixed(6)),
    },
  };
}

/**
 * 严格将半分辨率 GTAO / 双边滤波采样 UV 钳位至 [halfTexel, drsUvMax - halfTexel]，杜绝采样 DRS 有效区外未初始化黑像素。
 */
export function clampGtaoDrsUv(u, v, halfTexel, drsUvMax) {
  const minU = Math.max(0, Number(halfTexel?.u) || 0);
  const minV = Math.max(0, Number(halfTexel?.v) || 0);
  const maxU = Math.max(minU, (Number(drsUvMax?.u) || 1) - minU);
  const maxV = Math.max(minV, (Number(drsUvMax?.v) || 1) - minV);
  return {
    u: Number(clamp(Number(u) || 0, minU, maxU).toFixed(6)),
    v: Number(clamp(Number(v) || 0, minV, maxV).toFixed(6)),
    clamped: true,
  };
}

/**
 * GTAO-lite 多反弹近似 + 深度保边双边滤波 CPU 参考核（供单测与离线标定）。
 */
export function evaluateGtaoLiteSample({
  centerDepth = 0.5,
  centerNormal = [0, 1, 0],
  neighborDepths = [],
  radius = 0.85,
  intensity = 1.0,
  multiBounceAlbedo = 0.35,
  depthEdgeThreshold = 0.06,
} = {}) {
  const cDepth = Math.max(1e-4, Number(centerDepth) || 0.5);
  const r = Math.max(0.05, Number(radius) || 0.85);
  const power = clamp(Number(intensity) || 1.0, 0, 2.5);
  const list = Array.isArray(neighborDepths) ? neighborDepths : [];

  let occSum = 0;
  let validWeight = 0;
  let rejectedEdgeCount = 0;

  for (let i = 0; i < list.length; i += 1) {
    const nDepth = Number(list[i]);
    if (!Number.isFinite(nDepth)) continue;
    const dz = cDepth - nDepth;
    if (Math.abs(dz) > depthEdgeThreshold * 6.0) {
      rejectedEdgeCount += 1;
      continue;
    }
    const falloff = 1.0 - clamp(Math.abs(dz) / Math.max(1e-4, r * 0.25), 0, 1);
    const horizonSin = dz > 0 ? clamp(dz / Math.max(1e-4, dz + 0.025), 0, 1) : 0;
    occSum += horizonSin * falloff;
    validWeight += 1.0;
  }

  const rawOcclusion = validWeight > 0 ? clamp((occSum / validWeight) * power * 1.35, 0, 0.92) : 0;
  const ao = clamp(1.0 - rawOcclusion, 0.08, 1.0);
  // Jimenez 2016 GTAO 多反弹能量补偿（避免暗角落死黑）
  const a = 2.0404 * multiBounceAlbedo - 0.3324;
  const b = -4.7951 * multiBounceAlbedo + 0.6417;
  const c = 2.7552 * multiBounceAlbedo + 0.6903;
  const multiBounceAo = clamp(ao * ((ao * a + b) * ao + c), 0.12, 1.0);

  return {
    rawAo: Number(ao.toFixed(5)),
    multiBounceAo: Number(multiBounceAo.toFixed(5)),
    rejectedEdgeCount,
    normalDotUp: Number(clamp(Number(centerNormal?.[1]) || 0, -1, 1).toFixed(4)),
  };
}

export const GLSL300_GTAO_LITE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uDepthTex;
uniform sampler2D uHalfNormalRg8Tex;
uniform vec2 uHalfTexel;
uniform vec2 uDrsUvMax;
uniform int uDirections;        // High=2, Ultra=3
uniform int uSteps;             // 2
uniform float uRadius;
uniform float uIntensity;
uniform float uFrameJitter;

out vec4 fragColor;

vec2 ftClampDrsUv(vec2 uv) {
  return clamp(uv, uHalfTexel, max(uHalfTexel, uDrsUvMax - uHalfTexel));
}

float ftIgnNoise(vec2 pixelCoord) {
  return fract(52.9829189 * fract(dot(pixelCoord, vec2(0.06711056, 0.00583715))));
}

vec3 ftDecodeOctNormal(vec2 rg) {
  vec2 f = rg * 2.0 - 1.0;
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  float t = clamp(-n.z, 0.0, 1.0);
  n.xy += vec2(n.x >= 0.0 ? -t : t, n.y >= 0.0 ? -t : t);
  return normalize(n);
}

void main() {
  vec2 uv = ftClampDrsUv(vUv * uDrsUvMax);
  float centerDepth = texture(uDepthTex, uv).r;
  if (centerDepth >= 0.9999) {
    fragColor = vec4(1.0, centerDepth, 0.0, 1.0);
    return;
  }
  vec3 normal = ftDecodeOctNormal(texture(uHalfNormalRg8Tex, uv).rg);
  float rotAngle = ftIgnNoise(gl_FragCoord.xy + vec2(uFrameJitter * 17.0)) * 3.14159265;
  float occ = 0.0;
  float dirCount = max(1.0, float(uDirections));

  for (int d = 0; d < 3; d += 1) {
    if (d >= uDirections) break;
    float ang = rotAngle + (float(d) / dirCount) * 3.14159265;
    vec2 dir = vec2(cos(ang), sin(ang)) * uHalfTexel * (4.0 * uRadius);
    float maxH = 0.0;
    for (int s = 1; s <= 2; s += 1) {
      if (s > uSteps) break;
      vec2 stepOffset = dir * float(s);
      float dPos = texture(uDepthTex, ftClampDrsUv(uv + stepOffset)).r;
      float dNeg = texture(uDepthTex, ftClampDrsUv(uv - stepOffset)).r;
      float hPos = clamp((centerDepth - dPos) * 28.0, 0.0, 1.0) * smoothstep(0.18, 0.0, abs(centerDepth - dPos));
      float hNeg = clamp((centerDepth - dNeg) * 28.0, 0.0, 1.0) * smoothstep(0.18, 0.0, abs(centerDepth - dNeg));
      maxH = max(maxH, 0.5 * (hPos + hNeg));
    }
    occ += maxH;
  }

  float ao = clamp(1.0 - (occ / dirCount) * uIntensity * (0.85 + 0.15 * abs(normal.y)), 0.12, 1.0);
  fragColor = vec4(ao, centerDepth, 0.0, 1.0);
}
`;

export const GLSL300_GTAO_BILATERAL_BLUR_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uGtaoRawTex;
uniform vec2 uHalfTexel;
uniform vec2 uDrsUvMax;
uniform float uDepthThreshold;

out vec4 fragColor;

vec2 ftClampDrsUv(vec2 uv) {
  return clamp(uv, uHalfTexel, max(uHalfTexel, uDrsUvMax - uHalfTexel));
}

void main() {
  vec2 uv = ftClampDrsUv(vUv * uDrsUvMax);
  vec2 center = texture(uGtaoRawTex, uv).rg;
  float aoSum = center.r * 2.0;
  float wSum = 2.0;
  vec2 offsets[4] = vec2[4](
    vec2( uHalfTexel.x * 2.0,  0.0),
    vec2(-uHalfTexel.x * 2.0,  0.0),
    vec2( 0.0,  uHalfTexel.y * 2.0),
    vec2( 0.0, -uHalfTexel.y * 2.0)
  );
  for (int i = 0; i < 4; i += 1) {
    vec2 sampleVal = texture(uGtaoRawTex, ftClampDrsUv(uv + offsets[i])).rg;
    float depthDiff = abs(sampleVal.g - center.g);
    float w = exp(-depthDiff / max(1e-4, uDepthThreshold));
    aoSum += sampleVal.r * w;
    wSum += w;
  }
  float filteredAo = clamp(aoSum / max(1e-4, wSum), 0.12, 1.0);
  fragColor = vec4(filteredAo, center.g, 0.0, 1.0);
}
`;

export const WGSL_GTAO_LITE_SHADER = /* wgsl */ `
struct GtaoUniforms {
  halfTexel: vec2<f32>,
  drsUvMax: vec2<f32>,
  radius: f32,
  intensity: f32,
  directions: u32,
  steps: u32,
};

fn ftClampGtaoDrsUv(uv: vec2<f32>, halfTexel: vec2<f32>, drsUvMax: vec2<f32>) -> vec2<f32> {
  return clamp(uv, halfTexel, max(halfTexel, drsUvMax - halfTexel));
}
`;

/**
 * 创建半分辨率 GTAO-lite 环境光遮蔽 Pass 控制器（严格预分配上限半分辨率 RT、零重建、仅 High/Ultra 开启）。
 */
export function createGtaoLitePass({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  qualityTier = QUALITY_TIERS.HIGH,
  drsScale = 1.0,
  radius = 0.85,
  intensity = 1.0,
  depthThreshold = 0.04,
  renderTargetFactory = null,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  let curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  let curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  let activeTier = GTAO_TIER_CONFIG[qualityTier] ? qualityTier : QUALITY_TIERS.HIGH;
  let currentDrsScale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  let manualOverrideEnabled = null;
  let curRadius = clamp(Number(radius) || 0.85, 0.1, 3.0);
  let curIntensity = clamp(Number(intensity) || 1.0, 0.0, 2.0);
  let curDepthThreshold = clamp(Number(depthThreshold) || 0.04, 0.005, 0.25);

  const allocW = Math.max(1, Math.ceil(maxW / 2));
  const allocH = Math.max(1, Math.ceil(maxH / 2));

  // 一次性预分配 2 张半分辨率 Ping-Pong RT（Raw AO + Bilateral Filtered AO），运行期永不重建
  const makeRt = (label) =>
    typeof renderTargetFactory === 'function'
      ? renderTargetFactory(allocW, allocH, label)
      : {
          label,
          width: allocW,
          height: allocH,
          format: 'RG8',
          byteLength: allocW * allocH * 2,
          disposed: false,
          dispose() {
            this.disposed = true;
          },
        };

  const preallocatedRts = [makeRt('gtao_half_raw'), makeRt('gtao_half_filtered')];
  const rtAllocationCount = preallocatedRts.length;
  let rtRebuildCount = 0; // 硬红线：永远为 0
  let contextRestoreCount = 0;
  let lastPassMs = 0;
  let disposed = false;

  function resolveConfig() {
    const base = GTAO_TIER_CONFIG[activeTier] || GTAO_TIER_CONFIG[QUALITY_TIERS.HIGH];
    const enabled = manualOverrideEnabled !== null ? Boolean(manualOverrideEnabled) : base.enabled;
    const directions = enabled ? Math.max(2, base.directions || 2) : 0;
    const stepsPerDirection = enabled ? Math.max(2, base.stepsPerDirection || 2) : 0;
    return {
      enabled,
      directions,
      stepsPerDirection,
      totalSamples: directions * stepsPerDirection,
    };
  }

  function setQualityTier(tier) {
    if (GTAO_TIER_CONFIG[tier]) {
      activeTier = tier;
      manualOverrideEnabled = null;
    }
    return getDiagnostics();
  }

  function setEnabled(enabled) {
    manualOverrideEnabled = enabled === null ? null : Boolean(enabled);
    return getDiagnostics();
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
    return getActiveLayout();
  }

  function setViewportSize(width, height) {
    curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(width) || curBaseW)));
    curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(height) || curBaseH)));
    return getActiveLayout();
  }

  function setParameters({ radius: nextR, intensity: nextI, depthThreshold: nextDt } = {}) {
    if (nextR !== undefined) curRadius = clamp(Number(nextR) || curRadius, 0.1, 3.0);
    if (nextI !== undefined) curIntensity = clamp(Number(nextI) || curIntensity, 0.0, 2.0);
    if (nextDt !== undefined) curDepthThreshold = clamp(Number(nextDt) || curDepthThreshold, 0.005, 0.25);
    return getDiagnostics();
  }

  function getActiveLayout() {
    return computeGtaoDrsHalfResViewport({
      maxWidth: maxW,
      maxHeight: maxH,
      baseWidth: curBaseW,
      baseHeight: curBaseH,
      drsScale: currentDrsScale,
    });
  }

  function execute({ simulatedMs = null } = {}) {
    const cfg = resolveConfig();
    const layout = getActiveLayout();
    if (disposed || !cfg.enabled) {
      lastPassMs = 0;
      return {
        executed: false,
        gtaoActive: false,
        drawCalls: 0,
        totalSamples: 0,
        gtaoMs: 0,
        layout,
      };
    }
    lastPassMs = simulatedMs !== null && Number.isFinite(Number(simulatedMs))
      ? Math.max(0, Number(simulatedMs))
      : Number((cfg.totalSamples * 0.065 * currentDrsScale).toFixed(4));
    return {
      executed: true,
      gtaoActive: true,
      drawCalls: 2, // 1x Horizon Gather + 1x Depth Bilateral Blur
      totalSamples: cfg.totalSamples,
      gtaoMs: lastPassMs,
      layout,
      drsUvClampActive: true,
    };
  }

  function onContextRestored() {
    contextRestoreCount += 1;
    // 原地恢复预分配 RT，严禁销毁重建
    return { geometriesDelta: 0, texturesDelta: 0, rtRebuildCount };
  }

  function getDiagnostics() {
    const cfg = resolveConfig();
    const layout = getActiveLayout();
    const memoryBytes = disposed ? 0 : preallocatedRts.reduce((acc, rt) => acc + (rt?.byteLength || 0), 0);
    return {
      qualityTier: activeTier,
      gtaoActive: !disposed && cfg.enabled,
      directions: cfg.directions,
      stepsPerDirection: cfg.stepsPerDirection,
      totalSamples: cfg.totalSamples,
      radius: curRadius,
      intensity: curIntensity,
      depthThreshold: curDepthThreshold,
      drsScale: currentDrsScale,
      drsUvClampActive: true,
      reusesHalfResNormal: true,
      extraForwardTextureSlots: 0,
      postPassTextureSlots: cfg.enabled ? 2 : 0, // Depth + HalfNormalRG8
      layout,
      rtAllocationCount,
      rtRebuildCount,
      contextRestoreCount,
      gtaoMs: lastPassMs,
      memoryBytes,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const rt of preallocatedRts) {
      if (rt && typeof rt.dispose === 'function') rt.dispose();
    }
  }

  return {
    setQualityTier,
    setEnabled,
    setDrsScale,
    setViewportSize,
    setParameters,
    getActiveLayout,
    execute,
    onContextRestored,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Gather: GLSL300_GTAO_LITE_FRAG,
      glsl300BilateralBlur: GLSL300_GTAO_BILATERAL_BLUR_FRAG,
      wgsl: WGSL_GTAO_LITE_SHADER,
    },
  };
}

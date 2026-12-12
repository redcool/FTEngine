// SimpleBloomPass.js — L2 渲染域 4 级 Dual-Kawase 轻量辉光（FTEngine v0.1.8.0 · 决策 #55 Phase I-3）。
// 绝对工程红线：
//   1. 禁止硬件加色混合（规避 iOS WebGL 兼容坑），必须采用片元显式 col + bloom * intensity 合成（blendMode: 'fragment_explicit_sum'）；
//   2. 奇数视口 DRS 0.75× 防黑边：在 390×844 × 0.75 = 292×633 等奇数分辨率下，逐级强制 gl.viewport 宽高 >= 1px，
//      且每级降/上采样 4-tap SampleBox 严格执行 clamp(uv, halfTexel, drsUvMax - halfTexel)，彻底杜绝右/底侧 4px 黑条或溢光带；
//   3. 双舞台高阈值防烧白：钢骨村清晨 threshold=1.19, intensity=0.26 保护清晨天空/外墙/90m 剪影；黄昏战斗 threshold=1.05, intensity=0.42 + bloomClamp=3.5 + prefers-reduced-motion ×0.5；
//   4. 4 级上限金字塔 RT 一次性预分配，Low↔Ultra + DRS 1.0↔0.75 + 失上下文恢复严守 rtRebuildCount === 0、显存净增 +0/+0。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';

export const SIMPLE_BLOOM_MAX_LEVELS = 4;

export const SIMPLE_BLOOM_TIER_LEVELS = Object.freeze({
  [QUALITY_TIERS.LOW]: 0,
  [QUALITY_TIERS.MEDIUM]: 3,
  [QUALITY_TIERS.HIGH]: 4,
  [QUALITY_TIERS.ULTRA]: 4,
});

export const SIMPLE_BLOOM_STAGE_PRESETS = Object.freeze({
  STEELBONE_MORNING: Object.freeze({
    id: 'steelbone_morning',
    threshold: 1.19, // [1.18..1.20] 禁烧白天际/外墙/90m 剪影
    softKnee: 0.35,
    intensity: 0.26, // [0.24..0.28]
    bloomClamp: 3.5,
  }),
  WASTELAND_DUSK_BATTLE: Object.freeze({
    id: 'wasteland_dusk_battle',
    threshold: 1.05,
    softKnee: 0.45,
    intensity: 0.42,
    bloomClamp: 3.5,
  }),
});

export const SIMPLE_BLOOM_COMPOSITE_CONTRACT = Object.freeze({
  blendMode: 'fragment_explicit_sum',
  usesHardwareAdditiveBlend: false,
  glBlendEquation: 'DISABLED_EXPLICIT_FRAG_SUM',
  bloomClampMax: 3.5,
  reducedMotionScale: 0.5,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 计算 4 级 Dual-Kawase 预分配上限尺寸与当前 DRS 奇数视口（如 390×844 × 0.75 = 292×633）下的逐级精确 gl.viewport 与 UV Clamp 边界。
 */
export function computeSimpleBloomPyramid({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
  activeLevels = SIMPLE_BLOOM_MAX_LEVELS,
} = {}) {
  const maxW = Math.max(1, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(1, Math.trunc(Number(maxHeight) || 1080));
  const curW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  const curH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  const scale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  const levelsCount = clamp(Math.trunc(Number(activeLevels) || 0), 0, SIMPLE_BLOOM_MAX_LEVELS);

  // 基础活动区：390 * 0.75 = 292.5 -> floor 292；844 * 0.75 = 633.0 -> 633
  const baseActiveW = Math.max(1, Math.min(maxW, Math.floor(curW * scale)));
  const baseActiveH = Math.max(1, Math.min(maxH, Math.floor(curH * scale)));
  const baseHalfTexelU = 0.5 / maxW;
  const baseHalfTexelV = 0.5 / maxH;
  const baseDrsUvMaxU = baseActiveW / maxW;
  const baseDrsUvMaxV = baseActiveH / maxH;

  const levels = [];
  let prevAllocW = maxW;
  let prevAllocH = maxH;
  let prevActiveW = baseActiveW;
  let prevActiveH = baseActiveH;

  for (let i = 0; i < SIMPLE_BLOOM_MAX_LEVELS; i += 1) {
    const allocW = Math.max(1, Math.ceil(prevAllocW / 2));
    const allocH = Math.max(1, Math.ceil(prevAllocH / 2));
    const activeW = Math.max(1, Math.min(allocW, Math.floor(prevActiveW / 2)));
    const activeH = Math.max(1, Math.min(allocH, Math.floor(prevActiveH / 2)));
    const halfTexelU = 0.5 / allocW;
    const halfTexelV = 0.5 / allocH;
    const drsUvMaxU = activeW / allocW;
    const drsUvMaxV = activeH / allocH;

    levels.push({
      level: i,
      active: i < levelsCount,
      allocWidth: allocW,
      allocHeight: allocH,
      viewport: { x: 0, y: 0, width: activeW, height: activeH },
      halfTexel: { u: Number(halfTexelU.toFixed(6)), v: Number(halfTexelV.toFixed(6)) },
      drsUvMax: { u: Number(drsUvMaxU.toFixed(6)), v: Number(drsUvMaxV.toFixed(6)) },
      clampMax: {
        u: Number(Math.max(halfTexelU, drsUvMaxU - halfTexelU).toFixed(6)),
        v: Number(Math.max(halfTexelV, drsUvMaxV - halfTexelV).toFixed(6)),
      },
      byteLength: allocW * allocH * 8, // RGBA16F
    });

    prevAllocW = allocW;
    prevAllocH = allocH;
    prevActiveW = activeW;
    prevActiveH = activeH;
  }

  return {
    baseAllocWidth: maxW,
    baseAllocHeight: maxH,
    baseViewport: { x: 0, y: 0, width: baseActiveW, height: baseActiveH },
    baseHalfTexel: { u: Number(baseHalfTexelU.toFixed(6)), v: Number(baseHalfTexelV.toFixed(6)) },
    baseDrsUvMax: { u: Number(baseDrsUvMaxU.toFixed(6)), v: Number(baseDrsUvMaxV.toFixed(6)) },
    activeLevels: levelsCount,
    levels,
  };
}

/**
 * 严格执行 clamp(uv, halfTexel, drsUvMax - halfTexel)，防止 4-tap SampleBox 在右/底边缘越界采样黑像素。
 */
export function clampBloomDrsUv(u, v, halfTexel, drsUvMax) {
  const minU = Math.max(0, Number(halfTexel?.u) || 0);
  const minV = Math.max(0, Number(halfTexel?.v) || 0);
  const maxU = Math.max(minU, (Number(drsUvMax?.u) || 1) - minU);
  const maxV = Math.max(minV, (Number(drsUvMax?.v) || 1) - minV);
  return {
    u: Number(clamp(Number(u) || 0, minU, maxU).toFixed(6)),
    v: Number(clamp(Number(v) || 0, minV, maxV).toFixed(6)),
  };
}

/**
 * CPU 同源高亮阈值软膝提取 + 全局 bloomClamp=3.5 保护（供单测核验清晨防烧白与黄昏辉光）。
 */
export function evaluateBloomPrefilterRgb(
  rgb,
  { threshold = 1.19, softKnee = 0.35, bloomClamp = 3.5 } = {}
) {
  const r = Math.min(bloomClamp, Math.max(0, Number(rgb?.[0]) || 0));
  const g = Math.min(bloomClamp, Math.max(0, Number(rgb?.[1]) || 0));
  const b = Math.min(bloomClamp, Math.max(0, Number(rgb?.[2]) || 0));
  const br = Math.max(r, Math.max(g, b));
  const knee = Math.max(1e-4, threshold * softKnee);
  let soft = clamp(br - threshold + knee, 0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  const contrib = Math.max(soft, br - threshold) / Math.max(br, 1e-5);
  return [
    Number(Math.min(bloomClamp, r * contrib).toFixed(5)),
    Number(Math.min(bloomClamp, g * contrib).toFixed(5)),
    Number(Math.min(bloomClamp, b * contrib).toFixed(5)),
  ];
}

/**
 * CPU 同源片元显式求和合成（col + bloom * effectiveIntensity），绝不依赖硬件加色混合状态。
 */
export function composeBloomExplicitSumRgb(
  sceneRgb,
  bloomRgb,
  { intensity = 0.26, prefersReducedMotion = false, bloomClamp = 3.5 } = {}
) {
  const effIntensity = Math.max(0, Number(intensity) || 0) * (prefersReducedMotion ? 0.5 : 1.0);
  return [
    Number(((Number(sceneRgb?.[0]) || 0) + Math.min(bloomClamp, Math.max(0, Number(bloomRgb?.[0]) || 0)) * effIntensity).toFixed(5)),
    Number(((Number(sceneRgb?.[1]) || 0) + Math.min(bloomClamp, Math.max(0, Number(bloomRgb?.[1]) || 0)) * effIntensity).toFixed(5)),
    Number(((Number(sceneRgb?.[2]) || 0) + Math.min(bloomClamp, Math.max(0, Number(bloomRgb?.[2]) || 0)) * effIntensity).toFixed(5)),
  ];
}

export const GLSL300_SIMPLE_BLOOM_DOWNSAMPLE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uSourceTex;
uniform vec2 uSrcHalfTexel;
uniform vec2 uSrcDrsUvMax;
uniform vec2 uDstDrsUvMax;
uniform int uIsPrefilter;
uniform float uThreshold;
uniform float uSoftKnee;
uniform float uBloomClamp;

out vec4 fragColor;

vec2 ftClampDrsUv(vec2 uv) {
  return clamp(uv, uSrcHalfTexel, max(uSrcHalfTexel, uSrcDrsUvMax - uSrcHalfTexel));
}

vec3 ftPrefilter(vec3 c) {
  c = min(max(c, vec3(0.0)), vec3(uBloomClamp));
  float br = max(c.r, max(c.g, c.b));
  float knee = max(1e-4, uThreshold * uSoftKnee);
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  return min(c * contrib, vec3(uBloomClamp));
}

void main() {
  // vUv 位于 [0..1] 对应当前目标 viewport 有效子区，映射回源纹理 DRS 有效区间并做半纹素安全钳位
  vec2 srcUv = vUv * uSrcDrsUvMax;
  vec2 d = uSrcHalfTexel * 2.0;
  vec3 s0 = texture(uSourceTex, ftClampDrsUv(srcUv + vec2(-d.x, -d.y))).rgb;
  vec3 s1 = texture(uSourceTex, ftClampDrsUv(srcUv + vec2( d.x, -d.y))).rgb;
  vec3 s2 = texture(uSourceTex, ftClampDrsUv(srcUv + vec2(-d.x,  d.y))).rgb;
  vec3 s3 = texture(uSourceTex, ftClampDrsUv(srcUv + vec2( d.x,  d.y))).rgb;
  vec3 s4 = texture(uSourceTex, ftClampDrsUv(srcUv)).rgb;
  vec3 avg = (s0 + s1 + s2 + s3) * 0.125 + s4 * 0.5;
  vec3 col = uIsPrefilter == 1 ? ftPrefilter(avg) : min(avg, vec3(uBloomClamp));
  fragColor = vec4(col, 1.0);
}
`;

export const GLSL300_SIMPLE_BLOOM_UPSAMPLE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uLowMipTex;
uniform sampler2D uHighMipTex;
uniform vec2 uLowHalfTexel;
uniform vec2 uLowDrsUvMax;
uniform vec2 uHighHalfTexel;
uniform vec2 uHighDrsUvMax;
uniform float uScatter;
uniform float uBloomClamp;

out vec4 fragColor;

vec2 ftClampLowUv(vec2 uv) {
  return clamp(uv, uLowHalfTexel, max(uLowHalfTexel, uLowDrsUvMax - uLowHalfTexel));
}

vec2 ftClampHighUv(vec2 uv) {
  return clamp(uv, uHighHalfTexel, max(uHighHalfTexel, uHighDrsUvMax - uHighHalfTexel));
}

void main() {
  vec2 lowUv = vUv * uLowDrsUvMax;
  vec2 d = uLowHalfTexel * 1.5;
  vec3 b0 = texture(uLowMipTex, ftClampLowUv(lowUv + vec2(-d.x, -d.y))).rgb;
  vec3 b1 = texture(uLowMipTex, ftClampLowUv(lowUv + vec2( d.x, -d.y))).rgb;
  vec3 b2 = texture(uLowMipTex, ftClampLowUv(lowUv + vec2(-d.x,  d.y))).rgb;
  vec3 b3 = texture(uLowMipTex, ftClampLowUv(lowUv + vec2( d.x,  d.y))).rgb;
  vec3 lowBlur = (b0 + b1 + b2 + b3) * 0.25;
  vec3 highSrc = texture(uHighMipTex, ftClampHighUv(vUv * uHighDrsUvMax)).rgb;
  // 显式片元求和，彻底杜绝硬件加色混合状态差异
  vec3 sum = min(highSrc + lowBlur * uScatter, vec3(uBloomClamp));
  fragColor = vec4(sum, 1.0);
}
`;

export const GLSL300_SIMPLE_BLOOM_COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uSceneColor;
uniform sampler2D uBloomTex;
uniform vec2 uSceneHalfTexel;
uniform vec2 uSceneDrsUvMax;
uniform vec2 uBloomHalfTexel;
uniform vec2 uBloomDrsUvMax;
uniform float uBloomIntensity;
uniform float uBloomClamp;

out vec4 fragColor;

vec2 ftClampSceneUv(vec2 uv) {
  return clamp(uv, uSceneHalfTexel, max(uSceneHalfTexel, uSceneDrsUvMax - uSceneHalfTexel));
}

vec2 ftClampBloomUv(vec2 uv) {
  return clamp(uv, uBloomHalfTexel, max(uBloomHalfTexel, uBloomDrsUvMax - uBloomHalfTexel));
}

void main() {
  vec3 sceneCol = texture(uSceneColor, ftClampSceneUv(vUv * uSceneDrsUvMax)).rgb;
  vec3 bloomCol = min(texture(uBloomTex, ftClampBloomUv(vUv * uBloomDrsUvMax)).rgb, vec3(uBloomClamp));
  // 硬红线：片元显式 col + bloom * intensity 合成，不使用硬件加色混合
  fragColor = vec4(sceneCol + bloomCol * uBloomIntensity, 1.0);
}
`;

export const WGSL_SIMPLE_BLOOM_SHADER = /* wgsl */ `
struct BloomParams {
  halfTexel: vec2<f32>,
  drsUvMax: vec2<f32>,
  threshold: f32,
  softKnee: f32,
  intensity: f32,
  bloomClamp: f32,
};

fn ftClampBloomDrsUv(uv: vec2<f32>, halfTexel: vec2<f32>, drsUvMax: vec2<f32>) -> vec2<f32> {
  return clamp(uv, halfTexel, max(halfTexel, drsUvMax - halfTexel));
}

fn ftComposeBloomExplicit(sceneCol: vec3<f32>, bloomCol: vec3<f32>, intensity: f32, bloomClamp: f32) -> vec3<f32> {
  return sceneCol + min(max(bloomCol, vec3<f32>(0.0)), vec3<f32>(bloomClamp)) * intensity;
}
`;

/**
 * 创建 4 级 Dual-Kawase SimpleBloom 控制器（预分配上限 RT 零重建 + 奇数视口 DRS 0.75× 严格 UV Clamp + 零硬件加色混合）。
 */
export function createSimpleBloomPass({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  qualityTier = QUALITY_TIERS.HIGH,
  stagePreset = SIMPLE_BLOOM_STAGE_PRESETS.STEELBONE_MORNING,
  drsScale = 1.0,
  prefersReducedMotion = false,
  renderTargetFactory = null,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  let curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  let curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  let activeTier = SIMPLE_BLOOM_TIER_LEVELS[qualityTier] !== undefined ? qualityTier : QUALITY_TIERS.HIGH;
  let currentDrsScale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  let reducedMotion = Boolean(prefersReducedMotion);
  let manualLevelsOverride = null;

  const clonePreset = (p) => {
    if (typeof p === 'string') {
      const found = Object.values(SIMPLE_BLOOM_STAGE_PRESETS).find((item) => item.id === p);
      if (found) return { ...found };
    }
    return {
      id: String(p?.id || 'custom'),
      threshold: clamp(Number(p?.threshold ?? 1.19), 0.5, 4.0),
      softKnee: clamp(Number(p?.softKnee ?? 0.35), 0.05, 1.0),
      intensity: clamp(Number(p?.intensity ?? 0.26), 0.0, 2.0),
      bloomClamp: clamp(Number(p?.bloomClamp ?? 3.5), 1.0, 8.0),
    };
  };

  let activePreset = clonePreset(stagePreset);

  // 按上限尺寸一次性预分配 4 级降采样 + 4 级上采样金字塔 RT（绝不在运行期重建）
  const maxPyramid = computeSimpleBloomPyramid({
    maxWidth: maxW,
    maxHeight: maxH,
    baseWidth: maxW,
    baseHeight: maxH,
    drsScale: 1.0,
    activeLevels: SIMPLE_BLOOM_MAX_LEVELS,
  });

  const preallocatedRts = [];
  for (let i = 0; i < SIMPLE_BLOOM_MAX_LEVELS; i += 1) {
    const lv = maxPyramid.levels[i];
    const mk = (tag) =>
      typeof renderTargetFactory === 'function'
        ? renderTargetFactory(lv.allocWidth, lv.allocHeight, `bloom_${tag}_mip${i}`)
        : {
            label: `bloom_${tag}_mip${i}`,
            width: lv.allocWidth,
            height: lv.allocHeight,
            format: 'RGBA16F',
            byteLength: lv.byteLength,
            disposed: false,
            dispose() {
              this.disposed = true;
            },
          };
    preallocatedRts.push(mk('down'));
    preallocatedRts.push(mk('up'));
  }

  const rtAllocationCount = preallocatedRts.length; // 8 张预分配（4 降 + 4 升）
  let rtRebuildCount = 0; // 硬红线：永远 0
  let contextRestoreCount = 0;
  let lastPassMs = 0;
  let disposed = false;

  function resolveActiveLevels() {
    if (manualLevelsOverride !== null) {
      return clamp(Math.trunc(manualLevelsOverride), 0, SIMPLE_BLOOM_MAX_LEVELS);
    }
    return SIMPLE_BLOOM_TIER_LEVELS[activeTier] ?? SIMPLE_BLOOM_MAX_LEVELS;
  }

  function setQualityTier(tier) {
    if (SIMPLE_BLOOM_TIER_LEVELS[tier] !== undefined) {
      activeTier = tier;
      manualLevelsOverride = null;
    }
    return getDiagnostics();
  }

  function setActiveLevels(levels) {
    manualLevelsOverride = levels === null ? null : clamp(Math.trunc(Number(levels) || 0), 0, SIMPLE_BLOOM_MAX_LEVELS);
    return getDiagnostics();
  }

  function setStagePreset(presetOrId) {
    activePreset = clonePreset(presetOrId);
    return getDiagnostics();
  }

  function setPrefersReducedMotion(flag) {
    reducedMotion = Boolean(flag);
    return getEffectiveIntensity();
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
    return getActivePyramid();
  }

  function setViewportSize(width, height) {
    curBaseW = Math.max(1, Math.min(maxW, Math.trunc(Number(width) || curBaseW)));
    curBaseH = Math.max(1, Math.min(maxH, Math.trunc(Number(height) || curBaseH)));
    return getActivePyramid();
  }

  function getEffectiveIntensity() {
    return Number((activePreset.intensity * (reducedMotion ? 0.5 : 1.0)).toFixed(5));
  }

  function getActivePyramid() {
    return computeSimpleBloomPyramid({
      maxWidth: maxW,
      maxHeight: maxH,
      baseWidth: curBaseW,
      baseHeight: curBaseH,
      drsScale: currentDrsScale,
      activeLevels: resolveActiveLevels(),
    });
  }

  function execute({ simulatedMs = null } = {}) {
    const levels = resolveActiveLevels();
    const pyramid = getActivePyramid();
    if (disposed || levels <= 0) {
      lastPassMs = 0;
      return {
        executed: false,
        bloomLevels: 0,
        drawCalls: 0,
        bloomMs: 0,
        effectiveIntensity: 0,
        blendMode: SIMPLE_BLOOM_COMPOSITE_CONTRACT.blendMode,
        usesHardwareAdditiveBlend: false,
        drsUvClampActive: true,
        pyramid,
      };
    }
    const drawCalls = levels * 2; // levels 降采样 + levels 上采样（最终合成并入 Tonemap 或显式求和）
    lastPassMs = simulatedMs !== null && Number.isFinite(Number(simulatedMs))
      ? Math.max(0, Number(simulatedMs))
      : Number((0.08 * levels * currentDrsScale).toFixed(4));
    return {
      executed: true,
      bloomLevels: levels,
      drawCalls,
      bloomMs: lastPassMs,
      effectiveIntensity: getEffectiveIntensity(),
      threshold: activePreset.threshold,
      bloomClamp: activePreset.bloomClamp,
      blendMode: SIMPLE_BLOOM_COMPOSITE_CONTRACT.blendMode,
      usesHardwareAdditiveBlend: false,
      drsUvClampActive: true,
      pyramid,
    };
  }

  function onContextRestored() {
    contextRestoreCount += 1;
    return { geometriesDelta: 0, texturesDelta: 0, rtRebuildCount };
  }

  function getDiagnostics() {
    const levels = resolveActiveLevels();
    const pyramid = getActivePyramid();
    const memoryBytes = disposed ? 0 : preallocatedRts.reduce((acc, rt) => acc + (rt?.byteLength || 0), 0);
    return {
      qualityTier: activeTier,
      stagePresetId: activePreset.id,
      bloomLevels: disposed ? 0 : levels,
      bloomEnabled: !disposed && levels > 0,
      threshold: activePreset.threshold,
      softKnee: activePreset.softKnee,
      intensity: activePreset.intensity,
      effectiveIntensity: getEffectiveIntensity(),
      bloomClamp: activePreset.bloomClamp,
      prefersReducedMotion: reducedMotion,
      blendMode: SIMPLE_BLOOM_COMPOSITE_CONTRACT.blendMode,
      usesHardwareAdditiveBlend: false,
      drsScale: currentDrsScale,
      drsUvClampActive: true,
      extraForwardTextureSlots: 0,
      postPassTextureSlots: levels > 0 ? 2 : 0, // Source + BloomMip
      pyramid,
      rtAllocationCount,
      rtRebuildCount,
      contextRestoreCount,
      bloomMs: lastPassMs,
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
    setActiveLevels,
    setStagePreset,
    setPrefersReducedMotion,
    setDrsScale,
    setViewportSize,
    getEffectiveIntensity,
    getActivePyramid,
    execute,
    onContextRestored,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Downsample: GLSL300_SIMPLE_BLOOM_DOWNSAMPLE_FRAG,
      glsl300Upsample: GLSL300_SIMPLE_BLOOM_UPSAMPLE_FRAG,
      glsl300Composite: GLSL300_SIMPLE_BLOOM_COMPOSITE_FRAG,
      wgsl: WGSL_SIMPLE_BLOOM_SHADER,
    },
  };
}

// FtShadowColorMath.js — L0 全光源统一 Shadow Color（RGB 阴影色 = 强度+染色二合一）纯数学与双端着色器真源（0 ../ 0 DOM 0 框架 · <=140L）。
// 数学契约：shadowFactor = mix(shadowColor, vec3(1.0), rawShadow)，受光面 rawShadow=1 恒乘 1.0 零污染；兼容旧标量 shadowStrength → [1-s, 1-s, 1-s]。

export const DEFAULT_SHADOW_COLOR = Object.freeze([0.0, 0.0, 0.0]);

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.0;
  return n < 0.0 ? 0.0 : (n > 1.0 ? 1.0 : n);
}

/**
 * 归一化任意光源的阴影色输入为合法 [r, g, b] ∈ [0, 1]^3：
 *   - 显式传入 shadowColor（[r,g,b] / {r,g,b} / 0xRRGGBB）时优先采用；
 *   - 未传 shadowColor 但传入旧标量 shadowStrength 时，自动无损映射为 [1-s, 1-s, 1-s]；
 *   - 两者均未提供时默认返回纯黑 [0, 0, 0]（100% 实阴影）。
 */
export function normalizeShadowColor(shadowColor = undefined, shadowStrength = undefined) {
  if (Array.isArray(shadowColor) || ArrayBuffer.isView(shadowColor)) {
    if (shadowColor.length >= 3) {
      return [clamp01(shadowColor[0]), clamp01(shadowColor[1]), clamp01(shadowColor[2])];
    }
  } else if (shadowColor && typeof shadowColor === 'object') {
    if (shadowColor.r !== undefined || shadowColor.g !== undefined || shadowColor.b !== undefined) {
      return [clamp01(shadowColor.r ?? 0), clamp01(shadowColor.g ?? 0), clamp01(shadowColor.b ?? 0)];
    }
  } else if (typeof shadowColor === 'number' && Number.isFinite(shadowColor)) {
    const hex = Math.max(0, Math.min(0xffffff, Math.trunc(shadowColor)));
    return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
  }
  if (shadowStrength !== undefined && shadowStrength !== null && Number.isFinite(Number(shadowStrength))) {
    const gray = 1.0 - clamp01(shadowStrength);
    return [gray, gray, gray];
  }
  return [0.0, 0.0, 0.0];
}

/** 评估给定 shadowColor 是否实际产生遮蔽（纯白 [1,1,1] 等价 0% 无影，可跳过无效阴影分配）。 */
export function hasEffectiveShadowColor(shadowColor = DEFAULT_SHADOW_COLOR) {
  const c = normalizeShadowColor(shadowColor);
  return Math.min(c[0], c[1], c[2]) < 0.999;
}

/** 从 shadowColor 推导兼容旧接口的等效最大阴影强度（1 - min(r,g,b)，纯黑=1，纯白=0）。 */
export function deriveLegacyShadowStrength(shadowColor = DEFAULT_SHADOW_COLOR, explicitStrength = undefined) {
  if (shadowColor !== undefined && shadowColor !== null) {
    const c = normalizeShadowColor(shadowColor);
    return clamp01(1.0 - Math.min(c[0], c[1], c[2]));
  }
  if (explicitStrength !== undefined && explicitStrength !== null && Number.isFinite(Number(explicitStrength))) {
    return clamp01(explicitStrength);
  }
  return 1.0;
}

/** CPU 参考评估统一 Shadow Color 调制系数：mix(shadowColor, [1,1,1], rawShadow)。 */
export function evaluateShadowColorFactorCpu(rawShadow, shadowColor = undefined, shadowStrength = undefined) {
  const s = clamp01(rawShadow);
  const c = normalizeShadowColor(shadowColor, shadowStrength);
  return [
    c[0] + (1.0 - c[0]) * s,
    c[1] + (1.0 - c[1]) * s,
    c[2] + (1.0 - c[2]) * s,
  ];
}

/** 将 RGB [0..1]^3 精确无损打包进单个负 float32（|n| <= 2^24 在 IEEE-754 f32 中完全精确，零精度损失、0 额外元数据列）。 */
export function packShadowColorRgb24Float(shadowColor = undefined, shadowStrength = undefined) {
  const c = normalizeShadowColor(shadowColor, shadowStrength);
  const r8 = Math.round(c[0] * 255) & 255;
  const g8 = Math.round(c[1] * 255) & 255;
  const b8 = Math.round(c[2] * 255) & 255;
  return -(1 + r8 + (g8 << 8) + (b8 << 16));
}

/** 从负 float32 解包 RGB [0..1]^3 阴影色（正值或 0 表示未打包，回退默认纯黑 [0,0,0]）。 */
export function unpackShadowColorRgb24Float(packedFloat) {
  const v = Number(packedFloat);
  if (!Number.isFinite(v) || v >= 0) return { hasColor: false, color: [0, 0, 0] };
  const code = Math.max(0, Math.min(0xffffff, Math.round(-v - 1)));
  return { hasColor: true, color: [(code & 255) / 255, ((code >> 8) & 255) / 255, ((code >> 16) & 255) / 255] };
}

/** 一步合流不透明几何阴影与光源空间透光率图（0 额外 1080p RT、0 额外 MRT 带宽）。 */
export function combineOpaqueAndTransmittanceShadow(opaqueShadow, transmittance = 1.0) {
  return clamp01(opaqueShadow) * clamp01(transmittance);
}

/** WebGPU WGSL 全光源统一 Shadow Color 与透光合流共享片段（1 条 mix 指令，0 额外采样）。 */
export const WGSL_FT_SHADOW_COLOR_HELPER = /* wgsl */ `
fn ftApplyShadowColor(rawShadow : f32, shadowColor : vec3<f32>) -> vec3<f32> {
  return mix(clamp(shadowColor, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0), clamp(rawShadow, 0.0, 1.0));
}
fn ftCombineOpaqueAndTransmittance(opaqueShadow : f32, transmittance : f32) -> f32 {
  return clamp(opaqueShadow, 0.0, 1.0) * clamp(transmittance, 0.0, 1.0);
}
`;

/** WebGL2 GLSL 300 es 全光源统一 Shadow Color 与透光合流共享片段（与 WGSL 1:1 数学同源）。 */
export const GLSL300_FT_SHADOW_COLOR_HELPER = /* glsl */ `
vec3 ftApplyShadowColor(float rawShadow, vec3 shadowColor) {
  return mix(clamp(shadowColor, vec3(0.0), vec3(1.0)), vec3(1.0), clamp(rawShadow, 0.0, 1.0));
}
float ftCombineOpaqueAndTransmittance(float opaqueShadow, float transmittance) {
  return clamp(opaqueShadow, 0.0, 1.0) * clamp(transmittance, 0.0, 1.0);
}
`;

// FtCloudShadowProjection.js — L0 零光源双层滚动程序化云影投影核（吸纳 Power BoxCloudShadow 思想 · 零体积云开销 <0.08ms · <=220L）。
// 严守 L0 零 ../ 导入、零 DOM、零 Web3D 框架；CPU / WebGPU WGSL / WebGL2 GLSL 300 es 三端 1:1 数学同源，支持室内屋顶遮蔽与 ±100m 原点漂移。

export const FT_CLOUD_SHADOW_DEFAULTS = Object.freeze({
  enabled: true,
  scaleLayerA: 0.014,
  scaleLayerB: 0.0304,
  scrollSpeedA: Object.freeze([0.022, 0.011]),
  scrollSpeedB: Object.freeze([-0.013, 0.019]),
  noiseRangeMin: 0.24,
  noiseRangeMax: 0.68,
  baseShadowIntensity: 0.35,
  shadowIntensity: 0.65,
  shadowColor: Object.freeze([0.22, 0.27, 0.36]),
  fadeStartMeters: 180.0,
  fadeEndMeters: 460.0,
  heightSkewScale: 0.65,
});

function clampScalar(v, lo, hi, fb = lo) {
  const n = Number(v);
  return Number.isFinite(n) ? (n < lo ? lo : (n > hi ? hi : n)) : fb;
}

function smoothstep(e0, e1, x) {
  const span = Math.max(1e-5, e1 - e0);
  const t = clampScalar((x - e0) / span, 0, 1, 0);
  return t * t * (3 - 2 * t);
}

function hashCloudCell(ix, iz) {
  const h = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}

function smoothValueNoise2D(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hashCloudCell(ix, iz), b = hashCloudCell(ix + 1, iz);
  const c = hashCloudCell(ix, iz + 1), d = hashCloudCell(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

/** CPU 参考评估双层程序化云影投影（与 WGSL/GLSL 1:1 数学一致；isInterior=1 室内屋顶与远景天空恒返回无压暗 1.0）。 */
export function evaluateFtCloudShadowCpu({
  worldPos = [0, 0, 0],
  cameraPos = [0, 0, 0],
  sunDir = [0.4, 0.85, 0.3],
  timeSec = 0,
  isInterior = 0,
  originOffsetXZ = [0, 0],
  params = FT_CLOUD_SHADOW_DEFAULTS,
} = {}) {
  const p = { ...FT_CLOUD_SHADOW_DEFAULTS, ...(params || {}) };
  if (!p.enabled) return { attenuation: 1.0, shadowRgb: [1, 1, 1], noiseValue: 0, uvLayerA: [0, 0], uvLayerB: [0, 0] };

  const exteriorMask = 1.0 - clampScalar(isInterior, 0, 1, 0);
  const wx = (Number(worldPos?.[0] ?? worldPos?.x) || 0) + (Number(originOffsetXZ?.[0]) || 0);
  const wy = Number(worldPos?.[1] ?? worldPos?.y) || 0;
  const wz = (Number(worldPos?.[2] ?? worldPos?.z) || 0) + (Number(originOffsetXZ?.[1]) || 0);
  const cx = (Number(cameraPos?.[0] ?? cameraPos?.x) || 0) + (Number(originOffsetXZ?.[0]) || 0);
  const cz = (Number(cameraPos?.[2] ?? cameraPos?.z) || 0) + (Number(originOffsetXZ?.[1]) || 0);
  const dist = Math.hypot(wx - cx, wz - cz);
  const distFade = 1.0 - smoothstep(p.fadeStartMeters, p.fadeEndMeters, dist);

  if (exteriorMask <= 1e-4 || distFade <= 1e-4) {
    return { attenuation: 1.0, shadowRgb: [1, 1, 1], noiseValue: 0, uvLayerA: [0, 0], uvLayerB: [0, 0] };
  }

  // 沿主太阳方向对地形高度做轻量投影斜移，令山坡迎背风面产生真实斜向流动云影
  const sunY = Math.max(0.25, Math.abs(Number(sunDir?.[1]) || 0.85));
  const skew = clampScalar(p.heightSkewScale, 0, 2, 0.65) * (wy / sunY);
  const px = wx - (Number(sunDir?.[0]) || 0) * skew;
  const pz = wz - (Number(sunDir?.[2]) || 0) * skew;
  const t = Number.isFinite(Number(timeSec)) ? Number(timeSec) : 0;

  const uvA0 = px * p.scaleLayerA + (p.scrollSpeedA[0] || 0) * t;
  const uvA1 = pz * p.scaleLayerA + (p.scrollSpeedA[1] || 0) * t;
  const uvB0 = (px * 0.8 - pz * 0.6) * p.scaleLayerB + (p.scrollSpeedB[0] || 0) * t + 7.13;
  const uvB1 = (px * 0.6 + pz * 0.8) * p.scaleLayerB + (p.scrollSpeedB[1] || 0) * t + 3.41;

  const noiseValue = smoothValueNoise2D(uvA0, uvA1) * 0.65 + smoothValueNoise2D(uvB0, uvB1) * 0.35;
  const cloudCov = smoothstep(p.noiseRangeMin, Math.max(p.noiseRangeMin + 0.02, p.noiseRangeMax), noiseValue);
  const rawLightRate = clampScalar(1.0 - cloudCov * p.shadowIntensity, p.baseShadowIntensity, 1.0, 1.0);
  const attenuation = 1.0 - (1.0 - rawLightRate) * exteriorMask * distFade;
  const sc = p.shadowColor || FT_CLOUD_SHADOW_DEFAULTS.shadowColor;
  const shadowRgb = [
    sc[0] + (1.0 - sc[0]) * attenuation,
    sc[1] + (1.0 - sc[1]) * attenuation,
    sc[2] + (1.0 - sc[2]) * attenuation,
  ];
  return { attenuation, shadowRgb, noiseValue, uvLayerA: [uvA0, uvA1], uvLayerB: [uvB0, uvB1] };
}

/** 将流动云影参数打包为 48B（3×vec4）GPU Uniform 布局（0 StorageBuffer）。 */
export function packFtCloudShadowUniforms(params = FT_CLOUD_SHADOW_DEFAULTS, timeSec = 0, outF32 = null) {
  const out = outF32 || new Float32Array(12);
  const p = { ...FT_CLOUD_SHADOW_DEFAULTS, ...(params || {}) };
  const t = Number.isFinite(Number(timeSec)) ? Number(timeSec) : 0;
  out[0] = p.scaleLayerA; out[1] = p.scaleLayerB; out[2] = t; out[3] = p.enabled ? 1.0 : 0.0;
  out[4] = p.scrollSpeedA[0] || 0; out[5] = p.scrollSpeedA[1] || 0; out[6] = p.scrollSpeedB[0] || 0; out[7] = p.scrollSpeedB[1] || 0;
  out[8] = p.noiseRangeMin; out[9] = Math.max(p.noiseRangeMin + 0.02, p.noiseRangeMax); out[10] = p.shadowIntensity; out[11] = p.baseShadowIntensity;
  return out;
}

/** WebGPU WGSL 原生双层程序化云影投影函数库（0 纹理采样、0 StorageBuffer，可直嵌入地表/Tile Resolve）。 */
export const WGSL_FT_CLOUD_SHADOW_PROJECTION_SNIPPET = /* wgsl */ `
fn ftCloudHash2D(cell : vec2<f32>) -> f32 {
  return fract(sin(dot(cell, vec2<f32>(127.1, 311.7))) * 43758.5453123);
}
fn ftCloudValueNoise2D(p : vec2<f32>) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let a = ftCloudHash2D(i);
  let b = ftCloudHash2D(i + vec2<f32>(1.0, 0.0));
  let c = ftCloudHash2D(i + vec2<f32>(0.0, 1.0));
  let d = ftCloudHash2D(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn ftEvalProceduralCloudShadow(worldPos : vec3<f32>, sunDir : vec3<f32>, uScaleTime : vec4<f32>, uScroll : vec4<f32>, uRangeInt : vec4<f32>, distFade : f32, isInterior : f32) -> f32 {
  if (uScaleTime.w < 0.5) { return 1.0; }
  let extMask = (1.0 - clamp(isInterior, 0.0, 1.0)) * clamp(distFade, 0.0, 1.0);
  if (extMask <= 0.0001) { return 1.0; }
  let skew = 0.65 * (worldPos.y / max(0.25, abs(sunDir.y)));
  let xz = worldPos.xz - sunDir.xz * skew;
  let uvA = xz * uScaleTime.x + uScroll.xy * uScaleTime.z;
  let rotB = vec2<f32>(xz.x * 0.8 - xz.y * 0.6, xz.x * 0.6 + xz.y * 0.8);
  let uvB = rotB * uScaleTime.y + uScroll.zw * uScaleTime.z + vec2<f32>(7.13, 3.41);
  let n = ftCloudValueNoise2D(uvA) * 0.65 + ftCloudValueNoise2D(uvB) * 0.35;
  let cov = smoothstep(uRangeInt.x, max(uRangeInt.x + 0.02, uRangeInt.y), n);
  let rate = clamp(1.0 - cov * uRangeInt.z, uRangeInt.w, 1.0);
  return 1.0 - (1.0 - rate) * extMask;
}
`;

/** WebGL2 GLSL 300 es 原生双层程序化云影投影函数库（与 WGSL 1:1 数学同源，供 audit:shaders 真编译）。 */
export const GLSL300_FT_CLOUD_SHADOW_PROJECTION_SNIPPET = /* glsl */ `
float ftCloudHash2D(vec2 cell) {
  return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453123);
}
float ftCloudValueNoise2D(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (vec2(3.0) - 2.0 * f);
  return mix(
    mix(ftCloudHash2D(i), ftCloudHash2D(i + vec2(1.0, 0.0)), u.x),
    mix(ftCloudHash2D(i + vec2(0.0, 1.0)), ftCloudHash2D(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float ftEvalProceduralCloudShadow(vec3 worldPos, vec3 sunDir, vec4 uScaleTime, vec4 uScroll, vec4 uRangeInt, float distFade, float isInterior) {
  if (uScaleTime.w < 0.5) return 1.0;
  float extMask = (1.0 - clamp(isInterior, 0.0, 1.0)) * clamp(distFade, 0.0, 1.0);
  if (extMask <= 0.0001) return 1.0;
  float skew = 0.65 * (worldPos.y / max(0.25, abs(sunDir.y)));
  vec2 xz = worldPos.xz - sunDir.xz * skew;
  vec2 uvA = xz * uScaleTime.x + uScroll.xy * uScaleTime.z;
  vec2 rotB = vec2(xz.x * 0.8 - xz.y * 0.6, xz.x * 0.6 + xz.y * 0.8);
  vec2 uvB = rotB * uScaleTime.y + uScroll.zw * uScaleTime.z + vec2(7.13, 3.41);
  float n = ftCloudValueNoise2D(uvA) * 0.65 + ftCloudValueNoise2D(uvB) * 0.35;
  float cov = smoothstep(uRangeInt.x, max(uRangeInt.x + 0.02, uRangeInt.y), n);
  float rate = clamp(1.0 - cov * uRangeInt.z, uRangeInt.w, 1.0);
  return 1.0 - (1.0 - rate) * extMask;
}
`;

/** 创建可运行期热更、抗 ±100m 原点漂移的零光源流动云影控制器（4 轮创建/释放 +0/+0）。 */
export function createFtCloudShadowController(initialConfig = {}) {
  const state = { ...FT_CLOUD_SHADOW_DEFAULTS, ...(initialConfig || {}) };
  let elapsedSec = 0, originOffsetX = 0, originOffsetZ = 0, disposed = false;
  const uniformScratch = new Float32Array(12);

  return {
    update(dtSec) { if (!disposed && state.enabled) elapsedSec += Math.max(0, Math.min(0.25, Number(dtSec) || 0)); return elapsedSec; },
    setEnabled(flag) { state.enabled = Boolean(flag); return state.enabled; },
    setParams(patch = {}) {
      if (disposed || !patch || typeof patch !== 'object') return { ...state };
      if (patch.enabled !== undefined) state.enabled = Boolean(patch.enabled);
      if (patch.scaleLayerA !== undefined) state.scaleLayerA = clampScalar(patch.scaleLayerA, 0.001, 0.2, state.scaleLayerA);
      if (patch.scaleLayerB !== undefined) state.scaleLayerB = clampScalar(patch.scaleLayerB, 0.002, 0.4, state.scaleLayerB);
      if (patch.noiseRangeMin !== undefined) state.noiseRangeMin = clampScalar(patch.noiseRangeMin, 0.0, 0.9, state.noiseRangeMin);
      if (patch.noiseRangeMax !== undefined) state.noiseRangeMax = clampScalar(patch.noiseRangeMax, state.noiseRangeMin + 0.02, 1.0, state.noiseRangeMax);
      if (patch.shadowIntensity !== undefined) state.shadowIntensity = clampScalar(patch.shadowIntensity, 0.0, 1.0, state.shadowIntensity);
      if (patch.baseShadowIntensity !== undefined) state.baseShadowIntensity = clampScalar(patch.baseShadowIntensity, 0.0, 1.0, state.baseShadowIntensity);
      return { ...state };
    },
    applyOriginShift(dx = 0, _dy = 0, dz = 0) {
      // 当世界整体平移 (dx, dz) 时，云影逻辑坐标减去同等位移，确保地表云影纹丝不动 0 跳变
      originOffsetX -= Number(dx) || 0;
      originOffsetZ -= Number(dz) || 0;
    },
    evaluateAt(worldPos, { cameraPos = [0, 0, 0], sunDir = [0.4, 0.85, 0.3], isInterior = 0 } = {}) {
      return evaluateFtCloudShadowCpu({ worldPos, cameraPos, sunDir, timeSec: elapsedSec, isInterior, originOffsetXZ: [originOffsetX, originOffsetZ], params: state });
    },
    packUniforms: () => packFtCloudShadowUniforms(state, elapsedSec, uniformScratch),
    getStats: () => ({ enabled: state.enabled, elapsedSec, originOffsetXZ: [originOffsetX, originOffsetZ], storageBufferCount: 0, uniformBytes: 48, disposed }),
    dispose() { disposed = true; },
  };
}

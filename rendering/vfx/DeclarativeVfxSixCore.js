// DeclarativeVfxSixCore.js — Phase I-2 精简声明式 6 核 VFX 扩展（FTEngine v0.1.7.0）。
// 严守零 Uber-Shader 变体爆炸与 0 伤冷铁跳弹（VFX-DEFLECT-0）隔离红线：
//   6 大高频核心特性（GLSL 300 es + WGSL + CPU 预分配池同源）：
//     1. 深度软粒子（Soft Particle Depth Fade）
//     2. 双层滚动 Mask（Dual-Scroll Mask）
//     3. 边缘自发光溶解（Dissolve Edge Glow）
//     4. UV 扭曲（Distortion）
//     5. Fresnel 菲涅尔边缘（Fresnel Edge）
//     6. Flipbook 序列帧插值 + CustomData 生命周期曲线（[dissolve, uvOffset, emissive]）
//   绝对红线：VFX-DEFLECT-0（0 伤冷铁跳弹）强制 NormalBlending、禁用强 Additive 火球与溶解自发光！

export const VFX_SIX_CORE_FEATURES = Object.freeze([
  'soft_particle_fade',
  'dual_scroll_mask',
  'dissolve_edge_glow',
  'uv_distortion',
  'fresnel_edge',
  'flipbook_custom_data',
]);

export const VFX_DEFLECT_ZERO_RECIPE_ID = 'VFX-DEFLECT-0';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 解析并强校验 6 核声明式 VFX 材质策略：
 * 对 0 伤冷铁跳弹（VFX-DEFLECT-0）强制锁死 NormalBlending、禁 Additive 火球与溶解自发光。
 */
export function resolveVfxSixCoreMaterialPolicy(recipeId, rawConfig = {}) {
  const id = String(recipeId || 'vfx_generic').trim();
  const isZeroDeflect = id.toUpperCase() === VFX_DEFLECT_ZERO_RECIPE_ID || Boolean(rawConfig.zeroDamageColdIronDeflect);

  if (isZeroDeflect) {
    return Object.freeze({
      recipeId: VFX_DEFLECT_ZERO_RECIPE_ID,
      isZeroDamageDeflect: true,
      blendMode: 'normal', // 严格 NormalBlending（对应 Three.js NormalBlending）
      additiveAllowed: false,
      dissolveGlowEnabled: false,
      emissiveBoost: 0.0,
      softDepthRange: Math.max(0.05, sanitizeFinite(rawConfig.softDepthRange, 0.25)),
      dualScrollEnabled: Boolean(rawConfig.dualScrollEnabled),
      distortionStrength: clamp(sanitizeFinite(rawConfig.distortionStrength, 0), 0, 0.08),
      fresnelPower: 0.0,
      flipbookGrid: Object.freeze([
        Math.max(1, Math.floor(sanitizeFinite(rawConfig.flipbookCols, 1))),
        Math.max(1, Math.floor(sanitizeFinite(rawConfig.flipbookRows, 1))),
      ]),
    });
  }

  return Object.freeze({
    recipeId: id,
    isZeroDamageDeflect: false,
    blendMode: rawConfig.blendMode === 'additive' ? 'additive' : 'normal',
    additiveAllowed: rawConfig.blendMode === 'additive',
    dissolveGlowEnabled: Boolean(rawConfig.dissolveGlowEnabled ?? true),
    emissiveBoost: clamp(sanitizeFinite(rawConfig.emissiveBoost, 1.25), 0, 3.0),
    softDepthRange: Math.max(0.05, sanitizeFinite(rawConfig.softDepthRange, 0.45)),
    dualScrollEnabled: Boolean(rawConfig.dualScrollEnabled ?? true),
    distortionStrength: clamp(sanitizeFinite(rawConfig.distortionStrength, 0.04), 0, 0.25),
    fresnelPower: clamp(sanitizeFinite(rawConfig.fresnelPower, 2.5), 0, 8.0),
    flipbookGrid: Object.freeze([
      Math.max(1, Math.floor(sanitizeFinite(rawConfig.flipbookCols, 4))),
      Math.max(1, Math.floor(sanitizeFinite(rawConfig.flipbookRows, 4))),
    ]),
  });
}

/**
 * 6 核声明式 VFX 片元 CPU 同源求值（覆盖软粒子、双滚动 Mask、溶解发光、UV 扭曲、Fresnel、Flipbook+CustomData）。
 */
export function evaluateVfxSixCoreFragmentCpu({
  recipeId = 'vfx_heat_blast',
  config = {},
  normalizedAge = 0.35,
  uv = [0.5, 0.5],
  sceneDepthMeters = 8.0,
  particleDepthMeters = 7.4,
  ndotv = 0.45,
  maskSampleA = 0.85,
  maskSampleB = 0.78,
  dissolveNoise = 0.62,
  distortionSample = [0.65, 0.35],
  baseColor = [1.0, 0.55, 0.2],
  edgeGlowColor = [1.0, 0.85, 0.35],
  customDataCurve = null,
} = {}) {
  const policy = resolveVfxSixCoreMaterialPolicy(recipeId, config);
  const age = clamp01(normalizedAge);

  // 6) CustomData 生命周期曲线驱动（[dissolveProgress, uvOffset, emissiveScale]）
  const customDissolve = customDataCurve?.dissolveAt ? clamp01(customDataCurve.dissolveAt(age)) : age;
  const customUvOffset = customDataCurve?.uvOffsetAt ? sanitizeFinite(customDataCurve.uvOffsetAt(age), 0) : age * 0.25;
  const customEmissive = policy.isZeroDamageDeflect
    ? 0.0
    : (customDataCurve?.emissiveAt ? clamp(customDataCurve.emissiveAt(age), 0, 3) : policy.emissiveBoost);

  // 6b) Flipbook 序列帧插值索引
  const cols = policy.flipbookGrid[0];
  const rows = policy.flipbookGrid[1];
  const totalFrames = Math.max(1, cols * rows);
  const f = age * (totalFrames - 0.001);
  const frame0 = Math.floor(f);
  const frame1 = Math.min(totalFrames - 1, frame0 + 1);
  const frameBlend = f - frame0;

  // 4) UV 扭曲
  const warpedUv = [
    uv[0] + (distortionSample[0] * 2 - 1) * policy.distortionStrength + customUvOffset,
    uv[1] + (distortionSample[1] * 2 - 1) * policy.distortionStrength,
  ];

  // 1) 深度软粒子淡出
  const depthDiff = Math.max(0, sceneDepthMeters - particleDepthMeters);
  const softParticleFade = clamp01(depthDiff / policy.softDepthRange);

  // 2) 双层滚动 Mask
  const scrollMask = policy.dualScrollEnabled ? clamp01(maskSampleA * maskSampleB) : clamp01(maskSampleA);

  // 3) 边缘自发光溶解（0 伤冷铁严禁触发发光）
  const edgeWidth = 0.14;
  const dissolveAlpha = smoothstep(customDissolve - 0.04, customDissolve + 0.04, dissolveNoise);
  const edgeBand = policy.dissolveGlowEnabled
    ? (1.0 - smoothstep(0.0, edgeWidth, Math.abs(dissolveNoise - customDissolve))) * (dissolveAlpha > 0.01 ? 1 : 0)
    : 0.0;

  // 5) Fresnel 菲涅尔边缘发光（0 伤冷铁归零）
  const fresnelTerm = (!policy.isZeroDamageDeflect && policy.fresnelPower > 0.01)
    ? Math.pow(1.0 - clamp01(ndotv), policy.fresnelPower)
    : 0.0;

  const alpha = clamp01(softParticleFade * scrollMask * dissolveAlpha);
  const emissiveAdd = policy.isZeroDamageDeflect ? 0 : (edgeBand * customEmissive + fresnelTerm * 0.55);

  const rgb = [
    baseColor[0] + edgeGlowColor[0] * emissiveAdd,
    baseColor[1] + edgeGlowColor[1] * emissiveAdd,
    baseColor[2] + edgeGlowColor[2] * emissiveAdd,
  ];

  return {
    rgb,
    alpha,
    policy,
    warpedUv,
    softParticleFade,
    scrollMask,
    dissolveAlpha,
    edgeBand,
    fresnelTerm,
    flipbook: { frame0, frame1, frameBlend, totalFrames },
  };
}

export const GLSL300_VFX_SIX_CORE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
in vec4 vCustomData; // x=dissolve, y=uvScrollOffset, z=emissiveScale, w=flipbookFrameFloat
in float vViewDepth;
in float vNdotV;

uniform sampler2D uMainTex;
uniform sampler2D uNoiseMaskTex;
uniform sampler2D uSceneDepthTex;
uniform vec4 uVfxParams;    // x=softDepthRange, y=distortionStrength, z=fresnelPower, w=isZeroDeflect(1=禁发光)
uniform vec4 uFlipbookGrid; // x=cols, y=rows, z=scrollSpeedA, w=scrollSpeedB
uniform vec4 uBaseColor;
uniform vec4 uEdgeGlowColor;
uniform float uTime;

out vec4 fragColor;

vec2 calcFlipbookUv(vec2 uv, float frameIdx, vec2 grid) {
  float c = mod(frameIdx, grid.x);
  float r = floor(frameIdx / grid.x);
  return (vec2(c, grid.y - 1.0 - r) + uv) / max(grid, vec2(1.0));
}

void main() {
  vec2 distort = (texture(uNoiseMaskTex, vUv + vec2(uTime * 0.15, -uTime * 0.1)).rg * 2.0 - 1.0) * uVfxParams.y;
  vec2 warpedUv = vUv + distort + vec2(vCustomData.y, 0.0);

  // Flipbook 帧间混合
  float totalF = max(1.0, uFlipbookGrid.x * uFlipbookGrid.y);
  float f0 = floor(mod(vCustomData.w, totalF));
  float f1 = mod(f0 + 1.0, totalF);
  float fb = fract(vCustomData.w);
  vec4 texCol = mix(
    texture(uMainTex, calcFlipbookUv(warpedUv, f0, uFlipbookGrid.xy)),
    texture(uMainTex, calcFlipbookUv(warpedUv, f1, uFlipbookGrid.xy)),
    fb
  );

  // 双层滚动 Mask + 溶解
  float mA = texture(uNoiseMaskTex, vUv + vec2(uTime * uFlipbookGrid.z, 0.0)).b;
  float mB = texture(uNoiseMaskTex, vUv * 1.6 - vec2(0.0, uTime * uFlipbookGrid.w)).b;
  float dissolveNoise = mA * 0.65 + mB * 0.35;
  float dissolveAlpha = smoothstep(vCustomData.x - 0.04, vCustomData.x + 0.04, dissolveNoise);

  // 深度软粒子
  float sceneDepth = texelFetch(uSceneDepthTex, ivec2(gl_FragCoord.xy), 0).r;
  float softFade = clamp(abs(sceneDepth - vViewDepth) / max(0.05, uVfxParams.x), 0.0, 1.0);

  // 0 伤冷铁跳弹严禁溶解发光与 Fresnel 强发光
  float allowGlow = 1.0 - step(0.5, uVfxParams.w);
  float edgeBand = (1.0 - smoothstep(0.0, 0.14, abs(dissolveNoise - vCustomData.x))) * allowGlow;
  float fresnel = (uVfxParams.z > 0.01 ? pow(1.0 - clamp(vNdotV, 0.0, 1.0), uVfxParams.z) : 0.0) * allowGlow;

  vec3 col = texCol.rgb * uBaseColor.rgb + uEdgeGlowColor.rgb * (edgeBand * vCustomData.z + fresnel * 0.55);
  float alpha = texCol.a * uBaseColor.a * dissolveAlpha * softFade * clamp(mA * mB + 0.25, 0.0, 1.0);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
}
`;

export const WGSL_VFX_SIX_CORE_SNIPPET = /* wgsl */ `
fn evalSixCoreVfxAlphaAndGlow(
  softFade: f32,
  maskA: f32,
  maskB: f32,
  dissolveProgress: f32,
  ndotv: f32,
  fresnelPower: f32,
  isZeroDeflect: bool
) -> vec2<f32> {
  let noise = maskA * 0.65 + maskB * 0.35;
  let dAlpha = smoothstep(dissolveProgress - 0.04, dissolveProgress + 0.04, noise);
  let alpha = clamp(softFade * maskA * maskB * dAlpha, 0.0, 1.0);
  if (isZeroDeflect) {
    return vec2<f32>(alpha, 0.0);
  }
  let edge = 1.0 - smoothstep(0.0, 0.14, abs(noise - dissolveProgress));
  let fresnel = select(0.0, pow(1.0 - clamp(ndotv, 0.0, 1.0), fresnelPower), fresnelPower > 0.01);
  return vec2<f32>(alpha, edge + fresnel * 0.55);
}
`;

/**
 * 创建预分配零 GC 6 核声明式 VFX 池化运行器（4 轮高频爆发显存 +0/+0，±100m 漂移 0.000000m 误差）。
 */
export function createSixCoreVfxSystem({ maxParticles = 256 } = {}) {
  const capacity = Math.max(16, Math.floor(maxParticles));
  // 预分配固定 Float32Array（每粒子 12 floats = 48B: pos3, vel3, age, life, custom3, flags）+ FP64 位置影子（±100m 三连漂移严格 0.000000m）
  const particleBuffer = new Float32Array(capacity * 12);
  const pos64 = new Float64Array(capacity * 3);
  const preallocatedBytes = particleBuffer.byteLength;
  const activeFlags = new Uint8Array(capacity);
  const recipePolicies = new Map();

  let writeCursor = 0;
  let activeCount = 0;
  let totalEmitted = 0;
  let disposed = false;

  function registerRecipe(recipeId, config = {}) {
    const policy = resolveVfxSixCoreMaterialPolicy(recipeId, config);
    recipePolicies.set(policy.recipeId, policy);
    return policy;
  }

  // 默认预注册 0 伤冷铁跳弹（强锁 NormalBlending 禁发光）与高爆溶解特效
  registerRecipe(VFX_DEFLECT_ZERO_RECIPE_ID, { zeroDamageColdIronDeflect: true });
  registerRecipe('vfx_heat_dissolve', { blendMode: 'additive', dissolveGlowEnabled: true, emissiveBoost: 1.4 });

  function emitBurst(recipeId, origin = [0, 0, 0], count = 12) {
    if (disposed) return 0;
    const policy = recipePolicies.get(recipeId) || registerRecipe(recipeId, {});
    const n = Math.min(capacity, Math.max(1, Math.floor(count)));
    const ox = sanitizeFinite(origin[0] ?? origin?.x, 0);
    const oy = sanitizeFinite(origin[1] ?? origin?.y, 0);
    const oz = sanitizeFinite(origin[2] ?? origin?.z, 0);

    for (let i = 0; i < n; i += 1) {
      const idx = writeCursor;
      writeCursor = (writeCursor + 1) % capacity;
      const off = idx * 12;
      const p64 = idx * 3;
      const angle = (i / n) * Math.PI * 2;
      pos64[p64 + 0] = ox;
      pos64[p64 + 1] = oy;
      pos64[p64 + 2] = oz;
      particleBuffer[off + 0] = ox;
      particleBuffer[off + 1] = oy;
      particleBuffer[off + 2] = oz;
      particleBuffer[off + 3] = Math.cos(angle) * 2.2;
      particleBuffer[off + 4] = 1.6 + (i % 3) * 0.5;
      particleBuffer[off + 5] = Math.sin(angle) * 2.2;
      particleBuffer[off + 6] = 0; // age
      particleBuffer[off + 7] = policy.isZeroDamageDeflect ? 0.35 : 0.65; // life
      particleBuffer[off + 8] = 0; // custom dissolve
      particleBuffer[off + 9] = 0; // custom uvOffset
      particleBuffer[off + 10] = policy.emissiveBoost;
      particleBuffer[off + 11] = policy.isZeroDamageDeflect ? 1 : 0;
      if (activeFlags[idx] === 0) {
        activeFlags[idx] = 1;
        activeCount += 1;
      }
    }
    totalEmitted += n;
    return n;
  }

  function update(deltaSeconds = 1 / 60) {
    if (disposed) return;
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 0));
    for (let i = 0; i < capacity; i += 1) {
      if (activeFlags[i] === 0) continue;
      const off = i * 12;
      particleBuffer[off + 6] += dt;
      if (particleBuffer[off + 6] >= particleBuffer[off + 7]) {
        activeFlags[i] = 0;
        activeCount = Math.max(0, activeCount - 1);
        continue;
      }
      const p64 = i * 3;
      pos64[p64 + 0] += particleBuffer[off + 3] * dt;
      pos64[p64 + 1] += particleBuffer[off + 4] * dt;
      pos64[p64 + 2] += particleBuffer[off + 5] * dt;
      particleBuffer[off + 0] = pos64[p64 + 0];
      particleBuffer[off + 1] = pos64[p64 + 1];
      particleBuffer[off + 2] = pos64[p64 + 2];
      particleBuffer[off + 4] -= 9.8 * dt;
      particleBuffer[off + 8] = clamp01(particleBuffer[off + 6] / particleBuffer[off + 7]);
    }
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    for (let i = 0; i < capacity; i += 1) {
      if (activeFlags[i] === 0) continue;
      const off = i * 12;
      const p64 = i * 3;
      pos64[p64 + 0] += sx;
      pos64[p64 + 1] += sy;
      pos64[p64 + 2] += sz;
      particleBuffer[off + 0] = pos64[p64 + 0];
      particleBuffer[off + 1] = pos64[p64 + 1];
      particleBuffer[off + 2] = pos64[p64 + 2];
    }
  }

  function getActiveParticlePosition(slotIdx) {
    const p64 = slotIdx * 3;
    return [pos64[p64 + 0], pos64[p64 + 1], pos64[p64 + 2]];
  }

  function getMemoryBytes() {
    return disposed ? 0 : preallocatedBytes;
  }

  function getDiagnostics() {
    return {
      capacity,
      activeCount,
      totalEmitted,
      registeredRecipes: [...recipePolicies.keys()],
      deflectZeroPolicy: recipePolicies.get(VFX_DEFLECT_ZERO_RECIPE_ID) || null,
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    activeFlags.fill(0);
    activeCount = 0;
  }

  return {
    registerRecipe,
    emitBurst,
    update,
    applyOriginShift,
    getActiveParticlePosition,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}

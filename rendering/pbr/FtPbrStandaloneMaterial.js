// FtPbrStandaloneMaterial.js — 零 Three.js 宏 6 变体确定性独立 FT_PBR 材质（FTEngine v0.7.3.0 · <=240L）。
// 工程铁律：
//   1. 大块结构严格锁死 3×2 = 6 个确定性变体（<=10 硬预算）：static/instanced/gpu_anim_tex × opaque(0 discard 保 Early-Z)/alpha_cutout_dither；
//   2. 小功能 100% Uniform 驱动（固定 4 槽局部点光 + Uniform 雾 + SH16/SH9 + 雨雪 + 1×1 安全兜底贴图），运行期 Δprograms === 0！

import { clamp01, clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  buildFtPbrVariantSources,
  FT_PBR_VERTEX_DRIVERS,
} from './FtPbrVariantMatrix.js';
import { createSharedFtAmbientShUniforms, normalizeFtShMode } from './FtPbrMaterialAdapter.js';
import { normalizeFtPbrMode } from './FtPbrPbr1Snippets.js';

export const FT_PBR_FIXED_LOCAL_LIGHT_SLOTS = 4;
const FALLBACK_TEX_CACHE = new WeakMap();

function make1x1DataTexture(THREE, r, g, b, a) {
  if (!THREE || typeof THREE.DataTexture !== 'function') return { isFallback1x1: true, rgba: [r, g, b, a], dispose() {} };
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  tex.needsUpdate = true;
  if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function makeIdentityBoneTexture(THREE) {
  if (!THREE || typeof THREE.DataTexture !== 'function') return { isFallbackIdentityBone: true, width: 2, height: 1, dispose() {} };
  const data = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]);
  const tex = THREE.FloatType !== undefined
    ? new THREE.DataTexture(data, 2, 1, THREE.RGBAFormat, THREE.FloatType)
    : new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255]), 2, 1);
  if (THREE.NearestFilter !== undefined) {
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
  }
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 获取与当前 THREE 命名空间绑定的 1×1 中性占位贴图与 2×1 单位骨骼贴图（消除 USE_MAP/USE_NORMALMAP 宏变体）。 */
export function getSharedFallbackPbrTextures(THREE) {
  const key = THREE || FALLBACK_TEX_CACHE;
  const cached = FALLBACK_TEX_CACHE.get(key);
  if (cached) return cached;
  const pack = {
    whiteAlbedo: make1x1DataTexture(THREE, 255, 255, 255, 255),
    defaultOrm: make1x1DataTexture(THREE, 255, 255, 255, 255),
    flatNormal: make1x1DataTexture(THREE, 128, 128, 128, 128),
    identityBoneTex: makeIdentityBoneTexture(THREE),
  };
  FALLBACK_TEX_CACHE.set(key, pack);
  return pack;
}

export function disposeSharedFallbackPbrTextures(THREE) {
  const key = THREE || FALLBACK_TEX_CACHE;
  const cached = FALLBACK_TEX_CACHE.get(key);
  if (!cached) return false;
  cached.whiteAlbedo?.dispose?.();
  cached.defaultOrm?.dispose?.();
  cached.flatNormal?.dispose?.();
  cached.identityBoneTex?.dispose?.();
  FALLBACK_TEX_CACHE.delete(key);
  return true;
}

const makeVec2 = (THREE, x = 0, y = 0) => (THREE?.Vector2 ? new THREE.Vector2(x, y) : { x, y, set(nx, ny) { this.x = nx; this.y = ny; return this; } });
const makeVec3 = (THREE, x = 0, y = 0, z = 0) => (THREE?.Vector3 ? new THREE.Vector3(x, y, z) : { x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } });
const makeVec4 = (THREE, x = 0, y = 0, z = 0, w = 0) => (THREE?.Vector4 ? new THREE.Vector4(x, y, z, w) : { x, y, z, w, set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; } });

function parseColorRgb(colorVal, fallback = [0.8, 0.8, 0.8]) {
  if (Array.isArray(colorVal) && colorVal.length >= 3) return [Number(colorVal[0]) || 0, Number(colorVal[1]) || 0, Number(colorVal[2]) || 0];
  if (typeof colorVal === 'number' && Number.isFinite(colorVal)) return [((colorVal >> 16) & 255) / 255, ((colorVal >> 8) & 255) / 255, (colorVal & 255) / 255];
  if (colorVal && typeof colorVal === 'object' && 'r' in colorVal) return [colorVal.r, colorVal.g, colorVal.b];
  return [...fallback];
}

/** 创建零 Three.js 宏独立 FT_PBR ShaderMaterial（支持 3 顶点驱动 × 2 深度契约共 6 确定性变体，全小开关纯 Uniform）。 */
export function createStandaloneFtPbrMaterial(options = {}) {
  const { THREE = null } = options;
  const variant = buildFtPbrVariantSources({
    vertexDriver: options.vertexDriver ?? FT_PBR_VERTEX_DRIVERS.STATIC,
    alphaMode: options.alphaMode ?? (options.alphaCutout > 0 || options.ditherOpacity < 0.999 ? 'alpha_cutout_dither' : 'opaque'),
  });
  const fallbacks = getSharedFallbackPbrTextures(THREE);
  const shU = options.sharedAmbientShUniforms || createSharedFtAmbientShUniforms({
    THREE, enableAmbientSh: options.enableAmbientSh ?? true, shMode: options.shMode ?? '16',
    shIntensity: options.shIntensity ?? 1.0, iblIntensity: options.iblIntensity ?? 1.0,
  });

  const baseRgb = parseColorRgb(options.color ?? 0xc8c0b4, [0.78, 0.75, 0.7]);
  const sunCol = parseColorRgb(options.sunColor ?? 0xfff6e5, [1.0, 0.96, 0.9]);
  const sssCol = parseColorRgb(options.sssTint ?? [0.72, 0.35, 0.26], [0.72, 0.35, 0.26]);
  const sheenCol = parseColorRgb(options.sheenColor ?? [0.96, 0.92, 0.88], [0.96, 0.92, 0.88]);
  const fogCol = parseColorRgb(options.fogColor ?? 0x9fc2df, [0.62, 0.76, 0.87]);
  const sunDir = Array.isArray(options.sunDirection) ? options.sunDirection : [0.45, 0.82, 0.35];
  const sunInt = options.sunIntensity ?? 2.2;
  const localPosRadius = Array.from({ length: FT_PBR_FIXED_LOCAL_LIGHT_SLOTS }, () => makeVec4(THREE, 0, 0, 0, 0));
  const localColorInt = Array.from({ length: FT_PBR_FIXED_LOCAL_LIGHT_SLOTS }, () => makeVec4(THREE, 1, 0.8, 0.5, 0));

  const uniforms = {
    uAlbedoMap: { value: options.map || fallbacks.whiteAlbedo },
    uOrmMap: { value: options.ormMap || fallbacks.defaultOrm },
    uNormalMap: { value: options.normalMap || fallbacks.flatNormal },
    uBaseColor: { value: makeVec3(THREE, baseRgb[0], baseRgb[1], baseRgb[2]) },
    uVertexColorTint: { value: makeVec3(THREE, 1, 1, 1) },
    uUseVertexColors: { value: options.vertexColors ? 1.0 : 0.0 },
    uSunDir: { value: makeVec3(THREE, sunDir[0], sunDir[1], sunDir[2]) },
    uSunColor: { value: makeVec3(THREE, sunCol[0] * sunInt, sunCol[1] * sunInt, sunCol[2] * sunInt) },
    uShAmbient: { value: makeVec3(THREE, 0.16, 0.18, 0.21) },
    uFtShCoeffs: shU.uFtShCoeffs,
    uFtShEnabled: shU.uFtShEnabled,
    uFtShMode: shU.uFtShMode,
    uFtShIntensity: shU.uFtShIntensity,
    uFtIblIntensity: shU.uFtIblIntensity,
    uCameraPos: { value: makeVec3(THREE, 0, 5, 10) },
    uBrdfTier: { value: options.brdfTier === 'ggx' ? 1.0 : 0.0 },
    uRoughnessFactor: { value: clampScalar(sanitizeFinite(options.roughness, 0.55), 0.045, 1.0) },
    uMetalnessFactor: { value: clamp01(sanitizeFinite(options.metalness, 0.1)) },
    uRainWetness: { value: clamp01(sanitizeFinite(options.rainWetness, 0.0)) },
    uSnowAmount: { value: clamp01(sanitizeFinite(options.snowAmount, 0.0)) },
    uDetailNormalStrength: { value: clampScalar(sanitizeFinite(options.detailNormalStrength, 0.0), 0, 1.5) },
    uDetailScale: { value: clampScalar(sanitizeFinite(options.detailScale, 6.0), 1, 64) },
    uSssStrength: { value: clamp01(sanitizeFinite(options.sssStrength, 0.0)) },
    uSssTint: { value: makeVec3(THREE, sssCol[0], sssCol[1], sssCol[2]) },
    uSssWrap: { value: clampScalar(sanitizeFinite(options.sssWrap, 0.32), 0, 0.6) },
    uSssBackStrength: { value: clampScalar(sanitizeFinite(options.sssBackStrength, 0.55), 0, 2.0) },
    uPbrMode: { value: normalizeFtPbrMode(options.pbrMode ?? 'standard') },
    uAnisoParams: { value: makeVec4(THREE, clampScalar(sanitizeFinite(options.anisoRough, 0.0), -0.45, 0.45), clampScalar(sanitizeFinite(options.anisoShift, 0.0), -1.0, 1.0), clampScalar(sanitizeFinite(options.sheenStrength, 1.0), 0, 3.0), clampScalar(sanitizeFinite(options.parallaxHeight, 0.0), 0, 0.2)) },
    uSheenColor: { value: makeVec3(THREE, sheenCol[0], sheenCol[1], sheenCol[2]) },
    uThinFilmParams: { value: makeVec4(THREE, clampScalar(sanitizeFinite(options.thinFilmScale, 1.4), 0.1, 8.0), sanitizeFinite(options.thinFilmOffset, 0.0), clamp01(sanitizeFinite(options.thinFilmSaturate, 0.85)), clamp01(sanitizeFinite(options.thinFilmBrightness, 0.95))) },
    uThinFilmStrength: { value: clamp01(sanitizeFinite(options.thinFilmStrength, 0.0)) },
    uInteriorFloor: { value: clampScalar(sanitizeFinite(options.interiorFloor, 0.0), 0, 0.5) },
    uDitherOpacity: { value: clamp01(sanitizeFinite(options.ditherOpacity, 1.0)) },
    uDitherMinOpacity: { value: clamp01(sanitizeFinite(options.ditherMinOpacity, 0.08)) },
    uHitFlash: { value: 0.0 },
    uBloomMask: { value: options.noBloom ? 0.0 : 1.0 },
    uDoubleSided: { value: options.doubleSided ? 1.0 : 0.0 },
    uFtLocalLightsPosRadius: { value: localPosRadius },
    uFtLocalLightsColorInt: { value: localColorInt },
    uFtFogColorDensity: { value: makeVec4(THREE, fogCol[0], fogCol[1], fogCol[2], clampScalar(sanitizeFinite(options.fogDensity, 0.0), 0, 0.2)) },
  };

  if (variant.hasDiscard) {
    uniforms.uAlphaCutout = { value: clamp01(sanitizeFinite(options.alphaCutout, 0.0)) };
  }

  let blendSlotVecs = null;
  if (variant.vertexDriver === FT_PBR_VERTEX_DRIVERS.GPU_ANIM_TEX) {
    const bTex = options.boneTexture || fallbacks.identityBoneTex;
    const bW = options.boneTexSize?.[0] || bTex?.image?.width || bTex?.width || 2;
    const bH = options.boneTexSize?.[1] || bTex?.image?.height || bTex?.height || 1;
    blendSlotVecs = Array.from({ length: 10 }, (_, idx) => makeVec4(THREE, 0, 0, 0, idx === 0 ? 1.0 : 0.0));
    uniforms.uBoneTexture = { value: bTex };
    uniforms.uBoneTexSize = { value: makeVec2(THREE, bW, bH) };
    uniforms.uActiveBlendSlots = { value: clampScalar(Math.trunc(options.activeBlendSlots ?? 1), 1, 10) };
    uniforms.uBlendSlots = { value: blendSlotVecs };
  }

  const sideVal = options.doubleSided ? (THREE?.DoubleSide ?? 2) : (THREE?.FrontSide ?? 0);
  const material = (THREE && typeof THREE.ShaderMaterial === 'function')
    ? new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: variant.vertexShader,
      fragmentShader: variant.fragmentShader,
      uniforms,
      side: sideVal,
      transparent: false,
      depthWrite: true,
    })
    : {
      type: 'ShaderMaterial', isShaderMaterial: true, uniforms,
      vertexShader: variant.vertexShader, fragmentShader: variant.fragmentShader,
      side: sideVal, transparent: false, depthWrite: true, dispose() {},
    };
  material.customProgramCacheKey = () => variant.variantKey;
  material.userData = {
    ...(material.userData || {}),
    ftPbrManaged: true,
    ftPbrStandaloneZeroMacro: true,
    ftProgramCacheKey: variant.variantKey,
    ftPbrVariantKey: variant.variantKey,
    ftPbrVertexDriver: variant.vertexDriver,
    ftPbrAlphaMode: variant.alphaMode,
    ftPbrHasDiscard: variant.hasDiscard,
    ftPbrEarlyZSafe: variant.earlyZSafe,
    ftThreeMacroCount: 0,
    ftFixedLocalLightSlots: FT_PBR_FIXED_LOCAL_LIGHT_SLOTS,
    ftPbrUniforms: uniforms,
  };

  function setLocalLightSlot(slotIndex, { position = [0, 0, 0], color = 0xffaa55, intensity = 0, radius = 10 } = {}) {
    const idx = Math.trunc(Number(slotIndex));
    if (idx < 0 || idx >= FT_PBR_FIXED_LOCAL_LIGHT_SLOTS) return false;
    const rgb = parseColorRgb(color, [1, 0.7, 0.4]);
    localPosRadius[idx].set(sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0), sanitizeFinite(position[2], 0), Math.max(0, sanitizeFinite(radius, 10)));
    localColorInt[idx].set(rgb[0], rgb[1], rgb[2], Math.max(0, sanitizeFinite(intensity, 0)));
    return true;
  }

  function setFog({ color = null, density = 0 } = {}) {
    const cur = uniforms.uFtFogColorDensity.value;
    const rgb = color !== null ? parseColorRgb(color, [cur.x, cur.y, cur.z]) : [cur.x, cur.y, cur.z];
    cur.set(rgb[0], rgb[1], rgb[2], clampScalar(sanitizeFinite(density, 0), 0, 0.2));
  }

  function setShMode(mode) {
    const info = normalizeFtShMode(mode);
    uniforms.uFtShMode.value = info.uniformValue;
    return info.label;
  }

  function setAnimBlendSlot(slotIndex, frameA = 0, frameB = 0, frac = 0, weight = 0) {
    const idx = Math.trunc(Number(slotIndex));
    if (!blendSlotVecs || idx < 0 || idx >= blendSlotVecs.length) return false;
    blendSlotVecs[idx].set(sanitizeFinite(frameA, 0), sanitizeFinite(frameB, 0), clamp01(sanitizeFinite(frac, 0)), clamp01(sanitizeFinite(weight, 0)));
    return true;
  }

  function setPbrMode(mode) {
    const m = normalizeFtPbrMode(mode);
    uniforms.uPbrMode.value = m;
    return m;
  }

  function syncCameraPosition(camera) {
    if (camera?.position) uniforms.uCameraPos.value.set(camera.position.x, camera.position.y, camera.position.z);
  }

  return {
    material, uniforms, variant, setLocalLightSlot, setFog, setShMode, setPbrMode, setAnimBlendSlot, syncCameraPosition,
    dispose: () => material.dispose?.(),
  };
}

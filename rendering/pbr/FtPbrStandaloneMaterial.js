// FtPbrStandaloneMaterial.js — 零 Three.js 宏定义独立 FT_PBR 材质（FTEngine v0.7.2.0 · <=240L）。
// 设计哲学（人类主理人拍板）：
//   1. 彻底摆脱 MeshStandardMaterial 的 NUM_POINT_LIGHTS / USE_FOG / USE_MAP / DOUBLE_SIDED 宏爆炸；
//   2. 100% Uniform 驱动：固定 4 槽局部点光源（intensity=0 跳过）+ Uniform 雾效 + 1×1 默认安全贴图占位 + SH16/SH9 球谐；
//   3. 运行期任意开关局部灯光（0→4 盏）、切雾效、切双面、切 BRDF 档、切雨雪/4S/SH16↔SH9 均严格 0 着色器重编（Δprograms === 0）！

import { clamp01, clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  THREE_GLSL3_FT_PBR_RUNTIME_VERT,
  THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
} from './FtPbrRuntimeShaders.js';
import { createSharedFtAmbientShUniforms, normalizeFtShMode } from './FtPbrMaterialAdapter.js';

export const FT_PBR_FIXED_LOCAL_LIGHT_SLOTS = 4;

const FALLBACK_TEX_CACHE = new WeakMap();

function make1x1DataTexture(THREE, r, g, b, a) {
  if (!THREE || typeof THREE.DataTexture !== 'function') {
    return { isFallback1x1: true, rgba: [r, g, b, a], dispose() {} };
  }
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  tex.needsUpdate = true;
  if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** 获取与当前 THREE 命名空间绑定的 1×1 中性占位贴图集（彻底消除 USE_MAP / USE_NORMALMAP 宏变体）。 */
export function getSharedFallbackPbrTextures(THREE) {
  const key = THREE || FALLBACK_TEX_CACHE;
  const cached = FALLBACK_TEX_CACHE.get(key);
  if (cached) return cached;
  const pack = {
    whiteAlbedo: make1x1DataTexture(THREE, 255, 255, 255, 255),
    defaultOrm: make1x1DataTexture(THREE, 255, 255, 255, 255), // AO=1, R=1(乘因子), M=1(乘因子)
    flatNormal: make1x1DataTexture(THREE, 128, 128, 128, 128),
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
  FALLBACK_TEX_CACHE.delete(key);
  return true;
}

function makeVec3(THREE, x = 0, y = 0, z = 0) {
  return THREE?.Vector3 ? new THREE.Vector3(x, y, z) : { x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } };
}

function makeVec4(THREE, x = 0, y = 0, z = 0, w = 0) {
  return THREE?.Vector4 ? new THREE.Vector4(x, y, z, w) : { x, y, z, w, set(nx, ny, nz, nw) { this.x = nx; this.y = ny; this.z = nz; this.w = nw; return this; } };
}

function parseColorRgb(colorVal, fallback = [0.8, 0.8, 0.8]) {
  if (Array.isArray(colorVal) && colorVal.length >= 3) return [Number(colorVal[0]) || 0, Number(colorVal[1]) || 0, Number(colorVal[2]) || 0];
  if (typeof colorVal === 'number' && Number.isFinite(colorVal)) {
    return [((colorVal >> 16) & 255) / 255, ((colorVal >> 8) & 255) / 255, (colorVal & 255) / 255];
  }
  if (colorVal && typeof colorVal === 'object' && 'r' in colorVal) return [colorVal.r, colorVal.g, colorVal.b];
  return [...fallback];
}

/**
 * 创建零 Three.js 宏定义独立 FT_PBR ShaderMaterial（GLSL 300 es，固定 1 个 PSO 覆盖全部光雾/材质开关）。
 */
export function createStandaloneFtPbrMaterial(options = {}) {
  const { THREE = null } = options;
  const fallbacks = getSharedFallbackPbrTextures(THREE);
  const shU = options.sharedAmbientShUniforms || createSharedFtAmbientShUniforms({ THREE, enableAmbientSh: options.enableAmbientSh ?? true, shMode: options.shMode ?? '16', shIntensity: options.shIntensity ?? 1.0, iblIntensity: options.iblIntensity ?? 1.0 });

  const baseRgb = parseColorRgb(options.color ?? 0xc8c0b4, [0.78, 0.75, 0.7]);
  const sunCol = parseColorRgb(options.sunColor ?? 0xfff6e5, [1.0, 0.96, 0.9]);
  const sssCol = parseColorRgb(options.sssTint ?? [0.72, 0.35, 0.26], [0.72, 0.35, 0.26]);
  const fogCol = parseColorRgb(options.fogColor ?? 0x9fc2df, [0.62, 0.76, 0.87]);
  const sunDir = Array.isArray(options.sunDirection) ? options.sunDirection : [0.45, 0.82, 0.35];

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
    uSunColor: { value: makeVec3(THREE, sunCol[0] * (options.sunIntensity ?? 2.2), sunCol[1] * (options.sunIntensity ?? 2.2), sunCol[2] * (options.sunIntensity ?? 2.2)) },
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

  const doubleSideVal = THREE?.DoubleSide ?? 2;
  const frontSideVal = THREE?.FrontSide ?? 0;

  let material;
  if (THREE && typeof THREE.ShaderMaterial === 'function') {
    material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: THREE_GLSL3_FT_PBR_RUNTIME_VERT,
      fragmentShader: THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
      uniforms,
      side: options.doubleSided ? doubleSideVal : frontSideVal,
      transparent: false,
      depthWrite: true,
    });
    material.customProgramCacheKey = () => 'ft_pbr_standalone_zero_macro_v1';
  } else {
    material = {
      type: 'ShaderMaterial',
      isShaderMaterial: true,
      uniforms,
      side: options.doubleSided ? doubleSideVal : frontSideVal,
      transparent: false,
      depthWrite: true,
      customProgramCacheKey: () => 'ft_pbr_standalone_zero_macro_v1',
      dispose() {},
    };
  }

  material.userData = {
    ...(material.userData || {}),
    ftPbrManaged: true,
    ftPbrStandaloneZeroMacro: true,
    ftProgramCacheKey: 'ft_pbr_standalone_zero_macro_v1',
    ftThreeMacroCount: 0,
    ftFixedLocalLightSlots: FT_PBR_FIXED_LOCAL_LIGHT_SLOTS,
    ftPbrUniforms: uniforms,
  };

  /** 无重编更新第 0~3 槽局部点光源（intensity=0 即关闭，0 Shader 重编译）。 */
  function setLocalLightSlot(slotIndex, { position = [0, 0, 0], color = 0xffaa55, intensity = 0, radius = 10 } = {}) {
    const idx = Math.trunc(Number(slotIndex));
    if (idx < 0 || idx >= FT_PBR_FIXED_LOCAL_LIGHT_SLOTS) return false;
    const rgb = parseColorRgb(color, [1, 0.7, 0.4]);
    localPosRadius[idx].set(sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 0), sanitizeFinite(position[2], 0), Math.max(0, sanitizeFinite(radius, 10)));
    localColorInt[idx].set(rgb[0], rgb[1], rgb[2], Math.max(0, sanitizeFinite(intensity, 0)));
    return true;
  }

  /** 无重编开关与微调距离雾效（density=0 即关闭，0 Shader 重编译）。 */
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

  function syncCameraPosition(camera) {
    if (camera?.position) {
      uniforms.uCameraPos.value.set(camera.position.x, camera.position.y, camera.position.z);
    }
  }

  return {
    material,
    uniforms,
    setLocalLightSlot,
    setFog,
    setShMode,
    syncCameraPosition,
    dispose: () => material.dispose?.(),
  };
}

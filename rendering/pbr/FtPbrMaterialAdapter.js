// FtPbrMaterialAdapter.js — FT_PBR 零妥协默认主力材质升级器（FTEngine v0.6.4.0 · 决策 #89 PM-SH16-01~04 · <= 440L）。
// 严格落实 DESIGN-ENG-ARCH-3.0 + 决策 #84 B2 + 决策 #89 PM-SH16-01~04 物理明暗与正交 GI 红线：
//   1. 双面保活：继承 DoubleSide，严守 Three.js DOUBLE_SIDED 不双重翻转法线；
//   2. 漫射 Ambient Probe（SH16 默认 / SH9 热切 / Off 诚实归零）与镜面 Reflection Probe（PMREM IBL）严格正交（0 额外 SH 纹理槽、全场景共享零 GC Uniform）；
//   3. 线性空间光照注入，建筑常规默认 uFtInteriorFloor=0.0，保 90° 墙角锐利明暗对比；
//   4. 纹理槽硬账本 <= 16：超限显式抛错/鸣警，绝不静默丢贴图。

import { clamp01, clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import { GLSL300_COMMON_IGN_SNIPPET } from '../common/ShaderLibTools.js';
import { SH_MODES } from '../sky/SphericalHarmonicsCore.js';
import { writeShCoeffsToVec3Array16 } from '../sky/ShThreeBridgeAndPresets.js';
import {
  FT_PBR_UNIFIED_VERT_DECL,
  FT_PBR_UNIFIED_VERT_END,
  FT_PBR_UNIFIED_FRAG_DECL,
  FT_PBR_UNIFIED_FRAG_NORMAL_PATCH,
  FT_PBR_UNIFIED_FRAG_ROUGHNESS_PATCH,
  FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH,
  FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH,
  FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH,
} from './FtPbrRuntimeShaders.js';

export const FT_PBR_MAX_PASS_TEXTURE_UNITS = 16;
export const FT_PBR_DIAGNOSTIC_MODES = Object.freeze({
  FT_PBR: 'ft_pbr',
  STANDARD_AB_DIAGNOSTIC: 'standard',
});

const MATERIAL_TEXTURE_SLOT_KEYS = Object.freeze([
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap',
  'emissiveMap', 'bumpMap', 'displacementMap', 'alphaMap', 'lightMap', 'envMap',
]);

/** 解析 SH 模式（支持 '16' / 16 / 'SH16_Radiance' / '9' / 9 / 'SH9_Irradiance' / 'off' / -1）。 */
export function normalizeFtShMode(rawMode) {
  if (rawMode === -1 || rawMode === false) return { label: 'off', uniformValue: -1.0 };
  const s = String(rawMode ?? '16').trim().toLowerCase();
  if (s === 'off' || s === 'none' || s === '-1' || s === 'false') return { label: 'off', uniformValue: -1.0 };
  if (s === '9' || s === 'sh9' || s === '0' || s === 'sh9_irradiance') return { label: SH_MODES.SH9_IRRADIANCE, uniformValue: 0.0 };
  return { label: SH_MODES.SH16_RADIANCE, uniformValue: 1.0 };
}

/** 创建全场景 FT_PBR 共享的零 GC Ambient SH16/SH9 + IBL Uniform 槽位（0 额外纹理槽，零 THREE 传参时亦 100% 兼容 Three.js PureArrayUniform.toArray）。 */
export function createSharedFtAmbientShUniforms(options = {}) {
  const Vec3 = options.THREE?.Vector3 || null;
  const makeSlot = () => (Vec3
    ? new Vec3(0, 0, 0)
    : {
        x: 0, y: 0, z: 0,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
        toArray(arr = [], offset = 0) { arr[offset] = this.x; arr[offset + 1] = this.y; arr[offset + 2] = this.z; return arr; },
      });
  const coeffs = Array.from({ length: 16 }, makeSlot);
  const modeInfo = normalizeFtShMode(options.shMode ?? SH_MODES.SH16_RADIANCE);
  return {
    uFtShEnabled: { value: options.enableAmbientSh ? 1.0 : 0.0 },
    uFtShMode: { value: modeInfo.uniformValue },
    uFtShIntensity: { value: clampScalar(sanitizeFinite(options.shIntensity, 1.0), 0, 2.5) },
    uFtIblIntensity: { value: clampScalar(sanitizeFinite(options.iblIntensity, 1.0), 0, 2.5) },
    uFtShCoeffs: { value: coeffs },
  };
}

/** 审计单材质与当前 Pass 叠加后的纹理采样槽位总数（同一张 ORM 图自动去重计数），硬红线 <= 16。 */
export function auditMaterialTextureSlots(material, {
  shadowMapSlots = 1, iblProbeSlots = 1, animTextureSlots = 0, extraPassSlots = 0,
  maxSlots = FT_PBR_MAX_PASS_TEXTURE_UNITS,
} = {}) {
  const uniqueTextures = new Set();
  const slotNames = [];
  if (material && typeof material === 'object') {
    for (let i = 0; i < MATERIAL_TEXTURE_SLOT_KEYS.length; i += 1) {
      const k = MATERIAL_TEXTURE_SLOT_KEYS[i];
      const tex = material[k];
      if (tex && !uniqueTextures.has(tex)) { uniqueTextures.add(tex); slotNames.push(k); }
    }
  }
  const materialSlots = uniqueTextures.size;
  const overheadSlots =
    Math.max(0, Math.trunc(sanitizeFinite(shadowMapSlots, 1))) +
    Math.max(0, Math.trunc(sanitizeFinite(iblProbeSlots, 1))) +
    Math.max(0, Math.trunc(sanitizeFinite(animTextureSlots, 0))) +
    Math.max(0, Math.trunc(sanitizeFinite(extraPassSlots, 0)));
  const totalSlots = materialSlots + overheadSlots;
  const limit = Math.max(1, Math.trunc(sanitizeFinite(maxSlots, FT_PBR_MAX_PASS_TEXTURE_UNITS)));
  return { materialSlots, overheadSlots, totalSlots, maxSlots: limit, withinBudget: totalSlots <= limit, slotNames };
}

function createFtPbrUniformSet(options = {}, sharedShUniforms = null) {
  const sssTint = Array.isArray(options.sssTint) ? options.sssTint : [0.7216, 0.3529, 0.2588];
  const shU = sharedShUniforms || createSharedFtAmbientShUniforms(options);
  return {
    uFtRainWetness: { value: clamp01(sanitizeFinite(options.rainWetness, 0)) },
    uFtSnowAmount: { value: clamp01(sanitizeFinite(options.snowAmount, 0)) },
    uFtDetailNormalStrength: { value: clampScalar(sanitizeFinite(options.detailNormalStrength, 0.0), 0, 1.5) },
    uFtDetailScale: { value: clampScalar(sanitizeFinite(options.detailScale, 6.0), 1, 64) },
    uFtSssStrength: { value: clamp01(sanitizeFinite(options.sssStrength, 0)) },
    uFtSssTint: { value: { x: sssTint[0], y: sssTint[1], z: sssTint[2] } },
    uFtSssWrap: { value: clampScalar(sanitizeFinite(options.sssWrap, 0.32), 0, 0.6) },
    uFtInteriorFloor: { value: clampScalar(sanitizeFinite(options.interiorFloor, 0.0), 0, 0.5) },
    uFtDitherOpacity: { value: clamp01(sanitizeFinite(options.ditherOpacity, 1.0)) },
    uFtDitherMinOpacity: { value: clamp01(sanitizeFinite(options.ditherMinOpacity, 0.08)) },
    uFtHitFlash: { value: 0.0 },
    uFtBloomMask: { value: options.noBloom ? 0.0 : 1.0 },
    uFtDebugHighlight: { value: 0.0 },
    uFtDoubleSidedFix: { value: options.isDoubleSided ? 1.0 : 0.0 },
    // 共享 Ambient Probe (SH16/SH9) & Reflection Probe IBL Uniform 引用（0 额外纹理槽）
    uFtShEnabled: shU.uFtShEnabled,
    uFtShMode: shU.uFtShMode,
    uFtShIntensity: shU.uFtShIntensity,
    uFtIblIntensity: shU.uFtIblIntensity,
    uFtShCoeffs: shU.uFtShCoeffs,
  };
}

function buildSafeFtPbrFragDecl(existingFrag) {
  let decl = FT_PBR_UNIFIED_FRAG_DECL;
  if (existingFrag.includes('uFtDitherOpacity')) decl = decl.replace(/^\s*uniform\s+float\s+uFtDitherOpacity\s*;\s*$/gm, '');
  if (existingFrag.includes('uFtDitherMinOpacity')) decl = decl.replace(/^\s*uniform\s+float\s+uFtDitherMinOpacity\s*;\s*$/gm, '');
  if (existingFrag.includes('ftIgnNoise')) decl = decl.replace(GLSL300_COMMON_IGN_SNIPPET, '');
  return decl;
}
const NON_PBR_UTILITY_MATERIAL_TYPES = new Set([
  'LineBasicMaterial', 'LineDashedMaterial', 'PointsMaterial', 'SpriteMaterial',
  'MeshBasicMaterial', 'MeshDepthMaterial', 'MeshDistanceMaterial',
  'ShaderMaterial', 'RawShaderMaterial', 'ShadowMaterial',
]);

/** 将单个基础材质无损升级为单入口 FT_PBR 材质（零多重 onBeforeCompile 冲突，严守纹理槽 <= 16）。 */
export function upgradeMaterialToFtPbr(sourceMaterial, options = {}) {
  if (!sourceMaterial || typeof sourceMaterial !== 'object') {
    throw new Error('[FtPbrMaterialAdapter] 需要有效的源材质对象');
  }
  const ud = sourceMaterial.userData || {};
  if (ud.ftSkipPbrConvert === true || options.skipConvert === true) {
    return { skipped: true, reason: 'explicit_ftSkipPbrConvert', material: sourceMaterial, slotAudit: null };
  }
  if (!options.forceConvertNonLit && NON_PBR_UTILITY_MATERIAL_TYPES.has(sourceMaterial.type)) {
    return { skipped: true, reason: 'non_pbr_utility_material', material: sourceMaterial, slotAudit: null };
  }

  const slotAudit = auditMaterialTextureSlots(sourceMaterial, {
    shadowMapSlots: options.shadowMapSlots ?? 1,
    iblProbeSlots: options.iblProbeSlots ?? 1,
    animTextureSlots: options.animTextureSlots ?? (ud.ftAnimTexture ? 1 : 0),
    extraPassSlots: options.extraPassSlots ?? 0,
    maxSlots: options.maxTextureSlots ?? FT_PBR_MAX_PASS_TEXTURE_UNITS,
  });
  if (!slotAudit.withinBudget) {
    const errMsg = `[FtPbrMaterialAdapter] 纹理槽超限阻断（${slotAudit.totalSlots}/${slotAudit.maxSlots}，槽位=${slotAudit.slotNames.join(',')}），严禁静默丢贴图！`;
    if (options.throwOnSlotOverflow !== false) throw new Error(errMsg);
    console.error(errMsg);
  }

  if (ud.ftPbrManaged === true && ud.ftPbrUniforms) {
    const u = ud.ftPbrUniforms;
    if (options.rainWetness !== undefined) u.uFtRainWetness.value = clamp01(sanitizeFinite(options.rainWetness, u.uFtRainWetness.value));
    if (options.snowAmount !== undefined) u.uFtSnowAmount.value = clamp01(sanitizeFinite(options.snowAmount, u.uFtSnowAmount.value));
    if (options.detailNormalStrength !== undefined) u.uFtDetailNormalStrength.value = clampScalar(sanitizeFinite(options.detailNormalStrength, u.uFtDetailNormalStrength.value), 0, 1.5);
    if (options.detailScale !== undefined) u.uFtDetailScale.value = clampScalar(sanitizeFinite(options.detailScale, u.uFtDetailScale.value), 1, 64);
    if (options.sssStrength !== undefined) u.uFtSssStrength.value = clamp01(sanitizeFinite(options.sssStrength, u.uFtSssStrength.value));
    if (options.interiorFloor !== undefined) u.uFtInteriorFloor.value = clampScalar(sanitizeFinite(options.interiorFloor, u.uFtInteriorFloor.value), 0, 0.5);
    if (options.ditherOpacity !== undefined) u.uFtDitherOpacity.value = clamp01(sanitizeFinite(options.ditherOpacity, u.uFtDitherOpacity.value));
    if (options.hitFlash !== undefined) u.uFtHitFlash.value = clamp01(sanitizeFinite(options.hitFlash, u.uFtHitFlash.value));
    return { skipped: false, material: sourceMaterial, originalMaterial: sourceMaterial, uniforms: u, slotAudit, isDoubleSided: Boolean(ud.ftDoubleSided), noBloom: Boolean(ud.ftNoBloom) };
  }

  const noBloom = Boolean(options.noBloom || ud.ftNoBloom === true);
  const doubleSideValue = options.THREE?.DoubleSide ?? 2;
  const isDoubleSided = sourceMaterial.side === doubleSideValue || ud.doubleSided === true;

  const pbrMat = typeof sourceMaterial.clone === 'function' ? sourceMaterial.clone() : { ...sourceMaterial };
  for (let i = 0; i < MATERIAL_TEXTURE_SLOT_KEYS.length; i += 1) {
    const k = MATERIAL_TEXTURE_SLOT_KEYS[i];
    if (sourceMaterial[k] !== undefined) pbrMat[k] = sourceMaterial[k];
  }
  pbrMat.side = isDoubleSided ? doubleSideValue : sourceMaterial.side;
  pbrMat.vertexColors = Boolean(sourceMaterial.vertexColors || options.vertexColors);
  if (!sourceMaterial.transparent) { pbrMat.depthWrite = true; pbrMat.transparent = false; }
  if (noBloom) {
    pbrMat.toneMapped = true;
    if (typeof pbrMat.emissiveIntensity === 'number') pbrMat.emissiveIntensity = Math.min(1.0, pbrMat.emissiveIntensity);
  }

  const prevCacheKey = typeof sourceMaterial.customProgramCacheKey === 'function' ? String(sourceMaterial.customProgramCacheKey() || '') : '';
  const hasAnimTextureHook = Boolean(
    ud.ftAnimTexture || ud.ftatLayout || ud.blendSlotBudget ||
    prevCacheKey.startsWith('ft_bone_anim_tex_') || prevCacheKey.startsWith('ft_multi_clip_') ||
    prevCacheKey.startsWith('ft_gpu_socket_') || (prevCacheKey && prevCacheKey.includes('anim'))
  );
  const prevAnimHook = (hasAnimTextureHook || Boolean(prevCacheKey)) && typeof sourceMaterial.onBeforeCompile === 'function'
    ? sourceMaterial.onBeforeCompile
    : null;

  const ftatLayout = String(options.ftatLayout ?? ud.ftatLayout ?? (prevCacheKey.includes('lay2') || prevCacheKey.includes('v2') ? 'v2' : (hasAnimTextureHook ? 'v1' : 'none')));
  const blendSlotBudget = Math.max(0, Math.trunc(Number(options.blendSlotBudget ?? ud.blendSlotBudget ?? ud.maxActiveClips ?? (hasAnimTextureHook ? 4 : 0)) || 0));
  const animPrecision = String(options.animPrecision ?? ud.ftPrecision ?? ud.animPrecision ?? (hasAnimTextureHook ? 'f16' : 'none'));
  const socketKind = String(options.socketKind ?? ud.ftSocketKind ?? ud.socketKind ?? 'none');
  const safePrevKey = prevCacheKey ? prevCacheKey.replace(/[^a-zA-Z0-9_:-]/g, '_') : 'raw';

  const uniforms = createFtPbrUniformSet({ ...options, noBloom, isDoubleSided }, options.sharedAmbientShUniforms || null);
  const ditherU = ud.ftIgnDither?.injected ? ud.ftIgnDither.uniforms : null;
  if (ditherU?.uFtDitherOpacity) {
    uniforms.uFtDitherOpacity = ditherU.uFtDitherOpacity;
    if (options.ditherOpacity !== undefined) uniforms.uFtDitherOpacity.value = clamp01(sanitizeFinite(options.ditherOpacity, 1.0));
  }
  if (ditherU?.uFtDitherMinOpacity) {
    uniforms.uFtDitherMinOpacity = ditherU.uFtDitherMinOpacity;
    if (options.ditherMinOpacity !== undefined) uniforms.uFtDitherMinOpacity.value = clamp01(sanitizeFinite(options.ditherMinOpacity, 0.08));
  }
  const programKey = `ft_pbr_v0651_prev_${safePrevKey}_lay_${ftatLayout}_b${blendSlotBudget}_p_${animPrecision}_sk_${socketKind}_${isDoubleSided ? 'ds' : 'fs'}_${noBloom ? 'nb' : 'bl'}_${options.brdfTier === 'ggx' ? 'ggx' : 'min'}`;

  pbrMat.onBeforeCompile = (shader, rendererRef) => {
    if (prevAnimHook) prevAnimHook.call(pbrMat, shader, rendererRef);
    shader.uniforms = shader.uniforms || {};
    for (const [k, u] of Object.entries(uniforms)) shader.uniforms[k] = u;
    if (typeof shader.vertexShader === 'string' && !shader.vertexShader.includes('vFtWorldNormal')) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${FT_PBR_UNIFIED_VERT_DECL}`)
        .replace('#include <project_vertex>', `${FT_PBR_UNIFIED_VERT_END}\n#include <project_vertex>`);
    }
    if (typeof shader.fragmentShader === 'string' && !shader.fragmentShader.includes('uFtRainWetness')) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${buildSafeFtPbrFragDecl(shader.fragmentShader)}`)
        .replace('#include <normal_fragment_begin>', FT_PBR_UNIFIED_FRAG_NORMAL_PATCH)
        .replace('#include <roughnessmap_fragment>', FT_PBR_UNIFIED_FRAG_ROUGHNESS_PATCH)
        .replace('#include <lights_fragment_maps>', FT_PBR_UNIFIED_FRAG_LIGHTS_MAPS_PATCH)
        .replace('#include <lights_fragment_end>', FT_PBR_UNIFIED_FRAG_LIGHTS_END_PATCH)
        .replace('#include <opaque_fragment>', FT_PBR_UNIFIED_FRAG_OPAQUE_PATCH);
    }
  };
  pbrMat.customProgramCacheKey = () => programKey;
  pbrMat.needsUpdate = true;

  pbrMat.userData = {
    ...(sourceMaterial.userData || {}),
    ftPbrManaged: true, ftPbrVersion: '0.6.4.0', ftProgramCacheKey: programKey,
    ftatLayout, blendSlotBudget, ftPrecision: animPrecision, ftSocketKind: socketKind,
    ftDoubleSided: isDoubleSided, ftNoBloom: noBloom, ftSingleEntryCompile: true,
    ftTextureSlotsUsed: slotAudit.totalSlots, ftShExtraTextureSlots: 0,
    ftPbrUniforms: uniforms, ditherScreenDoor: true,
  };

  return { skipped: false, material: pbrMat, originalMaterial: sourceMaterial, uniforms, slotAudit, isDoubleSided, noBloom };
}

/** 一键升级整棵场景树（Mesh / SkinnedMesh / InstancedMesh）为 FT_PBR 零妥协默认主力材质，共享零 GC Ambient SH16/SH9 Uniform。 */
export function convertSceneToFtPbr(rootObject, options = {}) {
  if (!rootObject || typeof rootObject !== 'object') {
    throw new Error('[FtPbrMaterialAdapter] convertSceneToFtPbr 需要有效的根节点');
  }

  const sharedAmbientShUniforms = options.sharedAmbientShUniforms || createSharedFtAmbientShUniforms(options);
  let activeShModeLabel = normalizeFtShMode(options.shMode ?? SH_MODES.SH16_RADIANCE).label;
  let lastSh9Coeffs = null;
  let lastSh16Coeffs = null;

  const convertedCache = new Map();
  const meshBindings = [];
  const upgradedRecords = [];
  let skippedCount = 0, noBloomCount = 0, doubleSidedCount = 0, skinnedCount = 0, instancedCount = 0, vertexColorCount = 0;
  let maxTextureSlotsUsed = 0;
  let activeDiagnosticMode = FT_PBR_DIAGNOSTIC_MODES.FT_PBR;
  let disposed = false;

  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.material) {
      const nodeUd = node.userData || {};
      if (nodeUd.ftSkipPbrConvert === true) {
        skippedCount += 1;
      } else {
        const nodeNoBloom = nodeUd.ftNoBloom === true;
        const hasVertexColors = Boolean(node.geometry?.attributes?.color);
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        const nextMats = [];
        for (let i = 0; i < mats.length; i += 1) {
          const srcMat = mats[i];
          if (!srcMat) { nextMats.push(srcMat); continue; }
          if (srcMat.userData?.ftSkipPbrConvert === true) { skippedCount += 1; nextMats.push(srcMat); continue; }
          const variantKey = `${nodeNoBloom ? 'nb' : 'bl'}_${hasVertexColors ? 'vc' : 'nc'}`;
          let perMatMap = options.isolatePerMesh ? null : convertedCache.get(srcMat);
          let rec = perMatMap ? perMatMap.get(variantKey) : null;
          if (!rec) {
            rec = upgradeMaterialToFtPbr(srcMat, {
              ...options,
              sharedAmbientShUniforms,
              noBloom: nodeNoBloom || srcMat.userData?.ftNoBloom === true,
              vertexColors: hasVertexColors || srcMat.vertexColors,
            });
            if (!rec.skipped) {
              if (!options.isolatePerMesh) {
                if (!perMatMap) { perMatMap = new Map(); convertedCache.set(srcMat, perMatMap); }
                perMatMap.set(variantKey, rec);
              }
              upgradedRecords.push(rec);
            }
          }
          if (rec.skipped) { skippedCount += 1; nextMats.push(srcMat); }
          else {
            nextMats.push(rec.material);
            if (rec.noBloom) noBloomCount += 1;
            if (rec.isDoubleSided) doubleSidedCount += 1;
            if (rec.slotAudit.totalSlots > maxTextureSlotsUsed) maxTextureSlotsUsed = rec.slotAudit.totalSlots;
          }
        }
        const origRef = node.material;
        const pbrRef = Array.isArray(node.material) ? nextMats : nextMats[0];
        node.material = pbrRef;
        meshBindings.push({ node, originalMaterial: origRef, pbrMaterial: pbrRef });
        if (node.isSkinnedMesh) skinnedCount += 1;
        if (node.isInstancedMesh) instancedCount += 1;
        if (hasVertexColors) vertexColorCount += 1;
      }
    }
    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i += 1) visit(node.children[i]);
    }
  };
  visit(rootObject);

  function syncActiveShBuffer() {
    if (activeShModeLabel === 'off') return;
    const isSh16 = activeShModeLabel === SH_MODES.SH16_RADIANCE;
    const src = isSh16 ? (lastSh16Coeffs || lastSh9Coeffs) : (lastSh9Coeffs || lastSh16Coeffs);
    if (src) writeShCoeffsToVec3Array16(src, sharedAmbientShUniforms.uFtShCoeffs.value, isSh16 ? SH_MODES.SH16_RADIANCE : SH_MODES.SH9_IRRADIANCE);
  }

  /** 零 GC 实时写入场景 Ambient Probe 球谐系数（支持同时传入 sh9 与 sh16，默认启用 SH16_Radiance）。 */
  function setAmbientSh({ sh9 = null, sh16 = null, mode = undefined, intensity = undefined, enabled = true } = {}) {
    if (sh9) lastSh9Coeffs = sh9;
    if (sh16) lastSh16Coeffs = sh16;
    if (mode !== undefined) {
      const m = normalizeFtShMode(mode);
      activeShModeLabel = m.label;
      sharedAmbientShUniforms.uFtShMode.value = m.uniformValue;
    }
    if (intensity !== undefined) {
      sharedAmbientShUniforms.uFtShIntensity.value = clampScalar(sanitizeFinite(intensity, sharedAmbientShUniforms.uFtShIntensity.value), 0, 2.5);
    }
    sharedAmbientShUniforms.uFtShEnabled.value = enabled ? 1.0 : 0.0;
    syncActiveShBuffer();
    return getAmbientShDiagnostics();
  }

  function setShMode(nextMode) {
    const m = normalizeFtShMode(nextMode);
    activeShModeLabel = m.label;
    sharedAmbientShUniforms.uFtShMode.value = m.uniformValue;
    sharedAmbientShUniforms.uFtShEnabled.value = 1.0;
    syncActiveShBuffer();
    return activeShModeLabel;
  }

  function setShIntensity(val) {
    sharedAmbientShUniforms.uFtShIntensity.value = clampScalar(sanitizeFinite(val, sharedAmbientShUniforms.uFtShIntensity.value), 0, 2.5);
    return sharedAmbientShUniforms.uFtShIntensity.value;
  }

  function setIblIntensity(val) {
    sharedAmbientShUniforms.uFtIblIntensity.value = clampScalar(sanitizeFinite(val, sharedAmbientShUniforms.uFtIblIntensity.value), 0, 2.5);
    return sharedAmbientShUniforms.uFtIblIntensity.value;
  }

  function getAmbientShDiagnostics() {
    return {
      shEnabled: sharedAmbientShUniforms.uFtShEnabled.value > 0.5,
      shMode: activeShModeLabel,
      shModeUniform: sharedAmbientShUniforms.uFtShMode.value,
      shIntensity: sharedAmbientShUniforms.uFtShIntensity.value,
      iblIntensity: sharedAmbientShUniforms.uFtIblIntensity.value,
      extraShTextureSlots: 0,
    };
  }

  function setGlobalParams({
    rainWetness, snowAmount, detailNormalStrength, detailScale,
    sssStrength, interiorFloor, ditherOpacity, hitFlash, debugHighlight,
    shMode, shIntensity, iblIntensity,
  } = {}) {
    if (shMode !== undefined) setShMode(shMode);
    if (shIntensity !== undefined) setShIntensity(shIntensity);
    if (iblIntensity !== undefined) setIblIntensity(iblIntensity);
    for (let i = 0; i < upgradedRecords.length; i += 1) {
      const u = upgradedRecords[i].uniforms;
      if (rainWetness !== undefined) u.uFtRainWetness.value = clamp01(sanitizeFinite(rainWetness, u.uFtRainWetness.value));
      if (snowAmount !== undefined) u.uFtSnowAmount.value = clamp01(sanitizeFinite(snowAmount, u.uFtSnowAmount.value));
      if (detailNormalStrength !== undefined) u.uFtDetailNormalStrength.value = clampScalar(sanitizeFinite(detailNormalStrength, u.uFtDetailNormalStrength.value), 0, 1.5);
      if (detailScale !== undefined) u.uFtDetailScale.value = clampScalar(sanitizeFinite(detailScale, u.uFtDetailScale.value), 1, 64);
      if (sssStrength !== undefined) u.uFtSssStrength.value = clamp01(sanitizeFinite(sssStrength, u.uFtSssStrength.value));
      if (interiorFloor !== undefined) u.uFtInteriorFloor.value = clampScalar(sanitizeFinite(interiorFloor, u.uFtInteriorFloor.value), 0, 0.5);
      if (ditherOpacity !== undefined) u.uFtDitherOpacity.value = clamp01(sanitizeFinite(ditherOpacity, u.uFtDitherOpacity.value));
      if (hitFlash !== undefined) u.uFtHitFlash.value = clamp01(sanitizeFinite(hitFlash, u.uFtHitFlash.value));
      if (debugHighlight !== undefined) u.uFtDebugHighlight.value = clamp01(sanitizeFinite(debugHighlight, u.uFtDebugHighlight.value));
    }
  }

  function setPbrDiagnosticMode(mode) {
    const next = mode === FT_PBR_DIAGNOSTIC_MODES.STANDARD_AB_DIAGNOSTIC
      ? FT_PBR_DIAGNOSTIC_MODES.STANDARD_AB_DIAGNOSTIC
      : FT_PBR_DIAGNOSTIC_MODES.FT_PBR;
    activeDiagnosticMode = next;
    for (let i = 0; i < meshBindings.length; i += 1) {
      const b = meshBindings[i];
      b.node.material = next === FT_PBR_DIAGNOSTIC_MODES.FT_PBR ? b.pbrMaterial : b.originalMaterial;
    }
    return {
      mode: activeDiagnosticMode,
      isDiagnosticFallback: activeDiagnosticMode !== FT_PBR_DIAGNOSTIC_MODES.FT_PBR,
      warningBannerText: activeDiagnosticMode !== FT_PBR_DIAGNOSTIC_MODES.FT_PBR ? '⚠ AB 诊断模式（MeshStandardMaterial）· 严禁发版或静默妥协' : '',
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < meshBindings.length; i += 1) meshBindings[i].node.material = meshBindings[i].originalMaterial;
    for (let i = 0; i < upgradedRecords.length; i += 1) {
      const m = upgradedRecords[i].material;
      if (m && typeof m.dispose === 'function') m.dispose();
    }
    meshBindings.length = 0;
    upgradedRecords.length = 0;
    convertedCache.clear();
  }

  return {
    convertedCount: upgradedRecords.length, meshCount: meshBindings.length,
    skippedCount, noBloomCount, doubleSidedCount, skinnedCount, instancedCount, vertexColorCount,
    maxTextureSlotsUsed, withinSlotBudget: maxTextureSlotsUsed <= (options.maxTextureSlots ?? FT_PBR_MAX_PASS_TEXTURE_UNITS),
    materials: upgradedRecords.map((r) => r.material),
    records: upgradedRecords,
    sharedAmbientShUniforms,
    get diagnosticMode() { return activeDiagnosticMode; },
    setAmbientSh, setShMode, setShIntensity, setIblIntensity, getAmbientShDiagnostics,
    setGlobalParams, setPbrDiagnosticMode, dispose,
  };
}

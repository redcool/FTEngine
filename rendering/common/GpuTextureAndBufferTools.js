// GpuTextureAndBufferTools.js — L2 渲染域跨设备纹理探测、全引擎默认压缩语义策略、UI/双法线红线校验、安全上传与混合统一真源（<=340L · 决策 #61/#162）。
export { uploadSubTextureSafe, createManagedGpuResourceRegistry } from '../../core/GpuResourceLifecycleContract.js';

export const GPU_TEXTURE_FORMATS = Object.freeze({
  BC7_RGBA: 'bc7-rgba', BC7_SRGB: 'bc7-srgb', BC5_RG: 'bc5-rg',
  ASTC_4X4_RGBA: 'astc-4x4-rgba', ASTC_4X4_SRGB: 'astc-4x4-srgb',
  ASTC_6X6_RGBA: 'astc-6x6-rgba', ASTC_6X6_SRGB: 'astc-6x6-srgb',
  ASTC_8X8_RGBA: 'astc-8x8-rgba', ASTC_8X8_SRGB: 'astc-8x8-srgb',
  ETC2_RGBA: 'etc2-rgba', RGBA8_UNORM: 'rgba8-unorm', RGBA8_SRGB: 'rgba8-srgb', RGBA16F: 'rgba16f',
});

export const DUAL_NORMAL_ALLOWED_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.BC7_RGBA, GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA, GPU_TEXTURE_FORMATS.RGBA8_UNORM,
]);
export const DUAL_NORMAL_FORBIDDEN_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.BC5_RG, GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA, GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB,
]);
export const UI_TEXTURE_ALLOWED_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.BC7_SRGB, GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB,
]);
export const UI_TEXTURE_FORBIDDEN_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB,
  GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA, GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB,
  GPU_TEXTURE_FORMATS.BC5_RG, GPU_TEXTURE_FORMATS.ETC2_RGBA,
]);

const F = GPU_TEXTURE_FORMATS;
const NO_FORBIDDEN = Object.freeze([]);
const NO_BC5 = Object.freeze([F.BC5_RG]);
const mkProfile = (id, category, colorSpace, compressedDefault, desktopFormat, mobileFormat, mobileHighPrecisionFormat, fallbackFormat, forbiddenFormats, extra = {}) =>
  Object.freeze({
    id, category, colorSpace, compressedDefault, exemptUncompressed: !compressedDefault,
    desktopFormat, mobileFormat, mobileHighPrecisionFormat, fallbackFormat, forbiddenFormats,
    vramSavingTargetPct: compressedDefault ? 75 : 0, ...extra,
  });

export const FT_TEXTURE_SEMANTIC_PROFILES = Object.freeze({
  ui_sprite_srgb: mkProfile('ui_sprite_srgb', 'ui', 'srgb', true, F.BC7_SRGB, F.ASTC_4X4_SRGB, F.ASTC_4X4_SRGB, F.RGBA8_SRGB, UI_TEXTURE_FORBIDDEN_FORMATS),
  ui_atlas_srgb: mkProfile('ui_atlas_srgb', 'ui', 'srgb', true, F.BC7_SRGB, F.ASTC_4X4_SRGB, F.ASTC_4X4_SRGB, F.RGBA8_SRGB, UI_TEXTURE_FORBIDDEN_FORMATS),
  albedo_srgb: mkProfile('albedo_srgb', 'pbr_color', 'srgb', true, F.BC7_SRGB, F.ASTC_6X6_SRGB, F.ASTC_4X4_SRGB, F.RGBA8_SRGB, NO_BC5),
  pbr_orm_linear: mkProfile('pbr_orm_linear', 'pbr_color', 'linear', true, F.BC7_RGBA, F.ASTC_6X6_RGBA, F.ASTC_4X4_RGBA, F.RGBA8_UNORM, NO_BC5),
  sky_cubemap: mkProfile('sky_cubemap', 'pbr_color', 'linear', true, F.BC7_RGBA, F.ASTC_6X6_RGBA, F.ASTC_4X4_RGBA, F.RGBA8_UNORM, NO_BC5),
  normal_xy_linear: mkProfile('normal_xy_linear', 'normal', 'linear', true, F.BC5_RG, F.ASTC_6X6_RGBA, F.ASTC_4X4_RGBA, F.RGBA8_UNORM, NO_FORBIDDEN),
  dual_normal_rg_ba_linear: mkProfile('dual_normal_rg_ba_linear', 'dual_normal', 'linear', true, F.BC7_RGBA, F.ASTC_4X4_RGBA, F.ASTC_4X4_RGBA, F.RGBA8_UNORM, DUAL_NORMAL_FORBIDDEN_FORMATS),
  water_baked_2darray: mkProfile('water_baked_2darray', 'water_2darray', 'linear', true, F.BC7_RGBA, F.ASTC_6X6_RGBA, F.ASTC_6X6_RGBA, F.RGBA8_UNORM, NO_FORBIDDEN, { desktopSecondaryFormat: F.BC5_RG }),
  runtime_rt: mkProfile('runtime_rt', 'exempt_runtime', 'linear', false, F.RGBA16F, F.RGBA16F, F.RGBA16F, F.RGBA8_UNORM, NO_FORBIDDEN, { allowedUncompressedFormats: Object.freeze([F.RGBA8_UNORM, F.RGBA8_SRGB, F.RGBA16F]) }),
  procedural_noise: mkProfile('procedural_noise', 'exempt_runtime', 'linear', false, F.RGBA8_UNORM, F.RGBA8_UNORM, F.RGBA16F, F.RGBA8_UNORM, NO_FORBIDDEN, { allowedUncompressedFormats: Object.freeze([F.RGBA8_UNORM, F.RGBA16F]) }),
});

export const SAFE_BLEND_INTENTS = Object.freeze({
  ALPHA: 'alpha', PREMULTIPLIED_GLOW: 'premultiplied_glow',
  COLD_IRON_OPAQUE: 'cold_iron_opaque', POST_BLOOM_COMPOSITE: 'post_bloom_composite', LOCAL_SPARK: 'local_spark',
});

function buildCapabilitySnapshot(hasBc7, hasBc5, hasAstc, hasEtc2, hasAnisotropy, maxAnisotropy, source) {
  return Object.freeze({
    bc7: hasBc7, bc5: hasBc5, astc: hasAstc, etc2: hasEtc2,
    hasBc7, hasBc5, hasAstc, hasEtc2, hasAnisotropy, maxAnisotropy,
    supportedAstcBlocks: hasAstc ? Object.freeze(['4x4', '6x6', '8x8']) : Object.freeze([]), source,
  });
}

/** 全仓唯一 GPU 压缩纹理与各向异性过滤硬件能力探测真源（兼容注入快照、WebGPU、WebGL2 与无头回退）。 */
export function probeGpuTextureFormatCapabilities(glOrAdapterOrMock = null) {
  if (glOrAdapterOrMock && typeof glOrAdapterOrMock === 'object' && ('bc7' in glOrAdapterOrMock || 'hasBc7' in glOrAdapterOrMock)) {
    const hasBc7 = Boolean(glOrAdapterOrMock.hasBc7 ?? glOrAdapterOrMock.bc7);
    const hasBc5 = Boolean(glOrAdapterOrMock.hasBc5 ?? glOrAdapterOrMock.bc5 ?? hasBc7);
    const hasAstc = Boolean(glOrAdapterOrMock.hasAstc ?? glOrAdapterOrMock.astc);
    const hasEtc2 = Boolean(glOrAdapterOrMock.hasEtc2 ?? glOrAdapterOrMock.etc2);
    const rawAniso = Number(glOrAdapterOrMock.maxAnisotropy ?? (glOrAdapterOrMock.hasAnisotropy ? 16 : 1));
    const maxAniso = Number.isFinite(rawAniso) && rawAniso >= 1 ? Math.min(16, Math.floor(rawAniso)) : 1;
    return buildCapabilitySnapshot(hasBc7, hasBc5, hasAstc, hasEtc2, Boolean(glOrAdapterOrMock.hasAnisotropy ?? maxAniso > 1), maxAniso, glOrAdapterOrMock.source || 'injected');
  }
  if (glOrAdapterOrMock?.features && typeof glOrAdapterOrMock.features.has === 'function') {
    const f = glOrAdapterOrMock.features;
    const hasBc = f.has('texture-compression-bc');
    const rawAniso = Number(glOrAdapterOrMock.limits?.maxAnisotropy ?? 16);
    const maxAniso = Number.isFinite(rawAniso) && rawAniso >= 1 ? Math.min(16, Math.floor(rawAniso)) : 16;
    return buildCapabilitySnapshot(hasBc, hasBc, f.has('texture-compression-astc'), f.has('texture-compression-etc2'), true, maxAniso, 'webgpu');
  }
  if (glOrAdapterOrMock && typeof glOrAdapterOrMock.getExtension === 'function') {
    const anisoExt = glOrAdapterOrMock.getExtension('EXT_texture_filter_anisotropic')
      || glOrAdapterOrMock.getExtension('WEBKIT_EXT_texture_filter_anisotropic')
      || glOrAdapterOrMock.getExtension('MOZ_EXT_texture_filter_anisotropic') || null;
    let maxAniso = 1;
    if (anisoExt && typeof glOrAdapterOrMock.getParameter === 'function') {
      const raw = Number(glOrAdapterOrMock.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT ?? 0x84ff) || 1);
      if (Number.isFinite(raw) && raw >= 1) maxAniso = Math.min(16, Math.floor(raw));
    }
    const hasBc7 = Boolean(glOrAdapterOrMock.getExtension('EXT_texture_compression_bptc'));
    const hasBc5 = Boolean(glOrAdapterOrMock.getExtension('EXT_texture_compression_rgtc')) || hasBc7;
    const hasAstc = Boolean(glOrAdapterOrMock.getExtension('WEBGL_compressed_texture_astc'));
    const hasEtc2 = Boolean(glOrAdapterOrMock.getExtension('WEBGL_compressed_texture_etc'));
    return buildCapabilitySnapshot(hasBc7, hasBc5, hasAstc, hasEtc2, Boolean(anisoExt), maxAniso, 'webgl2');
  }
  return buildCapabilitySnapshot(false, false, false, false, false, 1, 'fallback-none');
}

/** 全仓唯一 RG+BA 单层双法线格式红线校验器（强禁 BC5 丢 BA 通道与 ASTC 8×8 高光块伪影）。 */
export function validateDualNormalFormat(format) {
  const fmt = String(format || '').trim().toLowerCase();
  if (DUAL_NORMAL_FORBIDDEN_FORMATS.includes(fmt) || fmt.includes('bc5') || fmt.includes('8x8')) {
    return { valid: false, format: fmt, reason: `RG+BA 双法线严禁使用 ${fmt}（BC5 丢失 BA 通道，ASTC 8×8 高光块伪影），仅允许 BC7 / ASTC 4×4 / RGBA8` };
  }
  return { valid: true, format: fmt, reason: null };
}

/** 全仓唯一 UI 纹理压缩红线校验器（桌面强锁 BC7_SRGB，移动强锁 ASTC_4X4_SRGB，严禁 ASTC 6×6/8×8、BC5 或非兜底未压缩 RGBA8）。 */
export function validateUiTextureFormat(format, options = {}) {
  const fmt = String(format || '').trim().toLowerCase();
  const allowFallbackRgba8 = Boolean(options?.allowFallbackRgba8);
  if (UI_TEXTURE_FORBIDDEN_FORMATS.includes(fmt) || fmt.includes('6x6') || fmt.includes('8x8') || fmt.includes('bc5') || fmt.includes('etc2')) {
    return { valid: false, format: fmt, isFallback: false, reason: `UI 纹理严禁使用 ${fmt}（ASTC 6×6/8×8 导致 1px 描边起块，BC5 丢失通道），仅允许 BC7_SRGB / ASTC_4X4_SRGB` };
  }
  if (fmt === F.RGBA8_SRGB || fmt === F.RGBA8_UNORM || fmt === F.RGBA16F || fmt.includes('rgba8') || fmt.includes('rgba16')) {
    if (allowFallbackRgba8 && (fmt === F.RGBA8_SRGB || fmt === F.RGBA8_UNORM)) return { valid: true, format: fmt, isFallback: true, reason: null };
    return { valid: false, format: fmt, isFallback: false, reason: `UI 纹理默认必须使用硬件压缩（BC7_SRGB / ASTC_4X4_SRGB），非兜底场景严禁使用未压缩 ${fmt}` };
  }
  if (UI_TEXTURE_ALLOWED_FORMATS.includes(fmt)) return { valid: true, format: fmt, isFallback: false, reason: null };
  return { valid: false, format: fmt, isFallback: false, reason: `UI 纹理格式 ${fmt || '(empty)'} 不在允许列表内，仅允许 BC7_SRGB / ASTC_4X4_SRGB` };
}

function estimateSavingPctForFormat(fmt) {
  if (fmt === F.ASTC_8X8_RGBA || fmt === F.ASTC_8X8_SRGB) return 94;
  if (fmt === F.ASTC_6X6_RGBA || fmt === F.ASTC_6X6_SRGB) return 89;
  if (fmt === F.RGBA8_UNORM || fmt === F.RGBA8_SRGB || fmt === F.RGBA16F) return 0;
  return 75;
}

/** 全引擎默认压缩纹理语义决议入口（6 大语义类统一压缩优先，UI 强锁 BC7_SRGB / ASTC_4X4_SRGB，runtime_rt/procedural_noise 显式豁免）。 */
export function resolveDefaultCompressedTexturePolicy(usage = 'albedo_srgb', capabilities = null, options = {}) {
  const key = String(usage || 'albedo_srgb').trim().toLowerCase();
  const profile = FT_TEXTURE_SEMANTIC_PROFILES[key] || FT_TEXTURE_SEMANTIC_PROFILES.albedo_srgb;
  const unknownUsage = !FT_TEXTURE_SEMANTIC_PROFILES[key];
  const caps = probeGpuTextureFormatCapabilities(capabilities);

  if (profile.exemptUncompressed) {
    const preferHdr = options.hdr !== false && profile.id === 'runtime_rt';
    const targetFormat = options.preferRgba8 ? F.RGBA8_UNORM
      : (preferHdr ? profile.desktopFormat : (options.highPrecision ? profile.mobileHighPrecisionFormat : profile.mobileFormat));
    return Object.freeze({
      usage: profile.id, category: profile.category, unknownUsage, profile,
      targetFormat, secondaryFormat: null, compressedDefault: false, exemptUncompressed: true,
      isBlockCompressed: false, isFallbackUncompressed: false, estimatedVramSavingPct: 0,
      validation: Object.freeze({ valid: true, format: targetFormat, reason: null }), capabilities: caps,
    });
  }

  const highPrecision = Boolean(options.highPrecision || options.preferAstc4x4);
  const forceFallback = Boolean(options.forceFallbackRgba8);
  let targetFormat = profile.fallbackFormat;
  let secondaryFormat = null;
  let isFallbackUncompressed = false;

  if (!forceFallback && profile.id === 'normal_xy_linear' && caps.bc5) {
    targetFormat = F.BC5_RG;
  } else if (!forceFallback && profile.id === 'water_baked_2darray' && caps.bc7) {
    targetFormat = F.BC7_RGBA;
    secondaryFormat = caps.bc5 ? F.BC5_RG : F.BC7_RGBA;
  } else if (!forceFallback && caps.bc7) {
    targetFormat = profile.desktopFormat;
  } else if (!forceFallback && caps.astc) {
    targetFormat = (profile.category === 'ui' || profile.category === 'dual_normal')
      ? profile.mobileFormat
      : (highPrecision ? profile.mobileHighPrecisionFormat : profile.mobileFormat);
    if (profile.id === 'water_baked_2darray') secondaryFormat = F.ASTC_6X6_RGBA;
  } else if (!forceFallback && caps.etc2 && profile.category !== 'ui' && profile.category !== 'dual_normal') {
    targetFormat = F.ETC2_RGBA;
    if (profile.id === 'water_baked_2darray') secondaryFormat = F.ETC2_RGBA;
  } else {
    targetFormat = profile.fallbackFormat;
    secondaryFormat = profile.id === 'water_baked_2darray' ? F.RGBA8_UNORM : null;
    isFallbackUncompressed = true;
  }

  const isBlockCompressed = !isFallbackUncompressed;
  const validation = profile.category === 'ui'
    ? validateUiTextureFormat(targetFormat, { allowFallbackRgba8: isFallbackUncompressed })
    : (profile.category === 'dual_normal' ? validateDualNormalFormat(targetFormat) : { valid: true, format: targetFormat, reason: null });

  return Object.freeze({
    usage: profile.id, category: profile.category, unknownUsage, profile,
    targetFormat, secondaryFormat, compressedDefault: true, exemptUncompressed: false,
    isBlockCompressed, isFallbackUncompressed,
    estimatedVramSavingPct: isBlockCompressed ? estimateSavingPctForFormat(targetFormat) : 0,
    validation: Object.freeze(validation), capabilities: caps,
  });
}

/** 全仓唯一跨设备纹理语义格式择优入口（内置 UI BC7_SRGB/ASTC_4X4_SRGB 与 dual_normal 禁 BC5/8×8 双红线）。 */
export function resolveOptimalTextureFormat(capabilities, semanticProfile = {}) {
  const usageKey = String(semanticProfile.usage || semanticProfile.channelLayout || 'rgba_srgb').toLowerCase();
  if (usageKey === 'ui_sprite_srgb' || usageKey === 'ui_atlas_srgb') {
    return resolveDefaultCompressedTexturePolicy(usageKey, capabilities, { forceFallbackRgba8: Boolean(semanticProfile.forceFallbackRgba8) }).targetFormat;
  }
  const caps = probeGpuTextureFormatCapabilities(capabilities);
  const channelLayout = String(semanticProfile.channelLayout || 'rgba_srgb').toLowerCase();
  const isNormalXy = channelLayout === 'normal_xy_linear';
  const isDualNormal = channelLayout === 'dual_normal_rg_ba_linear';
  const isSrgb = semanticProfile.colorSpace === 'srgb' || (!isNormalXy && !isDualNormal && channelLayout === 'rgba_srgb');
  const preferredAstcBlock = String(semanticProfile.preferredAstcBlock || semanticProfile.astcBlockSize || '4x4').toLowerCase();

  if (semanticProfile.forceFallbackRgba8) return isSrgb ? F.RGBA8_SRGB : F.RGBA8_UNORM;
  if (isNormalXy && !isDualNormal && caps.bc5) return F.BC5_RG;
  if (caps.bc7) return isSrgb ? F.BC7_SRGB : F.BC7_RGBA;
  if (caps.astc) {
    if (isDualNormal) return F.ASTC_4X4_RGBA;
    if (preferredAstcBlock === '6x6') return isSrgb ? F.ASTC_6X6_SRGB : F.ASTC_6X6_RGBA;
    if (preferredAstcBlock === '8x8') return isSrgb ? F.ASTC_8X8_SRGB : F.ASTC_8X8_RGBA;
    return isSrgb ? F.ASTC_4X4_SRGB : F.ASTC_4X4_RGBA;
  }
  if (caps.etc2 && !isDualNormal) return F.ETC2_RGBA;
  return isSrgb ? F.RGBA8_SRGB : F.RGBA8_UNORM;
}

/** 跨设备安全混合模式决议入口（决策 #61 人类决议 2：移动端/后效/0 伤冷铁硬禁硬件 AdditiveBlending）。 */
export function resolveSafeBlendingMode(threeNamespace = null, intent = SAFE_BLEND_INTENTS.ALPHA, deviceProfile = null, options = {}) {
  const normalBlending = threeNamespace?.NormalBlending ?? 1;
  const additiveBlending = threeNamespace?.AdditiveBlending ?? 2;
  const normalizedIntent = String(intent || SAFE_BLEND_INTENTS.ALPHA).toLowerCase();
  const isMobileOrIos = Boolean(deviceProfile?.isMobile || deviceProfile?.isIos);
  const intensityCap = isMobileOrIos ? 0.85 : 1.0;

  if (normalizedIntent === SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE) {
    return Object.freeze({ intent: normalizedIntent, blending: normalBlending, premultipliedAlpha: false, depthWrite: false, hardwareAdditiveForbidden: true, shaderCompositeMode: 'explicit_fragment_sum', intensityCap });
  }
  if (normalizedIntent === SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE) {
    return Object.freeze({ intent: normalizedIntent, blending: normalBlending, premultipliedAlpha: false, depthWrite: true, hardwareAdditiveForbidden: true, shaderCompositeMode: 'opaque_cold_iron', intensityCap: 1.0 });
  }
  if (normalizedIntent === SAFE_BLEND_INTENTS.LOCAL_SPARK) {
    const allowDesktopAdditive = !isMobileOrIos && Boolean(options.allowDesktopControlledAdditive);
    return Object.freeze({
      intent: normalizedIntent, blending: allowDesktopAdditive ? additiveBlending : normalBlending,
      premultipliedAlpha: !allowDesktopAdditive, depthWrite: false, hardwareAdditiveForbidden: isMobileOrIos,
      shaderCompositeMode: allowDesktopAdditive ? 'desktop_capped_additive' : 'premultiplied_spark', intensityCap,
    });
  }
  if (normalizedIntent === SAFE_BLEND_INTENTS.PREMULTIPLIED_GLOW) {
    return Object.freeze({ intent: normalizedIntent, blending: normalBlending, premultipliedAlpha: true, depthWrite: false, hardwareAdditiveForbidden: true, shaderCompositeMode: 'premultiplied_glow', intensityCap });
  }
  return Object.freeze({ intent: SAFE_BLEND_INTENTS.ALPHA, blending: normalBlending, premultipliedAlpha: false, depthWrite: false, hardwareAdditiveForbidden: isMobileOrIos, shaderCompositeMode: 'standard_alpha', intensityCap: 1.0 });
}

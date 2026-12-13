// GpuTextureAndBufferTools.js — L2 渲染域跨设备纹理探测、语义格式择优、安全上传、安全混合与失上下文资源托管统一工具（FTEngine v0.2.1.0 · 决策 #61 Phase K1）。
// 职责：
//   1. 全仓唯一压缩纹理硬件能力探测真源（收口 GraphicsCapabilityProbe + Ktx2RuntimeTranscoder 重复扩展探测）；
//   2. 全仓唯一纹理格式语义择优与 RG+BA 双法线防误选红线真源（强禁 BC5 / ASTC 8×8）；
//   3. 统一透出 L1 uploadSubTextureSafe (UNPACK_ALIGNMENT=1) 与 createManagedGpuResourceRegistry（与 L2 ui/ 零兄弟耦合共享单源）；
//   4. 统一 resolveSafeBlendingMode（践行决策 #61 决议 2：移动端/iOS 与后效合成/0 伤冷铁强禁硬件 AdditiveBlending）。

export {
  uploadSubTextureSafe,
  createManagedGpuResourceRegistry,
} from '../../core/GpuResourceLifecycleContract.js';

export const GPU_TEXTURE_FORMATS = Object.freeze({
  BC7_RGBA: 'bc7-rgba',
  BC7_SRGB: 'bc7-srgb',
  BC5_RG: 'bc5-rg',
  ASTC_4X4_RGBA: 'astc-4x4-rgba',
  ASTC_4X4_SRGB: 'astc-4x4-srgb',
  ASTC_6X6_RGBA: 'astc-6x6-rgba',
  ASTC_6X6_SRGB: 'astc-6x6-srgb',
  ASTC_8X8_RGBA: 'astc-8x8-rgba',
  ASTC_8X8_SRGB: 'astc-8x8-srgb',
  ETC2_RGBA: 'etc2-rgba',
  RGBA8_UNORM: 'rgba8-unorm',
  RGBA8_SRGB: 'rgba8-srgb',
});

export const DUAL_NORMAL_ALLOWED_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.BC7_RGBA,
  GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA,
  GPU_TEXTURE_FORMATS.RGBA8_UNORM,
]);

export const DUAL_NORMAL_FORBIDDEN_FORMATS = Object.freeze([
  GPU_TEXTURE_FORMATS.BC5_RG,
  GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA,
  GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB,
]);

export const SAFE_BLEND_INTENTS = Object.freeze({
  ALPHA: 'alpha',
  PREMULTIPLIED_GLOW: 'premultiplied_glow',
  COLD_IRON_OPAQUE: 'cold_iron_opaque',
  POST_BLOOM_COMPOSITE: 'post_bloom_composite',
  LOCAL_SPARK: 'local_spark',
});

/**
 * 全仓唯一 GPU 压缩纹理与各向异性过滤硬件能力探测真源。
 * 同时兼容：已注入能力对象（含 bc7/hasBc7）、WebGPU GPUAdapter/GPUDevice、WebGL2RenderingContext 与无头回退。
 */
export function probeGpuTextureFormatCapabilities(glOrAdapterOrMock = null) {
  // 1. 注入的能力快照（兼容 { bc7, astc } 或 { hasBc7, hasAstc } 两种字段名）
  if (
    glOrAdapterOrMock &&
    typeof glOrAdapterOrMock === 'object' &&
    ('bc7' in glOrAdapterOrMock || 'hasBc7' in glOrAdapterOrMock)
  ) {
    const hasBc7 = Boolean(glOrAdapterOrMock.hasBc7 ?? glOrAdapterOrMock.bc7);
    const hasBc5 = Boolean(glOrAdapterOrMock.hasBc5 ?? glOrAdapterOrMock.bc5 ?? hasBc7);
    const hasAstc = Boolean(glOrAdapterOrMock.hasAstc ?? glOrAdapterOrMock.astc);
    const hasEtc2 = Boolean(glOrAdapterOrMock.hasEtc2 ?? glOrAdapterOrMock.etc2);
    const rawAniso = Number(glOrAdapterOrMock.maxAnisotropy ?? (glOrAdapterOrMock.hasAnisotropy ? 16 : 1));
    const maxAnisotropy = Number.isFinite(rawAniso) && rawAniso >= 1 ? Math.min(16, Math.floor(rawAniso)) : 1;
    return Object.freeze({
      bc7: hasBc7,
      bc5: hasBc5,
      astc: hasAstc,
      etc2: hasEtc2,
      hasBc7,
      hasBc5,
      hasAstc,
      hasEtc2,
      hasAnisotropy: Boolean(glOrAdapterOrMock.hasAnisotropy ?? maxAnisotropy > 1),
      maxAnisotropy,
      supportedAstcBlocks: hasAstc ? Object.freeze(['4x4', '6x6', '8x8']) : Object.freeze([]),
      source: glOrAdapterOrMock.source || 'injected',
    });
  }

  // 2. WebGPU GPUAdapter / GPUDevice features 探测
  if (glOrAdapterOrMock && glOrAdapterOrMock.features && typeof glOrAdapterOrMock.features.has === 'function') {
    const f = glOrAdapterOrMock.features;
    const hasBc = f.has('texture-compression-bc');
    const hasAstc = f.has('texture-compression-astc');
    const hasEtc2 = f.has('texture-compression-etc2');
    const rawAniso = Number(glOrAdapterOrMock.limits?.maxAnisotropy ?? 16);
    const maxAnisotropy = Number.isFinite(rawAniso) && rawAniso >= 1 ? Math.min(16, Math.floor(rawAniso)) : 16;
    return Object.freeze({
      bc7: hasBc,
      bc5: hasBc,
      astc: hasAstc,
      etc2: hasEtc2,
      hasBc7: hasBc,
      hasBc5: hasBc,
      hasAstc,
      hasEtc2,
      hasAnisotropy: true,
      maxAnisotropy,
      supportedAstcBlocks: hasAstc ? Object.freeze(['4x4', '6x6', '8x8']) : Object.freeze([]),
      source: 'webgpu',
    });
  }

  // 3. WebGL2RenderingContext 探测
  if (glOrAdapterOrMock && typeof glOrAdapterOrMock.getExtension === 'function') {
    const anisoExt =
      glOrAdapterOrMock.getExtension('EXT_texture_filter_anisotropic') ||
      glOrAdapterOrMock.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
      glOrAdapterOrMock.getExtension('MOZ_EXT_texture_filter_anisotropic') ||
      null;
    let maxAnisotropy = 1;
    if (anisoExt && typeof glOrAdapterOrMock.getParameter === 'function') {
      const paramEnum = anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT ?? 0x84ff;
      const raw = Number(glOrAdapterOrMock.getParameter(paramEnum) || 1);
      if (Number.isFinite(raw) && raw >= 1) {
        maxAnisotropy = Math.min(16, Math.floor(raw));
      }
    }
    const hasBc7 = Boolean(glOrAdapterOrMock.getExtension('EXT_texture_compression_bptc'));
    const hasBc5 = Boolean(glOrAdapterOrMock.getExtension('EXT_texture_compression_rgtc')) || hasBc7;
    const hasAstc = Boolean(glOrAdapterOrMock.getExtension('WEBGL_compressed_texture_astc'));
    const hasEtc2 = Boolean(glOrAdapterOrMock.getExtension('WEBGL_compressed_texture_etc'));
    return Object.freeze({
      bc7: hasBc7,
      bc5: hasBc5,
      astc: hasAstc,
      etc2: hasEtc2,
      hasBc7,
      hasBc5,
      hasAstc,
      hasEtc2,
      hasAnisotropy: Boolean(anisoExt),
      maxAnisotropy,
      supportedAstcBlocks: hasAstc ? Object.freeze(['4x4', '6x6', '8x8']) : Object.freeze([]),
      source: 'webgl2',
    });
  }

  // 4. 无头/降级环境
  return Object.freeze({
    bc7: false,
    bc5: false,
    astc: false,
    etc2: false,
    hasBc7: false,
    hasBc5: false,
    hasAstc: false,
    hasEtc2: false,
    hasAnisotropy: false,
    maxAnisotropy: 1,
    supportedAstcBlocks: Object.freeze([]),
    source: 'fallback-none',
  });
}

/**
 * 全仓唯一 RG+BA 单层双法线格式红线校验器（强禁 BC5 丢 BA 通道与 ASTC 8×8 高光块伪影）。
 */
export function validateDualNormalFormat(format) {
  const fmt = String(format || '').trim().toLowerCase();
  if (
    DUAL_NORMAL_FORBIDDEN_FORMATS.includes(fmt) ||
    fmt.includes('bc5') ||
    fmt.includes('8x8')
  ) {
    return {
      valid: false,
      format: fmt,
      reason: `RG+BA 双法线严禁使用 ${fmt}（BC5 丢失 BA 通道，ASTC 8×8 高光块伪影），仅允许 BC7 / ASTC 4×4 / RGBA8`,
    };
  }
  return { valid: true, format: fmt, reason: null };
}

/**
 * 全仓唯一跨设备纹理语义格式择优入口（PC/SteamDeck 优先 BC7/BC5，移动/Apple Silicon 优先 ASTC 6×6/8×8/4×4，老设备兜底 RGBA8）。
 * 内置 dual_normal_rg_ba_linear 红线锁死：严禁输出 BC5 或 ASTC 8×8。
 */
export function resolveOptimalTextureFormat(capabilities, semanticProfile = {}) {
  const caps = probeGpuTextureFormatCapabilities(capabilities);
  const channelLayout = String(semanticProfile.channelLayout || 'rgba_srgb').toLowerCase();
  const isNormalXy = channelLayout === 'normal_xy_linear';
  const isDualNormal = channelLayout === 'dual_normal_rg_ba_linear';
  const isSrgb =
    semanticProfile.colorSpace === 'srgb' ||
    (!isNormalXy && !isDualNormal && channelLayout === 'rgba_srgb');
  const preferredAstcBlock = String(
    semanticProfile.preferredAstcBlock || semanticProfile.astcBlockSize || '4x4'
  ).toLowerCase();

  if (semanticProfile.forceFallbackRgba8) {
    return isSrgb ? GPU_TEXTURE_FORMATS.RGBA8_SRGB : GPU_TEXTURE_FORMATS.RGBA8_UNORM;
  }

  // 轨 1：PC / SteamDeck / Linux 优先 BC7（仅 2 通道法线允许 BC5；RG+BA 双法线强锁 BC7）
  if (isNormalXy && !isDualNormal && caps.bc5) {
    return GPU_TEXTURE_FORMATS.BC5_RG;
  }
  if (caps.bc7) {
    return isSrgb ? GPU_TEXTURE_FORMATS.BC7_SRGB : GPU_TEXTURE_FORMATS.BC7_RGBA;
  }

  // 轨 2：iOS / Android / Apple Silicon 优先 ASTC（双法线强制锁 4×4，严禁 8×8）
  if (caps.astc) {
    if (isDualNormal) {
      return GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA;
    }
    if (preferredAstcBlock === '6x6') {
      return isSrgb ? GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB : GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA;
    }
    if (preferredAstcBlock === '8x8') {
      return isSrgb ? GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB : GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA;
    }
    return isSrgb ? GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB : GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA;
  }

  if (caps.etc2 && !isDualNormal) {
    return GPU_TEXTURE_FORMATS.ETC2_RGBA;
  }

  // 轨 3：无硬件压缩扩展环境安全降级至 RGBA8
  return isSrgb ? GPU_TEXTURE_FORMATS.RGBA8_SRGB : GPU_TEXTURE_FORMATS.RGBA8_UNORM;
}

/**
 * 跨设备安全混合模式决议入口（践行决策 #61 人类决议 2）：
 *   - 后效合成（post_bloom_composite）与 0 伤冷铁（cold_iron_opaque）：全平台硬禁硬件 AdditiveBlending；
 *   - 移动端 / iOS：所有语义一律禁用硬件 AdditiveBlending，自动切换为预乘 Alpha 防移动端 HDR 过曝；
 *   - 桌面 / SteamDeck 3D 局部微弱火花（local_spark）：默认采用受控预乘或显式开启限幅加色。
 */
export function resolveSafeBlendingMode(
  threeNamespace = null,
  intent = SAFE_BLEND_INTENTS.ALPHA,
  deviceProfile = null,
  options = {}
) {
  const normalBlending = threeNamespace?.NormalBlending ?? 1;
  const additiveBlending = threeNamespace?.AdditiveBlending ?? 2;
  const normalizedIntent = String(intent || SAFE_BLEND_INTENTS.ALPHA).toLowerCase();
  const isMobileOrIos = Boolean(deviceProfile?.isMobile || deviceProfile?.isIos);

  if (normalizedIntent === SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE) {
    return Object.freeze({
      intent: normalizedIntent,
      blending: normalBlending,
      premultipliedAlpha: false,
      depthWrite: false,
      hardwareAdditiveForbidden: true,
      shaderCompositeMode: 'explicit_fragment_sum',
      intensityCap: isMobileOrIos ? 0.85 : 1.0,
    });
  }

  if (normalizedIntent === SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE) {
    return Object.freeze({
      intent: normalizedIntent,
      blending: normalBlending,
      premultipliedAlpha: false,
      depthWrite: true,
      hardwareAdditiveForbidden: true,
      shaderCompositeMode: 'opaque_cold_iron',
      intensityCap: 1.0,
    });
  }

  if (normalizedIntent === SAFE_BLEND_INTENTS.LOCAL_SPARK) {
    const allowDesktopAdditive =
      !isMobileOrIos && Boolean(options.allowDesktopControlledAdditive);
    return Object.freeze({
      intent: normalizedIntent,
      blending: allowDesktopAdditive ? additiveBlending : normalBlending,
      premultipliedAlpha: !allowDesktopAdditive,
      depthWrite: false,
      hardwareAdditiveForbidden: isMobileOrIos,
      shaderCompositeMode: allowDesktopAdditive ? 'desktop_capped_additive' : 'premultiplied_spark',
      intensityCap: isMobileOrIos ? 0.85 : 1.0,
    });
  }

  if (normalizedIntent === SAFE_BLEND_INTENTS.PREMULTIPLIED_GLOW) {
    return Object.freeze({
      intent: normalizedIntent,
      blending: normalBlending,
      premultipliedAlpha: true,
      depthWrite: false,
      hardwareAdditiveForbidden: true,
      shaderCompositeMode: 'premultiplied_glow',
      intensityCap: isMobileOrIos ? 0.85 : 1.0,
    });
  }

  return Object.freeze({
    intent: SAFE_BLEND_INTENTS.ALPHA,
    blending: normalBlending,
    premultipliedAlpha: false,
    depthWrite: false,
    hardwareAdditiveForbidden: isMobileOrIos,
    shaderCompositeMode: 'standard_alpha',
    intensityCap: 1.0,
  });
}

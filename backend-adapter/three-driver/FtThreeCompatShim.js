// FtThreeCompatShim.js — Three.js r155~r185+ 版本差异兼容垫片（FTEngine 唯一允许感知 Three.js 版本演进的隔离层 · <=240L）。

import {
  FT_COLOR_SPACES, FT_MATERIAL_SIDES, FT_SHADOW_MAP_TYPES,
  FT_TEXTURE_FILTERS, FT_TEXTURE_FORMATS, FT_TEXTURE_TYPES, FT_TEXTURE_WRAPS, FT_TONE_MAPPINGS,
  normalizeColorSpace, normalizeShadowMapType, normalizeToneMapping,
} from '../FtWeb3dBackendContract.js';

/** r155~r185+ 常见 ShaderChunk 锚点兼容候选表，屏蔽版本重命名差异。 */
export const THREE_SHADER_CHUNK_COMPAT = Object.freeze({
  colorspace_fragment: Object.freeze(['#include <colorspace_fragment>', '#include <encodings_fragment>']),
  encodings_fragment: Object.freeze(['#include <colorspace_fragment>', '#include <encodings_fragment>']),
  opaque_fragment: Object.freeze(['#include <opaque_fragment>', '#include <output_fragment>']),
  output_fragment: Object.freeze(['#include <opaque_fragment>', '#include <output_fragment>']),
  tonemapping_fragment: Object.freeze(['#include <tonemapping_fragment>']),
  fog_fragment: Object.freeze(['#include <fog_fragment>']),
  lights_fragment_begin: Object.freeze(['#include <lights_fragment_begin>']),
  normal_fragment_maps: Object.freeze(['#include <normal_fragment_maps>']),
  begin_vertex: Object.freeze(['#include <begin_vertex>']),
  project_vertex: Object.freeze(['#include <project_vertex>']),
  common: Object.freeze(['#include <common>']),
});

const FILTER_MAP = Object.freeze({
  [FT_TEXTURE_FILTERS.NEAREST]: ['NearestFilter', 1003],
  [FT_TEXTURE_FILTERS.NEAREST_MIPMAP_NEAREST]: ['NearestMipmapNearestFilter', 1004],
  [FT_TEXTURE_FILTERS.LINEAR_MIPMAP_LINEAR]: ['LinearMipmapLinearFilter', 1008],
  [FT_TEXTURE_FILTERS.LINEAR]: ['LinearFilter', 1006],
});
const WRAP_MAP = Object.freeze({
  [FT_TEXTURE_WRAPS.REPEAT]: ['RepeatWrapping', 1000],
  [FT_TEXTURE_WRAPS.MIRRORED_REPEAT]: ['MirroredRepeatWrapping', 1002],
  [FT_TEXTURE_WRAPS.CLAMP_TO_EDGE]: ['ClampToEdgeWrapping', 1001],
});
const FORMAT_MAP = Object.freeze({
  [FT_TEXTURE_FORMATS.RED]: ['RedFormat', 1028],
  [FT_TEXTURE_FORMATS.RG]: ['RGFormat', 1030],
  [FT_TEXTURE_FORMATS.DEPTH]: ['DepthFormat', 1026],
  [FT_TEXTURE_FORMATS.DEPTH_STENCIL]: ['DepthStencilFormat', 1027],
  [FT_TEXTURE_FORMATS.RGBA]: ['RGBAFormat', 1023],
});
const TYPE_MAP = Object.freeze({
  [FT_TEXTURE_TYPES.HALF_FLOAT]: ['HalfFloatType', 1016],
  [FT_TEXTURE_TYPES.FLOAT]: ['FloatType', 1015],
  [FT_TEXTURE_TYPES.UNSIGNED_SHORT]: ['UnsignedShortType', 1012],
  [FT_TEXTURE_TYPES.UNSIGNED_INT]: ['UnsignedIntType', 1014],
  [FT_TEXTURE_TYPES.UNSIGNED_BYTE]: ['UnsignedByteType', 1009],
});

function lookupThreeConst(table, key, fallbackKey, threeNamespace) {
  const [constName, fallbackValue] = table[key] || table[fallbackKey];
  return threeNamespace?.[constName] ?? fallbackValue;
}

/** 解析 Three.js REVISION 整数版本号与演进阶段，兼容 '155' / 'r170' / '180dev' 等格式。 */
export function parseThreeRevision(threeNamespace) {
  const rawRevision = threeNamespace?.REVISION;
  const match = String(rawRevision ?? '').match(/(\d+)/);
  const revision = match ? Number.parseInt(match[1], 10) : 0;
  let era = 'unknown';
  if (revision >= 175) era = 'next_r175_plus';
  else if (revision >= 165) era = 'modern_r165_174';
  else if (revision >= 155) era = 'compat_r155_164';
  else if (revision > 0) era = 'legacy_pre_r155';
  return { rawRevision: rawRevision !== undefined ? String(rawRevision) : 'unknown', revision, era };
}

/** 生成 Three.js 版本兼容诊断报告，供上层能力探测与告警日志消费。 */
export function createThreeCompatDiagnostics(threeNamespace) {
  const { rawRevision, revision, era } = parseThreeRevision(threeNamespace);
  return Object.freeze({
    rawRevision,
    revision,
    era,
    usesColorSpaceApi: Boolean(threeNamespace?.SRGBColorSpace !== undefined || revision >= 152),
    hasLegacyLightSwitch: revision > 0 && revision < 165,
    supportsAgX: Boolean(threeNamespace?.AgXToneMapping !== undefined || revision >= 160),
    supportsNeutralToneMapping: Boolean(threeNamespace?.NeutralToneMapping !== undefined || revision >= 162),
    supportsMrtCountOption: revision === 0 || revision >= 162,
    supportsWebGpuRenderer: typeof threeNamespace?.WebGPURenderer === 'function',
  });
}

function writeColorSpaceOrEncoding(target, colorSpace, threeNamespace, csProp, encProp, fallbackSpace) {
  if (!target || typeof target !== 'object') return fallbackSpace;
  const normalized = normalizeColorSpace(colorSpace, fallbackSpace);
  const useColorSpaceApi = threeNamespace?.SRGBColorSpace !== undefined || csProp in target;
  if (useColorSpaceApi) {
    if (normalized === FT_COLOR_SPACES.SRGB) target[csProp] = threeNamespace?.SRGBColorSpace ?? 'srgb';
    else if (normalized === FT_COLOR_SPACES.LINEAR) target[csProp] = threeNamespace?.LinearSRGBColorSpace ?? 'srgb-linear';
    else target[csProp] = threeNamespace?.NoColorSpace ?? '';
  } else {
    target[encProp] = normalized === FT_COLOR_SPACES.SRGB
      ? (threeNamespace?.sRGBEncoding ?? 3001)
      : (threeNamespace?.LinearEncoding ?? 3000);
  }
  return normalized;
}

/** 统一设置渲染器输出色彩空间（优先 r152+ outputColorSpace，旧版自动回退 outputEncoding）。 */
export function applyThreeRendererColorSpace(renderer, colorSpace, threeNamespace) {
  return writeColorSpaceOrEncoding(renderer, colorSpace, threeNamespace, 'outputColorSpace', 'outputEncoding', FT_COLOR_SPACES.SRGB);
}

/** 统一设置纹理色彩空间（优先 r152+ texture.colorSpace，旧版回退 texture.encoding）。 */
export function applyThreeTextureColorSpace(texture, colorSpace, threeNamespace) {
  return writeColorSpaceOrEncoding(texture, colorSpace, threeNamespace, 'colorSpace', 'encoding', FT_COLOR_SPACES.NONE);
}

/** 屏蔽 r155~r164 useLegacyLights 废弃开关与 r165+ 彻底移除之间的兼容冲突。 */
export function applyThreePhysicalLightsCompat(renderer, threeNamespace, usePhysicalLights = true) {
  if (!renderer || typeof renderer !== 'object') return false;
  const { revision } = parseThreeRevision(threeNamespace);
  // 仅在确实声明了 useLegacyLights 且版本低于 r165 时写入，避免 r165+ 触发废弃警告
  if ((revision === 0 || revision < 165) && 'useLegacyLights' in renderer) {
    renderer.useLegacyLights = !usePhysicalLights;
    return true;
  }
  return false;
}

/** 映射契约色调映射至 Three.js 枚举（r155~r159 缺失 AgX/Neutral 时平滑降级至 ACESFilmic）。 */
export function resolveThreeToneMapping(mode, threeNamespace) {
  const normalized = normalizeToneMapping(mode, FT_TONE_MAPPINGS.ACES_FILMIC);
  const acesFallback = threeNamespace?.ACESFilmicToneMapping ?? 4;
  const table = {
    [FT_TONE_MAPPINGS.NONE]: threeNamespace?.NoToneMapping ?? 0,
    [FT_TONE_MAPPINGS.LINEAR]: threeNamespace?.LinearToneMapping ?? 1,
    [FT_TONE_MAPPINGS.REINHARD]: threeNamespace?.ReinhardToneMapping ?? 2,
    [FT_TONE_MAPPINGS.CINEON]: threeNamespace?.CineonToneMapping ?? 3,
    [FT_TONE_MAPPINGS.AGX]: threeNamespace?.AgXToneMapping ?? acesFallback,
    [FT_TONE_MAPPINGS.NEUTRAL]: threeNamespace?.NeutralToneMapping ?? acesFallback,
    [FT_TONE_MAPPINGS.ACES_FILMIC]: acesFallback,
  };
  return table[normalized] ?? acesFallback;
}

export function resolveThreeShadowMapType(shadowType, threeNamespace) {
  const normalized = normalizeShadowMapType(shadowType, FT_SHADOW_MAP_TYPES.PCF_SOFT);
  if (normalized === FT_SHADOW_MAP_TYPES.BASIC) return threeNamespace?.BasicShadowMap ?? 0;
  if (normalized === FT_SHADOW_MAP_TYPES.PCF) return threeNamespace?.PCFShadowMap ?? 1;
  if (normalized === FT_SHADOW_MAP_TYPES.VSM) return threeNamespace?.VSMShadowMap ?? 3;
  return threeNamespace?.PCFSoftShadowMap ?? 2;
}

export const resolveThreeFilter = (filter, ns) => lookupThreeConst(FILTER_MAP, filter, FT_TEXTURE_FILTERS.LINEAR, ns);
export const resolveThreeWrap = (wrap, ns) => lookupThreeConst(WRAP_MAP, wrap, FT_TEXTURE_WRAPS.CLAMP_TO_EDGE, ns);
export const resolveThreeFormat = (fmt, ns) => (fmt === FT_TEXTURE_FORMATS.RED && ns?.RedFormat === undefined && ns?.LuminanceFormat !== undefined)
  ? ns.LuminanceFormat
  : lookupThreeConst(FORMAT_MAP, fmt, FT_TEXTURE_FORMATS.RGBA, ns);
export const resolveThreeType = (type, ns) => lookupThreeConst(TYPE_MAP, type, FT_TEXTURE_TYPES.UNSIGNED_BYTE, ns);
export const resolveThreeSide = (side, ns) => (side === FT_MATERIAL_SIDES.BACK ? (ns?.BackSide ?? 1) : side === FT_MATERIAL_SIDES.DOUBLE ? (ns?.DoubleSide ?? 2) : (ns?.FrontSide ?? 0));

/** 构造跨 r155~r185+ 兼容的 WebGLRenderTarget 选项（兼容深度纹理与 r162+ MRT count）。 */
export function buildThreeRenderTargetOptions(options, threeNamespace) {
  const { revision } = parseThreeRevision(threeNamespace);
  const rtOptions = {
    minFilter: resolveThreeFilter(options.minFilter || FT_TEXTURE_FILTERS.LINEAR, threeNamespace),
    magFilter: resolveThreeFilter(options.magFilter || FT_TEXTURE_FILTERS.LINEAR, threeNamespace),
    wrapS: resolveThreeWrap(options.wrapS || FT_TEXTURE_WRAPS.CLAMP_TO_EDGE, threeNamespace),
    wrapT: resolveThreeWrap(options.wrapT || FT_TEXTURE_WRAPS.CLAMP_TO_EDGE, threeNamespace),
    format: resolveThreeFormat(options.format || FT_TEXTURE_FORMATS.RGBA, threeNamespace),
    type: resolveThreeType(options.type || FT_TEXTURE_TYPES.UNSIGNED_BYTE, threeNamespace),
    depthBuffer: options.depthBuffer !== false,
    stencilBuffer: Boolean(options.stencilBuffer),
    samples: Number.isFinite(options.samples) ? Math.max(0, Math.trunc(options.samples)) : 0,
  };
  if (Number.isFinite(options.count) && options.count > 1 && (revision === 0 || revision >= 162)) {
    rtOptions.count = Math.trunc(options.count);
  }
  if (options.depthTexture && typeof threeNamespace?.DepthTexture === 'function') {
    const depthTex = new threeNamespace.DepthTexture(options.width || 1, options.height || 1);
    depthTex.type = resolveThreeType(options.depthType || FT_TEXTURE_TYPES.UNSIGNED_INT, threeNamespace);
    rtOptions.depthTexture = depthTex;
  }
  return rtOptions;
}

/** 在实时着色器源码中按兼容候选表定位实际存在的 #include 锚点，避免版本重命名导致补丁静默失效。 */
export function resolveShaderChunkAnchor(anchorKey, shaderSource) {
  const source = String(shaderSource || '');
  const candidates = THREE_SHADER_CHUNK_COMPAT[anchorKey];
  if (candidates) {
    for (let index = 0; index < candidates.length; index += 1) {
      if (source.includes(candidates[index])) return candidates[index];
    }
  }
  const directInclude = anchorKey.startsWith('#include') ? anchorKey : `#include <${anchorKey}>`;
  return source.includes(directInclude) ? directInclude : null;
}

/** 链式注入 onBeforeCompile 着色器补丁，自动吸收 chunk 重命名并保留既有编译钩子。 */
export function patchThreeMaterialShader(material, hookSpec = {}) {
  if (!material || typeof material !== 'object') return material;
  const previousCompile = typeof material.onBeforeCompile === 'function' ? material.onBeforeCompile : null;
  const previousCacheKey = typeof material.customProgramCacheKey === 'function' ? material.customProgramCacheKey : null;
  const applyList = (source, patches = []) => {
    let next = source;
    for (let index = 0; index < patches.length; index += 1) {
      const patch = patches[index];
      if (!patch || !patch.anchor) continue;
      const resolved = resolveShaderChunkAnchor(patch.anchor, next);
      if (!resolved) continue;
      const replacement = patch.mode === 'replace' ? String(patch.code || '')
        : patch.mode === 'before' ? `${String(patch.code || '')}\n${resolved}` : `${resolved}\n${String(patch.code || '')}`;
      next = next.replace(resolved, replacement);
    }
    return next;
  };
  material.onBeforeCompile = (shader, renderer) => {
    if (previousCompile) previousCompile(shader, renderer);
    if (hookSpec.uniforms && shader?.uniforms) Object.assign(shader.uniforms, hookSpec.uniforms);
    if (Array.isArray(hookSpec.vertexPatches) && typeof shader?.vertexShader === 'string') {
      shader.vertexShader = applyList(shader.vertexShader, hookSpec.vertexPatches);
    }
    if (Array.isArray(hookSpec.fragmentPatches) && typeof shader?.fragmentShader === 'string') {
      shader.fragmentShader = applyList(shader.fragmentShader, hookSpec.fragmentPatches);
    }
    if (typeof hookSpec.onCompile === 'function') hookSpec.onCompile(shader, renderer);
  };
  if (hookSpec.cacheKey) {
    material.customProgramCacheKey = () => `${previousCacheKey ? previousCacheKey() : ''}|${String(hookSpec.cacheKey)}`;
  }
  material.needsUpdate = true;
  return material;
}

/** 安全释放几何体、材质（含数组）、纹理、RenderTarget 或 InstancedMesh，零异常吞没与零重复崩。 */
export function disposeThreeObjectSafe(resource, { disposeChildren = false } = {}) {
  if (!resource || typeof resource !== 'object') return false;
  let disposedAny = typeof resource.dispose === 'function' ? (resource.dispose(), true) : false;
  if (disposeChildren && resource.geometry?.dispose) { resource.geometry.dispose(); disposedAny = true; }
  if (disposeChildren && resource.material) {
    const materials = Array.isArray(resource.material) ? resource.material : [resource.material];
    for (const item of materials) { if (item?.dispose) { item.dispose(); disposedAny = true; } }
  }
  if (resource.depthTexture?.dispose) { resource.depthTexture.dispose(); disposedAny = true; }
  return disposedAny;
}

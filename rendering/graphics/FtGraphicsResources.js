// FtGraphicsResources.js — FTGraphics 薄 RHI 纹理/材质资源创建、vkFormat 同构守门、UNPACK_ALIGNMENT=1 与 0-VRAM 休眠总账子单元（FTEngine v0.4.0.0 · <=450L）。
// 工程铁律（圆桌 M-20261214-GRAPHICS-JOBS 条款 #2/#3）：
//   1. 严格零导入 rendering/pbr/ 等上层子域，统一消费下沉至 rendering/common/Ktx2HeaderAndFormatGuard.js 的 vkFormat 同构守门；
//   2. 默认/按需强制 unpackAlignment = 1（护航 R8 SDF & 256×16 LUT），WebGL2 轨严格 0 额外纹理槽（守门 <= 16）；
//   3. resolveBlending(intent) 覆盖 0 伤冷铁并硬禁移动端/后效硬件 AdditiveBlending；
//   4. 统一显存总账 + suspendResource / resumeResource 0-VRAM 休眠，保证 4 轮启停严格 +0/+0。

import {
  GPU_TEXTURE_FORMATS,
  SAFE_BLEND_INTENTS,
  probeGpuTextureFormatCapabilities,
  resolveOptimalTextureFormat,
  resolveSafeBlendingMode,
  uploadSubTextureSafe,
  validateDualNormalFormat,
} from '../common/GpuTextureAndBufferTools.js';
import {
  estimateTextureVramBytes,
  guardKtx2TextureFormat,
} from '../common/Ktx2HeaderAndFormatGuard.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';
import {
  resolveRenderingBackend, makeBackendManagedTexture, makeBackendShaderMaterialWithBlending,
} from '../../backend-adapter/index.js';

export const FT_GRAPHICS_MAX_TEXTURE_UNITS = 16;

function resolveContractFormatAndType(formatStr) {
  const f = String(formatStr || 'rgba8-unorm').toLowerCase();
  if (f === 'r8' || f === 'red') return { format: 'red', type: 'unsigned_byte', bytesPerPixel: 1 };
  if (f === 'rg8' || f === 'rg') return { format: 'rg', type: 'unsigned_byte', bytesPerPixel: 2 };
  if (f === 'rgba16f' || f === 'half_float') return { format: 'rgba', type: 'half_float', bytesPerPixel: 8 };
  return { format: 'rgba', type: 'unsigned_byte', bytesPerPixel: 4 };
}

/**
 * 创建 FTGraphics 统一纹理、材质、安全混合与显存总账管理器。
 */
export function createGraphicsResources({
  THREE = null,
  backendAdapter = null,
  gl = null,
  renderBackend = 'webgl2',
  capabilities = null,
  deviceProfile = null,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const resources = new Map();
  const texCaps = probeGpuTextureFormatCapabilities(capabilities || gl || null);
  let nextId = 1;
  let extraTextureSlotsUsed = 0;
  let disposed = false;

  const passTextureUnits = {
    forward: 0,
    water: 0,
    box: 0,
    post: 0,
  };

  function allocateTextureGpu(entry) {
    if (entry.suspended || !entry.enabled || entry.allocated) return;
    const d = entry.desc;
    let threeTex = null;
    if (backendCtx.hasBackend && renderBackend !== 'headless') {
      const ft = resolveContractFormatAndType(d.resolvedFormat);
      threeTex = makeBackendManagedTexture(backendCtx, {
        kind: d.kind, data: d.data, width: d.width, height: d.height, layers: d.layers, depth: d.depth,
        format: ft.format, type: ft.type, unpackAlignment: d.unpackAlignment,
        generateMipmaps: d.generateMipmaps, linearFilter: d.linearFilter, clampToEdge: d.clampToEdge,
      });
    }
    entry.gpuObject = threeTex;
    entry.allocated = true;
    entry.vramBytes = d.estimatedBytes;
  }

  function releaseResourceGpu(entry) {
    if (!entry.allocated) return;
    if (entry.gpuObject && typeof entry.gpuObject.dispose === 'function') {
      entry.gpuObject.dispose();
    }
    entry.gpuObject = null;
    entry.allocated = false;
    entry.vramBytes = 0;
  }

  function createManagedTexture(kind, spec = {}) {
    if (disposed) throw new Error('FTGraphicsResources 已销毁');
    const id = String(spec.id || `${kind}_${nextId++}`);
    if (resources.has(id)) disposeResource(id);

    const width = Math.max(1, Math.trunc(Number(spec.width) || 1));
    const height = Math.max(1, Math.trunc(Number(spec.height) || 1));
    const layers = kind === 'texture_2d_array' ? Math.max(1, Math.trunc(Number(spec.layers ?? spec.layerCount) || 1)) : 1;
    const depth = kind === 'texture_3d' ? Math.max(1, Math.trunc(Number(spec.depth) || 1)) : 1;
    const mipCount = Math.max(1, Math.trunc(Number(spec.mipCount) || 1));
    const requestedFormat =
      spec.format ||
      resolveOptimalTextureFormat(texCaps, {
        channelLayout: spec.channelLayout || 'rgba_srgb',
        colorSpace: spec.colorSpace,
        preferredAstcBlock: spec.preferredAstcBlock,
        forceFallbackRgba8: Boolean(spec.forceFallbackRgba8),
      });

    // 强制双法线格式红线检查 + 源 vkFormat 同构守门（圆桌条款 #2）
    if (String(spec.channelLayout || '').toLowerCase() === 'dual_normal_rg_ba_linear') {
      const check = validateDualNormalFormat(requestedFormat);
      if (!check.valid) {
        throw new Error(check.reason);
      }
    }
    const guard =
      spec.sourceVkFormat !== undefined || spec.parsedKtx2Header
        ? guardKtx2TextureFormat({
            parsedHeader: spec.parsedKtx2Header || null,
            sourceVkFormat: spec.sourceVkFormat,
            supercompressionScheme: spec.supercompressionScheme ?? 0,
            targetFormat: requestedFormat,
            hasExternalTranscoder: Boolean(spec.hasExternalTranscoder),
          })
        : {
            effectiveCompressed: false,
            sourceFormatMismatch: false,
            resolvedFormat: requestedFormat,
          };

    const resolvedFormat = guard.resolvedFormat || requestedFormat;
    const isSingleOrLut =
      String(resolvedFormat).toLowerCase() === 'r8' ||
      String(resolvedFormat).toLowerCase() === 'rg8' ||
      (width === 256 && height === 16) ||
      Boolean(spec.isLut) ||
      Boolean(spec.isSdfAtlas);
    const unpackAlignment =
      spec.unpackAlignment !== undefined ? Math.max(1, Math.trunc(Number(spec.unpackAlignment) || 1)) : 1;
    const bytesPerUnit =
      String(resolvedFormat).toLowerCase() === 'r8'
        ? width * height * layers * depth
        : String(resolvedFormat).toLowerCase() === 'rg8'
          ? width * height * 2 * layers * depth
          : estimateTextureVramBytes(width, height, resolvedFormat, mipCount, layers * depth);

    const entry = {
      id,
      kind,
      desc: {
        kind,
        width,
        height,
        layers,
        depth,
        mipCount,
        requestedFormat,
        resolvedFormat,
        isBlockCompressed: Boolean(guard.effectiveCompressed),
        sourceFormatMismatch: Boolean(guard.sourceFormatMismatch),
        unpackAlignment: isSingleOrLut ? 1 : unpackAlignment,
        generateMipmaps: Boolean(spec.generateMipmaps),
        linearFilter: spec.linearFilter !== false,
        clampToEdge: spec.clampToEdge !== false,
        data: spec.data || null,
        estimatedBytes: bytesPerUnit,
      },
      enabled: spec.enabled !== false,
      suspended: false,
      allocated: false,
      gpuObject: null,
      vramBytes: 0,
    };

    if (entry.enabled) allocateTextureGpu(entry);
    resources.set(id, entry);

    return {
      id,
      kind,
      get width() { return entry.desc.width; },
      get height() { return entry.desc.height; },
      get layers() { return entry.desc.layers; },
      get depth() { return entry.desc.depth; },
      get format() { return entry.desc.resolvedFormat; },
      get isBlockCompressed() { return entry.desc.isBlockCompressed; },
      get sourceFormatMismatch() { return entry.desc.sourceFormatMismatch; },
      get unpackAlignment() { return entry.desc.unpackAlignment; },
      get allocated() { return entry.allocated; },
      get suspended() { return entry.suspended; },
      get vramBytes() { return entry.vramBytes; },
      get threeTexture() { return entry.gpuObject; },
      uploadSubRect(params = {}) {
        return uploadSubTextureSafe(params.gl || gl, params.glTexture || null, {
          ...params,
          format: params.format || entry.desc.resolvedFormat,
          threeTexture: entry.gpuObject,
        });
      },
      suspend() { return suspendResource(id); },
      resume() { return resumeResource(id); },
      dispose() { return disposeResource(id); },
    };
  }

  function createTexture2D(spec = {}) {
    return createManagedTexture('texture_2d', spec);
  }

  function createTexture2DArray(spec = {}) {
    return createManagedTexture('texture_2d_array', spec);
  }

  function createTexture3D(spec = {}) {
    return createManagedTexture('texture_3d', spec);
  }

  /**
   * 跨设备安全混合决议（覆盖 0 伤冷铁与移动端/后效硬禁硬件 AdditiveBlending）。
   */
  function resolveBlending(intent = SAFE_BLEND_INTENTS.ALPHA, options = {}) {
    return resolveSafeBlendingMode(THREE, intent, options.deviceProfile || deviceProfile, options);
  }

  /**
   * 双轨着色器程序描述（按后端经 ShaderLibTools 拼装并受管登记）。
   */
  function createShaderMaterial({
    id = '',
    glsl300Vert = '',
    glsl300Frag = '',
    wgsl = '',
    modules = [],
    uniforms = {},
    blendIntent = SAFE_BLEND_INTENTS.ALPHA,
    blendOptions = {},
    depthTest = true,
    transparent = false,
  } = {}) {
    if (disposed) throw new Error('FTGraphicsResources 已销毁');
    const key = String(id || `shader_mat_${nextId++}`);
    const blendDecision = resolveBlending(blendIntent, blendOptions);
    const compiledGlslVert = glsl300Vert ? composeShaderSource({ target: 'glsl300', modules, body: glsl300Vert }) : '';
    const compiledGlslFrag = glsl300Frag ? composeShaderSource({ target: 'glsl300', modules, body: glsl300Frag }) : '';
    const compiledWgsl = wgsl ? composeShaderSource({ target: 'wgsl', modules, body: wgsl }) : '';

    let threeMat = null;
    if (backendCtx.hasBackend && renderBackend !== 'headless' && compiledGlslVert && compiledGlslFrag) {
      threeMat = makeBackendShaderMaterialWithBlending(backendCtx, {
        glsl3: true,
        vertexShader: compiledGlslVert,
        fragmentShader: compiledGlslFrag,
        uniforms,
        blending: blendDecision.blending,
        premultipliedAlpha: blendDecision.premultipliedAlpha,
        depthWrite: blendDecision.depthWrite,
        depthTest: Boolean(depthTest),
        transparent: Boolean(transparent || !blendDecision.depthWrite),
      });
    }

    const entry = {
      id: key,
      kind: 'shader_material',
      desc: { blendDecision, modules: [...modules] },
      enabled: true,
      suspended: false,
      allocated: true,
      gpuObject: threeMat,
      vramBytes: 0,
    };
    resources.set(key, entry);

    return {
      id: key,
      kind: 'shader_material',
      blendDecision,
      glsl300Vert: compiledGlslVert,
      glsl300Frag: compiledGlslFrag,
      wgsl: compiledWgsl,
      threeMaterial: threeMat,
      dispose() { return disposeResource(key); },
    };
  }

  function suspendResource(id) {
    const entry = resources.get(String(id));
    if (!entry) return false;
    entry.suspended = true;
    releaseResourceGpu(entry);
    return true;
  }

  function resumeResource(id) {
    const entry = resources.get(String(id));
    if (!entry) return false;
    entry.suspended = false;
    if (entry.enabled && entry.kind !== 'shader_material') allocateTextureGpu(entry);
    return true;
  }

  function disposeResource(id) {
    const entry = resources.get(String(id));
    if (!entry) return false;
    releaseResourceGpu(entry);
    resources.delete(entry.id);
    return true;
  }

  function recordPassTextureBudget(passPatch = {}) {
    if (passPatch.forward !== undefined) passTextureUnits.forward = Math.max(0, Math.trunc(Number(passPatch.forward) || 0));
    if (passPatch.water !== undefined) passTextureUnits.water = Math.max(0, Math.trunc(Number(passPatch.water) || 0));
    if (passPatch.box !== undefined) passTextureUnits.box = Math.max(0, Math.trunc(Number(passPatch.box) || 0));
    if (passPatch.post !== undefined) passTextureUnits.post = Math.max(0, Math.trunc(Number(passPatch.post) || 0));
    const maxUsed = Math.max(passTextureUnits.forward, passTextureUnits.water, passTextureUnits.box, passTextureUnits.post);
    return {
      passTextureUnits,
      extraTextureSlotsUsed,
      maxUsed,
      withinLimit: maxUsed + extraTextureSlotsUsed <= FT_GRAPHICS_MAX_TEXTURE_UNITS,
    };
  }

  function restoreAllInPlace() {
    let restoredCount = 0;
    for (const entry of resources.values()) {
      if (!entry.enabled || entry.suspended || entry.kind === 'shader_material') continue;
      releaseResourceGpu(entry);
      allocateTextureGpu(entry);
      restoredCount += 1;
    }
    return { restoredCount, texturesDelta: 0, geometriesDelta: 0 };
  }

  function getVramLedger() {
    let totalVramBytes = 0;
    let activeTextures = 0;
    let suspendedCount = 0;
    for (const entry of resources.values()) {
      totalVramBytes += entry.vramBytes;
      if (entry.allocated && entry.kind.startsWith('texture_')) activeTextures += 1;
      if (entry.suspended) suspendedCount += 1;
    }
    const maxPassUnits = Math.max(passTextureUnits.forward, passTextureUnits.water, passTextureUnits.box, passTextureUnits.post);
    return {
      resourceCount: resources.size,
      activeTextures,
      suspendedCount,
      totalVramBytes,
      extraTextureSlotsUsed,
      maxPassTextureUnits: maxPassUnits,
      withinWebgl2TextureBudget: maxPassUnits + extraTextureSlotsUsed <= FT_GRAPHICS_MAX_TEXTURE_UNITS,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of resources.values()) releaseResourceGpu(entry);
    resources.clear();
  }

  return {
    capabilities: texCaps,
    createTexture2D,
    createTexture2DArray,
    createTexture3D,
    resolveBlending,
    createShaderMaterial,
    suspendResource,
    resumeResource,
    disposeResource,
    recordPassTextureBudget,
    restoreAllInPlace,
    getVramLedger,
    dispose,
  };
}

// FtRenderTargetBlackboard.js — SFC 命名 RenderTarget 与共享资源黑板（对应 PowerUtilities RenderTargetHolder + CreateRenderTarget，L0 foundation/render-pipeline · <=215L）。
// 零 Three.js / 零 DOM 依赖、WebGPU & WebGL2 双端通用：
//   - 全管线所有共享目标均以标准字符串键登记，Pass 间彻底零对象引用耦合（Pass A 写 '_SsShadow'，Pass B 按名取 '_SsShadow'）；
//   - 原生内建 HDR A/B 双缓冲乒乓（getActiveHdr / getNextHdr / swapHdr，等价 SFC BlitToTarget.isBlitToNextPostTarget）；
//   - 统一托管自有纹理按分辨率自适应重建与逆序销毁（0 显存泄漏），同时支持零拷贝挂载外部已分配 RT 视图（setExternalTarget）。

export const FT_RT_KEYS = Object.freeze({
  CAMERA_COLOR_ATTACHMENT_A: '_CameraColorAttachmentA',
  CAMERA_COLOR_ATTACHMENT_B: '_CameraColorAttachmentB',
  CAMERA_COLOR_TEXTURE: '_CameraColorTexture',
  CAMERA_COLOR_NEXT_ATTACHMENT: '_CameraColorNextAttachment',
  CAMERA_DEPTH_ATTACHMENT: '_CameraDepthAttachment',
  CAMERA_DEPTH_TEXTURE: '_CameraDepthTexture',
  CAMERA_VISIBILITY_BUFFER_TEXTURE: '_CameraVisibilityBufferTexture',
  MAIN_LIGHT_SHADOWMAP_TEXTURE: '_MainLightShadowmapTexture',
  MAIN_LIGHT_SHADOW_MIN_MIP_TEXTURE: '_MainLightShadowMinMipTexture',
  SCREEN_SPACE_OCCLUSION_TEXTURE: '_ScreenSpaceOcclusionTexture',
  SCREEN_SPACE_SHADOWMAP_TEXTURE: '_ScreenSpaceShadowmapTexture',
  ATMOSPHERE_SKY_VIEW_LUT_TEXTURE: '_AtmosphereSkyViewLutTexture',
  VOLUMETRIC_FOG_FROXEL_TEXTURE: '_VolumetricFogFroxelTexture',
  CAMERA_OPAQUE_TEXTURE: '_CameraOpaqueTexture',
  WBOIT_ACCUM_TEXTURE: '_WboitAccumTexture',
  WBOIT_REVEALAGE_TEXTURE: '_WboitRevealageTexture',
  CAMERA_FINAL_COLOR_TEXTURE: '_CameraFinalColorTexture',
  BACK_BUFFER_TEXTURE: '_BackBufferTexture',
});

/** 创建 SFC 命名 RT 黑板（管理目标声明、动态分辨率匹配、HDR A/B 乒乓及当前绑定状态）。 */
export function createFtRenderTargetBlackboard({ device = null } = {}) {
  const descriptors = new Map();  // name -> { format, scale, usage, sampleCount, dimension, depthOrArrayLayers }
  const ownedTextures = new Map(); // name -> { texture, view, width, height, format }
  const externalHandles = new Map(); // name -> { texture?, view, width?, height?, format? }
  const customResources = new Map(); // name -> arbitrary GPU buffer / sampler / metadata

  let baseWidth = 0, baseHeight = 0, rtGeneration = 0;
  let hdrPingIndex = 0; // 0 => active=_HdrA, next=_HdrB; 1 => active=_HdrB, next=_HdrA
  let lastBoundColorNames = [];
  let lastBoundDepthName = null;
  let externalHdrSwapper = null;
  let disposed = false;

  /** 声明一个由黑板托管生命周期的命名 RenderTarget（支持相对屏幕比例 scale，如 0.5=半分辨率）。 */
  function declareTarget(name, {
    format = 'rgba16float',
    scale = 1.0,
    usage = 0,
    dimension = '2d',
    depthOrArrayLayers = 1,
  } = {}) {
    const key = String(name || '').trim();
    if (!key) throw new Error('FtRenderTargetBlackboard.declareTarget: missing non-empty name');
    descriptors.set(key, {
      format,
      scale: Math.max(0.1, Math.min(2.0, Number(scale) || 1.0)),
      usage,
      dimension,
      depthOrArrayLayers: Math.max(1, depthOrArrayLayers | 0),
    });
    return key;
  }

  /** 按当前画布分辨率确保所有已声明自有 RT 已创建并在尺寸变动时无泄漏重建。 */
  function ensureTargets(width, height, gpuDevice = device) {
    if (disposed) return rtGeneration;
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    const sizeChanged = w !== baseWidth || h !== baseHeight;
    baseWidth = w;
    baseHeight = h;
    if (!gpuDevice || typeof gpuDevice.createTexture !== 'function') {
      if (sizeChanged) rtGeneration += 1;
      return rtGeneration;
    }

    const defaultUsage = (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4)
      | (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8)
      | (globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 16);

    let rebuilt = false;
    for (const [name, desc] of descriptors.entries()) {
      const tw = Math.max(1, Math.round(w * desc.scale));
      const th = Math.max(1, Math.round(h * desc.scale));
      const prev = ownedTextures.get(name);
      if (prev && prev.width === tw && prev.height === th && prev.format === desc.format) continue;
      prev?.texture?.destroy?.();
      const tex = gpuDevice.createTexture({
        size: [tw, th, desc.depthOrArrayLayers],
        dimension: desc.dimension,
        format: desc.format,
        usage: desc.usage || defaultUsage,
      });
      const view = tex.createView(desc.dimension === '3d' ? { dimension: '3d' } : undefined);
      ownedTextures.set(name, { texture: tex, view, width: tw, height: th, format: desc.format });
      rebuilt = true;
    }
    if (rebuilt || sizeChanged) rtGeneration += 1;
    return rtGeneration;
  }

  /** 零拷贝挂载外部已分配的 RT（例如 WebGpuVirtualMeshRenderer 的现有 HDR / MergedDepth / SsShadow 视图）。 */
  function setExternalTarget(name, handle) {
    const key = String(name || '').trim();
    if (!key) return;
    if (handle === null || handle === undefined) externalHandles.delete(key);
    else externalHandles.set(key, handle);
  }

  /** 绑定外部 HDR Ping-Pong 管理器（如 hdrGammaBlit），使 getActiveHdr/getNextHdr/swapHdr 与现有管线 100% 同步。 */
  function bindExternalHdrPingPong(hdrBlit) {
    externalHdrSwapper = hdrBlit || null;
  }

  function resolveAlias(name) {
    if (name === FT_RT_KEYS.CAMERA_COLOR_TEXTURE) {
      return hdrPingIndex === 0 ? FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_A : FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_B;
    }
    if (name === FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT) {
      return hdrPingIndex === 0 ? FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_B : FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_A;
    }
    return name;
  }

  function getTarget(name) {
    if (name === FT_RT_KEYS.CAMERA_COLOR_TEXTURE && externalHdrSwapper) {
      const v = externalHdrSwapper.getHdrView?.();
      return v ? { view: v, texture: externalHdrSwapper.getHdrTexture?.() || null } : null;
    }
    if (name === FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT && externalHdrSwapper) {
      const v = externalHdrSwapper.getScratchHdrView?.();
      return v ? { view: v, texture: null } : null;
    }
    const key = resolveAlias(String(name || ''));
    return externalHandles.get(key) || ownedTextures.get(key) || null;
  }

  function getTargetView(name) {
    const t = getTarget(name);
    if (!t) return null;
    return t.view !== undefined ? t.view : t;
  }

  function swapHdr() {
    if (externalHdrSwapper && typeof externalHdrSwapper.swapHdrPingPong === 'function') {
      externalHdrSwapper.swapHdrPingPong();
    }
    hdrPingIndex ^= 1;
    return hdrPingIndex;
  }

  function recordBoundTargets(colorNames, depthName = null) {
    lastBoundColorNames = Array.isArray(colorNames) ? [...colorNames] : (colorNames ? [colorNames] : []);
    lastBoundDepthName = depthName || null;
  }

  function releaseTarget(name) {
    const key = String(name || '');
    const owned = ownedTextures.get(key);
    if (owned) {
      owned.texture?.destroy?.();
      ownedTextures.delete(key);
    }
    externalHandles.delete(key);
    descriptors.delete(key);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const keys = [...ownedTextures.keys()].reverse();
    for (const k of keys) ownedTextures.get(k)?.texture?.destroy?.();
    ownedTextures.clear();
    externalHandles.clear();
    descriptors.clear();
    customResources.clear();
    externalHdrSwapper = null;
  }

  return {
    declareTarget,
    ensureTargets,
    setExternalTarget,
    bindExternalHdrPingPong,
    getTarget,
    getTargetView,
    getActiveHdrView: () => getTargetView(FT_RT_KEYS.CAMERA_COLOR_TEXTURE),
    getNextHdrView: () => getTargetView(FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT),
    getCameraColorTextureView: () => getTargetView(FT_RT_KEYS.CAMERA_COLOR_TEXTURE),
    getCameraColorNextAttachmentView: () => getTargetView(FT_RT_KEYS.CAMERA_COLOR_NEXT_ATTACHMENT),
    getCameraDepthTextureView: () => getTargetView(FT_RT_KEYS.CAMERA_DEPTH_TEXTURE),
    swapHdr,
    recordBoundTargets,
    getLastBoundTargets: () => ({ colorNames: [...lastBoundColorNames], depthName: lastBoundDepthName }),
    setResource: (k, v) => customResources.set(String(k), v),
    getResource: (k) => customResources.get(String(k)),
    hasTarget: (name) => Boolean(getTarget(name)),
    getTargetDescriptor: (name) => { const d = descriptors.get(String(name || '')); return d ? { ...d } : null; },
    listTargetNames: () => [...new Set([...descriptors.keys(), ...externalHandles.keys()])],
    releaseTarget,
    get width() { return baseWidth; },
    get height() { return baseHeight; },
    get generation() { return rtGeneration; },
    get hdrPingIndex() { return hdrPingIndex; },
    get isDisposed() { return disposed; },
    dispose,
  };
}

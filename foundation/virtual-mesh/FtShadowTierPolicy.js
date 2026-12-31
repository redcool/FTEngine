// FtShadowTierPolicy.js — L0 跨后端基础阴影分层策略契约（WebGPU 4K/2K 自适应+4平行光全阴影+动静分离 ∥ WebGL2 1平行光CSM实时退化+8局部切片 · 0 DOM / 0 Three · <=150L）。

export const FT_SHADOW_BACKENDS = Object.freeze({
  WEBGPU: 'webgpu',
  WEBGL2: 'webgl2',
});

export const FT_SHADOW_RESOLUTION_MODES = Object.freeze({
  AUTO: 'auto',
  RES_4096: 4096,
  RES_2048: 2048,
});

export const MAX_WEBGL2_LOCAL_SHADOW_SLICES = 8;

export const FT_SHADOW_TIER_POLICY = Object.freeze({
  webgpu: Object.freeze({
    backend: 'webgpu',
    mode: 'atlas_adaptive',
    maxDirectionalLightsWithShadows: 4,
    primaryCsmCascades: 3,
    auxiliaryDirShadowTiles: 3,
    defaultAtlasResolution: 4096,
    fallbackAtlasResolution: 2048,
    supportedAtlasResolutions: Object.freeze([4096, 2048]),
    maxLocalShadowTiles: 64,
    minLocalShadowLightTarget: 32,
    staticDynamicDualCache: true,
    maxStorageBuffers: 8,
  }),
  webgl2: Object.freeze({
    backend: 'webgl2',
    mode: 'webgl2_csm_and_8slice_atlas',
    maxDirectionalLightsWithShadows: 1,
    defaultCsmCascades: 3,
    minCsmCascades: 1,
    supportedCsmCascades: Object.freeze([3, 2, 1]),
    maxLocalShadowSlices: MAX_WEBGL2_LOCAL_SHADOW_SLICES,
    pointLightSlices: 2,
    spotLightSlices: 1,
    maxPointShadowLights: 4,
    maxSpotShadowLights: 8,
    atlasResolution: 2048,
  }),
});

/**
 * 解析 WebGPU 阴影图集运行期目标分辨率（支持 'auto' | 4096 | 2048），并严格按硬件 maxTextureDimension2D 自适应降级。
 */
export function resolveAdaptiveShadowAtlasResolution(requested = 'auto', deviceMaxTextureDimension2D = 4096) {
  const maxTex2D = Math.max(1024, Math.trunc(Number(deviceMaxTextureDimension2D) || 4096));
  const rawStr = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  const isAuto = requested === undefined || requested === null || (typeof requested === 'string' && (rawStr === '' || rawStr === 'auto'));
  let requestedResolution = 'auto';
  let targetRes = 4096;
  if (!isAuto) {
    const num = Math.trunc(Number(requested));
    if (Number.isFinite(num) && num <= 2048) {
      requestedResolution = 2048;
      targetRes = 2048;
    } else {
      requestedResolution = 4096;
      targetRes = 4096;
    }
  }
  const clamped = Math.min(targetRes, maxTex2D);
  const effectiveResolution = clamped >= 4096 ? 4096 : 2048;
  return {
    requestedResolution,
    effectiveResolution,
    deviceMaxTex2D: maxTex2D,
    autoAdapted: effectiveResolution < targetRes,
    minTileSize: effectiveResolution >= 4096 ? 256 : 128,
    preferredDirTileSize: effectiveResolution >= 4096 ? 1024 : 512,
  };
}

/** 获取指定渲染后端的标准化阴影分层规格（自动叠加当前硬件限制）。 */
export function getShadowTierSpec(backend = FT_SHADOW_BACKENDS.WEBGPU, deviceCaps = {}) {
  const key = String(backend || 'webgpu').toLowerCase() === 'webgl2' ? 'webgl2' : 'webgpu';
  if (key === 'webgl2') return { ...FT_SHADOW_TIER_POLICY.webgl2 };
  const res = resolveAdaptiveShadowAtlasResolution(
    deviceCaps.requestedResolution ?? 'auto',
    deviceCaps.maxTextureDimension2D ?? 4096,
  );
  return {
    ...FT_SHADOW_TIER_POLICY.webgpu,
    requestedResolution: res.requestedResolution,
    effectiveResolution: res.effectiveResolution,
    deviceMaxTex2D: res.deviceMaxTex2D,
    autoAdapted: res.autoAdapted,
  };
}

/**
 * WebGL2 局部阴影 8 切片确定性稳定优先选择器（点光占 2 切片双抛物面 / 聚光占 1 切片，超 8 切片按优先级、相机距离与强度稳定筛选）。
 */
export function selectWebGl2LocalShadowLights(lights = [], camPos3 = [0, 0, 0], maxSlices = MAX_WEBGL2_LOCAL_SHADOW_SLICES) {
  const cap = Math.max(0, Math.min(MAX_WEBGL2_LOCAL_SHADOW_SLICES, Math.trunc(Number(maxSlices) || MAX_WEBGL2_LOCAL_SHADOW_SLICES)));
  const cx = Number(camPos3?.[0]) || 0, cy = Number(camPos3?.[1]) || 0, cz = Number(camPos3?.[2]) || 0;
  const cands = [];
  const list = Array.isArray(lights) ? lights : [];
  for (let i = 0; i < list.length; i += 1) {
    const L = list[i];
    if (!L || L.enabled === false || L.castShadow === false) continue;
    const intensity = Math.max(0, Number(L.intensity ?? 1));
    if (intensity <= 0.001) continue;
    const isSpot = L.type === 'spot' || L.lightType === 'spot' || Number(L.outerCos) > -1;
    const px = Number(L.x ?? L.position?.[0]) || 0, py = Number(L.y ?? L.position?.[1]) || 0, pz = Number(L.z ?? L.position?.[2]) || 0;
    const distSq = (px - cx) * (px - cx) + (py - cy) * (py - cy) + (pz - cz) * (pz - cz);
    const priority = Number(L.shadowPriority) || 0;
    const score = intensity / (1.0 + distSq * 0.04);
    cands.push({ light: L, index: i, id: String(L.id ?? i), isSpot, slicesNeeded: isSpot ? 1 : 2, priority, distSq, score });
  }
  cands.sort((a, b) => (b.priority - a.priority) || (b.score - a.score) || (a.distSq - b.distSq) || (a.index - b.index));

  const selected = [];
  const dropped = [];
  let usedSlices = 0;
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    if (usedSlices + c.slicesNeeded <= cap) {
      selected.push({ ...c, baseSlice: usedSlices });
      usedSlices += c.slicesNeeded;
    } else {
      dropped.push(c);
    }
  }
  return { selected, dropped, usedSlices, maxSlices: cap };
}

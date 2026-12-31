// FtVirtualShadowMapAllocator.js — L0 UE5 风格虚拟阴影图 VSM 虚拟页表、4 级 Clipmap 整数页滚动与 4K/2K 稀疏物理页池 LRU + 动静分离缓存（0 DOM / 0 Three · <=280L）。

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { resolveAdaptiveShadowAtlasResolution } from './FtShadowTierPolicy.js';

export const VSM_SHADOW_MODES = Object.freeze({ ATLAS_ADAPTIVE: 'atlas_adaptive', VSM_VIRTUAL: 'vsm_virtual' });
export const VSM_VIRTUAL_RESOLUTION = 16384, VSM_PAGE_SIZE = 128, VSM_VIRTUAL_PAGES_PER_SIDE = 128, VSM_CLIPMAP_LEVELS = 4;
export const VSM_CLIPMAP_PAGES_TOTAL = VSM_CLIPMAP_LEVELS * VSM_VIRTUAL_PAGES_PER_SIDE * VSM_VIRTUAL_PAGES_PER_SIDE; // 65536
export const VSM_DEFAULT_CLIPMAP_HALF_EXTENTS = Object.freeze([64, 128, 256, 512]);
export const VSM_MAX_EXTRA_VIRTUAL_MAPS = 4;
export const VSM_PAGE_DEBUG_STATES = Object.freeze({ UNMAPPED: 0, CACHE_HIT: 1, RENDERED_NEW: 2, DYNAMIC_DIRTY: 3 });

const norm3 = (x, y, z, fb = [0.58, 0.72, 0.38]) => { const l = Math.hypot(x, y, z); return l > 1e-6 ? [x / l, y / l, z / l] : [...fb]; };
const cross3 = (ax, ay, az, bx, by, bz) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];

/** 将任意阴影模式字符串规范化为 'atlas_adaptive' | 'vsm_virtual'。 */
export function normalizeVsmShadowMode(mode) {
  return String(mode || '').trim().toLowerCase() === VSM_SHADOW_MODES.VSM_VIRTUAL ? VSM_SHADOW_MODES.VSM_VIRTUAL : VSM_SHADOW_MODES.ATLAS_ADAPTIVE;
}

/** 根据太阳方向构建标准正交光源基底（与 CSM 100% 同构）。 */
export function buildVsmLightBasis(sunDir3) {
  const zAxis = norm3(sunDir3?.[0] ?? 0.58, sunDir3?.[1] ?? 0.72, sunDir3?.[2] ?? 0.38);
  const upRef = Math.abs(zAxis[1]) > 0.97 ? [0, 0, 1] : [0, 1, 0];
  const xRaw = cross3(upRef[0], upRef[1], upRef[2], zAxis[0], zAxis[1], zAxis[2]);
  const xAxis = norm3(xRaw[0], xRaw[1], xRaw[2], [1, 0, 0]);
  return { xAxis, yAxis: cross3(zAxis[0], zAxis[1], zAxis[2], xAxis[0], xAxis[1], xAxis[2]), zAxis };
}

/** 构建列主序 OpenGL NDC Z∈[-1,1] 光源正交矩阵（同时用于整级 Clipmap 与单个 128×128 虚拟页精准光栅化）。 */
export function buildVsmOrthoMatrix(basis, cx, cy, cz, halfExt, halfDepth, out16 = new Float32Array(16)) {
  const { xAxis: x, yAxis: y, zAxis: z } = basis;
  const ex = x[0] * cx + y[0] * cy + z[0] * (cz + halfDepth), ey = x[1] * cx + y[1] * cy + z[1] * (cz + halfDepth), ez = x[2] * cx + y[2] * cy + z[2] * (cz + halfDepth);
  const tx = -(x[0] * ex + x[1] * ey + x[2] * ez), ty = -(y[0] * ex + y[1] * ey + y[2] * ez), tz = -(z[0] * ex + z[1] * ey + z[2] * ez);
  const invE = 1 / Math.max(0.01, halfExt), nearZ = 1.0, farZ = halfDepth * 2.1, zSpan = farZ - nearZ, sz = -2 / zSpan, oz = -(farZ + nearZ) / zSpan;
  out16.set([x[0] * invE, y[0] * invE, z[0] * sz, 0, x[1] * invE, y[1] * invE, z[1] * sz, 0, x[2] * invE, y[2] * invE, z[2] * sz, 0, tx * invE, ty * invE, tz * sz + oz, 1]);
  return { vp16: out16, zSpan };
}

/** 打包/解包单条虚拟页表 u32：bit0=valid | bit1..6=physX | bit7..12=physY | bit13..14=dbgState | bit15=hasDynamic | bit16..31=frameTag。 */
export function packVsmPageTableEntry(physX, physY, debugState = 1, hasDynamic = false, frameTag = 0) {
  return (1 | ((physX & 63) << 1) | ((physY & 63) << 7) | ((debugState & 3) << 13) | ((hasDynamic ? 1 : 0) << 15) | ((frameTag & 0xffff) << 16)) >>> 0;
}
export function unpackVsmPageTableEntry(word) {
  const u = word >>> 0;
  return { valid: (u & 1) !== 0, physX: (u >>> 1) & 63, physY: (u >>> 7) & 63, debugState: (u >>> 13) & 3, hasDynamic: ((u >>> 15) & 1) !== 0, frameTag: (u >>> 16) & 0xffff };
}

/** 创建 UE5 风格 VSM 虚拟页表 + 4 级 Toroidal Clipmap + 4K/2K 稀疏物理页池 LRU + 动静页缓存管理器。 */
export function createFtVirtualShadowMapAllocator({
  physicalPoolResolution = 'auto', deviceMaxTextureDimension2D = 4096,
  clipmapHalfExtents = VSM_DEFAULT_CLIPMAP_HALF_EXTENTS, maxPagesPerFrame = 32, enableStaticDynamicSplit = true,
} = {}) {
  const N = VSM_VIRTUAL_PAGES_PER_SIDE, N2 = N * N, levels = VSM_CLIPMAP_LEVELS, maxMaps = levels + VSM_MAX_EXTRA_VIRTUAL_MAPS;
  const halfExtents = Array.from({ length: levels }, (_, c) => Math.max(16, Number(clipmapHalfExtents?.[c]) || VSM_DEFAULT_CLIPMAP_HALF_EXTENTS[c]));
  let resState = resolveAdaptiveShadowAtlasResolution(physicalPoolResolution, deviceMaxTextureDimension2D);
  let poolRes = resState.effectiveResolution, pagesPerSide = poolRes / VSM_PAGE_SIZE, totalPhysPages = pagesPerSide * pagesPerSide;
  let pageBudget = Math.max(1, Math.min(256, Math.trunc(Number(maxPagesPerFrame) || 32))), staticDynSplit = Boolean(enableStaticDynamicSplit);

  const pageTableU32 = new Uint32Array(levels * N2), clipmapMetaF32 = new Float32Array(levels * 24), v2p = new Int32Array(maxMaps * N2).fill(-1);
  let physSlots = [], freeList = [];
  const clipmaps = Array.from({ length: levels }, (_, c) => ({
    level: c, halfExtent: halfExtents[c], pageWorldSize: (halfExtents[c] * 2) / N, halfDepth: Math.max(480, halfExtents[c] * 2.5), zSpan: 1000,
    originPageX: 0, originPageY: 0, zSnapped: 0, initialized: false, basis: buildVsmLightBasis([0.58, 0.72, 0.38]), vp16: new Float32Array(16),
  }));

  let frameCounter = 0, staticVersion = 1, lastSunKey = '', allocatedCount = 0, evictedTotal = 0;
  let dynamicCasters = [], prevDynTouched = new Set(), currDynTouched = new Set();
  let lastReqCount = 0, lastRenderedCount = 0, lastCacheHits = 0, lastStaticCached = 0, lastDynDirty = 0;

  function initPoolStorage(nextPoolRes) {
    poolRes = nextPoolRes >= 4096 ? 4096 : 2048; pagesPerSide = poolRes / VSM_PAGE_SIZE; totalPhysPages = pagesPerSide * pagesPerSide;
    physSlots = Array.from({ length: totalPhysPages }, (_, idx) => ({
      physIndex: idx, physX: idx % pagesPerSide, physY: Math.floor(idx / pagesPerSide), occupied: false, mapId: -1, vpx: 0, vpy: 0, wx: 0, wy: 0,
      staticVersion: 0, lightKey: '', lastUsedFrame: 0, hasStaticCached: false, hasDynamicOverlay: false, debugState: 0,
    }));
    freeList = Array.from({ length: totalPhysPages }, (_, i) => totalPhysPages - 1 - i);
    v2p.fill(-1); pageTableU32.fill(0); allocatedCount = 0; prevDynTouched.clear();
    for (let c = 0; c < levels; c += 1) clipmaps[c].initialized = false;
  }
  initPoolStorage(poolRes);

  const flatVIdx = (mapId, vpx, vpy) => mapId * N2 + (vpy & 127) * N + (vpx & 127);

  function releaseSlotByFlat(mapId, fi) {
    const pIdx = v2p[fi]; if (pIdx < 0) return;
    const sl = physSlots[pIdx];
    sl.occupied = false; sl.mapId = -1; sl.hasStaticCached = false; sl.hasDynamicOverlay = false; sl.debugState = 0;
    v2p[fi] = -1; if (mapId < levels) pageTableU32[fi] = 0;
    freeList.push(pIdx); allocatedCount = Math.max(0, allocatedCount - 1);
  }
  const invalidateMap = (mapId) => { const base = mapId * N2; for (let i = 0; i < N2; i += 1) if (v2p[base + i] >= 0) releaseSlotByFlat(mapId, base + i); };

  function updateClipmaps(camPos3, sunDir3) {
    const sDir = norm3(sunDir3?.[0] ?? 0.58, sunDir3?.[1] ?? 0.72, sunDir3?.[2] ?? 0.38);
    const sunKey = `${Math.round(sDir[0] * 10000)},${Math.round(sDir[1] * 10000)},${Math.round(sDir[2] * 10000)}`, sunChanged = sunKey !== lastSunKey;
    if (sunChanged) { lastSunKey = sunKey; staticVersion += 1; }
    const basis = buildVsmLightBasis(sDir), cx = Number(camPos3?.[0]) || 0, cy = Number(camPos3?.[1]) || 0, cz = Number(camPos3?.[2]) || 0, invPool = 1 / poolRes;
    const camLx = cx * basis.xAxis[0] + cy * basis.xAxis[1] + cz * basis.xAxis[2], camLy = cx * basis.yAxis[0] + cy * basis.yAxis[1] + cz * basis.yAxis[2], camLz = cx * basis.zAxis[0] + cy * basis.zAxis[1] + cz * basis.zAxis[2];
    for (let c = 0; c < levels; c += 1) {
      const cm = clipmaps[c], pws = cm.pageWorldSize, zStep = Math.max(64, cm.halfExtent * 2);
      const newOx = Math.floor(camLx / pws), newOy = Math.floor(camLy / pws), newZ = Math.floor(camLz / zStep) * zStep;
      if (!cm.initialized || sunChanged || newZ !== cm.zSnapped) {
        invalidateMap(c); cm.originPageX = newOx; cm.originPageY = newOy; cm.zSnapped = newZ; cm.initialized = true;
      } else {
        const dx = newOx - cm.originPageX, dy = newOy - cm.originPageY;
        if (Math.abs(dx) >= N || Math.abs(dy) >= N) invalidateMap(c);
        else {
          for (let k = 0; k < Math.abs(dx); k += 1) { const vpx = (dx > 0 ? cm.originPageX + 64 + k : cm.originPageX - 65 - k) & 127; for (let y = 0; y < N; y += 1) releaseSlotByFlat(c, flatVIdx(c, vpx, y)); }
          for (let k = 0; k < Math.abs(dy); k += 1) { const vpy = (dy > 0 ? cm.originPageY + 64 + k : cm.originPageY - 65 - k) & 127; for (let x = 0; x < N; x += 1) releaseSlotByFlat(c, flatVIdx(c, x, vpy)); }
        }
        cm.originPageX = newOx; cm.originPageY = newOy;
      }
      cm.basis = basis;
      const built = buildVsmOrthoMatrix(basis, newOx * pws, newOy * pws, cm.zSnapped, cm.halfExtent, cm.halfDepth, cm.vp16);
      cm.zSpan = built.zSpan;
      const texelW = (cm.halfExtent * 2) / VSM_VIRTUAL_RESOLUTION, mo = c * 24;
      clipmapMetaF32.set(cm.vp16, mo);
      clipmapMetaF32[mo + 16] = cm.originPageX; clipmapMetaF32[mo + 17] = cm.originPageY; clipmapMetaF32[mo + 18] = pws; clipmapMetaF32[mo + 19] = cm.halfExtent;
      clipmapMetaF32[mo + 20] = invPool; clipmapMetaF32[mo + 21] = VSM_PAGE_SIZE; clipmapMetaF32[mo + 22] = Math.max(0.00018, (texelW / built.zSpan) * 2.2); clipmapMetaF32[mo + 23] = Math.max(0.015, texelW * 1.85);
    }
  }

  function collectFrustumRequestedPages(camPos3, camForward3, maxDist = 260, extraWorldPoints = null) {
    const reqSet = new Set(), out = [], fwd = norm3(camForward3?.[0] ?? 0, camForward3?.[1] ?? 0, camForward3?.[2] ?? -1, [0, 0, -1]), right = norm3(-fwd[2], 0, fwd[0], [1, 0, 0]);
    const pushPt = (wxp, wyp, wzp, pref = 0) => {
      for (let c = Math.max(0, pref); c < levels; c += 1) {
        const cm = clipmaps[c], { xAxis, yAxis } = cm.basis, pws = cm.pageWorldSize;
        const wx = Math.floor((wxp * xAxis[0] + wyp * xAxis[1] + wzp * xAxis[2]) / pws), wy = Math.floor((wxp * yAxis[0] + wyp * yAxis[1] + wzp * yAxis[2]) / pws);
        if (wx < cm.originPageX - 64 || wx >= cm.originPageX + 64 || wy < cm.originPageY - 64 || wy >= cm.originPageY + 64) continue;
        const vpx = wx & 127, vpy = wy & 127, key = flatVIdx(c, vpx, vpy);
        if (!reqSet.has(key)) { reqSet.add(key); out.push({ mapId: c, vpx, vpy, wx, wy }); }
        return;
      }
    };
    const rings = [4, 12, 24, 42, 72, 115, 175, Math.min(420, maxDist)];
    for (let ri = 0; ri < rings.length; ri += 1) {
      const dist = rings[ri], span = Math.max(6, dist * 0.52), cols = ri < 3 ? 5 : 4, pref = ri < 3 ? 0 : (ri < 5 ? 1 : (ri < 7 ? 2 : 3));
      for (let s = -cols; s <= cols; s += 1) { const lat = (s / cols) * span; pushPt(camPos3[0] + fwd[0] * dist + right[0] * lat, (camPos3[1] || 0) * 0.25, camPos3[2] + fwd[2] * dist + right[2] * lat, pref); }
    }
    for (let i = 0; i < dynamicCasters.length; i += 1) {
      const dc = dynamicCasters[i], fd = (dc.x - camPos3[0]) * fwd[0] + (dc.y - camPos3[1]) * fwd[1] + (dc.z - camPos3[2]) * fwd[2];
      if (fd > -dc.radius && fd < maxDist) pushPt(dc.x, dc.y, dc.z, 0);
    }
    if (Array.isArray(extraWorldPoints)) for (const p of extraWorldPoints) if (p && p.length >= 3) pushPt(p[0], p[1], p[2], 0);
    return out;
  }

  function decodeFeedbackBitmask(bitmaskU32, maxRequests = 1024) {
    const out = []; if (!bitmaskU32) return out;
    for (let w = 0; w < bitmaskU32.length && out.length < maxRequests; w += 1) {
      for (let bits = bitmaskU32[w] >>> 0; bits !== 0 && out.length < maxRequests; bits &= bits - 1) {
        const idx = (w << 5) + (31 - Math.clz32(bits & -bits)), mapId = (idx / N2) | 0, rem = idx - mapId * N2;
        if (mapId >= levels) continue;
        const vpy = (rem / N) | 0, vpx = rem - vpy * N, cm = clipmaps[mapId], minX = cm.originPageX - 64, minY = cm.originPageY - 64;
        out.push({ mapId, vpx, vpy, wx: minX + (((vpx - (minX & 127)) + N) & 127), wy: minY + (((vpy - (minY & 127)) + N) & 127) });
      }
    }
    return out;
  }

  function computeDynamicTouchedPages() {
    currDynTouched = new Set();
    for (let i = 0; i < dynamicCasters.length; i += 1) {
      const dc = dynamicCasters[i], r = Math.max(0.25, dc.radius);
      for (let c = 0; c < levels; c += 1) {
        const cm = clipmaps[c], { xAxis, yAxis } = cm.basis, pws = cm.pageWorldSize;
        const lx = dc.x * xAxis[0] + dc.y * xAxis[1] + dc.z * xAxis[2], ly = dc.x * yAxis[0] + dc.y * yAxis[1] + dc.z * yAxis[2];
        const x0 = Math.max(cm.originPageX - 64, Math.floor((lx - r) / pws)), x1 = Math.min(cm.originPageX + 63, Math.floor((lx + r) / pws));
        const y0 = Math.max(cm.originPageY - 64, Math.floor((ly - r) / pws)), y1 = Math.min(cm.originPageY + 63, Math.floor((ly + r) / pws));
        for (let wy = y0; wy <= y1; wy += 1) for (let wx = x0; wx <= x1; wx += 1) currDynTouched.add(flatVIdx(c, wx & 127, wy & 127));
      }
    }
  }

  function allocPhysicalSlot() {
    if (freeList.length > 0) return freeList.pop();
    let victimIdx = -1, oldest = Infinity;
    for (let i = 0; i < totalPhysPages; i += 1) if (physSlots[i].lastUsedFrame < oldest) { oldest = physSlots[i].lastUsedFrame; victimIdx = i; }
    if (victimIdx < 0) return -1;
    const v = physSlots[victimIdx];
    if (v.occupied) { const oldFi = flatVIdx(v.mapId, v.vpx, v.vpy); v2p[oldFi] = -1; if (v.mapId < levels) pageTableU32[oldFi] = 0; evictedTotal += 1; allocatedCount = Math.max(0, allocatedCount - 1); }
    return victimIdx;
  }

  function buildPageRenderJob(slot, action) {
    const cm = slot.mapId < levels ? clipmaps[slot.mapId] : clipmaps[0], pws = cm.pageWorldSize, halfPage = pws * 0.5;
    const vp16 = new Float32Array(16), planes24 = new Float32Array(24);
    buildVsmOrthoMatrix(cm.basis, (slot.wx + 0.5) * pws, (slot.wy + 0.5) * pws, cm.zSnapped, halfPage, cm.halfDepth, vp16);
    extractFrustumPlanes6Into(vp16, planes24);
    return { action, mapId: slot.mapId, vpx: slot.vpx, vpy: slot.vpy, wx: slot.wx, wy: slot.wy, physIndex: slot.physIndex, physX: slot.physX, physY: slot.physY, pixelX: slot.physX * VSM_PAGE_SIZE, pixelY: slot.physY * VSM_PAGE_SIZE, pageSize: VSM_PAGE_SIZE, vp16, planes24, halfExtent: halfPage, texelsPerMeter: VSM_PAGE_SIZE / Math.max(0.05, pws), hasDynamicOverlay: slot.hasDynamicOverlay };
  }

  function processPageRequests(requests = [], { lightKey = lastSunKey, forceDynamicAll = false, budget = pageBudget } = {}) {
    frameCounter += 1; computeDynamicTouchedPages();
    const seen = new Set(), renderJobs = [];
    let hits = 0, rendered = 0, dynDirty = 0;
    for (let i = 0; i < requests.length; i += 1) {
      const r = requests[i]; if (!r) continue;
      const mapId = Math.max(0, Math.min(maxMaps - 1, Math.trunc(Number(r.mapId) || 0)));
      const vpx = (Math.trunc(Number(r.vpx) || 0)) & 127, vpy = (Math.trunc(Number(r.vpy) || 0)) & 127, fi = flatVIdx(mapId, vpx, vpy);
      if (seen.has(fi)) continue;
      seen.add(fi);
      const hasDynNow = forceDynamicAll || currDynTouched.has(fi), hadDynPrev = prevDynTouched.has(fi), pIdx = v2p[fi];
      if (pIdx >= 0) {
        const sl = physSlots[pIdx]; sl.lastUsedFrame = frameCounter;
        const staticValid = sl.hasStaticCached && sl.staticVersion === staticVersion && sl.lightKey === lightKey;
        if (staticValid && !hasDynNow && !hadDynPrev) {
          hits += 1; sl.hasDynamicOverlay = false; sl.debugState = VSM_PAGE_DEBUG_STATES.CACHE_HIT;
          if (mapId < levels) pageTableU32[fi] = packVsmPageTableEntry(sl.physX, sl.physY, sl.debugState, false, frameCounter);
          continue;
        }
        if (rendered < budget) {
          rendered += 1; sl.hasDynamicOverlay = hasDynNow;
          const act = (staticValid && staticDynSplit) ? 'dynamic_overlay' : 'render_static';
          if (act === 'dynamic_overlay') dynDirty += 1; else { sl.hasStaticCached = true; sl.staticVersion = staticVersion; sl.lightKey = lightKey; }
          sl.debugState = hasDynNow ? VSM_PAGE_DEBUG_STATES.DYNAMIC_DIRTY : (act === 'dynamic_overlay' ? VSM_PAGE_DEBUG_STATES.CACHE_HIT : VSM_PAGE_DEBUG_STATES.RENDERED_NEW);
          if (mapId < levels) pageTableU32[fi] = packVsmPageTableEntry(sl.physX, sl.physY, sl.debugState, hasDynNow, frameCounter);
          renderJobs.push(buildPageRenderJob(sl, act));
        } else if (staticValid) {
          hits += 1; sl.debugState = VSM_PAGE_DEBUG_STATES.CACHE_HIT;
          if (mapId < levels) pageTableU32[fi] = packVsmPageTableEntry(sl.physX, sl.physY, sl.debugState, sl.hasDynamicOverlay, frameCounter);
        }
      } else if (rendered < budget) {
        const slotIdx = allocPhysicalSlot(); if (slotIdx < 0) continue;
        const sl = physSlots[slotIdx], cm = mapId < levels ? clipmaps[mapId] : clipmaps[0];
        sl.occupied = true; sl.mapId = mapId; sl.vpx = vpx; sl.vpy = vpy;
        sl.wx = Number.isFinite(r.wx) ? Math.trunc(r.wx) : (cm.originPageX - 64 + (((vpx - ((cm.originPageX - 64) & 127)) + N) & 127));
        sl.wy = Number.isFinite(r.wy) ? Math.trunc(r.wy) : (cm.originPageY - 64 + (((vpy - ((cm.originPageY - 64) & 127)) + N) & 127));
        sl.staticVersion = staticVersion; sl.lightKey = lightKey; sl.lastUsedFrame = frameCounter; sl.hasStaticCached = true; sl.hasDynamicOverlay = hasDynNow;
        sl.debugState = hasDynNow ? VSM_PAGE_DEBUG_STATES.DYNAMIC_DIRTY : VSM_PAGE_DEBUG_STATES.RENDERED_NEW;
        v2p[fi] = slotIdx; allocatedCount += 1; rendered += 1; if (hasDynNow) dynDirty += 1;
        if (mapId < levels) pageTableU32[fi] = packVsmPageTableEntry(sl.physX, sl.physY, sl.debugState, hasDynNow, frameCounter);
        renderJobs.push(buildPageRenderJob(sl, 'render_static'));
      }
    }
    prevDynTouched = currDynTouched;
    let statCached = 0; for (let i = 0; i < totalPhysPages; i += 1) if (physSlots[i].occupied && physSlots[i].hasStaticCached) statCached += 1;
    lastReqCount = seen.size; lastRenderedCount = rendered; lastCacheHits = hits; lastStaticCached = statCached; lastDynDirty = dynDirty;
    return { renderJobs, requestedPages: lastReqCount, renderedPages: rendered, cacheHits: hits, dynamicDirtyPages: dynDirty };
  }

  return {
    updateClipmaps, collectFrustumRequestedPages, decodeFeedbackBitmask, processPageRequests,
    setPhysicalPoolResolution(requested = 'auto', maxTex2D = deviceMaxTextureDimension2D) { const next = resolveAdaptiveShadowAtlasResolution(requested, maxTex2D), changed = next.effectiveResolution !== poolRes; resState = next; if (changed) initPoolStorage(next.effectiveResolution); return { ...resState, totalPhysicalPages: totalPhysPages, rebuilt: changed }; },
    setDynamicCasters(list = []) { dynamicCasters = Array.isArray(list) ? list.filter(Boolean).map((c) => ({ id: String(c.id ?? ''), x: Number(c.x ?? c.position?.[0]) || 0, y: Number(c.y ?? c.position?.[1]) || 0, z: Number(c.z ?? c.position?.[2]) || 0, radius: Math.max(0.1, Number(c.radius) || 1.2) })) : []; },
    setStaticDynamicSplit(v) { staticDynSplit = Boolean(v); }, setMaxPagesPerFrame(v) { pageBudget = Math.max(1, Math.min(256, Math.trunc(Number(v) || 32))); },
    invalidateStaticPages() { staticVersion += 1; for (let i = 0; i < totalPhysPages; i += 1) physSlots[i].hasStaticCached = false; },
    resetAll() { initPoolStorage(poolRes); lastReqCount = 0; lastRenderedCount = 0; lastCacheHits = 0; lastStaticCached = 0; lastDynDirty = 0; },
    pageTableU32, clipmapMetaF32, clipmaps,
    get physicalPoolResolution() { return poolRes; }, get totalPhysicalPages() { return totalPhysPages; },
    get pagesPerSide() { return pagesPerSide; }, get maxPagesPerFrame() { return pageBudget; }, get staticDynamicSplitEnabled() { return staticDynSplit; },
    getStats: (enabled = true, debugOverlayEnabled = false) => ({
      enabled: Boolean(enabled), virtualResolution: VSM_VIRTUAL_RESOLUTION, pageSize: VSM_PAGE_SIZE, physicalPoolResolution: poolRes,
      totalPhysicalPages: totalPhysPages, allocatedPages: allocatedCount, requestedPagesThisFrame: lastReqCount, renderedPagesThisFrame: lastRenderedCount,
      cacheHitRatePct: lastReqCount > 0 ? Number(((lastCacheHits / lastReqCount) * 100).toFixed(1)) : 100.0,
      staticCachedPages: lastStaticCached, dynamicDirtyPages: lastDynDirty, debugOverlayEnabled: Boolean(debugOverlayEnabled),
      clipmapLevels: levels, evictedPagesTotal: evictedTotal, maxPagesPerFrame: pageBudget,
    }),
  };
}

// ThreeAdditionalLightShadowAtlas.js — WebGL2/Three.js 统一 2048×2048 2D 附加局部光实时阴影图集渲染器（严格 <=8 切片 · <=330L）。
import { createSpotShadowAtlas } from './SpotShadowAtlas.js';
import { FT_LOCAL_SHADOW_MODES, resolveLightSpotCosines } from '../../foundation/pbr-core/FtUnifiedLightMath.js';
import { normalizeShadowColor, deriveLegacyShadowStrength } from '../../foundation/shadows/FtShadowColorMath.js';
import { DEFAULT_DUAL_SPOT_FOV_DEG, buildPerspectiveLightViewProj, computeDualSpotAxes } from '../../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';
import { MAX_WEBGL2_LOCAL_SHADOW_SLICES, selectWebGl2LocalShadowLights } from '../../foundation/virtual-mesh/FtShadowTierPolicy.js';
import { FT_PBR_MAX_ADDITIONAL_SHADOW_TILES, writeFtPbrLocalLightSlot } from '../pbr/FtPbrLocalLightsSnippet.js';
import {
  resolveRenderingBackend, makeBackendDepthMaterial, makeBackendMat4, makeBackendPerspectiveCamera,
  makeBackendRenderTarget, makeBackendStandaloneDepthTexture, makeBackendVec4,
} from '../../backend-adapter/index.js';

export { MAX_WEBGL2_LOCAL_SHADOW_SLICES };
const DEG_TO_RAD = Math.PI / 180;
const norm3 = (d, fb = [0, -1, 0]) => { const x = Number(d?.[0]) || 0, y = Number(d?.[1]) || 0, z = Number(d?.[2]) || 0, l = Math.hypot(x, y, z); return l > 1e-6 ? [x / l, y / l, z / l] : [...fb]; };
const poseKeyOf = (p, d, r, f) => { const q = (v) => Math.round((Number(v) || 0) * 1000); return `${q(p[0])},${q(p[1])},${q(p[2])}|${q(d[0])},${q(d[1])},${q(d[2])}|${q(r)}|${q(f)}`; };

/** 创建 Three.js / WebGL2 统一 2048×2048 AdditionalLightsShadowmap 2D 图集管理器（严格 8 局部阴影切片上限）。 */
export function createThreeAdditionalLightShadowAtlas({ THREE = null, backendAdapter = null, maxAtlasResolution = 2048, activeResolution = 2048, gridSize = 4, dualSpotFovDeg = DEFAULT_DUAL_SPOT_FOV_DEG } = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const maxRes = Math.max(512, Math.trunc(Number(maxAtlasResolution) || 2048));
  const slotAtlas = createSpotShadowAtlas({ maxAtlasResolution: maxRes, activeResolution, gridSize });
  const maxTiles = Math.min(MAX_WEBGL2_LOCAL_SHADOW_SLICES, FT_PBR_MAX_ADDITIONAL_SHADOW_TILES);
  const tmpMat4 = backendCtx.hasBackend ? makeBackendMat4(backendCtx) : null;
  const renderTarget = backendCtx.hasBackend
    ? makeBackendRenderTarget(backendCtx, {
      width: maxRes, height: maxRes, minFilter: 'nearest', magFilter: 'nearest',
      depthBuffer: true, stencilBuffer: false, depthTexture: true, depthFilter: 'nearest',
    })
    : null;
  const depthTex = renderTarget?.depthTexture || (backendCtx.hasBackend ? makeBackendStandaloneDepthTexture(backendCtx, maxRes, maxRes, { nearest: true }) : null);
  const depthOverrideMat = backendCtx.hasBackend ? makeBackendDepthMaterial(backendCtx) : null;
  const shadowCam = backendCtx.hasBackend ? makeBackendPerspectiveCamera(backendCtx, { fov: 60, aspect: 1, near: 0.2, far: 30 }) : null;
  const fallbackAtlasTex = depthTex || renderTarget?.depthTexture || renderTarget?.texture || { isAdditionalShadowAtlasFallback: true, width: maxRes, height: maxRes };

  /** @type {Map<string, any>} */
  const lights = new Map();
  const tileMatrices = Array.from({ length: maxTiles }, () => new Float32Array(16));
  const tileRects = Array.from({ length: maxTiles }, () => [0, 0, 0, 0]);
  const tileParams = Array.from({ length: maxTiles }, () => [1 / maxRes, 0.01, 0.0006, 0.2]);
  let lastRenderedTiles = 0, totalTilePasses = 0, staticTileCacheSkips = 0, lastUsedSlices = 0, droppedShadowLightCount = 0;
  let sceneDirty = false, disposed = false;

  /** 当请求局部阴影切片总计超过 WebGL2 上限 8 时，按优先级/相机距离/强度稳定重排切片归属（严格 <= 8 切片）。 */
  function rebalancePrioritySlices(camPos3 = [0, 0, 0]) {
    let totalWanted = 0;
    for (const rec of lights.values()) {
      if (rec.castShadow && rec.intensity > 0.001) totalWanted += rec.type === 'spot' ? 1 : 2;
    }
    if (totalWanted <= maxTiles) {
      let used = 0;
      for (const rec of lights.values()) { if (rec.castShadow && rec.baseTile >= 0) used += rec.tileCount; }
      lastUsedSlices = used; droppedShadowLightCount = 0;
      return { usedSlices: used, droppedCount: 0 };
    }
    const { selected, dropped, usedSlices } = selectWebGl2LocalShadowLights([...lights.values()], camPos3, maxTiles);
    const chosen = new Map(selected.map((s) => [s.id, s]));
    for (const rec of lights.values()) {
      const pick = chosen.get(rec.id);
      const nextBase = pick ? pick.baseSlice : -1, nextCnt = pick ? pick.slicesNeeded : 0;
      if (rec.baseTile !== nextBase || rec.tileCount !== nextCnt) { rec.baseTile = nextBase; rec.tileCount = nextCnt; rec.dirty = true; }
    }
    lastUsedSlices = usedSlices; droppedShadowLightCount = dropped.length;
    return { usedSlices, droppedCount: dropped.length };
  }

  function computeTileRect(slotIdx) {
    const g = slotAtlas.getDiagnostics().gridSize;
    const effRes = slotAtlas.getDiagnostics().activeResolution;
    const col = slotIdx % g, row = Math.floor(slotIdx / g);
    const tilePx = Math.max(64, Math.floor(effRes / g));
    return {
      viewport: { x: col * tilePx, y: row * tilePx, w: tilePx, h: tilePx },
      uvRect: [(col * tilePx) / maxRes, (row * tilePx) / maxRes, tilePx / maxRes, tilePx / maxRes],
    };
  }

  /** 注册或更新聚光灯(占 1 Tile) 或 点光源双聚光模拟(占 2 连续 Tile)。 */
  function upsertLight(spec = {}) {
    if (disposed) return null;
    const id = String(spec.id || `local_light_${lights.size + 1}`);
    const type = (spec.type === 'spot' || spec.lightType === 'spot') ? 'spot' : 'point';
    const castShadow = spec.castShadow !== false;
    let rec = lights.get(id);

    if (rec && (rec.type !== type || Boolean(rec.castShadow) !== castShadow)) {
      removeLight(id);
      rec = null;
    }

    if (!rec) {
      let baseTile = -1;
      let tileCount = 0;
      if (castShadow) {
        if (type === 'spot') {
          const sRec = slotAtlas.registerSpotLight({ id, isStatic: spec.isStatic !== false });
          if (sRec && sRec.slotIndex < maxTiles) { baseTile = sRec.slotIndex; tileCount = 1; }
          else if (sRec) slotAtlas.unregisterSpotLight(id);
        } else {
          const pair = slotAtlas.reserveRawTilePair(id);
          if (pair && pair.frontSlot + 1 === pair.backSlot && pair.backSlot < maxTiles) {
            baseTile = pair.frontSlot; tileCount = 2;
          } else if (pair) {
            slotAtlas.releaseRawTilePair(id);
          }
        }
      }
      rec = { id, type, castShadow, baseTile, tileCount, dirty: true, lastPoseKey: '' };
      lights.set(id, rec);
    }

    rec.position = [Number(spec.x ?? spec.position?.[0]) || 0, Number(spec.y ?? spec.position?.[1]) || 3, Number(spec.z ?? spec.position?.[2]) || 0];
    rec.direction = norm3(spec.direction, [0, -1, 0]);
    rec.dualSpotAxis = spec.dualSpotAxis ? norm3(spec.dualSpotAxis, [0, -1, 0]) : null;
    rec.color = Array.isArray(spec.color) ? [...spec.color] : (spec.color ?? [1, 0.9, 0.75]);
    rec.intensity = Math.max(0, Number(spec.intensity ?? 8));
    rec.radius = Math.max(0.5, Number(spec.radius ?? spec.range ?? 20));
    rec.falloff = Number.isFinite(Number(spec.falloff)) ? Math.max(0, Number(spec.falloff)) : 4.0;
    rec.outerAngleDeg = spec.outerAngleDeg;
    rec.innerAngleDeg = spec.innerAngleDeg;
    rec.coneAngle = spec.coneAngle;
    rec.dualSpotFovDeg = Number(spec.dualSpotFovDeg) || dualSpotFovDeg;
    rec.shadowColor = normalizeShadowColor(spec.shadowColor, spec.shadowStrength);
    rec.shadowStrength = deriveLegacyShadowStrength(spec.shadowColor, spec.shadowStrength);
    rec.isStatic = spec.isStatic !== false;

    const { outerCos } = type === 'spot' ? resolveLightSpotCosines({ ...rec, type: 'spot' }) : { outerCos: -2 };
    const fovRad = type === 'spot'
      ? Math.max(0.16, Math.min(2.76, Math.acos(Math.max(-0.98, Math.min(0.9995, outerCos))) * 2.1))
      : Math.max(132, Math.min(162, rec.dualSpotFovDeg)) * DEG_TO_RAD;
    rec.fovRad = fovRad;
    const nextKey = poseKeyOf(rec.position, rec.dualSpotAxis || rec.direction, rec.radius, fovRad);
    if (nextKey !== rec.lastPoseKey) {
      rec.dirty = true;
      rec.lastPoseKey = nextKey;
    }
    return rec;
  }

  function removeLight(id) {
    const key = String(id);
    const rec = lights.get(key);
    if (!rec) return false;
    if (rec.tileCount === 1) slotAtlas.unregisterSpotLight(key);
    else if (rec.tileCount === 2) slotAtlas.releaseRawTilePair(key);
    if (rec.baseTile >= 0) {
      for (let k = 0; k < rec.tileCount; k += 1) {
        const t = rec.baseTile + k;
        if (t < maxTiles) { tileMatrices[t].fill(0); tileRects[t] = [0, 0, 0, 0]; }
      }
    }
    lights.delete(key);
    return true;
  }

  function renderShadowAtlas({ renderer = null, scene = null, camPos3 = [0, 0, 0], forceAll = false } = {}) {
    if (disposed) return { renderedTiles: 0, skippedStaticTiles: 0, usedSlices: 0, droppedShadowLights: 0 };
    const reb = rebalancePrioritySlices(camPos3);
    const invAtlas = 1 / maxRes;
    let rendered = 0, skipped = 0;
    const dirtyTasks = [];

    for (const rec of lights.values()) {
      if (!rec.castShadow || rec.baseTile < 0 || rec.intensity <= 0.001) continue;
      const near = Math.max(0.15, Math.min(1.0, rec.radius * 0.02));
      const far = Math.max(near + 0.5, rec.radius);
      const dirs = rec.type === 'spot'
        ? [rec.direction]
        : (() => { const a = computeDualSpotAxes(rec.dualSpotAxis || null); return [a.dir0, a.dir1]; })();

      const needRender = forceAll || sceneDirty || !rec.isStatic || rec.dirty;
      for (let k = 0; k < rec.tileCount; k += 1) {
        const t = rec.baseTile + k;
        const { viewport, uvRect } = computeTileRect(t);
        buildPerspectiveLightViewProj(rec.position, dirs[k], rec.fovRad, near, far, tileMatrices[t]);
        tileRects[t] = uvRect;
        const texelPerMeter = (2.0 * Math.tan(rec.fovRad * 0.5)) / Math.max(64, viewport.w);
        tileParams[t] = [invAtlas, texelPerMeter * 1.35, rec.type === 'spot' ? 0.0005 : 0.00065, near];
        totalTilePasses += 1;
        if (needRender) dirtyTasks.push({ tileIndex: t, viewport, pos: rec.position, dir: dirs[k], fovRad: rec.fovRad, near, far });
        else { skipped += 1; staticTileCacheSkips += 1; }
      }
      rec.dirty = false;
    }
    sceneDirty = false;

    if (dirtyTasks.length > 0 && renderer && scene && renderTarget) {
      const prevTarget = typeof renderer.getRenderTarget === 'function' ? renderer.getRenderTarget() : null;
      const prevOverride = scene.overrideMaterial;
      const prevAutoClear = renderer.autoClear;
      const prevVp = makeBackendVec4(backendCtx, 0, 0, 0, 0);
      const hasPrevVp = typeof renderer.getViewport === 'function' && Boolean(renderer.getViewport(prevVp));
      const prevSc = makeBackendVec4(backendCtx, 0, 0, 0, 0);
      const hasPrevSc = typeof renderer.getScissor === 'function' && Boolean(renderer.getScissor(prevSc));
      const prevScTest = typeof renderer.getScissorTest === 'function' ? Boolean(renderer.getScissorTest()) : false;
      renderer.setRenderTarget(renderTarget);
      renderer.autoClear = false;
      if (depthOverrideMat) scene.overrideMaterial = depthOverrideMat;

      for (const task of dirtyTasks) {
        const vp = task.viewport;
        renderer.setViewport?.(vp.x, vp.y, vp.w, vp.h);
        renderer.setScissor?.(vp.x, vp.y, vp.w, vp.h);
        renderer.setScissorTest?.(true);
        renderer.clearDepth?.();
        if (shadowCam) {
          shadowCam.fov = task.fovRad / DEG_TO_RAD;
          shadowCam.aspect = 1.0;
          shadowCam.near = task.near;
          shadowCam.far = task.far;
          shadowCam.position.set(task.pos[0], task.pos[1], task.pos[2]);
          const upY = Math.abs(task.dir[1]) > 0.97 ? [0, 0, -1] : [0, 1, 0];
          shadowCam.up?.set?.(upY[0], upY[1], upY[2]);
          shadowCam.lookAt?.(task.pos[0] + task.dir[0], task.pos[1] + task.dir[1], task.pos[2] + task.dir[2]);
          shadowCam.updateProjectionMatrix?.();
          shadowCam.updateMatrixWorld?.(true);
          if (shadowCam.projectionMatrix && shadowCam.matrixWorldInverse && typeof tmpMat4?.multiplyMatrices === 'function') {
            tmpMat4.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);
            tileMatrices[task.tileIndex].set(tmpMat4.elements);
          }
          renderer.render(scene, shadowCam);
        }
        rendered += 1;
      }

      scene.overrideMaterial = prevOverride;
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
      if (hasPrevVp) renderer.setViewport?.(prevVp.x, prevVp.y, prevVp.z, prevVp.w);
      if (hasPrevSc) renderer.setScissor?.(prevSc.x, prevSc.y, prevSc.z, prevSc.w);
      renderer.setScissorTest?.(prevScTest);
    } else {
      rendered = dirtyTasks.length;
    }

    lastRenderedTiles = rendered;
    return { renderedTiles: rendered, skippedStaticTiles: skipped, usedSlices: reb.usedSlices, droppedShadowLights: reb.droppedCount };
  }

  /** 将唯一 1 槽 Shadow Atlas 与前 4 盏活跃局部光源零 GC 同步写入 FT_PBR 独立材质组。 */
  function syncToFtPbrMaterials(targets = []) {
    if (disposed) return 0;
    const list = Array.isArray(targets) ? targets : [targets];
    const activeLights = [...lights.values()].filter((l) => l.intensity > 0.001).slice(0, 4);
    let updated = 0;

    for (const item of list) {
      const u = item?.uniforms || item?.userData?.ftPbrUniforms;
      if (!u || !u.uFtLocalLightsPosRadius) continue;
      if (u.uFtAddLightsShadowAtlas) u.uFtAddLightsShadowAtlas.value = getAtlasTexture();
      if (u.uFtAddLightShadowMatrices) {
        for (let t = 0; t < maxTiles; t += 1) {
          const mObj = u.uFtAddLightShadowMatrices.value[t];
          if (mObj?.fromArray) mObj.fromArray(tileMatrices[t], 0);
          else if (mObj?.elements) mObj.elements.set(tileMatrices[t]);
          const r = tileRects[t], p = tileParams[t];
          u.uFtAddLightShadowRects.value[t].set(r[0], r[1], r[2], r[3]);
          u.uFtAddLightShadowParams.value[t].set(p[0], p[1], p[2], p[3]);
        }
      }
      for (let s = 0; s < 4; s += 1) {
        const L = activeLights[s];
        if (L) {
          writeFtPbrLocalLightSlot(u, s, {
            ...L,
            shadowTileIndex: L.castShadow && L.baseTile >= 0 ? L.baseTile : -1,
            shadowMode: L.type === 'spot' ? FT_LOCAL_SHADOW_MODES.SPOT_1LAYER : FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER,
          });
        } else {
          writeFtPbrLocalLightSlot(u, s, { intensity: 0, radius: 0 });
        }
      }
      updated += 1;
    }
    return updated;
  }

  function getAtlasTexture() { return renderTarget?.depthTexture || depthTex || fallbackAtlasTex; }

  function getDiagnostics() {
    const base = slotAtlas.getDiagnostics();
    return {
      ...base, atlasTextureUnits: 1, maxShadowSlices: maxTiles, usedShadowSlices: lastUsedSlices,
      droppedShadowLightCount, lightCount: lights.size, lastRenderedTiles,
      staticCacheHitRate: totalTilePasses > 0 ? Number((staticTileCacheSkips / totalTilePasses).toFixed(3)) : 0,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    lights.clear();
    slotAtlas.dispose();
    if (backendCtx.driver) {
      backendCtx.driver.disposeResource(depthOverrideMat);
      backendCtx.driver.disposeResource(renderTarget);
    } else {
      depthOverrideMat?.dispose?.();
      renderTarget?.dispose?.();
    }
    if (depthTex && depthTex !== renderTarget?.depthTexture) depthTex.dispose?.();
  }

  return {
    upsertLight,
    removeLight,
    markSceneDirty() { sceneDirty = true; },
    markLightDirty(id) { const r = lights.get(String(id)); if (r) r.dirty = true; },
    setActiveResolution: (res) => { const r = slotAtlas.setActiveResolution(res); for (const l of lights.values()) l.dirty = true; return r; },
    renderShadowAtlas,
    syncToFtPbrMaterials,
    getAtlasTexture,
    getTileMatrix: (t) => tileMatrices[t],
    getTileRect: (t) => tileRects[t],
    getDiagnostics,
    dispose,
  };
}

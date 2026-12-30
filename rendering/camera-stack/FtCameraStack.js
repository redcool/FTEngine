// FtCameraStack.js — 生产级多相机渲染栈（Base+Overlay / 32-bit CullingMask / 视口裁剪 / 单帧共享 1 次主光 CSM，L2 <=320L）。
// 对标 Unity URP Camera Stack：Base 清色清深+后效，Overlay 仅清深不清色防 1P 武器穿墙；单帧跨 N 相机严格只刷 1 次主光阴影。

import { ALL_LAYERS_MASK, layerIndexToMask } from '../../foundation/render-pipeline/FtLayerRegistry.js';

export const LAYER_WORLD = (1 << 0) >>> 0;
export const LAYER_VIEWMODEL = (1 << 1) >>> 0;
export const LAYER_MINIMAP_ICON = (1 << 2) >>> 0;
export const LAYER_WATER = (1 << 3) >>> 0;
export const LAYER_VFX = (1 << 4) >>> 0;
export const LAYER_UI3D = (1 << 5) >>> 0;
export const FT_CAMERA_LAYERS = Object.freeze({ LAYER_WORLD, LAYER_VIEWMODEL, LAYER_MINIMAP_ICON, LAYER_WATER, LAYER_VFX, LAYER_UI3D, LAYER_ALL: ALL_LAYERS_MASK });
export const FT_CAMERA_TYPES = Object.freeze({ BASE: 'base', OVERLAY: 'overlay' });

const nowMsFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));

/** 规范化归一化视口矩形 { x, y, w, h }（同时兼容 width/height 键名）。 */
export function normalizeViewportRect(vp) {
  const x = clamp01(Number(vp?.x ?? 0)), y = clamp01(Number(vp?.y ?? 0));
  const rawW = vp?.w ?? vp?.width ?? 1, rawH = vp?.h ?? vp?.height ?? 1;
  const w = Math.max(0.01, Math.min(1 - x, Number.isFinite(Number(rawW)) ? Number(rawW) : 1));
  const h = Math.max(0.01, Math.min(1 - y, Number.isFinite(Number(rawH)) ? Number(rawH) : 1));
  return { x, y, w, h };
}

/** 将归一化视口转为像素整数对齐矩形与精确宽高比。 */
export function resolvePixelViewport(vp, canvasWidth = 1280, canvasHeight = 720) {
  const cw = Math.max(1, Math.floor(Number(canvasWidth) || 1280));
  const ch = Math.max(1, Math.floor(Number(canvasHeight) || 720));
  const r = normalizeViewportRect(vp);
  const px = Math.min(cw - 1, Math.max(0, Math.round(r.x * cw)));
  const py = Math.min(ch - 1, Math.max(0, Math.round(r.y * ch)));
  const pw = Math.max(1, Math.min(cw - px, Math.round(r.w * cw)));
  const ph = Math.max(1, Math.min(ch - py, Math.round(r.h * ch)));
  return { px, py, pw, ph, aspect: pw / ph };
}

export function isObjectVisibleToCameraMask(objectMask, cameraMask = ALL_LAYERS_MASK) {
  return (((objectMask >>> 0) & (cameraMask >>> 0)) >>> 0) !== 0;
}

/** 按 32-bit cullingMask 过滤物体或实例化批次数组（支持 Three.js Object3D.layers.mask、layerMask 或 layerIndex）。 */
export function filterItemsByCullingMask(items = [], cameraMask = ALL_LAYERS_MASK) {
  const mask = cameraMask >>> 0;
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (!it) continue;
    const objMask = it.layers && typeof it.layers.mask === 'number'
      ? (it.layers.mask >>> 0)
      : (typeof it.layerMask === 'number' ? (it.layerMask >>> 0) : layerIndexToMask(it.layerIndex ?? 0));
    if (((objMask & mask) >>> 0) !== 0) out.push(it);
  }
  return out;
}

/** 将 32-bit 层掩码写入 Three.js Object3D（可选递归子节点）。 */
export function applyCullingMaskToObject(obj, layerMask, recursive = true) {
  if (!obj) return;
  const mask = (layerMask >>> 0) || LAYER_WORLD;
  const assign = (node) => {
    if (node.layers && typeof node.layers.mask === 'number') node.layers.mask = mask;
    if (node.userData && typeof node.userData === 'object') node.userData.ftLayerMask = mask;
  };
  if (recursive && typeof obj.traverse === 'function') obj.traverse(assign);
  else assign(obj);
}

/** 创建生产级多相机渲染栈（支持 Base+Overlay 堆叠、32-bit CullingMask、PiP 低频 RT 与单帧单次共享主光 CSM）。 */
export function createFtRenderCameraStack({ sharedShadowUpdater = null, shareMainLightCsm = true } = {}) {
  const entries = new Map(), listeners = new Set();
  let seqCounter = 1, frameIndex = 0, disposed = false;
  let lastTelemetry = {
    frameIndex: 0, csmPassesThisFrame: 0, savedShadowPassesThisFrame: 0,
    camerasRenderedThisFrame: 0, baseCamerasRendered: 0, overlayCamerasRendered: 0,
    pipRenderedThisFrame: 0, pipSkippedThisFrame: 0, executedOrder: [], totalFrameMs: 0,
  };

  function emit(reason, cameraId = null) {
    const cameras = listCameras();
    for (const fn of listeners) {
      try { fn({ reason, cameraId, cameras }); } catch (err) { console.debug?.('[FtCameraStack] listener:', err?.message || err); }
    }
  }

  function addCamera({
    id, label = '', type = FT_CAMERA_TYPES.BASE, camera = null, priority = 0, order = null, enabled = true,
    cullingMask = ALL_LAYERS_MASK, viewport = { x: 0, y: 0, w: 1, h: 1 }, clearColor = null, clearDepth = null,
    clearStencil = false, postProcessPass = null, renderTarget = null, pipTargetId = null, mirrorX = false, customRender = null,
  } = {}) {
    if (disposed) throw new Error('FtCameraStack 已销毁');
    const camId = String(id || '').trim();
    if (!camId) throw new Error('FtCameraStack.addCamera: 需要非空 id');
    const camType = type === FT_CAMERA_TYPES.OVERLAY ? FT_CAMERA_TYPES.OVERLAY : FT_CAMERA_TYPES.BASE;
    const prio = Number.isFinite(Number(order ?? priority)) ? Number(order ?? priority) : 0;
    const rec = {
      id: camId, label: String(label || camId), type: camType, camera, priority: prio, enabled: Boolean(enabled),
      cullingMask: (cullingMask >>> 0), viewport: normalizeViewportRect(viewport),
      clearColor: clearColor !== null ? Boolean(clearColor) : camType === FT_CAMERA_TYPES.BASE,
      clearDepth: clearDepth !== null ? Boolean(clearDepth) : true, clearStencil: Boolean(clearStencil),
      postProcessPass: typeof postProcessPass === 'function' ? postProcessPass : null,
      renderTarget: renderTarget || null, pipTargetId: pipTargetId ? String(pipTargetId) : null,
      mirrorX: Boolean(mirrorX), customRender: typeof customRender === 'function' ? customRender : null, sequence: seqCounter++,
    };
    entries.set(camId, rec); emit('add', camId);
    return rec;
  }

  function updateCamera(id, patch = {}) {
    const rec = entries.get(String(id || ''));
    if (!rec || !patch || typeof patch !== 'object') return null;
    if (patch.label !== undefined) rec.label = String(patch.label);
    if (patch.type !== undefined) {
      rec.type = patch.type === FT_CAMERA_TYPES.OVERLAY ? FT_CAMERA_TYPES.OVERLAY : FT_CAMERA_TYPES.BASE;
      if (patch.clearColor === undefined) rec.clearColor = rec.type === FT_CAMERA_TYPES.BASE;
    }
    if (patch.camera !== undefined) rec.camera = patch.camera;
    if (patch.order !== undefined || patch.priority !== undefined) { const p = Number(patch.order ?? patch.priority); if (Number.isFinite(p)) rec.priority = p; }
    if (patch.enabled !== undefined) rec.enabled = Boolean(patch.enabled);
    if (patch.cullingMask !== undefined) rec.cullingMask = (patch.cullingMask >>> 0);
    if (patch.viewport !== undefined) rec.viewport = normalizeViewportRect(patch.viewport);
    if (patch.clearColor !== undefined) rec.clearColor = Boolean(patch.clearColor);
    if (patch.clearDepth !== undefined) rec.clearDepth = Boolean(patch.clearDepth);
    if (patch.clearStencil !== undefined) rec.clearStencil = Boolean(patch.clearStencil);
    if (patch.postProcessPass !== undefined) rec.postProcessPass = typeof patch.postProcessPass === 'function' ? patch.postProcessPass : null;
    if (patch.renderTarget !== undefined) rec.renderTarget = patch.renderTarget;
    if (patch.pipTargetId !== undefined) rec.pipTargetId = patch.pipTargetId ? String(patch.pipTargetId) : null;
    if (patch.mirrorX !== undefined) rec.mirrorX = Boolean(patch.mirrorX);
    if (patch.customRender !== undefined) rec.customRender = typeof patch.customRender === 'function' ? patch.customRender : null;
    emit('update', rec.id);
    return rec;
  }

  function removeCamera(id) {
    const ok = entries.delete(String(id || ''));
    if (ok) emit('remove', String(id));
    return ok;
  }

  function listCameras({ onlyEnabled = false } = {}) {
    return Array.from(entries.values())
      .filter((c) => !onlyEnabled || c.enabled)
      .sort((a, b) => (a.priority - b.priority) || (a.sequence - b.sequence));
  }

  /** 执行单帧多相机栈渲染：严格按 priority 排序，共享单次主光 CSM 阴影并尊重 PiP 降频节流。 */
  function renderFrame({
    renderer = null, scene = null, canvasWidth = 1280, canvasHeight = 720, dtSec = 0.016,
    nowMs = nowMsFn(), pipPool = null, csmShadowSystem = null, onBeforeCamera = null, onAfterCamera = null,
  } = {}) {
    if (disposed) return lastTelemetry;
    const t0 = nowMsFn();
    frameIndex += 1;
    const active = listCameras({ onlyEnabled: true });
    let csmPassesThisFrame = 0, camerasRenderedThisFrame = 0, baseCamerasRendered = 0, overlayCamerasRendered = 0;
    let pipRenderedThisFrame = 0, pipSkippedThisFrame = 0, shadowConsumed = false;
    const executedOrder = [];

    const prevAutoClear = renderer ? renderer.autoClear : true;
    const prevShadowAuto = renderer?.shadowMap ? renderer.shadowMap.autoUpdate : false;
    const hasShadowMap = Boolean(renderer?.shadowMap?.enabled);

    if (active.length > 0 && shareMainLightCsm) {
      if (typeof sharedShadowUpdater === 'function') {
        sharedShadowUpdater({ frameIndex, dtSec, nowMs, primaryCamera: active[0], cameras: active });
        csmPassesThisFrame = 1; shadowConsumed = true;
      } else if (csmShadowSystem && typeof csmShadowSystem.update === 'function') {
        csmShadowSystem.update({ camera: active[0].camera, dtSec, nowMs });
        csmPassesThisFrame = 1; shadowConsumed = true;
      }
    }

    try {
      if (renderer) renderer.autoClear = false;
      if (renderer?.shadowMap && shareMainLightCsm && hasShadowMap) {
        renderer.shadowMap.autoUpdate = false;
        renderer.shadowMap.needsUpdate = !shadowConsumed;
      }
      for (let i = 0; i < active.length; i += 1) {
        const entry = active[i];
        const isPip = Boolean(entry.pipTargetId && pipPool);
        let boundTarget = entry.renderTarget || null, targetW = canvasWidth, targetH = canvasHeight;

        if (isPip) {
          if (!pipPool.shouldRenderTarget(entry.pipTargetId, nowMs)) { pipSkippedThisFrame += 1; continue; }
          const pipRec = pipPool.getTarget(entry.pipTargetId);
          if (!pipRec) continue;
          boundTarget = pipRec.renderTarget; targetW = pipRec.width; targetH = pipRec.height;
        }

        const vp = isPip ? { px: 0, py: 0, pw: targetW, ph: targetH, aspect: targetW / Math.max(1, targetH) }
          : resolvePixelViewport(entry.viewport, canvasWidth, canvasHeight);
        const cam = entry.camera;
        const prevMask = cam?.layers && typeof cam.layers.mask === 'number' ? cam.layers.mask : null;

        if (cam) {
          if (cam.layers && typeof cam.layers.mask === 'number') cam.layers.mask = entry.cullingMask >>> 0;
          if ('aspect' in cam && !cam.isOrthographicCamera && Math.abs((cam.aspect || 0) - vp.aspect) > 1e-4) {
            cam.aspect = vp.aspect; cam.updateProjectionMatrix?.();
          }
        }

        const camT0 = nowMsFn();
        onBeforeCamera?.({ entry, viewport: vp, isPip, frameIndex });

        let renderedShadowHere = false;
        if (renderer?.shadowMap && shareMainLightCsm && hasShadowMap) {
          if (!entry.customRender && !shadowConsumed && entry.type === FT_CAMERA_TYPES.BASE) {
            renderer.shadowMap.needsUpdate = true; shadowConsumed = true; csmPassesThisFrame = 1; renderedShadowHere = true;
          } else renderer.shadowMap.needsUpdate = false;
        }

        if (entry.customRender) {
          entry.customRender({ entry, renderer, scene, camera: cam, viewport: vp, renderTarget: boundTarget, isPip, frameIndex });
        } else if (renderer && scene && cam) {
          renderer.setRenderTarget?.(boundTarget);
          renderer.setViewport?.(vp.px, vp.py, vp.pw, vp.ph);
          renderer.setScissor?.(vp.px, vp.py, vp.pw, vp.ph);
          renderer.setScissorTest?.(!isPip);
          if (entry.clearColor || entry.clearDepth || entry.clearStencil) renderer.clear?.(entry.clearColor, entry.clearDepth, entry.clearStencil);
          renderer.render(scene, cam);
          if (entry.type === FT_CAMERA_TYPES.BASE && entry.postProcessPass) {
            entry.postProcessPass({ entry, renderer, scene, camera: cam, viewport: vp, renderTarget: boundTarget });
          }
        }

        const camMs = nowMsFn() - camT0;
        if (isPip) { pipPool.markRendered(entry.pipTargetId, nowMs, camMs); pipRenderedThisFrame += 1; }
        if (prevMask !== null && cam?.layers) cam.layers.mask = prevMask;
        onAfterCamera?.({ entry, viewport: vp, isPip, renderedShadowHere, elapsedMs: camMs, frameIndex });

        camerasRenderedThisFrame += 1;
        if (entry.type === FT_CAMERA_TYPES.OVERLAY) overlayCamerasRendered += 1; else baseCamerasRendered += 1;
        executedOrder.push({ id: entry.id, type: entry.type, priority: entry.priority, cullingMask: entry.cullingMask, clearColor: entry.clearColor, clearDepth: entry.clearDepth, viewport: vp, isPip });
      }
    } finally {
      if (renderer) {
        renderer.setRenderTarget?.(null); renderer.setScissorTest?.(false); renderer.autoClear = prevAutoClear;
        if (renderer.shadowMap && shareMainLightCsm && hasShadowMap) { renderer.shadowMap.autoUpdate = prevShadowAuto; renderer.shadowMap.needsUpdate = false; }
      }
    }

    lastTelemetry = {
      frameIndex, csmPassesThisFrame,
      savedShadowPassesThisFrame: csmPassesThisFrame > 0 ? Math.max(0, camerasRenderedThisFrame - csmPassesThisFrame) : 0,
      camerasRenderedThisFrame, baseCamerasRendered, overlayCamerasRendered,
      pipRenderedThisFrame, pipSkippedThisFrame, executedOrder, totalFrameMs: Number((nowMsFn() - t0).toFixed(3)),
    };
    return lastTelemetry;
  }

  function dispose() { if (disposed) return; disposed = true; entries.clear(); listeners.clear(); }

  return {
    addCamera, removeCamera, updateCamera,
    getCamera: (id) => entries.get(String(id || '')) || null,
    setCameraEnabled: (id, flag) => updateCamera(id, { enabled: Boolean(flag) }),
    setCameraCullingMask: (id, mask) => updateCamera(id, { cullingMask: mask }),
    setCameraViewport: (id, vp) => updateCamera(id, { viewport: vp }),
    listCameras, renderFrame, getTelemetry: () => lastTelemetry,
    onChange: (fn) => { if (typeof fn !== 'function') return () => {}; listeners.add(fn); return () => listeners.delete(fn); },
    get isDisposed() { return disposed; }, dispose,
  };
}

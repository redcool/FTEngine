// FtShowcaseHost.js — 全站统一 Demo 场景托管底座（真60Hz护温帧循环 + DPR<=1.5 + FT-VM相机 + 双栈物体点选/高亮/浮卡/F聚焦 · <=320L）。
// 仅服务于 examples/* 展示页与联调台，绝不侵入引擎 L0~L3 运行时与 --release 发包产物。

import { createFtUncappedFrameLoop, FT_LOOP_MODES, FT_THERMAL_PACING_MODES } from '../../foundation/render-pipeline/FtUncappedFrameLoop.js';
import { bindFtShowcaseCamera } from './FtShowcaseCameraBinder.js';
import { createFtShowcaseObjectPicker } from './FtShowcaseObjectPicker.js';
import { createFtShowcaseSelectionHud } from './FtShowcaseSelectionHud.js';
import { createFtShowcaseControlBar } from './FtShowcaseControlBar.js';
import { createFtShowcaseHelpModal } from './FtShowcaseHelpModal.js';
import { isEditableElement } from '../../world/camera/FlyCameraPoseMath.js';

export { FT_LOOP_MODES, FT_THERMAL_PACING_MODES };

export const FT_UI_BLOCK_SELECTOR = '[data-ft-ui-block="1"], [data-ft-panel], [data-ft-panel-frame="1"], .ft-panel, .ft-pframe, .ft-v1170-topbar, .ft-v1170-hotspots, .ft-v1170-flame-modal, [data-ft-runtime-hud-panel="1"], [data-ft-timeline-panel="1"], #hud';

/** 判断指针/滚轮事件是否命中任意 FT UI / HUD / 编辑器面板（支持 target.closest + document.elementsFromPoint 双重防漏）。 */
export function isEventInsideFtUi(event, doc = null) {
  if (!event) return false;
  const tgt = event.target;
  if (tgt && typeof tgt.closest === 'function' && tgt.closest(FT_UI_BLOCK_SELECTOR)) return true;
  const d = doc || tgt?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (d && typeof d.elementsFromPoint === 'function' && typeof event.clientX === 'number' && Number.isFinite(event.clientX) && typeof event.clientY === 'number' && Number.isFinite(event.clientY)) {
    const stack = d.elementsFromPoint(event.clientX, event.clientY);
    if (Array.isArray(stack)) {
      for (const el of stack) {
        if (el && typeof el.closest === 'function' && el.closest(FT_UI_BLOCK_SELECTOR)) return true;
      }
    }
  }
  return false;
}

function resolveInitialPacing(win, explicitPacing) {
  const search = String(win?.location?.search || '');
  if (search) {
    const params = new URLSearchParams(search);
    if (params.get('uncapped') === '1' || params.get('vsync') === '0') return FT_THERMAL_PACING_MODES.UNCAPPED;
    if (params.get('fps') === '120' || params.get('pacing') === 'paced_120') return FT_THERMAL_PACING_MODES.PACED_120;
    if (params.get('pacing') === 'vsync_60') return FT_THERMAL_PACING_MODES.VSYNC_60;
  }
  return explicitPacing || FT_THERMAL_PACING_MODES.VSYNC_60;
}

/** 创建全站统一 Demo 场景控制与护温托管实例。 */
export function createFtShowcaseHost({
  canvas = null, windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  docObj = null, container = null, THREE = null, renderer = null, scene = null, camera = null,
  getScene = null, getCamera = null, cameraMode = 'ft_vm', cameraOptions = {}, autoUpdateCamera = true,
  pickingMode = 'auto', canPick = null, pickTargets = null, ignorePredicate = null, pickProvider = null, getPickables = null,
  getViewportRect = null, fovDeg = 55, dragThresholdPx = 5, onSelectionChange = null, maxDpr = 1.5,
  autoResizeThree = true, initialResize = true, onResize = null, loopMode = null, thermalPacing = null,
  canPumpMore = null, getCompletedGpuFrames = null, presentIntervalMs = 15.5, maxPumpBurst = 4,
  onFrame = null, onPresent = null, onUiOverlay = null, onStats1s = null, onPacingChange = null,
  mountUi = true, showControlBar = true, showSelectionHud = true, showHelpButton = true, helpInfo = null,
  blockNativeContextMenu = true, onContextShortPress = null, controlBarBottomPx = 10,
  selectionHudBottomPx = 54, selectionHudTopPx = null, autoStart = true,
  nowFn = undefined, rafFn = undefined, cancelRafFn = undefined,
} = {}) {
  const doc = docObj || windowObj?.document || canvas?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const resolvedCanvas = canvas || renderer?.domElement || doc?.querySelector?.('canvas') || null;
  const uiParent = container || doc?.body || null;
  const initPacing = resolveInitialPacing(windowObj, thermalPacing);
  const resolvedLoopMode = loopMode || (renderer ? FT_LOOP_MODES.CHANNEL_UNCAPPED : FT_LOOP_MODES.OFFSCREEN_PUMP);
  let disposed = false, resizeRafId = 0, picker = null, camBinder = null, selectionHud = null, controlBar = null, helpModal = null, loop = null;

  function getClampedDpr() {
    return Math.min(Math.max(1, Number(windowObj?.devicePixelRatio) || 1), Math.max(1, Number(maxDpr) || 1.5));
  }

  function performResize() {
    if (disposed) return { width: 1280, height: 720, dpr: 1, aspect: 16 / 9 };
    const dpr = getClampedDpr();
    const w = Math.max(1, Math.floor(Number(windowObj?.innerWidth || resolvedCanvas?.clientWidth || resolvedCanvas?.width) || 1280));
    const h = Math.max(1, Math.floor(Number(windowObj?.innerHeight || resolvedCanvas?.clientHeight || resolvedCanvas?.height) || 720));
    const aspect = w / Math.max(1, h);
    const activeCam = typeof getCamera === 'function' ? getCamera() : camera;
    if (autoResizeThree && renderer) { renderer.setPixelRatio?.(dpr); renderer.setSize?.(w, h, false); }
    if (autoResizeThree && activeCam && !activeCam.isOrthographicCamera && 'aspect' in activeCam) {
      activeCam.aspect = aspect;
      activeCam.updateProjectionMatrix?.();
    }
    const info = { width: w, height: h, dpr, aspect };
    onResize?.(info);
    picker?.updateOverlay?.();
    return info;
  }

  const onCanvasUiShield = (e) => {
    if (!disposed && isEventInsideFtUi(e, doc)) e?.stopImmediatePropagation?.();
  };
  if (resolvedCanvas && typeof resolvedCanvas.addEventListener === 'function') {
    resolvedCanvas.addEventListener('pointerdown', onCanvasUiShield, true);
    resolvedCanvas.addEventListener('mousedown', onCanvasUiShield, true);
    resolvedCanvas.addEventListener('wheel', onCanvasUiShield, true);
  }

  const userGetFocusTarget = cameraOptions?.getFocusTarget || null;
  if (cameraMode === 'ft_vm') {
    camBinder = bindFtShowcaseCamera({
      ...cameraOptions, domElement: resolvedCanvas, windowObj, camera, showHintBadge: false, nowFn,
      getFocusTarget: () => {
        const sel = picker?.getSelected?.();
        if (sel && Array.isArray(sel.position)) {
          const r = Math.max(0.6, Number(sel.radius) || 1.8);
          return { target: sel.position, distance: Math.max(2.6, Math.min(320, r * 3.1)) };
        }
        return typeof userGetFocusTarget === 'function' ? userGetFocusTarget() : null;
      },
    });
  }

  const focusSelected = () => (camBinder ? camBinder.focus(null, null, 0.26) : null);

  if (pickingMode !== 'disabled') {
    const resolvedFov = Number(cameraOptions?.fovDeg || fovDeg) || 55;
    picker = createFtShowcaseObjectPicker({
      canvas: resolvedCanvas, doc, overlayParent: uiParent, mountOverlay: Boolean(mountUi),
      THREE, scene, camera, getScene, getCamera, pickTargets, ignorePredicate, getViewportRect, fovDeg: resolvedFov,
      getCameraBasis: cameraOptions?.getCameraBasis || (camBinder && !camera ? (aspect) => ({ ...camBinder.getState(), fovDeg: resolvedFov, aspect }) : null),
      pickProvider, getPickables,
      onSelectionChange: (sel) => { selectionHud?.update(sel); controlBar?.updateSelection(sel); onSelectionChange?.(sel); },
    });
  }

  if (mountUi && showSelectionHud && pickingMode !== 'disabled') {
    selectionHud = createFtShowcaseSelectionHud({
      doc, parent: uiParent, bottomPx: selectionHudBottomPx, topPx: selectionHudTopPx,
      onFocus: focusSelected, onClear: () => picker?.clearSelection(),
    });
  }

  function applyThermalPacing(nextMode, emitCallback = true) {
    loop?.setThermalPacing(nextMode);
    const active = loop?.getThermalPacing() || nextMode;
    controlBar?.setPacing(active);
    if (emitCallback) onPacingChange?.(active);
    return active;
  }

  if (mountUi && showControlBar) {
    controlBar = createFtShowcaseControlBar({
      doc, parent: uiParent, bottomPx: controlBarBottomPx, cameraMode,
      pickingEnabled: pickingMode !== 'disabled', initialPacing: initPacing,
      onPacingChange: (m) => applyThermalPacing(m, true), onFocusSelected: focusSelected,
    });
  }
  if (mountUi && showHelpButton) {
    helpModal = createFtShowcaseHelpModal({
      doc, windowObj, parent: uiParent, cameraMode, helpInfo, bottomPx: controlBarBottomPx, rightPx: 14,
    });
  }

  let ptrDown = null, rmbDown = null;
  const onNativeContextMenu = (e) => {
    if (!disposed && blockNativeContextMenu && e && !isEditableElement(e.target) && !isEventInsideFtUi(e, doc)) e.preventDefault?.();
  };
  const onRmbDown = (e) => {
    if (disposed || !onContextShortPress || e?.button !== 2 || isEditableElement(e.target) || isEventInsideFtUi(e, doc)) { rmbDown = null; return; }
    rmbDown = { x: Number(e.clientX) || 0, y: Number(e.clientY) || 0, moved: false };
  };
  const onRmbMove = (e) => {
    if (rmbDown && !rmbDown.moved && Math.hypot((Number(e.clientX) || 0) - rmbDown.x, (Number(e.clientY) || 0) - rmbDown.y) > dragThresholdPx) rmbDown.moved = true;
  };
  const onRmbUp = (e) => {
    if (!rmbDown || e?.button !== 2) return;
    const snap = rmbDown; rmbDown = null;
    if (!disposed && !snap.moved && !isEventInsideFtUi(e, doc) && typeof onContextShortPress === 'function' && Math.hypot((Number(e.clientX) || 0) - snap.x, (Number(e.clientY) || 0) - snap.y) <= dragThresholdPx) {
      onContextShortPress({ clientX: Number(e.clientX) || 0, clientY: Number(e.clientY) || 0, event: e, selected: picker?.getSelected?.() || null });
    }
  };
  const onPointerDown = (e) => {
    if (disposed || !picker || isEventInsideFtUi(e, doc)) { ptrDown = null; return; }
    if (typeof canPick === 'function' && !canPick(e)) { ptrDown = null; return; }
    if (ptrDown && ptrDown.id !== e.pointerId) { ptrDown.valid = false; return; }
    const isBareLeft = (e.button ?? 0) === 0 && !e.altKey && !e.ctrlKey && !e.metaKey;
    ptrDown = { id: e.pointerId ?? 0, x: Number(e.clientX) || 0, y: Number(e.clientY) || 0, valid: isBareLeft };
  };
  const onPointerMove = (e) => {
    if (ptrDown?.valid && Math.hypot((Number(e.clientX) || 0) - ptrDown.x, (Number(e.clientY) || 0) - ptrDown.y) > dragThresholdPx) ptrDown.valid = false;
  };
  const onPointerUp = (e) => {
    if (!ptrDown) return;
    const snap = ptrDown; ptrDown = null;
    if (disposed || !picker || !snap.valid || (e.button ?? 0) !== 0 || e.altKey || isEventInsideFtUi(e, doc)) return;
    if (typeof canPick === 'function' && !canPick(e)) return;
    if (Math.hypot((Number(e.clientX) || 0) - snap.x, (Number(e.clientY) || 0) - snap.y) <= dragThresholdPx) {
      picker.pickAtClientPoint(Number(e.clientX) || 0, Number(e.clientY) || 0);
    }
  };
  const onKeyDownEsc = (e) => {
    if (disposed || !picker || !e || e.code !== 'Escape') return;
    if (!isEditableElement(e.target) && !isEditableElement(doc?.activeElement) && picker.getSelected()) picker.clearSelection();
  };
  const onWinResize = () => {
    if (disposed) return;
    if (typeof windowObj?.requestAnimationFrame === 'function') {
      if (!resizeRafId) resizeRafId = windowObj.requestAnimationFrame(() => { resizeRafId = 0; performResize(); });
    } else performResize();
  };

  if (resolvedCanvas && pickingMode !== 'disabled' && typeof resolvedCanvas.addEventListener === 'function') {
    resolvedCanvas.addEventListener('pointerdown', onPointerDown);
    resolvedCanvas.addEventListener('pointermove', onPointerMove);
    resolvedCanvas.addEventListener('pointerup', onPointerUp);
  }
  if (windowObj && typeof windowObj.addEventListener === 'function') {
    windowObj.addEventListener('keydown', onKeyDownEsc);
    windowObj.addEventListener('resize', onWinResize);
    windowObj.addEventListener('contextmenu', onNativeContextMenu);
    if (onContextShortPress) {
      windowObj.addEventListener('pointerdown', onRmbDown);
      windowObj.addEventListener('pointermove', onRmbMove);
      windowObj.addEventListener('pointerup', onRmbUp);
    }
  }

  if (initialResize) performResize();

  loop = createFtUncappedFrameLoop({
    mode: resolvedLoopMode, thermalPacing: initPacing, presentIntervalMs, maxPumpBurst,
    canPumpMore, getCompletedGpuFrames, docObj: doc, nowFn, rafFn, cancelRafFn,
    onRenderFrame: (dt, now, meta) => {
      if (disposed) return false;
      const camState = (autoUpdateCamera && camBinder) ? camBinder.update(dt) : (camBinder?.getState?.() || null);
      const res = typeof onFrame === 'function' ? onFrame(dt, now, { ...meta, camState, selected: picker?.getSelected?.() || null, host: api }) : true;
      if (!loop?.isUncapped?.()) picker?.updateOverlay?.();
      return res;
    },
    onPresent,
    onUiOverlay: (now) => { picker?.updateOverlay?.(); onUiOverlay?.(now); },
    onStats1s: (stats) => {
      controlBar?.updateStats(stats);
      if (windowObj?.parent && windowObj.parent !== windowObj && typeof windowObj.parent.postMessage === 'function') {
        try {
          windowObj.parent.postMessage({ type: 'ft_demo_fps', fps: Math.round(stats.fps), frameMs: stats.frameMs, thermalPacing: stats.thermalPacing }, '*');
        } catch (err) { console.debug?.('[ShowcaseHost] postMessage:', err?.message || err); }
      }
      onStats1s?.(stats);
    },
  });

  const api = {
    loop, camBinder, picker, selectionHud, controlBar, helpModal,
    start: () => loop.start(), stop: () => loop.stop(), resize: performResize, getDpr: getClampedDpr,
    notifyGpuFrameDone: () => loop.notifyGpuFrameDone(), setPumpPaused: (f) => loop.setPumpPaused(f),
    setThermalPacing: (m) => applyThermalPacing(m, true), getThermalPacing: () => loop.getThermalPacing(),
    setUncapped: (flag) => applyThermalPacing(flag ? FT_THERMAL_PACING_MODES.UNCAPPED : FT_THERMAL_PACING_MODES.VSYNC_60, true),
    isUncapped: () => loop.isUncapped(), getStats: () => loop.getStats(),
    pickAtClientPoint: (x, y) => picker?.pickAtClientPoint(x, y) || null,
    getSelected: () => picker?.getSelected() || null, setSelected: (it) => picker?.setSelected(it) || null,
    clearSelection: () => picker?.clearSelection(), focusSelected,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (resizeRafId && typeof windowObj?.cancelAnimationFrame === 'function') windowObj.cancelAnimationFrame(resizeRafId);
      if (resolvedCanvas && typeof resolvedCanvas.removeEventListener === 'function') {
        resolvedCanvas.removeEventListener('pointerdown', onCanvasUiShield, true);
        resolvedCanvas.removeEventListener('mousedown', onCanvasUiShield, true);
        resolvedCanvas.removeEventListener('wheel', onCanvasUiShield, true);
        resolvedCanvas.removeEventListener('pointerdown', onPointerDown);
        resolvedCanvas.removeEventListener('pointermove', onPointerMove);
        resolvedCanvas.removeEventListener('pointerup', onPointerUp);
      }
      if (windowObj && typeof windowObj.removeEventListener === 'function') {
        windowObj.removeEventListener('keydown', onKeyDownEsc);
        windowObj.removeEventListener('resize', onWinResize);
        windowObj.removeEventListener('contextmenu', onNativeContextMenu);
        if (onContextShortPress) {
          windowObj.removeEventListener('pointerdown', onRmbDown);
          windowObj.removeEventListener('pointermove', onRmbMove);
          windowObj.removeEventListener('pointerup', onRmbUp);
        }
      }
      loop.dispose(); picker?.dispose(); selectionHud?.dispose(); controlBar?.dispose(); helpModal?.dispose(); camBinder?.dispose();
      if (windowObj && windowObj.__FT_SHOWCASE_HOST__ === api) delete windowObj.__FT_SHOWCASE_HOST__;
    },
    get isDisposed() { return disposed; },
  };

  if (windowObj && typeof windowObj === 'object') windowObj.__FT_SHOWCASE_HOST__ = api;
  if (autoStart) loop.start();
  return api;
}

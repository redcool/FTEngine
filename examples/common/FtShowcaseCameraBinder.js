// FtShowcaseCameraBinder.js — 全景展示台统一 FT-VM 相机操控绑定助手（WebGPU / Three.js 双栈零胶水 · <=220L）。
// 统一操作规范：Alt+左键 环绕 · Alt+右键 缩放 · 中键 平移 · 右键+WASD/QE 飞行 · 滚轮 推进 · F 聚焦（裸左键 100% 留给拾取/Gizmo/业务点击）。

import { createFlyCameraController } from '../../world/camera/FlyCameraController.js';
import { isEditableElement, clamp } from '../../world/camera/FlyCameraPoseMath.js';

export const FT_SHOWCASE_CAMERA_HINT_TEXT =
  'Alt+左键 环绕 · Alt+右键 缩放 · 中键 平移 · 右键+WASD/QE 飞行 · 滚轮 推进 · F 聚焦';

function inferInitialEyeAndTarget(camera, explicitEye, explicitTarget, fallbackDist) {
  const eye = Array.isArray(explicitEye) && explicitEye.length >= 3
    ? [Number(explicitEye[0]) || 0, Number(explicitEye[1]) || 0, Number(explicitEye[2]) || 0]
    : (camera?.position ? [Number(camera.position.x) || 0, Number(camera.position.y) || 0, Number(camera.position.z) || 0] : [0, 6, 18]);
  let target = Array.isArray(explicitTarget) && explicitTarget.length >= 3
    ? [Number(explicitTarget[0]) || 0, Number(explicitTarget[1]) || 0, Number(explicitTarget[2]) || 0]
    : null;
  if (!target && camera) {
    camera.updateMatrixWorld?.(true);
    const e = camera.matrixWorld?.elements;
    const d = Math.max(1.5, Number(fallbackDist) || Math.hypot(eye[0], eye[1], eye[2]) || 12);
    if (e && e.length >= 16) target = [eye[0] - e[8] * d, eye[1] - e[9] * d, eye[2] - e[10] * d];
  }
  return { eye, target: target || [0, 1, 0] };
}

function mountShortcutHintBadge(doc, container, bottomPx) {
  if (!doc || typeof doc.createElement !== 'function' || !container) return null;
  const existing = typeof doc.querySelector === 'function' ? doc.querySelector('[data-ft-showcase-cam-hud="1"]') : null;
  if (existing) existing.remove?.();
  const posMode = (doc.body && container !== doc.body) ? 'absolute' : 'fixed';

  const bar = doc.createElement('div');
  bar.dataset.ftShowcaseCamHud = '1';
  bar.style.cssText = `position:${posMode};bottom:${Math.max(4, Number(bottomPx) || 10)}px;left:50%;transform:translateX(-50%);z-index:1200;display:inline-flex;align-items:center;gap:8px;padding:4px 11px;border-radius:999px;background:rgba(10,16,29,0.78);border:1px solid rgba(56,189,248,0.36);box-shadow:0 6px 20px rgba(0,0,0,0.42);backdrop-filter:blur(6px);color:#cbd5e1;font:11px/1.35 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;white-space:nowrap;pointer-events:auto;user-select:none;`;
  const tag = doc.createElement('span');
  tag.style.cssText = 'color:#38bdf8;font-weight:700;';
  tag.textContent = '🎥 FT-VM 相机';
  const txt = doc.createElement('span');
  txt.textContent = FT_SHOWCASE_CAMERA_HINT_TEXT;
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.title = '关闭快捷键提示';
  closeBtn.setAttribute('aria-label', '关闭快捷键提示');
  closeBtn.style.cssText = 'border:none;background:rgba(148,163,184,0.16);color:#94a3b8;border-radius:999px;width:17px;height:17px;line-height:15px;text-align:center;padding:0;cursor:pointer;font-size:10px;';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => { bar.style.display = 'none'; });
  bar.appendChild(tag);
  bar.appendChild(txt);
  bar.appendChild(closeBtn);
  container.appendChild(bar);
  return bar;
}

/** 一键为观察型展示页绑定统一 FT-VM FlyCameraController（同时兼容 Three.js Camera 与原生 WebGPU 矩阵回调）。 */
export function bindFtShowcaseCamera({
  domElement = null,
  windowObj = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  camera = null,
  eye = null,
  target = null,
  focusTarget = null,
  focusDistance = null,
  getFocusTarget = null,
  onApplyPose = null,
  isKeyboardFlyAllowed = null,
  isActive = null,
  moveSpeed = 24,
  minSpeed = 1.2,
  maxSpeed = 600,
  lookSensitivity = 0.0038,
  wheelDollyScale = 0.012,
  autoOrbit = false,
  autoOrbitSpeed = 0.14,
  onUserInteract = null,
  showHintBadge = true,
  hintContainer = null,
  hintBottomPx = 10,
  nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  const doc = windowObj?.document || domElement?.ownerDocument || null;
  const resolvedDom = domElement || doc?.querySelector?.('canvas') || null;
  const initPose = inferInitialEyeAndTarget(camera, eye, target, focusDistance);
  const initDist = clamp(
    Number(focusDistance) || Math.hypot(initPose.eye[0] - initPose.target[0], initPose.eye[1] - initPose.target[1], initPose.eye[2] - initPose.target[2]) || 12,
    1.8, 420
  );
  let defaultFocusPt = Array.isArray(focusTarget) && focusTarget.length >= 3
    ? [Number(focusTarget[0]) || 0, Number(focusTarget[1]) || 0, Number(focusTarget[2]) || 0]
    : [...initPose.target];
  let defaultFocusDist = initDist;
  let lastTickMs = nowFn();
  let inInternalApply = false;
  let lastCamPos = [...initPose.eye];
  let disposed = false;

  let flyCam = null;
  flyCam = createFlyCameraController({
    domElement: resolvedDom, windowObj, position: initPose.eye,
    moveSpeed, minSpeed, maxSpeed, lookSensitivity, wheelDollyScale, autoOrbit, autoOrbitSpeed,
    editorInputMode: 'unity_ue',
    isKeyboardFlyAllowed: () => {
      if (typeof isActive === 'function' && !isActive()) return false;
      return typeof isKeyboardFlyAllowed === 'function' ? Boolean(isKeyboardFlyAllowed(flyCam)) : true;
    },
    onUserInteract,
  });
  flyCam.lookAt(initPose.eye, initPose.target);

  function recordCameraSnapshot() {
    if (camera?.position) lastCamPos = [Number(camera.position.x) || 0, Number(camera.position.y) || 0, Number(camera.position.z) || 0];
  }

  function emitPose(st = flyCam.getState()) {
    inInternalApply = true;
    try {
      if (camera) { flyCam.applyToCamera(camera); recordCameraSnapshot(); }
      if (typeof onApplyPose === 'function') {
        const r = Math.max(1.0, Math.hypot(st.position[0] - st.orbitPivot[0], st.position[1] - st.orbitPivot[1], st.position[2] - st.orbitPivot[2]));
        onApplyPose({ ...st, target: [st.position[0] + st.forward[0] * r, st.position[1] + st.forward[1] * r, st.position[2] + st.forward[2] * r] });
      }
    } finally { inInternalApply = false; }
    return st;
  }
  emitPose();

  // 自动接管外部相机视角预设（如演示页按钮直接调 camera.position.set + camera.lookAt）防次帧弹回
  const origLookAt = camera && typeof camera.lookAt === 'function' ? camera.lookAt : null;
  function wrappedFtLookAt(x, y, z) {
    origLookAt.call(this, x, y, z);
    if (inInternalApply || disposed || !camera?.position) return;
    const tgt = (x && typeof x === 'object') ? [Number(x.x) || 0, Number(x.y) || 0, Number(x.z) || 0] : [Number(x) || 0, Number(y) || 0, Number(z) || 0];
    const curEye = [Number(camera.position.x) || 0, Number(camera.position.y) || 0, Number(camera.position.z) || 0];
    defaultFocusPt = [...tgt];
    defaultFocusDist = clamp(Math.hypot(curEye[0] - tgt[0], curEye[1] - tgt[1], curEye[2] - tgt[2]), 1.8, 420);
    flyCam.lookAt(curEye, tgt);
    emitPose();
  }
  if (camera && origLookAt) camera.lookAt = wrappedFtLookAt;

  function focus(overrideTarget = null, overrideDistance = null, durationSec = 0.26) {
    if (disposed) return flyCam.getState();
    onUserInteract?.('focus');
    const dyn = !overrideTarget && typeof getFocusTarget === 'function' ? getFocusTarget() : null;
    const rawTgt = overrideTarget || (Array.isArray(dyn) ? dyn : dyn?.target) || defaultFocusPt;
    const rawDist = overrideDistance ?? (dyn && !Array.isArray(dyn) ? dyn.distance : null) ?? defaultFocusDist;
    return emitPose(flyCam.focusTarget(rawTgt, rawDist, { durationSec }));
  }

  const onKeyDownF = (ev) => {
    if (disposed || !ev || ev.code !== 'KeyF' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (typeof isActive === 'function' && !isActive()) return;
    if (isEditableElement(ev.target) || isEditableElement(doc?.activeElement)) return;
    ev.preventDefault?.();
    focus(null, null, 0.26);
  };
  if (windowObj && typeof windowObj.addEventListener === 'function') windowObj.addEventListener('keydown', onKeyDownF);
  const badgeEl = showHintBadge ? mountShortcutHintBadge(doc, hintContainer || doc?.body || null, hintBottomPx) : null;

  const api = {
    flyCam,
    getCamera: () => camera,
    getState: () => flyCam.getState(),
    update(dt) {
      const now = nowFn();
      const stepDt = dt !== undefined ? Number(dt) : Math.min(0.05, Math.max(0, (now - lastTickMs) * 0.001));
      lastTickMs = now;
      if (disposed) return flyCam.getState();
      if (typeof isActive === 'function' && !isActive()) { recordCameraSnapshot(); return flyCam.getState(); }
      if (camera?.position && Math.hypot(camera.position.x - lastCamPos[0], camera.position.y - lastCamPos[1], camera.position.z - lastCamPos[2]) > 1e-3) {
        const p = inferInitialEyeAndTarget(camera, null, null, defaultFocusDist);
        flyCam.lookAt(p.eye, p.target);
      }
      inInternalApply = true;
      let st;
      try { st = flyCam.update(stepDt, camera); recordCameraSnapshot(); } finally { inInternalApply = false; }
      if (typeof onApplyPose === 'function') emitPose(st);
      return st;
    },
    lookAt(nextEye, nextTarget, updateDefaultFocus = true) {
      if (updateDefaultFocus && Array.isArray(nextTarget) && nextTarget.length >= 3) {
        defaultFocusPt = [Number(nextTarget[0]) || 0, Number(nextTarget[1]) || 0, Number(nextTarget[2]) || 0];
        defaultFocusDist = clamp(Math.hypot(nextEye[0] - defaultFocusPt[0], nextEye[1] - defaultFocusPt[1], nextEye[2] - defaultFocusPt[2]), 1.8, 420);
      }
      flyCam.lookAt(nextEye, nextTarget);
      return emitPose();
    },
    setFromOrbit(nextTarget, dist, orbitYaw, orbitPitch) {
      if (Array.isArray(nextTarget) && nextTarget.length >= 3) defaultFocusPt = [...nextTarget];
      if (Number.isFinite(Number(dist))) defaultFocusDist = clamp(Number(dist), 1.8, 420);
      flyCam.setFromOrbit(nextTarget, dist, orbitYaw, orbitPitch);
      return emitPose();
    },
    syncFromCamera(nextTarget = null) {
      const p = inferInitialEyeAndTarget(camera, null, nextTarget, defaultFocusDist);
      flyCam.lookAt(p.eye, p.target);
      return emitPose();
    },
    focus,
    setAutoOrbit: (flag) => flyCam.setAutoOrbit(flag),
    setMoveSpeed: (s) => flyCam.setMoveSpeed(s),
    hideHintBadge: () => { if (badgeEl) badgeEl.style.display = 'none'; },
    isHintVisible: () => Boolean(badgeEl && badgeEl.style.display !== 'none'),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (camera && origLookAt && camera.lookAt === wrappedFtLookAt) camera.lookAt = origLookAt;
      if (windowObj && typeof windowObj.removeEventListener === 'function') windowObj.removeEventListener('keydown', onKeyDownF);
      badgeEl?.remove?.();
      flyCam.dispose();
      if (windowObj && windowObj.__FT_SHOWCASE_CAMERA__ === api) delete windowObj.__FT_SHOWCASE_CAMERA__;
    },
    get isDisposed() { return disposed; },
  };
  if (windowObj && typeof windowObj === 'object') windowObj.__FT_SHOWCASE_CAMERA__ = api;
  return api;
}

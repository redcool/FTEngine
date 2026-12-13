// ThirdPersonCameraDomInput.js — 第三人称背后相机可选浏览器 DOM 轨道输入绑定单元（SPEC-ENG-KISS-001 资源交互单元）。

import { sanitizeNumber } from './ThirdPersonCameraProfilesAndMetrics.js';

/**
 * 可选浏览器 DOM 轨道输入绑定器（鼠标拖拽/右键旋转、滚轮缩放、触屏双指捏合与失焦防卡键，默认屏蔽右键菜单）。
 */
export function attachThirdPersonCameraInput(domElement, cameraController, options = {}) {
  const yawSensitivity = sanitizeNumber(options.yawSensitivity, 0.0055);
  const pitchSensitivity = sanitizeNumber(options.pitchSensitivity, 0.0042);
  const zoomSensitivity = sanitizeNumber(options.zoomSensitivity, 0.006);
  const requireRightButton = Boolean(options.requireRightButton ?? false);
  const allowContextMenu = Boolean(options.allowContextMenu ?? false);

  const activePointers = new Map();
  let previousPinchDistance = 0;

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && requireRightButton && event.button !== 2) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 2) return;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activePointers.size === 2) {
      const points = Array.from(activePointers.values());
      previousPinchDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    }
  }

  function onPointerMove(event) {
    const previous = activePointers.get(event.pointerId);
    if (!previous) return;
    const deltaX = event.clientX - previous.x;
    const deltaY = event.clientY - previous.y;
    previous.x = event.clientX;
    previous.y = event.clientY;

    if (activePointers.size === 1) {
      cameraController.rotateByDelta(-deltaX * yawSensitivity, deltaY * pitchSensitivity);
    } else if (activePointers.size === 2) {
      const points = Array.from(activePointers.values());
      const currentPinch = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (previousPinchDistance > 0) {
        cameraController.zoomByDelta((previousPinchDistance - currentPinch) * 0.025);
      }
      previousPinchDistance = currentPinch;
    }
  }

  function clearPointer(event) {
    activePointers.delete(event.pointerId);
    if (activePointers.size < 2) previousPinchDistance = 0;
  }

  function onWheel(event) {
    event.preventDefault();
    cameraController.zoomByDelta(event.deltaY * zoomSensitivity);
  }

  function onContextMenu(event) {
    if (!allowContextMenu) event.preventDefault();
  }

  function onWindowBlur() {
    activePointers.clear();
    previousPinchDistance = 0;
  }

  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', clearPointer);
  domElement.addEventListener('pointercancel', clearPointer);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('contextmenu', onContextMenu);
  if (typeof window !== 'undefined') window.addEventListener('blur', onWindowBlur);

  return {
    dispose() {
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', clearPointer);
      domElement.removeEventListener('pointercancel', clearPointer);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('contextmenu', onContextMenu);
      if (typeof window !== 'undefined') window.removeEventListener('blur', onWindowBlur);
      activePointers.clear();
    },
  };
}

export const attachCameraOrbitInput = attachThirdPersonCameraInput;

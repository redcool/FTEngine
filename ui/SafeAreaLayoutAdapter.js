// SafeAreaLayoutAdapter.js — L2 UI 域移动端安全区、竖屏 3D 视区保底（>=50%）与减弱动效适配器（FTEngine v0.1.4.0 Stage R3C）。
// 严守 L0→L4 DAG：零兄弟 L2 依赖，零每帧 DOM 分配，纯几何布局可在 Node 无头环境 100% 确定性计算与审计。

import {
  REDUCED_MOTION_DEFAULTS,
  detectRuntimeDeviceProfile,
  createReducedMotionPolicy,
} from '../core/DeviceDispatchTools.js';

export const SAFE_AREA_DEFAULT_INSETS = Object.freeze({
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
});

export const PORTRAIT_MIN_CENTER_3D_RATIO = 0.5;

function sanitizeFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 纯几何安全区布局求解器：
 *   1. 支持移动端刘海 / 圆角 safe-area-inset（top/right/bottom/left）；
 *   2. 严格保障 390×844（及任意竖屏）中部 3D 战场可视视区比例 >= 50%（>= 0.50），
 *      自动压缩顶部状态栏与底部操作盘高度，杜绝上下 HUD 挤占或重叠；
 *   3. 严格保证所有区域 0px 越界溢出。
 */
export function computeSafeAreaLayout({
  viewportWidth = 1280,
  viewportHeight = 800,
  safeInsets = SAFE_AREA_DEFAULT_INSETS,
  requestedTopBarHeightPx = 68,
  requestedBottomDeckHeightPx = 180,
  minCenter3dRatio = PORTRAIT_MIN_CENTER_3D_RATIO,
  prefersReducedMotion = false,
} = {}) {
  const vw = Math.max(240, Math.round(sanitizeFinite(viewportWidth, 1280)));
  const vh = Math.max(320, Math.round(sanitizeFinite(viewportHeight, 800)));

  const insetTop = clamp(Math.round(sanitizeFinite(safeInsets?.top, 0)), 0, Math.floor(vh * 0.15));
  const insetBottom = clamp(Math.round(sanitizeFinite(safeInsets?.bottom, 0)), 0, Math.floor(vh * 0.15));
  const insetLeft = clamp(Math.round(sanitizeFinite(safeInsets?.left, 0)), 0, Math.floor(vw * 0.12));
  const insetRight = clamp(Math.round(sanitizeFinite(safeInsets?.right, 0)), 0, Math.floor(vw * 0.12));

  const isPortrait = vh > vw;
  const usableWidth = Math.max(120, vw - insetLeft - insetRight);
  const usableHeight = Math.max(160, vh - insetTop - insetBottom);
  const minCenterRatio = clamp(sanitizeFinite(minCenter3dRatio, PORTRAIT_MIN_CENTER_3D_RATIO), 0.5, 0.85);
  const requiredCenterHeightPx = Math.ceil(vh * minCenterRatio);

  // 最大允许分配给顶部状态栏 + 底部操作盘的净高（严格保护中部 >= 50% 3D 视区）
  const maxHudBudgetPx = Math.max(0, usableHeight - requiredCenterHeightPx);

  let topBarH = Math.max(0, Math.round(sanitizeFinite(requestedTopBarHeightPx, isPortrait ? 64 : 56)));
  let bottomDeckH = Math.max(0, Math.round(sanitizeFinite(requestedBottomDeckHeightPx, isPortrait ? 196 : 112)));

  if (topBarH + bottomDeckH > maxHudBudgetPx) {
    const scale = maxHudBudgetPx / Math.max(1, topBarH + bottomDeckH);
    topBarH = Math.floor(topBarH * scale);
    bottomDeckH = Math.max(0, maxHudBudgetPx - topBarH);
  }

  const topBarRect = {
    x: insetLeft,
    y: insetTop,
    width: usableWidth,
    height: topBarH,
  };

  const centerY = topBarRect.y + topBarRect.height;
  const bottomY = vh - insetBottom - bottomDeckH;
  const centerHeight = Math.max(0, bottomY - centerY);

  const centerViewport3dRect = {
    x: insetLeft,
    y: centerY,
    width: usableWidth,
    height: centerHeight,
  };

  const bottomControlsRect = {
    x: insetLeft,
    y: bottomY,
    width: usableWidth,
    height: bottomDeckH,
  };

  const centerViewportRatio = Number((centerHeight / vh).toFixed(4));
  const hasOverlap =
    topBarRect.y + topBarRect.height > centerViewport3dRect.y ||
    centerViewport3dRect.y + centerViewport3dRect.height > bottomControlsRect.y;

  const horizontalOverflowPx = Math.max(
    0,
    topBarRect.x + topBarRect.width - vw,
    bottomControlsRect.x + bottomControlsRect.width - vw
  );
  const verticalOverflowPx = Math.max(0, bottomControlsRect.y + bottomControlsRect.height - vh);

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    isPortrait,
    safeInsets: { top: insetTop, right: insetRight, bottom: insetBottom, left: insetLeft },
    topBarRect,
    centerViewport3dRect,
    bottomControlsRect,
    centerViewportRatio,
    meetsMin3dGuarantee: centerViewportRatio >= minCenterRatio,
    hasOverlap,
    horizontalOverflowPx,
    verticalOverflowPx,
    prefersReducedMotion: Boolean(prefersReducedMotion),
    transitionDurationMs: prefersReducedMotion
      ? REDUCED_MOTION_DEFAULTS.uiTransitionMs
      : REDUCED_MOTION_DEFAULTS.normalUiTransitionMs,
  };
}

/**
 * 创建响应式安全区布局适配器（绑定 CSS 变量，零每帧 DOM 创建/销毁）。
 */
export function createSafeAreaLayoutAdapter({
  targetWindow = typeof window !== 'undefined' ? window : null,
  targetDocument = typeof document !== 'undefined' ? document : null,
  safeInsetsOverride = null,
  reducedMotionOverride = null,
  deviceProfile = null,
  reducedMotionPolicy = null,
  requestedTopBarHeightPx = 68,
  requestedBottomDeckHeightPx = 196,
} = {}) {
  const resolvedProfile =
    deviceProfile ||
    detectRuntimeDeviceProfile({
      windowObj: targetWindow,
      ...(reducedMotionOverride !== null && reducedMotionOverride !== undefined
        ? { prefersReducedMotion: Boolean(reducedMotionOverride) }
        : {}),
    });
  const rmPolicy = reducedMotionPolicy || createReducedMotionPolicy(resolvedProfile);
  let reducedMotion = rmPolicy.getState().enabled;

  let customInsets = safeInsetsOverride ? { ...safeInsetsOverride } : null;
  let lastLayout = null;
  let runtimeDomAllocations = 0;

  function readViewportAndCompute(overrides = {}) {
    const vw = overrides.viewportWidth ?? targetWindow?.innerWidth ?? 1280;
    const vh = overrides.viewportHeight ?? targetWindow?.innerHeight ?? 800;
    const insets = overrides.safeInsets ?? customInsets ?? SAFE_AREA_DEFAULT_INSETS;
    lastLayout = computeSafeAreaLayout({
      viewportWidth: vw,
      viewportHeight: vh,
      safeInsets: insets,
      requestedTopBarHeightPx: overrides.requestedTopBarHeightPx ?? requestedTopBarHeightPx,
      requestedBottomDeckHeightPx: overrides.requestedBottomDeckHeightPx ?? requestedBottomDeckHeightPx,
      prefersReducedMotion: overrides.prefersReducedMotion ?? reducedMotion,
    });
    return lastLayout;
  }

  function applyToRootStyle(rootEl = targetDocument?.documentElement) {
    const layout = lastLayout || readViewportAndCompute();
    if (rootEl && rootEl.style && typeof rootEl.style.setProperty === 'function') {
      rootEl.style.setProperty('--ft-safe-top', `${layout.safeInsets.top}px`);
      rootEl.style.setProperty('--ft-safe-bottom', `${layout.safeInsets.bottom}px`);
      rootEl.style.setProperty('--ft-safe-left', `${layout.safeInsets.left}px`);
      rootEl.style.setProperty('--ft-safe-right', `${layout.safeInsets.right}px`);
      rootEl.style.setProperty('--ft-top-bar-h', `${layout.topBarRect.height}px`);
      rootEl.style.setProperty('--ft-bottom-deck-h', `${layout.bottomControlsRect.height}px`);
      rootEl.style.setProperty('--ft-center-3d-h', `${layout.centerViewport3dRect.height}px`);
      rootEl.style.setProperty('--ft-ui-transition-ms', `${layout.transitionDurationMs}ms`);
    }
    return layout;
  }

  function setSafeInsets(insets) {
    customInsets = insets ? { ...insets } : null;
    return readViewportAndCompute();
  }

  function setReducedMotion(flag) {
    reducedMotion = Boolean(flag);
    return readViewportAndCompute();
  }

  return {
    compute: readViewportAndCompute,
    applyToRootStyle,
    setSafeInsets,
    setReducedMotion,
    getLastLayout: () => (lastLayout ? { ...lastLayout } : readViewportAndCompute()),
    getDiagnostics: () => ({
      runtimeDomAllocations,
      prefersReducedMotion: reducedMotion,
      lastLayout: lastLayout || readViewportAndCompute(),
    }),
  };
}

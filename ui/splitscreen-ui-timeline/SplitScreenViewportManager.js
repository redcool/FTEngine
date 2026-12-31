// SplitScreenViewportManager.js — 本地 2P 同屏双视口管理器（直供 FeiTuGameWorld v0.3 并兼容 OpticsSpotterRig）。
// 职责：
//   1. 支持单屏（SINGLE）、左右 50% 分屏（HORIZONTAL，横屏默认）、上下 50% 分屏（VERTICAL，窄屏/竖屏）及 AUTO 自动切分与动态 1P ↔ 2P 无缝切屏。
//   2. 计算严格不越界、像素整数对齐且零缝隙的 WebGL/Three.js 视口与 Scissor 矩形，并同步输出归一化 viewportBounds 兼容 OpticsSpotterRig。
//   3. 一键同步多相机 aspect 与投影矩阵，以及直接驱动 Three.js WebGLRenderer.setViewport/setScissor 双视口渲染。

import { resolveUiViewportRenderer } from '../FtUiBackendBridge.js';

export const SPLIT_SCREEN_MODES = Object.freeze({
  SINGLE: 'single',
  HORIZONTAL: 'horizontal',
  VERTICAL: 'vertical',
  AUTO: 'auto',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function buildViewportDescriptor({
  slotId,
  index,
  x,
  y,
  width,
  height,
  canvasWidth,
  canvasHeight,
  safeAreaInsetPx,
}) {
  const safeX = clamp(Math.round(x), 0, Math.max(0, canvasWidth - 1));
  const safeY = clamp(Math.round(y), 0, Math.max(0, canvasHeight - 1));
  const safeW = clamp(Math.round(width), 1, Math.max(1, canvasWidth - safeX));
  const safeH = clamp(Math.round(height), 1, Math.max(1, canvasHeight - safeY));

  // WebGL y 原点在左下角；DOM/CSS y 原点在左上角
  const cssTop = canvasHeight - (safeY + safeH);
  const inset = clamp(Math.round(safeAreaInsetPx), 0, Math.floor(Math.min(safeW, safeH) * 0.25));

  return {
    slotId,
    index,
    x: safeX,
    y: safeY,
    width: safeW,
    height: safeH,
    cssLeft: safeX,
    cssTop,
    aspect: safeW / safeH,
    // 100% 兼容 OpticsSpotterRig.setViewportBounds({ x, y, width, height })
    viewportBounds: {
      x: safeX / canvasWidth,
      y: cssTop / canvasHeight,
      width: safeW / canvasWidth,
      height: safeH / canvasHeight,
    },
    safeArea: {
      x: safeX + inset,
      y: safeY + inset,
      width: Math.max(1, safeW - inset * 2),
      height: Math.max(1, safeH - inset * 2),
      insetPx: inset,
    },
  };
}

/**
 * 纯逻辑计算像素对齐、零越界、零缝隙的单/双屏视口布局。
 */
export function computeSplitScreenViewports({
  canvasWidth = 1280,
  canvasHeight = 720,
  mode = SPLIT_SCREEN_MODES.AUTO,
  playerCount = 1,
  splitRatio = 0.5,
  dividerGapPx = 0,
  safeAreaInsetPx = 12,
  autoSplitAspectThreshold = 1.05,
} = {}) {
  const w = Math.max(2, Math.floor(sanitizeFinite(canvasWidth, 1280)));
  const h = Math.max(2, Math.floor(sanitizeFinite(canvasHeight, 720)));
  const count = clamp(Math.round(sanitizeFinite(playerCount, 1)), 1, 2);
  const ratio = clamp(sanitizeFinite(splitRatio, 0.5), 0.25, 0.75);
  const gap = clamp(Math.round(sanitizeFinite(dividerGapPx, 0)), 0, Math.floor(Math.min(w, h) * 0.1));
  const inset = Math.max(0, sanitizeFinite(safeAreaInsetPx, 12));
  const threshold = Math.max(0.4, sanitizeFinite(autoSplitAspectThreshold, 1.05));

  let effectiveMode = mode;
  if (count <= 1 || mode === SPLIT_SCREEN_MODES.SINGLE) {
    effectiveMode = SPLIT_SCREEN_MODES.SINGLE;
  } else if (mode === SPLIT_SCREEN_MODES.AUTO) {
    effectiveMode = w / h >= threshold ? SPLIT_SCREEN_MODES.HORIZONTAL : SPLIT_SCREEN_MODES.VERTICAL;
  } else if (mode !== SPLIT_SCREEN_MODES.HORIZONTAL && mode !== SPLIT_SCREEN_MODES.VERTICAL) {
    effectiveMode = SPLIT_SCREEN_MODES.HORIZONTAL;
  }

  if (effectiveMode === SPLIT_SCREEN_MODES.SINGLE) {
    return {
      effectiveMode,
      playerCount: 1,
      canvasWidth: w,
      canvasHeight: h,
      dividerRect: null,
      viewports: [
        buildViewportDescriptor({
          slotId: 'p1',
          index: 0,
          x: 0,
          y: 0,
          width: w,
          height: h,
          canvasWidth: w,
          canvasHeight: h,
          safeAreaInsetPx: inset,
        }),
      ],
    };
  }

  if (effectiveMode === SPLIT_SCREEN_MODES.HORIZONTAL) {
    // 左右分屏：p1 占左侧 [0, leftW)，p2 占右侧 [leftW + gap, w)，gap=0 时严格无像素缝隙
    const usableW = Math.max(2, w - gap);
    const leftW = clamp(Math.floor(usableW * ratio), 1, usableW - 1);
    const rightX = leftW + gap;
    const rightW = Math.max(1, w - rightX);

    return {
      effectiveMode,
      playerCount: 2,
      canvasWidth: w,
      canvasHeight: h,
      dividerRect: gap > 0 ? { x: leftW, y: 0, width: gap, height: h } : null,
      viewports: [
        buildViewportDescriptor({
          slotId: 'p1',
          index: 0,
          x: 0,
          y: 0,
          width: leftW,
          height: h,
          canvasWidth: w,
          canvasHeight: h,
          safeAreaInsetPx: inset,
        }),
        buildViewportDescriptor({
          slotId: 'p2',
          index: 1,
          x: rightX,
          y: 0,
          width: rightW,
          height: h,
          canvasWidth: w,
          canvasHeight: h,
          safeAreaInsetPx: inset,
        }),
      ],
    };
  }

  // 上下分屏（VERTICAL）：WebGL 坐标系 y=0 在底部，故 p1（上半屏）位于 y = bottomH + gap，p2（下半屏）位于 y = 0
  const usableH = Math.max(2, h - gap);
  const topH = clamp(Math.floor(usableH * ratio), 1, usableH - 1);
  const bottomH = Math.max(1, usableH - topH);
  const topY = bottomH + gap;

  return {
    effectiveMode,
    playerCount: 2,
    canvasWidth: w,
    canvasHeight: h,
    dividerRect: gap > 0 ? { x: 0, y: bottomH, width: w, height: gap } : null,
    viewports: [
      buildViewportDescriptor({
        slotId: 'p1',
        index: 0,
        x: 0,
        y: topY,
        width: w,
        height: h - topY,
        canvasWidth: w,
        canvasHeight: h,
        safeAreaInsetPx: inset,
      }),
      buildViewportDescriptor({
        slotId: 'p2',
        index: 1,
        x: 0,
        y: 0,
        width: w,
        height: bottomH,
        canvasWidth: w,
        canvasHeight: h,
        safeAreaInsetPx: inset,
      }),
    ],
  };
}

/**
 * 创建有状态的本地 2P 同屏双视口管理器，支持动态切屏、多相机纵横比同步、OpticsSpotterRig 裁剪与 Three.js 双视口渲染。
 */
export function createSplitScreenViewportManager(initialOptions = {}) {
  const state = {
    canvasWidth: Math.max(2, Math.floor(sanitizeFinite(initialOptions.canvasWidth, 1280))),
    canvasHeight: Math.max(2, Math.floor(sanitizeFinite(initialOptions.canvasHeight, 720))),
    mode: initialOptions.mode || SPLIT_SCREEN_MODES.AUTO,
    playerCount: clamp(Math.round(sanitizeFinite(initialOptions.playerCount, 1)), 1, 2),
    splitRatio: clamp(sanitizeFinite(initialOptions.splitRatio, 0.5), 0.25, 0.75),
    dividerGapPx: Math.max(0, Math.round(sanitizeFinite(initialOptions.dividerGapPx, 0))),
    safeAreaInsetPx: Math.max(0, Math.round(sanitizeFinite(initialOptions.safeAreaInsetPx, 12))),
    autoSplitAspectThreshold: Math.max(0.4, sanitizeFinite(initialOptions.autoSplitAspectThreshold, 1.05)),
  };

  let cachedLayout = computeSplitScreenViewports(state);
  const listeners = new Set();

  function recompute() {
    cachedLayout = computeSplitScreenViewports(state);
    for (const fn of listeners) {
      fn(cachedLayout);
    }
    return cachedLayout;
  }

  function setCanvasSize(width, height) {
    const nextW = Math.max(2, Math.floor(sanitizeFinite(width, state.canvasWidth)));
    const nextH = Math.max(2, Math.floor(sanitizeFinite(height, state.canvasHeight)));
    if (nextW === state.canvasWidth && nextH === state.canvasHeight) return cachedLayout;
    state.canvasWidth = nextW;
    state.canvasHeight = nextH;
    return recompute();
  }

  function setMode(nextMode) {
    state.mode = nextMode || SPLIT_SCREEN_MODES.AUTO;
    if (nextMode === SPLIT_SCREEN_MODES.HORIZONTAL || nextMode === SPLIT_SCREEN_MODES.VERTICAL) {
      state.playerCount = 2;
    } else if (nextMode === SPLIT_SCREEN_MODES.SINGLE) {
      state.playerCount = 1;
    }
    return recompute();
  }

  function setPlayerCount(count) {
    state.playerCount = clamp(Math.round(sanitizeFinite(count, 1)), 1, 2);
    if (state.playerCount === 2 && state.mode === SPLIT_SCREEN_MODES.SINGLE) {
      state.mode = SPLIT_SCREEN_MODES.AUTO;
    }
    return recompute();
  }

  function toggleTwoPlayer() {
    return setPlayerCount(state.playerCount === 2 ? 1 : 2);
  }

  function setSplitRatio(ratio) {
    state.splitRatio = clamp(sanitizeFinite(ratio, 0.5), 0.25, 0.75);
    return recompute();
  }

  function setDividerGapPx(gapPx) {
    state.dividerGapPx = Math.max(0, Math.round(sanitizeFinite(gapPx, 0)));
    return recompute();
  }

  function getLayout() {
    return cachedLayout;
  }

  function getViewport(slotId = 'p1') {
    return cachedLayout.viewports.find((v) => v.slotId === slotId) || null;
  }

  /**
   * 自动将当前布局的 aspect 同步到各玩家相机（仅在偏差 > 1e-5 时调用 updateProjectionMatrix）。
   */
  function syncCameras(camerasBySlot = {}) {
    let updatedCount = 0;
    for (let i = 0; i < cachedLayout.viewports.length; i += 1) {
      const vp = cachedLayout.viewports[i];
      const cam = camerasBySlot[vp.slotId];
      if (!cam) continue;
      if (typeof cam.aspect === 'number' && Math.abs(cam.aspect - vp.aspect) > 1e-5) {
        cam.aspect = vp.aspect;
        if (typeof cam.updateProjectionMatrix === 'function') {
          cam.updateProjectionMatrix();
        }
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  /**
   * 自动同步每个分屏槽位对应的 OpticsSpotterRig 望远镜视口裁剪边界。
   */
  function syncOpticsRigs(rigsBySlot = {}) {
    let syncedCount = 0;
    for (let i = 0; i < cachedLayout.viewports.length; i += 1) {
      const vp = cachedLayout.viewports[i];
      const rig = rigsBySlot[vp.slotId];
      if (rig && typeof rig.setViewportBounds === 'function') {
        rig.setViewportBounds(vp.viewportBounds);
        syncedCount += 1;
      }
    }
    return syncedCount;
  }

  /**
   * 驱动任意跨 3D 后端渲染器/驱动适配器执行单/双视口安全 Scissor 渲染（支持同场景双相机或按槽位独立场景）。
   */
  function renderWithBackendRenderer(rendererOrAdapter, sceneOrBySlot, camerasBySlot, options = {}) {
    const renderer = resolveUiViewportRenderer(rendererOrAdapter);
    if (!renderer) {
      throw new Error('renderWithBackendRenderer 需要提供具备 setViewport / setScissor 的后端渲染器或适配器');
    }
    const prevAutoClear = renderer.autoClear;
    if (options.clearBeforePass !== false && typeof renderer.clear === 'function') {
      renderer.setScissorTest?.(false);
      renderer.setViewport(0, 0, cachedLayout.canvasWidth, cachedLayout.canvasHeight);
      renderer.clear();
    }

    renderer.setScissorTest?.(true);
    let renderedCount = 0;

    try {
      for (let i = 0; i < cachedLayout.viewports.length; i += 1) {
        const vp = cachedLayout.viewports[i];
        const cam = camerasBySlot?.[vp.slotId];
        if (!cam) continue;
        const scene =
          sceneOrBySlot && typeof sceneOrBySlot === 'object' && sceneOrBySlot[vp.slotId]
            ? sceneOrBySlot[vp.slotId]
            : sceneOrBySlot;
        if (!scene) continue;

        if (typeof cam.aspect === 'number' && Math.abs(cam.aspect - vp.aspect) > 1e-5) {
          cam.aspect = vp.aspect;
          cam.updateProjectionMatrix?.();
        }

        renderer.setViewport(vp.x, vp.y, vp.width, vp.height);
        renderer.setScissor(vp.x, vp.y, vp.width, vp.height);
        if (options.clearDepthPerViewport !== false && typeof renderer.clearDepth === 'function') {
          renderer.clearDepth();
        }
        renderer.render(scene, cam);
        renderedCount += 1;
      }
    } finally {
      renderer.setScissorTest?.(false);
      renderer.setViewport(0, 0, cachedLayout.canvasWidth, cachedLayout.canvasHeight);
      if (typeof prevAutoClear === 'boolean') {
        renderer.autoClear = prevAutoClear;
      }
    }

    return {
      renderedCount,
      effectiveMode: cachedLayout.effectiveMode,
    };
  }

  /** 向后兼容别名：驱动 Three.js WebGLRenderer 或跨 3D 驱动执行安全 Scissor 双视口渲染。 */
  function renderWithThreeRenderer(renderer, sceneOrBySlot, camerasBySlot, options = {}) {
    return renderWithBackendRenderer(renderer, sceneOrBySlot, camerasBySlot, options);
  }

  function onLayoutChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    setCanvasSize,
    setMode,
    setPlayerCount,
    toggleTwoPlayer,
    setSplitRatio,
    setDividerGapPx,
    getLayout,
    getViewport,
    syncCameras,
    syncOpticsRigs,
    renderWithBackendRenderer,
    renderWithThreeRenderer,
    onLayoutChange,
  };
}

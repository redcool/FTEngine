// DynamicResolutionScaler.js — L1 画质域预分配上限 RT + 动态 gl.viewport / UV Scale 自适应分辨率缩放器（FTEngine v0.1.1.0 Stage R2）。
// 绝对显存防泄漏红线（圆桌 M-20261211-001 §4.2）：
//   1. 按最大物理分辨率（maxWidth × maxHeight）一次性预分配 RenderTarget，运行期切档或 DRS 波动（0.75x ~ 1.0x）
//      严禁 dispose() + new WebGLRenderTarget，确保 rtRebuildCount === 0、多轮切档显存净增严格 +0/+0；
//   2. 动态输出精确 glViewport + uvScale（width / maxWidth, height / maxHeight）；
//   3. 明确暴露 hudLogicalViewport（1.0x CSS 逻辑视口），确保 ui/ 与 world-overhead-ui 永不受 DRS 缩放影响。

import { ENGINE_EVENTS } from '../core/EngineEventBus.js';
import { DRS_CONSTRAINTS } from './QualityContracts.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 创建预分配零重建动态分辨率缩放器（DRS 0.75x ~ 1.0x 滞回自适应）。
 */
export function createDynamicResolutionScaler({
  maxWidth = 1920,
  maxHeight = 1080,
  cssWidth = 1280,
  cssHeight = 800,
  minScale = DRS_CONSTRAINTS.MIN_SCALE,
  maxScale = DRS_CONSTRAINTS.MAX_SCALE,
  initialScale = 1.0,
  scaleDownThresholdMs = 18.5,
  scaleUpThresholdMs = 13.0,
  hysteresisFrames = 8,
  stepSize = 0.05,
  eventBus = null,
  renderTargetFactory = null,
} = {}) {
  const maxW = Math.max(64, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(64, Math.trunc(Number(maxHeight) || 1080));
  const loScale = clamp(Number(minScale) || DRS_CONSTRAINTS.MIN_SCALE, 0.5, 1.0);
  const hiScale = clamp(Number(maxScale) || DRS_CONSTRAINTS.MAX_SCALE, loScale, 1.0);
  const step = clamp(Number(stepSize) || 0.05, 0.01, 0.25);
  const hystFrames = Math.max(1, Math.trunc(Number(hysteresisFrames) || 8));

  let logicalCssW = Math.max(1, Math.round(Number(cssWidth) || 1280));
  let logicalCssH = Math.max(1, Math.round(Number(cssHeight) || 800));
  let currentScale = clamp(Number(initialScale) || 1.0, loScale, hiScale);

  let highLoadStreak = 0;
  let lowLoadStreak = 0;
  let scaleChangeCount = 0;
  let rtAllocationCount = 0;
  let rtRebuildCount = 0; // 硬门禁：运行期必须永远保持 0
  let disposed = false;

  // 一次性预分配上限尺寸 RenderTarget（整个生命周期绝不因切档/DRS 销毁重建）
  let preallocatedRt = null;
  if (typeof renderTargetFactory === 'function') {
    preallocatedRt = renderTargetFactory(maxW, maxH);
  } else {
    preallocatedRt = {
      kind: 'preallocated_max_render_target',
      width: maxW,
      height: maxH,
      byteLength: maxW * maxH * 4,
      disposed: false,
      dispose() {
        this.disposed = true;
      },
    };
  }
  rtAllocationCount = 1;

  // 预分配复用输出结构体（零 GC）
  const glViewport = { x: 0, y: 0, width: maxW, height: maxH };
  const uvScale = { u: 1.0, v: 1.0 };
  const hudLogicalViewport = {
    cssWidth: logicalCssW,
    cssHeight: logicalCssH,
    scale: DRS_CONSTRAINTS.HUD_LOGICAL_VIEWPORT_SCALE,
    affectedByDrs: false,
  };

  function recomputeViewportAndUv() {
    const scaledW = Math.max(64, Math.min(maxW, Math.round(maxW * currentScale)));
    const scaledH = Math.max(64, Math.min(maxH, Math.round(maxH * currentScale)));
    glViewport.x = 0;
    glViewport.y = 0;
    glViewport.width = scaledW;
    glViewport.height = scaledH;
    uvScale.u = Number((scaledW / maxW).toFixed(5));
    uvScale.v = Number((scaledH / maxH).toFixed(5));
    hudLogicalViewport.cssWidth = logicalCssW;
    hudLogicalViewport.cssHeight = logicalCssH;
    hudLogicalViewport.scale = 1.0;
    hudLogicalViewport.affectedByDrs = false;
  }

  recomputeViewportAndUv();

  function setTargetScale(nextScale, { reason = 'manual' } = {}) {
    if (disposed) return currentScale;
    const clamped = Number(clamp(Number(nextScale) || 1.0, loScale, hiScale).toFixed(4));
    if (Math.abs(clamped - currentScale) < 1e-4) return currentScale;
    currentScale = clamped;
    scaleChangeCount += 1;
    recomputeViewportAndUv();
    if (eventBus && typeof eventBus.emit === 'function') {
      eventBus.emit(ENGINE_EVENTS.DRS_SCALE_CHANGED, {
        drsScale: currentScale,
        glViewport: { ...glViewport },
        uvScale: { ...uvScale },
        hudLogicalViewport: { ...hudLogicalViewport },
        reason,
      });
    }
    return currentScale;
  }

  /**
   * 每帧输入实际帧耗时（ms），基于滞回窗口平滑上下调节缩放比例（绝不重建 RT）。
   */
  function updateFromFrameTime(frameMs) {
    if (disposed) return currentScale;
    const ms = Number(frameMs);
    if (!Number.isFinite(ms) || ms <= 0) return currentScale;

    if (ms > scaleDownThresholdMs) {
      highLoadStreak += 1;
      lowLoadStreak = 0;
      if (highLoadStreak >= hystFrames) {
        highLoadStreak = 0;
        setTargetScale(currentScale - step, { reason: 'drs_scale_down' });
      }
    } else if (ms < scaleUpThresholdMs) {
      lowLoadStreak += 1;
      highLoadStreak = 0;
      if (lowLoadStreak >= hystFrames) {
        lowLoadStreak = 0;
        setTargetScale(currentScale + step, { reason: 'drs_scale_up' });
      }
    } else {
      highLoadStreak = 0;
      lowLoadStreak = 0;
    }
    return currentScale;
  }

  function setLogicalCssViewport(nextCssW, nextCssH) {
    logicalCssW = Math.max(1, Math.round(Number(nextCssW) || logicalCssW));
    logicalCssH = Math.max(1, Math.round(Number(nextCssH) || logicalCssH));
    recomputeViewportAndUv();
  }

  /**
   * 将当前动态视口直接写入 Three.js / WebGL2 渲染器或 WebGL2RenderingContext（严禁重建 RT）。
   */
  function applyToRenderer(rendererOrGl) {
    if (disposed || !rendererOrGl) return false;
    if (typeof rendererOrGl.setViewport === 'function') {
      rendererOrGl.setViewport(glViewport.x, glViewport.y, glViewport.width, glViewport.height);
      return true;
    }
    if (typeof rendererOrGl.viewport === 'function') {
      rendererOrGl.viewport(glViewport.x, glViewport.y, glViewport.width, glViewport.height);
      return true;
    }
    return false;
  }

  function getState() {
    return {
      drsScale: currentScale,
      minScale: loScale,
      maxScale: hiScale,
      maxWidth: maxW,
      maxHeight: maxH,
      glViewport: { ...glViewport },
      uvScale: { ...uvScale },
      hudLogicalViewport: { ...hudLogicalViewport },
      rtAllocationCount,
      rtRebuildCount,
      activeRtCount: disposed ? 0 : 1,
      scaleChangeCount,
      preallocatedRt,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (preallocatedRt && typeof preallocatedRt.dispose === 'function') {
      preallocatedRt.dispose();
    }
    preallocatedRt = null;
  }

  return {
    setTargetScale,
    updateFromFrameTime,
    setLogicalCssViewport,
    applyToRenderer,
    getState,
    get glViewport() {
      return glViewport;
    },
    get uvScale() {
      return uvScale;
    },
    get hudLogicalViewport() {
      return hudLogicalViewport;
    },
    get currentScale() {
      return currentScale;
    },
    dispose,
  };
}

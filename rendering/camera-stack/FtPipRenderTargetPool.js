// FtPipRenderTargetPool.js — 低频离屏 PiP RenderTarget 池（30Hz/20Hz 降频后视镜/小地图/监控画中画，4 轮 +0/+0，L2 <=240L）。
// 零 DOM 强依赖：原生支持 Three.js WebGLRenderTarget 与无头自定义工厂，支持 mirrorX 镜像翻转、resize 与完整 dispose。

import { resolveRenderingBackend, makeBackendRenderTarget } from '../../backend-adapter/index.js';

const clampInt = (v, lo, hi, fb) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
};

function defaultCreateTarget(backendCtx, width, height, { samples = 0, depthBuffer = true, linearFilter = true } = {}) {
  const filter = linearFilter ? 'linear' : 'nearest';
  const rt = makeBackendRenderTarget(backendCtx, {
    width, height, depthBuffer: Boolean(depthBuffer), stencilBuffer: false,
    samples: Math.max(0, Math.trunc(Number(samples) || 0)),
    minFilter: filter, magFilter: filter, generateMipmaps: false,
  });
  if (rt) return rt;
  return {
    width, height, isMockRenderTarget: true, disposed: false,
    texture: { isMockTexture: true, width, height, flipX: false },
    setSize(w, h) { this.width = w; this.height = h; this.texture.width = w; this.texture.height = h; },
    dispose() { this.disposed = true; },
  };
}

/** 创建低频离屏 PiP RenderTarget 池（支持 30Hz/20Hz 降频节流、mirrorX、resize 与 4 轮重建 +0/+0 零显存泄漏）。 */
export function createFtPipRenderTargetPool({
  THREE = null,
  backendAdapter = null,
  renderTargetFactory = null,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  const targets = new Map();
  let totalCreated = 0;
  let totalDisposed = 0;
  let totalRendered = 0;
  let totalSkipped = 0;
  let disposed = false;

  function makeRt(width, height, opts) {
    totalCreated += 1;
    if (typeof renderTargetFactory === 'function') return renderTargetFactory({ width, height, ...opts });
    return defaultCreateTarget(backendCtx, width, height, opts);
  }

  function disposeRt(rt) {
    if (!rt) return;
    try {
      if (backendCtx.driver && typeof renderTargetFactory !== 'function') backendCtx.driver.disposeResource(rt);
      else rt.dispose?.();
    } catch (err) {
      console.debug?.('[FtPipRenderTargetPool] dispose rt:', err?.message || err);
    }
    totalDisposed += 1;
  }

  /** 注册或获取指定 id 的离屏 PiP RenderTarget（默认 256×256 @ 30Hz）。 */
  function acquire({
    id,
    width = 256,
    height = 256,
    updateHz = 30,
    mirrorX = false,
    samples = 0,
    depthBuffer = true,
    linearFilter = true,
  } = {}) {
    if (disposed) throw new Error('FtPipRenderTargetPool 已销毁');
    const key = String(id || '').trim();
    if (!key) throw new Error('FtPipRenderTargetPool.acquire: 需要非空 id');
    const w = clampInt(width, 32, 2048, 256);
    const h = clampInt(height, 32, 2048, 256);
    const hz = Math.max(0, Math.min(240, Number(updateHz) || 0));

    const existing = targets.get(key);
    if (existing) {
      if (existing.width !== w || existing.height !== h) resize(key, w, h);
      existing.updateHz = hz;
      existing.minIntervalMs = hz > 0 ? 1000 / hz : 0;
      existing.mirrorX = Boolean(mirrorX);
      return existing;
    }

    const opts = { samples, depthBuffer, linearFilter };
    const rt = makeRt(w, h, opts);
    const entry = {
      id: key, width: w, height: h, updateHz: hz,
      minIntervalMs: hz > 0 ? 1000 / hz : 0,
      mirrorX: Boolean(mirrorX), opts, renderTarget: rt,
      lastRenderMs: -Infinity, dirty: true,
      renderCount: 0, skippedCount: 0, totalRenderMs: 0, lastRenderMsCost: 0,
    };
    targets.set(key, entry);
    return entry;
  }

  /** 判定当前帧是否应刷新该 PiP RenderTarget（降频节流核心，未到周期返回 false 并累计节省统计）。 */
  function shouldRenderTarget(id, nowMs = Date.now()) {
    const entry = targets.get(String(id || ''));
    if (!entry || disposed) return false;
    if (entry.dirty || entry.minIntervalMs <= 0 || !Number.isFinite(entry.lastRenderMs)) return true;
    const elapsed = Number(nowMs) - entry.lastRenderMs;
    if (elapsed + 0.25 >= entry.minIntervalMs) return true;
    entry.skippedCount += 1;
    totalSkipped += 1;
    return false;
  }

  function markRendered(id, nowMs = Date.now(), costMs = 0) {
    const entry = targets.get(String(id || ''));
    if (!entry) return false;
    entry.lastRenderMs = Number(nowMs);
    entry.dirty = false;
    entry.renderCount += 1;
    entry.lastRenderMsCost = Math.max(0, Number(costMs) || 0);
    entry.totalRenderMs += entry.lastRenderMsCost;
    totalRendered += 1;
    return true;
  }

  function resize(id, width, height) {
    const entry = targets.get(String(id || ''));
    if (!entry || disposed) return false;
    const w = clampInt(width, 32, 2048, entry.width);
    const h = clampInt(height, 32, 2048, entry.height);
    if (entry.width === w && entry.height === h) return true;
    if (typeof entry.renderTarget?.setSize === 'function') {
      entry.renderTarget.setSize(w, h);
    } else {
      disposeRt(entry.renderTarget);
      entry.renderTarget = makeRt(w, h, entry.opts);
    }
    entry.width = w;
    entry.height = h;
    entry.dirty = true;
    return true;
  }

  function setUpdateHz(id, hz) {
    const entry = targets.get(String(id || ''));
    if (!entry) return false;
    const clamped = Math.max(0, Math.min(240, Number(hz) || 0));
    entry.updateHz = clamped;
    entry.minIntervalMs = clamped > 0 ? 1000 / clamped : 0;
    return true;
  }

  function release(id) {
    const key = String(id || '');
    const entry = targets.get(key);
    if (!entry) return false;
    disposeRt(entry.renderTarget);
    entry.renderTarget = null;
    targets.delete(key);
    return true;
  }

  function getStats() {
    let estimatedSavedMs = 0;
    const list = [];
    for (const e of targets.values()) {
      const avgMs = e.renderCount > 0 ? e.totalRenderMs / e.renderCount : 0;
      const savedMs = e.skippedCount * avgMs;
      estimatedSavedMs += savedMs;
      list.push({
        id: e.id, width: e.width, height: e.height, updateHz: e.updateHz, mirrorX: e.mirrorX,
        renderCount: e.renderCount, skippedCount: e.skippedCount,
        avgRenderMs: Number(avgMs.toFixed(3)), estimatedSavedMs: Number(savedMs.toFixed(2)),
      });
    }
    return {
      activeRenderTargets: targets.size,
      totalCreated, totalDisposed,
      liveDelta: totalCreated - totalDisposed,
      totalRendered, totalSkipped,
      estimatedSavedMs: Number(estimatedSavedMs.toFixed(2)),
      targets: list, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const key of Array.from(targets.keys())) release(key);
  }

  return {
    acquire, shouldRenderTarget, markRendered, resize, setUpdateHz, release,
    markDirty: (id) => { const e = targets.get(String(id || '')); if (e) e.dirty = true; return Boolean(e); },
    getTarget: (id) => targets.get(String(id || '')) || null,
    getTexture: (id) => targets.get(String(id || ''))?.renderTarget?.texture || null,
    getStats, get isDisposed() { return disposed; }, dispose,
  };
}

// VmStreamingScheduler.js — 独立零耦合 VirtualMesh 流式页调度优化器（相机速度预测预取 + 相邻 Range 206 合并 + 字节/热控节流阀，L0 foundation/virtual-mesh · <=265L）。
// 零 Three.js / 零 DOM 依赖，可独立单测，亦可作为插件挂载到 WebGpuVirtualMeshPagePool：
//   1. 相邻 Range 合并（coalescePageRangeRequests）：将同一 .ftvm 内间隙 <=8KB 的多页合并为 1 次 HTTP/2 Range 206 请求，降 3~6× RTT；
//   2. 相机速度预测预取（predictPrefetchPages）：沿相机速度向量前瞻 0.35s 提前拉取将入镜细页，消除快速飞行糊边；
//   3. 双维度带宽+热控节流（planFrameStreamingBatch）：同时限制单帧页数与字节上限（移动端 thermal 模式自动降档防 CPU 解压发热）。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

const _vmStr = getDefaultFtConfigRegistry().getDomain('virtual-mesh').streaming;

export const VM_STREAMING_PROFILES = Object.freeze({
  desktop: Object.freeze({
    maxPagesPerFrame: _vmStr.desktop.maxPagesPerFrame,
    maxBytesPerFrame: _vmStr.desktop.maxBytesPerFrame,
    maxInflightRequests: _vmStr.desktop.maxInflightBatches,
    maxCoalesceGapBytes: _vmStr.desktop.coalesceMaxGapBytes,
    maxCoalescedSpanBytes: _vmStr.desktop.coalesceMaxSpanBytes,
    lookAheadSec: _vmStr.desktop.prefetchLookAheadSec,
  }),
  mobile_thermal: Object.freeze({
    maxPagesPerFrame: _vmStr.mobile_thermal.maxPagesPerFrame,
    maxBytesPerFrame: _vmStr.mobile_thermal.maxBytesPerFrame,
    maxInflightRequests: _vmStr.mobile_thermal.maxInflightBatches,
    maxCoalesceGapBytes: _vmStr.mobile_thermal.coalesceMaxGapBytes,
    maxCoalescedSpanBytes: _vmStr.mobile_thermal.coalesceMaxSpanBytes,
    lookAheadSec: _vmStr.mobile_thermal.prefetchLookAheadSec,
  }),
});

/**
 * 将同一资产 URL 内物理字节相邻的缺页请求合并为少量连续 HTTP Range 206 批量请求（降 3~6× 网络/磁盘 IO 往返）。
 * @param {Array<{ globalPageId: number, url: string, byteOffset: number, byteLength: number, priority?: number }>} pageReqs
 */
export function coalescePageRangeRequests(pageReqs, { maxGapBytes = 8192, maxSpanBytes = 524288 } = {}) {
  if (!Array.isArray(pageReqs) || pageReqs.length === 0) return [];
  const byUrl = new Map();
  for (let i = 0; i < pageReqs.length; i += 1) {
    const r = pageReqs[i];
    if (!r || !Number.isFinite(r.byteOffset) || !(r.byteLength > 0)) continue;
    const key = String(r.url || '__mem__');
    let list = byUrl.get(key);
    if (!list) { list = []; byUrl.set(key, list); }
    list.push(r);
  }
  const batches = [];
  for (const [url, list] of byUrl.entries()) {
    list.sort((a, b) => a.byteOffset - b.byteOffset);
    let cur = null;
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      const rEnd = r.byteOffset + r.byteLength;
      if (!cur) {
        cur = { url, startByte: r.byteOffset, endByte: rEnd, maxPriority: r.priority || 0, pages: [r] };
        continue;
      }
      const gap = r.byteOffset - cur.endByte;
      const newSpan = Math.max(cur.endByte, rEnd) - cur.startByte;
      if (gap >= 0 && gap <= maxGapBytes && newSpan <= maxSpanBytes) {
        cur.endByte = Math.max(cur.endByte, rEnd);
        cur.maxPriority = Math.max(cur.maxPriority, r.priority || 0);
        cur.pages.push(r);
      } else {
        batches.push(cur);
        cur = { url, startByte: r.byteOffset, endByte: rEnd, maxPriority: r.priority || 0, pages: [r] };
      }
    }
    if (cur) batches.push(cur);
  }
  batches.sort((a, b) => b.maxPriority - a.maxPriority);
  return batches;
}

/**
 * 基于相机速度向量的前瞻预取打分：预测相机 lookAheadSec 秒后的位置，提前筛出即将进入高精区的非驻留页。
 */
export function predictPrefetchPages({
  camPos3,
  camVel3,
  assetBounds = [], // [{ assetIndex, center3:[x,y,z], radius, pendingPageIds: number[] }]
  lookAheadSec = 0.35,
  projScale = 900,
  minScorePx = 6.0,
  maxCandidates = 8,
} = {}) {
  const px = (camPos3?.[0] || 0) + (camVel3?.[0] || 0) * lookAheadSec;
  const py = (camPos3?.[1] || 0) + (camVel3?.[1] || 0) * lookAheadSec;
  const pz = (camPos3?.[2] || 0) + (camVel3?.[2] || 0) * lookAheadSec;
  const scored = [];
  for (let i = 0; i < assetBounds.length; i += 1) {
    const a = assetBounds[i];
    if (!a || !Array.isArray(a.pendingPageIds) || a.pendingPageIds.length === 0) continue;
    const dx = (a.center3?.[0] || 0) - px;
    const dy = (a.center3?.[1] || 0) - py;
    const dz = (a.center3?.[2] || 0) - pz;
    const dist = Math.max(0.5, Math.hypot(dx, dy, dz) - (a.radius || 1));
    const screenPx = ((a.radius || 1) / dist) * projScale;
    if (screenPx < minScorePx) continue;
    for (let k = 0; k < a.pendingPageIds.length; k += 1) {
      scored.push({ globalPageId: a.pendingPageIds[k], priority: Math.round(screenPx * 10) });
    }
  }
  scored.sort((a, b) => b.priority - a.priority);
  return scored.slice(0, Math.max(1, Math.trunc(maxCandidates)));
}

function readStreamingProfileFromRegistry(configRegistry, thermal) {
  const s = configRegistry.getDomain('virtual-mesh').streaming;
  const p = thermal ? s.mobile_thermal : s.desktop;
  return {
    maxPagesPerFrame: p.maxPagesPerFrame,
    maxBytesPerFrame: p.maxBytesPerFrame,
    maxInflightRequests: p.maxInflightBatches,
    maxCoalesceGapBytes: p.coalesceMaxGapBytes,
    maxCoalescedSpanBytes: p.coalesceMaxSpanBytes,
    lookAheadSec: p.prefetchLookAheadSec,
  };
}

/** 创建独立流式页调度器（含每帧字节预算、热控降档、相邻 Range 合并与 virtual-mesh.json 运行期真热更新）。 */
export function createVmStreamingScheduler({
  profile = 'desktop',
  overrides = null,
  configRegistry = getDefaultFtConfigRegistry(),
} = {}) {
  let thermalThrottled = profile === 'mobile_thermal';
  let cfg = { ...readStreamingProfileFromRegistry(configRegistry, thermalThrottled), ...(overrides || {}) };
  let disposed = false;
  const cooldownUntil = new Map(); // globalPageId -> timestampMs
  const retryCounts = new Map();
  let totalRawRequests = 0, totalCoalescedRequests = 0, totalBytesScheduled = 0, totalPrefetchScheduled = 0;

  function refreshFromConfig() {
    cfg = { ...readStreamingProfileFromRegistry(configRegistry, thermalThrottled), ...(overrides || {}) };
  }

  const unsubConfig = configRegistry.onChange(({ domain }) => {
    if (!disposed && domain === 'virtual-mesh') refreshFromConfig();
  });

  function setThermalThrottle(flag) {
    thermalThrottled = Boolean(flag);
    refreshFromConfig();
  }

  function markPageFailed(globalPageId, nowMs = Date.now()) {
    const tries = (retryCounts.get(globalPageId) || 0) + 1;
    retryCounts.set(globalPageId, tries);
    const delay = Math.min(8000, 250 * (1 << Math.min(5, tries - 1)));
    cooldownUntil.set(globalPageId, nowMs + delay);
    return delay;
  }

  function markPageSucceeded(globalPageId) {
    retryCounts.delete(globalPageId);
    cooldownUntil.delete(globalPageId);
  }

  /** 按优先级 + 字节预算 + 并发额度筛选本帧可发的页，并输出合并后的 Range 206 批次。 */
  function planFrameStreamingBatch({
    gpuFeedbackReqs = [],  // [{ globalPageId, url, byteOffset, byteLength, priority }]
    prefetchReqs = [],
    inflightCount = 0,
    nowMs = Date.now(),
  } = {}) {
    const availSlots = Math.max(0, cfg.maxInflightRequests - Math.max(0, inflightCount));
    if (availSlots <= 0) return { batches: [], selectedPages: [], bytesPlanned: 0 };

    const seen = new Set();
    const merged = [];
    for (const r of gpuFeedbackReqs) {
      if (!r || seen.has(r.globalPageId)) continue;
      if ((cooldownUntil.get(r.globalPageId) || 0) > nowMs) continue;
      seen.add(r.globalPageId);
      merged.push({ ...r, isPrefetch: false });
    }
    for (const r of prefetchReqs) {
      if (!r || seen.has(r.globalPageId)) continue;
      if ((cooldownUntil.get(r.globalPageId) || 0) > nowMs) continue;
      seen.add(r.globalPageId);
      // 预测预取优先级略低于当前视口已缺页，确保先补当前画面
      merged.push({ ...r, priority: Math.max(1, Math.floor((r.priority || 10) * 0.5)), isPrefetch: true });
    }
    merged.sort((a, b) => (b.priority || 0) - (a.priority || 0));

    const selected = [];
    let bytesAcc = 0;
    for (let i = 0; i < merged.length && selected.length < cfg.maxPagesPerFrame; i += 1) {
      const item = merged[i];
      const sz = Math.max(1, Number(item.byteLength) || 0);
      if (selected.length > 0 && bytesAcc + sz > cfg.maxBytesPerFrame) continue;
      selected.push(item);
      bytesAcc += sz;
      if (item.isPrefetch) totalPrefetchScheduled += 1;
    }

    const batches = coalescePageRangeRequests(selected, {
      maxGapBytes: cfg.maxCoalesceGapBytes,
      maxSpanBytes: cfg.maxCoalescedSpanBytes,
    }).slice(0, availSlots);

    totalRawRequests += selected.length;
    totalCoalescedRequests += batches.length;
    totalBytesScheduled += bytesAcc;
    return { batches, selectedPages: selected, bytesPlanned: bytesAcc };
  }

  /** 执行单个合并后的 Range 206 请求并切片分发给每页回调（零多余拷贝 subarray）。 */
  async function executeCoalescedRangeBatch(batch, { fetchImpl = globalThis.fetch, onPageSlice = null } = {}) {
    if (!batch || !batch.pages?.length || typeof fetchImpl !== 'function') return 0;
    const endInclusive = batch.endByte - 1;
    const resp = await fetchImpl(batch.url, { headers: { Range: `bytes=${batch.startByte}-${endInclusive}` } });
    if (!resp.ok && resp.status !== 206) {
      for (const p of batch.pages) markPageFailed(p.globalPageId);
      return 0;
    }
    const u8 = new Uint8Array(await resp.arrayBuffer());
    const baseOffset = resp.status === 206 ? batch.startByte : 0;
    let delivered = 0;
    for (let i = 0; i < batch.pages.length; i += 1) {
      const p = batch.pages[i];
      const rel = p.byteOffset - baseOffset;
      if (rel >= 0 && rel + p.byteLength <= u8.byteLength) {
        const slice = u8.subarray(rel, rel + p.byteLength);
        markPageSucceeded(p.globalPageId);
        onPageSlice?.(p.globalPageId, slice, p);
        delivered += 1;
      }
    }
    return delivered;
  }

  return {
    planFrameStreamingBatch,
    executeCoalescedRangeBatch,
    setThermalThrottle,
    markPageFailed,
    markPageSucceeded,
    get isThermalThrottled() { return thermalThrottled; },
    get config() { return { ...cfg }; },
    getStats: () => ({
      thermalThrottled,
      totalRawRequests,
      totalCoalescedRequests,
      coalesceSavingRatio: totalRawRequests > 0 ? Number((1 - totalCoalescedRequests / totalRawRequests).toFixed(3)) : 0,
      totalBytesScheduled,
      totalPrefetchScheduled,
      disposed,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      cooldownUntil.clear();
      retryCounts.clear();
    },
  };
}

// FtWorldPartitionStreamer.js — 大世界 SubScene 网格细胞异步流式装卸状态机（直连 async-loader + IndexedDB、滞回防抖、速度前向预取、每帧预算上限与 4 轮 +0/+0 · <=320L · 决策 #174）。

import { sanitizeFinite } from '../core/NumericGuards.js';
import { formatChunkKey } from '../foundation/world-streaming/index.js';
import { FT_ASYNC_PRIORITIES } from '../async-loader/index.js';

export const FT_PARTITION_CELL_STATES = Object.freeze({ UNLOADED: 'UNLOADED', LOADING: 'LOADING', ACTIVE: 'ACTIVE', UNLOADING: 'UNLOADING' });

function readVec3(raw, fallback = [0, 0, 0]) {
  if (!raw) return [fallback[0], fallback[1], fallback[2]];
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) return [sanitizeFinite(raw[0], fallback[0]), sanitizeFinite(raw[1], fallback[1]), sanitizeFinite(raw[2], fallback[2])];
  return [sanitizeFinite(raw.x, fallback[0]), sanitizeFinite(raw.y, fallback[1]), sanitizeFinite(raw.z, fallback[2])];
}

/** 创建大世界 World Partition / SubScene 异步流式装卸控制器（零 DOM / 零 Three 强依赖）。 */
export function createFtWorldPartitionStreamer({
  cellSizeM = 128, loadRadiusCells = 1, unloadRadiusCells = 2, hysteresisMeters = undefined,
  minCellX = -Infinity, maxCellX = Infinity, minCellZ = -Infinity, maxCellZ = Infinity,
  velocityPrefetchThresholdMps = 2.0, prefetchLeadCells = 1, maxActivationsPerFrame = 2, maxUnloadsPerFrame = 2,
  asyncLoader = null, resolveCellAssetRequest = null, loadCell = null, activateCell = null, unloadCell = null, onCellStateChange = null,
} = {}) {
  const safeCellSize = Math.max(4, sanitizeFinite(cellSizeM, 128));
  const safeLoadRadius = Math.max(0, Math.trunc(sanitizeFinite(loadRadiusCells, 1)));
  const safeUnloadRadius = Math.max(safeLoadRadius + 1, Math.trunc(sanitizeFinite(unloadRadiusCells, safeLoadRadius + 1)));
  const rawHyst = hysteresisMeters === null || hysteresisMeters === undefined ? safeCellSize * 0.12 : sanitizeFinite(hysteresisMeters, safeCellSize * 0.12);
  const safeHysteresis = Math.max(0, Math.min(safeCellSize * 0.42, rawHyst));
  const safePrefetchThreshold = Math.max(0.1, sanitizeFinite(velocityPrefetchThresholdMps, 2.0));
  const safePrefetchLead = Math.max(0, Math.min(4, Math.trunc(sanitizeFinite(prefetchLeadCells, 1))));
  const maxActPerFrame = Math.max(1, Math.trunc(sanitizeFinite(maxActivationsPerFrame, 2)));
  const maxUnloadPerFrame = Math.max(1, Math.trunc(sanitizeFinite(maxUnloadsPerFrame, 2)));

  const cells = new Map();
  const pendingActivations = [];
  const pendingUnloads = [];
  const desiredCells = new Map();

  let hasAnchor = false, anchorCellX = 0, anchorCellZ = 0;
  let originOffsetX = 0, originOffsetZ = 0;
  let generationSeq = 1;
  let totalLoaded = 0, totalActivated = 0, totalUnloaded = 0;
  let cacheHits = 0, canceledLoads = 0, prefetchRequests = 0, jitterPreventedCount = 0;
  let disposed = false;

  const isCellInWorldBounds = (cx, cz) => cx >= minCellX && cx <= maxCellX && cz >= minCellZ && cz <= maxCellZ;
  const cellCenterWorld = (cx, cz) => [(cx + 0.5) * safeCellSize - originOffsetX, 0, (cz + 0.5) * safeCellSize - originOffsetZ];
  const worldToCell = (wx, wz) => [Math.floor((wx + originOffsetX) / safeCellSize), Math.floor((wz + originOffsetZ) / safeCellSize)];

  function setRecordState(rec, nextState) {
    const prevState = rec.state;
    if (prevState === nextState) return;
    rec.state = nextState;
    if (typeof onCellStateChange === 'function') {
      try { onCellStateChange({ key: rec.key, cx: rec.cx, cz: rec.cz, from: prevState, to: nextState }); }
      catch (err) { console.debug?.('[FtWorldPartitionStreamer] state cb error:', err?.message || err); }
    }
  }

  function resolveAnchorCell(worldX, worldZ) {
    const [rawCx, rawCz] = worldToCell(worldX, worldZ);
    if (!hasAnchor) {
      hasAnchor = true; anchorCellX = rawCx; anchorCellZ = rawCz;
      return [anchorCellX, anchorCellZ];
    }
    if (rawCx === anchorCellX && rawCz === anchorCellZ) return [anchorCellX, anchorCellZ];
    // 滞回死区：相机仅越过边界不足 safeHysteresis 米时不切换锚点细胞，彻底根治边界抖动反复装卸
    const centerX = (anchorCellX + 0.5) * safeCellSize - originOffsetX;
    const centerZ = (anchorCellZ + 0.5) * safeCellSize - originOffsetZ;
    const halfSpan = safeCellSize * 0.5 + safeHysteresis;
    const movedX = Math.abs(worldX - centerX) > halfSpan;
    const movedZ = Math.abs(worldZ - centerZ) > halfSpan;
    if (!movedX && !movedZ) {
      jitterPreventedCount += 1;
      return [anchorCellX, anchorCellZ];
    }
    if (movedX) anchorCellX = rawCx;
    if (movedZ) anchorCellZ = rawCz;
    return [anchorCellX, anchorCellZ];
  }

  function cancelLoadingRecord(rec, reason = 'stale_partition_cell') {
    if (!rec || rec.state !== FT_PARTITION_CELL_STATES.LOADING) return false;
    rec.generation += 1;
    try { rec.controller?.abort?.(reason); } catch (err) { console.debug?.('[FtWorldPartitionStreamer] abort:', err?.message || err); }
    try { rec.loaderHandle?.cancel?.(); } catch (err) { console.debug?.('[FtWorldPartitionStreamer] loader cancel:', err?.message || err); }
    rec.controller = null; rec.loaderHandle = null; rec.payload = null;
    const actIdx = pendingActivations.indexOf(rec);
    if (actIdx >= 0) pendingActivations.splice(actIdx, 1);
    canceledLoads += 1;
    setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADED);
    cells.delete(rec.key);
    return true;
  }

  function startLoadingCell(cx, cz, key, isPrefetch) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };
    const gen = generationSeq++;
    const rec = {
      key, cx, cz, state: FT_PARTITION_CELL_STATES.LOADING, isPrefetch: Boolean(isPrefetch),
      generation: gen, controller, loaderHandle: null, payload: null, activeHandle: null, fromCache: false,
    };
    cells.set(key, rec);
    if (isPrefetch) prefetchRequests += 1;
    if (typeof onCellStateChange === 'function') {
      try { onCellStateChange({ key, cx, cz, from: FT_PARTITION_CELL_STATES.UNLOADED, to: FT_PARTITION_CELL_STATES.LOADING }); }
      catch (err) { console.debug?.('[FtWorldPartitionStreamer] load cb:', err?.message || err); }
    }

    const descriptor = { key, cx, cz, center: cellCenterWorld(cx, cz), cellSizeM: safeCellSize, isPrefetch: rec.isPrefetch };
    const onLoadResolved = (payload, fromCache = false) => {
      if (disposed || rec.generation !== gen || rec.state !== FT_PARTITION_CELL_STATES.LOADING || controller.signal.aborted) return;
      rec.payload = payload; rec.fromCache = Boolean(fromCache);
      rec.loaderHandle = null;
      totalLoaded += 1;
      if (rec.fromCache) cacheHits += 1;
      if (!pendingActivations.includes(rec)) pendingActivations.push(rec);
    };
    const onLoadRejected = (err) => {
      if (rec.generation !== gen || rec.state !== FT_PARTITION_CELL_STATES.LOADING) return;
      const aborted = Boolean(err?.aborted || err?.name === 'AbortError' || controller.signal.aborted);
      if (aborted) canceledLoads += 1;
      else console.debug?.('[FtWorldPartitionStreamer] cell load failed:', key, err?.message || err);
      rec.controller = null; rec.loaderHandle = null;
      setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADED);
      cells.delete(key);
    };

    if (asyncLoader && typeof asyncLoader.enqueue === 'function' && typeof resolveCellAssetRequest === 'function') {
      const assetReq = resolveCellAssetRequest(descriptor);
      if (assetReq) {
        const handle = asyncLoader.enqueue({
          id: assetReq.id || `partition_cell_${key}_${gen}`, tag: assetReq.tag || 'world_partition',
          priority: assetReq.priority ?? (isPrefetch ? FT_ASYNC_PRIORITIES.PREFETCH : FT_ASYNC_PRIORITIES.HIGH),
          boundsCenter: descriptor.center, boundsRadius: safeCellSize * 0.75, preferPersistentCache: true, ...assetReq,
        });
        rec.loaderHandle = handle;
        Promise.resolve(handle).then(async (assetData) => {
          const fromPersistent = Boolean(assetData?.fromIndexedDb || assetData?.fromCache);
          const finalPayload = typeof loadCell === 'function' ? await loadCell(descriptor, controller.signal, assetData) : assetData;
          onLoadResolved(finalPayload, fromPersistent);
        }).catch(onLoadRejected);
        return rec;
      }
    }
    if (typeof loadCell === 'function') {
      Promise.resolve(loadCell(descriptor, controller.signal, null)).then((res) => onLoadResolved(res, Boolean(res?.fromCache || res?.fromIndexedDb))).catch(onLoadRejected);
    } else {
      onLoadResolved({ key, cx, cz, autoStub: true }, false);
    }
    return rec;
  }

  function pumpFrameBudgets(anchorX, anchorZ) {
    // 1. 按距离由近到远激活已加载完成的细胞（严格受每帧 maxActivationsPerFrame 上限控制）
    if (pendingActivations.length > 1) {
      pendingActivations.sort((a, b) => Math.hypot(a.cx - anchorX, a.cz - anchorZ) - Math.hypot(b.cx - anchorX, b.cz - anchorZ));
    }
    let activatedThisFrame = 0;
    while (pendingActivations.length > 0 && activatedThisFrame < maxActPerFrame) {
      const rec = pendingActivations.shift();
      if (!rec || rec.state !== FT_PARTITION_CELL_STATES.LOADING || !cells.has(rec.key)) continue;
      if (!desiredCells.has(rec.key)) {
        // 加载期间目标已失效，直接丢弃不激活防内存泄漏
        rec.payload = null; rec.controller = null;
        canceledLoads += 1;
        setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADED);
        cells.delete(rec.key);
        continue;
      }
      const desc = { key: rec.key, cx: rec.cx, cz: rec.cz, center: cellCenterWorld(rec.cx, rec.cz), cellSizeM: safeCellSize };
      rec.activeHandle = typeof activateCell === 'function' ? activateCell(desc, rec.payload) : rec.payload;
      setRecordState(rec, FT_PARTITION_CELL_STATES.ACTIVE);
      totalActivated += 1;
      activatedThisFrame += 1;
    }

    // 2. 按每帧 maxUnloadsPerFrame 上限卸载移出滞回环的细胞
    let unloadedThisFrame = 0;
    while (pendingUnloads.length > 0 && unloadedThisFrame < maxUnloadPerFrame) {
      const rec = pendingUnloads.shift();
      if (!rec || rec.state !== FT_PARTITION_CELL_STATES.UNLOADING) continue;
      const desc = { key: rec.key, cx: rec.cx, cz: rec.cz, center: cellCenterWorld(rec.cx, rec.cz), cellSizeM: safeCellSize };
      if (typeof unloadCell === 'function') {
        try { unloadCell(desc, rec.payload, rec.activeHandle); }
        catch (err) { console.debug?.('[FtWorldPartitionStreamer] unloadCell error:', err?.message || err); }
      }
      rec.payload = null; rec.activeHandle = null; rec.controller = null; rec.loaderHandle = null;
      setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADED);
      cells.delete(rec.key);
      totalUnloaded += 1;
      unloadedThisFrame += 1;
    }
    return { activatedThisFrame, unloadedThisFrame };
  }

  /** 每帧根据相机位置与速度矢量更新目标网格、前向预取、过时取消与每帧预算装卸。 */
  function update({ position = [0, 0, 0], velocity = [0, 0, 0], forward = [0, 0, -1] } = {}) {
    if (disposed) return { activatedThisFrame: 0, unloadedThisFrame: 0, canceledThisFrame: 0 };
    const pos = readVec3(position), vel = readVec3(velocity), fwd = readVec3(forward, [0, 0, -1]);
    asyncLoader?.updateCameraState?.({ eye: pos, velocity: vel, forward: fwd });
    asyncLoader?.pumpMainThreadUploads?.();

    const [ax, az] = resolveAnchorCell(pos[0], pos[2]);
    desiredCells.clear();

    // 加载环：以锚点为中心的 (2*loadRadius+1)^2 细胞
    for (let dz = -safeLoadRadius; dz <= safeLoadRadius; dz += 1) {
      for (let dx = -safeLoadRadius; dx <= safeLoadRadius; dx += 1) {
        const cx = ax + dx, cz = az + dz;
        if (!isCellInWorldBounds(cx, cz)) continue;
        desiredCells.set(formatChunkKey(cx, cz), { cx, cz, isPrefetch: false });
      }
    }

    // 速度矢量前向预测：沿运动方向额外预取前导细胞
    const speedXZ = Math.hypot(vel[0], vel[2]);
    if (safePrefetchLead > 0 && speedXZ >= safePrefetchThreshold) {
      const dirX = vel[0] / speedXZ, dirZ = vel[2] / speedXZ;
      for (let step = 1; step <= safePrefetchLead; step += 1) {
        const leadDist = safeLoadRadius + step;
        const pCx = ax + Math.round(dirX * leadDist);
        const pCz = az + Math.round(dirZ * leadDist);
        if (!isCellInWorldBounds(pCx, pCz)) continue;
        const pKey = formatChunkKey(pCx, pCz);
        if (!desiredCells.has(pKey)) desiredCells.set(pKey, { cx: pCx, cz: pCz, isPrefetch: true });
      }
    }

    // 1. 取消已过时的在途加载（如玩家转向或远离预取细胞）+ 滞回卸载超界 ACTIVE 细胞
    let canceledThisFrame = 0;
    for (const rec of Array.from(cells.values())) {
      const chebyshev = Math.max(Math.abs(rec.cx - ax), Math.abs(rec.cz - az));
      const inDesired = desiredCells.has(rec.key);
      if (rec.state === FT_PARTITION_CELL_STATES.LOADING && !inDesired) {
        if (cancelLoadingRecord(rec, 'out_of_desired_partition')) canceledThisFrame += 1;
      } else if (rec.state === FT_PARTITION_CELL_STATES.ACTIVE && !inDesired && chebyshev >= safeUnloadRadius) {
        setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADING);
        if (!pendingUnloads.includes(rec)) pendingUnloads.push(rec);
      } else if (rec.state === FT_PARTITION_CELL_STATES.UNLOADING && inDesired) {
        // 卸载排队期间玩家折返，直接恢复 ACTIVE 避免无谓重加载
        const uIdx = pendingUnloads.indexOf(rec);
        if (uIdx >= 0) pendingUnloads.splice(uIdx, 1);
        setRecordState(rec, FT_PARTITION_CELL_STATES.ACTIVE);
      }
    }

    // 2. 启动尚未跟踪的目标细胞加载（按距离排序优先近细胞）
    const toLoad = [];
    for (const [key, spec] of desiredCells.entries()) if (!cells.has(key)) toLoad.push({ key, ...spec });
    toLoad.sort((a, b) => Math.hypot(a.cx - ax, a.cz - az) - Math.hypot(b.cx - ax, b.cz - az));
    for (let i = 0; i < toLoad.length; i += 1) startLoadingCell(toLoad[i].cx, toLoad[i].cz, toLoad[i].key, toLoad[i].isPrefetch);

    const budgetRes = pumpFrameBudgets(ax, az);
    return { ...budgetRes, canceledThisFrame, anchorCell: [ax, az] };
  }

  function unloadAll() {
    desiredCells.clear();
    for (const rec of Array.from(cells.values())) {
      if (rec.state === FT_PARTITION_CELL_STATES.LOADING) {
        cancelLoadingRecord(rec, 'unload_all');
      } else if (rec.state === FT_PARTITION_CELL_STATES.ACTIVE || rec.state === FT_PARTITION_CELL_STATES.UNLOADING) {
        setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADING);
        const desc = { key: rec.key, cx: rec.cx, cz: rec.cz, center: cellCenterWorld(rec.cx, rec.cz), cellSizeM: safeCellSize };
        if (typeof unloadCell === 'function') {
          try { unloadCell(desc, rec.payload, rec.activeHandle); }
          catch (err) { console.debug?.('[FtWorldPartitionStreamer] unloadAll error:', err?.message || err); }
        }
        rec.payload = null; rec.activeHandle = null; rec.controller = null; rec.loaderHandle = null;
        setRecordState(rec, FT_PARTITION_CELL_STATES.UNLOADED);
        cells.delete(rec.key);
        totalUnloaded += 1;
      }
    }
    pendingActivations.length = 0; pendingUnloads.length = 0; hasAnchor = false;
  }

  function getPartitionStats() {
    let activeCount = 0, loadingCount = 0, unloadingCount = 0;
    for (const rec of cells.values()) {
      if (rec.state === FT_PARTITION_CELL_STATES.ACTIVE) activeCount += 1;
      else if (rec.state === FT_PARTITION_CELL_STATES.LOADING) loadingCount += 1;
      else if (rec.state === FT_PARTITION_CELL_STATES.UNLOADING) unloadingCount += 1;
    }
    return {
      cellSizeM: safeCellSize, loadRadiusCells: safeLoadRadius, unloadRadiusCells: safeUnloadRadius,
      trackedCount: cells.size, activeCount, loadingCount, unloadingCount,
      pendingActivations: pendingActivations.length, pendingUnloads: pendingUnloads.length,
      totalLoaded, totalActivated, totalUnloaded, cacheHits, canceledLoads, prefetchRequests, jitterPreventedCount,
      anchorCell: hasAnchor ? [anchorCellX, anchorCellZ] : null, disposed,
    };
  }

  return {
    update, unloadAll,
    pumpBudgets: () => pumpFrameBudgets(anchorCellX, anchorCellZ),
    getCellState: (cx, cz) => cells.get(formatChunkKey(cx, cz))?.state || FT_PARTITION_CELL_STATES.UNLOADED,
    getActiveCellKeys: () => Array.from(cells.values()).filter((r) => r.state === FT_PARTITION_CELL_STATES.ACTIVE).map((r) => r.key),
    getLoadingCellKeys: () => Array.from(cells.values()).filter((r) => r.state === FT_PARTITION_CELL_STATES.LOADING).map((r) => r.key),
    getDesiredCellKeys: () => Array.from(desiredCells.keys()),
    applyOriginShift(dx = 0, _dy = 0, dz = 0) { originOffsetX += sanitizeFinite(dx, 0); originOffsetZ += sanitizeFinite(dz, 0); },
    getPartitionStats,
    dispose() { if (disposed) return; unloadAll(); disposed = true; },
  };
}

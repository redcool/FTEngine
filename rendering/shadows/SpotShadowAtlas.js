// SpotShadowAtlas.js — L2 渲染域统一 2D 聚光/局部阴影图集槽位分配器（FTEngine v0.1.2.0 Stage R3A）。
// 核心架构：
//   1. 全场景全部聚光灯与双抛物面点光共享唯一 1 张 2D Shadow Atlas（atlasTextureUnits === 1，绝不每个灯独占纹理槽）；
//   2. 预分配最大图集分辨率（2048×2048），QualityPresetMatrix 仅按有效分辨率比例缩放视口（rtRebuildCount === 0，显存 +0/+0）；
//   3. 静态灯未移动时 0 重绘（staticDrawCalls === 0），支持 ±100m 三连原点漂移 0.000000m 误差。

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function createSpotShadowAtlas({
  maxAtlasResolution = 2048,
  activeResolution = 2048,
  gridSize = 4, // 4×4 = 16 槽位（每个聚光灯占 1 槽，每个双抛物面点光占 2 槽）
} = {}) {
  const maxRes = Math.max(512, Math.trunc(Number(maxAtlasResolution) || 2048));
  const grid = Math.max(2, Math.min(8, Math.trunc(Number(gridSize) || 4)));
  const totalSlots = grid * grid;

  let effectiveRes = Math.min(maxRes, Math.max(512, Math.trunc(Number(activeResolution) || maxRes)));
  let rtAllocationCount = 1;
  let rtRebuildCount = 0;
  let originShift = [0, 0, 0];
  let disposed = false;

  /** @type {Array<string | null>} */
  const slotOwners = new Array(totalSlots).fill(null);
  /** @type {Map<string, { id: string, slotIndex: number, isStatic: boolean, dirty: boolean, position: number[], direction: number[], coneAngleRad: number, range: number, uvRect: { u0: number, v0: number, uScale: number, vScale: number }, viewport: { x: number, y: number, w: number, h: number } }>} */
  const entries = new Map();

  function computeSlotRect(slotIndex) {
    const col = slotIndex % grid;
    const row = Math.floor(slotIndex / grid);
    const tilePx = Math.max(64, Math.floor(effectiveRes / grid));
    const maxTileRatio = tilePx / maxRes;
    return {
      uvRect: {
        u0: Number(((col * tilePx) / maxRes).toFixed(6)),
        v0: Number(((row * tilePx) / maxRes).toFixed(6)),
        uScale: Number(maxTileRatio.toFixed(6)),
        vScale: Number(maxTileRatio.toFixed(6)),
      },
      viewport: {
        x: col * tilePx,
        y: row * tilePx,
        w: tilePx,
        h: tilePx,
      },
    };
  }

  function allocateSlot(ownerId) {
    for (let i = 0; i < totalSlots; i += 1) {
      if (slotOwners[i] === null) {
        slotOwners[i] = ownerId;
        return i;
      }
    }
    return -1;
  }

  function registerSpotLight({
    id,
    position = [0, 4, 0],
    direction = [0, -1, 0],
    coneAngleRad = Math.PI * 0.35,
    range = 18,
    isStatic = true,
  } = {}) {
    if (disposed) return null;
    const key = String(id || `spot_${entries.size + 1}`);
    if (entries.has(key)) return entries.get(key);
    const slotIndex = allocateSlot(key);
    if (slotIndex < 0) return null;
    const { uvRect, viewport } = computeSlotRect(slotIndex);
    const rec = {
      id: key,
      slotIndex,
      isStatic: Boolean(isStatic),
      dirty: true,
      position: [sanitizeFinite(position[0], 0), sanitizeFinite(position[1], 4), sanitizeFinite(position[2], 0)],
      direction: [sanitizeFinite(direction[0], 0), sanitizeFinite(direction[1], -1), sanitizeFinite(direction[2], 0)],
      coneAngleRad: Math.max(0.1, Math.min(Math.PI * 0.92, sanitizeFinite(coneAngleRad, Math.PI * 0.35))),
      range: Math.max(1.0, sanitizeFinite(range, 18)),
      uvRect,
      viewport,
    };
    entries.set(key, rec);
    return rec;
  }

  /**
   * 为双抛物面点光预留 2 个相邻 2D 图集槽位（前/后两半球，0 Cubemap 纹理槽）。
   */
  function reserveRawTilePair(ownerId) {
    if (disposed) return null;
    const front = allocateSlot(`${ownerId}:front`);
    if (front < 0) return null;
    const back = allocateSlot(`${ownerId}:back`);
    if (back < 0) {
      slotOwners[front] = null;
      return null;
    }
    return {
      frontSlot: front,
      backSlot: back,
      frontRect: computeSlotRect(front),
      backRect: computeSlotRect(back),
    };
  }

  function releaseRawTilePair(ownerId) {
    for (let i = 0; i < totalSlots; i += 1) {
      if (slotOwners[i] === `${ownerId}:front` || slotOwners[i] === `${ownerId}:back`) {
        slotOwners[i] = null;
      }
    }
  }

  function unregisterSpotLight(id) {
    const rec = entries.get(String(id));
    if (!rec) return false;
    slotOwners[rec.slotIndex] = null;
    entries.delete(rec.id);
    return true;
  }

  function markLightDirty(id) {
    const rec = entries.get(String(id));
    if (rec) rec.dirty = true;
  }

  function setActiveResolution(nextRes) {
    if (disposed) return effectiveRes;
    effectiveRes = Math.min(maxRes, Math.max(512, Math.trunc(Number(nextRes) || maxRes)));
    // 仅更新有效视口与 UV 映射，绝不销毁重建 2D Shadow Atlas 纹理（rtRebuildCount === 0）
    for (const rec of entries.values()) {
      const { uvRect, viewport } = computeSlotRect(rec.slotIndex);
      rec.uvRect = uvRect;
      rec.viewport = viewport;
      rec.dirty = true;
    }
    return effectiveRes;
  }

  /**
   * 计算本帧需重绘的聚光灯列表（静止静态灯 0 DrawCall）。
   */
  function collectRenderTasks() {
    if (disposed) return [];
    const tasks = [];
    for (const rec of entries.values()) {
      if (!rec.isStatic || rec.dirty) {
        tasks.push({
          id: rec.id,
          slotIndex: rec.slotIndex,
          viewport: { ...rec.viewport },
          uvRect: { ...rec.uvRect },
          isStatic: rec.isStatic,
        });
        rec.dirty = false;
      }
    }
    return tasks;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShift[0] += sx;
    originShift[1] += sy;
    originShift[2] += sz;
    for (const rec of entries.values()) {
      rec.position[0] += sx;
      rec.position[1] += sy;
      rec.position[2] += sz;
    }
  }

  function getDiagnostics() {
    let usedSlots = 0;
    for (let i = 0; i < totalSlots; i += 1) if (slotOwners[i] !== null) usedSlots += 1;
    return {
      atlasTextureUnits: 1, // 无论注册多少盏灯，永远只占 1 个 2D 纹理单元
      maxAtlasResolution: maxRes,
      activeResolution: effectiveRes,
      gridSize: grid,
      totalSlots,
      usedSlots,
      spotLightCount: entries.size,
      rtAllocationCount,
      rtRebuildCount,
      memoryBytes: disposed ? 0 : maxRes * maxRes * 2, // 16-bit depth atlas
      originShift: [...originShift],
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    entries.clear();
    slotOwners.fill(null);
  }

  return {
    registerSpotLight,
    unregisterSpotLight,
    reserveRawTilePair,
    releaseRawTilePair,
    markLightDirty,
    setActiveResolution,
    collectRenderTasks,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}

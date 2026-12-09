// TextureArrayAndMipStreamer.js — 分档 Texture2DArray（512/1024/2048）+ 主角独立 2K 槽位直绑 + 距离驱动 Mip 流式与显存硬预算 LRU 池。
// 职责：
//   1. 公共材质按 512 / 1024 / 2048 三档 Texture2DArray 分配连续 layerIndex（严守 WebGL2 MAX_ARRAY_TEXTURE_LAYERS 上限），
//      由 MaterialTableBuffer 的 materialId 索引，绝不打断合批。
//   2. 同步支持主角 / 关键 NPC / Boss 独立 2K PBR 槽位直绑（dedicatedSlot），释放重纹理表现上限。
//   3. 距离驱动 Mipmap 流式加载：所有纹理默认秒驻低清 Base Mip 防白模，走近按帧预算升至高 Mip，走远或触碰显存硬预算池
//      （softBudgetBytes / hardBudgetBytes）自动按 LRU 降级回 Base Mip，严防手机/SteamDeck OOM。

import {
  GPU_TEXTURE_FORMATS,
  estimateTextureVramBytes,
} from './Ktx2RuntimeTranscoder.js';

export const TEXTURE_ARRAY_TIERS = Object.freeze([512, 1024, 2048]);

const DEFAULT_MAX_LAYERS_BY_TIER = Object.freeze({
  512: 256,
  1024: 128,
  2048: 64,
});

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 将任意纹理分辨率就近规范化至 512 / 1024 / 2048 三档。
 */
export function resolveTextureArrayTier(width, height) {
  const maxDim = Math.max(sanitizeFinite(width, 512), sanitizeFinite(height, 512));
  if (maxDim <= 512) return 512;
  if (maxDim <= 1024) return 1024;
  return 2048;
}

/**
 * 按相机距离计算目标 Mip 级别（0 = 全分辨率，数字越大越低清）。
 */
export function computeDesiredMipLevel(distanceMeters, maxMipLevel, thresholds = [20, 50, 110]) {
  const d = Math.max(0, sanitizeFinite(distanceMeters, 0));
  const maxLv = Math.max(0, Math.floor(maxMipLevel));
  if (d <= thresholds[0]) return 0;
  if (d <= thresholds[1]) return Math.min(maxLv, 1);
  if (d <= thresholds[2]) return Math.min(maxLv, 2);
  return maxLv;
}

/**
 * 创建三档 Texture2DArray 槽位分配器 + 距离驱动 Mip 流式管理器与显存硬预算 LRU 池。
 */
export function createTextureArrayAndMipStreamer(options = {}) {
  const softBudgetBytes = Math.max(
    1024 * 1024,
    Math.floor(sanitizeFinite(options.softBudgetBytes, 192 * 1024 * 1024))
  );
  const hardBudgetBytes = Math.max(
    softBudgetBytes,
    Math.floor(sanitizeFinite(options.hardBudgetBytes, 256 * 1024 * 1024))
  );
  const maxUpgradesPerFrame = Math.max(1, Math.floor(sanitizeFinite(options.maxUpgradesPerFrame, 4)));
  const mipDistanceThresholds = Array.isArray(options.mipDistanceThresholds) && options.mipDistanceThresholds.length >= 3
    ? options.mipDistanceThresholds
    : [20, 50, 110];

  const maxLayersByTier = {
    512: Math.max(1, Math.floor(sanitizeFinite(options.maxLayers512, DEFAULT_MAX_LAYERS_BY_TIER[512]))),
    1024: Math.max(1, Math.floor(sanitizeFinite(options.maxLayers1024, DEFAULT_MAX_LAYERS_BY_TIER[1024]))),
    2048: Math.max(1, Math.floor(sanitizeFinite(options.maxLayers2048, DEFAULT_MAX_LAYERS_BY_TIER[2048]))),
  };

  // 每档维护空闲层队列，实现 O(1) 槽位复用
  const tierAllocators = {};
  for (const tier of TEXTURE_ARRAY_TIERS) {
    tierAllocators[tier] = {
      tierSize: tier,
      maxLayers: maxLayersByTier[tier],
      highWater: 0,
      freeLayers: [],
      usedCount: 0,
    };
  }

  // 注册纹理表：assetId -> entry
  const assets = new Map();
  const dedicatedSlots = new Map(); // assetId -> slotInfo
  let frameTick = 0;
  let currentVramBytes = 0;
  let uncompressedEquivalentBytes = 0;
  let upgradesCompleted = 0;
  let downgradesCompleted = 0;
  let lruBudgetEvictions = 0;

  function computeResidentBytes(width, height, format, currentMipLevel, totalMipLevels, mapCount) {
    const startW = Math.max(1, width >> currentMipLevel);
    const startH = Math.max(1, height >> currentMipLevel);
    const remainingLevels = Math.max(1, totalMipLevels - currentMipLevel);
    return estimateTextureVramBytes(startW, startH, format, remainingLevels) * mapCount;
  }

  function allocateSharedLayer(tierSize) {
    const alloc = tierAllocators[tierSize];
    if (!alloc) throw new Error(`非法 Texture2DArray 分档尺寸：${tierSize}`);
    let layerIndex;
    if (alloc.freeLayers.length > 0) {
      layerIndex = alloc.freeLayers.pop();
    } else {
      if (alloc.highWater >= alloc.maxLayers) {
        throw new Error(`Texture2DArray[${tierSize}] 层数已满（上限 ${alloc.maxLayers}）`);
      }
      layerIndex = alloc.highWater;
      alloc.highWater += 1;
    }
    alloc.usedCount += 1;
    return layerIndex;
  }

  function releaseSharedLayer(tierSize, layerIndex) {
    const alloc = tierAllocators[tierSize];
    if (!alloc || layerIndex < 0) return;
    alloc.freeLayers.push(layerIndex);
    alloc.usedCount = Math.max(0, alloc.usedCount - 1);
  }

  /**
   * 登记纹理资产：自动分档进入 512/1024/2048 Texture2DArray 或主角独立 2K 直绑槽位，初始仅驻留低清 Base Mip 防白模。
   */
  function registerTextureAsset(spec) {
    if (!spec || !spec.id) throw new Error('registerTextureAsset 需要非空 id');
    const id = String(spec.id);
    if (assets.has(id)) return assets.get(id);

    const width = Math.max(64, Math.floor(sanitizeFinite(spec.width, 2048)));
    const height = Math.max(64, Math.floor(sanitizeFinite(spec.height, 2048)));
    const totalMipLevels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    const baseMipLevel = Math.max(
      0,
      Math.min(totalMipLevels - 1, Math.floor(sanitizeFinite(spec.baseMipLevel, Math.max(0, totalMipLevels - 8))))
    ); // 2048 -> baseMipLevel=4 (128x128) 秒显防白模
    const format = spec.format || GPU_TEXTURE_FORMATS.BC7_SRGB;
    const mapCount = Math.max(1, Math.floor(sanitizeFinite(spec.mapCount, 3))); // 默认 3 张 PBR 贴图套（Albedo+NormalXY+ORM）
    const dedicated = Boolean(spec.dedicated);

    let tierSize = null;
    let layerIndex = -1;
    let dedicatedSlotKey = null;

    if (dedicated) {
      dedicatedSlotKey = `dedicated_${id}`;
      dedicatedSlots.set(id, { slotKey: dedicatedSlotKey, width, height, format, mapCount });
    } else {
      tierSize = resolveTextureArrayTier(width, height);
      layerIndex = allocateSharedLayer(tierSize);
    }

    const initialBytes = computeResidentBytes(width, height, format, baseMipLevel, totalMipLevels, mapCount);
    const fullUncompressedBytes =
      estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.RGBA8_UNORM, totalMipLevels) * mapCount;

    const entry = {
      id,
      width,
      height,
      format,
      mapCount,
      totalMipLevels,
      baseMipLevel,
      currentMipLevel: baseMipLevel,
      desiredMipLevel: baseMipLevel,
      residentBytes: initialBytes,
      fullUncompressedBytes,
      dedicated,
      dedicatedSlotKey,
      tierSize,
      layerIndex,
      pinned: Boolean(spec.pinned),
      lastUsedFrame: frameTick,
      lastDistance: Infinity,
    };

    assets.set(id, entry);
    currentVramBytes += initialBytes;
    uncompressedEquivalentBytes += fullUncompressedBytes;
    return entry;
  }

  function unregisterTextureAsset(id) {
    const key = String(id);
    const entry = assets.get(key);
    if (!entry) return false;
    currentVramBytes = Math.max(0, currentVramBytes - entry.residentBytes);
    uncompressedEquivalentBytes = Math.max(0, uncompressedEquivalentBytes - entry.fullUncompressedBytes);
    if (entry.dedicated) {
      dedicatedSlots.delete(key);
    } else {
      releaseSharedLayer(entry.tierSize, entry.layerIndex);
    }
    return assets.delete(key);
  }

  function setEntryMipLevel(entry, nextMipLevel) {
    const clamped = Math.max(0, Math.min(entry.baseMipLevel, Math.floor(nextMipLevel)));
    if (clamped === entry.currentMipLevel) return 0;
    const prevBytes = entry.residentBytes;
    const nextBytes = computeResidentBytes(
      entry.width,
      entry.height,
      entry.format,
      clamped,
      entry.totalMipLevels,
      entry.mapCount
    );
    entry.currentMipLevel = clamped;
    entry.residentBytes = nextBytes;
    currentVramBytes += nextBytes - prevBytes;
    return nextBytes - prevBytes;
  }

  /**
   * 显存硬预算 LRU 降级：当显存超出目标阈值时，优先按最远距离 + 最久未使用（LRU）将非锁定纹理降回低清 Base Mip。
   */
  function enforceVramBudget(targetBytes = hardBudgetBytes, protectedIds = null) {
    if (currentVramBytes <= targetBytes) return 0;

    const candidates = [];
    for (const entry of assets.values()) {
      if (entry.pinned) continue;
      if (protectedIds && protectedIds.has(entry.id)) continue;
      if (entry.currentMipLevel >= entry.baseMipLevel) continue;
      candidates.push(entry);
    }

    // 优先回收：最久未用（lastUsedFrame 小）→ 距离更远（lastDistance 大）→ 占显存更大
    candidates.sort(
      (a, b) =>
        a.lastUsedFrame - b.lastUsedFrame ||
        b.lastDistance - a.lastDistance ||
        b.residentBytes - a.residentBytes
    );

    let evicted = 0;
    for (let i = 0; i < candidates.length && currentVramBytes > targetBytes; i += 1) {
      const entry = candidates[i];
      setEntryMipLevel(entry, entry.baseMipLevel);
      evicted += 1;
      downgradesCompleted += 1;
      lruBudgetEvictions += 1;
    }
    return evicted;
  }

  /**
   * 每帧距离驱动 Mip 流式调度（近景升高清、远景降级释放、超硬预算自动 LRU 回收）。
   * @param {{ x: number, y: number, z: number }} cameraPos
   * @param {Array<{ id: string, position: { x: number, y: number, z: number }, distance?: number }>} visibleTargets
   */
  function updateStreaming(cameraPos, visibleTargets = [], options = {}) {
    frameTick += 1;
    const upgradeLimit = Math.max(1, Math.floor(sanitizeFinite(options.maxUpgradesPerFrame, maxUpgradesPerFrame)));
    const upgradeQueue = [];
    const seenThisFrame = new Set();

    for (let i = 0; i < visibleTargets.length; i += 1) {
      const item = visibleTargets[i];
      const entry = assets.get(String(item.id));
      if (!entry) continue;

      const dist =
        item.distance !== undefined
          ? Math.max(0, sanitizeFinite(item.distance, 0))
          : Math.hypot(
              (item.position?.x ?? 0) - (cameraPos?.x ?? 0),
              (item.position?.y ?? 0) - (cameraPos?.y ?? 0),
              (item.position?.z ?? 0) - (cameraPos?.z ?? 0)
            );

      seenThisFrame.add(entry.id);
      entry.lastUsedFrame = frameTick;
      entry.lastDistance = dist;
      entry.desiredMipLevel = computeDesiredMipLevel(dist, entry.baseMipLevel, mipDistanceThresholds);

      if (entry.desiredMipLevel > entry.currentMipLevel) {
        // 走远：立即降级释放显存
        setEntryMipLevel(entry, entry.desiredMipLevel);
        downgradesCompleted += 1;
      } else if (entry.desiredMipLevel < entry.currentMipLevel) {
        upgradeQueue.push(entry);
      }
    }

    // 优先升级距离相机最近的纹理，且受每帧上传上限与显存硬预算约束
    upgradeQueue.sort((a, b) => a.lastDistance - b.lastDistance);
    let upgradedThisFrame = 0;

    for (let i = 0; i < upgradeQueue.length && upgradedThisFrame < upgradeLimit; i += 1) {
      const entry = upgradeQueue[i];
      const projectedBytes = computeResidentBytes(
        entry.width,
        entry.height,
        entry.format,
        entry.desiredMipLevel,
        entry.totalMipLevels,
        entry.mapCount
      );
      const delta = projectedBytes - entry.residentBytes;

      if (currentVramBytes + delta > hardBudgetBytes) {
        enforceVramBudget(Math.max(0, hardBudgetBytes - delta), new Set([entry.id]));
      }
      if (currentVramBytes + delta <= hardBudgetBytes) {
        setEntryMipLevel(entry, entry.desiredMipLevel);
        upgradedThisFrame += 1;
        upgradesCompleted += 1;
      }
    }

    // 若本帧结束后仍超过软预算，按 LRU 温和回收非本帧活跃视野的纹理（防止刚升级的近景纹理当帧抖动）
    if (currentVramBytes > softBudgetBytes) {
      enforceVramBudget(softBudgetBytes, seenThisFrame);
    }

    return {
      frameTick,
      upgradedThisFrame,
      currentVramBytes,
      softBudgetBytes,
      hardBudgetBytes,
      withinHardBudget: currentVramBytes <= hardBudgetBytes,
    };
  }

  function getStats() {
    const tierOccupancy = {};
    for (const tier of TEXTURE_ARRAY_TIERS) {
      tierOccupancy[tier] = {
        used: tierAllocators[tier].usedCount,
        max: tierAllocators[tier].maxLayers,
      };
    }
    return {
      totalAssets: assets.size,
      dedicatedSlotCount: dedicatedSlots.size,
      tierOccupancy,
      currentVramBytes,
      uncompressedEquivalentBytes,
      vramSavingRatio:
        uncompressedEquivalentBytes > 0 ? 1 - currentVramBytes / uncompressedEquivalentBytes : 0,
      softBudgetBytes,
      hardBudgetBytes,
      upgradesCompleted,
      downgradesCompleted,
      lruBudgetEvictions,
    };
  }

  return {
    softBudgetBytes,
    hardBudgetBytes,
    registerTextureAsset,
    unregisterTextureAsset,
    getAsset: (id) => assets.get(String(id)) || null,
    updateStreaming,
    enforceVramBudget,
    getStats,
  };
}

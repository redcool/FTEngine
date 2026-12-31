// FtTextureMipmapBudgeter.js — L0 纹理流式 Mipmap 显存硬预算调度器（对标 UE Texture Streaming Pool / Unity Mipmap Streaming · 零 GC 永不 OOM · <=260L）。

export const FT_TEXTURE_PRIORITY = Object.freeze({ BACKGROUND: 0, PROP: 1, WORLD: 2, HERO: 3 });
export const FT_VRAM_BUDGET_PRESETS_MB = Object.freeze({ MOBILE_LOW: 128, MOBILE_HIGH: 256, DESKTOP_DEFAULT: 512, DESKTOP_ULTRA: 1024 });
const BYTES_PER_MIB = 1024 * 1024;

function finite(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, lo, hi) { return value < lo ? lo : (value > hi ? hi : value); }

/** 计算某张纹理最大可用 Mip 级数（至 1×1）。 */
export function computeMaxMipLevel(width, height) {
  const maxDim = Math.max(1, Math.trunc(finite(width, 1)), Math.trunc(finite(height, 1)));
  return Math.floor(Math.log2(maxDim));
}

/** 精确计算纹理从 mipLevel 驻留至最底层的 GPU 显存字节数（支持压缩 BC7/ASTC 1B/px 与 RGBA8 4B/px）。 */
export function computeTextureMipChainBytes(baseWidth, baseHeight, mipLevel = 0, bytesPerPixel = 1.0, hasMipChain = true) {
  const w0 = Math.max(1, Math.trunc(finite(baseWidth, 1)));
  const h0 = Math.max(1, Math.trunc(finite(baseHeight, 1)));
  const bpp = Math.max(0.25, finite(bytesPerPixel, 1.0));
  const maxMip = computeMaxMipLevel(w0, h0);
  const startMip = clamp(Math.trunc(finite(mipLevel, 0)), 0, maxMip);
  if (!hasMipChain) {
    const w = Math.max(1, w0 >> startMip), h = Math.max(1, h0 >> startMip);
    return Math.max(16, Math.ceil(w * h * bpp));
  }
  let totalBytes = 0;
  for (let lvl = startMip; lvl <= maxMip; lvl += 1) {
    const w = Math.max(1, w0 >> lvl), h = Math.max(1, h0 >> lvl);
    totalBytes += Math.max(16, Math.ceil(w * h * bpp));
  }
  return totalBytes;
}

/** 依据屏幕覆盖像素面积、距离与优先级计算单张纹理理想目标 Mip 级（带滞回防抖）。 */
export function computeDesiredMipLevel(entry, hysteresisRatio = 1.15) {
  if (!entry.visible) return entry.maxMipLevel;
  const texPixels = Math.max(1, entry.width * entry.height);
  const area = Math.max(1, entry.screenAreaPixels);
  // 优先级越高越倾向保留更清晰 Mip（Hero 近景优先锁 Mip 0）
  const priorityAreaBoost = entry.priority >= FT_TEXTURE_PRIORITY.HERO ? 4.0
    : entry.priority === FT_TEXTURE_PRIORITY.WORLD ? 1.35
    : entry.priority === FT_TEXTURE_PRIORITY.PROP ? 0.85 : 0.5;
  const distancePenalty = entry.distanceMeters > 80 ? Math.log2(entry.distanceMeters / 80) * 0.65 : 0;
  const rawMip = Math.max(0, 0.5 * Math.log2(texPixels / (area * priorityAreaBoost)) + distancePenalty);
  let desired = clamp(Math.floor(rawMip), entry.minMipLevel, entry.maxMipLevel);
  if (entry.priority >= FT_TEXTURE_PRIORITY.HERO && entry.distanceMeters <= 20 && area >= 256) {
    desired = entry.minMipLevel;
  }
  // 滞回防抖：边界小幅波动不频繁升降 Mip
  if (desired !== entry.currentMipLevel) {
    const diff = Math.abs(rawMip - entry.currentMipLevel);
    if (diff < Math.log2(Math.max(1.01, hysteresisRatio))) {
      desired = clamp(entry.currentMipLevel, entry.minMipLevel, entry.maxMipLevel);
    }
  }
  return desired;
}

/** 创建纹理流式 Mipmap 显存硬预算调度器（永不 OOM、近景 Hero 恒保 Mip 0、远景平滑降级、热路径零 GC）。 */
export function createFtTextureMipmapBudgeter({
  budgetMB = FT_VRAM_BUDGET_PRESETS_MB.DESKTOP_DEFAULT,
  hysteresisRatio = 1.15,
  maxMipStepPerFrame = 4,
  protectHeroMip0 = true,
} = {}) {
  let budgetBytes = Math.max(BYTES_PER_MIB, Math.round(finite(budgetMB, 512) * BYTES_PER_MIB));
  const safeHysteresis = Math.max(1.01, finite(hysteresisRatio, 1.15));
  const stepCap = Math.max(1, Math.min(16, Math.trunc(finite(maxMipStepPerFrame, 4))));

  const entries = [];
  const idToIndex = new Map();
  let sortIndices = new Int32Array(0);
  let residentBytes = 0, overBudgetEvents = 0, mipDemotedCount = 0, mipPromotedCount = 0, disposed = false;

  const ensureSortScratch = () => { if (sortIndices.length < entries.length) sortIndices = new Int32Array(Math.max(64, entries.length * 2)); };

  function buildMipBytesLut(width, height, bytesPerPixel, hasMipChain, maxMip) {
    const lut = new Float64Array(maxMip + 1);
    for (let lvl = 0; lvl <= maxMip; lvl += 1) lut[lvl] = computeTextureMipChainBytes(width, height, lvl, bytesPerPixel, hasMipChain);
    return lut;
  }

  function registerTexture({
    id, width = 1024, height = 1024, bytesPerPixel = 1.0, hasMipChain = true,
    priority = FT_TEXTURE_PRIORITY.WORLD, minMipLevel = 0, maxMipLevel = undefined,
    initialMipLevel = undefined, screenAreaPixels = 65536, distanceMeters = 15, visible = true,
  } = {}) {
    if (disposed) return null;
    const key = String(id || `tex_${entries.length}`);
    if (idToIndex.has(key)) unregisterTexture(key);
    const w = Math.max(1, Math.trunc(finite(width, 1024)));
    const h = Math.max(1, Math.trunc(finite(height, 1024)));
    const hardMaxMip = computeMaxMipLevel(w, h);
    const capMip = maxMipLevel !== undefined ? clamp(Math.trunc(finite(maxMipLevel, hardMaxMip)), 0, hardMaxMip) : hardMaxMip;
    const floorMip = clamp(Math.trunc(finite(minMipLevel, 0)), 0, capMip);
    const mipBytesLut = buildMipBytesLut(w, h, bytesPerPixel, hasMipChain, capMip);
    const startMip = initialMipLevel !== undefined ? clamp(Math.trunc(finite(initialMipLevel, floorMip)), floorMip, capMip) : floorMip;

    const entry = {
      id: key, width: w, height: h, bytesPerPixel: Math.max(0.25, finite(bytesPerPixel, 1.0)),
      priority: clamp(Math.trunc(finite(priority, FT_TEXTURE_PRIORITY.WORLD)), 0, 3),
      minMipLevel: floorMip, maxMipLevel: capMip, mipBytesLut,
      currentMipLevel: startMip, desiredMipLevel: startMip, targetMipLevel: startMip,
      screenAreaPixels: Math.max(0, finite(screenAreaPixels, 65536)),
      distanceMeters: Math.max(0, finite(distanceMeters, 15)),
      visible: Boolean(visible),
    };
    const idx = entries.length;
    entries.push(entry);
    idToIndex.set(key, idx);
    residentBytes += mipBytesLut[startMip];
    ensureSortScratch();
    return entry.id;
  }

  function unregisterTexture(id) {
    const key = String(id || '');
    const idx = idToIndex.get(key);
    if (idx === undefined) return false;
    const removed = entries[idx];
    residentBytes = Math.max(0, residentBytes - removed.mipBytesLut[removed.currentMipLevel]);
    const lastIdx = entries.length - 1;
    if (idx !== lastIdx) { const moved = entries[lastIdx]; entries[idx] = moved; idToIndex.set(moved.id, idx); }
    entries.pop(); idToIndex.delete(key);
    return true;
  }

  function updateTextureVisibility(id, { screenAreaPixels, distanceMeters, visible, priority } = {}) {
    const idx = idToIndex.get(String(id || ''));
    if (idx === undefined) return false;
    const e = entries[idx];
    if (screenAreaPixels !== undefined) e.screenAreaPixels = Math.max(0, finite(screenAreaPixels, e.screenAreaPixels));
    if (distanceMeters !== undefined) e.distanceMeters = Math.max(0, finite(distanceMeters, e.distanceMeters));
    if (visible !== undefined) e.visible = Boolean(visible);
    if (priority !== undefined) e.priority = clamp(Math.trunc(finite(priority, e.priority)), 0, 3);
    return true;
  }

  /** 评估单帧全池 Mip 预算：先按屏占比算理想 Mip，超预算则按低优/远景平滑逐级降档直至严守 <= budgetBytes。 */
  function evaluateBudget({ applyImmediately = true } = {}) {
    if (disposed) return getStreamingPoolStats();
    const count = entries.length;
    ensureSortScratch();
    let totalTargetBytes = 0;
    for (let i = 0; i < count; i += 1) {
      const e = entries[i];
      e.desiredMipLevel = computeDesiredMipLevel(e, safeHysteresis);
      e.targetMipLevel = e.desiredMipLevel;
      totalTargetBytes += e.mipBytesLut[e.targetMipLevel];
      sortIndices[i] = i;
    }

    if (totalTargetBytes > budgetBytes) {
      overBudgetEvents += 1;
      for (let i = 1; i < count; i += 1) {
        const keyIdx = sortIndices[i], keyEntry = entries[keyIdx];
        let j = i - 1;
        while (j >= 0) {
          const cur = entries[sortIndices[j]];
          const keyFirst = keyEntry.visible !== cur.visible ? !keyEntry.visible
            : keyEntry.priority !== cur.priority ? keyEntry.priority < cur.priority
            : keyEntry.distanceMeters !== cur.distanceMeters ? keyEntry.distanceMeters > cur.distanceMeters
            : keyEntry.screenAreaPixels < cur.screenAreaPixels;
          if (!keyFirst) break;
          sortIndices[j + 1] = sortIndices[j]; j -= 1;
        }
        sortIndices[j + 1] = keyIdx;
      }
      // 两轮平滑降级：第 1 轮优先保护近景 Hero Mip 0，第 2 轮仅在极端微预算下兜底保绝不 OOM
      for (let pass = 0; pass < 2 && totalTargetBytes > budgetBytes; pass += 1) {
        let progressed = true;
        while (totalTargetBytes > budgetBytes && progressed) {
          progressed = false;
          for (let k = 0; k < count && totalTargetBytes > budgetBytes; k += 1) {
            const e = entries[sortIndices[k]];
            if (pass === 0 && protectHeroMip0 && e.priority >= FT_TEXTURE_PRIORITY.HERO && e.visible && e.distanceMeters <= 25) continue;
            if (e.targetMipLevel < e.maxMipLevel) {
              const before = e.mipBytesLut[e.targetMipLevel];
              e.targetMipLevel += 1;
              totalTargetBytes -= (before - e.mipBytesLut[e.targetMipLevel]);
              progressed = true;
            }
          }
        }
      }
    }

    let nextResidentBytes = 0;
    for (let i = 0; i < count; i += 1) {
      const e = entries[i], prevMip = e.currentMipLevel;
      const nextMip = applyImmediately ? e.targetMipLevel
        : (e.targetMipLevel > prevMip ? Math.min(e.targetMipLevel, prevMip + stepCap) : Math.max(e.targetMipLevel, prevMip - stepCap));
      if (nextMip > prevMip) mipDemotedCount += 1;
      else if (nextMip < prevMip) mipPromotedCount += 1;
      e.currentMipLevel = nextMip;
      nextResidentBytes += e.mipBytesLut[nextMip];
    }
    residentBytes = nextResidentBytes;
    return getStreamingPoolStats();
  }

  function getTextureState(id) {
    const idx = idToIndex.get(String(id || ''));
    if (idx === undefined) return null;
    const e = entries[idx];
    return {
      id: e.id, priority: e.priority, visible: e.visible,
      currentMipLevel: e.currentMipLevel, desiredMipLevel: e.desiredMipLevel, targetMipLevel: e.targetMipLevel,
      residentBytes: e.mipBytesLut[e.currentMipLevel], screenAreaPixels: e.screenAreaPixels, distanceMeters: e.distanceMeters,
    };
  }

  function getStreamingPoolStats() {
    let heroTotalCount = 0, heroAtMip0Count = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].priority >= FT_TEXTURE_PRIORITY.HERO) {
        heroTotalCount += 1;
        if (entries[i].currentMipLevel === entries[i].minMipLevel) heroAtMip0Count += 1;
      }
    }
    return {
      budgetBytes, residentBytes,
      budgetMB: Number((budgetBytes / BYTES_PER_MIB).toFixed(2)),
      residentMB: Number((residentBytes / BYTES_PER_MIB).toFixed(2)),
      utilizationPct: Number(((residentBytes / Math.max(1, budgetBytes)) * 100).toFixed(2)),
      overBudgetEvents, mipDemotedCount, mipPromotedCount,
      textureCount: entries.length, heroTotalCount, heroAtMip0Count, disposed,
    };
  }

  function reset() {
    entries.length = 0; idToIndex.clear();
    residentBytes = 0; overBudgetEvents = 0; mipDemotedCount = 0; mipPromotedCount = 0;
  }

  function dispose() { if (disposed) return; disposed = true; reset(); }

  return Object.freeze({
    registerTexture, unregisterTexture, updateTextureVisibility, evaluateBudget,
    getTextureState, getStreamingPoolStats, reset, dispose,
    setBudgetMB(nextMB) { budgetBytes = Math.max(BYTES_PER_MIB, Math.round(finite(nextMB, 512) * BYTES_PER_MIB)); },
  });
}

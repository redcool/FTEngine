// SdfTextCore.js — L2 UI 域 3D 动态按需 SDF 文字纯数学核心（FTEngine v0.1.9.0 · 决策 #55 Phase I-4 收官）。
// 严守红线：100% 零 DOM、零 Canvas2D、零 Three.js、零 L2 兄弟域耦合，可在 Node 与浏览器端完全同源运行与单测。
// 核心能力：
//   1. 线性时间 O(W×H) 2D 欧氏距离变换（Felzenszwalb-Huttenlocher 两遍 1D 抛物线包络）：Uint8Array -> Uint8Array，边缘等值面严格 0.5；
//   2. 512×512 R8（262,144 B = 256 KB）4px 槽宽对齐动态货架图集 + frameStamp 活跃帧保护 LRU（严禁同帧淘汰活跃字形）+ 满槽确定性背压降级 + 40 字高频中文预热；
//   3. 全角中文 / 半角 ASCII 变宽精准测量与多行居中排版 + Billboard/贴面双模 + WarFog(density>=0.82) 敌方隐藏防泄密 + FP64 applyOriginShift(0.000000m)。

export const SDF_ATLAS_DEFAULTS = Object.freeze({
  width: 512,
  height: 512,
  bytesPerPixel: 1,
  byteLength: 512 * 512,
  cellWidth: 32,       // 4px 对齐（32 % 4 === 0），512/32 = 16 列
  cellHeight: 32,      // 512/32 = 16 行 -> 共 256 槽
  padding: 2,
  spread: 6.0,
  unpackAlignment: 1,  // WebGL2 texSubImage2D 必须设 gl.UNPACK_ALIGNMENT = 1
});

export const WARFOG_HIDE_DENSITY_THRESHOLD = 0.82;

export const DEFAULT_PREWARM_CN_40 =
  '暴击弱点弹开装甲破甲过热过载抵抗免疫钢骨村工坊哨塔前哨废土机甲修理补给任务对话接取完成警告危险锁定冷却充能护盾能量生命';

export const DEFAULT_PREWARM_ASCII = '0123456789+-%.!/: ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const SDF_TEXT_PRESETS = Object.freeze({
  SIGNPOST: Object.freeze({
    id: 'signpost',
    billboard: false,
    outlinePixels: 1.0,        // 路牌 0.8~1.2px
    emissiveBoost: 0.95,       // 常规 <= 1.0 防误触发 SimpleBloom
    fadeStartMeters: 36.0,
    fadeEndMeters: 44.0,       // > 38m 线性淡出
    partAimVerticalOffsetMeters: 0.0,
    priority: 100,
  }),
  FLOATING_DAMAGE: Object.freeze({
    id: 'floating_damage',
    billboard: true,
    outlinePixels: 1.8,        // 飘字 1.6~2.0px
    emissiveBoost: 0.95,       // 常规白字 <= 1.0 不进 Bloom
    fadeStartMeters: 34.0,
    fadeEndMeters: 42.0,
    partAimVerticalOffsetMeters: 0.35, // part_aim_closeup 上移 +0.35m 不压 2D DOM HP/EN/HT
    priority: 50,
  }),
  CRITICAL_HIT: Object.freeze({
    id: 'critical_hit',
    billboard: true,
    outlinePixels: 2.0,
    emissiveBoost: 1.45,       // 仅弱点暴击/过热高亮可显式 > 1.2
    fadeStartMeters: 36.0,
    fadeEndMeters: 44.0,
    partAimVerticalOffsetMeters: 0.35,
    priority: 85,
  }),
});

const INF = 1e20;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 1D 线性时间欧氏平方距离变换（Felzenszwalb-Huttenlocher 抛物线包络 O(N)）。
 */
function edt1d(f, n, v, z, out) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    out[q] = dx * dx + f[v[k]];
  }
}

/**
 * 2D 线性时间平方欧氏距离变换（列扫描 + 行扫描，严格 O(W×H)）。
 */
function edt2d(grid, width, height, scratch) {
  const { f, d, v, z } = scratch;
  // 按列做 1D EDT
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) f[y] = grid[y * width + x];
    edt1d(f, height, v, z, d);
    for (let y = 0; y < height; y += 1) grid[y * width + x] = d[y];
  }
  // 按行做 1D EDT
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) f[x] = grid[rowOff + x];
    edt1d(f, width, v, z, d);
    for (let x = 0; x < width; x += 1) grid[rowOff + x] = d[x];
  }
}

/**
 * 零 DOM 线性时间 2D 有符号距离场（EDT：Uint8Array alpha -> Uint8Array R8 SDF）。
 * 约定：字形内部 > 0.5（> 127），外部 < 0.5（< 127），边界平滑跨越 0.5。
 */
export function computeLinearTimeEdt2D(
  alphaMask,
  width,
  height,
  { spread = SDF_ATLAS_DEFAULTS.spread, cutoff = 0.5 } = {}
) {
  const w = Math.max(1, Math.trunc(Number(width) || 32));
  const h = Math.max(1, Math.trunc(Number(height) || 32));
  const size = w * h;
  const maxDim = Math.max(w, h);
  const effectiveSpread = Math.max(1.0, Number(spread) || 6.0);

  const gridOuter = new Float64Array(size);
  const gridInner = new Float64Array(size);

  for (let i = 0; i < size; i += 1) {
    const a = (alphaMask?.[i] || 0) / 255;
    if (a >= 1.0) {
      gridOuter[i] = 0;
      gridInner[i] = INF;
    } else if (a <= 0.0) {
      gridOuter[i] = INF;
      gridInner[i] = 0;
    } else {
      // 抗锯齿边界亚像素偏移保留平滑等值面
      const dOut = Math.max(0, 0.5 - a);
      const dIn = Math.max(0, a - 0.5);
      gridOuter[i] = dOut * dOut;
      gridInner[i] = dIn * dIn;
    }
  }

  const scratch = {
    f: new Float64Array(maxDim),
    d: new Float64Array(maxDim),
    v: new Int32Array(maxDim),
    z: new Float64Array(maxDim + 1),
  };

  edt2d(gridOuter, w, h, scratch);
  edt2d(gridInner, w, h, scratch);

  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) {
    const distOuter = gridOuter[i] < INF * 0.5 ? Math.sqrt(gridOuter[i]) : effectiveSpread * 2;
    const distInner = gridInner[i] < INF * 0.5 ? Math.sqrt(gridInner[i]) : effectiveSpread * 2;
    // 内部为正、外部为负，严格在边界跨越 0.0 -> 映射为 cutoff (0.5)
    const signedDist = distOuter > 0 ? -distOuter : distInner;
    const normalized = clamp(cutoff + signedDist / effectiveSpread, 0.0, 1.0);
    out[i] = Math.round(normalized * 255);
  }
  return out;
}

/**
 * 判断字符是否为全角中文/CJK 字符。
 */
export function isFullWidthCjkChar(char) {
  if (!char) return false;
  const code = char.codePointAt(0) || 0;
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3000 && code <= 0x303f)
  );
}

/**
 * 中英数混排精准变宽 advance 测量（全角 1.0，半角按字形比例，杜绝 "0 装甲弹开!" 挤字或过疏）。
 */
export function measureCharAdvance(char) {
  if (!char) return 0;
  if (char === ' ') return 0.36;
  if (isFullWidthCjkChar(char)) return 1.0;
  if ('ilI1|!.,:;'.includes(char)) return 0.38;
  if ('mwMW@#%&'.includes(char)) return 0.78;
  if (char >= '0' && char <= '9') return 0.58;
  if (char >= 'A' && char <= 'Z') return 0.66;
  return 0.56;
}

/**
 * 多行变宽居中/左/右排版引擎（纯数学，支持中英数混排与 \n 换行）。
 */
export function layoutMultilineSdfText(
  text,
  {
    fontSizeMeters = 0.28,
    align = 'center',
    lineHeight = 1.25,
    letterSpacing = 0.04,
  } = {}
) {
  const raw = String(text ?? '');
  const lines = raw.split('\n');
  const sizeM = Math.max(0.02, Number(fontSizeMeters) || 0.28);
  const lineStepM = sizeM * Math.max(0.8, Number(lineHeight) || 1.25);
  const spacingM = sizeM * Math.max(0, Number(letterSpacing) || 0);

  const lineWidths = [];
  const lineChars = [];
  let maxLineWidth = 0;

  for (let li = 0; li < lines.length; li += 1) {
    const chars = Array.from(lines[li]);
    let w = 0;
    const advances = [];
    for (let ci = 0; ci < chars.length; ci += 1) {
      const adv = measureCharAdvance(chars[ci]) * sizeM;
      advances.push(adv);
      w += adv + (ci < chars.length - 1 ? spacingM : 0);
    }
    lineWidths.push(w);
    lineChars.push({ chars, advances });
    if (w > maxLineWidth) maxLineWidth = w;
  }

  const totalHeight = lines.length * lineStepM;
  const glyphs = [];

  for (let li = 0; li < lines.length; li += 1) {
    const lw = lineWidths[li];
    const startX = align === 'left' ? 0 : align === 'right' ? -lw : -lw * 0.5;
    const centerY = ((lines.length - 1) * 0.5 - li) * lineStepM;
    let cursorX = startX;
    const { chars, advances } = lineChars[li];

    for (let ci = 0; ci < chars.length; ci += 1) {
      const ch = chars[ci];
      const adv = advances[ci];
      if (ch !== ' ' && ch !== '\t') {
        const glyphWidth = (isFullWidthCjkChar(ch) ? 0.96 : Math.max(0.52, adv / sizeM)) * sizeM;
        glyphs.push({
          char: ch,
          lineIndex: li,
          localX: Number((cursorX + adv * 0.5).toFixed(5)),
          localY: Number(centerY.toFixed(5)),
          widthMeters: Number(glyphWidth.toFixed(5)),
          heightMeters: Number(sizeM.toFixed(5)),
          advanceMeters: Number(adv.toFixed(5)),
        });
      }
      cursorX += adv + spacingM;
    }
  }

  return {
    lineCount: lines.length,
    maxWidthMeters: Number(maxLineWidth.toFixed(5)),
    totalHeightMeters: Number(totalHeight.toFixed(5)),
    glyphs,
  };
}

/**
 * 无 Canvas2D 环境的确定性程序化字形位图（供 Node 单测或极简回退，确保每个字符均生成有效 0/255 掩码）。
 */
export function rasterizeGlyphFallbackMask(char, width = 32, height = 32) {
  const w = Math.max(8, Math.trunc(Number(width) || 32));
  const h = Math.max(8, Math.trunc(Number(height) || 32));
  const mask = new Uint8Array(w * h);
  const cp = (char && char.codePointAt(0)) || 65;
  const pad = Math.max(3, Math.floor(Math.min(w, h) * 0.18));
  const stroke = Math.max(2, Math.floor(Math.min(w, h) * 0.14));
  const cx = Math.floor(w * 0.5);
  const cy = Math.floor(h * 0.5);

  const fillRect = (x0, y0, x1, y1) => {
    const lx0 = clamp(Math.floor(x0), 0, w - 1);
    const ly0 = clamp(Math.floor(y0), 0, h - 1);
    const lx1 = clamp(Math.ceil(x1), 0, w);
    const ly1 = clamp(Math.ceil(y1), 0, h);
    for (let y = ly0; y < ly1; y += 1) {
      const row = y * w;
      for (let x = lx0; x < lx1; x += 1) mask[row + x] = 255;
    }
  };

  // 基础外框 + 按码点确定性组合横竖笔划，确保不同字符产生区分度明确的 SDF 形态
  const bits = (cp * 2654435761) >>> 0;
  fillRect(pad, pad, w - pad, pad + stroke);
  if ((bits & 1) || isFullWidthCjkChar(char)) fillRect(pad, h - pad - stroke, w - pad, h - pad);
  if ((bits & 2) || isFullWidthCjkChar(char)) fillRect(cx - stroke * 0.5, pad, cx + stroke * 0.5, h - pad);
  if (bits & 4) fillRect(pad, cy - stroke * 0.5, w - pad, cy + stroke * 0.5);
  if (bits & 8) fillRect(pad, pad, pad + stroke, h - pad);
  if (bits & 16) fillRect(w - pad - stroke, pad, w - pad, h - pad);

  return mask;
}

/**
 * 校验 WarFog 敌方 3D 标识防泄密：浓雾/战雾 density >= 0.82 时隐藏敌方 3D 标识。
 */
export function shouldHideSdfItemInFog(item, fogVisibilityResolver = null) {
  if (!item || !item.isEnemyLabel || typeof fogVisibilityResolver !== 'function') return false;
  const pos = item.worldPosition || [0, 0, 0];
  const res = fogVisibilityResolver(pos[0], pos[2], pos[1]);
  if (typeof res === 'boolean') return !res;
  if (typeof res === 'number') return res >= WARFOG_HIDE_DENSITY_THRESHOLD;
  if (res && typeof res === 'object') {
    if (res.visible === false) return true;
    if (Number.isFinite(Number(res.density))) return Number(res.density) >= WARFOG_HIDE_DENSITY_THRESHOLD;
  }
  return false;
}

/**
 * 按距离与优先级对同帧 3D 文字排序（满槽背压时优先保留近距/路牌/高优暴击，优雅跳过最远低优新字形）。
 */
export function sortTextItemsForBackpressure(items = [], cameraPos = [0, 0, 0]) {
  const cx = Number(cameraPos?.[0]) || 0;
  const cy = Number(cameraPos?.[1]) || 0;
  const cz = Number(cameraPos?.[2]) || 0;
  return [...items]
    .map((item) => {
      const p = item?.worldPosition || [0, 0, 0];
      const dist = Math.hypot((p[0] || 0) - cx, (p[1] || 0) - cy, (p[2] || 0) - cz);
      return { item, dist, priority: Number(item?.priority) || 0 };
    })
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.dist - b.dist;
    })
    .map((entry) => entry.item);
}

/**
 * 创建 512×512 R8（256 KB）动态字形货架图集管理器（4px 槽宽对齐 + frameStamp 活跃帧保护 LRU + 满槽背压降级 + 高频中文预热）。
 */
export function createDynamicSdfAtlasManager({
  atlasWidth = SDF_ATLAS_DEFAULTS.width,
  atlasHeight = SDF_ATLAS_DEFAULTS.height,
  cellWidth = SDF_ATLAS_DEFAULTS.cellWidth,
  cellHeight = SDF_ATLAS_DEFAULTS.cellHeight,
  spread = SDF_ATLAS_DEFAULTS.spread,
  prewarmChars = `${DEFAULT_PREWARM_ASCII}${DEFAULT_PREWARM_CN_40}`,
  glyphMaskRasterizer = null,
} = {}) {
  const width = Math.max(64, Math.trunc(Number(atlasWidth) || 512));
  const height = Math.max(64, Math.trunc(Number(atlasHeight) || 512));
  // 强制槽宽 4px 对齐（与 gl.UNPACK_ALIGNMENT = 1 双重防斜切保险）
  const alignedCellW = Math.max(8, Math.ceil((Math.trunc(Number(cellWidth) || 32)) / 4) * 4);
  const alignedCellH = Math.max(8, Math.ceil((Math.trunc(Number(cellHeight) || 32)) / 4) * 4);
  const cols = Math.max(1, Math.floor(width / alignedCellW));
  const rows = Math.max(1, Math.floor(height / alignedCellH));
  const maxSlots = cols * rows;

  const atlasData = new Uint8Array(width * height); // R8 单通道，512×512 = 262,144 B
  const slots = new Array(maxSlots);
  for (let i = 0; i < maxSlots; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * alignedCellW;
    const y = row * alignedCellH;
    slots[i] = {
      slotIndex: i,
      x,
      y,
      width: alignedCellW,
      height: alignedCellH,
      u0: x / width,
      v0: y / height,
      u1: (x + alignedCellW) / width,
      v1: (y + alignedCellH) / height,
      char: null,
      lastUsedFrame: -1,
      priority: 0,
    };
  }

  // Map 保持插入顺序：最旧在头部，最新在尾部（O(1) LRU 更新）
  const charToSlot = new Map();
  const freeSlotIndices = [];
  for (let i = maxSlots - 1; i >= 0; i -= 1) freeSlotIndices.push(i);

  let currentFrame = 0;
  let lruEvictions = 0;
  let backpressureSkips = 0;
  let totalUploads = 0;
  let rebuildCount = 0;
  const pendingDirtyUploads = [];

  function writeSdfIntoAtlas(slot, sdfBytes) {
    for (let row = 0; row < slot.height; row += 1) {
      const dstOff = (slot.y + row) * width + slot.x;
      const srcOff = row * slot.width;
      atlasData.set(sdfBytes.subarray(srcOff, srcOff + slot.width), dstOff);
    }
    totalUploads += 1;
    pendingDirtyUploads.push({
      slotIndex: slot.slotIndex,
      char: slot.char,
      x: slot.x,
      y: slot.y,
      width: slot.width,
      height: slot.height,
      unpackAlignment: 1,
      pixels: sdfBytes,
    });
  }

  function touchSlotLru(char, slot, priority) {
    slot.lastUsedFrame = currentFrame;
    slot.priority = Math.max(slot.priority, Number(priority) || 0);
    charToSlot.delete(char);
    charToSlot.set(char, slot);
  }

  function beginFrame(frameId = currentFrame + 1) {
    currentFrame = Math.max(currentFrame + 1, Math.trunc(Number(frameId) || (currentFrame + 1)));
    return currentFrame;
  }

  /**
   * 获取或动态生成字形槽位：
   * - 命中：刷新 lastUsedFrame=currentFrame，0 上传；
   * - 未命中且有空闲槽：生成 EDT 并写入货架；
   * - 未命中且满槽：仅淘汰 lastUsedFrame < currentFrame 的历史最久未用槽；若全部槽本帧活跃，则背压跳过绝不覆写活跃槽！
   */
  function acquireGlyph(char, { priority = 50, rasterizer = glyphMaskRasterizer } = {}) {
    if (!char || char === ' ' || char === '\n' || char === '\t') {
      return { slot: null, hit: true, uploaded: false, skipped: false };
    }
    const existing = charToSlot.get(char);
    if (existing) {
      touchSlotLru(char, existing, priority);
      return { slot: existing, hit: true, uploaded: false, skipped: false };
    }

    let targetSlot = null;
    let evictedChar = null;

    if (freeSlotIndices.length > 0) {
      const idx = freeSlotIndices.pop();
      targetSlot = slots[idx];
    } else {
      // 严守 frameStamp 活跃帧保护：只能淘汰 lastUsedFrame < currentFrame 的槽位
      for (const [candidateChar, candidateSlot] of charToSlot.entries()) {
        if (candidateSlot.lastUsedFrame < currentFrame) {
          evictedChar = candidateChar;
          targetSlot = candidateSlot;
          charToSlot.delete(candidateChar);
          lruEvictions += 1;
          break;
        }
      }
    }

    if (!targetSlot) {
      // 全部槽位均为当前帧活跃字形：触发满槽确定性背压降级，严禁覆写导致闪字/错字
      backpressureSkips += 1;
      return {
        slot: null,
        hit: false,
        uploaded: false,
        skipped: true,
        reason: 'active_frame_full_backpressure',
      };
    }

    const mask =
      typeof rasterizer === 'function'
        ? rasterizer(char, targetSlot.width, targetSlot.height)
        : rasterizeGlyphFallbackMask(char, targetSlot.width, targetSlot.height);
    const sdfBytes = computeLinearTimeEdt2D(mask, targetSlot.width, targetSlot.height, { spread });

    targetSlot.char = char;
    targetSlot.lastUsedFrame = currentFrame;
    targetSlot.priority = Number(priority) || 0;
    charToSlot.set(char, targetSlot);
    writeSdfIntoAtlas(targetSlot, sdfBytes);

    return {
      slot: targetSlot,
      hit: false,
      uploaded: true,
      evictedChar,
      skipped: false,
    };
  }

  function prewarm(charsString = prewarmChars, { rasterizer = glyphMaskRasterizer } = {}) {
    const chars = Array.from(new Set(Array.from(String(charsString || ''))));
    let warmed = 0;
    for (const ch of chars) {
      if (ch === ' ' || ch === '\n' || ch === '\t') continue;
      const res = acquireGlyph(ch, { priority: 20, rasterizer });
      if (res.slot) warmed += 1;
    }
    return warmed;
  }

  function consumeDirtyUploads() {
    if (pendingDirtyUploads.length === 0) return [];
    const batch = pendingDirtyUploads.splice(0, pendingDirtyUploads.length);
    return batch;
  }

  /**
   * 失上下文恢复（graphics:context_restored）：原地清空索引与脏队列，按需重绘字形（不分配新图集内存，显存净增 +0/+0）。
   */
  function resetForContextRestore({ rewarmChars = prewarmChars, rasterizer = glyphMaskRasterizer } = {}) {
    charToSlot.clear();
    freeSlotIndices.length = 0;
    pendingDirtyUploads.length = 0;
    atlasData.fill(0);
    for (let i = maxSlots - 1; i >= 0; i -= 1) {
      slots[i].char = null;
      slots[i].lastUsedFrame = -1;
      slots[i].priority = 0;
      freeSlotIndices.push(i);
    }
    rebuildCount += 1;
    if (rewarmChars) prewarm(rewarmChars, { rasterizer });
    return getDiagnostics();
  }

  function getDiagnostics() {
    const activeGlyphCount = charToSlot.size;
    return {
      atlasWidth: width,
      atlasHeight: height,
      cellWidth: alignedCellW,
      cellHeight: alignedCellH,
      slotWidthAligned4px: alignedCellW % 4 === 0,
      unpackAlignment: SDF_ATLAS_DEFAULTS.unpackAlignment,
      atlasBytes: atlasData.byteLength,
      maxSlots,
      activeGlyphCount,
      atlasOccupancy: Number((activeGlyphCount / Math.max(1, maxSlots)).toFixed(4)),
      currentFrame,
      lruEvictions,
      backpressureSkips,
      totalUploads,
      rebuildCount,
    };
  }

  if (prewarmChars) {
    prewarm(prewarmChars);
  }

  return {
    atlasData,
    beginFrame,
    acquireGlyph,
    prewarm,
    consumeDirtyUploads,
    resetForContextRestore,
    getSlotForChar: (char) => charToSlot.get(char) || null,
    getDiagnostics,
  };
}

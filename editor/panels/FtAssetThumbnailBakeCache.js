// FtAssetThumbnailBakeCache.js — 零依赖 Canvas 2D 确定性 6 类资产宋韵缩略图生成器 + LRU 缓存（<=240L · 0 innerHTML · 0 Emoji · 0 旧深蓝 · 4 轮 +0/+0）。
// 支持 mesh / material / prefab / terrain / audio / sequencer 6 类资产视觉微缩图烘焙、主题联动与有界 LRU 淘汰。

import { getActiveFtUiTheme } from '../ui-core/FtUiTokens.js';

export const FT_ASSET_THUMBNAIL_TYPES = Object.freeze(['mesh', 'material', 'prefab', 'terrain', 'audio', 'sequencer']);
const VALID_TYPES = new Set(FT_ASSET_THUMBNAIL_TYPES);
const CATEGORY_TO_ASSET_TYPE = Object.freeze({
  model: 'prefab', prefab: 'prefab', mesh: 'mesh', material: 'material',
  terrain: 'terrain', audio: 'audio', sound: 'audio', sequencer: 'sequencer',
  timeline: 'sequencer', script: 'prefab', preset: 'terrain',
});

function hashSeed(input) {
  const str = String(input || 'ft_asset');
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/** 规范化资产缩略图类别至 6 大标准类型之一。 */
export function resolveAssetThumbnailType(asset = {}) {
  const raw = String(asset?.assetType || asset?.type || '').trim().toLowerCase();
  if (VALID_TYPES.has(raw)) return raw;
  const cat = String(asset?.category || '').trim().toLowerCase();
  if (CATEGORY_TO_ASSET_TYPE[cat]) return CATEGORY_TO_ASSET_TYPE[cat];
  const hint = String(asset?.id || asset?.label || '').toLowerCase();
  if (/mat_|pbr|glaze|stone/.test(hint)) return 'material';
  if (/terrain|height|splat|canyon/.test(hint)) return 'terrain';
  if (/audio|sfx|bgm|sound|bell/.test(hint)) return 'audio';
  if (/seq_|timeline|cutscene/.test(hint)) return 'sequencer';
  if (/prefab|turret|crate/.test(hint)) return 'prefab';
  return 'mesh';
}

function drawThumbnailArtwork(ctx, assetType, size, theme, asset, seed) {
  const bg0 = theme?.bg0 || '#111214', bg2 = theme?.bg2 || '#1D2024', border = theme?.border || 'rgba(222,217,206,0.16)';
  const accent = theme?.accent || '#5A8FA3', accentHi = theme?.accentHi || '#72A6B9';
  const gold = theme?.gold || '#C49B5C', play = theme?.play || '#5A9478', danger = theme?.danger || '#B65B52';
  ctx.clearRect(0, 0, size, size); ctx.fillStyle = bg0; ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, size - 1, size - 1);

  const cx = size * 0.5, cy = size * 0.52, r = size * 0.28;
  let drawOps = 2;

  if (assetType === 'material') {
    const baseColor = asset?.previewColor || ((seed & 1) ? accentHi : gold);
    const rough = Math.max(0.08, Math.min(0.95, Number(asset?.roughness ?? 0.35)));
    ctx.fillStyle = 'rgba(0,0,0,0.38)'; ctx.beginPath(); ctx.ellipse(cx, cy + r * 0.92, r * 0.85, r * 0.24, 0, 0, Math.PI * 2); ctx.fill();
    if (typeof ctx.createRadialGradient === 'function') {
      const g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.08, cx, cy, r);
      g.addColorStop(0, '#EFECE4'); g.addColorStop(0.28 + (1 - rough) * 0.25, baseColor); g.addColorStop(1, bg2);
      ctx.fillStyle = g;
    } else ctx.fillStyle = baseColor;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = border; ctx.stroke();
    drawOps += 4;
  } else if (assetType === 'mesh') {
    const topY = cy - r * 0.95, midY = cy - r * 0.22, botY = cy + r * 0.85, dx = r * 0.88;
    ctx.fillStyle = accent; ctx.beginPath(); ctx.moveTo(cx, topY); ctx.lineTo(cx + dx, midY); ctx.lineTo(cx, cy + r * 0.28); ctx.lineTo(cx - dx, midY); ctx.closePath(); ctx.fill();
    ctx.fillStyle = bg2; ctx.beginPath(); ctx.moveTo(cx - dx, midY); ctx.lineTo(cx, cy + r * 0.28); ctx.lineTo(cx, botY); ctx.lineTo(cx - dx, cy + r * 0.42); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(90,143,163,0.42)'; ctx.beginPath(); ctx.moveTo(cx + dx, midY); ctx.lineTo(cx, cy + r * 0.28); ctx.lineTo(cx, botY); ctx.lineTo(cx + dx, cy + r * 0.42); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = accentHi; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(cx, topY); ctx.lineTo(cx + dx, midY); ctx.lineTo(cx + dx, cy + r * 0.42); ctx.lineTo(cx, botY); ctx.lineTo(cx - dx, cy + r * 0.42); ctx.lineTo(cx - dx, midY); ctx.closePath(); ctx.stroke();
    drawOps += 5;
  } else if (assetType === 'prefab') {
    ctx.strokeStyle = accentHi; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy); ctx.closePath();
    ctx.fillStyle = 'rgba(90,143,163,0.22)'; ctx.fill(); ctx.stroke();
    const ir = r * 0.48; ctx.fillStyle = gold;
    ctx.beginPath(); ctx.moveTo(cx, cy - ir); ctx.lineTo(cx + ir, cy); ctx.lineTo(cx, cy + ir); ctx.lineTo(cx - ir, cy); ctx.closePath(); ctx.fill();
    for (const [px, py] of [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]]) { ctx.fillStyle = '#DED9CE'; ctx.fillRect(px - 2, py - 2, 4, 4); }
    drawOps += 6;
  } else if (assetType === 'terrain') {
    const layers = [{ y: size * 0.36, amp: size * 0.1, col: accentHi }, { y: size * 0.52, amp: size * 0.12, col: gold }, { y: size * 0.68, amp: size * 0.09, col: play }];
    for (let li = 0; li < layers.length; li += 1) {
      ctx.strokeStyle = layers[li].col; ctx.lineWidth = 1.6; ctx.beginPath();
      for (let s = 0; s <= 12; s += 1) {
        const x = 6 + ((size - 12) * s) / 12, y = layers[li].y - Math.sin((s / 12) * Math.PI * 1.8 + li * 0.9 + (seed % 5)) * layers[li].amp;
        if (s === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke(); drawOps += 1;
    }
  } else if (assetType === 'audio') {
    ctx.strokeStyle = border; ctx.beginPath(); ctx.moveTo(6, cy); ctx.lineTo(size - 6, cy); ctx.stroke();
    const bars = 11, gap = (size - 14) / bars;
    for (let i = 0; i < bars; i += 1) {
      const bh = (0.22 + 0.68 * Math.abs(Math.sin((i + 1) * 0.72 + (seed % 7)))) * (size * 0.56);
      ctx.fillStyle = i % 3 === 0 ? accentHi : gold;
      ctx.fillRect(7 + i * gap, cy - bh * 0.5, Math.max(2, gap - 2.5), bh); drawOps += 1;
    }
  } else {
    const laneColors = [accentHi, play, gold, accent, danger], laneH = (size - 18) / 5;
    for (let i = 0; i < 5; i += 1) {
      const y = 9 + i * laneH, sx = 8 + (((seed >> i) % 5) * 4), sw = Math.max(12, size - sx - 10 - (i % 2) * 8);
      ctx.fillStyle = laneColors[i]; ctx.fillRect(sx, y + 1, sw, Math.max(3, laneH - 3)); drawOps += 1;
    }
    ctx.fillStyle = danger; ctx.fillRect(size * 0.42, 5, 2, size - 10); ctx.fillRect(size * 0.42 - 3, 4, 8, 5);
    drawOps += 2;
  }

  ctx.fillStyle = bg2; ctx.fillRect(2, 2, Math.min(size - 4, 34), 11);
  ctx.fillStyle = '#DED9CE'; ctx.font = '700 8px ui-monospace,Consolas,monospace';
  ctx.fillText(assetType.slice(0, 4).toUpperCase(), 5, 10);
  return drawOps + 2;
}

/** 创建 6 类资产宋韵 Canvas 2D 确定性缩略图烘焙器与有界 LRU 缓存（4 轮 +0/+0）。 */
export function createFtAssetThumbnailBakeCache({
  maxEntries = 64, sizePx = 64, doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  const capacity = Math.max(4, Math.min(512, Math.trunc(Number(maxEntries) || 64)));
  const thumbSize = Math.max(32, Math.min(256, Math.trunc(Number(sizePx) || 64)));
  const lruMap = new Map();
  let hits = 0, misses = 0, evictions = 0, disposed = false;

  const makeCacheKey = (asset, themeId) => `${themeId}:${resolveAssetThumbnailType(asset)}:${String(asset?.id || asset?.label || 'unnamed')}:${String(asset?.revision || asset?.previewColor || asset?.roughness || '')}`;

  function getOrBake(asset = {}, { theme = null, themeId = '' } = {}) {
    if (disposed) return null;
    const activeTheme = theme || getActiveFtUiTheme(typeof window !== 'undefined' ? window : null, doc);
    const resolvedThemeId = String(themeId || activeTheme?.id || 'song_dunhuang');
    const assetType = resolveAssetThumbnailType(asset);
    const key = makeCacheKey(asset, resolvedThemeId);
    if (lruMap.has(key)) {
      const existing = lruMap.get(key); lruMap.delete(key); lruMap.set(key, existing); hits += 1; return existing;
    }
    misses += 1;
    const seed = hashSeed(`${assetType}:${asset?.id || asset?.label || ''}`);
    let dataUrl = '', drawOps = 0;
    if (doc && typeof doc.createElement === 'function') {
      const canvas = doc.createElement('canvas'); canvas.width = thumbSize; canvas.height = thumbSize;
      const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx) {
        drawOps = drawThumbnailArtwork(ctx, assetType, thumbSize, activeTheme, asset, seed);
        if (typeof canvas.toDataURL === 'function') dataUrl = canvas.toDataURL('image/png');
      }
    }
    if (!dataUrl) dataUrl = `data:image/x-ft-thumb;type=${assetType};theme=${resolvedThemeId};seed=${seed.toString(16)}`;
    const entry = Object.freeze({ key, assetId: String(asset?.id || ''), assetType, themeId: resolvedThemeId, width: thumbSize, height: thumbSize, seed, drawOps, dataUrl, bakedAtMs: Date.now() });
    lruMap.set(key, entry);
    while (lruMap.size > capacity) { lruMap.delete(lruMap.keys().next().value); evictions += 1; }
    return entry;
  }

  function createThumbnailNode(asset, { targetDoc = doc, theme = null, themeId = '', className = 'ft-thumb-box' } = {}) {
    const entry = getOrBake(asset, { theme, themeId });
    if (!entry || !targetDoc || typeof targetDoc.createElement !== 'function') return null;
    if (entry.dataUrl.startsWith('data:image/png')) {
      const img = targetDoc.createElement('img');
      img.className = className; img.src = entry.dataUrl; img.alt = `${entry.assetType}:${asset?.label || entry.assetId}`; img.width = thumbSize; img.height = thumbSize;
      if (img.dataset) { img.dataset.ftThumbKey = entry.key; img.dataset.ftThumbType = entry.assetType; }
      return img;
    }
    const badge = targetDoc.createElement('span');
    badge.className = `${className} ft-thumb-badge`; badge.textContent = entry.assetType.slice(0, 4).toUpperCase();
    if (badge.dataset) { badge.dataset.ftThumbKey = entry.key; badge.dataset.ftThumbType = entry.assetType; }
    return badge;
  }

  return {
    getOrBake, createThumbnailNode,
    has: (key) => lruMap.has(key), peek: (key) => lruMap.get(key) || null,
    invalidate: (key) => lruMap.delete(key), clear: () => { lruMap.clear(); },
    getStats: () => ({ size: lruMap.size, maxEntries: capacity, sizePx: thumbSize, hits, misses, evictions, hitRate: (hits + misses) > 0 ? Number((hits / (hits + misses)).toFixed(4)) : 0 }),
    dispose() { disposed = true; lruMap.clear(); hits = 0; misses = 0; evictions = 0; },
  };
}

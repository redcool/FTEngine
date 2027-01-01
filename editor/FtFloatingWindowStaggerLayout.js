// FtFloatingWindowStaggerLayout.js — FTEditor 浮窗安全区停靠、动态拉宽重排与焦点栈管理器（<=140L · 0 裸 THREE.* · 0 innerHTML · 0 Emoji · --release 0 B）。
// 动态探测顶栏、FT 菜单、视口顶部胶囊（#vp-overlay）与底部 HUD（#tx-log-pane），确保 4 大系统浮窗及拉宽重排严格 0 px² 零遮挡。

const DEFAULT_PANEL_WIDTHS = Object.freeze({ input_playtest: 342, network_inspector: 332, water_stepper: 340, particle_physics: 334 });
const WIDE_SLOT_ORDER = Object.freeze(['input_playtest', 'network_inspector', 'water_stepper', 'particle_physics']);

function readElementRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

/** 计算两个屏幕矩形的重叠面积（px²），用于布局避障与单测零重叠校验。 */
export function computeRectOverlapArea(rectA, rectB) {
  if (!rectA || !rectB) return 0;
  const x = Math.max(0, Math.min(rectA.right, rectB.right) - Math.max(rectA.left, rectB.left));
  const y = Math.max(0, Math.min(rectA.bottom, rectB.bottom) - Math.max(rectA.top, rectB.top));
  return x * y;
}

/** 探测当前工作台视口安全停靠边界（避开顶栏、FT 主菜单、视口顶部胶囊 #vp-overlay 与底部日志 HUD）。 */
export function computeSafeViewportZones({
  doc = typeof document !== 'undefined' ? document : null, windowObject = typeof window !== 'undefined' ? window : null,
  topbarId = 'topbar', viewportOverlayId = 'vp-overlay', bottomHudId = 'tx-log-pane', marginPx = 8, overlayGapPx = 10,
} = {}) {
  const vw = Math.max(360, Number(windowObject?.innerWidth) || 1440), vh = Math.max(360, Number(windowObject?.innerHeight) || 810);
  const topbarRect = readElementRect(doc?.getElementById?.(topbarId));
  const ftMenuRect = readElementRect(doc?.querySelector?.('.ft-menu-shell, [data-ft-top-menubar]') || doc?.querySelector?.('[data-ft-top-menubar]'));
  const overlayRect = readElementRect(doc?.getElementById?.(viewportOverlayId));
  const bottomHudRect = readElementRect(doc?.getElementById?.(bottomHudId));
  const topSafeY = Math.max(48, Math.ceil((topbarRect?.bottom || 46) + 6), Math.ceil((ftMenuRect?.bottom || 44) + 6));
  const belowOverlayTopY = overlayRect ? Math.max(topSafeY, Math.ceil(overlayRect.bottom) + overlayGapPx) : topSafeY;
  const rightOfOverlayLeftX = Math.max(overlayRect ? Math.ceil(overlayRect.right) + overlayGapPx : Math.max(marginPx, vw - 342), bottomHudRect ? Math.ceil(bottomHudRect.right) : 0);
  const centerBottomLimitY = bottomHudRect && bottomHudRect.top > belowOverlayTopY + 220 ? Math.floor(bottomHudRect.top) - marginPx : vh - marginPx;
  return Object.freeze({ vw, vh, marginPx, topSafeY, overlayRect, ftMenuRect, bottomHudRect, belowOverlayTopY, rightOfOverlayLeftX, centerBottomLimitY, bottomSafeLimitY: vh - marginPx });
}

/** 按安全区边界计算全部系统浮窗的防遮挡停靠坐标（宽屏 4 列零重叠，窄屏自动斜向级联错位）。 */
export function computeStaggeredPanelRects(panelKeys = WIDE_SLOT_ORDER, zones = computeSafeViewportZones(), customWidths = null) {
  const vw = zones.vw, vh = zones.vh, margin = zones.marginPx ?? 8, widths = { ...DEFAULT_PANEL_WIDTHS, ...(customWidths || {}) }, rects = {};
  if (vw >= 1390) {
    const gap = 8, pWidth = Math.min(widths.particle_physics || 334, vw - margin * 2);
    const canDockHighRight = (zones.rightOfOverlayLeftX + pWidth + margin) <= vw;
    const highRightLeft = canDockHighRight ? Math.max(zones.rightOfOverlayLeftX, vw - pWidth - margin) : Math.max(margin, vw - pWidth - margin);
    const wInput = widths.input_playtest || 342, wNet = widths.network_inspector || 332, wWater = widths.water_stepper || 340;
    const wideTemplates = {
      input_playtest: { left: margin + 2, top: zones.belowOverlayTopY, width: wInput, bottomLimit: zones.centerBottomLimitY },
      network_inspector: { left: margin + 2 + wInput + gap, top: zones.belowOverlayTopY, width: wNet, bottomLimit: zones.centerBottomLimitY },
      water_stepper: { left: margin + 2 + wInput + gap + wNet + gap, top: zones.belowOverlayTopY, width: wWater, bottomLimit: zones.centerBottomLimitY },
      particle_physics: { left: highRightLeft, top: canDockHighRight ? zones.topSafeY : zones.belowOverlayTopY, width: pWidth, bottomLimit: zones.bottomSafeLimitY },
    };
    let extraIdx = 0;
    for (const key of panelKeys) {
      const tpl = wideTemplates[key] || { left: Math.min(vw - 340 - margin, margin + 24 + extraIdx * 36), top: zones.belowOverlayTopY + extraIdx * 34, width: widths[key] || 334, bottomLimit: zones.centerBottomLimitY };
      if (!wideTemplates[key]) extraIdx += 1;
      const width = Math.max(280, Math.min(tpl.width, vw - margin * 2));
      const left = Math.round(Math.max(margin, Math.min(vw - width - margin, tpl.left)));
      const top = Math.round(Math.max(zones.topSafeY, Math.min(vh - 160, tpl.top)));
      const maxHeight = Math.max(200, Math.round(Math.min(vh - margin, tpl.bottomLimit || (vh - margin)) - top));
      rects[key] = { left, top, width, right: left + width, bottom: top + maxHeight, maxHeight };
    }
    return rects;
  }
  panelKeys.forEach((key, index) => {
    const width = Math.max(280, Math.min(widths[key] || 334, vw - margin * 2));
    const left = Math.round(Math.min(Math.max(margin, vw - width - margin), margin + index * 38));
    const top = Math.round(Math.min(Math.max(zones.belowOverlayTopY, vh - 200), zones.belowOverlayTopY + index * 34));
    const maxHeight = Math.max(200, Math.round(vh - top - margin));
    rects[key] = { left, top, width, right: left + width, bottom: top + maxHeight, maxHeight };
  });
  return rects;
}

/** 按实测宽度动态重排多浮窗（用户手拖拉宽后自动推挤或换列/换行，保持与顶部视口胶囊及相邻窗严格 0 px² 重叠）。 */
export function reflowStaggeredWindows(windows = [], safeBounds = computeSafeViewportZones(), { gapPx = 8, apply = false } = {}) {
  const list = Array.isArray(windows) ? windows.filter(Boolean) : [];
  if (list.length === 0) return [];
  const vw = Math.max(360, Number(safeBounds?.vw) || 1440), vh = Math.max(360, Number(safeBounds?.vh) || 810);
  const margin = Math.max(4, Number(safeBounds?.marginPx ?? 8) || 8), gap = Math.max(4, Number(safeBounds?.gapPx ?? gapPx) || 8);
  const topSafeY = Math.max(48, Number(safeBounds?.topSafeY) || 52);
  const overlayBottom = safeBounds?.overlayRect ? Math.ceil(safeBounds.overlayRect.bottom) + 10 : topSafeY;
  const startY = Math.max(topSafeY, Number(safeBounds?.belowOverlayTopY) || overlayBottom);
  const endY = Math.min(vh - margin, Number(safeBounds?.bottomSafeLimitY) || (vh - margin));
  const maxRowW = Math.max(240, vw - margin * 2);

  const rows = [];
  let row = [], rowW = 0;
  for (let i = 0; i < list.length; i += 1) {
    const win = list[i], domRect = readElementRect(win.root);
    const width = Math.round(Math.max(220, Math.min(maxRowW, Number(win.width) || domRect?.width || parseFloat(win.root?.style?.width) || 336)));
    const desiredH = Math.round(Math.max(120, Number(win.height) || domRect?.height || parseFloat(win.root?.style?.height) || 320));
    if (row.length > 0 && rowW + gap + width > maxRowW) { rows.push(row); row = []; rowW = 0; }
    row.push({ win, key: String(win.key ?? win.id ?? `win_${i}`), width, desiredH });
    rowW += (row.length > 1 ? gap : 0) + width;
  }
  if (row.length > 0) rows.push(row);
  const availH = Math.max(120, endY - startY - gap * (rows.length - 1));
  const natHeights = rows.map((r) => Math.max(...r.map((it) => it.desiredH))), natSum = natHeights.reduce((s, h) => s + h, 0);
  const placed = []; let cursorY = startY;
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const r = rows[rIdx], bandH = natSum <= availH ? natHeights[rIdx] : Math.max(96, Math.floor((availH * natHeights[rIdx]) / natSum));
    let cursorX = margin;
    for (let cIdx = 0; cIdx < r.length; cIdx += 1) {
      const it = r[cIdx], h = Math.min(it.desiredH, bandH);
      const rect = { key: it.key, left: cursorX, top: cursorY, width: it.width, height: h, right: cursorX + it.width, bottom: cursorY + h, maxHeight: bandH, rowIndex: rIdx };
      if (apply && it.win.root) applyStaggeredPanelRect(it.win.root, rect);
      placed.push(rect); cursorX += it.width + gap;
    }
    cursorY += bandH + gap;
  }
  return placed;
}

/** 将计算出的安全区坐标写入浮窗根元素样式（保持用户后续手拖自由度）。 */
export function applyStaggeredPanelRect(rootEl, rect) {
  if (!rootEl?.style || !rect) return false;
  Object.assign(rootEl.style, { left: `${rect.left}px`, top: `${rect.top}px`, right: 'auto', bottom: 'auto', width: `${rect.width}px`, maxHeight: `${rect.maxHeight}px` });
  return true;
}
/** 创建浮窗聚焦置顶栈（限定在 402..460 层，严格低于 --z-drawer:600 / --z-popover:700 / --z-top-menubar:21000）。 */
export function createPanelFocusStack({ baseZIndex = 402, maxZIndex = 460 } = {}) {
  let cursor = baseZIndex, activeKey = null;
  return {
    getActiveKey: () => activeKey, setActiveKey: (key) => { activeKey = key || null; },
    bringToFront(key, panelsByKey) {
      activeKey = key; cursor += 1;
      if (cursor > maxZIndex) {
        cursor = baseZIndex + 1;
        for (const [k, p] of Object.entries(panelsByKey || {})) if (p?.root?.style) p.root.style.zIndex = String(k === key ? cursor + 1 : baseZIndex);
        cursor += 1;
      } else if (panelsByKey?.[key]?.root?.style) panelsByKey[key].root.style.zIndex = String(cursor);
      for (const [k, p] of Object.entries(panelsByKey || {})) p?.frame?.setFocused?.(k === key);
      return cursor;
    },
    reset() { cursor = baseZIndex; activeKey = null; },
  };
}

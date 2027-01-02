// FtRuntimeGameHudWidgets.js — 游戏内运行时轻量 HUD 套件：安全区小地图 / 真消耗手柄网格背包 / 任务追踪栏（<=260L · 0 editor 依赖 · 0 innerHTML · 0 Emoji · 全防穿透）。
// 原生接入 SafeAreaLayoutAdapter、FtGamepadSpatialFocusNavigator 与双向 UI 事件屏障（z-index:1050 严格高于 3D 选框），4 轮 +0/+0。

import { computeSafeAreaLayout } from './SafeAreaLayoutAdapter.js';
import { createFtGamepadSpatialFocusNavigator } from './FtGamepadSpatialFocusNavigator.js';

const STYLE_ID = 'ft-runtime-game-hud-v1-style';
const RARITY_COLORS = Object.freeze({ common: '#6D6A63', rare: '#5A8FA3', epic: '#C49B5C', legend: '#C85A53' });
const UI_SHIELD_EVENTS = Object.freeze(['pointerdown', 'pointerup', 'mousedown', 'wheel', 'contextmenu']);

function attachHudEventShield(root, cleanups) {
  if (!root) return;
  if (root.dataset) { root.dataset.ftUiBlock = '1'; root.dataset.ftRuntimeHudPanel = '1'; }
  if (root.style) root.style.pointerEvents = 'auto';
  const stop = (ev) => { ev?.stopPropagation?.(); };
  for (const evName of UI_SHIELD_EVENTS) root.addEventListener?.(evName, stop);
  cleanups.push(() => { for (const evName of UI_SHIELD_EVENTS) root.removeEventListener?.(evName, stop); });
}

function injectRuntimeHudStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function' || doc.getElementById?.(STYLE_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = [
    '.ft-rhud-card{position:fixed;z-index:1050;pointer-events:auto;border-radius:8px;background:rgba(19,21,25,0.92);border:1px solid rgba(222,217,206,0.18);box-shadow:0 12px 30px rgba(0,0,0,0.52);backdrop-filter:blur(8px);color:#DED9CE;font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;user-select:none;box-sizing:border-box;}',
    '.ft-rhud-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 9px;background:rgba(29,32,36,0.96);border-bottom:1px solid rgba(222,217,206,0.12);border-radius:7px 7px 0 0;font-size:11px;font-weight:700;letter-spacing:.3px;color:#C49B5C;}',
    '.ft-rhud-head-r,.ft-rhud-inv-actions{display:inline-flex;align-items:center;gap:5px;flex-shrink:0;}',
    '.ft-rhud-close{width:20px;height:20px;padding:0;border-radius:4px;border:1px solid rgba(222,217,206,0.16);background:rgba(17,18,20,0.65);color:#DED9CE;font:700 12px/1 system-ui,sans-serif;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;}',
    '.ft-rhud-close:hover{background:rgba(182,91,82,0.28);border-color:rgba(182,91,82,0.6);color:#E59891;}',
    '.ft-rhud-minimap{padding:6px;display:flex;flex-direction:column;align-items:center;gap:4px;}.ft-rhud-minimap canvas{display:block;border-radius:6px;background:#111214;border:1px solid rgba(90,143,163,0.34);}',
    '.ft-rhud-minimap-foot{width:100%;display:flex;justify-content:space-between;font:600 10px ui-monospace,Consolas,monospace;color:#9A968D;}',
    '.ft-rhud-inv{padding:0;width:356px;overflow:hidden;}.ft-rhud-inv-grid{display:grid;gap:6px;padding:8px;}.ft-rhud-toast{display:none;padding:5px 9px;background:rgba(90,148,120,0.18);border-bottom:1px solid rgba(90,148,120,0.42);color:#A8DFC1;font-size:11px;font-weight:600;}',
    '.ft-rhud-slot{position:relative;height:54px;padding:4px 5px;border-radius:6px;background:#17191C;border:1px solid rgba(222,217,206,0.12);color:#DED9CE;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start;cursor:pointer;text-align:left;transition:border-color .12s,background .12s;}',
    '.ft-rhud-slot:hover,.ft-rhud-slot.ft-focus-active{background:rgba(90,143,163,0.24);border-color:#72A6B9;outline:none;box-shadow:0 0 0 1px rgba(114,166,185,0.48);}.ft-rhud-slot.equipped{border-color:rgba(196,155,92,0.72);background:rgba(196,155,92,0.12);}.ft-rhud-slot.empty{opacity:.58;}',
    '.ft-rhud-slot-bar{position:absolute;left:0;top:4px;bottom:4px;width:3px;border-radius:2px;background:#5A8FA3;}.ft-rhud-slot-name{font-size:10.4px;font-weight:600;padding-left:4px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}.ft-rhud-slot-qty{align-self:flex-end;font:600 9.8px ui-monospace,Consolas,monospace;color:#C49B5C;}',
    '.ft-rhud-inv-foot{padding:6px 9px;border-top:1px solid rgba(222,217,206,0.12);background:#17191C;display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.6px;color:#DED9CE;}.ft-rhud-inv-detail{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#9A968D;}',
    '.ft-rhud-act{height:22px;padding:0 8px;border-radius:4px;border:1px solid rgba(222,217,206,0.18);background:#24282D;color:#DED9CE;font:600 10.4px/1 system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;}.ft-rhud-act:hover{border-color:#72A6B9;background:#2C3239;}.ft-rhud-act.primary{background:rgba(90,143,163,0.28);border-color:#72A6B9;color:#F2EFE8;}',
    '.ft-rhud-quest{width:264px;overflow:hidden;}.ft-rhud-q-list{padding:7px 9px;display:flex;flex-direction:column;gap:6px;}.ft-rhud-q-item{display:flex;flex-direction:column;gap:3px;padding-bottom:5px;border-bottom:1px solid rgba(222,217,206,0.08);}.ft-rhud-q-item:last-child{border-bottom:0;padding-bottom:0;}',
    '.ft-rhud-q-title{display:flex;justify-content:space-between;gap:6px;font-size:11.4px;font-weight:600;color:#DED9CE;}.ft-rhud-q-obj{display:flex;justify-content:space-between;gap:6px;font-size:10.4px;color:#9A968D;}.ft-rhud-q-obj.done{color:#5A9478;}',
    '.ft-rhud-q-track{height:4px;border-radius:99px;background:#111214;overflow:hidden;}.ft-rhud-q-fill{height:100%;background:#5A8FA3;border-radius:99px;}.ft-rhud-q-fill.done{background:#5A9478;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

const resolveSafeInsets = (layoutOrOptions = {}) => (layoutOrOptions?.safeInsets ? layoutOrOptions.safeInsets : computeSafeAreaLayout(layoutOrOptions).safeInsets);
const makeEl = (doc, tag, cls = '', txt = null) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (txt !== null && txt !== undefined) n.textContent = String(txt); return n; };

/** 1. 安全区雷达小地图组件（防穿透 + 玩家朝向视锥、敌友标点与任务信标，4 轮 +0/+0）。 */
export function createFtRuntimeMinimapWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  sizePx = 152, rangeMeters = 60, safeAreaOptions = {},
} = {}) {
  if (!doc || !container) return { root: null, update() {}, applySafeArea() {}, getState: () => ({}), dispose() {} };
  injectRuntimeHudStyles(doc);
  let disposed = false, lastState = { playerX: 0, playerZ: 0, playerYawRad: 0, markerCount: 0, safeInsets: resolveSafeInsets(safeAreaOptions) };
  const cleanups = [], root = makeEl(doc, 'div', 'ft-rhud-card ft-rhud-minimap');
  if (root.dataset) root.dataset.ftRuntimeMinimap = '1';
  attachHudEventShield(root, cleanups);
  const canvas = makeEl(doc, 'canvas'); canvas.width = sizePx; canvas.height = sizePx;
  const foot = makeEl(doc, 'div', 'ft-rhud-minimap-foot'), coordSpan = makeEl(doc, 'span', '', 'X 0 · Z 0'), countSpan = makeEl(doc, 'span', '', '0 目标');
  foot.append(coordSpan, countSpan); root.append(canvas, foot); container.appendChild(root);

  function applySafeArea(layoutOrViewport = safeAreaOptions) {
    const insets = resolveSafeInsets(layoutOrViewport); lastState.safeInsets = insets;
    if (root.style) { root.style.top = `${insets.top + 12}px`; root.style.right = `${insets.right + 12}px`; }
    return insets;
  }
  applySafeArea(safeAreaOptions);

  function update({ playerX = 0, playerZ = 0, playerYawRad = 0, markers = [] } = {}) {
    if (disposed) return lastState;
    const list = Array.isArray(markers) ? markers : [];
    lastState = { ...lastState, playerX, playerZ, playerYawRad, markerCount: list.length };
    coordSpan.textContent = `X ${Math.round(playerX)} · Z ${Math.round(playerZ)}`; countSpan.textContent = `${list.length} 目标`;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return lastState;
    const half = sizePx * 0.5, radius = half - 8;
    ctx.clearRect(0, 0, sizePx, sizePx); ctx.fillStyle = '#111214'; ctx.fillRect(0, 0, sizePx, sizePx);
    ctx.strokeStyle = 'rgba(222,217,206,0.14)'; ctx.lineWidth = 1;
    for (const r of [0.35, 0.7, 1]) { ctx.beginPath(); ctx.arc(half, half, radius * r, 0, Math.PI * 2); ctx.stroke(); }
    ctx.fillStyle = 'rgba(90,143,163,0.22)'; ctx.beginPath(); ctx.moveTo(half, half);
    ctx.arc(half, half, radius * 0.52, playerYawRad - Math.PI * 0.5 - 0.42, playerYawRad - Math.PI * 0.5 + 0.42); ctx.closePath(); ctx.fill();
    for (const marker of list) {
      const dx = ((Number(marker?.x) || 0) - playerX) / rangeMeters, dz = ((Number(marker?.z) || 0) - playerZ) / rangeMeters;
      const dist = Math.hypot(dx, dz), s = dist > 1 ? 1 / dist : 1;
      const mx = half + dx * s * radius, my = half + dz * s * radius, kind = String(marker?.kind || 'enemy');
      ctx.fillStyle = kind === 'quest' ? '#C49B5C' : (kind === 'ally' ? '#5A9478' : '#C85A53');
      if (kind === 'quest') { ctx.beginPath(); ctx.moveTo(mx, my - 4); ctx.lineTo(mx + 4, my); ctx.lineTo(mx, my + 4); ctx.lineTo(mx - 4, my); ctx.closePath(); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(mx, my, 3, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.fillStyle = '#DED9CE'; ctx.beginPath(); ctx.arc(half, half, 3.5, 0, Math.PI * 2); ctx.fill();
    return lastState;
  }
  return { root, canvas, update, applySafeArea, getState: () => ({ ...lastState }), dispose() { if (!disposed) { disposed = true; for (const fn of cleanups.splice(0)) fn(); root.remove?.(); } } };
}

/** 2. 响应式网格背包组件（防穿透 + 单击选中/双击或「使用 (A)」真消耗 + 「关闭 (B)」/× 关闭，0 innerHTML，4 轮 +0/+0）。 */
export function createFtRuntimeInventoryGridWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  columns = 5, rows = 3, scopeId = 'ft_inventory_grid', focusNavigator = null, safeAreaOptions = {},
  onSelect = null, onUse = null, onCancel = null,
} = {}) {
  if (!doc || !container) return { root: null, navigator: null, setItems() {}, applySafeArea() {}, useSelectedSlot() {}, showFeedback() {}, selectSlot() {}, isVisible: () => false, dispose() {} };
  injectRuntimeHudStyles(doc);
  const cols = Math.max(1, Math.trunc(Number(columns) || 5)), rowCount = Math.max(1, Math.trunc(Number(rows) || 3)), totalSlots = cols * rowCount, ownsNav = !focusNavigator;
  const navigator = focusNavigator || createFtGamepadSpatialFocusNavigator({ defaultScopeId: scopeId, wrapAround: true });
  let disposed = false, items = [], selectedIndex = 0, visibleState = true;
  const slotRefs = [], cleanups = [], root = makeEl(doc, 'div', 'ft-rhud-card ft-rhud-inv');
  if (root.dataset) root.dataset.ftRuntimeInventory = '1';
  attachHudEventShield(root, cleanups);

  const head = makeEl(doc, 'div', 'ft-rhud-head'), headRight = makeEl(doc, 'div', 'ft-rhud-head-r'), capSpan = makeEl(doc, 'span', '', `0 / ${totalSlots}`);
  const closeBtn = makeEl(doc, 'button', 'ft-rhud-close', '×'); closeBtn.type = 'button'; closeBtn.title = '关闭背包 (B / Esc)'; if (closeBtn.dataset) closeBtn.dataset.ftInvClose = '1';
  headRight.append(capSpan, closeBtn); head.append(makeEl(doc, 'span', '', '战术背包 · INVENTORY'), headRight);
  const toastEl = makeEl(doc, 'div', 'ft-rhud-toast', ''); if (toastEl.dataset) toastEl.dataset.ftInvToast = '1';
  const grid = makeEl(doc, 'div', 'ft-rhud-inv-grid'); if (grid.style) grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  const foot = makeEl(doc, 'div', 'ft-rhud-inv-foot'), detailSpan = makeEl(doc, 'span', 'ft-rhud-inv-detail', '空栏位'), actGroup = makeEl(doc, 'div', 'ft-rhud-inv-actions');
  const useBtn = makeEl(doc, 'button', 'ft-rhud-act primary', '使用 (A)'); useBtn.type = 'button'; if (useBtn.dataset) useBtn.dataset.ftInvUse = '1';
  const cancelBtn = makeEl(doc, 'button', 'ft-rhud-act', '关闭 (B)'); cancelBtn.type = 'button'; if (cancelBtn.dataset) cancelBtn.dataset.ftInvCancel = '1';
  actGroup.append(useBtn, cancelBtn); foot.append(detailSpan, actGroup); root.append(head, toastEl, grid, foot); container.appendChild(root);

  function applySafeArea(layoutOrViewport = safeAreaOptions) {
    const insets = resolveSafeInsets(layoutOrViewport);
    if (root.style) { root.style.left = `${insets.left + 12}px`; root.style.bottom = `${insets.bottom + 12}px`; }
    return insets;
  }
  applySafeArea(safeAreaOptions);

  const showFeedback = (message = '') => { if (disposed) return; const text = String(message || '').trim(); toastEl.textContent = text; if (toastEl.style) toastEl.style.display = text ? 'block' : 'none'; };
  function updateDetailFooter(slotIndex) {
    selectedIndex = Math.max(0, Math.min(totalSlots - 1, Math.trunc(Number(slotIndex) || 0)));
    for (let i = 0; i < slotRefs.length; i += 1) slotRefs[i].btn.classList?.toggle?.('ft-focus-active', i === selectedIndex);
    const item = items[selectedIndex] || null;
    detailSpan.textContent = item ? `${item.name} ${item.equipped ? '[已装备]' : `×${item.qty ?? 1}`}` : `栏位 #${selectedIndex + 1}（空）`;
    useBtn.textContent = item?.kind === 'equipment' ? (item.equipped ? '卸下 (A)' : '装备 (A)') : '使用 (A)';
    useBtn.disabled = !item; onSelect?.({ slotIndex: selectedIndex, item });
  }
  const useSelectedSlot = () => { if (disposed) return null; const payload = { slotIndex: selectedIndex, item: items[selectedIndex] || null }; onUse?.(payload); return payload; };
  const selectSlot = (index) => { const c = Math.max(0, Math.min(totalSlots - 1, Math.trunc(Number(index) || 0))); if (slotRefs[c]) navigator.focus(slotRefs[c].slotId); updateDetailFooter(c); return { slotIndex: c, item: items[c] || null }; };

  const onUseClick = (ev) => { ev?.stopPropagation?.(); useSelectedSlot(); };
  const onCancelClick = (ev) => { ev?.stopPropagation?.(); onCancel?.({ slotIndex: selectedIndex, reason: 'button' }); };
  useBtn.addEventListener?.('click', onUseClick); cancelBtn.addEventListener?.('click', onCancelClick); closeBtn.addEventListener?.('click', onCancelClick);
  cleanups.push(() => { useBtn.removeEventListener?.('click', onUseClick); cancelBtn.removeEventListener?.('click', onCancelClick); closeBtn.removeEventListener?.('click', onCancelClick); });

  for (let index = 0; index < totalSlots; index += 1) {
    const col = index % cols, row = Math.floor(index / cols), btn = makeEl(doc, 'button', 'ft-rhud-slot');
    btn.type = 'button'; if (btn.dataset) btn.dataset.invSlotIndex = String(index);
    const rarityBar = makeEl(doc, 'span', 'ft-rhud-slot-bar'), nameEl = makeEl(doc, 'span', 'ft-rhud-slot-name', ''), qtyEl = makeEl(doc, 'span', 'ft-rhud-slot-qty', '');
    btn.append(rarityBar, nameEl, qtyEl); grid.appendChild(btn);
    const slotId = `${scopeId}:slot_${index}`;
    const onClick = (ev) => { ev?.stopPropagation?.(); selectSlot(index); };
    const onDblClick = (ev) => { ev?.stopPropagation?.(); selectSlot(index); useSelectedSlot(); };
    btn.addEventListener?.('click', onClick); btn.addEventListener?.('dblclick', onDblClick);
    const unreg = navigator.registerFocusable({
      id: slotId, scopeId, element: btn, rect: { x: col * 64, y: row * 60, width: 58, height: 52 },
      onFocus: () => updateDetailFooter(index), onConfirm: () => { selectedIndex = index; useSelectedSlot(); }, onCancel: () => onCancel?.({ slotIndex: index, reason: 'gamepad' }),
    });
    cleanups.push(() => { btn.removeEventListener?.('click', onClick); btn.removeEventListener?.('dblclick', onDblClick); unreg(); });
    slotRefs.push({ btn, rarityBar, nameEl, qtyEl, slotId });
  }

  function setItems(nextItems = []) {
    if (disposed) return;
    items = Array.isArray(nextItems) ? nextItems.slice(0, totalSlots) : [];
    let filledCount = 0;
    for (let i = 0; i < totalSlots; i += 1) {
      const item = items[i] || null, ref = slotRefs[i];
      ref.btn.classList?.toggle?.('equipped', Boolean(item?.equipped)); ref.btn.classList?.toggle?.('empty', !item);
      if (item) {
        filledCount += 1; ref.nameEl.textContent = String(item.name || item.id || '道具');
        ref.qtyEl.textContent = item.equipped ? '已装备' : `×${Math.max(1, Math.trunc(Number(item.qty) || 1))}`;
        if (ref.rarityBar.style) ref.rarityBar.style.background = RARITY_COLORS[item.rarity] || '#5A8FA3';
      } else { ref.nameEl.textContent = ''; ref.qtyEl.textContent = ''; if (ref.rarityBar.style) ref.rarityBar.style.background = 'transparent'; }
    }
    capSpan.textContent = `${filledCount} / ${totalSlots}`; updateDetailFooter(selectedIndex);
  }

  return {
    root, navigator, scopeId, setItems, applySafeArea, selectSlot, useSelectedSlot, showFeedback,
    getSlotId: (index) => slotRefs[index]?.slotId || null, getSelectedSlot: () => ({ slotIndex: selectedIndex, item: items[selectedIndex] || null }),
    setVisible(visible) { visibleState = Boolean(visible); if (root.style) root.style.display = visibleState ? '' : 'none'; }, isVisible: () => visibleState,
    dispose() { if (!disposed) { disposed = true; for (const fn of cleanups.splice(0)) fn(); if (ownsNav) navigator.dispose(); root.remove?.(); } },
  };
}

/** 3. 紧凑多目标任务追踪栏组件（防穿透 + 安全区锚定、0 innerHTML、0 Emoji，4 轮 +0/+0）。 */
export function createFtRuntimeQuestTrackerWidget({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  maxVisibleQuests = 4, safeAreaOptions = {},
} = {}) {
  if (!doc || !container) return { root: null, setQuests() {}, applySafeArea() {}, getState: () => ({}), dispose() {} };
  injectRuntimeHudStyles(doc);
  let disposed = false, currentQuests = [];
  const cleanups = [], root = makeEl(doc, 'div', 'ft-rhud-card ft-rhud-quest');
  if (root.dataset) root.dataset.ftRuntimeQuestTracker = '1';
  attachHudEventShield(root, cleanups);
  const head = makeEl(doc, 'div', 'ft-rhud-head'), countEl = makeEl(doc, 'span', '', '0 活跃'), listEl = makeEl(doc, 'div', 'ft-rhud-q-list');
  head.append(makeEl(doc, 'span', '', '任务追踪 · QUESTS'), countEl); root.append(head, listEl); container.appendChild(root);

  function applySafeArea(layoutOrViewport = safeAreaOptions) {
    const insets = resolveSafeInsets(layoutOrViewport);
    if (root.style) { root.style.top = `${insets.top + 12}px`; root.style.left = `${insets.left + 12}px`; }
    return insets;
  }
  applySafeArea(safeAreaOptions);

  function setQuests(quests = []) {
    if (disposed) return;
    currentQuests = Array.isArray(quests) ? quests.slice(0, maxVisibleQuests) : [];
    while (listEl.children.length > 0) listEl.children[0].remove?.();
    countEl.textContent = `${currentQuests.length} 活跃`;
    for (const quest of currentQuests) {
      const card = makeEl(doc, 'div', 'ft-rhud-q-item'), header = makeEl(doc, 'div', 'ft-rhud-q-title');
      header.append(makeEl(doc, 'span', '', String(quest?.title || '主线任务')), makeEl(doc, 'span', '', quest?.distanceMeters !== undefined ? `${Math.round(Number(quest.distanceMeters) || 0)}m` : ''));
      card.appendChild(header);
      for (const obj of (Array.isArray(quest?.objectives) ? quest.objectives : [])) {
        const cur = Math.max(0, Math.trunc(Number(obj?.current) || 0)), target = Math.max(1, Math.trunc(Number(obj?.target) || 1)), done = cur >= target || Boolean(obj?.completed);
        const row = makeEl(doc, 'div', done ? 'ft-rhud-q-obj done' : 'ft-rhud-q-obj'), track = makeEl(doc, 'div', 'ft-rhud-q-track'), fill = makeEl(doc, 'div', done ? 'ft-rhud-q-fill done' : 'ft-rhud-q-fill');
        row.append(makeEl(doc, 'span', '', `${done ? '[OK] ' : ''}${String(obj?.label || '目标')}`), makeEl(doc, 'span', '', `${cur}/${target}`));
        if (fill.style) fill.style.width = `${Math.min(100, Math.round((cur / target) * 100))}%`;
        track.appendChild(fill); card.append(row, track);
      }
      listEl.appendChild(card);
    }
  }
  return { root, setQuests, applySafeArea, getState: () => ({ questCount: currentQuests.length }), dispose() { if (!disposed) { disposed = true; for (const fn of cleanups.splice(0)) fn(); root.remove?.(); } } };
}

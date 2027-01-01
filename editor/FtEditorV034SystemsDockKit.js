// FtEditorV034SystemsDockKit.js — FTEditor 3.0 工作台四大系统调试面板收编与安全区级联停靠桥（<=230L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0 · --release 0 B）。
import { subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';
import { applyStaggeredPanelRect, computeSafeViewportZones, computeStaggeredPanelRects, createPanelFocusStack, reflowStaggeredWindows } from './FtFloatingWindowStaggerLayout.js';
import { createFtWaterAndPhysicsStepperPanel } from './FtWaterAndPhysicsStepperPanel.js';
import { createFtParticlePhysicsInspectorPanel } from './FtParticlePhysicsInspectorPanel.js';
import { createFtInputAndAgentPlaytestPanel } from './FtInputAndAgentPlaytestPanel.js';
import { FT_NET_DEBUG_SNAPSHOT_SCHEMA, createFtNetworkInspectorPanel } from './FtNetworkInspectorPanel.js';
import { buildDefaultV034Subsystems, injectV034DockKitStyles } from './FtEditorV034SystemsDockKitHelpers.js';

const REFLOW_ORDER = ['input_playtest', 'network_inspector', 'water_stepper', 'particle_physics'];

export const FT_V034_SYSTEMS_PANEL_SPECS = Object.freeze([
  Object.freeze({ key: 'water_stepper', icon: 'volume', label: '水体物理与步进器', desc: 'FTWater 2.2 交互/浮力 + GPU↔CPU 步进' }),
  Object.freeze({ key: 'particle_physics', icon: 'spark', label: '粒子物理 4 态调试', desc: '刚体 / 柔体 / 布料 / 水体双端求解' }),
  Object.freeze({ key: 'input_playtest', icon: 'keyboard', label: '四端输入与 Agent 试玩', desc: '键鼠手柄触屏 / 录制回放 / 人类接管' }),
  Object.freeze({ key: 'network_inspector', icon: 'radio', label: 'UE 房间服网络诊断', desc: 'NetRole / Delta 省流 / NetCull / RPC' }),
]);

/** 将 v0.31~v0.33 四大系统调试面板整齐收编进旗舰工作台（安全区零遮挡停靠、自动错位、拉宽重排、点击置顶、3 主题同步、4 轮 +0/+0）。 */
export function mountFtEditorV034SystemsDockKit({
  doc = typeof document !== 'undefined' ? document : null, windowObject = typeof window !== 'undefined' ? window : null,
  parent = doc?.body || null, topbarContainer = null, windowManager = null,
  waterController = null, physicsStepper = null, playtestProvider = null, roomServer = null, onLog = null,
} = {}) {
  let disposed = false, drawerOpen = false, lastPanelRects = {}, isReflowing = false;
  let triggerBtn = null, countBadge = null, popoverEl = null, listHost = null, unsubTheme = null, resizeObserver = null;
  const ownedDefaults = (!waterController || !physicsStepper || !playtestProvider || !roomServer) ? buildDefaultV034Subsystems() : null;
  const stepper = physicsStepper || ownedDefaults.stepper, water = waterController || ownedDefaults.waterController;
  const playtest = playtestProvider || ownedDefaults.playtestProvider, room = roomServer || ownedDefaults.roomServer;
  const owns = { stepper: !physicsStepper, playtest: !playtestProvider, room: !roomServer };
  const onPanelOpen = (key, open) => { if (open && !disposed) { relayoutPanels(key); bringPanelToFront(key); } syncDockUi(); };
  const baseOpts = (key, extra) => ({ container: parent, doc, windowObject, windowManager, initiallyOpen: false, onOpenChange: (o) => onPanelOpen(key, o), ...extra });

  const waterStepperPanel = createFtWaterAndPhysicsStepperPanel(baseOpts('water_stepper', {
    waterController: water, physicsStepper: stepper,
    onBackendChange: (bk) => { particlePhysicsPanel?.setBackend?.(bk, { emit: false }); onLog?.('human', `粒子物理步进后端切换 -> ${bk}`); },
  }));
  const particlePhysicsPanel = createFtParticlePhysicsInspectorPanel(baseOpts('particle_physics', {
    physicsStepper: stepper,
    onBackendChange: (bk) => { waterStepperPanel?.setStepperBackend?.(bk, { emit: false }); onLog?.('human', `粒子物理调试器切后端 -> ${bk}`); },
  }));
  const inputPlaytestPanel = createFtInputAndAgentPlaytestPanel(baseOpts('input_playtest', { playtestProvider: playtest }));
  const networkInspectorPanel = createFtNetworkInspectorPanel(baseOpts('network_inspector', {}));
  networkInspectorPanel.updateNetSnapshot({
    schema: FT_NET_DEBUG_SNAPSHOT_SCHEMA, transport: 'Loopback', connectionState: 'connected', lobbyState: 'InMatch',
    peerCount: 2, rttMs: 28.4, txKbps: 6.2, rxKbps: 14.8, reconcileCount: 1, lastAckSeq: 6, rttHistoryMs: [22, 25, 29, 27, 31, 28, 30, 26, 29, 28.4],
  });
  networkInspectorPanel.updateRoomServerSnapshot(room.getRoomServerSnapshot());

  const panelsByKey = { water_stepper: waterStepperPanel, particle_physics: particlePhysicsPanel, input_playtest: inputPlaytestPanel, network_inspector: networkInspectorPanel };
  const focusStack = createPanelFocusStack({ baseZIndex: 402, maxZIndex: 460 });
  const focusListeners = [];
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function relayoutPanels(onlyKey = null) {
    const rects = computeStaggeredPanelRects(Object.keys(panelsByKey), computeSafeViewportZones({ doc, windowObject }));
    lastPanelRects = rects;
    for (const [key, panel] of Object.entries(panelsByKey)) {
      if ((!onlyKey || key === onlyKey) && panel?.root) applyStaggeredPanelRect(panel.root, rects[key]);
    }
    return rects;
  }

  function reflowOpenPanels(overrideWidths = null) {
    if (disposed || isReflowing) return [];
    const openWins = REFLOW_ORDER.filter((k) => panelsByKey[k]?.isOpen?.() && panelsByKey[k]?.root).map((k) => {
      const root = panelsByKey[k].root;
      return { key: k, root, width: Number(overrideWidths?.[k]) || parseFloat(root.style?.width) || root.getBoundingClientRect?.()?.width || 336 };
    });
    if (openWins.length === 0) return [];
    isReflowing = true;
    try {
      const placed = reflowStaggeredWindows(openWins, computeSafeViewportZones({ doc, windowObject }), { apply: true });
      placed.forEach((r) => { lastPanelRects[r.key] = r; });
      return placed;
    } finally { isReflowing = false; }
  }

  function bringPanelToFront(key) {
    const panel = panelsByKey[key];
    if (!panel) return 0;
    const wmId = panel.root?.dataset?.ftPanelId;
    if (windowManager?.bringToFront && wmId) { focusStack.setActiveKey(key); return windowManager.bringToFront(wmId); }
    return focusStack.bringToFront(key, panelsByKey);
  }

  for (const [key, panel] of Object.entries(panelsByKey)) {
    const root = panel?.root;
    if (root?.addEventListener) {
      const onDown = () => (windowManager?.bringToFront ? focusStack.setActiveKey(key) : focusStack.bringToFront(key, panelsByKey));
      root.addEventListener('pointerdown', onDown);
      focusListeners.push(() => root.removeEventListener?.('pointerdown', onDown));
    }
    const rstBtn = root?.querySelector?.('[data-ft-frame-reset]');
    if (rstBtn?.addEventListener) {
      const onRst = () => relayoutPanels(key);
      rstBtn.addEventListener('click', onRst);
      focusListeners.push(() => rstBtn.removeEventListener?.('click', onRst));
    }
  }

  const ResizeObsCtor = windowObject?.ResizeObserver || (typeof ResizeObserver === 'function' ? ResizeObserver : null);
  if (ResizeObsCtor) {
    const lastW = new WeakMap();
    resizeObserver = new ResizeObsCtor((entries) => {
      if (disposed || isReflowing) return;
      let changed = false;
      for (const ent of entries) {
        const w = Math.round(ent.contentRect?.width || 0);
        if (w > 0 && lastW.get(ent.target) !== undefined && Math.abs(lastW.get(ent.target) - w) >= 6) changed = true;
        if (w > 0) lastW.set(ent.target, w);
      }
      if (changed) reflowOpenPanels();
    });
    Object.values(panelsByKey).forEach((p) => { if (p?.root) resizeObserver.observe(p.root); });
  }

  const countOpenPanels = () => Object.values(panelsByKey).filter((p) => p.isOpen()).length;
  function syncDockUi() {
    const openCount = countOpenPanels();
    triggerBtn?.classList?.toggle?.('open', drawerOpen || openCount > 0);
    if (countBadge) { countBadge.textContent = String(openCount); if (countBadge.style) countBadge.style.display = openCount > 0 ? 'inline-block' : 'none'; }
    popoverEl?.classList?.toggle?.('open', drawerOpen);
    if (disposed || !listHost || !doc) return;
    clearDomChildren(listHost);
    for (const spec of FT_V034_SYSTEMS_PANEL_SPECS) {
      const isOpen = panelsByKey[spec.key].isOpen();
      listHost.appendChild(el('button', {
        type: 'button', className: isOpen ? 'ft-v034-item active' : 'ft-v034-item',
        dataset: { ftV034Open: spec.key }, onClick: () => { togglePanel(spec.key); setDrawerOpen(false); },
      }, el('div', { className: 'ft-v034-im' }, createFtIcon(spec.icon, { doc, size: 14 }), el('div', { className: 'ft-v034-it' }, el('span', { className: 'ft-v034-il' }, spec.label), el('span', { className: 'ft-v034-id' }, spec.desc))), el('span', { className: isOpen ? 'ft-v034-dot on' : 'ft-v034-dot' })));
    }
  }

  const setDrawerOpen = (flag) => { if (disposed) return false; drawerOpen = Boolean(flag); syncDockUi(); return drawerOpen; };
  function openPanel(key) {
    const panel = panelsByKey[key];
    if (!panel || disposed) return false;
    if (key === 'network_inspector') panel.updateRoomServerSnapshot(room.getRoomServerSnapshot());
    const res = panel.open();
    relayoutPanels(key); bringPanelToFront(key); syncDockUi();
    return res;
  }
  const closePanel = (key) => { const res = panelsByKey[key]?.close?.() ?? false; syncDockUi(); return res; };
  const togglePanel = (key) => { const p = panelsByKey[key]; return p ? (p.isOpen() ? closePanel(key) : openPanel(key)) : false; };
  const closeAllPanels = () => { Object.values(panelsByKey).forEach((p) => p.close()); setDrawerOpen(false); };
  const onKeyDown = (ev) => { if (ev?.key === 'Escape' && drawerOpen) setDrawerOpen(false); };
  const onWinResize = () => { if (!disposed) relayoutPanels(); };
  const onDocClick = (ev) => { if (drawerOpen && popoverEl && triggerBtn && !(ev?.target && (popoverEl.contains?.(ev.target) || triggerBtn.contains?.(ev.target)))) setDrawerOpen(false); };

  if (doc && topbarContainer) {
    injectV034DockKitStyles(doc);
    countBadge = el('span', { className: 'ft-v034-cnt', style: { display: 'none' }, dataset: { ftV034OpenCount: '1' } }, '0');
    triggerBtn = el('button', { type: 'button', className: 'ft-v034-btn', title: '展开 v0.31~v0.33 四大系统调试面板抽屉', dataset: { ftV034DockTrigger: '1' }, onClick: (ev) => { ev?.stopPropagation?.(); setDrawerOpen(!drawerOpen); } }, createFtIcon('sliders', { doc, size: 12 }), '系统', countBadge);
    topbarContainer.appendChild(triggerBtn);
    if (parent) {
      listHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } });
      popoverEl = el('div', { className: 'ft-v034-pop', dataset: { ftV034DockDrawer: '1' } }, el('div', { className: 'ft-v034-ph' }, el('span', {}, '系统调试面板 (v0.31~v0.33)'), el('button', { type: 'button', className: 'ft-v034-close-all', dataset: { ftV034CloseAll: '1' }, onClick: () => closeAllPanels() }, '全部收起')), listHost);
      parent.appendChild(popoverEl);
    }
    windowObject?.addEventListener?.('keydown', onKeyDown); windowObject?.addEventListener?.('resize', onWinResize);
    doc.addEventListener?.('click', onDocClick); unsubTheme = subscribeFtUiTheme(() => { if (!disposed) syncDockUi(); });
    relayoutPanels(); syncDockUi();
  }

  return {
    waterStepperPanel, particlePhysicsPanel, inputPlaytestPanel, networkInspectorPanel,
    physicsStepper: stepper, waterController: water, playtestProvider: playtest, roomServer: room,
    openPanel, closePanel, togglePanel, closeAllPanels, relayoutPanels, reflowOpenPanels, bringPanelToFront,
    getPanelRects: () => ({ ...lastPanelRects }), getActivePanelKey: () => focusStack.getActiveKey(),
    openDrawer: () => setDrawerOpen(true), closeDrawer: () => setDrawerOpen(false), toggleDrawer: () => setDrawerOpen(!drawerOpen),
    getCanonicalMenuHandlers: () => ({ tools_network_inspector: { getChecked: () => networkInspectorPanel.isOpen(), onAction: () => togglePanel('network_inspector') } }),
    getCommandPaletteExtras: () => FT_V034_SYSTEMS_PANEL_SPECS.map((s) => ({ id: `v034.${s.key}`, label: `打开/收起 ${s.label}`, category: '系统调试', keywords: `${s.key} ${s.label} ${s.desc}`, run: () => togglePanel(s.key) })),
    getState: () => ({ drawerOpen, openCount: countOpenPanels(), activePanelKey: focusStack.getActiveKey(), waterStepperOpen: waterStepperPanel.isOpen(), particlePhysicsOpen: particlePhysicsPanel.isOpen(), inputPlaytestOpen: inputPlaytestPanel.isOpen(), networkInspectorOpen: networkInspectorPanel.isOpen() }),
    dispose() {
      if (disposed) return;
      disposed = true;
      windowObject?.removeEventListener?.('keydown', onKeyDown); windowObject?.removeEventListener?.('resize', onWinResize); doc?.removeEventListener?.('click', onDocClick);
      for (const off of focusListeners.splice(0)) off();
      unsubTheme?.(); unsubTheme = null; resizeObserver?.disconnect?.(); resizeObserver = null; focusStack.reset();
      [waterStepperPanel, particlePhysicsPanel, inputPlaytestPanel, networkInspectorPanel].forEach((p) => p.dispose());
      if (owns.stepper) stepper.dispose?.();
      if (owns.playtest) playtest.dispose?.();
      if (owns.room) Promise.resolve(room.dispose?.()).catch((err) => void err);
      triggerBtn?.remove?.(); popoverEl?.remove?.(); triggerBtn = null; countBadge = null; popoverEl = null; listHost = null;
    },
  };
}

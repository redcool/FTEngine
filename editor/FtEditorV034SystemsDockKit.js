// FtEditorV034SystemsDockKit.js — FTEditor 3.0 工作台四大系统调试面板收编与安全区级联停靠桥（<=260L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0 · --release 0 B）。
import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';
import { applyStaggeredPanelRect, computeSafeViewportZones, computeStaggeredPanelRects, createPanelFocusStack, reflowStaggeredWindows } from './FtFloatingWindowStaggerLayout.js';
import { createFtWaterAndPhysicsStepperPanel } from './FtWaterAndPhysicsStepperPanel.js';
import { createFtParticlePhysicsInspectorPanel } from './FtParticlePhysicsInspectorPanel.js';
import { createFtInputAndAgentPlaytestPanel } from './FtInputAndAgentPlaytestPanel.js';
import { FT_NET_DEBUG_SNAPSHOT_SCHEMA, createFtNetworkInspectorPanel } from './FtNetworkInspectorPanel.js';
import { createFtParticlePhysicsStepper } from '../foundation/physics-core/FtParticlePhysicsStepper.js';
import { createFtAgentPlaytestInputProvider } from '../input/FtAgentPlaytestInputProvider.js';
import { createFtAuthoritativeRoomServer } from '../network/FtAuthoritativeRoomServer.js';
import { FT_NET_RPC_TYPES } from '../network/FtNetRpcRouter.js';

const STYLE_ID = 'ft-v034-systems-dock-kit-style';

export const FT_V034_SYSTEMS_PANEL_SPECS = Object.freeze([
  Object.freeze({ key: 'water_stepper', icon: 'volume', label: '水体物理与步进器', desc: 'FTWater 2.2 交互/浮力 + GPU↔CPU 步进' }),
  Object.freeze({ key: 'particle_physics', icon: 'spark', label: '粒子物理 4 态调试', desc: '刚体 / 柔体 / 布料 / 水体双端求解' }),
  Object.freeze({ key: 'input_playtest', icon: 'keyboard', label: '四端输入与 Agent 试玩', desc: '键鼠手柄触屏 / 录制回放 / 人类接管' }),
  Object.freeze({ key: 'network_inspector', icon: 'radio', label: 'UE 房间服网络诊断', desc: 'NetRole / Delta 省流 / NetCull / RPC' }),
]);

function injectDockKitStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = [
    '.ft-v034-btn{height:24px;padding:0 7px;border-radius:5px;border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));background:var(--ft-accent-bg,rgba(90,143,163,.18));color:var(--ft-text-1,#DED9CE);font:600 10.6px/1 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;flex-shrink:0;}.ft-v034-btn:hover,.ft-v034-btn.open{background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-v034-cnt{padding:1px 5px;border-radius:99px;font:700 9.4px ui-monospace,Consolas,monospace;background:var(--ft-gold-bg,rgba(196,155,92,.22));color:var(--ft-gold,#C49B5C);}',
    '.ft-v034-pop{position:fixed;top:50px;right:12px;width:276px;padding:8px;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.96));border:1px solid var(--ft-border-focus,rgba(90,143,163,.52));box-shadow:0 12px 32px rgba(0,0,0,.45);z-index:var(--z-popover,700);display:none;flex-direction:column;gap:5px;backdrop-filter:blur(8px);user-select:none;}.ft-v034-pop.open{display:flex;}',
    '.ft-v034-ph{display:flex;align-items:center;justify-content:space-between;padding:0 2px 5px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font-size:10.8px;font-weight:700;color:var(--ft-gold,#C49B5C);}',
    '.ft-v034-close-all{height:20px;padding:0 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font-size:10px;cursor:pointer;}.ft-v034-close-all:hover{color:var(--ft-text-1,#DED9CE);border-color:var(--ft-accent-hi,#72A6B9);}',
    '.ft-v034-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);color:var(--ft-text-1,#DED9CE);cursor:pointer;text-align:left;}.ft-v034-item:hover{background:var(--ft-bg-2,#1D2024);border-color:var(--ft-accent-hi,#72A6B9);}.ft-v034-item.active{background:var(--ft-accent-bg,rgba(90,143,163,.2));border-color:var(--ft-accent,#4E889A);}',
    '.ft-v034-im{display:flex;align-items:center;gap:7px;min-width:0;flex:1;}.ft-v034-it{display:flex;flex-direction:column;gap:1px;min-width:0;}.ft-v034-il{font-size:11px;font-weight:600;color:var(--ft-text-1,#DED9CE);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.ft-v034-id{font-size:9.6px;color:var(--ft-text-2,#9A968D);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.ft-v034-dot{width:7px;height:7px;border-radius:99px;background:var(--ft-text-3,#6D6A63);flex-shrink:0;}.ft-v034-dot.on{background:var(--ft-play-hi,#70AE90);}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

function createDefaultWaterAdapter(stepper) {
  let inter = true, phys = true, params = { buoyancyScale: 1.0, linearDrag: 1.2, angularDrag: 0.85, flowThrustScale: 1.0 };
  const sync = () => stepper?.setWaterCoupling?.({ enabled: phys, surfaceY: 0.25, buoyancyGain: params.buoyancyScale * 1.8, linearDrag: params.linearDrag });
  return {
    isInteractionEnabled: () => inter, setInteractionEnabled: (v) => { inter = Boolean(v); },
    isWaterPhysicsEnabled: () => phys, setWaterPhysicsEnabled: (v) => { phys = Boolean(v); sync(); },
    setWaterPhysicsParams: (next) => { params = { ...params, ...(next || {}) }; sync(); },
    getWaterPhysicsStats: () => ({ floatingBodyCount: 3, activeRippleCount: inter ? 5 : 0, splashCount: inter ? 2 : 0, physicsStepMs: phys ? 0.32 : 0 }),
  };
}

function buildDefaultSubsystems() {
  const stepper = createFtParticlePhysicsStepper({ capacity: 256, maxConstraints: 1024, substeps: 4, water: { enabled: true, surfaceY: 0.25, buoyancyGain: 1.8, linearDrag: 1.2 } });
  stepper.addRigidBoxCluster({ center: [-1.5, 1.4, 0], halfExtents: [0.4, 0.4, 0.4], stiffness: 0.85 });
  stepper.addSoftBodyCluster({ center: [1.5, 1.5, 0], halfExtents: [0.4, 0.4, 0.4], compliance: 0.002 });
  stepper.addClothGrid({ origin: [0, 2.2, -1.2], cols: 4, rows: 4, spacing: 0.22, pinTopRow: true });
  stepper.step(1 / 60);

  const playtestProvider = createFtAgentPlaytestInputProvider({ seed: 18501 });
  const roomServer = createFtAuthoritativeRoomServer({ roomId: 'V1100_ROOM_01', tickRateHz: 30, defaultNetCullDistance: 45 });
  roomServer.rpcRouter.registerRpc('ServerCastSkill', { type: FT_NET_RPC_TYPES.SERVER, reliable: true });
  roomServer.rpcRouter.registerRpc('ClientLootAck', { type: FT_NET_RPC_TYPES.CLIENT, reliable: true });
  roomServer.rpcRouter.registerRpc('MulticastImpactFx', { type: FT_NET_RPC_TYPES.NET_MULTICAST, reliable: false });
  const p1 = roomServer.joinClient({ clientId: 'P1_Host', spawnPos: [0, 0, 0] });
  roomServer.joinClient({ clientId: 'P2_Scout', spawnPos: [6, 0, -2] });
  roomServer.spawnActor({ props: { pos: [95, 0, 0], hp: 600 } });
  for (let i = 0; i < 6; i += 1) {
    if (i < 2) roomServer.submitInputCommand('P1_Host', { seq: i + 1, tick: i + 1, moveX: 0.5, moveZ: 0 });
    roomServer.stepTick(null, { autoAck: true });
  }
  roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerCastSkill', actorNetId: p1.actorNetId, senderClientId: 'P1_Host', nowMs: 1000 });
  roomServer.rpcRouter.invokeServerRpc({ rpcName: 'ServerCastSkill', actorNetId: p1.actorNetId, senderClientId: 'P2_Scout', nowMs: 1010 });
  roomServer.rpcRouter.invokeClientRpc({ rpcName: 'ClientLootAck', actorNetId: p1.actorNetId, nowMs: 1020 });
  roomServer.rpcRouter.invokeMulticastRpc({ rpcName: 'MulticastImpactFx', actorNetId: p1.actorNetId, nowMs: 1030 });
  return { stepper, waterController: createDefaultWaterAdapter(stepper), playtestProvider, roomServer };
}

/** 将 v0.31~v0.33 四大系统调试面板整齐收编进旗舰工作台（安全区零遮挡停靠、自动错位、点击置顶、3 主题同步、4 轮 +0/+0）。 */
export function mountFtEditorV034SystemsDockKit({
  doc = typeof document !== 'undefined' ? document : null, windowObject = typeof window !== 'undefined' ? window : null,
  parent = doc?.body || null, topbarContainer = null, windowManager = null,
  waterController = null, physicsStepper = null, playtestProvider = null, roomServer = null, onLog = null,
} = {}) {
  let disposed = false, drawerOpen = false, lastPanelRects = {};
  const ownedDefaults = (!waterController || !physicsStepper || !playtestProvider || !roomServer) ? buildDefaultSubsystems() : null;
  const stepper = physicsStepper || ownedDefaults.stepper, water = waterController || ownedDefaults.waterController;
  const playtest = playtestProvider || ownedDefaults.playtestProvider, room = roomServer || ownedDefaults.roomServer;
  const owns = { stepper: !physicsStepper, playtest: !playtestProvider, room: !roomServer };
  const onPanelOpenState = (key, open) => { if (open && !disposed) { relayoutPanels(key); bringPanelToFront(key); } syncDockUi(); };

  const waterStepperPanel = createFtWaterAndPhysicsStepperPanel({
    container: parent, doc, windowObject, windowManager, waterController: water, physicsStepper: stepper, initiallyOpen: false,
    onOpenChange: (o) => onPanelOpenState('water_stepper', o),
    onBackendChange: (bk) => { particlePhysicsPanel?.setBackend?.(bk, { emit: false }); onLog?.('human', `粒子物理步进后端切换 -> ${bk}`); },
  });
  const particlePhysicsPanel = createFtParticlePhysicsInspectorPanel({
    container: parent, doc, windowObject, windowManager, physicsStepper: stepper, initiallyOpen: false,
    onOpenChange: (o) => onPanelOpenState('particle_physics', o),
    onBackendChange: (bk) => { waterStepperPanel?.setStepperBackend?.(bk, { emit: false }); onLog?.('human', `粒子物理调试器切后端 -> ${bk}`); },
  });
  const inputPlaytestPanel = createFtInputAndAgentPlaytestPanel({
    container: parent, doc, windowObject, windowManager, playtestProvider: playtest, initiallyOpen: false,
    onOpenChange: (o) => onPanelOpenState('input_playtest', o),
  });
  const networkInspectorPanel = createFtNetworkInspectorPanel({
    container: parent, doc, windowObject, windowManager, initiallyOpen: false,
    onOpenChange: (o) => onPanelOpenState('network_inspector', o),
  });
  networkInspectorPanel.updateNetSnapshot({
    schema: FT_NET_DEBUG_SNAPSHOT_SCHEMA, transport: 'Loopback', connectionState: 'connected',
    lobbyState: 'InMatch', peerCount: 2, rttMs: 28.4, txKbps: 6.2, rxKbps: 14.8, reconcileCount: 1, lastAckSeq: 6,
    rttHistoryMs: [22, 25, 29, 27, 31, 28, 30, 26, 29, 28.4],
  });
  networkInspectorPanel.updateRoomServerSnapshot(room.getRoomServerSnapshot());

  const panelsByKey = { water_stepper: waterStepperPanel, particle_physics: particlePhysicsPanel, input_playtest: inputPlaytestPanel, network_inspector: networkInspectorPanel };
  const focusStack = createPanelFocusStack({ baseZIndex: 402, maxZIndex: 460 });
  const focusListeners = [];
  let triggerBtn = null, countBadge = null, popoverEl = null, listHost = null, unsubTheme = null, resizeObserver = null, isReflowing = false;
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
    const order = ['input_playtest', 'network_inspector', 'water_stepper', 'particle_physics'];
    const openWins = order.filter((k) => panelsByKey[k]?.isOpen?.() && panelsByKey[k]?.root).map((k) => {
      const root = panelsByKey[k].root;
      return { key: k, root, width: Number(overrideWidths?.[k]) || parseFloat(root.style?.width) || root.getBoundingClientRect?.()?.width || 336 };
    });
    if (openWins.length === 0) return [];
    isReflowing = true;
    try { const placed = reflowStaggeredWindows(openWins, computeSafeViewportZones({ doc, windowObject }), { apply: true }); placed.forEach((r) => { lastPanelRects[r.key] = r; }); return placed; } finally { isReflowing = false; }
  }

  function bringPanelToFront(key) {
    const panel = panelsByKey[key];
    if (!panel) return 0;
    const wmId = panel.root?.dataset?.ftPanelId;
    if (windowManager?.bringToFront && wmId) { focusStack.setActiveKey(key); return windowManager.bringToFront(wmId); }
    return focusStack.bringToFront(key, panelsByKey);
  }

  for (const [key, panel] of Object.entries(panelsByKey)) {
    if (panel?.root?.addEventListener) {
      const onDown = () => { if (windowManager?.bringToFront) focusStack.setActiveKey(key); else focusStack.bringToFront(key, panelsByKey); };
      panel.root.addEventListener('pointerdown', onDown);
      focusListeners.push(() => panel.root?.removeEventListener?.('pointerdown', onDown));
    }
    const rstBtn = panel?.root?.querySelector?.('[data-ft-frame-reset]');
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
      for (const ent of entries) { const w = Math.round(ent.contentRect?.width || 0); if (w > 0 && lastW.get(ent.target) !== undefined && Math.abs(lastW.get(ent.target) - w) >= 6) changed = true; if (w > 0) lastW.set(ent.target, w); }
      if (changed) reflowOpenPanels();
    });
    Object.values(panelsByKey).forEach((p) => { if (p?.root) resizeObserver.observe(p.root); });
  }
  const countOpenPanels = () => Object.values(panelsByKey).filter((p) => p.isOpen()).length;
  function renderDrawerItems() {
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
  function syncDockUi() {
    const openCount = countOpenPanels();
    if (triggerBtn) triggerBtn.classList?.toggle?.('open', drawerOpen || openCount > 0);
    if (countBadge) { countBadge.textContent = String(openCount); if (countBadge.style) countBadge.style.display = openCount > 0 ? 'inline-block' : 'none'; }
    if (popoverEl) popoverEl.classList?.toggle?.('open', drawerOpen);
    renderDrawerItems();
  }

  const setDrawerOpen = (flag) => { if (disposed) return false; drawerOpen = Boolean(flag); syncDockUi(); return drawerOpen; };
  function openPanel(key) {
    const panel = panelsByKey[key];
    if (!panel || disposed) return false;
    if (key === 'network_inspector') panel.updateRoomServerSnapshot(room.getRoomServerSnapshot());
    const res = panel.open();
    relayoutPanels(key); bringPanelToFront(key); syncDockUi(); return res;
  }
  const closePanel = (key) => { const res = panelsByKey[key]?.close?.() ?? false; syncDockUi(); return res; };
  const togglePanel = (key) => { const p = panelsByKey[key]; return p ? (p.isOpen() ? closePanel(key) : openPanel(key)) : false; };
  const closeAllPanels = () => { Object.values(panelsByKey).forEach((p) => p.close()); setDrawerOpen(false); };
  const onKeyDown = (ev) => { if (ev?.key === 'Escape' && drawerOpen) setDrawerOpen(false); };
  const onWinResize = () => { if (!disposed) relayoutPanels(); };
  const onDocClick = (ev) => { if (drawerOpen && popoverEl && triggerBtn && !(ev?.target && (popoverEl.contains?.(ev.target) || triggerBtn.contains?.(ev.target)))) setDrawerOpen(false); };

  if (doc && topbarContainer) {
    injectDockKitStyles(doc);
    countBadge = el('span', { className: 'ft-v034-cnt', style: { display: 'none' }, dataset: { ftV034OpenCount: '1' } }, '0');
    triggerBtn = el('button', {
      type: 'button', className: 'ft-v034-btn', title: '展开 v0.31~v0.33 四大系统调试面板抽屉',
      dataset: { ftV034DockTrigger: '1' }, onClick: (ev) => { ev?.stopPropagation?.(); setDrawerOpen(!drawerOpen); },
    }, createFtIcon('sliders', { doc, size: 12 }), '系统', countBadge);
    topbarContainer.appendChild(triggerBtn);
    if (parent) {
      listHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } });
      popoverEl = el('div', { className: 'ft-v034-pop', dataset: { ftV034DockDrawer: '1' } },
        el('div', { className: 'ft-v034-ph' }, el('span', {}, '系统调试面板 (v0.31~v0.33)'), el('button', { type: 'button', className: 'ft-v034-close-all', dataset: { ftV034CloseAll: '1' }, onClick: () => closeAllPanels() }, '全部收起')),
        listHost,
      );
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
      windowObject?.removeEventListener?.('keydown', onKeyDown); windowObject?.removeEventListener?.('resize', onWinResize);
      doc?.removeEventListener?.('click', onDocClick);
      for (const off of focusListeners.splice(0)) off();
      unsubTheme?.(); unsubTheme = null; resizeObserver?.disconnect?.(); resizeObserver = null; focusStack.reset();
      waterStepperPanel.dispose(); particlePhysicsPanel.dispose(); inputPlaytestPanel.dispose(); networkInspectorPanel.dispose();
      if (owns.stepper) stepper.dispose?.();
      if (owns.playtest) playtest.dispose?.();
      if (owns.room) { Promise.resolve(room.dispose?.()).catch((err) => void err); }
      triggerBtn?.remove?.(); popoverEl?.remove?.(); triggerBtn = null; countBadge = null; popoverEl = null; listHost = null;
    },
  };
}

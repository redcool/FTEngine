// V1170ShowcaseUiShell.js — v1170 全栈单关示范台宋韵产品外壳（全防穿透 + 真消耗战术背包 + Timeline + 可视化内嵌火焰图与显式 Trace 保存 · <=320L · 0 innerHTML · 0 Emoji · 0 旧深蓝 · 4 轮 +0/+0）。

import { applyFtUiTheme, createFtThemeSelector, injectFtUiTokens, subscribeFtUiTheme } from '../../editor/ui-core/FtUiTokens.js';
import { createFtIcon } from '../../editor/ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from '../../editor/ui-core/FtSafeDom.js';
import { FT_PIE_MODES, createFtPlayInEditorSandbox } from '../../editor/FtPlayInEditorSandbox.js';
import { createFtTimelineSequencerPanel } from '../../editor/FtTimelineSequencerPanel.js';
import { createFtCpuGpuFlameGraphExporter } from '../../profiler/FtCpuGpuFlameGraphExporter.js';
import { createFtGamepadSpatialFocusNavigator } from '../../ui/FtGamepadSpatialFocusNavigator.js';
import { createFtWorldSpaceHudCanvasBatcher } from '../../ui/FtWorldSpaceHudCanvasBatcher.js';
import { createFtRuntimeInventoryGridWidget, createFtRuntimeMinimapWidget, createFtRuntimeQuestTrackerWidget } from '../../ui/FtRuntimeGameHudWidgets.js';
import { createV1170VisualFlameGraphModal } from './V1170VisualFlameGraphModal.js';

const STYLE_ID = 'ft-v1170-showcase-shell-v1-style';
const UI_SHIELD_EVENTS = Object.freeze(['pointerdown', 'pointerup', 'mousedown', 'wheel', 'contextmenu']);
export const FT_V1170_BACKENDS = Object.freeze({ WEBGPU: 'webgpu', WEBGL2: 'webgl2' });
export const FT_V1170_CAMERA_PRESETS = Object.freeze([
  Object.freeze({ id: 'hero_wide', label: '主景' }), Object.freeze({ id: 'statue_closeup', label: '特写' }), Object.freeze({ id: 'canyon_overview', label: '远景' }),
]);
const DEFAULT_INVENTORY_ITEMS = Object.freeze([
  Object.freeze({ id: 'relic_blade', name: '敦煌古剑', qty: 1, rarity: 'legend', kind: 'equipment', equipped: true, effect: '攻击力 +42' }),
  Object.freeze({ id: 'jade_flask', name: '青瓷回春露', qty: 3, rarity: 'rare', kind: 'consumable', effect: '恢复 +30 HP' }),
  Object.freeze({ id: 'amber_ward', name: '琥珀护符', qty: 2, rarity: 'epic', kind: 'consumable', effect: '护盾 +40' }),
  Object.freeze({ id: 'iron_arrow', name: '玄铁箭矢', qty: 24, rarity: 'common', kind: 'consumable', effect: '装填 1 支箭矢' }),
  Object.freeze({ id: 'bell_charm', name: '定风铃', qty: 1, rarity: 'epic', kind: 'equipment', equipped: false, effect: '移速 +12%' }),
]);
const DEFAULT_QUESTS = Object.freeze([{
  title: '敦煌秘境 · 14 域全栈验证', distanceMeters: 18,
  objectives: [{ label: 'Sequencer 开场运镜与声学潜行', current: 1, target: 1, completed: true }, { label: '双后端同场景对比与 PIE 无损回滚', current: 1, target: 2, completed: false }],
}]);

function attachShield(node, cleanups) {
  if (!node) return;
  if (node.dataset) node.dataset.ftUiBlock = '1';
  if (node.style) node.style.pointerEvents = 'auto';
  const stop = (ev) => { ev?.stopPropagation?.(); };
  for (const evName of UI_SHIELD_EVENTS) node.addEventListener?.(evName, stop);
  cleanups.push(() => { for (const evName of UI_SHIELD_EVENTS) node.removeEventListener?.(evName, stop); });
}

function injectShellStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = [
    '.ft-v1170-shell{position:fixed;inset:0;pointer-events:none;z-index:1000;font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--ft-text-1,#DED9CE);}',
    '.ft-v1170-topbar{position:fixed;top:0;left:0;right:0;height:44px;padding:0 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--ft-surface,rgba(23,25,28,.95));border-bottom:1px solid var(--ft-border,rgba(222,217,206,.14));pointer-events:auto;z-index:1110;box-sizing:border-box;backdrop-filter:blur(8px);}',
    '.ft-v1170-grp{display:inline-flex;align-items:center;gap:6px;min-width:0;}.ft-v1170-brand{display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:12.4px;color:var(--ft-text-1,#DED9CE);white-space:nowrap;}',
    '.ft-v1170-seg{display:inline-flex;padding:2px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.15));gap:2px;}',
    '.ft-v1170-btn{height:26px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font:600 11px/1 system-ui,"Microsoft YaHei",sans-serif;display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;}',
    '.ft-v1170-btn:hover{background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);}.ft-v1170-btn.seg{height:22px;border-color:transparent;background:transparent;color:var(--ft-text-2,#9A968D);}.ft-v1170-btn.seg.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}',
    '.ft-v1170-btn.play{background:var(--ft-play-bg,rgba(90,148,120,.22));border-color:var(--ft-play,#5A9478);}.ft-v1170-btn.gold{background:var(--ft-gold-bg,rgba(196,155,92,.2));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}.ft-v1170-btn.danger{border-color:rgba(182,91,82,.55);}.ft-v1170-btn:disabled{opacity:.42;cursor:not-allowed;}',
    '.ft-v1170-pill{height:22px;padding:0 7px;border-radius:4px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));font:600 10.6px/20px ui-monospace,Consolas,monospace;color:var(--ft-gold,#C49B5C);font-variant-numeric:tabular-nums;white-space:nowrap;}',
    '.ft-v1170-pill.ok,.ft-v1170-pill.playing{color:var(--ft-play-hi,#70AE90);border-color:rgba(90,148,120,.5);}.ft-v1170-pill.playing{background:var(--ft-play-bg,rgba(90,148,120,.2));}.ft-v1170-pill.paused{color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.18));border-color:var(--ft-gold,#C49B5C);}',
    '.ft-v1170-hotspots{position:fixed;top:56px;right:188px;width:258px;border-radius:8px;background:var(--ft-surface,rgba(23,25,28,.92));border:1px solid var(--ft-border,rgba(222,217,206,.16));box-shadow:0 10px 26px rgba(0,0,0,.42);pointer-events:auto;overflow:hidden;z-index:1055;backdrop-filter:blur(8px);}',
    '.ft-v1170-hs-head{display:flex;align-items:center;justify-content:space-between;padding:5px 9px;background:var(--ft-bg-2,#1D2024);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));font-size:10.8px;font-weight:700;color:var(--ft-gold,#C49B5C);}',
    '.ft-v1170-hs-list{padding:6px 8px;display:flex;flex-direction:column;gap:5px;}.ft-v1170-hs-row{display:flex;flex-direction:column;gap:2px;}.ft-v1170-hs-meta{display:flex;justify-content:space-between;gap:6px;font:600 10.2px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);}',
    '.ft-v1170-hs-dom{color:var(--ft-accent-hi,#72A6B9);margin-right:4px;}.ft-v1170-hs-dom.cpu{color:var(--ft-gold,#C49B5C);}.ft-v1170-hs-bar{height:4px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;}.ft-v1170-hs-fill{height:100%;border-radius:99px;background:var(--ft-accent,#5A8FA3);}.ft-v1170-hs-fill.cpu{background:var(--ft-gold,#C49B5C);}',
    '.ft-v1170-theme-host .ft-theme-sel-wrap{display:inline-flex;align-items:center;gap:5px;padding:0 7px;height:26px;border-radius:4px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border,rgba(222,217,206,.16));color:var(--ft-text-1,#DED9CE);}',
    '.ft-v1170-theme-host .ft-theme-sel{background:transparent;border:0;color:inherit;font-size:11px;font-weight:600;outline:none;cursor:pointer;}.ft-v1170-theme-host .ft-theme-sel option{background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);}.ft-v1170-shell .ft-pframe.ft-tl-win{bottom:52px;z-index:1060;}body[data-ft-v1170-timeline-open="1"] [data-ft-showcase-selection-hud="1"]{bottom:328px!important;}',
  ].join('\n');
  (doc.head || doc.documentElement)?.appendChild?.(styleEl);
}

/** 创建 v1170 全栈单关示范台宋韵产品级外壳（全防穿透 + 真消耗背包 + 可视火焰图 + 4 轮 +0/+0）。 */
export function createV1170ShowcaseUiShell({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  initialBackend = FT_V1170_BACKENDS.WEBGPU, initialTheme = 'song_dunhuang',
  gameplayKernel = null, pieSandbox = null, sequencerPlayer = null, flameExporter = null,
  initiallyOpenTimeline = false, initiallyShowInventory = false,
  onBackendChange = null, onCameraPresetChange = null, onPieModeChange = null,
  onSequencerSeek = null, onFlameGraphExport = null, onThemeChange = null,
} = {}) {
  let activeBackend = initialBackend === FT_V1170_BACKENDS.WEBGL2 ? FT_V1170_BACKENDS.WEBGL2 : FT_V1170_BACKENDS.WEBGPU;
  let cameraPresetIndex = 0, inventoryVisible = Boolean(initiallyShowInventory && !initiallyOpenTimeline), disposed = false, lastInventoryAction = '', lastRenderedPieMode = '';
  let lastExportSummary = { exportedCount: 0, lastBytes: 0, lastJson: '' };
  let lastMetrics = { fps: 60, drawCalls: 14, gpuMs: 1.8, parityEquivalent: true, trackLabel: 'FT-VM + Inst + SRP' };
  const inventoryItems = DEFAULT_INVENTORY_ITEMS.map((item) => ({ ...item })), cleanups = [];
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  const ownsFlameExporter = !flameExporter, profilerExporter = flameExporter || createFtCpuGpuFlameGraphExporter({ capacity: 1024 });
  const ownsPieSandbox = !pieSandbox;
  let fallbackExtra = { backend: activeBackend, cameraPreset: FT_V1170_CAMERA_PRESETS[0].id };
  const pieController = pieSandbox || createFtPlayInEditorSandbox({
    captureExtraState: () => (typeof gameplayKernel?.captureStateSnapshot === 'function' ? gameplayKernel.captureStateSnapshot() : fallbackExtra),
    restoreExtraState: (snap) => { if (typeof gameplayKernel?.restoreStateSnapshot === 'function') gameplayKernel.restoreStateSnapshot(snap); else fallbackExtra = snap; },
    onTick: (dt) => { gameplayKernel?.step?.(dt, { pieTick: true }); },
  });

  const focusNavigator = createFtGamepadSpatialFocusNavigator({ defaultScopeId: 'v1170_inventory', wrapAround: true });
  const safeInsets = Object.freeze({ safeInsets: { top: 44, right: 0, bottom: 0, left: 0 } });
  let root = null, parityPillEl = null, pieBadgeEl = null, pieToggleBtn = null, pieStepBtn = null, pieStopBtn = null;
  let webgpuBtn = null, webgl2Btn = null, camBtn = null, timelineBtn = null, flameBtn = null, invBtn = null, flameExportBadgeEl = null, hotspotListEl = null;
  let themeSelector = null, timelinePanel = null, flameModal = null, hudBatcher = null, minimap = null, questTracker = null, inventory = null, unsubTheme = null, unsubPie = null;

  function renderHotspotBars() {
    if (disposed || !hotspotListEl || !doc) return;
    clearDomChildren(hotspotListEl);
    const items = profilerExporter.getHotspotSummary({ topN: 5 });
    const rows = items.length > 0 ? items : [
      { domain: 'gpu', name: activeBackend === 'webgpu' ? 'FT-VM VisBuffer' : 'FT-Instance PBR', avgMs: activeBackend === 'webgpu' ? 0.82 : 1.45, sharePct: 44 },
      { domain: 'gpu', name: 'Shadow Atlas / CSM', avgMs: 0.56, sharePct: 28 },
      { domain: 'cpu', name: 'AI + KCC + BlendTree', avgMs: 0.42, sharePct: 18 },
    ];
    for (const row of rows) {
      const pct = Math.max(6, Math.min(100, Math.round(Number(row.sharePct) || 20))), isCpu = row.domain === 'cpu';
      hotspotListEl.appendChild(el('div', { className: 'ft-v1170-hs-row', dataset: { ftHotspotRow: row.name } },
        el('div', { className: 'ft-v1170-hs-meta' },
          el('span', {}, el('span', { className: isCpu ? 'ft-v1170-hs-dom cpu' : 'ft-v1170-hs-dom' }, isCpu ? 'CPU' : 'GPU'), row.name),
          el('span', {}, `${Number(row.avgMs || 0).toFixed(2)}ms`)),
        el('div', { className: 'ft-v1170-hs-bar' }, el('div', { className: isCpu ? 'ft-v1170-hs-fill cpu' : 'ft-v1170-hs-fill', style: { width: `${pct}%` } }))));
    }
    if (flameExportBadgeEl) flameExportBadgeEl.textContent = lastExportSummary.exportedCount > 0 ? `已保存 ${(lastExportSummary.lastBytes / 1024).toFixed(1)}KB` : '点击顶栏「火焰图」查看';
  }

  function syncTopbarVisual() {
    if (disposed) return;
    webgpuBtn?.classList?.toggle?.('active', activeBackend === FT_V1170_BACKENDS.WEBGPU);
    webgl2Btn?.classList?.toggle?.('active', activeBackend === FT_V1170_BACKENDS.WEBGL2);
    if (camBtn) camBtn.textContent = `机位: ${FT_V1170_CAMERA_PRESETS[cameraPresetIndex].label}`;
    if (parityPillEl) {
      parityPillEl.textContent = `${Math.round(lastMetrics.fps)} FPS · ${lastMetrics.drawCalls} DC · ${Number(lastMetrics.gpuMs).toFixed(1)}ms · ${lastMetrics.parityEquivalent ? 'EQUIV' : 'DIFF'}`;
      parityPillEl.classList?.toggle?.('ok', Boolean(lastMetrics.parityEquivalent));
    }
    const pieMode = pieController.getMode();
    if (pieBadgeEl) {
      pieBadgeEl.textContent = pieMode === FT_PIE_MODES.PLAYING ? 'PIE · PLAYING' : (pieMode === FT_PIE_MODES.PAUSED ? 'PIE · PAUSED' : 'EDITING');
      pieBadgeEl.classList?.toggle?.('playing', pieMode === FT_PIE_MODES.PLAYING);
      pieBadgeEl.classList?.toggle?.('paused', pieMode === FT_PIE_MODES.PAUSED);
    }
    if (pieToggleBtn && doc && lastRenderedPieMode !== pieMode) {
      lastRenderedPieMode = pieMode;
      clearDomChildren(pieToggleBtn);
      pieToggleBtn.append(createFtIcon(pieMode === FT_PIE_MODES.PLAYING ? 'pause' : 'play', { doc, size: 12 }), el('span', {}, pieMode === FT_PIE_MODES.PLAYING ? '暂停' : '试玩'));
      pieToggleBtn.classList?.toggle?.('play', pieMode !== FT_PIE_MODES.PLAYING);
    }
    if (pieStepBtn) pieStepBtn.disabled = pieMode === FT_PIE_MODES.EDITING;
    if (pieStopBtn) pieStopBtn.disabled = pieMode === FT_PIE_MODES.EDITING;
    timelineBtn?.classList?.toggle?.('gold', Boolean(timelinePanel?.isOpen?.()));
    doc?.body?.setAttribute?.('data-ft-v1170-timeline-open', timelinePanel?.isOpen?.() ? '1' : '0');
    flameBtn?.classList?.toggle?.('gold', Boolean(flameModal?.isOpen?.()));
    invBtn?.classList?.toggle?.('gold', inventoryVisible);
  }

  function useInventorySlot(slotIndex = 0) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const idx = Math.max(0, Math.min(inventoryItems.length - 1, Math.trunc(Number(slotIndex) || 0))), item = inventoryItems[idx] || null;
    if (!item) { lastInventoryAction = '当前栏位为空，请选择有效道具'; inventory?.showFeedback?.(lastInventoryAction); return { ok: false, reason: 'empty', slotIndex: idx }; }
    if (item.kind === 'equipment') {
      item.equipped = !item.equipped;
      lastInventoryAction = `${item.equipped ? '已装备' : '已卸下'} ${item.name} · ${item.effect}`;
    } else {
      item.qty = Math.max(0, Math.trunc(Number(item.qty) || 1) - 1);
      if (item.qty <= 0) { inventoryItems[idx] = null; lastInventoryAction = `已使用 ${item.name}（已用完）· ${item.effect}`; }
      else lastInventoryAction = `已使用 ${item.name} (剩余 ×${item.qty}) · ${item.effect}`;
    }
    inventory?.setItems?.(inventoryItems); inventory?.showFeedback?.(lastInventoryAction);
    return { ok: true, slotIndex: idx, item: inventoryItems[idx], message: lastInventoryAction };
  }

  function setBackend(nextBackend) {
    if (disposed) return activeBackend;
    activeBackend = nextBackend === FT_V1170_BACKENDS.WEBGL2 ? FT_V1170_BACKENDS.WEBGL2 : FT_V1170_BACKENDS.WEBGPU;
    lastMetrics.trackLabel = activeBackend === FT_V1170_BACKENDS.WEBGPU ? 'FT-VM + Inst + SRP' : 'FT-Instance + SRP';
    syncTopbarVisual(); renderHotspotBars(); onBackendChange?.(activeBackend); return activeBackend;
  }
  function cycleCameraPreset(explicitId = '') {
    if (disposed) return FT_V1170_CAMERA_PRESETS[cameraPresetIndex];
    const found = explicitId ? FT_V1170_CAMERA_PRESETS.findIndex((p) => p.id === explicitId) : -1;
    cameraPresetIndex = found >= 0 ? found : (cameraPresetIndex + 1) % FT_V1170_CAMERA_PRESETS.length;
    const preset = FT_V1170_CAMERA_PRESETS[cameraPresetIndex]; syncTopbarVisual(); onCameraPresetChange?.(preset); return preset;
  }
  function toggleTimeline(forceOpen) {
    if (disposed || !timelinePanel) return false;
    const next = forceOpen === undefined ? !timelinePanel.isOpen() : Boolean(forceOpen);
    if (next) { inventoryVisible = false; inventory?.setVisible?.(false); timelinePanel.open(); } else timelinePanel.close();
    syncTopbarVisual(); return timelinePanel.isOpen();
  }
  function toggleInventory(forceShow) {
    if (disposed) return false;
    inventoryVisible = forceShow === undefined ? !inventoryVisible : Boolean(forceShow);
    if (inventoryVisible) { if (timelinePanel?.isOpen?.()) timelinePanel.close(); focusNavigator.setActiveScope('v1170_inventory'); }
    inventory?.setVisible?.(inventoryVisible); syncTopbarVisual(); return inventoryVisible;
  }
  function toggleFlameGraph(forceOpen) { if (disposed || !flameModal) return false; const isOpen = flameModal.toggle(forceOpen); syncTopbarVisual(); return isOpen; }

  function exportFlameGraph() {
    if (disposed) return null;
    if (profilerExporter.getBufferStats().bufferedCount === 0) {
      profilerExporter.ingestFrameBreakdown({
        frameIndex: 1,
        cpuPhases: [{ name: 'KCC + BlendTree + AI', durationMs: 0.45 }, { name: 'WorldPartition + Pool', durationMs: 0.28 }],
        gpuPasses: [{ name: activeBackend === 'webgpu' ? 'FT-VM VisBuffer' : 'FT-Instance PBR', durationMs: activeBackend === 'webgpu' ? 0.85 : 1.48 }, { name: 'Shadow Atlas / CSM', durationMs: 0.54 }],
      });
    }
    const json = profilerExporter.exportChromeTraceJson({ pretty: false }), hotspots = profilerExporter.getHotspotSummary({ topN: 5 });
    lastExportSummary = { exportedCount: lastExportSummary.exportedCount + 1, lastBytes: json.length, lastJson: json };
    flameModal?.setExportStatus?.(`已保存 Trace (.json) · ${(json.length / 1024).toFixed(1)} KB`); renderHotspotBars();
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && doc?.createElement) {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })), a = doc.createElement('a');
      a.href = url; a.download = `ftengine-v1170-${activeBackend}-trace.json`; a.click?.(); setTimeout(() => URL.revokeObjectURL(url), 500);
    }
    const payload = { backend: activeBackend, byteLength: json.length, json, hotspots };
    onFlameGraphExport?.(payload); return payload;
  }

  if (doc && container) {
    injectShellStyles(doc);
    applyFtUiTheme(initialTheme, { doc, win: windowObject, persist: false, broadcast: false });
    root = el('div', { className: 'ft-v1170-shell', dataset: { ftV1170Shell: '1' } });
    webgpuBtn = el('button', { type: 'button', className: 'ft-v1170-btn seg', dataset: { ftBackend: 'webgpu' }, title: 'WebGPU 旗舰轨 (FT-VM + FT-Instance + FT-SRPBatcher)', onClick: () => setBackend(FT_V1170_BACKENDS.WEBGPU) }, 'WebGPU');
    webgl2Btn = el('button', { type: 'button', className: 'ft-v1170-btn seg', dataset: { ftBackend: 'webgl2' }, title: 'WebGL2 基准轨 (FT-Instance + FT-SRPBatcher)', onClick: () => setBackend(FT_V1170_BACKENDS.WEBGL2) }, 'WebGL2');
    camBtn = el('button', { type: 'button', className: 'ft-v1170-btn', dataset: { ftCameraPreset: '1' }, title: '同场景固定 3 机位循环对照', onClick: () => cycleCameraPreset() }, '机位: 主景');
    parityPillEl = el('span', { className: 'ft-v1170-pill ok', dataset: { ftParityMetrics: '1' } }, '60 FPS · 14 DC · 1.8ms · EQUIV');
    pieBadgeEl = el('span', { className: 'ft-v1170-pill', dataset: { ftPieBadge: '1' } }, 'EDITING');
    pieToggleBtn = el('button', { type: 'button', className: 'ft-v1170-btn play', dataset: { ftPieToggle: '1' }, onClick: () => { pieController.togglePlayPause(); syncTopbarVisual(); } }, '试玩');
    pieStepBtn = el('button', { type: 'button', className: 'ft-v1170-btn', dataset: { ftPieStep: '1' }, onClick: () => { pieController.stepFrame(); syncTopbarVisual(); } }, createFtIcon('step', { doc, size: 12 }), '单帧');
    pieStopBtn = el('button', { type: 'button', className: 'ft-v1170-btn danger', dataset: { ftPieStop: '1' }, onClick: () => { pieController.stop(); syncTopbarVisual(); } }, createFtIcon('stop', { doc, size: 11 }), '停止回滚');
    timelineBtn = el('button', { type: 'button', className: 'ft-v1170-btn', dataset: { ftToggleTimeline: '1' }, onClick: () => toggleTimeline() }, createFtIcon('sliders', { doc, size: 12 }), 'Timeline');
    flameBtn = el('button', { type: 'button', className: 'ft-v1170-btn', dataset: { ftToggleFlamegraph: '1' }, title: '打开/关闭可视化 CPU/GPU 性能火焰图面板', onClick: () => toggleFlameGraph() }, createFtIcon('sliders', { doc, size: 12 }), '火焰图');
    invBtn = el('button', { type: 'button', className: 'ft-v1170-btn', dataset: { ftToggleInventory: '1' }, onClick: () => toggleInventory() }, createFtIcon('box', { doc, size: 12 }), '背包');
    const themeHost = el('div', { className: 'ft-v1170-theme-host' });
    themeSelector = createFtThemeSelector({ doc, win: windowObject, container: themeHost, compact: true, onChange: (t) => onThemeChange?.(t) });
    const topbarEl = el('header', { className: 'ft-v1170-topbar', dataset: { ftV1170Topbar: '1' } },
      el('div', { className: 'ft-v1170-grp' }, el('span', { className: 'ft-v1170-brand' }, createFtIcon('cube', { doc, size: 14 }), 'v1.1.7 全栈示范台'), el('div', { className: 'ft-v1170-seg', dataset: { ftBackendGroup: '1' } }, webgpuBtn, webgl2Btn), camBtn, parityPillEl),
      el('div', { className: 'ft-v1170-grp', dataset: { ftPieGroup: '1' } }, pieBadgeEl, pieToggleBtn, pieStepBtn, pieStopBtn),
      el('div', { className: 'ft-v1170-grp' }, timelineBtn, flameBtn, invBtn, themeHost));
    attachShield(topbarEl, cleanups);
    flameExportBadgeEl = el('span', { dataset: { ftFlameStatus: '1' } }, '点击顶栏「火焰图」查看');
    hotspotListEl = el('div', { className: 'ft-v1170-hs-list' });
    const hotspotsEl = el('section', { className: 'ft-v1170-hotspots', dataset: { ftHotspotStrip: '1' } }, el('div', { className: 'ft-v1170-hs-head' }, el('span', {}, 'CPU/GPU Top-5 热点'), flameExportBadgeEl), hotspotListEl);
    attachShield(hotspotsEl, cleanups); root.append(topbarEl, hotspotsEl); container.appendChild(root);

    hudBatcher = createFtWorldSpaceHudCanvasBatcher({ container: root, doc, maxBars: 128, maxFloatingTexts: 128 });
    minimap = createFtRuntimeMinimapWidget({ container: root, doc, sizePx: 148, rangeMeters: 52, safeAreaOptions: safeInsets });
    questTracker = createFtRuntimeQuestTrackerWidget({ container: root, doc, maxVisibleQuests: 3, safeAreaOptions: safeInsets });
    questTracker.setQuests(DEFAULT_QUESTS);
    inventory = createFtRuntimeInventoryGridWidget({
      container: root, doc, columns: 5, rows: 2, scopeId: 'v1170_inventory', focusNavigator, safeAreaOptions: { safeInsets: { top: 44, right: 0, bottom: 44, left: 0 } },
      onUse: ({ slotIndex }) => useInventorySlot(slotIndex), onCancel: () => toggleInventory(false),
    });
    inventory.setItems(inventoryItems); inventory.setVisible(inventoryVisible);
    flameModal = createV1170VisualFlameGraphModal({ container: root, doc, onExportTrace: () => exportFlameGraph(), onOpenChange: () => syncTopbarVisual() });
    timelinePanel = createFtTimelineSequencerPanel({
      container: root, doc, windowObject, sequencerPlayer, title: 'v1170 过场序列 · Timeline', initiallyOpen: Boolean(initiallyOpenTimeline),
      onSeek: (sec, meta) => onSequencerSeek?.(sec, meta),
      onOpenChange: (isOpen) => { if (isOpen) { inventoryVisible = false; inventory?.setVisible?.(false); } syncTopbarVisual(); },
    });

    const onKeyDown = (ev) => {
      if (disposed || !ev) return;
      const tag = String(ev.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev.target?.isContentEditable) return;
      const code = String(ev.code || ''), key = String(ev.key || '').toLowerCase();
      if (inventoryVisible) {
        if (code === 'KeyA' || key === 'a' || code === 'Enter') { ev.preventDefault?.(); ev.stopPropagation?.(); inventory?.useSelectedSlot?.(); }
        else if (code === 'KeyB' || key === 'b' || code === 'Escape') { ev.preventDefault?.(); ev.stopPropagation?.(); toggleInventory(false); }
        else if (code === 'ArrowRight') { ev.preventDefault?.(); focusNavigator.move('right'); }
        else if (code === 'ArrowLeft') { ev.preventDefault?.(); focusNavigator.move('left'); }
        else if (code === 'ArrowDown') { ev.preventDefault?.(); focusNavigator.move('down'); }
        else if (code === 'ArrowUp') { ev.preventDefault?.(); focusNavigator.move('up'); }
      } else if (flameModal?.isOpen?.() && code === 'Escape') { ev.preventDefault?.(); flameModal.close(); syncTopbarVisual(); }
    };
    windowObject?.addEventListener?.('keydown', onKeyDown); cleanups.push(() => { windowObject?.removeEventListener?.('keydown', onKeyDown); });
    unsubPie = pieController.subscribeModeChange((evt) => { syncTopbarVisual(); onPieModeChange?.(evt); });
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) { syncTopbarVisual(); renderHotspotBars(); } });
    syncTopbarVisual(); renderHotspotBars();
  }

  function updateFromSnapshot(snapshot = {}) {
    if (disposed || !snapshot) return;
    if (snapshot.metrics) lastMetrics = { ...lastMetrics, ...snapshot.metrics };
    if (snapshot.frameBreakdown) { profilerExporter.ingestFrameBreakdown(snapshot.frameBreakdown); flameModal?.update?.(snapshot.frameBreakdown); }
    if (snapshot.minimap) minimap?.update?.(snapshot.minimap);
    if (Array.isArray(snapshot.quests)) questTracker?.setQuests?.(snapshot.quests);
    if (snapshot.sequencer) timelinePanel?.updateSnapshot?.(snapshot.sequencer);
    if (snapshot.hudRender && hudBatcher) {
      if (Array.isArray(snapshot.hudBars)) { hudBatcher.clearAllBars(); for (let i = 0; i < snapshot.hudBars.length; i += 1) hudBatcher.setBar(i, snapshot.hudBars[i]); }
      hudBatcher.renderFrame(snapshot.hudRender);
    }
    syncTopbarVisual(); renderHotspotBars();
  }

  return {
    get root() { return root; }, pieSandbox: pieController, flameExporter: profilerExporter, focusNavigator,
    get timelinePanel() { return timelinePanel; }, get flameModal() { return flameModal; }, get hudBatcher() { return hudBatcher; },
    get minimap() { return minimap; }, get questTracker() { return questTracker; }, get inventory() { return inventory; },
    setBackend, cycleCameraPreset, exportFlameGraph, toggleFlameGraph, toggleTimeline, toggleInventory, useInventorySlot, updateFromSnapshot,
    setTheme: (themeId) => applyFtUiTheme(themeId, { doc, win: windowObject }),
    getState: () => ({ activeBackend, cameraPreset: FT_V1170_CAMERA_PRESETS[cameraPresetIndex].id, pieMode: pieController.getMode(), timelineOpen: Boolean(timelinePanel?.isOpen?.()), flameModalOpen: Boolean(flameModal?.isOpen?.()), inventoryVisible, lastInventoryAction, inventoryItems: inventoryItems.map((it) => (it ? { ...it } : null)), exportedTraceCount: lastExportSummary.exportedCount, lastTraceBytes: lastExportSummary.lastBytes, themeId: themeSelector?.getThemeId?.() || initialTheme, metrics: { ...lastMetrics } }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubPie?.(); unsubPie = null; unsubTheme?.(); unsubTheme = null;
      for (const fn of cleanups.splice(0)) fn();
      timelinePanel?.dispose?.(); flameModal?.dispose?.(); minimap?.dispose?.(); questTracker?.dispose?.(); inventory?.dispose?.(); hudBatcher?.dispose?.(); themeSelector?.dispose?.();
      focusNavigator.dispose(); if (ownsPieSandbox) pieController.dispose(); if (ownsFlameExporter) profilerExporter.dispose();
      doc?.body?.removeAttribute?.('data-ft-v1170-timeline-open');
      root?.remove?.(); root = null; timelinePanel = null; flameModal = null; minimap = null; questTracker = null; inventory = null; hudBatcher = null; themeSelector = null;
    },
  };
}

// FtEditorV030WorkbenchKit.js — FTEditor 3.0 v0.30.0.0 旗舰工作台五大商业工具链一键挂接桥（<=260L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0 · --release 0 B）。
// 聚合：FtPlayInEditorSandbox 顶栏传输胶囊 + FtTimelineSequencerPanel (含 Clip 左右边缘修剪) + FtPrefabStageEditorPanel + FtGasAndSaveInspectorPanel + FtQuestAndLocalizationPanel。

import { injectFtUiTokens, subscribeFtUiTheme } from '../ui-core/FtUiTokens.js';
import { createFtIcon } from '../ui-core/FtIconRegistry.js';
import { createDomEl } from '../ui-core/FtSafeDom.js';
import { FT_PIE_MODES, createFtPlayInEditorSandbox } from '../FtPlayInEditorSandbox.js';
import { createFtTimelineSequencerPanel } from '../FtTimelineSequencerPanel.js';
import { createFtPrefabStageEditorPanel } from '../FtPrefabStageEditorPanel.js';
import { createFtGasAndSaveInspectorPanel } from '../FtGasAndSaveInspectorPanel.js';
import { createFtQuestAndLocalizationPanel } from '../FtQuestAndLocalizationPanel.js';
import { createFtSequencerPlayer, FT_SEQUENCER_TRACK_TYPES } from '../../world/sequencer/index.js';
import { createFtGameplayAbilityAndTagSystem } from '../../gameplay/FtGameplayAbilityAndTagSystem.js';
import { createFtQuestAndDialogueGraph } from '../../gameplay/FtQuestAndDialogueGraph.js';
import { createFtSaveGameSlotManager } from '../../world/FtSaveGameSlotManager.js';
import { createFtLocalizationTable } from '../../core/FtLocalizationTable.js';

const STYLE_ID = 'ft-v030-workbench-kit-style';

function injectWorkbenchKitStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-v030-bar{display:inline-flex;align-items:center;gap:5px;flex-shrink:0;}
.ft-v030-pie{display:inline-flex;align-items:center;gap:3px;padding:2px 4px;border-radius:6px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.16));}
.ft-v030-btn{height:24px;padding:0 7px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font:600 10.8px/1 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}
.ft-v030-btn:hover:not(:disabled){background:var(--ft-bg-3,#24282D);border-color:var(--ft-accent-hi,#72A6B9);}.ft-v030-btn:disabled{opacity:.38;cursor:not-allowed;}
.ft-v030-btn.play{background:var(--ft-play-bg,rgba(90,148,120,.22));border-color:rgba(90,148,120,.58);}.ft-v030-btn.playing{background:var(--ft-play,#5A9478);border-color:var(--ft-play-hi,#70AE90);color:#111214;}
.ft-v030-btn.paused{background:var(--ft-gold-bg,rgba(196,155,92,.24));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-v030-btn.stop{background:rgba(182,91,82,.22);border-color:var(--ft-danger,#B65B52);}
.ft-v030-btn.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-accent-hi,#72A6B9);}
.ft-v030-badge{padding:2px 6px;border-radius:4px;font:700 9.6px ui-monospace,Consolas,monospace;background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);}
.ft-v030-badge.playing{background:var(--ft-play-bg,rgba(90,148,120,.22));color:var(--ft-play-hi,#70AE90);}.ft-v030-badge.paused{background:var(--ft-gold-bg,rgba(196,155,92,.22));color:var(--ft-gold,#C49B5C);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

function buildDefaultSystems() {
  const sequencerPlayer = createFtSequencerPlayer({
    id: 'v1100_outpost_seq', name: '哨站巡逻与炮塔开场序列', durationSec: 12, frameRate: 30,
    tracks: [
      { id: 'tr_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: 'Camera', clips: [{ id: 'cam_wide', name: '哨站全景推镜', startSec: 0, endSec: 5.5 }, { id: 'cam_turret', name: '北门炮塔特写', startSec: 5.5, endSec: 12 }] },
      { id: 'tr_anim', type: FT_SEQUENCER_TRACK_TYPES.ANIMATION, name: 'Animation', clips: [{ id: 'anim_patrol', name: '哨兵巡逻循环', startSec: 0.8, endSec: 9.2 }] },
      { id: 'tr_aud', type: FT_SEQUENCER_TRACK_TYPES.AUDIO, name: 'Audio', clips: [{ id: 'aud_wind', name: '戈壁风沙与篝火', startSec: 0.4, endSec: 11.2 }] },
      { id: 'tr_prop', type: FT_SEQUENCER_TRACK_TYPES.PROPERTY, name: 'Property', clips: [{ id: 'prop_sun', name: '日光曝光过渡', startSec: 0, endSec: 12 }] },
      { id: 'tr_evt', type: FT_SEQUENCER_TRACK_TYPES.EVENT, name: 'Event', events: [{ id: 'ev_alert', kind: 'vfx', name: '信标脉冲', timeSec: 3.5 }, { id: 'ev_skip', kind: 'skip_point', name: '交互跳过点', timeSec: 8.5 }] },
    ],
  });
  const gasSystem = createFtGameplayAbilityAndTagSystem({ ownerId: 'v1100_commander' });
  gasSystem.tags.addTag('State.Combat.Ready', 1);
  gasSystem.registerAbility({ id: 'ability_overdrive', name: '炮塔超载齐射', cooldownSec: 4.0, cost: { MP: 12 }, applyEffectsOnActivate: [{ id: 'eff_overdrive', name: '超载增益', durationSec: 6.0, maxStacks: 3, grantedTags: ['State.Buff.Overdrive'], attributeModifiers: [{ attribute: 'Attack', op: 'add', value: 18 }] }] });
  gasSystem.registerAbility({ id: 'ability_dash', name: '哨兵突进', cooldownSec: 2.5, blockedByTags: ['State.Debuff.Stunned'], cost: { Stamina: 15 } });

  const saveManager = createFtSaveGameSlotManager({ namespace: 'v1100_workbench_demo', manualSlotCount: 2, latestSchemaVersion: 3, storageMode: 'memory' });
  saveManager.registerMigration(1, 2, (d) => ({ ...d, migratedV2: true, schemaVersion: 2 }));
  saveManager.registerMigration(2, 3, (d) => ({ ...d, migratedV3: true, schemaVersion: 3 }));

  const localizationTable = createFtLocalizationTable({
    defaultLocale: 'zh-CN',
    initialLocales: {
      'zh-CN': { 'q.outpost.title': '坚守北门哨站', 'q.outpost.obj1': '校准北门自动炮塔', 'dlg.cmd.brief': '沙暴将至，检查北门炮塔与篝火信标状态。', 'ui.pie.ready': '编辑器沙箱就绪' },
      'en-US': { 'q.outpost.title': 'Defend North Gate Outpost', 'q.outpost.obj1': 'Calibrate North Gate Turret', 'dlg.cmd.brief': 'Sandstorm incoming. Check the turret and bonfire beacon.', 'ui.pie.ready': 'Editor PIE Sandbox Ready' },
      'ja-JP': { 'q.outpost.title': '北門前哨基地の防衛', 'q.outpost.obj1': '北門タレットの較正', 'dlg.cmd.brief': '砂嵐が接近中。タレットと篝火ビーコンを確認せよ。' },
    },
  });
  const questGraph = createFtQuestAndDialogueGraph({ gasSystem, localization: localizationTable });
  questGraph.registerQuest({ id: 'q_outpost', titleKey: 'q.outpost.title', autoStart: true, objectives: [{ id: 'obj_cal', labelKey: 'q.outpost.obj1', target: 2 }] });
  questGraph.registerQuest({ id: 'q_beacon', title: '激活指挥信标', prerequisites: ['q_outpost'], objectives: [{ id: 'obj_bcn', label: '检查 Command_Beacon 光照', target: 1 }] });
  questGraph.registerDialogueGraph({
    id: 'dlg_outpost', entryNodeId: 'n1',
    nodes: [
      { id: 'n1', speaker: '哨站指挥官', textKey: 'dlg.cmd.brief', choices: [{ id: 'c_ok', label: '收到，立刻部署校准', nextNodeId: 'n2' }, { id: 'c_overdrive', label: '启动超载测试', conditions: { requiredTags: ['State.Buff.Overdrive'] }, nextNodeId: 'n2' }] },
      { id: 'n2', speaker: '哨站指挥官', text: '全员就位，可随时点击顶栏 Play 进入无损沙箱试玩。', choices: [] },
    ],
  });
  questGraph.startDialogue('dlg_outpost');
  return { sequencerPlayer, gasSystem, saveManager, localizationTable, questGraph };
}

function findPrefabRootForSelection(world, selectedId) {
  let cur = selectedId ? world?.findById?.(selectedId) : null;
  while (cur) {
    if (cur.prefabLink?.prefabId) return cur;
    cur = cur.transform?.parent?.gameObject || null;
  }
  return (world?.rootObjects || []).find((go) => go && !go.isDestroyed && go.prefabLink?.prefabId) || null;
}

/** 为旗舰工作台（如 v1100）一键挂接 PIE 沙箱胶囊、Timeline(含边缘修剪)、Prefab 舞台、GAS/存档与任务多语言五大面板（4 轮 +0/+0）。 */
export function mountFtEditorV030WorkbenchKit({
  doc = typeof document !== 'undefined' ? document : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  parent = doc?.body || null, topbarContainer = null, windowManager = null, playButtonId = '',
  world = null, registry = null, prefabLibrary = null, bus = null,
  sequencerPlayer = null, gasSystem = null, saveManager = null, questGraph = null, localizationTable = null,
  getSelection = null, setSelection = null, onPieTick = null, onPieModeChange = null, onRefreshHierarchy = null, onLog = null,
} = {}) {
  let disposed = false;
  const ownedDefaults = (!sequencerPlayer || !gasSystem || !saveManager || !questGraph || !localizationTable) ? buildDefaultSystems() : null;
  const seq = sequencerPlayer || ownedDefaults.sequencerPlayer;
  const gas = gasSystem || ownedDefaults.gasSystem;
  const save = saveManager || ownedDefaults.saveManager;
  const l10n = localizationTable || ownedDefaults.localizationTable;
  const quest = questGraph || ownedDefaults.questGraph;
  const owns = { seq: !sequencerPlayer, gas: !gasSystem, save: !saveManager, l10n: !localizationTable, quest: !questGraph };

  const pieSandbox = createFtPlayInEditorSandbox({
    world, registry, prefabLibrary, transactionBus: bus,
    getSelection: () => (typeof getSelection === 'function' ? getSelection() : null),
    setSelection: (ids) => { setSelection?.(ids); },
    onTick: (dt, meta) => { gas?.step?.(dt); onPieTick?.(dt, meta); },
    onModeChange: (ev) => {
      syncCapsuleUi();
      if (ev.reason === 'stop_rollback') onRefreshHierarchy?.();
      onPieModeChange?.(ev);
      onLog?.('human', ev.reason === 'stop_rollback'
        ? `PIE Stop 100% 无损回滚（移除运行期实体=${ev.rollbackReport?.removedRuntimeEntities?.length || 0} · 恢复删除=${ev.rollbackReport?.restoredDeletedEntities?.length || 0}）`
        : `PIE 状态切换: ${ev.previousMode} → ${ev.mode} (${ev.reason})`);
    },
  });

  const timelinePanel = createFtTimelineSequencerPanel({
    container: parent, doc, windowObject, windowManager, sequencerPlayer: seq, initiallyOpen: false,
    onOpenChange: () => syncDockButtons(),
    onTrimClip: (ev) => onLog?.('human', `Timeline Clip 修剪: ${ev.trackId}/${ev.clipId} -> [${ev.startSec.toFixed(2)}s, ${ev.endSec.toFixed(2)}s] (${ev.durationSec.toFixed(2)}s)`),
  });
  const prefabStagePanel = createFtPrefabStageEditorPanel({
    container: parent, doc, windowObject, windowManager, world, prefabLibrary, registry, initiallyOpen: false,
    onOpenChange: () => syncDockButtons(),
    onOverridesChanged: (ev) => { onRefreshHierarchy?.(); onLog?.('human', `Prefab 舞台覆写操作: ${ev.action} (剩余 ${ev.overrides?.length ?? 0} 项)`); },
  });
  const gasSavePanel = createFtGasAndSaveInspectorPanel({
    container: parent, doc, windowObject, windowManager, gasSystem: gas, saveManager: save, initiallyOpen: false,
    onOpenChange: () => syncDockButtons(),
  });
  const questL10nPanel = createFtQuestAndLocalizationPanel({
    container: parent, doc, windowObject, windowManager, questGraph: quest, localizationTable: l10n, initiallyOpen: false,
    onOpenChange: () => syncDockButtons(),
  });

  if (owns.save) {
    Promise.resolve()
      .then(() => save.saveSlot('autosave', { schemaVersion: 3, chapter: '北门哨站 · 主防线' }, { chapter: '北门哨站', playTimeSec: 1280, label: '自动存档' }))
      .then(() => save.saveSlot('slot_1', { schemaVersion: 2, chapter: '戈壁观测塔' }, { chapter: '戈壁观测塔', playTimeSec: 640, label: '槽位 1', schemaVersion: 2 }))
      .then(() => save.saveSlot('slot_2', { schemaVersion: 3, chapter: '沙暴裂隙' }, { chapter: '沙暴裂隙', playTimeSec: 320, label: '槽位 2 (容灾)' }))
      .then(() => save.saveSlot('slot_2', { schemaVersion: 3, chapter: '沙暴裂隙 · 影子就绪' }, { chapter: '沙暴裂隙', playTimeSec: 360, label: '槽位 2 (容灾)' }))
      .then(() => { if (!disposed) gasSavePanel.syncFromSystems(); })
      .catch((err) => onLog?.('human', `存档种子初始化跳过: ${err?.message || err}`));
  }

  let barEl = null, playBtn = null, stepBtn = null, stopBtn = null, modeBadge = null, unsubTheme = null;
  const dockButtons = {};
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function openPrefabStageForSelection() {
    const sel = typeof getSelection === 'function' ? getSelection() : null;
    const selId = Array.isArray(sel) ? sel[0] : sel;
    const target = findPrefabRootForSelection(world, selId);
    if (target) prefabStagePanel.enterPrefabStage(target);
    return prefabStagePanel.open();
  }

  const panelsByName = { timeline: timelinePanel, prefab: prefabStagePanel, gas_save: gasSavePanel, quest_l10n: questL10nPanel };
  function openPanel(name) { if (name === 'prefab') return openPrefabStageForSelection(); return panelsByName[name]?.open?.() ?? false; }
  function closePanel(name) { return panelsByName[name]?.close?.() ?? false; }
  function togglePanel(name) {
    const p = panelsByName[name];
    if (!p) return false;
    return p.isOpen() ? p.close() : openPanel(name);
  }
  function closeAllPanels() { Object.values(panelsByName).forEach((p) => p.close()); }

  function syncCapsuleUi() {
    const m = pieSandbox.getMode();
    if (playBtn) {
      playBtn.className = `ft-v030-btn ${m === FT_PIE_MODES.PLAYING ? 'playing' : (m === FT_PIE_MODES.PAUSED ? 'paused' : 'play')}`;
      playBtn.textContent = m === FT_PIE_MODES.PLAYING ? '暂停' : (m === FT_PIE_MODES.PAUSED ? '继续' : '试玩');
    }
    if (stepBtn) stepBtn.disabled = m === FT_PIE_MODES.EDITING;
    if (stopBtn) stopBtn.disabled = m === FT_PIE_MODES.EDITING;
    if (modeBadge) {
      modeBadge.className = `ft-v030-badge ${m === FT_PIE_MODES.PLAYING ? 'playing' : (m === FT_PIE_MODES.PAUSED ? 'paused' : '')}`;
      modeBadge.textContent = m.toUpperCase();
    }
  }

  function syncDockButtons() {
    for (const [k, btn] of Object.entries(dockButtons)) btn.classList?.toggle?.('active', Boolean(panelsByName[k]?.isOpen?.()));
  }

  if (doc && topbarContainer) {
    injectWorkbenchKitStyles(doc);
    playBtn = el('button', { id: playButtonId || undefined, type: 'button', className: 'ft-v030-btn play', title: '进入或暂停 PIE 无损试玩沙箱', dataset: { ftPiePlay: '1' }, onClick: () => pieSandbox.togglePlayPause() }, '试玩');
    stepBtn = el('button', { type: 'button', className: 'ft-v030-btn', title: 'PIE 单帧步进', dataset: { ftPieStep: '1' }, onClick: () => pieSandbox.stepFrame() }, createFtIcon('step', { doc, size: 12 }), '单帧');
    stopBtn = el('button', { type: 'button', className: 'ft-v030-btn stop', title: '停止试玩并 100% 原子无损回滚', dataset: { ftPieStop: '1' }, onClick: () => pieSandbox.stop() }, createFtIcon('stop', { doc, size: 12 }), '停止');
    modeBadge = el('span', { className: 'ft-v030-badge', dataset: { ftPieBadge: '1' } }, 'EDIT');
    const mkDock = (key, icon, label) => {
      const b = el('button', { type: 'button', className: 'ft-v030-btn', dataset: { ftV030Btn: key }, onClick: () => togglePanel(key) }, createFtIcon(icon, { doc, size: 12 }), label);
      dockButtons[key] = b; return b;
    };
    barEl = el('div', { className: 'ft-v030-bar', dataset: { ftV030KitBar: '1' } },
      el('div', { className: 'ft-v030-pie', dataset: { ftV030PieCapsule: '1' } }, playBtn, stepBtn, stopBtn, modeBadge),
      mkDock('timeline', 'sliders', 'Timeline'), mkDock('prefab', 'prefab', 'Prefab'),
      mkDock('gas_save', 'spark', 'GAS/存档'), mkDock('quest_l10n', 'folder', '任务/i18n'));
    topbarContainer.appendChild(barEl);
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) { syncCapsuleUi(); syncDockButtons(); } });
    syncCapsuleUi(); syncDockButtons();
  }

  return {
    pieSandbox, sequencerPlayer: seq, gasSystem: gas, saveManager: save, questGraph: quest, localizationTable: l10n,
    timelinePanel, prefabStagePanel, gasSavePanel, questL10nPanel,
    openPanel, closePanel, togglePanel, closeAllPanels, openPrefabStageForSelection,
    getCanonicalMenuHandlers: () => ({
      toggle_edit_play: { getChecked: () => pieSandbox.isInPie(), onAction: () => (pieSandbox.isInPie() ? pieSandbox.stop() : pieSandbox.play()) },
      scene_prefab_stage: { getChecked: () => prefabStagePanel.isOpen(), onAction: () => togglePanel('prefab') },
      view_timeline_sequencer: { getChecked: () => timelinePanel.isOpen(), onAction: () => togglePanel('timeline') },
      tools_gas_save_inspector: { getChecked: () => gasSavePanel.isOpen(), onAction: () => togglePanel('gas_save') },
      tools_quest_l10n_inspector: { getChecked: () => questL10nPanel.isOpen(), onAction: () => togglePanel('quest_l10n') },
    }),
    getCommandPaletteExtras: () => [
      { id: 'v030.timeline', label: '打开/收起 Timeline 多轨序列面板', category: '视图', keywords: 'timeline sequencer clip 序列', run: () => togglePanel('timeline') },
      { id: 'v030.prefab', label: '打开 Prefab 隔离舞台编辑器', category: '场景', keywords: 'prefab stage override 预制体', run: () => togglePanel('prefab') },
      { id: 'v030.gas_save', label: '打开 GAS 技能与多槽存档调试器', category: '工具', keywords: 'gas ability save 存档 技能', run: () => togglePanel('gas_save') },
      { id: 'v030.quest_l10n', label: '打开任务对话与多语言 (i18n) 调试器', category: '工具', keywords: 'quest dialogue i18n 任务 对话 多语言', run: () => togglePanel('quest_l10n') },
    ],
    getState: () => ({ pieMode: pieSandbox.getMode(), timelineOpen: timelinePanel.isOpen(), prefabOpen: prefabStagePanel.isOpen(), gasSaveOpen: gasSavePanel.isOpen(), questL10nOpen: questL10nPanel.isOpen() }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null;
      pieSandbox.dispose(); timelinePanel.dispose(); prefabStagePanel.dispose(); gasSavePanel.dispose(); questL10nPanel.dispose();
      if (owns.seq) seq.dispose?.(); if (owns.gas) gas.dispose?.(); if (owns.save) save.dispose?.(); if (owns.quest) quest.dispose?.(); if (owns.l10n) l10n.dispose?.();
      barEl?.remove?.(); barEl = null; playBtn = null; stepBtn = null; stopBtn = null; modeBadge = null;
    },
  };
}
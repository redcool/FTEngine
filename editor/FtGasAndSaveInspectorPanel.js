// FtGasAndSaveInspectorPanel.js — 统一 FtPanelFrame 风格 UE5 GAS 技能/标签与多槽存档迁移调试面板（<=310L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0）。
// 消费 ft.gameplay.gas-snapshot/v1 与 ft.world.save-slots-snapshot/v1，支持标签引用计数、属性基/终值、技能触发与清空 Buff、多槽健康度、影子恢复演练与版本迁移。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-gas-save-inspector-v1-style';
export const FT_GAS_SNAPSHOT_SCHEMA = 'ft.gameplay.gas-snapshot/v1';
export const FT_SAVE_SLOTS_SNAPSHOT_SCHEMA = 'ft.world.save-slots-snapshot/v1';

const DEFAULT_GAS_SNAPSHOT = Object.freeze({
  schemaVersion: FT_GAS_SNAPSHOT_SCHEMA,
  tags: [{ tag: 'State.Combat.Ready', count: 1 }, { tag: 'State.Buff.Haste', count: 2 }],
  attributes: [
    { name: 'HP', base: 100, final: 100, max: 100 }, { name: 'MP', base: 80, final: 64, max: 80 },
    { name: 'Stamina', base: 100, final: 92, max: 100 }, { name: 'Attack', base: 42, final: 54, max: 120 },
    { name: 'MoveSpeed', base: 4.5, final: 5.4, max: 10 },
  ],
  abilities: [
    { id: 'ability_whirlwind', name: '敦煌剑舞 · 旋风斩', cooldownRemaining: 0, cooldownSec: 4.0, ready: true, blockedBy: [] },
    { id: 'ability_dash', name: '踏雪疾行', cooldownRemaining: 1.4, cooldownSec: 3.0, ready: false, blockedBy: ['State.Debuff.Stunned'] },
  ],
  effects: [{ id: 'eff_haste', name: '疾风庇佑 (Buff)', kind: 'buff', stacks: 2, maxStacks: 3, remainingSec: 6.5, durationSec: 10 }],
});

const DEFAULT_SAVE_SNAPSHOT = Object.freeze({
  schemaVersion: FT_SAVE_SLOTS_SNAPSHOT_SCHEMA,
  currentSchemaVersion: 3,
  slots: [
    { slotId: 'autosave', label: '自动存档', chapter: '第三窟 · 藏经秘殿', schemaVersion: 3, playTimeSec: 1420, status: 'healthy', hasShadowBackup: true },
    { slotId: 'slot_1', label: '槽位 1', chapter: '第二窟 · 断崖栈道', schemaVersion: 2, playTimeSec: 890, status: 'healthy', hasShadowBackup: true, needsMigration: true },
    { slotId: 'slot_2', label: '槽位 2 (演练损坏)', chapter: '第一窟 · 戈壁营地', schemaVersion: 1, playTimeSec: 310, status: 'corrupted', hasShadowBackup: true, needsMigration: true },
  ],
});

function normalizeGasSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : DEFAULT_GAS_SNAPSHOT;
  const rawTags = src.activeTags ?? src.tags ?? [];
  const tags = Array.isArray(rawTags)
    ? rawTags.map((t) => (typeof t === 'string' ? { tag: t, count: 1 } : { tag: String(t?.tag || t?.id || ''), count: Math.max(1, Math.trunc(Number(t?.count ?? t?.refCount ?? 1) || 1)) })).filter((t) => t.tag)
    : Object.entries(rawTags).map(([tag, count]) => ({ tag, count: Math.max(1, Math.trunc(Number(count) || 1)) }));

  const rawAttrs = src.attributes ?? [];
  const attributes = Array.isArray(rawAttrs)
    ? rawAttrs.map((a) => ({ name: String(a?.name || a?.id || 'Attr'), base: Number(a?.base ?? a?.baseValue ?? 0) || 0, final: Number(a?.final ?? a?.current ?? a?.value ?? a?.base ?? 0) || 0, max: Number(a?.max ?? a?.maxValue ?? Math.max(100, Number(a?.final || 100))) || 100 }))
    : Object.entries(rawAttrs).map(([name, v]) => ({ name, base: Number(v?.base ?? v?.baseValue ?? v ?? 0) || 0, final: Number(v?.final ?? v?.current ?? v?.value ?? v ?? 0) || 0, max: Number(v?.max ?? v?.maxValue ?? 100) || 100 }));

  const rawAbilities = Array.isArray(src.abilities) ? src.abilities : [];
  const abilities = rawAbilities.map((ab) => {
    const cdRem = Math.max(0, Number(ab?.cooldownRemaining ?? ab?.remainingCooldownSec ?? 0) || 0);
    const cdTot = Math.max(0.1, Number(ab?.cooldownSec ?? ab?.cooldownDurationSec ?? ab?.cooldownTotal ?? 1) || 1);
    const blockedBy = Array.isArray(ab?.blockedBy) ? ab.blockedBy : (Array.isArray(ab?.blockedByTags) ? ab.blockedByTags : []);
    return { id: String(ab?.id || ab?.abilityId || 'ability'), name: String(ab?.name || ab?.label || ab?.id || 'Ability'), cooldownRemaining: cdRem, cooldownSec: cdTot, ready: ab?.ready !== undefined ? Boolean(ab.ready) : (cdRem <= 0 && !ab?.isBlocked), blockedBy };
  });

  const rawEffects = Array.isArray(src.activeEffects) ? src.activeEffects : (Array.isArray(src.effects) ? src.effects : (Array.isArray(src.buffs) ? src.buffs : []));
  const effects = rawEffects.map((e, i) => ({
    id: String(e?.id || `eff_${i}`), name: String(e?.name || e?.id || 'Effect'), kind: String(e?.kind || 'buff'),
    stacks: Math.max(1, Math.trunc(Number(e?.stacks ?? 1) || 1)), maxStacks: Math.max(1, Math.trunc(Number(e?.maxStacks ?? 1) || 1)),
    remainingSec: Math.max(0, Number(e?.remainingSec ?? e?.timeLeftSec ?? 0) || 0), durationSec: Math.max(0.1, Number(e?.durationSec ?? 1) || 1),
  }));
  return { schemaVersion: String(src.schemaVersion || FT_GAS_SNAPSHOT_SCHEMA), tags, attributes, abilities, effects };
}

function normalizeSaveSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : DEFAULT_SAVE_SNAPSHOT;
  const targetVer = Math.max(1, Math.trunc(Number(src.currentSchemaVersion ?? src.latestSchemaVersion ?? 3) || 3));
  const rawSlots = Array.isArray(src.slots) ? src.slots : [];
  const slots = rawSlots.map((sl, idx) => {
    const rawVer = Math.trunc(Number(sl?.schemaVersion ?? sl?.version ?? 0) || 0);
    const status = sl?.status ? String(sl.status).toLowerCase() : (sl?.corrupted ? 'corrupted' : (sl?.recoveredFromBackup ? 'recovered' : (sl?.empty || sl?.occupied === false ? 'empty' : 'healthy')));
    const ver = status === 'empty' ? 0 : Math.max(1, rawVer || targetVer);
    return {
      slotId: String(sl?.slotId || sl?.id || `slot_${idx}`), label: String(sl?.label || sl?.slotId || `槽位 ${idx}`),
      chapter: String(sl?.chapter || sl?.sceneName || (status === 'empty' ? '空闲槽位' : '未命名章节')), schemaVersion: ver,
      playTimeSec: Math.max(0, Number(sl?.playTimeSec ?? 0) || 0), status,
      hasShadowBackup: sl?.hasShadowBackup !== undefined ? Boolean(sl.hasShadowBackup) : Boolean(sl?.backupAvailable || sl?.hasBackup),
      migratedFrom: sl?.migratedFrom ? Number(sl.migratedFrom) : null, needsMigration: status !== 'empty' && ver > 0 && ver < targetVer,
    };
  });
  return { schemaVersion: String(src.schemaVersion || FT_SAVE_SLOTS_SNAPSHOT_SCHEMA), currentSchemaVersion: targetVer, slots };
}

function injectGasSaveStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-gs-win{right:14px;top:52px;width:404px;height:520px;z-index:var(--z-dock-panel,400);display:none;user-select:none;}.ft-pframe.ft-gs-win.open{display:flex;}
.ft-gs-wrap{display:flex;flex-direction:column;flex:1;min-height:0;background:var(--ft-bg-0,#111214);}
.ft-gs-tabs{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 9px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));flex-shrink:0;}
.ft-gs-tgrp{display:inline-flex;gap:4px;}
.ft-gs-tab{height:24px;padding:0 9px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.15));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font:600 11px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-gs-tab.active{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}
.ft-gs-body{flex:1;overflow-y:auto;padding:8px 9px;display:flex;flex-direction:column;gap:8px;min-height:0;}
.ft-gs-sec{padding:7px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:6px;}
.ft-gs-sh{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.8px;font-weight:700;color:var(--ft-gold,#C49B5C);}
.ft-gs-tags{display:flex;flex-wrap:wrap;gap:4px;}
.ft-gs-tag{padding:2px 6px;border-radius:4px;font:600 10.2px ui-monospace,Consolas,monospace;background:var(--ft-accent-bg,rgba(90,143,163,.2));border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));color:var(--ft-text-1,#DED9CE);}
.ft-gs-tag.buff{background:var(--ft-play-bg,rgba(90,148,120,.2));border-color:var(--ft-play,#5A9478);color:var(--ft-play-hi,#70AE90);}
.ft-gs-tag.debuff{background:rgba(182,91,82,.22);border-color:var(--ft-danger,#B65B52);color:var(--ft-text-1,#DED9CE);}
.ft-gs-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:4px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));font-size:11px;}
.ft-gs-mono{font:600 10.4px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;}
.ft-gs-bar{height:4px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;margin-top:3px;}.ft-gs-fill{height:100%;background:var(--ft-accent,#5A8FA3);}.ft-gs-fill.ok{background:var(--ft-play,#5A9478);}.ft-gs-fill.warn{background:var(--ft-gold,#C49B5C);}.ft-gs-fill.bad{background:var(--ft-danger,#B65B52);}
.ft-gs-btn{height:22px;padding:0 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font:600 10.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-gs-btn:hover{border-color:var(--ft-accent-hi,#72A6B9);}.ft-gs-btn.gold{border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.16));}.ft-gs-btn.danger{border-color:rgba(182,91,82,.55);}
.ft-gs-slot{padding:7px 8px;border-radius:5px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:5px;}
.ft-gs-slot.corrupted{border-left:2px solid var(--ft-danger,#B65B52);}.ft-gs-slot.healthy{border-left:2px solid var(--ft-play,#5A9478);}.ft-gs-slot.recovered{border-left:2px solid var(--ft-gold,#C49B5C);}
.ft-gs-sact{display:flex;gap:5px;flex-wrap:wrap;}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 宋韵 GAS 技能/标签与多槽存档迁移调试面板（4 轮 +0/+0）。 */
export function createFtGasAndSaveInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, panelId = 'ft_gas_save_inspector', title = 'GAS 技能与多槽存档调试器',
  initiallyOpen = false, initialTab = 'gas', gasSnapshot = null, saveSnapshot = null,
  gasSystem = null, saveManager = null,
  onOpenChange = null, onTriggerAbility = null, onClearBuffs = null,
  onRecoverShadowBackup = null, onMigrateSlot = null, onSimulateCorruption = null,
} = {}) {
  let openState = Boolean(initiallyOpen), activeTab = initialTab === 'save' ? 'save' : 'gas', disposed = false;
  const initGasRaw = gasSnapshot || gasSystem?.getGasDebugSnapshot?.() || gasSystem?.getDebugSnapshot?.();
  const initSaveRaw = saveSnapshot || saveManager?.getSaveSlotsDebugSnapshot?.() || saveManager?.getDebugSnapshot?.();
  let gasData = normalizeGasSnapshot(initGasRaw && typeof initGasRaw.then !== 'function' ? initGasRaw : null);
  let saveData = normalizeSaveSnapshot(initSaveRaw && typeof initSaveRaw.then !== 'function' ? initSaveRaw : null);
  if (initSaveRaw && typeof initSaveRaw.then === 'function') initSaveRaw.then((res) => { if (!disposed && res) { saveData = normalizeSaveSnapshot(res); renderAll(); } });
  let frame = null, tabBar = null, bodyHost = null, unsubTheme = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function syncFromSystems() {
    const nextGas = gasSystem?.getGasDebugSnapshot?.() || gasSystem?.getDebugSnapshot?.();
    const nextSave = saveManager?.getSaveSlotsDebugSnapshot?.() || saveManager?.getDebugSnapshot?.();
    if (nextGas && typeof nextGas.then !== 'function') gasData = normalizeGasSnapshot(nextGas);
    if (nextSave) {
      if (typeof nextSave.then === 'function') nextSave.then((res) => { if (!disposed && res) { saveData = normalizeSaveSnapshot(res); renderAll(); } });
      else saveData = normalizeSaveSnapshot(nextSave);
    }
    renderAll();
  }

  function renderGasTab() {
    const tagsSec = el('section', { className: 'ft-gs-sec', dataset: { ftGasTagsSec: '1' } },
      el('div', { className: 'ft-gs-sh' }, el('span', {}, `活跃 GameplayTags (${gasData.tags.length})`),
        el('button', { type: 'button', className: 'ft-gs-btn danger', dataset: { ftGasClearBuffs: '1' }, onClick: () => { gasSystem?.clearAllEffects?.(); gasSystem?.clearActiveEffects?.(); onClearBuffs?.(); syncFromSystems(); } }, '清空 Buff')),
      el('div', { className: 'ft-gs-tags' }, ...(gasData.tags.length ? gasData.tags.map((t) => {
        const cls = /debuff|stun/i.test(t.tag) ? 'ft-gs-tag debuff' : (/buff|haste|heal/i.test(t.tag) ? 'ft-gs-tag buff' : 'ft-gs-tag');
        return el('span', { className: cls, dataset: { ftGasTag: t.tag } }, `${t.tag} ×${t.count}`);
      }) : [el('span', { className: 'ft-gs-mono' }, '无活跃标签')])));

    const attrSec = el('section', { className: 'ft-gs-sec', dataset: { ftGasAttrsSec: '1' } },
      el('div', { className: 'ft-gs-sh' }, el('span', {}, '属性集 (Base → Final)'), el('span', { className: 'ft-gs-mono' }, `${gasData.attributes.length} 项`)),
      ...gasData.attributes.map((a) => {
        const pct = Math.max(0, Math.min(100, Math.round((a.final / Math.max(0.01, a.max)) * 100)));
        const delta = Number((a.final - a.base).toFixed(2));
        const dStr = delta === 0 ? '' : (delta > 0 ? ` (+${delta})` : ` (${delta})`);
        return el('div', { className: 'ft-gs-row', style: { flexDirection: 'column', alignItems: 'stretch' }, dataset: { ftGasAttr: a.name } },
          el('div', { style: { display: 'flex', justifyContent: 'space-between' } }, el('span', {}, a.name), el('span', { className: 'ft-gs-mono' }, `${a.base} → ${a.final}${dStr}`)),
          el('div', { className: 'ft-gs-bar' }, el('div', { className: delta < 0 ? 'ft-gs-fill bad' : (delta > 0 ? 'ft-gs-fill ok' : 'ft-gs-fill'), style: { width: `${pct}%` } })));
      }));

    const abSec = el('section', { className: 'ft-gs-sec', dataset: { ftGasAbilitiesSec: '1' } },
      el('div', { className: 'ft-gs-sh' }, el('span', {}, '技能与冷却状态'), el('span', { className: 'ft-gs-mono' }, `${gasData.effects.length} 持续效果`)),
      ...gasData.abilities.map((ab) => {
        const cdPct = Math.max(0, Math.min(100, Math.round((ab.cooldownRemaining / ab.cooldownSec) * 100)));
        return el('div', { className: 'ft-gs-row', style: { flexDirection: 'column', alignItems: 'stretch' }, dataset: { ftGasAbility: ab.id } },
          el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            el('span', {}, ab.name),
            el('div', { style: { display: 'inline-flex', gap: '5px', alignItems: 'center' } },
              el('span', { className: 'ft-gs-mono' }, ab.cooldownRemaining > 0 ? `CD ${ab.cooldownRemaining.toFixed(1)}s` : (ab.ready ? 'READY' : `BLOCKED${ab.blockedBy.length ? ` (${ab.blockedBy[0]})` : ''}`)),
              el('button', { type: 'button', className: 'ft-gs-btn gold', dataset: { ftGasTrigger: ab.id }, onClick: () => { gasSystem?.tryActivateAbility?.(ab.id); onTriggerAbility?.(ab.id); syncFromSystems(); } }, '触发'))),
          el('div', { className: 'ft-gs-bar' }, el('div', { className: ab.ready ? 'ft-gs-fill ok' : 'ft-gs-fill warn', style: { width: `${ab.ready ? 100 : 100 - cdPct}%` } })));
      }),
      ...gasData.effects.map((ef) => el('div', { className: 'ft-gs-row', dataset: { ftGasEffect: ef.id } },
        el('span', {}, `${ef.name} · ×${ef.stacks}/${ef.maxStacks}`),
        el('span', { className: 'ft-gs-mono' }, `${ef.remainingSec.toFixed(1)}s / ${ef.durationSec.toFixed(1)}s`))));
    bodyHost.append(tagsSec, attrSec, abSec);
  }

  function renderSaveTab() {
    const corruptedCount = saveData.slots.filter((s) => s.status === 'corrupted').length;
    const summarySec = el('section', { className: 'ft-gs-sec', dataset: { ftSaveSummary: '1' } },
      el('div', { className: 'ft-gs-sh' }, el('span', {}, `多槽存档健康总览 (Schema v${saveData.currentSchemaVersion})`), el('span', { className: 'ft-gs-mono' }, `总计 ${saveData.slots.length} · 损坏 ${corruptedCount}`)));
    bodyHost.appendChild(summarySec);
    for (const sl of saveData.slots) {
      const mins = Math.floor(sl.playTimeSec / 60);
      const verText = sl.migratedFrom ? `v${sl.migratedFrom}→v${sl.schemaVersion}` : `v${sl.schemaVersion}${sl.needsMigration ? ` (待迁 v${saveData.currentSchemaVersion})` : ''}`;
      const badgeCls = sl.status === 'corrupted' ? 'ft-gs-tag debuff' : (sl.status === 'healthy' ? 'ft-gs-tag buff' : 'ft-gs-tag');
      bodyHost.appendChild(el('div', { className: `ft-gs-slot ${sl.status}`, dataset: { ftSaveSlot: sl.slotId, ftSaveStatus: sl.status } },
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          el('span', { style: { fontWeight: '700' } }, `${sl.label} · ${sl.chapter}`),
          el('span', { className: badgeCls }, sl.status.toUpperCase())),
        el('div', { className: 'ft-gs-mono', style: { color: 'var(--ft-text-2,#9A968D)' } }, `${verText} · 时长 ${mins}m · 影子备份 ${sl.hasShadowBackup ? '可用' : '无'}`),
        el('div', { className: 'ft-gs-sact' },
          el('button', { type: 'button', className: 'ft-gs-btn gold', dataset: { ftSaveRecover: sl.slotId }, onClick: () => { Promise.resolve(saveManager?.loadSlot?.(sl.slotId)).then(() => syncFromSystems()); onRecoverShadowBackup?.(sl.slotId); } }, '影子恢复演练'),
          el('button', { type: 'button', className: 'ft-gs-btn', dataset: { ftSaveMigrate: sl.slotId }, onClick: () => { Promise.resolve((saveManager?.migrateSlot || saveManager?.loadSlot)?.(sl.slotId)).then(() => syncFromSystems()); onMigrateSlot?.(sl.slotId); } }, '迁移至最新'),
          el('button', { type: 'button', className: 'ft-gs-btn danger', dataset: { ftSaveCorrupt: sl.slotId }, onClick: () => { Promise.resolve(saveManager?.corruptSlotForDrill?.(sl.slotId)).then(() => syncFromSystems()); onSimulateCorruption?.(sl.slotId); } }, '模拟损坏'))));
    }
  }

  function renderAll() {
    if (disposed || !doc || !tabBar || !bodyHost) return;
    frame?.setBadge?.(`${gasData.tags.length} Tags · ${saveData.slots.length} Slots`);
    clearDomChildren(tabBar);
    tabBar.append(
      el('div', { className: 'ft-gs-tgrp' },
        el('button', { type: 'button', className: activeTab === 'gas' ? 'ft-gs-tab active' : 'ft-gs-tab', dataset: { ftGasTab: 'gas' }, onClick: () => { activeTab = 'gas'; renderAll(); } }, createFtIcon('spark', { doc, size: 12 }), 'GAS 技能与标签'),
        el('button', { type: 'button', className: activeTab === 'save' ? 'ft-gs-tab active' : 'ft-gs-tab', dataset: { ftGasTab: 'save' }, onClick: () => { activeTab = 'save'; renderAll(); } }, createFtIcon('save', { doc, size: 12 }), '多槽存档与迁移')),
      el('button', { type: 'button', className: 'ft-gs-btn', dataset: { ftGasRefresh: '1' }, onClick: () => syncFromSystems() }, createFtIcon('refresh', { doc, size: 11 }), '刷新'));
    clearDomChildren(bodyHost);
    if (activeTab === 'gas') renderGasTab(); else renderSaveTab();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectGasSaveStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'spark', badge: 'GAS · SAVE',
      className: 'ft-gs-win', minWidth: 340, minHeight: 320,
      onReset: () => { activeTab = 'gas'; syncFromSystems(); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftGasSaveInspector = '1';
    tabBar = el('div', { className: 'ft-gs-tabs' }); bodyHost = el('div', { className: 'ft-gs-body' });
    frame.body.appendChild(el('div', { className: 'ft-gs-wrap' }, tabBar, bodyHost));
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) renderAll(); });
    syncOpenClass(); renderAll();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderAll(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    setActiveTab(tab) { activeTab = tab === 'save' ? 'save' : 'gas'; renderAll(); return activeTab; },
    updateGasSnapshot(snap) { gasData = normalizeGasSnapshot(snap); renderAll(); },
    updateSaveSnapshot(snap) { saveData = normalizeSaveSnapshot(snap); renderAll(); },
    syncFromSystems,
    getState: () => ({ open: openState, activeTab, tagCount: gasData.tags.length, attributeCount: gasData.attributes.length, abilityCount: gasData.abilities.length, slotCount: saveData.slots.length, corruptedSlotCount: saveData.slots.filter((s) => s.status === 'corrupted').length }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null;
      frame?.dispose?.(); frame = null; tabBar = null; bodyHost = null;
    },
  };
}

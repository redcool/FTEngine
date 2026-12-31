// FtQuestAndLocalizationPanel.js — 统一 FtPanelFrame 风格 DAG 任务对话流与多语言本地化(i18n)实时调试面板（<=310L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0）。
// 消费 ft.gameplay.quest-dialogue-snapshot/v1 与 ft.core.localization-snapshot/v1：支持 DAG 任务状态/子目标进度/对话分支演练、zh-CN/en-US/ja-JP 热切预览、缺失键高亮与关键字筛选。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-quest-l10n-panel-v1-style';
export const FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA = 'ft.gameplay.quest-dialogue-snapshot/v1';
export const FT_LOCALIZATION_SNAPSHOT_SCHEMA = 'ft.core.localization-snapshot/v1';
export const FT_SUPPORTED_PREVIEW_LOCALES = Object.freeze(['zh-CN', 'en-US', 'ja-JP']);

const DEFAULT_QUEST_SNAPSHOT = Object.freeze({
  schemaVersion: FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA,
  quests: [
    { id: 'q_intro', title: '敦煌初探 · 寻访守窟长老', status: 'completed', prerequisites: [], objectives: [{ id: 'o1', label: '抵达藏经窟门前', current: 1, target: 1 }] },
    { id: 'q_relic', title: '寻回飞天壁画残卷', status: 'active', prerequisites: ['q_intro'], objectives: [{ id: 'o1', label: '收集石窟拓片', current: 2, target: 3 }, { id: 'o2', label: '击退戈壁流寇', current: 1, target: 2 }] },
    { id: 'q_boss', title: '镇压沙暴古兽', status: 'locked', prerequisites: ['q_relic'], objectives: [{ id: 'o1', label: '击败沙暴古兽', current: 0, target: 1 }] },
  ],
  dialogue: {
    nodeId: 'dlg_elder_02', speaker: '守窟长老', textKey: 'dlg.elder.relic_hint',
    text: '残卷藏于东侧雅丹风蚀谷深处，切记顺风潜行。',
    choices: [
      { id: 'ch_accept', label: '立即动身寻回残卷', available: true, nextNodeId: 'dlg_elder_03', condition: '' },
      { id: 'ch_lore', label: '询问壁画背后的典故', available: true, nextNodeId: 'dlg_elder_lore', condition: '' },
      { id: 'ch_secret', label: '[需要标签 State.Relic.Decoded] 展示密印', available: false, nextNodeId: 'dlg_secret', condition: 'State.Relic.Decoded' },
    ],
  },
});

const DEFAULT_L10N_SNAPSHOT = Object.freeze({
  schemaVersion: FT_LOCALIZATION_SNAPSHOT_SCHEMA,
  locale: 'zh-CN',
  locales: ['zh-CN', 'en-US', 'ja-JP'],
  tables: {
    'zh-CN': { 'ui.quest.title': '主线任务', 'dlg.elder.relic_hint': '残卷藏于东侧雅丹风蚀谷深处，切记顺风潜行。', 'ui.btn.accept': '接受委托', 'ui.hud.gold': '拥有 {count} 枚古钱' },
    'en-US': { 'ui.quest.title': 'Main Quest', 'dlg.elder.relic_hint': 'The scroll lies deep in the eastern Yardang valley.', 'ui.btn.accept': 'Accept Quest', 'ui.hud.gold': '{count} Ancient Coins' },
    'ja-JP': { 'ui.quest.title': 'メインクエスト', 'dlg.elder.relic_hint': '古文書は東のヤルダン渓谷の奥に隠されている。', 'ui.btn.accept': '依頼を受ける' },
  },
  missingKeys: [{ key: 'ui.hud.gold', locale: 'ja-JP', fallbackLocale: 'en-US', fallbackValue: '{count} Ancient Coins' }],
});

function normalizeQuestSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : DEFAULT_QUEST_SNAPSHOT;
  const rawQuests = Array.isArray(src.quests) ? src.quests : [];
  const quests = rawQuests.map((q, idx) => ({
    id: String(q?.id || q?.questId || `quest_${idx}`),
    title: String(q?.title || q?.name || q?.id || `任务 ${idx + 1}`),
    status: String(q?.status || q?.state || 'locked').toLowerCase(),
    prerequisites: Array.isArray(q?.prerequisites) ? q.prerequisites.map(String) : (Array.isArray(q?.requires) ? q.requires.map(String) : []),
    objectives: (Array.isArray(q?.objectives) ? q.objectives : []).map((o, oi) => ({
      id: String(o?.id || `obj_${oi}`), label: String(o?.label || o?.description || o?.id || `目标 ${oi + 1}`),
      current: Math.max(0, Math.trunc(Number(o?.current ?? o?.progress ?? 0) || 0)),
      target: Math.max(1, Math.trunc(Number(o?.target ?? o?.required ?? 1) || 1)),
    })),
  }));
  const dlgRaw = src.dialogue || src.activeDialogue || null;
  const dialogue = dlgRaw ? {
    nodeId: String(dlgRaw.nodeId || dlgRaw.id || 'dlg_root'),
    speaker: String(dlgRaw.speaker || dlgRaw.speakerName || 'NPC'),
    textKey: String(dlgRaw.textKey || ''),
    text: String(dlgRaw.text || dlgRaw.body || dlgRaw.textKey || ''),
    choices: (Array.isArray(dlgRaw.choices) ? dlgRaw.choices : (Array.isArray(dlgRaw.options) ? dlgRaw.options : [])).map((c, ci) => ({
      id: String(c?.id || c?.choiceId || `ch_${ci}`), label: String(c?.label || c?.text || c?.textKey || `选项 ${ci + 1}`),
      available: c?.available !== undefined ? Boolean(c.available) : (c?.enabled !== undefined ? Boolean(c.enabled) : true),
      nextNodeId: String(c?.nextNodeId || c?.targetNodeId || ''),
      condition: String(c?.condition || c?.blockedReason || ''),
    })),
  } : null;
  return { schemaVersion: String(src.schemaVersion || FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA), quests, dialogue };
}

function normalizeL10nSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : DEFAULT_L10N_SNAPSHOT;
  const locales = Array.isArray(src.locales) && src.locales.length ? src.locales.map(String) : [...FT_SUPPORTED_PREVIEW_LOCALES];
  const locale = String(src.locale || src.activeLocale || locales[0] || 'zh-CN');
  const tables = src.tables && typeof src.tables === 'object' ? src.tables : {};
  const allKeys = new Set();
  for (const dict of Object.values(tables)) {
    if (dict && typeof dict === 'object') for (const k of Object.keys(dict)) allKeys.add(k);
  }
  const activeDict = tables[locale] || {};
  const enDict = tables['en-US'] || tables[locales[0]] || {};
  const entries = Array.isArray(src.entries)
    ? src.entries.map((e) => ({ key: String(e?.key || ''), value: String(e?.value ?? ''), missing: Boolean(e?.missing) }))
    : [...allKeys].sort().map((key) => {
        const missing = !Object.prototype.hasOwnProperty.call(activeDict, key);
        return { key, value: missing ? String(enDict[key] ?? `[MISSING:${key}]`) : String(activeDict[key]), missing };
      });
  const missingByKey = new Map();
  for (const e of entries) if (e.missing) missingByKey.set(e.key, { key: e.key, locale, fallbackLocale: 'en-US', fallbackValue: e.value });
  if (Array.isArray(src.missingKeys)) {
    for (const m of src.missingKeys) {
      const k = typeof m === 'string' ? m : String(m?.key || '');
      if (k && (!m?.locale || m.locale === locale)) missingByKey.set(k, typeof m === 'string' ? { key: k, locale, fallbackLocale: 'en-US', fallbackValue: '' } : { key: k, locale: String(m.locale || locale), fallbackLocale: String(m.fallbackLocale || 'en-US'), fallbackValue: String(m.fallbackValue || '') });
    }
  }
  const missingKeys = [...missingByKey.values()];
  return { schemaVersion: String(src.schemaVersion || FT_LOCALIZATION_SNAPSHOT_SCHEMA), locale, locales, tables, entries, missingKeys };
}

function injectQuestL10nStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-ql-win{right:14px;top:52px;width:436px;height:540px;z-index:var(--z-dock-panel,400);display:none;user-select:none;}.ft-pframe.ft-ql-win.open{display:flex;}
.ft-ql-wrap{display:flex;flex-direction:column;flex:1;min-height:0;background:var(--ft-bg-0,#111214);}
.ft-ql-tabs{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 9px;background:var(--ft-bg-1,#17191C);border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));flex-shrink:0;}
.ft-ql-tgrp{display:inline-flex;gap:4px;}
.ft-ql-tab,.ft-ql-loc{height:24px;padding:0 9px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.15));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font:600 11px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-ql-tab.active,.ft-ql-loc.active{background:var(--ft-accent-bg,rgba(90,143,163,.22));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}
.ft-ql-body{flex:1;overflow-y:auto;padding:8px 9px;display:flex;flex-direction:column;gap:8px;min-height:0;}
.ft-ql-sec{padding:7px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:6px;}
.ft-ql-sh{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.8px;font-weight:700;color:var(--ft-gold,#C49B5C);}
.ft-ql-node{padding:6px 8px;border-radius:5px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));border-left:2px solid var(--ft-text-3,#6D6A63);display:flex;flex-direction:column;gap:4px;}
.ft-ql-node.active{border-left-color:var(--ft-accent-hi,#72A6B9);}.ft-ql-node.completed{border-left-color:var(--ft-play,#5A9478);}.ft-ql-node.failed{border-left-color:var(--ft-danger,#B65B52);}.ft-ql-node.available{border-left-color:var(--ft-gold,#C49B5C);}
.ft-ql-pill{padding:1px 6px;border-radius:4px;font:600 9.8px ui-monospace,Consolas,monospace;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));color:var(--ft-text-2,#9A968D);}
.ft-ql-pill.active{color:var(--ft-accent-hi,#72A6B9);border-color:var(--ft-border-focus,rgba(90,143,163,.6));}.ft-ql-pill.completed{color:var(--ft-play-hi,#70AE90);border-color:var(--ft-play,#5A9478);}.ft-ql-pill.missing{color:var(--ft-text-1,#DED9CE);background:rgba(182,91,82,.22);border-color:var(--ft-danger,#B65B52);}
.ft-ql-bar{height:4px;border-radius:99px;background:var(--ft-bg-0,#111214);overflow:hidden;}.ft-ql-fill{height:100%;background:var(--ft-accent,#5A8FA3);}.ft-ql-fill.done{background:var(--ft-play,#5A9478);}
.ft-ql-btn{height:22px;padding:0 7px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font:600 10.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-ql-btn:hover{border-color:var(--ft-accent-hi,#72A6B9);}.ft-ql-btn:disabled{opacity:.42;cursor:not-allowed;}.ft-ql-btn.gold{border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.16));}
.ft-ql-choice{width:100%;text-align:left;padding:5px 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.15));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font-size:11px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:6px;}
.ft-ql-choice:hover:not(:disabled){border-color:var(--ft-accent-hi,#72A6B9);background:var(--ft-bg-3,#24282D);}.ft-ql-choice:disabled{opacity:.45;cursor:not-allowed;}
.ft-ql-search{flex:1;height:24px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);font-size:11px;outline:none;}
.ft-ql-kv{padding:5px 7px;border-radius:4px;background:var(--ft-bg-2,#1D2024);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.08));display:flex;flex-direction:column;gap:2px;}.ft-ql-kv.missing{border-left:2px solid var(--ft-danger,#B65B52);}
.ft-ql-mono{font:600 10.2px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--ft-text-2,#9A968D);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 宋韵 DAG 任务对话流与多语言本地化(i18n)实时调试面板（4 轮 +0/+0）。 */
export function createFtQuestAndLocalizationPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, panelId = 'ft_quest_l10n_inspector', title = '任务对话流与多语言 (i18n) 调试器',
  initiallyOpen = false, initialTab = 'quest', questSnapshot = null, localizationSnapshot = null,
  questGraph = null, localizationTable = null,
  onOpenChange = null, onSelectDialogueChoice = null, onAdvanceObjective = null, onLocaleChange = null,
} = {}) {
  let openState = Boolean(initiallyOpen), activeTab = initialTab === 'l10n' ? 'l10n' : 'quest', disposed = false;
  let searchFilter = '', missingOnly = false;
  let questData = normalizeQuestSnapshot(questSnapshot || questGraph?.getDebugSnapshot?.() || questGraph?.getQuestDialogueDebugSnapshot?.());
  let l10nData = normalizeL10nSnapshot(localizationSnapshot || localizationTable?.getDebugSnapshot?.() || localizationTable?.getLocalizationDebugSnapshot?.());
  let frame = null, tabBar = null, bodyHost = null, unsubTheme = null, unsubL10n = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function syncFromSystems() {
    const nextQ = questGraph?.getDebugSnapshot?.() || questGraph?.getQuestDialogueDebugSnapshot?.();
    const nextL = localizationTable?.getDebugSnapshot?.() || localizationTable?.getLocalizationDebugSnapshot?.();
    if (nextQ) questData = normalizeQuestSnapshot(nextQ);
    if (nextL) l10nData = normalizeL10nSnapshot(nextL);
    renderAll();
  }

  function setLocale(nextLocale) {
    if (disposed) return l10nData.locale;
    const loc = String(nextLocale || 'zh-CN');
    localizationTable?.setLocale?.(loc);
    const liveSnap = localizationTable?.getDebugSnapshot?.() || localizationTable?.getLocalizationDebugSnapshot?.();
    l10nData = normalizeL10nSnapshot(liveSnap || { ...l10nData, locale: loc, entries: undefined, missingKeys: undefined });
    onLocaleChange?.(loc, l10nData);
    renderAll();
    return l10nData.locale;
  }

  function renderQuestTab() {
    const dagSec = el('section', { className: 'ft-ql-sec', dataset: { ftQuestDagSec: '1' } },
      el('div', { className: 'ft-ql-sh' }, el('span', {}, `DAG 任务流 (${questData.quests.length})`), el('span', { className: 'ft-ql-mono' }, `活跃 ${questData.quests.filter((q) => q.status === 'active').length}`)),
      ...questData.quests.map((q) => el('div', { className: `ft-ql-node ${q.status}`, dataset: { ftQuestNode: q.id, ftQuestStatus: q.status } },
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
          el('span', { style: { fontWeight: '700', fontSize: '11.4px' } }, q.title),
          el('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
            q.status === 'available' ? el('button', { type: 'button', className: 'ft-ql-btn gold', dataset: { ftQuestStart: q.id }, onClick: () => { questGraph?.startQuest?.(q.id); syncFromSystems(); } }, '接取') : null,
            el('span', { className: `ft-ql-pill ${q.status}` }, q.status.toUpperCase()))),
        q.prerequisites.length ? el('div', { className: 'ft-ql-mono' }, `前置 DAG: ${q.prerequisites.join(' → ')}`) : null,
        ...q.objectives.map((o) => {
          const pct = Math.min(100, Math.round((o.current / o.target) * 100));
          const done = o.current >= o.target;
          return el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
            el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', fontSize: '10.6px' } },
              el('span', {}, `${o.label} (${o.current}/${o.target})`),
              q.status === 'active' && !done ? el('button', { type: 'button', className: 'ft-ql-btn', dataset: { ftQuestAdvance: `${q.id}:${o.id}` }, onClick: () => { questGraph?.advanceObjective?.(q.id, o.id, 1); onAdvanceObjective?.({ questId: q.id, objectiveId: o.id }); syncFromSystems(); } }, '+1 推进') : null),
            el('div', { className: 'ft-ql-bar' }, el('div', { className: done ? 'ft-ql-fill done' : 'ft-ql-fill', style: { width: `${pct}%` } })));
        }))));

    const dlg = questData.dialogue;
    const localizedText = questGraph ? (dlg?.text || '当前无活跃对话节点') : (dlg?.textKey ? (l10nData.tables?.[l10nData.locale]?.[dlg.textKey] || dlg.text) : (dlg?.text || '当前无活跃对话节点'));
    const dlgSec = el('section', { className: 'ft-ql-sec', dataset: { ftDialogueSec: '1' } },
      el('div', { className: 'ft-ql-sh' }, el('span', {}, `分支对话演练 · ${dlg?.speaker || '空闲'}`), el('span', { className: 'ft-ql-mono' }, `${l10nData.locale} · ${dlg?.nodeId || '-'}`)),
      el('div', { style: { padding: '6px 8px', borderRadius: '4px', background: 'var(--ft-bg-2,#1D2024)', fontSize: '11.2px', lineHeight: '1.45' }, dataset: { ftDialogueText: '1' } }, localizedText),
      ...(dlg?.choices || []).map((c) => el('button', {
        type: 'button', className: 'ft-ql-choice', disabled: !c.available, dataset: { ftDialogueChoice: c.id },
        onClick: () => { questGraph?.selectDialogueChoice?.(c.id); onSelectDialogueChoice?.(c); syncFromSystems(); },
      }, el('span', {}, c.label), el('span', { className: 'ft-ql-mono' }, c.available ? (c.nextNodeId || '选择') : (c.condition || 'LOCKED')))));
    bodyHost.append(dagSec, dlgSec);
  }

  function renderL10nTab() {
    const q = searchFilter.trim().toLowerCase();
    const visible = l10nData.entries.filter((e) => (!missingOnly || e.missing) && (!q || `${e.key} ${e.value}`.toLowerCase().includes(q)));
    const ctrlSec = el('section', { className: 'ft-ql-sec' },
      el('div', { className: 'ft-ql-sh' }, el('span', {}, '语种一键热切预览'), el('span', { className: 'ft-ql-mono' }, `当前 ${l10nData.locale} · 缺失 ${l10nData.missingKeys.length}`)),
      el('div', { className: 'ft-ql-tgrp', dataset: { ftL10nLocaleGroup: '1' } },
        ...l10nData.locales.map((loc) => el('button', { type: 'button', className: l10nData.locale === loc ? 'ft-ql-loc active' : 'ft-ql-loc', dataset: { ftL10nLocale: loc }, onClick: () => setLocale(loc) }, loc))),
      el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
        el('input', { type: 'search', className: 'ft-ql-search', value: searchFilter, placeholder: '按 Key 或译文过滤...', dataset: { ftL10nSearch: '1' }, onInput: (ev) => { searchFilter = String(ev?.target?.value || ''); renderAll(); } }),
        el('button', { type: 'button', className: missingOnly ? 'ft-ql-btn gold' : 'ft-ql-btn', dataset: { ftL10nMissingOnly: '1' }, onClick: () => { missingOnly = !missingOnly; renderAll(); } }, `仅缺失 (${l10nData.missingKeys.length})`)));

    const listSec = el('section', { className: 'ft-ql-sec', dataset: { ftL10nEntriesSec: '1' } },
      el('div', { className: 'ft-ql-sh' }, el('span', {}, `本地化词条与缺失键审计 (${visible.length})`), el('span', { className: 'ft-ql-mono' }, '回退链: locale → en-US → key')),
      ...(visible.length ? visible.map((e) => el('div', { className: e.missing ? 'ft-ql-kv missing' : 'ft-ql-kv', dataset: { ftL10nKey: e.key, ftL10nMissing: e.missing ? '1' : '0' } },
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
          el('span', { className: 'ft-ql-mono', style: { color: 'var(--ft-accent-hi,#72A6B9)' } }, e.key),
          e.missing ? el('span', { className: 'ft-ql-pill missing' }, 'MISSING · FALLBACK') : el('span', { className: 'ft-ql-pill completed' }, l10nData.locale)),
        el('div', { style: { fontSize: '11px' } }, e.value))) : [el('div', { className: 'ft-ql-mono' }, '无匹配词条')]));
    bodyHost.append(ctrlSec, listSec);
  }

  function renderAll() {
    if (disposed || !doc || !tabBar || !bodyHost) return;
    frame?.setBadge?.(`${l10nData.locale} · 缺 ${l10nData.missingKeys.length}`);
    clearDomChildren(tabBar);
    tabBar.append(
      el('div', { className: 'ft-ql-tgrp' },
        el('button', { type: 'button', className: activeTab === 'quest' ? 'ft-ql-tab active' : 'ft-ql-tab', dataset: { ftQlTab: 'quest' }, onClick: () => { activeTab = 'quest'; renderAll(); } }, createFtIcon('folder', { doc, size: 12 }), '任务与对话图'),
        el('button', { type: 'button', className: activeTab === 'l10n' ? 'ft-ql-tab active' : 'ft-ql-tab', dataset: { ftQlTab: 'l10n' }, onClick: () => { activeTab = 'l10n'; renderAll(); } }, createFtIcon('code', { doc, size: 12 }), '多语言 (i18n)')),
      el('button', { type: 'button', className: 'ft-ql-btn', dataset: { ftQlRefresh: '1' }, onClick: () => syncFromSystems() }, createFtIcon('refresh', { doc, size: 11 }), '刷新'));
    clearDomChildren(bodyHost);
    if (activeTab === 'quest') renderQuestTab(); else renderL10nTab();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectQuestL10nStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'folder', badge: `${l10nData.locale}`,
      className: 'ft-ql-win', minWidth: 360, minHeight: 340,
      onReset: () => { activeTab = 'quest'; searchFilter = ''; missingOnly = false; syncFromSystems(); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftQuestL10nPanel = '1';
    tabBar = el('div', { className: 'ft-ql-tabs' }); bodyHost = el('div', { className: 'ft-ql-body' });
    frame.body.appendChild(el('div', { className: 'ft-ql-wrap' }, tabBar, bodyHost));
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) renderAll(); });
    if (typeof localizationTable?.subscribeLocaleChange === 'function') unsubL10n = localizationTable.subscribeLocaleChange(() => { if (!disposed) syncFromSystems(); });
    syncOpenClass(); renderAll();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); renderAll(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    setActiveTab(tab) { activeTab = tab === 'l10n' ? 'l10n' : 'quest'; renderAll(); return activeTab; },
    setLocale, setSearchFilter(q) { searchFilter = String(q || ''); renderAll(); }, setMissingOnly(flag) { missingOnly = Boolean(flag); renderAll(); },
    updateQuestSnapshot(snap) { questData = normalizeQuestSnapshot(snap); renderAll(); },
    updateLocalizationSnapshot(snap) { l10nData = normalizeL10nSnapshot(snap); renderAll(); },
    syncFromSystems,
    getState: () => ({ open: openState, activeTab, locale: l10nData.locale, questCount: questData.quests.length, missingKeyCount: l10nData.missingKeys.length, entryCount: l10nData.entries.length, searchFilter, missingOnly }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null; unsubL10n?.(); unsubL10n = null;
      frame?.dispose?.(); frame = null; tabBar = null; bodyHost = null;
    },
  };
}

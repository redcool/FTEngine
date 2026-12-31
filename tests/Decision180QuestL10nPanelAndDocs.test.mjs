// Decision180QuestL10nPanelAndDocs.test.mjs — 决策 #180 Wave 1C 任务对话与多语言调试面板及 docs/plan v0.29.0.0 同步守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import {
  FT_LOCALIZATION_SNAPSHOT_SCHEMA,
  FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA,
  FT_SUPPORTED_PREVIEW_LOCALES,
  createFtQuestAndLocalizationPanel,
} from '../editor/FtQuestAndLocalizationPanel.js';
import { createFtQuestAndDialogueGraph } from '../gameplay/FtQuestAndDialogueGraph.js';
import { createFtLocalizationTable } from '../core/FtLocalizationTable.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', value: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
    };
  };
  const head = makeNode('head'), body = makeNode('body'), documentElement = makeNode('html');
  const doc = {
    head, body, documentElement, createElement: (tag) => makeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

test('TC-D180-TA-01: FtQuestAndLocalizationPanel DAG 任务/分支对话演练 + 三语热切/缺失键过滤 + 三主题 + 4 轮 +0/+0', () => {
  assert.equal(FT_QUEST_DIALOGUE_SNAPSHOT_SCHEMA, 'ft.gameplay.quest-dialogue-snapshot/v1');
  assert.equal(FT_LOCALIZATION_SNAPSHOT_SCHEMA, 'ft.core.localization-snapshot/v1');
  assert.deepEqual(FT_SUPPORTED_PREVIEW_LOCALES, ['zh-CN', 'en-US', 'ja-JP']);

  const env = createMiniDomEnv();
  const events = [];
  const l10n = createFtLocalizationTable({ defaultLocale: 'zh-CN' });
  l10n.registerLocale('zh-CN', { 'dlg.elder.relic_hint': '残卷藏于东侧雅丹风蚀谷深处。', 'ui.hud.gold': '拥有 {count} 枚古钱' });
  l10n.registerLocale('en-US', { 'dlg.elder.relic_hint': 'The scroll lies in the eastern valley.', 'ui.hud.gold': '{count} Coins' });
  l10n.registerLocale('ja-JP', { 'dlg.elder.relic_hint': '古文書は東の渓谷にある。' });
  const qGraph = createFtQuestAndDialogueGraph({ localization: l10n });
  qGraph.registerQuest({ id: 'q_intro', title: '敦煌初探', objectives: [{ id: 'o1', label: '抵达窟门', target: 1 }] });
  qGraph.startQuest('q_intro'); qGraph.advanceObjective('q_intro', 'o1', 1);
  qGraph.registerQuest({ id: 'q_relic', title: '寻回残卷', prerequisites: ['q_intro'], objectives: [{ id: 'o1', label: '收集拓片', target: 3 }] });
  qGraph.startQuest('q_relic');
  qGraph.registerQuest({ id: 'q_boss', title: '镇压古兽', prerequisites: ['q_relic'], objectives: [{ id: 'o1', label: '击败古兽', target: 1 }] });
  qGraph.registerDialogueGraph({
    id: 'dlg_main', entryNodeId: 'n1',
    nodes: [
      { id: 'n1', speaker: '守窟长老', textKey: 'dlg.elder.relic_hint', choices: [
        { id: 'ch_accept', label: '立即动身', nextNodeId: 'n2' },
        { id: 'ch_secret', label: '展示密印', nextNodeId: 'n2', conditions: { requiredTags: ['State.Relic.Decoded'] } },
      ] },
      { id: 'n2', speaker: '守窟长老', text: '祝君凯旋。', choices: [] },
    ],
  });
  qGraph.startDialogue('dlg_main');
  const baseGraphState = qGraph.captureState();

  for (let round = 0; round < 4; round += 1) {
    l10n.setLocale('zh-CN');
    qGraph.restoreState(baseGraphState);
    qGraph.startDialogue('dlg_main');
    const panel = createFtQuestAndLocalizationPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true,
      questGraph: qGraph, localizationTable: l10n,
      onAdvanceObjective: (e) => events.push(`adv:${e.questId}:${e.objectiveId}`),
      onSelectDialogueChoice: (c) => events.push(`choice:${c.id}`),
      onLocaleChange: (loc) => events.push(`locale:${loc}`),
    });
    assert.equal(panel.getState().activeTab, 'quest');
    assert.equal(panel.getState().questCount, 3);
    const qNodes = env.walk(panel.root);
    assert.equal(qNodes.filter((n) => n.dataset?.ftQuestNode).length, 3);
    qNodes.find((n) => n.dataset?.ftQuestAdvance === 'q_relic:o1').click();
    qNodes.find((n) => n.dataset?.ftDialogueChoice === 'ch_accept').click();
    // 禁用条件选项不可点击触发
    const lockedChoice = qNodes.find((n) => n.dataset?.ftDialogueChoice === 'ch_secret');
    assert.equal(lockedChoice.disabled, true);
    lockedChoice.click();

    // 切换至多语言 (i18n) 标签页：一键热切 zh-CN -> en-US -> ja-JP 并检出 ja-JP 缺失键 ui.hud.gold
    qNodes.find((n) => n.dataset?.ftQlTab === 'l10n').click();
    assert.equal(panel.getState().activeTab, 'l10n');
    env.walk(panel.root).find((n) => n.dataset?.ftL10nLocale === 'en-US').click();
    assert.equal(panel.getState().locale, 'en-US');
    assert.equal(panel.getState().missingKeyCount, 0);
    env.walk(panel.root).find((n) => n.dataset?.ftL10nLocale === 'ja-JP').click();
    assert.equal(panel.getState().locale, 'ja-JP');
    assert.equal(panel.getState().missingKeyCount, 1);

    // 仅看缺失键过滤 + 关键词过滤
    env.walk(panel.root).find((n) => n.dataset?.ftL10nMissingOnly).click();
    const missingRows = env.walk(panel.root).filter((n) => n.dataset?.ftL10nKey);
    assert.deepEqual(missingRows.map((r) => r.dataset.ftL10nKey), ['ui.hud.gold']);
    panel.setMissingOnly(false);
    panel.setSearchFilter('elder');
    assert.deepEqual(env.walk(panel.root).filter((n) => n.dataset?.ftL10nKey).map((r) => r.dataset.ftL10nKey), ['dlg.elder.relic_hint']);

    // 3 主题同步切换
    applyFtUiTheme('studio_slate', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    applyFtUiTheme('celadon_mist', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    applyFtUiTheme('song_dunhuang', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    panel.dispose();
  }
  qGraph.dispose(); l10n.dispose();
  assert.ok(events.includes('adv:q_relic:o1') && events.includes('choice:ch_accept') && !events.includes('choice:ch_secret'));
  assert.ok(events.includes('locale:en-US') && events.includes('locale:ja-JP'));
  assert.equal(env.body.children.length, 0, '4 轮后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮后 window 监听须严格 +0');
});

test('TC-D180-TA-02: docs/plan 与 docs-manifest.json 同步至 v0.29.0.0 + docs:check 0 断链/0 孤儿/0 盘符', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:29|[3-9]\d)\.\d+\.\d+$/, 'docs-manifest 版本须 >= 0.29.0.0');
  const roadmap = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'ROADMAP.md'), 'utf8');
  const nextPlans = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'NEXT_PLANS.md'), 'utf8');
  const completed = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'COMPLETED_MILESTONES.md'), 'utf8');
  assert.ok(roadmap.includes('v0.28.0.0') && roadmap.includes('v0.29.0.0') && roadmap.includes('FtInstancedFoliageAndWindSystem') && roadmap.includes('FtQuestAndLocalizationPanel'));
  assert.ok(nextPlans.includes('v0.29.0.0') && nextPlans.includes('FtQuestAndDialogueGraph') && nextPlans.includes('FtLocalizationTable'));
  assert.ok(completed.includes('v0.28.0.0') && completed.includes('FtTerrainClipmapAndSplatSystem') && completed.includes('FtGameplayAbilityAndTagSystem') && completed.includes('FtSaveGameSlotManager'));

  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D180-TA-03: 行预算/0 innerHTML/0 旧深蓝/0 Emoji/0 裸 THREE/0 空 catch/0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [
    ['editor/FtQuestAndLocalizationPanel.js', 320],
    ['tests/Decision180QuestL10nPanelAndDocs.test.mjs', 220],
  ];
  const legacyBlueRe = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i, emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerHtmlToken = ['.', 'inner', 'HTML'].join('');
  for (const [rel, maxLines] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= maxLines, `${rel} 超出行预算 ${maxLines}L`);
    assert.equal(clean.includes(innerHtmlToken), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(emojiRe.test(raw), false); assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(driveRe.test(raw), false);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlueRe.test(raw), false, `${rel} 严禁旧深蓝色值`);
      assert.equal(/\bfrom\s+['"]three['"]|\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d180-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d180-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtQuestAndLocalizationPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtQuestAndLocalizationPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs', 'docs-manifest.json'), path.join(src, 'FTEngine', 'docs', 'docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd180-ta', productName: 'FTEngine D180 TA', appIdentifier: 'com.feitu.d180ta', version: '0.29.0.0', semverVersion: '0.29.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false, '--release 必须 0 B 物理剥离 docs/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

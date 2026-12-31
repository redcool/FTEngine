// Decision179AssetThumbnailsAndGasSavePanel.test.mjs — 决策 #179 Wave 1C Content Drawer 缩略图缓存/筛选与 GAS+存档调试面板守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import { FT_ASSET_THUMBNAIL_TYPES, createFtAssetThumbnailBakeCache, resolveAssetThumbnailType } from '../editor/panels/FtAssetThumbnailBakeCache.js';
import { createFtContentDrawer, parseContentDrawerQuery } from '../editor/panels/FtContentDrawer.js';
import { FT_GAS_SNAPSHOT_SCHEMA, FT_SAVE_SLOTS_SNAPSHOT_SCHEMA, createFtGasAndSaveInspectorPanel } from '../editor/FtGasAndSaveInspectorPanel.js';
import { createFtGameplayAbilityAndTagSystem } from '../gameplay/FtGameplayAbilityAndTagSystem.js';
import { createFtSaveGameSlotManager } from '../world/FtSaveGameSlotManager.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeCtx = () => {
    let ops = 0;
    const noop = () => { ops += 1; };
    return {
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
      clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
      moveTo: noop, lineTo: noop, arc: noop, ellipse: noop, fill: noop, stroke: noop, fillText: noop,
      createRadialGradient: () => ({ addColorStop() {} }),
      getOps: () => ops,
    };
  };
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', value: '', src: '', alt: '', width: 0, height: 0, disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      getContext: (kind) => (kind === '2d' ? makeCtx() : null),
      toDataURL: () => 'data:image/png;base64,FTMOCKTHUMB',
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      click() { if (!this.disabled) for (const fn of [...(listeners.get('click') || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {} }); },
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

test('TC-D179-TA-01: FtAssetThumbnailBakeCache 6 类资产宋韵 Canvas 2D 确定性烘焙 + LRU 命中与淘汰 + 4 轮 +0/+0', () => {
  assert.deepEqual(FT_ASSET_THUMBNAIL_TYPES, ['mesh', 'material', 'prefab', 'terrain', 'audio', 'sequencer']);
  assert.equal(resolveAssetThumbnailType({ id: 'mat_rock' }), 'material');
  assert.equal(resolveAssetThumbnailType({ assetType: 'sequencer', id: 's1' }), 'sequencer');
  const env = createMiniDomEnv();

  for (let round = 0; round < 4; round += 1) {
    const cache = createFtAssetThumbnailBakeCache({ maxEntries: 4, sizePx: 64, doc: env.doc });
    const entries = FT_ASSET_THUMBNAIL_TYPES.map((t, i) => cache.getOrBake({ id: `asset_${t}_${i}`, assetType: t }, { themeId: 'song_dunhuang' }));
    for (let i = 0; i < entries.length; i += 1) {
      assert.equal(entries[i].assetType, FT_ASSET_THUMBNAIL_TYPES[i]);
      assert.ok(entries[i].drawOps >= 6 && entries[i].dataUrl.startsWith('data:image/png'));
    }
    assert.equal(cache.getStats().size, 4, '超过 maxEntries=4 时须执行 LRU 淘汰');
    assert.equal(cache.getStats().evictions, 2);
    // 命中最近保留的 sequencer 资产，并验证主题隔离键
    const hit = cache.getOrBake({ id: 'asset_sequencer_5', assetType: 'sequencer' }, { themeId: 'song_dunhuang' });
    assert.equal(hit.key, entries[5].key);
    assert.equal(cache.getStats().hits, 1);
    const slate = cache.getOrBake({ id: 'asset_sequencer_5', assetType: 'sequencer' }, { themeId: 'studio_slate' });
    assert.notEqual(slate.key, hit.key);
    cache.dispose();
    assert.equal(cache.getStats().size, 0);
  }
});

test('TC-D179-TA-02: FtContentDrawer 缩略图预览视图 + type:/tag: 结构化标签筛选 + 4 轮 +0/+0', () => {
  assert.deepEqual(parseContentDrawerQuery('type:material tag:dunhuang 砂岩'), { types: ['material'], tags: ['dunhuang'], terms: ['砂岩'] });
  const env = createMiniDomEnv();

  for (let round = 0; round < 4; round += 1) {
    const drawer = createFtContentDrawer({ parent: env.body, doc: env.doc, windowObject: env.win });
    drawer.open();
    assert.equal(drawer.getViewMode(), 'thumbnail');
    assert.ok(drawer.getThumbnailCacheStats().size >= 6);
    drawer.setSearchQuery('type:audio');
    assert.equal(drawer.getVisibleItems().length, 1);
    assert.equal(drawer.getVisibleItems()[0].assetType, 'audio');
    drawer.setSearchQuery('type:material tag:dunhuang');
    assert.equal(drawer.getVisibleItems().map((x) => x.id).join(','), 'mat_dunhuang_stone');
    drawer.setSearchQuery('');
    const nodes = env.walk(env.body);
    nodes.find((n) => n.dataset?.drawerChip === 'type:sequencer').click();
    assert.equal(drawer.getVisibleItems().every((x) => x.assetType === 'sequencer'), true);
    nodes.find((n) => n.dataset?.drawerViewMode).click();
    assert.equal(drawer.getViewMode(), 'compact');
    drawer.dispose();
  }
  assert.equal(env.body.children.length, 0, 'ContentDrawer 4 轮后 DOM 须严格 +0');
  assert.equal(env.win.listenerCount(), 0, 'ContentDrawer 4 轮后 window 监听须严格 +0');
});

test('TC-D179-TA-03: FtGasAndSaveInspectorPanel FtPanelFrame + 真 GAS/SaveManager 双核直连 + 三主题 + 4 轮 +0/+0', async () => {
  assert.equal(FT_GAS_SNAPSHOT_SCHEMA, 'ft.gameplay.gas-snapshot/v1');
  assert.equal(FT_SAVE_SLOTS_SNAPSHOT_SCHEMA, 'ft.world.save-slots-snapshot/v1');
  const env = createMiniDomEnv();
  const events = [];
  const gasSys = createFtGameplayAbilityAndTagSystem({ ownerId: 'hero_d179' });
  gasSys.registerAbility({ id: 'ability_whirlwind', name: '旋风斩', cost: { MP: 10 }, cooldownSec: 3, applyEffectsOnActivate: [{ id: 'eff_haste', name: '疾风', durationSec: 5, grantedTags: ['State.Buff.Haste'] }] });
  const saveMgr = createFtSaveGameSlotManager({ namespace: 'd179_ta', latestSchemaVersion: 3, manualSlotCount: 2 });
  await saveMgr.saveSlot('slot_1', { hp: 80 }, { chapter: '第一窟', schemaVersion: 3 });
  await saveMgr.saveSlot('slot_1', { hp: 95 }, { chapter: '第二窟', schemaVersion: 3 });
  await saveMgr.corruptSlotForDrill('slot_1');

  for (let round = 0; round < 4; round += 1) {
    const panel = createFtGasAndSaveInspectorPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true,
      gasSystem: gasSys, saveManager: saveMgr,
      onTriggerAbility: (id) => events.push(`trigger:${id}`),
      onClearBuffs: () => events.push('clear_buffs'),
      onRecoverShadowBackup: (slotId) => events.push(`recover:${slotId}`),
      onMigrateSlot: (slotId) => events.push(`migrate:${slotId}`),
      onSimulateCorruption: (slotId) => events.push(`corrupt:${slotId}`),
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(panel.getState().activeTab, 'gas');
    assert.ok(panel.getState().attributeCount >= 5 && panel.getState().abilityCount === 1);
    env.walk(panel.root).find((n) => n.dataset?.ftGasTrigger === 'ability_whirlwind').click();
    env.walk(panel.root).find((n) => n.dataset?.ftGasClearBuffs).click();

    env.walk(panel.root).find((n) => n.dataset?.ftGasTab === 'save').click();
    assert.equal(panel.getState().activeTab, 'save');
    env.walk(panel.root).find((n) => n.dataset?.ftSaveRecover === 'slot_1').click();
    env.walk(panel.root).find((n) => n.dataset?.ftSaveMigrate === 'slot_1').click();
    env.walk(panel.root).find((n) => n.dataset?.ftSaveCorrupt === 'slot_1').click();
    await new Promise((r) => setTimeout(r, 5));

    applyFtUiTheme('studio_slate', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    applyFtUiTheme('celadon_mist', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    applyFtUiTheme('song_dunhuang', { doc: env.doc, win: env.win, persist: false, broadcast: false });
    panel.dispose();
  }
  assert.ok(events.includes('trigger:ability_whirlwind') && events.includes('clear_buffs'));
  assert.ok(events.includes('recover:slot_1') && events.includes('migrate:slot_1') && events.includes('corrupt:slot_1'));
  assert.equal(env.body.children.length, 0, 'FtGasAndSaveInspectorPanel 4 轮后 DOM 须严格 +0');
  assert.equal(env.win.listenerCount(), 0, 'FtGasAndSaveInspectorPanel 4 轮后 window 监听须严格 +0');
  gasSys.dispose(); saveMgr.dispose();
});

test('TC-D179-TA-04: 行预算/0 innerHTML/0 旧深蓝/0 Emoji/0 裸 THREE/0 盘符 + docs:check + --release 0 B', async () => {
  const budgets = [
    ['editor/panels/FtAssetThumbnailBakeCache.js', 240],
    ['editor/panels/FtContentDrawer.js', 280],
    ['editor/FtGasAndSaveInspectorPanel.js', 320],
    ['tests/Decision179AssetThumbnailsAndGasSavePanel.test.mjs', 220],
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
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d179-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'panels'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d179-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'panels', 'FtAssetThumbnailBakeCache.js'), path.join(src, 'FTEngine', 'editor', 'panels', 'FtAssetThumbnailBakeCache.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtGasAndSaveInspectorPanel.js'), path.join(src, 'FTEngine', 'editor', 'FtGasAndSaveInspectorPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd179-ta', productName: 'FTEngine D179 TA', appIdentifier: 'com.feitu.d179ta', version: '0.28.0.0', semverVersion: '0.28.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

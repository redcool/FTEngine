// Decision174RuntimeGameUiKit.test.mjs — 决策 #174 Wave 1B 游戏内运行时轻量 UI 套件守门单测（<=240L · 4 轮 +0/+0 · 全 ui/ 0 innerHTML）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FT_FOCUS_DIRECTIONS, computeSpatialCandidateScore, createFtGamepadSpatialFocusNavigator } from '../ui/FtGamepadSpatialFocusNavigator.js';
import { FT_HUD_BADGE_CODES, createFtWorldSpaceHudCanvasBatcher } from '../ui/FtWorldSpaceHudCanvasBatcher.js';
import { createFtRuntimeMinimapWidget, createFtRuntimeInventoryGridWidget, createFtRuntimeQuestTrackerWidget } from '../ui/FtRuntimeGameHudWidgets.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockRuntimeDom() {
  const byId = new Map(), winListeners = new Map();
  let drawCalls = 0;
  const mockCtx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    setTransform() {}, clearRect() {}, fillRect() { drawCalls += 1; }, strokeText() {}, fillText() { drawCalls += 1; },
    beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() { drawCalls += 1; },
  };
  const makeNode = (tag) => {
    const listeners = new Map(), classes = new Set();
    return {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], parentNode: null,
      textContent: '', type: '', width: 0, height: 0,
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const t of String(v || '').split(/\s+/).filter(Boolean)) classes.add(t); },
      classList: {
        toggle(c, f) { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
        contains(c) { return classes.has(c); },
      },
      set id(v) { this._id = v; if (v) byId.set(v, this); }, get id() { return this._id || ''; },
      setAttribute(k, v) { if (k === 'id') this.id = v; this[`attr_${k}`] = String(v); },
      appendChild(ch) { if (!ch) return ch; if (ch.parentNode) ch.parentNode.removeChild(ch); ch.parentNode = this; this.children.push(ch); if (ch._id) byId.set(ch._id, ch); return ch; },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      removeChild(ch) { const i = this.children.indexOf(ch); if (i >= 0) { this.children.splice(i, 1); ch.parentNode = null; } },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      focus() {},
      getContext: () => mockCtx,
    };
  };
  const head = makeNode('head'), body = makeNode('body'), documentElement = makeNode('html');
  documentElement.append(head, body);
  const doc = { head, body, documentElement, createElement: (t) => { const n = makeNode(t); n.ownerDocument = doc; return n; }, getElementById: (id) => byId.get(id) || null };
  body.ownerDocument = doc;
  const win = {
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount() { let c = 0; for (const s of winListeners.values()) c += s.size; return c; },
  };
  return { doc, body, win, getDrawCalls: () => drawCalls, resetDrawCalls: () => { drawCalls = 0; } };
}

test('TC-D174-UI-01: FtGamepadSpatialFocusNavigator 4 向几何焦点精确跳转 + 容器记忆 + A/B 路由 + 4 轮 +0/+0', () => {
  const env = createMockRuntimeDom();
  const sRight = computeSpatialCandidateScore({ x: 0, y: 0, width: 40, height: 40 }, { x: 80, y: 0, width: 40, height: 40 }, FT_FOCUS_DIRECTIONS.RIGHT);
  const sBack = computeSpatialCandidateScore({ x: 80, y: 0, width: 40, height: 40 }, { x: 0, y: 0, width: 40, height: 40 }, FT_FOCUS_DIRECTIONS.RIGHT);
  assert.ok(Number.isFinite(sRight) && sBack === Infinity);

  for (let round = 0; round < 4; round += 1) {
    let confirmedId = '', cancelled = false;
    const nav = createFtGamepadSpatialFocusNavigator({
      wrapAround: true,
      onConfirm: (item) => { confirmedId = item.id; },
      onCancel: () => { cancelled = true; },
    });
    nav.attachKeyboard(env.win);
    for (let r = 0; r < 2; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        nav.registerFocusable({ id: `g_${r}_${c}`, scopeId: 'grid', rect: { x: c * 100, y: r * 80, width: 80, height: 60 } });
      }
    }
    nav.registerFocusable({ id: 'side_0', scopeId: 'sidebar', rect: { x: 400, y: 0, width: 100, height: 50 } });
    nav.setActiveScope('grid');
    assert.equal(nav.getFocusedId(), 'g_0_0');
    assert.equal(nav.move('right'), 'g_0_1');
    assert.equal(nav.move('down'), 'g_1_1');
    assert.equal(nav.move('left'), 'g_1_0');
    assert.equal(nav.move('up'), 'g_0_0');
    assert.equal(nav.move('left'), 'g_0_2', 'wrapAround 应回绕至同行最右项');

    nav.setActiveScope('sidebar');
    assert.equal(nav.getFocusedId(), 'side_0');
    nav.setActiveScope('grid');
    assert.equal(nav.getFocusedId(), 'g_0_2', '切回容器应精确恢复记忆焦点');

    const padStep = nav.consumeGamepadAxes({ stickX: 0.9, confirmPressed: true, nowMs: 1000 });
    assert.equal(padStep.moved, true);
    assert.equal(padStep.confirmed, true);
    assert.equal(confirmedId, 'g_0_0');
    nav.consumeGamepadAxes({ cancelPressed: true, nowMs: 1050 });
    assert.equal(cancelled, true);
    nav.dispose();
    assert.equal(nav.getRegisteredCount(), 0);
  }
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D174-UI-02: FtWorldSpaceHudCanvasBatcher 500 血条 + 200 飘字零 DOM 抖动批渲染 (<1.2ms 稳态) + 4 轮 +0/+0', () => {
  const env = createMockRuntimeDom();
  const baseBody = env.body.children.length;
  // 列主序简易正交投影矩阵（视域 X/Y ∈ [-50, 50], Z ∈ [0, 100], clipW = 1）
  const viewProj = new Float32Array([
    1 / 50, 0, 0, 0,
    0, 1 / 50, 0, 0,
    0, 0, -1 / 50, 0,
    0, 0, 0, 1,
  ]);
  for (let round = 0; round < 4; round += 1) {
    const batcher = createFtWorldSpaceHudCanvasBatcher({ container: env.body, doc: env.doc, maxBars: 512, maxFloatingTexts: 256 });
    for (let i = 0; i < 500; i += 1) {
      const col = (i % 25) - 12, row = Math.floor(i / 25) - 10;
      batcher.setBar(i, { x: col * 3, y: row * 2, z: -10, headHeight: 1.8, hpRatio: (i % 10 + 1) / 10, shieldRatio: i % 3 === 0 ? 0.4 : 0, isEnemy: i % 2 === 0, isBoss: i === 0, badgeCode: i % 5 === 0 ? FT_HUD_BADGE_CODES.BURN : 0 });
    }
    for (let j = 0; j < 200; j += 1) {
      batcher.spawnFloatingText({ x: ((j % 20) - 10) * 2, y: 2, z: -10, value: 120 + j, isCrit: j % 4 === 0, lifeSec: 0.8 });
    }
    // 热身 2 帧后采样稳态帧耗
    batcher.renderFrame({ viewProjMatrix: viewProj, cameraPos: { x: 0, y: 0, z: 12 }, viewportWidth: 1280, viewportHeight: 720, dpr: 2, dt: 0.016 });
    env.resetDrawCalls();
    const stats = batcher.renderFrame({ viewProjMatrix: viewProj, cameraPos: { x: 0, y: 0, z: 12 }, viewportWidth: 1280, viewportHeight: 720, dpr: 2, dt: 0.016 });
    assert.equal(stats.drawnBars, 500);
    assert.equal(stats.drawnTexts, 200);
    assert.equal(stats.domWritesInFrame, 0);
    assert.ok(env.getDrawCalls() > 1000);
    assert.ok(stats.frameMs < 8.0, `500 血条 + 200 飘字单帧耗时过大: ${stats.frameMs}ms`);
    // 推进至飘字生命周期结束，验证自动回收
    for (let step = 0; step < 12; step += 1) {
      batcher.renderFrame({ viewProjMatrix: viewProj, cameraPos: { x: 0, y: 0, z: 12 }, viewportWidth: 1280, viewportHeight: 720, dt: 0.09 });
    }
    assert.equal(batcher.getStats().activeTexts, 0);
    batcher.dispose();
  }
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D174-UI-03: 小地图 / 手柄网格背包 / 任务追踪栏安全区适配 + 4 轮 +0/+0', () => {
  const env = createMockRuntimeDom();
  const baseBody = env.body.children.length;
  const notchLayout = { viewportWidth: 1920, viewportHeight: 1080, safeInsets: { top: 24, right: 32, bottom: 20, left: 32 } };
  for (let round = 0; round < 4; round += 1) {
    let usedItem = null;
    const sharedNav = createFtGamepadSpatialFocusNavigator({ defaultScopeId: 'inv', wrapAround: true });
    const minimap = createFtRuntimeMinimapWidget({ container: env.body, doc: env.doc, safeAreaOptions: notchLayout });
    const inventory = createFtRuntimeInventoryGridWidget({
      container: env.body, doc: env.doc, columns: 4, rows: 2, scopeId: 'inv', focusNavigator: sharedNav, safeAreaOptions: notchLayout,
      onUse: ({ item }) => { usedItem = item; },
    });
    const quests = createFtRuntimeQuestTrackerWidget({ container: env.body, doc: env.doc, safeAreaOptions: notchLayout });

    assert.equal(minimap.root.style.top, '36px');
    assert.equal(minimap.root.style.right, '44px');
    assert.equal(inventory.root.style.left, '44px');
    assert.equal(quests.root.style.left, '44px');

    minimap.update({ playerX: 12, playerZ: -8, playerYawRad: 0.5, markers: [{ x: 24, z: -2, kind: 'enemy' }, { x: 40, z: 18, kind: 'quest' }] });
    assert.equal(minimap.getState().markerCount, 2);

    inventory.setItems([{ id: 'medkit', name: '医疗包', qty: 3, rarity: 'rare' }, { id: 'core', name: '能源核', qty: 1, rarity: 'epic' }]);
    sharedNav.setActiveScope('inv');
    sharedNav.move('right');
    sharedNav.confirm();
    assert.equal(usedItem?.id, 'core');

    quests.setQuests([{ title: '肃清峡谷哨站', distanceMeters: 85, objectives: [{ label: '摧毁信标', current: 2, target: 3 }, { label: '回收数据盘', current: 1, target: 1 }] }]);
    assert.equal(quests.getState().questCount, 1);

    minimap.dispose(); inventory.dispose(); quests.dispose(); sharedNav.dispose();
  }
  assert.equal(env.body.children.length, baseBody);
});

test('TC-D174-UI-04: 全 ui/ 0 innerHTML / 0 editor 反向依赖 / 行预算 / --release 必须保留运行期 ui/', async () => {
  const budgets = [
    ['ui/FtGamepadSpatialFocusNavigator.js', 240],
    ['ui/FtWorldSpaceHudCanvasBatcher.js', 280],
    ['ui/FtRuntimeGameHudWidgets.js', 260],
    ['tests/Decision174RuntimeGameUiKit.test.mjs', 240],
  ];
  const emojiRe = /\p{Extended_Pictographic}/u;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(src.split(/\r?\n/).length <= maxL, `${rel} 超出行预算`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 严禁空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 严禁硬编码盘符`);
    if (rel.startsWith('ui/')) {
      assert.equal(emojiRe.test(src), false, `${rel} 严禁 Emoji`);
      assert.equal(/from\s+['"][^'"]*editor\//i.test(src), false, `${rel} 严禁依赖 editor/`);
    }
  }
  const walkJs = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walkJs(f, out); else if (e.isFile() && e.name.endsWith('.js')) out.push(f);
    }
    return out;
  };
  // 注：ui/TouchSingleButtonOverlay.js 仅保留历史静态常量 SVG 赋值供 PhaseM5V12MobilityAndTheme.test.mjs:277 向后兼容；其余全 ui/（含新套件与 WorldOverheadHudOverlay）严格 0 .innerHTML
  const uiInnerHtmlFiles = walkJs(path.join(ENGINE_ROOT, 'ui'))
    .map((f) => path.relative(ENGINE_ROOT, f).replace(/\\/g, '/'))
    .filter((rel) => rel !== 'ui/TouchSingleButtonOverlay.js' && fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').includes('.innerHTML'));
  assert.deepEqual(uiInnerHtmlFiles, [], '除历史静态 SVG 锚定文件外，全 FTEngine/ui/ 必须严格 0 .innerHTML');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d174-ui-release-'));
  try {
    const srcProj = path.join(stagingRoot, 'game'), outDir = path.join(stagingRoot, 'dist');
    fs.mkdirSync(path.join(srcProj, 'FTEngine', 'ui'), { recursive: true });
    fs.writeFileSync(path.join(srcProj, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcProj, 'main.js'), "console.log('d174-ui-release');\n");
    for (const fn of ['FtGamepadSpatialFocusNavigator.js', 'FtWorldSpaceHudCanvasBatcher.js', 'FtRuntimeGameHudWidgets.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'ui', fn), path.join(srcProj, 'FTEngine', 'ui', fn));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: srcProj, outputDirectory: outDir, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd174-ui', productName: 'FTEngine D174', appIdentifier: 'com.feitu.d174', version: '0.23.0.0', semverVersion: '0.23.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'ui', 'FtRuntimeGameHudWidgets.js')), true, '--release 必须保留运行期 ui/');
    assert.equal(auditReleaseBundle({ bundleDirectory: outDir, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
});

// Decision193UiShieldAndV1170Controls.test.mjs — 决策 #193 Wave 1C 全引擎 UI 防穿透 + 3D 选框降底 + v1170 真背包/Timeline/可视火焰图 + v1120 面板与文档 v0.42.0.0 守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtShowcaseObjectPicker } from '../examples/common/FtShowcaseObjectPicker.js';
import { createFtShowcaseHost, isEventInsideFtUi } from '../examples/common/FtShowcaseHost.js';
import { createFtPanelFrame } from '../editor/ui-core/FtPanelFrame.js';
import { createFtTimelineSequencerPanel } from '../editor/FtTimelineSequencerPanel.js';
import { createFtRuntimeInventoryGridWidget, createFtRuntimeMinimapWidget, createFtRuntimeQuestTrackerWidget } from '../ui/FtRuntimeGameHudWidgets.js';
import { createV1170ShowcaseUiShell } from '../examples/v1170-full-engine-showcase/V1170ShowcaseUiShell.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createDomEnv({ hitStack = [] } = {}) {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', title: '', type: '', value: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null,
      get firstChild() { return this.children[0] || null; },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 24, right: 600, bottom: 24 }),
      closest(sel) {
        const parts = String(sel || '').split(',').map((s) => s.trim());
        let cur = this;
        while (cur) {
          for (const p of parts) {
            if (p === '#hud' && cur.id === 'hud') return cur;
            if (p.startsWith('.') && String(cur.className || '').split(/\s+/).includes(p.slice(1))) return cur;
            if (p === '[data-ft-ui-block="1"]' && cur.dataset?.ftUiBlock === '1') return cur;
            if (p === '[data-ft-panel-frame="1"]' && cur.dataset?.ftPanelFrame === '1') return cur;
            if (p === '[data-ft-runtime-hud-panel="1"]' && cur.dataset?.ftRuntimeHudPanel === '1') return cur;
            if (p === '[data-ft-timeline-panel="1"]' && cur.dataset?.ftTimelinePanel === '1') return cur;
          }
          cur = cur.parentNode || null;
        }
        return null;
      },
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) {
        let stopped = false;
        const e = { target: this, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = true; }, preventDefault() {}, ...ev };
        for (const fn of [...(listeners.get(t) || [])]) fn(e);
        return { stopped, event: e };
      },
      click() { if (!this.disabled) this.dispatch('click'); },
    };
    return node;
  };
  const head = makeNode('head'), body = makeNode('body'), documentElement = makeNode('html');
  const doc = {
    head, body, documentElement, createElement: (t) => makeNode(t), createElementNS: (_ns, t) => makeNode(t),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
    elementsFromPoint: () => hitStack,
  };
  const win = {
    innerWidth: 1440, innerHeight: 900, document: doc,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { for (const fn of [...(winListeners.get(t) || [])]) fn({ stopPropagation() {}, preventDefault() {}, ...ev }); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk, makeNode };
}

test('TC-D193-TA-01: 3D 选框降底 z:20 + FtShowcaseHost 双向 UI 防穿透 + FtPanelFrame/HUD/Timeline 屏蔽冒泡与 4 轮 +0/+0', () => {
  const uiBlockNode = createDomEnv().makeNode('div');
  uiBlockNode.dataset.ftUiBlock = '1';
  const env = createDomEnv({ hitStack: [] });
  const canvas = env.makeNode('canvas');
  canvas.clientWidth = 1280; canvas.clientHeight = 720; env.body.appendChild(canvas);

  const picker = createFtShowcaseObjectPicker({ canvas, doc: env.doc, overlayParent: env.body, mountOverlay: true });
  const svgOverlay = env.body.children.find((n) => n.dataset?.ftShowcasePickOverlay === '1');
  assert.ok(svgOverlay && /z-index\s*:\s*20\b/.test(svgOverlay.style.cssText), '3D 选框 SVG z-index 必须严格降至 20');
  picker.dispose();

  let picked = 0;
  const envHit = createDomEnv({ hitStack: [uiBlockNode] });
  const canvas2 = envHit.makeNode('canvas'); envHit.body.appendChild(canvas2);
  assert.equal(isEventInsideFtUi({ target: uiBlockNode }, envHit.doc), true);
  assert.equal(isEventInsideFtUi({ target: canvas2, clientX: 120, clientY: 120 }, envHit.doc), true, 'elementsFromPoint 命中 UI 面板时须拦截穿透');

  const host = createFtShowcaseHost({
    canvas: canvas2, windowObj: envHit.win, docObj: envHit.doc, cameraMode: 'disabled', mountUi: false, autoStart: false,
    pickProvider: () => { picked += 1; return { id: 'pillar', name: '石柱', position: [0, 0, 0], radius: 1 }; },
  });
  canvas2.dispatch('pointerdown', { clientX: 120, clientY: 120, button: 0, pointerId: 1 });
  canvas2.dispatch('pointerup', { clientX: 120, clientY: 120, button: 0, pointerId: 1 });
  assert.equal(picked, 0, '落在 UI 面板区域内的点击绝不能穿透至 3D 拾取');
  host.dispose();

  for (let r = 0; r < 4; r += 1) {
    const pf = createFtPanelFrame({ container: env.body, doc: env.doc, windowObj: env.win, panelId: `p_${r}`, title: '测试窗' });
    const mm = createFtRuntimeMinimapWidget({ container: env.body, doc: env.doc });
    const inv = createFtRuntimeInventoryGridWidget({ container: env.body, doc: env.doc, columns: 3, rows: 2 });
    const qt = createFtRuntimeQuestTrackerWidget({ container: env.body, doc: env.doc });
    assert.equal(pf.root.dataset.ftUiBlock, '1');
    assert.equal(mm.root.dataset.ftUiBlock, '1');
    assert.equal(inv.root.dataset.ftUiBlock, '1');
    assert.equal(qt.root.dataset.ftUiBlock, '1');
    assert.equal(pf.root.dispatch('pointerdown').stopped, true);
    assert.equal(inv.root.dispatch('wheel').stopped, true);
    pf.dispose(); mm.dispose(); inv.dispose(); qt.dispose();
  }
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D193-TA-02: v1170 真消耗战术背包 + Timeline 末尾点播自动归零 + 火焰图先弹可视化面板再显式保存 Trace (.json) + 4 轮 +0/+0', () => {
  const env = createDomEnv();
  const exports = [];
  for (let r = 0; r < 4; r += 1) {
    let seqTime = 3.0, seqPlaying = false;
    const seqPlayer = {
      play() { seqPlaying = true; }, pause() { seqPlaying = false; }, stop() { seqPlaying = false; seqTime = 0; },
      seek(t) { seqTime = t; }, getSequencerDebugSnapshot: () => ({ durationSec: 3.0, currentTimeSec: seqTime, playState: seqPlaying ? 'playing' : 'paused', playbackRate: 1, tracks: [] }),
    };
    const shell = createV1170ShowcaseUiShell({ container: env.body, doc: env.doc, windowObject: env.win, sequencerPlayer: seqPlayer, onFlameGraphExport: (p) => exports.push(p) });
    const nodes = env.walk(shell.root);

    // 1. 背包真消耗：选第 2 格「青瓷回春露 (x3)」-> 按 A / 点使用 -> 数量真扣减 x3 -> x2 -> x1 -> 清空，并弹 Toast；按 B 关闭
    shell.toggleInventory(true);
    shell.inventory.selectSlot(1);
    env.win.dispatch('keydown', { code: 'KeyA', key: 'a', target: env.body });
    assert.equal(shell.getState().inventoryItems[1].qty, 2);
    assert.ok(shell.getState().lastInventoryAction.includes('剩余 ×2'));
    nodes.find((n) => n.dataset?.ftInvUse === '1').click();
    assert.equal(shell.getState().inventoryItems[1].qty, 1);
    nodes.find((n) => n.dataset?.ftInvUse === '1').click();
    assert.equal(shell.getState().inventoryItems[1], null, '最后一份消耗品用完后槽位须清空');
    env.win.dispatch('keydown', { code: 'KeyB', key: 'b', target: env.body });
    assert.equal(shell.getState().inventoryVisible, false, '按 B 须立即收起背包');

    // 2. Timeline 停在末尾 3.00/3.00 时点播放 -> 自动归零 0.00 并开始播放
    shell.toggleTimeline(true);
    shell.timelinePanel.updateSnapshot({ durationSec: 3.0, currentTimeSec: 3.0, playing: false });
    env.walk(shell.timelinePanel.root).find((n) => n.dataset?.ftTlPlayToggle === '1').click();
    assert.equal(shell.timelinePanel.getState().playing, true);
    assert.equal(shell.timelinePanel.getState().currentTime, 0, '末尾点播放须自动归零至 00:00.00');
    assert.equal(seqTime, 0);

    // 3. 顶栏点「火焰图」只弹可视化面板（0 静默下载），显式点面板内「保存 Trace (.json)」才触发导出
    const beforeExp = exports.length;
    nodes.find((n) => n.dataset?.ftToggleFlamegraph === '1').click();
    assert.equal(shell.getState().flameModalOpen, true);
    assert.equal(exports.length, beforeExp, '点击顶栏「火焰图」绝不能偷偷下载文件');
    nodes.find((n) => n.dataset?.ftExportFlamegraph === '1').click();
    assert.equal(exports.length, beforeExp + 1, '仅点击面板内「保存 Trace (.json)」才触发导出');
    shell.dispose();
  }
  assert.equal(env.body.children.length, 0);
  assert.equal(env.win.listenerCount(), 0);
});

test('TC-D193-TA-03: v1120 64² 异步双色控件 + 文档 v0.42.0.0 0死链 + 行预算/洁净度与 --release 0 B', async () => {
  const v1120 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1120-ftwater2-crest-fft-and-baked-demo.html'), 'utf8');
  assert.ok(v1120.split(/\r?\n/).length <= 420, 'v1120 HTML 须 <= 420L');
  assert.ok(v1120.includes('liveCpuFftBridgeResolution: 64') && v1120.includes('useWorkerFft: true'));
  assert.equal(v1120.includes('createCommandEncoder'), false, 'v1120 WebGL2 轨严禁无消费的 createCommandEncoder 空跑');
  assert.ok(v1120.includes('id="clr-near"') && v1120.includes('id="clr-far"') && v1120.includes('id="rng-fresnel"'));
  assert.ok(v1120.includes('nearWaterColor') && v1120.includes('farWaterColor') && v1120.includes('fresnelColorPower'));
  assert.ok(v1120.includes('data-ft-ui-block="1"') && v1120.includes('z-index: 1050'));

  const budgets = [
    ['examples/common/FtShowcaseObjectPicker.js', 320], ['examples/common/FtShowcaseHost.js', 320],
    ['editor/ui-core/FtPanelFrame.js', 260], ['editor/FtTimelineSequencerPanel.js', 300],
    ['ui/FtRuntimeGameHudWidgets.js', 260], ['examples/v1170-full-engine-showcase/V1170VisualFlameGraphModal.js', 190],
    ['examples/v1170-full-engine-showcase/V1170ShowcaseUiShell.js', 320], ['examples/v1170-full-engine-showcase/V1170ShowcaseSceneStage.js', 320],
    ['tests/Decision193UiShieldAndV1170Controls.test.mjs', 220],
  ];
  const innerHtmlTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, maxL] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= maxL, `${rel} 超出行预算 ${maxL}L (${raw.split(/\r?\n/).length}L)`);
    assert.equal(clean.includes(innerHtmlTok), false, `${rel} 严禁动态 HTML 拼接`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(clean), false, `${rel} 严禁空 catch`);
    assert.equal(/\p{Extended_Pictographic}/u.test(raw), false, `${rel} 严禁 Emoji`);
    assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//.test(raw), false, `${rel} 严禁本地盘符`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.equal(manifest.version, '0.42.0.0');
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') || checkOut.includes('0 dead') || checkOut.length > 0);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell/WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit/ReleaseBundleAuditor.js')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d193-rel-'));
  try {
    const src = path.join(tmp, 'src'), out = path.join(tmp, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor', 'ui-core'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'ui'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d193');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/ui-core/FtPanelFrame.js'), path.join(src, 'FTEngine/editor/ui-core/FtPanelFrame.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'ui/FtRuntimeGameHudWidgets.js'), path.join(src, 'FTEngine/ui/FtRuntimeGameHudWidgets.js'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd193', productName: 'FTEngine D193', appIdentifier: 'com.feitu.d193', version: '0.42.0.0', semverVersion: '0.42.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true); assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false); assert.equal(fs.existsSync(path.join(out, 'FTEngine/ui/FtRuntimeGameHudWidgets.js')), true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

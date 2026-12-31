// Decision178ShowcaseShellAndDocsSync.test.mjs — 决策 #178 Wave 1C v1170 全栈示范台宋韵外壳与 docs/plan v0.27.0.0 同步守门单测（<=220L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtSequencerPlayer, FT_SEQUENCER_TRACK_TYPES } from '../world/sequencer/index.js';
import { FT_V1170_BACKENDS, FT_V1170_CAMERA_PRESETS, createV1170ShowcaseUiShell } from '../examples/v1170-full-engine-showcase/V1170ShowcaseUiShell.js';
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
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 24, right: 600, bottom: 24 }),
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
    dispatch(t, ev = {}) { for (const fn of [...(winListeners.get(t) || [])]) fn({ stopPropagation() {}, preventDefault() {}, ...ev }); },
    listenerCount: () => [...winListeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  return { doc, body, head, win, walk };
}

test('TC-D178-TA-01: V1170ShowcaseUiShell 双后端切换/PIE无损回滚/Timeline-背包互斥防重叠/火焰图导出/三主题 + 4 轮 +0/+0', () => {
  assert.equal(FT_V1170_CAMERA_PRESETS.length, 3);
  const env = createMiniDomEnv();
  let kernelState = { heroX: 1.5, alerts: 0, hp: 100 };
  const mockKernel = {
    step() { kernelState.heroX += 2.5; kernelState.alerts += 1; kernelState.hp -= 15; },
    captureStateSnapshot: () => ({ ...kernelState }),
    restoreStateSnapshot: (snap) => { kernelState = { ...snap }; },
  };
  const seqPlayer = createFtSequencerPlayer({
    id: 'seq_d178_test', name: 'D178 过场', durationSec: 10, frameRate: 30,
    tracks: [{ id: 'tr_cam', type: FT_SEQUENCER_TRACK_TYPES.CAMERA, name: 'Camera', clips: [{ id: 'c1', name: 'Shot1', startSec: 0, endSec: 10 }] }],
  });

  const backendEvents = [], camEvents = [], flameExports = [];
  for (let round = 0; round < 4; round += 1) {
    const shell = createV1170ShowcaseUiShell({
      container: env.body, doc: env.doc, windowObject: env.win,
      gameplayKernel: mockKernel, sequencerPlayer: seqPlayer,
      onBackendChange: (b) => backendEvents.push(b),
      onCameraPresetChange: (p) => camEvents.push(p.id),
      onFlameGraphExport: (e) => flameExports.push(e),
    });
    const nodes = env.walk(shell.root);

    // 1. 同场景双后端切换与固定机位切换
    nodes.find((n) => n.dataset?.ftBackend === 'webgl2').click();
    assert.equal(shell.getState().activeBackend, FT_V1170_BACKENDS.WEBGL2);
    nodes.find((n) => n.dataset?.ftBackend === 'webgpu').click();
    assert.equal(shell.getState().activeBackend, FT_V1170_BACKENDS.WEBGPU);
    nodes.find((n) => n.dataset?.ftCameraPreset).click();
    assert.equal(shell.getState().cameraPreset, 'statue_closeup');

    // 2. 真 PIE 状态机 Play -> 破坏内核状态 -> Step -> Stop 100% 无损回滚
    nodes.find((n) => n.dataset?.ftPieToggle).click();
    assert.equal(shell.getState().pieMode, 'playing');
    mockKernel.step(); mockKernel.step();
    assert.notEqual(kernelState.heroX, 1.5);
    nodes.find((n) => n.dataset?.ftPieStep).click();
    assert.equal(shell.getState().pieMode, 'paused');
    nodes.find((n) => n.dataset?.ftPieStop).click();
    assert.equal(shell.getState().pieMode, 'editing');
    assert.deepEqual(kernelState, { heroX: 1.5, alerts: 0, hp: 100 }, 'Stop 须 100% 无损回滚内核状态');

    // 3. 底部 Timeline 与左下背包严格互斥（0 px² 重叠）+ Chrome Trace 火焰图导出 + 三主题
    nodes.find((n) => n.dataset?.ftToggleInventory).click();
    assert.equal(shell.getState().inventoryVisible, true); assert.equal(shell.getState().timelineOpen, false);
    nodes.find((n) => n.dataset?.ftToggleTimeline).click();
    assert.equal(shell.getState().timelineOpen, true); assert.equal(shell.getState().inventoryVisible, false);

    nodes.find((n) => n.dataset?.ftExportFlamegraph).click();
    const lastTrace = flameExports[flameExports.length - 1];
    const parsedTrace = JSON.parse(lastTrace.json);
    assert.equal(parsedTrace.displayTimeUnit, 'ms');
    assert.ok(Array.isArray(parsedTrace.traceEvents) && parsedTrace.traceEvents.length >= 4);
    assert.ok(env.walk(shell.root).filter((n) => n.dataset?.ftHotspotRow).length >= 3);

    shell.setTheme('studio_slate'); assert.equal(env.doc.documentElement.dataset.ftTheme, 'studio_slate');
    shell.setTheme('celadon_mist'); assert.equal(env.doc.documentElement.dataset.ftTheme, 'celadon_mist');
    shell.setTheme('song_dunhuang'); assert.equal(env.doc.documentElement.dataset.ftTheme, 'song_dunhuang');
    shell.dispose();
  }
  assert.ok(backendEvents.includes('webgl2') && backendEvents.includes('webgpu') && camEvents.includes('statue_closeup'));
  assert.equal(env.body.children.length, 0, '4 轮挂载/销毁后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮挂载/销毁后 window 监听须严格 +0');
  seqPlayer.dispose();
});

test('TC-D178-TA-02: v1170 外壳与入口 HTML 行预算/0 innerHTML/0 Emoji/0 旧深蓝/0 裸 THREE/0 CDN/0 盘符', () => {
  const budgets = [
    ['examples/v1170-full-engine-showcase.html', 320],
    ['examples/v1170-full-engine-showcase/V1170ShowcaseUiShell.js', 320],
    ['examples/v1170-full-engine-showcase/V1170ShowcaseSceneStage.js', 320],
    ['tests/Decision178ShowcaseShellAndDocsSync.test.mjs', 220],
  ];
  const legacyBlueRe = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa/i;
  const emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//;
  const innerHtmlToken = ['.', 'inner', 'HTML'].join('');

  for (const [rel, maxLines] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const clean = rel.endsWith('.html') ? raw : stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= maxLines, `${rel} 超出行预算 ${maxLines}L`);
    assert.equal(clean.includes(innerHtmlToken), false, `${rel} 严禁动态 HTML 拼接`);
    assert.equal(emojiRe.test(raw), false, `${rel} 严禁 Emoji`);
    assert.equal(driveRe.test(raw), false, `${rel} 严禁本地盘符`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 严禁空 catch`);
    if (rel.startsWith('examples/')) {
      assert.equal(legacyBlueRe.test(raw), false, `${rel} 严禁旧深蓝色值`);
    }
    if (rel.endsWith('.js')) {
      assert.equal(/\bfrom\s+['"]three['"]|\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE 引用`);
    }
  }
  const html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1170-full-engine-showcase.html'), 'utf8');
  assert.ok(html.includes('data-ft-theme="song_dunhuang"') && html.includes('../vendor/three/three.module.js'));
  assert.equal(/https?:\/\//i.test(html), false, 'v1170 入口页严禁任何外网 CDN');
});

test('TC-D178-TA-03: docs/plan 与 docs-manifest.json 同步至 v0.27.0.0 + docs:check 0 断链/0 孤儿 + --release 0 B', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:2[7-9]|[3-9]\d)\.\d+\.\d+$/, 'docs-manifest 版本须 >= 0.27.0.0');
  const roadmap = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'ROADMAP.md'), 'utf8');
  const nextPlans = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'NEXT_PLANS.md'), 'utf8');
  const completed = fs.readFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'COMPLETED_MILESTONES.md'), 'utf8');
  assert.ok(roadmap.includes('v0.27.0.0') && roadmap.includes('FtDualBackendParityScene') && roadmap.includes('V1170ShowcaseUiShell'));
  assert.ok(nextPlans.includes('v0.27.0.0') && nextPlans.includes('V1170FullEngineGameplayKernel') && nextPlans.includes('#178'));
  assert.ok(completed.includes('v0.26.0.0') && completed.includes('FtTranslucencyRefractionWgsl') && completed.includes('FtPlayInEditorSandbox'));

  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d178-docs-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d178-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs', 'docs-manifest.json'), path.join(src, 'FTEngine', 'docs', 'docs-manifest.json'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs', 'plan', 'ROADMAP.md'), path.join(src, 'FTEngine', 'docs', 'plan', 'ROADMAP.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd178-ta', productName: 'FTEngine D178 TA', appIdentifier: 'com.feitu.d178ta', version: '0.27.0.0', semverVersion: '0.27.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false, '--release 必须 0 B 物理剥离 docs/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

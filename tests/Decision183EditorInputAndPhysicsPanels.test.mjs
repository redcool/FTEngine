// Decision183EditorInputAndPhysicsPanels.test.mjs — 决策 #183 Wave 1C 四端输入/Agent 试玩面板与粒子物理双端调试面板守门单测（<=200L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import { createFtParticlePhysicsStepper } from '../foundation/physics-core/FtParticlePhysicsStepper.js';
import {
  FT_INPUT_ACCESSIBILITY_DEFAULTS, FT_INPUT_DEVICE_DEFS, FT_INPUT_DEBUG_SNAPSHOT_SCHEMA,
  createFtInputAndAgentPlaytestPanel,
} from '../editor/FtInputAndAgentPlaytestPanel.js';
import {
  FT_PARTICLE_INSPECTOR_BACKENDS, FT_PARTICLE_INSPECTOR_DEFAULTS,
  createFtParticlePhysicsInspectorPanel,
} from '../editor/FtParticlePhysicsInspectorPanel.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMiniDomEnv() {
  const winListeners = new Map();
  const makeNode = (tag) => {
    const cls = new Set(), listeners = new Map(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), id: '', type: '', value: '', title: '', textContent: '', disabled: false,
      style: {}, dataset: {}, children: [], parentNode: null, get firstChild() { return this.children[0] || null; },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); },
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, f) => (f === undefined ? (cls.has(c) ? (cls.delete(c), false) : (cls.add(c), true)) : (f ? (cls.add(c), true) : (cls.delete(c), false))) },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute: (k) => attrs.get(k) ?? null,
      appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      replaceChildren(...items) { for (const c of this.children.splice(0)) c.parentNode = null; for (const it of items) this.appendChild(it); },
      remove() { this.parentNode?.removeChild(this); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatch(t, ev = {}) { for (const fn of [...(listeners.get(t) || [])]) fn({ target: this, stopPropagation() {}, preventDefault() {}, ...ev }); },
      click() { if (!this.disabled) this.dispatch('click'); },
    };
  };
  const head = makeNode('head'), body = makeNode('body'), html = makeNode('html');
  const doc = {
    head, body, documentElement: html,
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null, remove() {} }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  head.ownerDocument = doc; body.ownerDocument = doc; html.ownerDocument = doc;
  const win = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    listenerCount: () => [...winListeners.values()].reduce((s, set) => s + set.size, 0),
  };
  const walk = (root, out = []) => { if (!root) return out; out.push(root); for (const c of root.children || []) walk(c, out); return out; };
  const textOf = (root) => walk(root).map((n) => n.textContent || '').join('');
  return { doc, body, head, win, walk, textOf };
}

test('TC-D183-TA-01: FtInputAndAgentPlaytestPanel 四端监视/无障碍/录制回放/Agent 试玩/人类接管/三主题 + 4 轮 +0/+0', () => {
  assert.equal(FT_INPUT_DEBUG_SNAPSHOT_SCHEMA, 'ft.input.playtest-snapshot/v1');
  assert.equal(FT_INPUT_DEVICE_DEFS.length, 4);
  const env = createMiniDomEnv();

  for (let round = 0; round < 4; round += 1) {
    const events = [];
    const accProfiles = [];
    const mockProvider = {
      startRecording: () => events.push('rec_start'),
      stopRecording: () => { events.push('rec_stop'); return { frames: [{ f: 0 }, { f: 1 }, { f: 2 }] }; },
      startReplay: () => events.push('replay_start'),
      enqueueScript: (steps) => events.push(`script:${steps.length}`),
      notifyHumanInput: () => events.push('human_yield'),
    };
    const panel = createFtInputAndAgentPlaytestPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true,
      inputManager: { setAccessibilityProfile: (p) => accProfiles.push(p) },
      playtestProvider: mockProvider,
    });
    assert.equal(panel.root.dataset.ftPanelFrame, '1');
    panel.updateSnapshot({ activeDevice: 'gamepad', moveX: 0.8, moveY: -0.4, lookX: 0.25, lookY: 0.5, actions: { Attack: true, Sprint: true } });
    assert.equal(env.walk(panel.root).find((n) => n.dataset?.ftInputDevice === 'gamepad').dataset.ftActive, '1');
    assert.equal(env.walk(panel.root).find((n) => n.dataset?.ftInputAction === 'Attack').dataset.ftPressed, '1');

    // 无障碍开关 + 灵敏度无截断输入 & 金亮 ↺ 复原
    env.walk(panel.root).find((n) => n.dataset?.ftAccInvertY === '1').click();
    env.walk(panel.root).find((n) => n.dataset?.ftAccToggleSprint === '1').click();
    const lookNum = env.walk(panel.root).find((n) => n.dataset?.ftInspNumber === 'lookSensitivity');
    lookNum.value = '4.2'; lookNum.dispatch('input');
    assert.deepEqual(panel.getState().accessibility, { invertY: true, toggleSprint: true, lookSensitivity: 4.2, adsSensitivity: 0.7 });
    env.walk(panel.root).find((n) => n.dataset?.ftInspReset === 'lookSensitivity').click();
    assert.equal(panel.getState().accessibility.lookSensitivity, FT_INPUT_ACCESSIBILITY_DEFAULTS.lookSensitivity);
    assert.ok(accProfiles.length >= 3);

    // 录制 -> 停止 -> 确定性回放 -> 运行 Agent 脚本 -> 人类接管
    env.walk(panel.root).find((n) => n.dataset?.ftBtnRecord === '1').click();
    assert.equal(panel.getState().snapshot.recording, true);
    env.walk(panel.root).find((n) => n.dataset?.ftBtnStop === '1').click();
    assert.equal(panel.getState().snapshot.recordedFrames, 3);
    env.walk(panel.root).find((n) => n.dataset?.ftBtnReplay === '1').click();
    assert.equal(panel.getState().snapshot.replaying, true);
    env.walk(panel.root).find((n) => n.dataset?.ftBtnRunAgent === '1').click();
    assert.equal(panel.getState().snapshot.activeDevice, 'agent_playtest');
    env.walk(panel.root).find((n) => n.dataset?.ftBtnHumanTakeover === '1').click();
    assert.equal(panel.getState().snapshot.humanTakeover, true);
    assert.ok(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftHumanTakeover === '1')).includes('人类已接管'));
    assert.ok(events.includes('rec_start') && events.includes('replay_start') && events.includes('human_yield'));

    for (const themeId of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(themeId, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, themeId);
    }
    panel.dispose();
  }
  assert.equal(env.body.children.length, 0); assert.equal(env.win.listenerCount(), 0);
});

test('TC-D183-TA-02: FtParticlePhysicsInspectorPanel 直连真实步进器热切后端 + 四态统计/滑块复位 + 4 轮 +0/+0', () => {
  const env = createMiniDomEnv();
  for (let round = 0; round < 4; round += 1) {
    const stepper = createFtParticlePhysicsStepper({ capacity: 64, substeps: 4 });
    stepper.addParticle({ x: 0, y: 2, z: 0 }); stepper.addParticle({ x: 0.5, y: 2, z: 0 });
    const switches = [], paramLogs = [];
    const panel = createFtParticlePhysicsInspectorPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true, physicsStepper: stepper,
      onBackendChange: (bk) => switches.push(bk), onParamsChange: (ev) => paramLogs.push(ev),
    });
    panel.updateSnapshot({ activeBackend: 'webgpu_compute', particleCount: 2048, rigidClusterCount: 16, softBodyCount: 4, clothCount: 2, fluidParticleCount: 512, stepMs: 0.44, parityMaxError: 1.2e-5 });
    assert.ok(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftPpiRigid === '1')).includes('16'));
    assert.ok(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftPpiSoftCloth === '1')).includes('4 柔'));

    env.walk(panel.root).find((n) => n.dataset?.segValue === FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB).click();
    assert.equal(panel.getState().backend, FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB);
    env.walk(panel.root).find((n) => n.dataset?.segValue === FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE).click();
    assert.deepEqual(switches, [FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB, FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE]);

    const dampNum = env.walk(panel.root).find((n) => n.dataset?.ftInspNumber === 'buoyancyDamping');
    dampNum.value = '4.8'; dampNum.dispatch('input');
    assert.equal(panel.getState().params.buoyancyDamping, 4.8);
    env.walk(panel.root).find((n) => n.dataset?.ftInspReset === 'buoyancyDamping').click();
    assert.equal(panel.getState().params.buoyancyDamping, FT_PARTICLE_INSPECTOR_DEFAULTS.buoyancyDamping);
    env.walk(panel.root).find((n) => n.dataset?.ftPpiStepOnce === '1').click();
    assert.ok(paramLogs.length >= 2);
    panel.dispose(); stepper.dispose();
  }
  assert.equal(env.body.children.length, 0); assert.equal(env.win.listenerCount(), 0);
});

test('TC-D183-TA-03: 行预算 / 全库 editor 0 innerHTML / 0 旧深蓝 / 0 Emoji / 0 裸 THREE / 0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [
    ['editor/FtInputAndAgentPlaytestPanel.js', 280],
    ['editor/FtParticlePhysicsInspectorPanel.js', 280],
    ['tests/Decision183EditorInputAndPhysicsPanels.test.mjs', 200],
  ];
  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of budgets) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8'), clean = stripJsComments(raw);
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超出行预算 ${cap}L`);
    assert.equal(clean.includes(innerTok), false, `${rel} 严禁动态 HTML 注入`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false, `${rel} 严禁空 catch`);
    assert.equal(drive.test(raw), false, `${rel} 严禁盘符`);
    if (rel.startsWith('editor/')) {
      assert.equal(legacyBlue.test(raw), false, `${rel} 严禁旧深蓝`);
      assert.equal(emoji.test(raw), false, `${rel} 严禁 Emoji`);
      assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${rel} 严禁裸 THREE.*`);
    }
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d183-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d183-v032');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtInputAndAgentPlaytestPanel.js'), path.join(src, 'FTEngine/editor/FtInputAndAgentPlaytestPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtParticlePhysicsInspectorPanel.js'), path.join(src, 'FTEngine/editor/FtParticlePhysicsInspectorPanel.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd183-ta', productName: 'FTEngine D183', appIdentifier: 'com.feitu.d183', version: '0.32.0.0', semverVersion: '0.32.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

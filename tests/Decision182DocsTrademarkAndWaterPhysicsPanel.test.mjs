// Decision182DocsTrademarkAndWaterPhysicsPanel.test.mjs — 决策 #182 Wave 1C 文档商标正名 FT-GPU-Particle 与水体物理/双端步进面板守门单测（<=200L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyFtUiTheme } from '../editor/ui-core/FtUiTokens.js';
import {
  FT_PHYSICS_STEPPER_BACKENDS, FT_PHYSICS_STEPPER_STATS_SCHEMA, FT_WATER_PHYSICS_PANEL_DEFAULTS,
  createFtWaterAndPhysicsStepperPanel,
} from '../editor/FtWaterAndPhysicsStepperPanel.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');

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

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
}

test('TC-D182-TA-01: docs/ 全量 0 外部商标词残留并正名 FT-GPU-Particle + docs:check 0 断链/0 孤儿/0 盘符', () => {
  const docsDir = path.join(ENGINE_ROOT, 'docs');
  const hits = [];
  for (const fp of walkFiles(docsDir)) {
    if (!/\.(?:md|json|txt)$/i.test(fp)) continue;
    if (LEGACY_TRADEMARK_RE.test(fs.readFileSync(fp, 'utf8'))) hits.push(path.relative(ENGINE_ROOT, fp));
  }
  assert.deepEqual(hits, [], `docs/ 严禁残留旧外部粒子商标词: ${hits.join(', ')}`);
  for (const rel of ['docs/plan/ROADMAP.md', 'docs/plan/COMPLETED_MILESTONES.md', 'docs/editor/FTEditor产品级全功能架构规划方案.md']) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(txt.includes('FT-GPU-Particle') && txt.includes('ft-gpu-particle'), `${rel} 应正名为 FT-GPU-Particle (ft-gpu-particle)`);
  }
  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D182-TA-02: FtWaterAndPhysicsStepperPanel 水体双开关/UE 无截断滑块/双端步进热切/三主题 + 4 轮 +0/+0', () => {
  assert.equal(FT_PHYSICS_STEPPER_STATS_SCHEMA, 'ft.physics.stepper-stats/v1');
  assert.equal(FT_WATER_PHYSICS_PANEL_DEFAULTS.buoyancyScale, 1.0);
  const env = createMiniDomEnv();

  for (let round = 0; round < 4; round += 1) {
    let interOn = true, physOn = true, activeBackend = FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE;
    const paramEvents = [], backendEvents = [];
    const mockWater = {
      isInteractionEnabled: () => interOn, setInteractionEnabled: (v) => { interOn = Boolean(v); },
      isWaterPhysicsEnabled: () => physOn, setWaterPhysicsEnabled: (v) => { physOn = Boolean(v); },
      setWaterPhysicsParams: (p) => paramEvents.push(p),
      getWaterPhysicsStats: () => ({ floatingBodyCount: 3, activeRippleCount: interOn ? 6 : 0, physicsStepMs: physOn ? 0.34 : 0 }),
    };
    const mockStepper = {
      getBackend: () => activeBackend, setBackend: (b) => { activeBackend = b; },
      getStats: () => ({ schemaVersion: FT_PHYSICS_STEPPER_STATS_SCHEMA, backend: activeBackend, particleCount: 4096, substeps: 4, stepMs: activeBackend === 'webgpu_compute' ? 0.42 : 1.35, parityMaxError: 1.8e-5 }),
    };
    const panel = createFtWaterAndPhysicsStepperPanel({
      container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true,
      waterController: mockWater, physicsStepper: mockStepper,
      onBackendChange: (bk) => backendEvents.push(bk),
      onVerifyParity: () => ({ parityMaxError: 3.2e-6, parityPassed: true }),
    });
    assert.equal(panel.root.dataset.ftPanelFrame, '1');
    assert.ok(panel.frame.collapseBtn && panel.frame.resetBtn && panel.frame.closeBtn);

    // 双开关热关/热开
    const swInter = env.walk(panel.root).find((n) => n.dataset?.ftWaterInteraction === '1');
    const swPhys = env.walk(panel.root).find((n) => n.dataset?.ftWaterPhysics === '1');
    swInter.click(); swPhys.click();
    assert.equal(interOn, false); assert.equal(physOn, false);
    assert.ok(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftWaterPhysStatus === '1')).includes('0.00 ms'));
    swInter.click(); swPhys.click();
    assert.equal(interOn, true); assert.equal(physOn, true);

    // UE 无截断自由输入（超出滑块 max=3）+ 金亮 ↺ 复原默认
    const buoyNum = env.walk(panel.root).find((n) => n.dataset?.ftInspNumber === 'buoyancyScale');
    const buoyReset = env.walk(panel.root).find((n) => n.dataset?.ftInspReset === 'buoyancyScale');
    buoyNum.value = '4.5'; buoyNum.dispatch('input');
    assert.equal(panel.getState().water.buoyancyScale, 4.5);
    assert.ok(paramEvents.some((p) => p.buoyancyScale === 4.5));
    buoyReset.click();
    assert.equal(panel.getState().water.buoyancyScale, 1.0);

    // WebGPU Compute <-> CPU WorkerJob 热切 + CPU/GPU 校验
    const cpuBtn = env.walk(panel.root).find((n) => n.dataset?.segValue === FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB);
    const gpuBtn = env.walk(panel.root).find((n) => n.dataset?.segValue === FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE);
    cpuBtn.click();
    assert.equal(activeBackend, FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB);
    assert.equal(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftStepperBackendLabel === '1')), 'CPU WorkerJob');
    env.walk(panel.root).find((n) => n.dataset?.ftWpsParityCheck === '1').click();
    assert.ok(env.textOf(env.walk(panel.root).find((n) => n.dataset?.ftStepperParity === '1')).includes('PASS'));
    gpuBtn.click();
    assert.deepEqual(backendEvents, [FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB, FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE]);

    for (const themeId of ['studio_slate', 'celadon_mist', 'song_dunhuang']) {
      applyFtUiTheme(themeId, { doc: env.doc, win: env.win, persist: false, broadcast: false });
      assert.equal(env.doc.documentElement.dataset.ftTheme, themeId);
    }
    panel.dispose();
  }
  assert.equal(env.body.children.length, 0, '4 轮后 DOM 子节点须严格 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮后 window 监听须严格 +0');
});

test('TC-D182-TA-03: 行预算 / 全库 editor 0 innerHTML / 0 旧深蓝 / 0 Emoji / 0 裸 THREE / 0 盘符 + --release 0 B 物理剥离', async () => {
  const budgets = [
    ['editor/FtWaterAndPhysicsStepperPanel.js', 280],
    ['tests/Decision182DocsTrademarkAndWaterPhysicsPanel.test.mjs', 200],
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
  const editorInnerHits = walkFiles(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fp.endsWith('.js') && stripJsComments(fs.readFileSync(fp, 'utf8')).includes(innerTok)).length;
  assert.equal(editorInnerHits, 0, 'TOTAL_EDITOR_INNERHTML 必须严格为 0');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d182-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d182-v031');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtWaterAndPhysicsStepperPanel.js'), path.join(src, 'FTEngine/editor/FtWaterAndPhysicsStepperPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/ROADMAP.md'), path.join(src, 'FTEngine/docs/plan/ROADMAP.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd182-ta', productName: 'FTEngine D182', appIdentifier: 'com.feitu.d182', version: '0.31.0.0', semverVersion: '0.31.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

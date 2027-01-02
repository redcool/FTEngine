// Decision191HighFpsStatsUiAndConstitutionDoc.test.mjs — 决策 #191 Wave 1C 单测（<=200L · 0 空 catch · 0 盘符）。
// 覆盖：1) Statistics 双面板 120/240Hz 红绿灯 + COOL/WARM/HOT 热余量 + 分屏 CSM + 4 轮 +0/+0；
//       2) v0920 默认低热预设/一键画质档 + v1160 4P 分屏共享 CSM 遥测 4 轮 +0/+0；
//       3) HIGH_FPS_LOW_THERMAL_CONSTITUTION.md 登记与 v0.40.0.0 文档同步 + docs:check 0 死链；
//       4) 行预算 + 全 editor/ 红线归零 + --release 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createFtQuickStatisticsPanel, normalizeHighFpsThermalBudget, FT_HIGH_FPS_THERMAL_SCHEMA } from '../editor/panels/FtQuickStatisticsPanel.js';
import { createV0920StatisticsPanel, formatHighFpsThermalTelemetry } from '../examples/v0920-helper/V0920StatisticsPanel.js';
import { LAYER_WORLD, FT_CAMERA_TYPES, FT_SPLIT_PRESETS, computeSplitScreenLayout, createFtRenderCameraStack } from '../rendering/camera-stack/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');
const V1160_HTML = path.join(ENGINE_ROOT, 'examples/v1160-multi-camera-stack-pip-splitscreen-demo.html');
const SELF_PATH = fileURLToPath(import.meta.url);

function makeMiniDom() {
  const winMap = new Map();
  let docRef = null;
  const mkEl = (tag) => {
    const cls = new Set(), attrs = {}, ls = new Map();
    const el = {
      tagName: String(tag).toUpperCase(), id: '', type: '', title: '', textContent: '',
      dataset: {}, children: [], parentNode: null, ownerDocument: docRef, style: { cssText: '', display: '' },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
      classList: {
        add: (...a) => a.forEach((c) => c && cls.add(c)), remove: (...a) => a.forEach((c) => cls.delete(c)),
        toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
        contains: (c) => cls.has(c),
      },
      setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { if (!c) return c; c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      append(...items) { for (const it of items) if (it) this.appendChild(it); },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(fn); },
      removeEventListener(t, fn) { ls.get(t)?.delete(fn); },
      findAll(pred, out = []) { for (const ch of this.children) { if (pred(ch)) out.push(ch); ch.findAll?.(pred, out); } return out; },
    };
    return el;
  };
  const head = mkEl('head'), body = mkEl('body'), html = mkEl('html');
  docRef = {
    documentElement: html, head, body,
    createElement: (t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createElementNS: (_ns, t) => { const n = mkEl(t); n.ownerDocument = docRef; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t), remove() {} }),
    getElementById: (id) => [...head.children, ...body.children].find((n) => n.id === id) || null,
  };
  html.ownerDocument = head.ownerDocument = body.ownerDocument = docRef;
  const win = {
    document: docRef, innerWidth: 1440, innerHeight: 810,
    addEventListener: (t, f) => { if (!winMap.has(t)) winMap.set(t, new Set()); winMap.get(t).add(f); },
    removeEventListener: (t, f) => winMap.get(t)?.delete(f),
    listenerCount: () => [...winMap.values()].reduce((s, set) => s + set.size, 0),
  };
  return { doc: docRef, win, body };
}

test('TC-D191-TA-01: Statistics 双面板 120/240Hz 红绿灯 + COOL/WARM/HOT 热余量 + 分屏 CSM + 4 轮 +0/+0', () => {
  const b240 = normalizeHighFpsThermalBudget({ targetHz: 240, p95FrameMs: 3.4, thermalState: 'COOL', headroomPct: 48, activeViewports: 1 });
  assert.equal(b240.schema, FT_HIGH_FPS_THERMAL_SCHEMA);
  assert.equal(b240.budgetStatus, 'GREEN_240');
  assert.equal(b240.thermalState, 'COOL');

  const bHot = normalizeHighFpsThermalBudget({ targetHz: 120, p95FrameMs: 18.2, thermalState: 'HOT_THROTTLE', headroomPct: 4, mitigationTier: 3, activeViewports: 4, savedCsmPasses: 3 });
  assert.equal(bHot.budgetStatus, 'RED_OVER_BUDGET');
  assert.equal(bHot.thermalState, 'HOT');
  assert.equal(bHot.savedCsmPasses, 3);

  const fmt = formatHighFpsThermalTelemetry({ thermalBudget: { targetHz: 120, p95FrameMs: 7.4, headroomPct: 18, thermalState: 'WARM', budgetStatus: 'GREEN_120', mitigationTier: 1, activeViewports: 4, savedCsmPasses: 3 } });
  assert.equal(fmt.lampLabel, '120Hz');
  assert.equal(fmt.thermalState, 'WARM');
  assert.ok(fmt.summaryText.includes('WARM') && fmt.summaryText.includes('分屏省CSM 3次'));

  const env = makeMiniDom();
  for (let r = 0; r < 4; r += 1) {
    const qp = createFtQuickStatisticsPanel({ container: env.body, doc: env.doc, windowObject: env.win, initiallyOpen: true, enableHotkeyF11: true });
    qp.update({ fps: 124, frameMs: 8.0, gpuMs: 5.1, thermalBudget: { targetHz: 120, p95FrameMs: 7.8, headroomPct: 38, thermalState: 'COOL', budgetStatus: 'GREEN_120', mitigationTier: 0, activeViewports: 4, savedCsmPasses: 3 } });
    const root = qp.getElement();
    const lamp = root.findAll((n) => n.dataset?.statBudgetLamp)[0];
    const therm = root.findAll((n) => n.dataset?.statThermalState)[0];
    const splitRow = root.findAll((n) => n.dataset?.statField === 'split_csm')[0];
    assert.equal(lamp.dataset.statBudgetLamp, 'GREEN_120');
    assert.equal(therm.dataset.statThermalState, 'COOL');
    const splitVal = splitRow?.children?.[1];
    const splitTxt = (splitVal?.textContent || '') + (splitVal?.children || []).map((c) => c.textContent || '').join('');
    assert.ok(splitRow && splitTxt.includes('省 3 次'), `分屏 CSM 行应含 省 3 次，实得=${splitTxt}`);
    qp.dispose();

    const vp = createV0920StatisticsPanel({ doc: env.doc, parent: env.body, initiallyOpen: true });
    vp.updateMetrics({ fps: 244, frameMs: 4.1, gpuMs: 2.8, thermalBudget: { targetHz: 240, frameBudgetMs: 4.16, p95FrameMs: 3.9, headroomPct: 33, thermalState: 'COOL', budgetStatus: 'GREEN_240', mitigationTier: 0 } });
    assert.equal(vp.valueEls['st-budget-lamp'].textContent, '240Hz');
    assert.equal(vp.valueEls['st-thermal-budget'].dataset.statThermalState, 'COOL');
    vp.dispose();
  }
  assert.equal(env.body.children.length, 0, '4 轮销毁后 DOM 净增须为 +0');
  assert.equal(env.win.listenerCount(), 0, '4 轮销毁后 window 监听须为 +0');
});

test('TC-D191-TA-02: v0920 默认低热预设与一键画质档 + v1160 4P 分屏共享 CSM 遥测 4 轮 +0/+0', () => {
  const v0920 = fs.readFileSync(V0920_PATH, 'utf8');
  for (const preset of ['high_fps_cool', 'esports_240hz', 'split_screen_120hz', 'balanced_quality', 'photo_ultra']) {
    assert.ok(v0920.includes(`value="${preset}"`) && v0920.includes(`${preset}:`), `v0920 须包含画质预设 ${preset}`);
  }
  assert.ok(v0920.includes("params.get('fog') : 'off'") && v0920.includes("params.get('sky') : 'off'") && v0920.includes('hizSsrOn = false'));
  assert.ok(v0920.includes('simpleDofOn = false') && v0920.includes('physicalLensOn = false') && v0920.includes("params.get('shadowSplit') !== '0'"));
  assert.ok(v0920.includes('setHighFpsQualityPreset:') && v0920.includes('getHighFpsThermalTelemetry:') && v0920.includes('getDefaultLowThermalSwitches:'));

  const v1160Html = fs.readFileSync(V1160_HTML, 'utf8');
  const v1160Rt = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/multi-camera/V1160MultiCameraRuntime.js'), 'utf8');
  assert.ok(v1160Html.includes('id="st-budget-lamp"') && v1160Html.includes('id="st-thermal-headroom"') && v1160Html.includes('getHighFpsBudget:'));
  assert.ok(v1160Rt.includes("schema: 'ft.perf.high-fps-thermal-budget/v1'") && v1160Rt.includes('sharedPrimaryCsm: true') && v1160Rt.includes('secondaryPostScale: activeVp > 1 ? 0.5 : 1.0'));

  for (let r = 0; r < 4; r += 1) {
    const layout4 = computeSplitScreenLayout({ preset: FT_SPLIT_PRESETS.P4_GRID, canvasWidth: 1280, canvasHeight: 720, gapPx: 3 });
    const stack = createFtRenderCameraStack({ shareMainLightCsm: true });
    let shadows = 0;
    const renderer = { autoClear: true, shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false }, setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {}, clear() {}, render() { if (this.shadowMap.autoUpdate || this.shadowMap.needsUpdate) { shadows += 1; this.shadowMap.needsUpdate = false; } } };
    for (let i = 0; i < layout4.slots.length; i += 1) stack.addCamera({ id: layout4.slots[i].id, type: FT_CAMERA_TYPES.BASE, camera: { aspect: 1, fov: layout4.slots[i].compensatedFovDeg, layers: { mask: LAYER_WORLD }, updateProjectionMatrix() {} }, priority: i, viewport: layout4.slots[i].viewport, cullingMask: LAYER_WORLD });
    const tel = stack.renderFrame({ renderer, scene: {}, canvasWidth: 1280, canvasHeight: 720, nowMs: 16 });
    const budget = normalizeHighFpsThermalBudget({ targetHz: 120, p95FrameMs: 6.2, activeViewports: tel.camerasRenderedThisFrame, savedCsmPasses: tel.savedShadowPassesThisFrame });
    assert.equal(tel.csmPassesThisFrame, 1); assert.equal(tel.savedShadowPassesThisFrame, 3); assert.equal(shadows, 1);
    assert.equal(budget.budgetStatus, 'GREEN_120'); assert.equal(budget.savedCsmPasses, 3);
    stack.dispose();
  }
});

test('TC-D191-TA-03: HIGH_FPS_LOW_THERMAL_CONSTITUTION.md 落盘、登记与 docs/plan 同步至 v0.40.0.0', () => {
  const driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, tmRe = new RegExp('nia' + 'gara', 'i');
  const constitution = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'), 'utf8');
  for (const kw of ['120–240Hz', 'esports_240hz', 'split_screen_120hz', 'COOL', 'WARM', 'HOT', '分屏', 'CSM', 'ft.perf.high-fps-thermal-budget/v1']) {
    assert.ok(constitution.includes(kw), `宪法文档缺少关键词 ${kw}`);
  }
  assert.equal(driveRe.test(constitution) || tmRe.test(constitution), false, '宪法文档禁盘符与外部商标词');
  const readme = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/README.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:4\d|[5-9]\d)\.\d+\.\d+$/, 'docs-manifest.json 须同步至 >= 0.40.0.0');
  assert.ok(readme.includes('HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'));
  assert.ok(manifest.documents.some((d) => d.path === 'plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'));
  for (const rel of ['docs/plan/README.md', 'docs/plan/ROADMAP.md', 'docs/plan/NEXT_PLANS.md', 'docs/plan/COMPLETED_MILESTONES.md', 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md']) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').includes('v0.40.0.0'), `${rel} 须同步至 v0.40.0.0`);
  }
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));
});

test('TC-D191-TA-04: 行预算 + 全 editor/ 红线双零归零 + --release 0 B 物理剥离', async () => {
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p); } return out; };
  const badInner = new RegExp('\\.' + 'inner' + 'HTML\\b'), blueRe = /#(?:090f1c|090e1a|111829|38bdf8|4b77f5|a78bfa|0f172a)\b/i;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, driveRe = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, tmRe = new RegExp('nia' + 'gara', 'i');
  for (const [rel, maxL] of [['editor/panels/FtQuickStatisticsPanel.js', 260], ['examples/v0920-helper/V0920StatisticsPanel.js', 240], ['examples/multi-camera/V1160MultiCameraRuntime.js', 360], ['examples/v1160-multi-camera-stack-pip-splitscreen-demo.html', 380]]) {
    assert.ok(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length <= maxL, `${rel} 超出行预算 ${maxL}`);
  }
  assert.ok(fs.readFileSync(SELF_PATH, 'utf8').split(/\r?\n/).length <= 200, '本单测不得超 200L');
  for (const f of walk(path.join(ENGINE_ROOT, 'editor'))) {
    const clean = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(badInner.test(clean), false, `${f} 禁动态 HTML`);
    if (!f.endsWith('FtUiTokens.js')) assert.equal(blueRe.test(clean), false, `${f} 禁旧深蓝`);
    assert.equal(emptyCatchRe.test(clean), false, `${f} 禁空 catch`);
    assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(clean), false, `${f} 禁裸 THREE.*`);
    assert.equal(driveRe.test(clean) || tmRe.test(clean), false, `${f} 禁盘符或外部商标词`);
  }
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell/WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit/ReleaseBundleAuditor.js')).href);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d191-ta-rel-'));
  try {
    const src = path.join(tmpRoot, 'g'), out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine/editor/panels'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine/docs/plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), 'console.log("ok");\n');
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/panels/FtQuickStatisticsPanel.js'), path.join(src, 'FTEngine/editor/panels/FtQuickStatisticsPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'), path.join(src, 'FTEngine/docs/plan/HIGH_FPS_LOW_THERMAL_CONSTITUTION.md'));
    await packageReleaseWebBundle({ projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT, shellConfig: { projectId: 'd191-ta', productName: 'FTEngine D191', appIdentifier: 'com.feitu.d191ta', version: '0.40.0.0', semverVersion: '0.40.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] } });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/editor')), false);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine/docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
});

// Decision188ZeroThreeGlobalFinaleAndDocsV037.test.mjs — 决策 #188 Wave 1C 全仓 0 裸 THREE.* 大收官 + SystemsDockKit <=230L + docs v0.37.0.0 守门单测（<=200L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createSoulsThemeController } from '../examples/souls-dark-slice/SoulsThemeConfigs.js';
import { createSoulsHeightfieldSampler } from '../examples/souls-dark-slice/SoulsHeightfieldCollision.js';
import { buildProceduralCharacterRig, buildProceduralLandmarkFallbacks, buildProceduralTerrainMesh, createAtmosphericSkyDome } from '../examples/souls-dark-slice/SoulsAtmosphereAndShaders.js';
import { computeHandPalmBindPosMeters } from '../examples/souls-dark-slice/SoulsRigAndWeaponBinder.js';
import { assembleSoulsDarkSliceScene } from '../examples/souls-dark-slice/SoulsSceneAssembler.js';
import { createSoulsVfxAndAudioDriver } from '../examples/souls-dark-slice/SoulsVfxAndAudioDriver.js';
import { mountFtEditorV034SystemsDockKit } from '../editor/FtEditorV034SystemsDockKit.js';
import { runThreeUsageAudit, scanThreeUsage, stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');
const FINAL_SIX_EXAMPLES = Object.freeze([
  'examples/gom-workbench/V1100WorkbenchRuntime.js',
  'examples/multi-camera/V1160MultiCameraRuntime.js',
  'examples/souls-dark-slice/SoulsAtmosphereAndShaders.js',
  'examples/souls-dark-slice/SoulsRigAndWeaponBinder.js',
  'examples/souls-dark-slice/SoulsSceneAssembler.js',
  'examples/souls-dark-slice/SoulsVfxAndAudioDriver.js',
]);

const walkFiles = (dir, out = []) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
};

test('TC-D188-TA-01: 历史性达成全仓 audit:three === 0 files / 0 bareImports / 0 globalRefs 且 MockDriver 4 轮 +0/+0 可跑', async () => {
  const scan = scanThreeUsage({ engineRoot: ENGINE_ROOT });
  const audit = runThreeUsageAudit({ engineRoot: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 失败: ${audit.violations.join('; ')}`);
  assert.equal(scan.totalFiles, 0, `全仓裸 THREE 文件须为 0，实得 ${scan.totalFiles}: ${Object.keys(scan.files).join(', ')}`);
  assert.equal(scan.totalBareImports, 0, `全仓裸 from "three" 导入须为 0，实得 ${scan.totalBareImports}`);
  assert.equal(scan.totalGlobalRefs, 0, `全仓裸 THREE.* 引用须为 0，实得 ${scan.totalGlobalRefs}`);
  for (const rel of FINAL_SIX_EXAMPLES) assert.equal(Boolean(scan.files[rel]), false, `${rel} 须彻底清零裸 THREE.*`);

  // 4 轮零依赖 FtMockWeb3dDriver 创建/推进/销毁闭环，验证 souls-dark-slice 全链路摆脱真实 Three.js
  for (let round = 0; round < 4; round += 1) {
    const driver = createFtMockWeb3dDriver();
    const themeCtrl = createSoulsThemeController();
    const theme = themeCtrl.getTheme();
    const hf = createSoulsHeightfieldSampler(null);
    const sky = createAtmosphericSkyDome(driver, theme);
    assert.ok(sky.mesh && sky.mat && sky.uniforms.uZenith.value);
    const terrain = buildProceduralTerrainMesh(driver, hf, {});
    const rig = buildProceduralCharacterRig(driver, round % 2 === 1, {});
    const lms = buildProceduralLandmarkFallbacks(driver, {});
    assert.ok(terrain && rig.root && rig.materials.length === 2 && lms.spire() && lms.arch() && lms.bonfire());
    assert.equal(computeHandPalmBindPosMeters(driver, null).boneIndex, -1);

    const scene = driver.createGroup(`SoulsMockScene_${round}`);
    const slice = await assembleSoulsDarkSliceScene({ backendAdapter: driver, scene, themeController: themeCtrl, forceNoCommercial: true });
    const vfx = createSoulsVfxAndAudioDriver({ backendAdapter: driver, scene, commercialAvailable: false, bonfirePos: slice.bonfirePosExact, brazierPositions: slice.brazierPositions });
    const cam = driver.createPerspectiveCamera({ fov: 60, aspect: 16 / 9, near: 0.2, far: 500 });
    vfx.applyTheme(theme);
    vfx.handleCombatEvent({ type: 'hero_swing', pos: [0, 1.2, 0], yaw: 0.2 }, theme);
    vfx.handleCombatEvent({ type: 'boss_slam', pos: [0, 0, -6] }, theme);
    const { simDt } = vfx.step(1 / 60, cam);
    slice.stepFrame(simDt, 1 / 60, cam);
    assert.ok(slice.world.objectCount > 0 && scene.children.length > 0);
    vfx.dispose();
    slice.dispose();
    themeCtrl.dispose();
    assert.equal(slice.world.objectCount, 0);
  }
});

test('TC-D188-TA-02: FtEditorV034SystemsDockKit <=230L + ResizeObserver 拉宽自动重排 + 4 轮 +0/+0 零泄漏', () => {
  const dockLines = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorV034SystemsDockKit.js'), 'utf8').split(/\r?\n/).length;
  const helperLines = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorV034SystemsDockKitHelpers.js'), 'utf8').split(/\r?\n/).length;
  assert.ok(dockLines <= 230, `FtEditorV034SystemsDockKit.js 须 <=230L，实得 ${dockLines}L`);
  assert.ok(helperLines <= 90, `FtEditorV034SystemsDockKitHelpers.js 须 <=90L，实得 ${helperLines}L`);

  let observed = 0, disconnected = 0, observerCb = null;
  class MockResizeObserver {
    constructor(cb) { observerCb = cb; }
    observe() { observed += 1; }
    disconnect() { disconnected += 1; }
  }
  const makeEl = (tag) => {
    const ls = new Map(), attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], textContent: '',
      classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, f) { if (f === undefined ? !this._s.has(c) : f) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute(k) { return attrs.get(k) ?? null; }, removeAttribute(k) { attrs.delete(k); },
      appendChild(ch) { if (ch) { ch.parentNode = el; el.children.push(ch); } return ch; },
      append(...items) { for (const it of items) if (it) el.appendChild(it); },
      removeChild(ch) { const i = el.children.indexOf(ch); if (i >= 0) el.children.splice(i, 1); return ch; },
      replaceChildren(...items) { el.children.length = 0; for (const it of items) if (it) el.appendChild(it); },
      remove() { el.parentNode?.removeChild?.(el); },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(fn); },
      removeEventListener(t, fn) { ls.get(t)?.delete(fn); },
      querySelector: () => null, querySelectorAll: () => [], contains: () => false,
      getContext: () => ({ clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, fillStyle: '', strokeStyle: '', lineWidth: 1 }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: parseFloat(el.style.width) || 336, height: 280, right: 336, bottom: 280 }),
    };
    Object.defineProperty(el, 'firstChild', { get: () => el.children[0] || null });
    return el;
  };
  for (let r = 0; r < 4; r += 1) {
    const head = makeEl('head'), body = makeEl('body'), topbar = makeEl('div');
    const doc = { head, body, documentElement: body, createElement: makeEl, createElementNS: (_ns, t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }), getElementById: () => null, querySelector: () => null, addEventListener() {}, removeEventListener() {} };
    const win = { innerWidth: 1440, innerHeight: 810, ResizeObserver: MockResizeObserver, addEventListener() {}, removeEventListener() {} };
    const kit = mountFtEditorV034SystemsDockKit({ doc, windowObject: win, parent: body, topbarContainer: topbar });
    kit.openPanel('water_stepper'); kit.openPanel('network_inspector');
    const target = kit.waterStepperPanel.root;
    observerCb?.([{ target, contentRect: { width: 336 } }]);
    observerCb?.([{ target, contentRect: { width: 460 } }]);
    const placed = kit.reflowOpenPanels({ water_stepper: 480 });
    assert.equal(placed.length, 2);
    kit.dispose();
    assert.equal(topbar.children.length, 0);
  }
  assert.equal(observed, 16);
  assert.equal(disconnected, 4);
});

test('TC-D188-TA-03: docs/plan & 明日清单同步 v0.37.0.0 + docs:check + 全仓卫生与 --release 0 B', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[7-9]|[4-9]\d)\.\d+\.\d+$/);
  const checklist = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md'), 'utf8');
  for (const kw of ['v0.37.0.0', 'audit:three === 0/0', '12→6→0', '15 轴', 'FtEditorV034SystemsDockKit <= 230L', 'v1160', 'v1110']) {
    assert.ok(checklist.includes(kw), `明日验机清单缺少关键词: ${kw}`);
  }
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));

  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of [
    ['examples/gom-workbench/V1100WorkbenchRuntime.js', 380],
    ['examples/multi-camera/V1160MultiCameraRuntime.js', 360],
    ['examples/souls-dark-slice/SoulsAtmosphereAndShaders.js', 220],
    ['examples/souls-dark-slice/SoulsRigAndWeaponBinder.js', 300],
    ['examples/souls-dark-slice/SoulsSceneAssembler.js', 420],
    ['examples/souls-dark-slice/SoulsVfxAndAudioDriver.js', 390],
    ['editor/FtEditorV034SystemsDockKit.js', 230],
    ['editor/FtEditorV034SystemsDockKitHelpers.js', 90],
    ['tests/Decision188ZeroThreeGlobalFinaleAndDocsV037.test.mjs', 200],
  ]) {
    const raw = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(raw.split(/\r?\n/).length <= cap, `${rel} 超预算 ${cap}L (实际 ${raw.split(/\r?\n/).length}L)`);
    assert.equal(stripJsComments(raw).includes(innerTok), false);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(raw), false);
    assert.equal(drive.test(raw), false);
    if (rel.startsWith('editor/')) { assert.equal(legacyBlue.test(raw), false); assert.equal(emoji.test(raw), false); }
  }
  assert.equal(walkFiles(path.join(ENGINE_ROOT, 'editor')).filter((fp) => fp.endsWith('.js') && stripJsComments(fs.readFileSync(fp, 'utf8')).includes(innerTok)).length, 0);
  assert.deepEqual(walkFiles(path.join(ENGINE_ROOT, 'docs')).filter((fp) => /\.(?:md|json|txt)$/i.test(fp) && LEGACY_TRADEMARK_RE.test(fs.readFileSync(fp, 'utf8'))), []);

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d188-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d188-v037-zero-three');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorV034SystemsDockKit.js'), path.join(src, 'FTEngine/editor/FtEditorV034SystemsDockKit.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtEditorV034SystemsDockKitHelpers.js'), path.join(src, 'FTEngine/editor/FtEditorV034SystemsDockKitHelpers.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), path.join(src, 'FTEngine/docs/docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd188-ta', productName: 'FTEngine D188', appIdentifier: 'com.feitu.d188', version: '0.37.0.0', semverVersion: '0.37.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

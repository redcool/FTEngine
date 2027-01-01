// Decision187ExamplesThreeSweepAndDocsV036.test.mjs — 决策 #187 Wave 1C 6 份旗舰示例迁 backend-adapter + 浮窗动态拉宽重排 + docs v0.36.0.0 守门单测（<=200L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createFtShowcaseObjectPicker } from '../examples/common/FtShowcaseObjectPicker.js';
import { buildWater2BenchmarkEnvironment } from '../examples/water2-benchmark/Water2BenchmarkScene.js';
import { createSrpPlazaEnvironment, createSrpStatueVariantMaterials } from '../examples/srp-statues/SrpStatuesShaderMaterials.js';
import { computeRectOverlapArea, reflowStaggeredWindows } from '../editor/FtFloatingWindowStaggerLayout.js';
import { runThreeUsageAudit, scanThreeUsage, stripJsComments } from '../tools/audit-three-usage.mjs';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const LEGACY_TRADEMARK_RE = new RegExp(['nia', 'gara'].join(''), 'i');
const MIGRATED_EXAMPLES = Object.freeze([
  'examples/common/FtShowcaseObjectPicker.js',
  'examples/water2-benchmark/Water2BenchmarkScene.js',
  'examples/srp-statues/SrpStatuesDemoRuntime.js',
  'examples/srp-statues/SrpStatuesShaderMaterials.js',
  'examples/build-debug-workbench/V1140SceneAndProbe.js',
  'examples/async-streaming/V1150StreamingDemoRuntime.js',
]);

const walkFiles = (dir, out = []) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out); else out.push(full);
  }
  return out;
};

test('TC-D187-TA-01: 6 份旗舰示例 0 裸 THREE.*（audit:three 12→<=6 / <=230 refs）且 FtMockWeb3dDriver 零依赖可跑 4 轮 +0/+0', () => {
  const scan = scanThreeUsage({ engineRoot: ENGINE_ROOT });
  const audit = runThreeUsageAudit({ engineRoot: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 失败: ${audit.violations.join('; ')}`);
  assert.ok(scan.totalFiles <= 6, `全仓裸 THREE 文件须 <= 6，实得 ${scan.totalFiles}: ${Object.keys(scan.files).join(', ')}`);
  assert.ok(scan.totalGlobalRefs <= 230, `全仓裸 THREE 引用须 <= 230，实得 ${scan.totalGlobalRefs}`);
  assert.deepEqual(Object.keys(scan.files).filter((r) => r.startsWith('editor/')), [], 'editor/ 须保持 0 裸 THREE.*');
  for (const rel of MIGRATED_EXAMPLES) {
    assert.equal(Boolean(scan.files[rel]), false, `${rel} 必须彻底清零裸 THREE.* 与裸 from "three"`);
  }

  for (let round = 0; round < 4; round += 1) {
    const driver = createFtMockWeb3dDriver();
    const scene = driver.createGroup('WaterScene');
    const waterEnv = buildWater2BenchmarkEnvironment(driver, scene, [0.4, 0.7, 0.5]);
    assert.ok(waterEnv.seabedMesh && waterEnv.cutawayRockGroup && waterEnv.islandGroup && scene.children.length >= 6);
    waterEnv.setCutawayClipEnabled(false); waterEnv.setCutawayClipEnabled(true);

    const srpScene = driver.createGroup('SrpScene');
    const mats = createSrpStatueVariantMaterials(driver);
    assert.equal(mats.length, 6, '须构建 6 变体材质');
    const plaza = createSrpPlazaEnvironment(driver, srpScene);
    assert.ok(plaza.skyMesh && plaza.floorMesh && srpScene.children.length === 2);
    plaza.dispose();

    const picker = createFtShowcaseObjectPicker({
      backendAdapter: driver, mountOverlay: false,
      getPickables: () => [{ id: 'box1', name: 'Box', position: [0, 0, -5], radius: 1.2 }],
      getCameraBasis: () => ({ position: [0, 0, 0], forward: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], fovDeg: 55 }),
    });
    const hit = picker.pickByRay([0, 0, 0], [0, 0, -1]);
    assert.equal(hit?.id, 'box1');
    picker.dispose();
  }
});

test('TC-D187-TA-02: reflowStaggeredWindows 动态实测拉宽自动推挤/换列，保持与顶部视口胶囊及相邻窗严格 0 px² 重叠', () => {
  const overlayRect = { left: 302, top: 56, right: 1088, bottom: 113, width: 786, height: 57 };
  const topbarRect = { left: 0, top: 0, right: 1440, bottom: 46, width: 1440, height: 46 };
  const safe1440 = { vw: 1440, vh: 810, marginPx: 8, topSafeY: 52, belowOverlayTopY: 123, bottomSafeLimitY: 802, overlayRect };

  // 场景 A：用户将第 1 窗手拖拉宽至 580px，其余 3 窗自动右推/换行且全 0 px² 重叠
  const placedA = reflowStaggeredWindows([
    { key: 'input_playtest', width: 580, height: 300 },
    { key: 'network_inspector', width: 332, height: 300 },
    { key: 'water_stepper', width: 340, height: 300 },
    { key: 'particle_physics', width: 334, height: 300 },
  ], safe1440);
  assert.equal(placedA.length, 4);
  assert.equal(placedA[0].width, 580);
  assert.ok(placedA.some((p) => p.rowIndex >= 1), '拉宽超单行总宽时须自动换行/换列');
  for (let i = 0; i < placedA.length; i += 1) {
    assert.equal(computeRectOverlapArea(placedA[i], overlayRect), 0, `${placedA[i].key} 严禁重叠 #vp-overlay`);
    assert.equal(computeRectOverlapArea(placedA[i], topbarRect), 0, `${placedA[i].key} 严禁重叠 #topbar`);
    assert.ok(placedA[i].left >= 8 && placedA[i].right <= 1432 && placedA[i].top >= 123 && placedA[i].bottom <= 802);
    for (let j = i + 1; j < placedA.length; j += 1) {
      assert.equal(computeRectOverlapArea(placedA[i], placedA[j]), 0, `${placedA[i].key} 与 ${placedA[j].key} 必须严格 0 px² 重叠`);
    }
  }

  // 场景 B：双窗均拉宽至 680px 且高 500px，纵向受限时自动压缩行高保持严格 0 px² 重叠与不溢底
  const placedB = reflowStaggeredWindows([
    { key: 'w0', width: 680, height: 500 }, { key: 'w1', width: 680, height: 500 },
    { key: 'w2', width: 340, height: 500 }, { key: 'w3', width: 334, height: 500 },
  ], safe1440);
  for (let i = 0; i < placedB.length; i += 1) {
    assert.equal(computeRectOverlapArea(placedB[i], overlayRect), 0);
    assert.ok(placedB[i].bottom <= 802, `${placedB[i].key} 严禁溢出底部安全区`);
    for (let j = i + 1; j < placedB.length; j += 1) assert.equal(computeRectOverlapArea(placedB[i], placedB[j]), 0);
  }

  // 场景 C：窄屏 1024×720 + apply:true 直写 DOM 样式
  const roots = [0, 1, 2].map(() => ({ style: {} }));
  const placedC = reflowStaggeredWindows(
    roots.map((root, i) => ({ key: `n${i}`, root, width: i === 0 ? 540 : 340, height: 280 })),
    { vw: 1024, vh: 720, marginPx: 8, overlayRect: { left: 260, top: 56, right: 720, bottom: 120, width: 460, height: 64 } },
    { apply: true },
  );
  assert.equal(roots[0].style.width, '540px');
  for (let i = 0; i < placedC.length; i += 1) {
    for (let j = i + 1; j < placedC.length; j += 1) assert.equal(computeRectOverlapArea(placedC[i], placedC[j]), 0);
  }
  assert.deepEqual(reflowStaggeredWindows([], safe1440), []);
});

test('TC-D187-TA-03: docs/plan & 明日清单同步 v0.36.0.0（物理 5/5 全齐）+ docs:check + 卫生与 --release 0 B', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), 'utf8'));
  assert.match(String(manifest.version || ''), /^0\.(?:3[6-9]|[4-9]\d)\.\d+\.\d+$/);
  const physPlan = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/PHYSICS_PARTICLE_ENGINE_PLAN.md'), 'utf8');
  assert.ok(physPlan.includes('FtRigidBodyStackingSolver') && physPlan.includes('5/5'));
  const checklist = fs.readFileSync(path.join(ENGINE_ROOT, 'docs/plan/TOMORROW_HUMAN_TEST_CHECKLIST.md'), 'utf8');
  for (const kw of ['v0.36.0.0', 'FtRigidBodyStackingSolver', 'reflowStaggeredWindows', 'RFC 6455', '12→6', '0 px²']) {
    assert.ok(checklist.includes(kw), `明日验机清单缺少关键词: ${kw}`);
  }
  const out = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools/build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(out.includes('PASS') && out.includes('断链: 0') && out.includes('盘符泄漏: 0'));

  const legacyBlue = /#111829|#090e1a|#0b111e|#0f172a|#4b77f5|#a78bfa|#38bdf8/i, emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const drive = /(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//, innerTok = ['.', 'inner', 'HTML'].join('');
  for (const [rel, cap] of [
    ['examples/common/FtShowcaseObjectPicker.js', 320],
    ['examples/water2-benchmark/Water2BenchmarkScene.js', 260],
    ['examples/srp-statues/SrpStatuesShaderMaterials.js', 270],
    ['examples/srp-statues/SrpStatuesDemoRuntime.js', 310],
    ['examples/build-debug-workbench/V1140SceneAndProbe.js', 360],
    ['examples/async-streaming/V1150StreamingDemoRuntime.js', 340],
    ['editor/FtFloatingWindowStaggerLayout.js', 140],
    ['tests/Decision187ExamplesThreeSweepAndDocsV036.test.mjs', 200],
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
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d187-ta-rel-'));
  try {
    const src = path.join(staging, 'game'), dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'plan'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d187-v036');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor/FtFloatingWindowStaggerLayout.js'), path.join(src, 'FTEngine/editor/FtFloatingWindowStaggerLayout.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'docs/docs-manifest.json'), path.join(src, 'FTEngine/docs/docs-manifest.json'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd187-ta', productName: 'FTEngine D187', appIdentifier: 'com.feitu.d187', version: '0.36.0.0', semverVersion: '0.36.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false);
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
});

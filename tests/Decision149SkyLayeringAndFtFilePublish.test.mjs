// Decision149SkyLayeringAndFtFilePublish.test.mjs — 决策 #149 Wave 1 回归门禁（Sky1 基础天空盒 + SkyLUT 细节叠加中低端默认关 + FT→文件→发布/远程Debugger 懒加载与 Release 0 B 剥离）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  FT_SKY_LUT_DETAIL_DEFAULTS,
  blendSky1WithLutDetailCpu,
  WGSL_FT_SKY_LUT_DETAIL_BLEND_SNIPPET,
  createWebGpuAtmosphereCompositePass,
} from '../foundation/atmosphere/index.js';
import { createFtConfigRegistry } from '../foundation/config-system/index.js';
import { FT_QUALITY_PRESETS, createFtQualitySettings } from '../foundation/quality-settings/index.js';
import { QUALITY_PRESET_MATRIX } from '../quality/QualityPresetMatrix.js';
import { DEFAULT_QUALITY_PRESET_MATRIX, QUALITY_TIERS } from '../quality/QualityContracts.js';
import { createFtEditorMenuRegistry } from '../editor/FtEditorMenuRegistry.js';
import {
  FT_EDITOR_LAUNCHER_ITEM_IDS,
  createFtEditorPublishAndDebugLauncher,
  mountFtEditorMenuWithPublishLauncher,
} from '../editor/FtEditorPublishAndDebugLauncher.js';
import { POST_PROCESS_EFFECT_SPECS } from '../editor/FtPostProcessInspectorView.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOOLS_ROOT = path.resolve(ROOT, '..', 'FTCommonTools');

function createMockWebGpuDevice() {
  let buffers = 0, textures = 0, bindGroups = 0, wgslSrc = '';
  const device = {
    createBuffer(desc) { buffers += 1; return { size: desc.size, destroy() { buffers -= 1; } }; },
    createTexture(desc) { textures += 1; return { desc, createView() { return { _v: 1 }; }, destroy() { textures -= 1; } }; },
    createSampler() { return { _s: 1 }; },
    createShaderModule({ code }) { wgslSrc += `\n${code}`; return { code }; },
    createBindGroupLayout() { return { _bgl: 1 }; },
    createPipelineLayout() { return { _pl: 1 }; },
    createRenderPipeline() { return { _rp: 1 }; },
    createComputePipeline() { return { _cp: 1, getBindGroupLayout() { return { _bgl: 1 }; } }; },
    createBindGroup() { bindGroups += 1; return { _bg: bindGroups }; },
    queue: { writeBuffer() {} },
    getCounts: () => ({ buffers, textures, bindGroups, wgslSrc }),
  };
  const encoder = {
    beginRenderPass() { return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }; },
    beginComputePass() { return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }; },
  };
  return { device, encoder };
}

function createFakeDom() {
  let totalNodes = 0;
  const listeners = new Map();
  const makeEl = (tag) => {
    totalNodes += 1;
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      type: '',
      dataset: {},
      style: { cssText: '', display: '' },
      children: [],
      parentNode: null,
      ownerDocument: null,
      _classes: new Set(),
      _listeners: new Map(),
      classList: {
        add(c) { el._classes.add(c); },
        remove(c) { el._classes.delete(c); },
        toggle(c, f) { if (f === undefined) { if (el._classes.has(c)) el._classes.delete(c); else el._classes.add(c); } else if (f) el._classes.add(c); else el._classes.delete(c); },
        contains(c) { return el._classes.has(c); },
      },
      append(...kids) { for (const k of kids) el.appendChild(k); },
      appendChild(k) { if (!k) return k; k.parentNode = el; el.children.push(k); return k; },
      remove() {
        if (el.parentNode) {
          const i = el.parentNode.children.indexOf(el);
          if (i >= 0) el.parentNode.children.splice(i, 1);
          el.parentNode = null;
        }
      },
      addEventListener(ev, fn) { if (!el._listeners.has(ev)) el._listeners.set(ev, new Set()); el._listeners.get(ev).add(fn); },
      removeEventListener(ev, fn) { el._listeners.get(ev)?.delete(fn); },
      click() { for (const fn of (el._listeners.get('click') || [])) fn({ target: el, preventDefault() {}, stopPropagation() {} }); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    return el;
  };
  const doc = {
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) { const el = makeEl(tag); el.ownerDocument = doc; return el; },
    getElementById(id) {
      const scan = (n) => {
        if (!n) return null;
        if (n.id === id) return n;
        for (const c of (n.children || [])) { const r = scan(c); if (r) return r; }
        return null;
      };
      return scan(doc.head) || scan(doc.body);
    },
    addEventListener(ev, fn) { if (!listeners.has(`doc:${ev}`)) listeners.set(`doc:${ev}`, new Set()); listeners.get(`doc:${ev}`).add(fn); },
    removeEventListener(ev, fn) { listeners.get(`doc:${ev}`)?.delete(fn); },
  };
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  doc.documentElement = doc.body;
  const win = {
    document: doc,
    addEventListener(ev, fn) { if (!listeners.has(`win:${ev}`)) listeners.set(`win:${ev}`, new Set()); listeners.get(`win:${ev}`).add(fn); },
    removeEventListener(ev, fn) { listeners.get(`win:${ev}`)?.delete(fn); },
    dispatchKey(ev) { for (const fn of Array.from(listeners.get('win:keydown') || [])) fn(ev); },
    getListenerCount(ev) { return (listeners.get(`win:${ev}`)?.size || 0) + (listeners.get(`doc:${ev}`)?.size || 0); },
  };
  return { doc, win, getTotalNodes: () => totalNodes };
}

test('TC-D149-01 [P0]: Sky1 基础天空盒 + SkyLUT 细节叠加默认中低端关、高配开、保留太阳与云层且 0.00 BindGroup/帧', () => {
  const cfg = createFtConfigRegistry();
  assert.equal(cfg.getParam('atmosphere-post', 'atmosphere.skyMode'), 'sky1');
  assert.equal(cfg.getParam('atmosphere-post', 'atmosphere.enableSkyLutDetail'), false);
  assert.equal(cfg.getParam('atmosphere-post', 'atmosphere.skyLutDetailStrength'), FT_SKY_LUT_DETAIL_DEFAULTS.strength);

  // 中端及以下严格默认关 (mobile_eco / low / medium)，高配与旗舰开 (high / ultra)
  for (const tier of ['mobile_eco', 'low', 'medium']) {
    assert.equal(FT_QUALITY_PRESETS[tier].enableSkyLutDetail, false, `FT_QUALITY_PRESETS.${tier} must disable SkyLUT detail`);
  }
  assert.equal(FT_QUALITY_PRESETS.high.enableSkyLutDetail, true);
  assert.equal(FT_QUALITY_PRESETS.ultra.enableSkyLutDetail, true);
  assert.equal(QUALITY_PRESET_MATRIX[QUALITY_TIERS.LOW].enableSkyLutDetail, false);
  assert.equal(QUALITY_PRESET_MATRIX[QUALITY_TIERS.MEDIUM].enableSkyLutDetail, false);
  assert.equal(QUALITY_PRESET_MATRIX[QUALITY_TIERS.HIGH].enableSkyLutDetail, true);
  assert.equal(QUALITY_PRESET_MATRIX[QUALITY_TIERS.ULTRA].enableSkyLutDetail, true);
  assert.equal(DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.LOW].enableSkyLutDetail, false);
  assert.equal(DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.MEDIUM].enableSkyLutDetail, false);
  assert.equal(DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.HIGH].enableSkyLutDetail, true);
  assert.equal(DEFAULT_QUALITY_PRESET_MATRIX[QUALITY_TIERS.ULTRA].enableSkyLutDetail, true);

  // CPU 同源混合校验：strength=0 原样返回；地平线产生真实散射增量；太阳圆盘与亮云层不被盖掉
  const baseHorizon = [0.24, 0.42, 0.68];
  const lutHorizon = [0.92, 0.56, 0.28];
  const noDetail = blendSky1WithLutDetailCpu(baseHorizon, lutHorizon, { viewDir3: [0.99, 0.08, 0], lightDir3: [0.95, 0.31, 0], detailStrength: 0.0 });
  assert.deepEqual(noDetail, baseHorizon);
  const withDetail = blendSky1WithLutDetailCpu(baseHorizon, lutHorizon, { viewDir3: [0.99, 0.08, 0], lightDir3: [0.95, 0.31, 0], detailStrength: 0.65 });
  const delta = Math.abs(withDetail[0] - baseHorizon[0]) + Math.abs(withDetail[2] - baseHorizon[2]);
  assert.ok(delta > 0.25, `Horizon SkyLUT detail must enrich scatter significantly (delta=${delta})`);
  assert.ok(withDetail[0] > baseHorizon[0], 'Warm sunset horizon LUT must add warm red scattering');

  const sunPeak = [6.5, 5.8, 4.4];
  const sunBlended = blendSky1WithLutDetailCpu(sunPeak, [0.35, 0.45, 0.65], { viewDir3: [0.95, 0.31, 0], lightDir3: [0.95, 0.31, 0], detailStrength: 0.85 });
  assert.ok(sunBlended[0] >= sunPeak[0] * 0.94, `Sun disk must stay crisp & uncovered (${sunBlended[0]} vs ${sunPeak[0]})`);

  const brightCloud = [1.55, 1.50, 1.44];
  const cloudBlended = blendSky1WithLutDetailCpu(brightCloud, [0.22, 0.30, 0.55], { viewDir3: [0, 0.35, 0.93], lightDir3: [0.95, 0.31, 0], detailStrength: 0.65 });
  assert.ok(cloudBlended[0] >= brightCloud[0] * 0.84, `Flowing clouds must remain visible & bright (${cloudBlended[0]} vs ${brightCloud[0]})`);

  const moonPeak = [2.2, 2.3, 2.6];
  const moonBlended = blendSky1WithLutDetailCpu(moonPeak, [0.04, 0.06, 0.12], { viewDir3: [-0.95, 0.31, 0], lightDir3: [0.95, -0.31, 0], detailStrength: 0.8 });
  assert.ok(moonBlended[2] >= moonPeak[2] * 0.9, `Moon disk must remain preserved (${moonBlended[2]})`);

  // GPU Composite Pass: 0 Storage Buffer + 稳态 0.00 BindGroup/帧 + QualitySettings 联动 + 4 轮 +0/+0
  assert.ok(WGSL_FT_SKY_LUT_DETAIL_BLEND_SNIPPET.includes('fn ftOverlaySkyLutDetail'));
  const { device, encoder } = createMockWebGpuDevice();
  const qSettings = createFtQualitySettings({ configRegistry: cfg });
  const views = { hdrSrcView: { id: 1 }, depthView: { id: 2 }, skyLutView: { id: 3 }, froxelView: { id: 4 }, hdrDstView: { id: 5 } };
  const invVp16 = new Float32Array(16); invVp16[0] = invVp16[5] = invVp16[10] = invVp16[15] = 1;

  for (let round = 0; round < 4; round += 1) {
    const pass = createWebGpuAtmosphereCompositePass({ device, configRegistry: cfg, enabled: true, skyMode: 'sky1', fogMode: 'off' });
    qSettings.setQualityLevel('medium');
    qSettings.applyToWebGpuPipeline({ atmosphereComposite: pass });
    assert.equal(pass.isSkyLutDetailEnabled(), false);
    pass.encode(encoder, { width: 1280, height: 720, invVp16, camPos3: [0, 10, 0], skyMode: 'sky1', fogMode: 'off', ...views });
    assert.equal(pass.getStats().lastEncodedLutDetail, 0);
    const bgAfter1 = pass.getStats().bindGroupCreateCount;

    qSettings.setQualityLevel('high');
    qSettings.applyToWebGpuPipeline({ atmosphereComposite: pass });
    assert.equal(pass.isSkyLutDetailEnabled(), true);
    for (let f = 0; f < 10; f += 1) {
      pass.encode(encoder, { width: 1280, height: 720, invVp16, camPos3: [0, 10, 0], skyMode: 'sky1', fogMode: 'off', ...views });
    }
    assert.equal(pass.getStats().lastEncodedLutDetail, 0.45);
    assert.equal(pass.getStats().bindGroupCreateCount, bgAfter1, 'Toggling SkyLUT detail must create 0 new BindGroups');
    pass.dispose();
  }
  assert.equal(device.getCounts().buffers, 0, '4-round dispose must leak 0 GPU buffers');
  assert.equal(/var<\s*storage\b/.test(device.getCounts().wgslSrc), false, 'Atmosphere composite must use 0 Storage Buffers');
});

test('TC-D149-02 [P0]: FT → 文件 → 发布... (Ctrl+Shift+B) 与远程 Debugger 真懒加载、快捷键隔离及 4 轮 +0/+0', async () => {
  const { doc, win } = createFakeDom();
  const baseBodyChildren = doc.body.children.length;

  for (let round = 0; round < 4; round += 1) {
    const reg = createFtEditorMenuRegistry();
    let buildDisposeCount = 0, dbgDisposeCount = 0, buildImportCalls = 0, dbgImportCalls = 0;
    const launcher = createFtEditorPublishAndDebugLauncher({
      menuRegistry: reg,
      container: doc.body,
      windowObject: win,
      currentScenePath: 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html',
      loadBuildDeployModule: async () => {
        buildImportCalls += 1;
        return { createFtBuildSettingsPanel: () => ({ dispose() { buildDisposeCount += 1; } }) };
      },
      loadRemoteDebuggerModule: async () => {
        dbgImportCalls += 1;
        return { createFtRemoteDebuggerPanel: () => ({ dispose() { dbgDisposeCount += 1; } }) };
      },
    });

    const fileGroup = reg.listMenus().find((m) => m.id === 'file');
    const toolsGroup = reg.listMenus().find((m) => m.id === 'tools');
    assert.ok(fileGroup.items.some((i) => i.id === FT_EDITOR_LAUNCHER_ITEM_IDS.FILE_PUBLISH && i.label === '发布...' && i.shortcut === 'Ctrl+Shift+B'));
    assert.ok(toolsGroup.items.some((i) => i.id === FT_EDITOR_LAUNCHER_ITEM_IDS.TOOLS_REMOTE_DEBUGGER && i.shortcut === 'Ctrl+Shift+D'));
    assert.deepEqual(launcher.getLazyLoadCounts(), { buildDeploy: 0, remoteDebugger: 0 });
    assert.equal(buildImportCalls, 0);
    assert.equal(dbgImportCalls, 0);

    // 输入框焦点内必须豁免 Ctrl+Shift+B
    win.dispatchKey({ code: 'KeyB', key: 'B', ctrlKey: true, shiftKey: true, target: { tagName: 'INPUT' }, preventDefault() {} });
    await Promise.resolve();
    assert.equal(launcher.getActiveModal(), null);
    assert.equal(buildImportCalls, 0);

    // 真实点击菜单项「发布...」触发首次懒加载
    reg.triggerItem(FT_EDITOR_LAUNCHER_ITEM_IDS.FILE_PUBLISH);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(launcher.getActiveModal(), 'publish');
    assert.equal(buildImportCalls, 1);
    assert.equal(dbgImportCalls, 0);
    assert.deepEqual(launcher.getLazyLoadCounts(), { buildDeploy: 1, remoteDebugger: 0 });

    // Esc 关闭
    win.dispatchKey({ code: 'Escape', key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(launcher.getActiveModal(), null);

    // Ctrl+Shift+D 懒加载远程 Debugger（且不会重复加载 build-deploy）
    win.dispatchKey({ code: 'KeyD', key: 'D', ctrlKey: true, shiftKey: true, target: doc.body, preventDefault() {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(launcher.getActiveModal(), 'debugger');
    assert.equal(dbgImportCalls, 1);
    assert.deepEqual(launcher.getLazyLoadCounts(), { buildDeploy: 1, remoteDebugger: 1 });

    // 再次 Ctrl+Shift+B 复用已挂载面板（不二次 import）
    win.dispatchKey({ code: 'KeyB', key: 'B', ctrlKey: true, shiftKey: true, target: doc.body, preventDefault() {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(launcher.getActiveModal(), 'publish');
    assert.equal(buildImportCalls, 1);

    launcher.dispose();
    assert.equal(buildDisposeCount, 1);
    assert.equal(dbgDisposeCount, 1);
    assert.equal(win.getListenerCount('keydown'), 0);
    assert.equal(doc.body.children.length, baseBodyChildren);
    assert.equal(reg.listMenus().find((m) => m.id === 'file').items.length, 0);
    assert.equal(reg.listMenus().find((m) => m.id === 'tools').items.length, 0);
  }

  // 一键挂载器 mountFtEditorMenuWithPublishLauncher 4 轮验证
  for (let i = 0; i < 4; i += 1) {
    const mounted = mountFtEditorMenuWithPublishLauncher({
      container: doc.body, windowObject: win,
      extraMenuItems: [{ groupId: 'scene', id: 's_reset', label: '重置视角', onAction() {} }],
    });
    assert.ok(mounted.menuRegistry.listMenus().find((m) => m.id === 'file').items.length >= 1);
    mounted.dispose();
    assert.equal(win.getListenerCount('keydown'), 0);
    assert.equal(doc.body.children.length, baseBodyChildren);
  }
});

test('TC-D149-03 [P0]: v0920 / v1000 / v1100 入口接入与 Inspector 天空分层参数联动审计', () => {
  assert.ok(POST_PROCESS_EFFECT_SPECS.atmosphere_sky.params.includes('atmosphere.enableSkyLutDetail'));
  assert.ok(POST_PROCESS_EFFECT_SPECS.atmosphere_sky.params.includes('atmosphere.skyLutDetailStrength'));

  const v0920 = fs.readFileSync(path.join(ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
  assert.ok(v0920.includes('createFtEditorPublishAndDebugLauncher'));
  assert.ok(v0920.includes('setSkyLutDetailInV0920'));
  assert.ok(v0920.includes("curSkyMode === 'sky1' && skyLutDetailOn"));
  assert.ok(v0920.includes('atmosphereComposite: atmoCompositePass'));
  assert.ok(v0920.includes('openPublishModal'));

  const v1000 = fs.readFileSync(path.join(ROOT, 'examples/v1000-unified-4track-webgpu-hybrid-demo.html'), 'utf8');
  assert.ok(v1000.includes('mountFtEditorMenuWithPublishLauncher'));
  assert.ok(v1000.includes('setHybridSkyLutDetail'));
  assert.ok(v1000.includes("curSkyMode === 'sky1' && skyLutDetailOn"));
  assert.ok(v1000.includes('openPublishModal'));

  const v1100 = fs.readFileSync(path.join(ROOT, 'examples/v1100-data-driven-gameobject-editor-demo.html'), 'utf8');
  assert.ok(v1100.includes('mountFtEditorMenuWithPublishLauncher'));
  assert.ok(v1100.includes('openPublishModal'));
  assert.ok(v1100.includes('openRemoteDebuggerModal'));
  assert.ok(v1100.split(/\r?\n/).length <= 420, `v1100 must remain <= 420L`);
});

test('TC-D149-04 [P0]: --release 0 B 物理剥离验证 + 决策 #149 全改动文件代码卫生红线审计', async () => {
  // 1) --release 0 B 物理剥离实测
  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d149-rel-'));
  try {
    const src = path.join(tmpDir, 'game'), out = path.join(tmpDir, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'build-deploy'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'remote-debugger'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d149-release');\n");
    fs.copyFileSync(path.join(ROOT, 'editor', 'FtEditorPublishAndDebugLauncher.js'), path.join(src, 'FTEngine', 'editor', 'FtEditorPublishAndDebugLauncher.js'));
    fs.copyFileSync(path.join(ROOT, 'build-deploy', 'index.js'), path.join(src, 'FTEngine', 'build-deploy', 'index.js'));
    fs.copyFileSync(path.join(ROOT, 'remote-debugger', 'index.js'), path.join(src, 'FTEngine', 'remote-debugger', 'index.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: out, engineRootDirectory: ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: {
        projectId: 'd149-publish-strip-check', productName: 'FTEngine D149 Audit', appIdentifier: 'com.feitu.d149audit',
        version: '0.12.3.0', semverVersion: '0.12.3', commercialMode: 'no-commercial', entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'build-deploy')), false, '--release 必须 0 B 物理剥离 build-deploy/');
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'remote-debugger')), false, '--release 必须 0 B 物理剥离 remote-debugger/');
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `Release audit must pass: ${JSON.stringify(audit.violations || audit.errors)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) 代码卫生红线：行数上限、0 动态 innerHTML、0 空 catch、0 盘符硬编码
  const targets = [
    ['foundation/atmosphere/FtSkyLayerBlendMath.js', 120],
    ['foundation/atmosphere/WebGpuAtmosphereCompositePass.js', 365],
    ['foundation/quality-settings/FtQualitySettings.js', 165],
    ['editor/FtPostProcessInspectorView.js', 240],
    ['editor/FtEditorPublishAndDebugLauncher.js', 250],
    ['tests/Decision149SkyLayeringAndFtFilePublish.test.mjs', 360],
  ];
  for (const [rel, maxL] of targets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel}: ${lines}L exceeds ${maxL}L`);
    assert.equal(/\.innerHTML\s*[+]?=/.test(src), false, `${rel}: forbidden .innerHTML`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel}: forbidden empty catch`);
    assert.equal(/(?<![a-zA-Z0-9_])[C-Zc-z]:[/\\]/.test(src), false, `${rel}: forbidden hardcoded drive letter`);
  }
});

// PhaseM3FtPbrAndStatistics.test.mjs — 决策 #70 Phase M3（FTEngine v0.5.2.0）专项单测：
//   M3-1: FtPbrMaterialAdapter 去妥协默认主力升级器（4 大实机深坑 + <=16 槽硬账本 + AB 诊断警示）
//   M3-2: FT Statistics（零每帧 DOM + 多视图 stat + setOverlayAutoCollapsed + rigid_procedural 免黄警 + 零 --）
//   M3-3: UE 风格 20 条快捷指令台（直连 Phase M2 SoulsCameraRig + Tab 补全 + 历史 + window.__ftConsole）
//   M3-4: FTEditor 非发布态常驻胶囊/抽屉（4 轮 +0/+0 + 跨仓 ReleaseBundleAuditor 实证 editor/ 0 B 物理剥离）
//   M3-5: v0.5.2.0 版本对齐 + SPEC-ENG-KISS-001 <=450L + SPEC-ENG-ROBUSTNESS-001 R8 零空 catch 守门

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSceneGraphWorld } from '@ft/common/scene-graph/index.js';
import {
  FT_PBR_MAX_PASS_TEXTURE_UNITS,
  FT_PBR_DIAGNOSTIC_MODES,
  THREE_GLSL3_FT_PBR_RUNTIME_VERT,
  THREE_GLSL3_FT_PBR_RUNTIME_FRAG,
  WGSL_FT_PBR_RUNTIME_SHADER,
  auditMaterialTextureSlots,
  upgradeMaterialToFtPbr,
  convertSceneToFtPbr,
} from '../rendering/pbr/index.js';
import {
  createFtProfiler,
  createFtConsoleCommandRouter,
  createFtStatisticsOverlay,
} from '../profiler/index.js';
import { createSoulsCameraRig } from '../world/camera/index.js';
import { mountFtDevToolsDefault } from '../editor/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDom() {
  let createdElements = 0;
  let listenerCount = 0;
  const makeEl = (tag) => {
    createdElements += 1;
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [],
      attributes: {},
      listeners: {},
      parentNode: null,
      textContent: '',
      value: '',
      type: '',
      placeholder: '',
      min: '',
      max: '',
      step: '',
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      addEventListener(evt, fn) {
        listenerCount += 1;
        (this.listeners[evt] ||= []).push(fn);
      },
      removeEventListener(evt, fn) {
        const arr = this.listeners[evt];
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) {
          arr.splice(idx, 1);
          listenerCount -= 1;
        }
      },
      focus() {},
      click() {
        for (const fn of (this.listeners.click || [])) fn({ target: this });
      },
    };
    return el;
  };
  const body = makeEl('body');
  const winListeners = new Map();
  const winObj = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener(evt, fn) {
      listenerCount += 1;
      if (!winListeners.has(evt)) winListeners.set(evt, []);
      winListeners.get(evt).push(fn);
    },
    removeEventListener(evt, fn) {
      const arr = winListeners.get(evt);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) {
        arr.splice(idx, 1);
        listenerCount -= 1;
      }
    },
    getWindowListenerCount() {
      let c = 0;
      for (const arr of winListeners.values()) c += arr.length;
      return c;
    },
  };
  const docObj = {
    body,
    createElement: (tag) => makeEl(tag),
    getCreatedCount: () => createdElements,
    getListenerCount: () => listenerCount,
  };
  return { docObj, winObj, body };
}

function makeMockMaterial(overrides = {}) {
  const mat = {
    name: overrides.name || 'MockStdMat',
    type: overrides.type || 'MeshStandardMaterial',
    isMaterial: true,
    side: overrides.side ?? 0,
    vertexColors: Boolean(overrides.vertexColors),
    transparent: Boolean(overrides.transparent),
    depthWrite: overrides.depthWrite ?? true,
    roughness: overrides.roughness ?? 0.6,
    metalness: overrides.metalness ?? 0.2,
    map: overrides.map || null,
    normalMap: overrides.normalMap || null,
    roughnessMap: overrides.roughnessMap || null,
    metalnessMap: overrides.metalnessMap || null,
    aoMap: overrides.aoMap || null,
    emissiveMap: overrides.emissiveMap || null,
    envMap: overrides.envMap || null,
    alphaMap: overrides.alphaMap || null,
    bumpMap: overrides.bumpMap || null,
    displacementMap: overrides.displacementMap || null,
    lightMap: overrides.lightMap || null,
    userData: { ...(overrides.userData || {}) },
    needsUpdate: false,
    onBeforeCompile: overrides.onBeforeCompile || (() => {}),
    clone() {
      const c = makeMockMaterial({ ...overrides, userData: { ...this.userData } });
      c.onBeforeCompile = this.onBeforeCompile;
      return c;
    },
    dispose() { this._disposed = true; },
  };
  return mat;
}

test('M3-1: FtPbrMaterialAdapter 4 大实机深坑 + <=16 纹理槽硬账本 + AB 诊断警示', () => {
  const stdDoubleSide = makeMockMaterial({ name: 'BannerMat', side: 2, map: { id: 1 }, normalMap: { id: 2 } });
  const stdSkinned = makeMockMaterial({ name: 'HeroSkin', map: { id: 3 } });
  const stdInstanced = makeMockMaterial({ name: 'CratesInst', map: { id: 4 } });
  const stdVertexColor = makeMockMaterial({ name: 'TerrainVC', vertexColors: true });
  const stdNoBloom = makeMockMaterial({ name: 'ColdIron', userData: { ftNoBloom: true } });
  const stdSkipped = makeMockMaterial({ name: 'KeepStd', userData: { ftSkipPbrConvert: true } });

  const mockScene = {
    children: [
      { isMesh: true, name: 'Banner', material: stdDoubleSide, children: [] },
      { isMesh: true, isSkinnedMesh: true, name: 'Hero', material: stdSkinned, children: [] },
      { isMesh: true, isInstancedMesh: true, name: 'Crates', material: stdInstanced, children: [] },
      { isMesh: true, name: 'Pedestal', material: stdVertexColor, geometry: { attributes: { color: {} } }, children: [] },
      { isMesh: true, name: 'Ring', material: stdNoBloom, children: [] },
      { isMesh: true, name: 'SkipCube', material: stdSkipped, children: [] },
    ],
  };

  const report = convertSceneToFtPbr(mockScene, {
    rainWetness: 0.4,
    snowAmount: 0.1,
    sssStrength: 0.3,
    ditherOpacity: 0.7,
    interiorFloor: 0.26,
  });

  assert.equal(report.convertedCount, 5);
  assert.equal(report.skippedCount, 1);
  assert.equal(report.noBloomCount, 1);
  assert.equal(report.doubleSidedCount, 1);
  assert.equal(report.skinnedCount, 1);
  assert.equal(report.instancedCount, 1);
  assert.equal(report.vertexColorCount, 1);
  assert.equal(report.withinSlotBudget, true);
  assert.ok(report.maxTextureSlotsUsed <= FT_PBR_MAX_PASS_TEXTURE_UNITS);
  assert.equal(report.diagnosticMode, FT_PBR_DIAGNOSTIC_MODES.FT_PBR);

  // 验证单入口 onBeforeCompile 正确注入 gl_FrontFacing、IGN Dither 与天气/4S，且重复调用幂等零覆盖
  const bannerPbr = mockScene.children[0].material;
  assert.equal(bannerPbr.depthWrite, true, '0槽 IGN Dither 严禁关闭 depthWrite');
  const fakeShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <worldpos_vertex>',
    fragmentShader: '#include <common>\n#include <normal_fragment_begin>\n#include <dithering_fragment>',
  };
  bannerPbr.onBeforeCompile(fakeShader);
  assert.ok(fakeShader.fragmentShader.includes('gl_FrontFacing'), 'DoubleSide 必须注入 gl_FrontFacing 法线翻转');
  assert.ok(fakeShader.fragmentShader.includes('ftIgnNoise'), '必须注入 0 槽 IGN 屏门 Dither');
  assert.ok(fakeShader.fragmentShader.includes('uFtRainWetness') && fakeShader.fragmentShader.includes('uFtSssStrength'));
  assert.equal(fakeShader.uniforms.uFtRainWetness.value, 0.4);

  // 二次升级幂等（不叠双 onBeforeCompile）
  const secondRec = upgradeMaterialToFtPbr(bannerPbr, { rainWetness: 0.75 });
  assert.equal(secondRec.material, bannerPbr);
  assert.equal(secondRec.uniforms.uFtRainWetness.value, 0.75);

  // 纹理槽 > 16 硬账本主动抛错
  const overflowMat = makeMockMaterial({
    map: { id: 1 }, normalMap: { id: 2 }, roughnessMap: { id: 3 }, metalnessMap: { id: 4 },
    aoMap: { id: 5 }, emissiveMap: { id: 6 }, envMap: { id: 7 }, alphaMap: { id: 8 },
    bumpMap: { id: 9 }, displacementMap: { id: 10 }, lightMap: { id: 11 },
  });
  const audit = auditMaterialTextureSlots(overflowMat, { extraPassSlots: 8, maxSlots: 16 });
  assert.equal(audit.withinBudget, false);
  assert.throws(() => upgradeMaterialToFtPbr(overflowMat, { extraPassSlots: 8, maxTextureSlots: 16 }), /纹理槽|slot/i);

  // AB 诊断模式切换与警示文案
  const abRes = report.setPbrDiagnosticMode(FT_PBR_DIAGNOSTIC_MODES.STANDARD_AB_DIAGNOSTIC);
  assert.equal(abRes.isDiagnosticFallback, true);
  assert.ok(abRes.warningBannerText.includes('AB 诊断模式'));
  assert.equal(mockScene.children[0].material, stdDoubleSide);

  const restoreRes = report.setPbrDiagnosticMode(FT_PBR_DIAGNOSTIC_MODES.FT_PBR);
  assert.equal(restoreRes.isDiagnosticFallback, false);
  assert.equal(restoreRes.warningBannerText, '');
  assert.equal(mockScene.children[0].material, bannerPbr);

  report.dispose();
});

test('M3-2: FT Statistics 零每帧 DOM + 多视图 stat + rigid_procedural 免黄警 + 零 -- 占位', () => {
  const { docObj, winObj, body } = createMockDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = docObj;
  globalThis.window = winObj;
  try {
    const profiler = createFtProfiler({ attachWindow: false });
    profiler.recordAnimStats({ gpuVatInstances: 0, cpuSkinnedCount: 0, rigidProceduralCount: 12, animMs: 0.25 });
    const snapRigid = profiler.getSnapshot();
    assert.equal(snapRigid.anim.cpuFallbackWarning, false, 'rigid_procedural 严禁误报 CPU 蒙皮黄警');

    profiler.recordAnimStats({ gpuVatInstances: 0, cpuSkinnedCount: 4, rigidProceduralCount: 0, animMs: 1.8 });
    const snapCpuSkin = profiler.getSnapshot();
    assert.equal(snapCpuSkin.anim.cpuFallbackWarning, true, '纯 CPU 蒙皮且无 GPU VAT 应触发黄警');

    const overlay = createFtStatisticsOverlay({ initialStatView: 'rhi' });
    overlay.mount(body);
    const createdAfterMount = docObj.getCreatedCount();

    const mockRenderer = {
      info: { render: { calls: 14, triangles: 8420 }, memory: { geometries: 9, textures: 5 } },
      domElement: { clientWidth: 1280, clientHeight: 800 },
    };
    overlay.bindRenderer(mockRenderer, null, {
      getTextureSlots: () => 6,
      getAnimStats: () => ({ gpuVatInstances: 16, cpuSkinnedCount: 0, rigidProceduralCount: 5, animMs: 0.3 }),
      getPhysicsStats: () => ({ cpuQueryMs: 0.12, gpuParticleCount: 128 }),
    });

    for (let i = 0; i < 120; i += 1) {
      overlay.sampleAndUpdate(16.6);
    }
    assert.equal(docObj.getCreatedCount(), createdAfterMount, '120 帧更新必须严格 0 新 DOM 分配');
    assert.equal(overlay.runtimeDomAllocations, 0);

    // 校验所有单元格无 -- 占位符
    const collectText = (el, out = []) => {
      if (el.textContent) out.push(el.textContent);
      for (const ch of (el.children || [])) collectText(ch, out);
      return out;
    };
    const texts = collectText(body);
    assert.equal(texts.some((t) => t.trim() === '--'), false, 'FT Statistics 严禁残留 -- 空壳读数');

    overlay.setOverlayAutoCollapsed(true);
    assert.equal(overlay.collapsed, true);
    overlay.setOverlayAutoCollapsed(false);
    assert.equal(overlay.collapsed, false);

    overlay.setStatView('unit');
    assert.equal(overlay.statView, 'unit');
    overlay.setStatView('none');
    assert.equal(overlay.statView, 'none');

    overlay.dispose();
    profiler.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('M3-3: UE 风格 20 条快捷指令全量覆盖 + 直连 Phase M2 SoulsCameraRig + Tab 补全与 window.__ftConsole', () => {
  const { winObj } = createMockDom();
  const cameraRig = createSoulsCameraRig({ distance: 4.5, pitch: 0.3 });
  const router = createFtConsoleCommandRouter();
  const warnings = [];
  const mockPbr = {
    maxTextureSlotsUsed: 7,
    setPbrDiagnosticMode(m) {
      return {
        mode: m,
        isDiagnosticFallback: m === 'standard',
        warningBannerText: m === 'standard' ? '⚠ AB 诊断模式' : '',
      };
    },
  };
  const mockOverlay = {
    setStatView: () => {},
    setDiagnosticWarningBanner: (msg) => warnings.push(msg),
    getLastSnapshot: () => ({ activeTextureUnits: 7 }),
  };

  router.bindTargets({
    statisticsOverlay: mockOverlay,
    pbrAdapter: mockPbr,
    cameraRig,
  });
  router.attachWindow(winObj);
  assert.ok(winObj.__ftConsole && typeof winObj.__ftConsole.exec === 'function');

  const commandsToVerify = [
    'stat fps', 'stat unit', 'stat rhi', 'stat anim', 'stat phys', 'stat all', 'stat none',
    'r.PbrMode standard', 'r.PbrMode ft_pbr',
    'r.Bloom 0', 'r.Gtao 1', 'r.Dof 0', 'r.Fog 1', 'r.Drs 0.75', 'r.CloudRes 64',
    'r.Msaa 4', 'r.Wireframe 1', 'r.ShadowBounds 1', 'r.TextureSlots',
    'anim.Mode vat', 'anim.Stats',
    'cam.DebugSphere 1', 'cam.LockOnDebug 1', 'cam.DitherDebug 1',
    'phys.DebugColliders 1', 'phys.GpuParticles 1',
    'editor.Toggle',
  ];
  for (const cmd of commandsToVerify) {
    const res = winObj.__ftConsole.exec(cmd);
    assert.equal(res.ok, true, `指令 "${cmd}" 必须执行成功，实际: ${JSON.stringify(res)}`);
  }

  // 验证 Phase M2 SoulsCameraRig 调试开关已真直连生效
  const dbg = cameraRig.debugVisualizer.flags;
  assert.equal(dbg.debugSphere, true);
  assert.equal(dbg.lockOnDebug, true);
  assert.equal(dbg.ditherDebug, true);

  // 验证 r.PbrMode standard 触发过警示横幅、切回 ft_pbr 清除横幅
  assert.ok(warnings.some((w) => w.includes('AB 诊断模式')));
  assert.equal(warnings[warnings.length - 1], '');

  // Tab 自动补全与历史记录
  const camMatches = winObj.__ftConsole.autocomplete('cam.');
  assert.deepEqual(camMatches, ['cam.DebugSphere', 'cam.DitherDebug', 'cam.LockOnDebug']);
  assert.ok(winObj.__ftConsole.getHistory().length >= commandsToVerify.length);

  router.dispose();
  assert.equal(winObj.__ftConsole, undefined);
});

test('M3-4: FTEditor 非发布态常驻 4 轮挂载/销毁 +0/+0 + 跨仓 ReleaseBundleAuditor 实证 editor/ 0 B 物理剥离', async () => {
  const { docObj, winObj, body } = createMockDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = docObj;
  globalThis.window = winObj;
  try {
    // 1) Release 模式严格零挂载零开销
    const rel = mountFtDevToolsDefault({ isRelease: true, documentObj: docObj, windowObj: winObj });
    assert.equal(rel.isRelease, true);
    assert.equal(rel.mounted, false);
    assert.equal(body.children.length, 0);
    rel.dispose();

    // 2) 非发布态 4 轮挂载/销毁严格 +0/+0（DOM 节点 & window 监听双清零）
    const sgWorld = createSceneGraphWorld({ worldName: 'DevToolsTest' });
    sgWorld.createGameObject({ name: 'Player', position: [1, 2, 3], editorFolderPath: 'World/Hero' });
    const baseChildren = body.children.length;
    const baseWinListeners = winObj.getWindowListenerCount();
    for (let round = 0; round < 4; round += 1) {
      const handle = mountFtDevToolsDefault({
        isDev: true,
        container: body,
        documentObj: docObj,
        windowObj: winObj,
        sceneGraphWorld: sgWorld,
        initialDrawerOpen: round % 2 === 0,
      });
      assert.equal(handle.mounted, true);
      assert.ok(winObj.__ftEditor && typeof winObj.__ftEditor.toggle === 'function');
      assert.ok(winObj.__ftConsole && typeof winObj.__ftConsole.exec === 'function');
      handle.toggle();
      handle.dispose();
      assert.equal(body.children.length, baseChildren, `第 ${round + 1} 轮销毁后 DOM 子节点必须归零 (+0)`);
      assert.equal(winObj.getWindowListenerCount(), baseWinListeners, `第 ${round + 1} 轮销毁后 window 监听必须归零 (+0)`);
      assert.equal(winObj.__ftEditor, undefined);
      assert.equal(winObj.__ftConsole, undefined);
    }
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }

  // 3) 跨仓只读调用 FTCommonTools WebBundlePackager + ReleaseBundleAuditor 实证 mountFtDevToolsDefault.js 0 B 物理剥离
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  assert.equal(fs.existsSync(packagerPath), true);
  assert.equal(fs.existsSync(auditorPath), true);

  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-m3-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'profiler'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), "import './FTEngine/profiler/FtStatisticsOverlay.js';\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'profiler', 'FtStatisticsOverlay.js'), path.join(srcRoot, 'FTEngine', 'profiler', 'FtStatisticsOverlay.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'profiler', 'FtConsoleCommandRouter.js'), path.join(srcRoot, 'FTEngine', 'profiler', 'FtConsoleCommandRouter.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'mountFtDevToolsDefault.js'), path.join(srcRoot, 'FTEngine', 'editor', 'mountFtDevToolsDefault.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'RenderDebugInspectorPanel.js'), path.join(srcRoot, 'FTEngine', 'editor', 'RenderDebugInspectorPanel.js'));

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'm3-strip', productName: 'M3 Strip', appIdentifier: 'com.feitu.m3',
        version: '0.5.2.0', semverVersion: '0.5.2', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'mountFtDevToolsDefault.js')), false, 'mountFtDevToolsDefault.js 必须 0 B 物理剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, 'editor/ 目录在发布包必须为 0 B');
    const report = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(report.passed, true, `ReleaseBundleAuditor 应通过，实际: ${JSON.stringify(report.issues || report)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('M3-5: v0.5.2.0 版本对齐 + 新文件 <=450L + R8 零空 catch + 独立 GLSL/WGSL 导出校验', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:5\.[2-9]\d*|(?:[6-9]|[1-9]\d+)\.\d+)\./.test(pkg.version), `版本应 >= 0.5.2.0，实际 ${pkg.version}`);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  assert.ok(THREE_GLSL3_FT_PBR_RUNTIME_VERT.includes('vWorldNormal'));
  assert.ok(THREE_GLSL3_FT_PBR_RUNTIME_FRAG.includes('gl_FrontFacing'));
  assert.ok(WGSL_FT_PBR_RUNTIME_SHADER.includes('@fragment'));

  const newFiles = [
    'rendering/pbr/FtPbrRuntimeShaders.js',
    'rendering/pbr/FtPbrMaterialAdapter.js',
    'profiler/FtConsoleCommandRouter.js',
    'profiler/FtStatisticsOverlay.js',
    'editor/mountFtDevToolsDefault.js',
  ];
  for (const rel of newFiles) {
    const abs = path.join(ENGINE_ROOT, rel);
    const txt = fs.readFileSync(abs, 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 行数 ${lines} 超出 Phase M3 450L 上限`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});

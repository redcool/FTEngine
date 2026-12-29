// V0670HalfPixelAaAndFtEditor2.test.mjs — FTEngine v0.6.7.0 专项回归单测：
// 覆盖：1) 默认关闭 4× MSAA（省 ~75% RT 显存）+ Half-Pixel Offset FXAA 3.11 Console + 关 GTAO 免深度解析；
//      2) attachSkyDomeCameraSync 暂停态天空穹顶 onBeforeRender 同帧零冻结；
//      3) EditorPanelWindowManager 右下角拖拽缩放 + 双击折叠 + localStorage 布局持久化 + resetLayout + 4 轮 +0/+0；
//      4) FTEditor 2.0 默认极简不挡视野 + Pause 自动展开/Play 自动收起 + Render & Lighting 正式挂屏 + Inspector FT_PBR 折叠 + Outliner 锁定防误选 + 清除旧 Transform SSOT 假抽屉；
//      5) v0.6.7.0 全仓版本对齐 + <=450L / 0 空 catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  THREE_GLSL3_POST_COMPOSITE_FRAG,
  createThreePostProcessComposer,
} from '../rendering/post-process/ThreePostProcessComposer.js';
import { attachSkyDomeCameraSync } from '../rendering/sky/ProceduralSkyAndClouds.js';
import { createEditorPanelWindowManager } from '../editor/EditorPanelWindowManager.js';
import { createUnityEditorWorkspace } from '../editor/createUnityEditorWorkspace.js';
import { mountFtDevToolsDefault } from '../editor/mountFtDevToolsDefault.js';
import { isNonSelectableEnvironmentNode } from '../editor/ViewportPickFilterAndColliderRay.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDom() {
  const winListeners = new Map();
  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => { storageMap.set(String(k), String(v)); },
    removeItem: (k) => { storageMap.delete(String(k)); },
  };
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      parentNode: null,
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      title: '',
      ownerDocument: null,
      setAttribute(k, v) { this.attributes.set(String(k), String(v)); },
      getAttribute(k) { return this.attributes.get(String(k)) ?? null; },
      appendChild(c) {
        if (!c) return c;
        if (c.parentNode) {
          const idx = c.parentNode.children.indexOf(c);
          if (idx >= 0) c.parentNode.children.splice(idx, 1);
        }
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      removeChild(c) {
        const idx = this.children.indexOf(c);
        if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; }
        return c;
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
      dispatch(type, ev = {}) {
        const set = this.listeners.get(type);
        if (!set) return;
        for (const fn of Array.from(set)) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev });
      },
      getBoundingClientRect() {
        return {
          left: parseFloat(this.style.left) || 10,
          top: parseFloat(this.style.top) || 60,
          width: parseFloat(this.style.width) || 300,
          height: parseFloat(this.style.height) || 260,
          bottom: (parseFloat(this.style.top) || 60) + (parseFloat(this.style.height) || 260),
        };
      },
      querySelector(sel) {
        const m = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
        if (!m) return null;
        const stack = [...this.children];
        while (stack.length > 0) {
          const cur = stack.shift();
          if (cur.getAttribute?.(m[1]) === m[2]) return cur;
          if (Array.isArray(cur.children)) stack.push(...cur.children);
        }
        return null;
      },
      scrollIntoView() {},
    };
    return el;
  };
  const body = makeEl('body');
  const docObj = {
    body,
    createElement(tag) { const el = makeEl(tag); el.ownerDocument = docObj; return el; },
    querySelector: (sel) => body.querySelector(sel),
  };
  body.ownerDocument = docObj;
  const winObj = {
    innerWidth: 1600, innerHeight: 900, document: docObj, localStorage,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatch(type, ev = {}) {
      const set = winListeners.get(type);
      if (!set) return;
      for (const fn of Array.from(set)) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
    },
    getListenerCount() {
      let n = 0;
      for (const set of winListeners.values()) n += set.size;
      return n;
    },
  };
  return { docObj, winObj, body, localStorage };
}

function makeMockThreeForComposer() {
  const createdRts = [];
  const THREE = {
    HalfFloatType: 1016, UnsignedByteType: 1009, UnsignedIntType: 1012, DepthFormat: 1026,
    LinearFilter: 1006, NearestFilter: 1003, RGBAFormat: 1023, ClampToEdgeWrapping: 1001,
    NoBlending: 0, GLSL3: '300 es',
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } },
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    DepthTexture: class { constructor(w, h, t) { this.width = w; this.height = h; this.type = t; } dispose() {} },
    DataTexture: class { constructor(d, w, h) { this.image = { data: d, width: w, height: h }; } dispose() {} },
    WebGLRenderTarget: class {
      constructor(w, h, opts) {
        Object.assign(this, { width: w, height: h, texture: {}, viewport: { set() {} }, scissor: { set() {} }, ...opts });
        createdRts.push(this);
      }
      dispose() {}
    },
    ShaderMaterial: class { constructor(o) { Object.assign(this, o); } dispose() {} },
    Scene: class { add() {} updateMatrixWorld() {} },
    OrthographicCamera: class {},
    PlaneGeometry: class { dispose() {} },
    Mesh: class { constructor(g, m) { this.geometry = g; this.material = m; } },
  };
  const renderer = {
    capabilities: { isWebGL2: true, maxSamples: 4 },
    info: { autoReset: true, render: { calls: 12, triangles: 4000 } },
    setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {}, clear() {}, render() {},
  };
  return { THREE, renderer, createdRts };
}

test('TC-V067-01: 默认关闭 4× MSAA（省 ~75% sceneRt 显存）+ Half-Pixel Offset FXAA 3.11 Console + 关 GTAO 免深度解析', () => {
  assert.ok(THREE_GLSL3_POST_COMPOSITE_FRAG.includes('vec2 halfPx = uSceneHalfTexel'), '着色器必须采用 ±0.5px Half-Pixel Offset 四角双线性采样');
  assert.ok(THREE_GLSL3_POST_COMPOSITE_FRAG.includes('ftPerceptualEdgeLuma'), '必须使用感知伽马亮度防线性 HDR 双边溢色');

  const mDef = makeMockThreeForComposer();
  const cDef = createThreePostProcessComposer({ THREE: mDef.THREE, renderer: mDef.renderer, maxWidth: 1920, maxHeight: 1080, enabled: true });
  const diagDef = cDef.getDiagnostics();
  assert.equal(diagDef.msaaSamples, 0, '默认必须关闭 4× MSAA（msaaSamples === 0）');
  assert.equal(diagDef.defaultMsaaOff, true);
  assert.equal(diagDef.aaAlgorithm, 'fxaa_half_pixel_console');

  const mMsaa = makeMockThreeForComposer();
  const cMsaa = createThreePostProcessComposer({ THREE: mMsaa.THREE, renderer: mMsaa.renderer, maxWidth: 1920, maxHeight: 1080, msaaSamples: 4, enabled: true });
  assert.equal(cMsaa.getDiagnostics().msaaSamples, 4, '显式传 msaaSamples: 4 仍应完整兼容');
  assert.ok(diagDef.memoryBytes < cMsaa.getDiagnostics().memoryBytes * 0.45, `默认关 MSAA 后 RT 显存(${diagDef.memoryBytes})应远低于 4× MSAA(${cMsaa.getDiagnostics().memoryBytes})`);

  // GTAO 关闭时免 resolveDepthBuffer，开启时自动打开
  let gtaoOn = false;
  const gtaoPass = { getDiagnostics: () => ({ gtaoActive: gtaoOn, intensity: 0.72 }) };
  const mDyn = makeMockThreeForComposer();
  const cDyn = createThreePostProcessComposer({ THREE: mDyn.THREE, renderer: mDyn.renderer, maxWidth: 640, maxHeight: 360, gtaoLitePass: gtaoPass, enabled: true });
  const cam = { near: 0.15, far: 300, updateMatrixWorld() {}, matrixWorld: {}, matrixWorldInverse: { copy() { return this; }, invert() {} } };
  const scn = { updateMatrixWorld() {} };
  cDyn.render(scn, cam);
  assert.equal(mDyn.createdRts[0].resolveDepthBuffer, false, 'GTAO 关闭时 Pass 1 应跳过无意义的深度解析');
  gtaoOn = true;
  cDyn.render(scn, cam);
  assert.equal(mDyn.createdRts[0].resolveDepthBuffer, true, 'GTAO 开启时 Pass 1 必须开启深度解析');

  cDef.dispose(); cMsaa.dispose(); cDyn.dispose();
});

test('TC-V067-02: attachSkyDomeCameraSync 将天空穹顶矩阵同步绑定 onBeforeRender（暂停态移动相机 0 冻结、0 平移泄漏）', () => {
  const matOut = {
    elements: new Float32Array(16),
    multiplyMatrices(proj, viewNoTrans) {
      for (let i = 0; i < 16; i += 1) this.elements[i] = proj.elements[i] + viewNoTrans.elements[i];
      return this;
    },
  };
  const skyMesh = { material: { uniforms: { uViewProjNoTranslate: { value: matOut } } } };
  const detach = attachSkyDomeCameraSync(skyMesh);

  const cam = {
    projectionMatrix: { elements: new Float32Array(16).fill(1) },
    matrixWorld: { elements: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 50, 20, -30, 1]) },
    matrixWorldInverse: {
      elements: new Float32Array(16),
      copy(m) { this.elements.set(m.elements); return this; },
      invert() { return this; },
    },
    updateMatrixWorld() {},
  };
  skyMesh.onBeforeRender(null, null, cam);
  assert.equal(matOut.elements[12], 1, '平移分量[12]必须被归零（仅留 proj=1）');
  assert.equal(matOut.elements[13], 1, '平移分量[13]必须被归零');
  assert.equal(matOut.elements[14], 1, '平移分量[14]必须被归零');
  assert.equal(matOut.elements[0], 2, '旋转分量必须实时同步');
  detach();
});

test('TC-V067-03: EditorPanelWindowManager 右下角拖拽缩放 + 双击折叠 + localStorage 持久化 + resetLayout + 4 轮 +0/+0', () => {
  const { docObj, winObj, body, localStorage } = createMockDom();
  const baseListeners = winObj.getListenerCount();

  for (let round = 0; round < 4; round += 1) {
    const mgr = createEditorPanelWindowManager({ windowObj: winObj, storage: localStorage, storageKey: `test_layout_${round}` });
    const panel = docObj.createElement('aside');
    panel.style.left = '12px'; panel.style.top = '50px'; panel.style.width = '280px'; panel.style.height = '300px';
    const hdr = docObj.createElement('div');
    const bdy = docObj.createElement('div');
    panel.appendChild(hdr); panel.appendChild(bdy); body.appendChild(panel);

    mgr.registerPanel('outliner', panel, { dragHandleEl: hdr, bodyEl: bdy, minWidth: 200, minHeight: 140 });
    const grip = panel.querySelector('[data-ft-panel-resize-handle="1"]');
    assert.ok(grip, '注册面板后必须自动挂载右下角缩放控点');

    // 拖拽右下角缩放 +90px 宽, +110px 高
    grip.dispatch('pointerdown', { button: 0, clientX: 292, clientY: 350 });
    winObj.dispatch('pointermove', { clientX: 382, clientY: 460 });
    winObj.dispatch('pointerup', {});
    const st = mgr.getPanelState('outliner');
    assert.equal(st.width, 370);
    assert.equal(st.height, 410);
    assert.equal(panel.style.width, '370px');
    assert.equal(panel.style.height, '410px');

    // 双击标题栏折叠
    hdr.dispatch('dblclick', {});
    assert.equal(mgr.getPanelState('outliner').collapsed, true);
    assert.equal(bdy.style.display, 'none');
    assert.equal(grip.style.display, 'none');

    // 新管理器应自动恢复持久化尺寸与折叠态
    const mgr2 = createEditorPanelWindowManager({ windowObj: winObj, storage: localStorage, storageKey: `test_layout_${round}` });
    const panel2 = docObj.createElement('aside');
    const hdr2 = docObj.createElement('div'); const bdy2 = docObj.createElement('div');
    panel2.appendChild(hdr2); panel2.appendChild(bdy2); body.appendChild(panel2);
    mgr2.registerPanel('outliner', panel2, { dragHandleEl: hdr2, bodyEl: bdy2, minWidth: 200, minHeight: 140 });
    assert.equal(mgr2.getPanelState('outliner').width, 370, '刷新后应自动恢复持久化的面板宽度');
    assert.equal(mgr2.getPanelState('outliner').collapsed, true, '刷新后应自动恢复持久化的折叠状态');

    // resetLayout 恢复初始样式并清空持久化
    mgr2.resetLayout();
    assert.equal(mgr2.getPanelState('outliner').collapsed, false);
    assert.equal(localStorage.getItem(`test_layout_${round}`), null);

    mgr.dispose(); mgr2.dispose();
    body.removeChild(panel); body.removeChild(panel2);
    assert.equal(winObj.getListenerCount(), baseListeners, `第 ${round + 1} 轮销毁后 window 监听必须 +0`);
  }
});

test('TC-V067-04: FTEditor 2.0 极简默认 + Pause 自动展开/Play 自动收起 + Render&Lighting 正式挂屏 + Inspector FT_PBR 折叠 + Outliner 锁定 + 零旧假抽屉', () => {
  const { docObj, winObj, body } = createMockDom();
  const bldgMesh = {
    uuid: 'u-b01', name: 'B01_VillageHouse', isMesh: true, visible: true,
    position: { x: 10, y: 0, z: 20, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    material: { type: 'MeshStandardMaterial', roughness: 0.72, metalness: 0.1, color: { getHexString: () => '998877', set() {} }, emissive: { getHexString: () => '000000', set() {} }, userData: { ftPbrManaged: true } },
    geometry: { type: 'BoxGeometry', attributes: { position: { count: 24 } } },
    userData: { isBuilding: true }, children: [],
  };
  const scene = { isScene: true, name: 'Scene', children: [bldgMesh] };
  const fakePbr = { convertedCount: 14, maxTextureSlotsUsed: 9, diagnosticMode: 'ft_pbr', setGlobalParams() {} };

  const baseChildren = body.children.length;
  const baseWinListeners = winObj.getListenerCount();

  for (let round = 0; round < 4; round += 1) {
    const dev = mountFtDevToolsDefault({
      isDev: true, container: body, documentObj: docObj, windowObj: winObj,
      threeScene: scene, pbrAdapter: fakePbr,
    });
    const ws = dev.unityWorkspace;
    assert.ok(ws, '传入 threeScene 应自动装配 Unity 工作台');

    // 1) 默认极简不挡视野：Outliner / Inspector / RenderDebug 全隐藏，Statistics 默认折叠
    assert.equal(ws.outlinerPanel.visible, false, '默认进入游玩态 Outliner 必须隐藏不挡视野');
    assert.equal(ws.inspectorPanel.visible, false, '默认进入游玩态 Inspector 必须隐藏不挡视野');
    assert.equal(dev.renderInspector.visible, false, '默认 Render & Lighting 面板应关闭');
    assert.equal(dev.statisticsOverlay.collapsed, true, '默认 FT Statistics 应保持折叠');

    // 2) 严禁存在旧版假小三角 Transform SSOT 抽屉
    const allTexts = [];
    const walk = (n) => { if (n.textContent) allTexts.push(n.textContent); for (const c of (n.children || [])) walk(c); };
    walk(body);
    assert.equal(allTexts.some((t) => t.includes('Transform SSOT')), false, '历史遗留假小三角 Transform SSOT 抽屉必须彻底清除');

    // 3) 点 Pause 自动展开 Outliner + Inspector；点 Play 自动收起恢复极简视野
    dev.pause();
    assert.equal(ws.outlinerPanel.visible, true, '点击 Pause 后必须自动打开 Outliner');
    assert.equal(ws.inspectorPanel.visible, true, '点击 Pause 后必须自动打开 Inspector');
    dev.play();
    assert.equal(ws.outlinerPanel.visible, false, '点击 Play 后必须自动收起 Pause 自动打开的 Outliner');
    assert.equal(ws.inspectorPanel.visible, false, '点击 Play 后必须自动收起 Pause 自动打开的 Inspector');

    // 4) F1 / setDrawerOpen 打开正式挂载的 Render & Lighting 面板（全局 FT_PBR 默认折叠）
    dev.setDrawerOpen(true);
    assert.equal(dev.renderInspector.visible, true);
    assert.ok(dev.renderInspector.getCollapsedSections().includes('ftPbr'), 'Render & Lighting 内全局 FT_PBR 区块默认应折叠');
    assert.ok(dev.renderInspector.rootEl.querySelector('[data-ft-panel-resize-handle="1"]'), 'Render & Lighting 面板必须具备右下角缩放控点');

    // 5) Inspector 选中建筑后，Material(FT_PBR) 默认折叠且可展开
    ws.selectObject(bldgMesh);
    assert.equal(ws.inspectorPanel.isSectionCollapsed('material'), true, 'Inspector 内 Material(FT_PBR) 默认应折叠');
    ws.inspectorPanel.setSectionCollapsed('material', false);
    assert.equal(ws.inspectorPanel.isSectionCollapsed('material'), false);

    // 6) Outliner 锁定防误选联动 3D 拾取过滤器
    assert.equal(isNonSelectableEnvironmentNode(bldgMesh), false);
    bldgMesh.userData.ftEditorLocked = true;
    assert.equal(isNonSelectableEnvironmentNode(bldgMesh), true, 'Outliner 锁定后的节点必须免疫 3D 视口误点选');
    bldgMesh.userData.ftEditorLocked = false;

    dev.dispose();
    assert.equal(body.children.length, baseChildren, `第 ${round + 1} 轮销毁后 DOM 必须 +0`);
    assert.equal(winObj.getListenerCount(), baseWinListeners, `第 ${round + 1} 轮销毁后监听必须 +0`);
  }
});

test('TC-V067-05: v0.6.7.0 全仓版本对齐 + <=450L / 0空catch + 跨仓 ReleaseBundleAuditor 0 B 物理剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/post-process/PostProcessShaderSources.js', 450],
    ['rendering/post-process/ThreePostProcessComposer.js', 450],
    ['rendering/sky/ProceduralSkyAndClouds.js', 420],
    ['editor/EditorPanelResizeAndLayout.js', 210],
    ['editor/EditorPanelWindowManager.js', 200],
    ['editor/RenderDebugInspectorPanel.js', 400],
    ['editor/ObjectInspectorPanel.js', 400],
    ['editor/EditorTransportBar.js', 360],
    ['editor/SceneGraphOutlinerPanel.js', 360],
    ['editor/ViewportPickFilterAndColliderRay.js', 195],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/mountFtDevToolsDefault.js', 320],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }

  // 跨仓验证新增 EditorPanelResizeAndLayout.js 严格 0 B 物理剥离
  const packagerPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'cross-platform-shell', 'WebBundlePackager.js');
  const auditorPath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'qa-automation-toolkit', 'ReleaseBundleAuditor.js');
  const { packageReleaseWebBundle } = await import(`file:///${packagerPath.replace(/\\/g, '/')}`);
  const { auditReleaseBundle } = await import(`file:///${auditorPath.replace(/\\/g, '/')}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v067-strip-'));
  try {
    const src = path.join(tmpRoot, 'game');
    const out = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('release-clean');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'EditorPanelResizeAndLayout.js'), path.join(src, 'FTEngine', 'editor', 'EditorPanelResizeAndLayout.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'mountFtDevToolsDefault.js'), path.join(src, 'FTEngine', 'editor', 'mountFtDevToolsDefault.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: src,
      outputDirectory: out,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0670-strip-check', productName: 'FTEngine v0.6.7.0', appIdentifier: 'com.feitu.v0670',
        version: '0.6.7.0', semverVersion: '0.6.7', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: out, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `Release 剥离体检失败: ${JSON.stringify(audit.violations)}`);
    assert.equal(fs.existsSync(path.join(out, 'FTEngine', 'editor')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

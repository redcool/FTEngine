// Decision128RenderPipelineAndEditorAuditFixes.test.mjs — 决策 #128 (T-20261228-001) 全量 6 组审核缺陷回归门禁测试。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWebGpuSoftParticlesPass } from '../foundation/post-process/WebGpuSoftParticlesPass.js';
import { createFtRenderPassRegistry } from '../foundation/render-pipeline/FtRenderPassRegistry.js';
import { createFtRenderPipelineControl } from '../foundation/render-pipeline/FtRenderPipelineControl.js';
import { createCustomCallbackPass } from '../foundation/render-pipeline/FtBuiltinSfcPasses.js';
import { createFtCameraStack } from '../foundation/render-pipeline/FtCameraStack.js';
import { createFtShaderHotReloadPanel } from '../editor/FtShaderHotReloadPanel.js';
import { createFtInspectorPanel, escapeHtml } from '../editor/FtInspectorPanel.js';
import * as GizmoAxisPicker from '../editor/GizmoAxisPicker.js';
import * as WebGpuGizmo2dOverlay from '../editor/WebGpuGizmo2dOverlay.js';
import { createFlyCameraController } from '../world/camera/FlyCameraController.js';
import { createWebGpuVirtualMeshRenderer, DEFAULT_FT_PBR_MATERIALS, packFtvmAssetsToGpuMegabuffer } from '../foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dir, '..');

function createMockElement(tagName) {
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    className: '',
    id: '',
    dataset: {},
    style: { cssText: '' },
    children: [],
    listeners: new Map(),
    _text: '',
    _html: '',
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      contains(c) { return this.set.has(c); },
    },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); },
    get innerHTML() { return this._html; },
    set innerHTML(v) {
      this._html = String(v ?? '');
      if (this._html === '') this.children = [];
    },
    appendChild(child) { this.children.push(child); return child; },
    append(...nodes) { for (const n of nodes) this.children.push(n); },
    remove() {},
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    },
    querySelector(sel) {
      if (sel === '.ft-insp-body') {
        if (!this._bodyEl) this._bodyEl = createMockElement('div');
        return this._bodyEl;
      }
      if (sel === '.ft-insp-hdr') {
        if (!this._hdrEl) this._hdrEl = createMockElement('div');
        return this._hdrEl;
      }
      return createMockElement('div');
    },
  };
  return el;
}

function collectAllNodes(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const ch of (root.children || [])) collectAllNodes(ch, out);
  return out;
}

test('D128-01 [P0] FtUncappedRafBridge 与 FTEngine/index.js 严守 Import Pure 零顶层劫持 rAF，显式安装默认尊重 VSync 且 dispose 100% 还原', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  let nativeCalls = 0;
  const nativeRaf = (cb) => { nativeCalls += 1; return nativeCalls; };
  const nativeCaf = () => {};
  const listeners = new Map();
  const mockWin = {
    location: { search: '' },
    requestAnimationFrame: nativeRaf,
    cancelAnimationFrame: nativeCaf,
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
  };
  const mockDoc = {
    readyState: 'complete',
    body: createMockElement('body'),
    head: createMockElement('head'),
    createElement: (t) => createMockElement(t),
    getElementById: () => null,
    addEventListener() {},
  };
  globalThis.window = mockWin;
  globalThis.document = mockDoc;
  try {
    const bridgeMod = await import(`../foundation/render-pipeline/FtUncappedRafBridge.js?d128_pure=${Date.now()}`);
    await import(`../index.js?d128_pure=${Date.now()}`);
    assert.equal(mockWin.requestAnimationFrame, nativeRaf, '导入模块绝不可篡改 window.requestAnimationFrame');
    assert.equal(mockWin.cancelAnimationFrame, nativeCaf, '导入模块绝不可篡改 window.cancelAnimationFrame');
    assert.equal(mockWin.__ftUncappedBridge, undefined, '导入模块绝不可静默挂载 window.__ftUncappedBridge');

    const bridge = bridgeMod.installFtUncappedRafBridge(mockWin, { defaultUncapped: false });
    assert.equal(bridge.isUncapped(), false, '显式安装 defaultUncapped:false 必须默认尊重 VSync');
    mockWin.requestAnimationFrame(() => {});
    assert.equal(nativeCalls, 1, 'VSync 模式下应直接透传原生 requestAnimationFrame');
    bridge.setUncapped(true);
    assert.equal(bridge.isUncapped(), true);
    bridge.dispose();
    assert.equal(mockWin.requestAnimationFrame, nativeRaf, 'dispose() 必须 100% 还原原生 requestAnimationFrame');
    assert.equal(mockWin.cancelAnimationFrame, nativeCaf, 'dispose() 必须 100% 还原原生 cancelAnimationFrame');
    assert.equal(mockWin.__ftUncappedBridge, undefined);
  } finally {
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }

  const devServerSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'dev-server.mjs'), 'utf8');
  assert.match(devServerSrc, /installFtUncappedRafBridge\(window,\s*\{\s*defaultUncapped:\s*false\s*\}\)/, 'dev-server 应显式传 defaultUncapped:false');
});

test('D128-02 [P1] WebGpuSoftParticlesPass 稳态 5 帧仅创建 1 次 GPUBindGroup，且合法 0 参数 (intensity=0, windSpeed=0) 不被覆写', () => {
  globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
  globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2 };
  let bindGroupCount = 0;
  let lastUniform = null;
  const mockDevice = {
    createBuffer: () => ({ destroy() {} }),
    createTexture: () => ({ createView: () => ({ id: 'white_shadow' }), destroy() {} }),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({ id: 'layout0' }) }),
    createBindGroup: () => { bindGroupCount += 1; return { id: `bg_${bindGroupCount}` }; },
    queue: {
      writeBuffer(_buf, _off, data) { lastUniform = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)); },
      writeTexture() {},
    },
  };
  const pass = createWebGpuSoftParticlesPass({ device: mockDevice, enabled: true, particleCount: 24, intensity: 0, windSpeed: 0 });
  assert.equal(pass.getStats().intensity, 0, '构造传 intensity:0 不应被默认值覆写');
  assert.equal(pass.getStats().windSpeed, 0, '构造传 windSpeed:0 不应被默认值覆写');

  const depthViewA = { id: 'depthA' };
  const depthViewB = { id: 'depthB' };
  const shadowViewA = { id: 'shadowA' };
  const hdrView = { id: 'hdr' };
  const mockEnc = {
    beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
  };

  // intensity=0 时合法早退 0 绘制；调为 0.65 后稳态连续 5 帧仅建 1 次 GPUBindGroup 且 windSpeed 保持 0
  const vp16 = new Float32Array(16);
  const invVp16 = new Float32Array(16);
  assert.equal(pass.encode(mockEnc, { vp16, invVp16, camPos3: [0, 5, 10], width: 1280, height: 720, hdrView, mergedDepthView: depthViewA, ssShadowView: shadowViewA, timeSec: 0 }), false);
  assert.equal(bindGroupCount, 0);

  pass.setIntensity(0.65);
  for (let i = 0; i < 5; i += 1) {
    const drew = pass.encode(mockEnc, { vp16, invVp16, camPos3: [0, 5, 10], width: 1280, height: 720, hdrView, mergedDepthView: depthViewA, ssShadowView: shadowViewA, timeSec: i * 0.016 });
    assert.equal(drew, true);
  }
  assert.equal(bindGroupCount, 1, '稳态连续 5 帧同一视图下应仅创建 1 次 GPUBindGroup');
  assert.ok(Math.abs(lastUniform[51] - 0.65) < 1e-5, 'Uniform 中 intensity (slot 51) 应为 0.65');
  assert.equal(lastUniform[55], 0, 'Uniform 中 windSpeed (slot 55) 应保持 0');

  pass.encode(mockEnc, { vp16, invVp16, camPos3: [0, 5, 10], width: 1280, height: 720, hdrView, mergedDepthView: depthViewB, ssShadowView: shadowViewA, timeSec: 0.1 });
  assert.equal(bindGroupCount, 2, 'depthView 变化时应自动重建并缓存新 GPUBindGroup');

  pass.setIntensity(0);
  pass.setWindSpeed(2.5);
  pass.setWindSpeed(0);
  assert.equal(pass.getStats().intensity, 0);
  assert.equal(pass.getStats().windSpeed, 0);
  pass.dispose();
});

test('D128-03 [P1] ShaderHotReloadPanel 解绑 windowManager + Inspector 防 XSS 注入 + SFC 零监听早退与共享回调保护', () => {
  // 1) FtShaderHotReloadPanel dispose 必须调用 unregisterPanel('ft_shader_hotreload')
  const registered = new Set();
  let unregisterCalls = 0;
  const mockWinMgr = {
    registerPanel(cfg) {
      registered.add(cfg.id);
      return { setHidden() {}, bringToFront() {}, dispose() {} };
    },
    unregisterPanel(id) {
      unregisterCalls += 1;
      registered.delete(id);
    },
  };
  const mockRegistry = { listTargets: () => [], onChange: () => () => {} };
  for (let round = 0; round < 4; round += 1) {
    const panel = createFtShaderHotReloadPanel({ registry: mockRegistry, windowManager: mockWinMgr, container: null });
    panel.dispose();
  }
  assert.equal(unregisterCalls, 4, '4 轮销毁必须 4 次调用 unregisterPanel("ft_shader_hotreload")');
  assert.equal(registered.size, 0);

  // 2) FtInspectorPanel 防含尖括号/XSS 资产名与材质名注入 DOM
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  const prevDoc = globalThis.document;
  const mockBody = createMockElement('body');
  globalThis.document = {
    body: mockBody,
    head: createMockElement('head'),
    createElement: (t) => createMockElement(t),
    getElementById: () => null,
  };
  try {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const matName = '<LOD0>&"Rock"';
    const insp = createFtInspectorPanel({
      container: mockBody,
      initiallyOpen: true,
      listQuickTargets: () => [{ kind: 'mesh', id: 0, label: xssPayload }],
      getMaterial: () => ({ id: 0, name: matName, roughness: 0.5, metallic: 0.1, ao: 0.9, dust: 0, emissiveStr: 0, albedo: [1, 1, 1] }),
    });
    insp.setSelection({ kind: 'mesh', id: 0, label: xssPayload, meshName: '<MeshA>', materialId: 0, position: [1, 2, 3], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
    const allNodes = collectAllNodes(mockBody.children[0]._bodyEl);
    assert.equal(allNodes.some((n) => n.tagName === 'IMG'), false, '绝不可由恶意名称注入 IMG 标签');
    assert.equal(allNodes.some((n) => n.textContent === xssPayload), true, '原始名称应作为纯文本安全呈现');
    assert.equal(allNodes.some((n) => n.textContent.includes(matName)), true, '含尖括号材质名应安全作为 textContent');
    insp.dispose();
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }

  // 3) FtRenderPipelineControl 零监听早退 + createCustomCallbackPass 共享回调重载不被误销毁
  const controlSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'render-pipeline', 'FtRenderPipelineControl.js'), 'utf8');
  assert.match(controlSrc, /if\s*\(\s*changeListeners\.size\s*===\s*0\s*\)\s*return;/, 'emitRecipeChange 必须零监听早退');

  let sharedExec = 0;
  let sharedDestroy = 0;
  let ownedDestroy = 0;
  const sharedHandler = {
    onExecute() { sharedExec += 1; },
    onDestroy() { sharedDestroy += 1; },
  };
  const ownedHandler = {
    onExecute() {},
    onDestroy() { ownedDestroy += 1; },
  };
  const passRegistry = createFtRenderPassRegistry();
  passRegistry.registerPassType('custom_callback', createCustomCallbackPass);
  const sfc = createFtRenderPipelineControl({
    passRegistry,
    services: { callbacks: { shared_pass: sharedHandler, owned_pass: ownedHandler } },
  });
  const recipe = {
    name: 'd128_reload_test',
    features: [
      { id: 'f_shared', type: 'custom_callback', params: { callbackKey: 'shared_pass' } },
      { id: 'f_owned', type: 'custom_callback', params: { callbackKey: 'owned_pass', ownsHandler: true } },
    ],
  };
  sfc.loadPipelineRecipe(recipe);
  sfc.loadPipelineRecipe(recipe); // 重载不应销毁共享 handler，但应销毁 ownsHandler:true 的 handler
  assert.equal(sharedDestroy, 0, '未声明 ownsHandler:true 的共享回调在配方重载时绝不可被误销毁');
  assert.equal(ownedDestroy, 1, '声明 ownsHandler:true 的独占回调在配方重载时应正常释放');
  sfc.executeFrame({}, {});
  assert.equal(sharedExec, 1, '重载后共享回调必须依然正常执行');
  sfc.dispose();
  assert.equal(sharedDestroy, 0);
  assert.equal(ownedDestroy, 2);
});

test('D128-04 [P1] 4 大膨胀核心文件及新拆辅助子模块全部 <=450L 且导出 100% 向后兼容', () => {
  const files = [
    'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js',
    'foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js',
    'editor/WebGpuGizmo2dOverlay.js',
    'editor/WebGpuGizmo2dSvgRenderer.js',
    'editor/GizmoAxisPicker.js',
    'editor/GizmoAxisGeometryMath.js',
    'world/camera/FlyCameraController.js',
    'world/camera/FlyCameraPoseMath.js',
  ];
  for (const rel of files) {
    const lines = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 行数 ${lines}L 超出 <=450L 规范上限`);
  }
  const inspLines = fs.readFileSync(path.join(ENGINE_ROOT, 'editor/FtInspectorPanel.js'), 'utf8').split(/\r?\n/).length;
  assert.ok(inspLines <= 360, `FtInspectorPanel.js 行数 ${inspLines}L 应 <=360L`);

  // 验证 100% 导出完整可用
  for (const fn of ['computeGizmoScreenScale', 'computeGizmoAxesWorld', 'projectWorldToScreenPx', 'computePickRayFromPointerPx', 'pickGizmoHandle', 'projectRayOntoGizmoAxis', 'projectRayOntoGizmoPlane', 'computeSignedAngleDegreesOnPlane', 'applyGizmoAxisDragDelta']) {
    assert.equal(typeof GizmoAxisPicker[fn], 'function', `GizmoAxisPicker 必须继续导出 ${fn}`);
  }
  assert.equal(typeof WebGpuGizmo2dOverlay.createWebGpuGizmo2dOverlay, 'function');
  assert.equal(typeof WebGpuGizmo2dOverlay.directionToEulerDeg, 'function');
  assert.equal(typeof WebGpuGizmo2dOverlay.eulerDegToDirection, 'function');
  assert.equal(typeof createFlyCameraController, 'function');
  assert.equal(typeof createWebGpuVirtualMeshRenderer, 'function');
  assert.equal(typeof packFtvmAssetsToGpuMegabuffer, 'function');
  assert.ok(Array.isArray(DEFAULT_FT_PBR_MATERIALS));
});

test('D128-05 [P1] 清零 record-visual-regression.mjs 与 EditorLayoutManager.js 空 catch + Browser.close 优雅退出 + CHROME_PATH 优先', () => {
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  const targets = [
    'tools/record-visual-regression.mjs',
    'editor/EditorLayoutManager.js',
    'foundation/render-pipeline/FtUncappedRafBridge.js',
    'foundation/post-process/WebGpuSoftParticlesPass.js',
    'foundation/render-pipeline/FtRenderPipelineControl.js',
    'foundation/render-pipeline/FtBuiltinSfcPasses.js',
    'foundation/render-pipeline/FtCameraStack.js',
    'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js',
    'foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js',
    'editor/FtInspectorPanel.js',
    'editor/FtShaderHotReloadPanel.js',
    'editor/WebGpuGizmo2dOverlay.js',
    'editor/WebGpuGizmo2dSvgRenderer.js',
    'editor/GizmoAxisPicker.js',
    'editor/GizmoAxisGeometryMath.js',
    'world/camera/FlyCameraController.js',
    'world/camera/FlyCameraPoseMath.js',
  ];
  for (const rel of targets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const hits = src.match(emptyCatchRe) || [];
    assert.equal(hits.length, 0, `${rel} 存在 ${hits.length} 处空 catch`);
  }

  const recSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'tools/record-visual-regression.mjs'), 'utf8');
  assert.match(recSrc, /process\.env\.CHROME_PATH/, 'findChrome 必须优先支持 process.env.CHROME_PATH');
  assert.match(recSrc, /Browser\.close/, 'finally 必须优先发送 Browser.close 优雅退出');
  assert.doesNotMatch(recSrc, /taskkill/i, '严禁使用 taskkill');
  assert.doesNotMatch(recSrc, /(?:^|[\s"'`(,=])[A-Za-z]:[/\\]/, 'tools 脚本中不应硬编码 Windows 盘符');
});

test('D128-06 [P2] FtCameraStack.updateCamera 拒绝 NaN 与负值 near/far/orthoHalfHeight 污染相机记录', () => {
  const stack = createFtCameraStack();
  stack.registerCamera({ id: 'main', near: 0.5, far: 1200, orthoHalfHeight: 18 });
  stack.updateCamera('main', { near: Number.NaN, far: -100, orthoHalfHeight: 0 });
  let cam = stack.getCamera('main');
  assert.equal(cam.near, 0.5, 'NaN near 不应污染原值');
  assert.equal(cam.far, 1200, '负值 far 不应污染原值');
  assert.equal(cam.orthoHalfHeight, 18, '零值 orthoHalfHeight 不应污染原值');

  stack.updateCamera('main', { near: -2, far: Number.NaN, orthoHalfHeight: -5 });
  cam = stack.getCamera('main');
  assert.equal(cam.near, 0.5);
  assert.equal(cam.far, 1200);
  assert.equal(cam.orthoHalfHeight, 18);

  stack.updateCamera('main', { near: 2.0, far: 1.5 }); // far <= near 被拒绝
  cam = stack.getCamera('main');
  assert.equal(cam.near, 2.0);
  assert.ok(cam.far > cam.near, 'far 必须始终大于 near');

  stack.updateCamera('main', { near: 0.25, far: 500, orthoHalfHeight: 32 });
  cam = stack.getCamera('main');
  assert.equal(cam.near, 0.25);
  assert.equal(cam.far, 500);
  assert.equal(cam.orthoHalfHeight, 32);
});

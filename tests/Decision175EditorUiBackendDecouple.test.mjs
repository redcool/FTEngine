// Decision175EditorUiBackendDecouple.test.mjs — 决策 #175 Wave 1C editor/ui 去 Three.js 直调解耦与架构文档守门单测（<=200L · 0 盘符）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFtMockWeb3dDriver } from '../backend-adapter/FtMockWeb3dDriver.js';
import { stripJsComments } from '../tools/audit-three-usage.mjs';
import { createSdfTextRenderer, SDF_TEXT_PRESETS, resolveUiBackendAdapter } from '../ui/index.js';
import { createSplitScreenViewportManager } from '../ui/splitscreen-ui-timeline/SplitScreenViewportManager.js';
import { createFtUiCompressedTextureLoader } from '../ui/FtUiCompressedTextureLoader.js';
import { createEditorSceneCamera } from '../editor/EditorSceneCamera.js';
import { createInstancedElementPickProxy } from '../editor/InstancedPickProxyHelper.js';
import { createViewportObjectPicker } from '../editor/ViewportObjectPicker.js';
import { focusCameraOnTargetObject } from '../editor/WorkspaceUndoCommands.js';
import { createPhysicsColliderWireframeOverlay } from '../editor/PhysicsColliderWireframeOverlay.js';
import { createMcpSceneAndObjectHandlers } from '../editor/FtEngineMcpSceneAndObjectHandlers.js';
import { createFtSceneGraphGizmoBridge } from '../editor/FtSceneGraphGizmoBridge.js';
import { createFtSceneGraphWorld, createFtSceneTransactionBus } from '../foundation/scene-graph/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');
const DOCS_ROOT = path.join(ENGINE_ROOT, 'docs');

test('TC-D175-TA-01: ui/ 零 Three.js 驱动实跑 (FtMockWeb3dDriver 4轮 +0/+0) + 分屏/压缩纹理适配器 + 0 editor 依赖', async () => {
  const mockDriver = createFtMockWeb3dDriver();
  const mockScene = mockDriver.createGroup('UiScene');
  for (let round = 0; round < 4; round += 1) {
    const sdf = createSdfTextRenderer({ backendAdapter: mockDriver, scene: mockScene, prewarmChars: 'FT' });
    assert.ok(sdf.mesh && sdf.atlasTexture, '应通过 IFtWeb3dBackendDriver 创建实例化文字网格与 R8 图集');
    sdf.upsertTextItem('sign', { preset: SDF_TEXT_PRESETS.SIGNPOST, text: 'FT', worldPosition: [0, 2, -4] });
    sdf.update({ camera: { position: { x: 0, y: 2, z: 0 }, matrixWorld: mockDriver.math.createMat4() } });
    sdf.dispose();
  }
  assert.equal(mockDriver.getResourceLedger().active, 0, '4 轮 SdfTextRenderer 生命周期后 Mock 驱动活跃资源须严格归零');
  assert.equal(resolveUiBackendAdapter({ backendAdapter: mockDriver }).capabilities().driverName, 'mock');

  const splitMgr = createSplitScreenViewportManager({ canvasWidth: 1280, canvasHeight: 720, mode: 'horizontal', playerCount: 2 });
  let renderCalls = 0;
  const mockRenderer = { setViewport() {}, setScissor() {}, setScissorTest() {}, clear() {}, clearDepth() {}, render() { renderCalls += 1; } };
  const splitRes = splitMgr.renderWithBackendRenderer({ getRenderer: () => mockRenderer }, mockScene, { p1: { aspect: 1 }, p2: { aspect: 1 } });
  assert.equal(splitRes.renderedCount, 2);
  assert.equal(renderCalls, 2);

  const uiTexLoader = createFtUiCompressedTextureLoader({ backendAdapter: mockDriver, capabilities: { bc7: false, astc: false } });
  const loaded = await uiTexLoader.loadUiTexture({ id: 'hud_icon', width: 32, height: 32, noCommercial: true });
  assert.equal(loaded.format, 'rgba8-srgb');
  uiTexLoader.dispose();

  for (const rel of ['ui/FtUiBackendBridge.js', 'ui/SdfTextRenderer.js', 'ui/FtUiCompressedTextureLoader.js', 'ui/splitscreen-ui-timeline/SplitScreenViewportManager.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/(?:from\s+['"][^'"]*editor\/|import\s*\(\s*['"][^'"]*editor\/)/.test(src), false, `${rel} 严禁依赖 editor/`);
  }
});

test('TC-D175-TA-02: editor/ 首批 7 模块零 Three.js 驱动 (FtMockWeb3dDriver) 端到端实跑 + 4 轮 +0/+0', () => {
  const mockDriver = createFtMockWeb3dDriver();
  const mockScene = mockDriver.createGroup('EditorScene');
  const mockCam = {
    position: mockDriver.math.createVec3(0, 4, 8), fov: 55, aspect: 1.6,
    lookAt(x, y, z) { this.lastLookAt = typeof x === 'object' ? [x.x, x.y, x.z] : [x, y, z]; },
    getWorldDirection(out) { return out.set(0, -0.2, -1); },
    updateMatrixWorld() {},
  };

  const edCam = createEditorSceneCamera({ backendAdapter: mockDriver, threeCamera: mockCam });
  assert.equal(edCam.enter(mockCam), true);
  assert.equal(edCam.focusObject({ position: { x: 2, y: 1, z: -3 }, geometry: { boundingBox: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } } } }), true);
  edCam.dispose();

  const instMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, -2, 1]);
  const mockInst = {
    uuid: 'inst_1', name: 'TowerBatch', isInstancedMesh: true, count: 1, visible: true,
    geometry: { boundingBox: { min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 4, z: 1 } } },
    instanceMatrix: { needsUpdate: false }, userData: {},
    getMatrixAt(_idx, out) { out.elements.set(instMat); },
    setMatrixAt(_idx, m) { instMat.set(m.elements); },
  };
  const proxy = createInstancedElementPickProxy(mockInst, 0, { backendAdapter: mockDriver });
  proxy.position.x = 9;
  const updatedAabb = proxy.syncProxyToInstanceMatrix();
  assert.equal(updatedAabb.min.x, 8);
  assert.equal(focusCameraOnTargetObject(mockDriver, mockCam, proxy), true);

  const mockPhysics = { listStaticColliders: () => [{ id: 'wall_a', shape: { type: 'aabb', min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 2, z: 1 } } }], listDynamicBodies: () => [] };
  for (let round = 0; round < 4; round += 1) {
    const wire = createPhysicsColliderWireframeOverlay({ backendAdapter: mockDriver, scene: mockScene, physicsWorld: mockPhysics, initialEnabled: true });
    assert.equal(wire.getStats().hasBackendMesh, true);
    assert.ok(wire.getStats().segmentCount > 0);
    wire.dispose();
  }
  assert.equal(mockDriver.getResourceLedger().active, 0, '4 轮 PhysicsColliderWireframeOverlay 生命周期后活跃资源须严格归零');

  const picker = createViewportObjectPicker({ backendAdapter: mockDriver, scene: mockScene, camera: mockCam });
  picker.setSelectedObject(proxy);
  picker.dispose();

  const mcp = createMcpSceneAndObjectHandlers({ backendAdapter: mockDriver, scene: mockScene, camera: mockCam, triggerRender() {} });
  assert.deepEqual(mcp['ftengine.camera.get']().direction, [0, -0.2, -1]);

  const world = createFtSceneGraphWorld();
  const bus = createFtSceneTransactionBus({ world });
  const gizmoBridge = createFtSceneGraphGizmoBridge({ backendAdapter: mockDriver, world, bus, scene: mockScene, camera: mockCam });
  gizmoBridge.dispose();
});

test('TC-D175-TA-03: 迁移文件 0 裸 THREE.* + 跨 3D 框架设计手册入库 + build-help-docs --check 0 死链 0 孤儿', () => {
  const clearedFiles = [
    'ui/FtUiBackendBridge.js', 'ui/SdfTextRenderer.js', 'ui/FtUiCompressedTextureLoader.js',
    'ui/splitscreen-ui-timeline/SplitScreenViewportManager.js', 'editor/FtEditorBackendBridge.js',
    'editor/EditorSceneCamera.js', 'editor/FtEngineMcpSceneAndObjectHandlers.js',
    'editor/FtSceneGraphGizmoBridge.js', 'editor/InstancedPickProxyHelper.js',
    'editor/ViewportPickFilterAndColliderRay.js', 'editor/ViewportObjectPicker.js',
    'editor/WorkspaceUndoCommands.js', 'editor/PhysicsColliderWireframeOverlay.js',
  ];
  for (const rel of clearedFiles) {
    const stripped = stripJsComments(fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8'));
    assert.equal(/\bfrom\s+['"]three/.test(stripped), false, `${rel} 不得含裸 from 'three'`);
    assert.equal(/\bTHREE\.[A-Za-z_]\w*/.test(stripped), false, `${rel} 不得含裸 THREE.* 引用`);
  }

  const manualRel = 'architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md';
  const manualText = fs.readFileSync(path.join(DOCS_ROOT, manualRel), 'utf8');
  assert.ok(manualText.split(/\r?\n/).length <= 220, '跨 3D 框架设计手册必须 <= 220L');
  for (const token of ['IFtWeb3dBackendDriver', 'FtThreeBackendDriver', 'FtMockWeb3dDriver', 'audit:three', 'FtUiBackendBridge', 'FtEditorBackendBridge']) {
    assert.ok(manualText.includes(token), `设计手册缺少核心契约词: ${token}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(DOCS_ROOT, 'docs-manifest.json'), 'utf8'));
  assert.equal(manifest.documents.some((entry) => entry.path === manualRel), true, 'docs-manifest.json 须登记架构手册');
  assert.equal(fs.readFileSync(path.join(DOCS_ROOT, 'README.md'), 'utf8').includes(manualRel), true, 'docs/README.md 须链接架构手册');

  const checkOut = execFileSync(process.execPath, [path.join(ENGINE_ROOT, 'tools', 'build-help-docs.mjs'), '--check'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  assert.ok(checkOut.includes('PASS') && checkOut.includes('断链: 0') && checkOut.includes('盘符泄漏: 0'));
});

test('TC-D175-TA-04: 全 editor/ 0 innerHTML + 卫生门禁 (<=200L/0 空 catch/0 盘符) + --release 保留 ui/ 剥离 editor/docs', async () => {
  const editorFiles = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.js')) editorFiles.push(full);
    }
  };
  walk(path.join(ENGINE_ROOT, 'editor'));
  let innerHtmlHits = 0;
  for (const file of editorFiles) {
    if (stripJsComments(fs.readFileSync(file, 'utf8')).includes('.innerHTML')) innerHtmlHits += 1;
  }
  assert.equal(innerHtmlHits, 0, '全 FTEngine/editor/ 必须严格保持 TOTAL_EDITOR_INNERHTML === 0');

  const selfCode = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.ok(selfCode.split(/\r?\n/).length <= 200, '本单测文件必须 <= 200L');
  assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(selfCode), false, '严禁空 catch');
  assert.equal(/(?:^|[^A-Za-z0-9_])[A-Za-z]:\\|file:\/\/\/[A-Za-z]:\//.test(selfCode), false, '严禁硬编码盘符');

  const { packageReleaseWebBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js')).href);
  const { auditReleaseBundle } = await import(pathToFileURL(path.join(TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js')).href);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-d175-ta-release-'));
  try {
    const src = path.join(staging, 'game');
    const dist = path.join(staging, 'dist');
    fs.mkdirSync(path.join(src, 'FTEngine', 'ui'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(src, 'FTEngine', 'docs', 'architecture'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(src, 'main.js'), "console.log('d175-ta');\n");
    fs.copyFileSync(path.join(ENGINE_ROOT, 'ui', 'FtUiBackendBridge.js'), path.join(src, 'FTEngine', 'ui', 'FtUiBackendBridge.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FtEditorBackendBridge.js'), path.join(src, 'FTEngine', 'editor', 'FtEditorBackendBridge.js'));
    fs.copyFileSync(path.join(DOCS_ROOT, 'architecture', 'FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md'), path.join(src, 'FTEngine', 'docs', 'architecture', 'FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md'));
    await packageReleaseWebBundle({
      projectRootDirectory: src, outputDirectory: dist, engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: TOOLS_ROOT,
      shellConfig: { projectId: 'd175-ta', productName: 'FTEngine D175 TA', appIdentifier: 'com.feitu.d175ta', version: '0.24.0.0', semverVersion: '0.24.0', commercialMode: 'no-commercial', entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
    });
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'ui', 'FtUiBackendBridge.js')), true, '--release 必须保留 L2 ui/FtUiBackendBridge.js');
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'editor')), false, '--release 必须 0 B 物理剥离 editor/');
    assert.equal(fs.existsSync(path.join(dist, 'FTEngine', 'docs')), false, '--release 必须 0 B 物理剥离 docs/');
    assert.equal(auditReleaseBundle({ bundleDirectory: dist, targetPlatform: 'web' }).passed, true);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

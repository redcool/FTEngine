// V0651TargetedFixes.test.mjs — FTEngine v0.6.5.1 定向收口回归单测（T-20261218-008：ENG-V065-01 / 02 / 03）
// 覆盖：
//   1. ENG-V065-02 [P1]：StandardMaterialDitherInjector 与 FtPbrMaterialAdapter 双向防重入守卫（任意顺序+重复调用均零重复声明 uFtDitherOpacity / ftIgnNoise，且共用同一 uniform 槽）；
//   2. ENG-V065-01 [P2]：mountFtDevToolsDefault 透传 options.hemiLight 至 RenderDebugInspectorPanel，初值准确同步；
//   3. ENG-V065-03 [P2]：createUnityEditorWorkspace 处理 FOCUS_OBJECT 优先匹配当前 selectedObject（含 InstancedElementProxy 的 uuid/名称），再回落场景遍历；
//   4. 版本号 0.6.5.1 全仓对齐 + 改动文件 <= 440L/450L + 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { injectIgnScreenDoorDither } from '../rendering/pbr/StandardMaterialDitherInjector.js';
import { upgradeMaterialToFtPbr } from '../rendering/pbr/FtPbrMaterialAdapter.js';
import { mountFtDevToolsDefault } from '../editor/mountFtDevToolsDefault.js';
import { createUnityEditorWorkspace } from '../editor/createUnityEditorWorkspace.js';
import { createInstancedElementPickProxy } from '../editor/InstancedPickProxyHelper.js';
import { createDualWindowEditorBridge, DUAL_EDITOR_MSG_TYPES } from '../editor/DualWindowEditorBridge.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMockStandardMaterial(name = 'HeroMat') {
  const mat = {
    name,
    type: 'MeshStandardMaterial',
    side: 0,
    depthWrite: true,
    transparent: false,
    vertexColors: false,
    userData: {},
    clone() {
      return {
        ...this,
        userData: { ...(this.userData || {}) },
        clone: this.clone,
      };
    },
  };
  return mat;
}

function makeMockThreeShader() {
  return {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
    fragmentShader: [
      '#include <common>',
      'void main() {',
      '#include <normal_fragment_begin>',
      '#include <roughnessmap_fragment>',
      '#include <lights_fragment_maps>',
      '#include <lights_fragment_end>',
      '#include <opaque_fragment>',
      '#include <dithering_fragment>',
      '}',
    ].join('\n'),
  };
}

function countMatches(str, regex) {
  const m = str.match(regex);
  return m ? m.length : 0;
}

test('ENG-V065-02 [P1]: StandardDither <-> FtPbr 双向防重入守卫（任意顺序/重复调用零 GLSL 符号重定义）', () => {
  // 顺序 A：先 StandardMaterialDitherInjector，再 FtPbrMaterialAdapter
  const matA = makeMockStandardMaterial('DitherThenPbr');
  const ditherA = injectIgnScreenDoorDither(matA, { initialOpacity: 0.65, minOpacity: 0.1 });
  const pbrA = upgradeMaterialToFtPbr(matA, {});
  assert.equal(pbrA.skipped, false);
  const shaderA = makeMockThreeShader();
  pbrA.material.onBeforeCompile(shaderA, null);

  assert.equal(countMatches(shaderA.fragmentShader, /uniform\s+float\s+uFtDitherOpacity\s*;/g), 1, '先 Dither 后 FT_PBR 不得重复声明 uFtDitherOpacity');
  assert.equal(countMatches(shaderA.fragmentShader, /uniform\s+float\s+uFtDitherMinOpacity\s*;/g), 1, '先 Dither 后 FT_PBR 不得重复声明 uFtDitherMinOpacity');
  assert.equal(countMatches(shaderA.fragmentShader, /float\s+ftIgnNoise\s*\(/g), 1, '先 Dither 后 FT_PBR 不得重复定义 ftIgnNoise');
  // 双向共享同一 uniform 对象引用：通过原 ditherA.setOpacity 修改可即时驱动 FT_PBR
  ditherA.setOpacity(0.42);
  assert.equal(pbrA.uniforms.uFtDitherOpacity.value, 0.42);
  assert.equal(shaderA.uniforms.uFtDitherOpacity.value, 0.42);

  // 顺序 B：先 FtPbrMaterialAdapter，再 StandardMaterialDitherInjector
  const matB = makeMockStandardMaterial('PbrThenDither');
  const pbrB = upgradeMaterialToFtPbr(matB, { ditherOpacity: 0.9 });
  const ditherB = injectIgnScreenDoorDither(pbrB.material, { initialOpacity: 0.55, minOpacity: 0.12 });
  assert.equal(ditherB.reusedExistingHook, true, '已由 FT_PBR 接管时应直接复用统一 Uniform 槽而非二次包裹');
  const shaderB = makeMockThreeShader();
  pbrB.material.onBeforeCompile(shaderB, null);

  assert.equal(countMatches(shaderB.fragmentShader, /uniform\s+float\s+uFtDitherOpacity\s*;/g), 1, '先 FT_PBR 后 Dither 不得重复声明 uFtDitherOpacity');
  assert.equal(countMatches(shaderB.fragmentShader, /uniform\s+float\s+uFtDitherMinOpacity\s*;/g), 1, '先 FT_PBR 后 Dither 不得重复声明 uFtDitherMinOpacity');
  assert.equal(countMatches(shaderB.fragmentShader, /float\s+ftIgnNoise\s*\(/g), 1, '先 FT_PBR 后 Dither 不得重复定义 ftIgnNoise');
  ditherB.setOpacity(0.33);
  assert.equal(pbrB.uniforms.uFtDitherOpacity.value, 0.33);
  assert.equal(shaderB.uniforms.uFtDitherOpacity.value, 0.33);

  // 场景 C：即使已有外部自定义前置 onBeforeCompile 直接注入了 uFtDitherOpacity / ftIgnNoise，StandardDither 的 shader 级守卫亦不重复注入
  const matC = makeMockStandardMaterial('CustomPreInjected');
  matC.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      '#include <common>\nuniform float uFtDitherOpacity;\nfloat ftIgnNoise(vec2 p) { return 0.5; }\n'
    );
  };
  injectIgnScreenDoorDither(matC, { initialOpacity: 0.7 });
  const shaderC = makeMockThreeShader();
  matC.onBeforeCompile(shaderC, null);
  assert.equal(countMatches(shaderC.fragmentShader, /uniform\s+float\s+uFtDitherOpacity\s*;/g), 1);
  assert.equal(countMatches(shaderC.fragmentShader, /float\s+ftIgnNoise\s*\(/g), 1);

  // 场景 D：重复调用 StandardDither 幂等
  const ditherC2 = injectIgnScreenDoorDither(matC, { initialOpacity: 0.25 });
  assert.equal(ditherC2.reusedExistingHook, true);
  assert.equal(ditherC2.getOpacity(), 0.25);
});

test('ENG-V065-01 [P2]: mountFtDevToolsDefault 透传 options.hemiLight 至 RenderDebugInspectorPanel 并同步初值', () => {
  const fakeHemiLight = { isHemisphereLight: true, intensity: 0.62 };
  const fakeSunLight = { isDirectionalLight: true, intensity: 2.35 };
  const dt = mountFtDevToolsDefault({
    isDev: true,
    sunLight: fakeSunLight,
    hemiLight: fakeHemiLight,
    documentObj: null,
    windowObj: null,
  });
  const state = dt.renderInspector.getState();
  assert.ok(Math.abs(state.hemiIntensity - 0.62) < 1e-6, `hemiIntensity 应同步为 0.62，实际为 ${state.hemiIntensity}`);
  assert.ok(Math.abs(state.sunIntensity - 2.35) < 1e-6);

  // 修改滑块值应直接驱动传入的 hemiLight
  dt.renderInspector.setParam('hemiIntensity', 0.85);
  assert.ok(Math.abs(fakeHemiLight.intensity - 0.85) < 1e-6);
  dt.dispose();
});

test('ENG-V065-03 [P2]: createUnityEditorWorkspace 处理 FOCUS_OBJECT 优先匹配当前 selectedObject（含 InstancedElementProxy）', () => {
  // 模拟一个不在 threeScene.children 中的虚拟 InstancedElementProxy + 场景内普通物体
  const sceneBuilding = {
    uuid: 'scene-bldg-01',
    name: 'WatchTower_Main',
    position: { x: 10, y: 2, z: -8 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    children: [],
    traverse(fn) { fn(this); },
  };
  const rootScene = {
    uuid: 'root-scene',
    name: 'WorldScene',
    children: [sceneBuilding],
    traverse(fn) { fn(this); sceneBuilding.traverse(fn); },
  };

  // 构造轻量 InstancedElementProxy（不在 rootScene 树中）
  const mockInstancedMesh = {
    uuid: 'inst-mesh-city',
    name: 'CityTowers',
    isInstancedMesh: true,
    count: 2,
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    geometry: { boundingBox: { min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 8, z: 2 } } },
    instanceMatrix: { needsUpdate: false },
    userData: { instanceLabels: ['Tower_A', 'RelayTower_14'] },
    getMatrixAt(id, target) {
      target.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, id === 1 ? 54 : 0, 0, id === 1 ? -42 : 0, 1];
    },
    setMatrixAt() {},
    computeBoundingBox() {},
    computeBoundingSphere() {},
  };
  const proxy = createInstancedElementPickProxy(mockInstancedMesh, 1);
  assert.equal(proxy.name, 'RelayTower_14');

  // 使用同一 MockBroadcastChannel 测试主副窗 FOCUS_OBJECT 通信
  const channels = [];
  class MockBC {
    constructor(name) { this.name = name; this.onmessage = null; channels.push(this); }
    postMessage(data) {
      for (const ch of channels) {
        if (ch !== this && ch.name === this.name && typeof ch.onmessage === 'function') {
          ch.onmessage({ data });
        }
      }
    }
    close() { const idx = channels.indexOf(this); if (idx >= 0) channels.splice(idx, 1); }
  }

  const gameBridge = createDualWindowEditorBridge({ role: 'game', channelName: 'v0651-focus-test', BroadcastChannelCtor: MockBC });
  const editorBridge = createDualWindowEditorBridge({ role: 'editor', channelName: 'v0651-focus-test', BroadcastChannelCtor: MockBC });

  const focusedObjects = [];
  const ws = createUnityEditorWorkspace({
    threeScene: rootScene,
    dualWindowBridge: gameBridge,
    documentObj: null,
    windowObj: null,
    onFocusObject: (obj) => focusedObjects.push(obj),
  });

  // 1) 主窗当前选中虚拟 InstancedElementProxy（不在 threeScene 遍历树内）
  ws.selectObject(proxy);

  // 2) 副窗通过 uuid 发送 FOCUS_OBJECT -> 必须优先直接命中 selectedObject（proxy）！
  editorBridge.sendFocusObject(proxy.uuid, proxy.name, null);
  assert.equal(focusedObjects.length, 1);
  assert.equal(focusedObjects[0], proxy, 'FOCUS_OBJECT 按 uuid 命中当前 selectedObject 时必须直接聚焦该 proxy');

  // 3) 副窗仅通过名称（无 uuid）发送 FOCUS_OBJECT -> 也必须优先命中当前 selectedObject（proxy）！
  editorBridge.sendFocusObject('', 'RelayTower_14', null);
  assert.equal(focusedObjects.length, 2);
  assert.equal(focusedObjects[1], proxy, 'FOCUS_OBJECT 仅按名称命中当前 selectedObject 时也必须直接聚焦该 proxy');

  // 4) 副窗发送场景内另一个物体的 uuid -> 正确回落至场景遍历并聚焦 sceneBuilding！
  editorBridge.sendFocusObject('scene-bldg-01', 'WatchTower_Main', null);
  assert.equal(focusedObjects.length, 3);
  assert.equal(focusedObjects[2], sceneBuilding, '非当前 selectedObject 时应回落场景遍历命中 sceneBuilding');

  ws.dispose();
  gameBridge.disconnect();
  editorBridge.disconnect();
});

test('v0.6.5.1 版本全仓对齐 + 改动文件行数与 0 空 catch 守门', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/pbr/StandardMaterialDitherInjector.js', 220],
    ['rendering/pbr/FtPbrMaterialAdapter.js', 440],
    ['editor/mountFtDevToolsDefault.js', 450],
    ['editor/createUnityEditorWorkspace.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});

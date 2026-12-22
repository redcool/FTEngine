// V0800FtNaniteRustDagVisBuffer.test.mjs — FTEngine v0.8.0.0 Wave 2 真 FT-Nanite 集成守门单测。
// 覆盖：
//   1. SceneRenderTrackDispatcher 零拷贝消费 @ft/common/ft-nanite（传 ftvgBuffer 自动创建与回收，4 轮 +0/+0）；
//   2. FtNaniteWgslRegistry 导出全 4 套原生 WGSL（纳入 audit:shaders 真 WebGPU 编译）；
//   3. SceneXRayViewModeController 连续 6 档微 LOD 热力色区分（LOD0~LOD5+）；
//   4. v0.8.0.0 全仓版本对齐、新增/改动文件规模与 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeMultiLodMeshesToFtvg } from '@ft/common/ft-nanite/index.js';
import {
  WGSL_FT_NANITE_DAG_CULL_COMPUTE,
  WGSL_FT_NANITE_VISBUFFER_VERT,
  WGSL_FT_NANITE_VISBUFFER_FRAG,
  WGSL_FT_NANITE_VISBUFFER_RESOLVE_COMPUTE,
} from '../rendering/meshlet/FtNaniteWgslRegistry.js';
import {
  SCENE_RENDER_TRACKS,
  createSceneRenderTrackDispatcher,
} from '../rendering/pipeline/SceneRenderTrackDispatcher.js';
import {
  XRAY_VIEW_MODES,
  createSceneXRayViewModeController,
} from '../rendering/common/SceneXRayViewModeController.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThree() {
  let geoDelta = 0, meshDelta = 0, matDelta = 0;
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = s; this.y = s; this.z = s; return this; } }
  class Matrix4 { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } }
  class BufferAttribute { constructor(a, s) { this.array = a; this.itemSize = s; } }
  class BufferGeometry {
    constructor() { geoDelta += 1; this.attributes = {}; }
    setAttribute(k, v) { this.attributes[k] = v; }
    setIndex(v) { this.index = v; }
    dispose() { geoDelta -= 1; }
  }
  class ShaderMaterial {
    constructor(opts = {}) { matDelta += 1; this.uniforms = opts.uniforms; this.userData = {}; }
    dispose() { matDelta -= 1; }
  }
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.scale = new Vector3(1, 1, 1); this.visible = true; this.parent = null; this.userData = {}; }
    add(c) { c.parent = this; this.children.push(c); return this; }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parent = null; } return this; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D { constructor(g, m) { super(); this.isMesh = true; this.geometry = g; this.material = m; } }
  class InstancedMesh extends Mesh {
    constructor(g, m, c) { super(g, m); meshDelta += 1; this.isInstancedMesh = true; this.count = c; this.instanceMatrix = { array: new Float32Array(c * 16), needsUpdate: false }; }
    dispose() { meshDelta -= 1; }
  }
  return {
    THREE: { GLSL3: '300 es', DoubleSide: 2, Vector3, Matrix4, BufferAttribute, BufferGeometry, ShaderMaterial, Scene, Group, Mesh, InstancedMesh },
    counts: () => ({ geoDelta, meshDelta, matDelta }),
  };
}

function makeSimpleTetraMesh(r = 1) {
  return {
    positions: new Float32Array([0, r, 0, -r, -r, r, r, -r, r, 0, -r, -r]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]),
  };
}

test('TC-V080-01: SceneRenderTrackDispatcher 零拷贝直连 @ft/common/ft-nanite（ftvgBuffer 自动路由与 4 轮 +0/+0）', () => {
  const ftvg = encodeMultiLodMeshesToFtvg({
    lodMeshes: [
      { ...makeSimpleTetraMesh(1), error: 0 },
      { ...makeSimpleTetraMesh(1), error: 0.05 },
      { ...makeSimpleTetraMesh(1), error: 0.25 },
    ],
  });
  const { THREE, counts } = createMockThree();
  const webgpuEnv = { navigator: { gpu: { requestAdapter: async () => ({}) } } };

  for (let round = 0; round < 4; round += 1) {
    const scene = new THREE.Scene();
    const disp = createSceneRenderTrackDispatcher({
      THREE, scene,
      geometries: [{ id: 'g0' }],
      materials: [{ id: 'm0' }],
      ftvgBuffer: ftvg,
      maxInstances: 16,
      env: webgpuEnv,
    });
    disp.setInstances([
      { x: 0, y: 0, z: -4, scale: 1 },
      { x: 0, y: 0, z: -180, scale: 1 },
    ]);
    assert.equal(disp.activeTrack, SCENE_RENDER_TRACKS.FT_NANITE, 'WebGPU + ftvgBuffer 必须自动路由至 FT-Nanite 轨道');
    const st = disp.update({ position: { x: 0, y: 0, z: 0 }, fov: 56 }, { enableFrustum: false, enableConeCull: false });
    assert.equal(st.visibleTotal, 2);
    assert.ok(st.renderedTris > 0);
    disp.dispose();
  }
  assert.equal(counts().geoDelta, 0, '4 轮 FT-Nanite BufferGeometry 必须严格 +0');
  assert.equal(counts().meshDelta, 0, '4 轮 FT-Nanite InstancedMesh 必须严格 +0');
});

test('TC-V080-02: FtNaniteWgslRegistry 四件套与 X-Ray 连续 6 档 LOD 彩虹热力色完备', () => {
  for (const s of [
    WGSL_FT_NANITE_DAG_CULL_COMPUTE,
    WGSL_FT_NANITE_VISBUFFER_VERT,
    WGSL_FT_NANITE_VISBUFFER_FRAG,
    WGSL_FT_NANITE_VISBUFFER_RESOLVE_COMPUTE,
  ]) {
    assert.ok(typeof s === 'string' && s.includes('@'));
  }

  const { THREE, counts } = createMockThree();
  const scene = new THREE.Scene();
  const meshes = [];
  for (let lod = 0; lod <= 5; lod += 1) {
    const m = new THREE.InstancedMesh({ id: `g${lod}` }, { id: `m${lod}` }, 2);
    m.userData = { ftLodTier: lod, ftMeshletClusterId: lod };
    scene.add(m);
    meshes.push(m);
  }
  const xray = createSceneXRayViewModeController({ THREE, scene });
  xray.setMode(XRAY_VIEW_MODES.LOD);
  const tints = new Set(meshes.map((m) => {
    const t = m.material.uniforms.uXRayTint.value;
    return `${t.x.toFixed(2)},${t.y.toFixed(2)},${t.z.toFixed(2)}`;
  }));
  assert.equal(tints.size, 6, 'LOD0~LOD5 必须映射为 6 种互不相同的连续微 LOD 彩虹热力色');
  xray.dispose();
  meshes.forEach((m) => m.dispose());
  assert.equal(counts().matDelta, 0);
});

test('TC-V080-03: v0.8.0.0 全仓版本对齐 + 新增/改动文件规模与 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.8.0.0');
  assert.equal(PIPELINE_VERSION, '0.8.0.0');
  assert.equal(FT_GRAPHICS_VERSION, '0.8.0.0');

  const caps = [
    ['rendering/meshlet/FtNaniteWgslRegistry.js', 40],
    ['rendering/pipeline/SceneRenderTrackDispatcher.js', 220],
    ['rendering/common/SceneXRayViewModeController.js', 280],
    ['examples/showcase-catalog.js', 340],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

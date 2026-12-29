// V0800FtNaniteRustDagVisBuffer.test.mjs — FTEngine v0.8.1.0 VirtualMesh 集成与 1 秒 FPS min/avg/max 统计守门单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeMultiLodMeshesToFtvm } from '@ft/common/virtual-mesh/index.js';
import {
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
  WGSL_VIRTUAL_MESH_RESOLVE_VERT,
  WGSL_VIRTUAL_MESH_RESOLVE_FRAG,
  WGSL_HIZ_DEPTH_TO_R32_COMPUTE,
  WGSL_HIZ_DOWNSAMPLE_COMPUTE,
  WGSL_HIZ_CLEAR_COMPUTE,
} from '../rendering/meshlet/FtNaniteWgslRegistry.js';
import { createFtUnifiedSceneRenderer } from '../rendering/pipeline/FtUnifiedSceneRenderer.js';
import {
  SCENE_RENDER_TRACKS,
  createSceneRenderTrackDispatcher,
} from '../rendering/pipeline/SceneRenderTrackDispatcher.js';
import {
  XRAY_VIEW_MODES,
  createSceneXRayViewModeController,
} from '../rendering/common/SceneXRayViewModeController.js';
import { createOneSecondFpsMeter } from '../profiler/OneSecondFpsMeter.js';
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

test('TC-V080-01: SceneRenderTrackDispatcher 零拷贝直连 @ft/common/virtual-mesh（4 轮 +0/+0）', () => {
  const ftvm = encodeMultiLodMeshesToFtvm({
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
      ftvgBuffer: ftvm,
      maxInstances: 16,
      env: webgpuEnv,
    });
    disp.setInstances([
      { x: 0, y: 0, z: -4, scale: 1, rotY: 0.75 },
      { x: 0, y: 0, z: -180, scale: 1, rotY: 1.5 },
    ]);
    assert.equal(disp.activeTrack, SCENE_RENDER_TRACKS.VIRTUAL_MESH);
    disp.applyOriginShift(100, 0, -100);
    disp.applyOriginShift(-100, 0, 100);
    const st = disp.update({ position: { x: 0, y: 0, z: 0 }, fov: 56 }, { enableFrustum: false, enableConeCull: false });
    assert.equal(st.visibleTotal, 2);
    assert.ok(st.renderedTris > 0);
    disp.dispose();
  }
  assert.equal(counts().geoDelta, 0);
  assert.equal(counts().meshDelta, 0);
});

test('TC-V080-02: VirtualMesh 原生 WGSL 五件套与 X-Ray 连续 6 档 LOD 彩虹热力色完备', () => {
  for (const s of [
    WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
    WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
    WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
    WGSL_VIRTUAL_MESH_RESOLVE_VERT,
    WGSL_VIRTUAL_MESH_RESOLVE_FRAG,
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
  assert.equal(tints.size, 6);
  xray.dispose();
  meshes.forEach((m) => m.dispose());
  assert.equal(counts().matDelta, 0);
});

test('TC-V080-03: createOneSecondFpsMeter 严格按 1 秒窗口累加真实帧数并精确输出帧/GPU min·avg·max', () => {
  const meter = createOneSecondFpsMeter({ windowMs: 1000 });
  // 首帧初始化 t=1000ms，随后注入 100 帧（98 帧 10ms + 1 帧 4ms 最小 + 1 帧 16ms 最大 = 恰好 1000ms）
  assert.equal(meter.tick(1000, 0.5), null);
  let t = 1000;
  let report = null;
  for (let i = 0; i < 100; i += 1) {
    const dt = i === 10 ? 4 : i === 50 ? 16 : 10;
    const gpu = i === 10 ? 0.2 : i === 50 ? 1.8 : 0.6;
    t += dt;
    const r = meter.tick(t, gpu);
    if (r) report = r;
  }
  assert.ok(report && report.ready);
  assert.equal(report.framesInWindow, 100);
  assert.equal(report.fps, 100);
  assert.equal(report.frameMinMs, 4);
  assert.equal(report.frameAvgMs, 10);
  assert.equal(report.frameMaxMs, 16);
  assert.equal(report.gpuMinMs, 0.2);
  assert.equal(report.gpuMaxMs, 1.8);
});

test('TC-V080-04: v0.9.4.0 全仓版本对齐 + FtUnifiedSceneRenderer 统一渲染接口 4 轮 +0/+0 + 0 空 catch', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:8\.9|(?:9|[1-9]\d+)\.\d+)\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);
  for (const wgsl of [WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE, WGSL_HIZ_DEPTH_TO_R32_COMPUTE, WGSL_HIZ_DOWNSAMPLE_COMPUTE, WGSL_HIZ_CLEAR_COMPUTE]) {
    assert.ok(typeof wgsl === 'string' && wgsl.includes('@compute'));
  }
  const { THREE, counts } = createMockThree();
  const ftvm = encodeMultiLodMeshesToFtvm({
    lodMeshes: [{ ...makeSimpleTetraMesh(1), error: 0 }, { ...makeSimpleTetraMesh(1), error: 0.2 }],
  });
  for (let r = 0; r < 4; r += 1) {
    const scene = new THREE.Scene();
    const unified = await createFtUnifiedSceneRenderer({
      THREE, scene, ftvmBuffers: [ftvm], geometries: [{ id: 'g0' }], materials: [{ id: 'm0' }],
      instances: [{ x: 0, y: 0, z: -8, scale: 1 }],
      occluderBoxes: [{ id: 'wall', min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 5, z: -3 } }],
      env: {},
    });
    unified.registerStaticChunk('c0', [{ id: 'b0', min: { x: -1, y: 0, z: -9 }, max: { x: 1, y: 2, z: -7 } }]);
    unified.applyOriginShift(100, 0, -100);
    unified.applyOriginShift(-100, 0, 100);
    const idVp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    unified.update({ position: { x: 0, y: 1, z: 0 }, fov: 56 }, { vp16: idVp, enableFrustum: false, enableConeCull: false });
    assert.ok(unified.getStats().activeBackend.startsWith('webgl2_'));
    unified.dispose();
  }
  assert.equal(counts().geoDelta, 0);
  assert.equal(counts().meshDelta, 0);
  assert.equal(counts().matDelta, 0);

  const caps = [
    ['profiler/OneSecondFpsMeter.js', 100],
    ['profiler/UncappedGpuBenchmark.js', 360],
    ['rendering/meshlet/FtNaniteWgslRegistry.js', 45],
    ['rendering/pipeline/SceneRenderTrackDispatcher.js', 270],
    ['rendering/common/SceneXRayViewModeController.js', 280],
    ['examples/showcase-catalog.js', 370],
    ['examples/v0840-wasteland-scene-builder.js', 360],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

// V0760XRayAndThreeTrack100k.test.mjs — FTEngine v0.7.6.0 Wave 1 全局 X-Ray 透视镜 + 三轨自动路由 + 全部 .bat 严格 CRLF 守门单测。
// 覆盖：
//   1. SceneXRayViewModeController：6 种 X-Ray 模式（lit/meshlet/lod/earlyz/normals/wireframe）、无损还原与 4 轮 +0/+0；
//   2. FtConsoleCommandRouter：r.ViewMode 快捷指令直连 X-Ray 控制器；
//   3. SceneRenderTrackDispatcher：零拷贝消费 @ft/common/ft-instance，自动按平台在 ft_nanite / ft_instance / single_object 三轨切换与手动切换 4 轮 +0/+0；
//   4. 全仓所有 .bat 批处理脚本强制严格 CRLF（0 处裸 LF，防 cmd.exe 解析失败）+ .gitattributes 锁死；
//   5. v0.7.6.0 全仓版本对齐 + 新增/改动文件规模与 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  XRAY_VIEW_MODES,
  XRAY_VIEW_MODE_LIST,
  THREE_GLSL3_XRAY_INSTANCED_VERT,
  createSceneXRayViewModeController,
} from '../rendering/common/SceneXRayViewModeController.js';
import {
  SCENE_RENDER_TRACKS,
  resolveAutoRenderTrack,
  createSceneRenderTrackDispatcher,
} from '../rendering/pipeline/SceneRenderTrackDispatcher.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThreeScene() {
  let matDelta = 0;
  let meshDelta = 0;
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = s; this.y = s; this.z = s; return this; } }
  class Matrix4 { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } }
  class ShaderMaterial {
    constructor(opts = {}) { matDelta += 1; this.uniforms = opts.uniforms; this.wireframe = false; this.userData = {}; }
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
    THREE: { GLSL3: '300 es', DoubleSide: 2, Vector3, Matrix4, ShaderMaterial, Scene, Group, Mesh, InstancedMesh },
    counts: () => ({ matDelta, meshDelta }),
  };
}

test('TC-V076-01: 全局 X-Ray 透视控制器支持 6 种模式无损切回、r.ViewMode 联动与 4 轮 +0/+0', () => {
  const { THREE, counts } = createMockThreeScene();
  const scene = new THREE.Scene();
  const origMatA = { id: 'opaque_mat', wireframe: false, userData: { ftPbrHasDiscard: false } };
  const origMatB = { id: 'cutout_mat', wireframe: false, userData: { ftPbrHasDiscard: true } };
  const meshA = new THREE.Mesh({ id: 'gA' }, origMatA);
  meshA.name = 'LOD0_Building';
  const meshB = new THREE.InstancedMesh({ id: 'gB' }, origMatB, 4);
  meshB.name = 'LOD2_Foliage';
  scene.add(meshA);
  scene.add(meshB);

  const ctrl = createSceneXRayViewModeController({ THREE, scene });
  const router = createFtConsoleCommandRouter({ xrayController: ctrl });

  for (let round = 0; round < 4; round += 1) {
    for (const mode of XRAY_VIEW_MODE_LIST) {
      const cmdRes = router.exec(`r.ViewMode ${mode}`);
      assert.equal(cmdRes.ok, true);
      assert.equal(ctrl.mode, mode);
      if (mode === XRAY_VIEW_MODES.LIT) {
        assert.equal(meshA.material, origMatA);
        assert.equal(meshB.material, origMatB);
        assert.equal(origMatA.wireframe, false);
      } else if (mode === XRAY_VIEW_MODES.WIREFRAME) {
        assert.equal(origMatA.wireframe, true);
      } else {
        assert.equal(meshA.material.userData.ftXRayDebugMaterial, true);
        assert.equal(meshB.material.userData.ftXRayDebugMaterial, true);
      }
    }
    ctrl.setMode(XRAY_VIEW_MODES.LIT);
  }
  ctrl.dispose();
  router.dispose();
  meshB.dispose();
  assert.equal(counts().matDelta, 0, '4 轮 X-Ray 调试材质必须严格 +0 回收');
  // 永久防回归：Instanced X-Ray 严禁对易随视锥裁剪压缩偏移的 gl_InstanceID 哈希，必须用稳定世界原点坐标哈希
  assert.equal(/\bgl_InstanceID\b/.test(THREE_GLSL3_XRAY_INSTANCED_VERT), false, 'Instanced X-Ray 严禁哈希 gl_InstanceID 以免外圈裁剪闪烁');
  assert.match(THREE_GLSL3_XRAY_INSTANCED_VERT, /wm\[3\]\.xyz/);
});

test('TC-V076-02: SceneRenderTrackDispatcher 自动按平台在 FT-Nanite / FT-Instance / SingleObject 间无缝切换且 4 轮 +0', () => {
  // 1) 自动平台路由决策校验
  const webgpuEnv = { navigator: { gpu: { requestAdapter: async () => ({}) } } };
  const webglEnv = { navigator: {} };
  assert.equal(resolveAutoRenderTrack({ env: webgpuEnv, hasNaniteAsset: true, instanceCount: 100000 }).track, SCENE_RENDER_TRACKS.FT_NANITE);
  assert.equal(resolveAutoRenderTrack({ env: webglEnv, hasNaniteAsset: true, instanceCount: 100000 }).track, SCENE_RENDER_TRACKS.FT_INSTANCE);
  assert.equal(resolveAutoRenderTrack({ env: webglEnv, hasNaniteAsset: false, instanceCount: 1 }).track, SCENE_RENDER_TRACKS.SINGLE_OBJECT);
  assert.equal(resolveAutoRenderTrack({ env: webglEnv, preferredTrack: 'single_object', instanceCount: 100 }).track, SCENE_RENDER_TRACKS.SINGLE_OBJECT);

  // 2) 真实三轨切换与 @ft/common/ft-instance 零拷贝联调（4 轮 +0）
  const { THREE, counts } = createMockThreeScene();
  for (let round = 0; round < 4; round += 1) {
    const scene = new THREE.Scene();
    let naniteVisible = false;
    let naniteSynced = 0;
    const fakeNanite = {
      setVisible: (v) => { naniteVisible = v; },
      syncInstances: (list) => { naniteSynced = list.length; },
      update: () => ({ track: SCENE_RENDER_TRACKS.FT_NANITE, visibleTotal: naniteSynced }),
    };

    const singleMat = { id: 'm_static' };
    const disp = createSceneRenderTrackDispatcher({
      THREE, scene,
      geometries: [{ id: 'g0' }, { id: 'g1' }, { id: 'g2' }],
      materials: [{ id: 'm0' }, { id: 'm1' }, { id: 'm2' }],
      singleMaterial: singleMat,
      maxInstances: 32,
      naniteBackend: fakeNanite,
      env: webglEnv,
    });
    disp.setInstances([
      { x: 0, y: 0, z: -10, scale: 1, radius: 0.5 },
      { x: 0, y: 0, z: -80, scale: 1, radius: 0.5 },
      { x: 0, y: 0, z: -200, scale: 1, radius: 0.5 },
    ]);
    assert.equal(disp.activeTrack, SCENE_RENDER_TRACKS.FT_INSTANCE);
    const s1 = disp.update({ position: { x: 0, y: 0, z: 0 } }, { enableFrustum: false });
    assert.equal(s1.visibleTotal, 3);

    disp.setTrack(SCENE_RENDER_TRACKS.FT_NANITE);
    assert.equal(disp.activeTrack, SCENE_RENDER_TRACKS.FT_NANITE);
    assert.equal(naniteVisible, true);
    assert.equal(naniteSynced, 3);

    disp.setTrack(SCENE_RENDER_TRACKS.SINGLE_OBJECT);
    assert.equal(disp.activeTrack, SCENE_RENDER_TRACKS.SINGLE_OBJECT);
    assert.equal(naniteVisible, false);
    const singleGroupNode = scene.children.find((c) => c.name === 'FT_SingleObjectTrack');
    assert.ok(singleGroupNode && singleGroupNode.children.length === 3);
    assert.equal(singleGroupNode.children[0].material, singleMat, 'SINGLE_OBJECT 轨道必须直接使用独立 static 材质');
    const s3 = disp.update({ position: { x: 0, y: 0, z: 0 } });
    assert.equal(s3.visibleTotal, 3);

    disp.dispose();
  }
  assert.equal(counts().meshDelta, 0, '4 轮三轨切换 InstancedMesh 必须严格 +0');
});

test('TC-V076-03: 全仓全部 .bat 批处理脚本强制严格 CRLF（0 处裸 LF）且 .gitattributes 锁死 eol=crlf', () => {
  const gitattrs = fs.readFileSync(path.join(ENGINE_ROOT, '.gitattributes'), 'utf8');
  assert.match(gitattrs, /\*\.bat\s+text\s+eol=crlf/);

  const rootBats = fs.readdirSync(ENGINE_ROOT).filter((f) => f.toLowerCase().endsWith('.bat')).map((f) => ({ name: f, full: path.join(ENGINE_ROOT, f) }));
  const legacyDir = path.join(ENGINE_ROOT, 'tools', 'legacy-launchers');
  const legacyBats = fs.existsSync(legacyDir)
    ? fs.readdirSync(legacyDir).filter((f) => f.toLowerCase().endsWith('.bat')).map((f) => ({ name: `tools/legacy-launchers/${f}`, full: path.join(legacyDir, f) }))
    : [];
  const batFiles = [...rootBats, ...legacyBats];
  assert.ok(batFiles.length >= 7, `应包含全部 .bat 启动器（根目录+归档），实际 ${batFiles.length}`);
  for (const { name, full } of batFiles) {
    const raw = fs.readFileSync(full, 'utf8');
    const bareLf = (raw.match(/(?<!\r)\n/g) || []).length;
    const crlf = (raw.match(/\r\n/g) || []).length;
    assert.equal(bareLf, 0, `${name} 发现 ${bareLf} 处裸 LF，Windows cmd.exe 会解析异常！`);
    assert.ok(crlf >= 10, `${name} 必须包含合法 CRLF 换行`);
    assert.equal(/cmd\s+\/c\s+"[^"]*start\s+""/.test(raw), false, `${name} 严禁在 cmd /c 引号内嵌套 start "" 破坏引号解析`);
    // 防回归：严禁在 if (...) 多行括号块内包含未转义的 ()（如 echo ...(port)... 或 powershell for(...)），否则 cmd.exe 会报 "... was unexpected at this time."
    const ifBlocks = raw.match(/if\b[^\r\n]*\(\r\n[\s\S]*?\r\n\)/gi) || [];
    for (const blk of ifBlocks) {
      const inner = blk.slice(blk.indexOf('\r\n') + 2, blk.lastIndexOf('\r\n'));
      assert.equal(/[()]/.test(inner), false, `${name} 的 if (...) 块内存在未转义括号，会导致 cmd.exe 解析崩溃！`);
    }
  }
});

test('TC-V076-04: v0.7.6+ 全仓版本对齐 + 新增/改动文件行数上限与 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[789]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/common/SceneXRayViewModeController.js', 280],
    ['rendering/pipeline/SceneRenderTrackDispatcher.js', 270],
    ['profiler/FtConsoleCommandRouter.js', 330],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

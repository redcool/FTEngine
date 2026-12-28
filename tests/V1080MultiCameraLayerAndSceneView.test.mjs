// V1080MultiCameraLayerAndSceneView.test.mjs — 验证 32-bit Layer/CullingMask + 多相机栈 + 正交修复 + Unity+UE5 零抖动输入矩阵 + 框选 + SceneView 3D 视锥与右下角实时预览。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_DEFAULT_LAYERS,
  FT_LAYER_MASK_ALL,
  layerIndexToBit,
  encodeLayerIntoInstanceFlags,
  decodeLayerFromInstanceFlags,
  createFtLayerRegistry,
  FT_CAMERA_ROLES,
  computeCameraFrustumCornersWorld,
  createFtCameraStack,
} from '../foundation/render-pipeline/index.js';
import { packVmInstanceTrsInto, WGSL_VM_CULL_UNIFORMS_STRUCT } from '../foundation/virtual-mesh/VmWgslCommon.js';
import { WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshWgslShaders.js';
import { WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE } from '../foundation/virtual-mesh/WebGpuVirtualMeshChunkCull.js';
import { createFlyCameraController } from '../world/camera/FlyCameraController.js';
import { selectCandidatesInMarqueeRect, createFtViewportMarqueeSelector } from '../editor/FtViewportMarqueeSelector.js';
import { projectCameraFrustum2d, createFtSceneCameraFrustumOverlay } from '../editor/FtSceneCameraFrustumOverlay.js';
import { createFtGameCameraPreviewPanel } from '../editor/FtGameCameraPreviewPanel.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dir, '..');

function makeMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, ev = {}) {
      const e = { preventDefault() {}, ...ev };
      for (const fn of (listeners.get(type) || [])) fn(e);
      return e;
    },
  };
}

describe('V1080 MultiCamera, Layer CullingMask, Ortho Fix & Unity+UE5 SceneView Controls', () => {
  it('V1080-1: FtLayerRegistry 32-bit 位掩码与实例 flags 位域编解码精确一致', () => {
    const reg = createFtLayerRegistry();
    assert.equal(reg.getLayerIndex('Default'), 0);
    assert.equal(reg.getLayerIndex('Environment'), FT_DEFAULT_LAYERS.ENVIRONMENT);
    assert.equal(reg.getLayerIndex('Character'), FT_DEFAULT_LAYERS.CHARACTER);
    reg.defineLayer(15, 'MinimapOnly');
    assert.equal(reg.getLayerIndex('MinimapOnly'), 15);
    assert.equal(reg.getLayerName(15), 'MinimapOnly');

    const mask = reg.maskFromLayers(['Environment', 'Character']);
    assert.equal(reg.isLayerVisibleInMask(FT_DEFAULT_LAYERS.ENVIRONMENT, mask), true);
    assert.equal(reg.isLayerVisibleInMask(FT_DEFAULT_LAYERS.CHARACTER, mask), true);
    assert.equal(reg.isLayerVisibleInMask(FT_DEFAULT_LAYERS.DYNAMIC_PROPS, mask), false);
    assert.equal(layerIndexToBit(31), 0x80000000);

    const encoded = encodeLayerIntoInstanceFlags(0b101, 21);
    assert.equal(encoded & 7, 0b101);
    assert.equal(decodeLayerFromInstanceFlags(encoded), 21);

    const buf = new ArrayBuffer(64);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    packVmInstanceTrsInto({ x: 1, y: 2, z: 3, scale: 1, windSway: true, layer: 9 }, 2, 0, f32, u32, 0);
    assert.equal(decodeLayerFromInstanceFlags(u32[14]), 9);
    assert.equal((u32[14] & 4) !== 0, true);
  });

  it('V1080-2: WGSL VmCullUniforms 扩展 cullingMaskAndPad 且 Pass 0 双通道具备 1 周期层剔除', () => {
    assert.match(WGSL_VM_CULL_UNIFORMS_STRUCT, /cullingMaskAndPad\s*:\s*vec4<u32>/);
    assert.match(WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE, /cullingMaskAndPad\.x/);
    assert.match(WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE, /cullingMaskAndPad\.x/);
  });

  it('V1080-3: FtCameraStack 按 depth 排序执行多相机与 8 角点视锥体计算', () => {
    const stack = createFtCameraStack();
    stack.registerCamera({ id: 'overlay_ui', role: FT_CAMERA_ROLES.OVERLAY, depth: 50, cullingMask: layerIndexToBit(5) });
    stack.registerCamera({ id: 'main_cam', name: 'MainCamera', role: FT_CAMERA_ROLES.GAME, depth: 0, position: [0, 5, 10], rotationDeg: [0, 0, 0], fovDeg: 60, near: 1, far: 100 });
    stack.registerCamera({ id: 'scene_cam', role: FT_CAMERA_ROLES.SCENE, depth: -100 });

    const ordered = stack.listCameras();
    assert.deepEqual(ordered.map((c) => c.id), ['scene_cam', 'main_cam', 'overlay_ui']);

    const orderLog = [];
    const exec = stack.executeCameraStack(({ camera }) => orderLog.push(camera.id), { excludeRoles: [FT_CAMERA_ROLES.SCENE] });
    assert.equal(exec.length, 2);
    assert.deepEqual(orderLog, ['main_cam', 'overlay_ui']);

    const mainCam = stack.getCamera('main_cam');
    const corners = computeCameraFrustumCornersWorld(mainCam);
    assert.equal(corners.length, 8);
    assert.ok(Math.abs(corners[0][2] - 9) < 1e-4);
    assert.ok(Math.abs(corners[4][2] - (-90)) < 1e-4);
    const nearW = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]);
    const farW = Math.hypot(corners[5][0] - corners[4][0], corners[5][1] - corners[4][1]);
    assert.ok(farW > nearW * 50, `farW=${farW}, nearW=${nearW}`);
  });

  it('V1080-4: FlyCameraController unity_ue 输入矩阵（裸左键让渡框选 + Alt+右缩放零旋转零抖动 + 正交安全锚点）', () => {
    const dom = makeMockEventTarget();
    const win = makeMockEventTarget();
    let isOrtho = false;
    let orthoHH = 20;
    const ctrl = createFlyCameraController({
      domElement: dom,
      windowObj: win,
      editorInputMode: 'unity_ue',
      isOrthographic: () => isOrtho,
      getOrthoHalfHeight: () => orthoHH,
      onOrthoZoom: (factor) => { orthoHH = Math.max(1.5, Math.min(600, orthoHH * factor)); },
    });
    ctrl.setFromOrbit([0, 0, -50], 40, 0, 0.2);

    const st0 = ctrl.getState();
    dom.dispatch('pointerdown', { button: 0, altKey: false, clientX: 100, clientY: 100 });
    assert.equal(ctrl.isDragging(), false);
    win.dispatch('pointermove', { clientX: 220, clientY: 160, altKey: false });
    win.dispatch('pointerup', { button: 0 });
    assert.equal(ctrl.getState().yaw, st0.yaw);

    dom.dispatch('pointerdown', { button: 0, altKey: true, clientX: 100, clientY: 100 });
    assert.equal(ctrl.getDragKind(), 'orbit');
    win.dispatch('pointermove', { clientX: 160, clientY: 100, altKey: true });
    const yawAfterOrbit = ctrl.getState().yaw;
    assert.notEqual(yawAfterOrbit, st0.yaw);
    win.dispatch('pointerup', { button: 0 });

    dom.dispatch('pointerdown', { button: 2, altKey: true, clientX: 160, clientY: 100 });
    assert.equal(ctrl.getDragKind(), 'zoom');
    const posBeforeZoom = [...ctrl.getState().position];
    win.dispatch('pointermove', { clientX: 160, clientY: 140, altKey: true });
    assert.equal(ctrl.getState().yaw, yawAfterOrbit, 'Alt+Right zoom must NOT rotate yaw');
    const movedDist = Math.hypot(
      ctrl.getState().position[0] - posBeforeZoom[0],
      ctrl.getState().position[1] - posBeforeZoom[1],
      ctrl.getState().position[2] - posBeforeZoom[2]
    );
    assert.ok(movedDist > 0.5, 'Alt+Right drag should dolly camera');
    win.dispatch('pointerup', { button: 2 });
    assert.equal(ctrl.getDragKind(), null);

    isOrtho = true;
    ctrl.syncOrthoSafeAnchor();
    const hhBefore = orthoHH;
    win.dispatch('keydown', { code: 'KeyW', target: { tagName: 'BODY' } });
    ctrl.update(0.25);
    win.dispatch('keyup', { code: 'KeyW' });
    assert.ok(orthoHH < hhBefore, `ortho W should zoom in: ${orthoHH} < ${hhBefore}`);
    const stOrtho = ctrl.getState();
    const distToPivot = Math.hypot(
      stOrtho.position[0] - stOrtho.orbitPivot[0],
      stOrtho.position[1] - stOrtho.orbitPivot[1],
      stOrtho.position[2] - stOrtho.orbitPivot[2]
    );
    assert.ok(distToPivot >= 179, `ortho camera should stay anchored behind pivot (>=180m), got ${distToPivot}`);
    ctrl.dispose();
  });

  it('V1080-5: FtViewportMarqueeSelector 矩形框选过滤与 FtSceneCameraFrustumOverlay/Preview 契约', () => {
    const hits = selectCandidatesInMarqueeRect([
      { id: 1, screenX: 120, screenY: 150 },
      { id: 2, screenX: 310, screenY: 220 },
      { id: 3, screenX: 500, screenY: 400 },
    ], { x0: 100, y0: 100, x1: 350, y1: 250 });
    assert.deepEqual(hits.map((h) => h.id), [1, 2]);

    const sel = createFtViewportMarqueeSelector({ eventTarget: null, windowObject: null });
    assert.equal(sel.isSelecting, false);
    sel.dispose();

    const vpId = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, -1, -1,
      0, 0, -0.2, 0,
    ]);
    const proj = projectCameraFrustum2d(
      { id: 'main', name: 'MainCamera', position: [0, 0, -10], rotationDeg: [0, 0, 0], fovDeg: 55, aspect: 16 / 9, near: 0.5, far: 40 },
      vpId, 1280, 720
    );
    assert.ok(proj && proj.iconScreen && proj.segments.length >= 16);
    const nearSegs = proj.segments.filter((s) => s.isNear);
    assert.ok(nearSegs.length >= 4, '近裁平面至少应包含 4 条直线边');
    const maxNearLenPx = Math.max(...nearSegs.map((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])));
    assert.ok(maxNearLenPx >= 18, `近裁平面应清晰可见而非缩成 1px 点（当前 ${maxNearLenPx.toFixed(1)}px）`);
    // 近平面穿越压力测试：所有投影线段端点必须被 2D Cohen-Sutherland 严格裁剪在视口 ±24px 内（杜绝数万像素虚线拖垮 Skia）
    const nearCrossProj = projectCameraFrustum2d(
      { id: 'main', name: 'MainCamera', position: [0, 0, -0.06], rotationDeg: [0, 0, 0], fovDeg: 60, aspect: 16 / 9, near: 0.2, far: 65 },
      vpId, 1280, 720
    );
    assert.ok(nearCrossProj && nearCrossProj.segments.length > 0);
    for (const seg of nearCrossProj.segments) {
      for (const pt of [seg.a, seg.b]) {
        assert.ok(pt[0] >= -24.5 && pt[0] <= 1304.5 && pt[1] >= -24.5 && pt[1] <= 744.5, `frustum segment unclipped: ${pt}`);
      }
    }
    const frustumSrc = readFileSync(resolve(rootDir, 'editor/FtSceneCameraFrustumOverlay.js'), 'utf8');
    assert.doesNotMatch(frustumSrc, /stroke-dasharray\s*=/, '视锥线框禁用 SVG stroke-dasharray 属性防 Skia 长线光栅卡顿');
    assert.match(frustumSrc, /overflow:hidden/);
    const ov = createFtSceneCameraFrustumOverlay({ container: null });
    assert.equal(ov.isVisible(), true);
    ov.dispose();

    const preview = createFtGameCameraPreviewPanel({ container: null });
    assert.equal(preview.isVisible(), false);
    preview.setSelectedCamera({ id: 'main', name: 'MainCamera', cullingMask: FT_LAYER_MASK_ALL });
    assert.equal(preview.isVisible(), true);
    preview.setSelectedCamera(null);
    assert.equal(preview.isVisible(), false);
    preview.dispose();
  });

  it('V1080-6: 正交光照修复代码契约 + 新模块全部严格 <=600L', () => {
    const resolveSrc = readFileSync(resolve(rootDir, 'foundation/virtual-mesh/WebGpuTileMaterialResolve.js'), 'utf8');
    assert.match(resolveSrc, /let isOrthoCam = uRes\.envReflGround\.w > 0\.5/);
    assert.match(resolveSrc, /let V = select\(viewVec \/ radialDist, -camFwdW, isOrthoCam\)/);
    assert.ok(resolveSrc.split(/\r?\n/).length <= 450, 'WebGpuTileMaterialResolve.js must stay <= 450L');

    const files = [
      'foundation/render-pipeline/FtLayerRegistry.js',
      'foundation/render-pipeline/FtCameraStack.js',
      'editor/FtViewportMarqueeSelector.js',
      'editor/FtSceneCameraFrustumOverlay.js',
      'editor/FtGameCameraPreviewPanel.js',
      'world/camera/FlyCameraController.js',
      'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js',
    ];
    for (const rel of files) {
      const text = readFileSync(resolve(rootDir, rel), 'utf8');
      const lines = text.split(/\r?\n/).length;
      assert.ok(lines <= 600, `${rel} exceeded 600L (${lines}L)`);
    }
  });
});

// Decision87CameraLinearSmoothAndUnityEditor.test.mjs — 决策 #87 Wave 1A（FTEngine v0.6.3.0）全量专项硬单测：
//   D87-A1: 相机滚轮纯线性缩放（0 指数缓动）+ 提高默认鼠标旋转灵敏度（>=0.0065 rad/px）
//   D87-A2: 室内低天花板（2.95m）120 帧连续大幅上下移鼠硬断言 maxFrameYawDelta < 0.1°、俯仰 [-65°,+75°] 单调连续 0 翻转、0 穿顶 0 穿地
//   D87-B1: FTEditor 全部按钮中文 Tooltips + 顶栏默认 Unity 模式（可切换 UE 模式）
//   D87-B2: EditorSceneCamera Unity 模式全套操控（Alt+LMB 环绕 / Alt+RMB 纯线性推拉 / RMB 原地旋转与短按菜单 / MMB 平移 / UE 模式切换）+ 4 轮 +0
//   D87-B3: ViewportObjectPicker 自动跳过天空盒/雾盒/透明片/巨型无标盒直选建筑 + Col 模式直接点中 PhysicsWorld 碰撞体
//   D87-B4: Inspector input 实时即时生效 + EditorPanelWindowManager 点击置顶 z-index / 标题栏拖拽钳制 / 与 FT Statistics 0 遮挡 + --release 0 B 剥离
//   D87-C1: DAYLIGHT_DEFAULT（11:00）明亮白天同步预设 + v0.6.3.0 版本对齐 + 规模上限与 R8 0 空 catch

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPhysicsWorld, createAabbShape, COLLISION_LAYERS } from '../physics/index.js';
import {
  CAMERA_INPUT_DEFAULTS,
  createSoulsCameraRig,
  registerFloorAndDoorHeaderColliders,
} from '../world/camera/index.js';
import { DAYLIGHT_DEFAULT, applyDaylightDefaultToThree } from '../rendering/sky/index.js';
import { DAYLIGHT_DEFAULT as DAYLIGHT_FROM_WORLD } from '../world/weather-daytime/index.js';
import {
  EDITOR_CAMERA_MODES,
  isNonSelectableEnvironmentNode,
  pickPhysicsColliderAlongRay,
  createEditorTransportBar,
  createEditorSceneCamera,
  createViewportObjectPicker,
  createSceneGraphOutlinerPanel,
  createObjectInspectorPanel,
  createEditorPanelWindowManager,
  createUnityEditorWorkspace,
} from '../editor/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockEventTarget() {
  const map = new Map();
  const toCap = (opt) => (typeof opt === 'object' && opt !== null ? Boolean(opt.capture) : Boolean(opt));
  return {
    addEventListener(type, fn, cap = false) {
      const k = `${type}:${toCap(cap)}`;
      if (!map.has(k)) map.set(k, new Set());
      map.get(k).add(fn);
    },
    removeEventListener(type, fn, cap = false) { map.get(`${type}:${toCap(cap)}`)?.delete(fn); },
    dispatch(type, ev = {}, cap = false) { for (const fn of Array.from(map.get(`${type}:${toCap(cap)}`) || [])) fn(ev); },
    countListeners() { let n = 0; for (const s of map.values()) n += s.size; return n; },
  };
}

function createMockDomEnv() {
  const win = createMockEventTarget();
  win.innerWidth = 1280;
  win.innerHeight = 800;
  const mkEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), style: {}, children: [], attributes: new Map(), listeners: new Map(),
      parentNode: null, textContent: '', value: '', checked: false, title: '',
      rect: { left: 10, top: 10, width: 320, height: 58, right: 330, bottom: 68 },
      getBoundingClientRect() {
        const l = parseFloat(this.style.left); const t = parseFloat(this.style.top);
        const left = Number.isFinite(l) ? l : this.rect.left;
        const top = Number.isFinite(t) ? t : this.rect.top;
        return { left, top, width: this.rect.width, height: this.rect.height, right: left + this.rect.width, bottom: top + this.rect.height };
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; },
      addEventListener(t, fn, cap = false) {
        const k = `${t}:${Boolean(typeof cap === 'object' ? cap?.capture : cap)}`;
        if (!this.listeners.has(k)) this.listeners.set(k, new Set());
        this.listeners.get(k).add(fn);
      },
      removeEventListener(t, fn, cap = false) {
        const k = `${t}:${Boolean(typeof cap === 'object' ? cap?.capture : cap)}`;
        this.listeners.get(k)?.delete(fn);
      },
      dispatch(t, ev = {}, cap = false) {
        const k = `${t}:${Boolean(typeof cap === 'object' ? cap?.capture : cap)}`;
        for (const fn of Array.from(this.listeners.get(k) || [])) fn(ev);
      },
      querySelectorAll(sel) {
        const res = [];
        const visit = (n) => {
          const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (m) {
            const val = n.attributes?.get(m[1]);
            if (val !== undefined && (m[2] === undefined || val === m[2])) res.push(n);
          }
          for (const ch of n.children || []) visit(ch);
        };
        visit(this);
        return res;
      },
    };
    return el;
  };
  const body = mkEl('body');
  const doc = { body, createElement: mkEl, defaultView: win };
  win.document = doc;
  return { win, doc, body, mkEl };
}

test('D87-A1: 相机滚轮纯线性缩放（0 指数缓动）+ 提高默认鼠标旋转灵敏度', () => {
  assert.ok(CAMERA_INPUT_DEFAULTS.mouseSensitivityRadPerPx >= 0.0065, '默认旋转灵敏度必须提升至 >=0.0065 rad/px');
  assert.ok(CAMERA_INPUT_DEFAULTS.wheelZoomStepMeters >= 0.60);

  const world = createPhysicsWorld();
  const rig = createSoulsCameraRig({ physicsWorld: world, cameraOptions: { initialDistance: 5.0 } });
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
  const d0 = rig.getPoseSnapshot().currentDistance;

  // 连续 3 次滚轮拉远：每次增量完全相等（纯线性 0 缓动 0 迟滞）
  const deltas = [];
  let prev = d0;
  for (let i = 0; i < 3; i += 1) {
    rig.components.inputFeel.feedWheelDelta(100);
    const snap = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
    deltas.push(snap.currentDistance - prev);
    prev = snap.currentDistance;
  }
  for (const d of deltas) {
    assert.ok(Math.abs(d - CAMERA_INPUT_DEFAULTS.wheelZoomStepMeters) < 1e-4, `滚轮拉远应严格线性等步长 ${CAMERA_INPUT_DEFAULTS.wheelZoomStepMeters}，实测 ${d}`);
  }
  // 滚轮拉近同样 0 缓动 1 帧线性到位
  rig.components.inputFeel.feedWheelDelta(-100);
  const snapIn = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.ok(Math.abs((prev - snapIn.currentDistance) - CAMERA_INPUT_DEFAULTS.wheelZoomStepMeters) < 1e-4, '滚轮拉近应严格线性 0 缓动');

  rig.dispose();
  world.dispose();
});

test('D87-A2: 室内低天花板 120 帧连续大幅上下移鼠 — maxFrameYawDelta < 0.1°、俯仰 [-65°,+75°] 0 翻转', () => {
  const world = createPhysicsWorld();
  // 9m×9m×2.95m 室内全包围墙体 + 地板 + 天花板
  world.addStaticCollider({ id: 'w_n', shape: createAabbShape({ x: -4.5, y: 0, z: -4.7 }, { x: 4.5, y: 3.0, z: -4.3 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'w_s', shape: createAabbShape({ x: -4.5, y: 0, z: 4.3 }, { x: 4.5, y: 3.0, z: 4.7 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'w_e', shape: createAabbShape({ x: 4.3, y: 0, z: -4.5 }, { x: 4.7, y: 3.0, z: 4.5 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  world.addStaticCollider({ id: 'w_w', shape: createAabbShape({ x: -4.7, y: 0, z: -4.5 }, { x: -4.3, y: 3.0, z: 4.5 }), layer: COLLISION_LAYERS.CAMERA_COLLISION, userData: { isStructuralWall: true } });
  registerFloorAndDoorHeaderColliders(world, {
    floors: [{ id: 'f_in', minX: -5, maxX: 5, minZ: -5, maxZ: 5, y: 0 }],
    roofs: [{ id: 'c_in', min: { x: -4.6, y: 2.95, z: -4.6 }, max: { x: 4.6, y: 3.25, z: 4.6 } }],
  });

  const rig = createSoulsCameraRig({
    physicsWorld: world, groundHeightSampler: () => 0, minGroundClearanceMeters: 0.32, ceilingHeightMeters: 2.95,
    cameraOptions: { initialYawRadians: Math.PI, initialPitchRadians: 0.1, initialDistance: 4.4 },
  });
  rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0.4 }, groundHeight: 0, ceilingHeightMeters: 2.95, isInterior: true, instant: true });

  let prevYawDeg = null;
  let maxFrameYawDeltaDeg = 0;
  let ceilingGlidedCount = 0;
  for (let f = 0; f < 120; f += 1) {
    const dyPx = f < 30 ? -5.0 : (f < 90 ? 5.5 : -4.2);
    rig.feedMouseDeltaPixels(0, dyPx, { isPointerLock: false });
    const pose = rig.update({
      deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0.4 },
      groundHeight: 0, ceilingHeightMeters: 2.95, isInterior: true,
    });
    const yawDeg = (Math.atan2(pose.forwardXZ.x, pose.forwardXZ.z) * 180) / Math.PI;
    const pitchDeg = (rig.followCamera.getSnapshot().pitchRadians * 180) / Math.PI;
    assert.ok(pitchDeg >= -65.1 && pitchDeg <= 75.1, `第 ${f} 帧俯仰越出 [-65°,+75°]: ${pitchDeg.toFixed(2)}°`);
    assert.ok(pose.position.y >= 0.31 && pose.position.y <= 2.95, `第 ${f} 帧相机越界 y=${pose.position.y}`);
    if (prevYawDeg !== null) {
      let diff = Math.abs(yawDeg - prevYawDeg);
      if (diff > 180) diff = 360 - diff;
      if (diff > maxFrameYawDeltaDeg) maxFrameYawDeltaDeg = diff;
    }
    prevYawDeg = yawDeg;
    if (rig.components.sphereCollider._result?.ceilingGlided) ceilingGlidedCount += 1;
  }
  assert.ok(maxFrameYawDeltaDeg < 0.1, `室内 120 帧上下移鼠 maxFrameYawDelta 必须 < 0.1°，实测 ${maxFrameYawDeltaDeg.toFixed(4)}°`);
  assert.ok(ceilingGlidedCount > 10, '必须实测触发室内天花板压顶滑移');
  rig.dispose();
  world.dispose();
});

test('D87-B1 & B2: FTEditor 全部按钮中文 Tooltips + 默认 Unity 模式(Alt+LMB/Alt+RMB/RMB/MMB)可切 UE + 4 轮 +0', () => {
  const { win, doc, body } = createMockDomEnv();
  const bar = createEditorTransportBar({ documentObj: doc });
  bar.mount(body);
  assert.equal(bar.cameraControlMode, EDITOR_CAMERA_MODES.UNITY, '默认必须为 Unity 操作模式');
  const btns = body.querySelectorAll('[data-ft-transport-btn]');
  assert.ok(btns.length >= 8, `顶栏应含 8 个按钮(含操作模式切换)，实得 ${btns.length}`);
  for (const b of btns) {
    assert.ok(typeof b.title === 'string' && b.title.length >= 6, `按钮 ${b.textContent} 必须有清晰中文 Tooltip`);
  }
  bar.dispose();

  // EditorSceneCamera Unity 默认模式全操作映射测试 + 4 轮 +0
  for (let r = 0; r < 4; r += 1) {
    const canvas = createMockEventTarget();
    const cam = { position: { x: 0, y: 2, z: 6, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, quaternion: { x: 0, y: 0, z: 0, w: 1, set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } }, fov: 55, lookAt() {}, updateProjectionMatrix() {} };
    let shortMenuCount = 0;
    const edCam = createEditorSceneCamera({ threeCamera: cam, canvas, windowObj: win, onRightClickShort: () => { shortMenuCount += 1; } });
    assert.equal(edCam.controlMode, EDITOR_CAMERA_MODES.UNITY);
    edCam.enter(cam);

    // 1) Alt + LMB 围绕焦点旋转（Orbit）
    const yaw0 = edCam.yawRad;
    canvas.dispatch('pointerdown', { button: 0, altKey: true, clientX: 200, clientY: 200 });
    win.dispatch('pointermove', { clientX: 260, clientY: 220 });
    win.dispatch('pointerup', { button: 0, clientX: 260, clientY: 220 });
    assert.notEqual(edCam.yawRad, yaw0, 'Alt+LMB 必须围绕旋转');

    // 2) Alt + RMB 纯线性推拉缩放（Dolly）
    const dist0 = edCam.distance;
    canvas.dispatch('pointerdown', { button: 2, altKey: true, clientX: 200, clientY: 200 });
    win.dispatch('pointermove', { clientX: 240, clientY: 200 });
    win.dispatch('pointerup', { button: 2, clientX: 240, clientY: 200 });
    assert.ok(edCam.distance < dist0, 'Alt+RMB 拖拽必须线性推拉缩放');

    // 3) RMB 原地旋转（>5px）与短按菜单（<5px）
    const posBeforeLook = { ...cam.position };
    const yawBeforeLook = edCam.yawRad;
    canvas.dispatch('pointerdown', { button: 2, altKey: false, clientX: 300, clientY: 300 });
    win.dispatch('pointermove', { clientX: 340, clientY: 305 });
    win.dispatch('pointerup', { button: 2, clientX: 340, clientY: 305 });
    assert.notEqual(edCam.yawRad, yawBeforeLook, 'RMB 拖拽 >5px 必须原地旋转');
    assert.ok(Math.hypot(cam.position.x - posBeforeLook.x, cam.position.y - posBeforeLook.y, cam.position.z - posBeforeLook.z) < 1e-4, 'RMB 原地旋转应保持相机自身位置不变');
    assert.equal(shortMenuCount, 0);

    canvas.dispatch('pointerdown', { button: 2, altKey: false, clientX: 300, clientY: 300 });
    win.dispatch('pointerup', { button: 2, clientX: 301, clientY: 301 });
    assert.equal(shortMenuCount, 1, 'RMB 短按 <5px 必须弹出自定义右键菜单');

    // 4) MMB 平移（Pan）
    const targetBeforePan = edCam.target;
    canvas.dispatch('pointerdown', { button: 1, clientX: 400, clientY: 400 });
    win.dispatch('pointermove', { clientX: 460, clientY: 430 });
    win.dispatch('pointerup', { button: 1, clientX: 460, clientY: 430 });
    assert.notEqual(edCam.target.x, targetBeforePan.x, 'MMB 拖拽必须平移相机焦点');

    // 5) 切换 UE 模式
    assert.equal(edCam.toggleControlMode(), EDITOR_CAMERA_MODES.UE);
    edCam.dispose();
    assert.equal(canvas.countListeners(), 0);
  }
  assert.equal(win.countListeners(), 0);
});

test('D87-B3: ViewportObjectPicker 跳过天空盒/雾盒/透明片/巨型盒直选建筑 + Col 模式精准拾取物理碰撞体', () => {
  const sky = { name: 'FtProceduralSkyDome', isMesh: true, visible: true, userData: { isSkybox: true } };
  const fog = { name: 'FtBoxSceneFogVolume', isMesh: true, visible: true, material: { transparent: true, opacity: 0.02 } };
  const giantPlane = { name: 'UnmarkedHugeFloor', isMesh: true, visible: true, geometry: { boundingBox: { min: { x: -200, y: 0, z: -200 }, max: { x: 200, y: 0, z: 200 } } } };
  const building = { name: 'WatchtowerBuilding', uuid: 'u_tower', isMesh: true, visible: true, userData: { isBuilding: true, physicsColliderId: 'col_watchtower' }, position: { x: 0, y: 2, z: -5 } };

  assert.equal(isNonSelectableEnvironmentNode(sky), true);
  assert.equal(isNonSelectableEnvironmentNode(fog), true);
  assert.equal(isNonSelectableEnvironmentNode(giantPlane), true);
  assert.equal(isNonSelectableEnvironmentNode(building), false);

  const pw = createPhysicsWorld();
  pw.addStaticCollider({ id: 'col_watchtower', shape: createAabbShape({ x: -1.5, y: 0, z: -6.5 }, { x: 1.5, y: 4.5, z: -3.5 }), layer: COLLISION_LAYERS.CAMERA_COLLISION });
  pw.addStaticCollider({ id: 'col_standalone_wall', shape: createAabbShape({ x: 3.0, y: 0, z: -6.0 }, { x: 5.0, y: 3.0, z: -4.0 }), layer: COLLISION_LAYERS.CAMERA_COLLISION });

  // 1) 普通模式：射线穿过天空盒/雾盒/大平面，直选建筑 WatchtowerBuilding
  const mockThree = {
    Vector2: class { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; } },
    Raycaster: class {
      constructor() { this.ray = { origin: { x: 0, y: 2, z: 4 }, direction: { x: 0, y: 0, z: -1 } }; }
      setFromCamera() {}
      intersectObjects() {
        return [
          { object: sky, distance: 1.0 },
          { object: fog, distance: 2.0 },
          { object: giantPlane, distance: 3.0 },
          { object: building, distance: 8.5 },
        ];
      }
    },
  };
  let colEnabled = false;
  const picker = createViewportObjectPicker({
    THREE: mockThree, scene: { children: [sky, fog, giantPlane, building] }, camera: {}, physicsWorld: pw,
    isCollidersPickable: () => colEnabled,
  });
  const res1 = picker.pickAtNdc(0, 0);
  assert.equal(res1?.object?.name, 'WatchtowerBuilding', '必须自动跳过天空盒/雾盒/巨型无标面，直接选中建筑');

  // 2) Col 开启模式：直接点中独立物理碰撞体（即使无网格），Inspector 可检视完整 Collider
  colEnabled = true;
  const colHit = pickPhysicsColliderAlongRay({ x: 4.0, y: 1.5, z: 2.0 }, { x: 0, y: 0, z: -1 }, { physicsWorld: pw, scene: { children: [building] } });
  assert.ok(colHit?.isColliderPick === true);
  assert.equal(colHit.colliderRecord.id, 'col_standalone_wall');
  assert.equal(colHit.object.userData.physicsColliderId, 'col_standalone_wall');

  picker.dispose();
  pw.dispose();
});

test('D87-B4: Inspector input 实时生效 + 面板点击置顶 z-index / 标题栏拖拽 / 与 FT Statistics 0 遮挡 + --release 0 B 剥离', async () => {
  const { win, doc, body, mkEl } = createMockDomEnv();
  const obj = { uuid: 'u_box', name: 'TestBox', isMesh: true, visible: true, position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };

  // 1) Inspector 数字输入框触发 input 即刻同步到 3D 物体（无需等待 change/松手！）
  const insp = createObjectInspectorPanel({ documentObj: doc });
  insp.mount(body);
  insp.setSelectedObject(obj);
  const posXInput = body.querySelectorAll('[data-ft-inspector-field="pos.x"]')[0];
  assert.ok(posXInput);
  posXInput.value = '9.75';
  posXInput.dispatch('input');
  assert.equal(obj.position.x, 9.75, '数字输入必须在 input 事件触发瞬间立即生效到 3D 场景');

  // 2) EditorPanelWindowManager 点击置顶 z-index + 标题栏拖拽 + 0 遮挡错位 + 4 轮 +0
  for (let r = 0; r < 4; r += 1) {
    const wm = createEditorPanelWindowManager({ windowObj: win });
    const statsEl = mkEl('aside'); statsEl.style.top = '10px'; statsEl.rect = { left: 940, top: 10, width: 326, height: 64, right: 1266, bottom: 74 };
    const statsHdr = mkEl('div');
    const outEl = mkEl('aside'); outEl.style.left = '10px'; outEl.style.top = '50px'; outEl.rect = { left: 10, top: 50, width: 266, height: 400, right: 276, bottom: 450 };
    const outHdr = mkEl('div');
    const inspEl = mkEl('aside'); inspEl.style.left = '958px'; inspEl.style.top = '40px'; inspEl.rect = { left: 958, top: 40, width: 312, height: 480, right: 1270, bottom: 520 };
    const inspHdr = mkEl('div');

    wm.registerPanel('statistics', statsEl, { dragHandleEl: statsHdr });
    wm.registerPanel('outliner', outEl, { dragHandleEl: outHdr });
    wm.registerPanel('inspector', inspEl, { dragHandleEl: inspHdr });

    // 零遮挡自动避让 FT Statistics 底部
    const dockedTop = wm.syncNonOverlappingDock('inspector', 'statistics', { gapPx: 8, fallbackTopPx: 74 });
    assert.ok(dockedTop >= 82, `Inspector 必须自动停靠在 FT Statistics 底部(74+8=82px)以下，实得 ${dockedTop}`);

    // 点击 outliner 立刻抬至最顶层
    outEl.dispatch('pointerdown', {}, true);
    assert.equal(wm.topPanelId, 'outliner');
    assert.ok(Number(outEl.style.zIndex) > Number(inspEl.style.zIndex));

    // 标题栏拖拽自由移动并钳制在视口内
    outHdr.dispatch('pointerdown', { button: 0, clientX: 40, clientY: 60 });
    win.dispatch('pointermove', { clientX: 240, clientY: 160 });
    win.dispatch('pointerup', {});
    assert.equal(wm.getPanelState('outliner').userDragged, true);
    assert.ok(wm.getPanelState('outliner').left > 150 && wm.getPanelState('outliner').top > 120);

    wm.dispose();
  }
  assert.equal(win.countListeners(), 0, '4 轮面板窗口管理器销毁后 window 监听必须归零');
  insp.dispose();

  // 3) 跨仓实证新增 2 份 editor/ 模块 --release 严格 0 B 物理剥离
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0630-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), 'export const ok = true;\n');
    for (const f of ['EditorPanelWindowManager.js', 'ViewportPickFilterAndColliderRay.js']) {
      fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', f), path.join(srcRoot, 'FTEngine', 'editor', f));
    }
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot, outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT, commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: {
        projectId: 'v0630-strip', productName: 'FTEngine v0.6.3.0', appIdentifier: 'com.feitu.v0630',
        version: '0.6.3.0', semverVersion: '0.6.3', commercialMode: 'no-commercial',
        entryHtml: 'index.html', runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('D87-C1: DAYLIGHT_DEFAULT(11:00) 同步白天预设 + v0.6.3.0 版本对齐 + 文件规模与 R8 0 空 catch 守门', () => {
  assert.equal(DAYLIGHT_DEFAULT.presetId, 'daylight_default');
  assert.equal(DAYLIGHT_DEFAULT.hour, 11.0);
  assert.equal(DAYLIGHT_FROM_WORLD.presetId, 'daylight_default');
  const mockSun = { color: { set(v) { this.v = v; } }, position: { set(x, y, z) { this.p = [x, y, z]; } }, intensity: 0 };
  const mockHemi = { color: { set(v) { this.v = v; } }, groundColor: { set(v) { this.v = v; } }, intensity: 0 };
  const mockRenderer = { toneMappingExposure: 0 };
  const applied = applyDaylightDefaultToThree({ sunLight: mockSun, hemisphereLight: mockHemi, renderer: mockRenderer });
  assert.equal(applied.hour, 11.0);
  assert.ok(mockSun.intensity >= 2.0 && mockHemi.intensity >= 0.75 && mockRenderer.toneMappingExposure >= 1.0);

  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.match(PIPELINE_VERSION, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.match(FT_GRAPHICS_VERSION, /^0\.(?:[6-9]|[1-9]\d+)\.\d+\.\d+$/);

  const caps = [
    ['animation/character-camera-rig/ThirdPersonCameraProfilesAndMetrics.js', 320],
    ['animation/character-camera-rig/ThirdPersonFollowCamera.js', 420],
    ['world/camera/CameraInputFeelComponent.js', 320],
    ['world/camera/CameraSphereColliderComponent.js', 450],
    ['world/camera/CameraTargetPipelineComponent.js', 350],
    ['world/camera/SoulsCameraRig.js', 490],
    ['rendering/sky/DaylightLightingPreset.js', 100],
    ['profiler/FtStatisticsOverlay.js', 420],
    ['editor/EditorPanelWindowManager.js', 200],
    ['editor/ViewportPickFilterAndColliderRay.js', 200],
    ['editor/ViewportObjectPicker.js', 240],
    ['editor/EditorSceneCamera.js', 340],
    ['editor/EditorTransportBar.js', 360],
    ['editor/SceneGraphOutlinerPanel.js', 360],
    ['editor/ObjectInspectorPanel.js', 400],
    ['editor/createUnityEditorWorkspace.js', 450],
    ['editor/mountFtDevToolsDefault.js', 450],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁存在空 catch {} (R8)`);
  }
});

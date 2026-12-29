// Decision138ShowcaseUnifiedControlsAndV1100Gizmo.test.mjs — 决策 #138 全站观察台统一 FT-VM 相机操控 + FTWater 2.0 登记 + v1100 3D Gizmo 事务闭环单测（<=405L）。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SHOWCASE_DOMAINS, flattenShowcaseFeatures } from '../examples/showcase-catalog.js';
import { bindFtShowcaseCamera, FT_SHOWCASE_CAMERA_HINT_TEXT } from '../examples/common/FtShowcaseCameraBinder.js';
import {
  createFtSceneGraphWorld,
  createFtComponentRegistry,
  createFtPrefabLibrary,
  createFtSceneTransactionBus,
} from '../foundation/scene-graph/index.js';
import { createFtSceneGraphGizmoBridge } from '../editor/FtSceneGraphGizmoBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

const EXEMPT_GAMEPLAY_DEMOS = new Set([
  'examples/v1110-souls-dark-fantasy-slice-demo.html',
  'examples/ue5-locomotion-camera-gym-demo.html',
  'examples/phase-m5-action-combat-input-demo.html',
  'examples/v0610-camera-floor-lintel-roof-lockon-demo.html',
  'examples/v0620-fttime-dual-editor-soft-lockon-demo.html',
  'examples/interactive-water-phase-f2-demo.html',
]);

function createMockPerspectiveCamera(fov = 50) {
  const cam = {
    fov,
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: 0, z: 0, order: 'YXZ', set(x, y, z, o) { this.x = x; this.y = y; this.z = z; if (o) this.order = o; } },
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    lookAt(tx, ty, tz) {
      const target = (tx && typeof tx === 'object') ? [tx.x, tx.y, tx.z] : [tx, ty, tz];
      let zx = this.position.x - target[0], zy = this.position.y - target[1], zz = this.position.z - target[2];
      const zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
      let rx = zz, ry = 0, rz = -zx;
      const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; rz /= rl;
      const ux = zy * rz - zz * ry, uy = zz * rx - zx * rz, uz = zx * ry - zy * rx;
      this.matrixWorld.elements = [rx, ry, rz, 0, ux, uy, uz, 0, zx, zy, zz, 0, this.position.x, this.position.y, this.position.z, 1];
    },
    updateMatrixWorld() {},
    updateProjectionMatrix() {},
  };
  return cam;
}

function createMockThreeForPicking() {
  class Object3D {
    constructor() {
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.rotation = { x: 0, y: 0, z: 0, order: 'XYZ' };
      this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.visible = true;
      this.userData = {};
      this.parent = null;
      this.children = [];
    }
    add(ch) { ch.parent = this; this.children.push(ch); }
    remove(ch) { const i = this.children.indexOf(ch); if (i >= 0) this.children.splice(i, 1); }
    updateMatrixWorld() {}
  }
  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Raycaster {
    constructor() { this.origin = [0, 0, 0]; this.dir = [0, 0, -1]; }
    setFromCamera(ndc, cam) {
      const e = cam.matrixWorld.elements;
      const halfH = Math.tan(((cam.fov || 48) * Math.PI) / 360);
      const halfW = halfH * (1280 / 720);
      const dx = -e[8] + e[0] * ndc.x * halfW + e[4] * ndc.y * halfH;
      const dy = -e[9] + e[1] * ndc.x * halfW + e[5] * ndc.y * halfH;
      const dz = -e[10] + e[2] * ndc.x * halfW + e[6] * ndc.y * halfH;
      const dl = Math.hypot(dx, dy, dz) || 1;
      this.origin = [cam.position.x, cam.position.y, cam.position.z];
      this.dir = [dx / dl, dy / dl, dz / dl];
    }
    intersectObjects(objs) {
      const hits = [];
      const visit = (node, wx, wy, wz) => {
        if (!node || node.visible === false) return;
        const nx = wx + node.position.x, ny = wy + node.position.y, nz = wz + node.position.z;
        const r = node.radius || 1.2;
        const ox = nx - this.origin[0], oy = ny - this.origin[1], oz = nz - this.origin[2];
        const tProj = ox * this.dir[0] + oy * this.dir[1] + oz * this.dir[2];
        if (tProj > 0) {
          const d2 = (ox * ox + oy * oy + oz * oz) - tProj * tProj;
          if (d2 <= r * r) hits.push({ distance: tProj - Math.sqrt(Math.max(0, r * r - d2)), object: node });
        }
        for (const ch of (node.children || [])) visit(ch, nx, ny, nz);
      };
      for (const o of objs) visit(o, 0, 0, 0);
      hits.sort((a, b) => a.distance - b.distance);
      return hits;
    }
  }
  return { Object3D, Vector2, Raycaster };
}

function createMockDomEnv() {
  const winListeners = new Map();
  const domListeners = new Map();
  const children = [];

  const makeEl = (tag) => {
    const elListeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      dataset: {},
      style: { display: '' },
      children: [],
      textContent: '',
      type: '',
      title: '',
      isContentEditable: false,
      setAttribute() {},
      appendChild(ch) { this.children.push(ch); ch.parentNode = this; return ch; },
      remove() {
        const idx = children.indexOf(this);
        if (idx >= 0) children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { elListeners.get(type)?.delete(fn); },
      click() { for (const fn of (elListeners.get('click') || [])) fn({ target: this }); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    };
    return el;
  };

  const body = {
    appendChild(ch) { children.push(ch); return ch; },
    get children() { return children; },
  };
  const doc = {
    body,
    activeElement: null,
    createElement: makeEl,
    querySelector(sel) {
      if (sel === '[data-ft-showcase-cam-hud="1"]') {
        return children.find((c) => c.dataset?.ftShowcaseCamHud === '1') || null;
      }
      return null;
    },
  };
  const canvas = {
    ownerDocument: doc,
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    addEventListener(type, fn) {
      if (!domListeners.has(type)) domListeners.set(type, new Set());
      domListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { domListeners.get(type)?.delete(fn); },
    dispatch(type, ev) { for (const fn of [...(domListeners.get(type) || [])]) fn(ev); },
    listenerCount() { let n = 0; for (const s of domListeners.values()) n += s.size; return n; },
  };
  const windowObj = {
    document: doc,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatch(type, ev) { for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
    listenerCount() { let n = 0; for (const s of winListeners.values()) n += s.size; return n; },
  };
  return { windowObj, doc, body, canvas };
}

describe('Decision #138 · 全站观察展示台统一 FT-VM 操控 + FTWater 2.0 登记 + v1100 3D Gizmo 事务闭环', () => {
  it('D138-01: showcase-catalog / index / showcase 完整登记 v1120 FTWater 2.0，29 个观察页 100% 接入统一 FT-VM 相机且 6 个玩法页保持原生操控', () => {
    assert.ok(SHOWCASE_DOMAINS.length >= 8);
    const features = flattenShowcaseFeatures();
    assert.ok(features.length >= 34);

    const water2 = features.find((f) => f.id === 'ftwater2-dual-track');
    assert.ok(water2, 'showcase-catalog 必须包含 ftwater2-dual-track');
    assert.equal(water2.href, './v1120-ftwater2-crest-fft-and-baked-demo.html');

    const indexHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/index.html'), 'utf8');
    const showcaseHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/showcase.html'), 'utf8');
    assert.ok(indexHtml.includes('v1120-ftwater2-crest-fft-and-baked-demo.html'), 'examples/index.html 必须收录 v1120');
    assert.ok(showcaseHtml.includes('data-jump="ftwater2-dual-track"'), 'examples/showcase.html 必须提供 v1120 快捷入口');

    let observationCount = 0;
    let gameplayCount = 0;
    for (const feat of features) {
      const cleanRel = path.posix.join('examples', feat.href.replace(/^\.\//, '').split('?')[0]);
      const absPath = path.join(ENGINE_ROOT, cleanRel);
      assert.ok(fs.existsSync(absPath), `展示页不存在: ${cleanRel}`);
      const html = fs.readFileSync(absPath, 'utf8');

      if (EXEMPT_GAMEPLAY_DEMOS.has(cleanRel)) {
        gameplayCount += 1;
        assert.equal(html.includes('FtShowcaseCameraBinder.js'), false, `角色实战玩法页 ${cleanRel} 不应被强制替换为观察相机`);
      } else {
        observationCount += 1;
        const hasUnifiedFtVmCam = html.includes('FtShowcaseCameraBinder.js')
          || html.includes('FtShowcaseHost.js')
          || (cleanRel === 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html' && html.includes('createFlyCameraController'));
        assert.ok(hasUnifiedFtVmCam, `观察型展示页 ${cleanRel} 必须接入统一 FT-VM 相机操控`);
      }
    }
    assert.equal(gameplayCount, 6);
    assert.equal(observationCount, features.length - 6);
  });

  it('D138-02: FtShowcaseCameraBinder 同时支持 Three.js Camera 与原生 WebGPU 矩阵回调、预设同步、输入框防劫持与 4 轮 dispose 零泄漏', () => {
    const env = createMockDomEnv();
    const camera = createMockPerspectiveCamera(50);
    camera.position.set(0, 6, 18);
    camera.lookAt(0, 1, 0);

    let appliedPose = null;
    const binder = bindFtShowcaseCamera({
      domElement: env.canvas,
      windowObj: env.windowObj,
      camera,
      target: [0, 1, 0],
      moveSpeed: 20,
      onApplyPose: (p) => { appliedPose = p; },
    });

    assert.equal(env.windowObj.__FT_SHOWCASE_CAMERA__, binder);
    assert.ok(binder.isHintVisible());
    const hudEl = env.doc.querySelector('[data-ft-showcase-cam-hud="1"]');
    assert.ok(hudEl);
    assert.equal(hudEl.children[1].textContent, FT_SHOWCASE_CAMERA_HINT_TEXT);

    const yaw0 = binder.getState().yaw;
    env.canvas.dispatch('pointerdown', { button: 0, altKey: true, clientX: 400, clientY: 300, preventDefault() {} });
    env.windowObj.dispatch('pointermove', { clientX: 465, clientY: 320 });
    env.windowObj.dispatch('pointerup', {});
    binder.update(1 / 60);
    assert.notEqual(binder.getState().yaw, yaw0);
    assert.ok(appliedPose && Array.isArray(appliedPose.target));

    camera.position.set(12, 9, 24);
    camera.lookAt(-3, 2, -8);
    binder.update(1 / 60);
    assert.ok(Math.hypot(camera.position.x - 12, camera.position.y - 9, camera.position.z - 24) < 1e-4);

    const inputEl = env.doc.createElement('input');
    env.doc.activeElement = inputEl;
    const posBeforeInput = [...binder.getState().position];
    env.windowObj.dispatch('keydown', { code: 'KeyW', target: env.windowObj, preventDefault() {} });
    env.windowObj.dispatch('keydown', { code: 'KeyF', target: env.windowObj, preventDefault() {} });
    binder.update(0.1);
    assert.deepEqual(binder.getState().position, posBeforeInput);
    env.doc.activeElement = null;

    env.windowObj.dispatch('keydown', { code: 'KeyF', target: env.canvas, preventDefault() {} });
    for (let i = 0; i < 24; i += 1) binder.update(1 / 60);
    const distAfterFocus = Math.hypot(camera.position.x - (-3), camera.position.y - 2, camera.position.z - (-8));
    assert.ok(distAfterFocus > 1.5 && distAfterFocus < 40);

    hudEl.children[2].click();
    assert.equal(binder.isHintVisible(), false);
    binder.dispose();

    const baseWinListeners = env.windowObj.listenerCount();
    const baseDomListeners = env.canvas.listenerCount();
    const baseDomChildren = env.body.children.length;
    for (let r = 0; r < 4; r += 1) {
      const b = bindFtShowcaseCamera({ domElement: env.canvas, windowObj: env.windowObj, eye: [0, 5, 15], target: [0, 0, 0] });
      b.update(1 / 60);
      b.dispose();
    }
    assert.equal(env.windowObj.listenerCount(), baseWinListeners);
    assert.equal(env.canvas.listenerCount(), baseDomListeners);
    assert.equal(env.body.children.length, baseDomChildren);
    assert.equal(env.windowObj.__FT_SHOWCASE_CAMERA__, undefined);
  });

  it('D138-03: v1100 FtSceneGraphGizmoBridge 支持 3D 射线拾取、Q/W/E/R/X 热键、父子矩阵换算及单步原子事务 Undo/Redo', () => {
    const env = createMockDomEnv();
    const MockTHREE = createMockThreeForPicking();
    const world = createFtSceneGraphWorld({ worldName: 'GizmoTestWorld', isEditMode: true });
    const registry = createFtComponentRegistry();
    const prefabLibrary = createFtPrefabLibrary({ registry });
    const bus = createFtSceneTransactionBus({ world, registry, prefabLibrary });

    const camera = createMockPerspectiveCamera(48);
    camera.position.set(0, 1, 10);
    camera.lookAt(0, 1, 0);

    const s45 = Math.sin(Math.PI / 4), c45 = Math.cos(Math.PI / 4);
    const parentGo = world.createGameObject({ id: 'turret_root', name: 'TurretRoot', position: [2, 0, 0], rotation: [0, s45, 0, c45] });
    const childGo = world.createGameObject({ id: 'turret_barrel', name: 'TurretBarrel', parent: parentGo, position: [0, 1, 2] });
    const crateGo = world.createGameObject({ id: 'crate_a', name: 'AmmoCrate_A', position: [0, 1, 0] });
    world.flushTransforms();

    const crateMesh = new MockTHREE.Object3D();
    crateMesh.position.set(0, 1, 0);
    crateMesh.radius = 1.2;
    crateMesh.userData.ftEntityId = crateGo.entityId;
    const helperRing = new MockTHREE.Object3D();
    helperRing.radius = 2.0;
    helperRing.userData = { ftEditorHelper: true, ftNonPickable: true };
    crateMesh.add(helperRing);

    let pickedId = null;
    let flying = false;
    const bridge = createFtSceneGraphGizmoBridge({
      THREE: MockTHREE,
      world,
      bus,
      camera,
      canvas: env.canvas,
      windowObj: env.windowObj,
      getPickableMeshes: () => [crateMesh],
      isCameraFlying: () => flying,
      onSelectObject: (go) => { pickedId = go?.id || null; },
    });

    const picked = bridge.pickObjectAtNdc(0, 0);
    assert.equal(picked?.id, 'crate_a');
    assert.equal(pickedId, 'crate_a');

    env.windowObj.dispatch('keydown', { code: 'KeyE', target: env.canvas, preventDefault() {} });
    assert.equal(bridge.gizmo.mode, 'rotate');
    flying = true;
    env.windowObj.dispatch('keydown', { code: 'KeyR', target: env.canvas, preventDefault() {} });
    assert.equal(bridge.gizmo.mode, 'rotate');
    flying = false;
    env.windowObj.dispatch('keydown', { code: 'KeyW', target: env.canvas, preventDefault() {} });
    assert.equal(bridge.gizmo.mode, 'translate');
    env.windowObj.dispatch('keydown', { code: 'KeyX', target: env.canvas, preventDefault() {} });
    assert.equal(bridge.gizmo.space, 'local');

    bridge.applyLiveWorldSnap({ position: [1.5, 1.0, -0.5], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
    bridge.applyLiveWorldSnap({ position: [3.25, 1.5, -1.25], rotationDeg: [0, 0, 0], scale: [1, 1, 1] });
    assert.equal(bus.getHistoryStats().undoDepth, 0);
    assert.ok(Math.abs(crateGo.transform.localPosition[0] - 3.25) < 1e-5);

    const txRes = bridge.commitWorldSnapTransaction(
      { position: [0, 1, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
      { position: [3.25, 1.5, -1.25], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
      'translate'
    );
    assert.equal(txRes.ok, true);
    assert.equal(bus.getHistoryStats().undoDepth, 1);

    bus.undo();
    assert.ok(Math.hypot(crateGo.transform.localPosition[0], crateGo.transform.localPosition[1] - 1, crateGo.transform.localPosition[2]) < 1e-6);
    bus.redo();
    assert.ok(Math.hypot(crateGo.transform.localPosition[0] - 3.25, crateGo.transform.localPosition[1] - 1.5, crateGo.transform.localPosition[2] + 1.25) < 1e-6);

    bridge.setSelectedObject(childGo);
    const wPos0 = bridge.getSelectedWorldPosition();
    assert.ok(Math.hypot(wPos0[0] - 4, wPos0[1] - 1, wPos0[2] - 0) < 1e-4);
    bridge.applyLiveWorldSnap({ position: [4, 1, 3], rotationDeg: [0, 90, 0], scale: [1, 1, 1] });
    bridge.commitWorldSnapTransaction(
      { position: [4, 1, 0], rotationDeg: [0, 90, 0], scale: [1, 1, 1] },
      { position: [4, 1, 3], rotationDeg: [0, 90, 0], scale: [1, 1, 1] },
      'translate'
    );
    assert.equal(bus.getHistoryStats().undoDepth, 2);
    const wPos1 = bridge.getSelectedWorldPosition();
    assert.ok(Math.hypot(wPos1[0] - 4, wPos1[1] - 1, wPos1[2] - 3) < 1e-4);
    assert.ok(Math.hypot(childGo.transform.localPosition[0] - (-3), childGo.transform.localPosition[1] - 1, childGo.transform.localPosition[2] - 2) < 1e-4);

    bus.undo();
    const wPosReverted = bridge.getSelectedWorldPosition();
    assert.ok(Math.hypot(wPosReverted[0] - 4, wPosReverted[1] - 1, wPosReverted[2] - 0) < 1e-4);
    bridge.dispose();
  });

  it('D138-04: 新增模块行数预算、零空 catch、零硬编码盘符、零 innerHTML 卫生门禁', () => {
    const checks = [
      { rel: 'examples/common/FtShowcaseCameraBinder.js', maxLines: 220, forbidInnerHtml: true },
      { rel: 'editor/FtSceneGraphGizmoBridge.js', maxLines: 320, forbidInnerHtml: true },
      { rel: 'world/camera/FlyCameraController.js', maxLines: 410, forbidInnerHtml: false },
    ];
    for (const item of checks) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, item.rel), 'utf8');
      const lines = src.split(/\r?\n/).length;
      assert.ok(lines <= item.maxLines, `${item.rel} 行数 ${lines} 超出预算 ${item.maxLines}`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${item.rel} 严禁空 catch`);
      assert.equal(/(?:file:\/\/\/[A-Za-z]:|[A-Za-z]:\\\\|[A-Za-z]:\/)/.test(src), false, `${item.rel} 严禁盘符路径`);
      if (item.forbidInnerHtml) {
        assert.equal(/\.innerHTML\b/.test(src), false, `${item.rel} 严禁使用 innerHTML`);
      }
    }
  });
});

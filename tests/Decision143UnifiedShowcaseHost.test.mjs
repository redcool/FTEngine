// Decision143UnifiedShowcaseHost.test.mjs — 决策 #143 Wave 1+2 全站 36/36 统一 Demo 托管底座、双栈拾取与真 60Hz 护温架构护栏单测（<=380L）。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFtUncappedFrameLoop,
  FT_LOOP_MODES,
  FT_THERMAL_PACING_MODES,
} from '../foundation/render-pipeline/FtUncappedFrameLoop.js';
import { createFtShowcaseHost } from '../examples/common/FtShowcaseHost.js';
import { intersectRaySphere, intersectRayAabb } from '../examples/common/FtShowcaseObjectPicker.js';
import { flattenShowcaseFeatures } from '../examples/showcase-catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
/** 零外部依赖轻量 Three.js 替身（覆盖 Camera / Mesh / InstancedMesh / Matrix4 / Box3 / Raycaster 精确单实例射线拾取契约）。 */
function createMockThree() {
  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
    setTranslation(x, y, z) { this.elements[12] = x; this.elements[13] = y; this.elements[14] = z; return this; }
    copy(m) { this.elements.set(m.elements); return this; }
    multiplyMatrices(a, b) {
      const ae = a.elements, be = b.elements, te = this.elements;
      te.set(ae); te[12] = ae[12] + be[12]; te[13] = ae[13] + be[13]; te[14] = ae[14] + be[14];
      return this;
    }
  }
  class Box3 {
    constructor(min = new Vector3(-0.8, -0.8, -0.8), max = new Vector3(0.8, 0.8, 0.8)) { this.min = min; this.max = max; }
    isEmpty() { return this.max.x < this.min.x; }
    copy(b) { this.min.copy(b.min); this.max.copy(b.max); return this; }
    applyMatrix4(m) {
      const tx = m.elements[12], ty = m.elements[13], tz = m.elements[14];
      this.min.set(this.min.x + tx, this.min.y + ty, this.min.z + tz); this.max.set(this.max.x + tx, this.max.y + ty, this.max.z + tz);
      return this;
    }
    setFromObject(o) { this.min.set(o.position.x - 1, o.position.y - 1, o.position.z - 1); this.max.set(o.position.x + 1, o.position.y + 1, o.position.z + 1); return this; }
  }
  class Raycaster {
    constructor() { this.ray = { origin: new Vector3(), direction: new Vector3(0, 0, -1) }; }
    setFromCamera(ndc, cam) {
      const me = cam.matrixWorld.elements, pe = cam.projectionMatrix.elements;
      this.ray.origin.set(me[12], me[13], me[14]);
      const rx = -me[8] + me[0] * (ndc.x / pe[0]) + me[4] * (ndc.y / pe[5]), ry = -me[9] + me[1] * (ndc.x / pe[0]) + me[5] * (ndc.y / pe[5]), rz = -me[10] + me[2] * (ndc.x / pe[0]) + me[6] * (ndc.y / pe[5]);
      const l = Math.hypot(rx, ry, rz) || 1;
      this.ray.direction.set(rx / l, ry / l, rz / l);
    }
    intersectObjects(roots) {
      const ro = [this.ray.origin.x, this.ray.origin.y, this.ray.origin.z], rd = [this.ray.direction.x, this.ray.direction.y, this.ray.direction.z], hits = [];
      for (const obj of roots) {
        if (!obj || !obj.visible) continue;
        if (obj.isInstancedMesh) {
          for (let i = 0; i < obj.count; i += 1) {
            const m = obj._matrices[i], bb = obj.geometry.boundingBox;
            const t = intersectRayAabb(ro, rd, [bb.min.x + m.elements[12], bb.min.y + m.elements[13], bb.min.z + m.elements[14]], [bb.max.x + m.elements[12], bb.max.y + m.elements[13], bb.max.z + m.elements[14]]);
            if (t >= 0) hits.push({ object: obj, instanceId: i, distance: t, point: new Vector3(ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t) });
          }
        } else {
          const bb = obj.geometry.boundingBox;
          const t = intersectRayAabb(ro, rd, [bb.min.x + obj.position.x, bb.min.y + obj.position.y, bb.min.z + obj.position.z], [bb.max.x + obj.position.x, bb.max.y + obj.position.y, bb.max.z + obj.position.z]);
          if (t >= 0) hits.push({ object: obj, distance: t, point: new Vector3(ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t) });
        }
      }
      return hits.sort((a, b) => a.distance - b.distance);
    }
  }
  function createMockCamera(fovDeg = 50, aspect = 1000 / 600) {
    const cam = {
      fov: fovDeg, aspect, position: new Vector3(0, 0, 14), rotation: { order: 'YXZ', x: 0, y: 0, z: 0 },
      matrixWorld: new Matrix4().setTranslation(0, 0, 14), projectionMatrix: new Matrix4(),
      updateProjectionMatrix() { const th = Math.tan((this.fov * Math.PI) / 360); this.projectionMatrix.elements[0] = 1 / (this.aspect * th); this.projectionMatrix.elements[5] = 1 / th; },
      updateMatrixWorld() { this.matrixWorld.elements[12] = this.position.x; this.matrixWorld.elements[13] = this.position.y; this.matrixWorld.elements[14] = this.position.z; },
      lookAt() {},
    };
    cam.updateProjectionMatrix();
    return cam;
  }
  return { Vector2, Vector3, Matrix4, Box3, Raycaster, createMockCamera };
}

function createMockDomEnv({ width = 1280, height = 720, search = '', dpr = 2.5 } = {}) {
  const makeListeners = () => {
    const map = new Map();
    return {
      add(type, fn) { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); },
      remove(type, fn) { map.get(type)?.delete(fn); },
      emit(type, ev = {}) { for (const fn of [...(map.get(type) || [])]) fn(ev); },
      count() { let n = 0; for (const s of map.values()) n += s.size; return n; },
    };
  };
  const mkEl = (tag) => {
    const ls = makeListeners(), attrs = new Map();
    return {
      tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], parentNode: null, textContent: '', ownerDocument: null,
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { c.remove?.(); c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) { this.children.splice(idx, 1); c.parentNode = null; } return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener: ls.add, removeEventListener: ls.remove, dispatch: ls.emit, listenerCount: ls.count,
    };
  };
  const doc = {
    hidden: false, activeElement: null, head: mkEl('head'), body: mkEl('body'),
    createElement(tag) { const el = mkEl(tag); el.ownerDocument = doc; return el; },
    createElementNS(_ns, tag) { const el = mkEl(tag); el.ownerDocument = doc; return el; },
    querySelector(sel) {
      const m = sel.match(/^\[data-([a-z-]+)="([^"]+)"\]$/);
      if (!m) return null;
      const prop = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const walk = (n) => {
        if (n.dataset && n.dataset[prop] === m[2]) return n;
        for (const c of n.children || []) { const f = walk(c); if (f) return f; }
        return null;
      };
      return walk(doc.body);
    },
  };
  doc.body.ownerDocument = doc;
  const canvas = doc.createElement('canvas');
  canvas.width = width; canvas.height = height; canvas.clientWidth = width; canvas.clientHeight = height;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width, height });
  doc.body.appendChild(canvas);

  const winLs = makeListeners(), rafQueue = new Map(), parentMsgs = [];
  let rafSeq = 1;
  const win = {
    innerWidth: width, innerHeight: height, devicePixelRatio: dpr, document: doc, location: { search },
    parent: { postMessage(msg) { parentMsgs.push(msg); } },
    addEventListener: winLs.add, removeEventListener: winLs.remove, dispatch: winLs.emit, listenerCount: winLs.count,
    requestAnimationFrame(cb) { const id = rafSeq++; rafQueue.set(id, cb); return id; },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    stepRaf(ts) { const entries = [...rafQueue.entries()]; rafQueue.clear(); for (const [, cb] of entries) cb(ts); },
  };
  return { win, doc, canvas, parentMsgs };
}

describe('决策 #143 Wave 1：全站统一 Demo 托管底座 FtShowcaseHost 与真时间戳护温门禁', () => {
  it('D143-01 [P0]: FtUncappedFrameLoop 在 240Hz/1000Hz 无锁 rAF 下精确限流 ~60/120 FPS，60Hz 16.2ms 抖动零掉帧，hidden=true 零渲染', () => {
    for (const loopMode of [FT_LOOP_MODES.OFFSCREEN_PUMP, FT_LOOP_MODES.CHANNEL_UNCAPPED, FT_LOOP_MODES.VSYNC_RAF]) {
      let now = 0, rendered = 0, rafCb = null;
      const docObj = { hidden: false };
      const loop = createFtUncappedFrameLoop({
        mode: loopMode, thermalPacing: FT_THERMAL_PACING_MODES.VSYNC_60,
        nowFn: () => now, rafFn: (cb) => { rafCb = cb; return 1; }, cancelRafFn: () => { rafCb = null; },
        docObj, onRenderFrame: () => { rendered += 1; return { submitted: true }; },
      });
      loop.start();
      for (let tick = 0; tick < 1000; tick += 1) { now = tick; rafCb?.(now); }
      assert.ok(rendered >= 58 && rendered <= 62, `${loopMode} 1000Hz 下 VSYNC_60 应输出 ~60 帧，实际 ${rendered}`);
      const beforeHidden = rendered;
      docObj.hidden = true;
      for (let tick = 0; tick < 200; tick += 1) { now += 1; rafCb?.(now); }
      assert.equal(rendered - beforeHidden, 0, `${loopMode} docObj.hidden=true 时必须 0 帧渲染`);
      loop.dispose();
    }
    {
      let now = 0, rendered = 0, rafCb = null;
      const loop = createFtUncappedFrameLoop({
        mode: FT_LOOP_MODES.CHANNEL_UNCAPPED, thermalPacing: FT_THERMAL_PACING_MODES.VSYNC_60,
        nowFn: () => now, rafFn: (cb) => { rafCb = cb; return 1; }, cancelRafFn: () => { rafCb = null; },
        onRenderFrame: () => { rendered += 1; return true; },
      });
      loop.start();
      for (let i = 0; i < 240; i += 1) { now = i * (1000 / 240); rafCb?.(now); }
      assert.ok(rendered >= 58 && rendered <= 62, `240Hz 下 VSYNC_60 应输出 ~60 帧，实际 ${rendered}`);
      rendered = 0;
      loop.setThermalPacing(FT_THERMAL_PACING_MODES.PACED_120);
      const baseTs = now + 10;
      for (let i = 0; i < 240; i += 1) { now = baseTs + i * (1000 / 240); rafCb?.(now); }
      assert.ok(rendered >= 116 && rendered <= 124, `240Hz 下 PACED_120 应输出 ~120 帧，实际 ${rendered}`);
      loop.dispose();
    }
    {
      let now = 1000, rendered = 0, rafCb = null;
      const loop = createFtUncappedFrameLoop({
        mode: FT_LOOP_MODES.VSYNC_RAF, thermalPacing: FT_THERMAL_PACING_MODES.VSYNC_60,
        nowFn: () => now, rafFn: (cb) => { rafCb = cb; return 1; }, cancelRafFn: () => { rafCb = null; },
        onRenderFrame: () => { rendered += 1; return true; },
      });
      loop.start();
      for (let i = 1; i <= 60; i += 1) { now = 1000 + i * 16.2; rafCb?.(now); }
      assert.equal(rendered, 60, `60Hz 16.2ms 连续抖动必须 60/60 帧全出不掉 30Hz，实际 ${rendered}`);
      loop.dispose();
    }
  });

  it('D143-02 [P0]: FtShowcaseHost 双栈拾取 (Three.js Mesh + InstancedMesh 单实例 + WebGPU getPickables)、拖拽防误触、F 聚焦/Esc 取消与 4 轮 +0/+0 释放', () => {
    assert.ok(intersectRaySphere([0, 0, 10], [0, 0, -1], [0, 0, 0], 1.5) > 8.0);
    assert.equal(intersectRaySphere([0, 0, 10], [0, 1, 0], [0, 0, 0], 1.5), -1);
    assert.ok(intersectRayAabb([0, 0, 10], [0, 0, -1], [-1, -1, -1], [1, 1, 1]) > 8.9);

    const THREE = createMockThree();
    const env = createMockDomEnv({ width: 1000, height: 600, dpr: 3.0 });
    let appliedDpr = 0;
    const mockRenderer = { domElement: env.canvas, setPixelRatio(d) { appliedDpr = d; }, setSize() {} };
    const camera = THREE.createMockCamera(50, 1000 / 600);

    const heroMesh = {
      uuid: 'hero_0', type: 'Mesh', visible: true, position: new THREE.Vector3(-4, 0, 0),
      matrixWorld: new THREE.Matrix4().setTranslation(-4, 0, 0),
      geometry: { boundingBox: new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)) },
      material: { type: 'FT_PBR' }, userData: { ftShowcaseMeta: { name: '左翼英雄方碑', kind: 'HeroMesh', track: 'FT-SingleObject' } },
    };
    const instMatrices = Array.from({ length: 10 }, (_, i) => new THREE.Matrix4().setTranslation(i === 7 ? 0 : 40 + i * 5, i === 7 ? 0 : 20, 0));
    const instMesh = {
      uuid: 'inst_0', type: 'InstancedMesh', isInstancedMesh: true, visible: true, count: 10, _matrices: instMatrices,
      matrixWorld: new THREE.Matrix4(),
      geometry: { boundingBox: new THREE.Box3(new THREE.Vector3(-0.8, -0.8, -0.8), new THREE.Vector3(0.8, 0.8, 0.8)) },
      material: { type: 'FT_Instance_Mat' },
      userData: { ftShowcaseInstanceMeta: (id) => ({ name: `合批晶石 #${id}`, track: 'FT-Instance' }) },
      getMatrixAt(id, target) { target.copy(instMatrices[id]); },
    };
    const scene = { children: [heroMesh, instMesh], updateMatrixWorld() {} };
    heroMesh.parent = scene; instMesh.parent = scene;

    const baseWinListeners = env.win.listenerCount();
    const baseCanvasListeners = env.canvas.listenerCount();
    const baseBodyChildren = env.doc.body.children.length;

    for (let round = 0; round < 4; round += 1) {
      let simNow = 100;
      const host = createFtShowcaseHost({
        THREE, renderer: mockRenderer, scene, camera, windowObj: env.win, docObj: env.doc, maxDpr: 1.5,
        cameraOptions: { eye: [0, 0, 14], target: [0, 0, 0], focusTarget: [0, 0, 0], focusDistance: 14 },
        nowFn: () => simNow, rafFn: (cb) => env.win.requestAnimationFrame(cb), cancelRafFn: (id) => env.win.cancelAnimationFrame(id),
      });
      assert.equal(appliedDpr, 1.5, 'DPR=3.0 必须被夹紧至 maxDpr=1.5');
      assert.equal(host.getThermalPacing(), FT_THERMAL_PACING_MODES.VSYNC_60);
      assert.ok(env.doc.querySelector('[data-ft-showcase-cam-hud="1"]'), '观察页必须挂载兼容 data-ft-showcase-cam-hud="1" 底栏');

      env.canvas.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 500, clientY: 300, altKey: false });
      env.canvas.dispatch('pointerup', { pointerId: 1, button: 0, clientX: 502, clientY: 301, altKey: false });
      const sel = host.getSelected();
      assert.ok(sel, '中心裸左键应命中物体');
      assert.equal(sel.instanceId, 7, 'InstancedMesh 必须精确解析 instanceId=7');
      assert.equal(sel.name, '合批晶石 #7');
      assert.equal(host.selectionHud.isVisible(), true);

      env.canvas.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 10, clientY: 10, altKey: true });
      env.canvas.dispatch('pointerup', { pointerId: 2, button: 0, clientX: 10, clientY: 10, altKey: true });
      assert.equal(host.getSelected()?.instanceId, 7, 'Alt+左键环绕不得误清当前选中项');
      env.canvas.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: 10, clientY: 10, altKey: false });
      env.canvas.dispatch('pointermove', { pointerId: 3, button: 0, clientX: 28, clientY: 10, altKey: false });
      env.canvas.dispatch('pointerup', { pointerId: 3, button: 0, clientX: 28, clientY: 10, altKey: false });
      assert.equal(host.getSelected()?.instanceId, 7, '拖拽 >5px 不得误触拾取');

      host.setSelected({ id: 'hero_left', name: '左翼英雄方碑', position: [-4, 0, 0], radius: 1.5 });
      env.win.dispatch('keydown', { code: 'KeyF', preventDefault() {} });
      assert.deepEqual(host.camBinder.getState().orbitPivot, [-4, 0, 0]);

      env.win.dispatch('keydown', { code: 'Escape' });
      assert.equal(host.getSelected(), null);
      assert.equal(host.selectionHud.isVisible(), false);
      env.win.dispatch('keydown', { code: 'KeyF', preventDefault() {} });
      assert.deepEqual(host.camBinder.getState().orbitPivot, [0, 0, 0]);

      simNow += 1050;
      env.win.stepRaf(simNow);
      assert.ok(env.parentMsgs.some((m) => m.type === 'ft_demo_fps'), '1s 统计窗口应向父级 showcase.html 发送 ft_demo_fps');

      host.dispose();
      assert.equal(env.win.listenerCount(), baseWinListeners, `第 ${round + 1} 轮 dispose 后 window 监听须 +0`);
      assert.equal(env.canvas.listenerCount(), baseCanvasListeners, `第 ${round + 1} 轮 dispose 后 canvas 监听须 +0`);
      assert.equal(env.doc.body.children.length, baseBodyChildren, `第 ${round + 1} 轮 dispose 后 DOM 子节点须 +0`);
      assert.equal(env.win.__FT_SHOWCASE_HOST__, undefined);
      assert.equal(env.win.__FT_SHOWCASE_CAMERA__, undefined);
    }

    const gpuEnv = createMockDomEnv({ width: 1280, height: 720, search: '?uncapped=1' });
    let allowPick = true;
    const gpuHost = createFtShowcaseHost({
      canvas: gpuEnv.canvas, windowObj: gpuEnv.win, docObj: gpuEnv.doc, canPick: () => allowPick,
      cameraOptions: { eye: [0, 4, 20], target: [0, 4, 0], fovDeg: 58 },
      getViewportRect: ({ clientX, rect }) => ({ left: clientX >= 640 ? 640 : 0, top: 0, width: rect.width * 0.5, height: rect.height }),
      getPickables: () => [
        { id: 'far_tower', name: '远景巨塔', track: 'FT-VM', position: [0, 4, -30], radius: 3 },
        { id: 'near_core', name: '前景能源核心', track: 'FT-SingleObject', bounds: { min: [-1.5, 2.5, -1.5], max: [1.5, 5.5, 1.5] }, position: [0, 4, 0] },
      ],
      rafFn: (cb) => gpuEnv.win.requestAnimationFrame(cb), cancelRafFn: (id) => gpuEnv.win.cancelAnimationFrame(id),
    });
    assert.equal(gpuHost.getThermalPacing(), FT_THERMAL_PACING_MODES.UNCAPPED, '?uncapped=1 应自动开启满帧压测档');
    assert.equal(gpuHost.pickAtClientPoint(960, 360)?.id, 'near_core', '分屏右半子视口中心射线应命中前景能源核心');
    assert.equal(gpuHost.pickAtClientPoint(648, 8), null, '点击空白天空应自动取消选中');
    allowPick = false;
    gpuEnv.canvas.dispatch('pointerdown', { pointerId: 9, button: 0, clientX: 960, clientY: 360, altKey: false });
    gpuEnv.canvas.dispatch('pointerup', { pointerId: 9, button: 0, clientX: 960, clientY: 360, altKey: false });
    assert.equal(gpuHost.getSelected(), null, 'canPick=false 时必须无条件让出裸左键业务交互（如地形轰弹坑）');
    gpuHost.dispose();

    const nativeEnv = createMockDomEnv();
    const nativeHost = createFtShowcaseHost({
      canvas: nativeEnv.canvas, windowObj: nativeEnv.win, docObj: nativeEnv.doc, cameraMode: 'native', pickingMode: 'disabled',
      rafFn: (cb) => nativeEnv.win.requestAnimationFrame(cb), cancelRafFn: (id) => nativeEnv.win.cancelAnimationFrame(id),
    });
    assert.equal(nativeHost.camBinder, null);
    assert.equal(nativeHost.picker, null);
    assert.equal(nativeEnv.doc.querySelector('[data-ft-showcase-cam-hud="1"]'), null, 'native 玩法模式不得伪标 FT-VM 相机 HUD');
    nativeHost.dispose();
  });

  it('D143-03 [P0]: 全站 showcase-catalog 36/36 全量架构护栏（100% 护温统一 / 观察页统一拾取+相机 / 5 玩法页保原生键位 / 0 空 catch / 0 盘符）', () => {
    const budgetFiles = [
      { rel: 'foundation/render-pipeline/FtUncappedFrameLoop.js', maxLines: 320, forbidInnerHtml: true },
      { rel: 'examples/common/FtShowcaseHost.js', maxLines: 320, forbidInnerHtml: true },
      { rel: 'examples/common/FtShowcaseObjectPicker.js', maxLines: 320, forbidInnerHtml: true },
      { rel: 'examples/common/FtShowcaseSelectionHud.js', maxLines: 220, forbidInnerHtml: true },
      { rel: 'examples/common/FtShowcaseControlBar.js', maxLines: 240, forbidInnerHtml: true },
      { rel: 'examples/gom-workbench/V1100WorkbenchRuntime.js', maxLines: 380, forbidInnerHtml: true },
      { rel: 'docs/design/DESIGN-ENG-SHOWCASE-HOST-001.md', maxLines: 160, forbidInnerHtml: false },
    ];
    for (const item of budgetFiles) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, item.rel), 'utf8');
      const lines = src.split(/\r?\n/).length;
      assert.ok(lines <= item.maxLines, `${item.rel} 行数(${lines})超过预算 ${item.maxLines}L`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${item.rel} 严禁空 catch`);
      assert.equal(/\b[A-Za-z]:[\\/]/.test(src) || /file:\/\/\/[A-Za-z]:/i.test(src), false, `${item.rel} 严禁硬编码盘符`);
      if (item.forbidInnerHtml) assert.equal(/\.innerHTML\b/.test(src), false, `${item.rel} 严禁 innerHTML`);
    }

    const gameplayNativePages = new Set([
      'examples/v1110-souls-dark-fantasy-slice-demo.html',
      'examples/ue5-locomotion-camera-gym-demo.html',
      'examples/phase-m5-action-combat-input-demo.html',
      'examples/v0610-camera-floor-lintel-roof-lockon-demo.html',
      'examples/v0620-fttime-dual-editor-soft-lockon-demo.html',
    ]);
    const features = flattenShowcaseFeatures();
    assert.ok(features.length >= 36, `showcase-catalog 模块数(${features.length})应 >= 36`);
    const uniquePages = new Set(features.map((f) => path.posix.join('examples', f.href.replace(/^\.\//, '').split('?')[0])));

    for (const rel of uniquePages) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 严禁空 catch`);
      assert.equal(/\b[A-Za-z]:[\\/]/.test(src) || /file:\/\/\/[A-Za-z]:/i.test(src), false, `${rel} 严禁硬编码盘符`);
      if (rel === 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html') {
        assert.ok(src.includes('FT_THERMAL_PACING_MODES') && src.includes('if (document.hidden)'), 'v0920 须对齐统一护温与后台挂起');
        continue;
      }
      assert.equal(src.includes('pumpOffscreenUncapped'), false, `${rel} 严禁遗留手写高烧空泵 pumpOffscreenUncapped`);
      assert.ok(src.includes('FtShowcaseHost.js') && src.includes('createFtShowcaseHost'), `${rel} 必须统一接入 FtShowcaseHost`);
      if (gameplayNativePages.has(rel)) {
        assert.ok(src.includes("cameraMode: 'native'") && src.includes("pickingMode: 'disabled'"), `${rel} 玩法页须保原生操控`);
        assert.equal(src.includes('FtShowcaseCameraBinder.js'), false, `${rel} 玩法页不得导入观察相机绑定器`);
      } else if (rel !== 'examples/v1100-data-driven-gameobject-editor-demo.html') {
        assert.equal(src.includes("cameraMode: 'native'"), false, `${rel} 观察页必须启用统一 FT-VM 相机`);
        assert.equal(src.includes("pickingMode: 'disabled'"), false, `${rel} 观察页必须启用统一物体点选`);
      }
    }

    const showcaseSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/showcase.html'), 'utf8');
    assert.ok(showcaseSrc.includes('FtShowcaseHost') && showcaseSrc.includes('thermalPacing'), 'showcase.html 须同步全量护温徽标与遥测');
  });
});

// FlyCameraController.test.mjs — 通用第一人称本地旋转自由飞行相机控制器单测（严验原地局部转向、视线飞行、滚轮推进/调速与销毁零泄漏）。

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFlyCameraController } from '../world/camera/FlyCameraController.js';

function createMockTarget() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn);
    },
    emit(type, ev = {}) {
      for (const fn of (map.get(type) || [])) fn(ev);
    },
    listenerCount() {
      let n = 0;
      for (const s of map.values()) n += s.size;
      return n;
    },
  };
}

test('TC-FLYCAM-01: 鼠标拖拽严格原地绕相机本地原点旋转 (Δposition === 0)，绝不绕远方锚点公转', () => {
  const dom = createMockTarget();
  const win = createMockTarget();
  const fly = createFlyCameraController({
    domElement: dom,
    windowObj: win,
    position: [12, 8, 25],
    yaw: 0,
    pitch: 0,
    lookSensitivity: 0.01,
  });

  const before = fly.getState();
  assert.deepEqual(before.position, [12, 8, 25]);
  assert.ok(Math.abs(before.forward[2] + 1) < 1e-6);

  // 左键/右键拖拽鼠标旋转视角
  dom.emit('pointerdown', { button: 2, pointerId: 1, clientX: 100, clientY: 100 });
  win.emit('pointermove', { pointerId: 1, clientX: 200, clientY: 80 }); // dx=+100 => yaw=-1.0rad, dy=-20 => pitch=+0.2rad
  win.emit('pointerup', { pointerId: 1 });

  const after = fly.getState();
  assert.deepEqual(after.position, [12, 8, 25], '鼠标转向期间相机世界位置必须严格原地不变');
  assert.ok(Math.abs(after.yaw - (-1.0)) < 1e-6);
  assert.ok(Math.abs(after.pitch - 0.2) < 1e-6);
  assert.ok(after.forward[0] > 0.7 && after.forward[1] > 0.19, '朝向应已转向右上方');

  // 极端上下俯仰防万向节锁死
  fly.rotateLocal(0, -10000);
  assert.ok(fly.getState().pitch < Math.PI * 0.5);
  fly.rotateLocal(0, 20000);
  assert.ok(fly.getState().pitch > -Math.PI * 0.5);

  fly.dispose();
  assert.equal(dom.listenerCount(), 0);
  assert.equal(win.listenerCount(), 0);
});

test('TC-FLYCAM-02: WASD 沿 3D 视线方向自由飞行、EQ 垂直升降、Shift 加速与滚轮推进/调速', () => {
  const dom = createMockTarget();
  const win = createMockTarget();
  const fly = createFlyCameraController({
    domElement: dom,
    windowObj: win,
    position: [0, 10, 0],
    yaw: 0,
    pitch: Math.PI / 6, // 抬头 30°
    moveSpeed: 20,
    boostMultiplier: 4,
  });

  // W 沿 3D 视线前进（同时推进 -Z 与 +Y）
  win.emit('keydown', { code: 'KeyW', target: {} });
  fly.update(0.1);
  win.emit('keyup', { code: 'KeyW' });
  const s1 = fly.getState();
  assert.ok(s1.position[1] > 10.95 && s1.position[1] < 11.05, `抬头 30° 飞行 2m 应上升 1m，实际 y=${s1.position[1]}`);
  assert.ok(s1.position[2] < -1.7 && s1.position[2] > -1.76, `抬头 30° 飞行 2m 应前进 -1.732m，实际 z=${s1.position[2]}`);

  // D+Shift 加速右平移
  win.emit('keydown', { code: 'KeyD', target: {} });
  win.emit('keydown', { code: 'ShiftLeft', target: {} });
  fly.update(0.1); // 20 * 4 * 0.1 = 8m
  win.emit('keyup', { code: 'KeyD' });
  win.emit('keyup', { code: 'ShiftLeft' });
  assert.ok(Math.abs(fly.getState().position[0] - 8.0) < 1e-4);

  // 未拖拽时滚轮沿视线推进（不公转）；拖拽中滚轮调节速度
  const zBeforeWheel = fly.getState().position[2];
  dom.emit('wheel', { deltaY: -100 });
  assert.ok(fly.getState().position[2] < zBeforeWheel, '向上滚轮应沿视线前进');
  const spdBefore = fly.getState().moveSpeed;
  dom.emit('pointerdown', { button: 2, pointerId: 2, clientX: 0, clientY: 0 });
  dom.emit('wheel', { deltaY: -100 });
  win.emit('pointerup', { button: 2, pointerId: 2 });
  assert.ok(fly.getState().moveSpeed > spdBefore, '右键拖拽+滚轮应提升飞行速度');

  // lookAt 与 setFromOrbit 精准对准且支持 Three.js 相机同步
  fly.lookAt([10, 5, 10], [0, 5, 0]);
  const sLook = fly.getState();
  assert.deepEqual(sLook.position, [10, 5, 10]);
  assert.ok(Math.abs(sLook.forward[0] + Math.SQRT1_2) < 1e-5 && Math.abs(sLook.forward[2] + Math.SQRT1_2) < 1e-5);

  let appliedPos = null, appliedRot = null;
  const mockCam = {
    position: { set: (x, y, z) => { appliedPos = [x, y, z]; } },
    rotation: { order: 'XYZ', set: (x, y, z) => { appliedRot = [x, y, z]; } },
    updateMatrixWorld() {},
  };
  fly.applyToCamera(mockCam);
  assert.deepEqual(appliedPos, [10, 5, 10]);
  assert.equal(mockCam.rotation.order, 'YXZ');
  assert.ok(Math.abs(appliedRot[1] - sLook.yaw) < 1e-6);
  fly.dispose();
});

test('TC-FLYCAM-03: F 键平滑聚焦目标 (focusTarget)、Alt+左键绕焦点环绕与中键平移', () => {
  const dom = createMockTarget();
  const win = createMockTarget();
  const fly = createFlyCameraController({
    domElement: dom,
    windowObj: win,
    position: [0, 5, 40],
    yaw: 0,
    pitch: 0,
  });

  // 平滑聚焦到 [30, 4, -20]，目标距离 10m
  fly.focusTarget([30, 4, -20], 10, { durationSec: 0.25 });
  assert.equal(fly.getState().isFocusing, true);
  assert.deepEqual(fly.getState().orbitPivot, [30, 4, -20]);
  for (let i = 0; i < 6; i += 1) fly.update(0.05);
  const sDone = fly.getState();
  assert.equal(sDone.isFocusing, false);
  const distToTarget = Math.hypot(sDone.position[0] - 30, sDone.position[1] - 4, sDone.position[2] - (-20));
  assert.ok(Math.abs(distToTarget - 10) < 0.05, `聚焦完成后相机距目标应为 10m，实际 ${distToTarget}`);

  // Alt+左键拖拽应围绕 orbitPivot 保持距离不变地环绕
  dom.emit('pointerdown', { button: 0, altKey: true, pointerId: 7, clientX: 200, clientY: 200 });
  win.emit('pointermove', { pointerId: 7, clientX: 280, clientY: 200 });
  win.emit('pointerup', { pointerId: 7 });
  const sOrb = fly.getState();
  const distAfterOrb = Math.hypot(sOrb.position[0] - 30, sOrb.position[1] - 4, sOrb.position[2] - (-20));
  assert.ok(Math.abs(distAfterOrb - 10) < 0.1, `Alt+左键环绕应保持焦点距离不变，实际 ${distAfterOrb}`);
  assert.ok(Math.hypot(sOrb.position[0] - sDone.position[0], sOrb.position[2] - sDone.position[2]) > 0.5, 'Alt+左键环绕应实际移动相机位置');

  // 中键拖拽平移应同步移动相机与 orbitPivot
  const pvBefore = [...sOrb.orbitPivot];
  dom.emit('pointerdown', { button: 1, pointerId: 8, clientX: 200, clientY: 200, preventDefault() {} });
  win.emit('pointermove', { pointerId: 8, clientX: 260, clientY: 200 });
  win.emit('pointerup', { pointerId: 8 });
  const pvAfter = fly.getState().orbitPivot;
  assert.ok(Math.hypot(pvAfter[0] - pvBefore[0], pvAfter[2] - pvBefore[2]) > 0.1, '中键平移应带动焦点同步平移');

  fly.dispose();
});

test('TC-FLYCAM-04: 按住 Alt 同时按右键+左键绝不跳变位置，且 setPose 同步对齐焦点防 Alt+左键瞬移', () => {
  const dom = createMockTarget();
  const win = createMockTarget();
  const fly = createFlyCameraController({
    domElement: dom,
    windowObj: win,
    position: [0, 34, 86],
    yaw: 0,
    pitch: -0.34,
  });

  // setPose 后 orbitPivot 必须正对相机前方，按下 Alt+左键不发生瞬间跳变
  fly.setPose({ position: [10, 20, 50], yaw: 0.4, pitch: -0.2 });
  const beforeAlt = fly.getState();
  dom.emit('pointerdown', { button: 0, altKey: true, pointerId: 11, clientX: 200, clientY: 200, preventDefault() {} });
  win.emit('pointermove', { pointerId: 11, clientX: 201, clientY: 200 });
  const afterTinyOrbit = fly.getState();
  const tinyMove = Math.hypot(
    afterTinyOrbit.position[0] - beforeAlt.position[0],
    afterTinyOrbit.position[1] - beforeAlt.position[1],
    afterTinyOrbit.position[2] - beforeAlt.position[2]
  );
  assert.ok(tinyMove < 0.5, `setPose 后轻拖 Alt+左键不应瞬移，实际位移 ${tinyMove}`);
  win.emit('pointerup', { button: 0, pointerId: 11 });

  // 按住 Alt 先按右键缩放，再同时按下左键，拖拽模式与位置绝不突变
  const pStart = fly.getState().position;
  dom.emit('pointerdown', { button: 2, altKey: true, pointerId: 12, clientX: 300, clientY: 300, preventDefault() {} });
  assert.equal(fly.getDragKind(), 'zoom');
  dom.emit('pointerdown', { button: 0, altKey: true, pointerId: 13, clientX: 300, clientY: 300, preventDefault() {} });
  assert.equal(fly.getDragKind(), 'zoom', 'Alt+右键缩放期间同时按左键必须保持 zoom 绝不劫持跳变');
  win.emit('pointermove', { pointerId: 12, clientX: 305, clientY: 300 });
  const pAfter = fly.getState().position;
  assert.ok(Math.hypot(pAfter[0] - pStart[0], pAfter[1] - pStart[1], pAfter[2] - pStart[2]) < 2.0);
  win.emit('pointerup', { button: 2, pointerId: 12 });
  assert.equal(fly.getDragKind(), null);
  fly.dispose();
});

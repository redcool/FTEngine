// Decision189WorldPhysicalLensCameraComponent.test.mjs — 决策 #189 Wave 1B 专项单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createCameraComponent,
  FT_LENS_ACCUM_MODES,
  sampleHaltonApertureDisk,
  createFtLensTemporalAccumController,
  FT_PHYSICAL_LENS_STATE_SCHEMA,
  FT_CAMERA_TYPES,
  FT_LOCAL_LENS_MODES,
  FT_PHYSICAL_LENS_PRESETS,
  createFtPhysicalLensCameraComponent,
} from '../world/camera/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D189-01: Pinhole CameraComponent 100% preserved + hot-swap + smooth Rack Focus convergence', () => {
  const pinhole = createCameraComponent({ fovDegrees: 60, near: 0.1, far: 1000 });
  pinhole.commitPose({ position: { x: 0, y: 1.7, z: 0 }, target: { x: 0, y: 1.7, z: -10 } });
  assert.equal(pinhole.poseSnapshot.fovDegrees, 60);

  const syncedPayloads = [];
  const mockLensCore = { updateParams: (p) => syncedPayloads.push(p) };
  const comp = createFtPhysicalLensCameraComponent({
    presetId: '24mm_wide_panini',
    pinholeCamera: pinhole,
    lensCore: mockLensCore,
  });

  // 物理透镜态与小孔态热切
  let snap = comp.getStateSnapshot();
  assert.equal(snap.schema, FT_PHYSICAL_LENS_STATE_SCHEMA);
  assert.equal(snap.cameraType, FT_CAMERA_TYPES.PHYSICAL_LENS);
  assert.equal(snap.projectionModel, 'panini');
  assert.ok(snap.verticalFovDeg > 50 && snap.verticalFovDeg < 56);
  assert.ok(syncedPayloads.length > 0);

  comp.setCameraType(FT_CAMERA_TYPES.PINHOLE);
  snap = comp.getStateSnapshot();
  assert.equal(snap.cameraType, FT_CAMERA_TYPES.PINHOLE);
  assert.equal(snap.projectionModel, 'pinhole');
  assert.equal(comp.evaluateCircleOfConfusion(30).cocMm, 0);

  comp.setCameraType(FT_CAMERA_TYPES.PHYSICAL_LENS);
  comp.setPreset('85mm_portrait_bokeh');
  assert.equal(comp.getStateSnapshot().projectionModel, 'pinhole');
  assert.ok(comp.evaluateCircleOfConfusion(20).cocMm > 0.1);

  // 自动拉焦 / Rack Focus：绑定动态 Actor 回调从 4.5m 平滑拉焦至 25m（零过冲）
  let actorZ = -25;
  comp.setFocusTarget(() => ({ x: 0, y: 1.7, z: actorZ }), { smoothTimeSeconds: 0.22 });
  let prevFocus = comp.getStateSnapshot().focusDistanceM;
  let maxFocus = prevFocus;
  for (let f = 0; f < 90; f += 1) {
    snap = comp.update(1 / 60, { cameraPosition: [0, 1.7, 0] });
    assert.ok(Number.isFinite(snap.focusDistanceM));
    maxFocus = Math.max(maxFocus, snap.focusDistanceM);
  }
  assert.ok(Math.abs(snap.focusDistanceM - 25) < 0.05, `Rack Focus should converge to 25m, got ${snap.focusDistanceM}`);
  assert.ok(maxFocus <= 25.05, `Critically damped Rack Focus must not overshoot, peak=${maxFocus}`);

  // ±100m 原点漂移后静态对焦距离不变且不误触发运动复位
  comp.setFocusTarget([0, 1.7, -12]);
  comp.applyOriginShift(100, 0, -100);
  const afterShift = comp.update(1 / 60, { cameraPosition: [100, 1.7, -100] });
  assert.ok(Math.abs(afterShift.targetFocusDistanceM - 12) < 1e-6);
  comp.dispose();
});

test('D189-02: Stochastic Thin-Lens temporal accum (motion reset -> realtime vs 16-frame cutscene/still convergence)', () => {
  const accum = createFtLensTemporalAccumController({ targetAccumFrames: 16, stillDelaySeconds: 0.05 });

  // 1. 高速移动时强制退回实时单帧，零鬼影
  let st = accum.step({ deltaSeconds: 1 / 60, cameraPosition: [0, 1.7, 0], linearSpeedMps: 6.5 });
  assert.equal(st.mode, FT_LENS_ACCUM_MODES.REALTIME_SINGLE);
  assert.equal(st.blendWeight, 1.0);
  assert.equal(st.convergence01, 0);
  assert.deepEqual(st.jitterDisk, [0, 0]);

  // 2. 进入过场/静止特写，推进 16 帧 Halton 光圈圆盘累积至收敛
  const disks = [];
  for (let i = 1; i <= 16; i += 1) {
    st = accum.step({ deltaSeconds: 1 / 60, cameraPosition: [0, 1.7, 0], inCutscene: true });
    assert.equal(st.mode, FT_LENS_ACCUM_MODES.TEMPORAL_STOCHASTIC);
    assert.equal(st.accumCount, i);
    assert.ok(Math.abs(st.blendWeight - 1 / i) < 1e-9);
    assert.ok(Math.hypot(st.jitterDisk[0], st.jitterDisk[1]) <= 1 + 1e-6);
    disks.push(st.jitterDisk);
  }
  assert.equal(st.converged, true);
  assert.equal(st.convergence01, 1);
  // Halton 采样点覆盖不同象限无单点粘连
  assert.ok(disks.some(([x]) => x > 0.2) && disks.some(([x]) => x < -0.2));
  assert.ok(Math.hypot(...sampleHaltonApertureDisk(7)) <= 1.0);

  // 3. 突发场景运动或相机瞬移立即复位
  st = accum.step({ deltaSeconds: 1 / 60, cameraPosition: [0.25, 1.7, 0], inCutscene: true });
  assert.equal(st.mode, FT_LENS_ACCUM_MODES.REALTIME_SINGLE);
  assert.equal(st.accumCount, 1);
  assert.equal(st.blendWeight, 1.0);
  assert.equal(st.lastResetReason, 'camera_linear_motion');
  accum.dispose();
});

test('D189-03: Local optical lens presets (sniper scope Eyebox / convex mirror / crystal ball), 4-round +0/+0 & line budgets', () => {
  const comp = createFtPhysicalLensCameraComponent({ presetId: 'sniper_scope_lens' });
  let snap = comp.getStateSnapshot();
  assert.equal(snap.localLensMode, FT_LOCAL_LENS_MODES.SNIPER_SCOPE);
  assert.equal(snap.localLens.dualRenderPip, true);
  assert.equal(snap.localLens.eyeboxBlackoutFactor, 0);

  // 瞄准镜偏轴视差触发 Eyebox 黑圈收缩
  comp.updateSniperScopeEyebox(0.6, 0.4, 12);
  snap = comp.getStateSnapshot();
  assert.equal(snap.localLens.magnification, 12);
  assert.ok(snap.localLens.eyeboxBlackoutFactor > 0.5);
  assert.ok(snap.localLens.innerClearRadiusNdc < snap.localLens.lensRadiusNdc * 0.7);

  // 车载凸面后视镜 + 魔法水晶球预设
  comp.setPreset('convex_rear_mirror');
  snap = comp.getStateSnapshot();
  assert.equal(snap.localLensMode, FT_LOCAL_LENS_MODES.CONVEX_MIRROR);
  assert.equal(snap.localLens.flipHorizontal, true);
  assert.equal(snap.projectionModel, 'cylindrical');

  comp.setPreset('magic_crystal_ball');
  snap = comp.getStateSnapshot();
  assert.equal(snap.localLensMode, FT_LOCAL_LENS_MODES.CRYSTAL_BALL);
  assert.equal(snap.localLens.sphericalInversion, true);
  assert.ok(Object.keys(FT_PHYSICAL_LENS_PRESETS).length >= 6);
  comp.dispose();

  // 4 轮创建/更新/销毁严格 +0/+0
  for (let r = 0; r < 4; r += 1) {
    const c = createFtPhysicalLensCameraComponent({ presetId: '50mm_anamorphic_cinema' });
    c.update(1 / 60, { cameraPosition: [0, 1.7, 0], photoMode: true });
    c.dispose();
    assert.equal(c.getStateSnapshot().disposed, true);
    assert.equal(c.getStateSnapshot().temporalAccum.disposed, true);
  }

  // 行数红线与零 DOM/Three/空 catch 卫生守门
  const budgets = [
    ['world/camera/FtLensTemporalAccumController.js', 220],
    ['world/camera/FtPhysicalLensCameraComponent.js', 280],
    ['world/camera/FtPhysicalLensPresets.js', 220],
    ['tests/Decision189WorldPhysicalLensCameraComponent.test.mjs', 220],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds <= ${maxLines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} must contain 0 empty catch`);
    if (rel.startsWith('world/camera/')) {
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
    }
  }
});

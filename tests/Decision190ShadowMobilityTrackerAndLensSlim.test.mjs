// Decision190ShadowMobilityTrackerAndLensSlim.test.mjs — 决策 #190 Wave 1B 专项单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SHADOW_MOBILITY_SCHEMA,
  FT_SHADOW_MOBILITY,
  createFtShadowMobilityTracker,
} from '../physics/index.js';
import { createFtPhysicalLensCameraComponent } from '../world/camera/index.js';
import { createFtPhysicalLensCamera } from '../foundation/render-pipeline/FtPhysicalLensCamera.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D190-01: FtShadowMobilityTracker static 0-redraw, dynamic wake/sleep 0-skip, editor static drag & Static checkbox toggle', () => {
  const tracker = createFtShadowMobilityTracker({ sleepFramesThreshold: 4 });
  tracker.registerEntity('canyon_terrain', { mobility: FT_SHADOW_MOBILITY.STATIC, position: [0, 0, 0] });
  tracker.registerEntity('statue_01', { mobility: FT_SHADOW_MOBILITY.STATIC, position: [12, 0, -8] });
  tracker.registerEntity('cube_01', { mobility: FT_SHADOW_MOBILITY.DYNAMIC, position: [2, 1, 0], isSleeping: true });

  // 1) 首帧：注册触发一次静态与动态初始缓存烘焙
  let plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.staticDirty, true);
  assert.equal(plan.dynamicDirty, true);
  assert.equal(plan.shouldSkipAllShadowPasses, false);
  assert.equal(plan.staticCount, 2);
  assert.equal(plan.sleepingDynamicCount, 1);
  assert.equal(plan.totalShadowCasters, 3);
  assert.equal(Object.isFrozen(plan), true);

  // 2) 次帧无位移：静态体 0 重绘 + 休眠动态体 0 刷新 -> shouldSkipAllShadowPasses === true
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.staticDirty, false);
  assert.equal(plan.dynamicDirty, false);
  assert.equal(plan.shouldSkipAllShadowPasses, true);

  // 3) 动态体移动唤醒：仅刷新动态层，静态层 0 重绘
  assert.equal(tracker.updateEntityTransform('cube_01', { position: [2.5, 1, 0] }), true);
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.staticDirty, false);
  assert.equal(plan.dynamicDirty, true);
  assert.equal(plan.awakeDynamicCount, 1);
  assert.equal(plan.sleepingDynamicCount, 0);
  assert.equal(plan.shouldSkipAllShadowPasses, false);

  // 4) 连续静止 4 帧后自动转休眠，达成零开销跳过
  for (let i = 0; i < 3; i += 1) {
    assert.equal(tracker.updateEntityTransform('cube_01', { position: [2.5, 1, 0] }), false);
    plan = tracker.consumeFrameShadowPlan();
    assert.equal(plan.awakeDynamicCount, 1);
    assert.equal(plan.shouldSkipAllShadowPasses, false);
  }
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.awakeDynamicCount, 0);
  assert.equal(plan.sleepingDynamicCount, 1);
  assert.equal(plan.shouldSkipAllShadowPasses, true);

  // 5) 活跃骨骼动态体保持唤醒并每帧刷新动态层
  tracker.updateEntityTransform('cube_01', { position: [2.5, 1, 0] }, { hasSkinnedAnim: true });
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.dynamicDirty, true);
  assert.equal(plan.staticDirty, false);
  assert.equal(plan.awakeDynamicCount, 1);
  tracker.updateEntityTransform('cube_01', {}, { hasSkinnedAnim: false, isSleeping: true });
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.shouldSkipAllShadowPasses, true);

  // 6) 编辑器拖动静态物体触发 staticDirty；切 Static 勾选框触发 staticDirty
  assert.equal(tracker.updateEntityTransform('statue_01', { position: [12.5, 0, -8] }), true);
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.staticDirty, true);
  assert.equal(plan.dynamicDirty, false);

  assert.equal(tracker.setMobility('cube_01', FT_SHADOW_MOBILITY.STATIC), true);
  plan = tracker.consumeFrameShadowPlan();
  assert.equal(plan.staticDirty, true);
  assert.equal(plan.staticCount, 3);
  assert.equal(plan.totalShadowCasters, 3);

  const diag = tracker.getDiagnostics();
  assert.equal(diag.schema, FT_SHADOW_MOBILITY_SCHEMA);
  assert.equal(diag.mobilityToggleCount, 1);
  assert.ok(diag.skippedShadowFrames >= 2);
  tracker.dispose();
});

test('D190-02: ±100m floating origin shift produces 0 false dirty triggers + 0-GC plan reuse + 4-round +0/+0', () => {
  const tracker = createFtShadowMobilityTracker({ sleepFramesThreshold: 2 });
  tracker.registerEntity('ground', { mobility: 'static', position: [10, 0, -20] });
  tracker.registerEntity('crate', { mobility: 'dynamic', position: [4, 1, 6], isSleeping: true });
  tracker.consumeFrameShadowPlan(); // 消耗初始帧
  assert.equal(tracker.consumeFrameShadowPlan().shouldSkipAllShadowPasses, true);

  // ±100m 连续三次原点漂移 + 等量同步坐标更新：0 误触发、0 唤醒
  const shifts = [[100, 0, -100], [-100, 0, 100], [100, 50, -100]];
  let ox = 0, oy = 0, oz = 0;
  const p0 = tracker.consumeFrameShadowPlan();
  for (const [dx, dy, dz] of shifts) {
    ox += dx; oy += dy; oz += dz;
    tracker.applyOriginShift(dx, dy, dz);
    assert.equal(tracker.updateEntityTransform('ground', { position: [10 + ox, 0 + oy, -20 + oz] }), false);
    assert.equal(tracker.updateEntityTransform('crate', { position: [4 + ox, 1 + oy, 6 + oz] }), false);
    const p = tracker.consumeFrameShadowPlan();
    assert.equal(p, p0, 'consumeFrameShadowPlan must return zero-GC reused readonly plan');
    assert.equal(p.staticDirty, false);
    assert.equal(p.dynamicDirty, false);
    assert.equal(p.awakeDynamicCount, 0);
    assert.equal(p.shouldSkipAllShadowPasses, true);
  }
  assert.equal(tracker.getDiagnostics().originShiftCount, 3);
  tracker.dispose();

  // 4 轮创建/销毁严格 +0/+0
  for (let r = 0; r < 4; r += 1) {
    const t = createFtShadowMobilityTracker();
    t.registerEntity('e1', { mobility: 'static', position: [r, 0, 0] });
    t.registerEntity('e2', { mobility: 'dynamic', position: [0, r, 0] });
    t.consumeFrameShadowPlan();
    t.dispose();
    const d = t.getDiagnostics();
    assert.equal(d.disposed, true);
    assert.equal(d.lastPlan.totalShadowCasters, 0);
  }
});

test('D190-03: Slimmed FtPhysicalLensCameraComponent (<=230L) keeps all 9 L0 bindings zero-regression & line/hygiene budgets', () => {
  // 真实联调 L0 FtPhysicalLensCamera 验证 9 处绑定零回归
  const lensCam = createFtPhysicalLensCamera({ preset: '50mm_anamorphic_cinema' });
  const comp = createFtPhysicalLensCameraComponent({ presetId: '24mm_wide_panini', lensCore: lensCam });
  let sn = lensCam.getSnapshot();
  assert.equal(sn.optics.projectionModel, 'panini');
  assert.equal(sn.optics.sensorFormat, 'full_frame');
  assert.equal(sn.optics.apertureFStop, 5.6);
  assert.equal(sn.optics.focusDistanceMeters, 12);
  assert.ok(Math.abs(sn.optics.paniniCompression - 0.72) < 1e-6);
  assert.equal(sn.optics.bladeCount, 7);
  assert.equal(sn.temporal.samples, 4);

  comp.setPreset('sniper_scope_lens');
  comp.updateSniperScopeEyebox(0.45, -0.25, 12.0);
  sn = lensCam.getSnapshot();
  assert.equal(sn.localLens.mode, 'sniper_scope');
  assert.ok(Math.abs(sn.localLens.radius - 0.38) < 1e-6);
  assert.ok(Math.abs(sn.localLens.eyeboxParallax[0] - 0.45) < 1e-6);
  assert.ok(Math.abs(sn.localLens.eyeboxParallax[1] + 0.25) < 1e-6);
  assert.ok(Math.abs(sn.localLens.magnification - 12.0) < 1e-6);

  comp.setCameraType('pinhole');
  assert.equal(lensCam.getSnapshot().optics.projectionModel, 'pinhole');
  assert.equal(lensCam.getSnapshot().localLens.mode, 'none');
  comp.dispose();
  lensCam.dispose();

  // 行数红线与零 DOM/Three/空 catch/盘符卫生守门
  const budgets = [
    ['physics/FtShadowMobilityTracker.js', 240],
    ['world/camera/FtPhysicalLensCameraComponent.js', 230],
    ['world/camera/FtPhysicalLensBindingHelper.js', 120],
    ['tests/Decision190ShadowMobilityTrackerAndLensSlim.test.mjs', 220],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds <= ${maxLines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} must contain 0 empty catch`);
    assert.ok(!/[A-Z]:\\/.test(src), `${rel} must not contain Windows drive letter`);
    if (!rel.startsWith('tests/')) {
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
    }
  }
});

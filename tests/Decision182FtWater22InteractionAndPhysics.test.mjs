// Decision182FtWater22InteractionAndPhysics.test.mjs — 决策 #182 Wave 1B FTWater 2.2 水面交互与多浮筒水面物理双开关整合单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_WATER_BODY_PRESETS,
  FT_WATER_FLOW_PRESETS,
  FT_WATER2_TRACKS,
  createFtWaterInteractionAndPhysics,
  createFtWater2DualTrackController,
} from '../rendering/water/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D182-1: 多浮筒阿基米德浮力平衡、线性+平方水阻力与角阻尼稳定收敛（0 翻船 / 0 NaN）', () => {
  const sys = createFtWaterInteractionAndPhysics({ enableInteraction: true, enableWaterPhysics: true });
  const calmWater = () => ({ height: 0.0, normal: { x: 0, y: 1, z: 0 } });

  // 1) 从高空落水木箱（4 浮筒）与偏倾小船（6 浮筒）应平滑阻尼收敛到水线附近，不翻滚、不永动震荡
  const crate = sys.registerFloatingBody({ id: 'crate_drop', kind: FT_WATER_BODY_PRESETS.CRATE, position: [0, 2.8, 0], velocity: [0, -2.5, 0] });
  const boat = sys.registerFloatingBody({ id: 'boat_tilt', kind: FT_WATER_BODY_PRESETS.BOAT, position: [4, 0.3, 0], rotation: [0.35, 0, -0.32], angularVelocity: [1.5, 0, -1.2] });

  let minY = Infinity, maxAbsVelAfterSettle = 0;
  for (let f = 0; f < 300; f += 1) {
    sys.step(1 / 60, calmWater);
    if (crate.position[1] < minY) minY = crate.position[1];
    if (f >= 240) maxAbsVelAfterSettle = Math.max(maxAbsVelAfterSettle, Math.abs(crate.velocity[1]));
  }
  assert.ok(minY < 0.05, '自由落体木箱应冲入水下再由阿基米德浮力托起');
  assert.ok(crate.position[1] > -0.35 && crate.position[1] < 0.55, `稳态吃水高度应贴近水线，实测 ${crate.position[1]}`);
  assert.ok(maxAbsVelAfterSettle < 0.12, `线性+平方水阻力须衰减垂向震荡，实测末段 |vy|=${maxAbsVelAfterSettle}`);
  assert.ok(Math.abs(boat.rotation[0]) < 0.08 && Math.abs(boat.rotation[2]) < 0.08, '小船 6 浮筒扶正力矩与角阻尼须平稳回正');
  assert.ok(crate.position.every(Number.isFinite) && boat.rotation.every(Number.isFinite));

  // 2) 高速水平滑动体在静水中受线性+平方水阻力单调减速
  const skid = sys.registerFloatingBody({ id: 'skid_box', kind: FT_WATER_BODY_PRESETS.CRATE, position: [-4, 0.0, 0], velocity: [8.0, 0, 0], currentPushFactor: 0 });
  sys.setFlowParams({ preset: FT_WATER_FLOW_PRESETS.STILL_OCEAN, strength: 0, speedMps: 0 });
  for (let f = 0; f < 90; f += 1) sys.step(1 / 60, calmWater);
  assert.ok(skid.velocity[0] < 1.5 && skid.velocity[0] >= 0, `水阻力须显著衰减初速 8m/s，实测 ${skid.velocity[0]}`);
  sys.dispose();
});

test('D182-2: FlowMap 水流与波浪坡度推力（静海 / 急流 / 漩涡驱动漂浮体自然漂移与转向）', () => {
  const flatSurf = () => ({ height: 0.0, normal: { x: 0, y: 1, z: 0 } });

  // 急流预设：箱体顺流向 +X/+Z 明显位移，远大于静海
  const sysRiver = createFtWaterInteractionAndPhysics({ flowPreset: FT_WATER_FLOW_PRESETS.RIVER_CURRENT, flowStrength: 0.9, flowSpeedMps: 4.0 });
  const sysStill = createFtWaterInteractionAndPhysics({ flowPreset: FT_WATER_FLOW_PRESETS.STILL_OCEAN, flowStrength: 0.3, flowSpeedMps: 2.0 });
  const cRiver = sysRiver.registerFloatingBody({ id: 'c_r', kind: FT_WATER_BODY_PRESETS.CRATE, position: [-8, 0.05, -18] });
  const cStill = sysStill.registerFloatingBody({ id: 'c_s', kind: FT_WATER_BODY_PRESETS.CRATE, position: [-8, 0.05, -18] });
  for (let f = 0; f < 120; f += 1) { sysRiver.step(1 / 60, flatSurf); sysStill.step(1 / 60, flatSurf); }
  const distRiver = Math.hypot(cRiver.position[0] + 8, cRiver.position[2] + 18);
  const distStill = Math.hypot(cStill.position[0] + 8, cStill.position[2] + 18);
  assert.ok(distRiver > 3.5 && distRiver > distStill * 5.0, `急流漂移距离(${distRiver.toFixed(2)}m)须显著高于静海(${distStill.toFixed(2)}m)`);
  sysRiver.dispose(); sysStill.dispose();

  // 漩涡预设：小船在漩涡切向流中产生弧线偏转且波面坡度产生顺坡推力
  const sysEddy = createFtWaterInteractionAndPhysics({ flowPreset: FT_WATER_FLOW_PRESETS.WHIRLPOOL_EDDY, flowStrength: 1.0, flowSpeedMps: 4.2 });
  const boat = sysEddy.registerFloatingBody({ id: 'eddy_boat', kind: FT_WATER_BODY_PRESETS.BOAT, position: [4.5, 0.05, -1.8] });
  const initYaw = boat.rotation[1];
  for (let f = 0; f < 90; f += 1) sysEddy.step(1 / 60, () => ({ height: 0.0, normal: { x: 0.18, y: 0.983, z: 0.0 } }));
  assert.ok(Math.abs(boat.position[2] + 1.8) > 1.2, '漩涡回流须驱动小船沿切向发生显著位移');
  assert.ok(Math.abs(boat.rotation[1] - initYaw) > 0.15, '小船在漩涡水流中须自动顺流偏航');
  sysEddy.dispose();
});

test('D182-3: 水面交互（入水涟漪/V 字尾迹/飞溅节流/湿润变干）与双开关关闭态严格 0 开销', () => {
  const sys = createFtWaterInteractionAndPhysics({ enableInteraction: true, enableWaterPhysics: true });
  const calmWater = () => ({ height: 0.0, normal: { x: 0, y: 1, z: 0 } });

  // 1) 入水冲击产生波纹高度、视觉涟漪环与飞溅事件
  const imp = sys.injectWaterImpulse(0, 0, 1.35, 1.8, { vx: 3.2, vz: 0, emitSplash: true, impactSpeed: 4.5 });
  assert.equal(imp.injected, true);
  assert.ok(imp.touchedTexels > 0 && imp.splash && imp.splash.dropletCount >= 4);
  for (let f = 0; f < 4; f += 1) sys.step(1 / 60, calmWater);
  const waveSample = sys.sampleRippleAt(0.5, 0);
  assert.ok(Math.abs(waveSample.height) > 1e-3 || waveSample.foamMask > 1e-3, '涟漪场须扩散出非零波纹或白沫');
  assert.ok(sys.getActiveRippleRings().length >= 1);
  assert.ok(sys.consumeSplashEvents().length >= 1);

  // 2) 涉水角色湿润度上升与上岸平滑变干
  const wade = sys.updateWadingActor({ id: 'hero', x: 1, y: -0.6, z: 1, vx: 3.5, vz: 0, unitHeight: 1.8, wetDryDurationSec: 4.0 }, 0.1, calmWater);
  assert.equal(wade.wading, true);
  assert.ok(wade.wetHeight > 0.3);
  const dry1 = sys.updateWadingActor({ id: 'hero', x: 1, y: 1.0, z: 1, vx: 0, vz: 0, unitHeight: 1.8, wetDryDurationSec: 4.0 }, 1.0, calmWater);
  assert.equal(dry1.wading, false);
  assert.ok(dry1.wetHeight < wade.wetHeight, '上岸后 wetHeight 必须按变干时长平滑下降');

  // 3) 关闭水面交互开关：严格 0 步进、0 飞溅、拒绝脉冲且残余涟漪平滑归零
  sys.setInteractionEnabled(false);
  assert.equal(sys.isInteractionEnabled(), false);
  const prevWaveSteps = sys.getStats().totalWaveSteps;
  const blockedImp = sys.injectWaterImpulse(0, 0, 1.5, 2.0, { emitSplash: true, impactSpeed: 6.0 });
  assert.equal(blockedImp.injected, false);
  for (let f = 0; f < 30; f += 1) sys.step(1 / 60, calmWater);
  assert.equal(sys.getStats().totalWaveSteps, prevWaveSteps, '关闭交互后波动场步进次数必须严格零增长');
  assert.equal(sys.getStats().lastInteractionStepMs, 0);
  assert.equal(sys.consumeSplashEvents().length, 0);
  assert.equal(sys.getActiveRippleRings().length, 0, '关闭交互后视觉涟漪须平滑归零');
  assert.equal(sys.sampleRippleAt(0, 0).height, 0);

  // 4) 关闭水面物理开关：严格 0 采样、0 ms、物体完全静止不动
  const buoy = sys.registerFloatingBody({ id: 'freeze_buoy', kind: FT_WATER_BODY_PRESETS.BUOY, position: [2, 1.5, 2], velocity: [0, 0, 0] });
  sys.setWaterPhysicsEnabled(false);
  assert.equal(sys.isWaterPhysicsEnabled(), false);
  const prevPhysSteps = sys.getStats().totalPhysicsSteps;
  let customSampleCalls = 0;
  for (let f = 0; f < 20; f += 1) sys.step(1 / 60, () => { customSampleCalls += 1; return calmWater(); });
  assert.equal(customSampleCalls, 0, '关闭水面物理后严禁执行表面采样');
  assert.equal(sys.getStats().totalPhysicsSteps, prevPhysSteps);
  assert.equal(sys.getStats().lastPhysicsStepMs, 0);
  assert.equal(sys.getStats().lastSurfaceSamples, 0);
  assert.deepEqual(buoy.position, [2, 1.5, 2]);
  sys.dispose();
});

test('D182-4: FtWater2DualTrackController 挂接集成 + 4 轮热开关/销毁 +0/+0 + 行数与卫生红线门禁', () => {
  for (let round = 0; round < 4; round += 1) {
    const ctrl = createFtWater2DualTrackController({
      noCommercial: true, preferredTrack: FT_WATER2_TRACKS.GERSTNER_FALLBACK,
      enableInteraction: true, enableWaterPhysics: true, flowPreset: FT_WATER_FLOW_PRESETS.RIVER_CURRENT,
    });
    ctrl.registerFloatingBody({ id: `b_${round}`, kind: FT_WATER_BODY_PRESETS.BOAT, position: [0, 0.2, 0] });
    ctrl.injectWaterImpulse(0, 0, 1.1, 1.5, { emitSplash: true, impactSpeed: 3.8 });
    for (let f = 0; f < 10; f += 1) ctrl.update(1 / 60, 0, 0);
    const diagOn = ctrl.getDiagnostics();
    assert.equal(diagOn.interactionEnabled, true);
    assert.equal(diagOn.waterPhysicsEnabled, true);
    assert.equal(diagOn.interactionAndPhysics.floatingBodyCount, 1);

    ctrl.setInteractionEnabled(false);
    ctrl.setWaterPhysicsEnabled(false);
    assert.equal(ctrl.isInteractionEnabled(), false);
    assert.equal(ctrl.isWaterPhysicsEnabled(), false);
    ctrl.setInteractionEnabled(true);
    ctrl.setWaterPhysicsEnabled(true);
    ctrl.applyOriginShift(100, 0, -100);
    ctrl.dispose();
    assert.equal(ctrl.getWaterInteractionAndPhysicsStats().floatingBodyCount, 0);
    assert.equal(ctrl.getWaterInteractionAndPhysicsStats().activeRippleCount, 0);
    assert.equal(ctrl.getWaterInteractionAndPhysicsStats().disposed, true);
  }

  const budgets = [
    ['rendering/water/FtWaterInteractionAndPhysics.js', 310, true],
    ['rendering/water/FtWater2DualTrackController.js', 360, true],
    ['rendering/water/FtWater2ThreeMounter.js', 400, true],
    ['examples/water2-benchmark/Water2FloatingBodiesDemo.js', 240, false],
    ['examples/v1120-ftwater2-crest-fft-and-baked-demo.html', 420, false],
    ['tests/Decision182FtWater22InteractionAndPhysics.test.mjs', 240, false],
  ];
  for (const [rel, cap, noDomThree] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 <=${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 禁止空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 禁止盘符路径`);
    if (!rel.startsWith('tests/')) {
      assert.equal(/\.innerHTML\b/.test(src), false, `${rel} 禁止 .innerHTML`);
      assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(src), false, `${rel} 禁止 Emoji`);
    }
    if (noDomThree && !rel.endsWith('ThreeMounter.js')) {
      assert.equal(/\b(document|window)\./.test(src), false, `${rel} 禁止强耦合 DOM`);
      assert.equal(/\bTHREE\./.test(src), false, `${rel} 禁止裸 THREE 耦合`);
    }
  }
  const v1120 = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1120-ftwater2-crest-fft-and-baked-demo.html'), 'utf8');
  assert.ok(v1120.includes('btn-water-interaction') && v1120.includes('btn-water-physics') && v1120.includes('btn-water-drop'));
});

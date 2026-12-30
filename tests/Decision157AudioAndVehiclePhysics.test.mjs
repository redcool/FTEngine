// Decision157AudioAndVehiclePhysics.test.mjs — 决策 #157 第 9 席 FTEngineSystems 首战双核专项单测（<= 320L）。
// 覆盖：Part A 音频 3A 升级（遮挡低通/混响区/Mixer 快照 Ducking/SoundCue/SoA 池）+ Part B 4 轮射线悬架废土载具物理 + 工程红线守门。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_OCCLUSION_CURVE,
  FT_REVERB_ZONE_PROFILES,
  mapOcclusionToFilter,
  createFtAudioOcclusionSolver,
  createFtReverbZoneManager,
  FT_MIXER_BUS_IDS,
  FT_AUDIO_MIXER_SNAPSHOTS,
  dbToLinearGain,
  createFtAudioMixerSnapshots,
  createFtSoundCueLibrary,
  FT_AUDIO_SOURCE_FLAGS,
  createFtAudioSourceSoaPool,
} from '../audio/index.js';

import {
  FT_VEHICLE_SURFACE_TYPES,
  FT_VEHICLE_SURFACE_PROFILES,
  createFtVehicleSuspensionSystem,
} from '../physics/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeDeterministicRng(seed = 1337) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
}

test('D157-A1: 音频射线遮挡低通曲线、限频分帧与空间混响区连续平滑过渡', () => {
  const f0 = mapOcclusionToFilter(0), fMid = mapOcclusionToFilter(0.5), fFull = mapOcclusionToFilter(1.0);
  assert.equal(f0.lowpassHz, FT_OCCLUSION_CURVE.unoccludedHz);
  assert.equal(f0.gainMultiplier, 1.0);
  assert.ok(Math.abs(fMid.lowpassHz - 2800) < 1e-6 && Math.abs(fMid.gainMultiplier - 0.72) < 1e-6);
  assert.ok(Math.abs(fFull.lowpassHz - 700) < 1e-6 && Math.abs(fFull.gainMultiplier - 0.35) < 1e-6);
  assert.ok(mapOcclusionToFilter(0.25).lowpassHz < f0.lowpassHz && mapOcclusionToFilter(0.25).lowpassHz > fMid.lowpassHz);

  let rayCalls = 0, blocked = true;
  const solver = createFtAudioOcclusionSolver({
    raycastIntervalSec: 0.1,
    maxRaysPerUpdate: 2,
    smoothingRate: 12.0,
    raycastFn: (_o, _d, dist) => { rayCalls += 1; return blocked ? { hit: true, material: 'wall', distance: dist * 0.5 } : { hit: false }; },
  });
  for (let i = 0; i < 6; i += 1) solver.registerSource(`s${i}`, [10 + i, 1, 0]);
  assert.equal(solver.update([0, 1, 0], 0.016).raysCast, 2, '单帧射线数不得超过 maxRaysPerUpdate=2');
  const s0Step1 = solver.getSourceState('s0');
  assert.ok(s0Step1.lowpassHz < 20000 && s0Step1.lowpassHz > 700, '单帧须平滑过渡不得突变');
  for (let k = 0; k < 40; k += 1) solver.update([0, 1, 0], 0.025);
  assert.ok(solver.getSourceState('s0').lowpassHz < 800, '墙体全遮挡收敛至 ~700Hz');
  const callsBeforeCooldown = rayCalls;
  blocked = false;
  solver.update([0, 1, 0], 0.01);
  assert.ok(rayCalls - callsBeforeCooldown <= 2);
  for (let k = 0; k < 45; k += 1) solver.update([0, 1, 0], 0.025);
  assert.ok(solver.getSourceState('s0').lowpassHz > 18000, '解除遮挡后平滑回升至 ~20000Hz');
  solver.dispose();

  const reverb = createFtReverbZoneManager({ defaultProfile: 'open_desert', blendRate: 8.0 });
  reverb.addZone({ id: 'canyon', shape: 'box', center: [0, 0, 0], halfExtents: [20, 10, 20], fadeDistance: 10, priority: 1, profile: 'canyon_echo' });
  reverb.addZone({ id: 'tunnel', shape: 'sphere', center: [0, 0, 0], radius: 5, fadeDistance: 5, priority: 2, profile: 'tunnel_metal' });
  assert.equal(reverb.evaluateAt([100, 0, 0]).profileId, 'open_desert');
  const edge = reverb.evaluateAt([25, 0, 0]);
  assert.ok(edge.wetGain > FT_REVERB_ZONE_PROFILES.open_desert.wetGain && edge.wetGain < FT_REVERB_ZONE_PROFILES.canyon_echo.wetGain);
  const core = reverb.evaluateAt([0, 0, 0]);
  assert.equal(core.activeZoneId, 'tunnel');
  assert.ok(Math.abs(core.wetGain - FT_REVERB_ZONE_PROFILES.tunnel_metal.wetGain) < 1e-6);
  assert.ok(reverb.update([0, 0, 0], 0.016).wetGain < FT_REVERB_ZONE_PROFILES.tunnel_metal.wetGain);
  for (let k = 0; k < 50; k += 1) reverb.update([0, 0, 0], 0.025);
  assert.ok(Math.abs(reverb.getState().wetGain - FT_REVERB_ZONE_PROFILES.tunnel_metal.wetGain) < 0.01);
  reverb.dispose();
});

test('D157-A2: Mixer 多总线快照平滑过渡 + Sidechain Ducking (Attack/Hold/Release) 回弹', () => {
  const mixer = createFtAudioMixerSnapshots();
  assert.deepEqual(FT_MIXER_BUS_IDS, ['master', 'bgm', 'sfx', 'combat', 'voice', 'ambient']);
  for (const snap of ['default', 'pause_muffled', 'combat_intense', 'sandstorm_gale', 'boss_cutscene']) {
    assert.ok(FT_AUDIO_MIXER_SNAPSHOTS[snap], `缺少预置快照 ${snap}`);
  }
  const mockGain = { gain: { value: 0 } }, mockFilter = { frequency: { value: 0 } };
  mixer.bindBusNodes('bgm', { gainNode: mockGain, filterNode: mockFilter });

  assert.equal(mixer.transitionToSnapshot('pause_muffled', 0.5, 'exponential'), true);
  mixer.update(0.25);
  const mid = mixer.getBusState('bgm');
  assert.ok(mid.lowpassHz < 20000 && mid.lowpassHz > 1000 && mid.baseGain < 0.8 && mid.baseGain > 0.45);
  mixer.update(0.3);
  assert.ok(Math.abs(mixer.getBusState('bgm').baseGain - 0.45) < 1e-4);
  assert.ok(Math.abs(mixer.getBusState('bgm').lowpassHz - 1000) < 1e-3);
  assert.equal(mixer.getSnapshotState().transitioning, false);

  mixer.transitionToSnapshot('default', 0);
  const baseBgm = mixer.getBusState('bgm').gain;
  mixer.triggerDucking('voice', { duckDb: -12, attackSec: 0.1, holdSec: 0.2, releaseSec: 0.3 });
  mixer.update(0.05);
  const atkMid = mixer.getBusState('bgm');
  assert.ok(atkMid.gain < baseBgm && atkMid.gain > baseBgm * dbToLinearGain(-12));
  mixer.update(0.06);
  const held = mixer.getBusState('bgm');
  assert.ok(Math.abs(held.duckingDb - (-12)) < 1e-6 && Math.abs(mockGain.gain.value - held.gain) < 1e-4);
  mixer.update(0.35);
  assert.ok(mixer.getBusState('bgm').gain > held.gain && mixer.getBusState('bgm').gain < baseBgm);
  mixer.update(0.4);
  assert.ok(Math.abs(mixer.getBusState('bgm').gain - baseBgm) < 1e-4);
  assert.equal(mixer.getSnapshotState().activeDuckingCount, 0);
  mixer.dispose();
});

test('D157-A3: SoundCue 变体防连重/抖动/并发与冷却 + FtAudioSourceSoaPool 零越界与遮挡联动', () => {
  const lib = createFtSoundCueLibrary({ rng: makeDeterministicRng(2026) });
  lib.registerCue('mg_shot', {
    variants: ['mg_01', 'mg_02', 'mg_03'], bus: 'combat', noRepeatLast: true,
    pitchJitter: [0.92, 1.08], volumeJitter: [0.85, 1.0], maxVoices: 3, cooldownMs: 40, defaultDurationMs: 200,
  });
  let lastIdx = -1, now = 1000;
  const pitches = new Set();
  for (let i = 0; i < 30; i += 1) {
    const r = lib.trigger('mg_shot', { nowMs: now });
    assert.equal(r.played, true);
    assert.notEqual(r.variantIndex, lastIdx, 'noRepeatLast 必须严防连续重复变体');
    assert.ok(r.pitch >= 0.92 - 1e-6 && r.pitch <= 1.08 + 1e-6 && r.volume >= 0.85 - 1e-6 && r.volume <= 1.0 + 1e-6);
    pitches.add(r.pitch.toFixed(4));
    lastIdx = r.variantIndex;
    const blockedCd = lib.trigger('mg_shot', { nowMs: now + 15 });
    assert.equal(blockedCd.played, false);
    assert.equal(blockedCd.reason, 'cooldown');
    now += 250;
  }
  assert.ok(pitches.size > 10);
  const tBase = 50000;
  for (let k = 0; k < 3; k += 1) assert.equal(lib.trigger('mg_shot', { nowMs: tBase + k * 50, durationMs: 500 }).played, true);
  assert.equal(lib.trigger('mg_shot', { nowMs: tBase + 150, durationMs: 500 }).reason, 'max_voices');
  lib.dispose();

  const pool = createFtAudioSourceSoaPool({ initialCapacity: 4 });
  assert.equal(pool.posX.buffer.byteLength % 16, 0, 'SoA 缓冲须 16 字节对齐');
  assert.equal(pool.getDenseIndex(-1), -1);
  assert.equal(pool.getDenseIndex(999999), -1);
  assert.equal(pool.getEntityId(-1), -1);
  assert.equal(pool.getEntityId(0), -1);
  assert.equal(pool.allocate(-5), -1);
  assert.equal(pool.free(999999), false);
  assert.equal(pool.getSourceView(999999), null);
  for (let i = 0; i < 10; i += 1) pool.allocate(100 + i, { x: i * 5, y: 1, z: 0, volume: 0.9 });
  assert.equal(pool.count, 10);
  assert.equal(pool.free(103), true);
  assert.equal(pool.has(103), false);
  assert.equal(pool.count, 9);
  const scratchView = {};
  assert.equal(pool.getSourceView(109, scratchView), scratchView);
  assert.equal(scratchView.x, 45);
  const occSolver = createFtAudioOcclusionSolver({ raycastFn: () => ({ hit: true, material: 'wall' }), raycastIntervalSec: 0, maxRaysPerUpdate: 16, smoothingRate: 20 });
  for (let k = 0; k < 20; k += 1) occSolver.stepSoaPool(pool, [0, 1, 0], 0.05);
  pool.computeDistanceAttenuations(0, 1, 0);
  const d5 = pool.getDenseIndex(105);
  assert.ok(pool.occlusion[d5] > 0.9 && pool.lowpassHz[d5] < 850 && (pool.flags[d5] & FT_AUDIO_SOURCE_FLAGS.OCCLUDED) !== 0);
  pool.applyOriginShift(-100, 0, 50);
  assert.equal(pool.posX[pool.getDenseIndex(100)], -100);
  occSolver.dispose();
  pool.dispose();
});

test('D157-B1: 4 轮射线悬架静止零抖动、爬坡与飞坡落地收敛(0 NaN / 0 穿地)、沙地漂移与狂风侧推', () => {
  const flatRock = (_x, _z, out) => { out.height = 0; out.nx = 0; out.ny = 1; out.nz = 0; out.surfaceType = 'canyon_rock'; return out; };
  const flatSim = createFtVehicleSuspensionSystem({ sampleTerrain: flatRock });
  const carA = flatSim.addVehicle({ position: [0, 1.0, 0] });
  for (let f = 0; f < 240; f += 1) flatSim.stepVehicles(1 / 60);
  let maxVelJitter = 0;
  const st = {};
  for (let f = 0; f < 60; f += 1) { flatSim.stepVehicles(1 / 60); flatSim.getVehicleState(carA, st); maxVelJitter = Math.max(maxVelJitter, st.speed); }
  assert.equal(st.groundedCount, 4);
  assert.ok(maxVelJitter < 1e-3, `静止平衡抖动过大: ${maxVelJitter}`);

  const rampTerrain = (_x, z, out) => {
    if (z <= -10 && z >= -30) {
      const slope = 0.18, inv = 1 / Math.hypot(0, 1, slope);
      out.height = (-10 - z) * slope; out.nx = 0; out.ny = inv; out.nz = slope * inv; out.surfaceType = 'canyon_rock';
    } else { out.height = 0; out.nx = 0; out.ny = 1; out.nz = 0; out.surfaceType = 'sand'; }
    return out;
  };
  const rampSim = createFtVehicleSuspensionSystem({ sampleTerrain: rampTerrain });
  const jumper = rampSim.addVehicle({ position: [0, 0.98, -2], velocity: [0, 0, -14] });
  rampSim.setVehicleControls(jumper, { throttle: 0.9 });
  let peakY = 0, maxAir = 0, peakShock = 0, penetrated = false, hasNaN = false;
  const gProbe = { height: 0, nx: 0, ny: 1, nz: 0, surfaceType: 'sand' };
  for (let f = 0; f < 300; f += 1) {
    rampSim.stepVehicles(1 / 60);
    rampSim.getVehicleState(jumper, st);
    if (!Number.isFinite(st.position[1]) || !Number.isFinite(st.speed)) hasNaN = true;
    if (st.position[1] < rampTerrain(st.position[0], st.position[2], gProbe).height + 0.15) penetrated = true;
    if (st.position[1] > peakY) peakY = st.position[1];
    if (st.airborneTime > maxAir) maxAir = st.airborneTime;
    if (st.landingShock > peakShock) peakShock = st.landingShock;
    if (st.position[2] < -30) rampSim.setVehicleControls(jumper, { throttle: 0, brake: 0.4 });
  }
  assert.equal(hasNaN, false);
  assert.equal(penetrated, false);
  assert.ok(peakY > 3.5 && maxAir > 0.25 && peakShock > 0.2);
  assert.equal(st.groundedCount, 4);

  const runDrift = (surf) => {
    const sim = createFtVehicleSuspensionSystem({ sampleTerrain: (_x, _z, o) => { o.height = 0; o.nx = 0; o.ny = 1; o.nz = 0; o.surfaceType = surf; return o; } });
    const v = sim.addVehicle({ position: [0, 0.97, 0], velocity: [0, 0, -16] });
    for (let f = 0; f < 10; f += 1) sim.stepVehicles(1 / 60);
    sim.setVehicleControls(v, { throttle: 0.35, steer: 0.85, handbrake: 1.0 });
    let maxSlip = 0, maxDust = 0;
    for (let f = 0; f < 70; f += 1) { sim.stepVehicles(1 / 60); sim.getVehicleState(v, st); maxSlip = Math.max(maxSlip, Math.abs(st.slipAngle)); maxDust = Math.max(maxDust, st.dustIntensity); }
    sim.dispose();
    return { maxSlip, maxDust };
  };
  const sandD = runDrift('sand'), asphaltD = runDrift('asphalt');
  assert.ok(sandD.maxSlip > 0.2 && sandD.maxSlip > asphaltD.maxSlip);
  assert.ok(sandD.maxDust > asphaltD.maxDust * 3);

  // 沙海狂风侧推（行驶态受 3200N 侧风显著偏航横移）+ 偏心爆炸冲量
  const windSim = createFtVehicleSuspensionSystem(); // 默认 sand 地面
  const calmCar = windSim.addVehicle({ position: [0, 0.98, 0], velocity: [0, 0, -12] });
  const windCar = windSim.addVehicle({ position: [20, 0.98, 0], velocity: [0, 0, -12] });
  windSim.applyWindForce(3600, 0, 0, windCar);
  for (let f = 0; f < 120; f += 1) windSim.stepVehicles(1 / 60);
  const dxCalm = windSim.getVehicleState(calmCar).position[0];
  const dxWind = windSim.getVehicleState(windCar).position[0] - 20;
  assert.ok(dxWind - dxCalm > 1.2, `沙暴狂风侧推横移不足: wind=${dxWind.toFixed(3)}m vs calm=${dxCalm.toFixed(3)}m`);

  const pre = flatSim.getVehicleState(carA);
  flatSim.applyImpulseAtPoint(carA, 3600, 2400, 0, pre.position[0], pre.position[1], pre.position[2] - 1.4);
  const post = flatSim.getVehicleState(carA);
  assert.ok(post.velocity[1] - pre.velocity[1] > 1.5 && Math.abs(post.angularVelocity[1] - pre.angularVelocity[1]) > 0.5);
  assert.equal(FT_VEHICLE_SURFACE_TYPES.sand, 0);
  assert.ok(FT_VEHICLE_SURFACE_PROFILES.sand.dustFactor > FT_VEHICLE_SURFACE_PROFILES.asphalt.dustFactor);
  flatSim.dispose(); rampSim.dispose(); windSim.dispose();
});

test('D157-B2: 32 车 × 600 帧批量步进性能达标(<0.4ms/帧)且 0 NaN + 4 轮重建零残留 + 工程红线守门', () => {
  const sim = createFtVehicleSuspensionSystem({
    capacity: 32,
    sampleTerrain: (x, z, out) => {
      out.height = Math.sin(x * 0.05) * Math.cos(z * 0.05) * 0.6;
      out.nx = -0.03 * Math.cos(x * 0.05) * Math.cos(z * 0.05);
      out.ny = 1; out.nz = 0.03 * Math.sin(x * 0.05) * Math.sin(z * 0.05); out.surfaceType = 'sand';
      return out;
    },
  });
  const ids = [];
  for (let i = 0; i < 32; i += 1) {
    const id = sim.addVehicle({ position: [(i % 8) * 6, 1.2, Math.floor(i / 8) * 8], velocity: [0, 0, -10] });
    sim.setVehicleControls(id, { throttle: 0.6, steer: ((i % 3) - 1) * 0.25 });
    ids.push(id);
  }
  sim.applyWindForce(600, 0, 0);
  for (let w = 0; w < 30; w += 1) sim.stepVehicles(1 / 60);
  const t0 = performance.now();
  for (let f = 0; f < 600; f += 1) sim.stepVehicles(1 / 60);
  const avgMs = (performance.now() - t0) / 600;
  assert.ok(avgMs < 0.4, `32 车单帧均耗应 < 0.4ms，实测 ${avgMs.toFixed(4)}ms`);
  const st = {};
  for (let i = 0; i < ids.length; i += 1) {
    sim.getVehicleState(ids[i], st);
    assert.ok(Number.isFinite(st.position[0]) && Number.isFinite(st.position[1]) && Number.isFinite(st.position[2]) && Number.isFinite(st.speed) && st.speed < 200);
  }
  sim.dispose();
  assert.equal(sim.count, 0);

  // 4 轮创建/销毁零残留
  for (let round = 0; round < 4; round += 1) {
    const p = createFtAudioSourceSoaPool();
    const v = createFtVehicleSuspensionSystem();
    p.allocate(1, { x: 1, y: 2, z: 3 }); v.addVehicle({ position: [0, 1, 0] });
    p.dispose(); v.dispose();
    assert.equal(p.count, 0); assert.equal(v.count, 0);
  }

  const budgets = [
    ['audio/FtAudioOcclusionAndReverb.js', 260],
    ['audio/FtAudioMixerSnapshots.js', 240],
    ['audio/FtSoundCueLibrary.js', 220],
    ['audio/FtAudioSourceSoaPool.js', 200],
    ['physics/FtVehicleSuspensionPhysics.js', 320],
    ['tests/Decision157AudioAndVehiclePhysics.test.mjs', 320],
  ];
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 超出行预算: ${lines} > ${maxLines}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/.test(src), false, `${rel} 存在空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 存在硬编码盘符`);
    if (!rel.startsWith('tests/')) assert.equal(/\b(?:document|window|THREE)\b/.test(src), false, `${rel} 严禁 DOM/Three 耦合`);
  }
});

// Decision171SystemsPhysicsInputAndShadowUi.test.mjs — 决策 #171 Wave 1B：KCC 角色控制器/多线程物理步进 + 跨端多手柄/输入缓冲 + v0920 阴影 4K/2K 与动静分离遥测单测（<=260L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createKccSweepFromColliders, createFtKinematicCharacterController, createFtPhysicsJobStepper, createFtVehicleSuspensionSystem } from '../physics/index.js';
import { FT_GAMEPAD_PROFILES, detectGamepadProfile, applyRadialDeadzoneCurve, createFtGamepadAndHapticsAdapter, FT_INPUT_REBIND_STORAGE_KEY, createFtInputBuffer, createFtInputRebindStore } from '../input/index.js';
import { createWorkerJobSystem } from '../foundation/worker-job-system/index.js';
import { formatShadowAtlasTelemetry } from '../examples/v0920-helper/V0920StatisticsPanel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');

test('D171-C1A: KCC 45°爬坡防下滑 vs 60°陡坡滑落 + 0.35m自动上台阶 vs 0.65m阻挡 + 移动平台速度带转', () => {
  const dt = 1 / 60;
  // 1. 45° 可攀爬斜坡（< maxSlopeDeg=48°）：上坡顺滑爬升，松手静止零下滑
  const rad45 = Math.PI / 4;
  const sweep45 = createKccSweepFromColliders([{ kind: 'slope', point: [0, 0, 0], normal: [-Math.sin(rad45), Math.cos(rad45), 0] }]);
  const kcc45 = createFtKinematicCharacterController({ position: [0, 0.03, 0], collideFn: sweep45 });
  for (let i = 0; i < 24; i += 1) kcc45.moveAndSlide([4.0, -9.8, 0], dt);
  const p45 = kcc45.getPosition();
  const gs45 = kcc45.getGroundState();
  assert.equal(gs45.isGrounded, true, '45° 斜坡应稳定贴地');
  assert.ok(Math.abs(gs45.slopeDeg - 45) < 0.5, `斜坡倾角应约 45°，实际 ${gs45.slopeDeg}`);
  assert.ok(p45[0] > 0.9 && p45[1] > 0.9, `45° 斜坡应成功爬升，实际 (${p45.map((v) => v.toFixed(2))})`);
  for (let i = 0; i < 12; i += 1) kcc45.moveAndSlide([0, -9.8, 0], dt);
  assert.ok(Math.abs(kcc45.getPosition()[1] - p45[1]) < 0.02, '45° 可站立斜坡站立静止不应下滑');

  // 2. 60° 陡坡（> 48°）：严禁向上爬升且沿坡面向下滑落
  const rad60 = Math.PI / 3;
  const startY60 = 0.8 * Math.tan(rad60) + 0.04;
  const sweep60 = createKccSweepFromColliders([{ kind: 'slope', point: [0, 0, 0], normal: [-Math.sin(rad60), Math.cos(rad60), 0] }]);
  const kcc60 = createFtKinematicCharacterController({ position: [0.8, startY60, 0], collideFn: sweep60 });
  for (let i = 0; i < 20; i += 1) kcc60.moveAndSlide([4.0, -9.8, 0], dt);
  const p60 = kcc60.getPosition();
  const gs60 = kcc60.getGroundState();
  assert.equal(gs60.isGrounded, false, '60° 陡坡不得判定为可站立 grounded');
  assert.ok(p60[1] < startY60 - 0.12 && p60[0] < 0.8, `60° 陡坡应阻止上坡并向下滑落，实际 (${p60.map((v) => v.toFixed(2))})`);

  // 3. 0.35m 台阶自动上台阶 vs 0.65m 高障严格阻挡
  const floor = { kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0] };
  const sweepLow = createKccSweepFromColliders([floor, { kind: 'box', min: [1.0, 0, -2], max: [3.0, 0.35, 2] }]);
  const kccLow = createFtKinematicCharacterController({ position: [0.45, 0.02, 0], stepHeight: 0.42, collideFn: sweepLow });
  let sawStepping = false;
  for (let i = 0; i < 22; i += 1) {
    const g = kccLow.moveAndSlide([4.0, -4.0, 0], dt);
    if (g.isStepping) sawStepping = true;
  }
  assert.equal(sawStepping, true, '0.35m 台阶应触发 isStepping=true 自动上台阶');
  assert.ok(kccLow.getPosition()[1] >= 0.35 && kccLow.getPosition()[0] > 0.9, `应稳定登上 0.35m 台阶，实际 ${kccLow.getPosition()}`);

  const sweepHigh = createKccSweepFromColliders([floor, { kind: 'box', min: [1.0, 0, -2], max: [3.0, 0.65, 2] }]);
  const kccHigh = createFtKinematicCharacterController({ position: [0.45, 0.02, 0], stepHeight: 0.42, collideFn: sweepHigh });
  for (let i = 0; i < 22; i += 1) kccHigh.moveAndSlide([4.0, -4.0, 0], dt);
  assert.ok(kccHigh.getPosition()[1] < 0.08 && kccHigh.getPosition()[0] < 0.72, `0.65m 高台应被阻挡，实际 ${kccHigh.getPosition()}`);

  // 4. 移动平台线速度与绕 Y 角速度带转继承
  const plat = {
    kind: 'box', min: [-12, -1, -12], max: [12, 0, 12],
    platformId: 'elevator_alpha', platformVelocity: [3.0, 0, -1.5], platformAngularVelY: Math.PI / 2, platformPivot: [0, 0, 0],
  };
  const kccPlat = createFtKinematicCharacterController({ position: [2.0, 0.02, 0], collideFn: createKccSweepFromColliders([plat]) });
  kccPlat.moveAndSlide([0, -2.0, 0], dt); // 首帧贴地识别平台
  const pBefore = kccPlat.getPosition();
  for (let i = 0; i < 15; i += 1) kccPlat.moveAndSlide([0, -2.0, 0], dt);
  const pAfter = kccPlat.getPosition();
  assert.equal(kccPlat.getGroundState().platformId, 'elevator_alpha');
  assert.ok(pAfter[0] - pBefore[0] > 0.5 && Math.abs(pAfter[2] - pBefore[2]) > 0.1, `角色应继承平台线速度+角速度位移，Δ=(${(pAfter[0] - pBefore[0]).toFixed(2)}, ${(pAfter[2] - pBefore[2]).toFixed(2)})`);
});

test('D171-C1B: FtPhysicsJobStepper 32 实体固定步长同步与 WorkerJobSystem 异步分块批步进一致', async () => {
  const flatSweep = createKccSweepFromColliders([{ kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0] }]);
  const makeSquad = () => Array.from({ length: 32 }, (_, i) => createFtKinematicCharacterController({ position: [i * 2, 0.02, 0], collideFn: flatSweep }));
  const squadSync = makeSquad();
  const squadAsync = makeSquad();
  const vehicles = createFtVehicleSuspensionSystem({ sampleTerrain: (_x, _z, o) => { o.height = 0; o.nx = 0; o.ny = 1; o.nz = 0; o.surfaceType = 'asphalt'; return o; } });
  vehicles.addVehicle({ position: [0, 1.0, 0] });

  const syncStepper = createFtPhysicsJobStepper({ fixedDt: 1 / 60, maxSubSteps: 4, defaultChunkSize: 8 });
  syncStepper.addTask('kcc_32', { entities: squadSync, chunkSize: 8, stepEntity: (kcc, idx, dt) => kcc.moveAndSlide([2.4, -4.0, (idx % 3) * 0.5], dt) });
  syncStepper.addTask('vehicles', { getCount: () => 1, stepAll: (dt) => vehicles.stepVehicles(dt) });

  const workerSys = createWorkerJobSystem({ maxWorkers: 2, lazyStart: true });
  const asyncStepper = createFtPhysicsJobStepper({ fixedDt: 1 / 60, maxSubSteps: 4, defaultChunkSize: 8, workerJobSystem: workerSys });
  asyncStepper.addTask('kcc_32', { entities: squadAsync, chunkSize: 8, stepEntity: (kcc, idx, dt) => kcc.moveAndSlide([2.4, -4.0, (idx % 3) * 0.5], dt) });

  const rSync = syncStepper.stepSync(1 / 30); // 精确 2 子步 × 32 实体
  const rAsync = await asyncStepper.stepAsync(1 / 30);
  assert.equal(rSync.subSteps, 2);
  assert.equal(rAsync.subSteps, 2);
  assert.equal(rAsync.mode, 'worker_async');
  assert.equal(rAsync.processedEntities, 64);
  assert.ok(asyncStepper.getStats().workerDispatches >= 8, '32 实体分 8 块 × 2 子步应触发 >=8 次作业分派');
  assert.equal(asyncStepper.getStats().mainFallbacks, 0, 'WorkerJobSystem 正常派发时不应退回 catch 分支');
  for (let i = 0; i < 32; i += 1) {
    assert.ok(Math.abs(squadSync[i].getPosition()[0] - squadAsync[i].getPosition()[0]) < 1e-6, `实体 #${i} 同步与异步步进必须逐帧一致`);
  }
  syncStepper.dispose(); asyncStepper.dispose(); vehicles.dispose(); workerSys.dispose();
});

test('D171-C2A: 多手柄轮廓识别、径向死区幂次曲线、4 手柄轮询与震动安全降级', async () => {
  assert.equal(detectGamepadProfile('Valve Steam Deck Controller (Vendor: 28de)'), FT_GAMEPAD_PROFILES.STEAMDECK);
  assert.equal(detectGamepadProfile('Sony DualSense Wireless Controller (054c)'), FT_GAMEPAD_PROFILES.DUALSENSE);
  assert.equal(detectGamepadProfile('Xbox Wireless Controller (XInput 045e)'), FT_GAMEPAD_PROFILES.XBOX);

  // 径向死区与幂次响应曲线
  const inside = applyRadialDeadzoneCurve(0.08, 0.06, 0.14, 1.65, [0, 0]);
  assert.deepEqual(inside, [0, 0], '死区内部必须清零防漂移');
  const mid = applyRadialDeadzoneCurve(0.57, 0, 0.14, 1.65, [0, 0]);
  assert.ok(mid[0] > 0.25 && mid[0] < 0.5, `幂次曲线中段应柔和压低便于细瞄，实际 ${mid[0]}`);
  const full = applyRadialDeadzoneCurve(1.0, 0, 0.14, 1.65, [0, 0]);
  assert.ok(Math.abs(full[0] - 1.0) < 1e-6, '满偏须精确抵达 1.0');

  const rumbleCalls = [];
  let southDown = true;
  const mockPads = () => [
    {
      connected: true, id: 'Valve Steam Deck Controller',
      axes: [0.05, -0.05, 0.85, 0.0],
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0 ? southDown : false, value: i === 7 ? 0.82 : (i === 0 && southDown ? 1 : 0) })),
      vibrationActuator: { playEffect: async (t, opts) => { rumbleCalls.push({ t, opts }); } },
    },
    { connected: true, id: 'Sony DualSense Controller', axes: [0, 0, 0, 0], buttons: [] },
    null, null,
  ];
  const adapter = createFtGamepadAndHapticsAdapter({ getGamepads: mockPads });
  adapter.poll();
  assert.equal(adapter.getConnectedCount(), 2);
  assert.equal(adapter.getPadState(0).profile, FT_GAMEPAD_PROFILES.STEAMDECK);
  assert.equal(adapter.getGlyphMap(1).south, 'Cross');
  assert.deepEqual(adapter.getPadState(0).leftStick, [0, 0]);
  assert.ok(adapter.getPadState(0).rightStick[0] > 0.5 && adapter.getPadState(0).rt > 0.7);
  assert.equal(adapter.wasButtonJustPressed(0, 'south'), true);
  southDown = false;
  adapter.poll();
  assert.equal(adapter.getPadState(0).justReleased[0], 1);

  const hOk = await adapter.playHaptics(0, { durationMs: 140, weakMagnitude: 0.35, strongMagnitude: 0.75 });
  assert.equal(hOk.played, true); assert.equal(rumbleCalls.length, 1);
  const hFallback = await adapter.playHaptics(1, { durationMs: 100, weakMagnitude: 0.5, strongMagnitude: 0.5 });
  assert.equal(hFallback.played, false); assert.equal(hFallback.reason, 'no_actuator');
  adapter.dispose();
});

test('D171-C2B: FtInputBuffer 150ms 缓冲消费/过期丢弃 + CoyoteTime + 长按双击 + 改键冲突与持久化往返', () => {
  const buf = createFtInputBuffer({ defaultWindowMs: 150, coyoteTimeMs: 120, holdThresholdMs: 300, doubleTapWindowMs: 240 });
  buf.press('roll', 1000);
  assert.equal(buf.hasBuffered('roll', 1120), true);
  assert.equal(buf.consume('roll', 1120), true, '150ms 窗口内应成功消费翻滚缓冲');
  assert.equal(buf.consume('roll', 1125), false, '同一输入缓冲不得被重复消费');

  buf.press('attackLight', 2000);
  assert.equal(buf.hasBuffered('attackLight', 2165), false, '超过 150ms 窗口必须过期丢弃');
  assert.equal(buf.consume('attackLight', 2165), false);

  // 土狼时间 120ms
  buf.notifyGrounded(true, 3000);
  buf.notifyGrounded(false, 3010);
  assert.equal(buf.canCoyoteJump(3110), true);
  assert.equal(buf.consumeCoyoteJump(3110), true);
  assert.equal(buf.canCoyoteJump(3115), false, '土狼跳消费一次后即失效');
  buf.notifyGrounded(true, 3200);
  buf.notifyGrounded(false, 3210);
  assert.equal(buf.canCoyoteJump(3340), false, '离地超过 120ms 不得再触发土狼跳');

  // 长按与双击
  buf.press('skill1', 4000);
  assert.equal(buf.isHolding('skill1', 4320), true);
  assert.equal(buf.release('skill1', 4350).wasHold, true);
  buf.press('sprint', 5000);
  const dbl = buf.press('sprint', 5160);
  assert.equal(dbl.isDoubleTap, true);
  assert.equal(buf.consumeDoubleTap('sprint', 5200), true);

  // 改键冲突交换 + localStorage 持久化往返
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const store1 = createFtInputRebindStore({ storage });
  const rSwap = store1.rebind('jump', 'keyboard', 'KeyE', { swapOnConflict: true });
  assert.equal(rSwap.ok, true);
  assert.equal(rSwap.swapped, true);
  assert.equal(rSwap.conflictWith, 'interact');
  assert.equal(store1.getBinding('jump', 'keyboard'), 'KeyE');
  assert.equal(store1.getBinding('interact', 'keyboard'), 'Space');
  assert.equal(store1.rebind('roll', 'keyboard', 'KeyE', { swapOnConflict: false }).ok, false);
  assert.ok(mem.has(FT_INPUT_REBIND_STORAGE_KEY));

  const store2 = createFtInputRebindStore({ storage });
  assert.equal(store2.getBinding('jump', 'keyboard'), 'KeyE', '新实例应从 localStorage 准确恢复改键表');
  assert.equal(store2.getBinding('interact', 'keyboard'), 'Space');
  store2.resetAll();
  assert.equal(store2.getBinding('jump', 'keyboard'), 'Space');
});

test('D171-C3/C4: v0920 阴影 4K/2K 控件、动静分离遥测格式化与全量卫生红线', () => {
  assert.equal(
    formatShadowAtlasTelemetry({ effectiveResolution: 4096, deviceMaxTex2D: 8192, staticCacheHits: 19, staticRedraws: 1, dynamicOverlayDraws: 4 }),
    'Shadow Atlas 4096² (设备上限 8192) · 静态命中 95% · 静重绘 1 / 动叠加 4'
  );
  assert.equal(
    formatShadowAtlasTelemetry({ effectiveResolution: 2048, deviceMaxTex2D: 4096, staticCacheHits: 12, staticRedraws: 0, dynamicOverlayDraws: 3 }),
    'Shadow Atlas 2048² (设备上限 4096) · 静态命中 100% · 静重绘 0 / 动叠加 3'
  );
  assert.equal(
    formatShadowAtlasTelemetry({ atlasSize: 4096, usedTiles: 28, totalCapacity: 64, dirShadowCount: 4, localShadowCount: 6 }),
    '4 平行光 + 6 局部光 Atlas 4096² (28/64)'
  );

  const html = fs.readFileSync(V0920_PATH, 'utf8');
  const hudHtml = html.slice(html.indexOf('<div id="hud">'), html.indexOf('<script type="module">'));
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRe.test(hudHtml), false, 'v0920 #hud 不得引入任何 Emoji');
  for (const sym of [
    'btn-shadow-atlas-auto', 'btn-shadow-atlas-4k', 'btn-shadow-atlas-2k',
    'btn-shadow-static-split', 'btn-shadow-dyn-caster',
    'setShadowAtlasResolution', 'setShadowStaticDynamicSplit', 'setDynamicShadowCasters',
  ]) {
    assert.ok(html.includes(sym), `v0920 必须接线 ${sym}`);
  }

  const budgets = [
    ['physics/FtKinematicCharacterController.js', 320],
    ['physics/FtPhysicsJobStepper.js', 240],
    ['input/FtGamepadAndHapticsAdapter.js', 240],
    ['input/FtInputBufferAndRebindStore.js', 240],
    ['examples/v0920-helper/V0920StatisticsPanel.js', 240],
    ['tests/Decision171SystemsPhysicsInputAndShadowUi.test.mjs', 260],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 行数 ${lines} 超出上限 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${rel} 不得含动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${rel} 不得含 Windows 盘符`);
    if (rel !== 'examples/v0920-helper/V0920StatisticsPanel.js' && rel !== 'tests/Decision171SystemsPhysicsInputAndShadowUi.test.mjs') {
      assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
    }
  }
});

// PhaseN1N2Ue5LocomotionCameraFeel.test.mjs — 决策 #80 Phase N1+N2（FTEngine v0.5.8.0）专项回归单测：
//   TC-FEEL-01: tactical_lyra <-> souls_weighty 100 次 0ms 无损热切 + JSON 序列化往返 + feel.Preset/Status/Export 指令
//   TC-FEEL-02: 精简 CMC 三分离(groundFriction/maxAcceleration/brakingDeceleration) + 180° Pivot + dt<=0.05s + 空中 airControlFactor 不套地面摩擦 + 让权战斗
//   TC-FEEL-03: 连续 6 级 25cm 台阶 Step-Up visualMeshOffsetY 平滑抗抖 + [-0.45,+0.45]m 硬限幅 + 瞬移/大落差即时归零
//   TC-FEEL-04: CameraAxisLagSolver 分轴阻尼 + 旋转 0ms 直通 + maxLagDistM 硬限幅 + teleportSnapDistM=4m 瞬移防飞屏 + resetLagToTarget + ±100m 漂移 0 飞屏
//   TC-FEEL-05: CameraModeBlendStack 5 态 Cubic 平滑混合 + Pitch 俯仰曲线单调平滑 + SoulsCameraRig 零破坏并轨
//   TC-FEEL-06: CameraSphereColliderComponent 避障非对称回弹（遇墙 <=0.03s 0穿面，离墙按 preset 0.28~0.36s 柔和回弹）
//   TC-FEEL-10: 全核 1,000 帧 0 GC + FeelTuningInspectorPanel 4 轮 +0/+0 + WebBundlePackager --release 0 B 物理剥离 + v0.5.8.0 规模/空catch/PM-FEEL#1 审计

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FEEL_PRESET_IDS,
  LOCOMOTION_ORIENT_MODES,
  createLocomotionFeelPresetStore,
  createCharacterLocomotionFeelKernel,
} from '../animation/index.js';
import {
  UE5_CAMERA_MODES,
  createCameraAxisLagSolver,
  createCameraModeBlendStack,
  createSoulsCameraRig,
} from '../world/camera/index.js';
import { COLLISION_LAYERS, createAabbShape, createPhysicsWorld } from '../physics/index.js';
import { createFtConsoleCommandRouter } from '../profiler/FtConsoleCommandRouter.js';
import { createFeelTuningInspectorPanel } from '../editor/FeelTuningInspectorPanel.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { packageReleaseWebBundle } from '@ft/common/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '@ft/common/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDomEnv(isRelease = false) {
  let activeListeners = 0;
  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      type: '', min: '', max: '', step: '', value: '', textContent: '', innerHTML: '',
      style: {}, children: [], parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(ch) { ch.parentNode = el; el.children.push(ch); return ch; },
      removeChild(ch) { const i = el.children.indexOf(ch); if (i >= 0) el.children.splice(i, 1); ch.parentNode = null; return ch; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        const set = listeners.get(type);
        if (!set.has(fn)) { set.add(fn); activeListeners += 1; }
      },
      removeEventListener(type, fn) {
        const set = listeners.get(type);
        if (set && set.delete(fn)) activeListeners -= 1;
      },
      dispatch(type, ev = {}) {
        const set = listeners.get(type);
        if (set) for (const fn of set) fn(ev);
      },
    };
    return el;
  }
  const body = makeEl('body');
  return {
    body,
    docObj: { body, createElement: (t) => makeEl(t) },
    winObj: { __FT_RELEASE_BUNDLE__: isRelease },
    getActiveListeners: () => activeListeners,
  };
}

test('TC-FEEL-01: 双预设 100 次 0ms 无损热切 + JSON 序列化往返 + feel.Preset/Status/Export 指令', () => {
  const store = createLocomotionFeelPresetStore(FEEL_PRESET_IDS.TACTICAL_LYRA);
  const kernel = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });

  // 建立非零移动速度与朝向
  for (let i = 0; i < 20; i += 1) kernel.step({ moveWorldX: 0.6, moveWorldZ: 0.8, isGrounded: true }, 1 / 60);
  const vxBefore = kernel.out.velX;
  const vzBefore = kernel.out.velZ;
  const yawBefore = kernel.out.facingYawRad;
  assert.ok(kernel.out.horizontalSpeed > 2.0);

  // 100 次双预设往返热切，速度与朝向零重置突变
  for (let i = 0; i < 100; i += 1) {
    const id = i % 2 === 0 ? FEEL_PRESET_IDS.SOULS_WEIGHTY : FEEL_PRESET_IDS.TACTICAL_LYRA;
    const p = store.setPreset(id);
    kernel.setPreset(p);
    assert.equal(kernel.out.velX, vxBefore);
    assert.equal(kernel.out.velZ, vzBefore);
    assert.equal(kernel.out.facingYawRad, yawBefore);
  }

  // 自定义参数 JSON 导出导入往返无损
  store.patchParams({ maxAcceleration: 19.5, camHorizLagSpeed: 11.2, maxLagDistM: 0.42 });
  const exported = store.exportJson();
  const store2 = createLocomotionFeelPresetStore(FEEL_PRESET_IDS.SOULS_WEIGHTY);
  store2.importJson(exported);
  assert.equal(store2.getActivePreset().maxAcceleration, 19.5);
  assert.equal(store2.getActivePreset().camHorizLagSpeed, 11.2);
  assert.equal(store2.getActivePreset().maxLagDistM, 0.42);

  // 控制台 feel.Preset / feel.Status / feel.Export 直连
  const rig = createSoulsCameraRig({ enableUe5Feel: true, feelPreset: store.getActivePreset() });
  const router = createFtConsoleCommandRouter({ feelPresetStore: store, locomotionKernel: kernel, cameraRig: rig });
  const rSouls = router.exec('feel.Preset souls');
  assert.equal(rSouls.ok, true);
  assert.equal(store.getPresetId(), FEEL_PRESET_IDS.SOULS_WEIGHTY);
  assert.equal(kernel.getPreset().presetId, FEEL_PRESET_IDS.SOULS_WEIGHTY);
  assert.equal(rig.getFeelState().modeStack.presetId, FEEL_PRESET_IDS.SOULS_WEIGHTY);
  assert.equal(router.exec('feel.Status').ok, true);
  const rExp = router.exec('feel.Export');
  assert.equal(rExp.ok, true);
  assert.ok(rExp.value.includes('souls_weighty'));
  rig.dispose();
});

test('TC-FEEL-02: CMC 三分离加速/摩擦/制动 + 180° Pivot + dt<=0.05s + 空中 airControlFactor + 战斗让权', () => {
  const kLyra = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });
  const kSouls = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY });

  // 1) 同帧步进起步：Lyra 起步显著快于 Souls
  for (let i = 0; i < 8; i += 1) {
    kLyra.step({ moveWorldZ: -1, isGrounded: true }, 1 / 60);
    kSouls.step({ moveWorldZ: -1, isGrounded: true }, 1 / 60);
  }
  assert.ok(kLyra.out.horizontalSpeed > kSouls.out.horizontalSpeed + 0.8, 'Lyra 起步必须明显快于 Souls');

  // 2) 满速奔跑后松手制动：predictedStopDistanceMeters 严格匹配 v^2 / (2*a) 且 Souls 刹步更长
  for (let i = 0; i < 40; i += 1) {
    kLyra.step({ moveWorldZ: -1, isGrounded: true }, 1 / 60);
    kSouls.step({ moveWorldZ: -1, isGrounded: true }, 1 / 60);
  }
  const vSouls = kSouls.out.horizontalSpeed;
  const expectedStop = (vSouls * vSouls) / (2 * kSouls.getPreset().brakingDeceleration);
  assert.ok(Math.abs(kSouls.out.predictedStopDistanceMeters - expectedStop) < 1e-4);
  assert.ok(kSouls.out.predictedStopDistanceMeters > kLyra.out.predictedStopDistanceMeters);

  // 3) 180° 反向急停折返触发 Pivot 窗
  const piv = kSouls.step({ moveWorldZ: 1, isGrounded: true }, 1 / 60);
  assert.equal(piv.pivotActive, true, '>=135° 反向输入必须触发 180° Pivot 窗');
  assert.equal(piv.locomotionEvent, 'pivot');

  // 4) PM-FEEL #3.1：dt 严格钳制 <= 0.05s（传入 3.5s 切标签页尖峰绝不炸飞速度）
  const kClamp = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });
  const clampedOut = kClamp.step({ moveWorldZ: -1, isGrounded: true }, 3.5);
  assert.equal(clampedOut.dtClampedSec, 0.05);
  assert.ok(clampedOut.horizontalSpeed <= 1.5, '切标签页 3.5s 尖峰必须按 dt<=0.05s 钳制');

  // 5) PM-FEEL #3.2：空中 (isGrounded=false) 绝不套用地面摩擦或制动，无输入时保持水平惯性
  const kAir = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });
  kAir.setState({ velX: 0, velZ: -5.0 });
  const airOut1 = kAir.step({ moveWorldX: 0, moveWorldZ: 0, isGrounded: false }, 1 / 60);
  assert.equal(airOut1.velZ, -5.0, '空中无输入不得施加地面 brakingDeceleration');
  const airOut2 = kAir.step({ moveWorldX: 1, moveWorldZ: 0, isGrounded: false }, 1 / 60);
  assert.ok(airOut2.velX > 0 && airOut2.velX < 0.25, '空中应仅按 airControlFactor 轻量微调');

  // 6) PM-FEEL #3.3：战斗/翻滚让权门控 & 锁怪 strafe 朝向解耦
  const yieldOut = kAir.step({ externalOverrideActive: true, externalVelX: 2.2, externalVelZ: -7.5, isGrounded: true }, 1 / 60);
  assert.equal(yieldOut.yieldedToCombat, true);
  assert.equal(yieldOut.velZ, -7.5);
  const strafeOut = kAir.step({ moveWorldX: 1, moveWorldZ: 0, strafeLockOrAim: true, aimYawRad: 0, isGrounded: true }, 1 / 60);
  assert.equal(strafeOut.orientMode, LOCOMOTION_ORIENT_MODES.STRAFE_LOCK_OR_AIM);
});

test('TC-FEEL-03: 连续 6 级 25cm 台阶 Step-Up visualMeshOffsetY 平滑抗抖 + [-0.45,+0.45]m 限幅 + 瞬移/大落差归零', () => {
  const k = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY });
  let physY = 0;
  let prevVisualY = 0;
  let maxSingleFrameVisualJump = 0;

  // 模拟连续迈上 6 级 0.25m 台阶（每 10 帧上一级）
  for (let stepIdx = 0; stepIdx < 6; stepIdx += 1) {
    physY += 0.25;
    let out = k.step({ moveWorldZ: -1, stepDeltaY: 0.25, isGrounded: true }, 1 / 60);
    let visY = physY + out.visualMeshOffsetY;
    maxSingleFrameVisualJump = Math.max(maxSingleFrameVisualJump, Math.abs(visY - prevVisualY));
    prevVisualY = visY;
    assert.ok(Math.abs(out.visualMeshOffsetY) <= 0.45 + 1e-6, 'visualMeshOffsetY 必须硬限幅 [-0.45,+0.45]m');
    for (let f = 0; f < 9; f += 1) {
      out = k.step({ moveWorldZ: -1, stepDeltaY: 0, isGrounded: true }, 1 / 60);
      visY = physY + out.visualMeshOffsetY;
      maxSingleFrameVisualJump = Math.max(maxSingleFrameVisualJump, Math.abs(visY - prevVisualY));
      prevVisualY = visY;
    }
  }
  assert.ok(maxSingleFrameVisualJump <= 0.055, `单帧视觉高度跃变 ${maxSingleFrameVisualJump.toFixed(4)}m 必须足够平滑`);

  // 停步收敛后 visualMeshOffsetY 平稳归零
  for (let f = 0; f < 50; f += 1) k.step({ isGrounded: true }, 1 / 60);
  assert.ok(Math.abs(k.out.visualMeshOffsetY) < 0.005);

  // 瞬移或高空大落差 (>0.65m) 必须即时归零防穿地
  k.step({ stepDeltaY: 0.30, isGrounded: true }, 1 / 60);
  assert.ok(Math.abs(k.out.visualMeshOffsetY) > 0.1);
  const resetByDrop = k.step({ stepDeltaY: -1.8, isGrounded: true }, 1 / 60);
  assert.equal(resetByDrop.visualMeshOffsetY, 0, '高空大落差必须即时归零 visualMeshOffsetY');

  k.step({ stepDeltaY: 0.30, isGrounded: true }, 1 / 60);
  const resetByTp = k.step({ teleported: true, isGrounded: true }, 1 / 60);
  assert.equal(resetByTp.visualMeshOffsetY, 0, '瞬移/重生必须即时归零 visualMeshOffsetY');
});

test('TC-FEEL-04: 分轴相机 Lag + 0ms 旋转跟手 + maxLagDistM 限幅 + 4m 瞬移防飞屏 + ±100m 漂移零误差', () => {
  const lag = createCameraAxisLagSolver({ camHorizLagSpeed: 9.5, camVertLagSpeed: 8.0, maxLagDistM: 0.45, teleportSnapDistM: 4.0 });
  lag.resetLagToTarget(0, 1.0, 0);

  // 1) 高速冲刺推进：水平滞后严格 <= maxLagDistM，且 rotationLagApplied 永远为 false
  for (let i = 1; i <= 20; i += 1) {
    const out = lag.step(0, 1.0 + (i % 2 === 0 ? 0.25 : 0), -i * 0.65, 1 / 60, false);
    assert.equal(out.rotationLagApplied, false);
    assert.ok(out.horizLagOffsetMeters <= 0.45 + 1e-5, `水平滞后 ${out.horizLagOffsetMeters}m 超过 maxLagDistM`);
  }

  // 2) PM-FEEL #2：单帧位移 > 4.0m 自动瞬移重置防飞屏
  const tpOut = lag.step(50.0, 2.0, -80.0, 1 / 60, false);
  assert.equal(tpOut.snappedByTeleport, true, '单帧位移 >4m 必须自动重置滞后点防飞屏');
  assert.equal(tpOut.x, 50.0);
  assert.equal(tpOut.z, -80.0);
  assert.equal(tpOut.horizLagOffsetMeters, 0);

  // 3) ±100m 大世界原点漂移同步平移不触发飞屏
  lag.step(50.2, 2.0, -80.2, 1 / 60, false);
  const beforeX = lag.out.x;
  lag.applyOriginShift(-100, 0, 100);
  assert.ok(Math.abs(lag.out.x - (beforeX - 100)) < 1e-6);
  const postShift = lag.step(-49.6, 2.0, 19.6, 1 / 60, false);
  assert.equal(postShift.snappedByTeleport, false, '原点漂移后不得误判传送');
});

test('TC-FEEL-05 & TC-FEEL-06: CameraMode 5 态权重混合 + 俯仰曲线 + SoulsCameraRig 0ms旋转直通 + 非对称避障回弹', () => {
  const stack = createCameraModeBlendStack({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });

  // 1) 探索 -> 冲刺 -> 越肩瞄准 平滑权重过渡（0 跳变）
  let prevFov = stack.step({ deltaSeconds: 1 / 60, desiredMode: UE5_CAMERA_MODES.EXPLORATION }).fovDeltaDegrees;
  stack.setMode(UE5_CAMERA_MODES.SPRINT, { blendDurationSec: 0.20 });
  for (let i = 0; i < 12; i += 1) {
    const o = stack.step({ deltaSeconds: 1 / 60, desiredMode: UE5_CAMERA_MODES.SPRINT });
    assert.ok(o.fovDeltaDegrees >= prevFov - 1e-5, '探索->冲刺 FOV 应单调平滑增大');
    prevFov = o.fovDeltaDegrees;
  }
  assert.ok(Math.abs(prevFov - 5.5) < 0.05);

  const aimOut = stack.step({ deltaSeconds: 0.05, desiredMode: UE5_CAMERA_MODES.AIM_OVER_SHOULDER, instant: true });
  assert.ok(aimOut.fovDeltaDegrees < -8 && aimOut.shoulderOffsetX > 0.4);

  // 2) 俯仰驱动曲线：仰视高大 Boss 压枢轴延臂，俯视抬枢轴（零 GC 同引用先取值再下一步）
  const upOut = stack.step({ deltaSeconds: 1 / 60, desiredMode: UE5_CAMERA_MODES.EXPLORATION, pitchRad: -0.65, instant: true });
  const upArm = upOut.pitchArmDeltaMeters;
  const upPivot = upOut.pitchPivotOffsetY;
  assert.ok(upArm > 0.2 && upPivot < -0.08, '仰视 Boss 应延臂压枢轴');
  const downOut = stack.step({ deltaSeconds: 1 / 60, desiredMode: UE5_CAMERA_MODES.EXPLORATION, pitchRad: 0.70, instant: true });
  assert.ok(downOut.pitchPivotOffsetY > 0.06, '俯视战场应微抬枢轴');

  // 3) SoulsCameraRig 并轨：鼠标旋转同帧 0ms 瞬响 + 避障遇墙瞬收/离墙柔和回弹
  const pw = createPhysicsWorld();
  pw.addStaticCollider({
    id: 'test_wall',
    shape: createAabbShape({ x: -4, y: 0, z: 2.1 }, { x: 4, y: 3.5, z: 2.7 }),
    layer: COLLISION_LAYERS.CAMERA_COLLISION,
    userData: { isStructuralWall: true },
  });
  const rig = createSoulsCameraRig({ physicsWorld: pw, enableUe5Feel: true, feelPreset: FEEL_PRESET_IDS.SOULS_WEIGHTY });
  rig.setOrbitAngles(0, 0.2, true);
  const p0 = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 }, instant: true });
  const fwdX0 = p0.forwardXZ.x;
  rig.rotateByDelta(0.45, 0);
  const p1 = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.ok(Math.abs(p1.forwardXZ.x - fwdX0) > 0.25, '相机旋转必须 0ms 同帧瞬响绝不滞后');

  // 遇墙 0 穿面极速缩臂，离开遮挡后按 penetrationOutSec 柔和缓吐（绝不 1 帧弹回全长）
  rig.setOrbitAngles(Math.PI, 0.05, true);
  const hitPose = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.equal(hitPose.isWallBlocked, true);
  assert.ok(hitPose.currentDistance < 2.25, '撞墙必须立即缩至安全点 0 穿面');

  rig.setOrbitAngles(0, 0.05, true);
  const recover1 = rig.update({ deltaSeconds: 1 / 60, targetPosition: { x: 0, y: 0, z: 0 } });
  assert.ok(recover1.currentDistance < hitPose.desiredDistance - 0.5, '离墙首帧不得瞬间弹回全长，必须非对称柔和回弹');
  rig.dispose();
});

test('TC-FEEL-10: 全核 1,000 帧 0 GC + FeelTuningInspectorPanel 4轮+0/+0 + --release 0 B 剥离 + v0.5.8.0 红线审计', async () => {
  // 1) 三大运行期核心稳态 1,000 帧零 GC 复用同一 out 引用
  const kernel = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });
  const lag = createCameraAxisLagSolver();
  const stack = createCameraModeBlendStack();
  const kRef = kernel.out, lRef = lag.out, sRef = stack.out;
  for (let i = 0; i < 1000; i += 1) {
    assert.strictEqual(kernel.step({ moveWorldX: 0.4, moveWorldZ: -0.8, isGrounded: true }, 1 / 60), kRef);
    assert.strictEqual(lag.step(i * 0.05, 1.2, -i * 0.05, 1 / 60), lRef);
    assert.strictEqual(stack.step({ deltaSeconds: 1 / 60, pitchRad: -0.1 }), sRef);
  }

  // 2) FeelTuningInspectorPanel 发布态禁止挂载 + 开发态 4 轮 mount/dispose 严格 +0/+0
  const relEnv = createMockDomEnv(true);
  const relPanel = createFeelTuningInspectorPanel({ documentObj: relEnv.docObj, windowObj: relEnv.winObj });
  assert.equal(relPanel.mount(relEnv.body), false, '发布态 __FT_RELEASE_BUNDLE__ 严禁挂载调参面板');

  const devEnv = createMockDomEnv(false);
  for (let round = 0; round < 4; round += 1) {
    const panel = createFeelTuningInspectorPanel({ documentObj: devEnv.docObj, windowObj: devEnv.winObj });
    assert.equal(panel.mount(devEnv.body), true);
    assert.equal(devEnv.body.children.length, 1);
    assert.ok(devEnv.getActiveListeners() > 0);
    panel.dispose();
    assert.equal(devEnv.body.children.length, 0);
    assert.equal(devEnv.getActiveListeners(), 0, `第 ${round + 1} 轮 dispose 后事件监听必须归 0`);
  }

  // 3) 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 --release 物理剥离 FeelTuningInspectorPanel === 0 B
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0580-rel-'));
  try {
    const srcRoot = path.join(tmpProj, 'project');
    const outDir = path.join(tmpProj, 'dist-web');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'animation', 'locomotion-feel'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), "export const ok = true;\n");
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'FeelTuningInspectorPanel.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'FeelTuningInspectorPanel.js'),
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'animation', 'locomotion-feel', 'LocomotionFeelPresets.js'),
      path.join(srcRoot, 'FTEngine', 'animation', 'locomotion-feel', 'LocomotionFeelPresets.js'),
    );
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outDir,
      shellConfig: {
        projectId: 'v0580-feel-strip-check',
        productName: 'FTEngine v0.5.8.0',
        version: '0.5.8.0',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
      includeSharedAssets: false,
    });
    const leaked = fs.existsSync(path.join(outDir, 'FTEngine', 'editor', 'FeelTuningInspectorPanel.js'));
    assert.equal(leaked, false, '正式包 --release 必须将 FeelTuningInspectorPanel.js 物理剥离至 0 B');
    const audit = auditReleaseBundle({ bundleDirectory: outDir });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 必须 PASS: ${JSON.stringify(audit.errors || [])}`);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }

  // 4) 版本号、规模红线、0 空 catch 与设计案 v1.1/v1.2 + PM-FEEL #1 合规审计
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:5\.[8-9]|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const designDocPath = fs.existsSync(path.join(ENGINE_ROOT, 'docs', 'animation', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md'))
    ? path.join(ENGINE_ROOT, 'docs', 'animation', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md')
    : path.join(WORKSPACE_ROOT, 'SimpleFileBrain', 'EngineDev', 'animation', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md');
  const designDoc = fs.readFileSync(designDocPath, 'utf8');
  assert.ok(designDoc.includes('[PHASE N1+N2 IMPLEMENTED]'));
  assert.ok(designDoc.includes('PM-FEEL #1'));

  const limits = [
    ['animation/locomotion-feel/LocomotionFeelPresets.js', 200],
    ['animation/locomotion-feel/CharacterLocomotionFeelKernel.js', 280],
    ['world/camera/CameraAxisLagMath.js', 180],
    ['world/camera/CameraModeBlendStack.js', 250],
    ['world/camera/SoulsCameraRig.js', 490],
    ['editor/FeelTuningInspectorPanel.js', 280],
    ['profiler/FtConsoleCommandRouter.js', 330],
  ];
  for (const [rel, maxLines] of limits) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= maxLines, `${rel} 行数 ${lc} 超出红线 ${maxLines}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
  }
});

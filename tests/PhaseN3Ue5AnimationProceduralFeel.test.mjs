// PhaseN3Ue5AnimationProceduralFeel.test.mjs — 决策 #81 Wave 1B（FTEngine v0.5.9.0 · Phase N3）专项回归单测：
//   TC-FEEL-07: 速率匹配 PlayRate ∈ [0.65,1.45] + 急停距离匹配（脚底累计滑步误差 <= 0.03m）
//   TC-FEEL-08: 弯道 Lean 临界阻尼平滑限幅（8.5°/12.0°）无抖动 + Turn-In-Place 触发/归零/起步0ms退出 + Stride/Orientation Warping
//   TC-FEEL-09: 主角 30° 斜坡 Two-Bone Foot IK 贴地误差 <= 0.015m + 骨盆下沉 + applyHeroProceduralFeelToRig + 群怪 enableProceduralFootIk=false 严格 0 IK / 0 射线
//   TC-FEEL-10: 全核 1,000 帧 0 GC + 升级后 FeelTuningInspectorPanel 4轮+0/+0 + --release 0 B 物理剥离 + v0.5.9.0 文档归仓单一真源与红线审计

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FEEL_PRESET_IDS,
  createCharacterLocomotionFeelKernel,
  createLocomotionProceduralFeelSolver,
  applyHeroProceduralFeelToRig,
} from '../animation/index.js';
import { createFeelTuningInspectorPanel } from '../editor/FeelTuningInspectorPanel.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { packageReleaseWebBundle } from '@ft/common/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '@ft/common/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function createMockDomEnv() {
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
  return { body, docObj: { body, createElement: (t) => makeEl(t) }, winObj: { __FT_RELEASE_BUNDLE__: false }, getActiveListeners: () => activeListeners };
}

test('TC-FEEL-07: 速率匹配 PlayRate ∈ [0.65,1.45] + 急停距离匹配单调收敛与刹停滑步误差 <= 0.03m', () => {
  const kernel = createCharacterLocomotionFeelKernel({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY });
  const solver = createLocomotionProceduralFeelSolver({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY });

  // 1) 移动阶段加速至满速，验证 playRate 严守 [0.65, 1.45] 且随地速精准匹配
  for (let i = 0; i < 35; i += 1) {
    const loc = kernel.step({ moveWorldZ: -1, isGrounded: true }, 1 / 60);
    const out = solver.step({ locomotionOut: loc }, 1 / 60);
    assert.ok(out.playRate >= 0.65 - 1e-6 && out.playRate <= 1.45 + 1e-6);
  }
  assert.ok(Math.abs(solver.out.playRate - 1.0) < 0.08, '满跑速时 playRate 应精准收敛至 ~1.0');

  // 2) 松手刹停：验证 Stop 距离匹配单调递增至 1.0，累计脚底滑动误差 <= 0.03m
  let prevStopT = -1;
  let totalSlideErr = 0;
  let stopFrames = 0;
  for (let i = 0; i < 40; i += 1) {
    const loc = kernel.step({ moveWorldZ: 0, isGrounded: true }, 1 / 60);
    const out = solver.step({ locomotionOut: loc }, 1 / 60);
    if (out.distanceMatchActive) {
      stopFrames += 1;
      assert.ok(out.stopMatchNormalizedTime >= prevStopT - 1e-5, 'Stop 距离匹配进度必须单调递增');
      prevStopT = out.stopMatchNormalizedTime;
      totalSlideErr += out.footSlideErrorMeters;
    }
  }
  assert.ok(stopFrames >= 10, 'Souls 预设刹停应持续多帧触发距离匹配');
  assert.ok(totalSlideErr <= 0.03, `刹停累计脚底滑步误差 ${totalSlideErr.toFixed(4)}m 必须 <= 0.03m`);
});

test('TC-FEEL-08: 弯道 Lean 限幅不抖 + Turn-In-Place 触发与平滑归零 + Stride & Orientation Warping', () => {
  const solver = createLocomotionProceduralFeelSolver({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA });
  const maxLyraRad = (8.5 * Math.PI) / 180;

  // 1) 高速弯道持续右转：leanRollRad 平滑增大且严格受 ±8.5° 硬限幅不震荡
  let prevAbsLean = 0;
  for (let i = 0; i < 20; i += 1) {
    const out = solver.step({
      horizontalSpeed: 7.2,
      speedRatio: 1.24,
      yawAngularVelocityRadSec: 3.5,
      moveAngleRad: 0.42, // 斜向走位
      isGrounded: true,
      locomotionEvent: 'sprint',
    }, 1 / 60);
    assert.ok(Math.abs(out.leanRollRad) <= maxLyraRad + 1e-4, 'Lyra 弯道 Lean 必须严守 <= 8.5°');
    assert.ok(Math.abs(out.leanRollRad) >= prevAbsLean - 1e-4, '临界阻尼弯道倾身应平滑无回弹抖动');
    prevAbsLean = Math.abs(out.leanRollRad);
  }
  assert.ok(prevAbsLean > 0.08, '高速弯道必须产生清晰可见的压弯倾角');

  // 验证 Stride 与 ±30° Orientation Warping
  const slowOut = solver.step({ horizontalSpeed: 1.2, speedRatio: 0.2, moveAngleRad: 0.45, isGrounded: true, locomotionEvent: 'walk' }, 1 / 60);
  assert.ok(slowOut.strideScale >= 0.45 && slowOut.strideScale < 0.75, '慢走应缩小步幅而非滑稽慢放');
  assert.ok(Math.abs(slowOut.orientationWarpPelvisRad) <= (30 * Math.PI) / 180 + 1e-5);
  assert.ok(Math.abs(slowOut.orientationWarpPelvisRad) > 0.2);

  // 2) 原地转身（Turn-In-Place）：站立且相机偏航超过 60° 触发 turn_left_90 并平滑归零，起步 0ms 瞬退
  solver.reset();
  const tipTrig = solver.step({
    horizontalSpeed: 0,
    isGrounded: true,
    locomotionEvent: 'idle',
    characterYawRad: 0,
    cameraYawRad: (75 * Math.PI) / 180,
  }, 1 / 60);
  assert.equal(tipTrig.turnInPlaceEvent, 'turn_left_90');
  assert.equal(tipTrig.turnInPlaceActive, true);
  assert.ok(Math.abs(tipTrig.rootYawOffsetRad) > 0.5);

  for (let i = 0; i < 45; i += 1) {
    solver.step({ horizontalSpeed: 0, isGrounded: true, locomotionEvent: 'idle', characterYawRad: (75 * Math.PI) / 180, cameraYawRad: (75 * Math.PI) / 180 }, 1 / 60);
  }
  assert.ok(Math.abs(solver.out.rootYawOffsetRad) < 0.02, '原地转身根偏航偏移必须平滑归零');

  // 触发右转后立刻起步 -> 0ms 瞬清 rootYawOffsetRad
  solver.step({ horizontalSpeed: 0, isGrounded: true, locomotionEvent: 'idle', characterYawRad: 0, cameraYawRad: (-75 * Math.PI) / 180 }, 1 / 60);
  assert.equal(solver.out.turnInPlaceEvent, 'turn_right_90');
  const moveCancel = solver.step({ horizontalSpeed: 3.0, isGrounded: true, locomotionEvent: 'run', characterYawRad: 0, cameraYawRad: (-75 * Math.PI) / 180 }, 1 / 60);
  assert.equal(moveCancel.rootYawOffsetRad, 0, '起步移动必须 0ms 立即退出原地转身');
});

test('TC-FEEL-09: 主角 30° 斜坡 Two-Bone Foot IK 贴地误差 <= 0.015m + 骨盆下沉 + 群怪 enableProceduralFootIk=false 严格 0 IK / 0 射线', () => {
  // 30° 斜坡高度函数：z 越小坡越高
  const tan30 = Math.tan((30 * Math.PI) / 180);
  let sampleCalls = 0;
  const rampSampler = (_x, z) => {
    sampleCalls += 1;
    return Math.max(0, (2.0 - z) * tan30);
  };

  // 1) 主角启用 Foot IK：站立于 30° 斜坡，左脚靠前(+0.26m高坡)、右脚靠后(-0.26m低坡)
  const heroSolver = createLocomotionProceduralFeelSolver({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY, enableProceduralFootIk: true });
  const baseZ = 1.0;
  const baseY = (2.0 - baseZ) * tan30;
  const heroOut = heroSolver.step({
    horizontalSpeed: 0,
    isGrounded: true,
    actorX: 0,
    actorY: baseY,
    actorZ: baseZ,
    characterYawRad: Math.PI, // 面向 -Z（上坡）
    leftFootForwardOffsetM: 0.26,
    rightFootForwardOffsetM: -0.26,
    groundHeightSampler: rampSampler,
    instant: true,
  }, 1 / 60);

  assert.equal(heroOut.footIk.ikActive, true);
  assert.equal(heroOut.footIk.ikSolvedCountThisFrame, 2);
  assert.ok(heroOut.footIk.pelvisDropY < -0.10, `30° 斜坡骨盆必须同步下沉，实测 ${heroOut.footIk.pelvisDropY.toFixed(4)}m`);
  assert.ok(heroOut.footIk.maxContactErrorMeters <= 0.015, `30° 斜坡双脚 IK 贴地误差 ${heroOut.footIk.maxContactErrorMeters.toFixed(5)}m 必须 <= 0.015m`);
  assert.ok(heroOut.footIk.leftFoot.kneeAngle > heroOut.footIk.rightFoot.kneeAngle, '上坡脚膝盖弯曲角必须大于下坡脚');

  // 验证 applyHeroProceduralFeelToRig 便捷薄适配器正确写入 50 骨骨架
  const mockBones = {
    hips: { position: { y: 0.94 } },
    pelvis: { rotation: { y: 0 } },
    spine: { rotation: { x: 0, y: 0, z: 0 } },
    leftUpLeg: { rotation: { x: 0 } }, leftLeg: { rotation: { x: 0 } }, leftFoot: { rotation: { x: 0 } },
    rightUpLeg: { rotation: { x: 0 } }, rightLeg: { rotation: { x: 0 } }, rightFoot: { rotation: { x: 0 } },
  };
  assert.equal(applyHeroProceduralFeelToRig(mockBones, heroOut, 0.94), true);
  assert.ok(mockBones.hips.position.y < 0.86);
  assert.ok(mockBones.leftLeg.rotation.x > 0);

  // 2) 群怪（enableProceduralFootIk: false）连续 100 帧：严格 0 射线采样、0 IK 求解调用！
  sampleCalls = 0;
  const crowdSolver = createLocomotionProceduralFeelSolver({ presetId: FEEL_PRESET_IDS.TACTICAL_LYRA, enableProceduralFootIk: false });
  for (let i = 0; i < 100; i += 1) {
    const co = crowdSolver.step({
      horizontalSpeed: 4.5,
      isGrounded: true,
      actorX: 0, actorY: baseY, actorZ: baseZ,
      groundHeightSampler: rampSampler,
    }, 1 / 60);
    assert.equal(co.footIk.ikActive, false);
    assert.equal(co.footIk.ikSolvedCountThisFrame, 0);
    assert.equal(co.footIk.groundSampleCountThisFrame, 0);
  }
  assert.equal(sampleCalls, 0, '群怪 enableProceduralFootIk=false 必须严格 0 次地面高度采样调用');
});

test('TC-FEEL-10 (Phase N3): 全核 1,000 帧 0 GC + 面板 4轮+0/+0 + --release 0 B 剥离 + v0.5.9.0 文档归仓单一真源与红线审计', async () => {
  // 1) 1,000 帧稳态零 GC 复用同一 out 与 footIk 引用
  const solver = createLocomotionProceduralFeelSolver({ presetId: FEEL_PRESET_IDS.SOULS_WEIGHTY, enableProceduralFootIk: true });
  const outRef = solver.out;
  const ikRef = solver.out.footIk;
  const flatSampler = () => 0;
  for (let i = 0; i < 1000; i += 1) {
    const r = solver.step({ horizontalSpeed: 4.0, yawAngularVelocityRadSec: 1.5, isGrounded: true, groundHeightSampler: flatSampler }, 1 / 60);
    assert.strictEqual(r, outRef);
    assert.strictEqual(r.footIk, ikRef);
  }

  // 2) 升级后的 FeelTuningInspectorPanel（含 Lean/TurnIP/FootIK 按钮）4 轮 mount/dispose 严格 +0/+0
  const env = createMockDomEnv();
  for (let round = 0; round < 4; round += 1) {
    const panel = createFeelTuningInspectorPanel({ documentObj: env.docObj, windowObj: env.winObj, proceduralFeelSolver: solver });
    assert.equal(panel.mount(env.body), true);
    assert.equal(env.body.children.length, 1);
    assert.ok(env.getActiveListeners() > 0);
    panel.dispose();
    assert.equal(env.body.children.length, 0);
    assert.equal(env.getActiveListeners(), 0, `第 ${round + 1} 轮 dispose 后事件监听必须归 0`);
  }

  // 3) 跨仓只读 WebBundlePackager + ReleaseBundleAuditor 实证 --release 物理剥离 FeelTuningInspectorPanel === 0 B
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-v0590-rel-'));
  try {
    const srcRoot = path.join(tmpProj, 'project');
    const outDir = path.join(tmpProj, 'dist-web');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'animation', 'locomotion-feel'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>');
    fs.writeFileSync(path.join(srcRoot, 'main.js'), 'export const ok = true;\n');
    fs.copyFileSync(path.join(ENGINE_ROOT, 'editor', 'FeelTuningInspectorPanel.js'), path.join(srcRoot, 'FTEngine', 'editor', 'FeelTuningInspectorPanel.js'));
    fs.copyFileSync(path.join(ENGINE_ROOT, 'animation', 'locomotion-feel', 'LocomotionProceduralFeelSolver.js'), path.join(srcRoot, 'FTEngine', 'animation', 'locomotion-feel', 'LocomotionProceduralFeelSolver.js'));
    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outDir,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: path.join(WORKSPACE_ROOT, 'FTCommonTools'),
      shellConfig: { projectId: 'v0590-feel-strip-check', productName: 'FTEngine v0.5.9.0', version: '0.5.9.0', runtimeEntries: ['index.html', 'main.js', 'FTEngine'] },
      includeSharedAssets: false,
    });
    assert.equal(fs.existsSync(path.join(outDir, 'FTEngine', 'editor', 'FeelTuningInspectorPanel.js')), false);
    const audit = auditReleaseBundle({ bundleDirectory: outDir });
    assert.equal(audit.passed, true);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }

  // 4) 版本号、设计案随码归仓单一真源（原档已迁 .trash/）、规模红线与 0 空 catch 审计
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:5\.9|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const archivedDocPath = path.join(ENGINE_ROOT, 'docs', 'animation', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md');
  const oldProposalPath = path.join(WORKSPACE_ROOT, 'SimpleFileBrain', 'EngineDev', 'animation', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md');
  const trashBackupPath = path.join(WORKSPACE_ROOT, 'SimpleFileBrain', '.trash', '2026-12-16_feel_ue5_design', 'UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md');
  assert.equal(fs.existsSync(archivedDocPath), true, '设计案必须已随码归仓至 FTEngine/docs/animation/');
  assert.equal(fs.existsSync(oldProposalPath), false, '严禁保留双份正文拷贝债，原档必须软备移出 EngineDev/');
  assert.equal(fs.existsSync(trashBackupPath), true, '原档必须零物理删除软备至 SimpleFileBrain/.trash/2026-12-16_feel_ue5_design/');
  assert.ok(fs.readFileSync(archivedDocPath, 'utf8').includes('[v1.2 IMPLEMENTED]'));

  const limits = [
    ['animation/locomotion-feel/HeroTwoBoneFootIkSolver.js', 200],
    ['animation/locomotion-feel/LocomotionProceduralFeelSolver.js', 280],
    ['editor/FeelTuningInspectorPanel.js', 280],
  ];
  for (const [rel, maxLines] of limits) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= maxLines, `${rel} 行数 ${lc} 超出红线 ${maxLines}L`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch {}`);
  }
});

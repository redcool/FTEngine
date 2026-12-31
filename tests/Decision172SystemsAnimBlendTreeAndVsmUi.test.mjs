// Decision172SystemsAnimBlendTreeAndVsmUi.test.mjs — 决策 #172 Wave 1B：1D/2D BlendTree + 分层蒙版/事件帧/RootMotion + v0920 UE5 VSM 切换与遥测单测（<=260L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_BLEND_TREE_2D_MODES,
  createFtBlendTreeOutSlot,
  createFtBlendTree1D,
  createFtBlendTree2D,
  FT_LAYER_BLEND_MODES,
  createFtAnimLayerMask,
  createFtAnimNotifyTrack,
  extractRootMotionDelta,
} from '../animation/state-machine/index.js';
import { createKccSweepFromColliders, createFtKinematicCharacterController } from '../physics/index.js';
import {
  createV0920StatisticsPanel,
  formatShadowAtlasTelemetry,
  formatVsmTelemetry,
} from '../examples/v0920-helper/V0920StatisticsPanel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const V0920_PATH = path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html');

test('D172-C1A: 1D/2D BlendTree 权重严格归一化 (<1e-5)、SyncGroup 相位对齐与八向极坐标 360° 连续性', () => {
  // 1. 1D BlendTree: Idle(0) -> Walk(1.5) -> Run(4.5) -> Sprint(7.5)
  const loco1D = createFtBlendTree1D({
    parameterName: 'speed',
    syncGroup: true,
    samples: [
      { clip: 'Idle', threshold: 0.0, duration: 2.0 },
      { clip: 'Walk', threshold: 1.5, duration: 1.0 },
      { clip: 'Run', threshold: 4.5, duration: 0.7 },
      { clip: 'Sprint', threshold: 7.5, duration: 0.5 },
    ],
  });
  const out1D = createFtBlendTreeOutSlot(4);
  for (let speed = -0.5; speed <= 8.5; speed += 0.35) {
    loco1D.evaluate(speed, 1 / 60, out1D);
    let sum = 0;
    for (let i = 0; i < out1D.sampleCount; i += 1) {
      assert.ok(Number.isFinite(out1D.weights[i]) && out1D.weights[i] >= 0);
      sum += out1D.weights[i];
    }
    assert.ok(Math.abs(sum - 1.0) < 1e-5, `1D 速率=${speed} 权重和偏离 1.0: ${sum}`);
  }
  loco1D.resetPhase(0);
  loco1D.evaluate(3.0, 0.425, out1D); // 精准 50% Walk(1.0s) + 50% Run(0.7s) -> 有效周期 0.85s -> 相位 0.5
  assert.ok(Math.abs(out1D.weights[1] - 0.5) < 1e-5 && Math.abs(out1D.weights[2] - 0.5) < 1e-5);
  assert.ok(Math.abs(out1D.syncPhase - 0.5) < 1e-4, `SyncGroup 归一化相位应为 0.5，实际 ${out1D.syncPhase}`);

  // 2. 2D FreeformDirectional: 锁敌八向横移 + 原点 Idle
  const d = Math.SQRT1_2;
  const strafe2D = createFtBlendTree2D({
    mode: FT_BLEND_TREE_2D_MODES.FREEFORM_DIRECTIONAL,
    samples: [
      { clip: 'Idle', x: 0, y: 0, duration: 1.6 },
      { clip: 'Fwd', x: 0, y: 1, duration: 0.8 },
      { clip: 'FwdR', x: d, y: d, duration: 0.8 },
      { clip: 'Right', x: 1, y: 0, duration: 0.85 },
      { clip: 'BackR', x: d, y: -d, duration: 0.9 },
      { clip: 'Back', x: 0, y: -1, duration: 0.9 },
      { clip: 'BackL', x: -d, y: -d, duration: 0.9 },
      { clip: 'Left', x: -1, y: 0, duration: 0.85 },
      { clip: 'FwdL', x: -d, y: d, duration: 0.8 },
    ],
  });
  const out2D = createFtBlendTreeOutSlot(9);
  const prevW = new Float32Array(9);
  let maxStepJump = 0;
  for (let step = 0; step <= 72; step += 1) {
    const angle = -Math.PI + (step / 72) * Math.PI * 2;
    strafe2D.evaluate(Math.cos(angle), Math.sin(angle), 1 / 60, out2D);
    let sum = 0;
    for (let i = 0; i < out2D.sampleCount; i += 1) {
      assert.ok(Number.isFinite(out2D.weights[i]) && out2D.weights[i] >= 0);
      sum += out2D.weights[i];
      if (step > 0) maxStepJump = Math.max(maxStepJump, Math.abs(out2D.weights[i] - prevW[i]));
      prevW[i] = out2D.weights[i];
    }
    assert.ok(Math.abs(sum - 1.0) < 1e-5, `2D 极坐标权重和偏离 1.0: ${sum}`);
  }
  assert.ok(maxStepJump < 0.22, `360° 极坐标跨 ±π 须连续平滑，最大步跳=${maxStepJump.toFixed(3)}`);
  strafe2D.evaluate(0, 0, 0, out2D);
  assert.ok(Math.abs(out2D.weights[0] - 1.0) < 1e-5, '原点应 100% 命中 Idle');

  // 3. 2D FreeformCartesian 反距离平方渐变权重
  const cart2D = createFtBlendTree2D({
    mode: FT_BLEND_TREE_2D_MODES.FREEFORM_CARTESIAN,
    samples: [{ clip: 'A', x: 0, y: 0 }, { clip: 'B', x: 2, y: 0 }, { clip: 'C', x: 0, y: 2 }],
  });
  const outCart = createFtBlendTreeOutSlot(3);
  cart2D.evaluate(0.5, 0.5, 0, outCart);
  assert.ok(Math.abs((outCart.weights[0] + outCart.weights[1] + outCart.weights[2]) - 1.0) < 1e-5);
  assert.ok(outCart.weights[0] > outCart.weights[1] && Math.abs(outCart.weights[1] - outCart.weights[2]) < 1e-5);
});

test('D172-C1B: FtAnimLayerMask 上下半身分层蒙版(Override/Additive) + AnimNotify 循环回绕 0 漏发', () => {
  const bones = ['Hips', 'ThighL', 'ThighR', 'Spine', 'Chest', 'ArmL', 'ArmR', 'Head'];
  const parents = [-1, 0, 0, 0, 3, 4, 4, 4];
  const upperMask = createFtAnimLayerMask({
    boneNames: bones, parentIndices: parents, includePatterns: ['Spine'], excludePatterns: ['Head'],
  });
  assert.equal(upperMask.getBoneWeight(0), 0); // Hips
  assert.equal(upperMask.getBoneWeight(1), 0); // ThighL
  assert.equal(upperMask.getBoneWeight(3), 1); // Spine
  assert.equal(upperMask.getBoneWeight(5), 1); // ArmL 继承 Spine
  assert.equal(upperMask.getBoneWeight(7), 0); // Head 被排除

  const basePose = new Float32Array([10, 20, 30, 40, 50, 60, 70, 80]);
  const reloadPose = new Float32Array([99, 99, 99, 100, 110, 120, 130, 99]);
  const outOverride = new Float32Array(8);
  upperMask.blendPoseArrays(basePose, reloadPose, { layerWeight: 1.0, mode: FT_LAYER_BLEND_MODES.OVERRIDE, outPose: outOverride });
  assert.deepEqual(Array.from(outOverride), [10, 20, 30, 100, 110, 120, 130, 80]);

  const recoilAdditive = new Float32Array([5, 5, 5, 4, 6, 8, 8, 5]);
  const outAdd = new Float32Array(8);
  upperMask.blendPoseArrays(basePose, recoilAdditive, { layerWeight: 0.5, mode: FT_LAYER_BLEND_MODES.ADDITIVE, outPose: outAdd });
  assert.deepEqual(Array.from(outAdd), [10, 20, 30, 42, 53, 64, 74, 80]);

  // 精准事件轨：瞬时 Notify + 跨循环回绕区间 NotifyState 0 漏发 + 高速跨窗补触发
  const notifyLog = [];
  const stateLog = [];
  const track = createFtAnimNotifyTrack({
    notifies: [{ name: 'step_start', time: 0.0 }, { name: 'foot_L', time: 0.5 }, { name: 'foot_R', time: 0.97 }],
    notifyStates: [
      { id: 'hitbox', name: 'SwordHitbox', startTime: 0.94, endTime: 0.05 },
      { id: 'parry', name: 'ParryWindow', startTime: 0.93, endTime: 0.98 },
    ],
  });
  const cb = {
    onNotify: (n) => notifyLog.push(n.name),
    onStateBegin: (s) => stateLog.push(`begin:${s.name}`),
    onStateTick: (s) => stateLog.push(`tick:${s.name}`),
    onStateEnd: (s) => stateLog.push(`end:${s.name}`),
  };
  track.evaluate(0.10, 0.55, cb);
  track.evaluate(0.55, 0.92, cb);
  // 跨循环回绕 0.92 -> 0.03：精准命中 foot_R(0.97) 与 step_start(0.0)，扫过 ParryWindow[0.93,0.98]，并进入跨边界 SwordHitbox[0.94,0.05]！
  const wrapRes = track.evaluate(0.92, 0.03, { ...cb, looping: true });
  assert.equal(wrapRes.wrapped, true);
  assert.equal(track.isStateActive('hitbox'), true);
  track.evaluate(0.03, 0.12, cb);
  assert.equal(track.isStateActive('hitbox'), false);
  assert.deepEqual(notifyLog, ['foot_L', 'foot_R', 'step_start']);
  assert.deepEqual(stateLog, ['begin:SwordHitbox', 'tick:SwordHitbox', 'begin:ParryWindow', 'tick:ParryWindow', 'end:ParryWindow', 'end:SwordHitbox']);
});

test('D172-C1C: extractRootMotionDelta 循环首尾跨帧零跳变 + 偏航角回绕 + 直驱 KCC', () => {
  const deltaOut = { dx: 0, dy: 0, dz: 0, dYaw: 0, wrapped: false };
  const loopStart = { position: [0, 0, 0], yaw: 0 };
  const loopEnd = { position: [0, 0, 1.5], yaw: 0.4 };

  extractRootMotionDelta({ position: [0, 0, 1.44], yaw: 0.36 }, { position: [0, 0, 0.06], yaw: 0.04 }, {
    loopStartSample: loopStart, loopEndSample: loopEnd, wrapped: true, outDelta: deltaOut,
  });
  assert.equal(deltaOut.wrapped, true);
  assert.ok(Math.abs(deltaOut.dz - 0.12) < 1e-6, `跨循环根位移应为 +0.12m 防倒吸，实际 ${deltaOut.dz}`);
  assert.ok(Math.abs(deltaOut.dYaw - 0.08) < 1e-6, `跨循环偏航角增量应为 +0.08rad，实际 ${deltaOut.dYaw}`);

  // 跨 ±π 偏航角最短弧增量（+175° -> -175° 应为 +10° 而非 -350°）
  extractRootMotionDelta({ position: [0, 0, 0], yaw: (175 * Math.PI) / 180 }, { position: [0, 0, 0], yaw: (-175 * Math.PI) / 180 }, { outDelta: deltaOut });
  assert.ok(Math.abs(deltaOut.dYaw - (10 * Math.PI) / 180) < 1e-5);

  // 直接把提取的 RootMotion 喂给 KCC 推进角色
  const kcc = createFtKinematicCharacterController({
    position: [0, 0.02, 0],
    collideFn: createKccSweepFromColliders([{ kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0] }]),
  });
  const dt = 1 / 60;
  extractRootMotionDelta({ position: [0, 0, 1.44], yaw: 0 }, { position: [0, 0, 0.06], yaw: 0 }, {
    loopStartSample: loopStart, loopEndSample: loopEnd, wrapped: true, outDelta: deltaOut,
  });
  kcc.moveAndSlide([deltaOut.dx / dt, -2.0, deltaOut.dz / dt], dt);
  assert.ok(Math.abs(kcc.getPosition()[2] - 0.12) < 1e-4);
});

test('D172-C2/C3: v0920 UE5 VSM 切换控件、页表可视化、Statistics 遥测格式化与全量卫生红线', () => {
  assert.equal(
    formatVsmTelemetry({ virtualResolution: 16384, physicalPoolResolution: 4096, cacheHitRatePct: 94.6, renderedPagesThisFrame: 18, totalPhysicalPages: 1024, dynamicDirtyPages: 3 }),
    'UE5 VSM 16K² · 池 4096² · 命中率 94.6% · 本帧绘 18/1024 页 (动脏 3)'
  );
  assert.equal(
    formatVsmTelemetry({ virtualResolution: 16384, physicalPoolResolution: 2048, cacheHitRatePct: 88.0, renderedPagesThisFrame: 6, totalPhysicalPages: 256, dynamicDirtyPages: 1 }),
    'UE5 VSM 16K² · 池 2048² · 命中率 88.0% · 本帧绘 6/256 页 (动脏 1)'
  );
  assert.equal(formatShadowAtlasTelemetry(null), 'CSM 3级联');

  // Statistics 面板在 Adaptive Atlas 与 UE5 VSM 间无缝切换遥测展示
  const byId = new Map();
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(), _id: '', className: '', textContent: '', title: '', style: {}, dataset: {}, children: [], parentNode: null,
      get id() { return this._id; }, set id(v) { this._id = String(v); if (v) byId.set(this._id, this); },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)) },
      setAttribute() {}, appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      append(...a) { for (const c of a) this.appendChild(c); },
      remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } },
      addEventListener() {}, removeEventListener() {},
    };
    return el;
  };
  const doc = { head: makeEl('head'), body: makeEl('body'), createElement: makeEl, getElementById: (id) => byId.get(id) || null };
  const panel = createV0920StatisticsPanel({ doc, parent: doc.body, initiallyOpen: true });
  panel.updateMetrics({
    shadowMode: 'vsm_virtual',
    vsmStats: { enabled: true, virtualResolution: 16384, physicalPoolResolution: 4096, cacheHitRatePct: 96.2, renderedPagesThisFrame: 12, totalPhysicalPages: 1024, dynamicDirtyPages: 2 },
  });
  assert.equal(doc.getElementById('st-shadow-atlas').textContent, 'UE5 VSM 16K² · 池 4096² · 命中率 96.2% · 本帧绘 12/1024 页 (动脏 2)');
  panel.dispose();

  const html = fs.readFileSync(V0920_PATH, 'utf8');
  const hudHtml = html.slice(html.indexOf('<div id="hud">'), html.indexOf('<script type="module">'));
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRe.test(hudHtml), false, 'v0920 #hud 不得引入任何 Emoji');
  for (const sym of [
    'btn-shadow-mode-atlas', 'btn-shadow-mode-vsm', 'btn-vsm-debug-overlay',
    'setShadowMode', 'setVsmPhysicalPoolResolution', 'setVsmDebugOverlay', 'vsmStats',
  ]) {
    assert.ok(html.includes(sym), `v0920 必须接线 ${sym}`);
  }

  const budgets = [
    ['animation/state-machine/FtBlendTree.js', 260],
    ['animation/state-machine/FtAnimLayerMaskAndNotifies.js', 280],
    ['examples/v0920-helper/V0920StatisticsPanel.js', 240],
    ['tests/Decision172SystemsAnimBlendTreeAndVsmUi.test.mjs', 260],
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
    if (rel.startsWith('animation/')) assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
  }
});

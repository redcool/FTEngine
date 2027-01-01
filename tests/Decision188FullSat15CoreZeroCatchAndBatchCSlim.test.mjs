// Decision188FullSat15CoreZeroCatchAndBatchCSlim.test.mjs — 决策 #188 Wave 1B 专项单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtRigidBodyStackingSolver } from '../physics/FtRigidBodyStackingSolver.js';
import { buildRotMatrix, generateBoxBoxManifold } from '../physics/FtRigidContactManifold.js';
import { createAssetStreamingScheduler } from '../core/AssetStreamingScheduler.js';
import { createReducedMotionPolicy } from '../core/DeviceDispatchTools.js';
import { loadAndRecoverFromStorage } from '../core/SchemaMigration.js';
import { createPrefabRegistry } from '../world/prefab-assembly/PrefabRegistry.js';
import { createStoryRunner, STORY_RUNNER_STATES } from '../world/story-runtime/StoryRunner.js';
import { createBinarySnapshotCodec, createNetSnapshotInterpolator } from '../network/NetSnapshotInterpolator.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTestObb(pos, quat, halfExtents = [0.5, 0.5, 0.5]) {
  const b = {
    id: 'obb',
    pos: new Float64Array(pos),
    quat: new Float64Array(quat),
    halfExtents: new Float64Array(halfExtents),
    R: new Float64Array(9),
  };
  buildRotMatrix(b.quat, b.R);
  return b;
}

test('D188-01: Full 15-axis OBB SAT (6 face + 9 edge-edge) 45-deg edge impact & 10-box tower zero regression', () => {
  const s8 = Math.sin(Math.PI / 8), c8 = Math.cos(Math.PI / 8);
  const quatZ45 = [0, 0, s8, c8];
  const quatX45 = [s8, 0, 0, c8];

  // 1. 纯 9 轴边-边分离判定：6 面轴全部重叠 (+0.328m)，仅交叉轴 A2×B0=(0,1,0) 识别出 0.036m 真分离
  const sepA = makeTestObb([0, 0, 0], quatZ45);
  const sepB = makeTestObb([0, 1.45, 0], quatX45);
  assert.equal(generateBoxBoxManifold(sepA, sepB, 0.002), null, 'Edge-edge cross axis must detect separation when 6 face axes overlap');

  // 2. 纯 45° 棱角穿透：穿透深度 1.41421 - 1.36 = 0.05421m，精确命中边-边轴 #12 (A2×B0)
  const hitB = makeTestObb([0, 1.36, 0], quatX45);
  const manifold = generateBoxBoxManifold(sepA, hitB, 0.002);
  assert.ok(manifold, 'Expected edge-edge contact manifold');
  assert.equal(manifold.contactType, 'edge_edge');
  assert.equal(manifold.satAxisIndex, 12);
  assert.ok(Math.abs(manifold.normal[1] - 1) < 1e-6);
  assert.ok(Math.abs(manifold.contacts[0].depth - (Math.SQRT2 - 1.36)) < 1e-4);

  // 3. 动力求解：偏心 45° 棱对棱相撞产生真实分离与角速度翻转
  const edgeSolver = createFtRigidBodyStackingSolver({ groundY: -10, gravity: [0, -9.81, 0], solverIterations: 16 });
  edgeSolver.addBoxBody({ id: 'anvil', position: [0, 1.0, 0], quaternion: quatZ45, halfExtents: [0.5, 0.5, 0.5], isStatic: true });
  edgeSolver.addBoxBody({ id: 'tilted', position: [0.22, 2.38, 0.18], quaternion: quatX45, halfExtents: [0.5, 0.5, 0.5], mass: 1.0 });
  let maxAngSpeed = 0;
  for (let f = 0; f < 45; f += 1) {
    edgeSolver.step(1 / 60);
    const st = edgeSolver.getBodyState('tilted');
    assert.ok(st.position.every(Number.isFinite) && st.quaternion.every(Number.isFinite));
    maxAngSpeed = Math.max(maxAngSpeed, Math.hypot(...st.angularVelocity));
  }
  assert.ok(maxAngSpeed > 0.25, `Off-center 45-deg edge collision must induce angular spin, got ${maxAngSpeed}`);
  edgeSolver.dispose();

  // 4. 10 层刚体塔 180 帧零回归（稳叠自动休眠 + 顶箱下沉 < 0.02m）
  const stackSolver = createFtRigidBodyStackingSolver({ groundY: 0, solverIterations: 20 });
  for (let i = 0; i < 10; i += 1) stackSolver.addBoxBody({ id: `box_${i}`, position: [0, 0.5 + i, 0], mass: 1.0 });
  for (let f = 0; f < 180; f += 1) stackSolver.step(1 / 60);
  const snap = stackSolver.getStatsSnapshot();
  assert.equal(snap.sleepingBodyCount, 10);
  assert.ok(Math.abs(9.5 - stackSolver.getBodyState('box_9').position[1]) < 0.02);
  stackSolver.dispose();
});

test('D188-02: Zero empty catch across core/ & all non-graphics domains with R8 error observability', async () => {
  // 1. AssetStreamingScheduler dispose 异常显式记账
  const sched = createAssetStreamingScheduler({ noCommercialMode: true, maxCacheBytes: 1024 });
  await sched.requestAsset({
    assetId: 'com_fail',
    url: 'SharedAssets/fail.glb',
    proceduralFallbackFactory: () => ({ dispose() { throw new Error('boom_dispose'); } }),
  });
  sched.dispose();
  assert.equal(sched.getDiagnostics().disposeErrorCount, 1);
  assert.match(sched.getDiagnostics().lastDisposeError, /boom_dispose/);

  // 2. DeviceDispatchTools 监听器异常显式记账
  const policy = createReducedMotionPolicy({ prefersReducedMotion: false });
  policy.onChange(() => { throw new Error('listener_boom'); });
  policy.setEnabled(true);
  assert.equal(policy.getDiagnostics().listenerErrorCount, 1);
  assert.match(policy.getDiagnostics().lastListenerError, /listener_boom/);
  policy.dispose();

  // 3. SchemaMigration 损坏备份写盘失败记入 result.issues
  const mockStorage = {
    getItem: () => '{broken_json',
    setItem: () => { throw new Error('quota_exceeded'); },
  };
  const recovered = loadAndRecoverFromStorage(mockStorage, 'save_k', { fallbackFactory: () => ({ schemaVersion: 1 }) });
  assert.equal(recovered.corrupted, true);
  assert.ok(recovered.issues.some((m) => m.includes('corrupt_backup_write_failed:quota_exceeded')));

  // 4. 全仓非图形域严格 0 空 catch（含无参 catch {} 与带参 catch(e) {}）
  const domains = ['core', 'physics', 'ai', 'audio', 'input', 'network', 'world', 'gameplay', 'animation', 'mcp'];
  const strictEmptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const hits = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|mjs)$/.test(ent.name) && strictEmptyCatchRe.test(fs.readFileSync(full, 'utf8'))) hits.push(full);
    }
  };
  for (const d of domains) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
  assert.deepEqual(hits, [], `Found empty catch blocks: ${hits.join(', ')}`);
});

test('D188-03: Batch C slimming zero regression, line budgets, and 4-round +0/+0', () => {
  // 1. PrefabRegistry 零回归
  const reg = createPrefabRegistry();
  reg.register({
    id: 'crate_d188', category: 'prop',
    visual: { proceduralFallback: { shape: 'box', size: [1, 1, 1] } },
    colliders: [{ type: 'box', size: [1, 1, 1] }],
  });
  const inst = reg.instantiate('crate_d188', { position: [2, 0, 3], rotationY: Math.PI / 2 });
  assert.equal(inst.worldColliders.length, 1);
  assert.equal(inst.worldColliders[0].centerX, 2);
  inst.dispose();

  // 2. StoryRunner 零回归
  const runner = createStoryRunner();
  runner.registerStory({
    id: 'st_d188', schemaVersion: 1, title: 'D188 Test',
    trigger: { type: 'manual' },
    steps: [
      { id: 's1', type: 'dialogue', mode: 'bark', speaker: 'Chen', text: 'hi', durationSec: 0.5 },
      { id: 's2', type: 'state', setFlags: { greeted: true } },
    ],
  });
  runner.startStory('st_d188');
  assert.equal(runner.getSnapshot().state, STORY_RUNNER_STATES.RUNNING);
  const skipped = runner.skip();
  assert.equal(skipped.skipped, true);
  assert.equal(runner.getFlag('greeted'), true);

  // 3. NetSnapshotInterpolator & BinarySnapshotCodec 零回归
  const codec = createBinarySnapshotCodec({ maxEntities: 16 });
  const bytes = codec.encodeSnapshot({ seq: 1, serverTimeMs: 100, entities: [{ netId: 7, x: 4, y: 0, z: 2, yaw: 0.5, hp: 90, flags: 1 }] });
  const decoded = codec.decodeSnapshot(bytes);
  const interp = createNetSnapshotInterpolator({ renderDelayMs: 50 });
  interp.pushServerSnapshot(decoded);
  assert.equal(interp.sampleInterpolatedWorld(200)[0].netId, 7);

  // 4. 4 轮 +0/+0 与全量行预算守门
  const s8 = Math.sin(Math.PI / 8), c8 = Math.cos(Math.PI / 8);
  for (let r = 0; r < 4; r += 1) {
    const s = createFtRigidBodyStackingSolver();
    s.addBoxBody({ id: 'a', position: [0, 0.5, 0], quaternion: [0, 0, s8, c8] });
    s.addBoxBody({ id: 'b', position: [0, 1.85, 0], quaternion: [s8, 0, 0, c8] });
    s.step(1 / 60); s.dispose();
    assert.equal(s.getStatsSnapshot().bodyCount, 0);
  }

  const budgets = [
    ['physics/FtRigidContactManifold.js', 320],
    ['physics/FtRigidEdgeSatHelper.js', 240],
    ['physics/FtRigidBodyStackingSolver.js', 320],
    ['world/prefab-assembly/PrefabRegistry.js', 340],
    ['world/prefab-assembly/PrefabWorldTransformAndFallback.js', 320],
    ['world/story-runtime/StoryRunner.js', 340],
    ['world/story-runtime/StoryTrackRuntimeHelper.js', 320],
    ['network/NetSnapshotInterpolator.js', 340],
    ['network/NetBinarySnapshotCodec.js', 320],
    ['tests/Decision188FullSat15CoreZeroCatchAndBatchCSlim.test.mjs', 220],
  ];
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} is ${lines}L, exceeds <= ${maxLines}L`);
    if (rel.startsWith('physics/FtRigid')) {
      assert.ok(!/import\s+[^;]*Plugins\//.test(src), `${rel} must not statically import Plugins/`);
      assert.ok(!/\b(window|document|THREE)\b/.test(src), `${rel} must remain zero DOM/Three`);
    }
  }
});

// Decision173AiCrowdWorkerAndAudioPerception.test.mjs — 决策 #173 Wave 1A：1,000+ 智能体 ORCA/流场多线程批调度 + 声学遮挡 AI 听觉感知桥接 + AI 调试快照单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PASSAGE_PRIORITIES,
  createAiPerceptionSystem,
  createHierarchicalFlowField,
  createFtAiWorkerBatchScheduler,
  FT_AI_ALERT_LEVELS,
  computePerceivedAudioStimulus,
  createFtAudioPerceptionBridge,
  FT_AI_DEBUG_SNAPSHOT_SCHEMA,
  buildFtAiDebugSnapshot,
  validateFtAiDebugSnapshot,
} from '../ai/index.js';
import { createFtAudioOcclusionSolver } from '../audio/index.js';
import { createWorkerJobSystem } from '../foundation/worker-job-system/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function populateCrowdGrid(scheduler, count = 1000) {
  const cols = 32;
  const spacing = 1.9;
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = (col - 15.5) * spacing;
    const z = (row - 15.5) * spacing;
    // 左右对向穿插 + 轻微汇聚，充分激发 ORCA 速度障碍避障与防叠堆
    const gx = col < 16 ? x + 24 : x - 24;
    const gz = row < 16 ? z + 10 : z - 10;
    const prio = i % 10 === 0 ? PASSAGE_PRIORITIES.ESCORT : (i % 2 === 0 ? PASSAGE_PRIORITIES.MELEE : PASSAGE_PRIORITIES.RANGED);
    scheduler.spawnAgent({ x, z, goalX: gx, goalZ: gz, radius: 0.36, maxSpeed: 4.0, priority: prio });
  }
}

test('D173-01: 1,000 智能体 × 60 帧 ORCA/流场批步进 0 NaN、<2.5ms/帧、零叠堆与 WorkerJobSystem 同步/异步一致', async () => {
  const crowdSync = createFtAiWorkerBatchScheduler({ capacity: 1024, cellSizeMeters: 2.5, chunkSize: 128 });
  populateCrowdGrid(crowdSync, 1000);

  // 预热 3 帧让 JIT 稳态，再实测 60 帧均耗
  for (let w = 0; w < 3; w += 1) crowdSync.stepSync(1 / 60);
  const tStart = performance.now();
  for (let f = 0; f < 60; f += 1) crowdSync.stepSync(1 / 60);
  const avgFrameMs = (performance.now() - tStart) / 60;

  const stats = crowdSync.getStats();
  assert.equal(stats.activeCount, 1000);
  assert.equal(stats.nanGuardTrips, 0);
  assert.ok(avgFrameMs < 2.5, `1,000 智能体 ORCA 单帧均耗必须 < 2.5ms，实测 ${avgFrameMs.toFixed(3)}ms`);

  const soa = crowdSync.getSoaBuffers();
  for (let i = 0; i < 1000; i += 1) {
    assert.ok(Number.isFinite(soa.posX[i]) && Number.isFinite(soa.posZ[i]), `智能体 #${i} 坐标含 NaN`);
    assert.ok(Number.isFinite(soa.velX[i]) && Number.isFinite(soa.velZ[i]), `智能体 #${i} 速度含 NaN`);
  }

  // 验证极紧簇聚（24 单位叠生在 0.1m 半径内）步进后自动分离、0 叠堆穿模
  const tightCrowd = createFtAiWorkerBatchScheduler({ capacity: 64, cellSizeMeters: 2.0 });
  for (let i = 0; i < 24; i += 1) {
    const a = (i / 24) * Math.PI * 2;
    tightCrowd.spawnAgent({ x: Math.cos(a) * 0.05, z: Math.sin(a) * 0.05, radius: 0.35, maxSpeed: 5.0 });
  }
  for (let f = 0; f < 45; f += 1) tightCrowd.stepSync(1 / 60);
  const tSoa = tightCrowd.getSoaBuffers();
  let severeOverlaps = 0;
  for (let i = 0; i < 24; i += 1) {
    for (let j = i + 1; j < 24; j += 1) {
      if (Math.hypot(tSoa.posX[i] - tSoa.posX[j], tSoa.posZ[i] - tSoa.posZ[j]) < 0.52) severeOverlaps += 1;
    }
  }
  assert.equal(severeOverlaps, 0, `24 单位紧凑簇聚经 ORCA 分离后不得残留穿模叠堆，剩余 ${severeOverlaps}`);

  // 验证 WorkerJobSystem 异步分块与同步步进逐帧精确一致 + HierarchicalFlowField 流场直驱 + 原点漂移
  const workerSys = createWorkerJobSystem({ maxWorkers: 2, lazyStart: true });
  const cSync2 = createFtAiWorkerBatchScheduler({ capacity: 1024, chunkSize: 128 });
  const cAsync2 = createFtAiWorkerBatchScheduler({ capacity: 1024, chunkSize: 128, workerJobSystem: workerSys });
  populateCrowdGrid(cSync2, 1000);
  populateCrowdGrid(cAsync2, 1000);
  cSync2.stepSync(1 / 60);
  const asyncRes = await cAsync2.stepAsync(1 / 60);
  assert.equal(asyncRes.mode, 'worker_async');
  assert.ok(cAsync2.getStats().workerDispatches >= 8, '1,000 单位分 128 块应触发 >=8 次 Worker 作业分派');
  assert.equal(cAsync2.getStats().mainFallbacks, 0);
  const bS = cSync2.getSoaBuffers(), bA = cAsync2.getSoaBuffers();
  for (let i = 0; i < 1000; i += 1) {
    assert.ok(Math.abs(bS.posX[i] - bA.posX[i]) < 1e-5 && Math.abs(bS.posZ[i] - bA.posZ[i]) < 1e-5);
  }
  cAsync2.applyOriginShift(100, 0, -100);
  assert.ok(Math.abs((bA.posX[0] - 100) - bS.posX[0]) < 1e-4);

  const flow = createHierarchicalFlowField({ sectorCols: 4, sectorRows: 4, sectorCells: 8, cellSizeMeters: 2 });
  flow.buildPortalGraph();
  const flowCrowd = createFtAiWorkerBatchScheduler({ capacity: 32, flowField: flow });
  const a0 = flowCrowd.spawnAgent({ x: 8, z: 8, goalX: 30, goalZ: 30, maxSpeed: 4.0 });
  for (let f = 0; f < 10; f += 1) flowCrowd.stepSync(1 / 60);
  const st0 = flowCrowd.getAgentState(a0);
  const distBefore = Math.hypot(30 - 8, 30 - 8);
  const distAfter = Math.hypot(30 - st0.x, 30 - st0.z);
  assert.ok(distAfter < distBefore - 0.3, `接入 HierarchicalFlowField 应沿流场朝目标收敛，实际 (${st0.x.toFixed(2)}, ${st0.z.toFixed(2)})`);

  crowdSync.dispose(); tightCrowd.dispose(); cSync2.dispose(); cAsync2.dispose(); flowCrowd.dispose(); workerSys.dispose();
});

test('D173-02: 声学遮挡 AI 听觉感知桥接（无遮挡枪声→Alerted / 穿墙削弱→Suspicious / 遮挡脚步→Unaware）', () => {
  // 单点物理声学验证：14m 枪声无遮挡 vs 满遮挡混凝土墙
  const clearStim = computePerceivedAudioStimulus({ sourcePosition: [0, 1, 0], listenerPosition: [14, 1, 0], loudnessDb: 96, baseRadiusMeters: 44, occlusionFactor: 0 });
  const wallStim = computePerceivedAudioStimulus({ sourcePosition: [0, 1, 0], listenerPosition: [-14, 1, 0], loudnessDb: 96, baseRadiusMeters: 44, occlusionFactor: 1.0 });
  assert.ok(clearStim.perceivedDb > wallStim.perceivedDb + 24, '混凝土墙满遮挡应削弱 >=25dB');
  assert.ok(clearStim.awarenessGain >= 0.85 && wallStim.awarenessGain >= 0.35 && wallStim.awarenessGain < 0.85);

  // 通过 DI 挂载真实 FtAudioOcclusionSolver（左半平面 x < 0 处存在混凝土隔墙）与 AiPerceptionSystem
  const occSolver = createFtAudioOcclusionSolver({
    raycastIntervalSec: 0,
    raycastFn: (origin, dir, dist) => (origin[0] < -1 && dir[0] > 0.2 && dist > 2 ? { hit: true, distance: dist * 0.5, material: 'concrete' } : { hit: false }),
  });
  const perception = createAiPerceptionSystem();
  perception.registerAgent({ id: 'guard_open', x: 14, y: 1, z: 0 });
  perception.registerAgent({ id: 'guard_walled', x: -14, y: 1, z: 0 });

  const bridge = createFtAudioPerceptionBridge({ perceptionSystem: perception, occlusionSolver: occSolver });
  bridge.registerListener({ id: 'guard_open', position: [14, 1, 0], hearingRangeMeters: 45 });
  bridge.registerListener({ id: 'guard_walled', position: [-14, 1, 0], hearingRangeMeters: 45 });
  bridge.registerListener({ id: 'guard_quiet', position: [-6, 1, 0], hearingRangeMeters: 45 });

  // 1. 隔墙轻脚步（仅在 [-6, 1, 0] 半径内）：被混凝土墙完全吸收 -> guard_quiet 保持 Unaware
  bridge.emitAudioEvent({ sourceId: 'player_step', category: 'footstep', position: [0, 1, 0], radiusMeters: 10 });
  assert.equal(bridge.getListenerState('guard_quiet').alertLevel, FT_AI_ALERT_LEVELS.UNAWARE);

  // 2. 中心枪响（96 dB）：空旷侧 guard_open 立即 Alerted，隔墙侧 guard_walled 降为 Suspicious，且均记录准确声源坐标
  const gunRes = bridge.emitAudioEvent({ sourceId: 'player_rifle', category: 'gunshot', position: [0, 1, 0] });
  const openState = bridge.getListenerState('guard_open');
  const wallState = bridge.getListenerState('guard_walled');
  assert.equal(openState.alertLevel, FT_AI_ALERT_LEVELS.ALERTED);
  assert.equal(wallState.alertLevel, FT_AI_ALERT_LEVELS.SUSPICIOUS);
  assert.deepEqual(openState.lastHeardPosition, [0, 1, 0]);
  assert.deepEqual(wallState.lastHeardPosition, [0, 1, 0]);
  assert.ok(openState.lastOcclusionFactor < 0.05 && wallState.lastOcclusionFactor > 0.9);
  assert.ok(gunRes.pulse.heardByCount >= 2);

  // 验证桥接事件已同步驱动 AiPerceptionSystem
  perception.update(1 / 60);
  assert.ok(perception.getAgentPerception('guard_open').awareness > 0.3);

  // 衰减与脉冲老化
  bridge.stepDecay(1.0);
  assert.ok(bridge.getRecentAudioPulses()[0].ageSec >= 1.0);
  bridge.dispose(); occSolver.dispose(); perception.dispose();
});

test('D173-03: ft.ai.debug-snapshot/v1 契约校验 + 零 L2 兄弟静态导入与代码卫生红线', () => {
  const crowd = createFtAiWorkerBatchScheduler({ capacity: 256 });
  for (let i = 0; i < 160; i += 1) crowd.spawnAgent({ x: (i % 16) * 2, z: Math.floor(i / 16) * 2, goalX: 40, goalZ: 40 });
  crowd.stepSync(1 / 60);

  const bridge = createFtAudioPerceptionBridge();
  bridge.registerListener({ id: 'a1', position: [8, 0, 0] });
  bridge.registerListener({ id: 'a2', position: [-14, 0, 0] });
  bridge.registerListener({ id: 'a3', position: [60, 0, 0] });
  bridge.emitAudioEvent({ category: 'gunshot', position: [0, 0, 0], occlusionFactor: 0 });
  bridge.emitAudioEvent({ category: 'gunshot', position: [-12, 0, 0], occlusionFactor: 1.0, radiusMeters: 10 });

  const snapshot = buildFtAiDebugSnapshot({
    crowdScheduler: crowd,
    audioBridge: bridge,
    behaviorTreeNodes: ['Patrol', 'Engage', 'Engage', { nodeId: 'TakeCover', state: 'running', count: 5 }],
    utilityScores: [{ actionId: 'Flank', score: 0.72 }, { actionId: 'Reload', score: 0.91 }, { actionId: 'Hold', score: 0.35 }],
    frameIndex: 60,
    maxRadarSamples: 64,
  });
  const check = validateFtAiDebugSnapshot(snapshot);
  assert.equal(check.valid, true, `AI 调试快照校验失败: ${check.errors.join(',')}`);
  assert.equal(snapshot.schema, FT_AI_DEBUG_SNAPSHOT_SCHEMA);
  assert.equal(snapshot.crowd.agentCount, 160);
  assert.equal(snapshot.behaviorTree.nodeDistribution[0].nodeId, 'TakeCover');
  assert.equal(snapshot.utilityTopScores[0].actionId, 'Reload');
  assert.ok(snapshot.activeAudioPulses.length === 2);
  assert.ok(snapshot.radarAgents.length > 0 && snapshot.radarAgents.length <= 64);
  crowd.dispose(); bridge.dispose();

  // 静态卫生红线与 L2 零兄弟域耦合（严禁 ai/ 静态 import audio/ physics/ editor/）
  const budgets = [
    ['ai/FtAiWorkerBatchScheduler.js', 300],
    ['ai/FtAudioPerceptionBridge.js', 240],
    ['ai/FtAiDebugSnapshot.js', 160],
    ['tests/Decision173AiCrowdWorkerAndAudioPerception.test.mjs', 240],
  ];
  const driveRe = /\b[A-Za-z]:\\/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const innerHtmlRe = new RegExp('\\.inner' + 'HTML\\s*=');
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const siblingImportRe = /from\s+['"]\.\.\/(?:audio|physics|editor|rendering|ui|network)\//;
  for (const [rel, maxL] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 行数 ${lines} 超出上限 ${maxL}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(innerHtmlRe.test(src), false, `${rel} 不得含动态 HTML 注入`);
    assert.equal(driveRe.test(src), false, `${rel} 不得含 Windows 盘符`);
    assert.equal(emojiRe.test(src), false, `${rel} 不得含 Emoji`);
    if (rel.startsWith('ai/')) {
      assert.equal(siblingImportRe.test(src), false, `${rel} 严禁静态导入 L2 兄弟域或 editor/`);
      assert.equal(/\b(?:document|window)\b/.test(src), false, `${rel} 严禁强依赖 DOM`);
    }
  }
});

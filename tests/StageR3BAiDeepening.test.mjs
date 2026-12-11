// StageR3BAiDeepening.test.mjs — 决策 #54 Stage R3B（FTEngine v0.1.3.0）AI 深化 6 件套全量自动化硬门禁单测。
// 覆盖：
//   1. 静态红线：ai/ 全部 6 件套源码严格 0 裸 Math.random()、0 静态 import physics/rendering/editor/Plugins、0 硬编码黄色 '?'；
//   2. AiPerceptionSystem：浓雾视野削弱 + 0 伤重甲跳弹听觉警报 + LKP 记忆衰退 + 钢骨村 r=42m 安全区边界止步拦截 + 纯枚举输出；
//   3. CombatTokenCoordinator：8 怪围攻 10s 全程 activeMeleeHolders <= 2 + 内外环站位不重叠 + postHitCooldownSeconds 杜绝零间隔补刀；
//   4. UtilitySelector：同种子 100% 确定性复现 + 实时帧滞回防抽搐 + 无帧循环回合单步 evaluateTurnAction（RPG Boss 硬触发 + 意图预告）；
//   5. LocalAvoidanceRvoLite：1.8m 窄门 4 怪按 passagePriority 错峰并发通行不卡死 + clipDisplacementByWalls 零穿薄墙 + 卡死自愈 stuckRecoveries；
//   6. SquadPatrolAndFlowCoordinator（工况 B 队长 A*+阵型 0 队员 A* + EMP 瘫痪触发 routed 溃散 + 工况 C 50 怪共享 2.5D FlowField 0 逐怪 A* + ±100m 三连漂移 0.000000m）+ AiLodScheduler 三环分频与 FtProfiler 直连。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AI_LOD_BUCKETS,
  AI_PERCEPTION_STATES,
  AI_SOUND_CATEGORIES,
  COMBAT_RING_ROLES,
  COMBAT_TOKEN_POOLS,
  FORMATION_PATTERNS,
  PASSAGE_PRIORITIES,
  SQUAD_REGIMES,
  createAiLodScheduler,
  createAiPerceptionSystem,
  createCombatTokenCoordinator,
  createDeterministicPrng,
  createLocalAvoidanceRvoLite,
  createNavigationGrid,
  createSquadPatrolAndFlowCoordinator,
  createUtilitySelector,
} from '../ai/index.js';
import { createFtProfiler } from '../profiler/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

const STAGE_R3B_AI_FILES = [
  'AiPerceptionSystem.js',
  'CombatTokenCoordinator.js',
  'UtilitySelector.js',
  'LocalAvoidanceRvoLite.js',
  'SquadPatrolAndFlowCoordinator.js',
  'AiLodScheduler.js',
];

test('StageR3B-1: 静态防腐审计（>=0.1.3.0 / 0 裸 Math.random / 0 静态 physics/rendering/editor 耦合 / 感知系统零硬编码 ?）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const parts = String(pkg.version || '').split('.').map(Number);
  assert.ok(parts.length === 4 && (parts[0] > 0 || parts[1] > 1 || (parts[1] === 1 && parts[2] >= 3)), `版本号应 >= 0.1.3.0，实际 ${pkg.version}`);

  for (const fname of STAGE_R3B_AI_FILES) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, 'ai', fname), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `ai/${fname} 严禁裸调 Math.random()`);
    assert.equal(/from\s+['"][^'"]*(?:physics|rendering|editor|ft-editor|Plugins)['"/]/.test(src), false, `ai/${fname} 严禁静态导入 physics/rendering/editor/Plugins`);
  }
  const percSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'ai', 'AiPerceptionSystem.js'), 'utf8');
  assert.equal(/['"][?？]['"]/.test(percSrc), false, 'AiPerceptionSystem 严禁硬编码 ? 视觉符号');
});

test('StageR3B-2: AiPerceptionSystem（浓雾削弱视野 + 0 伤重甲跳弹听觉警报 + LKP 衰减 + r=42m 安全区止步 + 纯枚举）', () => {
  const safeRadius = 42.0;
  const perception = createAiPerceptionSystem({
    physicsQuery: {
      hasLineOfSight: () => true,
    },
    safeZoneGuard: (x, z) => Math.hypot(x, z) <= safeRadius,
    defaultSightRangeMeters: 24.0,
    searchDurationSeconds: 2.0,
  });

  // 巡逻怪在安全区外 (50, 0) 面朝 +X
  perception.registerAgent({ id: 'raider_01', x: 50, z: 0, facingX: 1, facingZ: 0 });

  // 1) 浓雾能见度 0.30（有效视距 7.2m）：位于 15m 外 (65, 0) 的主角不会被看见
  const fogOut = perception.update(0.1, { targets: [{ x: 65, y: 1.2, z: 0 }], fogVisibilityScale: 0.3 });
  assert.equal(fogOut[0].state, AI_PERCEPTION_STATES.UNAWARE);

  // 2) 晴朗能见度 1.0：但主角站在钢骨村安全区 r=42m 内部 (38, 0) -> 安全区守卫必须拦截，保持 unaware 且 blockedBySafeZone=true
  perception.updateAgentPose('raider_01', { facingX: -1, facingZ: 0 });
  const safeOut = perception.update(0.2, { targets: [{ x: 38, y: 1.2, z: 0 }], fogVisibilityScale: 1.0 });
  assert.equal(safeOut[0].state, AI_PERCEPTION_STATES.UNAWARE);
  assert.equal(safeOut[0].blockedBySafeZone, true);

  // 3) 0 伤重甲跳弹巨响在安全区外 (56, 2) 响起 -> 触发纯枚举 'suspicious' 并记录 LKP
  perception.emitSoundEvent({ x: 56, z: 2, radiusMeters: 28, loudness: 1.2, category: AI_SOUND_CATEGORIES.RICOCHET_ZERO_DMG });
  const heardOut = perception.update(0.1, { targets: [] });
  assert.ok(
    heardOut[0].state === AI_PERCEPTION_STATES.SUSPICIOUS || heardOut[0].state === AI_PERCEPTION_STATES.ALERT,
    `跳弹声应触发警觉枚举，实际 ${heardOut[0].state}`
  );
  assert.ok(heardOut[0].lastKnownPosition && heardOut[0].lastKnownPosition.x === 56);

  // 4) 主角暴露在安全区外视野内 -> 升至 'alert'，随后脱离视野转 'searching' 并经 2s 衰退回 'unaware'
  perception.updateAgentPose('raider_01', { facingX: 1, facingZ: 0 });
  for (let i = 0; i < 6; i += 1) {
    perception.update(0.2, { targets: [{ x: 58, y: 1.2, z: 0 }], fogVisibilityScale: 1.0 });
  }
  assert.equal(perception.getAgentPerception('raider_01').state, AI_PERCEPTION_STATES.ALERT);
  perception.update(0.2, { targets: [] });
  assert.equal(perception.getAgentPerception('raider_01').state, AI_PERCEPTION_STATES.SEARCHING);
  for (let i = 0; i < 15; i += 1) perception.update(0.2, { targets: [] });
  assert.equal(perception.getAgentPerception('raider_01').state, AI_PERCEPTION_STATES.UNAWARE);

  // ±100m 三连漂移零误差
  perception.applyOriginShift(100, 0, -100);
  perception.applyOriginShift(-100, 0, 100);
  perception.applyOriginShift(100, 0, 100);
  assert.deepEqual(perception.getDiagnostics().originShift, [100, 0, 100]);
  perception.dispose();
});

test('StageR3B-3: CombatTokenCoordinator（8 怪围攻 10s 全程 melee<=2 + 内外环分布 + postHitCooldownSeconds 防零间隔补刀）', () => {
  const coord = createCombatTokenCoordinator({
    maxMeleeTokens: 2,
    maxRangedTokens: 2,
    postHitCooldownSeconds: 0.65,
    maxTokenHoldSeconds: 1.2,
  });

  const enemies = Array.from({ length: 8 }, (_, i) => ({
    id: `mob_${i + 1}`,
    pool: i < 6 ? COMBAT_TOKEN_POOLS.MELEE : COMBAT_TOKEN_POOLS.RANGED,
  }));

  // 连续 10 秒（600 帧）8 怪疯狂抢令牌：任何时刻近战持牌数严格 <= 2
  for (let f = 0; f < 600; f += 1) {
    coord.update(1 / 60);
    for (const e of enemies) {
      coord.requestToken(e.id, e.pool);
    }
    const diag = coord.getDiagnostics();
    assert.ok(diag.activeMeleeHolders <= 2, `第 ${f} 帧近战持牌超限: ${diag.activeMeleeHolders} > 2`);
    assert.ok(diag.activeRangedHolders <= 2, `第 ${f} 帧远程持牌超限: ${diag.activeRangedHolders} > 2`);
  }

  // 双环站位槽：内环主攻 + 外环威慑 + 远程掩体互不重叠
  const slots = coord.assignRingSlots([0, 0, 0], enemies);
  let innerCnt = 0;
  let outerCnt = 0;
  let rangedCnt = 0;
  for (const s of slots.values()) {
    if (s.role === COMBAT_RING_ROLES.INNER_ATTACK) innerCnt += 1;
    else if (s.role === COMBAT_RING_ROLES.OUTER_STRAFE) outerCnt += 1;
    else if (s.role === COMBAT_RING_ROLES.RANGED_COVER) rangedCnt += 1;
  }
  assert.equal(innerCnt, 2);
  assert.equal(outerCnt, 4);
  assert.equal(rangedCnt, 2);

  // 清空令牌后触发玩家受击/翻滚结束冷却窗：外圈怪 1 帧瞬间抢牌必须被拦截，冷却结束后方可恢复授权
  for (const e of enemies) coord.releaseToken(e.id);
  coord.notifyPlayerHitOrRollEnd(0.65);
  const blocked = coord.requestToken('mob_3', COMBAT_TOKEN_POOLS.MELEE);
  assert.equal(blocked.granted, false);
  assert.equal(blocked.reason, 'post_hit_cooldown_active');

  coord.update(0.2);
  coord.update(0.2);
  coord.update(0.2);
  coord.update(0.2); // 累计 0.8s > 0.65s
  const allowed = coord.requestToken('mob_3', COMBAT_TOKEN_POOLS.MELEE);
  assert.equal(allowed.granted, true);

  coord.dispose();
});

test('StageR3B-4: UtilitySelector（确定性 PRNG 同种子复现 + 实时滞回防抽搐 + RPG Boss 回合单步硬触发与意图预告）', () => {
  const buildSelector = (seed) =>
    createUtilitySelector({
      seed,
      hysteresisBonus: 0.18,
      tieBreakNoise: 0.05,
      hardTriggers: [
        {
          id: 'ht_emergency_vent',
          actionId: 'emergency_coolant_vent',
          telegraphLabel: '【过热警告】紧急排热散热',
          condition: (ctx) => Number(ctx.heatPercent || 0) >= 85,
        },
      ],
      actions: [
        {
          id: 'heavy_cannon_salvo',
          telegraphLabel: '肩炮重击齐射',
          minCommitSeconds: 0.5,
          score: (ctx) => (ctx.playerMounted ? 0.9 : 0.45) + (ctx.distance > 8 ? 0.3 : 0),
        },
        {
          id: 'anti_infantry_sweep',
          telegraphLabel: '近身反步兵横扫',
          minCommitSeconds: 0.4,
          score: (ctx) => (!ctx.playerMounted ? 0.85 : 0.3) + (ctx.distance <= 6 ? 0.35 : 0),
        },
      ],
    });

  // 1) 同种子确定性 100% 比特一致复现
  const sA = buildSelector(998877);
  const sB = buildSelector(998877);
  const ctx1 = { heatPercent: 40, playerMounted: false, distance: 5.0 };
  const ctx2 = { heatPercent: 55, playerMounted: true, distance: 12.0 };
  assert.deepEqual(sA.evaluateTurnAction(ctx1), sB.evaluateTurnAction(ctx1));
  assert.deepEqual(sA.evaluateTurnAction(ctx2), sB.evaluateTurnAction(ctx2));

  // 2) RPG Boss 乘降态变招 + HT>=85% 正典硬触发覆盖 + 明确意图预告
  const footPick = sA.evaluateTurnAction({ heatPercent: 30, playerMounted: false, distance: 4.5 });
  assert.equal(footPick.actionId, 'anti_infantry_sweep');
  assert.equal(footPick.telegraphLabel, '近身反步兵横扫');

  const mechPick = sA.evaluateTurnAction({ heatPercent: 30, playerMounted: true, distance: 12.0 });
  assert.equal(mechPick.actionId, 'heavy_cannon_salvo');

  const overheatPick = sA.evaluateTurnAction({ heatPercent: 90, playerMounted: true, distance: 12.0 });
  assert.equal(overheatPick.isHardTrigger, true);
  assert.equal(overheatPick.actionId, 'emergency_coolant_vent');

  // 3) 实时滞回/最小承诺锁防抽搐
  const rt1 = sA.evaluateRealtime('boss_1', { heatPercent: 20, playerMounted: true, distance: 10 }, 1 / 60);
  const rt2 = sA.evaluateRealtime('boss_1', { heatPercent: 20, playerMounted: false, distance: 5 }, 1 / 60);
  assert.equal(rt1.actionId, rt2.actionId, '最小承诺锁内不得 1 帧抽搐切招');

  // 确定性 PRNG 同种子序列完全一致
  const r1 = createDeterministicPrng(12345);
  const r2 = createDeterministicPrng(12345);
  for (let i = 0; i < 10; i += 1) assert.equal(r1(), r2());
});

test('StageR3B-5: LocalAvoidanceRvoLite（1.8m 窄门 4 怪按 passagePriority 错峰通行 + 墙体裁切零穿薄墙 + 卡死自愈）', () => {
  // 模拟位于 z=0 的薄墙（在 x ∈ [-0.9, +0.9] 留出严格 1.8m 窄门洞，门洞外为实墙严禁穿过）
  const doorHalfWidth = 0.9;
  const wallHalfThick = 0.15;
  const clipDisplacementByWalls = (agent, dx, dz) => {
    const r = agent.radius || 0.32;
    let nx = agent.x + dx;
    let nz = agent.z + dz;
    // 若进入墙体 Z 厚度范围，必须限制 X 在窄门洞 [-doorHalfWidth+r, +doorHalfWidth-r] 之内，绝不穿墙
    if (Math.abs(nz) < wallHalfThick + r) {
      if (Math.abs(agent.x) > doorHalfWidth - r) {
        // 墙外单位不得穿透 Z=0 实墙，仅沿墙向门洞滑动
        nz = agent.z >= 0 ? Math.max(nz, wallHalfThick + r) : Math.min(nz, -(wallHalfThick + r));
      } else {
        nx = Math.max(-(doorHalfWidth - r), Math.min(doorHalfWidth - r, nx));
      }
    }
    return { dx: nx - agent.x, dz: nz - agent.z };
  };

  const rvo = createLocalAvoidanceRvoLite({ clipDisplacementByWalls, stuckWindowSeconds: 0.4 });
  const agents = [
    { id: 'escort_lead', x: -0.25, z: -2.2, radius: 0.32, maxSpeed: 3.8, passagePriority: PASSAGE_PRIORITIES.ESCORT, isEscort: true },
    { id: 'melee_1', x: 0.35, z: -2.5, radius: 0.32, maxSpeed: 3.6, passagePriority: PASSAGE_PRIORITIES.MELEE },
    { id: 'melee_2', x: -0.65, z: -2.8, radius: 0.32, maxSpeed: 3.6, passagePriority: PASSAGE_PRIORITIES.MELEE },
    { id: 'ranged_1', x: 0.70, z: -3.0, radius: 0.32, maxSpeed: 3.4, passagePriority: PASSAGE_PRIORITIES.RANGED },
  ];

  // 驱动 4 名不同优先级代理同时穿越 1.8m 窄门去往 (0, +4.0)
  for (let step = 0; step < 360; step += 1) {
    for (const a of agents) {
      // 先瞄准门心 (0, 0.4) 再去往门后 (0, 4.0)
      const tx = a.z < 0.3 ? 0 : (a.id === 'ranged_1' ? 0.6 : -0.4);
      const tz = a.z < 0.3 ? 0.6 : 4.2;
      const dx = tx - a.x;
      const dz = tz - a.z;
      const d = Math.hypot(dx, dz) || 1;
      a.prefVx = (dx / d) * a.maxSpeed;
      a.prefVz = (dz / d) * a.maxSpeed;
    }
    const res = rvo.stepAgents(agents, 1 / 30);
    for (let i = 0; i < agents.length; i += 1) {
      agents[i].x = res[i].nextX;
      agents[i].z = res[i].nextZ;
      // 严禁任何一帧穿进实墙内部
      if (Math.abs(agents[i].z) < wallHalfThick + 0.1) {
        assert.ok(Math.abs(agents[i].x) <= doorHalfWidth + 0.01, `代理 ${agents[i].id} 穿墙: x=${agents[i].x}, z=${agents[i].z}`);
      }
    }
  }

  for (const a of agents) {
    assert.ok(a.z > 1.2, `1.8m 窄门 4 怪并发通行应全部成功过门不卡死，实际 ${a.id} z=${a.z}`);
  }
  assert.ok(rvo.getDiagnostics().yieldEventsCount > 0, '窄门汇聚应触发低优对高优礼让');

  // 额外验证卡死自愈计数
  const stuckAgents = [{ id: 'stuck_1', x: 0, z: 0, prefVx: 3, prefVz: 0, maxSpeed: 3 }];
  const wallBoxRvo = createLocalAvoidanceRvoLite({
    clipDisplacementByWalls: () => ({ dx: 0, dz: 0 }),
    stuckWindowSeconds: 0.25,
  });
  for (let i = 0; i < 20; i += 1) wallBoxRvo.stepAgents(stuckAgents, 1 / 30);
  assert.ok(wallBoxRvo.getDiagnostics().stuckRecoveries >= 1, '停滞单位应触发卡死自愈并累计 stuckRecoveries');
});

test('StageR3B-6: SquadPatrolAndFlowCoordinator（工况 B 队长 A*+EMP 溃散 / 工况 C 50 怪共享 FlowField 0 逐怪 A* / ±100m 漂移 0.000000m）+ AiLodScheduler 直连 FtProfiler', () => {
  const navGrid = createNavigationGrid({ width: 32, height: 32, cellSizeMeters: 2.0, originX: -32, originZ: -32 });
  const squadCoord = createSquadPatrolAndFlowCoordinator({ navGrid });

  squadCoord.registerSquad({
    squadId: 'patrol_east',
    leaderId: 'ldr_1',
    followerIds: ['flw_1', 'flw_2', 'flw_3'],
    formation: FORMATION_PATTERNS.WEDGE,
    patrolWaypoints: [{ x: 12, z: 0 }, { x: 12, z: 12 }],
    leaderPos: { x: 0, z: 0 },
  });

  // 1) 工况 B：队长跑 A*，3 名队员按楔形阵型跟队，队员 A* 严格 0 次
  const patrolOut = squadCoord.stepSquad('patrol_east', 0.1);
  assert.equal(patrolOut.regime, SQUAD_REGIMES.PATROL_LEADER_ASTAR);
  assert.equal(patrolOut.followerTargets.length, 3);
  assert.equal(squadCoord.getDiagnostics().leaderAStarCalls, 1);
  assert.equal(squadCoord.getDiagnostics().perFollowerAStarCalls, 0);

  // 2) 队长被 EMP 瘫痪 -> 触发 'routed' 溃散态
  squadCoord.inflictLeaderEmp('patrol_east', 3.0, { x: 4, z: 0 });
  const empOut = squadCoord.stepSquad('patrol_east', 0.1);
  assert.equal(empOut.regime, SQUAD_REGIMES.ROUTED);
  assert.equal(empOut.leaderParalyzed, true);
  assert.equal(empOut.followerTargets[0].role, 'routed_scatter');

  // 3) 工况 C：50 怪共享 1 份 2.5D FlowField，0 逐怪 A*
  squadCoord.updateSharedHordeGoal(16, 16, 0);
  for (let i = 0; i < 50; i += 1) {
    const v = squadCoord.sampleHordeFlowVector(-10 + (i % 10) * 2, -10 + Math.floor(i / 10) * 2, 0);
    assert.ok(Number.isFinite(v.vx) && Number.isFinite(v.vz));
  }
  assert.equal(squadCoord.getDiagnostics().hordeFlowQueries, 50);
  assert.equal(squadCoord.getDiagnostics().perFollowerAStarCalls, 0);

  // 4) ±100m 三连漂移严格 0.000000m 误差
  const prePos = { ...squadCoord.stepSquad('patrol_east', 0).leaderTarget };
  squadCoord.applyOriginShift(100, 0, -100);
  squadCoord.applyOriginShift(-100, 0, 100);
  squadCoord.applyOriginShift(100, 0, 100);
  const postPos = { ...squadCoord.stepSquad('patrol_east', 0).leaderTarget };
  assert.equal(Math.abs((postPos.x - prePos.x) - 100), 0);
  assert.equal(Math.abs((postPos.z - prePos.z) - 100), 0);

  // 5) AiLodScheduler 三环分频 + 直连 L1 FtProfiler
  const profiler = createFtProfiler();
  const tokenCoord = createCombatTokenCoordinator({ maxMeleeTokens: 2, maxRangedTokens: 2 });
  tokenCoord.requestToken('near_1', COMBAT_TOKEN_POOLS.MELEE);
  const rvo = createLocalAvoidanceRvoLite();
  const lod = createAiLodScheduler({
    nearRadiusMeters: 35,
    midRadiusMeters: 100,
    profiler,
    tokenCoordinator: tokenCoord,
    rvoAvoidance: rvo,
    squadCoordinator: squadCoord,
  });

  let nearTicks = 0;
  let midTicks = 0;
  let farTicks = 0;
  lod.registerAgent({ id: 'near_1', x: 10, z: 0, onTick: () => { nearTicks += 1; } });
  lod.registerAgent({ id: 'mid_1', x: 60, z: 0, onTick: () => { midTicks += 1; } });
  lod.registerAgent({ id: 'far_1', x: 140, z: 0, onTick: () => { farTicks += 1; } });

  for (let f = 0; f < 60; f += 1) {
    lod.update(1 / 60, [0, 0, 0]);
  }
  assert.equal(nearTicks, 60, '近环 AI 应每帧更新（60次/秒）');
  assert.ok(midTicks >= 3 && midTicks <= 5, `中环 AI 应 4Hz 降频更新，实际 ${midTicks}`);
  assert.ok(farTicks >= 1 && farTicks <= 2, `远环 AI 应 1Hz 降频更新，实际 ${farTicks}`);

  const snap = profiler.getSnapshot();
  assert.equal(snap.ai.activeCount, 3);
  assert.deepEqual(snap.ai.lodBuckets, { near: 1, mid: 1, far: 1 });
  assert.equal(snap.ai.activeTokenHolders, 1);
  assert.equal(snap.ai.maxTokens, 4);
  assert.equal(AI_LOD_BUCKETS.NEAR, 'near');

  lod.dispose();
  tokenCoord.dispose();
  rvo.dispose();
  squadCoord.dispose();
  profiler.dispose();
});

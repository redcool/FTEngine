import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTION_BITS,
  INPUT_SOURCE_TYPES,
  packInputCommandToBytes,
  unpackInputCommandFromBytes,
} from '../../traversal-optics-kit/InputSourceAdapter.js';
import {
  BT_STATUS,
  NAV_CELL_BLOCKED,
  SQUAD_TACTICS,
  createActionNode,
  createBehaviorTree,
  createBlackboard,
  createConditionNode,
  createCooldownDecorator,
  createFiniteStateMachine,
  createFlowFieldSolver,
  createInverterDecorator,
  createNavigationGrid,
  createParallelNode,
  createSelectorNode,
  createSequenceNode,
  createSquadCompanionAi,
  createSquadCompanionDirector,
  findGridAStarPath,
} from '../index.js';

test('BehaviorTreeAndFsm: FSM 优先级转换、冷却防震荡与行为树高优打断 reset', () => {
  const history = [];
  const fsm = createFiniteStateMachine({
    initialState: 'idle',
    onStateChange: (ev) => history.push(`${ev.previousState}->${ev.nextState}`),
    states: {
      idle: { minDurationSeconds: 0.2 },
      chase: { minDurationSeconds: 0.1, cooldownSeconds: 1.0 },
      retreat: { minDurationSeconds: 0.1 },
    },
    transitions: [
      {
        from: '*',
        to: 'retreat',
        priority: 100,
        ignoreMinDuration: true,
        guard: (ctx) => ctx.lowHp === true,
        reason: 'low_hp',
      },
      {
        from: 'idle',
        to: 'chase',
        priority: 50,
        guard: (ctx) => ctx.hasEnemy === true,
        reason: 'spot_enemy',
      },
      {
        from: 'chase',
        to: 'idle',
        priority: 10,
        guard: (ctx) => ctx.hasEnemy === false,
        reason: 'lost_enemy',
      },
    ],
  });

  // minDuration=0.2s 阻止 0.1s 时刻过早切入 chase
  assert.equal(fsm.update(0.1, { hasEnemy: true, lowHp: false }).state, 'idle');
  // 达到 0.25s 后切入 chase
  assert.equal(fsm.update(0.15, { hasEnemy: true, lowHp: false }).state, 'chase');
  // 退出 chase 进入 idle，触发 chase 的 1.0s 冷却
  assert.equal(fsm.update(0.2, { hasEnemy: false, lowHp: false }).state, 'idle');
  assert.ok(fsm.getCooldownRemaining('chase') > 0.9);
  // 冷却期内即使重新发现敌人也被阻塞在 idle
  assert.equal(fsm.update(0.3, { hasEnemy: true, lowHp: false }).state, 'idle');
  // 冷却满后恢复进入 chase
  assert.equal(fsm.update(0.8, { hasEnemy: true, lowHp: false }).state, 'chase');
  // 高优 retreat 无视 minDuration 立即打断
  assert.equal(fsm.update(0.01, { hasEnemy: true, lowHp: true }).state, 'retreat');
  assert.deepEqual(history, ['idle->chase', 'chase->idle', 'idle->chase', 'chase->retreat']);

  // 强制切换状态
  assert.equal(fsm.forceState('idle', {}, 'reset_test'), true);
  assert.equal(fsm.getState(), 'idle');

  // 行为树：高优分支打断低优 RUNNING 节点时自动 reset + CooldownDecorator 门控
  let lowPriorityResetCount = 0;
  let burstCount = 0;
  const bb = createBlackboard({ emergency: false });
  const burstAction = createCooldownDecorator(
    'burst_cd',
    createActionNode('burst', () => {
      burstCount += 1;
      return BT_STATUS.SUCCESS;
    }),
    1.5
  );

  const lowPriorityTask = createActionNode(
    'patrol_channeling',
    () => BT_STATUS.RUNNING,
    () => {
      lowPriorityResetCount += 1;
    }
  );

  const parallelCheck = createParallelNode(
    'parallel_ready',
    [
      createConditionNode('always_true', () => true),
      createInverterDecorator('not_blocked', createConditionNode('is_blocked', () => false)),
    ],
    'require_all'
  );

  const root = createSelectorNode('root', [
    createSequenceNode('emergency_seq', [
      createConditionNode('is_emergency', (ctx) => ctx.blackboard.get('emergency') === true),
      parallelCheck,
      burstAction,
    ]),
    lowPriorityTask,
  ]);

  const bt = createBehaviorTree(root, bb);
  assert.equal(bt.tick(0.016), BT_STATUS.RUNNING);
  assert.equal(lowPriorityResetCount, 0);

  // 触发紧急分支 -> 打断低优 RUNNING 节点并 reset，同时触发 burst 进入 1.5s 冷却
  bb.set('emergency', true);
  assert.equal(bt.tick(0.016), BT_STATUS.SUCCESS);
  assert.equal(lowPriorityResetCount, 1);
  assert.equal(burstCount, 1);

  // 冷却期内紧急分支失败，回落到低优节点 RUNNING
  assert.equal(bt.tick(0.5), BT_STATUS.RUNNING);
  assert.equal(burstCount, 1);
  assert.ok(burstAction.getCooldownRemaining() > 0.9);

  // 1.1s 后冷却到期，再次成功触发并再次 reset 低优节点
  assert.equal(bt.tick(1.1), BT_STATUS.SUCCESS);
  assert.equal(burstCount, 2);
  assert.equal(lowPriorityResetCount, 2);
});

test('SquadCompanionAi: 四主角换队长、3 队友协战、集火、低血撤离冷却、局部避障与 IControlInput 16B 编解码', () => {
  const director = createSquadCompanionDirector([
    { companionId: 'lin_chuan', profileId: 'lin_chuan', slotIndex: 0 },
    { companionId: 'osen', profileId: 'osen', slotIndex: 0 },
    { companionId: 'shen_yuan', profileId: 'shen_yuan', slotIndex: 1 },
    { companionId: 'wang_meng', profileId: 'wang_meng', slotIndex: 2 },
  ]);

  const baseMembers = {
    lin_chuan: { id: 'lin_chuan', position: { x: 0, y: 0, z: 0 }, yawRadians: 0, hpRatio: 1.0 },
    osen: { id: 'osen', position: { x: -8, y: 0, z: -8 }, yawRadians: 0, hpRatio: 1.0 },
    shen_yuan: { id: 'shen_yuan', position: { x: 6, y: 0, z: -8 }, yawRadians: 0, hpRatio: 1.0 },
    wang_meng: { id: 'wang_meng', position: { x: 0, y: 0, z: -10 }, yawRadians: 0, hpRatio: 1.0 },
  };

  // 1. 无敌人时 3 名队友编队跟随，当前队长 lin_chuan 不产生 AI 指令
  director.setLeader('lin_chuan');
  const formRes = director.updateAll(0.05, { membersById: baseMembers, enemies: [], tick: 1 });
  assert.equal(formRes.leaderId, 'lin_chuan');
  assert.deepEqual(Object.keys(formRes.companionDecisions).sort(), ['osen', 'shen_yuan', 'wang_meng']);
  assert.equal(formRes.companionDecisions.osen.activeBehavior, 'follow_formation');
  assert.equal(formRes.companionDecisions.osen.command.sourceType, INPUT_SOURCE_TYPES.SQUAD_AI);

  // 校验产出的 IControlInput 完全通过 InputSourceAdapter 16B 二进制编解码往返
  const packed = packInputCommandToBytes(formRes.companionDecisions.osen.command);
  assert.equal(packed.byteLength, 16);
  const unpacked = unpackInputCommandFromBytes(packed);
  assert.equal(unpacked.seq, formRes.companionDecisions.osen.command.seq);
  assert.ok(Math.abs(unpacked.moveX - formRes.companionDecisions.osen.command.moveX) < 0.02);

  // 2. 切换队长为 wang_meng，lin_chuan 立即切入协战 AI
  director.setLeader('wang_meng');
  const switched = director.updateAll(0.05, { membersById: baseMembers, enemies: [], tick: 2 });
  assert.deepEqual(Object.keys(switched.companionDecisions).sort(), ['lin_chuan', 'osen', 'shen_yuan']);

  // 3. 集火标定目标：wang_meng 切回队友并触发重击，shen_yuan 狙击轻击
  director.setLeader('lin_chuan');
  director.setSquadTactic(SQUAD_TACTICS.FOCUS_FIRE);
  const combatMembers = {
    lin_chuan: { id: 'lin_chuan', position: { x: 0, y: 0, z: 0 }, yawRadians: 0, hpRatio: 1.0 },
    osen: { id: 'osen', position: { x: 0, y: 0, z: 4 }, yawRadians: 0, hpRatio: 1.0 },
    shen_yuan: { id: 'shen_yuan', position: { x: 0, y: 0, z: 2 }, yawRadians: 0, hpRatio: 1.0 },
    wang_meng: { id: 'wang_meng', position: { x: 0, y: 0, z: 8.5 }, yawRadians: 0, hpRatio: 1.0 },
  };
  const enemies = [
    { id: 'raider_near', position: { x: 0, y: 0, z: 5.5 }, hp: 100 },
    { id: 'boss_marked', position: { x: 0, y: 0, z: 11.0 }, hp: 500 },
  ];
  const focusRes = director.updateAll(0.05, {
    membersById: combatMembers,
    enemies,
    markedTargetId: 'boss_marked',
    tick: 3,
  });
  assert.equal(focusRes.companionDecisions.wang_meng.activeBehavior, 'focus_fire');
  assert.equal(focusRes.companionDecisions.wang_meng.targetEnemyId, 'boss_marked');
  assert.ok((focusRes.companionDecisions.wang_meng.command.actionBits & ACTION_BITS.ATTACK_HEAVY) !== 0);
  assert.equal(focusRes.companionDecisions.shen_yuan.targetEnemyId, 'boss_marked');
  assert.ok((focusRes.companionDecisions.shen_yuan.command.actionBits & ACTION_BITS.ATTACK_LIGHT) !== 0);

  // 4. 低血撤离 + 闪避翻滚冷却防连滚
  const lowHpAi = createSquadCompanionAi({ companionId: 'shen_yuan', profileId: 'shen_yuan', slotIndex: 1 });
  const lowHpWorld = {
    self: { id: 'shen_yuan', position: { x: 0, y: 0, z: 0 }, hpRatio: 0.2 },
    leader: { position: { x: -5, y: 0, z: -5 }, yawRadians: 0 },
    enemies: [{ id: 'raider', position: { x: 0, y: 0, z: 3 }, hp: 80 }],
    obstacles: [],
    teammates: [],
    tick: 10,
  };
  const evade1 = lowHpAi.update(0.05, lowHpWorld);
  assert.equal(evade1.activeBehavior, 'evade_retreat');
  assert.ok(evade1.command.moveZ < -0.5, '低血撤离应背离威胁向 -Z 方向后撤');
  assert.ok((evade1.command.actionBits & ACTION_BITS.ROLL) !== 0, '首次低血避险应触发翻滚');
  assert.ok((evade1.command.actionBits & ACTION_BITS.SPRINT) !== 0);

  // 0.2s 后仍在翻滚冷却期（2.4s），不重复置位 ROLL
  const evade2 = lowHpAi.update(0.2, lowHpWorld);
  assert.equal(evade2.activeBehavior, 'evade_retreat');
  assert.equal(evade2.command.actionBits & ACTION_BITS.ROLL, 0);

  // 2.5s 后冷却完毕，可再次触发翻滚
  const evade3 = lowHpAi.update(2.5, lowHpWorld);
  assert.ok((evade3.command.actionBits & ACTION_BITS.ROLL) !== 0);

  // 5. 局部障碍物避让：正前方存在圆形障碍时，steering 向量产生侧向偏移
  const avoidAi = createSquadCompanionAi({ companionId: 'osen', profileId: 'osen', slotIndex: 0 });
  const avoidRes = avoidAi.update(0.05, {
    self: { id: 'osen', position: { x: 0, y: 0, z: 0 }, hpRatio: 1.0 },
    leader: { position: { x: 2.4, y: 0, z: 12.1 }, yawRadians: 0 },
    enemies: [],
    obstacles: [{ x: 0, z: 1.0, radius: 0.9 }],
    teammates: [],
    tick: 20,
  });
  assert.ok(Math.abs(avoidRes.command.moveX) > 0.2, '面对正前方障碍应产生明显侧向绕行分量');
});

test('GridAStar: 绕障寻路、高代价火区避让、拐点平滑与死路安全返回', () => {
  const nav = createNavigationGrid({ width: 24, height: 24, cellSizeMeters: 1.0, originX: 0, originZ: 0 });

  // 在 x=10 处筑起实墙，只在 z=20..22 留出缺口
  nav.setRectCostWorld(10.0, 10.9, 0.0, 19.9, NAV_CELL_BLOCKED);

  const rawRes = findGridAStarPath(nav, { x: 2.5, z: 4.5 }, { x: 18.5, z: 4.5 }, { smoothPath: false });
  const smoothRes = findGridAStarPath(nav, { x: 2.5, z: 4.5 }, { x: 18.5, z: 4.5 }, { smoothPath: true });
  assert.equal(rawRes.found, true);
  assert.equal(smoothRes.found, true);
  assert.ok(smoothRes.path.length < rawRes.path.length, '拐点平滑后路径点数应显著少于原始格子路径');

  // 校验所有路径点均处于可行走网格，且确实经过缺口（z >= 20）
  let passedGap = false;
  for (const pt of smoothRes.path) {
    const g = nav.worldToGrid(pt.x, pt.z);
    assert.equal(nav.isWalkable(g.gx, g.gz), true);
    if (pt.z >= 20.0) passedGap = true;
  }
  assert.equal(passedGap, true, 'A* 必须绕过实墙从 z>=20 缺口穿过');

  // 高代价区避让测试（代价 40 的火区位于直线路径上）
  const hazardNav = createNavigationGrid({ width: 20, height: 20, cellSizeMeters: 1.0 });
  hazardNav.setRectCostWorld(8.0, 11.9, 6.0, 13.9, 40);
  const hazardRes = findGridAStarPath(hazardNav, { x: 2.5, z: 10.5 }, { x: 17.5, z: 10.5 }, { smoothPath: false });
  assert.equal(hazardRes.found, true);
  const steppedIntoFire = hazardRes.gridPath.some((g) => hazardNav.getCellCost(g.gx, g.gz) >= 40);
  assert.equal(steppedIntoFire, false, 'A* 应主动绕开高代价火区');

  // 死路安全测试：将目标完全封死
  nav.setRectCostWorld(10.0, 10.9, 20.0, 23.9, NAV_CELL_BLOCKED);
  const blockedRes = findGridAStarPath(nav, { x: 2.5, z: 4.5 }, { x: 18.5, z: 4.5 });
  assert.equal(blockedRes.found, false);
  assert.deepEqual(blockedRes.path, []);
  assert.equal(blockedRes.totalCost, Infinity);
});

test('FlowFieldSolver: 240 群怪绕障收敛、个体分离与 100m 原点漂移 0.000000 误差', () => {
  const nav = createNavigationGrid({ width: 40, height: 40, cellSizeMeters: 1.0, originX: -20, originZ: -20 });
  // 中央障碍墙（x in [-1, 1], z in [-14, 10]），留出上下绕行通道
  nav.setRectCostWorld(-1.0, 1.0, -14.0, 10.0, NAV_CELL_BLOCKED);

  const solver = createFlowFieldSolver(nav);
  const targets = [
    { x: 14.5, z: -4.5 },
    { x: 14.5, z: 6.5 },
  ];

  // 记录缓冲区引用，验证多次重算零重新分配
  const intBufRef = solver.integrationField;
  const fxBufRef = solver.flowDirX;
  const fzBufRef = solver.flowDirZ;

  const build1 = solver.computeForTargets(targets);
  assert.equal(build1.validTargets, 2);
  assert.equal(build1.buildVersion, 1);

  const build2 = solver.computeForTargets(targets);
  assert.equal(build2.buildVersion, 2);
  assert.equal(solver.integrationField, intBufRef);
  assert.equal(solver.flowDirX, fxBufRef);
  assert.equal(solver.flowDirZ, fzBufRef);

  // 生成 240 名群怪位于障碍左侧（x in [-17, -5], z in [-12, 12]）
  const agents = [];
  for (let i = 0; i < 240; i += 1) {
    const col = i % 12;
    const row = Math.floor(i / 12);
    agents.push({
      id: i,
      x: -17.0 + col * 1.0 + ((i % 3) - 1) * 0.12,
      z: -12.0 + row * 1.25,
      speed: 6.0,
    });
  }

  const distToNearestTarget = (a) =>
    Math.min(
      Math.hypot(a.x - targets[0].x, a.z - targets[0].z),
      Math.hypot(a.x - targets[1].x, a.z - targets[1].z)
    );

  const avgDistBefore = agents.reduce((sum, a) => sum + distToNearestTarget(a), 0) / agents.length;

  // 在推进中途模拟 100m 整格世界原点漂移，校验采样流向与积分代价严格 0 误差
  const probeBefore = { x: -8.25, z: 2.75 };
  const sampleBefore = solver.sampleFlowAtWorld(probeBefore.x, probeBefore.z);
  assert.equal(sampleBefore.reachable, true);

  const shiftX = -100;
  const shiftZ = 100;
  solver.applyOriginShift(shiftX, 0, shiftZ, agents);
  targets[0].x += shiftX;
  targets[0].z += shiftZ;
  targets[1].x += shiftX;
  targets[1].z += shiftZ;

  const sampleAfter = solver.sampleFlowAtWorld(probeBefore.x + shiftX, probeBefore.z + shiftZ);
  assert.equal(sampleAfter.reachable, true);
  assert.equal(sampleAfter.integrationCost, sampleBefore.integrationCost);
  assert.equal(Math.abs(sampleAfter.x - sampleBefore.x), 0);
  assert.equal(Math.abs(sampleAfter.z - sampleBefore.z), 0);

  // 推进 220 帧（约 11 秒），验证 240 群怪绕障大幅收敛且绝不穿入阻挡格
  for (let frame = 0; frame < 220; frame += 1) {
    solver.stepCrowdAgents(agents, 0.05, {
      defaultSpeedMetersPerSec: 6.0,
      separationRadiusMeters: 0.85,
      separationStrength: 0.7,
    });
  }

  const avgDistAfter = agents.reduce((sum, a) => sum + distToNearestTarget(a), 0) / agents.length;
  assert.ok(
    avgDistAfter < avgDistBefore * 0.32,
    `240 群怪应显著绕障收敛至目标附近: before=${avgDistBefore.toFixed(2)}m, after=${avgDistAfter.toFixed(2)}m`
  );

  // 校验无任何个体进入障碍格，且没有全部塌缩到同一点
  let minX = Infinity;
  let maxX = -Infinity;
  for (const a of agents) {
    const g = nav.worldToGrid(a.x, a.z);
    assert.equal(nav.isWalkable(g.gx, g.gz), true);
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
  }
  assert.ok(maxX - minX > 1.0, '群体分离应防止 240 名单位塌缩为单点');
});

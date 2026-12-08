// SquadCompanionAi.js — 四主角切换 3 队友协战 AI 模板（直供 FeiTuGameWorld v0.3 并兼容 IControlInput 标准输入协议）。
// 职责：
//   1. 内置林川 / 奥森 / 沈沅 / 王猛 4 角色协战档案（交火距离、低血撤离阈值、编队偏移槽位、闪避冷却）。
//   2. 基于 BehaviorTreeAndFsm 组合标准 4 层优先级行为树：低血避险撤离 -> 集火标定/视野敌人 -> 侧翼掩护/楔形编队跟随 -> 待命，
//      并叠加圆形静态障碍与队友防扎堆局部避障分离向量。
//   3. 每帧直接产出标准 InputSourceAdapter.createInputCommand()（sourceType='squad_ai'），无缝对接 EntityControlRouter。

import {
  ACTION_BITS,
  INPUT_SOURCE_TYPES,
  createInputCommand,
} from '../traversal-optics-kit/InputSourceAdapter.js';
import {
  BT_STATUS,
  createActionNode,
  createBehaviorTree,
  createBlackboard,
  createConditionNode,
  createCooldownDecorator,
  createSelectorNode,
  createSequenceNode,
} from './BehaviorTreeAndFsm.js';

export const SQUAD_TACTICS = Object.freeze({
  FOLLOW_FORMATION: 'follow_formation',
  FLANK_COVER: 'flank_cover',
  FOCUS_FIRE: 'focus_fire',
  HOLD_POSITION: 'hold_position',
});

export const SQUAD_COMPANION_PROFILES = Object.freeze({
  lin_chuan: Object.freeze({
    id: 'lin_chuan',
    role: 'vanguard_striker',
    preferredEngageRangeMeters: 5.5,
    minSafeRangeMeters: 2.4,
    maxAggroRangeMeters: 16.0,
    lowHpRetreatRatio: 0.28,
    rollCooldownSeconds: 2.2,
    useHeavyAttack: false,
  }),
  osen: Object.freeze({
    id: 'osen',
    role: 'support_recon',
    preferredEngageRangeMeters: 8.5,
    minSafeRangeMeters: 4.0,
    maxAggroRangeMeters: 20.0,
    lowHpRetreatRatio: 0.25,
    rollCooldownSeconds: 2.8,
    useHeavyAttack: false,
  }),
  shen_yuan: Object.freeze({
    id: 'shen_yuan',
    role: 'sniper_medic',
    preferredEngageRangeMeters: 12.0,
    minSafeRangeMeters: 6.0,
    maxAggroRangeMeters: 24.0,
    lowHpRetreatRatio: 0.38,
    rollCooldownSeconds: 2.4,
    useHeavyAttack: false,
  }),
  wang_meng: Object.freeze({
    id: 'wang_meng',
    role: 'heavy_breacher',
    preferredEngageRangeMeters: 3.2,
    minSafeRangeMeters: 1.4,
    maxAggroRangeMeters: 15.0,
    lowHpRetreatRatio: 0.2,
    rollCooldownSeconds: 3.0,
    useHeavyAttack: true,
  }),
});

// 3 队友相对队长的默认楔形编队槽位（以队长面朝方向为 +Z，右侧为 +X）
const FORMATION_SLOT_OFFSETS = Object.freeze([
  Object.freeze({ right: -2.4, forward: -2.1 }), // 左后翼
  Object.freeze({ right: 2.4, forward: -2.1 }),  // 右后翼
  Object.freeze({ right: 0.0, forward: -3.6 }),  // 后卫断后
]);

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeXZ(x, z) {
  const len = Math.hypot(x, z);
  if (len < 1e-5) return { x: 0, z: 0, len: 0 };
  return { x: x / len, z: z / len, len };
}

/**
 * 计算叠加障碍物与队友分离斥力后的避障 steering 方向向量（XZ 平面）。
 */
function applyLocalAvoidanceSteering(desiredDirX, desiredDirZ, selfPos, obstacles = [], teammates = []) {
  let steerX = desiredDirX;
  let steerZ = desiredDirZ;

  // 1. 静态圆形障碍避让（带提前感知裕度 +0.85m）
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i];
    const ox = sanitizeFinite(obs.x ?? obs.position?.x, 0);
    const oz = sanitizeFinite(obs.z ?? obs.position?.z, 0);
    const safeDist = Math.max(0.4, sanitizeFinite(obs.radius, 0.7)) + 0.95;
    const dx = selfPos.x - ox;
    const dz = selfPos.z - oz;
    const dist = Math.hypot(dx, dz);
    if (dist < safeDist && dist > 1e-4) {
      const pushWeight = ((safeDist - dist) / safeDist) * 1.9;
      // 沿法向推离并略带切向绕行分量，防正面顶墙死锁
      const nx = dx / dist;
      const nz = dz / dist;
      steerX += (nx - nz * 0.45) * pushWeight;
      steerZ += (nz + nx * 0.45) * pushWeight;
    }
  }

  // 2. 同队队友防扎堆分离（保持 >= 1.6m 舒适间距）
  const teammateSepRadius = 1.65;
  for (let i = 0; i < teammates.length; i += 1) {
    const mate = teammates[i];
    if (!mate || !mate.position) continue;
    const dx = selfPos.x - mate.position.x;
    const dz = selfPos.z - mate.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < teammateSepRadius && dist > 1e-4) {
      const w = ((teammateSepRadius - dist) / teammateSepRadius) * 1.4;
      steerX += (dx / dist) * w;
      steerZ += (dz / dist) * w;
    }
  }

  const out = normalizeXZ(steerX, steerZ);
  return { x: out.x, z: out.z };
}

/**
 * 创建单名协战队友 AI 控制器（内部由确定性行为树驱动，输出标准 IControlInput）。
 */
export function createSquadCompanionAi(options = {}) {
  const profile =
    SQUAD_COMPANION_PROFILES[options.profileId] ||
    options.profile ||
    SQUAD_COMPANION_PROFILES.osen;
  const companionId = String(options.companionId || profile.id || 'companion_0');
  const slotIndex = Math.max(0, Math.floor(sanitizeFinite(options.slotIndex, 0))) % 3;

  const blackboard = createBlackboard({
    tactic: options.tactic || SQUAD_TACTICS.FOLLOW_FORMATION,
    activeBehavior: 'idle',
    targetEnemyId: null,
    moveX: 0,
    moveZ: 0,
    aimYawRadians: 0,
    actionBits: 0,
    holdPosition: null,
  });

  function pickCombatTarget(world) {
    const enemies = Array.isArray(world.enemies) ? world.enemies : [];
    const selfPos = world.self?.position || { x: 0, y: 0, z: 0 };
    const tactic = blackboard.get('tactic');

    // 1. 集火模式或队长显式标定目标优先
    if (world.markedTargetId) {
      const marked = enemies.find(
        (e) => e && e.id === world.markedTargetId && (e.hp === undefined || e.hp > 0)
      );
      if (marked && marked.position) {
        const d = Math.hypot(marked.position.x - selfPos.x, marked.position.z - selfPos.z);
        if (d <= profile.maxAggroRangeMeters * 1.35 || tactic === SQUAD_TACTICS.FOCUS_FIRE) {
          return { enemy: marked, distance: d };
        }
      }
    }

    // 2. 否则挑选视野/仇恨半径内最近存活目标
    let best = null;
    for (let i = 0; i < enemies.length; i += 1) {
      const e = enemies[i];
      if (!e || !e.position || (e.hp !== undefined && e.hp <= 0)) continue;
      const d = Math.hypot(e.position.x - selfPos.x, e.position.z - selfPos.z);
      if (d <= profile.maxAggroRangeMeters && (!best || d < best.distance)) {
        best = { enemy: e, distance: d };
      }
    }
    return best;
  }

  const retreatRollAction = createCooldownDecorator(
    'retreat_roll_cooldown',
    createActionNode('trigger_evade_roll', (ctx) => {
      ctx.blackboard.set('actionBits', ctx.blackboard.get('actionBits', 0) | ACTION_BITS.ROLL);
      return BT_STATUS.SUCCESS;
    }),
    profile.rollCooldownSeconds
  );

  // 行为树根节点：低血撤离 > 集火/交火 > 编队跟随/侧翼掩护 > 待命
  const rootNode = createSelectorNode('squad_companion_root', [
    // 分支 1：低血避险撤离
    createSequenceNode('low_hp_evade', [
      createConditionNode('is_low_hp_with_threat', (ctx) => {
        const self = ctx.world.self || {};
        const hpRatio = sanitizeFinite(self.hpRatio, 1.0);
        if (hpRatio > profile.lowHpRetreatRatio) return false;
        const targetInfo = pickCombatTarget(ctx.world);
        return Boolean(targetInfo && targetInfo.distance < profile.minSafeRangeMeters * 2.2);
      }),
      createActionNode('execute_retreat', (ctx) => {
        const selfPos = ctx.world.self.position;
        const threat = pickCombatTarget(ctx.world).enemy;
        const away = normalizeXZ(selfPos.x - threat.position.x, selfPos.z - threat.position.z);
        const steered = applyLocalAvoidanceSteering(
          away.x,
          away.z,
          selfPos,
          ctx.world.obstacles,
          ctx.world.teammates
        );
        ctx.blackboard.set('activeBehavior', 'evade_retreat');
        ctx.blackboard.set('targetEnemyId', threat.id);
        ctx.blackboard.set('moveX', steered.x);
        ctx.blackboard.set('moveZ', steered.z);
        ctx.blackboard.set('aimYawRadians', Math.atan2(-away.x, -away.z));
        ctx.blackboard.set('actionBits', ACTION_BITS.SPRINT);
        retreatRollAction.tick(ctx);
        return BT_STATUS.SUCCESS;
      }),
    ]),

    // 分支 2：集火标定目标 / 自动交火
    createSequenceNode('engage_combat', [
      createConditionNode('has_combat_target', (ctx) => Boolean(pickCombatTarget(ctx.world))),
      createActionNode('execute_combat', (ctx) => {
        const selfPos = ctx.world.self.position;
        const { enemy, distance } = pickCombatTarget(ctx.world);
        const toEnemy = normalizeXZ(enemy.position.x - selfPos.x, enemy.position.z - selfPos.z);
        const tactic = ctx.blackboard.get('tactic');

        let desiredX = 0;
        let desiredZ = 0;
        let bits = 0;

        if (distance > profile.preferredEngageRangeMeters + 0.9) {
          // 追击至理想射程
          desiredX = toEnemy.x;
          desiredZ = toEnemy.z;
          if (distance > profile.preferredEngageRangeMeters + 4.0) {
            bits |= ACTION_BITS.SPRINT;
          }
        } else if (distance < profile.minSafeRangeMeters) {
          // 过近后撤拉开身位
          desiredX = -toEnemy.x;
          desiredZ = -toEnemy.z;
        } else if (tactic === SQUAD_TACTICS.FLANK_COVER) {
          // 侧翼横移拉枪线（左右依槽位错开）
          const sideSign = slotIndex % 2 === 0 ? 1 : -1;
          desiredX = -toEnemy.z * sideSign * 0.65;
          desiredZ = toEnemy.x * sideSign * 0.65;
        }

        if (distance <= profile.preferredEngageRangeMeters + 1.5) {
          bits |= profile.useHeavyAttack ? ACTION_BITS.ATTACK_HEAVY : ACTION_BITS.ATTACK_LIGHT;
        }

        const steered =
          Math.hypot(desiredX, desiredZ) > 0.05
            ? applyLocalAvoidanceSteering(
                desiredX,
                desiredZ,
                selfPos,
                ctx.world.obstacles,
                ctx.world.teammates
              )
            : { x: 0, z: 0 };

        ctx.blackboard.set(
          'activeBehavior',
          ctx.world.markedTargetId === enemy.id ? 'focus_fire' : 'engage_enemy'
        );
        ctx.blackboard.set('targetEnemyId', enemy.id);
        ctx.blackboard.set('moveX', steered.x);
        ctx.blackboard.set('moveZ', steered.z);
        ctx.blackboard.set('aimYawRadians', Math.atan2(toEnemy.x, toEnemy.z));
        ctx.blackboard.set('actionBits', bits);
        return BT_STATUS.SUCCESS;
      }),
    ]),

    // 分支 3：编队跟随 / 坚守点位
    createActionNode('follow_leader_formation', (ctx) => {
      const selfPos = ctx.world.self?.position || { x: 0, y: 0, z: 0 };
      const leader = ctx.world.leader || { position: { x: 0, y: 0, z: 0 }, yawRadians: 0 };
      const tactic = ctx.blackboard.get('tactic');
      const holdPos = ctx.blackboard.get('holdPosition');

      let goalX;
      let goalZ;
      if (tactic === SQUAD_TACTICS.HOLD_POSITION && holdPos) {
        goalX = holdPos.x;
        goalZ = holdPos.z;
      } else {
        const yaw = sanitizeFinite(leader.yawRadians, 0);
        const fwdX = Math.sin(yaw);
        const fwdZ = Math.cos(yaw);
        const rightX = -Math.cos(yaw);
        const rightZ = Math.sin(yaw);
        const offset = FORMATION_SLOT_OFFSETS[slotIndex];
        goalX = leader.position.x + rightX * offset.right + fwdX * offset.forward;
        goalZ = leader.position.z + rightZ * offset.right + fwdZ * offset.forward;
      }

      const toGoal = normalizeXZ(goalX - selfPos.x, goalZ - selfPos.z);
      if (toGoal.len < 0.55) {
        ctx.blackboard.set('activeBehavior', 'formation_idle');
        ctx.blackboard.set('targetEnemyId', null);
        ctx.blackboard.set('moveX', 0);
        ctx.blackboard.set('moveZ', 0);
        ctx.blackboard.set('aimYawRadians', sanitizeFinite(leader.yawRadians, 0));
        ctx.blackboard.set('actionBits', 0);
        return BT_STATUS.SUCCESS;
      }

      const steered = applyLocalAvoidanceSteering(
        toGoal.x,
        toGoal.z,
        selfPos,
        ctx.world.obstacles,
        ctx.world.teammates
      );
      let bits = 0;
      if (toGoal.len > 5.0) bits |= ACTION_BITS.SPRINT;

      ctx.blackboard.set('activeBehavior', 'follow_formation');
      ctx.blackboard.set('targetEnemyId', null);
      ctx.blackboard.set('moveX', steered.x);
      ctx.blackboard.set('moveZ', steered.z);
      ctx.blackboard.set('aimYawRadians', Math.atan2(steered.x, steered.z));
      ctx.blackboard.set('actionBits', bits);
      return BT_STATUS.SUCCESS;
    }),
  ]);

  const tree = createBehaviorTree(rootNode, blackboard);
  let seqCounter = 0;

  function setTactic(nextTactic, holdPosition = null) {
    blackboard.set('tactic', nextTactic || SQUAD_TACTICS.FOLLOW_FORMATION);
    if (holdPosition) {
      blackboard.set('holdPosition', { x: holdPosition.x, y: holdPosition.y || 0, z: holdPosition.z });
    }
  }

  /**
   * 推进一帧协战决策，直接返回标准化 InputCommand（100% 兼容 InputSourceAdapter）。
   */
  function update(deltaSeconds, worldContext = {}) {
    tree.tick(deltaSeconds, worldContext);
    seqCounter += 1;

    const command = createInputCommand({
      seq: seqCounter,
      tick: sanitizeFinite(worldContext.tick, seqCounter),
      moveX: blackboard.get('moveX', 0),
      moveZ: blackboard.get('moveZ', 0),
      aimYawRadians: blackboard.get('aimYawRadians', 0),
      aimPitchRadians: 0,
      actionBits: blackboard.get('actionBits', 0),
      sourceType: INPUT_SOURCE_TYPES.SQUAD_AI,
      slotId: companionId,
    });

    return {
      companionId,
      profileId: profile.id,
      activeBehavior: blackboard.get('activeBehavior', 'idle'),
      targetEnemyId: blackboard.get('targetEnemyId', null),
      tactic: blackboard.get('tactic'),
      command,
    };
  }

  return {
    companionId,
    profile,
    blackboard,
    setTactic,
    update,
    reset: () => tree.reset(),
  };
}

/**
 * 批量编排 3 队友协战小队（支持四主角任意切换队长后其余 3 人无缝切入协战 AI）。
 */
export function createSquadCompanionDirector(memberSpecs = []) {
  const companionsById = new Map();
  let leaderId = memberSpecs[0]?.companionId || 'lin_chuan';

  memberSpecs.forEach((spec, idx) => {
    const ai = createSquadCompanionAi({ ...spec, slotIndex: spec.slotIndex ?? idx % 3 });
    companionsById.set(ai.companionId, ai);
  });

  function setLeader(nextLeaderId) {
    leaderId = String(nextLeaderId || leaderId);
  }

  function setSquadTactic(tactic, holdPosition = null) {
    for (const ai of companionsById.values()) {
      ai.setTactic(tactic, holdPosition);
    }
  }

  function updateAll(deltaSeconds, { membersById = {}, enemies = [], obstacles = [], markedTargetId = null, tick = 0 } = {}) {
    const leaderState = membersById[leaderId] || { position: { x: 0, y: 0, z: 0 }, yawRadians: 0 };
    const results = {};
    const allMemberStates = Object.values(membersById);

    for (const [id, ai] of companionsById.entries()) {
      if (id === leaderId) continue; // 当前由玩家手控的主角不走协战 AI
      const selfState = membersById[id];
      if (!selfState) continue;
      const teammates = allMemberStates.filter((m) => m && m.id !== id);
      results[id] = ai.update(deltaSeconds, {
        self: selfState,
        leader: leaderState,
        teammates,
        enemies,
        obstacles,
        markedTargetId,
        tick,
      });
    }

    return {
      leaderId,
      companionDecisions: results,
    };
  }

  return {
    companionsById,
    setLeader,
    getLeaderId: () => leaderId,
    setSquadTactic,
    updateAll,
  };
}

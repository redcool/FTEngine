// ActionGraphSchema.js — FTEngine v0.5.5.0 魂系分层动作图纯 JSON Schema 校验器与三套内置预设（<= 260L）。
// 落实 DESIGN-ENG-ANIM-ACTION-001 & 圆桌条款 #2/#4：
//   - 拒绝悬空目标态、非法 [0,1] 相位窗口、>10 混合槽位预算与非法 additiveChannels；
//   - 原生建模机甲双肩炮 additiveChannels: [{ id, socketId, cooldownSec, durationSec, clipName }]。

export const ACTION_LAYER_NAMES = Object.freeze({
  L0_BASE: 'base',
  L1_MASKED: 'masked',
  L2_ADDITIVE: 'additive',
  L3_IK_PROCEDURAL: 'ik_procedural',
});

export const WEAPON_STANCES = Object.freeze({
  MELEE_ONE_HAND_SHIELD: 'melee_one_hand_shield',
  MELEE_TWO_HAND: 'melee_two_hand',
  MELEE_DUAL_WIELD: 'melee_dual_wield',
  RANGED_AIM: 'ranged_aim',
  MECH_PILOT: 'mech_pilot',
});

export const SECONDARY_ACTION_MODES = Object.freeze({
  GUARD_SHIELD: 'guard_shield',
  GUARD_WEAPON: 'guard_weapon',
  RANGED_AIM: 'ranged_aim',
});

export const HIT_REACT_TIERS = Object.freeze({
  T0_MICRO_FLINCH: 0,
  T1_LIGHT_STAGGER: 1,
  T2_HEAVY_KNOCKBACK: 2,
  T3_KNOCKDOWN: 3,
});

export const HARD_MAX_ACTION_BLEND_SLOTS = 10;
export const NORMAL_TARGET_ACTION_BLEND_SLOTS = 5;

function isValidRange01(pair) {
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    Number.isFinite(Number(pair[0])) &&
    Number.isFinite(Number(pair[1])) &&
    pair[0] >= 0 &&
    pair[1] <= 1 &&
    pair[0] <= pair[1]
  );
}

/** 静态校验纯 JSON ActionGraph / MoveSetProfile（拒绝悬空跳转、越界相位窗与超预算混合槽位）。 */
export function validateActionGraph(graph) {
  const errors = [];
  if (!graph || typeof graph !== 'object') {
    return { valid: false, errors: ['ActionGraph 必须是有效对象'] };
  }
  const states = graph.states;
  if (!states || typeof states !== 'object' || Object.keys(states).length === 0) {
    return { valid: false, errors: ['ActionGraph.states 不能为空'] };
  }
  const stateIds = new Set(Object.keys(states));
  if (!graph.initialState || !stateIds.has(graph.initialState)) {
    errors.push(`initialState "${graph.initialState}" 不存在于 states 表中`);
  }

  const maxSlots = Number(graph.maxActiveBlendSlots ?? HARD_MAX_ACTION_BLEND_SLOTS);
  const normalSlots = Number(graph.normalSlotBudget ?? NORMAL_TARGET_ACTION_BLEND_SLOTS);
  if (!Number.isFinite(maxSlots) || maxSlots < 2 || maxSlots > HARD_MAX_ACTION_BLEND_SLOTS) {
    errors.push(`maxActiveBlendSlots 必须在 [2, ${HARD_MAX_ACTION_BLEND_SLOTS}] 区间，实得 ${maxSlots}`);
  }
  if (!Number.isFinite(normalSlots) || normalSlots < 1 || normalSlots > maxSlots) {
    errors.push(`normalSlotBudget 必须在 [1, ${maxSlots}] 区间，实得 ${normalSlots}`);
  }

  for (const [id, node] of Object.entries(states)) {
    if (!node || typeof node !== 'object') {
      errors.push(`状态 "${id}" 定义必须为对象`);
      continue;
    }
    if (typeof node.clip !== 'string' || node.clip.length === 0) {
      errors.push(`状态 "${id}" 缺少有效 clip 名称`);
    }
    const dur = Number(node.durationSec);
    if (!Number.isFinite(dur) || dur <= 0) {
      errors.push(`状态 "${id}" durationSec 必须 > 0，实得 ${node.durationSec}`);
    }
    const p = node.phases || {};
    for (const key of ['windup', 'active', 'cancelWindow', 'recovery', 'hyperArmor']) {
      if (p[key] !== undefined && p[key] !== null && !isValidRange01(p[key])) {
        errors.push(`状态 "${id}" 相位窗口 phases.${key} 非法（要求 [a,b] 且 0<=a<=b<=1）`);
      }
    }
    if (node.nextComboState && !stateIds.has(node.nextComboState)) {
      errors.push(`状态 "${id}" nextComboState "${node.nextComboState}" 为悬空状态`);
    }
    if (node.onCompleteState && !stateIds.has(node.onCompleteState)) {
      errors.push(`状态 "${id}" onCompleteState "${node.onCompleteState}" 为悬空状态`);
    }
    if (node.chargeUpgradeState && !stateIds.has(node.chargeUpgradeState)) {
      errors.push(`状态 "${id}" chargeUpgradeState "${node.chargeUpgradeState}" 为悬空状态`);
    }
    if (Array.isArray(node.transitions)) {
      for (const tr of node.transitions) {
        if (!tr || typeof tr.to !== 'string' || !stateIds.has(tr.to)) {
          errors.push(`状态 "${id}" transition 目标 "${tr?.to}" 不存在`);
        }
      }
    }
  }

  if (graph.additiveChannels !== undefined) {
    if (!Array.isArray(graph.additiveChannels)) {
      errors.push('additiveChannels 必须为数组');
    } else {
      const seen = new Set();
      for (const ch of graph.additiveChannels) {
        if (!ch || typeof ch.id !== 'string' || !ch.id) {
          errors.push('additiveChannel 缺少有效 id');
          continue;
        }
        if (seen.has(ch.id)) errors.push(`additiveChannel id 重复: "${ch.id}"`);
        seen.add(ch.id);
        if (typeof ch.socketId !== 'string' || !ch.socketId) {
          errors.push(`additiveChannel "${ch.id}" 缺少 socketId`);
        }
        if (!Number.isFinite(Number(ch.cooldownSec)) || Number(ch.cooldownSec) < 0) {
          errors.push(`additiveChannel "${ch.id}" cooldownSec 必须 >= 0`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function buildCommonBaseStates() {
  return {
    Idle: { clip: 'Idle', durationSec: 1.0, looping: true, phases: {} },
    Locomotion: { clip: 'Walk', durationSec: 0.8, looping: true, phases: {} },
    Sprint: { clip: 'Run', durationSec: 0.55, looping: true, phases: {} },
    Crouch: { clip: 'Crouch', durationSec: 0.9, looping: true, phases: {} },
    Jump: { clip: 'Jump', durationSec: 0.65, looping: false, onCompleteState: 'Idle', phases: {} },
    DodgeRoll: {
      clip: 'DodgeRoll', durationSec: 0.52, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.12], active: [0.12, 0.65], cancelWindow: [0.62, 0.95], recovery: [0.65, 1.0] },
      velocityCurve: [0.2, 1.0, 0.85, 0.25, 0.0],
    },
    Backstep: {
      clip: 'Backstep', durationSec: 0.42, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.12], active: [0.12, 0.58], cancelWindow: [0.55, 0.95], recovery: [0.58, 1.0] },
      velocityCurve: [-0.9, -0.7, -0.3, 0.0],
    },
    LightAttack1: {
      clip: 'AttackLight1', durationSec: 0.56, looping: false, onCompleteState: 'Idle',
      nextComboState: 'LightAttack2', chargeUpgradeState: 'HeavyChargeLoop', chargeUpgradeWindowSec: 0.22,
      phases: { windup: [0.0, 0.36], active: [0.36, 0.58], cancelWindow: [0.56, 0.86], recovery: [0.58, 1.0] },
      velocityCurve: [0.15, 0.65, 0.25, 0.0],
    },
    LightAttack2: {
      clip: 'AttackLight2', durationSec: 0.58, looping: false, onCompleteState: 'Idle',
      nextComboState: 'LightAttack3',
      phases: { windup: [0.0, 0.34], active: [0.34, 0.56], cancelWindow: [0.54, 0.85], recovery: [0.56, 1.0] },
      velocityCurve: [0.2, 0.72, 0.2, 0.0],
    },
    LightAttack3: {
      clip: 'AttackLight3', durationSec: 0.76, looping: false, onCompleteState: 'Idle', isComboFinisher: true,
      phases: { windup: [0.0, 0.32], active: [0.32, 0.52], cancelWindow: [0.78, 0.96], recovery: [0.52, 1.0] },
      velocityCurve: [0.25, 0.9, 0.35, 0.0, 0.0],
    },
    HeavyChargeLoop: {
      clip: 'ChargeLoop', durationSec: 0.9, looping: true,
      phases: { windup: [0.0, 1.0], hyperArmor: [0.45, 1.0] },
      velocityCurve: [0.0, 0.0],
    },
    HeavyChargeRelease: {
      clip: 'AttackHeavy', durationSec: 0.78, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.22], active: [0.22, 0.52], cancelWindow: [0.74, 0.96], recovery: [0.52, 1.0], hyperArmor: [0.08, 0.55] },
      velocityCurve: [0.35, 1.0, 0.4, 0.0],
    },
    HeavyAttack: {
      clip: 'AttackHeavy', durationSec: 0.72, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.36], active: [0.36, 0.58], cancelWindow: [0.72, 0.95], recovery: [0.58, 1.0], hyperArmor: [0.2, 0.58] },
      velocityCurve: [0.2, 0.85, 0.3, 0.0],
    },
    JumpHeavyAttack: {
      clip: 'JumpAttack', durationSec: 0.74, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.3], active: [0.3, 0.62], cancelWindow: [0.76, 0.96], recovery: [0.62, 1.0], hyperArmor: [0.22, 0.62] },
      velocityCurve: [0.85, 0.95, 0.35, 0.0],
    },
    SprintAttack: {
      clip: 'SprintAttack', durationSec: 0.66, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.28], active: [0.28, 0.56], cancelWindow: [0.66, 0.92], recovery: [0.56, 1.0] },
      velocityCurve: [1.0, 0.9, 0.3, 0.0],
    },
    RollAttack: {
      clip: 'RollAttack', durationSec: 0.58, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.26], active: [0.26, 0.54], cancelWindow: [0.62, 0.92], recovery: [0.54, 1.0] },
      velocityCurve: [0.75, 0.55, 0.15, 0.0],
    },
    CrouchBackstab: {
      clip: 'Backstab', durationSec: 0.7, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.22], active: [0.22, 0.58], cancelWindow: [0.78, 0.96], recovery: [0.58, 1.0], hyperArmor: [0.1, 0.7] },
      velocityCurve: [0.5, 0.2, 0.0],
    },
    GuardCounter: {
      clip: 'GuardCounter', durationSec: 0.64, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.24], active: [0.24, 0.56], cancelWindow: [0.68, 0.94], recovery: [0.56, 1.0], hyperArmor: [0.08, 0.56] },
      velocityCurve: [0.4, 0.9, 0.25, 0.0],
    },
    CounterAfterHit: {
      clip: 'CounterStrike', durationSec: 0.6, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.2], active: [0.2, 0.52], cancelWindow: [0.66, 0.92], recovery: [0.52, 1.0], hyperArmor: [0.0, 0.45] },
      velocityCurve: [0.45, 0.8, 0.2, 0.0],
    },
    CriticalRiposte: {
      clip: 'Riposte', durationSec: 0.92, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.18], active: [0.18, 0.66], cancelWindow: [0.85, 0.98], recovery: [0.66, 1.0], hyperArmor: [0.0, 0.85] },
      velocityCurve: [0.3, 0.1, 0.0],
    },
    GuardBreak: {
      clip: 'GuardBreak', durationSec: 0.88, looping: false, onCompleteState: 'Idle',
      phases: { windup: [0.0, 0.15], recovery: [0.15, 1.0] },
      velocityCurve: [-0.4, -0.15, 0.0],
    },
    HitReactT1: {
      clip: 'HitReactLight', durationSec: 0.34, looping: false, onCompleteState: 'Idle',
      phases: { recovery: [0.0, 1.0], cancelWindow: [0.7, 1.0] },
      velocityCurve: [-0.35, -0.1, 0.0],
    },
    HitReactT2: {
      clip: 'HitReactHeavy', durationSec: 0.58, looping: false, onCompleteState: 'Idle',
      phases: { recovery: [0.0, 1.0], cancelWindow: [0.62, 1.0] },
      velocityCurve: [-0.75, -0.35, -0.05, 0.0],
    },
    HitReactT3: {
      clip: 'Knockdown', durationSec: 1.05, looping: false, onCompleteState: 'Idle',
      phases: { recovery: [0.0, 1.0] },
      velocityCurve: [-0.9, -0.4, 0.0, 0.0],
    },
  };
}

/** 魂系近战预设（单手+盾 / 双手持 / 双持武器；支持 0ms 起手转蓄力、防御反击与全套派生）。 */
export function createSoulsMeleeMoveSetProfile(overrides = {}) {
  return {
    id: overrides.id || 'souls_melee_standard',
    weaponStance: overrides.weaponStance || WEAPON_STANCES.MELEE_ONE_HAND_SHIELD,
    allowChargeUpgrade: overrides.allowChargeUpgrade !== false,
    guardCounterWindowSec: Number(overrides.guardCounterWindowSec ?? 0.45),
    t2CounterWindowSec: Number(overrides.t2CounterWindowSec ?? 0.45),
    normalSlotBudget: NORMAL_TARGET_ACTION_BLEND_SLOTS,
    maxActiveBlendSlots: HARD_MAX_ACTION_BLEND_SLOTS,
    initialState: 'Idle',
    upperBodyClips: { guardShield: 'GuardShield', guardWeapon: 'GuardWeapon', aimUpper: 'AimRifle' },
    additiveClips: { microFlinch: 'MicroFlinch' },
    additiveChannels: overrides.additiveChannels || [],
    states: buildCommonBaseStates(),
  };
}

/** 远程武器预设（次动作自动切换为 L1 瞄准姿态而非防御，支持禁用蓄力升级）。 */
export function createRangedAimMoveSetProfile(overrides = {}) {
  const base = createSoulsMeleeMoveSetProfile({
    id: overrides.id || 'ranged_rifle_aim',
    weaponStance: WEAPON_STANCES.RANGED_AIM,
    allowChargeUpgrade: overrides.allowChargeUpgrade ?? false,
    ...overrides,
  });
  return base;
}

/** 71 骨乘机甲预设（原生双肩炮独立 L2 叠加通道，与步行/瞄准/近战并行零打断）。 */
export function createMechDualCannonMoveSetProfile(overrides = {}) {
  return createSoulsMeleeMoveSetProfile({
    id: overrides.id || 'mech_71bone_dual_cannon',
    weaponStance: WEAPON_STANCES.MECH_PILOT,
    allowChargeUpgrade: overrides.allowChargeUpgrade !== false,
    additiveChannels: [
      { id: 'ShoulderCannonLeft', socketId: 'Socket_ShoulderCannon_L', cooldownSec: 0.35, durationSec: 0.28, clipName: 'CannonRecoilL', recoilLayerWeight: 0.85 },
      { id: 'ShoulderCannonRight', socketId: 'Socket_ShoulderCannon_R', cooldownSec: 0.35, durationSec: 0.28, clipName: 'CannonRecoilR', recoilLayerWeight: 0.85 },
    ],
    ...overrides,
  });
}

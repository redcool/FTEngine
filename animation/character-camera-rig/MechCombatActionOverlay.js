// MechCombatActionOverlay.js — 71 骨机甲 / 50 骨人形 16 套战斗动作通道与持续战斗架势零 GC 求解器（FTEngine v0.2.5.0 Phase L2B 拆解）。

import {
  MECH_COMBAT_ACTIONS,
  MECH_COMBAT_DURATIONS,
  clampScalar,
  sanitizeFinite,
} from './MechRigProfilesAndMath.js';

export function createMechCombatActionOverlay({ isHumanoidArchetype = false, onTriggerRecoil = null } = {}) {
  const combatStance = {
    stressed: false,
    guarding: false,
    downed: false,
  };
  let activeCombatAction = null;

  // 预分配复用叠加输出槽，稳态每帧零新对象分配
  const out = {
    hipY: 0,
    hipX: 0,
    hipZ: 0,
    hipPitch: 0,
    hipRoll: 0,
    spineYaw: 0,
    spinePitch: 0,
    headPitch: 0,
    leftThigh: 0,
    rightThigh: 0,
    leftKnee: 0,
    rightKnee: 0,
    leftArmPitch: 0,
    rightArmPitch: 0,
    leftElbow: 0,
    rightElbow: 0,
  };

  function zeroOverlay() {
    out.hipY = 0;
    out.hipX = 0;
    out.hipZ = 0;
    out.hipPitch = 0;
    out.hipRoll = 0;
    out.spineYaw = 0;
    out.spinePitch = 0;
    out.headPitch = 0;
    out.leftThigh = 0;
    out.rightThigh = 0;
    out.leftKnee = 0;
    out.rightKnee = 0;
    out.leftArmPitch = 0;
    out.rightArmPitch = 0;
    out.leftElbow = 0;
    out.rightElbow = 0;
  }

  function triggerCombatAction(actionType, actionOptions = {}) {
    const type = String(actionType || '');
    if (!Object.values(MECH_COMBAT_ACTIONS).includes(type)) return false;

    if (type === MECH_COMBAT_ACTIONS.COMBAT_IDLE_STRESSED) {
      combatStance.stressed = true;
      return true;
    }

    const isKnockdown = type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH;
    const isRevive = type === MECH_COMBAT_ACTIONS.REVIVE_STANDUP;
    const durationSec = Math.max(
      0.1,
      sanitizeFinite(actionOptions.durationSec, MECH_COMBAT_DURATIONS[type] || 0.65)
    );

    if (isKnockdown) combatStance.downed = true;
    if (isRevive) combatStance.downed = false;

    activeCombatAction = {
      type,
      elapsed: 0,
      durationSec,
      clampWhenFinished:
        actionOptions.clampWhenFinished !== undefined ? Boolean(actionOptions.clampWhenFinished) : isKnockdown,
      intensity: clampScalar(sanitizeFinite(actionOptions.intensity, 1.0), 0.3, 1.6),
      onComplete: typeof actionOptions.onComplete === 'function' ? actionOptions.onComplete : null,
      completedNotified: false,
    };

    if (typeof onTriggerRecoil === 'function') {
      if (type === MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON) {
        onTriggerRecoil('both', 1.35 * activeCombatAction.intensity);
      } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_2) {
        onTriggerRecoil('left', 1.0 * activeCombatAction.intensity);
      } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_2) {
        onTriggerRecoil('right', 1.15 * activeCombatAction.intensity);
      }
    }
    return true;
  }

  function setCombatStance(patch = {}) {
    if (patch.stressed !== undefined) combatStance.stressed = Boolean(patch.stressed);
    if (patch.guarding !== undefined) combatStance.guarding = Boolean(patch.guarding);
    if (patch.downed !== undefined) {
      combatStance.downed = Boolean(patch.downed);
      if (!combatStance.downed && activeCombatAction?.type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH) {
        activeCombatAction = null;
      }
    }
    return { ...combatStance };
  }

  function evaluateCombatOverlay(deltaSeconds, idleTimeSeconds) {
    zeroOverlay();

    if (combatStance.stressed) {
      const tremor = Math.sin(idleTimeSeconds * 16.0) * 0.035;
      out.hipY -= isHumanoidArchetype ? 0.04 : 0.09;
      out.spinePitch += 0.14 + tremor * 0.6;
      out.hipRoll += tremor;
      out.leftElbow += 0.22;
      out.rightElbow += 0.22;
    }
    if (combatStance.guarding) {
      out.hipY -= isHumanoidArchetype ? 0.08 : 0.16;
      out.spinePitch += 0.16;
      out.spineYaw -= 0.26;
      out.leftArmPitch += 0.92;
      out.leftElbow += 0.85;
      out.leftKnee += 0.28;
      out.rightKnee += 0.24;
    }

    if (!activeCombatAction) {
      if (combatStance.downed) {
        out.hipY -= isHumanoidArchetype ? 0.48 : 0.82;
        out.hipPitch += 0.68;
        out.spinePitch += 0.42;
        out.headPitch += 0.35;
        out.leftThigh += 0.72;
        out.rightThigh += 0.72;
        out.leftKnee += 1.38;
        out.rightKnee += 1.38;
        out.leftArmPitch -= 0.28;
        out.rightArmPitch -= 0.28;
      }
      return out;
    }

    activeCombatAction.elapsed += deltaSeconds;
    const rawT = activeCombatAction.elapsed / activeCombatAction.durationSec;
    const t = clampScalar(rawT, 0, 1);
    const k = activeCombatAction.intensity;
    const bell = Math.sin(t * Math.PI);
    const strike = t < 0.38 ? Math.sin((t / 0.38) * Math.PI * 0.5) : Math.cos(((t - 0.38) / 0.62) * Math.PI * 0.5);
    const smoothIn = t * t * (3 - 2 * t);
    const type = activeCombatAction.type;

    if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_1) {
      out.spineYaw -= 0.45 * Math.sin(t * Math.PI * 2) * k;
      out.leftArmPitch += 0.95 * bell * k;
      out.leftElbow += 0.52 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_2) {
      out.leftArmPitch += 1.28 * strike * k;
      out.leftElbow += 0.28 * strike * k;
      out.spineYaw -= 0.22 * strike * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_LEFT_3) {
      const slam = t < 0.45 ? 1.55 * (t / 0.45) : 1.55 - 1.9 * ((t - 0.45) / 0.55);
      out.leftArmPitch += slam * k;
      out.spinePitch += (t > 0.45 ? 0.34 * Math.sin(((t - 0.45) / 0.55) * Math.PI) : -0.18 * (t / 0.45)) * k;
      out.hipY -= (t > 0.45 ? 0.16 * Math.sin(((t - 0.45) / 0.55) * Math.PI) : 0) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1) {
      out.spineYaw += 0.48 * Math.sin(t * Math.PI * 2) * k;
      out.rightArmPitch += 1.02 * bell * k;
      out.rightElbow += 0.48 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_2) {
      out.rightArmPitch += 1.32 * strike * k;
      out.rightElbow += 0.26 * strike * k;
      out.spineYaw += 0.24 * strike * k;
      out.spinePitch -= 0.16 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_RIGHT_3) {
      const heavy = t < 0.48 ? 1.65 * (t / 0.48) : 1.65 - 2.05 * ((t - 0.48) / 0.52);
      out.rightArmPitch += heavy * k;
      out.spineYaw += (t < 0.48 ? -0.35 : 0.42) * bell * k;
      out.spinePitch += (t > 0.48 ? 0.36 * Math.sin(((t - 0.48) / 0.52) * Math.PI) : -0.2) * k;
    } else if (type === MECH_COMBAT_ACTIONS.ATTACK_SHOULDER_CANNON) {
      const brace = Math.sin(t * Math.PI);
      const kick = t > 0.28 && t < 0.72 ? Math.sin(((t - 0.28) / 0.44) * Math.PI) : 0;
      out.hipY -= (isHumanoidArchetype ? 0.18 : 0.34) * brace * k;
      out.hipZ -= (isHumanoidArchetype ? 0.12 : 0.24) * kick * k;
      out.leftKnee += 0.56 * brace * k;
      out.rightKnee += 0.56 * brace * k;
      out.leftThigh += 0.34 * brace * k;
      out.rightThigh += 0.34 * brace * k;
      out.spinePitch += (0.18 * brace - 0.42 * kick) * k;
      out.leftArmPitch += (0.72 * brace - 0.36 * kick) * k;
      out.rightArmPitch += (0.72 * brace - 0.36 * kick) * k;
      out.leftElbow += 0.65 * brace * k;
      out.rightElbow += 0.65 * brace * k;
    } else if (type === MECH_COMBAT_ACTIONS.HIT_LIGHT) {
      out.spinePitch -= 0.16 * bell * k;
      out.hipRoll += 0.12 * bell * k;
      out.leftElbow += 0.3 * bell * k;
      out.rightElbow += 0.3 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.HIT_HEAVY) {
      out.hipY -= (isHumanoidArchetype ? 0.14 : 0.26) * bell * k;
      out.hipZ -= (isHumanoidArchetype ? 0.16 : 0.3) * bell * k;
      out.spinePitch -= 0.48 * bell * k;
      out.spineYaw += 0.38 * bell * k;
      out.headPitch -= 0.35 * bell * k;
      out.leftArmPitch += 0.45 * bell * k;
      out.rightArmPitch -= 0.35 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.KNOCKDOWN_DEATH) {
      out.hipY -= (isHumanoidArchetype ? 0.48 : 0.82) * smoothIn;
      out.hipPitch += 0.68 * smoothIn;
      out.spinePitch += 0.42 * smoothIn;
      out.headPitch += 0.35 * smoothIn;
      out.leftThigh += 0.72 * smoothIn;
      out.rightThigh += 0.72 * smoothIn;
      out.leftKnee += 1.38 * smoothIn;
      out.rightKnee += 1.38 * smoothIn;
      out.leftArmPitch -= 0.28 * smoothIn;
      out.rightArmPitch -= 0.28 * smoothIn;
    } else if (type === MECH_COMBAT_ACTIONS.REVIVE_STANDUP) {
      const remain = 1 - smoothIn;
      out.hipY -= (isHumanoidArchetype ? 0.48 : 0.82) * remain;
      out.hipPitch += 0.68 * remain;
      out.spinePitch += 0.42 * remain;
      out.leftThigh += 0.72 * remain;
      out.rightThigh += 0.72 * remain;
      out.leftKnee += 1.38 * remain;
      out.rightKnee += 1.38 * remain;
    } else if (type === MECH_COMBAT_ACTIONS.USE_ITEM) {
      out.leftArmPitch += 0.86 * bell * k;
      out.leftElbow += 1.05 * bell * k;
      out.headPitch += 0.24 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.GUARD_BRACE) {
      out.hipY -= (isHumanoidArchetype ? 0.1 : 0.2) * bell * k;
      out.spinePitch += 0.2 * bell * k;
      out.spineYaw -= 0.32 * bell * k;
      out.leftArmPitch += 1.05 * bell * k;
      out.leftElbow += 0.92 * bell * k;
      out.leftKnee += 0.32 * bell * k;
      out.rightKnee += 0.28 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.EVADE_STEP) {
      out.hipX += (isHumanoidArchetype ? 0.38 : 0.55) * bell * k;
      out.hipRoll -= 0.22 * bell * k;
      out.leftKnee += 0.42 * bell * k;
      out.rightThigh -= 0.35 * bell * k;
    } else if (type === MECH_COMBAT_ACTIONS.VICTORY_POSE) {
      out.rightArmPitch += 1.65 * bell * k;
      out.rightElbow += 0.35 * bell * k;
      out.spinePitch -= 0.16 * bell * k;
      out.headPitch -= 0.18 * bell * k;
    }

    if (rawT >= 1) {
      if (activeCombatAction.clampWhenFinished) {
        if (!activeCombatAction.completedNotified) {
          activeCombatAction.completedNotified = true;
          activeCombatAction.onComplete?.({ action: activeCombatAction.type, clamped: true });
        }
      } else {
        const doneAction = activeCombatAction;
        activeCombatAction = null;
        doneAction.onComplete?.({ action: doneAction.type, clamped: false });
      }
    }
    return out;
  }

  function reset() {
    activeCombatAction = null;
    combatStance.stressed = false;
    combatStance.guarding = false;
    combatStance.downed = false;
  }

  return {
    triggerCombatAction,
    setCombatStance,
    evaluateCombatOverlay,
    reset,
    getCombatState: () => ({
      activeCombatAction: activeCombatAction ? activeCombatAction.type : null,
      combatStance: { ...combatStance },
    }),
    getActiveActionType: () => (activeCombatAction ? activeCombatAction.type : null),
    getStanceSnapshot: () => ({ ...combatStance }),
  };
}

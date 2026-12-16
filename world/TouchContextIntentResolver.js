// TouchContextIntentResolver.js — FTEngine v0.5.7.0 L3 角色环境应对情境仲裁器与全平台自动防御（<= 340L，0 DOM，0 Three.js，0 GC）。
// 落实决策 #76/#77 强制条款：
//   1. smartContextAction 仲裁：摁住远怪直射(ranged/mech_cannon,不打断走位不解锁) + ① 处决(<=4.0m) > ② 战斗(<=4.5m禁误互动与穿透；双持右手硬直自动左手补刀) > ③ 非战斗互动(允许主钮穿透) > ④ 主攻；
//   2. autoGuardOnIdle 4 条公平硬边界：① 仅 IDLE 且正面 ±75° 扇区；② 正常耗耐可破防且 unblockable:true 不可防；③ 玩家任意输入 0ms 打断；④ 格挡成功仅开 GuardCounter 窗，必由玩家手动点按触发。

export const CONTEXT_HINT_MODES = Object.freeze({
  ATTACK: 'attack', RANGED: 'ranged', INTERACT: 'interact', EXECUTE: 'execute', GUARD: 'guard',
});

export const RESOLVED_INTENT_KINDS = Object.freeze({
  NONE: 'none',
  EXECUTE: 'execute',
  MELEE_ATTACK: 'melee_attack',
  LEFT_HAND_FOLLOWUP: 'left_hand_followup',
  RANGED_OR_CANNON_FIRE: 'ranged_or_cannon_fire',
  RANGED_HOLD_FIRE: 'ranged_hold_fire',
  MECH_CANNON_FIRE: 'mech_cannon_fire',
  MELEE_LUNGE_CHASE: 'melee_lunge_chase',
  INTERACT: 'interact',
  PRIMARY_ATTACK: 'primary_attack',
});

export const AUTO_GUARD_FRONT_HALF_ANGLE_DEG = 75;
export const AUTO_GUARD_FRONT_HALF_ANGLE_RAD = (AUTO_GUARD_FRONT_HALF_ANGLE_DEG * Math.PI) / 180;
export const DEFAULT_EXECUTE_RANGE_M = 4.0;
export const DEFAULT_COMBAT_LOCK_INTERACT_RANGE_M = 4.5;
export const DEFAULT_MELEE_RANGE_M = 3.2;
export const DEFAULT_INTERACT_RANGE_M = 2.8;
export const BASE_GUARD_COUNTER_WINDOW_SEC = 0.40;

function normalizeAngleRad(rad) {
  let a = Number(rad) || 0;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function finiteOr(v, fb) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

export class TouchContextIntentResolver {
  constructor(options = {}) {
    this.executeRangeMeters = Math.max(1.0, finiteOr(options.executeRangeMeters, DEFAULT_EXECUTE_RANGE_M));
    this.combatNoInteractRangeMeters = Math.max(1.5, finiteOr(options.combatNoInteractRangeMeters, DEFAULT_COMBAT_LOCK_INTERACT_RANGE_M));
    this.meleeRangeMeters = Math.max(1.0, finiteOr(options.meleeRangeMeters, DEFAULT_MELEE_RANGE_M));
    this.interactRangeMeters = Math.max(0.8, finiteOr(options.interactRangeMeters, DEFAULT_INTERACT_RANGE_M));
    this.frontHalfAngleRad = Math.max(0.2, Math.min(Math.PI, finiteOr(options.frontHalfAngleRad, AUTO_GUARD_FRONT_HALF_ANGLE_RAD)));
    this.baseGuardCounterWindowSec = Math.max(0.2, finiteOr(options.baseGuardCounterWindowSec, BASE_GUARD_COUNTER_WINDOW_SEC));

    this._guardCounterRemainingSec = 0;
    this._lastForgivenessScale = 1.0;

    // 预分配零 GC 输出对象与纯数据 contextHint（1,000 帧复用同一引用）
    this.contextHint = { mode: CONTEXT_HINT_MODES.ATTACK, label: '攻击', chargeRatio: 0, allowPassThroughInteract: true };
    this.out = {
      intent: RESOLVED_INTENT_KINDS.PRIMARY_ATTACK,
      triggered: false,
      targetId: null,
      interactableId: null,
      autoFaceYawRad: null,
      interruptsMovement: false,
      shortStepLunge: false,
      dodgeCancelableAt0Ms: true,
      holdTargetFireActive: false,
      unlocksTarget: false,
      allowPassThroughInteract: true,
      autoGuardActive: false,
      autoGuardBlockedReason: 'inactive',
      guardBreakRequired: false,
      interruptedByPlayerInput: false,
      guardCounterWindowActive: false,
      guardCounterRemainingSec: 0,
      autoCounterTriggered: false,
      contextHint: this.contextHint,
    };
  }

  _evaluateAutoGuard(ctx, assist, dt) {
    const out = this.out;
    out.autoGuardActive = false;
    out.guardBreakRequired = false;
    out.interruptedByPlayerInput = false;
    out.autoCounterTriggered = false;

    if (this._guardCounterRemainingSec > 0) {
      this._guardCounterRemainingSec = Math.max(0, this._guardCounterRemainingSec - dt);
    }
    out.guardCounterRemainingSec = this._guardCounterRemainingSec;
    out.guardCounterWindowActive = this._guardCounterRemainingSec > 0;

    if (!assist?.autoGuardOnIdle) {
      out.autoGuardBlockedReason = 'assist_disabled';
      return;
    }

    const snap = ctx.inputSnapshot;
    const moveMag = Math.hypot(Number(snap?.move?.x) || 0, Number(snap?.move?.y) || 0);
    const hasPlayerActionInput =
      moveMag >= 0.05 ||
      Boolean(snap?.actions?.PrimaryAttack) ||
      Boolean(snap?.actions?.HeavyAttack) ||
      Boolean(snap?.actions?.DodgeRoll) ||
      Boolean(snap?.dodgeRollTriggered) ||
      Boolean(snap?.actions?.Jump) ||
      Boolean(snap?.actions?.UseItem);

    // 公平硬线 #3：玩家任意移动/攻击/翻滚输入 0ms 优先打断自动防御
    if (hasPlayerActionInput) {
      out.interruptedByPlayerInput = true;
      out.autoGuardBlockedReason = 'player_input_override';
      return;
    }

    const actor = ctx.actor || {};
    if (actor.attackActive || actor.dodgeActive || actor.jumpActive || actor.itemActive || actor.staggered || actor.isIdle === false) {
      out.autoGuardBlockedReason = 'actor_not_idle';
      return;
    }

    const threat = ctx.incomingThreat;
    if (!threat || threat.active === false) {
      out.autoGuardBlockedReason = 'no_incoming_threat';
      return;
    }
    if (threat.unblockable === true) {
      out.autoGuardBlockedReason = 'unblockable_attack';
      return;
    }
    if (finiteOr(actor.stamina, 100) <= 0) {
      out.guardBreakRequired = true;
      out.autoGuardBlockedReason = 'stamina_depleted';
      return;
    }

    const actorYaw = finiteOr(actor.facingYawRad, 0);
    let threatYaw = finiteOr(threat.directionToThreatYawRad, NaN);
    if (!Number.isFinite(threatYaw)) {
      threatYaw = Math.atan2(finiteOr(threat.x, 0) - finiteOr(actor.x, 0), finiteOr(threat.z, 0) - finiteOr(actor.z, 0));
    }
    if (Math.abs(normalizeAngleRad(threatYaw - actorYaw)) > this.frontHalfAngleRad) {
      out.autoGuardBlockedReason = 'outside_front_sector';
      return;
    }

    out.autoGuardActive = true;
    out.autoGuardBlockedReason = 'none';
  }

  notifyAutoGuardBlockImpact(options = {}) {
    const staminaAfter = finiteOr(options.staminaAfter, 25);
    const scale = Math.max(0.5, Math.min(2.0, finiteOr(options.inputForgivenessScale, this._lastForgivenessScale)));
    this.out.autoCounterTriggered = false;
    if (staminaAfter <= 0) {
      this._guardCounterRemainingSec = 0;
      this.out.guardBreakRequired = true;
      this.out.guardCounterWindowActive = false;
      this.out.guardCounterRemainingSec = 0;
      return { result: 'guard_break', windowSec: 0, autoCounterTriggered: false };
    }
    const win = Math.min(0.60, Number((this.baseGuardCounterWindowSec * scale).toFixed(4)));
    this._guardCounterRemainingSec = win;
    this.out.guardBreakRequired = false;
    this.out.guardCounterWindowActive = true;
    this.out.guardCounterRemainingSec = win;
    return { result: 'guard_counter_window_open', windowSec: win, autoCounterTriggered: false };
  }

  _selectBestEnemy(ctx) {
    if (ctx.lockedTarget && ctx.lockedTarget.alive !== false) return ctx.lockedTarget;
    const enemies = ctx.enemies;
    if (!Array.isArray(enemies) || enemies.length === 0) return null;
    const ax = finiteOr(ctx.actor?.x, 0);
    const az = finiteOr(ctx.actor?.z, 0);
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < enemies.length; i += 1) {
      const e = enemies[i];
      if (!e || e.alive === false) continue;
      const d = Number.isFinite(Number(e.distanceMeters))
        ? Number(e.distanceMeters)
        : Math.hypot(finiteOr(e.x, 0) - ax, finiteOr(e.z, 0) - az);
      if (d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }

  _distanceTo(actor, obj) {
    if (!obj) return Infinity;
    if (Number.isFinite(Number(obj.distanceMeters))) return Number(obj.distanceMeters);
    return Math.hypot(finiteOr(obj.x, 0) - finiteOr(actor?.x, 0), finiteOr(obj.z, 0) - finiteOr(actor?.z, 0));
  }

  resolve(ctx = {}, deltaSeconds = 1 / 60) {
    const dt = Math.max(0, finiteOr(deltaSeconds, 0));
    const snap = ctx.inputSnapshot || null;
    const assist = ctx.assist || snap?.assist || null;
    this._lastForgivenessScale = Math.max(0.5, Math.min(2.0, finiteOr(assist?.inputForgivenessScale, 1.0)));

    this._evaluateAutoGuard(ctx, assist, dt);

    const out = this.out;
    const hint = this.contextHint;
    const actor = ctx.actor || {};
    const primaryTapped = Boolean(ctx.mainButtonTriggered ?? snap?.primaryAttack?.lightAttackTriggered ?? snap?.actions?.PrimaryAttack);

    out.triggered = primaryTapped;
    out.targetId = null;
    out.interactableId = null;
    out.autoFaceYawRad = null;
    out.interruptsMovement = false;
    out.shortStepLunge = false;
    out.dodgeCancelableAt0Ms = true;
    out.holdTargetFireActive = false;
    out.unlocksTarget = false;
    out.allowPassThroughInteract = true;

    if (!assist?.smartContextAction) {
      out.intent = primaryTapped ? RESOLVED_INTENT_KINDS.PRIMARY_ATTACK : RESOLVED_INTENT_KINDS.NONE;
      hint.mode = out.autoGuardActive ? CONTEXT_HINT_MODES.GUARD : CONTEXT_HINT_MODES.ATTACK;
      hint.label = out.autoGuardActive ? '防御' : '攻击';
      hint.chargeRatio = finiteOr(snap?.primaryAttack?.chargeRatio, 0);
      hint.allowPassThroughInteract = true;
      return out;
    }

    const bestEnemy = this._selectBestEnemy(ctx);
    const enemyDist = this._distanceTo(actor, bestEnemy);
    const hasLocked = Boolean(ctx.lockedTarget && ctx.lockedTarget.alive !== false);
    const inCombatLockInteract = hasLocked || (bestEnemy !== null && enemyDist <= this.combatNoInteractRangeMeters);
    const hasMelee = actor.hasMeleeWeapon !== false;
    const hasRanged = Boolean(actor.hasRangedWeapon || actor.mechCannonsReady);

    // 交战态严禁单钮穿透物体交互；非战斗态允许穿透拾取/开门
    out.allowPassThroughInteract = !inCombatLockInteract;
    hint.allowPassThroughInteract = out.allowPassThroughInteract;

    // v1.2 摁住远处怪即刻触发远程/机甲双肩炮直射（不打断走位、绝不解锁当前锁定）
    if (ctx.holdTargetFire === true && hasRanged) {
      const fireTarget = (ctx.holdFireTarget && ctx.holdFireTarget.alive !== false) ? ctx.holdFireTarget : bestEnemy;
      out.intent = actor.mechCannonsReady ? RESOLVED_INTENT_KINDS.MECH_CANNON_FIRE : RESOLVED_INTENT_KINDS.RANGED_HOLD_FIRE;
      out.triggered = true;
      out.holdTargetFireActive = true;
      out.interruptsMovement = false;
      out.unlocksTarget = false;
      out.targetId = fireTarget?.id ?? 'distant_target';
      if (fireTarget) {
        out.autoFaceYawRad = Math.atan2(finiteOr(fireTarget.x, 0) - finiteOr(actor.x, 0), finiteOr(fireTarget.z, 0) - finiteOr(actor.z, 0));
      }
      hint.mode = CONTEXT_HINT_MODES.RANGED;
      hint.label = actor.mechCannonsReady ? '肩炮直射' : '远程直射';
      hint.chargeRatio = finiteOr(snap?.primaryAttack?.chargeRatio, 0);
      return out;
    }

    // 优先级 ①：处决 / 背刺（<= 4.0m）
    if (bestEnemy && (bestEnemy.executable || bestEnemy.backstabReady) && enemyDist <= this.executeRangeMeters) {
      out.intent = RESOLVED_INTENT_KINDS.EXECUTE;
      out.targetId = bestEnemy.id ?? 'target';
      out.autoFaceYawRad = Math.atan2(finiteOr(bestEnemy.x, 0) - finiteOr(actor.x, 0), finiteOr(bestEnemy.z, 0) - finiteOr(actor.z, 0));
      hint.mode = CONTEXT_HINT_MODES.EXECUTE;
      hint.label = '处决';
    }
    // 优先级 ②：战斗态 / 已锁怪攻击（交战 <= 4.5m 严禁误互动）
    else if (inCombatLockInteract && bestEnemy) {
      out.targetId = bestEnemy.id ?? 'target';
      out.autoFaceYawRad = Math.atan2(finiteOr(bestEnemy.x, 0) - finiteOr(actor.x, 0), finiteOr(bestEnemy.z, 0) - finiteOr(actor.z, 0));
      if (enemyDist <= this.meleeRangeMeters && hasMelee) {
        // v1.2 双持右手硬直期单击主钮自动派生左手补刀
        if (actor.dualWielding === true && actor.rightHandInRecovery === true) {
          out.intent = RESOLVED_INTENT_KINDS.LEFT_HAND_FOLLOWUP;
          hint.mode = CONTEXT_HINT_MODES.ATTACK;
          hint.label = '左手补刀';
        } else {
          out.intent = RESOLVED_INTENT_KINDS.MELEE_ATTACK;
          hint.mode = CONTEXT_HINT_MODES.ATTACK;
          hint.label = out.guardCounterWindowActive ? '防反' : '近战';
        }
      } else if (hasRanged) {
        out.intent = RESOLVED_INTENT_KINDS.RANGED_OR_CANNON_FIRE;
        out.interruptsMovement = false;
        hint.mode = CONTEXT_HINT_MODES.RANGED;
        hint.label = actor.mechCannonsReady ? '肩炮' : '射击';
      } else {
        out.intent = RESOLVED_INTENT_KINDS.MELEE_LUNGE_CHASE;
        out.shortStepLunge = true;
        out.dodgeCancelableAt0Ms = true;
        hint.mode = CONTEXT_HINT_MODES.ATTACK;
        hint.label = '突进';
      }
    }
    // 优先级 ③：非战斗近距互动
    else if (ctx.nearestInteractable && this._distanceTo(actor, ctx.nearestInteractable) <= this.interactRangeMeters) {
      out.intent = RESOLVED_INTENT_KINDS.INTERACT;
      out.interactableId = ctx.nearestInteractable.id ?? 'interactable';
      hint.mode = CONTEXT_HINT_MODES.INTERACT;
      hint.label = ctx.nearestInteractable.label || '互动';
    }
    // 优先级 ④：默认主攻（含自由态双持右手硬直左手补刀）
    else {
      if (actor.dualWielding === true && actor.rightHandInRecovery === true && hasMelee) {
        out.intent = RESOLVED_INTENT_KINDS.LEFT_HAND_FOLLOWUP;
        hint.mode = CONTEXT_HINT_MODES.ATTACK;
        hint.label = '左手补刀';
      } else {
        out.intent = RESOLVED_INTENT_KINDS.PRIMARY_ATTACK;
        hint.mode = hasRanged && !hasMelee ? CONTEXT_HINT_MODES.RANGED : CONTEXT_HINT_MODES.ATTACK;
        hint.label = hint.mode === CONTEXT_HINT_MODES.RANGED ? '射击' : '攻击';
      }
    }

    if (out.autoGuardActive && !primaryTapped) {
      hint.mode = CONTEXT_HINT_MODES.GUARD;
      hint.label = '自动防';
    }
    hint.chargeRatio = finiteOr(snap?.primaryAttack?.chargeRatio, 0);
    return out;
  }

  reset() {
    this._guardCounterRemainingSec = 0;
    this.out.autoGuardActive = false;
    this.out.guardCounterWindowActive = false;
    this.out.guardCounterRemainingSec = 0;
    this.out.guardBreakRequired = false;
    this.out.holdTargetFireActive = false;
    this.out.allowPassThroughInteract = true;
  }
}

export function createTouchContextIntentResolver(options = {}) {
  return new TouchContextIntentResolver(options);
}

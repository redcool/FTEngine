// ActionPhaseAndComboEvaluator.js — FTEngine v0.5.5.0 动作 5 相位窗口与魂系派生求值器（<= 330L，纯数学零 GC）。
// 完整实现 DESIGN-ENG-ANIM-ACTION-001：
//   - 5 相位（windup / active / cancelWindow / recovery / hyperArmor）+ 归一化位移速度曲线；
//   - PressImmediateWithChargeUpgrade（0ms 轻击起手 + 220ms 安全前摇内按住无缝转蓄力 + 独立 HeavyAttack 键）；
//   - 连击终段硬直 / 跳劈 / 蓄力重击 / 冲刺攻击 / 翻滚后撤攻击 / 蹲伏背刺 / 防御反击 / 破防 / T0~T3 受击与 T2 霸体反击 / 处决；
//   - 机甲双肩炮独立 L2 叠加通道并发冷却与后坐力推进（不打断 L0/L1）。

import {
  HIT_REACT_TIERS,
  SECONDARY_ACTION_MODES,
  WEAPON_STANCES,
  createSoulsMeleeMoveSetProfile,
  validateActionGraph,
} from './ActionGraphSchema.js';

const ZERO_ACTION_FLAGS = Object.freeze({});
const LOCKING_STATES = new Set([
  'DodgeRoll', 'Backstep', 'LightAttack1', 'LightAttack2', 'LightAttack3',
  'HeavyChargeLoop', 'HeavyChargeRelease', 'HeavyAttack', 'JumpHeavyAttack',
  'SprintAttack', 'RollAttack', 'CrouchBackstab', 'GuardCounter',
  'CounterAfterHit', 'CriticalRiposte', 'GuardBreak', 'HitReactT1', 'HitReactT2', 'HitReactT3',
]);

function inRange01(t, range) {
  return Array.isArray(range) && range.length === 2 && t >= range[0] && t <= range[1];
}

export function sampleVelocityCurve(curve, normalizedTime) {
  if (!Array.isArray(curve) || curve.length === 0) return 0;
  if (curve.length === 1) return Number(curve[0]) || 0;
  const t = Math.max(0, Math.min(1, normalizedTime));
  const scaled = t * (curve.length - 1);
  const idx = Math.min(curve.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  return (Number(curve[idx]) || 0) * (1 - frac) + (Number(curve[idx + 1]) || 0) * frac;
}

export function resolveSecondaryActionMode(weaponStance) {
  if (weaponStance === WEAPON_STANCES.RANGED_AIM || weaponStance === WEAPON_STANCES.MECH_PILOT) {
    return SECONDARY_ACTION_MODES.RANGED_AIM;
  }
  if (weaponStance === WEAPON_STANCES.MELEE_ONE_HAND_SHIELD) {
    return SECONDARY_ACTION_MODES.GUARD_SHIELD;
  }
  return SECONDARY_ACTION_MODES.GUARD_WEAPON;
}

export class ActionPhaseAndComboEvaluator {
  constructor(profile = createSoulsMeleeMoveSetProfile()) {
    this._profile = null;
    this._channelStates = [];
    this._channelMap = new Map();

    this.currentState = 'Idle';
    this.stateTimeSec = 0;
    this.normalizedTime = 0;
    this.weaponStance = WEAPON_STANCES.MELEE_ONE_HAND_SHIELD;
    this.isAirborne = false;
    this.isCrouching = false;

    this._guardCounterTimer = 0;
    this._t2CounterTimer = 0;
    this._postDodgeAttackTimer = 0;
    this._t0FlinchTimer = 0;
    this._chargeDurationSec = 0;
    this._lastReleasedChargeRatio = 0;
    this._prevJumpHeld = false;
    this._prevHeavyHeld = false;

    this.out = {
      stateId: 'Idle',
      clipName: 'Idle',
      normalizedTime: 0,
      inWindup: false,
      inActive: false,
      inCancelWindow: false,
      inRecovery: false,
      hasHyperArmor: false,
      rootVelocityScale: 0,
      secondaryMode: SECONDARY_ACTION_MODES.GUARD_SHIELD,
      guardActive: false,
      aimActive: false,
      guardCounterWindowActive: false,
      t2CounterWindowActive: false,
      t0MicroFlinchWeight: 0,
      chargeRatio: 0,
      lastReleasedChargeRatio: 0,
      lastEvent: 'none',
      activeAdditiveChannelCount: 0,
      firedChannelsMask: 0,
    };

    this.setProfile(profile);
  }

  setProfile(profile) {
    const check = validateActionGraph(profile);
    if (!check.valid) {
      throw new Error(`[ActionPhaseAndComboEvaluator] 非法 ActionGraph: ${check.errors.join('; ')}`);
    }
    this._profile = profile;
    this.weaponStance = profile.weaponStance || WEAPON_STANCES.MELEE_ONE_HAND_SHIELD;
    this.currentState = profile.initialState || 'Idle';
    this.stateTimeSec = 0;
    this.normalizedTime = 0;

    this._channelStates.length = 0;
    this._channelMap.clear();
    for (const ch of profile.additiveChannels || []) {
      const slot = {
        id: ch.id,
        socketId: ch.socketId,
        clipName: ch.clipName || ch.id,
        cooldownSec: Math.max(0, Number(ch.cooldownSec) || 0),
        durationSec: Math.max(0.05, Number(ch.durationSec) || 0.25),
        recoilLayerWeight: Math.max(0, Math.min(1, Number(ch.recoilLayerWeight ?? 0.85))),
        cooldownRemaining: 0,
        activeRemaining: 0,
        fireCount: 0,
      };
      this._channelStates.push(slot);
      this._channelMap.set(slot.id, slot);
    }
    this._syncOut('profile_loaded');
  }

  get profile() {
    return this._profile;
  }

  get additiveChannelStates() {
    return this._channelStates;
  }

  setWeaponStance(stance) {
    this.weaponStance = stance;
    this.out.secondaryMode = resolveSecondaryActionMode(stance);
  }

  setAirborne(airborne) {
    this.isAirborne = Boolean(airborne);
  }

  setCrouching(crouching) {
    this.isCrouching = Boolean(crouching);
  }

  _enterState(stateId, eventTag = stateId) {
    if (!this._profile.states[stateId]) return false;
    this.currentState = stateId;
    this.stateTimeSec = 0;
    this.normalizedTime = 0;
    if (stateId === 'HeavyChargeLoop') this._chargeDurationSec = 0;
    this.out.lastEvent = eventTag;
    return true;
  }

  /** 受格挡命中通知：体力归零触发 GuardBreak；否则开启 0.35~0.50s GuardCounter 窗口。 */
  notifyBlockImpact(options = {}) {
    const staminaAfter = Number(options.staminaAfter ?? 25);
    if (!this.out.guardActive && !options.forceBlock) return { result: 'not_guarding' };
    if (staminaAfter <= 0) {
      this._guardCounterTimer = 0;
      this._enterState('GuardBreak', 'guard_break');
      this._syncOut('guard_break');
      return { result: 'guard_break' };
    }
    this._guardCounterTimer = Math.max(0.35, Math.min(0.5, Number(this._profile.guardCounterWindowSec ?? 0.45)));
    this._t0FlinchTimer = 0.16;
    this._syncOut('block_impact');
    return { result: 'guard_counter_window_open', windowSec: this._guardCounterTimer };
  }

  /** T0~T3 受击分级：T0 仅叠加 L2 微颤不打断当前动作；T2 尾部自动开霸体反击窗。 */
  triggerHitReaction(tier = HIT_REACT_TIERS.T1_LIGHT_STAGGER, options = {}) {
    const t = Number(tier);
    if (t <= HIT_REACT_TIERS.T0_MICRO_FLINCH || (this.out.hasHyperArmor && t < HIT_REACT_TIERS.T3_KNOCKDOWN && !options.ignoreHyperArmor)) {
      this._t0FlinchTimer = 0.22;
      this._syncOut('hit_t0_flinch');
      return { interrupted: false, tier: HIT_REACT_TIERS.T0_MICRO_FLINCH };
    }
    if (t === HIT_REACT_TIERS.T1_LIGHT_STAGGER) {
      this._enterState('HitReactT1', 'hit_t1_stagger');
      this._syncOut('hit_t1_stagger');
      return { interrupted: true, tier: t };
    }
    if (t === HIT_REACT_TIERS.T2_HEAVY_KNOCKBACK) {
      this._t2CounterTimer = Math.max(0.25, Number(this._profile.t2CounterWindowSec ?? 0.45));
      this._enterState('HitReactT2', 'hit_t2_knockback');
      this._syncOut('hit_t2_knockback');
      return { interrupted: true, tier: t, counterWindowOpened: true };
    }
    this._guardCounterTimer = 0;
    this._t2CounterTimer = 0;
    this._enterState('HitReactT3', 'hit_t3_knockdown');
    this._syncOut('hit_t3_knockdown');
    return { interrupted: true, tier: HIT_REACT_TIERS.T3_KNOCKDOWN };
  }

  /** 触发处决/致命一击（Critical / Riposte）。 */
  triggerCriticalRiposte() {
    this._enterState('CriticalRiposte', 'critical_riposte');
    this._syncOut('critical_riposte');
    return true;
  }

  _stepAdditiveChannels(actions, dt) {
    let activeCount = 0;
    let firedMask = 0;
    for (let i = 0; i < this._channelStates.length; i += 1) {
      const ch = this._channelStates[i];
      if (ch.cooldownRemaining > 0) ch.cooldownRemaining = Math.max(0, ch.cooldownRemaining - dt);
      if (ch.activeRemaining > 0) ch.activeRemaining = Math.max(0, ch.activeRemaining - dt);
      if (actions[ch.id] && ch.cooldownRemaining <= 0) {
        ch.cooldownRemaining = ch.cooldownSec;
        ch.activeRemaining = ch.durationSec;
        ch.fireCount += 1;
        firedMask |= 1 << i;
      }
      if (ch.activeRemaining > 0) activeCount += 1;
    }
    this.out.activeAdditiveChannelCount = activeCount;
    this.out.firedChannelsMask = firedMask;
  }

  /** 推进单帧动作状态机与相位窗口（仅单向消费 InputSnapshot，零每帧堆分配）。 */
  step(snapshot, deltaSeconds = 1 / 60) {
    const dt = Number.isFinite(Number(deltaSeconds)) ? Math.max(0, Number(deltaSeconds)) : 0;
    const actions = snapshot?.actions || ZERO_ACTION_FLAGS;
    const primary = snapshot?.primaryAttack || ZERO_ACTION_FLAGS;
    const moveX = Number(snapshot?.move?.x) || 0;
    const moveY = Number(snapshot?.move?.y) || 0;
    const moveMag = Math.hypot(moveX, moveY);

    if (this._guardCounterTimer > 0) this._guardCounterTimer = Math.max(0, this._guardCounterTimer - dt);
    if (this._t2CounterTimer > 0) this._t2CounterTimer = Math.max(0, this._t2CounterTimer - dt);
    if (this._postDodgeAttackTimer > 0) this._postDodgeAttackTimer = Math.max(0, this._postDodgeAttackTimer - dt);
    if (this._t0FlinchTimer > 0) this._t0FlinchTimer = Math.max(0, this._t0FlinchTimer - dt);

    this._stepAdditiveChannels(actions, dt);

    let eventTag = 'tick';
    const node = this._profile.states[this.currentState] || this._profile.states.Idle;
    this.stateTimeSec += dt;
    const duration = Math.max(0.01, Number(node.durationSec) || 0.5);
    this.normalizedTime = node.looping ? (this.stateTimeSec % duration) / duration : Math.min(1, this.stateTimeSec / duration);

    const phases = node.phases || {};
    const inCancel = inRange01(this.normalizedTime, phases.cancelWindow);
    const inWindup = inRange01(this.normalizedTime, phases.windup);

    const jumpHeld = Boolean(actions.Jump);
    const jumpPressed = jumpHeld && !this._prevJumpHeld;
    this._prevJumpHeld = jumpHeld;

    const heavyHeld = Boolean(actions.HeavyAttack);
    const heavyPressed = heavyHeld && !this._prevHeavyHeld;
    this._prevHeavyHeld = heavyHeld;

    const primaryTriggered =
      Boolean(primary.lightAttackTriggered) ||
      Boolean(snapshot?.hasBufferedAction && snapshot.hasBufferedAction('PrimaryAttack'));
    const consumePrimary = () => {
      if (snapshot?.consumeBufferedAction) snapshot.consumeBufferedAction('PrimaryAttack');
    };

    // 1. 蓄力循环态：持续蓄力或释放触发 HeavyChargeRelease
    if (this.currentState === 'HeavyChargeLoop') {
      this._chargeDurationSec += dt;
      if (primary.chargeReleasedThisFrame || (!actions.PrimaryAttack && !primary.charging)) {
        this._lastReleasedChargeRatio = Math.max(0.25, Number(primary.lastReleasedChargeRatio) || Math.min(1, this._chargeDurationSec / 0.8));
        this._enterState('HeavyChargeRelease', 'charge_release');
        eventTag = 'charge_release';
      }
    }
    // 2. PressImmediateWithChargeUpgrade：0ms 轻击起手后在安全前摇窗内继续按住 -> 无缝升档蓄力
    else if (
      this.currentState === 'LightAttack1' &&
      this._profile.allowChargeUpgrade !== false &&
      node.chargeUpgradeState &&
      primary.charging &&
      (inWindup || this.stateTimeSec <= Number(node.chargeUpgradeWindowSec ?? 0.24) + 0.04)
    ) {
      this._enterState(node.chargeUpgradeState, 'charge_upgrade_from_light');
      eventTag = 'charge_upgrade_from_light';
    }
    // 3. 受击 T2 尾部反击窗口 -> CounterAfterHit（带短暂霸体）
    else if (this.currentState === 'HitReactT2' && inCancel && primaryTriggered) {
      consumePrimary();
      this._t2CounterTimer = 0;
      this._enterState('CounterAfterHit', 't2_counter_after_hit');
      eventTag = 't2_counter_after_hit';
    }
    // 4. 非锁态或取消窗内响应翻滚 / 跳跃 / 各类派生攻击
    else if (!LOCKING_STATES.has(this.currentState) || inCancel) {
      if (snapshot?.dodgeRollTriggered) {
        const nextDodge = moveMag > 0.15 ? 'DodgeRoll' : 'Backstep';
        this._postDodgeAttackTimer = 0.65;
        this._enterState(nextDodge, nextDodge === 'DodgeRoll' ? 'dodge_roll' : 'backstep');
        eventTag = nextDodge;
      } else if (heavyPressed) {
        const nextHeavy = this.isAirborne ? 'JumpHeavyAttack' : 'HeavyAttack';
        this._enterState(nextHeavy, nextHeavy);
        eventTag = nextHeavy;
      } else if (primaryTriggered) {
        consumePrimary();
        if (this.isAirborne || this.currentState === 'Jump') {
          this._enterState('JumpHeavyAttack', 'jump_heavy_attack');
          eventTag = 'jump_heavy_attack';
        } else if (this._guardCounterTimer > 0) {
          this._guardCounterTimer = 0;
          this._enterState('GuardCounter', 'guard_counter');
          eventTag = 'guard_counter';
        } else if (this._t2CounterTimer > 0) {
          this._t2CounterTimer = 0;
          this._enterState('CounterAfterHit', 't2_counter_after_hit');
          eventTag = 't2_counter_after_hit';
        } else if (this.currentState === 'DodgeRoll' || this.currentState === 'Backstep' || this._postDodgeAttackTimer > 0) {
          this._postDodgeAttackTimer = 0;
          this._enterState('RollAttack', 'roll_attack');
          eventTag = 'roll_attack';
        } else if (snapshot?.sprintActive && moveMag > 0.2) {
          this._enterState('SprintAttack', 'sprint_attack');
          eventTag = 'sprint_attack';
        } else if (this.isCrouching) {
          this._enterState('CrouchBackstab', 'crouch_backstab');
          eventTag = 'crouch_backstab';
        } else if (node.nextComboState && inCancel) {
          this._enterState(node.nextComboState, 'combo_chain');
          eventTag = 'combo_chain';
        } else {
          this._enterState('LightAttack1', 'light_attack_0ms');
          eventTag = 'light_attack_0ms';
        }
      } else if (jumpPressed && !this.isAirborne) {
        this._enterState('Jump', 'jump');
        eventTag = 'jump';
      } else if (!LOCKING_STATES.has(this.currentState)) {
        if (this.currentState !== 'Jump') {
          const desired = this.isCrouching
            ? 'Crouch'
            : snapshot?.sprintActive && moveMag > 0.2
              ? 'Sprint'
              : moveMag > 0.1
                ? 'Locomotion'
                : 'Idle';
          if (desired !== this.currentState) this._enterState(desired, 'locomotion_change');
        }
      }
    }

    // 5. 非循环动作自然播完回到 onCompleteState
    const activeNode = this._profile.states[this.currentState] || this._profile.states.Idle;
    if (!activeNode.looping && this.stateTimeSec >= Math.max(0.01, Number(activeNode.durationSec) || 0.5)) {
      if (this.currentState === 'DodgeRoll' || this.currentState === 'Backstep') {
        this._postDodgeAttackTimer = 0.28;
      }
      this._enterState(activeNode.onCompleteState || 'Idle', 'state_complete');
      eventTag = 'state_complete';
    }

    // 6. 次动作自动切换（按武器槽自动切换 L1 举盾/武器格挡 vs 远程瞄准）
    const secMode = resolveSecondaryActionMode(this.weaponStance);
    const secHeld = Boolean(actions.SecondaryAction);
    const canUpperBody = this.currentState !== 'GuardBreak' && this.currentState !== 'HitReactT3' && this.currentState !== 'DodgeRoll';
    this.out.secondaryMode = secMode;
    this.out.aimActive = canUpperBody && secHeld && secMode === SECONDARY_ACTION_MODES.RANGED_AIM;
    this.out.guardActive = canUpperBody && secHeld && secMode !== SECONDARY_ACTION_MODES.RANGED_AIM;
    this.out.chargeRatio = this.currentState === 'HeavyChargeLoop'
      ? Math.max(Number(primary.chargeRatio) || 0, Math.min(1, this._chargeDurationSec / 0.8))
      : 0;
    this.out.lastReleasedChargeRatio = this._lastReleasedChargeRatio;

    this._syncOut(eventTag);
    return this.out;
  }

  _syncOut(eventTag) {
    const node = this._profile.states[this.currentState] || this._profile.states.Idle;
    const p = node.phases || {};
    this.out.stateId = this.currentState;
    this.out.clipName = node.clip || this.currentState;
    this.out.normalizedTime = this.normalizedTime;
    this.out.inWindup = inRange01(this.normalizedTime, p.windup);
    this.out.inActive = inRange01(this.normalizedTime, p.active);
    this.out.inCancelWindow = inRange01(this.normalizedTime, p.cancelWindow);
    this.out.inRecovery = inRange01(this.normalizedTime, p.recovery);
    this.out.hasHyperArmor = inRange01(this.normalizedTime, p.hyperArmor);
    this.out.rootVelocityScale = sampleVelocityCurve(node.velocityCurve, this.normalizedTime);
    this.out.guardCounterWindowActive = this._guardCounterTimer > 0;
    this.out.t2CounterWindowActive = this._t2CounterTimer > 0;
    this.out.t0MicroFlinchWeight = this._t0FlinchTimer > 0 ? Math.min(1, this._t0FlinchTimer / 0.22) : 0;
    this.out.lastEvent = eventTag;
  }
}

export function createActionPhaseAndComboEvaluator(profile) {
  return new ActionPhaseAndComboEvaluator(profile);
}

// EnvironmentMobilityAssist.js — FTEngine v0.5.7.0 L3 环境移动与草丛潜行辅助核（<= 240L，0 DOM，0 Three.js，0 GC）。
// 落实决策 #77 / DESIGN-ENG-INPUT-SYSTEM-001 v1.2：
//   1. 全平台可开关 autoJumpOnLedge（触屏默认开、PC/手柄默认关，支持 input.AutoJump on|off 手动切换）：
//      - 持续前推遇可跳跃边缘/低矮障碍自动触发 Jump；
//      - 滞空且正下方锥区有敌怪自动派生下落重击（Plunging Heavy Attack）；
//      - 严格公平性约束：fallDamageImmune === false、grantsDodgeIFrames === false、翻滚/反向输入 0ms 打断；
//   2. 草丛自动潜行（autoCrouchStealth）：
//      - 未被发现走入草丛自动进入潜行蹲伏（降低脚步噪声与可见度），0 额外物理键；
//      - 被发现、攻击、冲刺、跃起或离开草丛时 0ms 立即退出潜行。

export const DEFAULT_MIN_FORWARD_PUSH = 0.55;
export const DEFAULT_LEDGE_PUSH_CONFIRM_SEC = 0.05;
export const DEFAULT_MAX_AUTO_JUMP_OBSTACLE_M = 1.25;
export const DEFAULT_AUTO_JUMP_COOLDOWN_SEC = 0.35;
export const DEFAULT_STEALTH_NOISE_MULT = 0.35;
export const DEFAULT_STEALTH_VISIBILITY_MULT = 0.30;

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export class EnvironmentMobilityAssist {
  constructor(options = {}) {
    this.minForwardPush = Math.max(0.1, Math.min(1.0, finiteOr(options.minForwardPush, DEFAULT_MIN_FORWARD_PUSH)));
    this.ledgePushConfirmSec = Math.max(0, finiteOr(options.ledgePushConfirmSec, DEFAULT_LEDGE_PUSH_CONFIRM_SEC));
    this.maxAutoJumpObstacleMeters = Math.max(0.2, finiteOr(options.maxAutoJumpObstacleMeters, DEFAULT_MAX_AUTO_JUMP_OBSTACLE_M));
    this.autoJumpCooldownSec = Math.max(0.05, finiteOr(options.autoJumpCooldownSec, DEFAULT_AUTO_JUMP_COOLDOWN_SEC));
    this.stealthNoiseMultiplier = Math.max(0.05, Math.min(1.0, finiteOr(options.stealthNoiseMultiplier, DEFAULT_STEALTH_NOISE_MULT)));
    this.stealthVisibilityMultiplier = Math.max(0.05, Math.min(1.0, finiteOr(options.stealthVisibilityMultiplier, DEFAULT_STEALTH_VISIBILITY_MULT)));
    this.enableAutoCrouchStealth = options.enableAutoCrouchStealth !== false;

    this._pushHoldSec = 0;
    this._jumpCooldownRemainingSec = 0;
    this._plungeArmed = true;

    // 预分配零 GC 输出对象（1,000 帧复用同一引用）
    this.out = {
      autoJumpEnabled: false,
      autoJumpTriggered: false,
      autoJumpReason: 'disabled',
      autoPlungeHeavyAttack: false,
      interruptedByPlayerInput: false,
      fallDamageImmune: false,
      grantsDodgeIFrames: false,
      stealthCrouching: false,
      noiseMultiplier: 1.0,
      visibilityMultiplier: 1.0,
      stealthExitReason: 'outside_grass',
    };
  }

  /**
   * 推进单帧自动跳跃/下落重击与草丛自动潜行评估（严格零 GC 返回 this.out）。
   */
  evaluate(ctx = {}, deltaSeconds = 1 / 60) {
    const dt = Math.max(0, finiteOr(deltaSeconds, 0));
    const snap = ctx.inputSnapshot || null;
    const assist = ctx.assist || snap?.assist || null;
    const out = this.out;

    if (this._jumpCooldownRemainingSec > 0) {
      this._jumpCooldownRemainingSec = Math.max(0, this._jumpCooldownRemainingSec - dt);
    }

    // 1) 公平性不可违背硬常量：永不免疫坠落伤害、永不赠送翻滚无敌帧
    out.fallDamageImmune = false;
    out.grantsDodgeIFrames = false;
    out.autoJumpTriggered = false;
    out.autoPlungeHeavyAttack = false;
    out.interruptedByPlayerInput = false;

    const autoJumpEnabled = Boolean(assist?.autoJumpOnLedge);
    out.autoJumpEnabled = autoJumpEnabled;

    const moveY = finiteOr(ctx.moveForwardMag, finiteOr(snap?.move?.y, 0));
    const isAirborne = Boolean(ctx.isAirborne);
    const isRolling = Boolean(ctx.isRolling || snap?.dodgeRollTriggered || snap?.actions?.DodgeRoll);
    const isReversing = Boolean(ctx.isReversing || moveY < -0.15);
    const atJumpableLedge = Boolean(ctx.atJumpableLedge);
    const lowObstacleHeight = Math.max(0, finiteOr(ctx.lowObstacleHeight, 0));
    const hasJumpableObstacle = lowObstacleHeight > 0.05 && lowObstacleHeight <= this.maxAutoJumpObstacleMeters;
    const enemyInDownwardCone = Boolean(ctx.enemyInDownwardCone);

    if (!isAirborne) {
      this._plungeArmed = true;
    }

    if (!autoJumpEnabled) {
      this._pushHoldSec = 0;
      out.autoJumpReason = 'assist_disabled';
    } else if (isRolling || isReversing) {
      // 玩家翻滚或反向输入 0ms 立即打断自动跳跃与下落重击
      this._pushHoldSec = 0;
      out.interruptedByPlayerInput = true;
      out.autoJumpReason = isRolling ? 'interrupted_by_roll' : 'interrupted_by_reverse';
    } else if (isAirborne) {
      this._pushHoldSec = 0;
      if (enemyInDownwardCone && this._plungeArmed && !ctx.plungeBlocked) {
        out.autoPlungeHeavyAttack = true;
        out.autoJumpReason = 'plunge_heavy_attack';
        if (ctx.consumePlungeOnTrigger !== false) {
          this._plungeArmed = false;
        }
      } else {
        out.autoJumpReason = enemyInDownwardCone ? 'plunge_already_consumed' : 'airborne_no_target';
      }
    } else if ((atJumpableLedge || hasJumpableObstacle) && moveY >= this.minForwardPush) {
      this._pushHoldSec += dt;
      if (this._jumpCooldownRemainingSec > 0) {
        out.autoJumpReason = 'jump_cooldown';
      } else if (this._pushHoldSec >= this.ledgePushConfirmSec) {
        out.autoJumpTriggered = true;
        out.autoJumpReason = atJumpableLedge ? 'ledge_auto_jump' : 'low_obstacle_auto_jump';
        this._jumpCooldownRemainingSec = this.autoJumpCooldownSec;
        this._pushHoldSec = 0;
      } else {
        out.autoJumpReason = 'push_confirming';
      }
    } else {
      this._pushHoldSec = 0;
      out.autoJumpReason = 'idle_ground';
    }

    // 2) 草丛自动潜行（全平台零额外物理键）
    const inGrass = Boolean(ctx.inGrassVolume);
    const isDetected = Boolean(ctx.isDetectedByEnemy);
    const isAttacking = Boolean(ctx.isAttacking || snap?.actions?.PrimaryAttack || snap?.actions?.HeavyAttack);
    const isSprinting = Boolean(ctx.isSprinting || snap?.sprintActive || snap?.actions?.Sprint);

    if (!this.enableAutoCrouchStealth) {
      out.stealthCrouching = false;
      out.noiseMultiplier = 1.0;
      out.visibilityMultiplier = 1.0;
      out.stealthExitReason = 'feature_disabled';
    } else if (!inGrass) {
      out.stealthCrouching = false;
      out.noiseMultiplier = 1.0;
      out.visibilityMultiplier = 1.0;
      out.stealthExitReason = 'outside_grass';
    } else if (isDetected) {
      out.stealthCrouching = false;
      out.noiseMultiplier = 1.0;
      out.visibilityMultiplier = 1.0;
      out.stealthExitReason = 'detected_by_enemy';
    } else if (isAttacking) {
      out.stealthCrouching = false;
      out.noiseMultiplier = 1.0;
      out.visibilityMultiplier = 1.0;
      out.stealthExitReason = 'attacking';
    } else if (isSprinting || isAirborne || isRolling) {
      out.stealthCrouching = false;
      out.noiseMultiplier = 1.0;
      out.visibilityMultiplier = 1.0;
      out.stealthExitReason = isSprinting ? 'sprinting' : (isRolling ? 'rolling' : 'airborne');
    } else {
      out.stealthCrouching = true;
      out.noiseMultiplier = this.stealthNoiseMultiplier;
      out.visibilityMultiplier = this.stealthVisibilityMultiplier;
      out.stealthExitReason = 'none';
    }

    return out;
  }

  reset() {
    this._pushHoldSec = 0;
    this._jumpCooldownRemainingSec = 0;
    this._plungeArmed = true;
    this.out.autoJumpTriggered = false;
    this.out.autoPlungeHeavyAttack = false;
    this.out.interruptedByPlayerInput = false;
    this.out.stealthCrouching = false;
    this.out.noiseMultiplier = 1.0;
    this.out.visibilityMultiplier = 1.0;
    this.out.stealthExitReason = 'outside_grass';
  }
}

export function createEnvironmentMobilityAssist(options = {}) {
  return new EnvironmentMobilityAssist(options);
}

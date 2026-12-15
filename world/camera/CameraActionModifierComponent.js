// CameraActionModifierComponent.js — 角色动作修饰器与双向朝向契约组件（FTEngine v0.5.1.0 · Phase M2 / C3 预留 · <= 220L）。
// 职责：
//   1. 零 GC 纯数据修饰器栈：翻滚 damp_downward_only（抑制镜头点头）、冲刺 FOV(+3°~5°) 与臂长微拉远、爬梯仰俯安全钳制；
//   2. 对接 CameraImpulseAndHitstop 定向受击脉冲，并全局受「防晕无震动模式（motionSicknessSafeMode）」约束；
//   3. 输出双向角色契约：自由态 forwardXZ / rightXZ + 锁怪态 lockOnState { active, targetId, toTargetXZ } 供 8 向 Strafe 扫步。

import { Component } from '@ft/common/scene-graph/index.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';

export const ACTION_MODIFIER_KINDS = Object.freeze({
  IDLE: 'idle',
  ROLL: 'roll',
  SPRINT: 'sprint',
  LADDER: 'ladder',
  HEAVY_ATTACK: 'heavy_attack',
});

export class CameraActionModifierComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraActionModifierComponent', enabled: options.enabled !== false });
    this.motionSicknessSafeMode = Boolean(options.motionSicknessSafeMode);
    this.sprintFovBonusDegrees = clampScalar(sanitizeFinite(options.sprintFovBonusDegrees, 4.0), 0, 8.0);
    this.sprintDistanceBonusMeters = clampScalar(sanitizeFinite(options.sprintDistanceBonusMeters, 0.35), 0, 1.2);
    this.rollDownwardDampRate = Math.max(1, sanitizeFinite(options.rollDownwardDampRate, 3.5));
    this.ladderMinPitchRad = clampScalar(sanitizeFinite(options.ladderMinPitchRad, -0.25), -0.6, 0.2);
    this.ladderMaxPitchRad = clampScalar(sanitizeFinite(options.ladderMaxPitchRad, 0.95), 0.3, 1.35);

    this._activeAction = ACTION_MODIFIER_KINDS.IDLE;
    this._currentFovBonus = 0;
    this._currentDistanceBonus = 0;
    this._filteredPivotY = null;
    this._impulseRig = options.impulseRig || null;

    // 零 GC 输出修饰器与角色双向契约
    this._modifierOut = {
      pivotY: 1.28,
      fovDeltaDegrees: 0,
      distanceDeltaMeters: 0,
      minPitchRad: -0.58,
      maxPitchRad: 1.32,
      pivotVerticalMode: 'direct',
    };
    this._characterContract = {
      forwardXZ: { x: 0, z: -1 },
      rightXZ: { x: 1, z: 0 },
      lockOnState: {
        active: false,
        targetId: null,
        toTargetXZ: { x: 0, z: -1 },
      },
    };
  }

  setActionState(actionKind) {
    this._activeAction = String(actionKind || ACTION_MODIFIER_KINDS.IDLE);
    return this._activeAction;
  }

  setMotionSicknessSafeMode(enabled) {
    this.motionSicknessSafeMode = Boolean(enabled);
    if (this._impulseRig && typeof this._impulseRig.setReducedMotion === 'function') {
      this._impulseRig.setReducedMotion(this.motionSicknessSafeMode);
    }
    return this.motionSicknessSafeMode;
  }

  setImpulseRig(rig) {
    this._impulseRig = rig || null;
  }

  triggerDirectionalImpulse(spec = {}) {
    if (this.motionSicknessSafeMode) return 0;
    if (!this._impulseRig || typeof this._impulseRig.addImpulse !== 'function') return 0;
    return this._impulseRig.addImpulse(spec);
  }

  evaluateModifiers({ rawPivotY, deltaSeconds = 1 / 60, instant = false }) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    const yIn = sanitizeFinite(rawPivotY, 1.28);
    const out = this._modifierOut;

    // 1. 翻滚防点头：仅对向下 Y 下沉施加平滑阻尼（damp_downward_only）
    if (instant || this._filteredPivotY === null) {
      this._filteredPivotY = yIn;
    } else if (this._activeAction === ACTION_MODIFIER_KINDS.ROLL && yIn < this._filteredPivotY) {
      const alpha = 1 - Math.exp(-this.rollDownwardDampRate * dt);
      this._filteredPivotY += (yIn - this._filteredPivotY) * alpha;
    } else {
      const alpha = 1 - Math.exp(-16 * dt);
      this._filteredPivotY += (yIn - this._filteredPivotY) * alpha;
    }

    // 2. 冲刺 FOV / 臂长微扩（防晕安全模式强制归 0）
    const isSprinting = this._activeAction === ACTION_MODIFIER_KINDS.SPRINT && !this.motionSicknessSafeMode;
    const targetFov = isSprinting ? this.sprintFovBonusDegrees : 0;
    const targetDist = isSprinting ? this.sprintDistanceBonusMeters : 0;
    const blend = instant ? 1 : 1 - Math.exp(-8 * dt);
    this._currentFovBonus += (targetFov - this._currentFovBonus) * blend;
    this._currentDistanceBonus += (targetDist - this._currentDistanceBonus) * blend;

    out.pivotY = this._activeAction === ACTION_MODIFIER_KINDS.ROLL ? this._filteredPivotY : yIn;
    out.pivotVerticalMode = this._activeAction === ACTION_MODIFIER_KINDS.ROLL ? 'damp_downward_only' : 'direct';
    out.fovDeltaDegrees = this._currentFovBonus;
    out.distanceDeltaMeters = this._currentDistanceBonus;

    // 3. 爬梯俯仰温和约束，离梯即刻恢复 100% 视角自由
    if (this._activeAction === ACTION_MODIFIER_KINDS.LADDER) {
      out.minPitchRad = this.ladderMinPitchRad;
      out.maxPitchRad = this.ladderMaxPitchRad;
    } else {
      out.minPitchRad = -0.58;
      out.maxPitchRad = 1.32;
    }
    return out;
  }

  writeCharacterContract({ forwardX, forwardZ, rightX, rightZ, lockOnActive, targetId, toTargetX, toTargetZ }) {
    const c = this._characterContract;
    c.forwardXZ.x = sanitizeFinite(forwardX, 0);
    c.forwardXZ.z = sanitizeFinite(forwardZ, -1);
    c.rightXZ.x = sanitizeFinite(rightX, 1);
    c.rightXZ.z = sanitizeFinite(rightZ, 0);
    c.lockOnState.active = Boolean(lockOnActive);
    c.lockOnState.targetId = lockOnActive ? String(targetId || '') : null;
    c.lockOnState.toTargetXZ.x = sanitizeFinite(toTargetX, c.forwardXZ.x);
    c.lockOnState.toTargetXZ.z = sanitizeFinite(toTargetZ, c.forwardXZ.z);
    return c;
  }

  getCharacterContract() {
    return this._characterContract;
  }

  applyOriginShift(_dx, dy, _dz) {
    if (this._filteredPivotY !== null) this._filteredPivotY += sanitizeFinite(dy, 0);
  }

  onDestroy() {
    this._activeAction = ACTION_MODIFIER_KINDS.IDLE;
    this._filteredPivotY = null;
  }

  getDiagnostics() {
    return {
      activeAction: this._activeAction,
      motionSicknessSafeMode: this.motionSicknessSafeMode,
      fovDeltaDegrees: this._currentFovBonus,
      distanceDeltaMeters: this._currentDistanceBonus,
    };
  }
}

export function createCameraActionModifierComponent(options = {}) {
  return new CameraActionModifierComponent(options);
}

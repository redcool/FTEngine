// CameraTargetPipelineComponent.js — 1/2/3/4 四目标与锁怪双人同屏统一解算组件（FTEngine v0.5.1.0 · Phase M2 · <= 280L）。
// 职责：自由探索与锁怪共用同一底层物理球体管线，差异仅在生成 (pivot_2, lookAt, armDirection, desiredDistance)。

import { Component } from '@ft/common/scene-graph/index.js';
import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import {
  LOCK_ON_DEFAULTS,
  wrapAngleRad,
  resolveTargetLockPointInto,
  getLockOnRangesForTarget,
  checkLockOnLineOfSight,
  selectBestLockOnCandidate,
  selectSwitchLockOnCandidate,
  evaluateSoftCorridorHold,
  stepEldenRingLockOnYaw,
  computeLockOnFramingInto,
} from './CameraLockOnMath.js';

export { LOCK_ON_DEFAULTS };

export class CameraTargetPipelineComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CameraTargetPipelineComponent', enabled: options.enabled !== false });
    this.physicsWorld = options.physicsWorld || null;
    this.collisionMask = (options.collisionMask ?? COLLISION_LAYERS.CAMERA_COLLISION) >>> 0;
    this.onFootPivotHeight = Math.max(0.5, sanitizeFinite(options.onFootPivotHeight, 1.28));
    this.mechPivotHeight = Math.max(1.2, sanitizeFinite(options.mechPivotHeight, 2.25));
    this.legacyMechPivotHeight = Math.max(1.2, sanitizeFinite(options.legacyMechPivotHeight, 3.35));
    this.useLegacyMechPivot = options.useLegacyMechPivot === true;
    this.lockOnPitchPeekRad = clampScalar(sanitizeFinite(options.lockOnPitchPeekRad, LOCK_ON_DEFAULTS.defaultLockOnPitchPeekRad), -0.35, 0.35);

    this._currentPivotHeight = this.onFootPivotHeight;
    this._lockedTargetId = null;
    this._lockedTarget = null;
    this._lockedLineYawRad = 0;
    this._lockedPitchRad = null;
    this._softCorridorHoldActive = false;
    this._softCorridorYawErrorDeg = 0;
    this._softCorridorHalfYawRad = clampScalar(
      sanitizeFinite(options.softCorridorHalfYawRad, LOCK_ON_DEFAULTS.softCorridorHalfYawRad),
      0,
      Math.PI * 0.45,
    );
    this._singularityFrozen = false;
    this._occlusionSeconds = 0;
    this._deathLingerSeconds = 0;
    this._switchCooldown = 0;
    this._switchTransitionRemaining = 0;
    this._microYawRad = 0;
    this._microPitchRad = 0;

    this._scratchTargetPos = { x: 0, y: 0, z: 0 };
    this._scratchLosDir = { x: 0, y: 0, z: 1 };
    this._scratchFraming = { desiredDistance: 5.2, pitchRad: 0.24, horizDist: 0, toBossX: 0, toBossZ: -1 };
    this._outState = {
      lockOnActive: false,
      targetId: null,
      pivotHeight: this.onFootPivotHeight,
      pivotPosition: { x: 0, y: 1.28, z: 0 },
      lookAtPosition: { x: 0, y: 1.28, z: 0 },
      armDirection: { x: 0, y: 0.25, z: 1 },
      desiredDistance: 5.2,
      resolvedYawRad: 0,
      resolvedPitchRad: 0.25,
      targetLockPoint: { x: 0, y: 0, z: 0 },
      toTargetXZ: { x: 0, z: -1 },
      singularityFrozen: false,
      softCorridorHoldActive: false,
      softCorridorYawErrorDeg: 0,
      occlusionGraceSeconds: 0,
      unlockEvent: null,
      unlockedHeadingYawRad: null,
      unlockedHeadingPitchRad: null,
    };
  }

  get isLockedOn() { return Boolean(this._lockedTargetId && this._lockedTarget); }
  get lockedTargetId() { return this._lockedTargetId; }
  get singularityFrozen() { return this._singularityFrozen; }

  setLockOnPitchPeek(rad) {
    this.lockOnPitchPeekRad = clampScalar(sanitizeFinite(rad, 0), -0.35, 0.35);
    return this.lockOnPitchPeekRad;
  }

  applyLockOnMicroInput(deltaYawRad, deltaPitchRad) {
    if (!this.isLockedOn) return false;
    this._microYawRad = clampScalar(this._microYawRad + sanitizeFinite(deltaYawRad, 0), -LOCK_ON_DEFAULTS.maxPlayerMicroYawRad, LOCK_ON_DEFAULTS.maxPlayerMicroYawRad);
    this._microPitchRad = clampScalar(this._microPitchRad + sanitizeFinite(deltaPitchRad, 0), -LOCK_ON_DEFAULTS.maxPlayerMicroPitchRad, LOCK_ON_DEFAULTS.maxPlayerMicroPitchRad);
    return true;
  }

  hasLineOfSight(pivotPos, targetLockPoint) {
    return checkLockOnLineOfSight(this.physicsWorld, this.collisionMask, pivotPos, targetLockPoint, this._scratchLosDir);
  }

  acquireLockOn(candidates, playerPivot, cameraForwardXZ = null) {
    const best = selectBestLockOnCandidate(candidates, playerPivot, cameraForwardXZ, this.physicsWorld, this.collisionMask, this._scratchTargetPos, this._scratchLosDir);
    if (!best) return null;
    this._lockedTargetId = String(best.id);
    this._lockedTarget = best;
    this._occlusionSeconds = 0;
    this._deathLingerSeconds = 0;
    this._microYawRad = 0;
    this._microPitchRad = 0;
    resolveTargetLockPointInto(best, this._scratchTargetPos);
    const hdx = playerPivot.x - this._scratchTargetPos.x;
    const hdz = playerPivot.z - this._scratchTargetPos.z;
    this._lockedPitchRad = null;
    if (Math.hypot(hdx, hdz) >= LOCK_ON_DEFAULTS.singularityEnterMeters) {
      const targetLineYaw = Math.atan2(hdx, hdz);
      if (cameraForwardXZ && Number.isFinite(Number(cameraForwardXZ.x)) && Number.isFinite(Number(cameraForwardXZ.z))) {
        const camArmYaw = Math.atan2(-Number(cameraForwardXZ.x), -Number(cameraForwardXZ.z));
        const corr = evaluateSoftCorridorHold(camArmYaw, targetLineYaw, this._softCorridorHalfYawRad);
        this._lockedLineYawRad = corr.inCorridor ? camArmYaw : targetLineYaw;
      } else {
        this._lockedLineYawRad = targetLineYaw;
      }
      this._singularityFrozen = false;
    } else {
      this._singularityFrozen = true;
    }
    return best;
  }

  switchLockOnTarget(directionSign, candidates, playerPivot, cameraRightXZ) {
    if (!this.isLockedOn || this._switchCooldown > 0) return null;
    const chosen = selectSwitchLockOnCandidate(
      directionSign, this._lockedTarget, this._lockedTargetId, candidates,
      playerPivot, cameraRightXZ, this.physicsWorld, this.collisionMask, this._scratchTargetPos, this._scratchLosDir,
    );
    if (!chosen) return null;
    this._lockedTargetId = String(chosen.id);
    this._lockedTarget = chosen;
    this._occlusionSeconds = 0;
    this._deathLingerSeconds = 0;
    this._switchCooldown = LOCK_ON_DEFAULTS.switchCooldownSeconds;
    this._switchTransitionRemaining = 0.28;
    this._microYawRad = 0;
    this._microPitchRad = 0;
    return chosen;
  }

  /**
   * 玩家轻推摇杆/鼠标柔和切目标（超过阈值且冷却就绪时按屏幕左右自动切换，绝不 0 帧硬切）。
   */
  feedLockOnNudgeSwitch(nudgeHorizontal, candidates, playerPivot, cameraRightXZ) {
    const n = sanitizeFinite(nudgeHorizontal, 0);
    if (!this.isLockedOn || Math.abs(n) < LOCK_ON_DEFAULTS.nudgeSwitchThreshold) return null;
    return this.switchLockOnTarget(n >= 0 ? 1 : -1, candidates, playerPivot, cameraRightXZ);
  }

  releaseLockOn(reason = 'manual') {
    if (!this.isLockedOn) return null;
    const yaw = this._outState.resolvedYawRad;
    const pitch = this._outState.resolvedPitchRad;
    this._lockedTargetId = null;
    this._lockedTarget = null;
    this._lockedPitchRad = null;
    this._softCorridorHoldActive = false;
    this._softCorridorYawErrorDeg = 0;
    this._occlusionSeconds = 0;
    this._deathLingerSeconds = 0;
    this._singularityFrozen = false;
    this._microYawRad = 0;
    this._microPitchRad = 0;
    this._outState.unlockEvent = reason;
    this._outState.unlockedHeadingYawRad = yaw;
    this._outState.unlockedHeadingPitchRad = pitch;
    return { reason, yawRad: yaw, pitchRad: pitch };
  }

  solveTargets({
    deltaSeconds = 1 / 60,
    playerPosition,
    mountPreset = 'on_foot',
    customPivotHeight = null,
    freeYawRad = 0,
    freePitchRad = 0.28,
    desiredDistance = 5.2,
    fovDegrees = 54,
    aspect = 16 / 10,
    lockOnCandidates = null,
    autoRelockOnDeath = false,
    instant = false,
  }) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.1);
    if (this._switchCooldown > 0) this._switchCooldown = Math.max(0, this._switchCooldown - dt);
    if (this._switchTransitionRemaining > 0) this._switchTransitionRemaining = Math.max(0, this._switchTransitionRemaining - dt);

    const out = this._outState;
    out.unlockEvent = null;
    out.unlockedHeadingYawRad = null;
    out.unlockedHeadingPitchRad = null;

    const hasCustomPivot = customPivotHeight !== null && customPivotHeight !== undefined && Number.isFinite(Number(customPivotHeight));
    const targetPivotH = hasCustomPivot
      ? Math.max(0.5, Number(customPivotHeight))
      : mountPreset === 'mech'
        ? (this.useLegacyMechPivot ? this.legacyMechPivotHeight : this.mechPivotHeight)
        : this.onFootPivotHeight;
    if (instant || dt <= 0) this._currentPivotHeight = targetPivotH;
    else this._currentPivotHeight += (targetPivotH - this._currentPivotHeight) * (1 - Math.exp(-10 * dt));

    const px = sanitizeFinite(Array.isArray(playerPosition) ? playerPosition[0] : playerPosition?.x, 0);
    const py = sanitizeFinite(Array.isArray(playerPosition) ? playerPosition[1] : playerPosition?.y, 0);
    const pz = sanitizeFinite(Array.isArray(playerPosition) ? playerPosition[2] : playerPosition?.z, 0);

    out.pivotHeight = this._currentPivotHeight;
    out.pivotPosition.x = px;
    out.pivotPosition.y = py + this._currentPivotHeight;
    out.pivotPosition.z = pz;

    if (this._lockedTargetId && Array.isArray(lockOnCandidates)) {
      for (let i = 0; i < lockOnCandidates.length; i += 1) {
        if (lockOnCandidates[i] && String(lockOnCandidates[i].id) === this._lockedTargetId) {
          this._lockedTarget = lockOnCandidates[i];
          break;
        }
      }
    }

    // 校验锁怪生命周期（死亡滞留 0.30s / 超距 / 1.2s 遮挡宽限）
    if (this.isLockedOn) {
      resolveTargetLockPointInto(this._lockedTarget, this._scratchTargetPos);
      const dist3d = Math.hypot(
        this._scratchTargetPos.x - out.pivotPosition.x,
        this._scratchTargetPos.y - out.pivotPosition.y,
        this._scratchTargetPos.z - out.pivotPosition.z,
      );
      if (this._lockedTarget.alive === false) {
        this._deathLingerSeconds += dt;
        if (this._deathLingerSeconds >= LOCK_ON_DEFAULTS.deathLingerSeconds) {
          this.releaseLockOn('target_dead');
          if (autoRelockOnDeath && Array.isArray(lockOnCandidates)) this.acquireLockOn(lockOnCandidates, out.pivotPosition);
        }
      } else if (dist3d > getLockOnRangesForTarget(this._lockedTarget).breakDist) {
        this.releaseLockOn('out_of_range');
      } else if (!this.hasLineOfSight(out.pivotPosition, this._scratchTargetPos)) {
        this._occlusionSeconds += dt;
        if (this._occlusionSeconds >= LOCK_ON_DEFAULTS.occlusionGraceSeconds) this.releaseLockOn('occluded_timeout');
      } else {
        this._occlusionSeconds = 0;
      }
    }

    // 不锁怪：仅 2 号角色 + 3 号玩家输入支点（0 多余强制自动化）
    if (!this.isLockedOn) {
      const yaw = sanitizeFinite(freeYawRad, 0);
      const pitch = clampScalar(sanitizeFinite(freePitchRad, 0.28), -1.1345, 1.309);
      const cosP = Math.cos(pitch);
      out.lockOnActive = false; out.targetId = null; out.singularityFrozen = false;
      out.softCorridorHoldActive = false; out.softCorridorYawErrorDeg = 0; out.occlusionGraceSeconds = 0;
      out.lookAtPosition.x = out.pivotPosition.x; out.lookAtPosition.y = out.pivotPosition.y; out.lookAtPosition.z = out.pivotPosition.z;
      out.armDirection.x = Math.sin(yaw) * cosP; out.armDirection.y = Math.sin(pitch); out.armDirection.z = Math.cos(yaw) * cosP;
      out.desiredDistance = Math.max(0.5, sanitizeFinite(desiredDistance, 5.2));
      out.resolvedYawRad = yaw; out.resolvedPitchRad = pitch;
      out.toTargetXZ.x = -Math.sin(yaw); out.toTargetXZ.z = -Math.cos(yaw);
      return out;
    }

    // 锁怪：1→2 水平连线 + 极近 <0.85m/>1.15m 奇点死区 + 双人同屏安全框
    resolveTargetLockPointInto(this._lockedTarget, out.targetLockPoint);
    const fr = computeLockOnFramingInto({
      pivotPosition: out.pivotPosition, targetLockPoint: out.targetLockPoint, target: this._lockedTarget,
      desiredDistance, fovDegrees, aspect, lockOnPitchPeekRad: this.lockOnPitchPeekRad,
      microPitchRad: this._microPitchRad, outLookAt: out.lookAtPosition, outFraming: this._scratchFraming,
    });

    if (this._singularityFrozen) {
      if (fr.horizDist > LOCK_ON_DEFAULTS.singularityExitMeters) this._singularityFrozen = false;
    } else if (fr.horizDist < LOCK_ON_DEFAULTS.singularityEnterMeters) {
      this._singularityFrozen = true;
    }

    if (!this._singularityFrozen && fr.horizDist > 1e-4) {
      const targetLineYaw = Math.atan2(-fr.toBossX, -fr.toBossZ);
      const corr = evaluateSoftCorridorHold(this._lockedLineYawRad, targetLineYaw, this._softCorridorHalfYawRad);
      this._softCorridorHoldActive = !instant && this._switchTransitionRemaining <= 0 && corr.inCorridor;
      this._softCorridorYawErrorDeg = corr.yawErrorDeg;
      this._lockedLineYawRad = stepEldenRingLockOnYaw({
        currentYawRad: this._lockedLineYawRad,
        targetYawRad: targetLineYaw,
        horizDist: fr.horizDist,
        deltaSeconds: dt,
        instant,
        isSwitchingTarget: this._switchTransitionRemaining > 0,
        softCorridorHalfYawRad: this._softCorridorHalfYawRad,
      });
    } else {
      this._softCorridorHoldActive = true;
      this._softCorridorYawErrorDeg = 0;
    }

    // 垂直软安全走廊：目标与主角已在舒适区且非切靶时严格保持 Δpitch = 0
    if (instant || this._lockedPitchRad === null) {
      this._lockedPitchRad = fr.pitchRad;
    } else {
      const dPitch = fr.pitchRad - this._lockedPitchRad;
      const pHalf = this._switchTransitionRemaining > 0 ? 0 : LOCK_ON_DEFAULTS.softCorridorHalfPitchRad;
      if (Math.abs(dPitch) > pHalf) {
        const excessP = dPitch - Math.sign(dPitch) * pHalf;
        this._lockedPitchRad += excessP * (1 - Math.exp(-6.0 * dt));
      }
    }

    const finalYaw = wrapAngleRad(this._lockedLineYawRad + this._microYawRad);
    const finalPitch = clampScalar(this._lockedPitchRad, 0.04, 0.68);
    const cosP = Math.cos(finalPitch);
    out.lockOnActive = true;
    out.targetId = this._lockedTargetId;
    out.singularityFrozen = this._singularityFrozen;
    out.softCorridorHoldActive = this._softCorridorHoldActive;
    out.softCorridorYawErrorDeg = this._softCorridorYawErrorDeg;
    out.occlusionGraceSeconds = this._occlusionSeconds;
    out.armDirection.x = Math.sin(finalYaw) * cosP;
    out.armDirection.y = Math.sin(finalPitch);
    out.armDirection.z = Math.cos(finalYaw) * cosP;
    out.desiredDistance = fr.desiredDistance;
    out.resolvedYawRad = finalYaw;
    out.resolvedPitchRad = finalPitch;
    out.toTargetXZ.x = fr.horizDist > 1e-4 ? fr.toBossX / fr.horizDist : -Math.sin(finalYaw);
    out.toTargetXZ.z = fr.horizDist > 1e-4 ? fr.toBossZ / fr.horizDist : -Math.cos(finalYaw);
    return out;
  }

  getDiagnostics() {
    return {
      lockOnActive: this.isLockedOn,
      lockedTargetId: this._lockedTargetId,
      singularityFrozen: this._singularityFrozen,
      softCorridorHoldActive: this._softCorridorHoldActive,
      softCorridorYawErrorDeg: this._softCorridorYawErrorDeg,
      softCorridorHalfYawDeg: Number(((this._softCorridorHalfYawRad * 180) / Math.PI).toFixed(2)),
      occlusionSeconds: this._occlusionSeconds,
      switchCooldown: this._switchCooldown,
      lockOnPitchPeekRad: this.lockOnPitchPeekRad,
      currentPivotHeight: this._currentPivotHeight,
    };
  }
}

export function createCameraTargetPipelineComponent(options = {}) {
  return new CameraTargetPipelineComponent(options);
}

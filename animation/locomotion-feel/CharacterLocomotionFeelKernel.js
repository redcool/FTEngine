// CharacterLocomotionFeelKernel.js — FTEngine v0.5.8.0 L2 精简 UE5 CMC 运动物理纯核心单元（<= 280L，0 DOM，0 Three.js，0 GC，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.1 + PM-FEEL #3/#5：
//   1. 硬钳制 dt <= 0.05s；2. 地面三分离(摩擦/加速/制动)+空中 airControlFactor 不套地面摩擦；
//   3. 180° Pivot + Step-Up visualMeshOffsetY 硬限幅 [-0.45,+0.45]m（瞬移/大落差即时归零）；4. 战斗让权 + 双朝向解耦。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { FEEL_PRESET_IDS, getFeelPresetCopy, normalizeFeelPresetInto } from './LocomotionFeelPresets.js';

export const LOCOMOTION_ORIENT_MODES = Object.freeze({
  ORIENT_TO_MOVEMENT: 'orient_to_movement',
  STRAFE_LOCK_OR_AIM: 'strafe_lock_or_aim',
});
export const MAX_LOCOMOTION_STEP_DT = 0.05;
export const HARD_MAX_VISUAL_MESH_OFFSET_M = 0.45;
export const TELEPORT_STEP_RESET_THRESHOLD_M = 0.65;
const PIVOT_COS_THRESHOLD = -0.70710678;

function wrapAngleRad(rad) {
  let a = sanitizeFinite(rad, 0);
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function moveAngleToward(current, target, maxDeltaRad) {
  const diff = wrapAngleRad(target - current);
  return Math.abs(diff) <= maxDeltaRad ? wrapAngleRad(target) : wrapAngleRad(current + Math.sign(diff) * maxDeltaRad);
}

export class CharacterLocomotionFeelKernel {
  constructor(options = {}) {
    this._preset = getFeelPresetCopy(options.presetId || FEEL_PRESET_IDS.TACTICAL_LYRA);
    if (options.preset && typeof options.preset === 'object') normalizeFeelPresetInto(options.preset, this._preset, this._preset.presetId);

    this._velX = 0; this._velZ = 0;
    this._facingYawRad = sanitizeFinite(options.initialYawRad, 0);
    this._prevFacingYawRad = this._facingYawRad;
    this._pivotRemainingSec = 0; this._visualMeshOffsetY = 0; this._stepCount = 0;

    // 预分配零 GC 输出槽（1,000 帧复用同一引用）
    this.out = {
      presetId: this._preset.presetId, velX: 0, velZ: 0, horizontalSpeed: 0, targetSpeed: 0, speedRatio: 0,
      facingYawRad: this._facingYawRad, yawAngularVelocityRadSec: 0, moveAngleRad: 0,
      predictedStopDistanceMeters: 0, pivotActive: false, pivotRemainingSec: 0, locomotionEvent: 'idle',
      visualMeshOffsetY: 0, isGrounded: true, yieldedToCombat: false,
      orientMode: LOCOMOTION_ORIENT_MODES.ORIENT_TO_MOVEMENT, dtClampedSec: 0, stepCount: 0,
    };
  }

  /** 0ms 热切预设：只更新动力学参数，绝不重置速度/朝向/偏移。 */
  setPreset(presetOrId) {
    if (typeof presetOrId === 'string') normalizeFeelPresetInto(getFeelPresetCopy(presetOrId), this._preset, presetOrId);
    else if (presetOrId && typeof presetOrId === 'object') normalizeFeelPresetInto(presetOrId, this._preset, this._preset.presetId);
    this.out.presetId = this._preset.presetId;
    return this._preset;
  }

  getPreset() { return this._preset; }

  setState({ velX, velZ, facingYawRad, visualMeshOffsetY } = {}) {
    if (velX !== undefined) this._velX = sanitizeFinite(velX, this._velX);
    if (velZ !== undefined) this._velZ = sanitizeFinite(velZ, this._velZ);
    if (facingYawRad !== undefined) { this._facingYawRad = wrapAngleRad(facingYawRad); this._prevFacingYawRad = this._facingYawRad; }
    if (visualMeshOffsetY !== undefined) {
      const cap = Math.min(HARD_MAX_VISUAL_MESH_OFFSET_M, this._preset.maxVisualMeshOffsetM);
      this._visualMeshOffsetY = clampScalar(sanitizeFinite(visualMeshOffsetY, 0), -cap, cap);
    }
  }

  resetVisualMeshOffset() { this._visualMeshOffsetY = 0; this.out.visualMeshOffsetY = 0; }

  reset(initialYawRad = 0) {
    this._velX = 0; this._velZ = 0;
    this._facingYawRad = wrapAngleRad(initialYawRad); this._prevFacingYawRad = this._facingYawRad;
    this._pivotRemainingSec = 0; this._visualMeshOffsetY = 0;
    this._writeOut(0, 0, 'idle', true, false, LOCOMOTION_ORIENT_MODES.ORIENT_TO_MOVEMENT, 0);
  }

  _writeOut(targetSpeed, moveAngleRad, locEvent, isGrounded, yielded, orientMode, dt) {
    const p = this._preset;
    const out = this.out;
    const spd = Math.hypot(this._velX, this._velZ);
    out.presetId = p.presetId;
    out.velX = this._velX; out.velZ = this._velZ; out.horizontalSpeed = spd;
    out.targetSpeed = targetSpeed; out.speedRatio = clampScalar(spd / Math.max(0.1, p.runSpeedMps), 0, 2);
    out.facingYawRad = this._facingYawRad;
    out.yawAngularVelocityRadSec = dt > 1e-5 ? wrapAngleRad(this._facingYawRad - this._prevFacingYawRad) / dt : 0;
    out.moveAngleRad = moveAngleRad;
    out.predictedStopDistanceMeters = isGrounded ? (spd * spd) / (2 * Math.max(0.1, p.brakingDeceleration)) : 0;
    out.pivotActive = this._pivotRemainingSec > 0; out.pivotRemainingSec = this._pivotRemainingSec;
    out.locomotionEvent = locEvent; out.visualMeshOffsetY = this._visualMeshOffsetY;
    out.isGrounded = isGrounded; out.yieldedToCombat = yielded; out.orientMode = orientMode;
    out.dtClampedSec = dt; out.stepCount = this._stepCount;
    return out;
  }

  step(ctx = {}, deltaSeconds = 1 / 60) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, MAX_LOCOMOTION_STEP_DT);
    const p = this._preset;
    this._stepCount += 1;
    this._prevFacingYawRad = this._facingYawRad;

    const isGrounded = ctx.isGrounded !== false;
    const teleported = Boolean(ctx.teleported);
    const externalOverride = Boolean(ctx.externalOverrideActive || ctx.yieldToCombatMotion);
    const stepDeltaY = sanitizeFinite(ctx.stepDeltaY, 0);
    const maxOffset = Math.min(HARD_MAX_VISUAL_MESH_OFFSET_M, p.maxVisualMeshOffsetM);
    const orientMode = ctx.strafeLockOrAim ? LOCOMOTION_ORIENT_MODES.STRAFE_LOCK_OR_AIM : LOCOMOTION_ORIENT_MODES.ORIENT_TO_MOVEMENT;

    // PM-FEEL #3.4：台阶视觉平滑吸收（瞬移/重生/高空大落差即时归零防穿地）
    if (teleported || Math.abs(stepDeltaY) > TELEPORT_STEP_RESET_THRESHOLD_M) {
      this._visualMeshOffsetY = 0;
    } else {
      if (stepDeltaY !== 0) this._visualMeshOffsetY = clampScalar(this._visualMeshOffsetY - stepDeltaY, -maxOffset, maxOffset);
      if (Math.abs(this._visualMeshOffsetY) > 1e-5 && dt > 0) {
        const alpha = 1 - Math.exp(-dt / Math.max(0.01, p.stepMeshSmoothTimeSec));
        this._visualMeshOffsetY += (0 - this._visualMeshOffsetY) * alpha;
        if (Math.abs(this._visualMeshOffsetY) < 1e-4) this._visualMeshOffsetY = 0;
      }
    }

    // PM-FEEL #3.3：翻滚/战斗根位移/顿帧期间优雅让权不互相拉扯
    if (externalOverride) {
      if (ctx.externalVelX !== undefined) this._velX = sanitizeFinite(ctx.externalVelX, this._velX);
      if (ctx.externalVelZ !== undefined) this._velZ = sanitizeFinite(ctx.externalVelZ, this._velZ);
      if (ctx.externalYawRad !== undefined) this._facingYawRad = wrapAngleRad(ctx.externalYawRad);
      this._pivotRemainingSec = 0;
      return this._writeOut(Math.hypot(this._velX, this._velZ), 0, 'combat_override', isGrounded, true, orientMode, dt);
    }

    const rawInX = sanitizeFinite(ctx.moveWorldX, 0), rawInZ = sanitizeFinite(ctx.moveWorldZ, 0);
    const rawMag = Math.hypot(rawInX, rawInZ), hasInput = rawMag > 1e-4, clampedMag = Math.min(1, rawMag);
    const inDirX = hasInput ? rawInX / rawMag : 0, inDirZ = hasInput ? rawInZ / rawMag : 0;
    const wantsSprint = Boolean(ctx.sprinting) && hasInput && clampedMag >= 0.7;
    const speedScale = clampScalar(sanitizeFinite(ctx.speedScale, 1.0), 0.1, 2.0);
    let targetSpeed = 0;
    if (hasInput) {
      if (wantsSprint) targetSpeed = p.sprintSpeedMps * speedScale;
      else if (clampedMag <= 0.45) targetSpeed = (p.walkSpeedMps * (clampedMag / 0.45)) * speedScale;
      else targetSpeed = (p.walkSpeedMps + (p.runSpeedMps - p.walkSpeedMps) * ((clampedMag - 0.45) / 0.55)) * speedScale;
    }

    const curSpeed = Math.hypot(this._velX, this._velZ);
    let locEvent = curSpeed > 0.08 ? (wantsSprint ? 'sprint' : 'run') : 'idle';

    if (isGrounded) {
      if (hasInput && p.pivotEnabled && curSpeed >= p.runSpeedMps * p.pivotMinSpeedRatio) {
        const dot = (this._velX / curSpeed) * inDirX + (this._velZ / curSpeed) * inDirZ;
        if (dot <= PIVOT_COS_THRESHOLD && this._pivotRemainingSec <= 0) this._pivotRemainingSec = p.pivotDurationSec;
      }
      if (this._pivotRemainingSec > 0) { this._pivotRemainingSec = Math.max(0, this._pivotRemainingSec - dt); locEvent = 'pivot'; }

      if (hasInput) {
        const pivotBoost = this._pivotRemainingSec > 0 ? 1.8 : 1.0;
        const fricAlpha = Math.min(1, p.groundFriction * pivotBoost * dt);
        const proj = Math.max(0, curSpeed > 1e-4 ? (this._velX * inDirX + this._velZ * inDirZ) : 0);
        this._velX += (inDirX * proj - this._velX) * fricAlpha;
        this._velZ += (inDirZ * proj - this._velZ) * fricAlpha;

        const dvx = inDirX * targetSpeed - this._velX, dvz = inDirZ * targetSpeed - this._velZ;
        const dvLen = Math.hypot(dvx, dvz);
        const maxDeltaV = p.maxAcceleration * (this._pivotRemainingSec > 0 ? 1.35 : 1.0) * dt;
        if (dvLen <= maxDeltaV || dvLen < 1e-5) { this._velX = inDirX * targetSpeed; this._velZ = inDirZ * targetSpeed; }
        else { this._velX += (dvx / dvLen) * maxDeltaV; this._velZ += (dvz / dvLen) * maxDeltaV; }
        if (this._pivotRemainingSec <= 0) locEvent = curSpeed < 0.35 ? 'start' : (wantsSprint ? 'sprint' : (targetSpeed <= p.walkSpeedMps + 0.15 ? 'walk' : 'run'));
      } else {
        this._pivotRemainingSec = 0;
        const brakeDelta = p.brakingDeceleration * dt;
        if (curSpeed <= brakeDelta || curSpeed < 1e-4) { this._velX = 0; this._velZ = 0; locEvent = 'idle'; }
        else { const k = (curSpeed - brakeDelta) / curSpeed; this._velX *= k; this._velZ *= k; locEvent = 'stop'; }
      }
    } else {
      // PM-FEEL #3.2：空中严禁套用 groundFriction 或 brakingDeceleration，仅按 airControlFactor 轻量微调
      this._pivotRemainingSec = 0; locEvent = 'airborne';
      if (hasInput) {
        const desiredSpd = Math.max(curSpeed, targetSpeed);
        const dvx = inDirX * desiredSpd - this._velX, dvz = inDirZ * desiredSpd - this._velZ;
        const dvLen = Math.hypot(dvx, dvz);
        if (dvLen > 1e-5) {
          const stepLen = Math.min(dvLen, p.maxAcceleration * p.airControlFactor * dt);
          this._velX += (dvx / dvLen) * stepLen; this._velZ += (dvz / dvLen) * stepLen;
        }
      }
    }

    const nextSpeed = Math.hypot(this._velX, this._velZ);
    const maxTurnRad = (p.rotationRateDegPerSec * Math.PI / 180) * dt;
    if (orientMode === LOCOMOTION_ORIENT_MODES.STRAFE_LOCK_OR_AIM && Number.isFinite(Number(ctx.aimYawRad))) {
      this._facingYawRad = moveAngleToward(this._facingYawRad, Number(ctx.aimYawRad), maxTurnRad * 1.35);
    } else if (hasInput && nextSpeed > 0.05) {
      this._facingYawRad = moveAngleToward(this._facingYawRad, Math.atan2(this._velX, this._velZ), maxTurnRad);
    }
    const moveAngleRad = nextSpeed > 0.05 ? wrapAngleRad(Math.atan2(this._velX, this._velZ) - this._facingYawRad) : 0;
    return this._writeOut(targetSpeed, moveAngleRad, locEvent, isGrounded, false, orientMode, dt);
  }
}

export function createCharacterLocomotionFeelKernel(options = {}) {
  return new CharacterLocomotionFeelKernel(options);
}

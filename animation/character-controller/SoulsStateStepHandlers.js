// SoulsStateStepHandlers.js — 魂系角色控制器地面/空中物理积分与 10 态分支推进纯核心单元（SPEC-ENG-KISS-001，零 DOM/WebGL）。

import { TRAVERSAL_STATES } from '../traversal-optics-kit/LadderClimbAndRollController.js';
import { evaluateRollSpeedMultiplier } from './RollVelocityCurve.js';
import {
  FALL_SEVERITY_LEVELS,
  SOULS_CHARACTER_STATES,
  clampScalar,
  evaluateFallTouchdownSeverity,
  rotateAngleTowards,
  sanitizeFinite,
} from './SoulsControllerConfigAndMath.js';

export function queryFloorHeightAt(ctx, x, z, referenceY) {
  if (ctx.surfaceResolver && typeof ctx.surfaceResolver.resolveWalkableFloorAt === 'function') {
    return ctx.surfaceResolver.resolveWalkableFloorAt(x, z, referenceY, ctx.config.stepHeightMeters);
  }
  if (ctx.floorHeightResolver) {
    return { y: sanitizeFinite(ctx.floorHeightResolver(x, z, referenceY), ctx.config.baseGroundY), surfaceType: 'ground', surfaceId: null };
  }
  return { y: ctx.config.baseGroundY, surfaceType: 'ground', surfaceId: null };
}

export function resolveHorizontalMoveAndFloor(ctx, prevPos, desiredX, desiredZ) {
  if (ctx.surfaceResolver && typeof ctx.surfaceResolver.resolveCharacterMove === 'function') {
    ctx.desiredPosScratch.x = desiredX;
    ctx.desiredPosScratch.y = prevPos.y;
    ctx.desiredPosScratch.z = desiredZ;
    const r = ctx.surfaceResolver.resolveCharacterMove(
      prevPos,
      ctx.desiredPosScratch,
      ctx.config.characterRadiusMeters,
      ctx.config.stepHeightMeters
    );
    return {
      x: r.position.x,
      z: r.position.z,
      floorY: r.position.y,
      surfaceType: r.surfaceType,
      surfaceId: r.surfaceId,
      insideZoneId: r.insideZoneId,
      collidedWallIds: r.collidedWallIds || [],
    };
  }
  const floor = queryFloorHeightAt(ctx, desiredX, desiredZ, prevPos.y);
  return {
    x: desiredX,
    z: desiredZ,
    floorY: floor.y,
    surfaceType: floor.surfaceType,
    surfaceId: floor.surfaceId,
    insideZoneId: null,
    collidedWallIds: [],
  };
}

export function enterFallState(ctx, reason) {
  ctx.isGrounded = false;
  ctx.fallPeakY = Math.max(ctx.fallPeakY, ctx.position.y);
  ctx.ungroundedElapsedSeconds = 0;
  ctx.bufferedAction = null;
  ctx.transitionState(SOULS_CHARACTER_STATES.FALL, reason, 0);
}

export function handleTouchdown(ctx, floorY) {
  ctx.position.y = floorY;
  const impactSpeed = Math.abs(ctx.velocity.y);
  const fallHeight = Math.max(0, ctx.fallPeakY - floorY);
  ctx.velocity.y = 0;
  ctx.isGrounded = true;
  ctx.ungroundedElapsedSeconds = 0;
  ctx.lastFallHeightMeters = Number(fallHeight.toFixed(4));
  ctx.lastImpactSpeedMetersPerSec = Number(impactSpeed.toFixed(4));

  const evalRes = evaluateFallTouchdownSeverity(fallHeight, ctx.config, ctx.touchdownScratch);
  ctx.activeLandingSeverity = evalRes.severity;
  ctx.lastFallImpactEvent = {
    fallHeightMeters: ctx.lastFallHeightMeters,
    impactSpeedMetersPerSec: ctx.lastImpactSpeedMetersPerSec,
    severity: evalRes.severity,
    damageRatio: evalRes.damageRatio,
    position: { ...ctx.position },
  };
  if (ctx.onFallImpact) ctx.onFallImpact(ctx.lastFallImpactEvent);
  if (evalRes.severity === FALL_SEVERITY_LEVELS.FATAL) {
    ctx.transitionState(SOULS_CHARACTER_STATES.DEAD, 'fatal_fall', 0);
  } else {
    ctx.transitionState(SOULS_CHARACTER_STATES.LAND, `land_${evalRes.severity}`, evalRes.landDuration);
  }
}

export function applyHorizontalAndVerticalPhysics(ctx, desiredVx, desiredVz, dt, allowEnterFall = true) {
  const { position, velocity, config, prevPosScratch } = ctx;
  prevPosScratch.x = position.x;
  prevPosScratch.y = position.y;
  prevPosScratch.z = position.z;
  const resolved = resolveHorizontalMoveAndFloor(ctx, prevPosScratch, position.x + desiredVx * dt, position.z + desiredVz * dt);
  position.x = resolved.x;
  position.z = resolved.z;
  ctx.currentFloorY = resolved.floorY;
  ctx.currentSurfaceType = resolved.surfaceType;
  ctx.currentSurfaceId = resolved.surfaceId;
  ctx.insideZoneId = resolved.insideZoneId;
  ctx.collidedWallIds = resolved.collidedWallIds;
  velocity.x = dt > 1e-6 ? (position.x - prevPosScratch.x) / dt : 0;
  velocity.z = dt > 1e-6 ? (position.z - prevPosScratch.z) / dt : 0;

  if (ctx.state === SOULS_CHARACTER_STATES.FALL) {
    velocity.y = Math.max(velocity.y - config.gravityMetersPerSecSq * dt, -config.terminalFallSpeedMetersPerSec);
    position.y += velocity.y * dt;
    ctx.fallPeakY = Math.max(ctx.fallPeakY, position.y);
    if (position.y <= ctx.currentFloorY + 0.02 && velocity.y <= 0) handleTouchdown(ctx, ctx.currentFloorY);
    return;
  }

  if (position.y - ctx.currentFloorY > config.airborneHeightThresholdMeters) {
    ctx.ungroundedElapsedSeconds += dt;
    if (allowEnterFall && ctx.ungroundedElapsedSeconds >= config.coyoteTimeSeconds) {
      ctx.fallPeakY = position.y;
      velocity.y = Math.min(velocity.y, 0);
      enterFallState(ctx, 'stepped_off_ledge');
      velocity.y = Math.max(velocity.y - config.gravityMetersPerSecSq * dt, -config.terminalFallSpeedMetersPerSec);
      position.y = Math.max(ctx.currentFloorY, position.y + velocity.y * dt);
      if (position.y <= ctx.currentFloorY + 0.02 && velocity.y <= 0) handleTouchdown(ctx, ctx.currentFloorY);
    }
  } else {
    position.y = ctx.currentFloorY;
    velocity.y = 0;
    ctx.isGrounded = true;
    ctx.ungroundedElapsedSeconds = 0;
    ctx.fallPeakY = ctx.currentFloorY;
  }
}

export function stepLadderClimbState(ctx, dt, input, staminaBalance, fastSlideHeld, rollPressed) {
  ctx.stateElapsedSeconds += dt;
  const prevY = ctx.position.y;
  const climbAxis = clampScalar(sanitizeFinite(input.climbAxis, sanitizeFinite(input.moveZ, 0)), -1, 1);
  const ladderSnap = ctx.ladderController.update(
    dt,
    { position: ctx.position, yawRadians: ctx.yawRadians, staminaBalance },
    { climbAxis, fastSlide: fastSlideHeld, rollPressed }
  );
  ctx.position.x = ladderSnap.position.x;
  ctx.position.y = ladderSnap.position.y;
  ctx.position.z = ladderSnap.position.z;
  ctx.yawRadians = ladderSnap.yawRadians;
  ctx.velocity.x = 0;
  ctx.velocity.z = 0;
  ctx.velocity.y = dt > 1e-6 ? (ctx.position.y - prevY) / dt : 0;
  ctx.activeLadderId = ladderSnap.activeLadderId;
  ctx.climbProgress = ladderSnap.climbProgress;
  ctx.isFastSlidingLadder = ladderSnap.state === TRAVERSAL_STATES.FAST_SLIDE;

  if (ladderSnap.isClimbing) {
    ctx.isGrounded = false;
    if (ctx.isFastSlidingLadder) ctx.lastClimbPlaybackRate = 1.0;
    else if (Math.abs(climbAxis) <= 0.05 || Math.abs(ctx.velocity.y) < 1e-3) ctx.lastClimbPlaybackRate = 0;
    else ctx.lastClimbPlaybackRate = ctx.velocity.y / ctx.config.ladderReferenceClimbSpeedMetersPerSec;
    ctx.ladderAnimPhase = (((ctx.ladderAnimPhase + ctx.lastClimbPlaybackRate * dt) % 1) + 1) % 1;
    return;
  }

  ctx.activeLadderId = null;
  ctx.climbProgress = 0;
  ctx.isFastSlidingLadder = false;
  ctx.lastClimbPlaybackRate = 0;
  ctx.currentFloorY = queryFloorHeightAt(ctx, ctx.position.x, ctx.position.z, ctx.position.y).y;
  if (ctx.position.y - ctx.currentFloorY > ctx.config.airborneHeightThresholdMeters) {
    ctx.fallPeakY = ctx.position.y;
    enterFallState(ctx, 'ladder_cancel_airborne');
  } else {
    ctx.position.y = ctx.currentFloorY;
    ctx.isGrounded = true;
    ctx.transitionState(SOULS_CHARACTER_STATES.IDLE, `ladder_exit_${ladderSnap.dismountedEnd || 'ground'}`);
  }
}

export function stepRollActionState(ctx, dt, staminaBalance) {
  ctx.stateElapsedSeconds += dt;
  const progress = clampScalar(ctx.stateDurationSeconds > 1e-6 ? ctx.stateElapsedSeconds / ctx.stateDurationSeconds : 1, 0, 1);
  ctx.lastRollSpeedMultiplier = evaluateRollSpeedMultiplier(progress, ctx.config.rollCurve);
  const rollSpeed = ctx.config.rollPeakSpeedMetersPerSec * ctx.lastRollSpeedMultiplier;
  applyHorizontalAndVerticalPhysics(ctx, ctx.rollDirectionXZ.x * rollSpeed, ctx.rollDirectionXZ.z * rollSpeed, dt, true);

  if (ctx.state !== SOULS_CHARACTER_STATES.ROLL) return 0;
  if (progress >= ctx.config.rollCancelWindowNormalizedTime && ctx.bufferedAction) {
    ctx.rollCooldownRemaining = 0;
    ctx.evadedAttackIdsInRoll.clear();
    return ctx.tryConsumeBufferedAction(staminaBalance).staminaConsumed;
  }
  if (ctx.stateElapsedSeconds >= ctx.stateDurationSeconds) {
    ctx.rollCooldownRemaining = ctx.config.rollCooldownSeconds;
    ctx.lastRollSpeedMultiplier = 0;
    ctx.evadedAttackIdsInRoll.clear();
    const consumed = ctx.tryConsumeBufferedAction(staminaBalance);
    if (!consumed.consumed) ctx.transitionState(SOULS_CHARACTER_STATES.IDLE, 'roll_complete');
    return consumed.staminaConsumed;
  }
  return 0;
}

export function stepAttackActionState(ctx, dt, staminaBalance) {
  ctx.stateElapsedSeconds += dt;
  const progress = clampScalar(ctx.stateDurationSeconds > 1e-6 ? ctx.stateElapsedSeconds / ctx.stateDurationSeconds : 1, 0, 1);
  const lungeFactor = progress < ctx.config.attackLungeEndNormalizedTime ? 1 - progress / ctx.config.attackLungeEndNormalizedTime : 0;
  const lungeSpeed = ctx.config.attackForwardLungeSpeedMetersPerSec * lungeFactor;
  applyHorizontalAndVerticalPhysics(ctx, ctx.attackDirectionXZ.x * lungeSpeed, ctx.attackDirectionXZ.z * lungeSpeed, dt, true);

  if (ctx.state !== SOULS_CHARACTER_STATES.ATTACK) return 0;
  if (progress >= ctx.config.attackCancelWindowNormalizedTime && ctx.bufferedAction) {
    return ctx.tryConsumeBufferedAction(staminaBalance).staminaConsumed;
  }
  if (ctx.stateElapsedSeconds >= ctx.stateDurationSeconds) {
    const consumed = ctx.tryConsumeBufferedAction(staminaBalance);
    if (!consumed.consumed) ctx.transitionState(SOULS_CHARACTER_STATES.IDLE, 'attack_complete');
    return consumed.staminaConsumed;
  }
  return 0;
}

export function stepGroundLocomotionState(ctx, dt, input, staminaBalance, flags) {
  ctx.stateElapsedSeconds += dt;
  if (flags.interactPressed) {
    const enterResult = ctx.ladderController.tryEnterLadder(ctx.position);
    if (enterResult.entered) {
      ctx.position.x = enterResult.position.x;
      ctx.position.y = enterResult.position.y;
      ctx.position.z = enterResult.position.z;
      const snap = ctx.ladderController.getSnapshot();
      ctx.yawRadians = snap.yawRadians;
      ctx.activeLadderId = enterResult.ladderId;
      ctx.climbProgress = snap.climbProgress;
      ctx.lastClimbPlaybackRate = 0;
      ctx.isFastSlidingLadder = false;
      ctx.isGrounded = false;
      ctx.velocity.x = 0; ctx.velocity.y = 0; ctx.velocity.z = 0;
      ctx.transitionState(SOULS_CHARACTER_STATES.LADDER_CLIMB, `enter_ladder_${enterResult.end}`);
      return 0;
    }
  }

  if (flags.rollPressed) {
    const rollRes = ctx.startRoll(ctx.preferredDirScratch, staminaBalance);
    if (rollRes.started) {
      const speed = ctx.config.rollPeakSpeedMetersPerSec * evaluateRollSpeedMultiplier(0, ctx.config.rollCurve);
      applyHorizontalAndVerticalPhysics(ctx, ctx.rollDirectionXZ.x * speed, ctx.rollDirectionXZ.z * speed, dt, true);
    }
    return rollRes.staminaConsumed;
  }
  if (flags.attackPressed) return ctx.startAttack(ctx.preferredDirScratch, staminaBalance).staminaConsumed;
  if (ctx.bufferedAction) {
    const consumed = ctx.tryConsumeBufferedAction(staminaBalance);
    if (consumed.consumed) return consumed.staminaConsumed;
  }

  if (ctx.moveInputScratch.magnitude > 0.08) {
    const targetYaw = Math.atan2(ctx.moveInputScratch.directionXZ.x, ctx.moveInputScratch.directionXZ.z);
    ctx.yawRadians = rotateAngleTowards(ctx.yawRadians, targetYaw, ctx.config.turnSpeedRadiansPerSec * dt);
    const isRunning = flags.sprintHeld || (ctx.moveInputScratch.magnitude >= 0.85 && Boolean(input.autoRunOnFullStick));
    const targetSpeed = (isRunning ? ctx.config.runSpeedMetersPerSec : ctx.config.walkSpeedMetersPerSec) * ctx.moveInputScratch.magnitude;
    ctx.transitionState(isRunning ? SOULS_CHARACTER_STATES.RUN : SOULS_CHARACTER_STATES.WALK, 'locomotion');
    applyHorizontalAndVerticalPhysics(
      ctx,
      ctx.moveInputScratch.directionXZ.x * targetSpeed,
      ctx.moveInputScratch.directionXZ.z * targetSpeed,
      dt,
      true
    );
  } else {
    ctx.transitionState(SOULS_CHARACTER_STATES.IDLE, 'stop_moving');
    applyHorizontalAndVerticalPhysics(ctx, 0, 0, dt, true);
  }
  return 0;
}

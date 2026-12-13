// SoulsCharacterController.js — 魂系 10 态通用角色控制器主调度器（FTEngine v0.2.6.0 · SPEC-ENG-KISS-001 拆解重构）。
// 正交核心子单元：
//   - SoulsControllerConfigAndMath.js：配置标准化、移动方向变换与跌落分级纯计算；
//   - SoulsAnimationIntentBuilder.js：10 态标准化 animationIntent 零 GC 构建器；
//   - SoulsStateStepHandlers.js：地面/空中重力物理与 10 态分支推进核心单元；
//   - RollVelocityCurve.js：翻滚分段速度衰减防滑步曲线。

import { ACTION_BITS, hasActionBit } from '../../core/InputActionContract.js';
import { createLadderClimbAndRollController } from '../traversal-optics-kit/LadderClimbAndRollController.js';
import { evaluateRollSpeedMultiplier } from './RollVelocityCurve.js';
import {
  DEFAULT_SOULS_CONTROLLER_CONFIG,
  FALL_SEVERITY_LEVELS,
  SOULS_CHARACTER_STATES,
  clampScalar,
  normalizeDirectionXZInto,
  resolveSoulsControllerConfig,
  resolveWorldMoveInputInto,
  sanitizeFinite,
  wrapRadians,
} from './SoulsControllerConfigAndMath.js';
import { buildSoulsAnimationIntent } from './SoulsAnimationIntentBuilder.js';
import {
  applyHorizontalAndVerticalPhysics,
  stepAttackActionState,
  stepGroundLocomotionState,
  stepLadderClimbState,
  stepRollActionState,
} from './SoulsStateStepHandlers.js';

export {
  SOULS_CHARACTER_STATES,
  FALL_SEVERITY_LEVELS,
  DEFAULT_SOULS_CONTROLLER_CONFIG,
};

/**
 * 创建魂系通用角色控制器（主调度器：串联 10 态流转、输入缓冲、攻防判定与动画意图输出）。
 */
export function createSoulsCharacterController(options = {}) {
  const config = resolveSoulsControllerConfig(options);
  const ladderController =
    options.ladderController ||
    createLadderClimbAndRollController({ defaultClimbSpeedMetersPerSec: config.ladderReferenceClimbSpeedMetersPerSec });
  const onStateChanged = typeof options.onStateChanged === 'function' ? options.onStateChanged : null;
  const onPerfectDodge = typeof options.onPerfectDodge === 'function' ? options.onPerfectDodge : null;

  const ctx = {
    config,
    surfaceResolver: options.surfaceResolver || null,
    floorHeightResolver: typeof options.floorHeightResolver === 'function' ? options.floorHeightResolver : null,
    ladderController,
    onFallImpact: typeof options.onFallImpact === 'function' ? options.onFallImpact : null,
    position: {
      x: sanitizeFinite(options.initialPosition?.x, 0),
      y: sanitizeFinite(options.initialPosition?.y, config.baseGroundY),
      z: sanitizeFinite(options.initialPosition?.z, 0),
    },
    velocity: { x: 0, y: 0, z: 0 },
    yawRadians: wrapRadians(sanitizeFinite(options.initialYawRadians, 0)),
    state: SOULS_CHARACTER_STATES.IDLE,
    stateElapsedSeconds: 0,
    stateDurationSeconds: 0,
    isGrounded: true,
    currentFloorY: sanitizeFinite(options.initialPosition?.y, config.baseGroundY),
    currentSurfaceType: 'ground',
    currentSurfaceId: null,
    insideZoneId: null,
    collidedWallIds: [],
    rollDirectionXZ: { x: 0, z: 1 },
    rollCooldownRemaining: 0,
    lastRollSpeedMultiplier: 0,
    evadedAttackIdsInRoll: new Set(),
    attackDirectionXZ: { x: 0, z: 1 },
    attackComboIndex: 0,
    ungroundedElapsedSeconds: 0,
    fallPeakY: sanitizeFinite(options.initialPosition?.y, config.baseGroundY),
    lastFallHeightMeters: 0,
    lastImpactSpeedMetersPerSec: 0,
    activeLandingSeverity: null,
    lastFallImpactEvent: null,
    ladderAnimPhase: 0,
    lastClimbPlaybackRate: 0,
    isFastSlidingLadder: false,
    activeLadderId: null,
    climbProgress: 0,
    bufferedAction: null,
    moveInputScratch: { magnitude: 0, directionXZ: { x: 0, z: 1 } },
    preferredDirScratch: { x: 0, z: 1 },
    prevPosScratch: { x: 0, y: 0, z: 0 },
    desiredPosScratch: { x: 0, y: 0, z: 0 },
    touchdownScratch: { severity: FALL_SEVERITY_LEVELS.SOFT, damageRatio: 0, landDuration: 0 },
    transitionState: null,
    startRoll: null,
    startAttack: null,
    tryConsumeBufferedAction: null,
  };

  const intentCtxScratch = {
    state: SOULS_CHARACTER_STATES.IDLE,
    stateElapsedSeconds: 0,
    stateDurationSeconds: 0,
    velocityX: 0,
    velocityY: 0,
    velocityZ: 0,
    isFastSlidingLadder: false,
    ladderAnimPhase: 0,
    lastClimbPlaybackRate: 0,
    activeLandingSeverity: null,
  };
  const lastAnimationIntent = {
    state: SOULS_CHARACTER_STATES.IDLE,
    locomotionState: 'idle',
    normalizedTime: 0,
    playbackRate: 1,
    blendSeconds: 0.18,
    loop: true,
    moveSpeed: 0,
    landingSeverity: null,
  };
  const flagsScratch = {
    rollPressed: false,
    attackPressed: false,
    interactPressed: false,
    sprintHeld: false,
    fastSlideHeld: false,
  };

  function transitionState(nextState, reason = '', durationSeconds = 0) {
    const previousState = ctx.state;
    if (previousState === nextState && reason !== 'restart') return;
    ctx.state = nextState;
    ctx.stateElapsedSeconds = 0;
    ctx.stateDurationSeconds = Math.max(0, sanitizeFinite(durationSeconds, 0));
    if (onStateChanged && previousState !== nextState) {
      onStateChanged({ previousState, nextState, reason });
    }
  }

  function isCurrentlyInvulnerable() {
    return (
      ctx.state === SOULS_CHARACTER_STATES.ROLL &&
      ctx.stateElapsedSeconds >= config.rollInvulnerabilityStartSeconds &&
      ctx.stateElapsedSeconds <= config.rollInvulnerabilityEndSeconds
    );
  }

  function startRoll(directionXZ, staminaBalance = Infinity) {
    if (ctx.rollCooldownRemaining > 0) return { started: false, staminaConsumed: 0, reason: 'cooldown' };
    if (sanitizeFinite(staminaBalance, Infinity) < config.rollStaminaCost) {
      return { started: false, staminaConsumed: 0, reason: 'insufficient_stamina' };
    }
    normalizeDirectionXZInto(directionXZ, ctx.yawRadians, ctx.rollDirectionXZ);
    ctx.yawRadians = Math.atan2(ctx.rollDirectionXZ.x, ctx.rollDirectionXZ.z);
    ctx.lastRollSpeedMultiplier = evaluateRollSpeedMultiplier(0, config.rollCurve);
    ctx.evadedAttackIdsInRoll.clear();
    ctx.bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.ROLL, 'restart', config.rollDurationSeconds);
    return { started: true, staminaConsumed: config.rollStaminaCost, reason: '' };
  }

  function startAttack(directionXZ, staminaBalance = Infinity) {
    if (sanitizeFinite(staminaBalance, Infinity) < config.attackStaminaCost) {
      return { started: false, staminaConsumed: 0, reason: 'insufficient_stamina' };
    }
    normalizeDirectionXZInto(directionXZ, ctx.yawRadians, ctx.attackDirectionXZ);
    ctx.yawRadians = Math.atan2(ctx.attackDirectionXZ.x, ctx.attackDirectionXZ.z);
    ctx.attackComboIndex = (ctx.attackComboIndex % 3) + 1;
    ctx.bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.ATTACK, 'restart', config.attackDurationSeconds);
    return { started: true, staminaConsumed: config.attackStaminaCost, reason: '' };
  }

  function tryConsumeBufferedAction(staminaBalance) {
    if (!ctx.bufferedAction) return { consumed: false, staminaConsumed: 0 };
    const candidate = ctx.bufferedAction;
    if (candidate.type === 'roll') {
      const res = startRoll(candidate.directionXZ, staminaBalance);
      if (res.started) return { consumed: true, staminaConsumed: res.staminaConsumed };
    } else if (candidate.type === 'attack') {
      const res = startAttack(candidate.directionXZ, staminaBalance);
      if (res.started) return { consumed: true, staminaConsumed: res.staminaConsumed };
    }
    return { consumed: false, staminaConsumed: 0 };
  }

  ctx.transitionState = transitionState;
  ctx.startRoll = startRoll;
  ctx.startAttack = startAttack;
  ctx.tryConsumeBufferedAction = tryConsumeBufferedAction;

  function queueInputBuffer(actionType, directionXZ) {
    if (config.inputBufferSeconds <= 0) return;
    ctx.bufferedAction = {
      type: actionType,
      directionXZ: normalizeDirectionXZInto(directionXZ, ctx.yawRadians, { x: 0, z: 1 }),
      remainingSeconds: config.inputBufferSeconds,
    };
  }

  function refreshAnimationIntent() {
    intentCtxScratch.state = ctx.state;
    intentCtxScratch.stateElapsedSeconds = ctx.stateElapsedSeconds;
    intentCtxScratch.stateDurationSeconds = ctx.stateDurationSeconds;
    intentCtxScratch.velocityX = ctx.velocity.x;
    intentCtxScratch.velocityY = ctx.velocity.y;
    intentCtxScratch.velocityZ = ctx.velocity.z;
    intentCtxScratch.isFastSlidingLadder = ctx.isFastSlidingLadder;
    intentCtxScratch.ladderAnimPhase = ctx.ladderAnimPhase;
    intentCtxScratch.lastClimbPlaybackRate = ctx.lastClimbPlaybackRate;
    intentCtxScratch.activeLandingSeverity = ctx.activeLandingSeverity;
    buildSoulsAnimationIntent(intentCtxScratch, config, lastAnimationIntent);
  }

  function update(deltaSeconds, input = {}) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 0, 0.05);
    const staminaBalance = sanitizeFinite(input.staminaBalance, Infinity);
    let staminaConsumed = 0;
    ctx.lastFallImpactEvent = null;

    if (ctx.rollCooldownRemaining > 0) ctx.rollCooldownRemaining = Math.max(0, ctx.rollCooldownRemaining - dt);
    if (ctx.bufferedAction) {
      ctx.bufferedAction.remainingSeconds -= dt;
      if (ctx.bufferedAction.remainingSeconds <= 0) ctx.bufferedAction = null;
    }

    const actionBits = sanitizeFinite(input.actionBits, 0);
    flagsScratch.rollPressed = Boolean(input.rollPressed) || hasActionBit({ actionBits }, ACTION_BITS.ROLL);
    flagsScratch.attackPressed = Boolean(input.attackPressed) || hasActionBit({ actionBits }, ACTION_BITS.FIRE_OR_ATTACK);
    flagsScratch.interactPressed = Boolean(input.interactPressed) || hasActionBit({ actionBits }, ACTION_BITS.INTERACT_CLIMB);
    flagsScratch.sprintHeld = Boolean(input.sprintHeld) || hasActionBit({ actionBits }, ACTION_BITS.SPRINT);
    flagsScratch.fastSlideHeld = Boolean(input.fastSlide) || hasActionBit({ actionBits }, ACTION_BITS.FAST_SLIDE);

    resolveWorldMoveInputInto(input, ctx.yawRadians, ctx.moveInputScratch);
    ctx.preferredDirScratch.x = ctx.moveInputScratch.magnitude > 0.08 ? ctx.moveInputScratch.directionXZ.x : Math.sin(ctx.yawRadians);
    ctx.preferredDirScratch.z = ctx.moveInputScratch.magnitude > 0.08 ? ctx.moveInputScratch.directionXZ.z : Math.cos(ctx.yawRadians);

    if (
      ctx.state === SOULS_CHARACTER_STATES.ROLL ||
      ctx.state === SOULS_CHARACTER_STATES.ATTACK ||
      ctx.state === SOULS_CHARACTER_STATES.LAND ||
      ctx.state === SOULS_CHARACTER_STATES.STAGGER
    ) {
      if (flagsScratch.rollPressed) queueInputBuffer('roll', ctx.preferredDirScratch);
      else if (flagsScratch.attackPressed) queueInputBuffer('attack', ctx.preferredDirScratch);
    }

    if (ctx.state === SOULS_CHARACTER_STATES.DEAD) {
      ctx.stateElapsedSeconds += dt;
      ctx.velocity.x = 0; ctx.velocity.y = 0; ctx.velocity.z = 0;
    } else if (ctx.state === SOULS_CHARACTER_STATES.LADDER_CLIMB) {
      stepLadderClimbState(ctx, dt, input, staminaBalance, flagsScratch.fastSlideHeld, flagsScratch.rollPressed);
    } else if (ctx.state === SOULS_CHARACTER_STATES.STAGGER) {
      ctx.stateElapsedSeconds += dt;
      applyHorizontalAndVerticalPhysics(ctx, 0, 0, dt, true);
      if (ctx.state === SOULS_CHARACTER_STATES.STAGGER && ctx.stateElapsedSeconds >= ctx.stateDurationSeconds) {
        const consumed = tryConsumeBufferedAction(staminaBalance);
        staminaConsumed += consumed.staminaConsumed;
        if (!consumed.consumed) transitionState(SOULS_CHARACTER_STATES.IDLE, 'stagger_recovered');
      }
    } else if (ctx.state === SOULS_CHARACTER_STATES.FALL) {
      ctx.stateElapsedSeconds += dt;
      const airSpeed = config.walkSpeedMetersPerSec * config.airControlFactor * ctx.moveInputScratch.magnitude;
      const vx = ctx.velocity.x * (1 - config.airControlFactor) + ctx.moveInputScratch.directionXZ.x * airSpeed;
      const vz = ctx.velocity.z * (1 - config.airControlFactor) + ctx.moveInputScratch.directionXZ.z * airSpeed;
      applyHorizontalAndVerticalPhysics(ctx, vx, vz, dt, true);
    } else if (ctx.state === SOULS_CHARACTER_STATES.LAND) {
      ctx.stateElapsedSeconds += dt;
      const normT = ctx.stateDurationSeconds > 1e-6 ? ctx.stateElapsedSeconds / ctx.stateDurationSeconds : 1;
      const cancelThreshold = ctx.activeLandingSeverity === FALL_SEVERITY_LEVELS.SOFT ? 0.35 : ctx.activeLandingSeverity === FALL_SEVERITY_LEVELS.MEDIUM ? 0.65 : 0.85;
      applyHorizontalAndVerticalPhysics(ctx, 0, 0, dt, true);
      if (ctx.state === SOULS_CHARACTER_STATES.LAND) {
        if (normT >= cancelThreshold && ctx.bufferedAction) staminaConsumed += tryConsumeBufferedAction(staminaBalance).staminaConsumed;
        else if (ctx.stateElapsedSeconds >= ctx.stateDurationSeconds) {
          ctx.activeLandingSeverity = null;
          transitionState(SOULS_CHARACTER_STATES.IDLE, 'land_complete');
        }
      }
    } else if (ctx.state === SOULS_CHARACTER_STATES.ROLL) {
      staminaConsumed += stepRollActionState(ctx, dt, staminaBalance);
    } else if (ctx.state === SOULS_CHARACTER_STATES.ATTACK) {
      staminaConsumed += stepAttackActionState(ctx, dt, staminaBalance);
    } else {
      staminaConsumed += stepGroundLocomotionState(ctx, dt, input, staminaBalance, flagsScratch);
    }

    refreshAnimationIntent();
    return getSnapshot({ staminaConsumed });
  }

  function evaluateIncomingAttack({
    attackId = '',
    damage = 0,
    breaksPoise = false,
    lethal = false,
    staggerDurationSeconds = config.staggerDurationSeconds,
  } = {}) {
    if (ctx.state === SOULS_CHARACTER_STATES.DEAD) {
      return { evaded: false, isPerfectDodge: false, damageTaken: 0, triggeredState: ctx.state };
    }
    if (isCurrentlyInvulnerable()) {
      const dedupeKey = String(attackId || `roll_${Math.round(ctx.stateElapsedSeconds * 1000)}`);
      const seen = ctx.evadedAttackIdsInRoll.has(dedupeKey);
      ctx.evadedAttackIdsInRoll.add(dedupeKey);
      const isPerfectDodge = !seen && ctx.stateElapsedSeconds <= config.rollPerfectDodgeWindowSeconds;
      if (isPerfectDodge && onPerfectDodge) {
        onPerfectDodge({ attackId: dedupeKey, rollElapsedSeconds: ctx.stateElapsedSeconds, position: { ...ctx.position } });
      }
      return { evaded: true, isPerfectDodge, damageTaken: 0, triggeredState: ctx.state };
    }
    const appliedDamage = Math.max(0, sanitizeFinite(damage, 0));
    if (lethal) transitionState(SOULS_CHARACTER_STATES.DEAD, 'lethal_hit', 0);
    else if (breaksPoise) {
      ctx.bufferedAction = null;
      transitionState(SOULS_CHARACTER_STATES.STAGGER, 'poise_broken', Math.max(0.1, sanitizeFinite(staggerDurationSeconds, config.staggerDurationSeconds)));
    }
    return { evaded: false, isPerfectDodge: false, damageTaken: appliedDamage, triggeredState: ctx.state };
  }

  function triggerStagger(durationSeconds = config.staggerDurationSeconds) {
    if (ctx.state === SOULS_CHARACTER_STATES.DEAD) return false;
    ctx.bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.STAGGER, 'manual_stagger', durationSeconds);
    return true;
  }

  function kill(reason = 'manual_kill') {
    ctx.bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.DEAD, reason, 0);
  }

  function revive(spawnPos = null) {
    if (spawnPos) {
      ctx.position.x = sanitizeFinite(spawnPos.x, ctx.position.x);
      ctx.position.y = sanitizeFinite(spawnPos.y, ctx.position.y);
      ctx.position.z = sanitizeFinite(spawnPos.z, ctx.position.z);
    }
    ctx.velocity.x = 0; ctx.velocity.y = 0; ctx.velocity.z = 0;
    ctx.isGrounded = true;
    ctx.fallPeakY = ctx.position.y;
    ctx.activeLandingSeverity = null;
    ctx.bufferedAction = null;
    transitionState(SOULS_CHARACTER_STATES.IDLE, 'revive', 0);
  }

  function setPosition(nextPos, nextYawRadians = null) {
    ctx.position.x = sanitizeFinite(nextPos?.x, ctx.position.x);
    ctx.position.y = sanitizeFinite(nextPos?.y, ctx.position.y);
    ctx.position.z = sanitizeFinite(nextPos?.z, ctx.position.z);
    if (Number.isFinite(nextYawRadians)) ctx.yawRadians = wrapRadians(nextYawRadians);
    ctx.fallPeakY = ctx.position.y;
  }

  function applyOriginShift(deltaX, deltaZ) {
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;
    ctx.position.x += dx;
    ctx.position.z += dz;
    ladderController.applyOriginShift(dx, dz);
  }

  function getSnapshot(extras = {}) {
    const horizontalSpeed = Math.hypot(ctx.velocity.x, ctx.velocity.z);
    return {
      state: ctx.state,
      stateElapsedSeconds: Number(ctx.stateElapsedSeconds.toFixed(4)),
      stateDurationSeconds: Number(ctx.stateDurationSeconds.toFixed(4)),
      stateNormalizedTime: Number(clampScalar(ctx.stateDurationSeconds > 1e-6 ? ctx.stateElapsedSeconds / ctx.stateDurationSeconds : 0, 0, 1).toFixed(4)),
      position: { ...ctx.position },
      velocity: { ...ctx.velocity },
      horizontalSpeedMetersPerSec: Number(horizontalSpeed.toFixed(4)),
      yawRadians: ctx.yawRadians,
      isGrounded: ctx.isGrounded,
      currentFloorY: Number(ctx.currentFloorY.toFixed(4)),
      surfaceType: ctx.currentSurfaceType,
      surfaceId: ctx.currentSurfaceId,
      insideZoneId: ctx.insideZoneId,
      collidedWallIds: [...ctx.collidedWallIds],
      isRolling: ctx.state === SOULS_CHARACTER_STATES.ROLL,
      isInvulnerable: isCurrentlyInvulnerable(),
      rollSpeedMultiplier: Number(ctx.lastRollSpeedMultiplier.toFixed(4)),
      rollCooldownRemaining: Number(ctx.rollCooldownRemaining.toFixed(4)),
      isClimbingLadder: ctx.state === SOULS_CHARACTER_STATES.LADDER_CLIMB,
      isFastSlidingLadder: ctx.isFastSlidingLadder,
      activeLadderId: ctx.activeLadderId,
      climbProgress: Number(ctx.climbProgress.toFixed(4)),
      isAirborne: ctx.state === SOULS_CHARACTER_STATES.FALL,
      landingSeverity: ctx.activeLandingSeverity,
      lastFallHeightMeters: ctx.lastFallHeightMeters,
      lastImpactSpeedMetersPerSec: ctx.lastImpactSpeedMetersPerSec,
      lastFallImpactEvent: ctx.lastFallImpactEvent,
      bufferedAction: ctx.bufferedAction
        ? { type: ctx.bufferedAction.type, remainingSeconds: Number(ctx.bufferedAction.remainingSeconds.toFixed(4)) }
        : null,
      staminaConsumed: extras.staminaConsumed || 0,
      animationIntent: { ...lastAnimationIntent },
    };
  }

  return {
    config,
    ladderController,
    registerLadder: (ladderSpec) => ladderController.registerLadder(ladderSpec),
    unregisterLadder: (ladderId) => ladderController.unregisterLadder(ladderId),
    setSurfaceResolver: (nextResolver) => { ctx.surfaceResolver = nextResolver || null; },
    setPosition,
    update,
    evaluateIncomingAttack,
    triggerStagger,
    kill,
    revive,
    applyOriginShift,
    getSnapshot,
  };
}

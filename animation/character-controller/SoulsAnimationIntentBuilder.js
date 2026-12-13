// SoulsAnimationIntentBuilder.js — 魂系 10 态标准化动画意图纯构建单元（SPEC-ENG-KISS-001，零 GC 写入预分配 out）。

import {
  SOULS_CHARACTER_STATES,
  clampScalar,
} from './SoulsControllerConfigAndMath.js';

/**
 * 按当前控制器状态构建标准化 animationIntent（原地覆写 out 槽位实现热路径 0 堆分配）。
 */
export function buildSoulsAnimationIntent(ctx, config, out = null) {
  const intent = out || {
    state: SOULS_CHARACTER_STATES.IDLE,
    locomotionState: 'idle',
    normalizedTime: 0,
    playbackRate: 1,
    blendSeconds: 0.2,
    loop: true,
    moveSpeed: 0,
    landingSeverity: null,
  };

  const state = ctx.state;
  const elapsed = ctx.stateElapsedSeconds;
  const duration = ctx.stateDurationSeconds;
  const horizontalSpeed = Math.hypot(ctx.velocityX, ctx.velocityZ);

  if (state === SOULS_CHARACTER_STATES.LADDER_CLIMB) {
    intent.state = ctx.isFastSlidingLadder ? 'ladder_slide' : SOULS_CHARACTER_STATES.LADDER_CLIMB;
    intent.locomotionState = 'idle';
    intent.normalizedTime = Number(ctx.ladderAnimPhase.toFixed(4));
    intent.playbackRate = Number(ctx.lastClimbPlaybackRate.toFixed(4));
    intent.blendSeconds = 0.12;
    intent.loop = true;
    intent.moveSpeed = Math.abs(ctx.velocityY);
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.ROLL) {
    const normT = clampScalar(duration > 1e-6 ? elapsed / duration : 1, 0, 1);
    intent.state = SOULS_CHARACTER_STATES.ROLL;
    intent.locomotionState = 'roll';
    intent.normalizedTime = Number(normT.toFixed(4));
    intent.playbackRate = 1.0;
    intent.blendSeconds = 0.08;
    intent.loop = false;
    intent.moveSpeed = Number(horizontalSpeed.toFixed(4));
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.ATTACK) {
    const normT = clampScalar(duration > 1e-6 ? elapsed / duration : 1, 0, 1);
    intent.state = SOULS_CHARACTER_STATES.ATTACK;
    intent.locomotionState = 'combatIdle';
    intent.normalizedTime = Number(normT.toFixed(4));
    intent.playbackRate = 1.0;
    intent.blendSeconds = 0.08;
    intent.loop = false;
    intent.moveSpeed = Number(horizontalSpeed.toFixed(4));
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.FALL) {
    intent.state = SOULS_CHARACTER_STATES.FALL;
    intent.locomotionState = 'fall';
    intent.normalizedTime = Number(((elapsed * 1.4) % 1).toFixed(4));
    intent.playbackRate = 1.0;
    intent.blendSeconds = 0.12;
    intent.loop = true;
    intent.moveSpeed = Number(Math.abs(ctx.velocityY).toFixed(4));
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.LAND) {
    const normT = clampScalar(duration > 1e-6 ? elapsed / duration : 1, 0, 1);
    intent.state = SOULS_CHARACTER_STATES.LAND;
    intent.locomotionState = 'idle';
    intent.normalizedTime = Number(normT.toFixed(4));
    intent.playbackRate = 1.0;
    intent.blendSeconds = 0.08;
    intent.loop = false;
    intent.moveSpeed = Number(horizontalSpeed.toFixed(4));
    intent.landingSeverity = ctx.activeLandingSeverity;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.STAGGER || state === SOULS_CHARACTER_STATES.DEAD) {
    const normT = duration > 1e-6 ? clampScalar(elapsed / duration, 0, 1) : 1;
    intent.state = state;
    intent.locomotionState = 'idle';
    intent.normalizedTime = Number(normT.toFixed(4));
    intent.playbackRate = 1.0;
    intent.blendSeconds = 0.08;
    intent.loop = false;
    intent.moveSpeed = 0;
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.RUN) {
    intent.state = SOULS_CHARACTER_STATES.RUN;
    intent.locomotionState = 'run';
    intent.normalizedTime = Number(((elapsed * 1.6) % 1).toFixed(4));
    intent.playbackRate = Number(clampScalar(horizontalSpeed / config.runSpeedMetersPerSec, 0.75, 1.5).toFixed(4));
    intent.blendSeconds = 0.18;
    intent.loop = true;
    intent.moveSpeed = Number(horizontalSpeed.toFixed(4));
    intent.landingSeverity = null;
    return intent;
  }

  if (state === SOULS_CHARACTER_STATES.WALK) {
    intent.state = SOULS_CHARACTER_STATES.WALK;
    intent.locomotionState = 'walk';
    intent.normalizedTime = Number(((elapsed * 1.1) % 1).toFixed(4));
    intent.playbackRate = Number(clampScalar(horizontalSpeed / config.walkSpeedMetersPerSec, 0.6, 1.45).toFixed(4));
    intent.blendSeconds = 0.18;
    intent.loop = true;
    intent.moveSpeed = Number(horizontalSpeed.toFixed(4));
    intent.landingSeverity = null;
    return intent;
  }

  intent.state = SOULS_CHARACTER_STATES.IDLE;
  intent.locomotionState = 'idle';
  intent.normalizedTime = Number(((elapsed * 0.5) % 1).toFixed(4));
  intent.playbackRate = 1.0;
  intent.blendSeconds = 0.2;
  intent.loop = true;
  intent.moveSpeed = 0;
  intent.landingSeverity = null;
  return intent;
}

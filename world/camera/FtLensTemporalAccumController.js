// FtLensTemporalAccumController.js — Stochastic Thin-Lens 光圈抖动时间累积控制器（<=205L，零 DOM/Three/空 catch）。
// 运动时自动复位退回实时单帧后效（保 60FPS 零鬼影）；静止/过场/拍照/慢动作自动推进 4~16 帧 Halton 光圈圆盘抖动累积。

import { sanitizeFinite, clampScalar, clamp01 } from '../../core/NumericGuards.js';

export const FT_LENS_ACCUM_MODES = Object.freeze({
  REALTIME_SINGLE: 'realtime_single',
  TEMPORAL_STOCHASTIC: 'temporal_stochastic',
});

export const FT_LENS_ACCUM_TRIGGERS = Object.freeze({
  AUTO: 'auto',
  CUTSCENE_SEQUENCER: 'cutscene_sequencer',
  PHOTO_MODE: 'photo_mode',
  SLOW_MOTION: 'slow_motion',
  STILL_CLOSEUP: 'still_closeup',
  FORCED_REALTIME: 'forced_realtime',
});

function haltonRadicalInverse(index, base) {
  let result = 0, f = 1 / base, i = Math.max(1, Math.trunc(index));
  while (i > 0) { result += f * (i % base); i = Math.floor(i / base); f /= base; }
  return result;
}

/** Shirley-Chiu 同心圆盘映射：将 [0,1)^2 低差异点无畸变映射至单位光圈圆盘 (x^2 + y^2 <= 1)。 */
export function mapUnitSquareToConcentricDisk(u1, u2) {
  const a = 2 * clamp01(u1) - 1, b = 2 * clamp01(u2) - 1;
  if (Math.abs(a) < 1e-9 && Math.abs(b) < 1e-9) return [0, 0];
  const r = a * a > b * b ? a : b;
  const phi = a * a > b * b ? (Math.PI / 4) * (b / a) : (Math.PI / 2) - (Math.PI / 4) * (a / b);
  return [r * Math.cos(phi), r * Math.sin(phi)];
}

/** 采样第 sampleIndex 帧的 Halton (2, 3) 单位光圈圆盘抖动偏移（用于 4~16 帧薄透镜时间累积）。 */
export function sampleHaltonApertureDisk(sampleIndex) {
  const idx = Math.max(1, Math.trunc(sanitizeFinite(sampleIndex, 1)));
  return mapUnitSquareToConcentricDisk(haltonRadicalInverse(idx, 2), haltonRadicalInverse(idx, 3));
}

function readVec3(input, out) {
  if (Array.isArray(input) && input.length >= 3) {
    out[0] = sanitizeFinite(input[0], out[0]); out[1] = sanitizeFinite(input[1], out[1]); out[2] = sanitizeFinite(input[2], out[2]);
    return true;
  }
  if (input && typeof input === 'object') {
    out[0] = sanitizeFinite(input.x, out[0]); out[1] = sanitizeFinite(input.y, out[1]); out[2] = sanitizeFinite(input.z, out[2]);
    return true;
  }
  return false;
}

/** 创建光圈抖动时间累积控制器（运动零鬼影退回实时单帧 / 静止与过场 4~16 帧累积收敛）。 */
export function createFtLensTemporalAccumController({
  minAccumFrames = 4,
  maxAccumFrames = 16,
  targetAccumFrames = 12,
  linearSpeedResetThresholdMps = 0.35,
  angularSpeedResetThresholdRadPerSec = 0.28,
  stillDelaySeconds = 0.1,
  triggerMode = FT_LENS_ACCUM_TRIGGERS.AUTO,
} = {}) {
  const minFrames = Math.max(4, Math.min(16, Math.trunc(sanitizeFinite(minAccumFrames, 4))));
  const maxFrames = Math.max(minFrames, Math.min(16, Math.trunc(sanitizeFinite(maxAccumFrames, 16))));
  let targetFrames = clampScalar(Math.trunc(sanitizeFinite(targetAccumFrames, 12)), minFrames, maxFrames);
  const linThresh = Math.max(0.01, sanitizeFinite(linearSpeedResetThresholdMps, 0.35));
  const angThresh = Math.max(0.01, sanitizeFinite(angularSpeedResetThresholdRadPerSec, 0.28));
  const settleDelay = Math.max(0, sanitizeFinite(stillDelaySeconds, 0.1));

  let activeTriggerMode = Object.values(FT_LENS_ACCUM_TRIGGERS).includes(triggerMode) ? triggerMode : FT_LENS_ACCUM_TRIGGERS.AUTO;
  let mode = FT_LENS_ACCUM_MODES.REALTIME_SINGLE;
  let accumCount = 1, sampleSequence = 0, stillElapsedSeconds = 0;
  let lastLinearSpeedMps = 0, lastAngularSpeedRadPerSec = 0, resetCount = 0;
  let lastResetReason = 'init', hasPrevPose = false, disposed = false;

  const prevPos = new Float64Array(3), curPos = new Float64Array(3);
  const prevFwd = new Float64Array([0, 0, -1]), curFwd = new Float64Array([0, 0, -1]);
  const jitterDisk = [0, 0];

  function reset(reason = 'manual') {
    mode = FT_LENS_ACCUM_MODES.REALTIME_SINGLE;
    accumCount = 1; sampleSequence = 0; stillElapsedSeconds = 0;
    jitterDisk[0] = 0; jitterDisk[1] = 0;
    resetCount += 1; lastResetReason = String(reason || 'manual');
  }

  function step({
    deltaSeconds = 1 / 60, cameraPosition = null, cameraForward = null,
    linearSpeedMps = null, angularSpeedRadPerSec = null, sceneDynamicMotion = false,
    inCutscene = false, photoMode = false, slowMotion = false,
    cameraType = 'physical_lens', overrideTargetFrames = null,
  } = {}) {
    if (disposed) return getState();
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 1 / 60), 1 / 240, 0.25);
    if (overrideTargetFrames !== null && overrideTargetFrames !== undefined) {
      targetFrames = clampScalar(Math.trunc(sanitizeFinite(overrideTargetFrames, targetFrames)), minFrames, maxFrames);
    }

    const gotPos = cameraPosition ? readVec3(cameraPosition, curPos) : false;
    const gotFwd = cameraForward ? readVec3(cameraForward, curFwd) : false;
    let linSpeed = linearSpeedMps !== null && linearSpeedMps !== undefined ? Math.max(0, sanitizeFinite(linearSpeedMps, 0)) : 0;
    let angSpeed = angularSpeedRadPerSec !== null && angularSpeedRadPerSec !== undefined ? Math.max(0, sanitizeFinite(angularSpeedRadPerSec, 0)) : 0;

    if (hasPrevPose) {
      if (linearSpeedMps === null && gotPos) linSpeed = Math.hypot(curPos[0] - prevPos[0], curPos[1] - prevPos[1], curPos[2] - prevPos[2]) / dt;
      if (angularSpeedRadPerSec === null && gotFwd) {
        const l0 = Math.hypot(prevFwd[0], prevFwd[1], prevFwd[2]) || 1, l1 = Math.hypot(curFwd[0], curFwd[1], curFwd[2]) || 1;
        angSpeed = Math.acos(clampScalar((prevFwd[0] * curFwd[0] + prevFwd[1] * curFwd[1] + prevFwd[2] * curFwd[2]) / (l0 * l1), -1, 1)) / dt;
      }
    }
    if (gotPos) { prevPos[0] = curPos[0]; prevPos[1] = curPos[1]; prevPos[2] = curPos[2]; }
    if (gotFwd) { prevFwd[0] = curFwd[0]; prevFwd[1] = curFwd[1]; prevFwd[2] = curFwd[2]; }
    if (gotPos || gotFwd) hasPrevPose = true;
    lastLinearSpeedMps = linSpeed; lastAngularSpeedRadPerSec = angSpeed;

    const cinematicHint = Boolean(
      inCutscene || photoMode || slowMotion ||
      activeTriggerMode === FT_LENS_ACCUM_TRIGGERS.CUTSCENE_SEQUENCER ||
      activeTriggerMode === FT_LENS_ACCUM_TRIGGERS.PHOTO_MODE ||
      activeTriggerMode === FT_LENS_ACCUM_TRIGGERS.SLOW_MOTION ||
      activeTriggerMode === FT_LENS_ACCUM_TRIGGERS.STILL_CLOSEUP
    );

    if (cameraType === 'pinhole') { if (mode !== FT_LENS_ACCUM_MODES.REALTIME_SINGLE || accumCount > 1) reset('pinhole_mode'); return getState(); }
    if (activeTriggerMode === FT_LENS_ACCUM_TRIGGERS.FORCED_REALTIME) { if (mode !== FT_LENS_ACCUM_MODES.REALTIME_SINGLE || accumCount > 1) reset('forced_realtime'); return getState(); }
    if (sceneDynamicMotion) { reset('scene_dynamic_motion'); return getState(); }
    if (linSpeed > linThresh || angSpeed > angThresh) { reset(linSpeed > linThresh ? 'camera_linear_motion' : 'camera_angular_motion'); return getState(); }

    stillElapsedSeconds += dt;
    if (!cinematicHint && stillElapsedSeconds < settleDelay) {
      mode = FT_LENS_ACCUM_MODES.REALTIME_SINGLE; accumCount = 1; jitterDisk[0] = 0; jitterDisk[1] = 0;
      return getState();
    }

    if (mode !== FT_LENS_ACCUM_MODES.TEMPORAL_STOCHASTIC) {
      mode = FT_LENS_ACCUM_MODES.TEMPORAL_STOCHASTIC; accumCount = 1; sampleSequence = 1;
    } else {
      accumCount = Math.min(targetFrames, accumCount + 1);
      sampleSequence = (sampleSequence % targetFrames) + 1;
    }
    const disk = sampleHaltonApertureDisk(sampleSequence);
    jitterDisk[0] = disk[0]; jitterDisk[1] = disk[1];
    return getState();
  }

  function getState() {
    const isStochastic = mode === FT_LENS_ACCUM_MODES.TEMPORAL_STOCHASTIC;
    return Object.freeze({
      mode, triggerMode: activeTriggerMode, accumCount, targetFrames,
      blendWeight: isStochastic ? 1 / Math.max(1, accumCount) : 1.0,
      convergence01: isStochastic ? clamp01((accumCount - 1) / Math.max(1, targetFrames - 1)) : 0,
      converged: isStochastic && accumCount >= targetFrames,
      jitterDisk: [jitterDisk[0], jitterDisk[1]],
      linearSpeedMps: lastLinearSpeedMps, angularSpeedRadPerSec: lastAngularSpeedRadPerSec,
      stillElapsedSeconds, resetCount, lastResetReason, disposed,
    });
  }

  return {
    step, reset,
    setTargetFrames: (frames) => { targetFrames = clampScalar(Math.trunc(sanitizeFinite(frames, targetFrames)), minFrames, maxFrames); return targetFrames; },
    setTriggerMode: (nextMode) => { if (Object.values(FT_LENS_ACCUM_TRIGGERS).includes(nextMode)) activeTriggerMode = nextMode; return activeTriggerMode; },
    applyOriginShift: (dx = 0, dy = 0, dz = 0) => { if (hasPrevPose) { prevPos[0] += sanitizeFinite(dx, 0); prevPos[1] += sanitizeFinite(dy, 0); prevPos[2] += sanitizeFinite(dz, 0); } },
    getState,
    dispose: () => { reset('disposed'); hasPrevPose = false; disposed = true; },
  };
}

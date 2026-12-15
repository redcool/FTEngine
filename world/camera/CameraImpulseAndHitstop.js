// CameraImpulseAndHitstop.js — L3 通用屏震与顿帧控制器（FTEngine v0.3.0.0 · 决策 #63 Phase L3A）。
// 核心能力：
//   1. HitstopController：毫秒级确定性顿帧时间缩放（轻击 32ms / 重击 52ms / 破部位 65ms / Boss 90ms + ZERO_DAMAGE_DEFLECT = 0ms 硬红线 + 优先级覆盖 + prefersReducedMotion 限幅）；
//   2. CameraImpulseRig：二阶阻尼弹簧 6-DOF 屏震（距离衰减 + 多震源叠加 + prefersReducedMotion 振幅严格 <= 30% + ±100m 原点漂移不变 + 1,000 帧零 GC）；
//   3. 严格位于 L3 world/camera/（仅依赖 L1 core/ 与同域纯子单元 ImpulseDecayMath.js，L0→L4 DAG 0 违规）。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  createReducedMotionPolicy,
  detectRuntimeDeviceProfile,
} from '../../core/DeviceDispatchTools.js';
import {
  HITSTOP_PRESETS_MS,
  REDUCED_MOTION_HITSTOP_MAX_MS,
  REDUCED_MOTION_HITSTOP_SCALE,
  REDUCED_MOTION_IMPULSE_SCALE,
  addSpringImpulse,
  applyCameraImpulseToPoseInto,
  computeImpulseDistanceAttenuation,
  createCameraImpulseOutSlot,
  createSecondOrderSpringState,
  resetSecondOrderSpringState,
  stepSecondOrderSpringInto,
} from './ImpulseDecayMath.js';

function resolvePresetMs(presetOrMs) {
  if (typeof presetOrMs === 'string') {
    const key = presetOrMs.trim().toUpperCase();
    if (key in HITSTOP_PRESETS_MS) return HITSTOP_PRESETS_MS[key];
    return 0;
  }
  return Math.max(0, sanitizeFinite(presetOrMs, 0));
}

function readVec3Components(vec, fallbackX = 0, fallbackY = 0, fallbackZ = 0) {
  if (!vec) return [fallbackX, fallbackY, fallbackZ];
  if (Array.isArray(vec)) {
    return [
      sanitizeFinite(vec[0], fallbackX),
      sanitizeFinite(vec[1], fallbackY),
      sanitizeFinite(vec[2], fallbackZ),
    ];
  }
  return [
    sanitizeFinite(vec.x ?? vec.pitch, fallbackX),
    sanitizeFinite(vec.y ?? vec.yaw, fallbackY),
    sanitizeFinite(vec.z ?? vec.roll, fallbackZ),
  ];
}

/**
 * 创建毫秒级确定性顿帧时间缩放控制器（严守 ZERO_DAMAGE_DEFLECT = 0ms 零顿帧红线与稳态零 GC）。
 * @param {object} [options]
 */
export function createHitstopController(options = {}) {
  const deviceProfile = options.deviceProfile || detectRuntimeDeviceProfile();
  const ownsReducedMotion = !options.reducedMotionPolicy;
  const reducedMotionPolicy =
    options.reducedMotionPolicy || createReducedMotionPolicy(deviceProfile, options.eventBus || null);
  const frozenTimeScale = clampScalar(sanitizeFinite(options.frozenTimeScale, 0.0), 0, 0.25);

  let remainingMs = 0;
  let activePriority = -1;
  let activeTag = '';
  let triggerCount = 0;
  let deflectBlockedCount = 0;
  let overrideCount = 0;
  let blurResetCount = 0;
  let disposed = false;

  const eventBus = options.eventBus || null;
  const unsubEvents = [];
  if (eventBus && typeof eventBus.on === 'function' && options.resetOnBlur !== false) {
    for (const evName of ['input:focus_lost', 'window:blur', 'graphics:context_lost']) {
      const unsub = eventBus.on(evName, () => {
        if (remainingMs > 0) blurResetCount += 1;
        reset();
      });
      if (typeof unsub === 'function') unsubEvents.push(unsub);
    }
  }

  // 预分配输出槽位，确保 step() 每帧严格 0 堆对象分配
  const outSlot = {
    timeScale: 1.0,
    scaledDt: 0,
    rawDt: 0,
    isFrozen: false,
    remainingMs: 0,
    activeTag: '',
    priority: -1,
  };

  /**
   * 触发一次顿帧（ZERO_DAMAGE_DEFLECT 或 isZeroDamageDeflect=true 严格返回 0ms 不冻结）。
   */
  function trigger(presetOrMs, triggerOptions = {}) {
    if (disposed) {
      return { triggered: false, appliedMs: 0, reason: 'disposed' };
    }

    const isZeroDeflectPreset =
      typeof presetOrMs === 'string' &&
      presetOrMs.trim().toUpperCase() === 'ZERO_DAMAGE_DEFLECT';
    if (isZeroDeflectPreset || triggerOptions.isZeroDamageDeflect === true) {
      deflectBlockedCount += 1;
      return { triggered: false, appliedMs: 0, reason: 'zero_damage_deflect_redline' };
    }

    const rawMs = resolvePresetMs(presetOrMs);
    if (rawMs <= 0) {
      return { triggered: false, appliedMs: 0, reason: 'zero_duration' };
    }

    const rmEnabled = Boolean(reducedMotionPolicy.getState().enabled);
    const effectiveMs = rmEnabled
      ? Math.min(rawMs * REDUCED_MOTION_HITSTOP_SCALE, REDUCED_MOTION_HITSTOP_MAX_MS)
      : rawMs;

    const priority = Math.trunc(sanitizeFinite(triggerOptions.priority, 1));
    const tag = String(
      triggerOptions.tag || (typeof presetOrMs === 'string' ? presetOrMs : 'custom_hitstop')
    );

    if (remainingMs > 0) {
      if (priority < activePriority) {
        return { triggered: false, appliedMs: 0, reason: 'lower_priority_ignored' };
      }
      if (priority === activePriority && effectiveMs <= remainingMs) {
        return { triggered: false, appliedMs: 0, reason: 'shorter_equal_priority_ignored' };
      }
      overrideCount += 1;
    }

    remainingMs = effectiveMs;
    activePriority = priority;
    activeTag = tag;
    triggerCount += 1;
    return { triggered: true, appliedMs: effectiveMs, priority, tag, reducedMotionApplied: rmEnabled };
  }

  /**
   * 推进顿帧计时并原地写入预分配 out 槽位（稳态 1,000 帧严格 0 堆对象分配）。
   */
  function step(rawDtSeconds, out = outSlot) {
    const dt = Math.max(0, sanitizeFinite(rawDtSeconds, 0));
    out.rawDt = dt;

    if (disposed || remainingMs <= 0) {
      remainingMs = 0;
      activePriority = -1;
      activeTag = '';
      out.timeScale = 1.0;
      out.scaledDt = dt;
      out.isFrozen = false;
      out.remainingMs = 0;
      out.activeTag = '';
      out.priority = -1;
      return out;
    }

    const dtMs = dt * 1000;
    if (dtMs < remainingMs) {
      remainingMs -= dtMs;
      out.timeScale = frozenTimeScale;
      out.scaledDt = dt * frozenTimeScale;
      out.isFrozen = true;
      out.remainingMs = remainingMs;
      out.activeTag = activeTag;
      out.priority = activePriority;
      return out;
    }

    // 本帧内顿帧正好结束：按比例返还剩余正常时间，保持确定性手感
    const frozenRatio = dtMs > 0 ? clampScalar(remainingMs / dtMs, 0, 1) : 1;
    const normalRatio = 1 - frozenRatio;
    remainingMs = 0;
    activePriority = -1;
    activeTag = '';
    out.timeScale = frozenRatio * frozenTimeScale + normalRatio;
    out.scaledDt = dt * out.timeScale;
    out.isFrozen = false;
    out.remainingMs = 0;
    out.activeTag = '';
    out.priority = -1;
    return out;
  }

  function reset() {
    remainingMs = 0;
    activePriority = -1;
    activeTag = '';
  }

  function getDiagnostics() {
    return {
      isFrozen: remainingMs > 0,
      remainingMs,
      activeTag,
      activePriority,
      triggerCount,
      deflectBlockedCount,
      overrideCount,
      blurResetCount,
      reducedMotionEnabled: Boolean(reducedMotionPolicy.getState().enabled),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    reset();
    for (let i = 0; i < unsubEvents.length; i += 1) {
      try { unsubEvents[i](); } catch (unsubErr) { console.warn('[CameraImpulseAndHitstop] unsub listener error:', unsubErr?.message || unsubErr); }
    }
    unsubEvents.length = 0;
    if (ownsReducedMotion && typeof reducedMotionPolicy.dispose === 'function') {
      reducedMotionPolicy.dispose();
    }
    disposed = true;
  }

  return {
    trigger,
    step,
    cancel: reset,
    reset,
    isFrozen: () => remainingMs > 0,
    getRemainingMs: () => remainingMs,
    getDiagnostics,
    dispose,
  };
}

/**
 * 创建二阶阻尼弹簧 6-DOF 屏震器（距离衰减 + 多震源叠加 + prefersReducedMotion <= 30% + 1,000 帧零 GC）。
 * @param {object} [options]
 */
export function createCameraImpulseRig(options = {}) {
  const deviceProfile = options.deviceProfile || detectRuntimeDeviceProfile();
  const ownsReducedMotion = !options.reducedMotionPolicy;
  const reducedMotionPolicy =
    options.reducedMotionPolicy || createReducedMotionPolicy(deviceProfile, options.eventBus || null);

  const springConfig = {
    stiffness: clampScalar(sanitizeFinite(options.stiffness, 260), 10, 2000),
    damping: clampScalar(sanitizeFinite(options.damping, 22), 1, 200),
    maxPosOffset: Math.max(0.01, sanitizeFinite(options.maxPosOffset, 0.35)),
    maxRotOffset: Math.max(0.005, sanitizeFinite(options.maxRotOffset, 0.085)),
    amplitudeScale: 1.0,
    settleEpsilon: Math.max(1e-6, sanitizeFinite(options.settleEpsilon, 1e-4)),
  };
  const defaultInnerRadius = Math.max(0, sanitizeFinite(options.innerRadius, 2.0));
  const defaultMaxRadius = Math.max(defaultInnerRadius + 0.1, sanitizeFinite(options.maxRadius, 24.0));

  const springState = createSecondOrderSpringState();
  const outSlot = createCameraImpulseOutSlot();

  let impulseCount = 0;
  let originShiftCount = 0;
  let peakMagnitude = 0;
  let disposed = false;

  /**
   * 注入一次相机冲击（支持位置/旋转三轴、震源距离衰减、多震源叠加与减动效 <= 30% 限幅）。
   */
  function addImpulse(spec = {}) {
    if (disposed || !spec) return 0;
    const rawIntensity = Math.max(0, sanitizeFinite(spec.intensity, 1.0));
    if (rawIntensity <= 0) return 0;

    const attenuation =
      spec.sourcePosition && spec.listenerPosition
        ? computeImpulseDistanceAttenuation(
            spec.sourcePosition,
            spec.listenerPosition,
            spec.innerRadius ?? defaultInnerRadius,
            spec.maxRadius ?? defaultMaxRadius
          )
        : 1.0;
    if (attenuation <= 0) return 0;

    const rmEnabled = Boolean(reducedMotionPolicy.getState().enabled);
    const motionScale = rmEnabled ? REDUCED_MOTION_IMPULSE_SCALE : 1.0;
    const effectiveScale = rawIntensity * attenuation * motionScale;

    const [px, py, pz] = readVec3Components(spec.pos ?? spec.position, 0, -1.6, 0.45);
    const [rp, ry, rr] = readVec3Components(spec.rot ?? spec.rotation, -0.35, 0.12, 0.18);

    addSpringImpulse(springState, px, py, pz, rp, ry, rr, effectiveScale);
    impulseCount += 1;
    return effectiveScale;
  }

  /**
   * 推进二阶阻尼弹簧并原地写入预分配 out 槽位（稳态 1,000 帧严格 0 堆对象分配）。
   */
  function update(dtSeconds, out = outSlot) {
    if (disposed) {
      out.offsetX = 0;
      out.offsetY = 0;
      out.offsetZ = 0;
      out.pitchRad = 0;
      out.yawRad = 0;
      out.rollRad = 0;
      out.magnitude = 0;
      out.isSettled = true;
      out.reducedMotionApplied = false;
      return out;
    }

    const rmEnabled = Boolean(reducedMotionPolicy.getState().enabled);
    springConfig.amplitudeScale = rmEnabled ? REDUCED_MOTION_IMPULSE_SCALE : 1.0;
    stepSecondOrderSpringInto(springState, dtSeconds, springConfig, out);
    if (out.magnitude > peakMagnitude) {
      peakMagnitude = out.magnitude;
    }
    return out;
  }

  /**
   * 原点漂移回调：屏震为纯相对增量，天然对 ±100m 漂移完全不变。
   */
  function applyOriginShift(_dx, _dy, _dz) {
    originShiftCount += 1;
    return outSlot;
  }

  /**
   * 将最新屏震偏移原地应用到基准位姿（直供 SoulsCameraRig / ThirdPersonFollowCamera）。
   */
  function applyToPose(basePos, baseTarget, outPos, outTarget = null) {
    return applyCameraImpulseToPoseInto(basePos, baseTarget, outSlot, outPos, outTarget);
  }

  function reset() {
    resetSecondOrderSpringState(springState);
    outSlot.offsetX = 0;
    outSlot.offsetY = 0;
    outSlot.offsetZ = 0;
    outSlot.pitchRad = 0;
    outSlot.yawRad = 0;
    outSlot.rollRad = 0;
    outSlot.magnitude = 0;
    outSlot.isSettled = true;
  }

  function getDiagnostics() {
    return {
      impulseCount,
      originShiftCount,
      peakMagnitude: Number(peakMagnitude.toFixed(5)),
      isSettled: outSlot.isSettled,
      reducedMotionEnabled: Boolean(reducedMotionPolicy.getState().enabled),
      maxPosOffset: springConfig.maxPosOffset,
      maxRotOffset: springConfig.maxRotOffset,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    reset();
    if (ownsReducedMotion && typeof reducedMotionPolicy.dispose === 'function') {
      reducedMotionPolicy.dispose();
    }
    disposed = true;
  }

  return {
    addImpulse,
    update,
    applyOriginShift,
    applyToPose,
    getLastOffset: () => outSlot,
    reset,
    getDiagnostics,
    dispose,
  };
}

export {
  HITSTOP_PRESETS_MS,
  REDUCED_MOTION_IMPULSE_SCALE,
  REDUCED_MOTION_HITSTOP_SCALE,
  applyCameraImpulseToPoseInto,
};

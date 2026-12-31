// FtMobileThermalResolutionScaler.js — L1 移动端中低端 60Hz 热控动态分辨率调度器（零 DOM/零 Three · <=280L）。
// 落实 NEXT_PLANS.md §5：基于滑窗帧耗（16.67ms）、GPU 估算负载与热档位（nominal/fair/serious/critical），
// 以非对称滞回窗防震荡阶梯调节 renderScale（1.0→0.85→0.75→0.67）、中低端自动关闭 SkyLUT 细节并降档半分辨后效与阴影图集。

import { QUALITY_TIERS } from './QualityContracts.js';

export const FT_THERMAL_SCALER_SCHEMA = 'ft.quality.thermal-scaler/v1';

export const FT_THERMAL_STATES = Object.freeze({
  NOMINAL: 'nominal',
  FAIR: 'fair',
  SERIOUS: 'serious',
  CRITICAL: 'critical',
});

export const FT_THERMAL_SCALE_LADDER = Object.freeze([1.0, 0.85, 0.75, 0.67]);

const THERMAL_MIN_STEP_INDEX = Object.freeze({
  [FT_THERMAL_STATES.NOMINAL]: 0,
  [FT_THERMAL_STATES.FAIR]: 1,
  [FT_THERMAL_STATES.SERIOUS]: 2,
  [FT_THERMAL_STATES.CRITICAL]: 3,
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

function normalizeThermalState(raw) {
  const key = String(raw || FT_THERMAL_STATES.NOMINAL).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(THERMAL_MIN_STEP_INDEX, key) ? key : FT_THERMAL_STATES.NOMINAL;
}

function isMidOrLowDeviceTier(tier) {
  const t = String(tier || '').trim().toLowerCase();
  return t === QUALITY_TIERS.LOW || t === QUALITY_TIERS.MEDIUM
    || t === 'mobile_low' || t === 'mobile_mid' || t === 'mobile';
}

function isLowDeviceTier(tier) {
  const t = String(tier || '').trim().toLowerCase();
  return t === QUALITY_TIERS.LOW || t === 'mobile_low';
}

/** 根据当前热档位、设备分级与分辨率阶梯索引计算统一推荐渲染策略（中低端默认关闭 SkyLUT 细节）。 */
export function resolveThermalRenderPolicy({
  deviceTier = 'mobile_mid',
  thermalState = FT_THERMAL_STATES.NOMINAL,
  scaleLadder = FT_THERMAL_SCALE_LADDER,
  scaleStepIndex = 0,
  targetFps = 60,
} = {}) {
  const normThermal = normalizeThermalState(thermalState);
  const maxIdx = Math.max(0, scaleLadder.length - 1);
  const thermalMinIdx = Math.min(maxIdx, THERMAL_MIN_STEP_INDEX[normThermal] ?? 0);
  const effIdx = clamp(Math.max(Math.trunc(safeNum(scaleStepIndex, 0)), thermalMinIdx), 0, maxIdx);
  const midOrLow = isMidOrLowDeviceTier(deviceTier);
  const lowOnly = isLowDeviceTier(deviceTier);

  // 中低端及任意非 nominal 热档位一律自动关闭 SkyLUT 细节叠加，保 60Hz 机身功耗基线
  const enableSkyLutDetail = !midOrLow && normThermal === FT_THERMAL_STATES.NOMINAL && effIdx === 0;
  const halfResPostProcess = lowOnly || effIdx >= 2 || normThermal === FT_THERMAL_STATES.SERIOUS || normThermal === FT_THERMAL_STATES.CRITICAL;
  const shadowAtlasResolution = (midOrLow || normThermal !== FT_THERMAL_STATES.NOMINAL || effIdx >= 1) ? 2048 : 4096;
  const csmCascadeCount = (normThermal === FT_THERMAL_STATES.CRITICAL || (lowOnly && effIdx >= 2)) ? 1 : 3;

  return {
    renderScale: Number(scaleLadder[effIdx]),
    scaleStepIndex: effIdx,
    enableSkyLutDetail,
    halfResPostProcess,
    shadowAtlasResolution,
    csmCascadeCount,
    targetFps,
  };
}

/** 创建移动端 60Hz 热控动态分辨率调度器（预分配环形滑窗零 GC、非对称滞回防震荡、可选联动 DynamicResolutionScaler）。 */
export function createFtMobileThermalResolutionScaler(options = {}) {
  const targetFps = clamp(Math.trunc(safeNum(options.targetFps, 60)), 30, 120);
  const targetFrameMs = Number((1000 / targetFps).toFixed(2));
  const rawLadder = Array.isArray(options.scaleLadder) && options.scaleLadder.length >= 2
    ? options.scaleLadder.map((s) => Number(clamp(safeNum(s, 1.0), 0.5, 1.0).toFixed(3))).sort((a, b) => b - a)
    : [...FT_THERMAL_SCALE_LADDER];
  const scaleLadder = Object.freeze(rawLadder);
  const maxStepIdx = scaleLadder.length - 1;

  const windowSize = clamp(Math.trunc(safeNum(options.windowSize, 12)), 4, 60);
  const scaleDownThresholdMs = safeNum(options.scaleDownThresholdMs, targetFrameMs + 1.2);
  const scaleUpThresholdMs = safeNum(options.scaleUpThresholdMs, Math.max(4.0, targetFrameMs - 2.8));
  const gpuLoadDownThreshold = clamp(safeNum(options.gpuLoadDownThreshold, 0.88), 0.5, 1.0);
  const gpuLoadUpThreshold = clamp(safeNum(options.gpuLoadUpThreshold, 0.68), 0.2, gpuLoadDownThreshold - 0.05);
  const downshiftHoldFrames = clamp(Math.trunc(safeNum(options.downshiftHoldFrames, 8)), 2, 60);
  const upshiftHoldFrames = clamp(Math.trunc(safeNum(options.upshiftHoldFrames, 20)), downshiftHoldFrames, 120);
  const cooldownFramesAfterChange = clamp(Math.trunc(safeNum(options.cooldownFramesAfterChange, 10)), 0, 120);
  const drsBridge = options.dynamicResolutionScaler || null;
  const onPolicyChange = typeof options.onPolicyChange === 'function' ? options.onPolicyChange : null;

  let deviceTier = String(options.deviceTier || 'mobile_mid').trim().toLowerCase();
  let thermalState = normalizeThermalState(options.initialThermalState);
  let stepIndex = clamp(Math.max(Math.trunc(safeNum(options.initialStepIndex, 0)), THERMAL_MIN_STEP_INDEX[thermalState] ?? 0), 0, maxStepIdx);

  // 预分配滑窗缓冲（热路径严格 0 GC）
  let frameWindow = new Float32Array(windowSize);
  let gpuLoadWindow = new Float32Array(windowSize);
  let writeCursor = 0;
  let sampleCount = 0;
  let frameSum = 0;
  let gpuLoadSum = 0;
  let highLoadStreak = 0;
  let lowLoadStreak = 0;
  let cooldownRemaining = 0;

  let totalFrames = 0;
  let downshiftCount = 0;
  let upshiftCount = 0;
  let thermalClampCount = 0;
  let oscillationBlockedCount = 0;
  let disposed = false;

  let activePolicy = resolveThermalRenderPolicy({ deviceTier, thermalState, scaleLadder, scaleStepIndex: stepIndex, targetFps });
  drsBridge?.setTargetScale?.(activePolicy.renderScale, { reason: 'thermal_scaler_init' });

  function commitPolicy(reason) {
    const nextPolicy = resolveThermalRenderPolicy({ deviceTier, thermalState, scaleLadder, scaleStepIndex: stepIndex, targetFps });
    const changed = nextPolicy.renderScale !== activePolicy.renderScale
      || nextPolicy.enableSkyLutDetail !== activePolicy.enableSkyLutDetail
      || nextPolicy.halfResPostProcess !== activePolicy.halfResPostProcess
      || nextPolicy.shadowAtlasResolution !== activePolicy.shadowAtlasResolution
      || nextPolicy.csmCascadeCount !== activePolicy.csmCascadeCount;
    activePolicy = nextPolicy;
    if (changed) {
      drsBridge?.setTargetScale?.(activePolicy.renderScale, { reason });
      onPolicyChange?.({ reason, thermalState, deviceTier, policy: { ...activePolicy } });
    }
    return changed;
  }

  function applyThermalFloor(reason = 'thermal_clamp') {
    const minIdx = Math.min(maxStepIdx, THERMAL_MIN_STEP_INDEX[thermalState] ?? 0);
    if (stepIndex < minIdx) {
      stepIndex = minIdx;
      thermalClampCount += 1;
      highLoadStreak = 0;
      lowLoadStreak = 0;
      cooldownRemaining = cooldownFramesAfterChange;
      commitPolicy(reason);
      return true;
    }
    commitPolicy(reason);
    return false;
  }

  /** 每帧输入帧耗时与可选 GPU 负载/热档位，执行非对称滞回防震荡阶梯调度。 */
  function recordFrame({ frameMs, gpuMs = null, estimatedGpuLoad = null, thermalState: nextThermal = null } = {}) {
    if (disposed) return getTelemetrySnapshot();
    if (nextThermal !== null && nextThermal !== undefined) {
      const norm = normalizeThermalState(nextThermal);
      if (norm !== thermalState) {
        thermalState = norm;
        applyThermalFloor('thermal_state_changed');
      }
    }
    const safeFrameMs = clamp(safeNum(frameMs, targetFrameMs), 0.5, 250);
    const derivedGpuLoad = estimatedGpuLoad !== null && estimatedGpuLoad !== undefined
      ? clamp(safeNum(estimatedGpuLoad, 0), 0, 1.5)
      : (gpuMs !== null && gpuMs !== undefined
        ? clamp(safeNum(gpuMs, 0) / targetFrameMs, 0, 1.5)
        : clamp(safeFrameMs / targetFrameMs, 0, 1.5));

    if (sampleCount === windowSize) {
      frameSum -= frameWindow[writeCursor];
      gpuLoadSum -= gpuLoadWindow[writeCursor];
    } else {
      sampleCount += 1;
    }
    frameWindow[writeCursor] = safeFrameMs;
    gpuLoadWindow[writeCursor] = derivedGpuLoad;
    frameSum += safeFrameMs;
    gpuLoadSum += derivedGpuLoad;
    writeCursor = (writeCursor + 1) % windowSize;
    totalFrames += 1;

    const avgFrameMs = frameSum / sampleCount;
    const avgGpuLoad = gpuLoadSum / sampleCount;
    const minThermalIdx = Math.min(maxStepIdx, THERMAL_MIN_STEP_INDEX[thermalState] ?? 0);

    if (cooldownRemaining > 0) {
      cooldownRemaining -= 1;
      if (avgFrameMs > scaleDownThresholdMs || avgFrameMs < scaleUpThresholdMs) oscillationBlockedCount += 1;
      return getTelemetrySnapshot();
    }

    const needDown = avgFrameMs > scaleDownThresholdMs || avgGpuLoad > gpuLoadDownThreshold;
    const canUp = avgFrameMs < scaleUpThresholdMs && avgGpuLoad < gpuLoadUpThreshold;

    if (needDown) {
      highLoadStreak += 1;
      if (lowLoadStreak > 0) { oscillationBlockedCount += 1; lowLoadStreak = 0; }
      if (highLoadStreak >= downshiftHoldFrames && stepIndex < maxStepIdx) {
        stepIndex += 1;
        downshiftCount += 1;
        highLoadStreak = 0;
        cooldownRemaining = cooldownFramesAfterChange;
        commitPolicy('thermal_frame_budget_downshift');
      }
    } else if (canUp) {
      lowLoadStreak += 1;
      if (highLoadStreak > 0) { oscillationBlockedCount += 1; highLoadStreak = 0; }
      if (lowLoadStreak >= upshiftHoldFrames && stepIndex > minThermalIdx) {
        stepIndex -= 1;
        upshiftCount += 1;
        lowLoadStreak = 0;
        cooldownRemaining = cooldownFramesAfterChange;
        commitPolicy('thermal_frame_budget_upshift');
      }
    } else {
      if (highLoadStreak > 0 || lowLoadStreak > 0) oscillationBlockedCount += 1;
      highLoadStreak = 0;
      lowLoadStreak = 0;
    }

    return getTelemetrySnapshot();
  }

  function setThermalState(nextThermal) {
    if (disposed) return thermalState;
    thermalState = normalizeThermalState(nextThermal);
    applyThermalFloor('manual_thermal_state');
    return thermalState;
  }

  function setDeviceTier(nextTier) {
    if (disposed) return deviceTier;
    deviceTier = String(nextTier || 'mobile_mid').trim().toLowerCase();
    commitPolicy('device_tier_changed');
    return deviceTier;
  }

  function reset() {
    if (disposed) return;
    frameWindow.fill(0);
    gpuLoadWindow.fill(0);
    writeCursor = 0; sampleCount = 0; frameSum = 0; gpuLoadSum = 0;
    highLoadStreak = 0; lowLoadStreak = 0; cooldownRemaining = 0;
    stepIndex = Math.min(maxStepIdx, THERMAL_MIN_STEP_INDEX[thermalState] ?? 0);
    commitPolicy('thermal_scaler_reset');
  }

  function getTelemetrySnapshot() {
    const avgFrameMs = sampleCount > 0 ? Number((frameSum / sampleCount).toFixed(3)) : 0;
    const avgGpuLoad = sampleCount > 0 ? Number((gpuLoadSum / sampleCount).toFixed(3)) : 0;
    return {
      schema: FT_THERMAL_SCALER_SCHEMA,
      targetFps, targetFrameMs, deviceTier, thermalState,
      renderScale: activePolicy.renderScale,
      scaleStepIndex: activePolicy.scaleStepIndex,
      scaleLadder: [...scaleLadder],
      rollingAvgFrameMs: avgFrameMs,
      rollingGpuLoad: avgGpuLoad,
      policy: { ...activePolicy },
      stats: { totalFrames, downshiftCount, upshiftCount, thermalClampCount, oscillationBlockedCount },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    frameWindow = null;
    gpuLoadWindow = null;
  }

  return {
    recordFrame, setThermalState, setDeviceTier, reset,
    getRecommendedRenderPolicy: () => ({ ...activePolicy }),
    getTelemetrySnapshot, dispose,
  };
}

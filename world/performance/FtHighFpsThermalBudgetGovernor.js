// FtHighFpsThermalBudgetGovernor.js — 120/240Hz 高帧低热帧预算与热余量闭环治理器（<=240L，0-GC 热路径，零 DOM/Three/空 catch）。
// 对标高帧频（120Hz 8.33ms / 240Hz 4.16ms）+ 25%~35% GPU 功耗热余量宪法：维护 60 帧环形滑窗、P95 帧时与无抖动 7 级迟滞降载阶梯（Tier 0~3）。

import { sanitizeFinite, clampScalar, clamp01 } from '../../core/NumericGuards.js';

export const FT_HIGH_FPS_THERMAL_BUDGET_SCHEMA = 'ft.perf.high-fps-thermal-budget/v1';

export const FT_THERMAL_STATES = Object.freeze({ COOL: 'COOL', WARM: 'WARM', HOT_THROTTLE: 'HOT_THROTTLE' });
export const FT_THERMAL_BANDS = Object.freeze({ LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH' });
export const FT_BUDGET_STATUS = Object.freeze({
  GREEN_240: 'GREEN_240', GREEN_120: 'GREEN_120', AMBER_60: 'AMBER_60', RED_OVER_BUDGET: 'RED_OVER_BUDGET',
});

/** 7 级无抖动降载阶梯映射至 Tier 0~3（绝不销毁重建 RT，仅调整视口缩放与重效开关）。 */
export const FT_THERMAL_LADDER_SPECS = Object.freeze([
  Object.freeze({ step: 0, tier: 0, renderScale: 1.0, secondaryPostScale: 1.0, shadowAtlasSize: 4096, csmStrictSkip: false, disableHeavyFx: false }),
  Object.freeze({ step: 1, tier: 1, renderScale: 1.0, secondaryPostScale: 1.0, shadowAtlasSize: 4096, csmStrictSkip: false, disableHeavyFx: true }),
  Object.freeze({ step: 2, tier: 2, renderScale: 1.0, secondaryPostScale: 0.5, shadowAtlasSize: 4096, csmStrictSkip: false, disableHeavyFx: true }),
  Object.freeze({ step: 3, tier: 2, renderScale: 1.0, secondaryPostScale: 0.5, shadowAtlasSize: 2048, csmStrictSkip: true, disableHeavyFx: true }),
  Object.freeze({ step: 4, tier: 3, renderScale: 0.9, secondaryPostScale: 0.5, shadowAtlasSize: 2048, csmStrictSkip: true, disableHeavyFx: true }),
  Object.freeze({ step: 5, tier: 3, renderScale: 0.85, secondaryPostScale: 0.5, shadowAtlasSize: 2048, csmStrictSkip: true, disableHeavyFx: true }),
  Object.freeze({ step: 6, tier: 3, renderScale: 0.75, secondaryPostScale: 0.5, shadowAtlasSize: 2048, csmStrictSkip: true, disableHeavyFx: true }),
]);

const RING_CAPACITY = 60;
const BUDGET_240_MS = 1000 / 240;
const BUDGET_120_MS = 1000 / 120;
const BUDGET_60_MS = 1000 / 60;

function normalizeTargetHz(hz) {
  const value = sanitizeFinite(hz, 120);
  return value >= 200 ? 240 : (value >= 90 ? 120 : 60);
}

function resolveBudgetStatus(evalFrameMs) {
  if (evalFrameMs <= BUDGET_240_MS + 0.02) return FT_BUDGET_STATUS.GREEN_240;
  if (evalFrameMs <= BUDGET_120_MS + 0.03) return FT_BUDGET_STATUS.GREEN_120;
  if (evalFrameMs <= BUDGET_60_MS + 0.05) return FT_BUDGET_STATUS.AMBER_60;
  return FT_BUDGET_STATUS.RED_OVER_BUDGET;
}

function computeP95ZeroGc(ring, count, scratch) {
  if (count <= 0) return 0;
  for (let i = 0; i < count; i += 1) {
    const val = ring[i];
    let j = i - 1;
    while (j >= 0 && scratch[j] > val) { scratch[j + 1] = scratch[j]; j -= 1; }
    scratch[j + 1] = val;
  }
  return scratch[Math.min(count - 1, Math.max(0, Math.ceil(count * 0.95) - 1))];
}

/** 创建 120/240Hz 高帧低热闭环治理器（60 帧环形缓冲、P95、GPU 热余量与 7 级迟滞降载阶梯）。 */
export function createFtHighFpsThermalBudgetGovernor({
  targetHz = 120, downshiftHoldFrames = 6, upshiftHoldFrames = 24, cooldownFrames = 8,
  downshiftBudgetRatio = 0.9, upshiftBudgetRatio = 0.68,
  minThermalHeadroomPct = 18, recoverThermalHeadroomPct = 30, initialLadderStep = 0,
} = {}) {
  let currentTargetHz = normalizeTargetHz(targetHz);
  const downHold = clampScalar(Math.trunc(sanitizeFinite(downshiftHoldFrames, 6)), 1, 60);
  const upHold = clampScalar(Math.trunc(sanitizeFinite(upshiftHoldFrames, 24)), downHold, 240);
  const cooldownCfg = clampScalar(Math.trunc(sanitizeFinite(cooldownFrames, 8)), 0, 120);
  const downRatio = clampScalar(sanitizeFinite(downshiftBudgetRatio, 0.9), 0.65, 1.05);
  const upRatio = clampScalar(sanitizeFinite(upshiftBudgetRatio, 0.68), 0.3, downRatio - 0.08);
  const minHeadroom = clampScalar(sanitizeFinite(minThermalHeadroomPct, 18), 5, 45);
  const recHeadroom = clampScalar(sanitizeFinite(recoverThermalHeadroomPct, 30), minHeadroom + 5, 70);

  const frameRing = new Float32Array(RING_CAPACITY), gpuRing = new Float32Array(RING_CAPACITY);
  const cpuRing = new Float32Array(RING_CAPACITY), sortScratch = new Float32Array(RING_CAPACITY);

  let ringCursor = 0, sampleCount = 0, totalFrames = 0, frameSum = 0, gpuSum = 0, cpuSum = 0;
  let ladderStep = clampScalar(Math.trunc(sanitizeFinite(initialLadderStep, 0)), 0, FT_THERMAL_LADDER_SPECS.length - 1);
  let overStreak = 0, coolStreak = 0, cooldownRemaining = 0, downshiftCount = 0, upshiftCount = 0, disposed = false;

  const heavyOffState = { skyLut: false, froxel3d: false, ssr: false, heavyBokeh: false, apertureAccum: false };
  const readonlyHeavyOff = Object.freeze({
    get skyLut() { return heavyOffState.skyLut; },
    get froxel3d() { return heavyOffState.froxel3d; },
    get ssr() { return heavyOffState.ssr; },
    get heavyBokeh() { return heavyOffState.heavyBokeh; },
    get apertureAccum() { return heavyOffState.apertureAccum; },
  });

  const state = {
    targetHz: currentTargetHz, targetFrameMs: 1000 / currentTargetHz,
    frameMs: 0, avgFrameMs: 0, p95FrameMs: 0, gpuMs: 0, avgGpuMs: 0, cpuMs: 0, avgCpuMs: 0,
    estimatedFps: currentTargetHz, activeViewports: 1, savedCsmPasses: 0,
    budgetStatus: currentTargetHz >= 240 ? FT_BUDGET_STATUS.GREEN_240 : FT_BUDGET_STATUS.GREEN_120,
    thermalState: FT_THERMAL_STATES.COOL, thermalBand: FT_THERMAL_BANDS.LOW, headroomPct: 100,
    tier: 0, ladderStep, renderScale: 1.0, secondaryPostScale: 1.0, shadowAtlasSize: 4096,
    csmStrictStaticDynamicSkip: false, allowHeavyEffects: true,
  };

  function syncTierFields() {
    const spec = FT_THERMAL_LADDER_SPECS[ladderStep];
    state.tier = spec.tier; state.ladderStep = spec.step;
    state.renderScale = spec.renderScale; state.secondaryPostScale = spec.secondaryPostScale;
    state.shadowAtlasSize = spec.shadowAtlasSize; state.csmStrictStaticDynamicSkip = spec.csmStrictSkip;
    const forceOff = spec.disableHeavyFx || state.activeViewports > 1;
    state.allowHeavyEffects = !forceOff;
    heavyOffState.skyLut = forceOff; heavyOffState.froxel3d = forceOff;
    heavyOffState.ssr = forceOff; heavyOffState.heavyBokeh = forceOff; heavyOffState.apertureAccum = forceOff;
  }
  syncTierFields();

  // 一次性预分配冻结只读快照代理，确保热路径 step() 严格 0-GC
  const readonlySnapshot = { schema: FT_HIGH_FPS_THERMAL_BUDGET_SCHEMA, requiresRtRebuild: false, disabledHeavyEffects: readonlyHeavyOff };
  for (const key of Object.keys(state)) {
    Object.defineProperty(readonlySnapshot, key, { enumerable: true, get: () => state[key] });
  }
  Object.defineProperties(readonlySnapshot, {
    sampleCount: { enumerable: true, get: () => sampleCount },
    totalFrames: { enumerable: true, get: () => totalFrames },
    downshiftCount: { enumerable: true, get: () => downshiftCount },
    upshiftCount: { enumerable: true, get: () => upshiftCount },
    disposed: { enumerable: true, get: () => disposed },
  });
  Object.freeze(readonlySnapshot);

  function step({ frameMs = 4.0, gpuMs = null, cpuMs = null, activeViewports = 1, targetHz: frameTargetHz = null } = {}) {
    if (disposed) return readonlySnapshot;
    if (frameTargetHz !== null && frameTargetHz !== undefined) currentTargetHz = normalizeTargetHz(frameTargetHz);
    const targetMs = 1000 / currentTargetHz;
    const fMs = clampScalar(sanitizeFinite(frameMs, targetMs), 0.1, 250);
    const gMs = gpuMs !== null && gpuMs !== undefined ? clampScalar(sanitizeFinite(gpuMs, fMs * 0.85), 0, 250) : fMs * 0.85;
    const cMs = cpuMs !== null && cpuMs !== undefined ? clampScalar(sanitizeFinite(cpuMs, fMs * 0.55), 0, 250) : fMs * 0.55;
    const viewports = clampScalar(Math.trunc(sanitizeFinite(activeViewports, 1)), 1, 4);

    if (sampleCount === RING_CAPACITY) {
      frameSum -= frameRing[ringCursor]; gpuSum -= gpuRing[ringCursor]; cpuSum -= cpuRing[ringCursor];
    } else {
      sampleCount += 1;
    }
    frameRing[ringCursor] = fMs; gpuRing[ringCursor] = gMs; cpuRing[ringCursor] = cMs;
    frameSum += fMs; gpuSum += gMs; cpuSum += cMs;
    ringCursor = (ringCursor + 1) % RING_CAPACITY;
    totalFrames += 1;

    const avgFrame = frameSum / sampleCount, avgGpu = gpuSum / sampleCount, avgCpu = cpuSum / sampleCount;
    const p95 = computeP95ZeroGc(frameRing, sampleCount, sortScratch);
    const headroomPct = Number((clamp01(1 - Math.max(avgGpu, avgFrame * 0.85) / targetMs) * 100).toFixed(1));
    const minFloorStep = viewports >= 2 ? 2 : 0;
    if (ladderStep < minFloorStep) ladderStep = minFloorStep;
    if (cooldownRemaining > 0) cooldownRemaining -= 1;

    const overloaded = p95 > targetMs * downRatio || fMs > targetMs || headroomPct < minHeadroom;
    const veryCool = p95 <= targetMs * upRatio && fMs <= targetMs * upRatio && headroomPct >= recHeadroom;
    if (overloaded) {
      overStreak += 1; coolStreak = 0;
      if (overStreak >= downHold && cooldownRemaining === 0 && ladderStep < FT_THERMAL_LADDER_SPECS.length - 1) {
        ladderStep += 1; downshiftCount += 1; overStreak = 0; cooldownRemaining = cooldownCfg;
      }
    } else if (veryCool) {
      coolStreak += 1; overStreak = 0;
      if (coolStreak >= upHold && cooldownRemaining === 0 && ladderStep > minFloorStep) {
        ladderStep -= 1; upshiftCount += 1; coolStreak = 0; cooldownRemaining = cooldownCfg;
      }
    } else {
      overStreak = 0; coolStreak = 0;
    }

    state.targetHz = currentTargetHz; state.targetFrameMs = targetMs;
    state.frameMs = fMs; state.avgFrameMs = avgFrame; state.p95FrameMs = p95;
    state.gpuMs = gMs; state.avgGpuMs = avgGpu; state.cpuMs = cMs; state.avgCpuMs = avgCpu;
    state.estimatedFps = 1000 / Math.max(0.1, avgFrame);
    state.activeViewports = viewports; state.savedCsmPasses = Math.max(0, viewports - 1);
    state.budgetStatus = resolveBudgetStatus(Math.max(avgFrame, p95));
    state.headroomPct = headroomPct;
    if (headroomPct < 10 || p95 > targetMs * 1.15 || ladderStep >= 4) {
      state.thermalState = FT_THERMAL_STATES.HOT_THROTTLE; state.thermalBand = FT_THERMAL_BANDS.HIGH;
    } else if (headroomPct < 25 || ladderStep >= 1) {
      state.thermalState = FT_THERMAL_STATES.WARM; state.thermalBand = FT_THERMAL_BANDS.MEDIUM;
    } else {
      state.thermalState = FT_THERMAL_STATES.COOL; state.thermalBand = FT_THERMAL_BANDS.LOW;
    }
    syncTierFields();
    return readonlySnapshot;
  }

  function reset() {
    frameRing.fill(0); gpuRing.fill(0); cpuRing.fill(0); sortScratch.fill(0);
    ringCursor = 0; sampleCount = 0; frameSum = 0; gpuSum = 0; cpuSum = 0;
    overStreak = 0; coolStreak = 0; cooldownRemaining = 0; ladderStep = 0;
    state.activeViewports = 1; state.savedCsmPasses = 0; state.headroomPct = 100;
    state.thermalState = FT_THERMAL_STATES.COOL; state.thermalBand = FT_THERMAL_BANDS.LOW;
    syncTierFields();
  }

  return {
    step,
    setTargetHz: (nextHz) => { currentTargetHz = normalizeTargetHz(nextHz); state.targetHz = currentTargetHz; state.targetFrameMs = 1000 / currentTargetHz; return currentTargetHz; },
    reset,
    getSnapshot: () => readonlySnapshot,
    dispose: () => { reset(); disposed = true; },
  };
}

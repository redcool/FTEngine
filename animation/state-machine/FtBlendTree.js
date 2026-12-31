// FtBlendTree.js — 商业级 1D / 2D 动画混合树（SyncGroup 相位防滑步 + 极坐标 FreeformDirectional / 反距离平方 FreeformCartesian · 零 DOM/Three · 0 GC · <=260L · 决策 #172）。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';

const TWO_PI = Math.PI * 2;
const DIRECTIONAL_ANGLE_SCALE = 2.0;

export const FT_BLEND_TREE_2D_MODES = Object.freeze({
  FREEFORM_DIRECTIONAL: 'freeform_directional',
  FREEFORM_CARTESIAN: 'freeform_cartesian',
});

function wrapAngleRad(angleRad) {
  let wrapped = (angleRad + Math.PI) % TWO_PI;
  if (wrapped <= 0) wrapped += TWO_PI;
  return wrapped - Math.PI;
}

function wrapUnitPhase(phaseValue) {
  const wrapped = phaseValue % 1;
  return wrapped < 0 ? wrapped + 1 : wrapped;
}

/** 创建预分配混合树评估输出槽（稳态零 GC 复用，weights 总和严格归一化为 1.0）。 */
export function createFtBlendTreeOutSlot(capacity = 8) {
  const safeCapacity = Math.max(1, Math.trunc(Number(capacity) || 8));
  return {
    sampleCount: 0,
    clips: new Array(safeCapacity).fill(''),
    weights: new Float32Array(safeCapacity),
    durations: new Float32Array(safeCapacity),
    syncPhase: 0,
    effectiveDuration: 1,
    totalWeight: 0,
    dominantIndex: 0,
    dominantClip: '',
  };
}

function finalizeNormalizedWeights(samples, rawWeights, sampleCount, dt, syncGroupEnabled, currentPhase, outSlot) {
  let weightSum = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const cleanWeight = Number.isFinite(rawWeights[index]) && rawWeights[index] > 0 ? rawWeights[index] : 0;
    rawWeights[index] = cleanWeight;
    weightSum += cleanWeight;
  }
  if (weightSum <= 1e-9) {
    rawWeights.fill(0);
    rawWeights[0] = 1;
    weightSum = 1;
  }
  const invSum = 1 / weightSum;
  let effectiveDuration = 0;
  let dominantIndex = 0;
  let dominantWeight = -1;
  for (let index = 0; index < sampleCount; index += 1) {
    const normalizedWeight = rawWeights[index] * invSum;
    outSlot.weights[index] = normalizedWeight;
    outSlot.clips[index] = samples[index].clip;
    outSlot.durations[index] = samples[index].duration;
    effectiveDuration += normalizedWeight * (samples[index].duration / samples[index].speed);
    if (normalizedWeight > dominantWeight) {
      dominantWeight = normalizedWeight;
      dominantIndex = index;
    }
  }
  const safeDuration = Math.max(0.016, effectiveDuration);
  const safeDt = Math.max(0, sanitizeFinite(dt, 0));
  const nextPhase = syncGroupEnabled && safeDt > 0
    ? wrapUnitPhase(currentPhase + safeDt / safeDuration)
    : currentPhase;

  outSlot.sampleCount = sampleCount; outSlot.syncPhase = nextPhase; outSlot.effectiveDuration = safeDuration;
  outSlot.totalWeight = 1; outSlot.dominantIndex = dominantIndex; outSlot.dominantClip = samples[dominantIndex].clip;
  return nextPhase;
}

/**
 * 创建 1D 标量动画混合树（如移动速率 0→1.5→4.5→7.5 m/s 在 Idle/Walk/Run/Sprint 间插值与 SyncGroup 相位对齐）。
 */
export function createFtBlendTree1D({
  samples = [],
  syncGroup = true,
  parameterName = 'speed',
} = {}) {
  const normalizedSamples = (Array.isArray(samples) ? samples : [])
    .filter((entry) => entry && entry.clip)
    .map((entry) => ({
      clip: String(entry.clip),
      threshold: sanitizeFinite(entry.threshold, 0),
      duration: Math.max(0.016, sanitizeFinite(entry.duration, 1.0)),
      speed: Math.max(0.05, sanitizeFinite(entry.speed, 1.0)),
    }))
    .sort((left, right) => left.threshold - right.threshold);

  if (normalizedSamples.length === 0) {
    normalizedSamples.push({ clip: 'idle', threshold: 0, duration: 1.0, speed: 1.0 });
  }
  const sampleCount = normalizedSamples.length;
  const scratchWeights = new Float32Array(sampleCount);
  const defaultOutSlot = createFtBlendTreeOutSlot(sampleCount);
  let syncPhase = 0;

  function evaluate(parameterValue = 0, dt = 0, outSlot = defaultOutSlot) {
    const safeParam = sanitizeFinite(parameterValue, 0);
    scratchWeights.fill(0);
    if (sampleCount === 1 || safeParam <= normalizedSamples[0].threshold) {
      scratchWeights[0] = 1;
    } else if (safeParam >= normalizedSamples[sampleCount - 1].threshold) {
      scratchWeights[sampleCount - 1] = 1;
    } else {
      for (let index = 0; index < sampleCount - 1; index += 1) {
        const lower = normalizedSamples[index];
        const upper = normalizedSamples[index + 1];
        if (safeParam >= lower.threshold && safeParam <= upper.threshold) {
          const span = upper.threshold - lower.threshold;
          const alpha = span > 1e-6 ? clampScalar((safeParam - lower.threshold) / span, 0, 1) : 1;
          scratchWeights[index] = 1 - alpha;
          scratchWeights[index + 1] = alpha;
          break;
        }
      }
    }
    syncPhase = finalizeNormalizedWeights(normalizedSamples, scratchWeights, sampleCount, dt, Boolean(syncGroup), syncPhase, outSlot);
    return outSlot;
  }

  return {
    type: 'blend_tree_1d', parameterName: String(parameterName || 'speed'), sampleCount, evaluate,
    resetPhase(phaseValue = 0) { syncPhase = wrapUnitPhase(sanitizeFinite(phaseValue, 0)); },
    getSyncPhase: () => syncPhase, getSamples: () => normalizedSamples.map((entry) => ({ ...entry })),
  };
}

/**
 * 创建 2D 混合空间（FreeformDirectional 极坐标梯度带适配八向横移 + FreeformCartesian 反距离平方渐变，零分配零 NaN）。
 */
export function createFtBlendTree2D({
  samples = [],
  mode = FT_BLEND_TREE_2D_MODES.FREEFORM_DIRECTIONAL,
  syncGroup = true,
  parameterXName = 'strafe',
  parameterYName = 'forward',
} = {}) {
  const activeMode = mode === FT_BLEND_TREE_2D_MODES.FREEFORM_CARTESIAN
    ? FT_BLEND_TREE_2D_MODES.FREEFORM_CARTESIAN
    : FT_BLEND_TREE_2D_MODES.FREEFORM_DIRECTIONAL;

  const normalizedSamples = (Array.isArray(samples) ? samples : [])
    .filter((entry) => entry && entry.clip)
    .map((entry) => {
      const posX = sanitizeFinite(entry.x, 0);
      const posY = sanitizeFinite(entry.y, 0);
      const radius = Math.hypot(posX, posY);
      return {
        clip: String(entry.clip),
        x: posX,
        y: posY,
        radius,
        angleRad: radius > 1e-6 ? Math.atan2(posY, posX) : 0,
        duration: Math.max(0.016, sanitizeFinite(entry.duration, 1.0)),
        speed: Math.max(0.05, sanitizeFinite(entry.speed, 1.0)),
      };
    });

  if (normalizedSamples.length === 0) {
    normalizedSamples.push({ clip: 'idle', x: 0, y: 0, radius: 0, angleRad: 0, duration: 1.0, speed: 1.0 });
  }
  const sampleCount = normalizedSamples.length;
  const scratchWeights = new Float32Array(sampleCount);
  const defaultOutSlot = createFtBlendTreeOutSlot(sampleCount);
  let syncPhase = 0;

  function computeDirectionalWeights(targetX, targetY) {
    const targetRadius = Math.hypot(targetX, targetY);
    const targetAngle = targetRadius > 1e-6 ? Math.atan2(targetY, targetX) : 0;
    for (let index = 0; index < sampleCount; index += 1) {
      const sampleI = normalizedSamples[index];
      if (Math.hypot(targetX - sampleI.x, targetY - sampleI.y) <= 1e-5) {
        scratchWeights.fill(0);
        scratchWeights[index] = 1;
        return;
      }
      // 极坐标梯度带（Johansen FreeformDirectional）：在径向与有向角空间构造无奇点权重
      let minInfluence = 1.0;
      for (let otherIndex = 0; otherIndex < sampleCount; otherIndex += 1) {
        if (otherIndex === index) continue;
        const sampleJ = normalizedSamples[otherIndex];
        const avgRadius = (sampleI.radius + sampleJ.radius) * 0.5;
        if (avgRadius <= 1e-6) continue;
        const deltaRadiusIJ = (sampleJ.radius - sampleI.radius) / avgRadius;
        const deltaRadiusIP = (targetRadius - sampleI.radius) / avgRadius;
        const deltaAngleIJ = (sampleI.radius > 1e-6 && sampleJ.radius > 1e-6)
          ? wrapAngleRad(sampleJ.angleRad - sampleI.angleRad) * DIRECTIONAL_ANGLE_SCALE
          : 0;
        const deltaAngleIP = (sampleI.radius > 1e-6 && targetRadius > 1e-6)
          ? wrapAngleRad(targetAngle - sampleI.angleRad) * DIRECTIONAL_ANGLE_SCALE
          : 0;
        const denom = deltaRadiusIJ * deltaRadiusIJ + deltaAngleIJ * deltaAngleIJ;
        if (denom <= 1e-9) continue;
        const bandWeight = 1.0 - (deltaRadiusIP * deltaRadiusIJ + deltaAngleIP * deltaAngleIJ) / denom;
        if (bandWeight < minInfluence) minInfluence = bandWeight;
      }
      scratchWeights[index] = minInfluence > 0 ? minInfluence : 0;
    }
  }

  function computeCartesianWeights(targetX, targetY) {
    for (let index = 0; index < sampleCount; index += 1) {
      const dx = targetX - normalizedSamples[index].x;
      const dy = targetY - normalizedSamples[index].y;
      const distSq = dx * dx + dy * dy;
      if (distSq <= 1e-8) {
        scratchWeights.fill(0);
        scratchWeights[index] = 1;
        return;
      }
      scratchWeights[index] = 1 / distSq;
    }
  }

  function evaluate(paramX = 0, paramY = 0, dt = 0, outSlot = defaultOutSlot) {
    const safeX = sanitizeFinite(paramX, 0);
    const safeY = sanitizeFinite(paramY, 0);
    scratchWeights.fill(0);
    if (sampleCount === 1) {
      scratchWeights[0] = 1;
    } else if (activeMode === FT_BLEND_TREE_2D_MODES.FREEFORM_CARTESIAN) {
      computeCartesianWeights(safeX, safeY);
    } else {
      computeDirectionalWeights(safeX, safeY);
    }
    syncPhase = finalizeNormalizedWeights(normalizedSamples, scratchWeights, sampleCount, dt, Boolean(syncGroup), syncPhase, outSlot);
    return outSlot;
  }

  return {
    type: 'blend_tree_2d', mode: activeMode, parameterXName: String(parameterXName || 'strafe'),
    parameterYName: String(parameterYName || 'forward'), sampleCount, evaluate,
    resetPhase(phaseValue = 0) { syncPhase = wrapUnitPhase(sanitizeFinite(phaseValue, 0)); },
    getSyncPhase: () => syncPhase, getSamples: () => normalizedSamples.map((entry) => ({ ...entry })),
  };
}

export const FtBlendTree1D = createFtBlendTree1D;
export const FtBlendTree2D = createFtBlendTree2D;

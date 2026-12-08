// RollVelocityCurve.js — 魂系翻滚分段速度衰减曲线（零依赖纯函数，彻底根治翻滚起身滑步）。
// 职责：
//   1. 将翻滚归一化进度 t ∈ [0, 1] 映射为分段速度倍率 C(t) ∈ [0, 1]：
//      - 启动段 [0, rampUpEnd)：快速爬升至峰值，起步有爆发力；
//      - 滚动爆发段 [rampUpEnd, burstEnd]：满速突进，精确覆盖核心无敌帧窗（i-frames）；
//      - 起身收势段 (burstEnd, stopAt)：按高次幂平滑缓出迅速减速，t >= 0.75 时降至峰值 < 15%；
//      - 站稳收脚段 [stopAt, 1]：速度完全归 0，与起身站立动画帧严格对齐，零滑步！
//   2. 内置 light / medium / heavy 三档魂系负重预设与确定性位移积分函数。

export const DEFAULT_ROLL_VELOCITY_CURVE = Object.freeze({
  startRatio: 0.65,
  rampUpEnd: 0.08,
  burstEnd: 0.52,
  stopAt: 0.86,
  decayExponent: 2.6,
});

export const ROLL_WEIGHT_PRESETS = Object.freeze({
  light: Object.freeze({
    weightClass: 'light',
    durationSeconds: 0.54,
    peakSpeedMetersPerSec: 9.2,
    staminaCost: 18,
    cooldownSeconds: 0.14,
    invulnerabilityStartSeconds: 0.03,
    invulnerabilityEndSeconds: 0.36,
    perfectDodgeWindowSeconds: 0.24,
    cancelWindowNormalizedTime: 0.82,
    curve: Object.freeze({
      startRatio: 0.72,
      rampUpEnd: 0.06,
      burstEnd: 0.54,
      stopAt: 0.86,
      decayExponent: 2.6,
    }),
  }),
  medium: Object.freeze({
    weightClass: 'medium',
    durationSeconds: 0.6,
    peakSpeedMetersPerSec: 8.2,
    staminaCost: 22,
    cooldownSeconds: 0.18,
    invulnerabilityStartSeconds: 0.04,
    invulnerabilityEndSeconds: 0.34,
    perfectDodgeWindowSeconds: 0.22,
    cancelWindowNormalizedTime: 0.85,
    curve: DEFAULT_ROLL_VELOCITY_CURVE,
  }),
  heavy: Object.freeze({
    weightClass: 'heavy',
    durationSeconds: 0.74,
    peakSpeedMetersPerSec: 6.4,
    staminaCost: 28,
    cooldownSeconds: 0.26,
    invulnerabilityStartSeconds: 0.06,
    invulnerabilityEndSeconds: 0.28,
    perfectDodgeWindowSeconds: 0.16,
    cancelWindowNormalizedTime: 0.9,
    curve: Object.freeze({
      startRatio: 0.55,
      rampUpEnd: 0.1,
      burstEnd: 0.46,
      stopAt: 0.78,
      decayExponent: 2.8,
    }),
  }),
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function smoothstep(edge0, edge1, x) {
  const span = Math.max(1e-6, edge1 - edge0);
  const t = clampScalar((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 构建并校验翻滚速度曲线配置，保证各分段断点单调递增且参数安全。
 * @param {object} [options] - 自定义分段曲线参数。
 * @returns {object} 冻结的速度曲线配置对象。
 */
export function createRollVelocityCurve(options = {}) {
  const startRatio = clampScalar(
    sanitizeFinite(options.startRatio, DEFAULT_ROLL_VELOCITY_CURVE.startRatio),
    0,
    1
  );
  const rampUpEnd = clampScalar(
    sanitizeFinite(options.rampUpEnd, DEFAULT_ROLL_VELOCITY_CURVE.rampUpEnd),
    0,
    0.35
  );
  const burstEnd = clampScalar(
    sanitizeFinite(options.burstEnd, DEFAULT_ROLL_VELOCITY_CURVE.burstEnd),
    Math.max(rampUpEnd + 0.05, 0.2),
    0.72
  );
  const stopAt = clampScalar(
    sanitizeFinite(options.stopAt, DEFAULT_ROLL_VELOCITY_CURVE.stopAt),
    Math.max(burstEnd + 0.08, 0.65),
    1.0
  );
  const decayExponent = clampScalar(
    sanitizeFinite(options.decayExponent, DEFAULT_ROLL_VELOCITY_CURVE.decayExponent),
    1.0,
    6.0
  );

  return Object.freeze({
    startRatio,
    rampUpEnd,
    burstEnd,
    stopAt,
    decayExponent,
  });
}

/**
 * 评估翻滚进度 t ∈ [0, 1] 对应的归一化速度倍率 C(t) ∈ [0, 1]。
 * @param {number} normalizedTime - 翻滚归一化进度 [0, 1]。
 * @param {object} [curveConfig] - 曲线参数（默认 DEFAULT_ROLL_VELOCITY_CURVE）。
 * @returns {number} 速度倍率 [0, 1]。
 */
export function evaluateRollSpeedMultiplier(
  normalizedTime,
  curveConfig = DEFAULT_ROLL_VELOCITY_CURVE
) {
  const curve = curveConfig || DEFAULT_ROLL_VELOCITY_CURVE;
  const t = clampScalar(sanitizeFinite(normalizedTime, 0), 0, 1);

  if (t < curve.rampUpEnd && curve.rampUpEnd > 1e-6) {
    const blend = smoothstep(0, curve.rampUpEnd, t);
    return curve.startRatio + (1 - curve.startRatio) * blend;
  }

  if (t <= curve.burstEnd) {
    return 1.0;
  }

  if (t >= curve.stopAt) {
    return 0.0;
  }

  const decaySpan = Math.max(1e-6, curve.stopAt - curve.burstEnd);
  const decayProgress = clampScalar((t - curve.burstEnd) / decaySpan, 0, 1);
  // 高次幂平滑缓出：快速刹停并与动画落脚起身帧精准对齐
  return Math.pow(1 - decayProgress, curve.decayExponent);
}

/**
 * 计算翻滚在指定归一化进度下的瞬时水平速度（m/s）。
 * @param {number} normalizedTime - 翻滚归一化进度 [0, 1]。
 * @param {number} peakSpeedMetersPerSec - 翻滚峰值速度（m/s）。
 * @param {object} [curveConfig] - 速度曲线配置。
 * @returns {number} 瞬时水平速度（m/s）。
 */
export function evaluateRollVelocityMetersPerSec(
  normalizedTime,
  peakSpeedMetersPerSec,
  curveConfig = DEFAULT_ROLL_VELOCITY_CURVE
) {
  const peak = Math.max(0, sanitizeFinite(peakSpeedMetersPerSec, 0));
  return peak * evaluateRollSpeedMultiplier(normalizedTime, curveConfig);
}

/**
 * 通过中点黎曼积分估算完整一次翻滚的总水平位移（米），便于策划与测试快速校验手感度量。
 * @param {number} durationSeconds - 翻滚总时长（秒）。
 * @param {number} peakSpeedMetersPerSec - 翻滚峰值速度（m/s）。
 * @param {object} [curveConfig] - 速度曲线配置。
 * @param {number} [sampleCount=64] - 数值积分采样数。
 * @returns {number} 总位移（米）。
 */
export function integrateRollDisplacementMeters(
  durationSeconds,
  peakSpeedMetersPerSec,
  curveConfig = DEFAULT_ROLL_VELOCITY_CURVE,
  sampleCount = 64
) {
  const duration = Math.max(0, sanitizeFinite(durationSeconds, 0));
  const peak = Math.max(0, sanitizeFinite(peakSpeedMetersPerSec, 0));
  const steps = Math.max(8, Math.round(sanitizeFinite(sampleCount, 64)));
  const dt = 1 / steps;
  let multiplierSum = 0;
  for (let i = 0; i < steps; i += 1) {
    const midT = (i + 0.5) * dt;
    multiplierSum += evaluateRollSpeedMultiplier(midT, curveConfig);
  }
  return duration * peak * (multiplierSum * dt);
}

/**
 * 按负重档位名获取冻结预设（未知档位安全回退 medium）。
 * @param {'light' | 'medium' | 'heavy'} [weightClass='medium'] - 负重档位。
 * @returns {object} 负重预设对象。
 */
export function resolveRollWeightPreset(weightClass = 'medium') {
  return ROLL_WEIGHT_PRESETS[weightClass] || ROLL_WEIGHT_PRESETS.medium;
}

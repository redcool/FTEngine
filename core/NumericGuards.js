// NumericGuards.js — L1 核心层极薄标量数值护栏工具（FTEngine v0.2.1.0 · 决策 #61 Phase K1）。
// 职责：提供 6 个零分配、零外部依赖、零 DOM 的高频纯数学标量护栏，供新工具与热点模块统一复用，严禁膨胀为上帝类。

/**
 * 若输入为有限数则返回原值，否则返回兜底值。
 */
export function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 将标量钳制到 [minValue, maxValue] 闭区间。
 */
export function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

/**
 * 将标量钳制到 [0, 1] 闭区间。
 */
export function clamp01(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * 帧率无关指数平滑阻尼（lambda <= 0 时零滞后直接跳变至 targetValue）。
 */
export function dampScalar(currentValue, targetValue, lambda, deltaSeconds) {
  if (lambda <= 0) return targetValue;
  const dt = deltaSeconds > 0 ? deltaSeconds : 0;
  const factor = 1 - Math.exp(-lambda * dt);
  return currentValue + (targetValue - currentValue) * factor;
}

/**
 * 非负整数向上整除（常用于 Compute 工作组数 ceil(count / groupSize) 计算；count <= 0 返回 0）。
 */
export function ceilDiv(count, divisor) {
  const c = Math.trunc(Number(count) || 0);
  const d = Math.max(1, Math.trunc(Number(divisor) || 1));
  if (c <= 0) return 0;
  return Math.ceil(c / d);
}

/**
 * 将非负整数按指定步长向上对齐（如 16B GPU 结构体对齐、4px SDF 槽宽对齐）。
 */
export function alignUp(value, alignment = 16) {
  const v = Math.max(0, Math.trunc(Number(value) || 0));
  const a = Math.max(1, Math.trunc(Number(alignment) || 1));
  return Math.ceil(v / a) * a;
}

// StateTransitionEvaluator.js — L2 动画域纯无耦合子单元：状态转换评估、归一化帧事件零漏触/零复触与 1D 混合权重计算（FTEngine v0.3.1.0 · 决策 #63 Phase L3B）。
// 严守 SPEC-ENG-KISS-001：
//   1. 100% 零 DOM、零 Three.js、零反向导入父模块；
//   2. 全部热点计算写入调用方预分配 out 槽位，稳态 1,000 帧严格 0 对象/数组分配；
//   3. 精确处理循环动画跨 1.0→0.0 回绕与非循环定格 1.0 边界，确保帧事件 0 漏触、0 重复触发。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';

export const CONDITION_OPS = Object.freeze({
  EQ: '==',
  NEQ: '!=',
  GT: '>',
  GTE: '>=',
  LT: '<',
  LTE: '<=',
  TRIGGER: 'trigger',
});

/**
 * 评估单条转换条件（支持数值/布尔比较与一次性 trigger）。
 */
export function evaluateTransitionCondition(cond, params, triggers) {
  if (!cond || !cond.param) return true;
  const op = cond.op || CONDITION_OPS.EQ;
  if (op === CONDITION_OPS.TRIGGER) {
    return triggers.has(cond.param);
  }
  const actual = params[cond.param];
  const expected = cond.value;
  switch (op) {
    case CONDITION_OPS.EQ:
    case 'eq':
      return actual === expected;
    case CONDITION_OPS.NEQ:
    case 'neq':
      return actual !== expected;
    case CONDITION_OPS.GT:
    case 'gt':
      return Number(actual) > Number(expected);
    case CONDITION_OPS.GTE:
    case 'gte':
      return Number(actual) >= Number(expected);
    case CONDITION_OPS.LT:
    case 'lt':
      return Number(actual) < Number(expected);
    case CONDITION_OPS.LTE:
    case 'lte':
      return Number(actual) <= Number(expected);
    default:
      return false;
  }
}

/**
 * 判断单条转换在当前归一化时间、冷却与参数下是否满足触发条件。
 */
export function isTransitionSatisfied(
  transition,
  currentStateId,
  normalizedTime,
  stateElapsedSeconds,
  cooldownExpiryMap,
  simClockSeconds,
  params,
  triggers
) {
  if (!transition || !transition.to) return false;
  if (transition.to === currentStateId && transition.allowSelf !== true) return false;

  // 目标状态冷却防震荡（anyState 紧急打断默认 ignoreCooldown: true 不受冷却误拦）
  if (transition.ignoreCooldown !== true) {
    const targetReadyAt = cooldownExpiryMap.get(transition.to) || 0;
    if (simClockSeconds < targetReadyAt) return false;
  }

  if (transition.minStateTimeSeconds > 0 && stateElapsedSeconds < transition.minStateTimeSeconds) {
    return false;
  }

  // 退出时间窗校验（例如攻击收招窗 [0.65..1.0] 才允许切回 IDLE/MOVE）
  if (transition.hasExitTime) {
    if (normalizedTime < transition.exitTime) return false;
    if (transition.exitTimeEnd < 1.0 && normalizedTime > transition.exitTimeEnd) return false;
  }

  const conds = transition.conditions;
  if (conds && conds.length > 0) {
    for (let i = 0; i < conds.length; i += 1) {
      if (!evaluateTransitionCondition(conds[i], params, triggers)) return false;
    }
  }
  return true;
}

/**
 * 从按优先级降序预排好的转换列表中选出首个满足条件的转换（零分配）。
 */
export function selectBestTransition(
  sortedTransitions,
  currentStateId,
  normalizedTime,
  stateElapsedSeconds,
  cooldownExpiryMap,
  simClockSeconds,
  params,
  triggers
) {
  if (!sortedTransitions || sortedTransitions.length === 0) return null;
  for (let i = 0; i < sortedTransitions.length; i += 1) {
    const tr = sortedTransitions[i];
    if (
      isTransitionSatisfied(
        tr,
        currentStateId,
        normalizedTime,
        stateElapsedSeconds,
        cooldownExpiryMap,
        simClockSeconds,
        params,
        triggers
      )
    ) {
      return tr;
    }
  }
  return null;
}

/**
 * 消费被选中的转换所依赖的全部 trigger 参数（防止同 trigger 下一帧重复打断）。
 */
export function consumeTransitionTriggers(transition, triggers) {
  const conds = transition?.conditions;
  if (!conds || conds.length === 0) return 0;
  let consumed = 0;
  for (let i = 0; i < conds.length; i += 1) {
    if (conds[i].op === CONDITION_OPS.TRIGGER && triggers.delete(conds[i].param)) {
      consumed += 1;
    }
  }
  return consumed;
}

/**
 * 在 [0.0..1.0] 归一化时间轴上采集本帧命中的事件名写入预分配 outEventNames（严格 0 漏触、0 复触、0 堆分配）。
 * @returns {number} 本帧触发的事件数量
 */
export function collectNormalizedEventsInto(
  sortedEvents,
  prevNorm,
  nextNorm,
  wrappedLoops,
  isEntryFrame,
  outEventNames,
  maxEvents
) {
  if (!sortedEvents || sortedEvents.length === 0 || maxEvents <= 0) return 0;
  let count = 0;
  const pushName = (name) => {
    if (count < maxEvents) {
      outEventNames[count] = name;
      count += 1;
    }
  };

  if (wrappedLoops <= 0) {
    for (let i = 0; i < sortedEvents.length; i += 1) {
      const ev = sortedEvents[i];
      const t = ev.time;
      const hitAtStart = isEntryFrame && prevNorm === 0 && t === 0 && nextNorm >= 0;
      const hitInSpan = prevNorm < t && t <= nextNorm;
      if (hitAtStart || hitInSpan) {
        pushName(ev.name);
      }
    }
    return count;
  }

  // 循环跨帧回绕：先结算旧周期尾部 (prevNorm, 1.0]，再结算中间完整周，最后结算新周期头部 [0.0, nextNorm]
  for (let i = 0; i < sortedEvents.length; i += 1) {
    const ev = sortedEvents[i];
    if (ev.time > prevNorm && ev.time <= 1.0) {
      pushName(ev.name);
    }
  }

  const extraFullLoops = wrappedLoops - 1;
  for (let loopIdx = 0; loopIdx < extraFullLoops; loopIdx += 1) {
    for (let i = 0; i < sortedEvents.length; i += 1) {
      pushName(sortedEvents[i].name);
    }
  }

  for (let i = 0; i < sortedEvents.length; i += 1) {
    const ev = sortedEvents[i];
    // 防止 time === 1.0 在旧周期尾部触发后于新周期头部重复触发；time === 0.0 在新周期开始处精确触发一次
    if (ev.time >= 0.0 && ev.time <= nextNorm && ev.time < 1.0) {
      pushName(ev.name);
    }
  }
  return count;
}

/**
 * 1D 线性混合树权重求值（例如速度 0.0 idle -> 0.5 walk -> 1.0 run），结果原地写入预分配 out 槽位（零分配）。
 */
export function evaluateBlendTree1DInto(sortedNodes, paramValue, out) {
  if (!sortedNodes || sortedNodes.length === 0) {
    out.blendClipA = out.clipName;
    out.blendWeightA = 1.0;
    out.blendClipB = '';
    out.blendWeightB = 0.0;
    return out;
  }

  const v = sanitizeFinite(paramValue, 0);
  const first = sortedNodes[0];
  const last = sortedNodes[sortedNodes.length - 1];

  if (sortedNodes.length === 1 || v <= first.threshold) {
    out.blendClipA = first.clip;
    out.blendWeightA = 1.0;
    out.blendClipB = '';
    out.blendWeightB = 0.0;
    return out;
  }
  if (v >= last.threshold) {
    out.blendClipA = last.clip;
    out.blendWeightA = 1.0;
    out.blendClipB = '';
    out.blendWeightB = 0.0;
    return out;
  }

  for (let i = 0; i < sortedNodes.length - 1; i += 1) {
    const a = sortedNodes[i];
    const b = sortedNodes[i + 1];
    if (v >= a.threshold && v <= b.threshold) {
      const span = Math.max(1e-6, b.threshold - a.threshold);
      const t = clampScalar((v - a.threshold) / span, 0, 1);
      out.blendClipA = a.clip;
      out.blendWeightA = 1.0 - t;
      out.blendClipB = b.clip;
      out.blendWeightB = t;
      return out;
    }
  }

  out.blendClipA = last.clip;
  out.blendWeightA = 1.0;
  out.blendClipB = '';
  out.blendWeightB = 0.0;
  return out;
}

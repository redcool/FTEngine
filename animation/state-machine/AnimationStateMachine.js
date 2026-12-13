// AnimationStateMachine.js — L2 动画域数据驱动状态机主调度器（FTEngine v0.3.5.0 · 决策 #64 R3-DEF-01 归位子目录 · SPEC-ENG-KISS-001 <= 450L）。
// 核心能力：
//   1. 数据驱动状态定义、参数条件/Trigger 消费/退出窗/优先级与冷却防震荡/anyState 紧急打断与跨淡时长；
//   2. 归一化 [0..1] 帧事件精确触发（含循环跨帧回绕 0 漏触、0 重复触发）；
//   3. 1D 线性混合权重与预分配 out 槽 evaluate(dt, out) 稳态 1,000 帧严格 0 堆对象分配；
//   4. 轻量化桥接 HumanoidAnimationClipPlayer / BipedalMechAnimator，严守 L2 零兄弟域耦合与 SPEC-ENG-KISS-001 <= 450L。

import { clampScalar, sanitizeFinite } from '../../core/NumericGuards.js';
import {
  CONDITION_OPS,
  collectNormalizedEventsInto,
  consumeTransitionTriggers,
  evaluateBlendTree1DInto,
  selectBestTransition,
} from './StateTransitionEvaluator.js';

/**
 * 创建预分配 AnimationStateMachine 评估输出槽位（稳态 1,000 帧零 GC 复用）。
 * @param {number} [maxEventsPerFrame=8]
 */
export function createAnimationStateMachineOutSlot(maxEventsPerFrame = 8) {
  const cap = Math.max(1, Math.trunc(Number(maxEventsPerFrame) || 8));
  return {
    stateId: '',
    previousStateId: '',
    clipName: '',
    previousClipName: '',
    crossFadeSeconds: 0.16,
    fadeWeight: 1,
    normalizedTime: 0,
    stateTimeSeconds: 0,
    speed: 1,
    loop: true,
    transitioned: false,
    transitionReason: '',
    isOneShotFinished: false,
    blendClipA: '',
    blendWeightA: 1,
    blendClipB: '',
    blendWeightB: 0,
    eventCount: 0,
    events: new Array(cap).fill(''),
  };
}

function normalizeStateDef(rawState) {
  const id = String(rawState?.id || '').trim();
  if (!id) throw new Error('AnimationStateMachine 状态定义缺少 id');

  const events = Array.isArray(rawState.events)
    ? rawState.events
        .filter((e) => e && e.name)
        .map((e) => ({
          time: clampScalar(sanitizeFinite(e.time, 0), 0, 1),
          name: String(e.name),
        }))
        .sort((a, b) => a.time - b.time)
    : [];

  let blend1D = null;
  if (rawState.blend1D && rawState.blend1D.param && Array.isArray(rawState.blend1D.nodes)) {
    const nodes = rawState.blend1D.nodes
      .filter((n) => n && n.clip)
      .map((n) => ({
        clip: String(n.clip),
        threshold: sanitizeFinite(n.threshold, 0),
      }))
      .sort((a, b) => a.threshold - b.threshold);
    if (nodes.length > 0) {
      blend1D = { param: String(rawState.blend1D.param), nodes };
    }
  }

  return {
    id,
    clip: String(rawState.clip || id),
    duration: Math.max(0.016, sanitizeFinite(rawState.duration, 1.0)),
    loop: rawState.loop !== false,
    clampAtEnd: rawState.clampAtEnd !== undefined ? Boolean(rawState.clampAtEnd) : rawState.loop === false,
    blockAnyState: Boolean(rawState.blockAnyState),
    autoExitOnFinish: rawState.autoExitOnFinish ? String(rawState.autoExitOnFinish) : '',
    speed: Math.max(0.05, sanitizeFinite(rawState.speed, 1.0)),
    cooldownSeconds: Math.max(0, sanitizeFinite(rawState.cooldownSeconds, 0)),
    events,
    blend1D,
  };
}

function normalizeTransitionDef(rawTr, defaultCrossFade, orderIndex, isAnyState = false) {
  const conditions = Array.isArray(rawTr.conditions) ? rawTr.conditions.map((c) => ({ ...c })) : [];
  if (typeof rawTr.trigger === 'string' && rawTr.trigger.trim().length > 0) {
    const trigName = rawTr.trigger.trim();
    if (!conditions.some((c) => c.op === CONDITION_OPS.TRIGGER && c.param === trigName)) {
      conditions.unshift({ param: trigName, op: CONDITION_OPS.TRIGGER });
    }
  }
  return {
    from: rawTr.from ? String(rawTr.from) : '*',
    to: String(rawTr.to || ''),
    priority: sanitizeFinite(rawTr.priority, 0),
    orderIndex,
    crossFadeSeconds: Math.max(0, sanitizeFinite(rawTr.crossFadeSeconds, defaultCrossFade)),
    hasExitTime: Boolean(rawTr.hasExitTime || rawTr.exitTime !== undefined),
    exitTime: clampScalar(sanitizeFinite(rawTr.exitTime, 0), 0, 1),
    exitTimeEnd: clampScalar(sanitizeFinite(rawTr.exitTimeEnd, 1.0), 0, 1),
    minStateTimeSeconds: Math.max(0, sanitizeFinite(rawTr.minStateTimeSeconds, 0)),
    cooldownSeconds: Math.max(0, sanitizeFinite(rawTr.cooldownSeconds, 0)),
    ignoreCooldown: rawTr.ignoreCooldown !== undefined ? Boolean(rawTr.ignoreCooldown) : isAnyState,
    bypassBlockAnyState: Boolean(rawTr.bypassBlockAnyState),
    allowSelf: Boolean(rawTr.allowSelf),
    reason: String(rawTr.reason || `${rawTr.from || 'any'}->${rawTr.to || ''}`),
    conditions,
  };
}

function sortByPriorityDesc(a, b) {
  if (b.priority !== a.priority) return b.priority - a.priority;
  return a.orderIndex - b.orderIndex;
}

/**
 * 创建 FTEngine L2 数据驱动动画状态机。
 * @param {object} config
 */
export function createAnimationStateMachine(config = {}) {
  const defaultCrossFade = Math.max(0, sanitizeFinite(config.defaultCrossFadeSeconds, 0.16));
  const maxEventsPerFrame = Math.max(1, Math.trunc(Number(config.maxEventsPerFrame) || 8));

  /** @type {Map<string, object>} */
  const stateMap = new Map();
  const rawStates = Array.isArray(config.states) ? config.states : [];
  for (let i = 0; i < rawStates.length; i += 1) {
    const def = normalizeStateDef(rawStates[i]);
    stateMap.set(def.id, def);
  }
  if (stateMap.size === 0) {
    const fallbackIdle = normalizeStateDef({ id: 'IDLE', clip: 'idle', duration: 1.0, loop: true });
    stateMap.set(fallbackIdle.id, fallbackIdle);
  }

  const initialStateId =
    config.initialState && stateMap.has(String(config.initialState))
      ? String(config.initialState)
      : stateMap.keys().next().value;

  /** @type {Map<string, object[]>} */
  const transitionsByState = new Map();
  const anyStateTransitions = [];

  const allRawTr = Array.isArray(config.transitions) ? config.transitions : [];
  for (let i = 0; i < allRawTr.length; i += 1) {
    const isAny = !allRawTr[i].from || allRawTr[i].from === '*' || allRawTr[i].from === 'ANY';
    const tr = normalizeTransitionDef(allRawTr[i], defaultCrossFade, i, isAny);
    if (!stateMap.has(tr.to)) continue;
    if (isAny) {
      anyStateTransitions.push(tr);
    } else if (stateMap.has(tr.from)) {
      let list = transitionsByState.get(tr.from);
      if (!list) {
        list = [];
        transitionsByState.set(tr.from, list);
      }
      list.push(tr);
    }
  }

  const rawAny = Array.isArray(config.anyStateTransitions) ? config.anyStateTransitions : [];
  for (let i = 0; i < rawAny.length; i += 1) {
    const tr = normalizeTransitionDef(
      { ...rawAny[i], from: '*' },
      defaultCrossFade,
      allRawTr.length + i,
      true
    );
    if (stateMap.has(tr.to)) anyStateTransitions.push(tr);
  }

  anyStateTransitions.sort(sortByPriorityDesc);
  for (const list of transitionsByState.values()) {
    list.sort(sortByPriorityDesc);
  }

  const params = Object.create(null);
  const seedParams = config.initialParams && typeof config.initialParams === 'object'
    ? config.initialParams
    : config.params && typeof config.params === 'object'
      ? config.params
      : null;
  if (seedParams) {
    for (const [k, v] of Object.entries(seedParams)) params[k] = v;
  }
  const triggers = new Set();
  const cooldownExpiryMap = new Map();
  const defaultOutSlot = createAnimationStateMachineOutSlot(maxEventsPerFrame);

  let currentState = stateMap.get(initialStateId);
  let previousStateId = initialStateId;
  let previousClipName = currentState.clip;
  let stateTimeSeconds = 0;
  let normalizedTime = 0;
  let simClockSeconds = 0;
  let isEntryFrame = true;
  let lastCrossFade = defaultCrossFade;
  let transitionCount = 0;
  let totalEventsFired = 0;

  function applyStateSwitch(nextState, crossFadeSeconds, reason, cooldownSeconds) {
    previousStateId = currentState.id;
    previousClipName = currentState.clip;
    currentState = nextState;
    stateTimeSeconds = 0;
    normalizedTime = 0;
    isEntryFrame = true;
    lastCrossFade = crossFadeSeconds;
    transitionCount += 1;
    const cd = Math.max(nextState.cooldownSeconds, cooldownSeconds || 0);
    if (cd > 0) {
      cooldownExpiryMap.set(nextState.id, simClockSeconds + cd);
    }
    return reason;
  }

  /**
   * 推进状态机一帧并原地写入预分配 out 槽位（稳态 1,000 帧严格 0 堆对象/数组分配）。
   */
  function evaluate(dtSeconds, out = defaultOutSlot) {
    const dt = Math.max(0, sanitizeFinite(dtSeconds, 0));
    simClockSeconds += dt;

    let transitioned = false;
    let transitionReason = '';

    // 1. 优先评估 anyState 紧急打断（遵守 blockAnyState 霸体/死亡保护，unless bypassBlockAnyState），其次评估当前状态出边转换
    let chosen = null;
    if (!currentState.blockAnyState) {
      chosen = selectBestTransition(
        anyStateTransitions,
        currentState.id,
        normalizedTime,
        stateTimeSeconds,
        cooldownExpiryMap,
        simClockSeconds,
        params,
        triggers
      );
    } else {
      for (let i = 0; i < anyStateTransitions.length; i += 1) {
        if (!anyStateTransitions[i].bypassBlockAnyState) continue;
        const cand = selectBestTransition(
          [anyStateTransitions[i]],
          currentState.id,
          normalizedTime,
          stateTimeSeconds,
          cooldownExpiryMap,
          simClockSeconds,
          params,
          triggers
        );
        if (cand) { chosen = cand; break; }
      }
    }
    if (!chosen) {
      const outgoing = transitionsByState.get(currentState.id);
      chosen = selectBestTransition(
        outgoing,
        currentState.id,
        normalizedTime,
        stateTimeSeconds,
        cooldownExpiryMap,
        simClockSeconds,
        params,
        triggers
      );
    }

    if (chosen) {
      const nextState = stateMap.get(chosen.to);
      if (nextState) {
        consumeTransitionTriggers(chosen, triggers);
        transitionReason = applyStateSwitch(
          nextState,
          chosen.crossFadeSeconds,
          chosen.reason,
          chosen.cooldownSeconds
        );
        transitioned = true;
      }
    }

    // 2. 推进归一化时间轴并精确采集本帧事件（0 漏触 / 0 复触）
    const prevNorm = normalizedTime;
    const prevCycles = Math.floor(stateTimeSeconds / currentState.duration);
    stateTimeSeconds += dt * currentState.speed;

    let wrappedLoops = 0;
    let isOneShotFinished = false;

    if (currentState.loop) {
      const nextCycles = Math.floor(stateTimeSeconds / currentState.duration);
      wrappedLoops = Math.max(0, nextCycles - prevCycles);
      normalizedTime = (stateTimeSeconds % currentState.duration) / currentState.duration;
    } else {
      const rawNorm = stateTimeSeconds / currentState.duration;
      if (rawNorm >= 1.0) {
        normalizedTime = currentState.clampAtEnd ? 1.0 : rawNorm;
        isOneShotFinished = true;
      } else {
        normalizedTime = rawNorm;
      }
    }

    const eventCount = collectNormalizedEventsInto(
      currentState.events,
      prevNorm,
      Math.min(1.0, normalizedTime),
      wrappedLoops,
      isEntryFrame,
      out.events,
      out.events.length
    );
    isEntryFrame = false;
    totalEventsFired += eventCount;

    // autoExitOnFinish：一次性动作播完自动退回指定状态（先结算末帧事件再切回）
    if (isOneShotFinished && currentState.autoExitOnFinish && stateMap.has(currentState.autoExitOnFinish)) {
      const autoTarget = stateMap.get(currentState.autoExitOnFinish);
      transitionReason = applyStateSwitch(autoTarget, defaultCrossFade, `autoExit->${autoTarget.id}`, 0);
      transitioned = true;
      isOneShotFinished = false;
    }

    // 3. 原地写回输出槽与 1D 混合权重 + 平滑 fadeWeight
    out.stateId = currentState.id;
    out.previousStateId = previousStateId;
    out.clipName = currentState.clip;
    out.previousClipName = previousClipName;
    out.crossFadeSeconds = lastCrossFade;
    out.fadeWeight = lastCrossFade > 1e-4 ? clampScalar(stateTimeSeconds / lastCrossFade, 0, 1) : 1.0;
    out.normalizedTime = normalizedTime;
    out.stateTimeSeconds = stateTimeSeconds;
    out.speed = currentState.speed;
    out.loop = currentState.loop;
    out.transitioned = transitioned;
    out.transitionReason = transitionReason;
    out.isOneShotFinished = isOneShotFinished;
    out.eventCount = eventCount;

    if (currentState.blend1D) {
      evaluateBlendTree1DInto(currentState.blend1D.nodes, params[currentState.blend1D.param], out);
      if (out.blendClipA) {
        out.clipName = out.blendWeightB > out.blendWeightA && out.blendClipB ? out.blendClipB : out.blendClipA;
      }
    } else {
      out.blendClipA = currentState.clip;
      out.blendWeightA = 1.0;
      out.blendClipB = '';
      out.blendWeightB = 0.0;
    }

    return out;
  }

  function forceState(stateId, crossFadeSeconds = defaultCrossFade) {
    const next = stateMap.get(String(stateId || ''));
    if (!next) return false;
    applyStateSwitch(next, Math.max(0, sanitizeFinite(crossFadeSeconds, defaultCrossFade)), 'forceState', 0);
    return true;
  }

  function reset() {
    const init = stateMap.get(initialStateId);
    currentState = init;
    previousStateId = initialStateId;
    stateTimeSeconds = 0;
    normalizedTime = 0;
    simClockSeconds = 0;
    isEntryFrame = true;
    triggers.clear();
    cooldownExpiryMap.clear();
  }

  return {
    setParam: (name, value) => {
      params[String(name)] = value;
    },
    getParam: (name) => params[String(name)],
    setTrigger: (name) => {
      triggers.add(String(name));
    },
    resetTrigger: (name) => {
      triggers.delete(String(name));
    },
    forceState,
    evaluate,
    reset,
    getCurrentStateId: () => currentState.id,
    getDiagnostics: () => ({
      currentStateId: currentState.id,
      previousStateId,
      normalizedTime: Number(normalizedTime.toFixed(4)),
      stateTimeSeconds: Number(stateTimeSeconds.toFixed(4)),
      stateCount: stateMap.size,
      transitionCount,
      totalEventsFired,
      pendingTriggerCount: triggers.size,
    }),
  };
}

/**
 * 轻量化桥接器：将 AnimationStateMachine.evaluate() 输出直驱 HumanoidAnimationClipPlayer / MultiClipBlendTree / BipedalMechAnimator。
 */
export function applyStateMachineOutputToClipPlayer(output, clipPlayer, dtSeconds, motionInput = null) {
  if (!output || !clipPlayer) return null;
  if (typeof clipPlayer.setBlendWeights === 'function' && output.blendClipA) {
    clipPlayer.setBlendWeights(output.blendClipA, output.blendWeightA, output.blendClipB, output.blendWeightB);
  }
  if (output.transitioned) {
    if (!output.loop && typeof clipPlayer.playOneShotAction === 'function') {
      clipPlayer.playOneShotAction(output.clipName, { fadeSeconds: output.crossFadeSeconds });
    } else if (typeof clipPlayer.playState === 'function') {
      clipPlayer.playState(output.clipName, output.crossFadeSeconds);
    } else if (typeof clipPlayer.triggerCombatAction === 'function' && !output.loop) {
      clipPlayer.triggerCombatAction(output.clipName);
    }
  }
  if (typeof clipPlayer.update === 'function') {
    return clipPlayer.update(dtSeconds, motionInput || undefined);
  }
  return null;
}

/**
 * 轻量化机甲直驱桥：将状态机事件与非循环动作同步至 BipedalMechAnimator。
 */
export function applyStateMachineOutputToMechAnimator(output, mechAnimator, dtSeconds, motionInput = null) {
  if (!output || !mechAnimator) return null;
  if (output.transitioned && !output.loop && typeof mechAnimator.triggerCombatAction === 'function') {
    mechAnimator.triggerCombatAction(output.clipName);
  }
  if (typeof mechAnimator.update === 'function') {
    return mechAnimator.update(dtSeconds, motionInput || undefined);
  }
  return null;
}

export { CONDITION_OPS };

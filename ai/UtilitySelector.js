// UtilitySelector.js — L2 AI 域实时与回合制双模 Utility 战术打分器（FTEngine v0.1.3.0 Stage R3B）。
// 圆桌 M-20261211-001 硬防呆：
//   1. 严格禁止任何裸随机调用，默认内置可种子化确定性 Mulberry32 PRNG，支持外部注入 PRNG 实现 100% 确定性复现；
//   2. 同时支持实时帧模式（evaluateRealtime，含滞回惯性防抽搐）与无帧循环回合单步评估（evaluateTurnAction，直接适配硬核废土 RPG Boss 依据乘降态/SP/HT/部位损毁动态变招与明确意图预告）。

/**
 * 确定性 32-bit Mulberry32 伪随机数生成器（返回 [0, 1)，同种子跨平台 100% 比特一致）。
 */
export function createDeterministicPrng(seed = 20261212) {
  let state = (Math.trunc(Number(seed)) || 20261212) >>> 0;
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建双模 Utility 战术打分选择器（实时帧 + 回合制单步 + 确定性 PRNG + 明确意图预告）。
 */
export function createUtilitySelector({
  actions = [],
  hardTriggers = [],
  seed = 20261212,
  prng = null,
  hysteresisBonus = 0.14,
  tieBreakNoise = 0.02,
} = {}) {
  const nextRand = typeof prng === 'function' ? prng : createDeterministicPrng(seed);
  const actionList = Array.isArray(actions) ? actions.slice() : [];
  const triggerList = Array.isArray(hardTriggers) ? hardTriggers.slice() : [];
  const lastChosenByAgent = new Map();
  const minLockRemainingByAgent = new Map();

  function addAction(actionDef) {
    if (!actionDef || !actionDef.id || typeof actionDef.score !== 'function') {
      throw new Error('Utility action 必须包含 id 与 score(context) 函数');
    }
    actionList.push(actionDef);
  }

  function addHardTrigger(triggerDef) {
    if (!triggerDef || !triggerDef.id || typeof triggerDef.condition !== 'function') {
      throw new Error('HardTrigger 必须包含 id 与 condition(context) 函数');
    }
    triggerList.push(triggerDef);
  }

  /**
   * 评估单步战术决策（回合制 Boss 变招直调入口：零帧循环依赖，返回含明确意图预告的结构化结果）。
   */
  function evaluateTurnAction(context = {}, { agentId = null } = {}) {
    // 1. 正典硬触发规则优先（如 HT>=85% 散热、关键部位损毁撤步、乘降态特定技能）
    for (let i = 0; i < triggerList.length; i += 1) {
      const trig = triggerList[i];
      if (trig.condition(context)) {
        const out = {
          actionId: String(trig.actionId || trig.id),
          score: 100.0,
          isHardTrigger: true,
          triggerId: String(trig.id),
          telegraphLabel: String(trig.telegraphLabel || trig.actionId || trig.id),
          targetSlot: typeof trig.resolveTarget === 'function' ? trig.resolveTarget(context) : (context?.defaultTarget || null),
          rankedCandidates: [{ actionId: String(trig.actionId || trig.id), score: 100.0, isHardTrigger: true }],
        };
        if (agentId !== null) lastChosenByAgent.set(String(agentId), out.actionId);
        return out;
      }
    }

    // 2. Utility 连续加权打分 + 确定性可复现微小扰动（防多招式长期僵死背板）
    const prevActionId = agentId !== null ? lastChosenByAgent.get(String(agentId)) || null : null;
    const ranked = [];

    for (let i = 0; i < actionList.length; i += 1) {
      const act = actionList[i];
      if (typeof act.canExecute === 'function' && !act.canExecute(context)) continue;
      let baseScore = sanitizeFinite(act.score(context), 0);
      if (baseScore <= 0) continue;
      if (agentId !== null && prevActionId === act.id) {
        baseScore += Math.max(0, sanitizeFinite(hysteresisBonus, 0.14));
      }
      const jitter = nextRand() * Math.max(0, sanitizeFinite(tieBreakNoise, 0.02));
      const finalScore = Number((baseScore + jitter).toFixed(5));
      ranked.push({
        actionId: String(act.id),
        score: finalScore,
        isHardTrigger: false,
        telegraphLabel: String(act.telegraphLabel || act.id),
        minCommitSeconds: Math.max(0, sanitizeFinite(act.minCommitSeconds, 0)),
        targetSlot: typeof act.resolveTarget === 'function' ? act.resolveTarget(context) : (context?.defaultTarget || null),
      });
    }

    ranked.sort((a, b) => (b.score - a.score) || a.actionId.localeCompare(b.actionId));
    const best = ranked[0] || {
      actionId: 'idle',
      score: 0,
      isHardTrigger: false,
      telegraphLabel: 'idle',
      minCommitSeconds: 0,
      targetSlot: null,
    };

    if (agentId !== null) {
      lastChosenByAgent.set(String(agentId), best.actionId);
      if (best.minCommitSeconds > 0) {
        minLockRemainingByAgent.set(String(agentId), best.minCommitSeconds);
      }
    }

    return {
      actionId: best.actionId,
      score: best.score,
      isHardTrigger: false,
      triggerId: null,
      telegraphLabel: best.telegraphLabel,
      targetSlot: best.targetSlot,
      rankedCandidates: ranked.map((r) => ({ actionId: r.actionId, score: r.score, isHardTrigger: r.isHardTrigger })),
    };
  }

  /**
   * 实时帧模式评估（含动作最小承诺时间锁 + 滞回惯性防抽搐）。
   */
  function evaluateRealtime(agentId, context = {}, deltaSeconds = 1 / 60) {
    const key = String(agentId || 'default');
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    const lockRem = Math.max(0, (minLockRemainingByAgent.get(key) || 0) - dt);
    minLockRemainingByAgent.set(key, lockRem);

    // 硬触发可打断最小承诺锁；否则在锁定期内保持当前动作不抖动
    for (let i = 0; i < triggerList.length; i += 1) {
      if (triggerList[i].condition(context)) {
        minLockRemainingByAgent.set(key, 0);
        return evaluateTurnAction(context, { agentId: key });
      }
    }

    const prevId = lastChosenByAgent.get(key);
    if (lockRem > 0 && prevId) {
      return {
        actionId: prevId,
        score: 1.0,
        isHardTrigger: false,
        triggerId: null,
        telegraphLabel: prevId,
        lockedRemainingSec: Number(lockRem.toFixed(4)),
        targetSlot: context?.defaultTarget || null,
        rankedCandidates: [{ actionId: prevId, score: 1.0, isHardTrigger: false }],
      };
    }

    return evaluateTurnAction(context, { agentId: key });
  }

  function resetAgent(agentId) {
    const key = String(agentId);
    lastChosenByAgent.delete(key);
    minLockRemainingByAgent.delete(key);
  }

  return {
    addAction,
    addHardTrigger,
    evaluateTurnAction,
    evaluateRealtime,
    resetAgent,
  };
}

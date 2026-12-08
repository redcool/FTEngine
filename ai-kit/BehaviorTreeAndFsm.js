// BehaviorTreeAndFsm.js — 零依赖确定性有限状态机（FSM）与行为树（Behavior Tree）核心。
// 职责：
//   1. 提供轻量级 FSM（支持状态守卫 guard、进/出钩子、最短冷却与优先级转换），零每帧对象分配。
//   2. 提供标准行为树组合节点（Selector / Sequence / Parallel）、叶节点（Condition / Action）、
//      装饰器（CooldownDecorator / InverterDecorator）与共享 Blackboard，高优节点打断低优运行节点时自动 reset。

export const BT_STATUS = Object.freeze({
  SUCCESS: 'success',
  FAILURE: 'failure',
  RUNNING: 'running',
});

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 创建轻量共享黑板（Blackboard），供行为树各节点与业务系统零耦合通信。
 */
export function createBlackboard(initialData = {}) {
  const store = new Map(Object.entries(initialData || {}));

  return {
    get(key, fallback = undefined) {
      return store.has(key) ? store.get(key) : fallback;
    },
    set(key, value) {
      store.set(key, value);
      return value;
    },
    has(key) {
      return store.has(key);
    },
    delete(key) {
      return store.delete(key);
    },
    increment(key, delta = 1) {
      const next = sanitizeFinite(store.get(key), 0) + sanitizeFinite(delta, 1);
      store.set(key, next);
      return next;
    },
    clear() {
      store.clear();
    },
    toObject() {
      return Object.fromEntries(store.entries());
    },
  };
}

/**
 * 创建确定性有限状态机（FSM）：支持转换守卫、优先级与状态冷却防高频震荡。
 * @param {{ initialState: string, states: Record<string, object>, transitions?: object[], onStateChange?: Function }} spec
 */
export function createFiniteStateMachine(spec) {
  if (!spec || typeof spec.initialState !== 'string' || !spec.states || !spec.states[spec.initialState]) {
    throw new Error('createFiniteStateMachine 需要有效的 initialState 与 states 定义');
  }

  const states = spec.states;
  const transitions = Array.isArray(spec.transitions)
    ? [...spec.transitions].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    : [];
  const onStateChange = typeof spec.onStateChange === 'function' ? spec.onStateChange : null;

  let currentStateName = spec.initialState;
  let stateElapsedSeconds = 0;
  let initialized = false;
  const cooldownUntilByState = new Map();
  let clockSeconds = 0;

  function enterState(nextName, context, reason = '') {
    if (!states[nextName]) {
      throw new Error(`FSM 尝试进入未知状态: ${String(nextName)}`);
    }
    const prevName = currentStateName;
    if (initialized && prevName === nextName) return false;

    if (initialized && states[prevName]?.onExit) {
      states[prevName].onExit(context, nextName);
    }
    const prevCooldown = Math.max(0, sanitizeFinite(states[prevName]?.cooldownSeconds, 0));
    if (initialized && prevCooldown > 0) {
      cooldownUntilByState.set(prevName, clockSeconds + prevCooldown);
    }

    currentStateName = nextName;
    stateElapsedSeconds = 0;
    initialized = true;

    if (states[nextName]?.onEnter) {
      states[nextName].onEnter(context, prevName, reason);
    }
    if (onStateChange && prevName !== nextName) {
      onStateChange({ previousState: prevName, nextState: nextName, reason });
    }
    return true;
  }

  function update(deltaSeconds, context = {}) {
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    if (!initialized) {
      enterState(currentStateName, context, 'init');
    }
    clockSeconds += dt;
    stateElapsedSeconds += dt;

    // 评估优先级转换表
    for (let i = 0; i < transitions.length; i += 1) {
      const tr = transitions[i];
      if (tr.from !== '*' && tr.from !== currentStateName) continue;
      if (tr.to === currentStateName) continue;
      const minDuration = Math.max(0, sanitizeFinite(states[currentStateName]?.minDurationSeconds, 0));
      if (!tr.ignoreMinDuration && stateElapsedSeconds < minDuration) continue;
      const cdUntil = cooldownUntilByState.get(tr.to) || 0;
      if (clockSeconds < cdUntil) continue;
      if (typeof tr.guard === 'function' && !tr.guard(context, stateElapsedSeconds)) continue;

      enterState(tr.to, context, tr.reason || 'transition');
      break;
    }

    const activeSpec = states[currentStateName];
    if (activeSpec && typeof activeSpec.onUpdate === 'function') {
      activeSpec.onUpdate(context, dt, stateElapsedSeconds);
    }

    return {
      state: currentStateName,
      stateElapsedSeconds: Number(stateElapsedSeconds.toFixed(4)),
    };
  }

  function forceState(nextName, context = {}, reason = 'forced') {
    return enterState(nextName, context, reason);
  }

  return {
    update,
    forceState,
    getState: () => currentStateName,
    getStateElapsedSeconds: () => stateElapsedSeconds,
    getCooldownRemaining: (stateName) =>
      Math.max(0, (cooldownUntilByState.get(stateName) || 0) - clockSeconds),
  };
}

// =============================================================================
// 行为树（Behavior Tree）节点实现
// =============================================================================

export function createConditionNode(name, predicateFn) {
  return {
    type: 'condition',
    name: String(name || 'condition'),
    tick(ctx) {
      return predicateFn(ctx) ? BT_STATUS.SUCCESS : BT_STATUS.FAILURE;
    },
    reset() {},
  };
}

export function createActionNode(name, executeFn, resetFn = null) {
  return {
    type: 'action',
    name: String(name || 'action'),
    tick(ctx) {
      const res = executeFn(ctx);
      if (res === BT_STATUS.SUCCESS || res === BT_STATUS.FAILURE || res === BT_STATUS.RUNNING) {
        return res;
      }
      return res ? BT_STATUS.SUCCESS : BT_STATUS.FAILURE;
    },
    reset() {
      if (typeof resetFn === 'function') resetFn();
    },
  };
}

/**
 * 优先级选择节点（Selector）：顺序评估子节点，遇到高优先级节点成功/运行时自动重置先前运行的低优子节点。
 */
export function createSelectorNode(name, children = []) {
  let lastRunningIndex = -1;

  function resetChildrenFrom(startIndex) {
    for (let i = startIndex; i < children.length; i += 1) {
      if (children[i] && typeof children[i].reset === 'function') {
        children[i].reset();
      }
    }
  }

  return {
    type: 'selector',
    name: String(name || 'selector'),
    children,
    tick(ctx) {
      for (let i = 0; i < children.length; i += 1) {
        const status = children[i].tick(ctx);
        if (status !== BT_STATUS.FAILURE) {
          // 高优分支接管时，重置之前处于 RUNNING 的低优分支避免残留状态
          if (lastRunningIndex !== -1 && lastRunningIndex !== i) {
            children[lastRunningIndex]?.reset?.();
          }
          lastRunningIndex = status === BT_STATUS.RUNNING ? i : -1;
          return status;
        }
      }
      lastRunningIndex = -1;
      return BT_STATUS.FAILURE;
    },
    reset() {
      lastRunningIndex = -1;
      resetChildrenFrom(0);
    },
  };
}

/**
 * 顺序执行节点（Sequence）：依次执行，任一 FAILURE 立即中止，RUNNING 保持当前步骤。
 */
export function createSequenceNode(name, children = []) {
  let currentIndex = 0;

  return {
    type: 'sequence',
    name: String(name || 'sequence'),
    children,
    tick(ctx) {
      while (currentIndex < children.length) {
        const status = children[currentIndex].tick(ctx);
        if (status === BT_STATUS.RUNNING) {
          return BT_STATUS.RUNNING;
        }
        if (status === BT_STATUS.FAILURE) {
          currentIndex = 0;
          return BT_STATUS.FAILURE;
        }
        currentIndex += 1;
      }
      currentIndex = 0;
      return BT_STATUS.SUCCESS;
    },
    reset() {
      currentIndex = 0;
      for (let i = 0; i < children.length; i += 1) {
        children[i]?.reset?.();
      }
    },
  };
}

/**
 * 并行节点（Parallel）：同时推进全部子节点（policy: 'require_all' | 'require_one'）。
 */
export function createParallelNode(name, children = [], policy = 'require_all') {
  return {
    type: 'parallel',
    name: String(name || 'parallel'),
    children,
    tick(ctx) {
      let successCount = 0;
      let failureCount = 0;
      for (let i = 0; i < children.length; i += 1) {
        const s = children[i].tick(ctx);
        if (s === BT_STATUS.SUCCESS) successCount += 1;
        else if (s === BT_STATUS.FAILURE) failureCount += 1;
      }
      if (policy === 'require_one') {
        if (successCount > 0) return BT_STATUS.SUCCESS;
        if (failureCount === children.length) return BT_STATUS.FAILURE;
        return BT_STATUS.RUNNING;
      }
      if (failureCount > 0) return BT_STATUS.FAILURE;
      if (successCount === children.length) return BT_STATUS.SUCCESS;
      return BT_STATUS.RUNNING;
    },
    reset() {
      for (let i = 0; i < children.length; i += 1) {
        children[i]?.reset?.();
      }
    },
  };
}

/**
 * 冷却门控装饰器（CooldownDecorator）：子节点成功触发后进入冷却期，冷却未满期间直接返回 FAILURE。
 */
export function createCooldownDecorator(name, child, cooldownSeconds = 1.0) {
  const duration = Math.max(0, sanitizeFinite(cooldownSeconds, 1.0));
  let cooldownRemaining = 0;

  return {
    type: 'cooldown',
    name: String(name || 'cooldown'),
    tick(ctx) {
      const dt = Math.max(0, sanitizeFinite(ctx?.dt, 0));
      if (cooldownRemaining > 0) {
        cooldownRemaining = Math.max(0, cooldownRemaining - dt);
        if (cooldownRemaining > 0) {
          return BT_STATUS.FAILURE;
        }
      }
      const status = child.tick(ctx);
      if (status === BT_STATUS.SUCCESS) {
        cooldownRemaining = duration;
      }
      return status;
    },
    reset() {
      child?.reset?.();
    },
    getCooldownRemaining: () => cooldownRemaining,
  };
}

export function createInverterDecorator(name, child) {
  return {
    type: 'inverter',
    name: String(name || 'inverter'),
    tick(ctx) {
      const s = child.tick(ctx);
      if (s === BT_STATUS.SUCCESS) return BT_STATUS.FAILURE;
      if (s === BT_STATUS.FAILURE) return BT_STATUS.SUCCESS;
      return BT_STATUS.RUNNING;
    },
    reset() {
      child?.reset?.();
    },
  };
}

/**
 * 行为树运行器封装。
 */
export function createBehaviorTree(rootNode, blackboard = createBlackboard()) {
  if (!rootNode || typeof rootNode.tick !== 'function') {
    throw new Error('createBehaviorTree 需要有效的 rootNode');
  }

  let tickCount = 0;
  let lastStatus = BT_STATUS.FAILURE;

  return {
    blackboard,
    tick(deltaSeconds, worldContext = {}) {
      tickCount += 1;
      const ctx = {
        dt: Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60)),
        tick: tickCount,
        blackboard,
        world: worldContext,
      };
      lastStatus = rootNode.tick(ctx);
      return lastStatus;
    },
    reset() {
      rootNode.reset?.();
    },
    getStats: () => ({ tickCount, lastStatus }),
  };
}

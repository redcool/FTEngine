// FtPipelineHooks.js — SFC 渲染管线生命周期回调钩子与首帧诊断独立零件（遵循 KISS 单一职责，L0 foundation/render-pipeline · <=165L）。
// 零 Three.js / 零 DOM 依赖，专职管理帧级回调、Pass 级定点前后钩子与启动诊断报告，避免主调度器职责膨胀。

/** 创建 SFC 管线回调钩子注册中心（支持帧前后、全局 Pass 前后、定点 Pass 前后回调与自动退订）。 */
export function createFtPipelineHooks() {
  const beforeFrameHooks = new Set();
  const afterFrameHooks = new Set();
  const beforePassHooks = new Set();
  const afterPassHooks = new Set();
  const targetedPassHooks = new Map(); // passId -> Set<{ before?, after? }>

  function addSetHook(targetSet, callback) {
    if (typeof callback !== 'function') return () => {};
    targetSet.add(callback);
    return () => targetSet.delete(callback);
  }

  function addPassHook(passId, { before = null, after = null } = {}) {
    const normalizedId = String(passId || '').trim();
    if (!normalizedId || (typeof before !== 'function' && typeof after !== 'function')) return () => {};
    let hookSet = targetedPassHooks.get(normalizedId);
    if (!hookSet) {
      hookSet = new Set();
      targetedPassHooks.set(normalizedId, hookSet);
    }
    const record = { before, after };
    hookSet.add(record);
    return () => {
      hookSet.delete(record);
      if (hookSet.size === 0) targetedPassHooks.delete(normalizedId);
    };
  }

  function emitBeforeFrame(context, commandBuffer) {
    for (const callback of beforeFrameHooks) callback(context, commandBuffer);
  }

  function emitAfterFrame(context, commandBuffer, frameResult) {
    for (const callback of afterFrameHooks) callback(context, commandBuffer, frameResult);
  }

  function emitBeforePass(payload) {
    for (const callback of beforePassHooks) callback(payload);
    const targeted = targetedPassHooks.get(payload.feature.id);
    if (targeted) {
      for (const hook of targeted) hook.before?.(payload);
    }
  }

  function emitAfterPass(payload) {
    const targeted = targetedPassHooks.get(payload.feature.id);
    if (targeted) {
      for (const hook of targeted) hook.after?.(payload);
    }
    for (const callback of afterPassHooks) callback(payload);
  }

  function getHookCounts() {
    let targetedCount = 0;
    for (const hookSet of targetedPassHooks.values()) targetedCount += hookSet.size;
    return {
      beforeFrame: beforeFrameHooks.size,
      afterFrame: afterFrameHooks.size,
      beforePass: beforePassHooks.size,
      afterPass: afterPassHooks.size,
      targetedPass: targetedCount,
    };
  }

  function clearAll() {
    beforeFrameHooks.clear();
    afterFrameHooks.clear();
    beforePassHooks.clear();
    afterPassHooks.clear();
    targetedPassHooks.clear();
  }

  return {
    onBeforeFrame: (callback) => addSetHook(beforeFrameHooks, callback),
    onAfterFrame: (callback) => addSetHook(afterFrameHooks, callback),
    onBeforePass: (callback) => addSetHook(beforePassHooks, callback),
    onAfterPass: (callback) => addSetHook(afterPassHooks, callback),
    addPassHook,
    emitBeforeFrame,
    emitAfterFrame,
    emitBeforePass,
    emitAfterPass,
    getHookCounts,
    clearAll,
  };
}

/** 生成开发者友好的一次性管线诊断报告（列出激活 Pass、因关闭或后端跳过 Pass、已绑 RT 与回调钩子统计）。 */
export function buildPipelineStartupReport({
  entries,
  backend,
  enabled,
  frameCount,
  blackboard,
  hookCounts,
}) {
  const activePasses = [];
  const skippedPasses = [];
  const passDetails = [];
  const normalizedBackend = String(backend || 'webgpu').toLowerCase();
  for (const entry of entries) {
    const feature = entry.feature;
    const detail = {
      id: feature.id, stage: feature.stage, stageName: feature.stageName,
      queueRange: feature.params?.queueRange || null, transparentMode: feature.params?.transparentMode || null,
    };
    passDetails.push(detail);
    if (!feature.enabled) {
      skippedPasses.push({ id: feature.id, reason: 'disabled', stage: feature.stage, stageName: feature.stageName });
    } else if (!feature.backends.includes(normalizedBackend)) {
      skippedPasses.push({ id: feature.id, reason: `backend_${normalizedBackend}_unsupported`, stage: feature.stage, stageName: feature.stageName });
    } else {
      activePasses.push(feature.id);
    }
  }
  return {
    backend,
    enabled,
    frameCount,
    totalPasses: entries.length,
    activePasses,
    skippedPasses,
    passDetails,
    boundTargets: blackboard.listTargetNames(),
    hookCounts,
  };
}

/** 将有序 Feature 列表序列化为标准可落盘的 SFC 管线配方 JSON 对象。 */
export function serializePipelineRecipe(entries, pipelineEnabled) {
  return {
    $schemaVersion: '1.0.0',
    enabled: Boolean(pipelineEnabled),
    features: entries.map(({ feature }) => ({
      id: feature.id,
      type: feature.type,
      label: feature.label,
      stage: feature.stage,
      stageOrder: feature.stageOrder,
      enabled: feature.enabled,
      interrupt: feature.interrupt,
      frameInterval: feature.frameInterval,
      backends: [...feature.backends],
      cameraTag: feature.cameraTag,
      editorOnly: feature.editorOnly,
      params: { ...feature.params },
    })),
  };
}

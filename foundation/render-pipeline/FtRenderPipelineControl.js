// FtRenderPipelineControl.js — FTEngine SFC 统一数据驱动渲染流程主控器（严格 KISS 单一职责 · <=360L）。
// 零 Three.js / 零 DOM 依赖、WebGPU & WebGL2 双端统一：
//   - 专职有序 JSON Pass 列表调度、14 阶段语义锚点注入、动态重排、热开关、单步断点调试（interrupt）与分帧执行；
//   - 回调钩子与首帧诊断委托给独立零件 FtPipelineHooks.js，保持主循环极致清晰。

import { createFtRenderTargetBlackboard } from './FtRenderTargetBlackboard.js';
import { createFtCommandBuffer } from './FtCommandBuffer.js';
import { normalizeFtRenderFeature } from './FtRenderPassRegistry.js';
import { normalizeRenderStage, getRenderStageName, FT_RENDER_STAGE_ORDER } from './FtRenderStageAndQueue.js';
import { createFtPipelineHooks, buildPipelineStartupReport, serializePipelineRecipe } from './FtPipelineHooks.js';

/** 创建 SFC 数据驱动渲染流程主控器（同一套调度器接管整帧所有渲染与后效 Pass）。 */
export function createFtRenderPipelineControl({
  passRegistry,
  features = [],
  backend = 'webgpu',
  device = null,
  blackboard = null,
  services = null,
  enabled = true,
  blitHandler = null,
} = {}) {
  if (!passRegistry || typeof passRegistry.createPassInstance !== 'function') {
    throw new TypeError('FtRenderPipelineControl: missing valid passRegistry');
  }
  const targetBlackboard = blackboard || createFtRenderTargetBlackboard({ device });
  const commandBuffer = createFtCommandBuffer({ backend, blackboard: targetBlackboard, blitHandler });
  const pipelineHooks = createFtPipelineHooks();

  const runtimeServices = {
    ...(services && typeof services === 'object' ? services : {}),
    callbacks: { ...(services?.callbacks || {}) },
    trackRenderers: { ...(services?.trackRenderers || {}) },
  };

  let pipelineEnabled = Boolean(enabled);
  let frameCounter = 0;
  let lastSceneId = '';
  let lastInterruptedId = null;
  let lastTimings = [];
  let lastBackend = backend;
  let disposed = false;

  const entries = [];
  const changeListeners = new Set();

  function emitRecipeChange(reason, featureId = null) {
    if (changeListeners.size === 0) return;
    const recipeSnapshot = exportPipelineRecipe();
    for (const listener of changeListeners) {
      listener({ reason, featureId, recipe: recipeSnapshot });
    }
  }

  function instantiateEntry(rawFeature, index) {
    const feature = normalizeFtRenderFeature(rawFeature, index);
    if (entries.some((entry) => entry.feature.id === feature.id)) {
      throw new Error(`FtRenderPipelineControl: duplicate feature id "${feature.id}"`);
    }
    const pass = passRegistry.createPassInstance(feature, runtimeServices);
    return { feature, pass };
  }

  /** 按 JSON 配方整体加载或重建有序 Pass 列表（自动销毁旧实例，零泄漏）。 */
  function loadPipelineRecipe(featureList = []) {
    if (disposed) return [];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      entries[index].pass.onDestroy();
    }
    entries.length = 0;
    const list = Array.isArray(featureList) ? featureList : (featureList?.features || []);
    for (let index = 0; index < list.length; index += 1) {
      entries.push(instantiateEntry(list[index], index));
    }
    emitRecipeChange('loadPipelineRecipe');
    return exportPipelineRecipe();
  }

  if (Array.isArray(features) && features.length > 0) loadPipelineRecipe(features);

  function findIndexById(featureId) { return entries.findIndex((e) => e.feature.id === String(featureId)); }

  function mutateFeature(featureId, reason, mutator) {
    const index = findIndexById(featureId);
    if (index < 0) return false;
    mutator(entries[index], index);
    emitRecipeChange(reason, String(featureId));
    return true;
  }

  function addFeature(rawFeature, insertIndex = entries.length) {
    if (disposed) return null;
    const entry = instantiateEntry(rawFeature, entries.length);
    entries.splice(Math.max(0, Math.min(entries.length, insertIndex | 0)), 0, entry);
    emitRecipeChange('addFeature', entry.feature.id);
    return entry.feature;
  }

  const insertFeatureBefore = (anchorId, rawFeature) => { const i = findIndexById(anchorId); return addFeature(rawFeature, i >= 0 ? i : entries.length); };
  const insertFeatureAfter = (anchorId, rawFeature) => { const i = findIndexById(anchorId); return addFeature(rawFeature, i >= 0 ? i + 1 : entries.length); };

  /** 按 14 渲染阶段语义锚点有序注入 Pass（不破坏既有同阶段顺序，保持阶段单调递增）。 */
  function insertFeatureAtStage(stage, rawFeature) {
    if (disposed) return null;
    const targetStage = normalizeRenderStage(stage);
    const entry = instantiateEntry({ ...rawFeature, stage: targetStage }, entries.length);
    const hasOrder = rawFeature?.stageOrder !== undefined && Number.isFinite(Number(rawFeature.stageOrder));
    let idx = entries.findIndex((e) => e.feature.stage > targetStage
      || (hasOrder && e.feature.stage === targetStage && e.feature.stageOrder > entry.feature.stageOrder));
    if (idx < 0) idx = entries.length;
    entries.splice(idx, 0, entry);
    emitRecipeChange('insertFeatureAtStage', entry.feature.id);
    return entry.feature;
  }

  /** 按 14 阶段枚举稳定重排当前全部 Pass（stage 升序 -> stageOrder 升序）。 */
  function sortFeaturesByStage() {
    entries.sort((a, b) => (a.feature.stage - b.feature.stage) || (a.feature.stageOrder - b.feature.stageOrder));
    emitRecipeChange('sortFeaturesByStage');
    return exportPipelineRecipe();
  }

  /** 按渲染阶段分组列出全部 Pass（可选包含空阶段以便编辑器/调试器展示全 14 锚点）。 */
  function listFeaturesByStage({ includeEmpty = false } = {}) {
    const buckets = new Map();
    if (includeEmpty) for (const s of FT_RENDER_STAGE_ORDER) buckets.set(s, []);
    for (const { feature } of entries) {
      if (!buckets.has(feature.stage)) buckets.set(feature.stage, []);
      buckets.get(feature.stage).push({ ...feature });
    }
    return [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([stage, list]) => ({ stage, stageName: getRenderStageName(stage), features: list }));
  }

  const removeFeature = (featureId) => mutateFeature(featureId, 'removeFeature', (entry, index) => {
    entries.splice(index, 1);
    entry.pass.onDestroy();
  });

  /** 动态调整 Pass 顺序（改变数组下标即可即时重组整帧渲染管线）。 */
  function moveFeature(featureId, newIndex) {
    const currentIndex = findIndexById(featureId);
    if (currentIndex < 0) return false;
    const targetIndex = Math.max(0, Math.min(entries.length - 1, newIndex | 0));
    if (currentIndex === targetIndex) return true;
    const [movedItem] = entries.splice(currentIndex, 1);
    entries.splice(targetIndex, 0, movedItem);
    emitRecipeChange('moveFeature', String(featureId));
    return true;
  }

  const setFeatureEnabled = (id, on) => mutateFeature(id, 'setFeatureEnabled', (e) => { e.feature.enabled = Boolean(on); e.pass.syncActiveState(null); });
  const setFeatureInterrupt = (id, brk) => mutateFeature(id, 'setFeatureInterrupt', (e) => { e.feature.interrupt = Boolean(brk); });
  const setFeatureFrameInterval = (id, iv) => mutateFeature(id, 'setFeatureFrameInterval', (e) => { e.feature.frameInterval = Math.max(0, Math.min(60, Math.trunc(Number(iv) || 0))); });
  const updateFeatureParams = (id, patch = {}) => mutateFeature(id, 'updateFeatureParams', (e) => { Object.assign(e.feature.params, patch); });

  function clearAllInterrupts() {
    let changed = false;
    for (const entry of entries) if (entry.feature.interrupt) { entry.feature.interrupt = false; changed = true; }
    if (changed) emitRecipeChange('clearAllInterrupts');
    return changed;
  }

  const registerCallback = (k, h) => { const key = String(k || '').trim(); if (!key) return false; runtimeServices.callbacks[key] = h; return true; };
  const unregisterCallback = (k) => delete runtimeServices.callbacks[String(k || '').trim()];
  const registerTrackRenderer = (t, fn) => { const key = String(t || '').trim(); if (!key || typeof fn !== 'function') return false; runtimeServices.trackRenderers[key] = fn; return true; };

  /** 每帧主调度入口：严格按有序 Pass 列表单向执行并记录逐 Pass 耗时。 */
  function executeFrame({
    encoder = null,
    glContext = null,
    backend: frameBackend = backend,
    width = 0,
    height = 0,
    sceneId = '',
    cameraTag = '',
    isEditor = false,
    traceCommands = false,
    frameData = {},
    gpuTimingsByPassId = null,
  } = {}) {
    if (disposed || !pipelineEnabled) {
      lastTimings = [];
      return { executedCount: 0, interruptedAtId: null, timings: [], cmdStats: commandBuffer.getStats() };
    }
    lastBackend = frameBackend;
    if (width > 0 && height > 0) targetBlackboard.ensureTargets(width, height, device);
    commandBuffer.beginFrame({ encoder, glContext, backend: frameBackend, trace: traceCommands });

    const sceneChanged = Boolean(sceneId) && sceneId !== lastSceneId;
    if (sceneChanged) lastSceneId = sceneId;

    const frameContext = {
      ...frameData,
      encoder: encoder ?? frameData?.encoder ?? null,
      glContext: glContext ?? frameData?.glContext ?? null,
      backend: frameBackend,
      frameIndex: frameCounter,
      width: width || targetBlackboard.width,
      height: height || targetBlackboard.height,
      sceneId,
      cameraTag,
      isEditor,
      blackboard: targetBlackboard,
      services: runtimeServices,
      isFirstPass: true,
    };

    pipelineHooks.emitBeforeFrame(frameContext, commandBuffer);

    const timings = [];
    let executedCount = 0;
    lastInterruptedId = null;
    const readTimestampMs = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();

    for (let index = 0; index < entries.length; index += 1) {
      const { feature, pass } = entries[index];
      pass.syncActiveState(frameContext);
      if (sceneChanged) pass.onSceneChanged(frameContext);

      const guardCheck = pass.canExecute(frameContext);
      const stageMeta = {
        stage: feature.stage, stageName: feature.stageName,
        queueRange: feature.params?.queueRange || null, transparentMode: feature.params?.transparentMode || null,
      };
      if (!guardCheck.ok) {
        timings.push({
          id: feature.id, type: feature.type, label: feature.label, ...stageMeta,
          enabled: feature.enabled, interrupt: feature.interrupt,
          status: 'skipped', reason: guardCheck.reason, cpuMs: 0, gpuMs: 0,
        });
        continue;
      }

      pipelineHooks.emitBeforePass({ feature, ctx: frameContext, cmd: commandBuffer });
      const startMs = readTimestampMs();
      pass.onExecute(frameContext, commandBuffer);
      const cpuMs = Number(Math.max(0, readTimestampMs() - startMs).toFixed(3));
      const gpuMs = Number(gpuTimingsByPassId?.[feature.id] ?? 0);
      frameContext.isFirstPass = false;
      executedCount += 1;

      pipelineHooks.emitAfterPass({ feature, ctx: frameContext, cmd: commandBuffer, cpuMs, gpuMs });
      timings.push({
        id: feature.id, type: feature.type, label: feature.label, ...stageMeta,
        enabled: feature.enabled, interrupt: feature.interrupt,
        status: feature.interrupt ? 'interrupted' : 'executed',
        reason: '', cpuMs, gpuMs,
      });

      if (feature.interrupt) {
        lastInterruptedId = feature.id;
        break;
      }
    }

    frameCounter += 1;
    lastTimings = timings;
    const frameResult = { executedCount, interruptedAtId: lastInterruptedId, timings, cmdStats: commandBuffer.getStats() };
    pipelineHooks.emitAfterFrame(frameContext, commandBuffer, frameResult);
    return frameResult;
  }

  function exportPipelineRecipe() {
    return serializePipelineRecipe(entries, pipelineEnabled);
  }

  return {
    blackboard: targetBlackboard,
    commandBuffer,
    loadPipelineRecipe,
    exportPipelineRecipe,
    addFeature,
    insertFeatureBefore,
    insertFeatureAfter,
    insertFeatureAtStage,
    listFeaturesByStage,
    sortFeaturesByStage,
    removeFeature,
    moveFeature,
    setFeatureEnabled,
    setFeatureInterrupt,
    clearAllInterrupts,
    setFeatureFrameInterval,
    updateFeatureParams,
    registerCallback,
    unregisterCallback,
    registerTrackRenderer,
    onBeforeFrame: pipelineHooks.onBeforeFrame,
    onAfterFrame: pipelineHooks.onAfterFrame,
    onBeforePass: pipelineHooks.onBeforePass,
    onAfterPass: pipelineHooks.onAfterPass,
    addPassHook: pipelineHooks.addPassHook,
    getStartupReport: () => buildPipelineStartupReport({
      entries,
      backend: lastBackend,
      enabled: pipelineEnabled,
      frameCount: frameCounter,
      blackboard: targetBlackboard,
      hookCounts: pipelineHooks.getHookCounts(),
    }),
    getFeature: (featureId) => entries.find((entry) => entry.feature.id === String(featureId))?.feature || null,
    listFeatures: () => entries.map((entry) => ({ ...entry.feature })),
    setEnabled: (flag) => { pipelineEnabled = Boolean(flag); },
    get isEnabled() { return pipelineEnabled; },
    get frameCount() { return frameCounter; },
    get lastInterruptedId() { return lastInterruptedId; },
    getPassTimings: () => lastTimings.map((item) => ({ ...item })),
    executeFrame,
    onChange(listener) {
      if (typeof listener === 'function') changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        entries[index].pass.onDestroy();
      }
      entries.length = 0;
      changeListeners.clear();
      pipelineHooks.clearAll();
      if (!blackboard) targetBlackboard.dispose();
    },
  };
}

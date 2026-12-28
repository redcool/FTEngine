// FtRenderPipelineControl.js — FTEngine SFC 统一数据驱动渲染流程主控器（严格 KISS 单一职责 · <=340L）。
// 零 Three.js / 零 DOM 依赖、WebGPU & WebGL2 双端统一：
//   - 专职有序 JSON Pass 列表调度、动态重排、热开关、单步断点调试（interrupt）与分帧执行；
//   - 回调钩子与首帧诊断委托给独立零件 FtPipelineHooks.js，保持主循环极致清晰。

import { createFtRenderTargetBlackboard } from './FtRenderTargetBlackboard.js';
import { createFtCommandBuffer } from './FtCommandBuffer.js';
import { normalizeFtRenderFeature } from './FtRenderPassRegistry.js';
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

  function findIndexById(featureId) {
    const key = String(featureId);
    return entries.findIndex((entry) => entry.feature.id === key);
  }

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
    const boundedIndex = Math.max(0, Math.min(entries.length, insertIndex | 0));
    entries.splice(boundedIndex, 0, entry);
    emitRecipeChange('addFeature', entry.feature.id);
    return entry.feature;
  }

  function insertFeatureBefore(anchorId, rawFeature) {
    const index = findIndexById(anchorId);
    return addFeature(rawFeature, index >= 0 ? index : entries.length);
  }

  function insertFeatureAfter(anchorId, rawFeature) {
    const index = findIndexById(anchorId);
    return addFeature(rawFeature, index >= 0 ? index + 1 : entries.length);
  }

  function removeFeature(featureId) {
    return mutateFeature(featureId, 'removeFeature', (entry, index) => {
      entries.splice(index, 1);
      entry.pass.onDestroy();
    });
  }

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

  const setFeatureEnabled = (featureId, isEnabled) => mutateFeature(featureId, 'setFeatureEnabled', (entry) => {
    entry.feature.enabled = Boolean(isEnabled);
    entry.pass.syncActiveState(null);
  });

  const setFeatureInterrupt = (featureId, isInterrupted) => mutateFeature(featureId, 'setFeatureInterrupt', (entry) => {
    entry.feature.interrupt = Boolean(isInterrupted);
  });

  const setFeatureFrameInterval = (featureId, interval) => mutateFeature(featureId, 'setFeatureFrameInterval', (entry) => {
    entry.feature.frameInterval = Math.max(0, Math.min(60, Math.trunc(Number(interval) || 0)));
  });

  const updateFeatureParams = (featureId, patch = {}) => mutateFeature(featureId, 'updateFeatureParams', (entry) => {
    Object.assign(entry.feature.params, patch);
  });

  /** 清除全部 Pass 上的单步断点标志（供 FrameDebugger 退出调试时一键恢复全速渲染）。 */
  function clearAllInterrupts() {
    let changed = false;
    for (const entry of entries) {
      if (entry.feature.interrupt) { entry.feature.interrupt = false; changed = true; }
    }
    if (changed) emitRecipeChange('clearAllInterrupts');
    return changed;
  }

  function registerCallback(callbackKey, handler) {
    const key = String(callbackKey || '').trim();
    if (!key) return false;
    runtimeServices.callbacks[key] = handler;
    return true;
  }

  function unregisterCallback(callbackKey) {
    return delete runtimeServices.callbacks[String(callbackKey || '').trim()];
  }

  function registerTrackRenderer(trackName, renderFn) {
    const key = String(trackName || '').trim();
    if (!key || typeof renderFn !== 'function') return false;
    runtimeServices.trackRenderers[key] = renderFn;
    return true;
  }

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
      if (!guardCheck.ok) {
        timings.push({
          id: feature.id, type: feature.type, label: feature.label,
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
        id: feature.id, type: feature.type, label: feature.label,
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

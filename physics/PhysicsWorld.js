// PhysicsWorld.js — FTEngine 正式统一物理世界门面编排器（<=210L · 决策 #185 瘦身拆分自 816L · 零 DOM/Three · 100% API 零回归）。
// 职责：统一编排 PhysicsWorldSpatialStore（动静双宽相）、PhysicsWorldSceneQueries（查询与 CCD）、子系统步进、±100m 原点漂移与可选 Rapier 插件热插拔。

import { createUnifiedSceneSpatialIndex } from '../core/scene-spatial/UnifiedSceneSpatialIndex.js';
import {
  createCollisionLayerMatrix,
  createFixedTimestepClock,
  createPhysicsMaterialRegistry,
} from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { createPhysicsWorldSpatialStore, sanitizeFinite } from './PhysicsWorldSpatialStore.js';
import { createPhysicsWorldSceneQueries } from './PhysicsWorldSceneQueries.js';

/** 校验外部可选 Rapier WASM 插件是否满足最小契约。 */
export function validateRapierPluginAdapter(plugin) {
  const errors = [];
  if (!plugin || typeof plugin !== 'object') {
    return { valid: false, errors: ['Rapier 插件必须是非空对象'] };
  }
  if (typeof plugin.name !== 'string' || !plugin.name.trim()) {
    errors.push('Rapier 插件缺少非空字符串 name');
  }
  for (const fnName of ['raycast', 'applyOriginShift', 'dispose']) {
    if (typeof plugin[fnName] !== 'function') {
      errors.push(`Rapier 插件缺少必须方法 ${fnName}()`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/** 创建 FTEngine 正式统一物理世界（合流 UnifiedSceneSpatialIndex 动静双宽相，零重复 8m 网格）。 */
export function createPhysicsWorld(options = {}) {
  const ownsSpatialIndex = !options.spatialIndex;
  const spatialIndex = options.spatialIndex || createUnifiedSceneSpatialIndex(options.spatialIndexOptions || {});
  const layerMatrix = options.layerMatrix || createCollisionLayerMatrix(options.layerMatrixOptions);
  const materialRegistry = options.materialRegistry || createPhysicsMaterialRegistry();
  const clock = options.clock || createFixedTimestepClock(options.clockOptions);

  const subsystems = new Map();
  let rapierPlugin = null;
  let disposed = false;
  let totalOriginShiftX = 0, totalOriginShiftY = 0, totalOriginShiftZ = 0;

  function ensureNotDisposed() {
    if (disposed) throw new Error('PhysicsWorld 已销毁，不可继续调用');
  }

  const store = createPhysicsWorldSpatialStore({ spatialIndex, ownsSpatialIndex, ensureNotDisposed });
  const queries = createPhysicsWorldSceneQueries({
    store, materialRegistry, getRapierPlugin: () => rapierPlugin, ensureNotDisposed,
  });

  function attachRapierPlugin(plugin) {
    ensureNotDisposed();
    const check = validateRapierPluginAdapter(plugin);
    if (!check.valid) throw new Error(`非法 Rapier 插件：${check.errors.join('；')}`);
    rapierPlugin = plugin;
    return { attached: true, backend: `rapier:${plugin.name}` };
  }

  function detachRapierPlugin() {
    if (rapierPlugin && typeof rapierPlugin.dispose === 'function') rapierPlugin.dispose();
    rapierPlugin = null;
    return { detached: true, backend: 'pure-js-unified-spatial' };
  }

  if (options.rapierPlugin) attachRapierPlugin(options.rapierPlugin);

  function registerSubsystem(name, instance, regOptions = {}) {
    ensureNotDisposed();
    if (typeof name !== 'string' || !name.trim()) throw new Error('registerSubsystem 需要非空字符串 name');
    if (!instance || typeof instance !== 'object') throw new Error(`registerSubsystem(${name}) 需要非空子系统对象`);
    const cleanName = name.trim();
    const entry = { name: cleanName, instance, owned: Boolean(regOptions.owned), order: sanitizeFinite(regOptions.order, subsystems.size) };
    subsystems.set(cleanName, entry);
    return entry;
  }

  function unregisterSubsystem(name) {
    ensureNotDisposed();
    return subsystems.delete(name);
  }

  function stepFixed(frameDeltaSeconds, onFixedStep = null) {
    ensureNotDisposed();
    return clock.step(frameDeltaSeconds, onFixedStep);
  }

  /** 固定步长统一编排所有已注册物理子系统（力场 -> 弹道/粒子/布料/柔体 -> 关节/物理动画）。 */
  function stepAll(frameDeltaSeconds, stepOptions = {}) {
    ensureNotDisposed();
    const ordered = Array.from(subsystems.values()).sort((a, b) => a.order - b.order);
    const lastSubsystemResult = {};
    const clockResult = clock.step(frameDeltaSeconds, (fixedDt, stepIndex) => {
      const stepContext = { ...stepOptions, fixedDt, stepIndex };
      for (let i = 0; i < ordered.length; i += 1) {
        const { name, instance } = ordered[i];
        if (typeof instance.step === 'function') lastSubsystemResult[name] = instance.step(fixedDt, stepContext);
        else if (typeof instance.update === 'function') lastSubsystemResult[name] = instance.update(fixedDt, stepContext);
      }
      if (rapierPlugin && typeof rapierPlugin.step === 'function') {
        lastSubsystemResult.__plugin = rapierPlugin.step(fixedDt);
      }
      if (typeof stepOptions.onFixedStep === 'function') {
        stepOptions.onFixedStep(fixedDt, stepIndex, lastSubsystemResult);
      }
    });
    return { ...clockResult, subsystemCount: ordered.length, subsystems: lastSubsystemResult };
  }

  /** ±100m 大世界原点漂移同步（TLAS + BLAS + 动态 3 层网格 + 插件 + 全部已注册子系统零误差）。 */
  function applyOriginShift(dx, dy, dz) {
    ensureNotDisposed();
    const ox = sanitizeFinite(dx, 0), oy = sanitizeFinite(dy, 0), oz = sanitizeFinite(dz, 0);
    if (ox === 0 && oy === 0 && oz === 0) return;
    totalOriginShiftX += ox; totalOriginShiftY += oy; totalOriginShiftZ += oz;
    store.applyOriginShiftToBodies(ox, oy, oz);
    if (rapierPlugin) rapierPlugin.applyOriginShift(ox, oy, oz);
    for (const entry of subsystems.values()) {
      if (typeof entry.instance.applyOriginShift === 'function') entry.instance.applyOriginShift(ox, oy, oz);
    }
  }

  function getStats() {
    const sp = store.getSpatialStats();
    return {
      backend: rapierPlugin ? `rapier:${rapierPlugin.name}` : 'pure-js-unified-spatial',
      broadphaseMode: 'UnifiedSceneSpatialIndex(TLAS_FlatBVH+MultiScaleGrid_4m_16m_64m)',
      broadphase: { mode: 'UnifiedSceneSpatialIndex', activeCellCount: sp.staticCount + sp.dynamicCount },
      legacyDuplicateGridRetired: true,
      ...sp,
      registeredSubsystems: Array.from(subsystems.keys()),
      totalOriginShift: [totalOriginShiftX, totalOriginShiftY, totalOriginShiftZ],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    detachRapierPlugin();
    store.disposeStore();
    for (const entry of subsystems.values()) {
      if (entry.owned && typeof entry.instance.dispose === 'function') entry.instance.dispose();
    }
    subsystems.clear();
    disposed = true;
  }

  return {
    spatialIndex, layerMatrix, materialRegistry, clock,
    attachRapierPlugin, detachRapierPlugin,
    attachPlugin: attachRapierPlugin, detachPlugin: detachRapierPlugin, getAttachedPlugin: () => rapierPlugin,
    registerSubsystem, unregisterSubsystem, getSubsystem: (name) => subsystems.get(name)?.instance || null,
    addStaticCollider: store.addStaticCollider, addStaticTriangleMesh: store.addStaticTriangleMesh,
    getStaticCollider: (id) => store.staticColliders.get(id) || null,
    listStaticColliders: () => Array.from(store.staticColliders.values()),
    removeStaticCollider: store.removeStaticCollider,
    addDynamicBody: store.addDynamicBody,
    listDynamicBodies: () => Array.from(store.dynamicBodies.values()),
    removeDynamicBody: store.removeDynamicBody,
    ...queries,
    stepFixed, stepAll, applyOriginShift, getStats, getDiagnostics: getStats, dispose,
  };
}

// 向后兼容别名：无缝承接既有 W4 physics-kit/createPhysicsWorldAdapter 调用。
export function createPhysicsWorldAdapter(options = {}) { return createPhysicsWorld(options); }

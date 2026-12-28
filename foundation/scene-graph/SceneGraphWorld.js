// SceneGraphWorld.js — FTCommonTools/scene-graph 场景图世界调度器（根节点管理 + 一键 FP64 原点漂移 + 零 GC 生命周期步进）。
// 核心铁律：
//   1. applyOriginShift(dx, dy, dz) 仅平移根节点（parent === null），全子树自动零误差漂移（<= 1e-6m），杜绝双倍偏移；
//   2. 稳态步进复用预分配活跃组件数组（_activeComponentsBuffer），1,000 帧严格 0 新数组/对象分配；
//   3. 100% 零 DOM、零 Three.js 硬绑定，Node 无头单测与 Worker 环境开箱可用。

import { GameObject } from './GameObject.js';
import { TransformSoAStore } from './TransformSoAStore.js';
import { FtEcsStorage } from './FtEcsComponentPool.js';
import { matchGameplayTag } from './FtComponentSchema.js';

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 场景图世界：托管根节点树、按 ID/Name/Tag 查询、根节点 FP64 原点漂移与 Unity 标准帧生命周期调度。
 */
export class SceneGraphWorld {
  constructor(options = {}) {
    this.worldName = String(options.worldName || 'FtSceneGraphWorld');
    this._transformStore = options.transformStore instanceof TransformSoAStore
      ? options.transformStore
      : new TransformSoAStore({ initialCapacity: options.initialTransformCapacity || 64 });
    this._ecs = new FtEcsStorage({
      transformStore: this._transformStore,
      initialEntityCapacity: Math.max(128, (options.initialTransformCapacity || 64) * 2),
    });
    this._rootObjects = [];
    this._objectsById = new Map();
    this._objectsByEntityId = new Map();
    this._activeComponentsBuffer = [];
    this._componentCacheDirty = true;
    this._originShiftEpoch = 0;
    this._originShiftTotal = new Float64Array([0, 0, 0]);
    this._fixedSteps = 0;
    this._updateFrames = 0;
    this._lateUpdateFrames = 0;
    this._isEditMode = Boolean(options.isEditMode);
    this._subsystems = new Map();
    this._subsystemOrder = [];
    this._scriptErrors = [];
    this._maxScriptErrors = Math.max(10, Number(options.maxScriptErrors) || 200);
    this._maxErrorsBeforeDisable = Math.max(1, Number(options.maxErrorsBeforeDisable) || 3);
    this._errorListeners = new Set();
    this._disposed = false;
  }

  get rootObjects() { return this._rootObjects; }
  get transformStore() { return this._transformStore; }
  get ecs() { return this._ecs; }
  get objectCount() { return this._objectsById.size; }
  get originShiftEpoch() { return this._originShiftEpoch; }
  get originShiftTotal() { return this._originShiftTotal; }
  get isEditMode() { return this._isEditMode; }
  get isDisposed() { return this._disposed; }

  setEditMode(flag) {
    const next = Boolean(flag);
    if (next !== this._isEditMode) {
      this._isEditMode = next;
      this._componentCacheDirty = true;
    }
    return this;
  }

  /** 注册世界级单例服务（WorldSubsystem），销毁世界时按注册逆序自动调用 dispose()。 */
  registerSubsystem(key, service) {
    const k = String(key || '').trim();
    if (!k) throw new Error('SceneGraphWorld.registerSubsystem: key 不能为空');
    if (!this._subsystems.has(k)) this._subsystemOrder.push(k);
    this._subsystems.set(k, service);
    return service;
  }

  getSubsystem(key) { return this._subsystems.get(String(key || '')) || null; }
  hasSubsystem(key) { return this._subsystems.has(String(key || '')); }

  unregisterSubsystem(key) {
    const k = String(key || '');
    if (!this._subsystems.has(k)) return false;
    this._subsystems.delete(k);
    const idx = this._subsystemOrder.indexOf(k);
    if (idx >= 0) this._subsystemOrder.splice(idx, 1);
    return true;
  }

  onScriptError(listener) {
    if (typeof listener !== 'function') return () => {};
    this._errorListeners.add(listener);
    return () => this._errorListeners.delete(listener);
  }

  getScriptErrors() { return this._scriptErrors.slice(); }
  clearScriptErrors() { this._scriptErrors.length = 0; }
  listAllGameObjects() { return [...this._objectsById.values()]; }

  _markComponentCacheDirty() {
    this._componentCacheDirty = true;
  }

  _registerSubtree(go) {
    if (!go || go.isDestroyed) return;
    if (go.transform.soaStore !== this._transformStore) {
      go.transform._bindStore(this._transformStore);
    }
    if (!this._objectsById.has(go.id)) {
      this._objectsById.set(go.id, go);
    }
    this._objectsByEntityId.set(go.entityId, go);
    this._ecs.markTransform(go.entityId, true);
    go._world = this;
    for (let i = 0; i < go.components.length; i += 1) {
      go.components[i]._bindToEcs?.(this._ecs, go.entityId);
    }
    const children = go.transform.children;
    for (let i = 0; i < children.length; i += 1) {
      if (children[i].gameObject) this._registerSubtree(children[i].gameObject);
    }
    this._componentCacheDirty = true;
  }

  _onGameObjectParentChanged(go, _oldParent, newParent) {
    if (!go || go.isDestroyed) return;
    if (!this._objectsById.has(go.id)) this._registerSubtree(go);
    const rootIdx = this._rootObjects.indexOf(go);
    if (newParent === null) {
      if (rootIdx < 0) this._rootObjects.push(go);
    } else if (rootIdx >= 0) {
      this._rootObjects.splice(rootIdx, 1);
    }
    this._componentCacheDirty = true;
  }

  _onGameObjectDestroyed(go) {
    const rootIdx = this._rootObjects.indexOf(go);
    if (rootIdx >= 0) this._rootObjects.splice(rootIdx, 1);
    this._objectsById.delete(go.id);
    if (this._objectsByEntityId.get(go.entityId) === go) {
      this._objectsByEntityId.delete(go.entityId);
    }
    this._ecs.freeEntity(go.entityId);
    this._componentCacheDirty = true;
  }

  createGameObject(options = {}) {
    if (this._disposed) throw new Error('SceneGraphWorld 已销毁');
    const go = new GameObject({ ...options, transformStore: this._transformStore });
    const parentTarget = options.parent || null;
    this.addGameObject(go, parentTarget, options.worldPositionStays === true);
    return go;
  }

  flushTransforms() {
    if (this._disposed) return 0;
    return this._transformStore.updateWorldMatrices();
  }

  addGameObject(gameObject, parent = null, worldPositionStays = false) {
    if (this._disposed) throw new Error('SceneGraphWorld 已销毁');
    if (!(gameObject instanceof GameObject)) {
      throw new Error('addGameObject 需要传入 GameObject 实例');
    }
    this._registerSubtree(gameObject);
    if (parent) {
      const parentGo = parent instanceof GameObject ? parent : parent.gameObject;
      if (parentGo && !this._objectsById.has(parentGo.id)) {
        this.addGameObject(parentGo, null, false);
      }
      gameObject.transform.setParent(parent, worldPositionStays);
    } else if (!gameObject.transform.parent && this._rootObjects.indexOf(gameObject) < 0) {
      this._rootObjects.push(gameObject);
    }
    gameObject._recomputeHierarchyActive();
    this._componentCacheDirty = true;
    return gameObject;
  }

  removeGameObject(gameObjectOrId) {
    const go = typeof gameObjectOrId === 'string' ? this._objectsById.get(gameObjectOrId) : gameObjectOrId;
    if (!go) return false;
    go.destroy();
    return true;
  }

  findById(id) {
    return this._objectsById.get(String(id || '')) || null;
  }

  findByEntityId(entityId) {
    return this._objectsByEntityId.get(entityId) || null;
  }

  findByName(name) {
    const target = String(name || '');
    for (const go of this._objectsById.values()) {
      if (!go.isDestroyed && go.name === target) return go;
    }
    return null;
  }

  findByTag(tag, out = []) {
    out.length = 0;
    const target = String(tag || '');
    for (const go of this._objectsById.values()) {
      if (!go.isDestroyed && go.tag === target) out.push(go);
    }
    return out;
  }

  /** 分层 GameplayTags 前缀查询（如 'Unit.Enemy' 同时匹配 'Unit.Enemy.Boss'）。 */
  findGameObjectsByTag(tagPrefix, out = []) {
    out.length = 0;
    const q = String(tagPrefix || '').trim();
    if (!q) return out;
    for (const go of this._objectsById.values()) {
      if (!go.isDestroyed && matchGameplayTag(go._tags, q)) out.push(go);
    }
    return out;
  }

  /**
   * 根节点一键 FP64 原点漂移：仅平移 parent === null 的根节点，整棵父子链自动零误差平移（杜绝双倍偏移）。
   */
  applyOriginShift(dx, dy, dz) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    for (let i = 0; i < this._rootObjects.length; i += 1) {
      const root = this._rootObjects[i];
      if (!root.isDestroyed && root.transform.parent === null) {
        root.transform.applyOriginShift(sx, sy, sz);
      }
    }
    this._originShiftEpoch += 1;
    this._originShiftTotal[0] += sx;
    this._originShiftTotal[1] += sy;
    this._originShiftTotal[2] += sz;
    return this._originShiftEpoch;
  }

  _rebuildActiveComponentCache() {
    if (!this._componentCacheDirty) return;
    const buf = this._activeComponentsBuffer;
    buf.length = 0;
    const editOnly = this._isEditMode;
    const visit = (go) => {
      if (!go || go.isDestroyed || !go.activeInHierarchy) return;
      const comps = go.components;
      for (let i = 0; i < comps.length; i += 1) {
        const c = comps[i];
        if (c.isActiveAndEnabled && (!editOnly || c.runInEditMode === true)) buf.push(c);
      }
      const children = go.transform.children;
      for (let i = 0; i < children.length; i += 1) {
        if (children[i].gameObject) visit(children[i].gameObject);
      }
    };
    for (let i = 0; i < this._rootObjects.length; i += 1) {
      visit(this._rootObjects[i]);
    }
    if (buf.length > 1) {
      buf.sort((a, b) => (Number(a.executionOrder) || 0) - (Number(b.executionOrder) || 0));
    }
    this._componentCacheDirty = false;
  }

  _recordScriptError(comp, hook, err) {
    const diag = {
      scriptId: comp?.componentType || 'UnknownScript',
      gameObjectId: comp?.gameObject?.id || '',
      hook,
      message: String(err?.message || err),
      timestamp: Date.now(),
    };
    this._scriptErrors.push(diag);
    if (this._scriptErrors.length > this._maxScriptErrors) {
      this._scriptErrors.splice(0, this._scriptErrors.length - this._maxScriptErrors);
    }
    if (comp) {
      comp._errorCount = (comp._errorCount || 0) + 1;
      comp._lastError = diag;
      if (comp._errorCount >= this._maxErrorsBeforeDisable && typeof comp.setEnabled === 'function') {
        comp.setEnabled(false);
        this._componentCacheDirty = true;
      }
    }
    for (const fn of this._errorListeners) {
      try { fn(diag); } catch (cbErr) { console.debug?.('[SceneGraphWorld] errorListener:', cbErr?.message || cbErr); }
    }
  }

  flushPendingStarts() {
    this._rebuildActiveComponentCache();
    const buf = this._activeComponentsBuffer;
    let startedCount = 0;
    for (let i = 0; i < buf.length; i += 1) {
      const comp = buf[i];
      try {
        if (comp._invokeStartIfNeeded()) startedCount += 1;
      } catch (err) {
        this._recordScriptError(comp, 'start', err);
      }
    }
    return startedCount;
  }

  stepFixed(fixedDeltaSeconds) {
    if (this._disposed) return;
    const fdt = Math.max(0, sanitizeFinite(fixedDeltaSeconds, 1 / 60));
    this.flushPendingStarts();
    const buf = this._activeComponentsBuffer;
    for (let i = 0; i < buf.length; i += 1) {
      const comp = buf[i];
      if (comp.isActiveAndEnabled && typeof comp.fixedUpdate === 'function') {
        try { comp.fixedUpdate(fdt); } catch (err) { this._recordScriptError(comp, 'fixedUpdate', err); }
      }
    }
    this._fixedSteps += 1;
  }

  stepUpdate(deltaSeconds) {
    if (this._disposed) return;
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    this.flushPendingStarts();
    const buf = this._activeComponentsBuffer;
    for (let i = 0; i < buf.length; i += 1) {
      const comp = buf[i];
      if (!comp.isActiveAndEnabled) continue;
      if (typeof comp._stepTimers === 'function') {
        try { comp._stepTimers(dt); } catch (err) { this._recordScriptError(comp, 'timer', err); }
      }
      if (comp.isActiveAndEnabled && typeof comp.update === 'function') {
        try { comp.update(dt); } catch (err) { this._recordScriptError(comp, 'update', err); }
      }
    }
    this._updateFrames += 1;
  }

  stepLateUpdate(deltaSeconds) {
    if (this._disposed) return;
    const dt = Math.max(0, sanitizeFinite(deltaSeconds, 1 / 60));
    this._rebuildActiveComponentCache();
    const buf = this._activeComponentsBuffer;
    for (let i = 0; i < buf.length; i += 1) {
      const comp = buf[i];
      if (comp.isActiveAndEnabled && typeof comp.lateUpdate === 'function') {
        try { comp.lateUpdate(dt); } catch (err) { this._recordScriptError(comp, 'lateUpdate', err); }
      }
    }
    this._lateUpdateFrames += 1;
  }

  getStats() {
    this._rebuildActiveComponentCache();
    return {
      worldName: this.worldName,
      rootCount: this._rootObjects.length,
      objectCount: this._objectsById.size,
      activeComponentCount: this._activeComponentsBuffer.length,
      subsystemCount: this._subsystems.size,
      scriptErrorCount: this._scriptErrors.length,
      isEditMode: this._isEditMode,
      originShiftEpoch: this._originShiftEpoch,
      fixedSteps: this._fixedSteps,
      updateFrames: this._updateFrames,
      lateUpdateFrames: this._lateUpdateFrames,
      disposed: this._disposed,
    };
  }

  dispose() {
    if (this._disposed) return;
    while (this._rootObjects.length > 0) {
      this._rootObjects[this._rootObjects.length - 1].destroy();
    }
    for (let i = this._subsystemOrder.length - 1; i >= 0; i -= 1) {
      const svc = this._subsystems.get(this._subsystemOrder[i]);
      try { svc?.dispose?.(); } catch (err) { console.debug?.('[SceneGraphWorld] subsystem.dispose:', err?.message || err); }
    }
    this._subsystems.clear();
    this._subsystemOrder.length = 0;
    this._errorListeners.clear();
    this._scriptErrors.length = 0;
    this._objectsById.clear();
    this._objectsByEntityId.clear();
    this._activeComponentsBuffer.length = 0;
    this._ecs.clear();
    this._transformStore.clear();
    this._disposed = true;
  }
}

export function createSceneGraphWorld(options = {}) {
  return new SceneGraphWorld(options);
}

export { SceneGraphWorld as FtSceneGraphWorld, createSceneGraphWorld as createFtSceneGraphWorld };

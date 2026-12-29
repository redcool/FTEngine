// FtScriptBehavior.js — Unity MonoBehaviour × UE 安全隔离脚本基类（生命周期 + executionOrder + 托管定时器 + 异常隔离 + 热替换保态 + SoA 透明双向同步，L0 <=340L）。

import { Component } from './Component.js';
import {
  FT_FIELD_TYPES,
  cloneFieldValue,
  isForbiddenPropertyKey,
  parseStrictFiniteNumber,
  validateFieldValue,
} from './FtComponentSchema.js';

export { Component as FtComponent };

/**
 * 可组合脚本行为基类：
 * 1. 完整继承 Component 8 阶段生命周期（awake → onEnable → start → fixedUpdate → update → lateUpdate → onDisable → onDestroy）；
 * 2. 内置 executionOrder 确定性执行序、runInEditMode、requireComponents 与托管定时器（onDisable/onDestroy 自动清理零泄漏）；
 * 3. 数据状态严格收口于 this.props，支持运行期热替换脚本类同时 100% 保留序列化字段状态。
 */
export class FtScriptBehavior extends Component {
  static componentType = 'FtScriptBehavior';
  static schema = null;
  static executionOrder = 0;
  static runInEditMode = false;
  static requireComponents = Object.freeze([]);

  constructor(config = {}) {
    super(config);
    const ctor = this.constructor;
    const orderParsed = parseStrictFiniteNumber(config?.executionOrder ?? ctor?.schema?.executionOrder ?? ctor?.executionOrder);
    this.executionOrder = orderParsed.ok ? orderParsed.value : 0;
    this.runInEditMode = Boolean(config?.runInEditMode ?? ctor?.schema?.runInEditMode ?? ctor?.runInEditMode);
    this.requireComponents = Array.isArray(config?.requireComponents)
      ? [...config.requireComponents]
      : (Array.isArray(ctor?.schema?.requireComponents)
        ? [...ctor.schema.requireComponents]
        : (Array.isArray(ctor?.requireComponents) ? [...ctor.requireComponents] : []));
    this._schema = config?.schema || ctor?.schema || null;
    this._propsStore = {};
    this.props = this._propsStore;
    const initProps = config?.props && typeof config.props === 'object' ? config.props : {};
    for (const [k, v] of Object.entries(initProps)) {
      if (!isForbiddenPropertyKey(k)) this._propsStore[k] = cloneFieldValue(v);
    }
    if (this._schema?.fields?.enabled?.type === FT_FIELD_TYPES.BOOLEAN) {
      if (config?.enabled !== undefined && initProps.enabled === undefined) {
        this._propsStore.enabled = Boolean(this._enabled);
      } else if (typeof this._propsStore.enabled === 'boolean') {
        this._enabled = this._propsStore.enabled;
      }
    }
    this._ecsStorage = null;
    this._ecsPool = null;
    this._ecsEntityId = -1;
    this._soaAccessorsInstalled = false;
    this._timers = [];
    this._nextTimerId = 1;
    this._errorCount = 0;
    this._lastError = null;
  }

  get schema() { return this._schema; }
  get ecsPool() { return this._ecsPool; }
  get ecsEntityId() { return this._ecsEntityId; }
  get isSoaBacked() { return Boolean(this._ecsPool && this._ecsEntityId >= 0); }

  _readLiveProp(fieldName) {
    if (isForbiddenPropertyKey(fieldName)) return undefined;
    if (!this._ecsPool || this._ecsEntityId < 0) return this._propsStore[fieldName];
    const spec = this._schema?.fields?.[fieldName];
    if (!spec) return this._propsStore[fieldName];
    const liveVal = this._ecsPool.getField(this._ecsEntityId, fieldName);
    if (liveVal === undefined) return this._propsStore[fieldName];
    const cached = this._propsStore[fieldName];
    if (spec.type === FT_FIELD_TYPES.NUMBER && typeof cached === 'number' && Object.is(liveVal, Math.fround(cached))) {
      return cached;
    }
    if ((spec.type === FT_FIELD_TYPES.VEC2 || spec.type === FT_FIELD_TYPES.VEC3) && Array.isArray(cached) && Array.isArray(liveVal) && cached.length === liveVal.length) {
      let allMatch = true;
      for (let i = 0; i < cached.length; i += 1) {
        if (!Object.is(liveVal[i], Math.fround(Number(cached[i]) || 0))) { allMatch = false; break; }
      }
      if (allMatch) return cached;
    }
    this._propsStore[fieldName] = liveVal;
    return liveVal;
  }

  setEnabled(nextEnabled) {
    const flag = Boolean(nextEnabled);
    super.setEnabled(flag);
    if (!this._isDestroyed && this._schema?.fields?.enabled?.type === FT_FIELD_TYPES.BOOLEAN) {
      if (this._readLiveProp('enabled') !== flag) this._writeLiveProp('enabled', flag);
    }
    return this;
  }

  _writeLiveProp(fieldName, value) {
    const cloned = cloneFieldValue(value);
    this._propsStore[fieldName] = cloned;
    if (this._ecsPool && this._ecsEntityId >= 0 && this._schema?.fields?.[fieldName]) {
      this._ecsPool.setField(this._ecsEntityId, fieldName, cloned);
    }
    if (fieldName === 'enabled' && this._schema?.fields?.enabled?.type === FT_FIELD_TYPES.BOOLEAN && Boolean(cloned) !== this._enabled) {
      super.setEnabled(Boolean(cloned));
    }
    return cloned;
  }

  _installSoaPropAccessors() {
    if (this._soaAccessorsInstalled || !this._schema?.fields) return;
    this._soaAccessorsInstalled = true;
    const proxyObj = {};
    for (const key of Object.keys(this._schema.fields)) {
      if (isForbiddenPropertyKey(key)) continue;
      Object.defineProperty(proxyObj, key, {
        enumerable: true,
        configurable: true,
        get: () => this._readLiveProp(key),
        set: (val) => { this._writeLiveProp(key, val); },
      });
    }
    this.props = proxyObj;
  }

  /** @internal 当组件所在 GameObject 绑定至 SceneGraphWorld 时，将 storage==='soa' 组件透明接入底层扁平池。 */
  _bindToEcs(ecsStorage, entityId) {
    if (this._isDestroyed || !ecsStorage || !this._schema || this._schema.storage !== 'soa') return false;
    if (!Number.isInteger(entityId) || entityId < 0) return false;
    if (this._ecsStorage === ecsStorage && this._ecsEntityId === entityId && this._ecsPool?.has(entityId)) return true;
    if (this._ecsStorage) this._unbindFromEcs();
    const pool = ecsStorage.getOrCreatePool(this._schema);
    ecsStorage.allocate(this.componentType, entityId, this._propsStore, this._schema);
    this._ecsStorage = ecsStorage;
    this._ecsPool = pool;
    this._ecsEntityId = entityId;
    this._installSoaPropAccessors();
    return true;
  }

  /** @internal 解绑并归还底层 SoA 槽位（若同对象上无其他同类型活组件占用则立即 O(1) swap-remove）。 */
  _unbindFromEcs() {
    if (!this._ecsStorage || !this._ecsPool || this._ecsEntityId < 0) return false;
    const prevStorage = this._ecsStorage;
    const prevEntityId = this._ecsEntityId;
    if (this._schema?.fields) {
      for (const k of Object.keys(this._schema.fields)) this._propsStore[k] = this._readLiveProp(k);
    }
    this._ecsStorage = null;
    this._ecsPool = null;
    this._ecsEntityId = -1;
    const go = this._gameObject;
    const stillOwned = go && !go.isDestroyed && go.components.some((c) => c !== this && !c.isDestroyed && c.componentType === this.componentType && c._ecsEntityId === prevEntityId);
    if (!stillOwned) prevStorage.free(this.componentType, prevEntityId);
    return true;
  }

  _attachToGameObject(gameObject) {
    if (this._schema?.storage === 'soa' && gameObject?._world?.ecs) {
      this._bindToEcs(gameObject._world.ecs, gameObject.entityId);
    }
    super._attachToGameObject(gameObject);
  }

  get activeTimerCount() {
    let n = 0;
    for (let i = 0; i < this._timers.length; i += 1) {
      if (!this._timers[i].cancelled) n += 1;
    }
    return n;
  }

  get errorCount() { return this._errorCount; }
  get lastError() { return this._lastError; }

  getProp(fieldName) {
    if (isForbiddenPropertyKey(fieldName)) return undefined;
    return this._readLiveProp(fieldName);
  }

  setProp(fieldName, value, schema = null) {
    if (isForbiddenPropertyKey(fieldName)) {
      throw new Error(`FtScriptBehavior.setProp: 禁止非法键名 "${String(fieldName)}"`);
    }
    const effSchema = schema || this._schema;
    let nextVal = cloneFieldValue(value);
    if (effSchema?.fields?.[fieldName]) {
      const check = validateFieldValue(effSchema.fields[fieldName], value);
      if (!check.ok) throw new Error(check.message);
      nextVal = check.value;
    }
    const prevVal = this._readLiveProp(fieldName);
    this._writeLiveProp(fieldName, nextVal);
    if (!this._soaAccessorsInstalled) this.props[fieldName] = this._propsStore[fieldName];
    if (typeof this.onPropertyChanged === 'function') {
      this.onPropertyChanged(fieldName, nextVal, prevVal);
    }
    return nextVal;
  }

  /** 注册托管定时器：onDisable / onDestroy 时自动清理，绝不产生销毁后幽灵回调。 */
  scheduleTimer(delaySec, callback, { repeat = false } = {}) {
    if (this._isDestroyed || typeof callback !== 'function') return 0;
    const p = parseStrictFiniteNumber(delaySec);
    const interval = p.ok && p.value > 0 ? p.value : 0.001;
    const id = this._nextTimerId++;
    this._timers.push({ id, remaining: interval, interval, repeat: Boolean(repeat), callback, cancelled: false });
    return id;
  }

  cancelTimer(timerId) {
    for (let i = 0; i < this._timers.length; i += 1) {
      if (this._timers[i].id === timerId && !this._timers[i].cancelled) {
        this._timers[i].cancelled = true;
        return true;
      }
    }
    return false;
  }

  cancelAllTimers() {
    for (let i = 0; i < this._timers.length; i += 1) this._timers[i].cancelled = true;
    this._timers.length = 0;
  }

  /** @internal 由 SceneGraphWorld.stepUpdate 零分配步进，外部无需手动调用。 */
  _stepTimers(dt) {
    if (this._timers.length === 0 || dt <= 0) return;
    let writeIdx = 0;
    const snapLen = this._timers.length;
    for (let i = 0; i < snapLen; i += 1) {
      const t = this._timers[i];
      if (t.cancelled) continue;
      t.remaining -= dt;
      if (t.remaining <= 0) {
        if (t.repeat) {
          t.remaining += t.interval;
          if (t.remaining <= 0) t.remaining = t.interval;
        } else {
          t.cancelled = true;
        }
        t.callback.call(this);
      }
      if (!t.cancelled) this._timers[writeIdx++] = t;
    }
    // 保留回调期间新追加的定时器
    for (let i = snapLen; i < this._timers.length; i += 1) {
      if (!this._timers[i].cancelled) this._timers[writeIdx++] = this._timers[i];
    }
    this._timers.length = writeIdx;
  }

  /** @internal 覆写以在禁用时自动取消所有托管定时器。 */
  _syncActiveEnabledState() {
    const wasActive = this._isEnabledActive;
    super._syncActiveEnabledState();
    if (wasActive && !this._isEnabledActive) this.cancelAllTimers();
  }

  /** @internal 覆写以在销毁前自动清理全部定时器并释放底层 SoA 槽位。 */
  _destroyInternal() {
    this.cancelAllTimers();
    super._destroyInternal();
    this._unbindFromEcs();
  }

  serializeProps(schema = null) {
    const out = {};
    const effSchema = schema || this._schema;
    if (effSchema?.fields) {
      for (const [k, spec] of Object.entries(effSchema.fields)) {
        const hasVal = Object.prototype.hasOwnProperty.call(this._propsStore, k) || this.isSoaBacked;
        const val = hasVal ? this._readLiveProp(k) : spec.default;
        out[k] = cloneFieldValue(val === undefined ? spec.default : val);
      }
      return out;
    }
    for (const [k, v] of Object.entries(this._propsStore)) {
      if (!isForbiddenPropertyKey(k)) out[k] = cloneFieldValue(v);
    }
    return out;
  }

  applySerializedProps(rawProps = {}, schema = null) {
    if (!rawProps || typeof rawProps !== 'object') return;
    for (const [k, v] of Object.entries(rawProps)) {
      if (isForbiddenPropertyKey(k)) continue;
      this.setProp(k, v, schema);
    }
  }

  onPropertyChanged(_fieldName, _nextValue, _prevValue) {}
}

/**
 * 运行期脚本逻辑热替换（保留全部序列化字段状态）：
 * 遍历 world 中所有指定 componentType 的脚本实例，保存 props/enabled → 销毁旧逻辑 → 实例化新类并灌回状态。
 */
export function hotSwapScriptClass(world, componentType, NextScriptClass, { registry = null } = {}) {
  const type = String(componentType || NextScriptClass?.componentType || '').trim();
  if (!world || !type || typeof NextScriptClass !== 'function') {
    throw new Error('hotSwapScriptClass: 需要有效的 world、componentType 与 NextScriptClass');
  }
  const schema = registry?.getSchema?.(type) || NextScriptClass.schema || null;
  const swappedIds = [];

  for (const go of world.listAllGameObjects()) {
    const comps = go.components;
    for (let i = 0; i < comps.length; i += 1) {
      const oldComp = comps[i];
      if (!oldComp || oldComp.isDestroyed || oldComp.componentType !== type) continue;
      const savedEnabled = oldComp.enabled;
      const savedProps = typeof oldComp.serializeProps === 'function'
        ? oldComp.serializeProps(schema)
        : cloneFieldValue(oldComp.props || {});

      oldComp._destroyInternal();
      const nextComp = new NextScriptClass({
        componentType: type,
        enabled: savedEnabled,
        props: savedProps,
        schema,
        executionOrder: schema?.executionOrder ?? NextScriptClass.executionOrder,
        runInEditMode: schema?.runInEditMode ?? NextScriptClass.runInEditMode,
      });
      comps[i] = nextComp;
      nextComp._attachToGameObject(go);
      swappedIds.push(go.id);
    }
  }
  if (swappedIds.length > 0 && typeof world._markComponentCacheDirty === 'function') {
    world._markComponentCacheDirty();
  }
  return { componentType: type, swappedCount: swappedIds.length, gameObjectIds: swappedIds };
}

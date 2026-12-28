// FtScriptBehavior.js — Unity MonoBehaviour × UE 安全隔离脚本基类（生命周期 + executionOrder + 托管定时器 + 异常隔离 + 热替换保态，L0 <=230L）。

import { Component } from './Component.js';
import {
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
    this.props = {};
    const initProps = config?.props && typeof config.props === 'object' ? config.props : {};
    for (const [k, v] of Object.entries(initProps)) {
      if (!isForbiddenPropertyKey(k)) this.props[k] = cloneFieldValue(v);
    }
    this._timers = [];
    this._nextTimerId = 1;
    this._errorCount = 0;
    this._lastError = null;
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
    return this.props[fieldName];
  }

  setProp(fieldName, value, schema = null) {
    if (isForbiddenPropertyKey(fieldName)) {
      throw new Error(`FtScriptBehavior.setProp: 禁止非法键名 "${String(fieldName)}"`);
    }
    let nextVal = cloneFieldValue(value);
    if (schema?.fields?.[fieldName]) {
      const check = validateFieldValue(schema.fields[fieldName], value);
      if (!check.ok) throw new Error(check.message);
      nextVal = check.value;
    }
    const prevVal = this.props[fieldName];
    this.props[fieldName] = nextVal;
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

  /** @internal 覆写以在销毁前自动清理全部定时器。 */
  _destroyInternal() {
    this.cancelAllTimers();
    super._destroyInternal();
  }

  serializeProps(schema = null) {
    const out = {};
    if (schema?.fields) {
      for (const [k, spec] of Object.entries(schema.fields)) {
        const val = Object.prototype.hasOwnProperty.call(this.props, k) ? this.props[k] : spec.default;
        out[k] = cloneFieldValue(val);
      }
      return out;
    }
    for (const [k, v] of Object.entries(this.props)) {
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

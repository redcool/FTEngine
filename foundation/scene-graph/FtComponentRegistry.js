// FtComponentRegistry.js — 组件/脚本 UProperty 反射注册中心（内置基础组件 + 自定义脚本注册 + requireComponents 自动补挂 + 热替换入口，L0 <=240L）。

import { Component } from './Component.js';
import {
  FT_FIELD_TYPES,
  cloneFieldValue,
  defineComponentSchema,
  validateComponentProps,
} from './FtComponentSchema.js';
import { FtScriptBehavior, hotSwapScriptClass } from './FtScriptBehavior.js';

/** 内置数据驱动标准组件 Schema 清单（供编辑器与 AI Agent 开箱即用）。 */
export const BUILTIN_COMPONENT_SCHEMAS = Object.freeze([
  defineComponentSchema({
    type: 'FtMeshRenderer',
    label: 'Mesh Renderer',
    category: 'Rendering',
    storage: 'soa',
    description: '标准网格与 PBR 材质渲染组件。',
    fields: {
      assetUrl: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Mesh Asset', default: null },
      materialId: { type: FT_FIELD_TYPES.NUMBER, label: 'Material ID', default: 0, min: 0, max: 64, step: 1 },
      color: { type: FT_FIELD_TYPES.COLOR, label: 'Base Color', default: '#d4a373' },
      roughness: { type: FT_FIELD_TYPES.NUMBER, label: 'Roughness', default: 0.65, min: 0.02, max: 1.0, step: 0.01 },
      metallic: { type: FT_FIELD_TYPES.NUMBER, label: 'Metallic', default: 0.05, min: 0.0, max: 1.0, step: 0.01 },
      castShadow: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Cast Shadow', default: true },
    },
  }),
  defineComponentSchema({
    type: 'FtRenderTrackBridgeComponent',
    label: 'Render Track Bridge',
    category: 'Rendering',
    storage: 'soa',
    description: '将数千至数十万级群怪/植被/静态群桥接至 FT-VM / FT-Instance / FT-StaticBatch 四轨管线。',
    fields: {
      track: { type: FT_FIELD_TYPES.ENUM, label: 'Render Track', options: ['auto', 'ft_vm', 'ft_instance', 'ft_static_batch', 'single_object'], default: 'auto' },
      assetRef: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Batch Asset', default: null },
      instanceCount: { type: FT_FIELD_TYPES.NUMBER, label: 'Instance Count', default: 1, min: 1, max: 500000, step: 1 },
      cullingMask: { type: FT_FIELD_TYPES.NUMBER, label: 'Culling Mask', default: 4294967295, min: 0, max: 4294967295, step: 1 },
    },
  }),
  defineComponentSchema({
    type: 'FtLightComponent',
    label: 'Light',
    category: 'Lighting',
    storage: 'soa',
    description: '场景点光/聚光/方向光数据组件。',
    fields: {
      lightType: { type: FT_FIELD_TYPES.ENUM, label: 'Light Type', options: ['point', 'spot', 'directional'], default: 'point' },
      color: { type: FT_FIELD_TYPES.COLOR, label: 'Color', default: '#ffdfa8' },
      intensity: { type: FT_FIELD_TYPES.NUMBER, label: 'Intensity', default: 8.0, min: 0, max: 100, step: 0.5 },
      radius: { type: FT_FIELD_TYPES.NUMBER, label: 'Radius (m)', default: 20, min: 0.5, max: 200, step: 0.5 },
      castShadow: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Cast Shadow', default: false },
    },
  }),
  defineComponentSchema({
    type: 'FtCameraComponent',
    label: 'Camera',
    category: 'Camera',
    storage: 'soa',
    description: '多相机栈节点数据组件。',
    fields: {
      projection: { type: FT_FIELD_TYPES.ENUM, label: 'Projection', options: ['perspective', 'orthographic'], default: 'perspective' },
      fovDeg: { type: FT_FIELD_TYPES.NUMBER, label: 'FOV (°)', default: 56, min: 15, max: 120, step: 1 },
      near: { type: FT_FIELD_TYPES.NUMBER, label: 'Near', default: 0.1, min: 0.01, max: 100, step: 0.05 },
      far: { type: FT_FIELD_TYPES.NUMBER, label: 'Far', default: 2000, min: 1, max: 50000, step: 10 },
      depth: { type: FT_FIELD_TYPES.NUMBER, label: 'Stack Depth', default: 0, min: -100, max: 100, step: 1 },
    },
  }),
  defineComponentSchema({
    type: 'FtAudioSource',
    label: 'Audio Source',
    category: 'Audio',
    storage: 'soa',
    description: '3D 空间音效源组件。',
    fields: {
      clipRef: { type: FT_FIELD_TYPES.ASSET_REF, label: 'Audio Clip', default: null },
      volume: { type: FT_FIELD_TYPES.NUMBER, label: 'Volume', default: 0.8, min: 0, max: 1, step: 0.05 },
      loop: { type: FT_FIELD_TYPES.BOOLEAN, label: 'Loop', default: false },
      spatialRange: { type: FT_FIELD_TYPES.NUMBER, label: 'Range (m)', default: 30, min: 1, max: 300, step: 1 },
    },
  }),
]);

/** 纯数据组件默认宿主（无需手写子类即可挂载到 FtGameObject 上）。 */
export class FtDataComponent extends FtScriptBehavior {
  constructor(config = {}) {
    super(config);
  }
}

/** 创建组件与脚本反射注册中心。 */
export function createFtComponentRegistry({ registerBuiltins = true } = {}) {
  const entries = new Map();

  function register(typeOrCtorOrSchema, ctorOrOpts = null) {
    let type = '';
    let ctor = FtDataComponent;
    let rawSchema = null;

    if (typeof typeOrCtorOrSchema === 'function') {
      ctor = typeOrCtorOrSchema;
      rawSchema = ctor.schema || {
        type: ctor.componentType || ctor.name,
        executionOrder: ctor.executionOrder,
        runInEditMode: ctor.runInEditMode,
        requireComponents: ctor.requireComponents,
        fields: {},
      };
      type = rawSchema.type || ctor.componentType || ctor.name;
    } else if (typeof typeOrCtorOrSchema === 'string') {
      type = typeOrCtorOrSchema.trim();
      if (typeof ctorOrOpts === 'function') {
        ctor = ctorOrOpts;
        rawSchema = ctor.schema || { type, executionOrder: ctor.executionOrder, runInEditMode: ctor.runInEditMode, requireComponents: ctor.requireComponents, fields: {} };
      } else if (ctorOrOpts && typeof ctorOrOpts === 'object') {
        ctor = typeof ctorOrOpts.ctor === 'function' ? ctorOrOpts.ctor : FtDataComponent;
        rawSchema = ctorOrOpts.schema ? { ...ctorOrOpts.schema, type } : { ...ctorOrOpts, type };
      } else {
        rawSchema = { type, fields: {} };
      }
    } else if (typeOrCtorOrSchema && typeof typeOrCtorOrSchema === 'object') {
      rawSchema = typeOrCtorOrSchema;
      type = String(rawSchema.type || '').trim();
      if (typeof ctorOrOpts === 'function') ctor = ctorOrOpts;
    }

    const schema = defineComponentSchema({ ...rawSchema, type });
    const record = { type: schema.type, ctor, schema };
    entries.set(schema.type, record);
    return record;
  }

  function unregister(type) { return entries.delete(String(type || '')); }
  function has(type) { return entries.has(String(type || '')); }
  function get(type) { return entries.get(String(type || '')) || null; }
  function getSchema(type) { return entries.get(String(type || ''))?.schema || null; }

  function listSchemas({ category = '' } = {}) {
    const cat = String(category || '').trim();
    const out = [];
    for (const rec of entries.values()) {
      if (!cat || rec.schema.category === cat) out.push(rec.schema);
    }
    return out;
  }

  function instantiate(type, rawProps = {}, { enabled = true, ignoreReadonly = false } = {}) {
    const rec = entries.get(String(type || ''));
    if (!rec) {
      return {
        ok: false,
        code: 'UNKNOWN_COMPONENT_TYPE',
        message: `未注册的组件类型 "${type}"`,
        allowedValues: [...entries.keys()],
      };
    }
    const check = validateComponentProps(rec.schema, rawProps, { partial: false, ignoreReadonly });
    if (!check.ok) return { ok: false, code: check.errors[0].code, message: check.errors[0].message, errors: check.errors };
    const Ctor = rec.ctor;
    const comp = Ctor.prototype instanceof Component || Ctor === Component
      ? new Ctor({
        componentType: rec.type,
        enabled,
        props: check.props,
        schema: rec.schema,
        executionOrder: rec.schema.executionOrder,
        runInEditMode: rec.schema.runInEditMode,
        requireComponents: rec.schema.requireComponents,
      })
      : new FtDataComponent({ componentType: rec.type, enabled, props: check.props, schema: rec.schema });
    return { ok: true, component: comp, clampedFields: check.clampedFields, schema: rec.schema };
  }

  /** 自动解析并补挂 requireComponents 前置依赖组件（内置环路防重入）。 */
  function ensureRequiredComponents(gameObject, type, visited = new Set()) {
    const schema = getSchema(type);
    if (!schema || !gameObject || visited.has(type)) return [];
    visited.add(type);
    const added = [];
    for (let i = 0; i < schema.requireComponents.length; i += 1) {
      const reqType = schema.requireComponents[i];
      if (gameObject.getComponent(reqType)) continue;
      added.push(...ensureRequiredComponents(gameObject, reqType, visited));
      const res = instantiate(reqType, {}, { ignoreReadonly: true });
      if (res.ok) {
        gameObject.addComponent(res.component);
        added.push(res.component);
      }
    }
    return added;
  }

  function serializeComponent(comp) {
    const schema = getSchema(comp.componentType);
    const props = typeof comp.serializeProps === 'function'
      ? comp.serializeProps(schema)
      : cloneFieldValue(comp.props || {});
    return { type: comp.componentType, enabled: Boolean(comp.enabled), props };
  }

  function hotSwapClass(type, NextClass, world = null) {
    const key = String(type || NextClass?.componentType || '').trim();
    const prev = entries.get(key);
    const nextSchema = NextClass?.schema ? defineComponentSchema({ ...NextClass.schema, type: key }) : (prev?.schema || defineComponentSchema({ type: key, fields: {} }));
    entries.set(key, { type: key, ctor: NextClass, schema: nextSchema });
    if (world) return hotSwapScriptClass(world, key, NextClass, { registry: api });
    return { componentType: key, swappedCount: 0, gameObjectIds: [] };
  }

  const api = {
    register,
    unregister,
    has,
    get,
    getSchema,
    listSchemas,
    instantiate,
    ensureRequiredComponents,
    serializeComponent,
    hotSwapClass,
  };

  if (registerBuiltins) {
    for (let i = 0; i < BUILTIN_COMPONENT_SCHEMAS.length; i += 1) {
      register(BUILTIN_COMPONENT_SCHEMAS[i], FtDataComponent);
    }
  }
  return api;
}

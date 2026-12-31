// FtRenderPassRegistry.js — SFC Feature 配方契约、Pass 生命周期基类与类型注册中心（对应 SRPFeature + SRPPass，L0 foundation/render-pipeline · <=175L）。
// 零 Three.js / 零 DOM 依赖：
//   - Feature = 纯 JSON 可序列化节点配置（id / type / label / enabled / interrupt / frameInterval / backends / cameraTag / params）；
//   - Pass    = 无耦合执行体（onEnable / onDisable / onDestroy / onSceneChanged / canExecute / onExecute）；
//   - Registry = 按 type 字符串动态实例化 Pass（完全支持业务项目注册自定义游戏专属 Pass）。

import {
  normalizeRenderStage, getRenderStageName, inferFeatureRenderStage,
  normalizeQueueRange, resolveTransparentMode,
} from './FtRenderStageAndQueue.js';

export const FT_PASS_BACKENDS = Object.freeze({
  WEBGPU: 'webgpu',
  WEBGL2: 'webgl2',
  BOTH: Object.freeze(['webgpu', 'webgl2']),
});

/** 归一化单个 SFC Feature JSON 节点，补全阶段锚点、RenderQueue、默认 WBOIT 与安全缺省字段（100% 兼容旧配方）。 */
export function normalizeFtRenderFeature(raw = {}, fallbackIndex = 0) {
  const id = String(raw.id || `${raw.type || 'pass'}_${fallbackIndex}`).trim();
  const type = String(raw.type || '').trim();
  if (!type) throw new Error(`FtRenderFeature("${id}"): missing non-empty "type"`);
  const rawBackends = Array.isArray(raw.backends) && raw.backends.length > 0 ? raw.backends : FT_PASS_BACKENDS.BOTH;
  const stage = normalizeRenderStage(raw.stage !== undefined ? raw.stage : inferFeatureRenderStage(raw));
  const stageOrder = Number.isFinite(Number(raw.stageOrder)) ? Number(raw.stageOrder) : fallbackIndex;
  const params = raw.params && typeof raw.params === 'object' ? { ...raw.params } : {};
  if (raw.queueRange !== undefined && params.queueRange === undefined) params.queueRange = raw.queueRange;
  if (params.queueRange !== undefined || (type === 'draw_objects' && params.queue !== undefined)) {
    params.queueRange = normalizeQueueRange(params.queueRange ?? params.queue);
  }
  if (type === 'draw_objects' && params.queueRange) {
    const resolvedTMode = resolveTransparentMode(params.transparentMode ?? raw.transparentMode, params.queueRange);
    if (resolvedTMode) params.transparentMode = resolvedTMode;
  }
  return {
    id,
    type,
    label: String(raw.label || id),
    stage,
    stageName: getRenderStageName(stage),
    stageOrder,
    enabled: raw.enabled !== false,
    interrupt: Boolean(raw.interrupt),
    frameInterval: Math.max(0, Math.min(60, Math.trunc(Number(raw.frameInterval) || 0))),
    backends: rawBackends.map((b) => String(b).toLowerCase()),
    cameraTag: raw.cameraTag ? String(raw.cameraTag) : '',
    editorOnly: Boolean(raw.editorOnly),
    params,
  };
}

/**
 * 校验并包装 Pass 实现，自动补全 SFC 标准生命周期钩子与通用 canExecute 守卫（enabled / backend / frameInterval / cameraTag / editorOnly）。
 */
export function createFtSfcPassWrapper(feature, impl = {}) {
  if (!impl || typeof impl.onExecute !== 'function') {
    throw new TypeError(`FtSfcPass("${feature.id}" / ${feature.type}): missing onExecute(ctx, cmd)`);
  }

  let enabledState = false;
  let destroyed = false;

  function canExecute(ctx) {
    if (destroyed || !feature.enabled) return { ok: false, reason: 'disabled' };
    const backend = String(ctx?.backend || 'webgpu').toLowerCase();
    if (!feature.backends.includes(backend)) return { ok: false, reason: `backend_${backend}_unsupported` };
    if (feature.editorOnly && !ctx?.isEditor) return { ok: false, reason: 'editor_only' };
    if (feature.cameraTag && ctx?.cameraTag && ctx.cameraTag !== feature.cameraTag) {
      return { ok: false, reason: 'camera_tag_mismatch' };
    }
    if (feature.frameInterval > 1 && ((ctx?.frameIndex | 0) % feature.frameInterval) !== 0) {
      return { ok: false, reason: 'frame_interval_skip' };
    }
    if (typeof impl.canExecute === 'function' && !impl.canExecute(ctx, feature)) {
      return { ok: false, reason: 'custom_predicate' };
    }
    return { ok: true, reason: '' };
  }

  function syncActiveState(ctx) {
    const want = Boolean(feature.enabled) && !destroyed;
    if (want === enabledState) return;
    enabledState = want;
    if (want) impl.onEnable?.(ctx, feature);
    else impl.onDisable?.(ctx, feature);
  }

  return {
    feature,
    passType: impl.passType || 'compute',
    canExecute,
    syncActiveState,
    onSceneChanged: (ctx) => impl.onSceneChanged?.(ctx, feature),
    onExecute: (ctx, cmd) => impl.onExecute(ctx, cmd, feature),
    onDestroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (enabledState) {
        enabledState = false;
        impl.onDisable?.(null, feature);
      }
      impl.onDestroy?.(feature);
    },
    get isDestroyed() { return destroyed; },
  };
}

/** 创建 SFC Pass 类型工厂注册表（支持引擎内置 Pass + 项目自定义 Pass 插件扩展）。 */
export function createFtRenderPassRegistry() {
  const factories = new Map();

  function registerPassType(typeName, factoryFn, meta = null) {
    const key = String(typeName || '').trim();
    if (!key) throw new Error('FtRenderPassRegistry.registerPassType: missing typeName');
    if (typeof factoryFn !== 'function') throw new TypeError(`FtRenderPassRegistry("${key}"): factoryFn must be a function`);
    factories.set(key, { factoryFn, meta: meta ? { ...meta } : {} });
    return true;
  }

  function createPassInstance(feature, services = null) {
    const rec = factories.get(feature.type);
    if (!rec) throw new Error(`FtRenderPassRegistry: unregistered pass type "${feature.type}" (feature id="${feature.id}")`);
    const impl = rec.factoryFn(feature, services);
    return createFtSfcPassWrapper(feature, impl);
  }

  return {
    registerPassType,
    unregisterPassType: (typeName) => factories.delete(String(typeName || '')),
    hasPassType: (typeName) => factories.has(String(typeName || '')),
    listPassTypes: () => [...factories.keys()],
    getPassTypeMeta: (typeName) => factories.get(String(typeName || ''))?.meta || null,
    createPassInstance,
  };
}

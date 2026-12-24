// RenderPipelineContracts.js — FTEngine L3 渲染引擎统一契约与可扩展工具策略注册表（架构 + 独立零件 + 工具/接口串联，FTEngine v0.9.3.0 · <=185L）。
// 聚合四大可插拔渲染工具契约，业务层与引擎内部一律面向接口编程、按需一行互换或扩展实现：
//   1. IRenderPass + RenderGraphScheduler（L0→L6 单向数据流编排器，兼容 WebGPU / WebGL2 双轨）
//   2. ISpatialCuller + SpatialCullerRegistry（直通 @ft/common/spatial-index：FlatBVH / Hash3DSpace / CullingGroup / HybridScene / 自定义）
//   3. IRenderTrack + RenderTrackRegistry（可插拔几何渲染轨策略注册表：VirtualMesh / FT-Instance / CDLOD-VDM / SingleObject / 自定义）
//   4. MaterialArrayRegistry & FrameBudgetGovernor（直通 @ft/common/virtual-mesh 强校验材质表与纯函数闭环调速器）

export {
  SPATIAL_CULLER_TYPES,
  assertValidSpatialCuller,
  registerSpatialCuller,
  createSpatialCuller,
  listSpatialCullers,
  createBoundingSphereCullingGroup,
} from '@ft/common/spatial-index/index.js';

export {
  VM_FB_OFFSET,
  VM_GRAPH_STAGES,
  createFrameBudgetGovernor,
  createRenderTargetGenerationPool,
  createMaterialArrayRegistry,
  createVirtualMeshRenderGraph,
  assertValidVirtualMeshPass,
} from '@ft/common/virtual-mesh/index.js';

export const RENDER_GRAPH_STAGES = Object.freeze({
  PREPASS: 10,
  CULL: 20,
  SHADOW: 30,
  OPAQUE: 40,
  TRANSPARENT: 50,
  POST: 60,
  PRESENT: 70,
});

/** 校验任意引擎渲染通道零件是否满足 IRenderPass 契约。 */
export function assertValidRenderPass(pass) {
  if (!pass || typeof pass !== 'object') throw new TypeError('IRenderPass: must be an object');
  if (!pass.name || typeof pass.name !== 'string') throw new TypeError('IRenderPass: missing string "name"');
  if (typeof pass.execute !== 'function') throw new TypeError(`IRenderPass(${pass.name}): missing execute(frameContext)`);
  return pass;
}

/**
 * 创建引擎级通用单向数据流渲染图编排器（WebGPU / WebGL2 通用，0 DOM 依赖，100% 独立可单测）。
 */
export function createRenderGraphScheduler() {
  const passes = [];
  const byName = new Map();
  let seq = 0;
  let dirty = false;
  let frameCount = 0;
  let disposed = false;

  function addPass(spec) {
    assertValidRenderPass(spec);
    if (byName.has(spec.name)) throw new Error(`RenderGraphScheduler: duplicate pass "${spec.name}"`);
    const node = {
      name: spec.name,
      stage: Number.isFinite(spec.stage) ? spec.stage : RENDER_GRAPH_STAGES.OPAQUE,
      order: seq++,
      enabled: spec.enabled !== false,
      isActive: typeof spec.isActive === 'function' ? spec.isActive : null,
      execute: spec.execute,
      dispose: typeof spec.dispose === 'function' ? spec.dispose : null,
      runCount: 0,
    };
    passes.push(node);
    byName.set(node.name, node);
    dirty = true;
    return node;
  }

  function removePass(name) {
    const node = byName.get(String(name));
    if (!node) return false;
    byName.delete(node.name);
    const idx = passes.indexOf(node);
    if (idx >= 0) passes.splice(idx, 1);
    node.dispose?.();
    return true;
  }

  function ensureSorted() {
    if (!dirty) return;
    passes.sort((a, b) => (a.stage - b.stage) || (a.order - b.order));
    dirty = false;
  }

  function setPassEnabled(name, flag) {
    const node = byName.get(String(name));
    if (!node) return false;
    node.enabled = Boolean(flag);
    return true;
  }

  function isPassEnabled(name) {
    return Boolean(byName.get(String(name))?.enabled);
  }

  function executeFrame(frameContext = {}) {
    if (disposed) return { executed: 0, order: [] };
    ensureSorted();
    const order = [];
    for (let i = 0; i < passes.length; i += 1) {
      const p = passes[i];
      if (!p.enabled) continue;
      if (p.isActive && !p.isActive(frameContext)) continue;
      p.execute(frameContext);
      p.runCount += 1;
      order.push(p.name);
    }
    frameCount += 1;
    return { executed: order.length, order };
  }

  function getPassSummary() {
    ensureSorted();
    return passes.map((p) => ({ name: p.name, stage: p.stage, enabled: p.enabled, runCount: p.runCount }));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    ensureSorted();
    for (let i = passes.length - 1; i >= 0; i -= 1) passes[i].dispose?.();
    passes.length = 0;
    byName.clear();
  }

  return {
    addPass,
    removePass,
    setPassEnabled,
    isPassEnabled,
    executeFrame,
    getPassSummary,
    get passCount() { return passes.length; },
    get frameCount() { return frameCount; },
    dispose,
  };
}

// =========================================================================
// 可插拔渲染轨道策略注册表（IRenderTrack: update / applyOriginShift / getStats / dispose）
// =========================================================================
const TRACK_REQUIRED = Object.freeze(['update', 'applyOriginShift', 'getStats', 'dispose']);
const renderTrackRegistry = new Map();

export function assertValidRenderTrack(track, label = 'IRenderTrack') {
  if (!track || typeof track !== 'object') throw new TypeError(`${label}: must be an object`);
  for (let i = 0; i < TRACK_REQUIRED.length; i += 1) {
    if (typeof track[TRACK_REQUIRED[i]] !== 'function') {
      throw new TypeError(`${label}: missing required method "${TRACK_REQUIRED[i]}()"`);
    }
  }
  return track;
}

/** 注册自定义渲染轨道（如 MeshShader / RayTracing / 自定义地形批处理），一行并入引擎渲染调度生态！ */
export function registerRenderTrack(trackName, factoryFn) {
  const key = String(trackName || '').trim().toLowerCase();
  if (!key || typeof factoryFn !== 'function') {
    throw new TypeError('registerRenderTrack(trackName, factoryFn) requires valid name and function');
  }
  renderTrackRegistry.set(key, factoryFn);
  return key;
}

export function createRenderTrack(trackName, options = {}) {
  const key = String(trackName || '').trim().toLowerCase();
  const factory = renderTrackRegistry.get(key);
  if (!factory) {
    throw new Error(`Unknown render track "${trackName}". Registered: ${Array.from(renderTrackRegistry.keys()).join(', ')}`);
  }
  return assertValidRenderTrack(factory(options), `RenderTrack(${key})`);
}

export function listRenderTracks() {
  return Array.from(renderTrackRegistry.keys());
}

// FtGraphicsBootstrap.js — 游戏项目 1 行装配 FTEngine 全套数据驱动图形管线的极简启动门面（L0 foundation/render-pipeline · <=155L）。
// 零 Three.js / 零 DOM 强依赖：
//   - 一次调用同时装配 FtConfigRegistry（6 份 JSON 数据驱动）+ FtQualitySettings（5 档画质）+ FtRenderPipelineControl（统一 SFC 调度与回调钩子）；
//   - 项目侧只需传入自定义 JSON 管线配方、trackRenderers、callbacks 或 passHooks，即可彻底以数据驱动方式定制整帧渲染流程。

import { createFtConfigRegistry } from '../config-system/index.js';
import { createFtQualitySettings } from '../quality-settings/index.js';
import { createFtRenderPassRegistry } from './FtRenderPassRegistry.js';
import { registerBuiltinSfcPasses } from './FtBuiltinSfcPasses.js';
import { createFtRenderPipelineControl } from './FtRenderPipelineControl.js';

/**
 * 1 行初始化 FTEngine 数据驱动图形运行时（对标 Unity URP Asset 统一装配入口）。
 */
export function createFtGraphicsBootstrap({
  backend = 'webgpu',
  device = null,
  recipe = null,
  defaultRecipe = null,
  configRegistry = null,
  projectConfigs = null,
  qualityLevel = null,
  callbacks = null,
  trackRenderers = null,
  passHooks = null,
  customPassTypes = null,
  existingPipeline = null,
} = {}) {
  const cfg = configRegistry || createFtConfigRegistry();
  if (projectConfigs && typeof projectConfigs === 'object') {
    for (const [domain, data] of Object.entries(projectConfigs)) {
      if (cfg.domains.includes(domain)) cfg.loadProjectDomain(domain, data);
    }
  }

  const quality = createFtQualitySettings({
    initialLevel: qualityLevel,
    configRegistry: cfg,
  });

  const passRegistry = registerBuiltinSfcPasses(createFtRenderPassRegistry());
  if (customPassTypes && typeof customPassTypes === 'object') {
    for (const [typeName, factory] of Object.entries(customPassTypes)) {
      if (typeof factory === 'function') passRegistry.registerPassType(typeName, factory);
    }
  }

  const activeRecipe = recipe || defaultRecipe || [];
  const features = Array.isArray(activeRecipe) ? activeRecipe : (activeRecipe?.features || []);
  const pipeline = existingPipeline || createFtRenderPipelineControl({
    passRegistry,
    features,
    backend,
    device,
    services: {
      callbacks: callbacks || {},
      trackRenderers: trackRenderers || {},
    },
  });

  if (existingPipeline) {
    if (callbacks && typeof callbacks === 'object') {
      for (const [k, fn] of Object.entries(callbacks)) pipeline.registerCallback(k, fn);
    }
    if (trackRenderers && typeof trackRenderers === 'object') {
      for (const [k, fn] of Object.entries(trackRenderers)) pipeline.registerTrackRenderer(k, fn);
    }
  }

  const hookUnsubs = [];
  if (passHooks && typeof passHooks === 'object') {
    for (const [passId, hooks] of Object.entries(passHooks)) {
      if (hooks && typeof hooks === 'object') {
        hookUnsubs.push(pipeline.addPassHook(passId, hooks));
      }
    }
  }

  /** 按 URL 异步加载项目覆盖配置 JSON（可选附带 render-pipeline.json 覆盖整帧 SFC 管线顺序）。 */
  async function loadProjectRuntimeFromHttp({
    configBaseUrl = null,
    pipelineRecipeUrl = null,
    fetchImpl = globalThis.fetch,
  } = {}) {
    let configRes = null;
    if (configBaseUrl) {
      configRes = await cfg.loadProjectConfigsFromHttp(configBaseUrl, { fetchImpl });
    }
    let pipelineLoaded = false;
    if (pipelineRecipeUrl && typeof fetchImpl === 'function') {
      const resp = await fetchImpl(pipelineRecipeUrl);
      if (resp?.ok) {
        const json = await resp.json();
        pipeline.loadPipelineRecipe(json);
        pipelineLoaded = true;
      }
    }
    return { configRes, pipelineLoaded };
  }

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const unsub of hookUnsubs) unsub();
    hookUnsubs.length = 0;
    quality.dispose();
    if (!existingPipeline) pipeline.dispose();
  }

  return {
    configRegistry: cfg,
    qualitySettings: quality,
    passRegistry,
    pipeline,
    blackboard: pipeline.blackboard,
    loadProjectRuntimeFromHttp,
    loadRecipe: (r) => pipeline.loadPipelineRecipe(r),
    exportRecipe: () => pipeline.exportPipelineRecipe(),
    registerCallback: (k, fn) => pipeline.registerCallback(k, fn),
    registerTrackRenderer: (t, fn) => pipeline.registerTrackRenderer(t, fn),
    addPassHook: (id, hooks) => {
      const u = pipeline.addPassHook(id, hooks);
      hookUnsubs.push(u);
      return u;
    },
    onBeforeFrame: (cb) => pipeline.onBeforeFrame(cb),
    onAfterFrame: (cb) => pipeline.onAfterFrame(cb),
    getStartupReport: () => ({
      qualityLevel: quality.getQualityName(),
      configDomains: cfg.domains,
      pipeline: pipeline.getStartupReport(),
    }),
    get isDisposed() { return disposed; },
    dispose,
  };
}

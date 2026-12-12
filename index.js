// index.js — FTEngine v0.1.10.0 根级运行期 12 域聚合导出入口（按需解耦导入，严禁静态引入开发态编辑器域与按需扩展插件）。

// ─── 新版 12 大运行期标准域（Stage R1 13-Domain 架构；第 13 域 editor/ 严禁静态导入） ───
export * as core from './core/index.js';
export * as profiler from './profiler/index.js';
export * as quality from './quality/index.js';
export * as rendering from './rendering/index.js';
export * as physics from './physics/index.js';
export * as animation from './animation/index.js';
export * as ai from './ai/index.js';
export * as world from './world/index.js';
export * as audio from './audio/index.js';
export * as network from './network/index.js';
export * as input from './input/index.js';
export * as ui from './ui/index.js';

// ─── L3 顶层全栈统一门面 ───
export {
  createFtWorldRenderPipeline,
  PIPELINE_TEXTURE_UNIT_BUDGET,
  WEBGL2_MAX_TEXTURE_UNITS,
} from './rendering/pipeline/FtWorldRenderPipeline.js';

// ─── 向后兼容过渡命名空间别名（保持全部既有业务与单测零破坏） ───
export * as skyEnvironment from './rendering/sky/index.js';
export * as ftAnimation from './animation/ft-animation/index.js';
export * as weatherDaytime from './world/weather-daytime/index.js';
export * as interactiveField from './rendering/interactive-field/index.js';
export * as terrainSystem from './rendering/terrain/index.js';
export * as terrainRvt from './rendering/terrain-rvt/index.js';
export * as gpuDrivenRender from './rendering/meshlet/index.js';
export * as sceneSpatial from './core/scene-spatial/index.js';
export * as ftPbr from './rendering/pbr/index.js';
export * as worldScaleRender from './world-scale-render/index.js';
export * as boxRender from './rendering/box-render/index.js';
export * as aiKit from './ai/index.js';
export * as characterCameraRig from './animation/character-camera-rig/index.js';
export * as characterController from './animation/character-controller/index.js';
export * as vfxRuntime from './rendering/vfx/index.js';
export * as physicsKit from './physics-kit/index.js';
export * as prefabAssembly from './world/prefab-assembly/index.js';
export * as proceduralAssets from './world/procedural-assets/index.js';
export * as splitscreenUiTimeline from './ui/splitscreen-ui-timeline/index.js';
export * as storyRuntime from './world/story-runtime/index.js';
export * as traversalOpticsKit from './traversal-optics-kit/index.js';
export * as worldOverheadUi from './ui/world-overhead-ui/index.js';

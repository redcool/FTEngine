// index.js — FTEngine 根级运行期命名空间聚合导出入口（按需解耦导入，严禁静态引入开发态 ft-editor/ 以确保正式包 0 KB 物理剥离）。

export * as skyEnvironment from './sky-environment/index.js';
export * as ftAnimation from './ft-animation/index.js';
export * as weatherDaytime from './weather-daytime/index.js';
export * as interactiveField from './interactive-field/index.js';
export * as terrainSystem from './terrain-system/index.js';
export * as terrainRvt from './terrain-rvt/index.js';
export * as gpuDrivenRender from './gpu-driven-render/index.js';
export * as sceneSpatial from './scene-spatial/index.js';
export * as ftPbr from './ft-pbr/index.js';
export * as worldScaleRender from './world-scale-render/index.js';
export * as boxRender from './box-render/index.js';
export * as aiKit from './ai-kit/index.js';
export * as characterCameraRig from './character-camera-rig/index.js';
export * as characterController from './character-controller/index.js';
export * as vfxRuntime from './vfx-runtime/index.js';
export * as physics from './physics/index.js';
export * as physicsKit from './physics-kit/index.js';
export * as prefabAssembly from './prefab-assembly/index.js';
export * as proceduralAssets from './procedural-assets/index.js';
export * as splitscreenUiTimeline from './splitscreen-ui-timeline/index.js';
export * as storyRuntime from './story-runtime/index.js';
export * as traversalOpticsKit from './traversal-optics-kit/index.js';
export * as worldOverheadUi from './world-overhead-ui/index.js';
export {
  createFtWorldRenderPipeline,
  PIPELINE_TEXTURE_UNIT_BUDGET,
  WEBGL2_MAX_TEXTURE_UNITS,
} from './world-scale-render/FtWorldRenderPipeline.js';

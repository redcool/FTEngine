// foundation/index.js — FTEngine L0 运行时基础代码库总清单（零 Three.js / 零 DOM / 纯算法与 GPU 内核，v0.42.0.0）。
// 遵循「运行时基础内核归位 FTEngine L0 + FTCommonTools 专注工作室离线工具链」架构分工：
//   - L0 foundation/* 严禁反向导入 L1~L4 或 Plugins；
//   - 所有旧的 @ft/common/<foundation-module>/* 导入均由 FtWorkspaceLoader 与薄转发壳零破坏透明指向此处（=== 单例等价）。

export const FOUNDATION_MODULES = Object.freeze([
  'anim-texture',
  'audio-mixer',
  'compute-shader',
  'core-math',
  'data-memory',
  'ft-instance',
  'gpu-hiz',
  'input-actions',
  'net-sync',
  'physics-core',
  'procedural-audio',
  'scene-graph',
  'spatial-index',
  'virtual-mesh',
  'worker-job-system',
  'world-streaming',
]);

export * as coreMath from './core-math/index.js';
export * as dataMemory from './data-memory/index.js';
export * as spatialIndex from './spatial-index/index.js';
export * as physicsCore from './physics-core/index.js';
export * as virtualMesh from './virtual-mesh/index.js';
export * as ftInstance from './ft-instance/index.js';
export * as gpuHiZ from './gpu-hiz/index.js';
export * as computeShader from './compute-shader/index.js';
export * as animTexture from './anim-texture/index.js';
export * as audioMixer from './audio-mixer/index.js';
export * as proceduralAudio from './procedural-audio/index.js';
export * as inputActions from './input-actions/index.js';
export * as netSync from './net-sync/index.js';
export * as sceneGraph from './scene-graph/index.js';
export * as workerJobSystem from './worker-job-system/index.js';
export * as worldStreaming from './world-streaming/index.js';
export * as pbrCore from './pbr-core/index.js';
export * as configSystem from './config-system/index.js';
export * as ftShaderCompiler from './ft-shader-compiler/index.js';
export * as dynamicGi from './dynamic-gi/index.js';
export * as atmosphere from './atmosphere/index.js';
export * as water from './water/index.js';
export * as decals from './decals/index.js';
export * as psoPrewarm from './pso-prewarm/index.js';
export * as reflections from './reflections/index.js';
export * as qualitySettings from './quality-settings/index.js';
export * as simplePost from './post-process/index.js';
export * as renderPipeline from './render-pipeline/index.js';
export * as loading from './loading/index.js';
export * as vfx from './vfx/index.js';
export * as streaming from './streaming/index.js';
export * as terrain from './terrain/index.js';
export * as foliage from './foliage/index.js';
export * as shadows from './shadows/index.js';

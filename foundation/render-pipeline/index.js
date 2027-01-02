// index.js — FTEngine L0 foundation/render-pipeline SFC 数据驱动渲染流程架构统一出口。

import defaultPipelineRecipeJson from './default-pipeline.json' with { type: 'json' };
import { createFtRenderPassRegistry } from './FtRenderPassRegistry.js';
import { registerBuiltinSfcPasses } from './FtBuiltinSfcPasses.js';
import { createFtRenderPipelineControl } from './FtRenderPipelineControl.js';

export const DEFAULT_SFC_PIPELINE_RECIPE = Object.freeze(defaultPipelineRecipeJson);

export {
  FT_RENDER_STAGES,
  FT_RENDER_STAGE_NAMES,
  FT_RENDER_STAGE_ORDER,
  FT_RENDER_QUEUE,
  FT_RENDER_QUEUE_RANGES,
  FT_TRANSPARENT_MODES,
  normalizeRenderStage,
  getRenderStageName,
  normalizeQueueRange,
  matchesRenderQueue,
  isTransparentQueueRange,
  resolveTransparentMode,
  inferFeatureRenderStage,
  sortDrawItemsForQueue,
} from './FtRenderStageAndQueue.js';

export {
  FT_RT_KEYS,
  createFtRenderTargetBlackboard,
} from './FtRenderTargetBlackboard.js';

export {
  createFtCommandBuffer,
} from './FtCommandBuffer.js';

export {
  FT_PASS_BACKENDS,
  normalizeFtRenderFeature,
  createFtSfcPassWrapper,
  createFtRenderPassRegistry,
} from './FtRenderPassRegistry.js';

export {
  FT_DRAW_TRACKS,
  FT_BUILTIN_PASS_TYPES,
  createCreateRenderTargetPass,
  createSetRenderTargetPass,
  createDrawObjectsPass,
  createBlitToTargetPass,
  createCustomCallbackPass,
  registerBuiltinSfcPasses,
} from './FtBuiltinSfcPasses.js';

export {
  createFtPipelineHooks,
  buildPipelineStartupReport,
} from './FtPipelineHooks.js';

export {
  createFtRenderPipelineControl,
} from './FtRenderPipelineControl.js';

export {
  createFtGraphicsBootstrap,
} from './FtGraphicsBootstrap.js';

export {
  ALL_LAYERS_MASK,
  NO_LAYERS_MASK,
  BUILTIN_LAYER_INDICES,
  DEFAULT_LAYER_NAMES,
  ALL_LAYERS_MASK as FT_LAYER_MASK_ALL,
  NO_LAYERS_MASK as FT_LAYER_MASK_NONE,
  BUILTIN_LAYER_INDICES as FT_DEFAULT_LAYERS,
  layerIndexToMask,
  layerIndexToMask as layerIndexToBit,
  isLayerVisibleInMask,
  encodeLayerIntoInstanceFlags,
  decodeLayerFromInstanceFlags,
  createFtLayerRegistry,
} from './FtLayerRegistry.js';

export {
  CAMERA_ROLES,
  CAMERA_CLEAR_FLAGS,
  CAMERA_ROLES as FT_CAMERA_ROLES,
  CAMERA_CLEAR_FLAGS as FT_CAMERA_CLEAR_FLAGS,
  computeCameraFrustumCornersWorld,
  createFtCameraStack,
} from './FtCameraStack.js';

export {
  FT_SENSOR_FORMATS,
  FT_LENS_PROJECTION_MODELS,
  clampLensScalar,
  resolveSensorDimensions,
  computePhysicalFovDegrees,
  computeThinLensCoCDiameter,
  projectPointWithLensModel,
  haltonSequence,
  mapUnitSquareToApertureDisk,
  computeApertureJitteredPose,
} from './FtPhysicalLensMath.js';

export {
  FT_PHYSICAL_LENS_SCHEMA,
  FT_LOCAL_LENS_MODES,
  FT_PHYSICAL_LENS_PRESETS,
  packPhysicalLensUniforms,
  createFtPhysicalLensCamera,
  FTPhysicalLensCamera,
} from './FtPhysicalLensCamera.js';

export {
  FT_HIGH_FPS_QUALITY_SCHEMA,
  DEFAULT_HIGH_FPS_QUALITY_PRESET_ID,
  FT_HEAVY_EFFECT_FLAGS,
  FT_HIGH_FPS_PRESET_ORDER,
  FT_HIGH_FPS_QUALITY_PRESETS,
  resolveHighFpsQualityPreset,
  assertLowThermalDefaults,
  listHighFpsQualityPresets,
} from './FtHighFpsQualityPresets.js';

export {
  FT_LOOP_MODES,
  FT_THERMAL_PACING_MODES,
  createFtUncappedFrameLoop,
} from './FtUncappedFrameLoop.js';

export {
  installFtUncappedRafBridge,
} from './FtUncappedRafBridge.js';

export {
  FT_LOADING_STATE_SCHEMA,
  FT_LOADING_STAGES,
  FT_LOADING_MODES,
  FT_LOADING_PRESENTATIONS,
  createFtLoadingFlowChannel,
} from '../loading/index.js';

/** 一键创建装载内置 5 类 SFC Pass 与标准默认管线配方的 FtRenderPipelineControl 实例。 */
export function createDefaultFtRenderPipeline({
  recipe = DEFAULT_SFC_PIPELINE_RECIPE,
  backend = 'webgpu',
  device = null,
  blackboard = null,
  services = null,
  enabled = true,
  blitHandler = null,
} = {}) {
  const passRegistry = registerBuiltinSfcPasses(createFtRenderPassRegistry());
  const features = Array.isArray(recipe) ? recipe : (recipe?.features || []);
  const control = createFtRenderPipelineControl({
    passRegistry,
    features,
    backend,
    device,
    blackboard,
    services,
    enabled,
    blitHandler,
  });
  return { passRegistry, pipeline: control };
}

// index.js — FTEngine L2 多相机渲染栈子域统一导出入口（<=45L）。

export {
  LAYER_WORLD,
  LAYER_VIEWMODEL,
  LAYER_MINIMAP_ICON,
  LAYER_WATER,
  LAYER_VFX,
  LAYER_UI3D,
  FT_CAMERA_LAYERS,
  FT_CAMERA_TYPES,
  normalizeViewportRect,
  resolvePixelViewport,
  isObjectVisibleToCameraMask,
  filterItemsByCullingMask,
  applyCullingMaskToObject,
  createFtRenderCameraStack,
} from './FtCameraStack.js';

export {
  createFtPipRenderTargetPool,
} from './FtPipRenderTargetPool.js';

export {
  FT_SPLIT_PRESETS,
  computeCompensatedVerticalFov,
  computeSplitScreenLayout,
} from './FtSplitScreenLayout.js';

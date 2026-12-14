// index.js — FTEngine L2 rendering/graphics/ 薄 RHI 统一抽象层纯向下导出入口（FTEngine v0.4.0.0 · 严格 0 向上重导出）。

export {
  FT_GRAPHICS_VERSION,
  FT_GRAPHICS_MAX_TEXTURE_UNITS,
  COMPUTE_BACKENDS,
  createFTGraphics,
  createFTGraphicsSync,
} from './FtGraphicsContext.js';
export { createGraphicsTargetsAndPass } from './FtGraphicsTargetsAndPass.js';
export { createGraphicsResources } from './FtGraphicsResources.js';
export { createGraphicsComputeAndBatch } from './FtGraphicsComputeAndBatch.js';

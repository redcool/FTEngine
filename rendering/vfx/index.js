// index.js — FTEngine/rendering/vfx 统一聚合导出入口（v0.3.0.0 Phase L3A：共享池化 VFX + 声明式 6 核 + 刀光/弹道拖尾渲染器）。

export * from './SharedVfxPool.js';
export * from './WastelandMechWeathering.js';
export * from './VfxRecipeSchema.js';
export * from './DeclarativeGpuVfxSystem.js';
export * from './DeclarativeVfxSixCore.js';
export * from './TrailRibbonGeometry.js';
export * from './TrailRenderer.js';
export * from './TrailPool.js';
export * from '../../foundation/vfx/index.js';

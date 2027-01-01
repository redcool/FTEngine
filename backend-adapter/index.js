// backend-adapter/index.js — FTEngine 跨 Web 3D 框架统一抽象层主入口（L1 · 零外部硬依赖）。

export * from './FtWeb3dBackendContract.js';
export * from './FtWeb3dBackendRegistry.js';
export * from './FtMockMathPrimitives.js';
export * from './FtMockWeb3dDriver.js';
export * from './three-driver/FtThreeCompatShim.js';
export * from './three-driver/FtThreeBackendDriver.js';
export * from './three-driver/FtThreeRenderHelpers.js';
export * from './three-driver/FtThreeGeometryAndProbeHelpers.js';
export * from './three-driver/FtThreeSceneAndRtHelpers.js';

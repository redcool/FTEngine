// index.js — FTEngine 独立核心运行时组件 async-loader 统一导出入口（L1 零 DOM / 零 Three / Import Pure，<=60L）。

export {
  FT_ASYNC_PRIORITIES, FT_ASYNC_STRATEGY_IDS,
  CameraProximityStrategy, FrustumConeStrategy, VelocityAndVmClusterPrefetchStrategy,
  TieredLazyStrategy, FifoBaselineStrategy, IndexedDbPersistentCacheStrategy,
  BUILTIN_ASYNC_STRATEGIES, createStrategyChain, createDefaultCameraStreamingStrategies, compareAsyncTasks,
} from './FtAsyncLoadStrategies.js';

export { decodeBufferByKind, runAsyncDecodeTask } from './FtAsyncDecodeWorker.js';
export { createFtAsyncWorkerPool } from './FtAsyncWorkerPool.js';
export { createFtFrameBudgetQueue } from './FtFrameBudgetQueue.js';
export { buildAsyncCacheKey, isCommercialAssetRequest, computeRetryDelayMs, createFtAsyncLoadCache } from './FtAsyncLoadCache.js';
export {
  FT_IDB_DEFAULT_DB_NAME, FT_IDB_STORE_NAME, FT_IDB_DEFAULT_MAX_BYTES,
  buildPersistentCacheKey, createFtIndexedDbCacheStore,
} from './FtIndexedDbCacheStore.js';
export { unpackFtvmClusterChunkMeta, createFtAsyncJobBatchBridge } from './FtAsyncJobBatchBridge.js';
export { createFtAsyncAssetLoader } from './FtAsyncAssetLoader.js';

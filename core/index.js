// index.js — FTEngine L1 顶级域 core/ 统一导出入口（v0.3.0.0 Phase L3A）。
export * from './NumericGuards.js';
export * from './DeviceDispatchTools.js';
export * from './GpuResourceLifecycleContract.js';
export * from './asset-manager/AssetResourceDisposer.js';
export * from './AssetManager.js';
export * from './IPhysicsQueryContract.js';
export * from './InputActionContract.js';
export * from './NavigationCostContract.js';
export * from './ProxyVolumeContract.js';
export * from './AiDebugSnapshotContract.js';
export * from './EngineEventBus.js';
export * from './FrameStageScheduler.js';
export * from './SchemaMigration.js';
export * from './WorkerJobSystem.js';
export * from './AssetStreamingScheduler.js';
export * as sceneSpatial from './scene-spatial/index.js';
export * as streaming from './streaming/index.js';
export * as workerJobs from './worker-jobs/index.js';

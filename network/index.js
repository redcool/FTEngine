// index.js — FTEngine L2 顶级域 network/ 统一导出入口（双模传输层 + CSP 预测回滚与延迟补偿 + 房间大厅状态机 + 28B 权威二进制协议）。
export * from './NetworkContracts.js';
export * from './NetSnapshotInterpolator.js';
export * from './AoiAndParallelWorldRouter.js';
export * from './FtNetTransportChannel.js';
export * from './FtClientPredictionReconciler.js';
export * from './FtLobbyMatchmaker.js';

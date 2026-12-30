// index.js — FTEngine/remote-debugger 独立远程设备调试组件统一出口。
// 正式发布包（developmentBuild: false）严格 0 B 物理剥离；开发测试包仅按需注入轻量 FtRemoteDebugClient.js。

export {
  attachFtRemoteDebugClient,
} from './FtRemoteDebugClient.js';

export {
  createFtProfilerChartView,
} from './FtProfilerChartView.js';

export {
  createFtRemoteDebuggerPanel,
} from './FtRemoteDebuggerPanel.js';

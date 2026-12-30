# DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001 · 跨端打包发布与远程设备 Debugger 独立组件架构设计案

- **文档编号**：`DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001`
- **版本**：`v1.0`（决策 #146 Wave 1 + Wave 2）
- **状态**：已落地验证

---

## 一、设计目标与核心原则

1. **两大能力完全解耦、独立目录导出**：
   - `FTEngine/build-deploy/`（导出路径 `@ft/engine/build-deploy`）：对标 Unity 6 Build Profiles 的三栏跨端打包与设备发布组件；
   - `FTEngine/remote-debugger/`（导出路径 `@ft/engine/remote-debugger`）：`<18KB` 零侵入设备端探针 `FtRemoteDebugClient.js` + 开发机 5 标签专业调试台 `FtRemoteDebuggerPanel.js`。
2. **正式发布包严格 `0 B` 物理剥离**：
   - `developmentBuild === false`（默认 Release 态）：`WebBundlePackager` 与 `ReleaseBundleAuditor` 双重门禁物理剥离 `editor/`、`build-deploy/`、`remote-debugger/` 与 `*.dev.js`（残留 `0 B`）；
   - `developmentBuild === true`（开发测试态）：仅按需注入 `window.__FT_DEV_BUILD_CONFIG__` 与单文件无外部依赖的 `FtRemoteDebugClient.js`，严禁混入任何桌面 UI 面板或编辑器。
3. **100% 离线零重型第三方依赖**：
   - 服务端 `FtRemoteDebugHub.js` 基于 Node 原生 `http` `upgrade` + `node:crypto` 实现标准 RFC 6455 WebSocket + HTTP `/__ft_debug/*` / SSE 双通道；
   - `FtQrSvgGenerator.js` 基于纯 JS ISO/IEC 18004（Version 1~10, ECC-L/M, Byte Mode）生成离线紧凑 SVG 与 `data:image/svg+xml` 二维码，零外网请求；
   - 前端面板全面采用 `document.createElement` + `textContent` 与 Canvas 2D 构建，严格 `0` `.innerHTML`。

---

## 二、分层拓扑与数据流

```mermaid
flowchart LR
  subgraph DevHost["开发机浏览器 (FTEngine)"]
    BP["build-deploy/FtBuildSettingsPanel"]
    DP["remote-debugger/FtRemoteDebuggerPanel (5 Tabs)"]
  end

  subgraph NodeTools["本地开发服 / CLI (FTCommonTools)"]
    BDS["FtBuildDeployService (/__ft_build/*)"]
    WCP["WorkspaceClosurePacker (ESM JSON + 0B Strip)"]
    HUB["FtRemoteDebugHub (/__ft_debug_ws & HTTP)"]
  end

  subgraph TargetDevice["目标真机 / 移动端 / SteamDeck / 预览窗"]
    PROBE["FtRemoteDebugClient (<18KB 零每帧GC探针)"]
    APP["3D 运行时场景 & FtConfigRegistry"]
  end

  BP -->|"POST /__ft_build/run"| BDS
  BDS --> WCP
  BDS -->|"包体7类报告 + 离线SVG二维码 + ADB"| BP
  PROBE <-->|"RFC 6455 WS / HTTP 降级"| HUB
  DP <-->|"host_subscribe / send_command"| HUB
  PROBE <-->|"遥测 / 日志 / 热调参 / 抓帧"| APP
```

---

## 三、模块职责与预算边界

| 层级与模块路径 | 行数上限 | 核心职责 |
| --- | --- | --- |
| `FTCommonTools/cross-platform-shell/WorkspaceClosurePacker.js` | `<=360L` | 单趟词法去注释、ESM `with/assert { type: 'json' }` 闭包追踪、Release `0 B` 剥离与 Dev 探针按需注入 |
| `FTCommonTools/cross-platform-shell/FtQrSvgGenerator.js` | `<=320L` | 浏览器/Node 双端零依赖 QR Version 1~10 SVG / `dataUri` 生成器 |
| `FTCommonTools/cross-platform-shell/FtBuildSizeReporter.js` | `<=240L` | 7 大类别（`engineJs/gameJs/models/textures/audio/dataJson/other`）汇总、Top-15 与 5 平台预算红线告警 |
| `FTCommonTools/cross-platform-shell/FtBuildDeployService.js` | `<=320L` | 5 平台构建编排、工作区路径穿越 `403` 防护、局域网 IPv4 优选、可选 `adb devices` 探测与预览路由 |
| `FTCommonTools/static-dev-server/FtWebSocketCodec.js` | `<=220L` | 标准 RFC 6455 握手、`126/127` 帧长、客户端掩码、多帧分片重组与 `4MB` 超限 `1009` 拦截 |
| `FTCommonTools/static-dev-server/FtRemoteDebugHub.js` | `<=360L` | 设备注册、15s 心跳超时离线标记、Token 鉴权、环形日志队列、远程指令路由与 `dispose()` 零泄漏 |
| `FTEngine/build-deploy/FtBuildProfileModel.js` | `<=260L` | 零 DOM 5 平台 Profile / Scenes In Build / Player & Build Settings 纯数据模型与 Agent JSON 接口 |
| `FTEngine/build-deploy/FtBuildSettingsPanel.js` | `<=350L` | Unity 6 风格三栏构建面板（左平台、中场景与参数、右 `FtBuildReportView` 包体条形图与扫码部署） |
| `FTEngine/remote-debugger/FtRemoteDebugClient.js` | `<=320L` | `<18KB` 零侵入设备端探针（URL 参数自唤醒、指数退避重连、无损 `console` 拦截、抓帧与 `dispose()` 还原） |
| `FTEngine/remote-debugger/FtRemoteDebuggerPanel.js` | `<=360L` | 顶部在线设备栏 + 扫码弹窗 + `Profiler / Console / Hierarchy / Live Tuning / Capture` 5 标签工作台 |

---

## 四、远程调试协议信封契约（JSON Envelope）

所有 WebSocket 与 HTTP `/__ft_debug/ingest` 报文统一遵循：

```json
{
  "type": "hello | metrics | console | hierarchy_snapshot | capture_frame | command | command_result",
  "deviceId": "dev_xxxxxx",
  "sessionToken": "ftdbg_...",
  "ts": 1798593600000,
  "payload": {}
}
```

- **安全与护温约束**：
  1. `/__ft_build/run` 严格限制开发机本机回环调用，且所有输入路径经工作区白名单校验防 `..` 越界；
  2. `FtRemoteDebugClient` 复用预分配指标对象定时采样（默认 `450~500ms`），不在 60Hz 渲染热路径产生每帧堆分配，且完整保留默认 `VSync 60Hz` 护温节流。

# FTEngine 图形与工程调试体系蓝图（四大支柱与远端真机调试）

> **同步版本**：`FTEngine v0.20.x`（四大调试支柱均已正式落地；远端调试器与多平台构建见 [DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md](./design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)，场景对象体系见 [FtGameObject 架构设计案](./architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md)）  
> 工程铁律：**软件工程的第一优先级是「可调试性」**。大型实时渲染引擎不能只靠人眼与单帧截图排障，必须沉淀可自动化、可复现、毫秒级反馈、且 Agent 与人类共用同一套数据接口的调试基础设施。

---

## 一、FTEngine 调试体系四大支柱

| 支柱 | 定位与职责 | 当前落地模块 |
| --- | --- | --- |
| **1. 动态录屏 + 时序异常分析** | 取代易漏检的静态单帧截图，通过真实 Chrome WebGPU 运镜剧本录制 `.webm` 视频，并自动检测静态闪烁（Flicker）、平滑运镜突变/穿帮（Popping/切边）、相机跳变（Teleport）与持续帧率/P95 稳态 | `tools/VisualTemporalMetrics.mjs` + `tools/record-visual-regression.mjs` |
| **2. 帧调试器 Frame Debugger** | 按统一 SFC Pass 列表单步设断点、即时预览当前 Pass 帧缓冲、检查材质 ID 映射与硬件 GPU 耗时、热开关单 Pass | `editor/FtFrameDebuggerPanel.js` + `editor/FtFrameDebuggerPreview.js` + `editor/FtPassProfilerOverlay.js` |
| **3. Unity 级 Shader 即时热修改/编译** | 毫秒级（~10–30ms）在线修改任意注册的 WGSL/GLSL 着色器并热替换 GPU Pipeline；语法报错通过 WebGPU `getCompilationInfo()` / WebGL2 `getShaderInfoLog()` 精准定位行号并保活旧管线零崩溃；支持一键还原与导出临时修改 Diff | `foundation/ft-shader-compiler/FtLiveShaderRegistry.js` + `editor/FtShaderHotReloadPanel.js` |
| **4. PC ↔ 移动/真机远端双向调试器（已落地 `v0.12.0.0+`）** | 真机运行画面与场景状态实时同步至 PC 端场景；PC 端修改参数/位置/Shader/质量配置后即时下发到真机生效（详见 [构建与远端调试总案](./design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)） | `remote-debugger/*` + `build-deploy/*` + `editor/FtEditorPublishAndDebugLauncher.js` |

---

## 二、远端真机 Debugger 架构概览（已落地 `FTEngine/remote-debugger/`）

参考 **Power 包 `MiniHttpServer`** 与 **UTJ `UnityChoseKun2`**（`https://github.com/redcool/UTJ-UnityChoseKun2.git`）的轻量局域网直连理念，设计零侵入、零编译依赖的 **PC ↔ 真机双向同步桥**：

### 1. 拓扑结构（零额外中心服务器）
```
[PC 端 FT-Editor / Inspector / Shader热更面板]
       ▲  HTTP + WebSocket / SSE (局域网 LAN, 端口可配)
       ▼
[轻型中继服务: FTCommonTools/static-dev-server 扩展 RemoteDebugRelay]
       ▲  低开销 JSON Patch + 二进制快照流
       ▼
[真机设备端 (Android/iOS Chrome / WebView / 嵌入式客户端): FtRemoteDebugAgent (零业务耦合)]
```

### 2. 双向核心能力（参考 `UnityChoseKun2` 实用精髓）
1. **设备 → PC 实时镜像同步（只读观测）**
   - 场景树与组件属性快照（初始全量 + 脏字段增量 Patch）
   - 相机实时位姿与视锥同步（PC 端 SceneView 可实时看到真机相机位置与视角）
   - 性能遥测流（1s 真实 FPS、GPU/CPU 耗时、显存页池水位、热降频告警、Console 日志与未捕获异常）
   - 按需低分辨率截帧/录屏回传（真机画面小窗同步到 PC）
2. **PC → 设备实时热修改（双向控制）**
   - 修改 `FtConfigRegistry` 任意域配置（画质档位、阴影、GI、后效、大气参数）即时生效
   - 修改选中对象 `Transform` / 材质参数 / 显隐 / Layer / 相机参数
   - 推送 **Shader 热修改源码** 到真机即时重编译（排查移动端 Mali/Adreno 驱动精度差异与黑屏神器！）
   - 触发真机执行 SFC Pass 开关或 FrameDebugger 断点抓取
3. **安全与发布隔离铁律**
   - 仅在局域网回环/开发令牌鉴权下启用；`ReleaseBundleAuditor` 强制校验发布包内 `FtRemoteDebugAgent` 为 **0 B 剥离**。

---

## 三、已落地架构联动：数据驱动 `GameObject / Component`（`v0.11.0.0 ~ v0.20.0.0`）

统一场景对象体系已正式沉淀于 `FTEngine/foundation/scene-graph/`（完整规范见 [FtGameObject 架构设计案](./architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md)）：
- **极简组合容器 `FtGameObject`**：纯逻辑 ID + Name + Tag + 32-bit Layer + Active + 父子层级（取 Unity 之简洁，避免 UE 深继承树）。
- **Schema 驱动的核心组件**：`Transform`、`MeshRenderer`（统一选轨）、`Camera`、`Light`、`Collider / Rigidbody`、`AudioSource`，所有字段 100% 纯 JSON Schema 定义。
- **数据行为分离的 `ScriptBehavior`（类 MonoBehaviour）**：`schema` 存纯 JSON 参数（Agent 可 100% 读写操控、Edit↔Play 完美快照回滚），逻辑仅挂 5 个极简钩子（`onAwake / onStart / onUpdate / onFixedUpdate / onDestroy`）。
- **高频数据直通 ECS/SoA 与 GPU Storage Buffer**：上层保持 Unity 般直观易用，底层保持 600+ FPS 极致数据局部性。

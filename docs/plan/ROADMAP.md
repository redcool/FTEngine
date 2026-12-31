# `FTEngine` 全特性演进路线图与 14 大模块成熟度全景（`v0.20.1.0`）

> **基线快照**：`FTEngine v0.20.1.0`（2026-12-31 · 基于 `v0.20.0.0` 封版决策 #171：基础阴影方案封顶 + KCC/异步物理 + 4 手柄/输入缓冲 + `docs/plan/` 计划中枢）  
> **关联文档**：[计划中枢导航](./README.md) ｜ [当前与下阶段细节计划](./NEXT_PLANS.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [文档总入口](../README.md)

---

## 一、设计哲学与架构总纲

`FTEngine` 以 **Unity 6 的组件化开发效率** 与 **Unreal Engine 5 的现代渲染管线** 为双标杆，面向桌面 4K 轻 3A 与移动端高性能项目：

- **严格单向分层 DAG（`L0 → L4`）**：`foundation/*`（L0，零 DOM / 零 Three.js 硬依赖）→ `core / async-loader / profiler / quality`（L1）→ `rendering / physics / physics-gpu / animation / ai / audio / network / input / ui`（L2）→ `world / rendering/pipeline`（L3）→ `editor / build-deploy / remote-debugger / mcp`（L4，正式发包 `0 B` 物理剥离）。
- **双轨零双份资产**：WebGPU 优先释放 VirtualMesh / 3D Clustered / 4096² Atlas / VSM / Compute 软光栅 / FT-TSR 算力，WebGL2 端通过 `FT-Instance / FT-StaticBatch / 6 变体零宏 FT_PBR` 保障低端移动与旧浏览器稳定满帧。
- **硬性工程红线**：热循环 `0 GC`、WebGPU 着色器 `<= 8` Storage Buffers、稳态 `0 BindGroup/帧`、不透明 `0-discard` 保 Early-Z、`FT_PBR <= 10` 变体（现 6 变体）、4 轮创建/销毁 `+0/+0`、全 `editor/` `0` 动态 `.innerHTML` / `0` 旧深蓝 / `0` Emoji、QA 双支 MP4 录屏实操终验。

---

## 二、14 大核心引擎域成熟度全景表（对齐 `v0.20.1.0` 代码真源）

> **成熟度图例**：`PRODUCTION`（生产级稳态）｜`ENGINE_READY`（核心完整并经真机实测）｜`IN_PROGRESS`（在建封顶/补强）｜`PLANNED`（已排期演进）

| # | 引擎能力域 | 代码主目录 | 当前成熟度 | `v0.20.1.0` 已实装核心能力 | 下一目标演进 | 现役文档 |
| :-: | :--- | :--- | :---: | :--- | :--- | :--- |
| **01** | **渲染四轨与材质系统** | `foundation/virtual-mesh/`<br>`foundation/ft-instance/`<br>`foundation/pbr-core/`<br>`rendering/pbr/` `rendering/pipeline/` | `PRODUCTION` | 四轨单靶合流（`FT-VM` 38B+ 面 HW/SW 混合光栅 + `FT-Instance` 1-DC + `FT-StaticBatch` 64m 静默合批 + `FT-SingleObject`）；`FT-SRPBatcher` Bindless Per-Material 池；6 变体零宏 `FT_PBR`；KTX2 `BC7/ASTC/RGBA8` 默认压缩（含 UI）与 `audit:textures`；SFC 14 阶段 + `RenderQueue` + 默认 WBOIT | WebGPU Mesh Shader / Bindless 全量推广与移动端中低端功耗基线 | [FT-VM 手册](../FT_VirtualMesh_使用必读手册.md)<br>[渲染流程手册](../FTEngine_整体渲染流程与排障定位手册.md)<br>[FT_PBR 设计案](../rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md) |
| **02** | **光照、阴影、GI、水体与大气** | `foundation/virtual-mesh/`<br>`foundation/atmosphere/`<br>`foundation/dynamic-gi/`<br>`rendering/water/` `rendering/post-process/` | `IN_PROGRESS` | `32×18×24` 3D Clustered WebGPU 光照（0 StorageBuffer）+ Depth-Only BoxLight；**`v0.20.1.0` 基础阴影方案封顶**：WebGPU 4 平行光全阴影 + 主太阳指定 + 4K/2K 可配置自适应 Atlas (`FtShadowTierPolicy`) + 真正 Scissored 动静分离双缓存 (`FtShadowStaticDynamicCache`)，WebGL2 定型 1 平行光 CSM 实时退化 1 级联 + 8 局部切片；高/中/低 3 档漫射 GI + 双 PMREM；`FTWater 2.1`；`Sky1` 大气云与三模雾 | **#172（在建）**：UE5 风格 `16K²` 虚拟阴影图 VSM + `Adaptive Atlas ↔ VSM` 实时切换 | [GI/SH16/IBL 设计案](../rendering/PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md)<br>[水体植被后效案](../rendering/水体植被短毛Box家族与后效反射增强设计案.md) |
| **03** | **多相机栈与动作相机** | `rendering/camera-stack/`<br>`world/camera/` | `PRODUCTION` | `FtRenderCameraStack`（Overlay/PiP/分屏/32-bit Layer 剔除）+ `FtPipRenderTargetPool`；`SoulsCameraRig` 球扫防穿墙 + 屏门 Dither + 艾尔登法环软走廊锁怪（`±15°` 零甩头）+ 零自动旋转铁律 | 过场轨道相机（Cinematic Sequencer）增强 | [Camera 子域设计案](../world/Camera子域与SoulsCameraRig收敛设计案.md)<br>[锁怪相机研究案](../camera/艾尔登法环锁怪相机深度研究与改造设计案.md) |
| **04** | **异步流式加载与多线程** | `async-loader/`<br>`foundation/worker-job-system/`<br>`core/worker-jobs/` | `PRODUCTION` | 独立 `FtAsyncAssetLoader`（6 策略：相机周围/视锥/速度预测/按需/FIFO/IndexedDB 持久缓存）+ Web Worker 零拷贝池 + HTTP Range 206 + `1.5ms/帧` 预算闸门 + `FtLoadingFlowChannel`；16B SoA 零拷贝 `WorkerJobSystem` | **#174**：与 `World Partition / SubScene` 深度整合实现大世界无感区块装卸 | [大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md)<br>[FTGraphics+Worker手册](../rendering/FTGraphics与WorkerJobs五行业务直连手册.md) |
| **05** | **空间音频 3A 引擎** | `audio/` | `ENGINE_READY` | 空间音频引擎、手势解锁、限流抢占、`FtAudioOcclusionSolver` 声学遮挡曲线、`FtReverbZoneManager` 混响区、`FtAudioMixerSnapshots` 闪避规则、`FtSoundCueLibrary` 与 `FtAudioSourceSoaPool` | **#173**：打通 AI 听觉感知事件广播桥接 | [架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **06** | **场景对象与 SoA/ECS** | `foundation/scene-graph/`<br>`core/` | `PRODUCTION` | `FtGameObject / Component / ScriptBehavior / FtSceneGraphWorld`、`FtEcsComponentPool` 16B SoA、JSON Schema 驱动序列化与 `FtSceneTransactionBus`、`FtHierarchyNodeSnapshot` 多级父子树与 `tag/layer/isStatic/activeInHierarchy/editorLocked`、`FtTime` 多源暂停栈 | **#174**：零 GC 通用对象池与大世界 SubScene 分块序列化 | [GOM 数据驱动架构案](../architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md) |
| **07** | **物理、载具与 GPU 粒子** | `physics/` `physics-gpu/`<br>`Plugins/rapier3d/` | `PRODUCTION` | CPU 权威物理（32B BLAS BVH、Sphere/CapsuleCast、CCD、13 骨 Ragdoll）；**`v0.20.1.0` 新增**：`FtKinematicCharacterController` 商业级 KCC（斜坡/台阶/移动平台/蹲伏）+ `FtPhysicsJobStepper` `WorkerJobSystem` 异步物理批步进；`FtVehicleSuspensionSystem` 4 轮射线悬架；WebGPU XPBD 粒子布料；可选 `Plugins/rapier3d` | **#174**：与 `World Partition` 大世界流式碰撞体异步装卸协同 | [PhaseH 物理与交互案](../physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) |
| **08** | **角色动画与运动手感** | `animation/` | `IN_PROGRESS` | FTAT v2 GPU 骨骼纹理（71 骨 float32 防颤）、魂系 4 层动作混合、UE5 运动手感核（PlayRate/Stop 距离匹配、Lean、Turn-In-Place、Two-Bone Foot IK） | **#172**：商业级 1D/2D BlendTree + 上下半身分层蒙版 + 精准 `AnimNotify` 事件帧 + `RootMotion` 提取 | [UE5 手感设计案](../animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md)<br>[魂系分层动作混合案](../animation/魂系分层动作混合与BoneTexture压缩技术设计案.md) |
| **09** | **AI 行为、寻路与群集** | `ai/`<br>`foundation/spatial-index/` | `ENGINE_READY` | FSM / 行为树（Utility 打分）、统一空间索引（Flat BVH + 多级空间哈希 + Portal）、2.5D 多层流场（240+ 群怪）、RVO-lite 局部避障、AI 调试 Gizmos 零 GC 快照 | **#173**：1,000+ 智能体 ORCA/流场多线程批调度 + 声学遮挡 AI 听觉感知 | [AI 调试 Gizmos 契约](../ai/AI调试区域Gizmos与零GC快照契约设计案.md)<br>[大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md) |
| **10** | **多人联机与状态同步** | `network/` | `PLANNED` | 28B 定长帧头、快照插值与 AOI 空间路由基础协议 | **#173**：WebSocket / WebRTC / Loopback 双模传输 + 客户端预测回滚 CSP + 房间大厅 | [架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **11** | **跨端输入映射系统** | `input/` | `PRODUCTION` | 统一输入上下文与触发器、键鼠 PointerLock、触屏与防冲突路由；**`v0.20.1.0` 新增**：`FtGamepadAndHapticsAdapter`（4 手柄 / SteamDeck 自动识别、死区曲线与震动反馈）+ `FtInputBufferAndRebindStore`（动作输入缓冲队列防吞键 + 运行时改键持久化） | **#174**：对接游戏内运行时 UI 手柄 2D 空间焦点导航 | [统一输入映射设计案](../input/统一输入映射上下文与触发器系统设计案.md) |
| **12** | **游戏内运行时 UI** | `ui/` | `ENGINE_READY` | 1-DC 动态按需 3D SDF 恒定像素描边矢量字、`FtUiCompressedTextureLoader`（强制 UI `BC7/ASTC 4×4` 禁低质块压缩） | **#174**：运行时轻量 UI 套件（手柄 2D 空间焦点导航 + 500 实体零 DOM 抖动 Canvas 3D 血条/飘字批渲染 + 小地图/背包/任务模板） | [2D/3D SDF 文字设计案](../ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md) |
| **13** | **`FTEditor 3.0` 与全景展示台** | `editor/`<br>`examples/showcase.html` | `PRODUCTION` | 宋韵敦煌「玄墨天青」默认 + 3 套可切主题；`FtPanelFrame` 32px `[▾][↺][×]` + `FtUiControls` 全站统一（0 旧深蓝 / 0 Emoji / 0 `.innerHTML`）；固定 6 大 FT 菜单 + 原生级联子菜单；Unity/UE 纯灰度多级父子大纲 + 纯净 `GameObject/Components` 检视器 + 视角球收缩 + `Gizmos` 设置面板；38→15 精炼展示台 + `FtLoadingFlow` 5 阶段加载流 | **#173**：统一 `FtPanelFrame` 的 AI/动画调试器与网络诊断面板 | [FTEditor UX 总案](../design/DESIGN-TA-FTEDITOR-UX-001.md)<br>[面板一致性总案](../design/DESIGN-TA-PANEL-UNIFICATION-001.md)<br>[大纲/检视器/Gizmos 案](../design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md) |
| **14** | **工程调试、发布与文档体系** | `build-deploy/` `remote-debugger/`<br>`mcp/` `profiler/` `docs/` `tools/` | `ENGINE_READY` | `WebBundlePackager` 多平台构建面板（`--release 0 B` 剥离编辑态与文档）、局域网 PC↔真机 `RemoteDebugger`、15 工具 stdio MCP Server、`FtQuickStatisticsPanel` / `FtPassProfilerOverlay` / `FtFrameDebuggerPanel` / `FtLiveShaderRegistry`；`docs/plan/` 与 `docs-manifest.json`（48/48 零孤儿零死链）+ `tools/build-help-docs.mjs` 离线帮助文档站点生成器（#172 在建落地） | **#174**：Chrome Trace 火焰图导出 + 5 平台发包预算体检器 | [发包与远端调试总案](../design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)<br>[调试体系蓝图](../FTEngine_调试体系与远端真机调试蓝图.md) |

---

## 三、中长期战略节奏（2026 Q4 → 2027）

```mermaid
flowchart LR
  V20["v0.20.0.0 已封版<br/>编辑器3.0全栈 + 3D Clustered<br/>4平行光阴影 + 层次树/Gizmos"]
  V201["#171 · v0.20.1.0 已封版<br/>基础阴影封顶 + KCC/多手柄<br/>docs/plan 计划中枢与文档同步"]
  V21["#172 · v0.21.0.0 (当前在建)<br/>UE5 VSM 16K²虚拟阴影<br/>1D/2D BlendTree + 帮助文档站点"]
  V22["#173 · v0.22.0.0<br/>千人AI群集/听觉感知<br/>CSP联机预测回滚 + 诊断面板"]
  V23["#174 · v0.23.0.0<br/>World Partition大世界流式<br/>运行时UI套件 + 火焰图/预算体检"]
  V24["v0.24+ 远期<br/>完整单关示范游戏验证<br/>Mesh Shader + 移动中低端基线"]

  V20 --> V201 --> V21 --> V22 --> V23 --> V24
```

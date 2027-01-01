# `FTEngine` 全特性演进路线图与 14 大模块成熟度全景（`v0.29.0.0 → v0.30.0.0`）

> **基线快照**：`FTEngine v0.29.0.0`（`bfd420f`，2027-01-01 · 历经 `v0.20.0.0` → `v0.20.1.0` 阴影封顶/KCC/多手柄 → `v0.21.0.0` VSM/BlendTree/帮助文档 → `v0.22.0.0` 千人 AI/CSP 联机 → `v0.23.0.0` World Partition/运行时 UI/火焰图 → `v0.24.0.0` 跨 3D 框架抽象层 → `v0.25.0.0` `FT-GPU-Particle` 16K 粒子/贴花/物理材质声学/嵌套 Prefab → `v0.26.0.0` 透明折射/Mipmap 预算/5 轨 Sequencer/真 PIE 与 Timeline → `v0.27.0.0` `rendering/` 去 Three 收尾/`FtDualBackendParityScene` 同场景基准与 `v1170` 14 域示范台 → `v0.28.0.0` 4-Splat 高度场地形/60Hz 热控 DRS/UE5 GAS 技能存档/6 类缩略图 → **`v0.29.0.0` 100K+ GPU 实例化植被风场拨草 (`FtInstancedFoliageAndWindSystem`) + DAG 任务对话流 (`FtQuestAndDialogueGraph`) 与三语多语言表 (`FtLocalizationTable`) + 任务多语言调试面板 (`FtQuestAndLocalizationPanel`)**，**当前在建决策 #181 · 2027 元旦里程碑 `v0.30.0.0` 全域大收敛：渲染与环境 FX 五域合流桥 (`FtEnvironmentAndFxRenderBridge`) + `rendering/` 裸 Three 清扫 ∥ `v1170` 全 14 域 GAS/存档/对话/三语大合流 ∥ `v1100` `FTEditor 3.0` 旗舰工作台全域挂接 (`FtEditorV030WorkbenchKit` + Timeline Clip 边缘修剪)**）  
> **关联文档**：[计划中枢导航](./README.md) ｜ [当前与下阶段细节计划](./NEXT_PLANS.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [文档总入口](../README.md)

---

## 一、设计哲学与架构总纲

`FTEngine` 以 **Unity 6 的组件化开发效率** 与 **Unreal Engine 5 的现代渲染管线** 为双标杆，面向桌面 4K 轻 3A 与移动端高性能项目：

- **严格单向分层 DAG（`L0 → L4`）**：`foundation/*`（L0，零 DOM / 零 Three.js 硬依赖）→ `core / backend-adapter / async-loader / profiler / quality`（L1，跨 Web 3D 框架抽象隔离）→ `rendering / physics / physics-gpu / animation / ai / audio / network / input / ui`（L2）→ `world / rendering/pipeline`（L3）→ `editor / build-deploy / remote-debugger / mcp`（L4，正式发包 `0 B` 物理剥离）。
- **双轨零双份资产**：WebGPU 优先释放 VirtualMesh / 3D Clustered / 4096² Atlas / 16K² VSM / Compute 软光栅 / FT-TSR 算力，WebGL2 端通过 `FT-Instance / FT-StaticBatch / 6 变体零宏 FT_PBR` 保障低端移动与旧浏览器稳定满帧。
- **硬性工程红线**：热循环 `0 GC`、WebGPU 着色器 `<= 8` Storage Buffers、稳态 `0 BindGroup/帧`、不透明 `0-discard` 保 Early-Z、`FT_PBR <= 10` 变体（现 6 变体）、4 轮创建/销毁 `+0/+0`、全 `editor/` `0` 动态 `.innerHTML` / `0` 旧深蓝 / `0` Emoji、`audit-three-usage` 只减不增零泄漏守门、QA 双支 MP4 录屏实操终验。

---

## 二、14 大核心引擎域成熟度全景表（对齐 `v0.29.0.0 → v0.30.0.0` 代码真源）

> **成熟度图例**：`PRODUCTION`（生产级稳态）｜`ENGINE_READY`（核心完整并经真机实测）｜`IN_PROGRESS`（在建封顶/补强）｜`PLANNED`（已排期演进）

| # | 引擎能力域 | 代码主目录 | 当前成熟度 | `v0.29.0.0` 已实装核心能力 | 下一目标演进（`v0.30.0.0+`） | 现役文档 |
| :-: | :--- | :--- | :---: | :--- | :--- | :--- |
| **01** | **渲染四轨与材质系统** | `foundation/virtual-mesh/`<br>`foundation/terrain/` `foundation/foliage/`<br>`foundation/pbr-core/` `foundation/streaming/`<br>`foundation/vfx/` `rendering/parity/` | `PRODUCTION` | 四轨单靶合流（`FT-VM` + `FT-Instance` + `FT-StaticBatch` + `FT-SingleObject`）；`FT-SRPBatcher`；6 变体 `FT_PBR`；`FT-GPU-Particle` (`ft-gpu-particle`) 16K GPU 粒子 + 256 OBB 贴花；`v0.26.0.0` 透明折射 WBOIT (`FtTranslucencyRefractionWgsl`) + Mipmap 预算 (`FtTextureMipmapBudgeter`)；`v0.27.0.0` `FtDualBackendParityScene` 同场景双轨基准与 `rendering/` 去 Three 收尾；`v0.28.0.0` 4 通道 Splat 高度场地形 (`FtTerrainClipmapAndSplatSystem`) + 移动端 60Hz 热控 DRS (`FtMobileThermalResolutionScaler`)；**`v0.29.0.0` 新增 100K+ GPU 实例化植被风场与角色拨草 (`FtInstancedFoliageAndWindSystem`)** | **#181（在建 · `v0.30.0.0`）**：渲染与环境 FX 五域合流桥 (`FtEnvironmentAndFxRenderBridge`) + `rendering/` 裸 `THREE.*` 持续清扫 | [FT-VM 手册](../FT_VirtualMesh_使用必读手册.md)<br>[渲染流程手册](../FTEngine_整体渲染流程与排障定位手册.md)<br>[FT_PBR 设计案](../rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md) |
| **02** | **光照、阴影、GI、水体与大气** | `foundation/virtual-mesh/`<br>`foundation/atmosphere/`<br>`foundation/dynamic-gi/`<br>`rendering/water/` `rendering/post-process/` | `PRODUCTION` | `32×18×24` 3D Clustered WebGPU 光照（0 StorageBuffer）+ Depth-Only BoxLight；`v0.20.1.0` 基础阴影封顶（WebGPU 4 平行光 + `FtShadowTierPolicy` 4K/2K + Scissored `FtShadowStaticDynamicCache`；WebGL2 1 平行光 1 级联退化 + 8 局部切片）；`v0.21.0.0` UE5 `16K²` VSM（稀疏页池 LRU + `Atlas ↔ VSM` 热切换）；3 档漫射 GI + 双 PMREM；`FTWater 2.1`；`Sky1` 大气云与三模雾 | **#178（在建）**：同场景双后端双支 MP4 公平画质对照；**#179**：移动端 60Hz 热控 DRS 调度器 | [GI/SH16/IBL 设计案](../rendering/PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md)<br>[水体植被后效案](../rendering/水体植被短毛Box家族与后效反射增强设计案.md) |
| **03** | **多相机栈、动作相机与过场编排** | `rendering/camera-stack/`<br>`world/camera/` `world/sequencer/` | `PRODUCTION` | `FtRenderCameraStack`（Overlay/PiP/分屏/32-bit Layer 剔除）+ `FtPipRenderTargetPool`；`SoulsCameraRig` 球扫防穿墙 + 屏门 Dither + 艾尔登法环软走廊锁怪（`±15°` 零甩头）；**`v0.26.0.0` 新增 5 轨过场与技能编排引擎 (`world/sequencer/` · `FtSequencerSchema` + `FtSequencerPlayer` 幂等 Scrubbing 与 0 漏发事件)** | **#178（在建）**：接入 `v1170` 全栈单关开场 3 秒运镜与实时 Scrubbing 实战验证 | [Camera 子域设计案](../world/Camera子域与SoulsCameraRig收敛设计案.md)<br>[锁怪相机研究案](../camera/艾尔登法环锁怪相机深度研究与改造设计案.md) |
| **04** | **异步流式、大世界与玩法系统** | `async-loader/` `world/`<br>`gameplay/` `core/` | `PRODUCTION` | `FtAsyncAssetLoader`（6 策略 + Worker 零拷贝 + `1.5ms/帧` 闸门）；`FtWorldPartitionStreamer`（64 区块流式 + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool`；`v0.27.0.0` `v1170` 14 域单关示范台；`v0.28.0.0` UE5 风格 GAS 技能标签 (`FtGameplayAbilityAndTagSystem`) 与商业多槽 CRC32/.bak 影子恢复存档迁移 (`FtSaveGameSlotManager`)；**`v0.29.0.0` 新增分支对话与 DAG 任务流 (`FtQuestAndDialogueGraph`) + 零依赖三语本地化表 (`FtLocalizationTable`)** | **#181（在建 · `v0.30.0.0`）**：`v1170` 全 14 域玩法大合流（GAS 冲刺/冷却 + 坏档影子恢复 + 分支对话任务链 + 三语热切 + PIE 100% 无损回滚） | [大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md)<br>[FTGraphics+Worker手册](../rendering/FTGraphics与WorkerJobs五行业务直连手册.md) |
| **05** | **空间音频 3A 引擎** | `audio/` | `PRODUCTION` | 空间音频引擎、手势解锁、限流抢占、`FtAudioOcclusionSolver` 声学遮挡曲线、`FtReverbZoneManager` 混响区、`FtAudioMixerSnapshots` 闪避、`FtSoundCueLibrary` 与 `FtAudioSourceSoaPool`；**`v0.22.0.0` 已打通 AI 听觉感知声学遮挡事件桥接** | 动态多轨交互式战斗音乐状态机（可选演进） | [架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **06** | **场景对象、SoA/ECS 与跨 3D 抽象层** | `foundation/scene-graph/`<br>`core/` `backend-adapter/` | `PRODUCTION` | `FtGameObject / Component / ScriptBehavior / FtSceneGraphWorld`、`FtEcsComponentPool` 16B SoA、`FtSceneTransactionBus`、`FtHierarchyNodeSnapshot`、`FtTime`；**`v0.24.0.0` 已封版**：`L1 backend-adapter/`（`IFtWeb3dBackendDriver` + `FtThreeCompatShim` `r155~r185+` + `FtThreeBackendDriver` + 零依赖 `FtMockWeb3dDriver` + `npm run audit:three` + 6 域解耦） | **#178**：`rendering/` 残余 `THREE.*` 收尾与双后端同场景基准描述器 | [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)<br>[GOM 数据驱动架构案](../architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md) |
| **07** | **物理、载具与 GPU 粒子** | `physics/` `physics-gpu/`<br>`Plugins/rapier3d/` | `PRODUCTION` | CPU 权威物理（32B BLAS BVH、Sphere/CapsuleCast、CCD、13 骨 Ragdoll）；`v0.20.1.0` `FtKinematicCharacterController` 商业级 KCC + `FtPhysicsJobStepper`；`FtVehicleSuspensionSystem`；WebGPU XPBD 粒子布料；**`v0.25.0.0` 新增 `FtCollisionLayerMatrix` 32×32 矩阵 + 8 类物理材质库 + `FtImpactSurfaceAudioBridge` 声学联动与局部布娃娃平滑融合** | **#178**：`v1170` 商业单关全栈 14 域实战合流验证 (`R6 [BATTLE_TESTED]`) | [PhaseH 物理与交互案](../physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) |
| **08** | **角色动画与运动手感** | `animation/` | `PRODUCTION` | FTAT v2 GPU 骨骼纹理（71 骨 float32）、魂系 4 层动作混合、UE5 运动手感核；**`v0.21.0.0` 新增商业级 `1D / 2D BlendTree`、上下半身 `BoneMask` 分层蒙版、精准 `AnimNotify` 事件帧与 `RootMotion` 根位移提取** | **#175**：动画适配去裸 `THREE.*` 直调 + 多角色实战调优 | [UE5 手感设计案](../animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md)<br>[魂系分层动作混合案](../animation/魂系分层动作混合与BoneTexture压缩技术设计案.md) |
| **09** | **AI 行为、寻路与群集** | `ai/`<br>`foundation/spatial-index/` | `PRODUCTION` | FSM / 行为树（Utility 打分）、统一空间索引、2.5D 多层流场、AI 调试 Gizmos 零 GC 快照；**`v0.22.0.0` 新增 `1,000+` 智能体 ORCA/流场 `WorkerJobSystem` 多线程批调度（主线程 `< 1.5ms`）+ 声学遮挡 AI 听觉感知事件桥接** | 大规模攻城/生态群集实战行为模板库 | [AI 调试 Gizmos 契约](../ai/AI调试区域Gizmos与零GC快照契约设计案.md)<br>[大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md) |
| **10** | **多人联机与状态同步** | `network/` | `PRODUCTION` | 28B 定长帧头、快照插值与 AOI 空间路由；**`v0.22.0.0` 新增 WebSocket / WebRTC DataChannel / Loopback 统一双模传输、客户端输入预测与权威回滚纠偏（CSP）+ 房间大厅与断线重连协议** | 真实弱网丢包/高抖动联机联调压测 | [架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **11** | **跨端输入映射系统** | `input/` | `PRODUCTION` | 统一输入上下文与触发器、键鼠 PointerLock、触屏与防冲突路由；`v0.20.1.0` `FtGamepadAndHapticsAdapter`（4 手柄 / SteamDeck + 震动）+ `FtInputBufferAndRebindStore`（防吞键输入缓冲 + 运行时改键）；`v0.23.0.0` 已打通游戏内 UI 手柄 2D 空间焦点导航 | 触屏虚拟摇杆与手柄热插拔提示联动 | [统一输入映射设计案](../input/统一输入映射上下文与触发器系统设计案.md) |
| **12** | **游戏内运行时 UI** | `ui/` | `PRODUCTION` | 1-DC 动态按需 3D SDF 矢量字（#175 经 `FtUiBackendBridge` 去裸 `THREE.*`）、`FtUiCompressedTextureLoader`（BC7/ASTC 4×4）；**`v0.23.0.0` 新增运行时轻量 UI 套件**：`FtGamepadSpatialFocusNavigator`（手柄 2D 空间导航）、`FtWorldSpaceHudCanvasBatcher`（500 血条 + 256 飘字单 Canvas 零 DOM 抖动）、`FtRuntimeGameHudWidgets`（小地图/背包/任务模板） | 结合完整示范单关验证全端 HUD 实战交互 | [2D/3D SDF 文字设计案](../ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md)<br>[跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md) |
| **13** | **`FTEditor 3.0` 与全景展示台** | `editor/`<br>`examples/showcase.html`<br>`examples/v1100-data-driven-gameobject-editor-demo.html`<br>`examples/v1170-full-engine-showcase.html` | `PRODUCTION` | 宋韵三主题 + `FtPanelFrame` 32px `[▾][↺][×]`（0 旧深蓝 / 0 Emoji / 0 `.innerHTML`）；固定 6 大 FT 菜单 + 级联子菜单；Unity/UE 层次大纲 + 检视器 + Gizmos 设置；嵌套 Prefab 舞台 (`FtPrefabStageEditorPanel`)；`v0.26.0.0` 真 PIE 沙箱 (`FtPlayInEditorSandbox`) + 底部 Timeline (`FtTimelineSequencerPanel`)；`v0.27.0.0` `v1170` 宋韵外壳 (`V1170ShowcaseUiShell`)；`v0.28.0.0` Content Drawer 6 类缩略图缓存 (`FtAssetThumbnailBakeCache`) + GAS/存档调试器 (`FtGasAndSaveInspectorPanel`)；**`v0.29.0.0` 新增任务对话与多语言调试面板 (`FtQuestAndLocalizationPanel`)** | **#181（在建 · `v0.30.0.0`）**：`FtEditorV030WorkbenchKit` 将 PIE/Timeline(含 Clip 左右边缘修剪)/Prefab 舞台/GAS/任务多语言面板全量挂入 `v1100` 旗舰工作台与固定 6 组 FT 菜单 | [FTEditor UX 总案](../design/DESIGN-TA-FTEDITOR-UX-001.md)<br>[面板一致性总案](../design/DESIGN-TA-PANEL-UNIFICATION-001.md)<br>[大纲/检视器/Gizmos 案](../design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md) |
| **14** | **工程调试、发布与文档体系** | `build-deploy/` `remote-debugger/`<br>`mcp/` `profiler/` `docs/` `tools/` | `PRODUCTION` | `WebBundlePackager` 多平台发布（`--release 0 B` 剥离编辑态与文档）、局域网 `RemoteDebugger`、15 工具 stdio MCP、`FtQuickStatisticsPanel / FtPassProfilerOverlay / FtFrameDebuggerPanel / FtLiveShaderRegistry`；**`v0.21.0.0` 零依赖离线帮助文档生成器 `tools/build-help-docs.mjs`**（49/49 文档零孤儿零死链）；**`v0.23.0.0` Chrome Trace 火焰图导出 + 5 平台发包预算体检器**；**#175 `tools/audit-three-usage.mjs` 只减不增守门** | 接入 `npm run audit:three` + 离线资产管线缩略图批烘焙 | [发包与远端调试总案](../design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)<br>[调试体系蓝图](../FTEngine_调试体系与远端真机调试蓝图.md)<br>[跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md) |

---

## 三、中长期战略节奏（2026 Q4 → 2027）

```mermaid
flowchart LR
  V20["v0.20.0.0 ~ v0.20.1.0 已封版<br/>编辑器3.0 + 阴影封顶 + KCC/多手柄<br/>docs/plan 计划中枢"]
  V21["#172 · v0.21.0.0 已封版<br/>UE5 VSM 16K²虚拟阴影<br/>1D/2D BlendTree + 帮助文档站点"]
  V22["#173 · v0.22.0.0 已封版<br/>千人AI群集/听觉感知<br/>CSP联机预测回滚 + 诊断面板"]
  V23["#174 · v0.23.0.0 已封版<br/>World Partition大世界流式<br/>运行时UI套件 + 火焰图/预算体检"]
  V24["#175 · v0.24.0.0 已封版<br/>跨Web3D框架抽象层 backend-adapter<br/>6域解耦 + audit:three 守门"]
  V25["#176 · v0.25.0.0 已封版<br/>FT-GPU-Particle 16K粒子/延迟贴花<br/>32×32物理矩阵 + 嵌套Prefab舞台"]
  V26["#177 · v0.26.0.0 已封版<br/>透明折射WBOIT/Mipmap预算<br/>5轨Sequencer + 真PIE/Timeline"]
  V27["#178 · v0.27.0.0 已封版<br/>v1170 14域全栈单关示范台<br/>WebGPU↔WebGL2同场景对比"]
  V28["#179 · v0.28.0.0 已封版<br/>4-Splat地形 + 60Hz热控DRS<br/>UE5 GAS/存档 + 6类缩略图"]
  V29["#180 · v0.29.0.0 已封版<br/>100K植被风场拨草 + DAG任务对话<br/>三语i18n表 + 任务多语言面板"]
  V30["#181 · v0.30.0.0 (2027元旦大收敛)<br/>渲染五域合流 + v1170 14域闭环<br/>v1100旗舰工作台全域挂接"]

  V20 --> V21 --> V22 --> V23 --> V24 --> V25 --> V26 --> V27 --> V28 --> V29 --> V30
```

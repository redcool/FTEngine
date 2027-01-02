# `FTEngine` 全特性演进路线图与 14 大模块成熟度全景（`v0.41.0.0 → v0.42.0.0`）

> **基线快照**：`FTEngine v0.41.0.0 → v0.42.0.0`（2027-01-02 · `v0.38.0.0` (#189) / `v0.39.0.0` (#190) / `v0.40.0.0` (#191) / **`v0.41.0.0` (#192 第 50 连：全光源 `Shadow Color` + 双模阴影 + `FtTransactionService` 统一撤销网关)** 均已封版；**当前在建决策 #193 · `v0.42.0.0`（历史第 51 连里程碑）**：全引擎 UI 防穿透双保险 + 3D 选框永久降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 播完自动归零与 3D 联动/可视化内嵌火焰图面板 + `v1120` `64²` 异步 Worker FFT 高帧与近远双色 Fresnel + 正交天空盒零闪烁与 `Sky1` 写实层云）  
> **关联文档**：[计划中枢导航](./README.md) ｜ [当前与下阶段细节计划](./NEXT_PLANS.md) ｜ [已完成里程碑归档](./COMPLETED_MILESTONES.md) ｜ [文档总入口](../README.md)

---

## 一、设计哲学与架构总纲

`FTEngine` 以 **Unity 6 的组件化开发效率** 与 **Unreal Engine 5 的现代渲染管线** 为双标杆，面向桌面 4K 轻 3A 与移动端高性能项目：

- **严格单向分层 DAG（`L0 → L4`）**：`foundation/*`（L0，零 DOM / 零 Three.js 硬依赖）→ `core / backend-adapter / async-loader / profiler / quality`（L1，跨 Web 3D 框架抽象隔离）→ `rendering / physics / physics-gpu / animation / ai / audio / network / input / ui`（L2）→ `world / rendering/pipeline`（L3）→ `editor / build-deploy / remote-debugger / mcp`（L4，正式发包 `0 B` 物理剥离）。
- **双轨零双份资产**：WebGPU 优先释放 VirtualMesh / 3D Clustered / 4096² Atlas / 16K² VSM / Compute 软光栅 / FT-TSR 算力，WebGL2 端通过 `FT-Instance / FT-StaticBatch / 6 变体零宏 FT_PBR` 保障低端移动与旧浏览器稳定满帧。
- **硬性工程红线**：热循环 `0 GC`、WebGPU 着色器 `<= 8` Storage Buffers、稳态 `0 BindGroup/帧`、不透明 `0-discard` 保 Early-Z、`FT_PBR <= 10` 变体（现 6 变体）、4 轮创建/销毁 `+0/+0`、全 `editor/` `0` 动态 `.innerHTML` / `0` 旧深蓝 / `0` Emoji、`audit-three-usage` 只减不增零泄漏守门、QA 双支 MP4 录屏实操终验。

---

## 二、14 大核心引擎域成熟度全景表（对齐 `v0.39.0.0 → v0.40.0.0` 代码真源）

> **成熟度图例**：`PRODUCTION`（生产级稳态）｜`ENGINE_READY`（核心完整并经真机实测）｜`IN_PROGRESS`（在建封顶/补强）｜`PLANNED`（已排期演进）

| # | 引擎能力域 | 代码主目录 | 当前成熟度 | `v0.39.0.0 → v0.40.0.0` 已实装核心能力 | 下一目标演进（`v0.40.0.0 → v0.41+`） | 现役文档 |
| :-: | :--- | :--- | :---: | :--- | :--- | :--- |
| **01** | **渲染四轨与材质系统** | `foundation/virtual-mesh/`<br>`foundation/terrain/` `foundation/foliage/`<br>`foundation/pbr-core/` `foundation/streaming/`<br>`foundation/vfx/` `rendering/parity/` | `PRODUCTION` | 四轨单靶合流（`FT-VM` + `FT-Instance` + `FT-StaticBatch` + `FT-SingleObject`）；`FT-SRPBatcher`；6 变体 `FT_PBR`；`FT-GPU-Particle` (`ft-gpu-particle`) 16K GPU 粒子 + 256 OBB 贴花；透明折射 WBOIT + Mipmap 预算；`FtDualBackendParityScene`；4-Splat 地形 + 60Hz 热控 DRS；100K+ 植被风场拨草 (`FtInstancedFoliageAndWindSystem`)；7 域渲染桥 + `GFX-06` Gamma 2.2 + 像素级 SSIM (`FtParityImageDiff`)；**`v0.36~v0.37` (#187/#188) Batch B+C 全部图形/L0 胖文件瘦身收官（`EnvironmentProbeSystem`/`SocketRegistry`/`SemanticTerrainGenerator`/`SsprPlanarReflectionPass`/`DeclarativeGpuVfxSystem` 全 `<=340L`）** | 结合真实项目烤机持续打磨多档画质与双端像素级自动化回归 | [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md)<br>[FT-VM 手册](../FT_VirtualMesh_使用必读手册.md)<br>[渲染流程手册](../FTEngine_整体渲染流程与排障定位手册.md) |
| **02** | **光照、阴影、GI、水体与大气** | `foundation/virtual-mesh/` `foundation/shadows/`<br>`foundation/atmosphere/` `foundation/dynamic-gi/`<br>`rendering/box-render/` `rendering/water/` `rendering/post-process/` | `PRODUCTION` | `32×18×24` 3D Clustered WebGPU 光照（0 StorageBuffer）+ Depth-Only BoxLight；`v0.20.1.0` 基础阴影封顶 (`FtShadowStaticDynamicCache`) + `v0.21.0.0` UE5 `16K²` VSM；`v0.39.0.0` (#190) 主太阳 CSM 真动静双层分离缓存；`v0.40.0.0` (#191) `FtHighFpsQualityPresets` + Power `FtBoxPostEffectsPass` + `FtCloudShadowProjection`；`v0.41.0.0` (#192) 全光源统一 `Shadow Color` + 双模 `r8` 透光/镂空阴影；**`v0.42.0.0` (#193) `WebGpuAtmosphereCompositePass` 正交零闪烁 + `Sky1` 写实多层卷云 + `FTWater 2.2` `64²` 异步 Worker FFT 高帧与近远双色 Fresnel (`nearWaterColor/farWaterColor/fresnelColorPower`)**；3 档漫射 GI | 结合 `FeiTuCart` 等真实项目主路径调优 120–240Hz 低热光影、云幕与水体 | [性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md)<br>[Power 包引用说明](../Power包的引用说明.md)<br>[水面交互物理计划](./WATER_INTERACTION_AND_PHYSICS_PLAN.md) |
| **03** | **多相机栈、物理透镜相机与过场编排** | `foundation/render-pipeline/`<br>`rendering/camera-stack/`<br>`rendering/post-process/`<br>`world/camera/` `world/sequencer/` | `PRODUCTION` | `FtRenderCameraStack`（Overlay/PiP/分屏/32-bit Layer 剔除）+ `FtPipRenderTargetPool`；`SoulsCameraRig` 球扫防穿墙 + 屏门 Dither + 软走廊锁怪；5 轨过场编排引擎 (`world/sequencer/`)；`v0.38.0.0` (#189) 保留经典小孔 `FTCamera` 并全新落地 `FTPhysicalLensCamera` 全栈；**`v0.39.0.0` (#190) `v0920` 主渲染链正式挂接 `WebGpuPhysicalLensPass` 实机可玩（Panini/Fisheye/Anamorphic/狙击镜 Eyebox 实时可见、切回小孔 0 开销）+ `FtPhysicalLensCameraComponent <= 230L` 瘦身** | 接入 `FeiTuCart` 实战与 `Sequencer` 过场焦距/光圈关键帧轨 | [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md)<br>[Camera 子域设计案](../world/Camera子域与SoulsCameraRig收敛设计案.md)<br>[锁怪相机研究案](../camera/艾尔登法环锁怪相机深度研究与改造设计案.md) |
| **04** | **异步流式、大世界与玩法系统** | `async-loader/` `world/`<br>`gameplay/` `core/` | `PRODUCTION` | `FtAsyncAssetLoader`（6 策略 + Worker 零拷贝 + `1.5ms/帧` 闸门）；`FtWorldPartitionStreamer`（64 区块流式 + IndexedDB + 原点漂移）+ `FtZeroGcObjectPool`；`v1170` 14 域示范台；UE5 风格 GAS 技能标签 (`FtGameplayAbilityAndTagSystem`)、CRC32/.bak 商业多槽存档 (`FtSaveGameSlotManager`)、DAG 任务对话 (`FtQuestAndDialogueGraph`) 与三语 i18n (`FtLocalizationTable`)；**`v0.37.0.0` (#188) 清零 `core/` 最后 3 处空 `catch` 达成全仓 `EMPTY_CATCH === 0` + `PrefabRegistry`/`StoryRunner` 瘦身 `<=340L`** | 开放世界大地图实战烤机与多项目存档模版复用 | [大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md)<br>[FTGraphics+Worker手册](../rendering/FTGraphics与WorkerJobs五行业务直连手册.md) |
| **05** | **空间音频 3A 引擎** | `audio/` | `PRODUCTION` | 空间音频引擎（`SpatialAudioEngine` 已瘦身 `<= 340L`）、手势解锁、限流抢占、`FtAudioOcclusionSolver` 声学遮挡曲线、`FtReverbZoneManager` 混响区、`FtAudioMixerSnapshots` 闪避、`FtSoundCueLibrary` 与 `FtAudioSourceSoaPool`；AI 听觉感知桥接 | 动态多轨交互式战斗音乐状态机（可选演进） | [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md)<br>[架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **06** | **场景对象、SoA/ECS 与跨 3D 抽象层** | `foundation/scene-graph/`<br>`core/` `backend-adapter/` | `PRODUCTION` | `FtGameObject / Component / ScriptBehavior / FtSceneGraphWorld`、`FtEcsComponentPool` 16B SoA、`FtSceneTransactionBus`、`FtHierarchyNodeSnapshot`、`FtTime`；`L1 backend-adapter/`（`IFtWeb3dBackendDriver` + `FtThreeCompatShim` + `FtThreeBackendDriver` + `FtMockWeb3dDriver`）；**`v0.37.0.0` (#188) 历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs`（全核心 + 全 `editor/` + 全示例层 100% 跨框架解耦清零裸 `THREE.*`）** | 接入第二真实 3D 后端（如 Babylon / WebGPU 原生直驱）无感热插拔演进 | [跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)<br>[GOM 数据驱动架构案](../architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md) |
| **07** | **物理、载具、弹道与粒子物理** | `foundation/physics-core/`<br>`physics/` `physics-gpu/`<br>`Plugins/rapier3d/` | `PRODUCTION` | CPU 权威物理（#187 拆解双巨石 `CollisionShapes 1352L` + `TriangleFlatBvh 858L` 至 `<=340L`）、`FtKinematicCharacterController` + `FtPhysicsJobStepper`、`FtVehicleSuspensionSystem`、32×32 碰撞矩阵 + 8 类物理材质声学、统一粒子双端步进器 (`FtParticlePhysicsStepper`)、**物理 5/5 分系统全部闭环**：弹道制导导弹 (`FtBallisticsAndMissilePhysics`) + 关节-粒子桥 + XPBD 绳索绞盘 (`FtRopeAndCableSystem`) + 结构预破碎 (`FtDestructibleFracturePhysics`) + 10 层刚体精确堆叠与 Rapier 桥 (`FtRigidBodyStackingSolver`) + 完整 15 轴刚体 SAT（`FtRigidContactManifold`）；**`v0.39.0.0` (#190) 新增场景动静阴影归属与休眠协调器 (`FtShadowMobilityTracker`，支持 `±100m` 原点漂移 0 误触发)** | 真实游戏项目重度物理烤机与多体性能调优 | [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md)<br>[统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md)<br>[PhaseH 物理与交互案](../physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) |
| **08** | **角色动画与运动手感** | `animation/` | `PRODUCTION` | FTAT v2 GPU 骨骼纹理（71 骨 float32）、魂系 4 层动作混合、UE5 运动手感核；商业级 `1D / 2D BlendTree`、上下半身 `BoneMask` 分层蒙版、精准 `AnimNotify` 事件帧与 `RootMotion` 根位移提取 | 多角色实战动作打磨与性能调优 | [UE5 手感设计案](../animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md)<br>[魂系分层动作混合案](../animation/魂系分层动作混合与BoneTexture压缩技术设计案.md) |
| **09** | **AI 行为、寻路与群集** | `ai/`<br>`foundation/spatial-index/` | `PRODUCTION` | FSM / 行为树（Utility 打分）、统一空间索引、2.5D 多层流场（**#187 `GridAStarAndFlowField 564L→<=340L` 瘦身**）、AI 调试 Gizmos 零 GC 快照；`1,000+` 智能体 ORCA/流场 `WorkerJobSystem` 多线程批调度（主线程 `< 1.5ms`）+ 声学遮挡 AI 听觉感知事件桥接 | 大规模攻城/生态群集实战行为模板库 | [AI 调试 Gizmos 契约](../ai/AI调试区域Gizmos与零GC快照契约设计案.md)<br>[大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md) |
| **10** | **多人联机与 UE 风格房间服** | `network/` | `PRODUCTION` | 28B 定长帧头、快照插值（**#188 `NetSnapshotInterpolator` 瘦身 `<=340L`**）与 AOI 空间路由；WebSocket / WebRTC / Loopback 双模传输与 CSP 预测回滚；UE 权威房间服 (`FtNetReplicationGraph` / `FtNetRpcRouter` / `FtAuthoritativeRoomServer`)；#187 升级 `FtNodeWebSocketServer` 支持 RFC 6455 多帧分片续传重组 | 多人项目实战联调与大规模房间压测 | [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)<br>[架构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md) |
| **11** | **跨端输入与 AI Agent 试玩** | `input/` `mcp/` | `PRODUCTION` | 统一输入上下文与触发器、键鼠 PointerLock、触屏与 4 手柄/震动/输入缓冲改键；`FtAgentPlaytestInputProvider`（语义操控/脚本队列/录制回放/人类按键即刻接管）、`250ms` 防抖与 `mcp/` 试玩桥；`InputManager` 与 `InputSourceAdapter` 双胖文件模块化瘦身（`<= 340L`） | 自动化回归试玩脚本库与真机手柄体验细磨 | [输入与 Agent 试玩计划](./INPUT_AND_AGENT_PLAYTEST_PLAN.md)<br>[统一输入映射设计案](../input/统一输入映射上下文与触发器系统设计案.md) |
| **12** | **游戏内运行时 UI** | `ui/` | `PRODUCTION` | 1-DC 动态按需 3D SDF 矢量字（经 `FtUiBackendBridge` 去裸 `THREE.*`）、`FtUiCompressedTextureLoader`（BC7/ASTC 4×4）；运行时轻量 UI 套件：`FtGamepadSpatialFocusNavigator`、`FtWorldSpaceHudCanvasBatcher`（500 血条 + 256 飘字零 DOM 抖动）、`FtRuntimeGameHudWidgets` | 结合真实游戏项目主路径实战交互打磨 | [2D/3D SDF 文字设计案](../ui/2D_DOM与3D动态SDF恒定像素描边文字设计案.md)<br>[跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md) |
| **13** | **`FTEditor 3.0` 与全景展示台** | `editor/` `world/transaction/`<br>`examples/showcase.html`<br>`examples/v1100-data-driven-gameobject-editor-demo.html`<br>`examples/v1170-full-engine-showcase.html` | `PRODUCTION` | 宋韵三主题 + `FtPanelFrame` 32px `[▾][↺][×]`（0 旧深蓝 / 0 Emoji / 0 `.innerHTML`）；固定 6 组 37 项 FT 菜单 + 级联子菜单；Unity/UE 层次大纲 + 检视器（#192 极简瘦身 + 全 3 类光源 `Shadow Color` + 材质双模阴影 + `FtPhysicalLensInspectorView`）+ `FtQuickStatisticsPanel` (#191 120/240Hz 红绿灯) + #192 `world/transaction/` 全 7 类实体删除撤销闭环；嵌套 Prefab 舞台 (`FtPrefabStageEditorPanel`) + 真 PIE (`FtPlayInEditorSandbox`) + Timeline (`FtTimelineSequencerPanel`) + `v1170` 外壳 (`V1170ShowcaseUiShell` / `V1170VisualFlameGraphModal`) + 任务多语言 (`FtQuestAndLocalizationPanel`) + `v1100` 融合套件 (`FtEditorV030WorkbenchKit` + `FtEditorV034SystemsDockKit <=230L`)；**#193 (`v0.42.0.0`) 全引擎双向 UI 防穿透 (`FtShowcaseHost.isEventInsideFtUi` + `data-ft-ui-block="1"`) 与 3D 选框降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 自动归零 3D 联动/可视火焰图面板** | 结合人类实机真鼠标反馈持续细磨工作台与示范台交互 | [Undo/Redo 审计](./AUDIT_2027_UNDO_REDO_SYSTEM.md)<br>[FTEditor UX 总案](../design/DESIGN-TA-FTEDITOR-UX-001.md)<br>[面板一致性总案](../design/DESIGN-TA-PANEL-UNIFICATION-001.md) |
| **14** | **工程调试、发布与文档体系** | `build-deploy/` `remote-debugger/`<br>`mcp/` `profiler/` `world/performance/` `docs/` `tools/` | `PRODUCTION` | `WebBundlePackager` 多平台发布（`--release 0 B` 剥离编辑态与文档）、局域网 `RemoteDebugger`、15 工具 stdio MCP、`FtQuickStatisticsPanel / FtPassProfilerOverlay / FtFrameDebuggerPanel / FtLiveShaderRegistry`；**`v0.40.0.0` (#191) `FtHighFpsThermalBudgetGovernor`（120/240Hz 4 级迟滞热控减负）+ `FtSplitScreenBudgetPolicy`（2P/4P 共享 CSM 省 3 次）**；零依赖离线帮助文档生成器 `tools/build-help-docs.mjs`（**59/59 文档零孤儿零死链，含性能宪法与 `Power包的引用说明.md`**）；Chrome Trace 火焰图 + 5 平台预算体检器；`tools/audit-three-usage.mjs` 永久焊死全仓 `0 files / 0 bareImports / 0 globalRefs` | 离线资产缩略图批烘焙与持续回归守门 | [性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md)<br>[发包与远端调试总案](../design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)<br>[跨 3D 框架抽象层手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md) |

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
  V30["#181 · v0.30.0.0 已封版<br/>渲染五域合流 + v1170 14域闭环<br/>v1100旗舰工作台全域挂接"]
  V31["#182 · v0.31.0.0 已封版<br/>FT-GPU-Particle正名 + FTWater 2.2<br/>双端粒子物理步进器与面板"]
  V32["#183 · v0.32.0.0 已封版<br/>刚体/柔体/布料/水体Compute<br/>AI Agent试玩输入 + 宋韵双面板"]
  V33["#184 · v0.33.0.0 已封版<br/>UE房间服/NetRole/Delta/RPC<br/>rendering+foundation 0裸Three"]
  V34["#185 · v0.34.0.0 已封版<br/>全editor 0裸Three + v1100收编4面板<br/>双份深度审计 + 弹道制导导弹物理"]
  V35["#186 · v0.35.0.0 已封版<br/>XPBD绳索绞盘 + 结构预破碎粒子化<br/>Gamma2.2+SSIM + v1100四浮窗零遮挡"]
  V36["#187 · v0.36.0.0 已封版<br/>10层刚体堆叠Rapier桥 + WS多帧分片<br/>双巨石瘦身 + 示例裸Three腰斩12→6"]
  V37["#188 · v0.37.0.0 已封版<br/>audit:three=0/0全仓清零 + 全仓0空catch<br/>15轴刚体SAT + Batch C 7胖文件收官"]
  V38["#189 · v0.38.0.0 已封版<br/>根治拖轴不动/大纲重复/搜索折叠/新建放Env<br/>FTPhysicalLensCamera全栈 + 宋韵检视面板"]
  V39["#190 · v0.39.0.0 已封版<br/>主太阳CSM真动静双层缓存 + Static阴影联动<br/>v0920物理透镜主链实机可玩 + Power包说明"]
  V40["#191 · v0.40.0.0 已封版<br/>120-240Hz高帧低热宪法 + 5档低热真源<br/>Power BoxPostEffects/云影 + Statistics红绿灯"]
  V41["#192 · v0.41.0.0 已封版 (第50连)<br/>全光源Shadow Color + 双模透光/镂空阴影<br/>FtTransactionService统一撤销 + Inspector瘦身"]
  V42["#193 · v0.42.0.0 (第51连里程碑)<br/>全引擎UI防穿透与选框z:20 + v1170真背包/Timeline/可视火焰图<br/>v1120 64²异步双色水体 + 正交天空盒/写实云层"]

  V20 --> V21 --> V22 --> V23 --> V24 --> V25 --> V26 --> V27 --> V28 --> V29 --> V30 --> V31 --> V32 --> V33 --> V34 --> V35 --> V36 --> V37 --> V38 --> V39 --> V40 --> V41 --> V42
```

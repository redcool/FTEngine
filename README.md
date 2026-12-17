# FTEngine（`v0.6.1.0` · 三层零拷贝架构 · 决策 #84 Wave 2：GPU AnimTexture 多子网格顶点配对根治 + 摄影机零自动旋/地面门顶防穿透/屋顶平滑 + 艾尔登法环锁怪重构）

宽基组件化 Three.js 轻 3A 引擎构件库（**`FTEngine → FTCommonTools(@ft/common/*) → Three.js` 三层严禁拷贝真单源直引**，**WebGL2 保底 + WebGPU 增强双轨**，运行期 12 域与开发期 `editor/` / 按需扩展 `Plugins/` 严格物理隔离；`v0.5.0.0` 彻底软归档 `physics/core/` 6 份历史镜像至 `.trash/2026-12-15_v0500_physics_core_mirrors/`，将 `scene-graph`、`compute-shader`、`worker-job-system` 正式沉淀至 `FTCommonTools v0.1.1.0`，全仓接入 `@ft/common/*` 真零拷贝直引并通过 `SourceCopyGuard` `0 ERROR / 0 WARNING` 守门）。

## 与 `FTCommonTools` 的分层边界（L0 → L4 单向 DAG）

- **L0 `../FTCommonTools`（`@ft/common/*` 纯算法零耦合中层底座 · `v0.1.5.2` `[BATTLE_TESTED]`）**：零 DOM、零 Three.js、零跨模块 `import`（`scene-graph`、`compute-shader`、`worker-job-system`、`physics-core`、`core-math`（`v0.1.5.2` 新增 `TwoBoneIkAndDamperMath` 零 GC 双骨解析 IK、临界阻尼弹簧与保单调俯仰曲线）、`world-streaming`、`data-memory`、`anim-texture`、`input-actions`、`audio-mixer`、`net-sync`、`static-dev-server`、`web-release-packager`、`qa-automation-toolkit` 等）。`FTEngine` 严禁物理拷贝 `FTCommonTools` 源码，一律通过 `@ft/common/*` 直接引用（Node 由 `FtWorkspaceLoader.mjs` 解析，浏览器开发期由 `VirtualMountAndImportMap` 注入，发布期由 `WebBundlePackager` 单源归集）。
- **L1 内核域（`core/`、`profiler/`、`quality/`）**：禁止依赖任何 L2~L4 业务域；`core/IPhysicsQueryContract.js` 解耦 L2 域，`core/AiDebugSnapshotContract.js` 提供零 GC AI 调试快照契约（默认关闭 `0 B`/0 开销）。
- **L2 独立能力域（`rendering/`[除 `pipeline/`]、`physics/`、`animation/`、`ai/`、`audio/`、`network/`、`input/`、`ui/`）**：严禁兄弟域平级静态循环 `import`。
- **L3 组合与世界域（`world/` + 唯一渲染白名单 `rendering/pipeline/FtWorldRenderPipeline.js`）**：按需编排 L1/L2，提供 5~10 行统一渲染门面与单段权威相机收口（`world/camera/`）。
- **L4 开发期专用域（`editor/`）**：正式发包经 `FTCommonTools` `WebBundlePackager` / `ReleaseBundleAuditor` 强制 **`0 KB` 物理剥离**（含 `editor/AiDebugGizmosOverlay.js`）。
- **随码伴随技术文档（`docs/` · 正式发包 `0 KB` 物理剥离）**：见 [`docs/README.md`](./docs/README.md)（按 13+1 Domain 1:1 收录全部 25 份已确认实现的技术设计案与规范；未实现待审提案与总导航见 `../SimpleFileBrain/EngineDev/Readme.md`）。
- **按需扩展插件（`Plugins/rapier3d/`）**：严禁被 `FTEngine/index.js` 或任意 L1~L3 域静态 `import`，未启用项目正式包增量严格 **`0 KB`**。

## 纯净 13+1 标准 Domain 域清单（`v0.2.0.0` 里程碑封版基线）

| 域编号 | 标准目录 | 层级 | 核心职责与已交付子域 | 里程碑状态 |
| --- | --- | --- | --- | --- |
| 01 | `core/` | L1 | 零拷贝透传 `sceneGraph`（`@ft/common/scene-graph`）与 `WorkerJobSystem` / `worker-jobs/*`（`@ft/common/worker-job-system`）、`AssetManager.js` + `asset-manager/AssetResourceDisposer.js`、`NumericGuards.js`、`DeviceDispatchTools.js`、`GpuResourceLifecycleContract.js`、`scene-spatial/`、`streaming/`、`IPhysicsQueryContract.js`、`InputActionContract.js`、`NavigationCostContract.js`、`ProxyVolumeContract.js`、`AiDebugSnapshotContract.js`、`EngineEventBus.js`、`FrameStageScheduler.js`、`SchemaMigration.js`、`AssetStreamingScheduler.js` | 已升级（`v0.5.0.0`） |
| 02 | `profiler/` | L1 | **`FT Statistics`（Unity+UE 混合性能面板与快捷指令台 · `v0.5.2.0` Phase M3）**：`FtConsoleCommandRouter`（20 条 UE `stat`/`r.*`/`anim.*`/`cam.*`/`phys.*`/`editor.Toggle` 指令 + Tab 补全 + `window.__ftConsole`）+ `FtStatisticsOverlay`（零每帧 DOM、多视图 `stat`、`setOverlayAutoCollapsed`、`rigid_procedural` 免误报、`bindRenderer`+`sampleAndUpdate` 零 `--` 空壳）+ `FtProfiler`（含 `anim`/`physics` 零 GC 槽）+ `GpuTimerQueryRing` + `PerfOverlayHud` | 已升级（`v0.5.2.0`） |
| 03 | `quality/` | L1 | 画质与预分配零重建 DRS 域（`QualityPresetMatrix` `Low/Medium/High/Ultra/Custom` + AF 四档 `1/4/8/16` + ASTC `6×6/8×8/4×4` + `DynamicResolutionScaler` 切档显存 `+0/+0`） | 已封版（`v0.2.0.0`） |
| 04 | `rendering/` | L2 / L3(`pipeline/`) | **`pbr/`（`v0.6.0.0` 决策 #84 B2 线性光照与 90° 墙角明暗根治：`FtPbrMaterialAdapter` + `FtPbrRuntimeShaders`，全光照/SSS/室内柔和半球补光/闪白/禁Bloom 严守 `<lights_fragment_end>` & `<opaque_fragment>` 线性阶段，0 sRGB后 `max()` 平切、默认 `uFtInteriorFloor=0`/`uFtDetailNormalStrength=0`、`DoubleSide` 防双翻、正交切线+`mat3(viewMatrix)` 细节法线，90° 墙角对比度与 `MeshStandardMaterial` 1:1 对齐）**、`common/`、`device/`、`graphics/`、`water/`、`foliage/`、`meshlet/`、`box-render/`、`sky/`、`terrain/`、`terrain-rvt/`、`interactive-field/`、`vfx/`、`shadows/`、`post-process/`、`reflections/`、`pipeline/`（`FtWorldRenderPipeline` `v0.6.0.0`） | 已升级（`v0.6.0.0`） |
| 05 | `physics/` | L2 | **CPU 权威物理包（零拷贝直引 `@ft/common/physics-core/*`）**：合流空间宽相 `PhysicsWorld`、`CameraSpringArm` 0 穿面 + `ScreenDoorDither`、16B SoA `XpbdParticleSolver`、`ForceFieldVolume`、`ClothSimulator`、`SoftBodyMetaballSystem`、`PhysicalAnimationBlender`、13 骨 `RagdollController`、`TriggerVolumeManager`、`JointConstraints`、`SleepingBodyManager`、`PhysicsDebugDrawer`、`ThreePhysicsAdapter` | 已升级（`v0.5.0.0`） |
| 05B | `physics-gpu/` | L2 | **独立 GPU 粒子物理包（`v0.5.3.0` Phase M4，与 `physics/` 彻底分路，零拷贝直引 `@ft/common/{compute-shader,worker-job-system}`）**：`GpuParticlePhysicsWorld`（XPBD 披风布料/爆炸碎块/液滴，按画质分档粒子上限）+ `BoneTextureCapsuleBridge`（WebGPU `@compute` 直接 `textureLoad` 共享 `BoneTexture` 0 CPU 回读，WebGL2 自动走零拷贝降级，直连 `FT Statistics` `stat phys`/`phys.GpuParticles`） | 已交付（`v0.5.3.0`） |
| 06 | `animation/` | L2 | **`MultiMeshBoneTextureValidator`（`v0.6.1.0` 决策 #84 B3：按骨骼名称校验重映射 `skinIndex` + 烘焙 `bindMatrix` 局部节点差分 + 独立 `boneInverses` 根空间专用图集，Idle/Run/360° Roll 逐顶点误差 `<0.015m`，成熟度 `[ENGINE_READY · 待 GW v0.4.1.0 实战磨练]`）**、`locomotion-feel/`、`action-combat/`、`CharacterAnimationComponent` + `createCharacterAnimationSystem`、`AnimationStateMachine`、`ft-animation/`、`character-camera-rig/`、`character-controller/`、`traversal-optics-kit/` | 已升级（`v0.6.1.0`） |
| 07 | `ai/` | L2 | `BehaviorTreeAndFsm`、`SquadCompanionAi`、`GridAStarAndFlowField`、模块化 2.5D `HierarchicalFlowField`（`444L` 主调度器 + `ai/flow-field/{FlowFieldGridMath,SectorPortalGraphBuilder,MacroPortalAStarSolver,LocalSectorFlowSolver}.js`）+ 深化 6 件套 + 零开销 `exportDebugSnapshot` 钩子 | 已升级（`v0.2.6.0`） |
| 08 | `world/` | L3 | **`camera/`（`v0.6.1.0` 决策 #84 B4：默认零自动旋转铁律 + 地面/斜坡/地下室/门顶横梁真物理球体扫掠与 `registerFloorAndDoorHeaderColliders` + 多盒屋顶 `<=0.45m` 缝隙桥接消突变 + 艾尔登法环锁怪相机重构：角速度上限/近身 `<=2.2m` 抗甩头/Boss 身高自适应俯仰/轻推切靶/0跳变脱锁，成熟度 `[ENGINE_READY · 待 GW v0.4.1.0 实战磨练]`）**、`EnvironmentMobilityAssist` + `TouchContextIntentResolver`、`SaveSystem` & `save-system/SaveChecksumAndStorage`、`weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` | 已升级（`v0.6.1.0`） |
| 09 | `audio/` | L2 | `SpatialAudioEngine`（Top-K `<=16` + `±100m` 漂移 + 共享外部 `audioMixer`/`AudioContext` 与总线输出不重复建上下文 + 无头回退）+ `DopplerAndReverbBus`（多普勒 + `ZonePortalGraph` 室内外混响 + Ducking 快照栈） | 已升级（`v0.2.5.0`） |
| 10 | `network/` | L2 | **工作室唯一权威运行期联机协议真源（`NETWORK_PROTOCOL_AUTHORITY`，Magic `0x4654` 冻结 28B 帧头）**：`NetSnapshotInterpolator`（稳态零 GC 预分配编码 + `protocolVersion u16 + serverTick u32` 非法版本拒收 + 延迟插值 + 预测回滚）+ `AoiAndParallelWorldRouter`（本地渲染偏移 vs 权威 FP64 严格隔离 + AOI + 平行世界 `worldName + QMRT`） | 已升级（`v0.2.5.0`） |
| 11 | `input/` | L2 | **`PlayerInputComponent`（`v0.5.7.0` 决策 #77 Wave 2：薄透传 `FTCommonTools v0.1.5.0` 6 项 `InputAssistProfile` & `UseItemOrCycle` & `AIM_ZOOM` + 零 GC 亚帧快按锁存 + 严守 `TC-INP-01` 零跨 L2 单向导入 + 控制台 `input.TouchOverlay`/`input.AutoGuard`/`input.AutoJump`）**、`InputSourceAdapter`（16B 二进制 `IControlInput`）+ `InputManager` | 已升级（`v0.5.7.0`） |
| 12 | `ui/` | L2 | **`TouchOverlayTheme` + `TouchSingleButtonOverlay`（`v0.5.7.0` 决策 #77 Wave 2：废土科幻极简美学（暗钢蚀刻表圈+暖琥珀/冷青弧+纯内联 SVG 0 emoji）+ 固定底板零重排 + `holdTargetFire`/非战斗穿透/战术药钮 + 防 PC 误弹 + 模态隐让 + `z-index<=25` + Pad 锁定双手 + 4 轮 `+0/+0`，成熟度 `[ENGINE_READY · 待 GW/RPG 实战磨练]`）**、`LocalizationManager` & `localization/I18nFormatterAndCharset`、`SdfTextCore` + `SdfTextRenderer`、`splitscreen-ui-timeline/`、`world-overhead-ui/`、`SafeAreaLayoutAdapter` | 已升级（`v0.5.7.0`） |
| 13 | `editor/` | L4 (`0 KB` 剥离) | **`Unity 风格真 FTEditor 工作台`（`v0.6.0.0` 决策 #84 B1：`EditorTransportBar` 顶部 Play/Pause/Next Frame/Colliders 线框 + `SceneGraphOutlinerPanel` 独立左侧树形交互与显隐/搜索/F聚焦 + `ObjectInspectorPanel`+`ObjectInspectionModel` 独立右侧全属性实时编辑 + `ViewportObjectPicker` 暂停态 3D Raycast 点选与 BoxHelper + `PhysicsColliderWireframeOverlay` + `createUnityEditorWorkspace`，4 轮 `+0/+0/+0 GPU` 且 `--release 0 B` 物理剥离，成熟度 `[ENGINE_READY · 待 GW v0.4.1.0 实战磨练]`）** + `FeelTuningInspectorPanel` + `mountFtDevToolsDefault.js` + `AiDebugGizmosOverlay.js` | 已升级（`v0.6.0.0`） |
| — | `Plugins/rapier3d/` | 按需插件 (`0 KB`) | `createRapier3dPlugin` + `PhysicsWorld.attachPlugin/detachPlugin` 热插拔 + 无 WASM 优雅回退原生核心 | 已封版（`v0.2.0.0`） |

## 常用验证命令

```powershell
# 1. 运行全部纯逻辑、DAG 防腐、零拷贝守门与 Node 单元测试（自动挂载 @ft/common 与 @ft/engine 解析器）
npm test

# 2. 启动零构建 WebGL2 / WebGPU 浏览器实机验证页（默认端口 4181；自动注入 /@ft-common 与 /@ft-engine Import Map）
node .\examples\dev-server.mjs
# 演示导航大厅（全 55 个 Demo 一键直达）：http://127.0.0.1:4181/examples/index.html

# 3. 无头 Chromium 真实 WebGL2 gl.compileShader() + 成对 gl.linkProgram() + WebGPU Dawn/Tint WGSL 全仓着色器编译门禁（决策 #62 Phase L1/L2A）
node .\tools\audit-shaders.mjs
npm run audit:shaders

# 4. 全量 Demo 链接可达性与无头 Chromium 0 报错巡检（ToolsDev 长期承接维护 · 决策 #50）
node .\tools\audit-demos.mjs
node .\tools\audit-demos.mjs --chromium --all
```

### 重点实机验证页速览
- **决策 #70 Phase M2-A（物理外球体摄影机 `R∈[0.24,0.28]m` + 门口 `±0.3m` Chatter Lock 零抽搐 + 4.2 细栏杆屏门透明 + `cam.DebugSphere 1` 实时遥测）**：`http://127.0.0.1:4181/examples/souls-camera-sphere-corridor-demo.html`
- **决策 #70 Phase M2-B（锁怪 `1-2` 连线 + `4m` 重甲 Boss 敌我双人同屏 `[-0.78,+0.78]` 安全框 + `<0.85m/>1.15m` 奇点滞回死区 + `cam.LockOnDebug 1`）**：`http://127.0.0.1:4181/examples/souls-camera-lockon-arena-demo.html`
- **决策 #70 Phase M1-B（三层零拷贝 `@ft/common/*` + Unity 风格 `SceneGraphWorld` 父子变换/`±100m` FP64 漂移零误差 + 真 Module Worker BFS）**：`http://127.0.0.1:4181/examples/phase-m1-zerocopy-scenegraph-demo.html`
- **决策 #67 引擎底座 6 大根治（Unity Statistics HUD / FTEditor 实时渲染调参 / 弹簧臂反侧过滤+贴顶滑移+地面底线 / 64³ FBM 柔云 / MSAA 4×+真 EdgeLuma FXAA）**：`http://127.0.0.1:4181/examples/decision67-playtest-root-fixes-demo.html`
- **Phase G-C + J-C 收官（5 行 `FtWorldRenderPipeline.graphics` 直连 + `P2-5` 768 粒子 XPBD 布料/融球 16B SoA Ping-Pong Worker & 爆炸力场 + `390×844×DPR=2×DRS=0.75×` 零裁切）**：`http://127.0.0.1:4181/examples/phase-gc-jc-pipeline-xpbd-demo.html`
- **Phase G-B + J-B（7 渲染模块收敛 `FTGraphics` 同帧实机 + `P1-3` 9 区块 BVH/`64³` 云噪 + `P1-4` 1,000 体软件遮挡剔除 Ping-Pong）**：`http://127.0.0.1:4181/examples/phase-gb-jb-converged-and-culling-demo.html`
- **Phase G-A + J-A（`FTGraphics` 薄 RHI 门面 + `WorkerJobSystem` 零拷贝 `P0-1` KTX2 & `P0-2` FlowField Ping-Pong + `390×844 × DPR=2 × DRS 0.75×` 0 裁切）**：`http://127.0.0.1:4181/examples/phase-ga-ja-graphics-worker-demo.html`
- **Phase L3B 刚需三件套实机（`SaveSystem` 脏档隔离自愈/旧裸档迁移 + `LocalizationManager` 热切直连 `SdfTextRenderer.prewarm()` 1 DC 零缺字 + `AnimationStateMachine` 1D 混合/帧事件/`anyState`）**：`http://127.0.0.1:4181/examples/phase-l3b-save-i18n-anim-fsm-demo.html`
- **Phase L3A 刚需三件套 + 室内均匀底光修复（`AssetManager` 按 Tag 4 轮 `+0/+0` + `TrailRenderer` 刀光/弹道零 GC 丝带含 `breakStrip`/HDR + `CameraImpulseAndHitstop` 顿帧/屏震 + `ThreePostProcessComposer` `uInteriorBlend` 全屏室内底光）**：`http://127.0.0.1:4181/examples/phase-l3a-trail-hitstop-asset-demo.html`
- **轨道 B 5 分钟三端真机 WebGPU vs WebGL2 基准对比页（GPU 探测 / 冷启热切计时 / `__ftProfiler` 三槽 / DRS `0.75×` / 可选 Pass `0 VRAM` / 3D SDF `1 DC` / AI Gizmos 4 层 / 触屏手柄态 / 一键导出 JSON）**：`http://127.0.0.1:4181/examples/track-b-device-benchmark.html`
- **L3 `world/camera` `SoulsCameraRig`（单段式弹簧臂 0 穿面 + Dither 细柱 + RPG 三态 `+0.35m` UI 抬升 + 4 档声明式运镜轨 + 零 GC 位姿快照）**：`http://127.0.0.1:4181/examples/world-camera-rig-demo.html`
- **3D 动态按需 SDF 恒定像素描边文字（`2m vs 30m` / `70°` 掠射角+墙雾遮蔽 / `1000+` 满槽 1 DC `+0/+0`）**：`http://127.0.0.1:4181/examples/phase-i4-sdf-text-demo.html`
- **后效全家桶 + WebGPU 任意平面 SSPR / WebGL2 IBL 静默降级 + `DRS 0.75×` 奇数视口防黑边**：`http://127.0.0.1:4181/examples/phase-i3-postprocess-sspr-drs-demo.html`
- **64 帧海面 + 植被踩草树风 + 4 层短毛 + BoxScan/BoxCloudShadow/BoxDecal + 6 核 VFX**：`http://127.0.0.1:4181/examples/phase-i2-world-water-foliage-box-vfx-demo.html`
- **贴图与 6+1 材质族对比（AF 四档 / 0 槽 POM 视差 / `RG+BA` 单层双法线 / 单 Pass 三层 4S 皮肤）**：`http://127.0.0.1:4181/examples/phase-i1-pbr-materials-demo.html`
- **真实 Three.js 重载大场景合体压测（9 块 HLOD + 71 骨机甲 + 双模式 × 双视口 + 4 轮显存 `+0/+0`）**：`http://127.0.0.1:4181/examples/stage-r4-real-world-stress-demo.html`
- **FTEditor 工作台（`Human` / `Agent >= 80%` 双布局直达）**：`http://127.0.0.1:4181/examples/ft-editor-demo.html?editor=1&layout=agent`

## 维护归属

- 引擎核心构件与 13+1 Domain 架构底座：`FTEngineMaster`（FT 引擎开发大师）
- 演示大厅与全量 Demo 巡检体系（`examples/dev-server.mjs`、`*.bat`、`tools/audit-demos.mjs`）：`ToolsDev` 长期承接维护（决策 #50）
- 仓库基线：`main` 分支（远程 `https://github.com/redcool/FTEngine.git`）

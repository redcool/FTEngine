# FTEngine（`v0.4.3.0` · 纯净 13+1 Domain 架构 · 决策 #67 双游人类试玩 6 大引擎底座根治）

宽基组件化 Three.js 轻 3A 引擎构件库（**WebGL2 保底 + WebGPU 增强双轨**，运行期 12 域与开发期 `editor/` / 按需扩展 `Plugins/` 严格物理隔离；`v0.4.0.0` 落地圆桌 `M-20261214-GRAPHICS-JOBS` 全部 7 条强制实施条款：① KTX2 容器解析/ZLIB 解压与源 `vkFormat` 同构守门下沉 `rendering/common/Ktx2HeaderAndFormatGuard.js` 与 L1 `core/worker-jobs/Ktx2BinaryCodec.js` 零循环；② 新增 `rendering/graphics/` 4 子单元（`renderBackend`/`computeBackend` 诚实拆口、`createFTGraphicsSync`、r170 物理 `bindRenderTarget`+Pass 1 `NoToneMapping`、`unpackAlignment=1`+0 额外纹理槽、0-VRAM 休眠、`FtProfiler` 内生 DC）；③ 新增 `core/worker-jobs/` 零拷贝通道与 `WorkerJobPoolWorker` `try/finally` 100% 归还缓冲（池 `<=4MiB/<=32MiB` 封顶、移动惰性 `<=2` 核、`--no-commercial` 硬短路、`P0-1` 整包零拷贝 KTX2 与 `P0-2` 2.5D FlowField Ping-Pong））。

## 与 `FTCommonTools` 的分层边界（L0 → L4 单向 DAG）

- **L0 `../FTCommonTools`（纯算法零耦合零件库）**：零 DOM、零 Three.js、零跨模块 `import`（`core-math`、`physics-core`、`world-streaming`、`data-memory`、`anim-texture`、`input-actions`、`audio-mixer`、`net-sync`、`web-release-packager`、`sync-ft-engine` 等）。
- **L1 内核域（`core/`、`profiler/`、`quality/`）**：禁止依赖任何 L2~L4 业务域；`core/IPhysicsQueryContract.js` 解耦 L2 域，`core/AiDebugSnapshotContract.js` 提供零 GC AI 调试快照契约（默认关闭 `0 B`/0 开销）。
- **L2 独立能力域（`rendering/`[除 `pipeline/`]、`physics/`、`animation/`、`ai/`、`audio/`、`network/`、`input/`、`ui/`）**：严禁兄弟域平级静态循环 `import`。
- **L3 组合与世界域（`world/` + 唯一渲染白名单 `rendering/pipeline/FtWorldRenderPipeline.js`）**：按需编排 L1/L2，提供 5~10 行统一渲染门面与单段权威相机收口（`world/camera/`）。
- **L4 开发期专用域（`editor/`）**：正式发包经 `FTCommonTools` `WebBundlePackager` / `ReleaseBundleAuditor` 强制 **`0 KB` 物理剥离**（含 `editor/AiDebugGizmosOverlay.js`）。
- **按需扩展插件（`Plugins/rapier3d/`）**：严禁被 `FTEngine/index.js` 或任意 L1~L3 域静态 `import`，未启用项目正式包增量严格 **`0 KB`**。

## 纯净 13+1 标准 Domain 域清单（`v0.2.0.0` 里程碑封版基线）

| 域编号 | 标准目录 | 层级 | 核心职责与已交付子域 | 里程碑状态 |
| --- | --- | --- | --- | --- |
| 01 | `core/` | L1 | `worker-jobs/`（`ZeroCopyJobChannel` + `BuiltinComputeKernels` P0-1/P0-2 + `SpatialAndCullingKernels` P1-3/P1-4 + `XpbdParticleKernels` & `XpbdZeroCopyChannel` P2-5 16B SoA XPBD/布料/融球与 WebGPU Compute 并轨 + `Ktx2BinaryCodec`，严守 0 `../` 与 `copiedBytes===0`）、`WorkerJobSystem.js`（4MiB/32MiB 封顶 + 移动惰性 `<=2` 核）、`WorkerJobPoolWorker.js`（`try/finally` 100% 归还缓冲）、`AssetManager.js` + `asset-manager/AssetResourceDisposer.js`、`NumericGuards.js`、`DeviceDispatchTools.js`、`GpuResourceLifecycleContract.js`、`scene-spatial/`、`streaming/`、`IPhysicsQueryContract.js`、`InputActionContract.js`、`NavigationCostContract.js`、`ProxyVolumeContract.js`、`AiDebugSnapshotContract.js`、`EngineEventBus.js`、`FrameStageScheduler.js`、`SchemaMigration.js`、`AssetStreamingScheduler.js` | 已收官（`v0.4.2.0`） |
| 02 | `profiler/` | L1 | Unity Statistics 风格零 GC 性能监控域（`GpuTimerQueryRing` WebGL2 异步查询池 + `FtProfiler` CPU/GPU/JSHeap/Particles 细分槽 + `PerfOverlayHud` 零每帧 DOM 折叠统计卡，`window.__ftProfiler.getSnapshot()` `schemaVersion: 2`） | 已升级（`v0.4.3.0`） |
| 03 | `quality/` | L1 | 画质与预分配零重建 DRS 域（`QualityPresetMatrix` `Low/Medium/High/Ultra/Custom` + AF 四档 `1/4/8/16` + ASTC `6×6/8×8/4×4` + `DynamicResolutionScaler` 切档显存 `+0/+0`） | 已封版（`v0.2.0.0`） |
| 04 | `rendering/` | L2 / L3(`pipeline/`) | `common/`（含下沉的 `Ktx2HeaderAndFormatGuard.js`）、`device/`、`graphics/`（`FTGraphics` 薄 RHI 4 子单元，Phase G-B 已收敛 7 个内部渲染模块零回归消费 `FTGraphics`）、`pbr/`、`water/`、`foliage/`、`meshlet/`、`box-render/`、`sky/`、`terrain/`、`terrain-rvt/`、`interactive-field/`、`vfx/`、`shadows/`、`post-process/`（`ThreePostProcessComposer` 瘦身 `<=450L`）、`reflections/`、`pipeline/`（`FtWorldRenderPipeline` `v0.4.2.0` 原生暴露 `pipeline.graphics` + `attachGraphics` 五行直连） | 已收官（`v0.4.2.0`） |
| 05 | `physics/` | L2 | 32B BLAS `TriangleFlatBvh`（与 `FTCommonTools/physics-core` 6/6 SHA-256 对齐）、合流空间宽相 `PhysicsWorld`、`CameraSpringArm` 0 穿面 + `ScreenDoorDither`、16B SoA `XpbdParticleSolver`、`ForceFieldVolume`、`ClothSimulator`、`SoftBodyMetaballSystem`、`PhysicalAnimationBlender`、13 骨 `RagdollController`、`TriggerVolumeManager`、`JointConstraints`、`SleepingBodyManager`、`PhysicsDebugDrawer`、`ThreePhysicsAdapter` | 已封版（`v0.2.0.0`） |
| 06 | `animation/` | L2 | `AnimationStateMachine` & `state-machine/StateTransitionEvaluator`（数据驱动状态图/优先级冷却/`anyState`/归一化帧事件 0 漏触 0 复触/1D 混合/1,000 帧 0 GC）、`ft-animation/`、`character-camera-rig/`（模块化 `ThirdPersonFollowCamera`、`BipedalMechAnimator`、`SkinnedModelCloner`、`HumanoidAnimationClipPlayer`、`WalkableSurfaceResolver`、`ExplorerLanternLightRig`）、`character-controller/`（模块化 `SoulsCharacterController` + `RollVelocityCurve`）、`traversal-optics-kit/` | 已升级（`v0.3.1.0`） |
| 07 | `ai/` | L2 | `BehaviorTreeAndFsm`、`SquadCompanionAi`、`GridAStarAndFlowField`、模块化 2.5D `HierarchicalFlowField`（`444L` 主调度器 + `ai/flow-field/{FlowFieldGridMath,SectorPortalGraphBuilder,MacroPortalAStarSolver,LocalSectorFlowSolver}.js`）+ 深化 6 件套 + 零开销 `exportDebugSnapshot` 钩子 | 已升级（`v0.2.6.0`） |
| 08 | `world/` | L3 | `SaveSystem` & `save-system/SaveChecksumAndStorage`（多槽/`autosave`/FNV-1a/脏档隔离自愈/复用 `SchemaMigration`/可插拔异步存储）、`camera/`（`SoulsCameraRig` + `CameraPoseSnapshot` + `CameraImpulseAndHitstop` & `ImpulseDecayMath` + `DeclarativeCameraTrackPlayer`）、`weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` | 已升级（`v0.3.1.0`） |
| 09 | `audio/` | L2 | `SpatialAudioEngine`（Top-K `<=16` + `±100m` 漂移 + 共享外部 `audioMixer`/`AudioContext` 与总线输出不重复建上下文 + 无头回退）+ `DopplerAndReverbBus`（多普勒 + `ZonePortalGraph` 室内外混响 + Ducking 快照栈） | 已升级（`v0.2.5.0`） |
| 10 | `network/` | L2 | **工作室唯一权威运行期联机协议真源（`NETWORK_PROTOCOL_AUTHORITY`，Magic `0x4654` 冻结 28B 帧头）**：`NetSnapshotInterpolator`（稳态零 GC 预分配编码 + `protocolVersion u16 + serverTick u32` 非法版本拒收 + 延迟插值 + 预测回滚）+ `AoiAndParallelWorldRouter`（本地渲染偏移 vs 权威 FP64 严格隔离 + AOI + 平行世界 `worldName + QMRT`） | 已升级（`v0.2.5.0`） |
| 11 | `input/` | L2 | `InputSourceAdapter`（16B 二进制 `IControlInput`）+ `InputManager`（键鼠/多手柄热插拔/移动端触屏 + `last-input-wins` + 径向死区 + 失焦全键归零防卡键 + Action Map） | 已封版（`v0.2.0.0`） |
| 12 | `ui/` | L2 | `LocalizationManager` & `localization/I18nFormatterAndCharset`（`zh-CN`/`en-US` 回退链/插值复数/`collectPrewarmGlyphs()` 直连 `SdfTextCore` 预热 0 缺字/切语广播）、`SdfTextCore` + `SdfTextRenderer`、`splitscreen-ui-timeline/`、`world-overhead-ui/`、`SafeAreaLayoutAdapter` | 已升级（`v0.3.1.0`） |
| 13 | `editor/` | L4 (`0 KB` 剥离) | `FTEditor v2.0` 全模块化双布局工作台（`FtEditorWorkbench` `530L` + `editor/workbench/*`；`FtEditorViewportController` `434L` + `editor/viewport/{ViewportMathAndPicking,ViewportMeshBatcher,ViewportStageBuilders,ViewportWebGl2Backend}.js` 全自动 `0 KB` 剥离；`Human`/`Agent >= 80%` + `window.__ftEditor` + 3D 箭头直拖 Gizmo + UE 虚拟文件夹 + 混合多场景 + `AiDebugGizmosOverlay.js`） | 已升级（`v0.2.6.0`） |
| — | `Plugins/rapier3d/` | 按需插件 (`0 KB`) | `createRapier3dPlugin` + `PhysicsWorld.attachPlugin/detachPlugin` 热插拔 + 无 WASM 优雅回退原生核心 | 已封版（`v0.2.0.0`） |

## 常用验证命令

```powershell
# 1. 运行全部纯逻辑、DAG 防腐、可选 Pass 0 开销与 v0.2.0.0 纯净 13+1 域 Node 单元测试
Get-ChildItem -Recurse -Filter "*.test.mjs" | Where-Object { $_.FullName -notmatch "\\(\.trash|tmp|node_modules)\\" } | ForEach-Object { $_.FullName } | ForEach-Object { node --test $_ }

# 2. 启动零构建 WebGL2 / WebGPU 浏览器实机验证页（默认端口 4181；访问 / 自动 302 跳转至 /examples/index.html）
node .\examples\dev-server.mjs
# 演示导航大厅（全 48 个 Demo 一键直达）：http://127.0.0.1:4181/examples/index.html

# 3. 无头 Chromium 真实 WebGL2 gl.compileShader() + 成对 gl.linkProgram() + WebGPU Dawn/Tint WGSL 全仓着色器编译门禁（决策 #62 Phase L1/L2A）
node .\tools\audit-shaders.mjs
npm run audit:shaders

# 4. 全量 Demo 链接可达性与无头 Chromium 0 报错巡检（ToolsDev 长期承接维护 · 决策 #50）
node .\tools\audit-demos.mjs
node .\tools\audit-demos.mjs --chromium --all
```

### 重点实机验证页速览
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

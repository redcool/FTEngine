# FTEngine（`v0.2.5.0` · 纯净 13+1 Domain 架构）

宽基组件化 Three.js 轻 3A 引擎构件库（**WebGL2 保底 + WebGPU 增强双轨**，运行期 12 域与开发期 `editor/` / 按需扩展 `Plugins/` 严格物理隔离；23 个历史过渡薄壳目录已于 `v0.2.0.0` 完整软归档至 `.trash/2026-12-13_v0200_legacy_shims/`；`v0.2.5.0` 落地决策 #62 Phase L2B 收官：① 践行 8 号文档拆解两大超千行巨石 `editor/FtEditorWorkbench.js`（→ `editor/workbench/*`，主控 `<700` 行）与 `animation/character-camera-rig/BipedalMechAnimator.js`（→ `MechRigProfilesAndMath`/`MechCombatActionOverlay`/`MechWeaponMountSync`，主控 `<800` 行）且 100% 保留原有导出与 `editor/` `0 KB` 剥离；② 清零 `NetSnapshotInterpolator.encodeSnapshot()` 与 `FtWorldRenderPipeline.update()` 热路径隐性堆分配（稳态 1,000 次零新对象/复用快照壳）；③ 明确 `FTEngine/network/`（`0x4654` 28B 冻结帧头）为工作室**唯一权威运行期联机协议真源**，并升级 `SpatialAudioEngine` 支持共享外部 `audioMixer` / `AudioContext` 避免双上下文分裂）。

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
| 01 | `core/` | L1 | `NumericGuards.js`、`DeviceDispatchTools.js`（三端设备画像 + 统一减动效策略 + Worker/同步透明分发）、`GpuResourceLifecycleContract.js`（跨 L2 共享 `UNPACK_ALIGNMENT=1` 安全上传与失上下文资源注册表）、`scene-spatial/`（32B `StaticFlatBvh` + `4m/16m/64m` 三层动态网格 + `ZonePortalGraph` + `UnifiedSceneSpatialIndex`）、`streaming/`（`ThreeRingStreamingController`）、`IPhysicsQueryContract.js`、`InputActionContract.js`、`NavigationCostContract.js`、`ProxyVolumeContract.js`、`AiDebugSnapshotContract.js`、`EngineEventBus.js`、`FrameStageScheduler.js`、`SchemaMigration.js`、`WorkerJobSystem.js`、`AssetStreamingScheduler.js` | 已升级（`v0.2.1.0`） |
| 02 | `profiler/` | L1 | 零 GC 性能监控域（`FtProfiler`、`FrameTimingTracker`、`RenderStatsCollector`、`MemoryTracker`、`PerfOverlayHud`，`window.__ftProfiler.getSnapshot()` `schemaVersion: 2` 6 组强契约 + `passTextureUnits max <= 16` + `postProcess` + `sdfText`） | 已封版（`v0.2.0.0`） |
| 03 | `quality/` | L1 | 画质与预分配零重建 DRS 域（`QualityPresetMatrix` `Low/Medium/High/Ultra/Custom` + AF 四档 `1/4/8/16` + ASTC `6×6/8×8/4×4` + `DynamicResolutionScaler` 切档显存 `+0/+0`） | 已封版（`v0.2.0.0`） |
| 04 | `rendering/` | L2 / L3(`pipeline/`) | `common/`（`ComputeShaderTools` 诚实降级+多 `@group`+单 Pass 合批 / `ShaderLibTools` / `GpuTextureAndBufferTools` / `DrsViewportAndUvMath` / `GlslWgslCommonSnippets` 兼容薄壳）、`device/`、`pbr/`（`FT_PBR` + 6+1 材质族/0 槽视差/`RG+BA` 双法线/单 Pass 三层 4S + `HybridForwardNormalPass` + `StandardMaterialDitherInjector` + `Ktx2` + `SphereFog`）、`water/`、`foliage/`、`meshlet/`、`box-render/`、`sky/`、`terrain/`（真高度场起伏/实时弹坑顶点刷新/4-Splat 语义着色/动态水波 `DataTexture` 着色器 + `autoMountMesh`）、`terrain-rvt/`、`interactive-field/`、`vfx/`、`shadows/`、`post-process/`（真 GPU `ThreePostProcessComposer` 预分配 RT 0 重建/禁硬件 Additive/奇数视口防黑边 + 全 11 可选 Pass `enabled=false` 严格 `0 VRAM/0 DC`）、`reflections/`（SSPR 3 阶段单 ComputePass 合批）、`pipeline/`（`FtWorldRenderPipeline` `v0.2.5.0` 零 GC `update()` 复用快照壳 + `.render(scene, camera)` + 真实 `onRebuildResources`） | 已封版（`v0.2.5.0`） |
| 05 | `physics/` | L2 | 32B BLAS `TriangleFlatBvh`（与 `FTCommonTools/physics-core` 6/6 SHA-256 对齐）、合流空间宽相 `PhysicsWorld`、`CameraSpringArm` 0 穿面 + `ScreenDoorDither`、16B SoA `XpbdParticleSolver`、`ForceFieldVolume`、`ClothSimulator`、`SoftBodyMetaballSystem`、`PhysicalAnimationBlender`、13 骨 `RagdollController`、`TriggerVolumeManager`、`JointConstraints`、`SleepingBodyManager`、`PhysicsDebugDrawer`、`ThreePhysicsAdapter` | 已封版（`v0.2.0.0`） |
| 06 | `animation/` | L2 | `ft-animation/`（独立运行期通用时间轴）、`character-camera-rig/`（L2 纯数学 `ThirdPersonFollowCamera` 保留稳定兼容 + `SkinnedModelCloner` + 模块化 71/50 骨驱动 `BipedalMechAnimator` `<800L` + `MechRigProfilesAndMath`/`MechCombatActionOverlay`/`MechWeaponMountSync` 零 GC 外挂武器同步 + `HumanoidAnimationClipPlayer` + `WalkableSurfaceResolver` + `ExplorerLanternLightRig`）、`character-controller/`、`traversal-optics-kit/` | 已升级（`v0.2.5.0`） |
| 07 | `ai/` | L2 | `BehaviorTreeAndFsm`、`SquadCompanionAi`、`GridAStarAndFlowField`、`HierarchicalFlowField` + 深化 6 件套（`AiPerceptionSystem`、`CombatTokenCoordinator`、`UtilitySelector`、`LocalAvoidanceRvoLite`、`SquadPatrolAndFlowCoordinator`、`AiLodScheduler`）+ 零开销 `exportDebugSnapshot` 钩子 | 已封版（`v0.2.0.0`） |
| 08 | `world/` | L3 | `camera/`（`SoulsCameraRig` 单段权威弹簧臂收敛 + 零 GC 只读 `CameraPoseSnapshot` + 4 档 `DeclarativeCameraTrackPlayer` + 兼容 RPG 三态 `+0.35m` UI 抬升 + L3 `ThirdPersonFollowCamera` 薄重导出）、`weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` | 已封版（`v0.2.0.0`） |
| 09 | `audio/` | L2 | `SpatialAudioEngine`（Top-K `<=16` + `±100m` 漂移 + 共享外部 `audioMixer`/`AudioContext` 与总线输出不重复建上下文 + 无头回退）+ `DopplerAndReverbBus`（多普勒 + `ZonePortalGraph` 室内外混响 + Ducking 快照栈） | 已升级（`v0.2.5.0`） |
| 10 | `network/` | L2 | **工作室唯一权威运行期联机协议真源（`NETWORK_PROTOCOL_AUTHORITY`，Magic `0x4654` 冻结 28B 帧头）**：`NetSnapshotInterpolator`（稳态零 GC 预分配编码 + `protocolVersion u16 + serverTick u32` 非法版本拒收 + 延迟插值 + 预测回滚）+ `AoiAndParallelWorldRouter`（本地渲染偏移 vs 权威 FP64 严格隔离 + AOI + 平行世界 `worldName + QMRT`） | 已升级（`v0.2.5.0`） |
| 11 | `input/` | L2 | `InputSourceAdapter`（16B 二进制 `IControlInput`）+ `InputManager`（键鼠/多手柄热插拔/移动端触屏 + `last-input-wins` + 径向死区 + 失焦全键归零防卡键 + Action Map） | 已封版（`v0.2.0.0`） |
| 12 | `ui/` | L2 | `SdfTextCore` + `SdfTextRenderer`（3D 动态按需 `512² R8` SDF 恒定像素描边文字 1 DC、`THREE_SDF_TEXT_*` 升级真 WebGL2 `GLSL3`、`enabled=false` 严格 `0 VRAM/0 DC`）、`splitscreen-ui-timeline/`、`world-overhead-ui/`、`SafeAreaLayoutAdapter`（`390×844` 中部 `>=50%` 3D 视区） | 已升级（`v0.2.3.0`） |
| 13 | `editor/` | L4 (`0 KB` 剥离) | `FTEditor v2.0` 模块化双布局工作台（主控 `FtEditorWorkbench` `<700L` + `workbench/{StylesAndDefaults,PanelsRenderer,QaProbe}`，`Human`/`Agent >= 80%` + `window.__ftEditor` + 3D 箭头直拖 Gizmo + UE 虚拟文件夹 + 混合多场景 + 动画/昼夜/天气/内联音频/VFX/AI/剧情/物理调试面板 + `AiDebugGizmosOverlay.js` 4 层色盲友好 AI 调试叠加层） | 已升级（`v0.2.5.0`） |
| — | `Plugins/rapier3d/` | 按需插件 (`0 KB`) | `createRapier3dPlugin` + `PhysicsWorld.attachPlugin/detachPlugin` 热插拔 + 无 WASM 优雅回退原生核心 | 已封版（`v0.2.0.0`） |

## 常用验证命令

```powershell
# 1. 运行全部纯逻辑、DAG 防腐、可选 Pass 0 开销与 v0.2.0.0 纯净 13+1 域 Node 单元测试
Get-ChildItem -Recurse -Filter "*.test.mjs" | Where-Object { $_.FullName -notmatch "\\(\.trash|tmp|node_modules)\\" } | ForEach-Object { $_.FullName } | ForEach-Object { node --test $_ }

# 2. 启动零构建 WebGL2 / WebGPU 浏览器实机验证页（默认端口 4181；访问 / 自动 302 跳转至 /examples/index.html）
node .\examples\dev-server.mjs
# 演示导航大厅（全 42 个 Demo 一键直达）：http://127.0.0.1:4181/examples/index.html

# 3. 无头 Chromium 真实 WebGL2 gl.compileShader() + 成对 gl.linkProgram() + WebGPU Dawn/Tint WGSL 全仓着色器编译门禁（决策 #62 Phase L1/L2A）
node .\tools\audit-shaders.mjs
npm run audit:shaders

# 4. 全量 Demo 链接可达性与无头 Chromium 0 报错巡检（ToolsDev 长期承接维护 · 决策 #50）
node .\tools\audit-demos.mjs
node .\tools\audit-demos.mjs --chromium --all
```

### 重点实机验证页速览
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

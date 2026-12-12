# FTEngine（`v0.1.11.0` · 13-Domain + 决策 #58 Phase J-3B 收官版：AI Debug Gizmos `0 KB` + `network` 冻结 + 轨道 B 基准页）

宽基组件化 Three.js 轻 3A 引擎构件库（**WebGL2 保底 + WebGPU 增强双轨**，运行期与开发期严格物理隔离）。

## 与 `FTCommonTools` 的分层边界（L0 → L4 单向 DAG）

- **L0 `../FTCommonTools`（纯算法零耦合零件库）**：零 DOM、零 Three.js、零跨模块 `import`（`core-math`、`physics-core`、`world-streaming`、`data-memory`、`anim-texture`、`input-actions`、`audio-mixer`、`net-sync`、`web-release-packager`、`sync-ft-engine` 等）。
- **L1 内核域（`core/`、`profiler/`、`quality/`）**：禁止依赖任何 L2~L4 业务域；`core/IPhysicsQueryContract.js` 负责彻底解耦 L2 `animation/` / `ai/` 与 `physics/`。
- **L2 独立能力域（`rendering/`[除 `pipeline/`]、`physics/`、`animation/`、`ai/`、`audio/`、`network/`、`input/`、`ui/`）**：严禁兄弟域平级静态循环 `import`。
- **L3 组合与世界域（`world/` + 唯一渲染白名单 `rendering/pipeline/FtWorldRenderPipeline.js`）**：按需编排 L1/L2，为业务游戏提供 5~10 行开箱即用统一门面与单段权威相机收口（`world/camera/`）。
- **L4 开发期专用域（`editor/` + 过渡薄壳 `ft-editor/`）**：正式发包经 `FTCommonTools` `WebBundlePackager` / `ReleaseBundleAuditor` 强制双路径 **`0 KB` 物理剥离**。
- **按需扩展插件（`Plugins/rapier3d/`）**：严禁被 `FTEngine/index.js` 或任意 L1~L3 域静态 `import`，未启用项目正式包增量严格 **`0 KB`**。

## 13+1 标准 Domain 域清单（`v0.1.11.0` 决策 #58 Phase J-3A~J-3B 收官基线）

| 域编号 | 标准目录 | 层级 | 核心职责与已交付子域 | 兼容过渡旧路径（保留至 `v0.2.0.0`） | 状态 |
| --- | --- | --- | --- | --- | --- |
| 01 | `core/` | L1 | `scene-spatial/`（32B `StaticFlatBvh` + `4m/16m/64m` 三层动态网格 + `ZonePortalGraph` + `UnifiedSceneSpatialIndex`）、`streaming/`（`ThreeRingStreamingController`）、`IPhysicsQueryContract.js`、`InputActionContract.js`、`NavigationCostContract.js`、`ProxyVolumeContract.js`、**`AiDebugSnapshotContract.js`（Phase J-3B 新增零 GC 6 通道 `Float32Array` 快照契约，默认关闭 0 内存/0 开销）**、`EngineEventBus.js`、`FrameStageScheduler.js`、`SchemaMigration.js`、纯 Transferable `WorkerJobSystem.js`、`AssetStreamingScheduler.js` | `scene-spatial/`、`world-scale-render/` | **Phase J-3B 升级（`v0.1.11.0`）** |
| 02 | `profiler/` | L1 | 零 GC 性能监控域（`FtProfiler`、`FrameTimingTracker`、`RenderStatsCollector`、`MemoryTracker`、`PerfOverlayHud` 零每帧 DOM 分配，`window.__ftProfiler.getSnapshot()` `schemaVersion: 2` 6 组强契约 + `passTextureUnits` 分 Pass `max <= 16` + `postProcess` + `sdfText` 扩展槽） | — | Phase I-4 封版（`v0.1.9.0`） |
| 03 | `quality/` | L1 | 画质与预分配零重建 DRS 域（`QualityPresetMatrix` `Low/Medium/High/Ultra/Custom` 含 `interiorMinAmbientFloor` + AF 四档 `1/4/8/16` + ASTC `6×6/8×8/4×4` + 视差/双法线 Detail/4S 档位 + `DynamicResolutionScaler` 切档显存 `+0/+0`） | — | Phase I-1 升级（`v0.1.6.0`） |
| 04 | `rendering/` | L2 / L3(`pipeline/`) | **`common/`（Phase J-3A 新增 `DrsViewportAndUvMath.js` + `GlslWgslCommonSnippets.js` 公共数学与双轨 Shader 片段）**、`device/`、`pbr/`（`FT_PBR` + `FtPbrPhaseI1Extensions` 6+1 材质族/0 槽视差/`RG+BA` 双法线/单 Pass 三层 4S + `HybridForwardNormalPass` + `StandardMaterialDitherInjector` + `Ktx2` + `SphereFog`）、`water/`（64 帧海面 + Gerstner 零 404 回退）、`foliage/`（草浪/踩草/树风/4 层短毛）、`meshlet/`、`box-render/`（`BoxSceneFog`/`BoxScan`/`BoxCloudShadow`/`BoxDecal`）、`sky/`、`terrain/`、`terrain-rvt/`、`interactive-field/`、`vfx/`（6 核 VFX）、`shadows/`、`post-process/`（`GtaoLite`/`SimpleBloom`/`SimpleDof`/`ToneMapping`+LUT/`AntiAliasing`，**全可选 Pass `enabled=false` 严格 `0 VRAM / 0 DC`**）、`reflections/`（WebGPU 任意平面 `SSPR`/WebGL2 IBL 静默降级）、`pipeline/`（`FtWorldRenderPipeline` `v0.1.10.0`） | `ft-pbr/`、`gpu-driven-render/`、`box-render/`、`sky-environment/`、`terrain-system/`、`terrain-rvt/`、`interactive-field/`、`vfx-runtime/`、`world-scale-render/` | **Phase J-3A 瘦身升级（`v0.1.10.0`）** |
| 05 | `physics/` | L2 | 32B BLAS `TriangleFlatBvh`（与 `FTCommonTools/physics-core` 6/6 SHA-256 对齐）、合流空间宽相 `PhysicsWorld`、`CameraSpringArm` 0 穿面 + 双档 `ScreenDoorDither`、16B SoA `XpbdParticleSolver`、`ForceFieldVolume`、`ClothSimulator`、`SoftBodyMetaballSystem`、`PhysicalAnimationBlender`、13 骨 `RagdollController` 休眠烘焙、`TriggerVolumeManager`、`JointConstraints`、`SleepingBodyManager`、`PhysicsDebugDrawer`、`ThreePhysicsAdapter` | `physics-kit/` | 已验收基线（`v0.1.0.0`） |
| 06 | `animation/` | L2 | `ft-animation/`（独立运行期通用时间轴）、`character-camera-rig/`（L2 纯数学 `ThirdPersonFollowCamera` 保留 100% 兼容 + `SkinnedModelCloner` + 71/50 骨驱动 + `HumanoidAnimationClipPlayer` + `WalkableSurfaceResolver` + `ExplorerLanternLightRig`）、`character-controller/`（魂系 10 态控制器 + `RollVelocityCurve`）、`traversal-optics-kit/`（攀爬翻越 + 望远镜测距） | `ft-animation/`、`character-camera-rig/`、`character-controller/`、`traversal-optics-kit/` | 已验收基线（`v0.1.0.0`） |
| 07 | `ai/` | L2 | `BehaviorTreeAndFsm`、`SquadCompanionAi`、`GridAStarAndFlowField`、`HierarchicalFlowField` + Stage R3B 深化 6 件套（`AiPerceptionSystem`、`CombatTokenCoordinator`、`UtilitySelector`、`LocalAvoidanceRvoLite`、`SquadPatrolAndFlowCoordinator`、`AiLodScheduler`）+ **Phase J-3B 零开销只读 `exportDebugSnapshot` 钩子** | `ai-kit/` | **Phase J-3B 升级（`v0.1.11.0`）** |
| 08 | `world/` | L3 | **`camera/`（Phase J-3A 新增 L3 相机子域：`SoulsCameraRig` 单段权威弹簧臂收敛 + 零 GC 只读 `CameraPoseSnapshot` + 4 档 `DeclarativeCameraTrackPlayer` + 100% 兼容 RPG 三态与 `+0.35m` UI 抬升 + L3 `ThirdPersonFollowCamera` 薄重导出）**、`weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` | `weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` | **Phase J-3A 扩建升级（`v0.1.10.0`）** |
| 09 | `audio/` | L2 | `SpatialAudioEngine`（3D 衰减 + Top-K `<=16` + `±100m` 漂移 + 无头回退）+ `DopplerAndReverbBus`（多普勒 + `ZonePortalGraph` 室内外混响 + Ducking 总线快照栈） | — | Stage R3C 完整交付（`v0.1.4.0`） |
| 10 | `network/` | L2 | **`NetSnapshotInterpolator`（冻结 28B 二进制帧头 `protocolVersion u16 + serverTick u32`、非法版本显式拒绝 + 延迟插值 + 预测回滚）+ `AoiAndParallelWorldRouter`（本地渲染偏移 vs 权威 FP64 严格隔离 `applyOriginShift` 0 污染 + 空间 AOI + 平行世界 `worldName + QMRT`）** | — | **Phase J-3B 冻结（`v0.1.11.0`）** |
| 11 | `input/` | L2 | `InputSourceAdapter`（16B 二进制 `IControlInput`）+ `InputManager`（键鼠/多手柄热插拔/移动端触屏 + `last-input-wins` + 径向死区 + 失焦全键归零防卡键 + Action Map） | `traversal-optics-kit/InputSourceAdapter.js` | Stage R3C 完整交付（`v0.1.4.0`） |
| 12 | `ui/` | L2 | `SdfTextCore.js` + `SdfTextRenderer.js`（**3D 动态按需 `512² R8` SDF 恒定像素描边文字 1 DC、`enabled=false` 严格 `0 VRAM/0 DC`**）、`splitscreen-ui-timeline/`、`world-overhead-ui/`（互斥双模 + CSS 逻辑视口无视 DRS）、`SafeAreaLayoutAdapter`（`390×844` 中部 `>=50%` 3D 视区） | `splitscreen-ui-timeline/`、`world-overhead-ui/` | **Phase J-3A 升级（`v0.1.10.0`）** |
| 13 | `editor/` | L4 (`0 KB` 剥离) | `FTEditor v2.0` 全功能双布局工作台（`Human`/`Agent >= 80%` + `window.__ftEditor` + 3D 箭头直拖 Gizmo + UE 虚拟文件夹 + 混合多场景 + 动画/昼夜/天气/内联音频/VFX/AI/剧情/物理调试全套面板 + **Phase J-3B 新增 `AiDebugGizmosOverlay.js` 4 层色盲友好 AI 调试区域叠加层，经 `FTCommonTools v0.0.1.35` 实证 `0 KB` 剥离**） | `ft-editor/`（双路径 `0 KB` 剥离） | **Phase J-3B 升级（`v0.1.11.0`）** |
| — | `Plugins/rapier3d/` | 按需插件 (`0 KB`) | `createRapier3dPlugin` + `PhysicsWorld.attachPlugin/detachPlugin` 热插拔 + 无 WASM 优雅回退原生核心 | — | 已验收基线（未启用严格 `0 KB`） |

## 常用验证命令

```powershell
# 1. 运行全部纯逻辑、DAG 防腐、可选 Pass 0 开销与契约 Node 单元测试
Get-ChildItem -Recurse -Filter "*.test.mjs" | Where-Object { $_.FullName -notmatch "\\(\.trash|tmp|node_modules)\\" } | ForEach-Object { $_.FullName } | ForEach-Object { node --test $_ }

# 2. 启动零构建 WebGL2 / WebGPU 浏览器实机验证页（默认端口 4181；访问 / 自动 302 跳转至 /examples/index.html）
node .\examples\dev-server.mjs
# 演示导航大厅（全 42 个 Demo 一键直达）：http://127.0.0.1:4181/examples/index.html

# 3. 全量 Demo 链接可达性与无头 Chromium 0 报错巡检（ToolsDev 长期承接维护 · 决策 #50）
node .\tools\audit-demos.mjs
node .\tools\audit-demos.mjs --chromium --all
```

### 重点实机验证页速览
- **Phase J-3B 收官 · 轨道 B 5 分钟三端真机 WebGPU vs WebGL2 基准对比页（GPU 探测 / 冷启热切计时 / `__ftProfiler` 三槽 / DRS `0.75×` / 可选 Pass `0 VRAM` / 3D SDF `1 DC` / AI Gizmos 4 层开关 / 触屏手柄态 / 一键导出 JSON）**：`http://127.0.0.1:4181/examples/track-b-device-benchmark.html`
- **Phase J-3A · L3 `world/camera` `SoulsCameraRig`（单段式弹簧臂 0 穿面 + Dither 细柱 + RPG 三态 `+0.35m` UI 抬升 + 4 档声明式运镜轨 + 零 GC 位姿快照）**：`http://127.0.0.1:4181/examples/world-camera-rig-demo.html`
- **Phase I-4 收官 · 3D 动态按需 SDF 恒定像素描边文字（`2m vs 30m` / `70°` 掠射角+墙雾遮蔽 / `1000+` 满槽 1 DC `+0/+0`）**：`http://127.0.0.1:4181/examples/phase-i4-sdf-text-demo.html`
- **Phase I-3 · 后效全家桶 + WebGPU 任意平面 SSPR / WebGL2 IBL 静默降级 + `DRS 0.75×` 奇数视口（`292×633`）防黑边**：`http://127.0.0.1:4181/examples/phase-i3-postprocess-sspr-drs-demo.html`
- **Phase I-2 · 64 帧海面 + 植被踩草树风 + 4 层短毛 + BoxScan/BoxCloudShadow(`isInterior`)/BoxDecal(`_BoxUpClip`) + 6 核 VFX（双模式零 404）**：`http://127.0.0.1:4181/examples/phase-i2-world-water-foliage-box-vfx-demo.html`
- **Phase I-1 · 贴图与 6+1 材质族对比（AF 四档 / 0 槽 POM 视差 / `RG+BA` 单层双法线 `8~16m` 淡出 / 单 Pass 三层 4S 皮肤 / `FT_Stylized` / `MatCap` / `FT_BakedUnlit` + 分 Pass `<=16` 槽 HUD）**：`http://127.0.0.1:4181/examples/phase-i1-pbr-materials-demo.html`
- **Stage R4 最终收官 · 真实 Three.js 重载大场景合体压测（9 块 HLOD + 71 骨机甲 + 双模式 × 双视口 + `?ftEditor=1&layout=agent` + 4 轮显存 `+0/+0`）**：`http://127.0.0.1:4181/examples/stage-r4-real-world-stress-demo.html`
- **Stage R3C 四大交互与联机域（`audio` / `network` / `input` / `ui` 双视口与 DRS 对齐）**：`http://127.0.0.1:4181/examples/stage-r3c-interactive-domains-demo.html`
- **Stage R3B AI 深化 6 件套（感知 / 8 怪站圈双池令牌 / Utility / 窄门 RVO-lite / 队长编队+共享 FlowField / AI LOD）**：`http://127.0.0.1:4181/examples/stage-r3b-ai-deepening-demo.html`
- **Stage R3A 渲染增强与后处理（`GTTone` + `EdgeLumaAA` + `DRS 0.75x` + `Dual-Paraboloid` + IGN Dither + `FtWorldRenderPipeline` 15/16 槽）**：`http://127.0.0.1:4181/examples/stage-r3a-rendering-postprocess-demo.html`
- **Stage R2 基础设施中枢（设备探测失上下文重建 + Worker/流式 + 6 组零 GC `PerfOverlayHud` + 四档/预分配 DRS）**：`http://127.0.0.1:4181/examples/stage-r2-profiler-quality-demo.html`
- **Phase A~H 全栈合体 Vertical Slice（`FtWorldRenderPipeline` + `FTEditor v2.0` 3D 箭头 Gizmo + 物理调试线框）**：`http://127.0.0.1:4181/examples/full-world-vertical-slice-demo.html`
- **FTEditor 工作台（`Human` / `Agent >= 80%` 双布局直达）**：`http://127.0.0.1:4181/examples/ft-editor-demo.html?editor=1&layout=agent`
- **物理 Phase H1~H3**：`physics-phase-h1-demo.html` / `physics-phase-h2-demo.html` / `physics-phase-h3-demo.html`
- **渲染增强 Phase G1~G2**：`sky-clouds-dual-fog-phase-g1-demo.html` / `env-probe-sh-phase-g2-demo.html`
- **地形/水体/交互雾 Phase F1~F3**：`terrain-phase-f1-demo.html` / `interactive-water-phase-f2-demo.html` / `fog-proxy-phase-f3-demo.html`
- **第三人称相机与 71 骨机甲验证页**：`http://127.0.0.1:4181/examples/character-camera-rig-demo.html`

## 维护归属

- 引擎核心构件与 13-Domain 架构底座：`FTEngineMaster`（FT 引擎开发大师）
- 演示大厅与全量 Demo 巡检体系（`examples/dev-server.mjs`、`*.bat`、`tools/audit-demos.mjs`）：`ToolsDev` 长期承接维护（决策 #50）
- 仓库基线：`main` 分支（远程 `https://github.com/redcool/FTEngine.git`）

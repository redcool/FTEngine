# FTEngine

宽基组件化 Three.js 轻 3A 引擎构件库（L3 装配层，WebGL2 保底 + WebGPU 增强双轨）。

## 与 `FTCommonTools` 的分层边界

- **`../FTCommonTools`（L1 / L2 零件库）**：零互相 `import`、零渲染引擎强绑定的纯逻辑零件（`core-math`、`world-streaming`、`data-memory`、`anim-texture` 数学编解码、`input-actions`、`audio-mixer`、`csv-binary-table` 等）。
- **`FTEngine`（L3 引擎构件库）**：按引擎设计哲学将 `FTCommonTools` 零件与 Three.js（WebGL2 / WebGPU）组合为开箱即用的宽基构件，供全部废土宇宙游戏项目按需装配，杜绝各项目重复编写渲染与编排胶水代码。

## 核心架构约束

1. **WebGL2 / WebGPU 双轨兼容（SteamDeck 硬约束）**：WebGL2 为长期保底基线，WebGPU（TSL / WGSL Compute）为高配增强通道。
2. **宽基按需装配**：拒绝深层继承树与封闭巨石框架，按功能目录独立拆分 ES Module 构件，游戏项目按需引用。
3. **纯逻辑可单测**：每个构件将纯数学/配置契约与 Three.js 适配层分离，保证 Node 端可独立运行 `node --test`，并配备零构建浏览器实机验证页（`examples/`）。
4. **工程纪律**：遵循 `../SimpleFileBrain/docsRules/Agent工作纪律.md` 与 `Agent代码工程纪律.md`；临时文件放 `tmp/`，删除一律移入 `.trash/`，严禁提交任何商业素材。

## 规划构件清单

| 构件目录 | 职责定位 | 状态 |
| --- | --- | --- |
| `physics/` | 决策 #50 Phase H1~H3 收官正式统一运行期物理目录（与 `FTCommonTools/physics-core/` `v0.0.1.28` 6/6 SHA-256 比特对齐，严禁静态导入 `Plugins/rapier3d/`）：合流 `UnifiedSceneSpatialIndex` 32B TLAS→BLAS + `CameraSpringArm` 0 穿面 + 双档屏门 Dither + 16B SoA `XpbdParticleSolver` + `ForceFieldVolume` + `ClothSimulator` + `SoftBodyMetaballSystem`（1-DC SDF 融球/PBF 液滴/Shape-Matched 碎块含四元数）+ `PhysicalAnimationBlender` + 13 骨 `RagdollController`（休眠烘焙 0 开销）+ `TriggerVolumeManager` + `JointConstraints` + `SleepingBodyManager` + 零 DOM `PhysicsDebugDrawer` | 已收官待 `PM_Ops` 验收（`v0.0.1.31` / `T-20261210-020`） |
| `Plugins/rapier3d/` | 决策 #50 Phase H3 按需重型动力学插件（`createRapier3dPlugin` + `PhysicsWorld.attachPlugin/detachPlugin` 热插拔 + 无 WASM 优雅回退原生核心；严禁被根入口/physics 静态导入，未启用项目正式包增加严格 `0 KB`） | 已收官待 `PM_Ops` 验收（`v0.0.1.31` / `T-20261210-020`） |
| `sky-environment/` | 决策 #48 大世界渲染增强 Phase G1~G2 收官独立运行期环境渲染构件（`ProceduralSkyAndClouds` 顶点散射 + `0.032/0.06` 1-Tap 3D 远景云；`SphericalHarmonicsCore` 精确立体角确定性积分 + `SH9_Irradiance` 112B & `SH16_Radiance` 192B 双模式 + Hanning 抗振铃 + CPU 线性预混；`EnvironmentProbeSystem` 统一 IBL+SH 单盒双控 + Top-2 探针混合/Box Projection + 分帧 `64²/128²` PMREM 烘焙 4 轮显存 `+0/+0` + Phase E 室内可读底光保护） | 已验收基线（`v0.0.1.28` / `f6daad7` / `T-20261210-014`） |
| `box-render/` | 统一中后期代理体家族（`ProxyVolumeBase` 全家族每帧 1 次共享 `Color+Depth`、`Quad` 3 顶点全屏大三角 `frustumCulled=false`、`Box`/`Sphere` `BackSide` + 球体省像素 `>=35%`）+ `BoxLighting` + `BoxPostEffects` + Phase F3/G1 `BoxSceneFog`（`DualTiling` 2 层纹理域扭曲 `COUNT=1` 省 70%+ 开销 / `HybridRaymarch` 3~4 步混合 / `ClassicRaymarch` 三档统一内核 + `128²` 无缝程序化雾噪声 + `AdvectDecay` 劈雾回笼 + `WarFog` + 提灯散射 + 防血条穿帮）+ `BoxDecal` 延迟贴花池 | 已升级待 `PM_Ops` 验收（`v0.0.1.27` / `T-20261210-013`） |
| `gpu-driven-render/` | WebGPU GPU-Driven 软件 Meshlet 完整管线 + Phase D 二级 Compute 剔除（`TwoStageBvhMeshletCuller` 消费 32B `StaticFlatBvh` → 幸存实例展开 Meshlet + Two-Phase 零闪帧补画）与 WebGL2 保底轨（`SoftwareOccluderRasterizer` Top 20~50 大墙体 `128×64` 软光栅直喂 `HiZOcclusionPyramid`，城墙后剔除率 `>= 55%`）+ `PrefabGpuDrivenBridge`、`BoxRender`/WBOIT 与千人群怪 `anim-texture` 蒙皮 | 已验收基线（`v0.0.1.19` / `8fc194e` / `T-20261209-019`） |
| `interactive-field/` | 决策 #44 大世界架构 Phase F2「一场三用」局部动态滚动场（`LocalInteractiveField2D` 跟随主角整像素滚动 `256×256` Ping-Pong RT，显存 `<1MB`、单步 `<0.15ms`、0 GC；一套底盘切换 `Wave` 水波尾迹、`AdvectDecay` 浓雾劈路顺风回笼、`SpringDecay` 踩草倒伏回弹三核，原生兼容 `±100m` 原点漂移零跳变） | 已交付待 `PM_Ops` 验收（`v0.0.1.22` / `T-20261210-005`） |
| `terrain-system/` | 决策 #44 大世界架构 Phase F1/F2 开放世界地形、深度水体与 3 层轻量化水花底座（`SemanticTerrainGenerator`、`TerrainMaterialSystem`、`DeformableHeightField`、`TerrainMeshletBuilder`；Phase F2 新增 `SplineWaterRenderer` 岸线柔边/Beer-Lambert 深度吸收/全血双层法线与省电无 normal 动态 V 字白沫 + `WaterSplashSystem` 3 层水花组合拳：Wave 波动场 + 复用 `SharedVfxPool` 慢走 0 粒/疾跑外骨骼 4~12 粒显存 `+0/+0` + 徒步 6s/机甲 10s `wetHeight` 湿润反光） | 已升级待 `PM_Ops` 验收（`v0.0.1.22` / `T-20261210-005`） |
| `terrain-rvt/` | 决策 #41 大世界架构 Phase D 收官开放世界多通道地表 RVT（`RuntimeVirtualTextureTerrain` 固定预算页表 + 物理瓦片缓存 LRU 原地复用、6~8 层地表混合降至严格 `2` 次片元纹理采样、永久弹坑/战车车辙/机甲脚印增量标脏不重绘干净瓦片、4 轮跨 100m 区块迁移显存净增严格 `+0/+0` 与 `dispose()` 归零） | 已验收基线（`v0.0.1.19` / `8fc194e` / `T-20261209-019`） |
| `vfx-runtime/` | 引擎路线 `W3` 共享池化 VFX、四参废土做旧材质 + 决策 #46 Stage 3 独立运行期 5 段式声明式 GPU VFX 执行器（`VfxRecipeSchema` / `DeclarativeGpuVfxSystem` 无节点图，WebGPU WGSL Compute 契约 + WebGL2 复用 `SharedVfxPool` 4 轮显存 `+0/+0`，联动全局风与局部滚动场、`±100m` 漂移零误差） | 已升级待 `PM_Ops` 验收（`v0.0.1.26` / `T-20261210-011`） |
| `physics-kit/` | 引擎路线 `W4` 轻量纯 JS 物理与高速连续碰撞检测（`CollisionShapes` 胶囊/旋转 OBB 15 轴 SAT/射线与宽相 `SpatialHashGrid`、`ContinuousCollisionSweeper` 120 km/h 越野撞 `0.25m` 薄墙零隧穿子步 CCD + 穿甲弹扫掠与跳弹反射角/等效斜甲、`PhysicsWorldAdapter` 100m 原点漂移不变性与可选 Rapier WASM 插件口） | 已验收基线（`v0.0.1.10` / `be65ed1` / `T-20261208-013`） |
| `scene-spatial/` | 决策 #41 大世界架构 Phase A 统一空间底盘（`StaticFlatBvh` 32B/节点离线 SAH 线性 BVH + `MultiScaleSpatialGrid` 4m/16m/64m 三尺度动态网格防 Teapot 退化 + `ZonePortalGraph` 室内外门洞开关与零配置回退 + `UnifiedSceneSpatialIndex` 六方复用：渲染/物理宽相/AI 感知/联机 AOI/射线拾取/3D 音频 Top-K 裁切，全链路 100m 漂移 0 误差） | 已验收基线（`v0.0.1.16` / `ffc10e5` / `T-20261209-014`） |
| `ft-pbr/` | 决策 #41/#44 大世界架构 Phase B/F3 双轨材质、重纹理管线与全局大气雾（`FtPbrShaderCore`、`MaterialTableBuffer`、`Ktx2RuntimeTranscoder`、`TextureArrayAndMipStreamer`；Phase F3 新增 `SphereFogSystem` 真球形距离 + `smoothstep` 无硬接缝 + 2 行太阳前向 Mie 散射 + 移动 4 / 桌面 16 槽位 + 室内不压暗与 `90m` 剪影护航，0 额外 Pass） | 已升级待 `PM_Ops` 验收（`v0.0.1.23` / `T-20261210-006`） |
| `world-scale-render/` | 决策 #41/#44/#50 全栈统一门面与大世界调度（**`FtWorldRenderPipeline` 5~10 行即用 Phase A~H 统一门面**，聚合 `ThreeSkyAndProbeAdapter` / `ThreeTerrainAndWaterAdapter` / `ThreeDayTimeWeatherAdapter` / `ThreePhysicsAdapter`、`activeTextureUnits <= 16`、`±100m` 漂移 `0.000000m` 与 `dispose()` 归零；含 `ThreeRingStreamingController`、`EventDrivenCsmShadowSystem`、`ProceduralFoliageScatterer`） | 终极收官待 `PM_Ops` 验收（`v0.0.1.32` / `T-20261210-016`） |
| `ai-kit/` | 引擎路线 `W5` + 大世界架构 Phase A/E 层次化群体寻路升级（`BehaviorTreeAndFsm`、`SquadCompanionAi`、`GridAStarAndFlowField` 零破坏保留；`HierarchicalFlowField` 支持 `(sx, floorId, sz)` 2.5D 多层废楼/洞穴叠层寻路、跨楼梯/斜坡/梯子/单向塌陷口 `VerticalPortal`、`hasMultiFloorLineOfSight` 隔楼板视线隔离、活跃扇区按需 LRU 零 GC 缓冲池、动态障碍刷新与 100m 漂移 0 误差） | 已升级待 `PM_Ops` 验收（`v0.0.1.20` / `T-20261209-020`） |
| `splitscreen-ui-timeline/` | 引擎路线 `W6` 本地 2P 同屏双视口管理器、分层 UI 焦点栈与确定性动作时间轴（`SplitScreenViewportManager` 1P↔2P 左右/上下像素零缝隙 Scissor 双视口与 `OpticsSpotterRig` 视口同步、`LayeredUiFocusStack` 五级模态拦截复焦与 1P/2P 焦点隔离、`ActionTimeline` 判定窗/顿帧 hitstop/回溯 seek 与 `cancelWindow` 连招取消） | 已验收基线（`v0.0.1.12` / `c4ec4bc` / `T-20261209-003`） |
| `ft-animation/` | 决策 #46 独立运行期通用属性时间轴内核（置于 `ft-editor/` 之外确保正式包 `0 KB` 剥离后照常播放：`FtAnimationClip` `*.anim.json` 校验归一化、`FtAnimationEvaluator` `step/linear/cubicBezier/hermite` 误差 `<1e-5` 零 GC 确定性采样、`FtAnimationPlayer` 播放/事件派发与 `FtAnimationTargetBinder` 通用点路径绑定，直接支撑未来 `DayTimeAnimation` 与雷电曲线） | 已交付待 `PM_Ops` 验收（`v0.0.1.24` / `T-20261210-009`） |
| `weather-daytime/` | 决策 #46 独立运行期昼夜与雨雪风雷天气内核（置于 `ft-editor/` 之外确保正式包 `0 KB` 剥离后照常运行：`DayTimeSystem` 多预设单激活 + 复用 `ft-animation/` + 6 锚点 + Phase C CSM 太阳角度阈值 `0-DC` 保护；`WeatherSystem` 雨雪风雷 5 态转移表 + 联动 `FT_PBR` 湿润/积雪/全局风/闪电曲线 + 纯数据 `gameplayModifiers` 事件总线） | 已交付待 `PM_Ops` 验收（`v0.0.1.25` / `T-20261210-010`） |
| `ft-editor/` | 决策 #37/#38/#46 `FTEditor` v2.0 Stage 1~3 全功能双布局工作台（`Human`/`Agent >= 80%` + `window.__ftEditor`、UE 虚拟 Folder、混合多场景 FP64、Play 单物 Apply、`FTAnimation`/`DayTime`/`Weather`/内联音频、`VfxRecipeEditorPanel` 5 段堆栈、`AiNavAndFlowFieldPanel` 2.5D 导航与活体 A*、`CharacterAnimClipPanel` 裁剪与事件帧、`WorldToolsAndPalettePanel` 样条/雾盒/资产/材质球，正式包 `0 KB` 剥离） | 已收官待 `PM_Ops` 验收（`v0.0.1.26` / `T-20261210-011`） |
| `story-runtime/` | 决策 #38 通用配置化剧情运行时（双项目共用，零 DOM / 零 CDN：`StorySchemaValidator` `.story.json` Schema v1.0 静态校验、`StoryRunner` 确定性状态机支持 6 类原子指令 + `parallel` + `playFromStep` + `skip()` 保底提交 `state` + `serializeState/restoreState`、`StoryWorldAdapter` 直连 `ai-kit` A* 绕墙寻路与 `follow` 防卡死收敛） | 已验收基线（`v0.0.1.14` / `76b5272` / `T-20261209-011`） |
| `world-overhead-ui/` | 决策 #39 通用世界空间头顶标牌与迷你三槽状态条（`WorldOverheadAnchorProjector` 零 DOM 3D→2D 投影/背面剔除/距离淡隐/防重叠/`?` 与 `!` 映射/`HT≥80%` 过热判定 + `WorldOverheadHudOverlay` 零每帧 DOM 分配固定池化覆层） | 已验收基线（`v0.0.1.15` / `ad4750d` / `T-20261209-013`） |
| `character-camera-rig/` | 跨项目复用的魂系/老头环模式标准 3rd 背后相机（`damping=0` 中心直随 + 5 射线球体近似防穿墙 1 帧瞬切 + 0.12s 离阻滞回平滑回弹 + `<1.8m` 狭小空间轻过肩偏置 + `<0.9m` 极近距角色渐变半透明 `playerFadeOpacity` 与 `applyCharacterFadeOpacity` + 全工作室 `INTERIOR_SCALE_METRICS` 尺度规范 + `ExplorerLanternLightRig` 随身弱补光）、零依赖 `SkinnedMesh` 安全深拷贝、`HumanoidAnimationClipPlayer`、71/50 骨非 A 姿势驱动及高度感知 `WalkableSurfaceResolver` | 已升级待 `PM_Ops` 验收（`v0.0.1.20` / `T-20261209-020`） |
| `character-controller/` | 魂系（《艾尔登法环》/《黑暗之魂》级）通用角色控制器底座：`RollVelocityCurve` 分段防滑步翻滚速度曲线（前 52% 爆发覆无敌帧、后 `t>=0.75` 降至 `<15%` 并在 `t>=0.86` 归零）、`SoulsCharacterController`（10 状态机 + `0.18s` 输入缓冲 + 梯子正播/倒播/停帧动画同步 + 重力/离地 `>0.35m` 自动 `FALL`/分级 `LAND` 与跌落伤害 + `100m` 原点漂移）及 `CharacterGroundingAndSockets`（`groundObjectToFloorY` 幂等贴地 + `HandSocket` 武器手心校准） | 已交付待 `PM_Ops` 验收（`v0.0.1.7` / `T-20261208-008`） |
| `prefab-assembly/` | 全工作室通用 Unity 风格 Prefab 构件系统（`PrefabValidator` 强制拦截无碰撞体实体与缺回退定义 + `PrefabRegistry` 一体化同步实例化、旋转碰撞体/可行走面/挂点变换、异步 GLB 热升级保留 `DoubleSide` 与 1 行挂载 `WalkableSurfaceResolver`） | 已验收基线（`v0.0.1.6` / `623d620` / `T-20261208-006`） |
| `traversal-optics-kit/` | 跨项目复用的梯子攀爬/速降/矮台翻越与精准翻滚无敌帧状态机（`LadderClimbAndRollController`）、`1×/2.5×/5×` 哨塔望远镜测距标定与 `MIL-05` 落弹估算（`OpticsSpotterRig`）及四源统一输入解耦路由器（`InputSourceAdapter`，含 16B 二进制编解码与 100m 整格漂移免疫） | 已验收基线（`v0.0.1.3` / `9556d44` / `T-20261207-021 W1`） |
| `procedural-assets/` | 纯程序化废土硬表面几何体（道路/Jersey 路障/围墙/露筋断柱/观察台架）、确定性无缝可平铺 PBR 磨损法线贴图（5 套废土材质 + 引用计数缓存）与 JSON 参数化低 DrawCall 蓝图拼装器（支持 `merged`/`instanced`、100m 整格漂移与 `dispose()` 显存零泄漏） | 已验收基线（`v0.0.1.4` / `f5bf020` / `T-20261207-021 W2`） |
| `world-host/` | 组合 `world-streaming` + `data-memory` 的大世界流式宿主与显存防泄漏编排器 | 规划中 |
| `character-rig/` | 组合 `anim-texture` + GPU 双轨挂点 + 骨骼弹簧的角色渲染装配构件 | 规划中 |

## 验证

```powershell
# 运行全部纯逻辑与契约 Node 单元测试（32 份测试文件：含大世界架构 Phase A~H3 + 全栈合体 Vertical Slice 与 FTEditor v2.0）
node --test .\box-render\BoxRender.test.mjs .\gpu-driven-render\GpuDrivenRender.test.mjs .\gpu-driven-render\PrefabGpuDrivenBridge.test.mjs .\vfx-runtime\VfxRuntime.test.mjs .\physics-kit\tests\PhysicsKit.test.mjs .\ai-kit\tests\AiKit.test.mjs .\splitscreen-ui-timeline\tests\SplitScreenUiTimeline.test.mjs .\tests\FtEditor.test.mjs .\tests\FtEditorV2Stage1.test.mjs .\tests\FtEditorV2Stage2.test.mjs .\tests\FtEditorV2Stage3.test.mjs .\tests\SkyCloudsAndDualBoxFogPhaseG1.test.mjs .\tests\EnvironmentProbeAndShPhaseG2.test.mjs .\tests\PhysicsPhaseH1SpringArmDitherGizmo.test.mjs .\tests\PhysicsPhaseH2XpbdMetaballClothAnim.test.mjs .\tests\PhysicsPhaseH3RagdollRapierTriggersDebug.test.mjs .\tests\WorldRenderPipelineVerticalSlice.test.mjs .\tests\StoryRuntimeAndEditor.test.mjs .\tests\CombatActionsAndOverheadUi.test.mjs .\tests\SceneSpatialAndHierarchicalAi.test.mjs .\tests\FtPbrAndKtx2Runtime.test.mjs .\tests\WorldScalePhaseC.test.mjs .\tests\GrandFinalePhaseD.test.mjs .\tests\InteriorExplorationPhaseE.test.mjs .\tests\TerrainSystemPhaseF1.test.mjs .\tests\InteractiveFieldAndWaterPhaseF2.test.mjs .\tests\FogAndProxyVolumePhaseF3.test.mjs .\character-camera-rig\tests\CharacterCameraRig.test.mjs .\character-controller\CharacterController.test.mjs .\traversal-optics-kit\tests\TraversalOpticsKit.test.mjs .\procedural-assets\tests\ProceduralAssets.test.mjs .\prefab-assembly\PrefabAssembly.test.mjs

# 启动零构建 WebGL2 / WebGPU 浏览器实机验证页（默认端口 4181；访问 / 自动 302 跳转至 /examples/index.html）
node .\examples\dev-server.mjs
# 演示导航大厅（全 31 个 Demo 一键直达）：http://127.0.0.1:4181/examples/index.html

# 全量 Demo 链接可达性与无头 Chromium 0 报错巡检（ToolsDev 长期承接维护 · 决策 #50）
node .\tools\audit-demos.mjs
node .\tools\audit-demos.mjs --chromium --all
# 决策 #50 终极收官（Phase A~H 全栈合体 Vertical Slice + FtWorldRenderPipeline + FTEditor v2.0 3D 箭头 Gizmo 与物理调试线框）：http://127.0.0.1:4181/examples/full-world-vertical-slice-demo.html
# 大世界物理 Phase H3 收官（13 骨布娃娃休眠烘焙 + Trigger/Joint/Sleep + Plugins/rapier3d 0 KB 插件 + FTEditor 调试线框）：http://127.0.0.1:4181/examples/physics-phase-h3-demo.html
# 大世界物理 Phase H2（XPBD 统一粒子：死亡粘结细胞 1-DC SDF 融球 + 布料 + 力场 + PBF 液滴 + 碎块 + 物理动画 Foot IK）：http://127.0.0.1:4181/examples/physics-phase-h2-demo.html
# 大世界物理 Phase H1（32B BLAS 弹簧臂 0 穿面 + 屏门 Dither + FTEditor 3D 箭头直拖 Gizmo）：http://127.0.0.1:4181/examples/physics-phase-h1-demo.html
# 大世界渲染增强 Phase G2 收官（统一 IBL 双探针 + Box Projection + SH9/SH16 对比 + FTEditor 探针盒 Gizmo）：http://127.0.0.1:4181/examples/env-probe-sh-phase-g2-demo.html
# 大世界渲染增强 Phase G1（Sky1 顶点散射 + 0.032/0.06 1-Tap 远景云 + BoxSceneFog 三档双算法对比）：http://127.0.0.1:4181/examples/sky-clouds-dual-fog-phase-g1-demo.html
# FTEditor v2.0 Stage 3 收官（5 段 GPU VFX 舞台 + 2.5D AI 导航/FlowField/A* + 动作裁剪 + 样条雾盒/资产/材质球）：http://127.0.0.1:4181/examples/ft-editor-v2-stage3-demo.html
# FTEditor v2.0 Stage 2（独立运行期昼夜/天气 + 静态 CSM 0-DC 阈值 + 雨雪风雷与内联音频衰减球 Gizmo）：http://127.0.0.1:4181/examples/ft-editor-v2-stage2-demo.html
# FTEditor v2.0 Stage 1（双布局 Human/Agent + UE 虚拟文件夹 + 混合多场景 + Play 单物 Apply + FTAnimation 时间轴）：http://127.0.0.1:4181/examples/ft-editor-v2-stage1-demo.html
# 大世界架构 Phase F3 收官：SphereFog + ProxyVolumeBase + BoxSceneFog 可劈开浓雾/WarFog + BoxDecal 验证页：http://127.0.0.1:4181/examples/fog-proxy-phase-f3-demo.html
# 大世界架构 Phase F2「一场三用」局部滚动场 + 深度水体与 3 层轻量化水花 + 踩草倒伏回弹验证页：http://127.0.0.1:4181/examples/interactive-water-phase-f2-demo.html
# 大世界架构 Phase F1 开放世界地形底座（语义堆栈 + ORM 双档 + 24B 实时弹坑 + CDLOD Meshlet 1 DC）：http://127.0.0.1:4181/examples/terrain-phase-f1-demo.html
# 大世界架构 Phase E 老头环模式真室内/3层废楼相机三件套 + 2.5D多层寻路 + 随身补光验证页：http://127.0.0.1:4181/examples/interior-exploration-phase-e-demo.html
# BoxRender 验证页：http://127.0.0.1:4181/examples/box-render-demo.html
# GPU-Driven Meshlet 双轨验证页：http://127.0.0.1:4181/examples/gpu-driven-meshlet-demo.html
# W3 共享池化 VFX 与四参废土做旧验证页：http://127.0.0.1:4181/examples/vfx-runtime-demo.html
# W4 轻量物理与 120km/h 高速 CCD 验证页：http://127.0.0.1:4181/examples/physics-kit-demo.html
# W5 四主角 3 队友协战 AI 与 180 群怪 FlowField 验证页：http://127.0.0.1:4181/examples/ai-kit-demo.html
# W6 本地 2P 双视口、分层 UI 焦点栈与动作时间轴验证页：http://127.0.0.1:4181/examples/splitscreen-ui-timeline-demo.html
# FTEditor Phase 1 Unity 风格 Scene / FTInspector / Prefab 独立舞台验证页：http://127.0.0.1:4181/examples/ft-editor-demo.html?editor=1
# FTStoryRuntime + FTEditor Story 轻量剧情编辑器实机试演页（张远 3 人与陈姐接应）：http://127.0.0.1:4181/examples/ft-story-editor-demo.html?ftEditor=1
# 跑步无卡顿 + 71 骨机甲战斗动作 + 世界空间头顶标牌验证页：http://127.0.0.1:4181/examples/rpg-combat-actions-demo.html
# 大世界架构 Phase A 统一空间底盘 + 1km 层次化 FlowField 验证页：http://127.0.0.1:4181/examples/scene-spatial-hff-demo.html
# 大世界架构 Phase B FT_PBR 双轨材质 + KTX2/Mip 流式验证页：http://127.0.0.1:4181/examples/ft-pbr-ktx2-demo.html
# 大世界架构 Phase C 三环流式 + 静动分离 CSM 阴影 + 万棵程序化植被验证页：http://127.0.0.1:4181/examples/world-scale-phase-c-demo.html
# 大世界架构 Phase D 收官：二级 Compute 剔除 + 128×64 软光栅遮挡 + 8 层地表 RVT 弹坑车辙验证页：http://127.0.0.1:4181/examples/world-scale-phase-d-demo.html
# Xeno 相机与 71 骨机甲验证页：http://127.0.0.1:4181/examples/character-camera-rig-demo.html
# 魂系 3rd 相机与角色控制器验证页：http://127.0.0.1:4181/examples/souls-controller-demo.html
# 攀爬/翻滚/哨塔望远镜验证页：http://127.0.0.1:4181/examples/traversal-optics-demo.html
# 程序化废土 PBR 与蓝图拼装验证页：http://127.0.0.1:4181/examples/procedural-assets-demo.html
# Unity 风格 Prefab 构件与高度感知碰撞验证页：http://127.0.0.1:4181/examples/prefab-assembly-demo.html
```

## 维护归属

- 引擎核心构件与算法底座：`FTEngineMaster`（FT 引擎开发大师）
- 演示大厅与全量 Demo 巡检体系（`examples/dev-server.mjs`、`*.bat`、`tools/audit-demos.mjs`）：`ToolsDev` 长期承接维护（决策 #50，验收统一运行 `node tools/audit-demos.mjs [--chromium --all]`）
- 仓库基线：`main` 分支（远程 `https://github.com/redcool/FTEngine.git`）

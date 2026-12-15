# FTEngine 整体架构设计与 Domain 大重构总纲（`DESIGN-ENG-ARCH-2.0`）

- **文档编号**：`DESIGN-ENG-ARCH-2.0`
- **版本**：`v1.2`（2026-12-12，吸收圆桌 `M-20261211-001` 6/6 全票决议与决策 #54 全部强制修订条款：明确 `Stage R1-Prep` 已推送前置、拆细 Stage R3 为 `R3A/R3B/R3C` 共 6 阶段、锁死 `rendering/pipeline/*` 唯一 L3 白名单与 `core/IPhysicsQueryContract.js` 解耦、`WorkerJobSystem` 零 `SharedArrayBuffer`/禁裸说明符、DRS 预分配动态 `gl.viewport`、6 组零 GC `window.__ftProfiler` 契约、AI 专项红线、`AssetStreamingScheduler` 预算切分与 Stage R4 无头/真机双轨验收）
- **起草方**：`FTEngineMaster`（基于人类主理人 `gamebox1` 深度架构研讨与圆桌 `M-20261211-001` 6/6 联合评审定稿）
- **定位**：**FTEngine 唯一最高顶层总体架构设计文档**。指导 `FTEngine/` 代码库按领域（Domain）大重构、`SimpleFileBrain/EngineDev/` 文档体系同构治理，以及全部新增基础域与真实 Three.js 重载大场景压测验收。

---

## 一、底层设计哲学与演进信条（源自 `SimpleFileBrain/8 制作经验分享.txt`）

> **「变化，就是宇宙的真理。」** —— 架构不是用来锁死未来的，而是为了让系统在持续演化与反复重构中始终保持清晰、低耦合、易读、可验证。

1. **重构与精简**：游戏与引擎是长期大工程，定期审视历史代码、清理重复胶水、对代码结构与思想体系同步重构，是保证复杂工程长期不失控的唯一手段。
2. **从架构与方案级根治同类问题**：拒绝临时补丁；以 **SWOT（广度）+ 5Why（深度）** 剖析问题本质；**不盲目追速度，把高品质代码、优良可维护性、简单易读、命名见名知意作为第一追求**。
3. **问题规模分解（红白机 / 街机切块思维）**：将任意庞大复杂的对象、场景或算法不断切块，直到每一小块都能以当前设备与技术最简单、最高效地处理（如 `4m/16m/64m` 三层网格、64-Tri Meshlet、CDLOD 地形块、128×64 软光栅遮挡、半分辨率局部光照、2.5D 多层扇区流场）。
4. **一切以真实场景实测数据为准**：所有性能优化与渲染/物理选型必须通过统一 `profiler/` 输出量化数据，拒绝臆测。
5. **留白与可演化性**：本总纲锁死**顶层 Domain 边界、依赖方向、核心硬红线与跨端契约**；各域内部实现细节允许随版本迭代持续打磨与重构，**目录深度严守 1~3 层**（避免过度嵌套）。

---

## 二、总体分层：`FTCommonTools` × `FTEngine` × 业务游戏项目

```mermaid
flowchart TB
    Game["业务游戏项目（FeiTuGameWorld / RPG / Team / Fortress / Cart）\n仅需 5~10 行接入顶层门面与按需域"]
    subgraph FTEngine["FTEngine（L3 宽基领域引擎 · WebGL2 保底 + WebGPU 增强）"]
        Editor["13. editor/（开发期 FTEditor v2.0 · 正式包 0 KB 剥离）"]
        Facade["顶层门面 FtWorldRenderPipeline / EngineRuntime"]
        Domains["12 大运行期核心域（core / profiler / quality / rendering / physics / animation / ai / world / audio / network / input / ui）"]
        Plugins["Plugins/（按需 0 KB 扩展插件：rapier3d 等）"]
    end
    Common["FTCommonTools（L1/L2 纯算法零耦合零件库 · 零 DOM / 零 Three.js / 零跨模块 import）"]

    Game --> Facade
    Game --> Domains
    Game -. "按需显式加载（未用 0 KB）" .-> Plugins
    Editor -. "仅开发态挂载" .-> Domains
    Facade --> Domains
    Domains --> Common
```

---

## 三、FTEngine 完整 Domain 顶层版图（13 顶级域 + `Plugins/`）

代码目录（`FTEngine/`）与技术文档目录（`SimpleFileBrain/EngineDev/`）**严格同构**（1~2 层为主，最深不超过 3 层）：

| 编号 | 顶级域目录 | 级别 | 核心职责 | 收编既有模块 / 规划新增模块 |
| --- | --- | --- | --- | --- |
| 01 | **`core/`** | 基础内核 (L1) | 引擎心脏：双精度 `±100m` 原点漂移、统一空间底盘（`32B Flat BVH + 4m/16m/64m 网格 + Zone/Portal`）、三环流式、**`IPhysicsQueryContract.js`（解耦 L2 `animation/`/`ai/` 与 `physics/` 的零实现查询契约）**、轻量事件总线、固定帧阶段表、`SchemaVersion` 迁移契约、确定性 PRNG 种子派发、**`WorkerJobSystem`**、**`AssetStreamingScheduler`** | Stage R1 迁入 `scene-spatial/` + `streaming/ThreeRingStreamingController.js` + 新增 `IPhysicsQueryContract.js`；Stage R2 补全 `WorkerJobSystem.js`、`AssetStreamingScheduler.js`、`EngineEventBus.js`、`FrameStageScheduler.js`、`SchemaMigration.js` |
| 02 | **`profiler/`** | 独立顶级域 | **全引擎唯一性能与诊断中枢**：统一零 GC 采集渲染 / 物理 / AI / 网络 / 音频 / 输入 / 流式 / 显存指标；提供面向人类的轻量 HUD 面板与面向 Agent 的标准 `window.__ftProfiler` 结构化快照，**根治各 Agent 自写零散监测代码** | **新增顶级域**：`ProfilerCore.js`、`FrameMetricsCollector.js`、`ProfilerHudOverlay.js`（可选轻量可视化）、`AgentProfilerBridge.js` |
| 03 | **`quality/`** | 独立顶级域 | **全引擎画质与全局性能配置中枢**：`Low / Medium / High / Ultra / Custom` 全域参数矩阵、硬件档位自动推荐、动态分辨率缩放（DRS `0.75×~1.0×`），一键协同下发渲染/阴影/雾效/AA/物理 LOD/音频声部/流式预算 | **新增顶级域**：`QualityPresetMatrix.js`、`QualityController.js`、`DynamicResolutionScaler.js` |
| 04 | **`rendering/`** | 独立顶级域 | 完整双轨渲染引擎（详见第五章）：`device/`（图形能力侦测）、`pbr/`、`culling/`、`meshlet/`、`terrain/`（含 RVT 与水体）、`sky/`、`box-render/`、`shadows/`、`vfx/`、`post-process/`（AA + ToneMapping + BoxPost）、`pipeline/`（`FtWorldRenderPipeline` 与 RenderPass 表） | 迁入 `ft-pbr/`、`gpu-driven-render/`、`box-render/`、`sky-environment/`、`terrain-system/`、`terrain-rvt/`、`interactive-field/`、`vfx-runtime/`、`EventDrivenCsmShadowSystem`、`ProceduralFoliageScatterer`、`FtWorldRenderPipeline`；**新增** `device/GraphicsCapabilityProbe.js`、`post-process/{ToneMapping,AntiAliasing}.js`、`shadows/{SpotShadowAtlas,DualParaboloidPointShadow}.js` |
| 05 | **`physics/`** | 独立顶级域 | 统一运行期物理引擎：32B BLAS、合流空间宽相的 `PhysicsWorld`、弹簧臂 0 穿面 + 屏门 Dither、16B SoA XPBD 统一粒子（力场/布料/死亡粘结细胞 1-DC 融球/液滴/碎块）、物理动画/IK、13 骨布娃娃休眠、触发器/关节/休眠、零 DOM 调试线框 | 保留现有 `physics/`（含 6/6 SHA-256 跨仓一致性门禁；旧 `physics-kit/` 维持薄重导出过渡壳） |
| 06 | **`animation/`** | 独立顶级域 | 通用属性时间轴、骨骼蒙皮安全深拷贝、50/71 骨驱动、`anim-texture` 双 API 蒙皮与挂点桥接、魂系角色控制器、攀爬翻越与光学测距、第三人称相机 | 迁入 `ft-animation/`、`character-camera-rig/`、`character-controller/`、`traversal-optics-kit/` |
| 07 | **`ai/`** | 独立顶级域 | 确定性 FSM / 行为树（含 Utility 战术打分节点）、Boss 单体寻路与预设 BT、**队长 A* + 怪群共享 2.5D 层次 FlowField 双工况**、统一感知与记忆、**站圈围攻令牌与双环站位槽**、RVO-lite 局部避障防卡门与 AI 距离分层降频 LOD | 迁入 `ai-kit/`；**新增** `AiPerceptionSystem.js`、`CombatTokenCoordinator.js`、`UtilitySelector.js`、`LocalAvoidanceRvoLite.js`、`AiLodScheduler.js` |
| 08 | **`world/`** | 独立顶级域 | 世界生态与叙事装配：昼夜与天气状态机（含纯数据玩法修正钩子）、Unity 风格 Prefab 装配、程序化废土资产、配置化剧情引擎 | 迁入 `weather-daytime/`、`prefab-assembly/`、`procedural-assets/`、`story-runtime/` |
| 09 | **`audio/`** | 独立顶级域 | 空间音频引擎：多总线混音与闪避（复用 `FTCommonTools/audio-mixer`）、3D 空间化 + 空间网格 Top-K 声源裁切（同屏 16~24 近源）、室内外环境声景与混响切换（联动 `ZonePortalGraph`）、多普勒效应（高速载具/炮弹频移） | **新增顶级域**：`AudioEngine.js`、`SpatialAudioVoicePool.js`、`AmbientReverbZoneAdapter.js`、`DopplerEffect.js` |
| 10 | **`network/`** | 独立顶级域 | 联机同步引擎：以 **权威状态同步 + 客户端预测回滚 + 远端快照插值 + 基于空间索引的 AOI 视野裁切** 为主路线（复用 `FTCommonTools/net-sync`）；支持中途加入/断线重连/反作弊，预留轻量可选帧同步插件口 | **新增顶级域**：`NetworkSessionManager.js`、`StateSyncAdapter.js`、`SpatialAoiFilter.js` |
| 11 | **`input/`** | 独立顶级域 | 跨平台统一输入系统：PC/浏览器/Steam 键鼠、通用多手柄热插拔（含 SteamDeck 内置手柄 + 外接多手柄 `P1~P4` 槽位动态绑定）、移动端多指触屏（防串指并联动 `ui/`）、动作映射与当前活跃设备图标自动切换（`[E]` / `(A)` / 触屏） | **新增顶级域**（承接 `FTCommonTools/input-actions` 与原 `InputSourceAdapter`）：`InputManager.js`、`PlayerDeviceRouter.js`、`GamepadHotplugAdapter.js`、`TouchInputAdapter.js` |
| 12 | **`ui/`** | 独立顶级域 | 极简 KISS UI 框架（拒绝臃肿）：安全区自适应布局、五级模态焦点栈、本地 2P 零缝隙分屏 HUD、世界空间头顶标牌/迷你血条、移动端虚拟摇杆/按键控件（直连 `input/`） | 迁入 `splitscreen-ui-timeline/`、`world-overhead-ui/`；**新增** `TouchControlsOverlay.js`、`SafeAreaLayoutAdapter.js` |
| 13 | **`editor/`** | 开发期专用域 | `FTEditor v2.0` 全功能双布局工作台（Human / Agent `>=80%`）、UE 虚拟文件夹、3D 实心圆锥箭头直拖 Gizmo、动画/昼夜/天气/内联音频/VFX/AI/剧情/物理调试全套面板与 `window.__ftEditor`；**正式发包必须严格 `0 KB` 物理剥离** | 迁入 `ft-editor/` |
| — | **`Plugins/`** | 按需扩展域 | 重型第三方或特种可选插件（如 `Plugins/rapier3d/`）；**严禁任何运行期域或根入口静态 `import`，未启用项目正式包增量严格 `0 KB`** | 保持 `Plugins/rapier3d/` |

---

## 四、代码依赖法则（DAG 单向依赖与防腐门禁）

为防止引擎随体积增长演化成循环依赖蜘蛛网，确立以下**强制依赖层级（从底层到顶层，严格单向，禁止逆向与平级乱引）**：

```mermaid
flowchart BT
    L0["L0 底座：FTCommonTools（零 DOM / 零 Three.js / 零跨模块 import）"]
    L1["L1 内核：core/ + profiler/ + quality/"]
    L2["L2 独立能力域：rendering/ | physics/ | animation/ | ai/ | audio/ | network/ | input/ | ui/"]
    L3["L3 组合与世界域：world/ + rendering/pipeline/FtWorldRenderPipeline"]
    L4["L4 开发期（0 KB 剥离）：editor/"]
    LP["按需插件（0 KB 隔离）：Plugins/*（仅业务层显式动态挂载）"]

    L1 --> L0
    L2 --> L1
    L3 --> L2
    L3 --> L1
    L4 -. "仅开发态单向读取" .-> L3
    L4 -. "仅开发态单向读取" .-> L2
    LP -. "反向接口注入，不被 L1~L3 静态 import" .-> L2
```

### 铁律清单（写入自动化单测强制审计）
1. **L1（`core / profiler / quality`）禁止依赖任何 L2~L4 业务域**；`profiler/` 与 `quality/` 仅可依赖 `core/` 基础类型，绝不反向耦合渲染或物理实现。
2. **L2 兄弟域之间严禁直接循环 `import` 与平级静态耦合**：
   - **唯一 L3 组合层白名单**：全引擎仅 **`world/*`** 与 **`rendering/pipeline/*`** 允许跨 L2 聚合组合；`rendering/` 下其余全部子域（`device / pbr / culling / meshlet / terrain / terrain-rvt / sky / box-render / shadows / foliage / vfx / interactive-field / post-process`）严格属于 L2；
   - **`core/IPhysicsQueryContract.js` 解耦铁律**：L2 的 `animation/` 与 `ai/` **严禁静态 `import physics/`**，所有射线/球扫/贴地/视线查询统一经由 `core/IPhysicsQueryContract.js` 标准接口协议或构造期可选回调注入（Dependency Injection），兄弟域事件通知统一经由 `core/EngineEventBus`；
   - 非法示例：`physics/` 直接 `import` `audio/` 或 `ui/`；`rendering/pbr/` 直接 `import` `ai/` 或 `network/`。
3. **`editor/` 与旧壳 `ft-editor/` 双路径隔离铁律**：L0~L3 任何文件**严禁出现 `import/export ... editor/` 或 `ft-editor/`**，跨仓打包审计 `WebBundlePackager + ReleaseBundleAuditor`（`FTCommonTools v0.0.1.29+`）必须持续实证正式包中 **`editor/` 与 `ft-editor/` 均严格 `0 KB` 物理剥离**。
4. **`Plugins/` 隔离铁律**：`FTEngine/index.js` 及全部 L1~L3 域**严禁静态导入 `Plugins/`**，外部需显式按需引入并经 `attachPlugin()` 挂载。
5. **固定单帧阶段顺序（`FrameStageScheduler`）**：
   `Input` → `NetworkRecv` → `FixedPhysics (60Hz)` → `AI & World Gameplay` → `Animation` → `SpatialIndexSync` → `Rendering` → `Audio` → `NetworkSend` → `ProfilerCommit`。
6. **`sync-ft-engine` 两级子域自闭合铁律**：容器域（`core / rendering / animation / world / ui`）下的每个独立二级子域必须自带独立 `index.js`，旧顶层兼容薄壳直接重导出至对应两级子域（如 `box-render/` → `../rendering/box-render/`），避免同步单一旧构件时牵连拉取整座 `rendering/` 域。

---

## 五、核心技术路线详述（渲染 / 阴影 / 后处理 / 异步 / 音频 / 网络 / 输入 / 质量）

### 5.1 图形设备能力侦测（`rendering/device/GraphicsCapabilityProbe.js`）
独立小模块，启动期与运行期双职责：
1. **三级启动探测（涵盖 Windows / macOS / SteamDeck / iOS / Android）**：
   - **优先探测 WebGPU**：校验 `navigator.gpu` → `requestAdapter()` → `requestDevice()` → 核验硬上限（`maxStorageBuffersPerShaderStage >= 4`、`maxTextureDimension3D >= 64`、非黑名单软渲染器）→ 全部通过则启用 **WebGPU 增强轨**；
   - **自动降级 WebGL2**：任一条件未过则无缝启用 **WebGL2 保底轨**（校验 `MAX_TEXTURE_IMAGE_UNITS >= 16`、必要扩展如半浮点/深度纹理）；
   - **设备不兼容友好提示**：若 WebGL2 亦不可用（或黑名单极老硬件），返回结构化阻断结论 `{ supported: false, reason, userMessage }`，由上层弹出清晰提示（「当前设备图形能力不足，可能无法正常运行本游戏」），不白屏死机；
   - 支持 URL/配置项覆盖 `?backend=webgpu|webgl2`，便于真机双轨 AB 实测。
2. **上下文丢失与恢复钩子**：统一监听 WebGL2 `webglcontextlost` / `webglcontextrestored` 与 WebGPU `device.lost`，保障手机锁屏切后台、SteamDeck 休眠唤醒后可安全重建纹理与管线。

### 5.2 渲染路径：`Hybrid Forward + Slim/Half-Res RG Normal + BoxLighting`
结合 WebGL2 无 Vulkan Subpass 的硬件事实与极致性能压榨目标，正式确立为混合前向架构：
- **为什么不全走经典 4-RT Deferred？**
  - 移动端/SteamDeck 上 4 张全屏 MRT（Albedo + Normal + ORM + Depth）显存带宽与发热极高，且 `FT_PBR` 的 **各向异性 Aniso、修正布料 Charlie、能量守恒 ThinFilm** 与半透明物体难以塞进传统瘦 G-Buffer。
- **混合前向最优甜点**：
  1. **主平行光 + IBL + SH9/SH16 + 全套 `FT_PBR` 特性** 走 **Forward**（单次着色，保住全部材质表现力，省掉 Albedo/ORM G-Buffer 带宽）；
  2. **屏幕法线通道分级**：
     - **High/Ultra（桌面）**：WebGL2 Opaque Pass 通过 MRT 顺手写 **1 张极瘦 `RG8` 八面体编码法线（仅全 Deferred 带宽的 1/8，0 额外几何 DrawCall）**，供 `BoxLighting` 与 `BoxDecal` 直接读取，100% 根治深度重建块化；
     - **Low/Medium（移动/SteamDeck 省电）**：启用 **半分辨率（`0.5×0.5` = 1/4 像素）法线降采样 / 5-tap 深度法线 + 半分辨率 `BoxLighting` 渲染 + 深度感知双边上采样**，局部光照像素填充率再降 **75%**，玩家观感几乎零损失且大幅降温！

### 5.3 场景管理、双轨剔除与提交、地表贴图双档（4-Splat ORM vs RVT）
| 环节 | WebGL2 保底轨 | WebGPU 高配增强轨 |
| --- | --- | --- |
| **场景管理** | `32B StaticFlatBvh` + `4m/16m/64m` 三层 3D 空间哈希网格 + `Zone/Portal` + 三环流式 + `±100m` 原点漂移 | 与 WebGL2 共享，且 `StaticFlatBvh` 零拷贝直入 StorageBuffer |
| **剔除方案** | CPU 视锥 + Portal 剔除 + **CPU `128×64` 软光栅 Hi-Z 遮挡剔除**（Top 20~50 大墙体，0 GPU 回读，后续丢入 `WorkerJobSystem` 主线程近 0 耗时） | CPU 宏观粗剔 + **GPU 二级 Compute 剔除（Flat BVH → Meshlet + GPU Hi-Z + Two-Phase 0 闪帧补画）** |
| **渲染提交** | `InstancedMesh` + HLOD 合批 + `1 DC` CDLOD Terrain Meshlet + `ProxyVolumeBase`；**废除自由手动 `RenderQueue`**，仅保留固定语义大桶保证极致合批 | **`GPU-Driven Meshlet` + `drawIndirect`**（对齐 Unity BRG 理念）+ `anim-texture` 千人 GPU 蒙皮 + **默认 WBOIT 免排序透明**（预留 `SortedTransparent`） |
| **地表贴图双档** | `ThreeTerrainAndWaterAdapter` 新增统一开关 `terrainTextureMode`：<br>① **`splat4_orm`（省电默认）**：`BaseMap + 4-Splat(ORM)` + 日式草浪 UV 滚动，`<=6` 次采样、0 额外 RT；<br>② **`rvt`（高配可选）**：[RuntimeVirtualTextureTerrain](file:///h:/aiworks/openGamePrj/FTEngine/terrain-rvt/RuntimeVirtualTextureTerrain.js) 固定页表 + LRU 物理瓦片缓存（6~8 层材质 + 永久弹坑/车辙/脚印按需标脏烘焙），运行期片元严格 **2 次采样**、4 轮跨区显存 `+0/+0`。 | 同源 WGSL，无缝共享 `<=16` 纹理槽预算（实测 `14/16`） |

### 5.4 阴影体系（平行光 / 聚光灯 / 高性价比点光阴影）
1. **平行光**：既有 **事件驱动静动分离 CSM**（太阳静止严格 `0 DrawCall`，仅在跨越时段锚点或太阳转角超阈值时分片刷新静态通道）。
2. **聚光灯**：单张 **2D Spot Shadow Atlas** 图集按需分配格位（静态灯静止同样 `0` 重绘）。
3. **点光源阴影（杜绝 6 面 Cubemap 的 6 倍场景渲染开销）**：
   - **室内吊灯/顶灯等单向为主点光** → 1 盏 **140°~150° 广角聚光灯阴影**模拟（仅 **1 次**渲染，省 **83%**）；
   - **360° 全向关键点光（篝火/核心火源）** → **双抛物面阴影图（Dual-Paraboloid Shadow Map）**，拆成前/后 2 张半球 2D 投影直接塞入同一张 2D Shadow Atlas（仅 **2 次**渲染，比 6 面 Cubemap 省 **66.7%** 且不占 Cubemap 槽）；
   - **次要/远距点光** → 关闭阴影，走 `BoxLight` 柔边衰减。

### 5.5 统一 RenderPass 顺序表 + 后处理子域（`rendering/post-process/`）
固定单帧渲染阶段表（零混乱、禁止私自插入无序 Pass）：
`1. Shadow Atlas / Event CSM` → `2. Opaque PBR (+ 可选 Slim RG Normal MRT)` → `3. AlphaTest` → `4. Procedural Sky1 + 1-Tap 3D Clouds` → `5. Depth/Color Copy (全 Proxy 家族每帧仅 1 次)` → `6. BoxLighting (全/半分辨率) + BoxDecal` → `7. SplineWater & WBOIT / SortedTransparent` → `8. BoxSceneFog (DualTiling/HybridRaymarch) + 1-DC SDF Metaball` → `9. Post-Process（TAA / EdgeHalfPixelAA + BoxPostEffects + ToneMapping + ColorGrading + sRGB）` → `10. UI & WorldOverheadHUD` → `11. Editor Gizmo & PhysicsDebugWireframe（仅开发态）`。

- **ToneMapping（`post-process/ToneMapping.js`）**：吸纳并工程化 `ACESFilm`（默认写实）、`GTTone`（Uchimura 2017，推荐废土暖色调/黄昏，高亮不偏黄发灰）、`AMDTonemapper`（Lottes）、`Uncharted2`、`Reinhard` 及 Karis 防闪烁 `TonemapWithWeight`，允许项目按美术风格一键配置。
- **双档抗锯齿（`post-process/AntiAliasing.js`）**：
  - **省电/移动端档：`EdgeLumaAA`（零额外 Pass，直接合入最终 Copy/ToneMapping Pass）**：借鉴 `CopyColor` 半像素偏移 + 亮度边缘控制思想，升级为 `smoothstep` 平滑边缘因子 + 中心无偏移 5-tap 十字边缘混合（消除 0.5px 画面偏移与闪烁）；
  - **桌面/高配档：`LightweightDepthTAA`（免 Motion Vector G-Buffer 轻量 TAA）**：基于深度重投影 + 5-tap/3×3 邻域 **YCoCg 色彩空间 Clamp + Karis 亮度加权** + 屏幕越界拒绝（防快转拉丝）+ 速度自适应衰减 + 拉普拉斯锐化补偿。

### 5.6 多线程 `WorkerJobSystem` 与资产流 `AssetStreamingScheduler`（`core/`）
- **`WorkerJobSystem.js`（圆桌 `M-20261211-001` 强制红线）**：
  - 固定池 `N = clamp(hardwareConcurrency - 1, 1, 4)`；支持任务类型注册、优先级队列、**纯 `Transferable` 零拷贝通道（严禁依赖 `SharedArrayBuffer` 与 COOP/COEP 响应头，确保静态托管/Steam/局域网零门槛）**、取消令牌（跨区块快速移动自动丢弃过期任务）与 Node/受限环境主线程自动回退；
  - **Module Worker 裸说明符禁令**：由于浏览器 Module Worker 不继承宿主 HTML `<script type="importmap">`，Worker 脚本内部**严禁 `import 'three'` 或任何裸模块说明符**，仅允许相对路径纯算法模块；
  - 优先承接：AI 层次 FlowField 重算、KTX2 解码、Meshlet 切片、地形块生成、`128×64` 软光栅遮挡。
- **`AssetStreamingScheduler.js`（圆桌 `M-20261211-001` 强制红线）**：
  - 支持 **`P0~P3` 四级优先级队列** + **`AbortToken` 取消过期请求** + **Worker 异步解码与主线程 `<= 2.0ms/frame` GPU 上传硬切分**（防切块掉帧）；
  - 原生支持 **`preferLod0Only`** 开关与 **`--no-commercial` 零 404 程序化回退**；
  - 联动 `FTCommonTools/data-memory` LRU 与 **`ResourceRegistry` 引用计数护航**（严禁误卸载仍在场渲染/物理引用的资产）。

### 5.7 独立顶级域：`profiler/`、`quality/`、`audio/`、`network/`、`input/`、`ui/`
- **`profiler/`（6 组零 GC 标准化 `window.__ftProfiler.getSnapshot()` 契约）**：
  - 零 GC 环形缓冲采样器；每个域向 `profiler.record(domain, metrics)` 写入指标，对外统一暴露唯一标准探针 `window.__ftProfiler.getSnapshot()`（根治各 Agent 自写监测脚本），强制包含以下 6 组结构化字段：
    1. `frame`：`{ fps, frameMs, p99Ms, fixedSteps }`
    2. `render`：`{ backend, drawCalls, triangles, activeTextureUnits, drsScale, passes }`
    3. `memory`：`{ geometries, textures, vramEstimateBytes, jsHeapBytes }`
    4. `physics`：`{ activeBodies, sleepingBodies, xpbdParticles, stepMs, springArmHits }`
    5. `aiAndWorld`：`{ activeAgents, flowFieldSectors, streamingQueue, mainThreadUploadMs, activeVoices, netRttMs }`
    6. `viewport`：基于真实 DOM `getBoundingClientRect()` 采集 `{ windowWidth, windowHeight, canvasWidth, canvasHeight, canvasAreaRatio }`（直接服务 `layout=agent >= 80%` 与视口合规审计）。
- **`quality/`（DRS 预分配零泄漏硬红线）**：
  - 统一管理 `Low / Medium / High / Ultra / Custom` 预设矩阵，覆盖：`resolutionScale`、`renderBackend`、`normalMrtMode(off/half/full)`、`boxFogAlgorithm`、`shMode(sh9/sh16)`、`aaMode(off/edge_luma/taa)`、`terrainTextureMode(splat4_orm/rvt)`、`shadowResolution & pointShadowMode`、`clothLodDistances`、`maxActiveVoices`、`assetStreamBudgetMb`；
  - **动态分辨率缩放（DRS `0.75×~1.0×`）防显存泄漏铁律**：必须按最大物理分辨率预分配 RenderTarget，运行期仅通过动态 **`gl.viewport` + Shader UV Scale** 缩放有效渲染区，**严禁动态切换时反复 `dispose() + new WebGLRenderTarget`**（保证 4 轮切档显存净增 `+0/+0`）；同时 DOM HUD 与 `world-overhead-ui` 必须始终绑定 **`1.0×` CSS 逻辑视口**，不受渲染缓冲 DRS 缩放影响。
- **`audio/`**：多总线混音 + Ducking + 3D 空间化 + `UnifiedSceneSpatialIndex` Top-K 声部裁切 + `ZonePortalGraph` 室内外混响/低通切换 + 多普勒效应。
- **`network/`**：**权威状态同步 + 客户端预测回滚 + 远端快照插值 + 空间 AOI 视野裁切**（天然支持中途加入、断线重连、大世界低带宽与反外挂；预留可选帧同步扩展口）。
- **`input/`**：多设备统一输入（PC/浏览器/Steam 键鼠、多手柄含 SteamDeck 内置+外接、移动多指触屏），内置 **`P1~P4` 逻辑玩家槽位 ↔ 物理设备热插拔路由** 与 **活跃设备提示图标广播**。
- **`ui/`**：坚持 KISS 极简定位（自适应安全区、模态焦点栈、2P 零缝隙分屏 HUD、世界空间头顶标牌、移动端触控控件）。

### 5.8 AI 体系深化设计（`ai/`：从“能寻路”升级到“电影/魂游级群体与 Boss 实战”）
在既有 FSM/BT、四主角 3 队友协战、网格 A* 与 2.5D 多层 `HierarchicalFlowField` 基础上，固化以下 6 项标准架构与圆桌专项红线：
1. **分层寻路双工况（避免为每支小队重复建流场）**：
   - **Boss / 单体精英**：单体 A*（含宏观 Portal A* 与拐点平滑）+ 预设多阶段行为树（BT）；
   - **工况 A（大怪潮 30~500 只涌向玩家/据点）**：全体共用 **1 份以玩家/据点为目标的 2.5D 层次 FlowField**（穿废楼楼梯、绕残墙），队长作为 **Squad Commander** 统一调度冲锋/包抄/撤退姿态；
   - **工况 B（5~15 支独立巡逻小队：1 队长 + 3~10 小弟）**：巡逻/行军期**队长跑 A***、小弟按 **阵型槽位（楔形/散兵线/护卫圈）** 零流场开销跟队；接敌后无缝并入玩家目标的共享 2.5D 层次 FlowField 围攻，队长阵亡可触发小弟士气溃散或副手接管。
2. **统一感知与记忆系统（`AiPerceptionSystem`）**：视觉锥（视距 × FOV，联动 `WeatherSystem` 雨雪与 `BoxSceneFog/WarFog` 浓雾削减视野）+ 听觉传播 + 记忆衰退（脱离视线后搜查 **Last Known Position**）；**圆桌红线**：仅输出纯状态枚举 `{ unaware | suspicious | alert | searching }`，**严禁硬编码黄色 `?` 等特定视觉图标**（由 `ui/world-overhead-ui` 解耦映射），且必须内置 **安全区边界回调钩子（`safeZoneGuard`）** 防止敌群追入据点安全区。
3. **站圈围攻与攻击令牌协调器（`CombatTokenCoordinator`）**：维护 **近战/远程双独立令牌池** 与 **双环站位槽（内圈近战 2~3 槽 + 外圈伺机横移游走槽 + 远程掩体槽）**；**圆桌红线**：内置玩家受击保护窗 **`postHitCooldownSeconds`**，杜绝多敌同帧合击秒杀玩家。
4. **轻量 Utility 战术打分节点（`UtilitySelector`）**：嵌入 BT 决策分支，结合距离、血量阶段、技能 CD、玩家喝药/翻滚硬直实时打分变招；**圆桌红线**：同时支持实时帧评估与**回合制单步评估（Turn-Based Single-Step）**，全部随机扰动必须经由 `core/` 确定性 PRNG 注入，**严禁裸调 `Math.random()`**。
5. **局部避障与防卡门（`LocalAvoidanceRvoLite`）**：极简 RVO-lite 速度偏转 + 废楼 `1.8m` 窄门洞 **`passagePriority` 礼让** + 位移停滞脱困检测（Stuck Recovery）+ **`clipDisplacementByWalls` 贴墙位移裁切**（严禁 RVO 侧推力将单位挤入墙体或穿模，墙体查询经由 `core/IPhysicsQueryContract.js` 解耦）。
6. **AI 距离分层降频 LOD（`AiLodScheduler`）**：联动三环距离自动分频（`0~35m` 20~60Hz 全感知 → `35~100m` 5~10Hz 粗流场 → `>100m` 1Hz/休眠），并将层次 FlowField 扇区重算卸载至 `core/WorkerJobSystem` 异步执行。

---

## 六、大重构实施路线图（Strangler-Fig 零中断渐进策略 · 共 6 阶段）

严守「**工具链先行、不推倒重来、全程 100% 绿灯、零破坏现有业务与单测**」纪律，按圆桌 `M-20261211-001` 与决策 #54 细分为 **6 个独立可控阶段**：

| 阶段 | 负责方与版本 | 核心目标 | 验收硬门禁 |
| --- | --- | --- | --- |
| **Stage R1-Prep：工具链先行护航**（已推送） | `ToolsDev` · `FTCommonTools v0.0.1.29` (`9874f7c`) | 升级 `WebBundlePackager` / `ReleaseBundleAuditor` 支持 `editor/` 与 `ft-editor/` 双路径 `0 KB` 物理剥离；升级 `sync-ft-engine` v2 支持两级子域依赖闭包 | 137/137 单测全绿 + 5 游戏 `gate` 5/5 PASS（已完成） |
| **Stage R1：13 Domain 同构重构 + DAG 防腐 + 痛点清零** | `FTEngineMaster` · `FTEngine v0.1.0.0` | 按 13+1 Domain 重组 `FTEngine/`（原顶层保留 1 行薄兼容壳直指两级子域）与 `SimpleFileBrain/EngineDev/` 索引；新增 `core/IPhysicsQueryContract.js` 与 `profiler/quality/audio/network/input` 骨架；固化 L0→L4 DAG 自动化单测；清零双游戏实锤上游痛点（`BoxSceneFog` `coneDirX=null`/`update`、`ThreeSkyAndProbeAdapter` GLSL3 与 `evaluateEnvironmentAt`、`FtEditorWorkbench` 原生 `layout=agent >= 80%` 与 `commandBridge` 合并、清 `README.md` 滞后状态与历史命名残留） | 既有 142 条单测 0 回归 + 新增 DAG/剥离/sync-v2 单测全绿 + 31/31 Demo 0 死链 + 禁 WebGPU 实拍目检 |
| **Stage R2：基础设施补全（`core` + `profiler` + `quality` + `device`）** | `FTEngineMaster` · `FTEngine v0.1.1.0` | 落地 `GraphicsCapabilityProbe`（WebGPU→WebGL2→不支持提示 + 丢上下文恢复）、`WorkerJobSystem`（纯 Transferable/零裸说明符）、`AssetStreamingScheduler`（`P0~P3` + `AbortToken` + `<=2.0ms` 主线程上传 + `--no-commercial` 零 404）、`EngineEventBus + FrameStageScheduler`、顶级 `profiler/`（6 组零 GC `window.__ftProfiler`）与顶级 `quality/`（四档预设 + 预分配动态 `gl.viewport` DRS） | 线程池压测、限流流式防掉帧基准、`window.__ftProfiler` 6 组契约与 DRS `+0/+0` 显存全通 |
| **Stage R3A：渲染增强与后处理子域** | `FTEngineMaster` · `FTEngine v0.1.2.0` | `rendering/` 落地 `Hybrid Forward + Slim/Half-Res RG Normal`、`SpotShadowAtlas` + `Dual-Paraboloid` 点光阴影、`post-process/`（`ToneMapping` + `EdgeLumaAA` + `LightweightDepthTAA`）及 `terrainTextureMode(splat4_orm/rvt)` 合流 | 纹理槽 `<=16`、4 轮显存 `+0/+0`、全套单测 + 禁 WebGPU 实拍目检 |
| **Stage R3B：AI 深化 6 件套落地** | `FTEngineMaster` · `FTEngine v0.1.3.0` | `ai/` 落地 `AiPerceptionSystem`（纯枚举 + `safeZoneGuard`）、`CombatTokenCoordinator`（近战/远程池 + `postHitCooldownSeconds`）、`UtilitySelector`（实时/回合单步 + 确定性 PRNG）、`LocalAvoidanceRvoLite`（`passagePriority` + `clipDisplacementByWalls`）、队长 A* + 共享 2.5D FlowField 双工况与 `AiLodScheduler` | 零静态 `import physics/`、确定性同种子回放 100% 复现、零穿墙防卡门基准全通 |
| **Stage R3C：四大交互域落地（`audio`/`network`/`input`/`ui`）** | `FTEngineMaster` · `FTEngine v0.1.4.0` | 落地独立运行期 `audio/`（Top-K 声部裁切 + 室内外混响 + 多普勒）、`network/`（权威状态同步 + AOI 裁切）、`input/`（键鼠/多手柄 SteamDeck `P1~P4`/触屏防串指 + 图标广播）、`ui/`（安全区 + 触控覆层 + 分屏/头顶标牌合流） | 零循环依赖、四域单测 + 2P/触屏实机验证全通 |
| **Stage R4：真实 Three.js 重载大场景双轨基准验收** | `FTEngineMaster` + `ToolsDev` · `FTEngine v0.2.0.0` | 真实 `three.module.js` + 真实 GLB/KTX2 模型 + 全域接入 `FtWorldRenderPipeline` 搭建重载废土大场景压测页，严格实行 **双轨验收分离**：<br>① **CI 无头 SwiftShader 轨**：验收硬结构与预算门禁（`drawCalls<=135`、`activeTextureUnits<=16`、`mainThreadUploadMs<=2.0ms`、4 轮显存 `+0/+0`、0 报错、`window.__ftProfiler` 6 组齐全）；<br>② **真机物理 GPU 轨**：在独显 Chrome / SteamDeck / iOS / Android 采集 WebGL2 vs WebGPU 真实 FPS / P99 / 发热功耗报表，达标后由 PM 统筹两款游戏项目平滑迁移 | 无头结构/预算 100% 绿灯 + 真机双轨报表完整归档后封版发布 |

---

## 七、风险与刻意留白（拥抱变化）

1. **刻意不过度设计的区域**：暂不做复杂的节点式 Shader Graph、暂不做完整分布式 MMO 跨服无缝切线协议、暂不做重型前端 MVVM UI 框架（`ui/` 严守游戏轻量 KISS 定位）。
2. **真机 WebGPU 压测依赖物理显卡环境**：自动化无头流水线默认跑 WebGL2 保底验证，Stage R4 的 WebGPU 真实帧率数据需在真机独显 Chrome / iOS / Android / SteamDeck 上联合采样。
3. **兼容壳清理窗口**：Stage R1 保留的旧路径薄重导出壳，在两个游戏项目完成 Stage R4 新版引擎接入后再统一移除，确保整个大重构过程平滑零事故。

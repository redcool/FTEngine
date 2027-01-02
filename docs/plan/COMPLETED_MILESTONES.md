# `FTEngine` 已完成重大里程碑归档（`v0.1.0.0 → v0.41.0.0` · 冲刺 `v0.42.0.0` 第 51 连）

> **归档范围**：截至 **`FTEngine v0.41.0.0`**（2027-01-02 · 累计 50 连零返工版本，冲刺第 51 连 **`v0.42.0.0`**）已正式验收封版的全部核心能力，并附 **`v0.21 ~ v0.42.0.0` 商业级能力全景矩阵**（含 `#193` `v0.42.0.0` 全引擎 UI 防穿透与 3D 选框降底、`v1170` 真背包/Timeline/可视火焰图、`v1120` 64² 异步双色 Fresnel 水体与正交天空盒/写实云层升级条目）。  
> **说明**：本文件按 **6 大引擎支柱** 提炼已落地的核心成果与实机验证基线，并浓缩留存原一次性临时验收/诊断表（`v0.8.1`、`v0.9.6`、`v1.0.0`、`决策#137` 等）的关键指标，避免文档库堆砌流水账。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [当前与下阶段计划](./NEXT_PLANS.md)

---

## 一、图形渲染四轨、材质压缩与现代管线架构

- **13+1 纯净 Domain 大重构与单向 DAG（`v0.4.0.0 ~ v0.6.4.0`）**：确立 `L0 foundation/*` 零外部依赖隔离、`L4 editor/` 发包 `0 B` 剥离、`FtGraphics` 双轨抽象与 16B SoA 零拷贝编码规范 → 详见 [架构大重构总纲](../architecture/FTEngine整体架构设计与Domain大重构总纲.md)、[KISS 编码规范](../architecture/纯核心单元与流程调度器KISS编码规范.md)。
- **VirtualMesh 百亿面微簇管线与同构 QEM DAG（`v0.8.0.0 ~ v0.9.6.0`）**：
  - Rust 1.95 Baker 与纯 JS 同构构建 `.ftvm v2/v3`（96B ClusterMeta、严格零裂缝 `selfLodSphere/parentLodSphere` 不变量、`12B/顶` 4× SoA 量化压缩）；
  - 8 叉 Cluster-Group BVH + Two-Phase 保守 Hi-Z + HW/SW Compute 混合光栅 + `4B/px r32uint` VisBuffer + 1 像素 GPU 精确拾取 + `O(1)` 动态实例刷怪池 + Skin4 GPU 骨骼蒙皮；
  - 实机基线（原 `v0.8.9` / `v0.9.6` / `v1.0.0` 验收实证）：红岩大峡谷 4K 原生 **`198.7 FPS (2.38ms GPU)`**、380 亿源面 1080p **`259.5 FPS (2.24ms GPU)`**、2~5 DC，零页池溢出 → 详见 [FT-VM 使用必读手册](../FT_VirtualMesh_使用必读手册.md)、[38B/100B 极限审计报告](../rendering/VirtualMesh_38B_100B_极限审计与架构性能报告-v0.8.9.md)。
- **四轨单靶合流与 WebGL2 双轨保底（`v0.9.1.0 ~ v1.0.0`）**：
  - `FT-Instance`（1-DC CDLOD 16-bit 地形 + 1-DC 20K VDM 生态林 + 1-DC 4,000+ AnimTexture 群怪 + 50K GPU-Driven Indirect）、`FT-StaticBatch`（64m 时间切片静默合批 + `O(1)` 索引段单物隐显 + 惰性压缩）与 `FT-SingleObject` 全轨汇入共享 32-bit Reversed-Z 深度 + Linear HDR → 详见 [FT-Instance 手册](../FTEngine_FT-Instance_工作原理与使用手册.md)、[FT-StaticBatch 手册](../FTEngine_FT-StaticBatch_工作原理与使用手册.md)、[整体渲染流程与排障手册](../FTEngine_整体渲染流程与排障定位手册.md)。
- **6 变体零宏 `FT_PBR`、SFC 14 阶段 + WBOIT 与 `FT-SRPBatcher`（`v0.7.x / v0.16.0.0 / v0.17.0.0`）**：
  - 单一着色器覆盖标准 PBR / 3 层 4S 皮肤 / GGX Aniso / CharlieD / ThinFilm / 视差，不透明 `0-discard` 保 Early-Z + Tokuyoshi 2×2 Quad Specular AA；
  - `v0.16.0.0`（决策 #160）：SFC 升级 14 标准阶段锚点 + `RenderQueue 1000~5000` + 默认 WBOIT 无排序透明；
  - `v0.17.0.0`（决策 #162）：`FtSrpPerMaterialBuffer` Bindless Per-Material 持久化池 + 全引擎默认压缩贴图策略（UI 强制 `BC7/ASTC 4×4` 禁 `6×6/8×8`）+ `npm run audit:textures`（桌面显存 `-75%`）→ 详见 [FT_PBR 设计案](../rendering/FT_PBR贴图压缩滤波视差与三层极简4S材质族设计案.md)；
  - `v0.25.0.0`（决策 #176 · `c6d4249`）：新增 `FT-GPU-Particle`（`ft-gpu-particle`）16K 并发 GPU 粒子系统（`FtGpuVfxGraph` + 原生 WGSL Compute / CPU 1:1 回退）与 256 枚 OBB 延迟贴花系统（`FtDeferredDecalSystem` LRU 淘汰 + 法线渐隐防拉丝）；
  - `v0.26.0.0`（决策 #177 · `39807cf`）：新增屏幕空间透明折射与 WBOIT 受光核（`FtTranslucencyRefractionWgsl`：IOR + RGB 色散 + 深度防前景穿帮 + 3D Clustered 光表融合，WGSL/GLSL 双栈编译全绿）与纹理流式 Mipmap 显存硬预算器（`FtTextureMipmapBudgeter`：64 张 4K 贴图在 128 MB 严苛预算下永不 OOM 且近景 Hero 恒保 Mip 0）；
  - `v0.27.0.0`（决策 #178 · `e2a5c12`）：完成 `rendering/` 15 文件去裸 `THREE.*` 收尾（`audit:three` 锁定新低 `files=33`），建立 `FtDualBackendParityScene` 唯一同场景双后端对比基准蓝图（400 柱阵 + 12 PBR 球 + 24 雕像底座 + 防作弊重哈希校验），并落地 `v1170` 14 域商业单关全栈示范台（双后端切换 + PIE + Timeline + Chrome Trace 火焰图）；
  - `v0.28.0.0`（决策 #179 · `d266b83`）：新增高度场 4 通道 Splat + 陡坡 Triplanar CDLOD 地形运行期核（`FtTerrainClipmapAndSplatSystem`，WGSL/GLSL 双栈 100% 编译通过）与移动端 60Hz 热控动态分辨率阶梯调度器（`FtMobileThermalResolutionScaler`：`1.0 → 0.85 → 0.75 → 0.67` 滞回防震荡，严格 `rtRebuildCount === 0`）；
  - `v0.29.0.0`（决策 #180 · `bfd420f`）：新增 100K+ 株 GPU 实例化植被风场与动态角色拨草系统（`FtInstancedFoliageAndWindSystem` + `FtFoliageWindShaders`，WGSL/GLSL 同源风场 `gustWave` + 8 球体压弯交互，4 轮 `+0/+0`）；
  - `v0.30.0.0`（决策 #181 · `8a41e04`）：落地渲染与环境 FX 五域合流桥（`FtEnvironmentAndFxRenderBridge`），持续压低 `rendering/` 裸 `THREE.*`（`audit:three files=25`），`v1170` 达成 14 域 GAS/存档/对话/三语大合流；
  - `v0.31.0.0`（决策 #182 · `ef50d33`）：全仓清零外部粒子商标词正名 **`FT-GPU-Particle` (`ft-gpu-particle`)**，并将 `FTWater 2.1` 升级为 **`FTWater 2.2`**（`FtWaterInteractionAndPhysics` 交互开关 + 多浮筒浮力/阻尼/波浪推力水体物理开关，接入 `v1120`）；
  - `v0.33.0.0 ~ v0.35.0.0`（决策 #184~#186）：完成 `rendering/` 与 `foundation/` 裸 `THREE.*` 全面清零（`audit:three 25→14→12`）与 7 域渲染桥；完成 `ThreeTerrainAndWaterAdapter` / `ToneMapping` / `LocalInteractiveField2D` 胖文件瘦身、万级粒子双端 Compute 压测、**`GFX-06` Gamma 2.2 精确解码**与像素级 SSIM 对比工具（`FtParityImageDiff`）。

---

## 二、光照、阴影、全局光、大气与水体

- **护温限帧与稳态 `0 BindGroup/帧` 治理（`v0.10.4.0` · 决策 #137）**：
  - 原 `决策137` 实机排查发现的 6 项隐性发热与掉帧黑洞（离屏死泵空烧、6 处未缓存 Pass 每帧重建 `6.54` 个 BindGroup、4K 5 次全分辨 Ping-Pong、SFC 内置与扩展计数混淆、微 LOD 色阶非单调与 Phase 2 回退根簇闪烁）已全部根治：默认 60Hz 护温 / 120Hz / 无上限三档可切、6 处 Pass 缓存至稳态 `0.00 BindGroup/帧`、4K 智能半分辨、单调 LOD 色阶与独立 Per-Pass 计时桶。
- **大气、雾效与平等光源模型（`v0.18.1.0 ~ v0.18.2.0` · 决策 #164/#165）**：
  - 根治 `fogMode==0` 误雾与 `Sky1` `-1°` 日落地平线过曝白线，`froxel_3d` 体积散射真实可见；废除特殊硬编码主光控件，实现全部平行光 / 点光 / 聚光平等进大纲与 Inspector；点光 360° 双抛物面阴影彻底消除移动盲区突变。
- **`32×18×24` 3D Clustered 光照、4 平行光全阴影与 `4096²` Shadow Atlas（`v0.19.0.0 ~ v0.19.1.0` · 决策 #167/#169）**：
  - `v0.19.0.0`：WebGPU 光照升级 `32×18×24` 对数深度 3D Clustered（`128×432 rgba32uint` `884 KB`，0 Storage Buffer，供 Deferred / Forward+ 复用）+ `FtDepthOnlyBoxLightOverlay` 轻氛围光叠加；
  - `v0.19.1.0`：支持最多 **4 盏平行光全部投射实时阴影**（自动最亮主太阳 + Inspector `isPrimarySun` 手动指定太阳）+ `4096²` 自适应 Shadow Atlas（实测 16 投影灯 `1.83ms` 零闪烁）+ L0 `FtPrimitiveMeshBuilder` 标准 3D 原语几何单一真源。
- **基础阴影方案全面封顶（`v0.20.1.0` · 决策 #171 · `ef42681`）**：
  - **WebGPU 阴影封顶**：落地 `FtShadowTierPolicy`（`4K / 2K` 可配置且 `2K` 硬件自动自适应分档）、`FtShadowStaticDynamicCache`（Scissored 真动静分离双缓存深度拆分，静止区域零重复绘制、动态物体增量叠加）与 4 平行光全阴影 + 主太阳指定（`v0920` 接入动静分离与 4K/2K 档位联动，稳态 `0 BindGroup/帧`）；
  - **WebGL2 阴影定型**：在 `EventDrivenCsmShadowSystem`、`ThreeCsmShadowMounter` 与 `ThreeAdditionalLightShadowAtlas` 固化 **1 平行光 CSM（支持实时退化 1 级联保低端满帧）+ 8 局部阴影切片上限（4 点光或 8 聚光）**。
- **UE5 风格 `16K²` 虚拟阴影图 VSM 旗舰落地（`v0.21.0.0` · 决策 #172 · `f9bf6f1`）**：
  - 实现 `16K × 16K` 虚拟页表 + 屏幕深度反馈按需标页 + `4K/2K` 自适应稀疏物理页池 LRU 复用 + 动静页级缓存（静止区高命中率复用），并支持运行期 **`Adaptive Shadow Atlas ↔ UE5 VSM`** 零重启热切换与 `v0920` 实机遥测监控。
- **漫射 GI 与 `FTWater 2.1`（`v0.10.x / v0.16.0.0`）**：
  - 固化高/中/低 3 档漫射 GI（低档 SH16 / 中档 SH16+ColorMipmap / 高档 +1-Bounce/DDGI）与双份 PMREM 反射探针 → 详见 [GI/SH16/IBL 设计案](../rendering/PBR全局SH16与SH9球谐环境探针及双份PMREM反射探针真上屏设计案.md)；
  - `FTWater 2.1`：单 Mesh 共享顶点 Cube + 多级联 Crest FFT + 持久白沫 + FlowMap 双相流场 + KTX2 压缩分级，首帧异步秒开（`157ms` 0 同步阻断）→ 详见 [水体植被与后效设计案](../rendering/水体植被短毛Box家族与后效反射增强设计案.md)。

---

## 三、核心对象模型、异步流式与多线程底座

- **数据驱动 `FtGameObject / Component / ScriptBehavior`（`v0.11.0.0 ~ v0.20.0.0`）**：
  - 落地 `foundation/scene-graph/` 完整组件化场景图、`FtEcsComponentPool` 16B SoA 扁平存储、`FtSceneTransactionBus` 事务撤销、`FtPrefabAsset` 预制体与 `FtHierarchyNodeSnapshot`（`tag / layer / isStatic / activeInHierarchy / editorLocked` 多级父子级联与环引用熔断）→ 详见 [GOM 数据驱动架构案](../architecture/FtGameObject_Component_ScriptBehavior_数据驱动与Agent可控架构设计案.md)。
- **独立异步流式加载引擎 `async-loader/`（`v0.14.0.0 ~ v0.14.1.0` · 决策 #155/#156）**：
  - 6 大可组合加载策略（相机周围 / 视锥 / 速度+VM 簇预测 / 按需 / FIFO / `IndexedDB` 持久缓存）、Web Worker 零拷贝 Transferable、`AbortController` 转向即刻取消、HTTP `Range 206`、`1.5ms/帧` 上传预算闸门与 `FtLoadingFlowChannel` 5 阶段遥测。
- **统一时间系统、空间索引与 `WorkerJobSystem`（`v0.5.x ~ v0.6.x`）**：
  - `FtTime` 多源暂停栈、`UnifiedSceneSpatialIndex`（Flat BVH + 4/16/64m 空间哈希 + Portal）、16B 对齐 Ping-Pong `WorkerJobSystem` 与 `±100m` 大世界原点漂移零误差体系 → 详见 [大世界管理总纲](../core/大世界场景管理与渲染寻路架构总纲.md)。
- **开放大世界 `World Partition` 流式装卸与零 GC 对象池（`v0.23.0.0` · 决策 #174 · `a4af08d`）**：
  - 落地 64 区块空间分区自动流式装卸器（直连 `async-loader` + `IndexedDB` 持久缓存 + `±100m` 原点漂移协同）与 `FtZeroGcObjectPool` 通用高频对象池，消除大世界切区卡顿与瞬时 GC 抖动。
- **L1 跨 Web 3D 框架统一抽象层与全仓 `0` 裸 Three 收官（`v0.24.0.0 ~ v0.37.0.0` · 决策 #175/#184/#185/#187/#188）**：
  - 建立 `FTEngine/backend-adapter/`（`IFtWeb3dBackendDriver` 21 方法 + 12 数学构造器、`FtThreeCompatShim` 吸收 `r155~r185+` 差异、`FtThreeBackendDriver` 与零依赖纯 JS `FtMockWeb3dDriver`），上线 `npm run audit:three` 只减不增防反弹守门；
  - 历经 `#184` (`rendering/` + `foundation/` 清零) → `#185` (全 `editor/` 清零至 `12 files`) → `#187` (6 份旗舰示例腰斩至 `6 files`) → **`#188` (`v0.37.0.0`) 清零最后 6 份示例，历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs`** → 详见 [跨 Web 3D 框架抽象层设计手册](../architecture/FtWeb3dBackendAdapter_跨Web3D框架抽象层设计手册.md)。

---

## 四、多相机栈、物理载具、动画手感与 3A 音频

- **多相机栈、过场编排与防眩晕动作相机（`v0.6.x ~ v0.15.0.0 / v0.26.0.0`）**：
  - `FtRenderCameraStack` + `FtPipRenderTargetPool` + 32-bit Layer 剔除 + 分屏自适应 FOV（`v1160`）；
  - `SoulsCameraRig` 球体扫掠 0 穿面 + 屏门 Dither + 艾尔登法环软走廊锁怪（`±15°` 零甩头）+ 零自动旋转铁律 → 详见 [Camera 子域设计案](../world/Camera子域与SoulsCameraRig收敛设计案.md)、[锁怪相机研究案](../camera/艾尔登法环锁怪相机深度研究与改造设计案.md)；
  - `v0.26.0.0`（决策 #177 · `39807cf`）：新增 Unity Timeline / UE Sequencer 级 5 轨过场与技能编排引擎（`world/sequencer/` · `FtSequencerSchema` + `FtSequencerTrackEvaluators` + `FtSequencerPlayer`），支持任意正反拖 Scrubbing 严格幂等求值、跨多圈事件 0 漏发与 `ft.sequencer.debug-snapshot/v1` 只读快照。
- **物理底盘、KCC、粒子双端步进、制导导弹与进阶物理（`v0.5.x ~ v0.35.0.0`）**：
  - CPU 权威碰撞（32B BLAS BVH / SphereCast / CCD / 13 骨 Ragdoll）、WebGPU XPBD 粒子布料、可选 `Plugins/rapier3d`（默认 0 KB）、`FtVehicleSuspensionSystem` 4 轮射线悬架物理（`v0.15.0.0`）；
  - `v0.20.1.0`（决策 #171）：新增商业级 `FtKinematicCharacterController` 与 `FtPhysicsJobStepper` → 详见 [PhaseH 物理与交互案](../physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md)；
  - `v0.25.0.0`（决策 #176 · `c6d4249`）：新增 32×32 对称零 GC 碰撞过滤矩阵 (`FtCollisionLayerMatrix`)、8 类物理材质库 (`FtPhysicsMaterialLibrary`)、撞击/脚步声学联动桥 (`FtImpactSurfaceAudioBridge`) 与 `PhysicalAnimationBlender`；
  - `v0.31.0.0 ~ v0.32.0.0`（决策 #182/#183）：落地独立可插拔双端粒子物理步进器（`FtParticlePhysicsStepper` + `FtParticlePhysicsComputeWgsl`：`WebGPU Compute` 默认 ↔ `CPU WorkerJobSystem` 热切，偏差 `<1e-4`、`<= 8` StorageBuffers），拆解 `XpbdParticleSolver`（`1002L → 303L`）补齐粒子刚体/柔体/布料/水体耦合；
  - `v0.34.0.0 ~ v0.35.0.0`（决策 #185/#186）：瘦身 `PhysicsWorld`/`InputManager`/`InputSourceAdapter`/`SpatialAudioEngine` 并达成 7 大非图形域 `EMPTY_CATCH === 0`；落地引擎级 **`FtBallisticsAndMissilePhysics`**（3D 比例导引制导导弹 + 200m/s CCD 防穿隧 + 关节-粒子桥）、**`FtRopeAndCableSystem`**（XPBD 绳索/拖车索/绞盘）与 **`FtDestructibleFracturePhysics`**（结构预破碎 → 粒子刚体簇 → 休眠烘焙）。
- **跨端多手柄、动作输入缓冲与 AI Agent 试玩输入（`v0.20.1.0 / v0.32.0.0`）**：
  - `v0.20.1.0`（决策 #171）：落地 `FtGamepadAndHapticsAdapter`（4 手柄 / SteamDeck 自动识别与双马达震动反馈）与 `FtInputBufferAndRebindStore`（动作输入缓冲与运行时改键持久化）→ 详见 [统一输入映射设计案](../input/统一输入映射上下文与触发器系统设计案.md)；
  - `v0.32.0.0`（决策 #183 · `2c04bfd`）：新增 `FtAgentPlaytestInputProvider`（语义操控/声明式脚本队列/确定性录制回放/人类按键即刻接管）、`250ms` 键鼠手柄防抖、无障碍灵敏度档与 `mcp/` 试玩工具桥。
- **角色动画手感、商业混合树与空间音频 3A（`v0.5.x / v0.15.0.0 / v0.21.0.0`）**：
  - FTAT v2 71 骨 GPU 蒙皮、魂系 4 层混合、UE5 运动手感核（距离匹配/Lean/Turn-In-Place/Foot IK）→ 详见 [UE5 手感设计案](../animation/UE5标杆第三人称相机与角色运动动画手感磨合技术设计案.md)；
  - `v0.21.0.0`（决策 #172 · `f9bf6f1`）：新增商业级 **1D / 2D `BlendTree`**、上下半身分层 `BoneMask` 蒙版、精准 `AnimNotify` 事件帧与 `RootMotion` 根位移提取；
  - 3A 音频套件：`FtAudioOcclusionSolver` + `FtReverbZoneManager` + `FtAudioMixerSnapshots` + `FtSoundCueLibrary` + `FtAudioSourceSoaPool`（`v0.15.0.0`）。
- **千人 AI 群集、听觉感知与 UE 风格房间服权威联机（`v0.22.0.0 / v0.33.0.0`）**：
  - `v0.22.0.0`（决策 #173 · `078af57`）：`1,000+` 智能体 ORCA 局部避障与 2.5D 流场接入 `WorkerJobSystem` 多线程批调度（主线程 `< 1.5ms`），打通声学遮挡 AI 听觉感知；落地 WebSocket / WebRTC / Loopback 双模传输与 CSP 预测回滚；
  - `v0.33.0.0`（决策 #184 · `2df24c3`）：落地 UE 风格房间服务器与权威状态同步全套核心——`FtNetReplicationGraph`（4 档 `NetRole` + 字段级脏位 Delta 省流 `>=60%` + `NetCullDistance` 空间剔除与带宽预算）、`FtNetRpcRouter`（`Server/Client/NetMulticast` 鉴权限流）与 `FtAuthoritativeRoomServer`。
- **游戏内运行时轻量 UI 套件与商业玩法/多槽存档体系（`v0.23.0.0 / v0.28.0.0 / v0.29.0.0`）**：
  - `v0.23.0.0`（决策 #174 · `a4af08d`）：落地 `FtGamepadSpatialFocusNavigator`、`FtWorldSpaceHudCanvasBatcher`（单 Canvas 批绘 `500` 血条 + `256` 暴击飘字）与 `FtRuntimeGameHudWidgets`；
  - `v0.28.0.0`（决策 #179 · `d266b83`）：建立 `gameplay/` 顶级玩法域并落地 UE5 风格 `FtGameplayAbilityAndTagSystem` 及商业多槽存档迁移引擎 `FtSaveGameSlotManager`；
  - `v0.29.0.0`（决策 #180 · `bfd420f`）：落地条件分支对话与 DAG 任务流引擎（`FtQuestAndDialogueGraph`）与零依赖多语言本地化表（`FtLocalizationTable`）。

---

## 五、`FTEditor 3.0` 宋韵敦煌编辑器与全景展示台

- **`FTEditor 3.0` Phase 1 ~ 3（`v0.13.0.0 ~ v0.17.0.0` · 决策 #153/#157/#162）**：
  - 确立「玄墨天青 · 宋韵敦煌」默认护眼暗色体系（3 套主题一键切换 + `localStorage` 持久化 + 跨 iframe 同步）、8 层 Z-Index 大一统、16px 线性 SVG 符号表（0 Emoji）、全库 `editor/` **`TOTAL_EDITOR_INNERHTML === 0`**；
  - 落地 5 阶段 `FtLoadingFlowOverlay`、`FtEditorDockShell`、`FtContentDrawer (Ctrl+Space)`、`FtCommandPalette (Ctrl+K)`、`FtWorkspaceLayoutPresets`、`FtShortcutHelpModal (Ctrl+/)` 与 LookDev 材质色球预览 → 详见 [FTEditor UX 总案](../design/DESIGN-TA-FTEDITOR-UX-001.md)。
- **UE5 面板大一统、级联菜单与 Unity/UE 层次树/检视器/Gizmos（`v0.18.0.0 ~ v0.35.0.0` · 决策 #163~#186）**：
  - 固定 6 大 FT 主菜单（`z: 21000~21200`）+ `场景 → 新建物体 ▸` 6 原语原生级联子菜单 + Unity 风格 `FtQuickStatisticsPanel` 浮窗；
  - 唯一面板外壳 `FtPanelFrame`（32px 窗头左 14px SVG 右唯一固定 `[▾][↺][×]`）+ `FtUiControls`（UE 无截断自由输入 + 金亮 `↺`），全站清零旧深蓝孤岛色（`LEGACY_BLUE_HITS === 0`）；
  - `v0.20.0.0`：落地 Unity/UE 多级父子纯灰度层次大纲（0 行尾状态文字）、纯净 `GameObject + Components` 检视器、视角球右上角一键收缩与 `Gizmos` 设置面板 → 详见 [面板一致性总案](../design/DESIGN-TA-PANEL-UNIFICATION-001.md)、[大纲/检视器/Gizmos 案](../design/DESIGN-TA-HIERARCHY-INSPECTOR-GIZMOS-001.md)；
  - `v0.22.0.0 ~ v0.29.0.0`：先后落地 `FtAiAndAnimDebugPanel`、`FtNetworkInspectorPanel`、3 层嵌套 Prefab 隔离舞台（`FtPrefabStageEditorPanel`）、真 PIE 事务沙箱（`FtPlayInEditorSandbox`）+ `FtTimelineSequencerPanel`、Content Drawer 6 类缩略图 + `FtGasAndSaveInspectorPanel` 与 `FtQuestAndLocalizationPanel`；
  - `v0.30.0.0 ~ v0.35.0.0`（决策 #181~#186）：`FtEditorV030WorkbenchKit` 全域挂接 `v1100`；新增水体物理/粒子 4 态/四端输入 Agent 试玩面板并升级 `FtNetworkInspectorPanel`；`v0.34.0.0` (`b69ee69`) 迁清 `editor/` 最后 2 份裸 `THREE.*`（全核心 + 全 `editor/` 达 `0` 裸 `THREE.*`，`audit:three 14→12`）并经 `FtEditorV034SystemsDockKit` 收编 4 面板入 `v1100`；`v0.35.0.0` (#186) 落地 `FtFloatingWindowStaggerLayout` 实现 `1440×810` 四浮窗安全区四列 `0 px²` 防遮挡错位与点击置顶聚焦。
- **全景展示台 38→15 精炼与极简满屏化（`v0.13.1.0 ~ v0.18.2.0` · 决策 #154/#156/#165）**：
  - `dev-server` `/__ft_health` 健康自检 + 根目录 `.bat` 8→4 收编；5 大引擎域 15 王牌旗舰台 + 垂直切片剥离 + 22 历史归档零失联；去顶部 40px 黑带 100% 满屏呈现 → 详见 [展示台精炼规划案](../design/DESIGN-TA-SHOWCASE-CURATION-001.md)。

---

## 六、工程工具链、发包剥离、远端调试与 QA 门禁

- **多平台发包与局域网远端真机 Debugger（`v0.12.0.0`）**：落地 `build-deploy/`（Web / Desktop / Android / iOS / 小游戏配置与 `--release 0 B` 剥离编辑态/文档）与 `remote-debugger/`（PC↔真机双向属性/Shader 热更同步）→ 详见 [发包与远端调试总案](../design/DESIGN-ENG-BUILD-DEPLOY-DEBUGGER-001.md)。
- **引擎计划中枢、离线帮助文档站点与全仓文档守门（`v0.20.1.0 ~ v0.21.0.0` · 决策 #171/#172）**：
  - 建立 `docs/plan/{README,ROADMAP,NEXT_PLANS,COMPLETED_MILESTONES}.md` 人机共享计划中枢与 `docs/docs-manifest.json`（全量文档 1:1 登记、0 孤儿、0 死链、0 盘符），全库历史 13 处断链清零，`--release 0 B` 物理剥离 `docs/`；
  - `v0.21.0.0`（`f9bf6f1`）：落地零外部依赖离线帮助文档站点生成器 `tools/build-help-docs.mjs`（宋韵敦煌三主题、`Ctrl+K` 全文搜索、右侧 TOC、相对链接重写与 `--check` 死链守门）。
- **Chrome Trace 火焰图、5 平台发包预算体检与 10 大自动化门禁（`v0.10.x ~ v0.35.0.0`）**：
  - 毫秒级 `FtLiveShaderRegistry` + `FtFrameDebuggerPanel` + 15 工具 stdio MCP Server；
  - `v0.23.0.0`（`a4af08d`）：新增 Chrome Trace / Perfetto JSON 火焰图导出器（融合 CPU 与 WebGPU Timestamp Query）与 5 平台发包体量与显存预算体检器；
  - 固化分层 `npm run test:unit` / `test:e2e` / `test:foundation`、`audit:shaders`（GLSL + WGSL 真编译）、`audit:demos`（全量页 HTTP 200）、`audit:textures`、`audit:three`、`docs:check`、跨仓 `SourceCopyGuard` 与永久 **QA 双支 MP4 录屏终验铁律**。

---

## 七、2027 元旦里程碑总览：`v0.21 ~ v0.42.0.0` 商业级能力矩阵

| 版本与决策 | 图形渲染核心 | 玩法 / 世界 / 系统内核 | `FTEditor 3.0` 与工程体系 |
| :--- | :--- | :--- | :--- |
| **`v0.21.0.0` (#172)** | `16K²` UE5 VSM 虚拟阴影图 + `Atlas↔VSM` 热切 | `1D/2D BlendTree` + `BoneMask` + `AnimNotify` + `RootMotion` | 零依赖离线帮助文档生成器 `tools/build-help-docs.mjs` |
| **`v0.22.0.0` (#173)** | AI 感知与声学遮挡渲染调试联动 | 1,000+ AI 群集 Worker + WS/WebRTC/Loopback CSP 联机 | `FtAiAndAnimDebugPanel` + `FtNetworkInspectorPanel` |
| **`v0.23.0.0` (#174)** | WebGPU Timestamp Query 火焰图融合 | `World Partition` 64 区块流式 + `FtZeroGcObjectPool` | 运行时轻量 UI 三件套 + 5 平台发包预算体检 |
| **`v0.24.0.0` (#175)** | L1 跨 3D 抽象层 `backend-adapter` + `audit:three` | `core/physics/animation/world/ui` 首批去裸 Three 解耦 | `editor/` 去裸 Three 解耦 + 跨 3D 抽象层设计手册 |
| **`v0.25.0.0` (#176)** | `FT-GPU-Particle` 16K GPU 粒子 + 256 OBB 延迟贴花 | 32×32 碰撞矩阵 + 8 类物理材质声学 + 局部布娃娃融合 | 3 层嵌套 Prefab 隔离舞台 (`FtPrefabStageEditorPanel`) |
| **`v0.26.0.0` (#177)** | 透明折射 WBOIT + 纹理流式 Mipmap 硬预算 | 5 轨过场与技能编排引擎 (`world/sequencer/`) | 真 PIE 事务沙箱 (`FtPlayInEditorSandbox`) + `Timeline` 面板 |
| **`v0.27.0.0` (#178)** | `rendering/` 去 Three 收尾 + `FtDualBackendParityScene` | `v1170` 14 域单关示范内核 (`V1170FullEngineGameplayKernel`) | `v1170` 宋韵外壳 (`V1170ShowcaseUiShell`) 双后端/PIE/火焰图 |
| **`v0.28.0.0` (#179)** | 4-Splat/Triplanar 高度场地形 + 60Hz 热控 DRS | UE5 GAS 技能标签 + CRC32/.bak 影子多槽存档迁移 | Content Drawer 6 类缩略图 + `FtGasAndSaveInspectorPanel` |
| **`v0.29.0.0` (#180)** | 100K+ GPU 实例化植被风场与动态角色拨草 | 分支对话 DAG 任务流 + 零依赖三语 `FtLocalizationTable` | `FtQuestAndLocalizationPanel` 任务对话/多语言调试器 |
| **`v0.30.0.0` (#181 · `8a41e04`)** | 五域合流桥 (`FtEnvironmentAndFxRenderBridge`) + 裸 Three 清扫 | `v1170` 全 14 域 GAS/存档/对话/三语实战大合流 | `FtEditorV030WorkbenchKit` `v1100` 全域挂接 + Timeline 边缘修剪 |
| **`v0.31.0.0` (#182 · `ef50d33`)** | `FT-GPU-Particle` 商标全清 + `FTWater 2.2` 交互与物理双开关 | 独立双端粒子物理步进器 (`FtParticlePhysicsStepper` GPU↔CPU) | `FtWaterAndPhysicsStepperPanel` + 全文档商标正名 |
| **`v0.32.0.0` (#183 · `2c04bfd`)** | 刚体/柔体/布料/水体耦合双端 Compute (`XpbdParticleSolver` 303L) | `FtAgentPlaytestInputProvider` AI 试玩/录制回放/人类接管/MCP 桥 | `FtInputAndAgentPlaytestPanel` + `FtParticlePhysicsInspectorPanel` |
| **`v0.33.0.0` (#184 · `2df24c3`)** | `rendering/` & `foundation/` `0` 裸 Three (`audit:three 25→14`) + 7 域渲染桥 | UE 房间服权威状态同步 (`FtNetReplicationGraph` / `FtNetRpcRouter` / `FtAuthoritativeRoomServer`) | `FtNetworkInspectorPanel` UE 复制监控 + `docs/plan/` 全量同步 |
| **`v0.34.0.0` (#185 · `b69ee69`)** | 图形域深度审计 + `ThreeTerrainAndWaterAdapter` 瘦身 + 双后端画质校准 + 万级粒子基准 | 七大系统审计 + `PhysicsWorld`/`InputManager` 瘦身 + 弹道制导导弹 (`FtBallisticsAndMissilePhysics`) + 关节-粒子桥 | 全 `editor/` `0` 裸 Three (`14→12`) + `FtEditorV034SystemsDockKit` `v1100` 4 面板收编 |
| **`v0.35.0.0` (#186 · 已封版)** | `ToneMapping`/`LocalInteractiveField2D` 瘦身 + `GFX-06` Gamma 2.2 精确解码 + 像素级 SSIM (`FtParityImageDiff`) | 7 域 `EMPTY_CATCH === 0` + `InputSourceAdapter`/`SpatialAudioEngine` 瘦身 + XPBD 绳索绞盘 (`FtRopeAndCableSystem`) + 结构预破碎 (`FtDestructibleFracturePhysics`) | `FtFloatingWindowStaggerLayout` `v1100` 四浮窗 `0 px²` 防遮挡错位 + 明日验机清单全量同步 |
| **`v0.36.0.0` (#187 · 已封版)** | 全仓双巨石 `CollisionShapes`/`TriangleFlatBvh` + `EnvironmentProbeSystem` 模块化瘦身（L0 零退化） | 10 层刚体精确堆叠与 Rapier 桥 (`FtRigidBodyStackingSolver`，物理 5/5 全齐) + RFC 6455 WS 多帧分片重组 + `Ragdoll`/`Blender`/`AStar` 瘦身 | 6 份旗舰示例全迁 `backend-adapter` (`audit:three 12→6` 腰斩) + `reflowStaggeredWindows` 动态拉宽重排 |
| **`v0.37.0.0` (#188 · 已封版)** | Batch C 最后 4 份图形/L0 胖文件瘦身收官 (`SocketRegistry`/`SemanticTerrainGenerator`/`SsprPlanarReflectionPass`/`DeclarativeGpuVfxSystem` 全 `<=340L`) | 15 轴刚体完整 SAT (`FtRigidContactManifold` 6 面 + 9 棱边) + 清零 `core/` 空 `catch` 达成**全仓 `0` 空 `catch`** + `PrefabRegistry`/`StoryRunner`/`NetSnapshotInterpolator` 瘦身 | **历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs`**（最后 6 示例全迁）+ `FtEditorV034SystemsDockKit <= 230L` |
| **`v0.38.0.0` (#189 · 已封版)** | 修复 `VirtualMeshDynamicInstancePool` 拖轴不动 P0 + 落地 L0 `FtPhysicalLensMath/Camera`（6 预设/Panini/Fisheye/Halton 光圈抖动）+ L2 双端 WGSL/GLSL `WebGpuPhysicalLensPass` | 保留小孔 `CameraComponent` + 新建 `FtLensTemporalAccumController`（4~16 帧累积）与 `FtPhysicalLensCameraComponent`（Rack Focus/局部透镜） | 根治大纲重复节点与搜索态无法折叠 + 新建物体默认直挂 `Environment` + 新增 `FtPhysicalLensInspectorView` 与 `PHYSICAL_LENS_CAMERA_PLAN.md` |
| **`v0.39.0.0` (#190 · 已封版)** | 主太阳 CSM 真动静双层缓存 + `VM_INSTANCE_FLAG_DYNAMIC=8` + `shadowMobilityFilter` + 休眠 0 Shadow DC + `docs/Power包的引用说明.md` | `physics/FtShadowMobilityTracker` 场景动静阴影归属与休眠协调器（`±100m` 0 误触发）+ `FtPhysicalLensCameraComponent <= 230L` 瘦身 | `v0920` 主渲染链接入 `WebGpuPhysicalLensPass` 实机可玩 + `Static` 勾选框实时联动 CSM + 修复大纲计数徽章 `0` + 登记 `Power包的引用说明.md` |
| **`v0.40.0.0` (#191 · 已封版)** | `FtHighFpsQualityPresets` 5 档低热画质真源 + Power `FtBoxPostEffectsPass`（Depth-Only 单 Pass 局部多合一后效）+ `FtCloudShadowProjection`（零光源流动云影） | `FtHighFpsThermalBudgetGovernor`（120/240Hz 4 级迟滞热控减负）+ `FtSplitScreenBudgetPolicy`（2P/4P 分屏共享单份 CSM 省 3 次） | `FtQuickStatisticsPanel` & `V0920StatisticsPanel` 120/240Hz 红绿灯热余量 + `v0920`/`v1160` 默认低热校准 + `HIGH_FPS_LOW_THERMAL_CONSTITUTION.md` |
| **`v0.41.0.0` (#192 · 已封版 · 第 50 连)** | 全光源统一 `Shadow Color` (`mix(shadowColor, vec3(1.0), rawShadow)`) + `FtShadowTransmittanceAndCutoff` 双模阴影（默认开 `1024² r8unorm` 0-discard 透光图 + 默认关 `shadowCasterCutoff` 后置 AlphaTest） | `FTEngineSystems` 全面接管 Undo/Redo 体系：`AUDIT_2027_UNDO_REDO_SYSTEM.md` + `world/transaction/` (`FtTransactionService` / `FtSceneMutationGateway` / `FtTransactionAuditGuard`) | Inspector 极简瘦身（去冗余聚焦/删除钮）+ 全 3 类光源 `Shadow Color` 与材质双模阴影控件 + `V0920DeleteUndoBridge` 全 7 类实体删除/新建 100% 进撤销栈 |
| **`v0.42.0.0` (#193 · 第 51 连)** | `WebGpuAtmosphereCompositePass` 正交零闪烁 + `Sky1` 多层写实云幕 + `FTWater 2.2` 近远双色 Fresnel (`nearWaterColor/farWaterColor/fresnelColorPower`) 与风速水流真效 | `FtWaterFftWorkerClient` 将 Crest 3 级联 FFT 迁入异步 Web Worker（默认 `64²` 高帧低热 + 根治 WebGL2 空跑 `webgpuFft.dispatch`） | 全引擎双向 UI 防穿透屏障 (`FtShowcaseHost.isEventInsideFtUi` + `data-ft-ui-block="1"`) 与 3D 选框降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 播完自动归零 3D 联动/可视火焰图面板 + `v1120` 高帧双色控件 |

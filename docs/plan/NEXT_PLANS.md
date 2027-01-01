# `FTEngine` 当前在建与下一阶段细节计划（决策 #188 `v0.37.0.0` 全仓 `audit:three=0/0`·全仓 0 空 catch·15 轴 SAT·Batch C 瘦身收官 & `v0.38+`）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.36.0.0` → 冲刺 **`v0.37.0.0`**（决策 `#171 ~ #187` 十六连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#187 (v0.36.0.0)` 已封版状态、**当前在建决策 #188 (`v0.37.0.0` · 历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs` 100% 跨框架解耦 + 全仓 `EMPTY_CATCH === 0` + 15 轴刚体完整 SAT + Batch C 7 份胖文件瘦身收官 + `FtEditorV034SystemsDockKit <= 230L`)** 以及 `v0.38+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [明日公司测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) ｜ [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)

---

## 一、当前在建波：决策 #188（`FTEngine v0.37.0.0` · 全仓 `audit:three = 0/0` + 全仓 0 空 catch + 15 轴 SAT + Batch C 瘦身大收官 · 三路并行）

**核心目标**：**攻克图形/L0 最后 4 份 Batch C 胖文件瘦身收官** ∥ **补齐 15 轴刚体完整 SAT（6 面 + 9 棱边叉乘）+ 清零 `core/` 最后 3 处空 `catch` 达成全仓 `0` 空 `catch` + 系统域 Batch C 3 份瘦身** ∥ **迁移最后 6 份示例至 `backend-adapter` 历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs` + 精简 `FtEditorV034SystemsDockKit <= 230L` + 同步文档至 `v0.37.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/anim-texture/` `foundation/terrain/` `rendering/` | Batch C 剩余 4 份图形/L0 胖文件全部拆解至 `<= 340L`：`SocketRegistry.js (857L)`、`SemanticTerrainGenerator.js (744L)`、`SsprPlanarReflectionPass.js (695L)`、`DeclarativeGpuVfxSystem.js (646L)`（L0 零 `../`/零 DOM/零 Three、热路径 0 GC） | `test:foundation` + `audit:shaders` 全绿、100% 向后兼容 |
| **Wave 1B · `FTEngineSystems`** | `physics/` `core/` `world/` `network/` | 补齐 `FtRigidContactManifold` 完整 **15 轴刚体 SAT**（6 面法线 + 9 棱边叉乘轴，45° 旋转棱碰撞与 10 层塔零回归）；清零 `core/` 最后 3 处空 `catch` 达成**全仓 `EMPTY_CATCH === 0`**；Batch C 瘦身 `PrefabRegistry`/`StoryRunner`/`NetSnapshotInterpolator` 至 `<= 340L` | 15 轴 SAT 45° 棱碰 + 10 层稳叠 0 回归、全仓 `0` 空 `catch`、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `examples/` `editor/` `docs/plan/` | 迁移最后 6 份示例（`V1100WorkbenchRuntime`/`V1160MultiCameraRuntime`/`souls-dark-slice/*×4`）走 `backend-adapter`，**历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs`**；拆解精简 `FtEditorV034SystemsDockKit.js <= 230L`；同步 `docs/plan/` 与明日清单至 `v0.37.0.0` | `audit:three === 0/0`、`docs:check` 0 死链、`audit:demos` 全绿、`v1100/v1160/v1110` 真机 0 报错 |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 锁定 `audit:three === 0/0` 零泄漏永久水位 + `npm run docs:build` 刷新离线文档站 + 真机双支 MP4 终验 → 封版 **`FTEngine v0.37.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.36.0.0` · 已封版归档）

- **决策 #182（`FTEngine v0.31.0.0` · `ef50d33` · 已封版归档）**：全仓正名 **`FT-GPU-Particle` (`ft-gpu-particle`)**；落地独立双端粒子物理步进器 `FtParticlePhysicsStepper`；`FTWater 2.2` `FtWaterInteractionAndPhysics` 双开关并新增 `FtWaterAndPhysicsStepperPanel`。
- **决策 #183（`FTEngine v0.32.0.0` · `2c04bfd` · 已封版归档）**：拆解 `XpbdParticleSolver`（`1002L → 303L`）补齐粒子刚体/柔体/布料/水体双端 Compute 核；新建 `FtAgentPlaytestInputProvider` + `250ms` 防抖 + `mcp/` 试玩桥与宋韵双面板。
- **决策 #184（`FTEngine v0.33.0.0` · `2df24c3` · 已封版归档）**：落地 UE 风格房间服权威状态同步（`FtNetReplicationGraph` + `FtNetRpcRouter` + `FtAuthoritativeRoomServer` + 零依赖 Node WebSocket）；实现 `rendering/` 与 `foundation/` `0` 裸 `THREE.*`（`audit:three 25→14`）与 7 域渲染桥；升级 `FtNetworkInspectorPanel`。
- **决策 #185（`FTEngine v0.34.0.0` · `b69ee69` · 已封版归档）**：产出双份白盒深度审计报告并瘦身 `ThreeTerrainAndWaterAdapter`/`PhysicsWorld`/`InputManager`；落地引擎级 `FtBallisticsAndMissilePhysics` 3D 比例导引制导导弹与关节-粒子桥；全 `editor/` 达 `0` 裸 `THREE.*`（`audit:three 14→12`）并收编 4 大系统面板入 `v1100`。
- **决策 #186（`FTEngine v0.35.0.0` · `c0f6ca7` · 已封版归档）**：瘦身 `ToneMapping`/`LocalInteractiveField2D`/`InputSourceAdapter`/`SpatialAudioEngine`，达成 7 域 `EMPTY_CATCH === 0`；落地 `GFX-06` Gamma 2.2 + 像素级 SSIM (`FtParityImageDiff`)、XPBD 绳索绞盘 (`FtRopeAndCableSystem`) 与结构预破碎 (`FtDestructibleFracturePhysics`)；修净 `v1100` 四浮窗安全区 `0 px²` 防遮挡错位 (`FtFloatingWindowStaggerLayout`)。
- **决策 #187（`FTEngine v0.36.0.0` · 已封版归档）**：拆解双巨石 `CollisionShapes`/`TriangleFlatBvh` + `EnvironmentProbeSystem` 与 `Ragdoll`/`Blender`/`AStar` 至 `<=340L`；落地 10 层刚体堆叠与 Rapier 桥 (`FtRigidBodyStackingSolver`，物理 5/5 全齐) + RFC 6455 WS 多帧分片重组；6 份旗舰示例全迁 `backend-adapter` (`audit:three 12→6`) + `reflowStaggeredWindows` 浮窗动态拉宽重排。

---

## 三、下一阶段规划方向（`v0.38.0.0+` · 人类实机验收后排期）

1. **项目主路径深度实战定型 (`R6 [BATTLE_TESTED]`)**：结合人类主理人 [明日公司实机测试核对清单](./TOMORROW_HUMAN_TEST_CHECKLIST.md) 反馈，将 `FTWater 2.2`、物理 5/5 + 15 轴 SAT、AI Agent 试玩与 UE 房间服推进至真实游戏项目主路径烤机定型。
2. **双后端像素级 SSIM 自动化回归基线**：基于 `FtParityImageDiff` 将 `v1170` WebGPU/WebGL2 双端色差与 SSIM 接入定期 QA 对比回归。
3. **第二 Web 3D 后端验证与热插拔演进**：借助全仓 `audit:three === 0/0` 100% 跨框架解耦基座，按需规划原生 WebGPU 直驱或异构 3D 后端无感接入。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.36.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 + `rendering/` & `foundation/` `0` 裸 `THREE.*`）、`#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）、`#186`（`v0.35.0.0` Gamma 2.2/SSIM + XPBD 绳索/预破碎 + 四浮窗零遮挡）与 `#187`（`v0.36.0.0` 双巨石瘦身 + 10 层刚体堆叠 Rapier 桥物理 5/5 全齐 + WS 分片 + 裸 Three `12→6` + 动态拉宽重排）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#188`）。

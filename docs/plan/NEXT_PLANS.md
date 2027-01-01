# `FTEngine` 当前在建与下一阶段细节计划（决策 #185 `v0.34.0.0` 全域审计优化 & `v0.35+`）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.33.0.0`（`2df24c3`）→ 冲刺 **`v0.34.0.0`**（决策 `#171 ~ #184` 十三连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#184 (v0.33.0.0)` 已封版状态、**当前在建决策 #185 (`v0.34.0.0` · 图形/非图形系统深度白盒审计与胖文件瘦身 + 引擎级弹道制导导弹物理 + 全 `editor/` `0` 裸 `THREE.*` 与 `v1100` 全面板收编)** 以及 `v0.35+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [明日公司测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) ｜ [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)

---

## 一、当前在建波：决策 #185（`FTEngine v0.34.0.0` · 全域白盒深度审计优化 · 三路并行）

**核心目标**：**图形/渲染域深度审计优化与 `ThreeTerrainAndWaterAdapter` 瘦身 + 万级粒子双端 Compute 基准** ∥ **非图形系统审计瘦身 (`PhysicsWorld`/`InputManager`) + 引擎级 `FtBallisticsAndMissilePhysics` 弹道制导导弹与关节-粒子桥** ∥ **清零 `editor/` 最后 2 份裸 `THREE.*` (`14→12`) + `v1100` 收编 `v0.31~v0.33` 4 大新面板 (`FtEditorV034SystemsDockKit`)**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `rendering/` `foundation/` `backend-adapter/` | 产出 [AUDIT_2027_GRAPHICS_OPTIMIZATION.md](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md)；拆解瘦身 `ThreeTerrainAndWaterAdapter.js (635L → <=340L)`；校准 WebGPU/WebGL2 同场景曝光/Gamma；补齐 `1K~10K` 粒子双端 Compute 基准探针 | `audit:shaders` 原生通过、偏差 `<1e-4`、`<=8` SB、4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `physics/` `input/` 等 7 域 | 产出 [AUDIT_2027_SYSTEMS_OPTIMIZATION.md](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) 并补全物理规划；瘦身 `PhysicsWorld.js (816L→<=340L)` 与 `InputManager.js (586L→<=340L)`；新建 `FtBallisticsAndMissilePhysics.js`（比例导引导弹+近炸+200m/s 防穿隧）与 `JointConstraints` 关节-粒子桥 | 弹道/导弹/防穿隧/联动 0 NaN、4 轮 `+0/+0`、旧物理输入 0 回归 |
| **Wave 1C · `TechArt`** | `editor/` `examples/v1100*` `docs/plan/` | 迁清 `AiDebugGizmosOverlay.js` 与 `ThreeTransformGizmoOverlay.js` 实现全 `editor/` `0` 裸 `THREE.*` (`audit:three 14→12`)；新建 `FtEditorV034SystemsDockKit.js` 将 4 大新面板收编进 `v1100`（顶栏 `0px` 溢出、37 项 FT 菜单不动）；登记 2 份审计报告并同步 `docs/plan/` 至 `v0.34.0.0` | `audit:three 12 files`、`docs:check` 0 死链、0 `.innerHTML` / 0 旧深蓝 |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 锁定 `audit:three` `12 files` 新水位 + `npm run docs:build` 刷新离线文档站 + 真机双支 MP4 终验 → 封版 **`FTEngine v0.34.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.33.0.0` · 已封版归档）

- **决策 #182（`FTEngine v0.31.0.0` · `ef50d33` · 已封版归档）**：全仓正名 **`FT-GPU-Particle` (`ft-gpu-particle`)**；落地独立双端粒子物理步进器 `FtParticlePhysicsStepper`；`FTWater 2.2` `FtWaterInteractionAndPhysics` 整合水面交互与水体物理双开关并新增 `FtWaterAndPhysicsStepperPanel`。
- **决策 #183（`FTEngine v0.32.0.0` · `2c04bfd` · 已封版归档）**：拆解 `XpbdParticleSolver`（`1002L → 303L`）补齐粒子刚体/柔体/布料/水体双端 Compute 核；新建 `FtAgentPlaytestInputProvider` + `250ms` 混合设备防抖 + `mcp/` 试玩桥与宋韵双面板。
- **决策 #184（`FTEngine v0.33.0.0` · `2df24c3` · 已封版归档）**：落地 UE 风格房间服权威状态同步（`FtNetReplicationGraph` + `FtNetRpcRouter` + `FtAuthoritativeRoomServer` + 零依赖 Node WebSocket）；实现 `rendering/` 与 `foundation/` `0` 裸 `THREE.*`（`audit:three 25→14`）与 7 域渲染桥；升级 `FtNetworkInspectorPanel` UE 复制监控。

---

## 三、下一阶段规划方向（`v0.35.0.0+` · 人类实机验收后排期）

1. **项目主路径深度实战定型 (`R6 [BATTLE_TESTED]`)**：结合人类主理人 [明日公司实机测试核对清单](./TOMORROW_HUMAN_TEST_CHECKLIST.md) 反馈，将 `FTWater 2.2`、双端粒子物理、制导导弹物理、AI Agent 试玩与 UE 房间服推进至真实游戏项目主路径烤机定型。
2. **物理引擎进阶扩展**：按 `PHYSICS_PARTICLE_ENGINE_PLAN.md` 逐步落地结构破碎粒子化、绳索缆线与 `Plugins/rapier3d` 实战桥接。
3. **示例层 `examples/` 去裸 Three 渐进收敛**：核心与 `editor/` 已达 `0` 裸 `THREE.*`，后续按项目节奏收口剩余 12 份示例适配脚本。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.33.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）与 `#184`（`v0.33.0.0` UE 权威房间服 + `rendering/` & `foundation/` `0` 裸 `THREE.*`）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#185`）。

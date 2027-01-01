# `FTEngine` 当前在建与下一阶段细节计划（决策 #186 `v0.35.0.0` 深度审计收官 & `v0.36+`）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.34.0.0`（`b69ee69`）→ 冲刺 **`v0.35.0.0`**（决策 `#171 ~ #185` 十四连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#185 (v0.34.0.0)` 已封版状态、**当前在建决策 #186 (`v0.35.0.0` · 图形瘦身与 Gamma 2.2/SSIM 校准 + 7 域 `EMPTY_CATCH === 0` + XPBD 绳索绞盘/结构预破碎 + `v1100` 四浮窗安全区零遮挡与明日验机清单同步)** 以及 `v0.36+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [明日公司测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) ｜ [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)

---

## 一、当前在建波：决策 #186（`FTEngine v0.35.0.0` · 深度审计收官与物理进阶 · 三路并行）

**核心目标**：**图形瘦身 (`ToneMapping`/`LocalInteractiveField2D`) + `GFX-06` Gamma 2.2 精确校准 + 像素级 SSIM 对比 (`FtParityImageDiff`)** ∥ **清零非图形最后 3 处空 catch (`EMPTY_CATCH === 0`) + 瘦身 (`InputSourceAdapter`/`SpatialAudioEngine`) + XPBD 绳索绞盘 (`FtRopeAndCableSystem`) + 结构预破碎 (`FtDestructibleFracturePhysics`)** ∥ **修净 `v1100` 四大系统浮窗安全区自动错位 (`FtFloatingWindowStaggerLayout`，与视口顶部工具胶囊 `0 px²` 重叠) + 同步明日人类测试清单与 `docs/plan/` 至 `v0.35.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `rendering/` `foundation/virtual-mesh/` | 拆解瘦身 `ToneMapping.js (757L→<=320L)` 与 `LocalInteractiveField2D.js (820L→<=340L)`；落地 `GFX-06` `VirtualMeshPbrResolveWgsl.js` Albedo Gamma 2.2 精确解码；新建 `rendering/parity/FtParityImageDiff.js`（像素级 SSIM + MaxDiff） | `audit:shaders` 原生通过、`SSIM` 数学断言全绿、4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `world/save-system/` `input/` `audio/` `physics/` | 清零 `world/save-system/` 最后 3 处空 catch（7 大非图形域 `EMPTY_CATCH === 0`）；拆解瘦身 `InputSourceAdapter.js (635L→<=340L)` 与 `SpatialAudioEngine.js (516L→<=340L)`；新建 `physics/FtRopeAndCableSystem.js`（XPBD 绳索/绞盘/断裂）与 `physics/FtDestructibleFracturePhysics.js`（结构预破碎 → 粒子刚体簇 → 休眠烘焙） | `EMPTY_CATCH === 0`、绳索/破碎/联动 0 NaN、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `editor/` `examples/v1100*` `docs/plan/` | 新建 `editor/FtFloatingWindowStaggerLayout.js` 并升级 `FtEditorV034SystemsDockKit.js`（`<=260L`），确保 `1440×810` 四浮窗展开与 `#vp-overlay` / `FT` 菜单 / 底部日志 `0 px²` 重叠且互不叠死、点击置顶；更新 `TOMORROW_HUMAN_TEST_CHECKLIST.md` 与 `docs/plan/` 至 `v0.35.0.0` | `audit:three 12 files`、`docs:check` 0 死链、0 `.innerHTML` / 0 旧深蓝、1440×810 实拍 `0 px²` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | `npm run docs:build` 刷新离线帮助文档站 + 全量门禁 + 真机双支 MP4 终验 → 封版 **`FTEngine v0.35.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.34.0.0` · 已封版归档）

- **决策 #182（`FTEngine v0.31.0.0` · `ef50d33` · 已封版归档）**：全仓正名 **`FT-GPU-Particle` (`ft-gpu-particle`)**；落地独立双端粒子物理步进器 `FtParticlePhysicsStepper`；`FTWater 2.2` `FtWaterInteractionAndPhysics` 整合水面交互与水体物理双开关并新增 `FtWaterAndPhysicsStepperPanel`。
- **决策 #183（`FTEngine v0.32.0.0` · `2c04bfd` · 已封版归档）**：拆解 `XpbdParticleSolver`（`1002L → 303L`）补齐粒子刚体/柔体/布料/水体双端 Compute 核；新建 `FtAgentPlaytestInputProvider` + `250ms` 混合设备防抖 + `mcp/` 试玩桥与宋韵双面板。
- **决策 #184（`FTEngine v0.33.0.0` · `2df24c3` · 已封版归档）**：落地 UE 风格房间服权威状态同步（`FtNetReplicationGraph` + `FtNetRpcRouter` + `FtAuthoritativeRoomServer` + 零依赖 Node WebSocket）；实现 `rendering/` 与 `foundation/` `0` 裸 `THREE.*`（`audit:three 25→14`）与 7 域渲染桥；升级 `FtNetworkInspectorPanel` UE 复制监控。
- **决策 #185（`FTEngine v0.34.0.0` · `b69ee69` · 已封版归档）**：产出双份白盒深度审计报告并瘦身 `ThreeTerrainAndWaterAdapter`/`PhysicsWorld`/`InputManager`；落地引擎级 `FtBallisticsAndMissilePhysics` 3D 比例导引制导导弹与关节-粒子桥；实现全 `editor/` `0` 裸 `THREE.*`（`audit:three 14→12`）并用 `FtEditorV034SystemsDockKit` 收编 4 大系统面板入 `v1100`。

---

## 三、下一阶段规划方向（`v0.36.0.0+` · 人类实机验收后排期）

1. **项目主路径深度实战定型 (`R6 [BATTLE_TESTED]`)**：结合人类主理人 [明日公司实机测试核对清单](./TOMORROW_HUMAN_TEST_CHECKLIST.md) 反馈，将 `FTWater 2.2`、双端粒子物理、制导导弹/绳索/破碎、AI Agent 试玩与 UE 房间服推进至真实游戏项目主路径烤机定型。
2. **多刚体精确堆叠与 `Plugins/rapier3d` 热插拔桥接（`v0.36.0.0`）**：按 `PHYSICS_PARTICLE_ENGINE_PLAN.md` 完善 `PhysicsWorld.attachRapierPlugin()` 与 `SleepingBodyManager` 休眠态协同及无 WASM 零痛回退纯 JS 双轨验证。
3. **示例层 `examples/` 去裸 Three 渐进收敛**：核心与 `editor/` 已达 `0` 裸 `THREE.*`，后续按项目节奏收口剩余 12 份示例适配脚本。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.34.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 + `rendering/` & `foundation/` `0` 裸 `THREE.*`）与 `#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#186`）。

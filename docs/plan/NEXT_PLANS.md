# `FTEngine` 当前在建与下一阶段细节计划（决策 #184 `v0.33.0.0` 收官 & `v0.34+`）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.32.0.0`（`2c04bfd`）→ 收官 **`v0.33.0.0`**（决策 `#171 ~ #183` 十二连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#182 (v0.31.0.0)` 与 `#183 (v0.32.0.0)` 已封版状态、**当前在建收官波决策 #184 (`v0.33.0.0` · UE 风格房间服权威状态同步 + `rendering/` 去裸 Three 压低至 `<=15` + 网络面板 UE 复制监控)** 以及 `v0.34+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [明日公司测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [水面交互与物理计划](./WATER_INTERACTION_AND_PHYSICS_PLAN.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) ｜ [输入与 Agent 试玩计划](./INPUT_AND_AGENT_PLAYTEST_PLAN.md) ｜ [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)

---

## 一、当前在建收官波：决策 #184（`FTEngine v0.33.0.0` · 三路并行）

**核心目标**：**UE 风格房间服务器与权威状态同步（`NetRole` / 脏位 Delta 复制图 / `Server·Client·Multicast RPC` / 独立房间服运行时）** ∥ **`rendering/` 去裸 Three 持续清扫（`25 → <=15`）与 `FTWater 2.2` / 粒子物理合流** ∥ **UE 风格网络复制监视面板与计划文档同步至 `v0.33.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineSystems`** | `network/` | 新建 `FtNetReplicationGraph.js`（`NetRole` + 字段级脏位 Delta 压缩省流 `>=60%` + `NetCullDistance` 空间相关性与带宽预算）、`FtNetRpcRouter.js`（三类 RPC 鉴权限流）与 `FtAuthoritativeRoomServer.js`（零依赖 Node WebSocket / Loopback 权威房间服，输出 `ft.net.room-server-snapshot/v1`） | 真双客户端+1 房间服 `100ms/5%` 弱网实测、断线重连 1 帧恢复 |
| **Wave 1B · `FTEngineMaster`** | `rendering/` | 持续清扫 `rendering/` 剩余高频裸 `THREE.*`（目标 `audit:three <= 15` 文件）并将 `FTWater 2.2` 与双端粒子物理步进器接入 `FtEnvironmentAndFxRenderBridge` | `audit:three` 单调再创新低（`<=15`）、0 回归 |
| **Wave 1C · `TechArt`** | `editor/` `docs/plan/` | 升级 `FtNetworkInspectorPanel`（+ `FtNetRoomReplicationView.js`）兼容 `ft.net.room-server-snapshot/v1` 呈现房间服 Tick / NetRole / Delta 省流率 / NetCull 空间剔除 / RPC 实时日志 + 同步 `docs/plan/` 与 `docs-manifest.json` 至 `v0.33.0.0` | `docs:check` 0 死链 0 孤儿、0 `.innerHTML` / 0 旧深蓝 / 0 商标残留 |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 锁定 `audit:three` 新低水位 + 真 Node WebSocket 房间服双端联机 E2E + 双支 MP4 终验 → 封版 **`FTEngine v0.33.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、今日已封版两连波速览（`v0.31.0.0` & `v0.32.0.0` · 已封版归档）

- **决策 #182（`FTEngine v0.31.0.0` · `ef50d33` · 已封版归档）**：全仓清零外部粒子商标词正名 **`FT-GPU-Particle` (`ft-gpu-particle`)**；落地独立双端粒子物理步进器 `FtParticlePhysicsStepper` + `FtParticlePhysicsComputeWgsl`（WebGPU Compute 默认 ↔ CPU `WorkerJobSystem` 热切，偏差 `<1e-4`）；`FTWater 2.2` `FtWaterInteractionAndPhysics` 整合水面交互开关与多浮筒浮力/阻尼/波浪推力物理开关并接入 `v1120`；新增宋韵 `FtWaterAndPhysicsStepperPanel`。
- **决策 #183（`FTEngine v0.32.0.0` · `2c04bfd` · 已封版归档）**：模块化拆解 `XpbdParticleSolver`（`1002L → 303L`）并补齐粒子刚体 Shape-Matching / 体积保持柔体 / 布料弯曲防穿模 / 水体耦合双端 Compute 核；新建 `FtAgentPlaytestInputProvider`（语义操控/声明式脚本/确定性录制回放/人类按键即刻接管）+ `250ms` 键鼠手柄防抖 + `mcp/` 试玩桥；新增宋韵双面板 `FtInputAndAgentPlaytestPanel` 与 `FtParticlePhysicsInspectorPanel`。

---

## 三、下一阶段规划方向（`v0.34.0.0+` · 人类实机验收后排期）

1. **项目主路径深度实战定型 (`R6 [BATTLE_TESTED]`)**：结合人类主理人 [明日公司实机测试核对清单](./TOMORROW_HUMAN_TEST_CHECKLIST.md) 反馈，将 `FTWater 2.2`、双端粒子物理、AI Agent 自动化试玩与 UE 风格房间服推进至真实游戏项目主路径烤机定型。
2. **编辑器工作台二级收敛**：通过 `FT → 工具` 级联子菜单统一挂入 `v0.31~v0.33` 调试面板，并补齐多端联机/粒子物理快捷联动预设。
3. **跨 3D 抽象层持续推进**：在 `v0.33.0.0` `audit:three <= 15` 新水位基础上继续压低渲染层外部依赖，保持只减不增铁律。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.32.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）与 `#183`（`v0.32.0.0` 统一粒子刚体柔体布料水体 Compute + AI Agent 试玩输入）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#184`）。

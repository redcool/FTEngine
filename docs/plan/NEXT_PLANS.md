# `FTEngine` 当前在建与下一阶段细节计划（决策 #182 ~ #184 · `v0.31 → v0.33.0.0`）

> **更新时间**：2027-01-01 ｜ **当前基线**：`FTEngine v0.30.0.0`（`8a41e04`，决策 #171 ~ #181 十连大版本全部已封版归档）  
> **阅读指引**：本文件承接人类主理人 `2027-01-01` 最新战略批示，规划今日三连波三路并发落地（**`FT-GPU-Particle` 更名合规 + `FTWater 2.2` 交互与物理开关 + 统一粒子物理双端步进器 + AI Agent 试玩输入 + UE 风格房间服状态同步**）；各专题详细方案见本目录配套细纲。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [明日公司测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [水面交互与物理计划](./WATER_INTERACTION_AND_PHYSICS_PLAN.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) ｜ [输入与 Agent 试玩计划](./INPUT_AND_AGENT_PLAYTEST_PLAN.md) ｜ [UE 风格网络同步计划](./NETWORK_UE_STATE_SYNC_PLAN.md)

---

## 一、决策 #182（`FTEngine v0.31.0.0` · 今日第 1 波 · 三路并行）

**核心目标**：商标合规正名 **`FT-GPU-Particle` (`ft-gpu-particle`)** + **`FTWater 2.2` 水面交互与水体物理开关整合** + **独立可插拔粒子物理双端步进器（WebGPU Compute 默认 ↔ CPU `WorkerJobSystem`）**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/vfx/`<br>`foundation/physics-core/` | ① 全仓清理 UE 商标词，统一更名为 **`FT-GPU-Particle` (`ft-gpu-particle`)**（保留向后兼容导出）；<br>② 落地独立步进模块 `FtParticlePhysicsStepper.js` + `FtParticlePhysicsComputeWgsl.js`（默认 `webgpu_compute`，随时热切 `cpu_worker_job`，CPU/GPU 偏差 `< 1e-4`，`<= 8` StorageBuffers，稳态 `0 BindGroup/帧`） | `audit:shaders` 原生通过，CPU/GPU 偏差 `< 1e-4`，4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `rendering/water/`<br>`examples/v1120*` | 新建 `FtWaterInteractionAndPhysics.js` 并集成进 `FtWater2DualTrackController` 与 `v1120`：① `enableInteraction` 开关（整合涟漪/船尾迹/飞溅/湿润，关闭 0 开销）；② `enableWaterPhysics` 开关（多浮筒浮力 + 线性/角阻尼阻力 + FlowMap/波浪推力，极简游戏 API） | `v1120` 实装浮标/木箱/小船 + 两开关热切 0 报错，4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `editor/` `docs/` | 清理文档中残留 UE 粒子商标词；在编辑器中新增 `FTWater 2.2` 交互/物理检视与物理步进器 `WebGPU Compute ↔ CPU WorkerJob` 切换控件（宋韵 `FtPanelFrame`，0 `.innerHTML` / 0 旧深蓝 / `--release 0 B`） | `docs:check` 0 死链 0 孤儿、0 旧深蓝、0 商标词残留 |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 静态门禁实证全仓 `0` 商标词残留；实录 `v1120` 水面交互+浮力/阻力/推力开关 MP4 与物理双端步进器热切 MP4 → 封版 **`FTEngine v0.31.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、决策 #183（`FTEngine v0.32.0.0` · 今日第 2 波 · 三路并行）

**核心目标**：**统一粒子物理刚体/柔体/布料/水体耦合 Compute 全核升级** ∥ **AI Agent 试玩输入驱动（`FtAgentPlaytestInputProvider`）+ 录制回放 + 混合设备防抖与 MCP 试玩桥** ∥ **统一输入与物理调试面板**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/physics-core/`<br>`physics-gpu/` | 拆解模块化 `XpbdParticleSolver`，在双端步进器补齐 **Shape-Matching 粒子刚体、体积保持柔体、布料弯曲防穿模与水体浮力/阻力耦合** Compute 核（WebGPU ↔ CPU Worker 同源 `< 1e-4`） | 刚体/柔体/布料/水体耦合 0 NaN、`<= 8` StorageBuffers |
| **Wave 1B · `FTEngineSystems`** | `input/` `mcp/` | 新建 `FtAgentPlaytestInputProvider.js`（语义操控/声明式脚本队列/确定性录制回放/人类按键即刻接管）+ `InputManager` 补 `250ms` 键鼠手柄防抖与无障碍灵敏度档 + `mcp/` 试玩工具桥 | Agent 试玩脚本 100% 确定性复现、人类接管 0 卡键、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `editor/` | 落地宋韵 `FtPanelFrame` 双面板：`FtInputAndAgentPlaytestPanel`（四端输入+录制回放+Agent 脚本）与 `FtParticlePhysicsInspectorPanel`（步进后端热切+粒子刚体/柔体/布料调参） | 0 `.innerHTML` / 0 旧深蓝 / 0 Emoji / `--release 0 B` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 实录粒子刚体/柔体/布料/水体双端热切 MP4 与 AI Agent 试玩+录制回放+人类接管 MP4 → 封版 **`FTEngine v0.32.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 三、决策 #184（`FTEngine v0.33.0.0` · 今日第 3 波 · 三路并行）

**核心目标**：**UE 风格房间服务器与权威状态同步（`NetRole` / 脏位 Delta 复制图 / `Server·Client·Multicast RPC` / 独立房间服运行时）** ∥ **`rendering/` 去裸 Three 持续清扫（`25 → <=15`）与 `FTWater 2.2` / 粒子物理合流** ∥ **UE 风格网络复制监视面板与计划文档同步**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineSystems`** | `network/` | 新建 `FtNetReplicationGraph.js`（`NetRole` + 字段级脏位 Delta 压缩省流 `>=60%` + `NetCullDistance` 空间相关性与带宽预算）、`FtNetRpcRouter.js`（三类 RPC 鉴权限流）与 `FtAuthoritativeRoomServer.js`（零依赖 Node WebSocket / Loopback 权威房间服） | 真双客户端+1 房间服 `100ms/5%` 弱网实测、断线重连 1 帧恢复 |
| **Wave 1B · `FTEngineMaster`** | `rendering/` | 持续清扫 `rendering/` 剩余高频裸 `THREE.*`（目标 `audit:three <= 15` 文件）并将 `FTWater 2.2` 与双端粒子物理步进器接入 `FtEnvironmentAndFxRenderBridge` | `audit:three` 单调再创新低、0 回归 |
| **Wave 1C · `TechArt`** | `editor/` `docs/plan/` | 升级 `FtNetworkInspectorPanel` 呈现房间服 Tick / NetRole / Delta 省流率 / 空间剔除 / RPC 实时日志 + 同步 `docs/plan/` 至 `v0.33.0.0` | `docs:check` 0 死链、0 `.innerHTML` / 0 旧深蓝 |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 锁定 `audit:three` 新低水位 + 真 Node WebSocket 房间服双端联机 E2E + 双支 MP4 终验 → 封版 **`FTEngine v0.33.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.30.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）与 `#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#182 ~ #184`）。

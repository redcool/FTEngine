# `FTEngine` 引擎计划中枢（`docs/plan/`）

> **定位**：人机共享的 `FTEngine` 引擎规划、细节排期与已完成里程碑单一真源（Single Source of Truth）。  
> **当前基线版本**：`FTEngine v0.41.0.0 → v0.42.0.0`（`v0.39.0.0` #190 CSM 动静分离 / `v0.40.0.0` #191 高帧频低热宪法 / `v0.41.0.0` #192 全光源 `Shadow Color` + 双模阴影 + `FtTransactionService` 统一撤销网关均已封版；**当前在建决策 #193 `v0.42.0.0` 第 51 连里程碑**：全引擎 UI 防穿透双保险与 3D 选框永久降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 播完自动归零与 3D 联动/可视化内嵌火焰图面板 + `v1120` `64²` 异步 Worker FFT 高帧与近远双色 Fresnel + 正交天空盒零闪烁与 `Sky1` 写实层云）。  
> **返回总入口**：[FTEngine 文档总目录](../README.md) ｜ [帮助文档清单 (`docs-manifest.json`)](../docs-manifest.json)

---

## 一、计划中枢核心文档

| 文档 | 核心职责 | 读者与典型用途 |
| :--- | :--- | :--- |
| **[ROADMAP.md](./ROADMAP.md)** | **14 大引擎域成熟度全景表 & 中长期演进总纲** | 快速核查任意模块的真实落地状态、代码入口、现役文档与下一阶段目标 |
| **[NEXT_PLANS.md](./NEXT_PLANS.md)** | **在建与下一阶段细节计划（决策 #193 `v0.42.0.0` 第 51 连 & `v0.43+`）** | 研发、TA、QA 与 AI Agent 查阅全引擎 UI 防穿透、`v1170` 真背包/Timeline/可视火焰图、`v1120` 异步高帧双色水体与正交天空盒/写实云层升级 |
| **[COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)** | **已完成重大里程碑分类归档（`v0.1.0.0 → v0.42.0.0`）** | 按 6 大引擎能力支柱速查已封版能力、历史真机指标基线与专题手册 |
| **[TOMORROW_HUMAN_TEST_CHECKLIST.md](./TOMORROW_HUMAN_TEST_CHECKLIST.md)** | **人类主理人公司实机测试核对清单（`v0.30→v0.42`）** | 集中烤机与逐项体验核对表（覆盖 `v0.34~v0.42` UI 防穿透、`v1170` 真交互/可视火焰图、`v1120` 64² 异步双色水体、全光源 `Shadow Color` 与 120/240Hz 红绿灯） |
| **[AUDIT_2027_UNDO_REDO_SYSTEM.md](./AUDIT_2027_UNDO_REDO_SYSTEM.md)** | **2027 引擎 Undo/Redo 撤销重做系统白盒审计与事务网关蓝图（#192 · `v0.41.0.0`）** | 现有撤销/删除路径漏洞清查与 `world/transaction/` 单一事务网关演进蓝图 |
| **[HIGH_FPS_LOW_THERMAL_CONSTITUTION.md](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md)** | **高帧频（120–240Hz 含分屏）+ 低中发热第一性能宪法（#191 · `v0.40.0.0`）** | 5 档画质预算矩阵、零厚重 G-Buffer / Depth-Only Box / 动静阴影 / 4P 共享 CSM 准则与 QA 一票否决红线 |
| **[PHYSICAL_LENS_CAMERA_PLAN.md](./PHYSICAL_LENS_CAMERA_PLAN.md)** | **`FTPhysicalLensCamera` 物理透镜相机架构计划（#189 · `v0.38.0.0`）** | 保留小孔 `FTCamera` + 原生曲面投影、Halton 4~16 帧光圈累积、电影光学质感与局部透镜规划 |
| **[WATER_INTERACTION_AND_PHYSICS_PLAN.md](./WATER_INTERACTION_AND_PHYSICS_PLAN.md)** | **`FTWater 2.2` 水面交互与水体物理整合计划（#182 · `v0.31.0.0`）** | 涟漪/飞溅/湿润交互开关 + 浮力/阻力/水流推力物理开关与游戏友好 API |
| **[PHYSICS_PARTICLE_ENGINE_PLAN.md](./PHYSICS_PARTICLE_ENGINE_PLAN.md)** | **统一粒子物理引擎与可插拔双端步进计划（#182~#187 · 5/5 全齐）** | 独立双端步进器 + 粒子刚体/柔体/布料/水体耦合 + 导弹/绳索/预破碎/10 层刚体堆叠与 Rapier 桥 |
| **[INPUT_AND_AGENT_PLAYTEST_PLAN.md](./INPUT_AND_AGENT_PLAYTEST_PLAN.md)** | **跨端输入体系梳理与 AI Agent 试玩输入计划（#183 · `v0.32.0.0`）** | 键鼠/手柄/触屏体检补齐 + `FtAgentPlaytestInputProvider` 语义操控、录制回放与人类让权 |
| **[NETWORK_UE_STATE_SYNC_PLAN.md](./NETWORK_UE_STATE_SYNC_PLAN.md)** | **UE 风格房间服务器与权威状态同步计划（#184/#187 · `v0.33.0.0→v0.36.0.0`）** | `NetRole` + 字段级脏位 Delta 复制图 + `Server/Client/Multicast RPC` + RFC 6455 WS 分片重组 |
| **[AUDIT_2027_GRAPHICS_OPTIMIZATION.md](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md)** | **2027 图形与渲染域深度白盒审计优化报告（#185~#187 · `v0.34→v0.36`）** | 图形域 P0/P1/P2 清单、巨石瘦身、Gamma 2.2 校准、像素级 SSIM 对比与万级粒子压测 |
| **[AUDIT_2027_SYSTEMS_OPTIMIZATION.md](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md)** | **2027 非图形系统全盘审计与物理优化报告（#185~#187 · `v0.34→v0.36`）** | 七大非图形域 `EMPTY_CATCH===0`、Batch A+B 瘦身、物理 5/5 分系统全齐与 WS 分片实测 |
| **[README.md](./README.md)**（本文） | **计划中枢导航与维护约定** | 约束版本更新、文档防漂移与帮助文档同步纪律 |

---

## 二、版本推进与文档维护铁律

1. **随版本封版同步更新**：每完成一次决策封版（如 `v0.20.1.0` / `v0.35.0.0` / `v0.36.0.0`），必须在收尾阶段同步执行三件事：
   - 将当期已验收能力从 [NEXT_PLANS.md](./NEXT_PLANS.md) 迁入 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)；
   - 刷新 [ROADMAP.md](./ROADMAP.md) 中对应域的成熟度标签与实装模块清单；
   - 核对并同步更新 [docs/README.md](../README.md) 与 [docs/docs-manifest.json](../docs-manifest.json)。
2. **零孤儿、零死链、零本机盘符**：
   - `FTEngine/docs/` 下每一份 `.md` 文档必须在 `docs/docs-manifest.json` 登记（标注 `status: "active" | "reference"`）；
   - 严禁出现硬编码本地盘符或悬空相对路径，由自动化单测持续守门。
3. **一次性临时验收表不滞留文档库**：
   - 过程性排障纪要与一次性验收表在决策封版后应提炼核心数据归档进 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)，并及时清理原始临时文件，保持帮助文档库常青整洁。
4. **发包 `0 B` 物理剥离**：
   - `FTEngine/docs/**` 与所有 `*.md` 仅服务于研发、AI 协作与离线帮助文档站点生成，正式游戏发包由 `WebBundlePackager --release` 与 `ReleaseBundleAuditor` 强制执行 `0 B` 物理剥离。

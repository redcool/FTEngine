# `FTEngine` 当前在建与下一阶段细节计划（决策 #191 `v0.40.0.0` 高帧频 120–240Hz 低热第一性能宪法 + Power `Box_PostEffects`/流动云影 & `v0.41+`）

> **更新时间**：2027-01-02 ｜ **当前基线**：`FTEngine v0.39.0.0` → 冲刺 **`v0.40.0.0`**（决策 `#171 ~ #190` 十九连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#190 (v0.39.0.0)` 已封版状态、**当前在建决策 #191 (`v0.40.0.0` · 全面落盘 [高帧频 120–240Hz 含分屏 + 低中发热第一性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md)：5 档低热画质真源 + Power `Box_PostEffects`/流动云影 + 120/240Hz 热控与 2P/4P 分屏治理器 + `FT Statistics` 红绿灯与 `v0920`/`v1160` 默认低热校准)** 以及 `v0.41+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [高帧低热性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md) ｜ [Power 包的引用说明](../Power包的引用说明.md) ｜ [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [公司实机测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md)

---

## 一、当前在建波：决策 #191（`FTEngine v0.40.0.0` · 高帧频 120–240Hz 低热第一性能宪法全栈落地 · 三路并行）

**核心目标**：**落地 L0 5 档低热画质真源 + Power `Box_PostEffects` 单 Pass 局部后效与 `BoxCloudShadow` 流动云影** ∥ **落地 `FtHighFpsThermalBudgetGovernor` 120/240Hz 4 级热控减负与 `FtSplitScreenBudgetPolicy` 2P/4P 分屏共享 CSM 策略** ∥ **升级 `FT Statistics` 120/240Hz 红绿灯热余量条、校准 `v0920`/`v1160` 默认低热档并落盘性能宪法文档**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/render-pipeline/` `foundation/atmosphere/` `rendering/box-render/` | 新建 L0 `FtHighFpsQualityPresets.js`（5 档真源，出厂默认 `high_fps_cool`，重型特效全关）；新建 `FtBoxPostEffectsShaders + Pass`（Depth-Only 单 Pass 模糊/色散/眨眼暗角/畸变，无盒 0 ms、0 StorageBuffer、0 BindGroup/帧）；新建 `FtCloudShadowProjection`（双层流动云影 `<0.08ms`） | `audit:shaders` GLSL+WGSL 双栈全绿、`test:foundation` 全绿、4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `world/performance/` | 新建 `FtHighFpsThermalBudgetGovernor.js`（60 帧环形缓冲 P95 / GPU 余量% / `COOL·WARM·HOT` / `Tier 0~3` 无抖动迟滞减负、输出 `ft.perf.high-fps-thermal-budget/v1`）与 `FtSplitScreenBudgetPolicy.js`（2P/4P 强制共享单份 CSM 省 `N-1` 次、次级后效 `0.5×`） | 0 DOM / 0 Three / 0 空 catch、0-GC 热路径、4P 省 3 次 CSM 断言全绿 |
| **Wave 1C · `TechArt`** | `editor/panels/` `examples/v0920*` `examples/v1160*` `docs/` | ① 升级 `FtQuickStatisticsPanel.js (<=260L)` 与 `V0920StatisticsPanel.js (<=240L)` 新增 120/240Hz 帧预算红绿灯、P95 帧时、热态 `COOL/WARM/HOT`、GPU 余量% 与分屏省 CSM 读数；② 校准 `v0920` 与 `v1160` (2P/4P 分屏) 默认低热配置与一键画质档；③ 落盘 `HIGH_FPS_LOW_THERMAL_CONSTITUTION.md` 并同步全文档至 `v0.40.0.0` | `audit:three === 0/0`、`docs:check` 59/59 0 断链、`audit:demos` 全绿、`--release 0 B` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 根导出收口 + 永久双零守门 + `npm run docs:build` 刷新离线站 + 实录 `v0920`/`v1160` 120–240Hz 红绿灯与 4P 分屏共享 CSM 双支 MP4 终验 → 封版 **`FTEngine v0.40.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.39.0.0` · 已封版归档）

- **决策 #182 ~ #188（`v0.31.0.0 ~ v0.37.0.0` · 已封版归档）**：`FT-GPU-Particle` 商标全清、`FTWater 2.2`、统一粒子 4 态 Compute、AI Agent 试玩输入、UE 权威房间服、双份深度审计瘦身与 Batch A/B/C 收官、物理 5/5 全齐（10 层刚体堆叠 Rapier 桥 + 15 轴 SAT）+ RFC 6455 WS 分片重组、历史性达成全仓 **`audit:three === 0/0/0`** 与全仓 **`EMPTY_CATCH === 0`** 双零基座。
- **决策 #189（`FTEngine v0.38.0.0` · 已封版归档）**：根治人类实机 4 项 P0 问题（动态池 `Cube_01` 拖轴不动 / 大纲重复 2 套目录与 4 个 `Empty_01__` / 搜索态无法折叠 / 新建直挂 `Environment`）+ 保留小孔 `FTCamera` 全新落地 `FTPhysicalLensCamera` 物理透镜相机全栈。
- **决策 #190（`FTEngine v0.39.0.0` · 已封版归档）**：主太阳 CSM 真动静双层缓存（`VM_INSTANCE_FLAG_DYNAMIC=8` + `shadowMobilityFilter` + 休眠 0 Shadow DC）+ `physics/FtShadowMobilityTracker` + `v0920` 主渲染链接入 `WebGpuPhysicalLensPass` 实机可玩/`Static` 动静阴影联动/修复大纲标题栏计数徽章 `0` + 全员共享 [Power 包的引用说明](../Power包的引用说明.md)。

---

## 三、下一阶段规划方向（`v0.41.0.0+` · 人类实机验收后排期）

1. **`FeiTuCart` 实战集成 120–240Hz 低热性能宪法、局部盒后效与物理透镜后视镜**：在 `FeiTuCart` 沙海狂风峡谷接入 `FtHighFpsQualityPresets`、`FtBoxPostEffectsPass`（沙尘/加速局部后效）、`FtCloudShadowProjection` 流动云影与 2P/4P 分屏低热护航完成项目实战定型（`R6 [BATTLE_TESTED]`）。
2. **`Sequencer` 过场焦距/光圈关键帧轨与双后端 SSIM 回归基线**：打通 `world/sequencer/` 驱动 `FTPhysicalLensCamera` 过场拉焦，并基于 `FtParityImageDiff` 将 `v1170` 双后端像素级 SSIM 接入定期 QA 对比。
3. **第二 Web 3D 后端验证与热插拔演进**：借助全仓 `audit:three === 0/0` 100% 跨框架解耦基座，按需规划原生 WebGPU 直驱或异构 3D 后端无感接入。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.39.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 `FtNetRpcRouter` + `rendering/` & `foundation/` `0` 裸 `THREE.*`）、`#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）、`#186`（`v0.35.0.0` Gamma 2.2/SSIM + XPBD 绳索/预破碎 + 四浮窗零遮挡）、`#187`（`v0.36.0.0` 双巨石瘦身 + 10 层刚体堆叠 Rapier 桥物理 5/5 全齐 + WS 分片 + 裸 Three `12→6` + 动态拉宽重排）、`#188`（`v0.37.0.0` 全仓 `audit:three === 0/0/0` + 全仓 0 空 catch + 15 轴刚体 SAT + Batch C 7 胖文件瘦身收官）、`#189`（`v0.38.0.0` 动态池拖轴/大纲重复/搜索折叠/新建放 `Environment` 四项根治 + `FTPhysicalLensCamera` 物理透镜相机全栈）与 `#190`（`v0.39.0.0` 主太阳 CSM 真动静双层缓存 + `FtShadowMobilityTracker` + `v0920` 物理透镜主链实机可玩/`Static` 阴影联动/大纲计数修复 + `Power包的引用说明.md`）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#191`）。

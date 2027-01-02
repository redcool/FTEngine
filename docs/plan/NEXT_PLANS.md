# `FTEngine` 当前在建与下一阶段细节计划（决策 #193 `v0.42.0.0` 第 51 连：全引擎 UI 防穿透 + `v1170` 真交互/可视火焰图 + `v1120` 异步双色高帧水体 + 正交天空盒云层 & `v0.43+`）

> **更新时间**：2027-01-02 ｜ **当前基线**：`FTEngine v0.41.0.0` → 冲刺 **`v0.42.0.0`**（决策 `#171 ~ #192` 连续二十一连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#192 (v0.41.0.0)` 已封版状态、**当前在建决策 #193 (`v0.42.0.0` 第 51 连里程碑：全引擎 UI 防穿透双保险与 3D 选框降底 `z:20` + 彻底修活 `v1170` 背包真消耗/Timeline 播完自动归零与 3D 联动/宋韵可视化内嵌火焰图面板 + `v1120` `64²` 异步 Worker FFT 高帧与近远双色 Fresnel + 正交天空盒零闪烁与 `Sky1` 写实多层卷云)** 以及 `v0.43+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [Undo/Redo 审计](./AUDIT_2027_UNDO_REDO_SYSTEM.md) ｜ [高帧低热性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md) ｜ [Power 包的引用说明](../Power包的引用说明.md) ｜ [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md) ｜ [公司实机测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md)

---

## 一、当前在建波：决策 #193（`FTEngine v0.42.0.0` · 第 51 连里程碑 · 三路并行）

**核心目标**：**正交天空盒零闪烁 + `Sky1` 写实多层卷云 + `FTWater 2.2` 风速/近远双色 Fresnel 真效** ∥ **`FTWater 2.2` `64²` 异步 Worker FFT 高帧提速与零 WebGL2 空跑** ∥ **全引擎 UI 防穿透双保险与 3D 选框降底 `z:20` + 彻底修活 `v1170` 背包/Timeline/可视化内嵌火焰图面板 + `v1120` 面板升级与文档同步**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/atmosphere/` `rendering/water/` | 根治 `WebGpuAtmosphereCompositePass` 正交模式天空盒黑白闪烁；升级 `FtSky1ProceduralWgsl` 多层卷积写实云幕；`FtWater2OpticalShaders` / `FtWater2ThreeMounter` 实装近远双色 Fresnel (`nearWaterColor` / `farWaterColor` / `fresnelColorPower`) 与 `windSpeed` / `flowStrength` 实时联动 | `audit:shaders` GLSL+WGSL 双栈全绿、`test:foundation` 全绿、4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `rendering/water/` | 新建 `FtWaterFftWorkerClient` 将 Crest 3 级联 Stockham FFT 移入独立异步 Web Worker；默认 `liveCpuFftBridgeResolution = 64` + `useWorkerFft = true`；根治 WebGL2 轨下无消费的 WebGPU `webgpuFft.dispatch` 空跑，单帧主线程耗时显著下降 | 0 裸 `THREE.*`、0 空 catch、Worker/同步双降级一致、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `examples/common/` `editor/` `ui/` `examples/v1170*` `examples/v1120*` `docs/` | ① `FtShowcaseObjectPicker` 3D 选框 `z-index: 1180→20` + `FtShowcaseHost.isEventInsideFtUi`（`target.closest` + `elementsFromPoint` 双保险）+ `FtPanelFrame`/`FtRuntimeGameHudWidgets`/`FtTimelineSequencerPanel` `data-ft-ui-block="1"` 防穿透；② 彻底修活 `v1170` 背包（点击选格/双击或「使用 (A)」或按 `A` 真扣数弹 Toast、按 `B`/`Esc`/`×` 关闭）、Timeline（末尾点播放自动归零走针并驱动 3D 镜头/日光/角色）与可视化内嵌火焰图面板 `V1170VisualFlameGraphModal`（含 120/240Hz 参考线与显式「保存 Trace (.json)」）；③ 升级 `v1120` 面板（`64²` 异步 Worker + 去 WebGL2 空跑 + 近/远双色 Fresnel）并全文档同步至 `v0.42.0.0` | 真鼠标 CDP 实操录证零穿透、`audit:three === 0/0`、`docs:check` 60/60 0 断链、`--release 0 B` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与真鼠标双 MP4 | 遵循第 27 条铁律真鼠标实操录屏核验 `v1170`（背包消耗/零穿透/Timeline 播放/可视火焰图）+ `v1120`（64² 异步高帧/双色 Fresnel/风速水流）+ `v0920`（正交零闪烁/写实云幕）+ `npm run docs:build` → 封版 **`FTEngine v0.42.0.0`** | 全 10 门禁 + 真鼠标双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.41.0.0` · 已封版归档）

- **决策 #182 ~ #188（`v0.31.0.0 ~ v0.37.0.0` · 已封版归档）**：`FT-GPU-Particle` 商标全清、`FTWater 2.2`、统一粒子 4 态 Compute、AI Agent 试玩输入、UE 权威房间服、双份深度审计瘦身与 Batch A/B/C 收官、物理 5/5 全齐（10 层刚体堆叠 Rapier 桥 + 15 轴 SAT）+ RFC 6455 WS 分片重组、历史性达成全仓 **`audit:three === 0/0/0`** 与全仓 **`EMPTY_CATCH === 0`** 双零基座。
- **决策 #189 ~ #191（`v0.38.0.0 ~ v0.40.0.0` · 已封版归档）**：根治拖轴/大纲重复/搜索折叠/新建放 `Environment` 四项 P0 + `FTPhysicalLensCamera` 全栈与 `v0920` 主后效实机可玩 + 主太阳 CSM 真动静双层缓存与 `Static` 联动 + `Power包的引用说明.md` + [高帧频 120–240Hz 含分屏 + 低中发热第一性能宪法](./HIGH_FPS_LOW_THERMAL_CONSTITUTION.md)、`FtHighFpsQualityPresets`、`FtBoxPostEffectsPass` / `FtCloudShadowProjection` 与 `FT Statistics` 红绿灯。
- **决策 #192（`FTEngine v0.41.0.0` 第 50 连 · 已封版归档）**：全光源统一 `Shadow Color` + 双模 `r8` 透光软影 / `shadowCasterCutoff` 镂空阴影 + `FTEngineSystems` 全面接管 `world/transaction/` (`FtTransactionService` / `FtSceneMutationGateway`) 与 [Undo/Redo 审计](./AUDIT_2027_UNDO_REDO_SYSTEM.md) + Inspector 极简瘦身与 `v0920` 全 7 类实体删除撤销闭环。

---

## 三、下一阶段规划方向（`v0.41.0.0+` · 人类实机验收后排期）

1. **`FeiTuCart` 实战集成 120–240Hz 低热性能宪法、局部盒后效与物理透镜后视镜**：在 `FeiTuCart` 沙海狂风峡谷接入 `FtHighFpsQualityPresets`、`FtBoxPostEffectsPass`（沙尘/加速局部后效）、`FtCloudShadowProjection` 流动云影与 2P/4P 分屏低热护航完成项目实战定型（`R6 [BATTLE_TESTED]`）。
2. **`Sequencer` 过场焦距/光圈关键帧轨与双后端 SSIM 回归基线**：打通 `world/sequencer/` 驱动 `FTPhysicalLensCamera` 过场拉焦，并基于 `FtParityImageDiff` 将 `v1170` 双后端像素级 SSIM 接入定期 QA 对比。
3. **第二 Web 3D 后端验证与热插拔演进**：借助全仓 `audit:three === 0/0` 100% 跨框架解耦基座，按需规划原生 WebGPU 直驱或异构 3D 后端无感接入。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.40.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 `FtNetRpcRouter` + `rendering/` & `foundation/` `0` 裸 `THREE.*`）、`#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）、`#186`（`v0.35.0.0` Gamma 2.2/SSIM + XPBD 绳索/预破碎 + 四浮窗零遮挡）、`#187`（`v0.36.0.0` 双巨石瘦身 + 10 层刚体堆叠 Rapier 桥物理 5/5 全齐 + WS 分片 + 裸 Three `12→6` + 动态拉宽重排）、`#188`（`v0.37.0.0` 全仓 `audit:three === 0/0/0` + 全仓 0 空 catch + 15 轴刚体 SAT + Batch C 7 胖文件瘦身收官）、`#189`（`v0.38.0.0` 动态池拖轴/大纲重复/搜索折叠/新建放 `Environment` 四项根治 + `FTPhysicalLensCamera` 物理透镜相机全栈）、`#190`（`v0.39.0.0` 主太阳 CSM 真动静双层缓存 + `FtShadowMobilityTracker` + `v0920` 物理透镜主链实机可玩/`Static` 阴影联动/大纲计数修复 + `Power包的引用说明.md`）与 `#191`（`v0.40.0.0` 高帧频 120–240Hz 低热第一性能宪法 + Power `Box_PostEffects`/云影 + 热控分屏治理器 + `Statistics` 红绿灯校准）与 `#192`（`v0.41.0.0` 全光源 `Shadow Color` + 双模透光/镂空阴影 + `FtTransactionService` 统一撤销网关 + Inspector 极简瘦身）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#193`）。

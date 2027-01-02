# `FTEngine` 当前在建与下一阶段细节计划（决策 #190 `v0.39.0.0` 主太阳 CSM 真动静双层缓存 + `v0920` 物理透镜实机渲染/`Static` 阴影联动 + Power 包参考文档 & `v0.40+`）

> **更新时间**：2027-01-02 ｜ **当前基线**：`FTEngine v0.38.0.0` → 冲刺 **`v0.39.0.0`**（决策 `#171 ~ #189` 十八连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#189 (v0.38.0.0)` 已封版状态、**当前在建决策 #190 (`v0.39.0.0` · 主太阳 CSM 真动静双层缓存与 GPU `Static/Dynamic` 位分流 + 场景动静休眠追踪器 `FtShadowMobilityTracker` + `v0920` 主渲染链接入 `WebGpuPhysicalLensPass` 实机可玩/`Static` 阴影联动/修复大纲计数徽章 `0` + 落盘 [Power 包的引用说明](../Power包的引用说明.md))** 以及 `v0.40+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [Power 包的引用说明](../Power包的引用说明.md) ｜ [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [公司实机测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md)

---

## 一、当前在建波：决策 #190（`FTEngine v0.39.0.0` · 主太阳 CSM 真动静双层缓存 + `v0920` 物理透镜实机渲染 + `Power` 包引用说明 · 三路并行）

**核心目标**：**落地主太阳 CSM 真动静双层深度合成、GPU `Static/Dynamic` 位掩码与 `docs/Power包的引用说明.md`** ∥ **落地 `physics/FtShadowMobilityTracker` 动静休眠协调器与 `FtPhysicalLensCameraComponent <= 230L` 瘦身** ∥ **修复大纲标题栏计数徽章 `0`、打通 `v0920` `Static` 勾选框动静阴影联动、将 `WebGpuPhysicalLensPass` 接入 `v0920` 主后效链并同步文档索引至 `v0.39.0.0`**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/virtual-mesh/` `rendering/post-process/` `docs/Power包的引用说明.md` | `VmWgslCommon` 导出 `VM_INSTANCE_FLAG_DYNAMIC=8` + `setInstanceStaticFlag`；`VirtualMeshPbrResolveWgsl` 加 `shadowMobilityFilter`（0 字节扩张）；`WebGpuVirtualMeshCsm` 真双层深度合成（静态 0 重绘、动态仅刷动态体、全休眠 0 Shadow DC）+ 修复 `WebGpuVirtualMeshRenderer` 漏调；撰写全员共享 `docs/Power包的引用说明.md`（0 盘符） | `audit:shaders` 双栈全绿、`test:foundation` 全绿、静态 0 重绘/全休眠 0 Shadow DC、0 盘符 |
| **Wave 1B · `FTEngineSystems`** | `physics/` `world/camera/` | 新建 `physics/FtShadowMobilityTracker.js (<=240L)` 追踪 `static/dynamic` 归属、Transform 变更与静止自动休眠（支持 `±100m` 原点漂移 0 误触发，输出 `ft.physics.shadow-mobility/v1`）；瘦身 `world/camera/FtPhysicalLensCameraComponent.js (275L→<=230L)` | 0 DOM / 0 Three / 0 空 catch、休眠零开销与原点漂移 0 误触发、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `editor/` `examples/v0920*` `docs/` | ① 修复 `FtSceneOutlinerPanel.js` 标题栏计数徽章恒显 `0`（实时显真实节点总数与过滤 `命中/总数`）；② 打通 `v0920` Inspector `Static` 勾选框 ↔ `vmRenderer.setInstanceStaticFlag`（静态地形默认 `true`、新建原语默认 `false`）；③ `v0920` 主后效链正式接入 `WebGpuPhysicalLensPass` 实机可玩（小孔↔物理透镜实时生效/关闭 0 开销）；④ 登记 `Power包的引用说明.md` 至 `docs/README.md` 与 `docs-manifest.json` 并同步 `docs/plan/` 至 `v0.39.0.0` | `audit:three === 0/0`、`docs:check` 58/58 0 断链、`audit:demos` 全绿、Chromium `v0920` 实机光学效果可见、`--release 0 B` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 根导出收口 + 永久保底双零 `audit:three === 0/0/0` & `EMPTY_CATCH === 0` + `npm run docs:build` 刷新离线文档站 + 实录 `v0920` CSM 动静双层阴影与物理透镜实时渲染双支 MP4 终验 → 封版 **`FTEngine v0.39.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.38.0.0` · 已封版归档）

- **决策 #182 ~ #186（`v0.31.0.0 ~ v0.35.0.0` · 已封版归档）**：`FT-GPU-Particle` 商标全清、`FTWater 2.2`、统一粒子 4 态 Compute、AI Agent 试玩输入、UE 权威房间服、双份深度审计瘦身、弹道导弹/绳索/预破碎、Gamma 2.2/SSIM 与 `v1100` 四浮窗零遮挡。
- **决策 #187 ~ #188（`FTEngine v0.36.0.0 ~ v0.37.0.0` · 已封版归档）**：拆解全仓双巨石 `CollisionShapes`/`TriangleFlatBvh` 与 Batch B/C 胖文件收官；物理 5/5 全齐（10 层刚体堆叠 Rapier 桥 + 15 轴刚体完整 SAT）+ RFC 6455 WS 多帧分片重组；历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs` 与全仓 `EMPTY_CATCH === 0` 双零基座。
- **决策 #189（`FTEngine v0.38.0.0` · 已封版归档）**：彻底根治人类实机 4 项 P0 问题（动态池 `Cube_01` 拖轴不动 / 大纲重复 2 套目录与 4 个 `Empty_01__` / 搜索态无法折叠 / 新建物体直挂 `Environment` 一级目录）并 100% 保留经典小孔 `FTCamera` 全新落地 **`FTPhysicalLensCamera`** 物理透镜相机全栈（L0 数学/6 预设 + L2 双端 WGSL/GLSL + L3 追焦/4~16 帧光圈累积 + L4 `FtPhysicalLensInspectorView` 与 `PHYSICAL_LENS_CAMERA_PLAN.md`）。

---

## 三、下一阶段规划方向（`v0.40.0.0+` · 人类实机验收后排期）

1. **`FeiTuCart` 实战集成 `FTPhysicalLensCamera` 与 `Power` 家族高价值低带宽后效**：在 `FeiTuCart` 沙海狂风峡谷实装凸面后视镜 + 过弯 Panini + 结合 `Power包的引用说明.md` 有选择吸纳自动曝光/风格滤镜完成项目实战定型（`R6 [BATTLE_TESTED]`）。
2. **`Sequencer` 过场焦距/光圈关键帧轨与双后端 SSIM 回归基线**：打通 `world/sequencer/` 驱动 `FTPhysicalLensCamera` 过场拉焦，并基于 `FtParityImageDiff` 将 `v1170` 双后端像素级 SSIM 接入定期 QA 对比。
3. **第二 Web 3D 后端验证与热插拔演进**：借助全仓 `audit:three === 0/0` 100% 跨框架解耦基座，按需规划原生 WebGPU 直驱或异构 3D 后端无感接入。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.38.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 `FtNetRpcRouter` + `rendering/` & `foundation/` `0` 裸 `THREE.*`）、`#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）、`#186`（`v0.35.0.0` Gamma 2.2/SSIM + XPBD 绳索/预破碎 + 四浮窗零遮挡）、`#187`（`v0.36.0.0` 双巨石瘦身 + 10 层刚体堆叠 Rapier 桥物理 5/5 全齐 + WS 分片 + 裸 Three `12→6` + 动态拉宽重排）、`#188`（`v0.37.0.0` 全仓 `audit:three === 0/0/0` + 全仓 0 空 catch + 15 轴刚体 SAT + Batch C 7 胖文件瘦身收官）与 `#189`（`v0.38.0.0` 动态池拖轴/大纲重复/搜索折叠/新建放 `Environment` 四项根治 + `FTPhysicalLensCamera` 物理透镜相机全栈）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#190`）。

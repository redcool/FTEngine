# `FTEngine` 当前在建与下一阶段细节计划（决策 #189 `v0.38.0.0` 实机 4 项 Bug 根治 + `FTPhysicalLensCamera` 物理透镜相机全栈 & `v0.39+`）

> **更新时间**：2027-01-02 ｜ **当前基线**：`FTEngine v0.37.0.0` → 冲刺 **`v0.38.0.0`**（决策 `#171 ~ #188` 十七连大版本全部已封版归档）  
> **阅读指引**：本文件记录决策 `#188 (v0.37.0.0)` 已封版状态、**当前在建决策 #189 (`v0.38.0.0` · 根治人类实机 4 项核心问题 [动态池 `Cube_01` 拖轴不动 / 大纲重复节点 / 搜索态无法折叠 / 新建物体直挂 `Environment`] + 保留小孔 `FTCamera` 并全新落地 `FTPhysicalLensCamera` 物理透镜相机全栈)** 以及 `v0.39+` 实战演进方向。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [物理透镜相机计划](./PHYSICAL_LENS_CAMERA_PLAN.md) ｜ [图形优化审计](./AUDIT_2027_GRAPHICS_OPTIMIZATION.md) ｜ [系统优化审计](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md) ｜ [公司实机测试核对表](./TOMORROW_HUMAN_TEST_CHECKLIST.md) ｜ [统一粒子物理计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md)

---

## 一、当前在建波：决策 #189（`FTEngine v0.38.0.0` · 实机 4 项 Bug 根治 + `FTPhysicalLensCamera` 物理透镜相机全栈 · 三路并行）

**核心目标**：**秒修动态池拖轴不动 P0 Bug 并落地 L0 物理透镜相机核与 L2 双端 WGSL/GLSL 光学后效** ∥ **保留小孔 `CameraComponent` 并新建游戏级 `FtPhysicalLensCameraComponent`（追焦/光圈累积/局部透镜）** ∥ **彻底根治大纲重复节点、搜索态无法折叠、新建放 `Environment` 并落地 `FtPhysicalLensInspectorView` 与规划文档**。

| 并行通道 | 负责域 | 核心交付物与技术指标 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Wave 1A · `FTEngineMaster`** | `foundation/virtual-mesh/` `foundation/render-pipeline/` `rendering/post-process/` | 修复 `VirtualMeshDynamicInstancePool.updateInstanceTransform` 致新建 `Cube_01` 拖轴不动 P0 Bug 并立即 flush GPU；保留小孔 `FTCamera`，新建 L0 `FtPhysicalLensMath + FtPhysicalLensCamera`（Panini/Fisheye/Cylindrical 原生曲面 + Halton 4~16 帧光圈抖动 + 6 套预设）与双端 WGSL+GLSL `WebGpuPhysicalLensPass` | 动态实例拖拽 GPU 缓冲 100% 同步、`audit:shaders` 双栈全绿、`test:foundation` 全绿、4 轮 `+0/+0` |
| **Wave 1B · `FTEngineSystems`** | `world/camera/` | 100% 保留 `CameraComponent.js`；新建 `FtLensTemporalAccumController.js`（运动回退实时单帧 / 静止过场 4~16 帧光圈累积）与 `FtPhysicalLensCameraComponent.js`（小孔↔物理透镜热切、临界阻尼 Rack Focus 追焦、狙击镜/凸面镜/水晶球局部透镜与 `ft.camera.physical-lens-state/v1` 快照） | 0 DOM / 0 Three / 0 空 catch、16 帧收敛与追焦精度达标、4 轮 `+0/+0` |
| **Wave 1C · `TechArt`** | `editor/` `examples/v0920*` `docs/plan/` | ① 根治 `FtHierarchyTreeView.js` 二次建树致重复 2 套目录与 4 个 `Empty_01__`；② 根治搜索态 `_forceExpand` 锁死致无法折叠（引入独立 `searchCollapsedKeys`）；③ `V0920HierarchyTreeAdapter` 新建动态原语与空物体默认直挂 `Environment` 一级目录且自动展开高亮并同步重命名；④ 新建 `FtPhysicalLensInspectorView.js (<=260L)` + `docs/plan/PHYSICAL_LENS_CAMERA_PLAN.md` 并同步至 `v0.38.0.0` | `audit:three === 0/0`、`docs:check` 57/57 0 断链、`audit:demos` 全绿、大纲 0 重复/搜索可折叠、`--release 0 B` |
| **Wave 2 · `FTEngineQA`** | 全仓收口与双 MP4 | 根导出收口 + 永久保底 `audit:three === 0/0/0` + `npm run docs:build` 刷新离线文档站 + 实录 `v0920` 拖拽/大纲/透镜双支 MP4 终验 → 封版 **`FTEngine v0.38.0.0`** | 全 10 门禁 + 双 MP4 亲审 100% PASS |

---

## 二、近期已封版里程碑速览（`v0.31.0.0 ~ v0.37.0.0` · 已封版归档）

- **决策 #182 ~ #186（`v0.31.0.0 ~ v0.35.0.0` · 已封版归档）**：`FT-GPU-Particle` 商标全清、`FTWater 2.2`、统一粒子 4 态 Compute、AI Agent 试玩输入、UE 权威房间服、双份深度审计瘦身、弹道导弹/绳索/预破碎、Gamma 2.2/SSIM 与 `v1100` 四浮窗零遮挡。
- **决策 #187（`FTEngine v0.36.0.0` · 已封版归档）**：拆解双巨石 `CollisionShapes`/`TriangleFlatBvh` + `EnvironmentProbeSystem` 与 `Ragdoll`/`Blender`/`AStar` 至 `<=340L`；落地 10 层刚体堆叠与 Rapier 桥 (`FtRigidBodyStackingSolver`，物理 5/5 全齐) + RFC 6455 WS 多帧分片重组；6 份旗舰示例全迁 `backend-adapter` (`audit:three 12→6`) + `reflowStaggeredWindows` 浮窗动态拉宽重排。
- **决策 #188（`FTEngine v0.37.0.0` · 已封版归档）**：历史性达成全仓 `audit:three === 0 files / 0 bareImports / 0 globalRefs`（最后 6 份示例全迁 `backend-adapter`）；补齐完整 15 轴刚体 SAT (`FtRigidContactManifold` 6 面+9 棱边) + 清零 `core/` 最后空 `catch`；Batch C 全部 7 份胖文件瘦身至 `<=340L` + `FtEditorV034SystemsDockKit` 精简至 `191L <= 230L`。

---

## 三、下一阶段规划方向（`v0.39.0.0+` · 人类实机验收后排期）

1. **`FTPhysicalLensCamera` 接入主线渲染管线与 `Sequencer` 过场轨**：在 `v0920`/`v1170` 实时画面中实装 Panini/Fisheye/Anamorphic 后效直出，并接入 `FeiTuCart`（凸面后视镜 + 过弯 Panini）完成项目实战定型（`R6 [BATTLE_TESTED]`）。
2. **双后端像素级 SSIM 自动化回归基线**：基于 `FtParityImageDiff` 将 `v1170` WebGPU/WebGL2 双端色差与 SSIM 接入定期 QA 对比回归。
3. **第二 Web 3D 后端验证与热插拔演进**：借助全仓 `audit:three === 0/0` 100% 跨框架解耦基座，按需规划原生 WebGPU 直驱或异构 3D 后端无感接入。

---

## 四、已封版历史里程碑速览（`v0.20.1.0 → v0.37.0.0` · 全部已封版归档）

决策 `#171`（`v0.20.1.0` 基础阴影封顶/KCC/多手柄）、`#172`（`v0.21.0.0` `16K²` VSM + `1D/2D BlendTree` + 帮助文档站）、`#173`（`v0.22.0.0` 千人 AI/CSP 联机）、`#174`（`v0.23.0.0` `World Partition` + 运行时 UI + 火焰图）、`#175`（`v0.24.0.0` 跨 Web 3D 抽象层）、`#176`（`v0.25.0.0` `FT-GPU-Particle` 16K 粒子 + 256 贴花 + 嵌套 Prefab `FtPrefabOverrideDiffModel`）、`#177`（`v0.26.0.0` 透明折射/Mipmap 预算 + 5 轨 Sequencer + 真 PIE `FtPlayInEditorSandbox` 与 `FtTimelineSequencerPanel`）、`#178`（`v0.27.0.0` `v1170` 14 域全栈台 `V1170FullEngineGameplayKernel`）、`#179`（`v0.28.0.0` 4-Splat 地形/60Hz 热控 DRS/UE5 GAS/容灾存档）、`#180`（`v0.29.0.0` 105K 植被风场 + `FtQuestAndDialogueGraph` + `FtLocalizationTable`）、`#181`（`v0.30.0.0` 五域合流桥与 `v1100` 旗舰工作台）、`#182`（`v0.31.0.0` `FT-GPU-Particle` 商标正名/`FTWater 2.2`/双端步进器）、`#183`（`v0.32.0.0` 统一粒子 4 态 Compute + AI Agent 试玩输入）、`#184`（`v0.33.0.0` UE 权威房间服 `FtNetRpcRouter` + `rendering/` & `foundation/` `0` 裸 `THREE.*`）、`#185`（`v0.34.0.0` 双份审计瘦身 + 弹道制导导弹 + 全 `editor/` `0` 裸 `THREE.*`）、`#186`（`v0.35.0.0` Gamma 2.2/SSIM + XPBD 绳索/预破碎 + 四浮窗零遮挡）、`#187`（`v0.36.0.0` 双巨石瘦身 + 10 层刚体堆叠 Rapier 桥物理 5/5 全齐 + WS 分片 + 裸 Three `12→6` + 动态拉宽重排）与 `#188`（`v0.37.0.0` 全仓 `audit:three === 0/0/0` + 全仓 0 空 catch + 15 轴刚体 SAT + Batch C 7 胖文件瘦身收官）均已全量封版归档至 [COMPLETED_MILESTONES.md](./COMPLETED_MILESTONES.md)（当前在建见上方 `#189`）。

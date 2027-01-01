# `FTEngine` 统一粒子物理引擎与可插拔双端步进计划（`v0.31 → v0.36`）

> **更新时间**：2027-01-01 ｜ **基线版本**：`FTEngine v0.35.0.0 → v0.36.0.0` ｜ **状态**：`[COMPLETED · 5/5 物理分系统全量闭环落地]`  
> **关联现役基础设计**：[Phase H 统一粒子 XPBD 物理底盘设计案](../physics/大世界物理与交互体系PhaseH_统一粒子XPBD物理底盘与弹簧臂Dither及Gizmo技术设计案.md) ｜ [计划中枢](./README.md) ｜ [下阶段细节计划](./NEXT_PLANS.md)

---

## 一、核心定位：统一粒子物理（XPBD）× 可插拔双端步进引擎

围绕「用一套统一粒子物理底盘覆盖刚体、柔体、布料、布娃娃与水体耦合，并将步进计算独立解耦为可插拔后端」的引擎路线，正式将物理系统重构为 **「数据真源层 × 独立步进执行层 × 玩法门面层」** 三层架构：

```mermaid
flowchart LR
  Game["上层游戏 / KCC / 载具 / 水体 / 编辑器"] --> World["FTEngine/physics/ 门面<br/>刚体/柔体/布料/布娃娃/水体耦合"]
  World --> SoA["16B 对齐统一粒子 SoA 缓冲<br/>posInvMass / prevPosRadius / velDamping / metaPhase"]
  SoA --> Stepper["独立步进模块: FtParticlePhysicsStepper"]
  Stepper -->|"默认 (WebGPU)"| GPU["Backend A: webgpu_compute<br/>WGSL @compute (<=8 StorageBuf, 0 BG/帧)"]
  Stepper -->|"一键切换 / WebGL2 回退"| CPU["Backend B: cpu_worker_job<br/>CPU WorkerJobSystem 多线程分块步进"]
```

---

## 二、现有资产盘点与缺口诊断

| 现有模块 | 当前状态 | 主要缺口与演进方向 |
| :--- | :--- | :--- |
| `foundation/physics-core/XpbdParticleSolver.js` (`1002L`) | 已有 16B SoA 与 5 类 XPBD 约束 CPU 原型 | 单文件偏胖需模块化；仅有预测阶段 WGSL 片段，未接入完整 Compute 约束求解管线 |
| `physics-gpu/GpuParticlePhysicsWorld.js` (`339L`) | 已有布料/碎块/骨骼胶囊 Compute 雏形 | 仅支持简单距离约束，尚未与统一粒子刚体 Shape-Matching、柔体体积/粘结、水体浮力合流 |
| `physics/FtPhysicsJobStepper.js` (`169L`) | 仅有 CPU `WorkerJobSystem` 固定步长分块 | 尚未升级为同时统管 **WebGPU Compute（默认）↔ CPU `WorkerJobSystem`** 的独立可插拔步进器 |
| `physics/FtKinematicCharacterController.js` / `FtVehicleSuspensionPhysics.js` / `FtCollisionLayerMatrix.js` / `FtPhysicsMaterialLibrary.js` | 已达到商业 `PRODUCTION` 级 | 继续保留为解析几何/权威角色与载具层，与粒子物理共享碰撞矩阵、材质表与力场 |

---

## 三、独立步进模块设计（`FtParticlePhysicsStepper`）

将所有物理步进计算抽离为完全独立、可热切换的引擎模块（`FTEngine/foundation/physics-core/FtParticlePhysicsStepper.js` + `FtParticlePhysicsComputeWgsl.js`）：

1. **双后端统一契约**：
   - **`webgpu_compute`（默认）**：检测到可用 `GPUDevice` 时默认启用，在 GPU 侧零回读完成 `Predict → 空间哈希宽相/静态胶囊碰撞 → Distance / Bending / Shape-Matching / SoftBody Volume / Buoyancy 约束投影 → Velocity & Damping 更新`，严守 **`<= 8` Storage Buffers**、稳态 **`0 BindGroup/帧`**；
   - **`cpu_worker_job`（随时可切 / WebGL2 自动回退）**：复用同一份 16B 对齐 `TypedArray` SoA 缓冲，通过 `@ft/common/worker-job-system` 多线程分块异步步进（无 Worker 环境自动零痛回退同步）。
2. **核心工程指标**：
   - 支持运行期无缝热切 `stepper.setBackend('webgpu_compute' | 'cpu_worker_job')`，状态零丢失；
   - 同初值单步/多步下 **CPU 与 GPU 数值偏差 `< 1e-4`**；
   - 固定步长累加器（默认 `60Hz`，可配 `substeps = 2~6`、`maxSubSteps = 4` 防死亡螺旋）输出平滑插值因子 `alpha`；
   - 4 轮创建/切后端/销毁显存与 Worker 严格 **`+0/+0`** 零泄漏。

---

## 四、统一粒子物理能力分层规划

| 物理形态 | 实现机制（共享 16B SoA 粒子缓冲） | 典型游戏用途 | 排期版本 |
| :--- | :--- | :--- | :---: |
| **独立双端步进器** | `FtParticlePhysicsStepper`（`webgpu_compute` 默认 ↔ `cpu_worker_job`）+ 原生 WGSL 核 | 全物理统一调度与跨端性能伸缩 | **`v0.31.0.0` (#182)** |
| **粒子刚体（Rigid Body）** | 4~16 粒子聚类 + **3×3 极分解 Shape-Matching** + 静态 BVH/解析碰撞 | 爆炸碎块、木箱/油桶、可破坏掩体、与布料/水体双向耦合 | **`v0.32.0.0` (#183)** |
| **柔体（Soft Body）** | 距离约束 + **四面体/近似体积保持约束** + 可断裂/自愈粘结键 + 1-DC SDF Metaball | 史莱姆/粘结细胞怪物、弹性轮胎、软体器官/受击形变 | **`v0.32.0.0` (#183)** |
| **布料与次级骨骼（Cloth）** | 结构/剪切/等距弯曲约束 + 角色骨骼胶囊防穿模 + 全局风场 | 披风、旗帜、帐篷布、绳索与头发物理 | **`v0.32.0.0` (#183)** |
| **水体浮力与流体耦合** | 采样 `FTWater 2.2` 实时波高/法线/流速，注入浮力 + 阻力 + 推力 | 漂浮木箱/浮标/小船、水中碎块与角色涉水阻力 | **`v0.31~v0.32`** |
| **权威角色与载具（混合双核）** | 保留 `KCC` + `FtVehicleSuspensionPhysics` + `32×32` 碰撞矩阵 + 可选 `Plugins/rapier3d` | 高精防穿透角色移动、废土 4 轮悬架赛车与重度多体堆叠 | **已落地 · 持续联调** |

---

## 五、分阶段交付里程碑

1. **Phase P1（决策 #182 · `FTEngine v0.31.0.0`）**：落地独立模块 `FtParticlePhysicsStepper`（WebGPU Compute 默认 + CPU `WorkerJobSystem` 一键切换）与基础 XPBD Compute Shader 核（`audit:shaders` 原生通过，CPU/GPU 偏差 `< 1e-4`），编辑器新增步进后端切换控件。
2. **Phase P2（决策 #183 · `FTEngine v0.32.0.0`）**：拆解瘦身 `XpbdParticleSolver.js`，在双端步进器中补全 **Shape-Matching 粒子刚体、体积保持柔体、布料弯曲防穿模与水体浮力耦合**，并交付统一 `FtParticlePhysicsInspectorPanel` 与双端实拍 MP4。
3. **Phase P3（决策 #184 · `FTEngine v0.33.0.0`）**：将双端粒子物理与 `FTWater 2.2` 合流进 `FtEnvironmentAndFxRenderBridge`，并在开放场景完成千粒子压测与低端机自动降级 CPU Worker 基线锁定。

---

## 六、物理引擎缺失分系统补全与中长期排期（决策 #185 审计增补）

结合 2027 全盘非图形系统审计（详见 [2027 非图形系统审计与优化计划](./AUDIT_2027_SYSTEMS_OPTIMIZATION.md)），在统一粒子物理双端步进器基础上，明确补录 5 大实战物理分系统细纲与落地排期：

| 序号 | 物理分系统 | 核心机制与引擎耦合契约 | 状态 / 排期 |
| :---: | :--- | :--- | :---: |
| **1** | **通用弹道与制导导弹（`physics/FtBallisticsAndMissilePhysics.js`）** | 扁平 SoA 固定对象池（`>= 128` 并发、0 GC、`±100m` 原点漂移）；覆盖无制导抛射体（重力/二次风阻/风场偏流/CCD 跳弹）与制导导弹（3D 比例导引 PN `N=3~5`、最大过载与角速率限幅、推进剂燃料衰减、连续线段近炸引信）；复用 `sweepProjectileRayCcd` 防高速穿隧，引爆自动联动 `ForceFieldVolume` 爆炸冲量、`FTWater 2.2` 水面飞溅、焦痕贴花与声学事件，输出 `ft.physics.ballistics-stats/v1` | **`v0.34.0.0` (#185 已落地)** |
| **2** | **关节-粒子簇双向耦合桥（`physics/JointConstraints.js::bindParticleStepper`）** | 在不破坏既有 `bodies` API 前提下，新增 `bindParticleStepper(stepper, bodyToParticleIndexMap)`，使 `FixedJoint / SpringJoint` 每步自动读取/写回 `FtParticlePhysicsStepper` 16B SoA 位置与速度缓冲，打通解析刚体/悬架与粒子物理双向受力 | **`v0.34.0.0` (#185 已打通)** |
| **3** | **结构破碎与碎片粒子化（`physics/FtDestructibleFracturePhysics.js`）** | 静态预裂 Voronoi/Convex 构件受爆炸力场或高速撞击冲量超断裂阈值时即时裂解，自动转为 `FtParticlePhysicsStepper` 粒子刚体簇（Shape-Matching）参与碰撞、翻滚、休眠烘焙（`SLEEPING_BAKED`）与撞击声学/烟尘 VFX，输出 `ft.physics.fracture-stats/v1` | **`v0.35.0.0` (#186 已落地)** |
| **4** | **绳索 / 缆线 / 拖车索与绞盘（`physics/FtRopeAndCableSystem.js`）** | 复用统一粒子距离+等距抗弯 XPBD 链条，结合端点锚定、双向张力反馈、绞盘收放（`setWinchLength`）与超张力断裂保护（`breakTension`），支持废土载具 `FtVehicleSuspensionPhysics` 拖车索与吊缆，输出 `ft.physics.rope-stats/v1` | **`v0.35.0.0` (#186 已落地)** |
| **5** | **刚体精确堆叠与 `Plugins/rapier3d` 实战桥接（`physics/FtRigidBodyStackingSolver.js`）** | 面向重度多刚体稳定堆叠、复杂凸包摩擦与高速连环撞击场景：落地顺序冲量接触流形求解器（10 层高塔 180 帧稳叠休眠 + 撞击坍塌）与零静态侵入 `attachRapierBackend()` 热插拔实战桥，无 WASM 环境无缝回退纯 JS 双轨验证（**物理 5/5 分系统全部闭环落地！**） | **`v0.36.0.0` (#187 落地 · 5/5 全齐)** |

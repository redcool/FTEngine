# `FTEngine` 2027 非图形核心系统全盘审计与优化计划（决策 #185 · `v0.34.0.0`）

> **审计时间**：2027-01-01 ｜ **审计范围**：`physics / input / ai / audio / network / world / gameplay` 7 大非图形运行期域（附带交叉盘点 `physics-gpu / core`）  
> **审计口径**：严格按 `SPEC-ENG-ROBUSTNESS-001 (R1~R8)` 与 `Agent代码工程纪律.md` 执行静态源码扫描 + 单文件行预算 + 热路径 GC + 边界容错审计。

---

## 一、7 大非图形域现状全景基线（2027-01-01 实扫）

| 子系统域 | 源码文件数 | 总行数 | 审计前最胖文件 | 空 `catch` | 裸 `THREE.` | 关键诊断摘要 |
| :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| **`physics/`** | 19 → 22 | 5,965 | `PhysicsWorld.js (816L)`、`RagdollController.js (587L)`、`PhysicalAnimationBlender.js (537L)` | 0 | 0 | 缺引擎级通用弹道/制导导弹；`JointConstraints` 未连通粒子步进器；`PhysicsWorld` 聚合存储/查询/编排偏胖 |
| **`input/`** | 8 → 10 | 2,351 | `InputSourceAdapter.js (635L)`、`InputManager.js (586L)` | 0 | 0 | `InputManager` 混杂常量提示表、DOM 监听、多手柄轮询与编排；需按单一职责拆瘦 |
| **`ai/`** | 18 | 5,800 | `GridAStarAndFlowField.js (564L)`、`LocalSectorFlowSolver.js (518L)`、`SectorPortalGraphBuilder.js (460L)` | 0 | 0 | 千人群集 `FtAiWorkerBatchScheduler` 实测 `0.27ms/帧` 达标；历史寻路/感知类单文件偏胖待后续拆瘦 |
| **`audio/`** | 10 | 2,198 | `SpatialAudioEngine.js (516L)` | 0 | 0 | 3A 化（遮挡/混响/Ducking/SoundCue/SoA/表面撞击）已完备；仅 `SpatialAudioEngine` 单文件 > 500L |
| **`network/`** | 13 | 2,752 | `NetSnapshotInterpolator.js (424L)` | 0 | 0 | UE 风格复制图、RPC、双模权威房间服（`v0.33`）已全绿；`NetSnapshotInterpolator` 可进一步拆离编解码与插值器 |
| **`world/`** | 52 | 12,719 | `PrefabRegistry.js (557L)`、`ProceduralBlueprintAssembler.js (556L)`、`StoryRunner.js (545L)` | 3 | 0 | `world/save-system/{SaveChecksumAndStorage.js (2), SaveSystem.js (1)}` 存遗留空 `catch`；大世界分区与 Sequencer 已达标 |
| **`gameplay/`** | 3 | 625 | `FtGameplayAbilityAndTagSystem.js (311L)` | 0 | 0 | GAS + 任务对话 DAG 结构紧凑均衡，全员 `<= 320L`，0 债 |

---

## 二、分层问题清单与优先级路线（P0 / P1 / P2）

### P0（本波决策 #185 立即落地）
1. **`physics/PhysicsWorld.js` 胖文件拆分瘦身（`816L → <= 340L`）**：按单一职责拆出 `PhysicsWorldSpatialStore.js`（动静双宽相存储与 TLAS 维护）与 `PhysicsWorldSceneQueries.js`（Raycast / SphereCast / CapsuleCast / Overlap / CCD 扫掠），原 `PhysicsWorld` 回归纯门面编排器且 100% 保持既有 API、事件与误差语义零回归。
2. **`input/InputManager.js` 胖文件拆分瘦身（`586L → <= 340L`）**：拆出 `InputBindingsAndPrompts.js`（设备枚举、多端提示、默认键位与径向死区曲线）与 `InputDeviceSampler.js`（键鼠/多手柄采样、望远镜曲线求值与失焦监听绑定），100% 保持四端热插拔、250ms 混合防抖、无障碍配置与 Agent 试玩接管零回归。
3. **补齐引擎级通用弹道与制导导弹系统（`physics/FtBallisticsAndMissilePhysics.js`）**：扁平 SoA 固定对象池（支持 `>= 128` 并发、热路径 0 GC、`±100m` 原点漂移），涵盖无制导抛射体（重力/二次阻力/风场/CCD 跳弹）与制导导弹（3D 比例导引 PN `N=3~5`、过载角速率限幅、燃料衰减、连续线段近炸引信），并通过纯回调/数据桥联动 `ForceFieldVolume` 爆炸冲量、`FTWater 2.2` 水面飞溅、表面焦痕贴花与撞击声学事件。
4. **打通关节与统一粒子步进器双向桥（`physics/JointConstraints.js`）**：新增可选 `bindParticleStepper(stepper, bodyToParticleIndexMap)`，支持 `FixedJoint / SpringJoint` 双向读写 `FtParticlePhysicsStepper` 16B SoA 缓冲，并顺带将 `JointConstraints.js` 从 `376L` 瘦身至 `<= 360L`。

### P1（建议 `v0.35.0.0` 跟进）
1. **清理 `world/save-system/` 遗留空 `catch`（3 处）**：在 `SaveChecksumAndStorage.js`（2 处）与 `SaveSystem.js`（1 处）显式记录降级原因并统计降级计数（对齐 `R8` 显式可观测）。
2. **中高频胖文件第二批瘦身**：按顺序拆解 `input/InputSourceAdapter.js (635L)`、`physics/RagdollController.js (587L)`、`physics/PhysicalAnimationBlender.js (537L)`、`ai/GridAStarAndFlowField.js (564L)` 与 `audio/SpatialAudioEngine.js (516L)` 至 `<= 360L`。
3. **热路径 GC 微优化**：`PhysicsWorldSpatialStore.collectCandidatesForAabb` 当前每查询分配 `seenStatic = new Set()` 与结果数组，高频 AI/弹道并发场景下可升级为帧级戳记数组（stamp array）与 `outCandidates` 复用槽。

### P2（建议 `v0.35~v0.36` 规划）
1. **物理缺失高阶能力补齐**（详见 [统一粒子物理引擎计划](./PHYSICS_PARTICLE_ENGINE_PLAN.md) 第六章）：结构预破碎→粒子刚体碎片化、XPBD 绳索/拖车索与 `Plugins/rapier3d` 复杂多体堆叠实战桥接。
2. **大世界与 AI 领域深度瘦身**：拆分 `world/prefab-assembly/PrefabRegistry.js (557L)`、`world/story-runtime/StoryRunner.js (545L)` 与 `network/NetSnapshotInterpolator.js (424L)`，并在 `FtNodeWebSocketServer` 补齐 RFC 6455 多帧分片续传重组。

---

## 三、决策 #185 Wave 1B 本波实测落地成果

| 指标项 | 改动前 | 改动后 | 变化与验收结论 |
| :--- | :---: | :---: | :--- |
| `physics/PhysicsWorld.js` 行数 | `816 L` | **`167 L`** | **`-79.5%`**（拆出 `SpatialStore 212L` + `SceneQueries 178L`，既有全部物理单测 0 回归） |
| `input/InputManager.js` 行数 | `586 L` | **`269 L`** | **`-54.1%`**（拆出 `BindingsAndPrompts 88L` + `DeviceSampler 121L`，四端与防抖/Agent 0 回归） |
| `physics/JointConstraints.js` 行数 | `376 L` | **`269 L`** | **`-28.5%`**，同步新增 `bindParticleStepper` 双向粒子步进器桥 |
| `physics/FtBallisticsAndMissilePhysics.js` | 缺失 | **`274 L`** | 全新扁平 SoA 128+ 并发弹道/PN 制导导弹/近炸/CCD 跳弹/爆炸与水面桥，输出 `ft.physics.ballistics-stats/v1` |
| 专项单测与全仓门禁 | — | **全绿** | `Decision185SystemsAuditAndBallistics.test.mjs`、`audit:three`、`test:foundation`、`test:unit` 全量 PASS |

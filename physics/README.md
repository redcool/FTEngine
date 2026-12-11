# FTEngine/physics（正式运行期物理系统 · Phase H1~H3 收官 · v0.0.1.31）

独立于 `ft-editor/` 之外的零 DOM / 零 Three.js 纯运行期物理底座（正式发包完整保留，且严禁静态导入 `Plugins/rapier3d/`）：

## Phase H1 底座（碰撞 / 空间宽相 / 弹簧臂 / Dither）
- **`core/`**：与 `FTCommonTools/physics-core/`（`v0.0.1.28`）通过 **SHA-256 比特级一致性门禁**强制同步的纯数学内核；
- **`PhysicsWorld.js`**：合流 Phase A `UnifiedSceneSpatialIndex`，废除 W4 重复 8m 哈希表，提供全套 Scene Queries、高速 CCD、`±100m` 原点漂移 `0.000000m`、子系统编排 `stepAll(dt)` 与 `attachPlugin / detachPlugin` 热插拔口；
- **`CameraSpringArm.js`** & **`CameraOcclusionDitherController.js`**：360° 严格 `0` 穿面弹簧臂 + 仅扫 `CAMERA_DITHER` 层屏门透明。

## Phase H2 统一粒子 XPBD 物理集群
- **`ForceFieldVolume.js`**：正/反爆炸、漩涡、阵风、水体阻力浮力；
- **`ClothSimulator.js`**：XPBD 距离+弯曲布料、胶囊防穿模、三档距离 LOD；
- **`SoftBodyMetaballSystem.js`**：死亡粘结细胞断裂/自愈 + 复用 `ProxyVolumeBase` **1 DC / 0 额外纹理槽** SDF Metaball 融球 + PBF 液滴 + Shape-Matched 碎块（含直接导出 `quaternion`）；
- **`PhysicalAnimationBlender.js`**：次级骨骼 XPBD 链条 + PD 受击混合 + 斜坡双足 Foot IK。

## Phase H3 完整物理生态收官
- **`RagdollController.js`**：13 骨标准胶囊布娃娃 + 锥形/铰链角度限位 + `ANIMATED → PARTIAL_HIT → FULL_RAGDOLL → SLEEPING_BAKED` 状态机（静止 `>1.5s` 自动休眠烘焙严格 `0` 求解开销、外力唤醒与平滑起身）；
- **`TriggerVolumeManager.js`**：盒/球/胶囊零反弹触发器，精准集合差分派发 `onEnter / onStay / onExit`；
- **`JointConstraints.js`**：`FixedJoint`（含 `breakForce` 断键）、`HingeJoint`（限位与马达）、`SpringJoint`、`ConeTwistJoint`；
- **`SleepingBodyManager.js`**：连续静止 `0.5s` 自动休眠 `0` 求解开销、外力/力场瞬时唤醒；
- **`PhysicsDebugDrawer.js`**：零 DOM 按碰撞层着色线框缓冲生成器（预分配显存 `+0/+0`），直连 `FTEditor` 调试叠加层。

> 可选重型动力学插件见 [`../Plugins/rapier3d/`](../Plugins/rapier3d/README.md)（按需动态/显式加载，未启用时正式包增加严格 `0 KB`）。既有 `FTEngine/physics-kit/` 保留薄重导出兼容层。

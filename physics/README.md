# FTEngine/physics（正式运行期物理系统 · Phase H1~H2 · v0.0.1.30）

独立于 `ft-editor/` 之外的零 DOM / 零 Three.js 纯运行期物理底座（正式发包完整保留）：

## Phase H1 底座（碰撞 / 空间宽相 / 弹簧臂 / Dither）
- **`core/`**：与 `FTCommonTools/physics-core/`（`v0.0.1.28`）通过 **SHA-256 比特级一致性门禁**强制同步的纯数学内核（`CollisionShapes`、`TriangleFlatBvh` 32B BLAS、`ContinuousCollisionSweeper`、`ForceFieldMath`、`XpbdParticleSolver` 16B SoA 统一粒子求解器）；
- **`PhysicsWorld.js`**：全面合流 Phase A `UnifiedSceneSpatialIndex`（静态 `32B TLAS Flat BVH → 32B BLAS TriangleFlatBvh` + 动态 `4m/16m/64m` 三层空间网格），废除 W4 重复 8m 哈希表，提供全套 Scene Queries、高速 CCD、`±100m` 三连原点漂移 `0.000000m` 误差、Phase H2 子系统编排（`registerSubsystem / stepAll`）与 `Plugins/rapier3d` 可选挂载口；
- **`CameraSpringArm.js`**：近裁剪面自适应外接球半径 $R_{\text{cam}}$ + 仅扫 `CAMERA_COLLISION` 层连续 `SphereCast` + `0.02m` 法线余量 + `overlapSphere` 脱困（360° 严格 `0` 穿面、`<0.15ms`）；
- **`CameraOcclusionDitherController.js`**：仅扫 `CAMERA_DITHER` 层小障碍物 + 近距主角淡出（`0.15s` 平滑、`depthWrite=true`、`>=0.999` Early-Z 保护）。

## Phase H2 统一粒子 XPBD 物理集群
- **`ForceFieldVolume.js`**：通用物理力场管理器（正/反爆炸 `RADIAL_EXPLOSION`、漩涡 `VORTEX`、方向阵风 `DIRECTIONAL_WIND`、流体阻力浮力 `BUOYANCY_DRAG`），联动 `XpbdParticleSolver` 与可选外部 VFX / 植被草丛 / `LocalInteractiveField2D` 滚动场广播；
- **`ClothSimulator.js`**：基于 XPBD 距离 + 等距弯曲约束的披风/旗帜/破布布料模拟，支持固定 Pin 权重、天气风联动、角色胶囊防穿模及 `0~25m / 25~45m / >45m` 三档 LOD 降频与 `0` 额外显存复用；
- **`SoftBodyMetaballSystem.js`**：死亡粘结细胞（受力断裂 `breakStrain` + 近距自愈 `healRadius`）+ 复用 `box-render/ProxyVolumeBase` 渲染的 **1 DrawCall** SDF Metaball 融球（上限 32 球 `Float32Array(128)` UBO，0 额外纹理槽，GLSL300 + WGSL 双轨）+ PBF 局部液滴 + Shape-Matched 轻型碎块；
- **`PhysicalAnimationBlender.js`**：次级骨骼 XPBD 链条（天线/背包/围巾）+ 受击脉冲 PD 弹簧物理混合衰减 + 基于 `PhysicsWorld.sphereCast` 的双足斜坡 Foot IK 与骨盆自适应下沉。

> 既有 `FTEngine/physics-kit/` 已收编为指向本目录的薄重导出兼容层，所有旧业务代码 100% 零破坏。

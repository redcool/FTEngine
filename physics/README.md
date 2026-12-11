# FTEngine/physics（正式运行期物理系统 · Phase H1 · v0.0.1.29）

独立于 `ft-editor/` 之外的零 DOM / 零 Three.js 纯运行期物理底座（正式发包完整保留）：
- **`core/`**：与 `FTCommonTools/physics-core/`（`v0.0.1.27`）比特对齐的纯数学碰撞与 32B BLAS `TriangleFlatBvh` 内核；
- **`PhysicsWorld.js`**：全面合流 Phase A `UnifiedSceneSpatialIndex`（静态 `32B TLAS Flat BVH → 32B BLAS TriangleFlatBvh` + 动态 `4m/16m/64m` 三层空间网格），废除 W4 重复 8m 哈希表，提供全套 Scene Queries（`raycast / sphereCast / sphereCastAll / capsuleCast / overlapSphere / overlapBox / closestPoint`）、高速 CCD、`±100m` 三连原点漂移 `0.000000m` 误差与 `Plugins/rapier3d` 可选挂载口；
- **`CameraSpringArm.js`**：近裁剪面自适应外接球半径 $R_{\text{cam}}$ + 安全防嵌墙 Pivot + 仅扫 `CAMERA_COLLISION` 层连续 `SphereCast` + `0.02m` 法线余量 + `overlapSphere` 脱困（360° 墙角/45° 斜屋顶/`0.2m` 薄隔板严格 `0` 穿面、单次 `<0.15ms`），遇阻 0 帧瞬切、离阻 `0.12s` 滞回 + 临界阻尼回弹，100% 兼容 `ThirdPersonFollowCamera`；
- **`CameraOcclusionDitherController.js`**：仅扫 `CAMERA_DITHER` 层小障碍物 + 近距主角淡出（`0.15s` 平滑过渡、`depthWrite=true`、`>=0.999` Early-Z 保护），绝不撞停弹簧臂。

> 既有 `FTEngine/physics-kit/` 已收编为指向本目录的薄重导出兼容层，所有旧业务代码 100% 零破坏。

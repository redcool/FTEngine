# FTEngine / physics-kit

引擎路线 `W4` 交付构件：零外部依赖的轻量纯 JS 胶囊体 / 旋转 OBB / AABB / 射线碰撞与 **120 km/h 高速连续碰撞检测（CCD）**，专为抹杀者荒野高速越野防穿薄墙、穿甲弹高速扫掠跳弹与大世界 `100m` 整格原点漂移打造。

## 模块组成

- **`CollisionShapes.js`**：
  - `AABB`、`3D 旋转 OBB`（完整 15 轴 SAT 分离轴定理精确 MTV）、`Capsule`（精确线段-盒体与线段-线段 MTV）与 `Ray`（AABB/OBB/Capsule 解析求交）；
  - `SpatialHashGrid` 宽相空间哈希网格（原生支持 `applyOriginShift` 100m 原点漂移重建）。
- **`ContinuousCollisionSweeper.js`**：
  - `sweepShapeSingleSegment` & `moveAndSlideContinuous`：自适应子步 + 8 步二分精确 TOI + 多轮切向滑动投影（Slide），实测 **`33.33 m/s`（120 km/h）越野车体在 20fps 大步长下撞击 `0.25m` 薄墙严格零隧穿**；
  - `sweepProjectileRayCcd`：`150~1200 m/s` 高速炮弹/AP 穿甲弹连续扫掠防隧穿，精确输出入射角 `incidenceAngleDeg`、等效斜甲倍增系数 `effectiveArmorMultiplier`、跳弹判定 `isRicochet` 与镜面反射方向 `ricochetDirection`。
- **`PhysicsWorldAdapter.js`**：
  - 统一静态建筑与动态载具/角色物理世界门面、`applyOriginShift(dx, dy, dz)` 100m 漂移不变性、预留可选 Rapier WASM 插件挂载口（`attachRapierPlugin`）。

## 快速验证

```powershell
node --test .\physics-kit\tests\PhysicsKit.test.mjs
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/physics-kit-demo.html
```

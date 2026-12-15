# 大世界物理与交互体系 Phase H 技术设计案
# 统一粒子 XPBD 物理底盘（FTCommonTools 下沉 + FTEngine/physics + Plugins/rapier3d）× 两级 32B Flat BVH 弹簧臂与屏门 Dither × FTEditor 3D 箭头直拖 Gizmo

> 文档编号：`DESIGN-ENG-PHASE-H-001`  
> 版本：`v1.0`（2026-12-10 · 经人类 `gamebox1` 方向确认沉淀）  
> 编写角色：`FTEngineMaster`（FT 引擎开发大师）  
> 关联基线：`FTEngine v0.0.1.28`（`f6daad7`，28 套 120/120 PASS）、`FTCommonTools v0.0.1.25`（`8b126de`，130/130 PASS）  
> 关联文档：[大世界场景管理与渲染寻路架构总纲.md](../core/大世界场景管理与渲染寻路架构总纲.md) ｜ [FTEditor产品级全功能架构规划方案.md](../editor/FTEditor产品级全功能架构规划方案.md)

---

## 1. 背景、痛点与总体分层定位

### 1.1 实机暴露的 3 类高优痛点与架构演进需求
1. **室内相机偶发穿面与近距遮挡突兀**：现行 `ThirdPersonFollowCamera` 依赖 5 条离散射线近似，遇墙角、门框棱线、斜屋顶或薄隔板时障碍物会从射线缝隙钻入相机近裁剪面；极近距角色淡出切换材质 `transparent = true` 会破坏深度写入导致内部穿帮，且缺少对「相机-角色之间小物体」的屏门透明化处理。
2. **物理体系待正规化、宽相待合流与高阶玩法物理缺位**：
   - 早期 W4 `FTEngine/physics-kit/` 自带独立单层 `SpatialHashGrid(8m)`，尚未与 Phase A 统一空间底盘 `scene-spatial/`（`32B Flat BVH` + `4m/16m/64m` 三层动态网格）合流；
   - 尚缺少 **静态异形网格底层 32B BLAS（`TriangleFlatBvh`）** 与 **连续球体扫掠（`SphereCast`）**；
   - 尚缺少产品级 **统一粒子物理求解器（XPBD）**（统吃布料、柔体/死亡粘结细胞融球、局部液滴、绳索/次级骨骼、碎片刚体与统一力场）、**布娃娃（Ragdoll）** 以及规范化的 **`FTEngine/Plugins/rapier3d/`** 可选重型刚体插件目录。
3. **FTEditor Gizmo 交互待打磨为行业直觉**：当前 `FtEditorViewportController` 的 Translate Gizmo 仅绘线段且拖拽需按住 `Shift`、仅按屏幕 `dx/dy` 映射，尚未实现 **3D 实心圆锥箭头 + 屏幕恒定缩放 + 置顶渲染 + 鼠标按在轴线上直接沿对应 3D 轴线 1:1 精准拖动**。

### 1.2 三层清晰边界（严守依赖单向与正式包 0 KB 编辑器剥离）

| 归属层 | 目录路径 | 职责边界与工程红线 |
|---|---|---|
| **L1/L2 纯数学底层（下沉复用）** | `FTCommonTools/physics-core/` | **100% 纯算法、零 DOM、零 Three.js、零跨模块 `import`**（严守 `FTCommonTools` 零耦合铁律）：基础碰撞形体（`AABB/OBB 15轴SAT/Capsule/Sphere/Ray`）、`TriangleFlatBvh`（32B BLAS）、连续扫掠（`RayCast/SphereCast/CapsuleCast/Overlap/ClosestPoint`）、**统一粒子 `XPBD` 求解内核**（SoA 16B 对齐）、力场解析、定长步进累加器、碰撞分层矩阵、`100m` 原点漂移不变性。 |
| **L3 引擎运行期物理门面** | `FTEngine/physics/` | **正式引擎物理系统目录（独立于 `ft-editor/` 外，零 DOM）**：统一 `PhysicsWorld`（直连 `scene-spatial/UnifiedSceneSpatialIndex` 静态 `TLAS+BLAS` + 动态 `4m/16m/64m` 三层网格）、刚体/柔体融球/布料/布娃娃/物理动画混合/力场/触发器/物理材质表/休眠调度、`CameraSpringArm` 弹簧臂适配器；`physics-kit/` 保留为薄重导出兼容层，确保既有 `v0.0.1.10~v0.0.1.28` 100% 零破坏。 |
| **L3 可选重型动力学插件** | `FTEngine/Plugins/rapier3d/` | **零侵入按需插件目录（默认 `0 KB` 零加载）**：封装 Rapier3D WASM 适配器，当游戏需要重度多刚体堆叠坍塌、复杂铰链门/悬架战车或高精关节布娃娃时通过 `physicsWorld.attachPlugin(createRapier3dPlugin(...))` 挂载；对上层游戏逻辑完全透明。 |
| **L3 开发期编辑器** | `FTEngine/ft-editor/` | 3D 箭头直拖 Gizmo（Translate/Rotate/Scale + 双轴面片）+ 物理调试线框（静态/动态/触发器/力场/相机 SphereCast 轨迹）；**正式发包严格 `0 KB` 剥离**。 |

---

## 2. 「混合双核」物理架构：统一粒子 XPBD × 解析碰撞 CCD × 可选 Rapier3D

针对游戏物理“大量形态（布料、柔体、死亡粘结细胞、局部水/酸液、绳索、轻型碎片）可统一粒子化简化”的核心洞察，我们采纳业界最成熟的 **Macklin & Müller (NVIDIA FleX / XPBD) 统一粒子物理** 与 **解析几何/可选 Rapier 插件** 协同的 **混合双核架构**——既吃满“一核统万物、天然双向耦合”的红利，又彻底避开纯粒子在精密刚体堆叠与高速薄墙防穿透上的短板：

```mermaid
flowchart TD
    Game["上层游戏业务（零底层耦合，仅调用 FTEngine/physics 契约）"] --> PW["FTEngine/physics/PhysicsWorld"]
    PW --> Broad["统一动静双宽相 (FTEngine/scene-spatial)"]
    Broad --> TLAS["静态世界：32B TLAS Flat BVH → 32B BLAS TriangleFlatBvh"]
    Broad --> Grid3["动态实体：4m / 16m / 64m 三层 3D 空间哈希网格 O(1)"]

    PW --> CoreA["核 A：解析几何 & 高速 CCD (FTCommonTools/physics-core)"]
    CoreA --> A1["角色胶囊 / 120km/h 载具 OBB / 200m/s 弹道 / 相机 SphereCast"]

    PW --> CoreB["核 B：统一粒子 XPBD 求解器 (FTCommonTools/physics-core)"]
    CoreB --> B1["布料 Cloth · 绳索/次级骨骼 · 物理动画受击"]
    CoreB --> B2["柔体 SoftBody · 死亡粘结细胞 + ProxyVolumeBase SDF 融球"]
    CoreB --> B3["局部液滴/血浆/酸液 PBF (复用 4m 空间网格寻邻)"]
    CoreB --> B4["Shape-Matched 轻型碎块刚体 (4~12 粒子聚类)"]

    PW --> CoreC["可选插件：FTEngine/Plugins/rapier3d/ (按需加载)"]
    CoreC --> C1["重度多刚体堆叠 / 精密铰链与悬架 / 13 骨高精布娃娃"]

    FF["ForceFieldVolume 统一力场 (正反爆炸/漩涡/风/阻力浮力)"] --> CoreA
    FF --> CoreB
    FF --> CoreC
    FF --> VFX["联动 5 段式 GPU VFX + 草丛倒伏 + LocalInteractiveField2D"]
```

### 2.1 统一粒子 XPBD 求解器数据布局（SoA 16B 对齐 · CPU JS / WebGPU WGSL 同源）
为避免每帧 GC 并天然支持未来高配 WebGPU Compute Shader 加速，所有粒子态存储在预分配连续 `TypedArray`（SoA 布局，严守 16 字节对齐）：
- `posInvMass`（`Float32Array`, `vec4`: `x, y, z, invMass`，固定点 `invMass = 0`）
- `prevPosRadius`（`Float32Array`, `vec4`: `prevX, prevY, prevZ, radius`）
- `velDamping`（`Float32Array`, `vec4`: `vx, vy, vz, damping`）
- `metaPhase`（`Uint32Array`, `uvec4`: `phaseId, groupId, materialId, flags` — 同 `phaseId` 柔体/刚体内部跳过冗余碰撞，不同 `phaseId` 自动产生双向碰撞与粘结！）

**核心 XPBD 求解单步流程（固定 `60Hz`，可配 `2~4` 次子步，零堆分配）**：
1. **外力与力场积分**：重力 + 采样覆盖该粒子的 `ForceFieldVolume`（爆炸外推/内吸/漩涡/全局风/流体阻力）更新预测位置 `x_pred`；
2. **宽相邻域收集**：
   - 粒子 vs 静态世界：查 `TLAS → BLAS` 产生接触平面约束；
   - 粒子 vs 角色/机甲胶囊：查动态 `4m/16m` 网格，零穿模防穿透；
   - 粒子 vs 粒子（PBF 液体/粘结细胞/碎块碰撞）：直接查 `4m` 空间网格 $O(1)$ 找邻居；
3. **统一约束投影（XPBD 带柔度参数 $\alpha = \tilde{\alpha} / \Delta t^2$，步长无关且绝不爆炸）**：
   - **距离约束（Distance）**：布料拉伸、绳索、次级骨骼链；
   - **等距弯曲约束（Isometric Bending）**：布料褶皱质感；
   - **粘结/可断裂约束（Adhesion / Breakable Bond）**：专为 **死亡粘结细胞 / 异形柔体** 设计——拉伸超过阈值 `breakStrain` 自动断裂，近距同源细胞满足 `healRadius` 自动重新成键粘结；
   - **形状匹配约束（Shape Matching）**：4~12 颗粒子刚性聚类，通过 3×3 极分解（Polar Decomposition）拉回局部刚体形态，实现碎块/小箱子与布料、液滴、力场的 **100% 原生双向耦合**；
   - **密度约束（PBF Density）**：局部水团/血浆/酸液不可压缩与表面张力；
4. **速度更新、摩擦阻尼与原点漂移**：`v = (x - prevX) / dt`，支持 `applyOriginShift(dx, dy, dz)` 零误差平移所有 `pos` 与 `prevPos`（不产生虚假速度脉冲）。

### 2.2 六大物理玩法模块 + 补齐的八大基础组件清单

#### A. 六大核心玩法模拟
1. **刚体（`RigidBodyComponent`）**：`Static / Kinematic / Dynamic` 三态 + 质量/惯性张量/阻尼/休眠；轻型碎块走 XPBD Shape-Matching，常规解析碰撞走 `physics-core`，重度多体堆叠可选切 `Plugins/rapier3d`。
2. **柔体与死亡粘结细胞融球（`SoftBodyMetaballSystem`）**：XPBD 粒子团 + 可断裂/自愈粘结约束 + 渲染层复用 Phase F3 `ProxyVolumeBase` 盒体执行 **Smooth-Min (`smin`) SDF Metaball 光线步进**（最多 16~32 颗球写入单 UBO，WebGL2 1 DrawCall 渲染有机融合细胞团，支持受击粘连、死亡爆裂再聚拢）。
3. **动画系统的物理插值融合（`PhysicalAnimationBlender`）**：
   - **次级骨骼物理**：无缝承接 `BoneSpringPhysics`，用 XPBD 粒子链驱动披风/头发/天线/液压管 + 胶囊防穿身；
   - **受击物理混合（Hit Reaction）**：关键帧骨骼作为 PD 弹簧目标姿态，受击时向目标部位注入冲量脉冲并按时间权重平滑衰减回动画（角色踉跄后仰不丢动作流畅度）；
   - **双足 IK 贴地（Foot IK）**：对左右脚发射短 `SphereCast/RayCast`，自动调整脚踝旋转与骨盆下沉量，彻底解决斜坡/楼梯悬空脚。
4. **布料（`ClothSimulator`）**：基于 XPBD 粒子网格 + 顶点 Pin 权重 + 联动 `WeatherSystem` 全局风 + 角色胶囊防穿模；支持 LOD 距离降频（远距自动切静态顶点风摆）。
5. **布娃娃（`RagdollController`）**：标准化 **13 骨胶囊拓扑**（骨盆、脊柱、胸、头、双上/前臂、双大/小腿 + 锥形扭转/铰链限位）；支持 `ANIMATED → PARTIAL_HIT → FULL_RAGDOLL → SLEEPING_BAKED` 完整状态机，静止超过 `1.5s` 自动休眠释放 95% CPU 算力，支持从倒地姿势平滑混合回起身动画。
6. **统一力场（`ForceFieldSystem`）**：`RadialExplosion`（正外推 / 负内吸坍缩）、`Vortex`（漩涡）、`DirectionalWind`（联动天气风）、`BuoyancyDrag`（联动 Phase F2 水体阻力与浮力）；统一广播至刚体、XPBD 粒子、布娃娃、5 段式 GPU VFX 与 `LocalInteractiveField2D`。

#### B. 补齐的八大工程基础组件
1. **碰撞分层与过滤矩阵（`CollisionLayerMatrix`）**：内置 10 组标准位掩码（`STATIC_WORLD`、`CHARACTER`、`VEHICLE`、`PROJECTILE`、`TRIGGER`、`CAMERA_COLLISION`、`CAMERA_DITHER`、`RAGDOLL`、`PARTICLE`、`INTERACTABLE`），支持任意层开关矩阵。
2. **触发器区域（`TriggerVolumeManager`）**：纯穿透探测，自动维护上一帧/本帧重叠集合差分，精准派发 `onEnter / onStay / onExit` 事件（服务 `story-runtime` 剧情点、室内 Zone、陷阱与拾取）。
3. **定长物理步进与渲染插值（`FixedTimestepClock`）**：固定 `1/60s` 累加器 + 最大子步防死亡螺旋（`maxSubSteps = 4`）+ 输出渲染插值系数 `alpha ∈ [0, 1]`，保障 60/120/144Hz 跨设备物理手感完全一致。
4. **全套场景查询 API（`PhysicsSceneQuery`）**：`raycast`、`raycastAll`、`sphereCast`（真连续球体扫掠）、`capsuleCast`、`overlapSphere`、`overlapBox`、`closestPoint`。
5. **物理材质表（`PhysicsMaterialRegistry`）**：静/动摩擦系数、弹性恢复系数、表面语义标签（`metal / concrete / dirt / wood / water / flesh`），碰撞事件自带材质标签直驱音频与 VFX。
6. **休眠与唤醒（`SleepingBodyManager`）**：线/角速度低于阈值连续 `0.5s` 自动休眠（0 求解开销），外力/碰撞/力场进入自动唤醒。
7. **基础关节约束（`JointConstraints`）**：`FixedJoint`（支持断裂力阈值）、`HingeJoint`（门/车轮）、`SpringJoint`（悬架/弹簧臂）、`ConeTwistJoint`（布娃娃限位）。
8. **调试线框导出器（`PhysicsDebugDrawer`）**：零依赖输出按层着色线段数据，直连 `FTEditor` 视口实时预览。

---

## 3. 两级 `32B Flat BVH`（TLAS + BLAS）与「3 层动态网格」合流方案

### 3.1 零外部 `three-mesh-bvh` 决策
**完全不引入 `three-mesh-bvh` 第三方包**，直接复用并纵深扩展我们在 Phase A 已验证的 `32B/节点` 线性 SAH Flat BVH（实测 10,000 静态体视锥剪枝 `0.038ms`）：
- **顶层 TLAS（已有 `StaticFlatBvh`）**：管理场景全部静态建筑/地形块/碰撞代理的包围盒；
- **底层 BLAS（新增 `FTCommonTools/physics-core/TriangleFlatBvh.js`）**：
  - 针对复杂室内墙壳、斜屋顶、不规则洞穴的**简化碰撞代理网格**构建同样 `32B/节点` 线性 Flat BVH（支持零拷贝 `ArrayBuffer` 序列化）；
  - 零 GC 固定栈遍历（`Int32Array(64)`），内置：
    - `raycast(origin, dir, maxDist)`（Möller–Trumbore 精确求交）；
    - **`sphereCast(origin, dir, radius, maxDist)`**（球心扫掠线段 vs 三角形面/三边/三顶点精确解析求解，返回精确 `hitT`、世界接触点与滑动法线）；
    - `closestPoint(point, maxRadius)`（球体穿透深度计算与最小推离向量）。

### 3.2 动静分离双宽相全面合流
- **静态世界**：走 `TLAS Flat BVH → 规则解析形体(AABB/OBB/Capsule) 或 异形 BLAS TriangleFlatBvh`；
- **动态实体**：全面合流复用 `scene-spatial/MultiScaleSpatialGrid`（`4m / 16m / 64m` 三层空间哈希网格，$O(1)$ 更新 1,000 动态体仅 `0.05ms`），**废弃 W4 `PhysicsWorldAdapter` 内部重复的单层 `8m` 哈希表**；
- **一底盘七方复用**：渲染裁剪、物理宽相、相机 `SphereCast`、XPBD 粒子寻邻、AI 感知、联机 AOI、FTEditor 拾取全部共享同一份空间真源与 `100m` 原点漂移。

---

## 4. 根治室内相机穿面：真弹簧臂 `SphereCast` + 双档屏门 `ScreenDoorDither`

### 4.1 独立弹簧臂（`FTEngine/physics/CameraSpringArm.js`）
彻底替代现行 5 射线离散近似，对接 `ThirdPersonFollowCamera`（100% 向后兼容旧回调）：
1. **自动近裁剪面外接球半径**：
   $$R_{\text{cam}} = \text{near} \cdot \sqrt{1 + \tan^2\!\left(\frac{\text{fov}_y}{2}\right)\left(1 + \text{aspect}^2\right)} + \text{safetyMargin}$$
   典型值约 `0.28m ~ 0.35m`（随 FOV/宽高比自适应，从数学上封死任何棱角穿入近裁剪面）。
2. **防嵌墙安全起点**：从角色躯干中心先做短程 `SphereCast` 推到肩/胸安全 Pivot，防止角色紧贴薄墙站立时相机起点落到墙外。
3. **连续球体扫掠 + 终点脱困**：
   - 沿 `Pivot → DesiredCamPos` 仅对 **`CAMERA_COLLISION` 层**（实体墙、楼板、天花板、大立柱）执行 `physicsWorld.sphereCast(pivot, dir, R_cam, desiredDist)`；
   - 命中时附加 `0.02m` 法线余量并执行 1 次 `overlapSphere` 脱困校正，确保 **0 帧穿面**；
   - **遇阻 0 帧瞬切缩臂，离阻临界阻尼弹簧平滑伸出**（含 `0.12s` 短滞回防门框抽搐）。
4. **小障碍物绝不撞停弹簧臂**：柱子细杆、小家具、灌木、队友归入 **`CAMERA_DITHER` 层**，改由 `CameraOcclusionDitherController` 用细胶囊/球体扫掠识别并触发屏门淡出，彻底解决室内杂物堆里镜头前后狂抖的问题。

### 4.2 双档屏门透明化（`ScreenDoorDither` · 兼容 GPU-Driven & Z-Write ON）
参考并吸收 `PowerUtils.hlsl` 的 `InterleavedGradientNoise` 方案，同时融合我们 Phase F3 已有 `64×64 BlueNoise` 纹理，提供 **零状态切换、零透明排序、零内部穿帮鬼影** 的双档 `ScreenDoorDither`：
- **模式 1（默认 · 零纹理槽 `IGN` 档，同 `PowerUtils`）**：
  ```glsl
  // 3 条 ALU、0 纹理采样，严守 WebGL2 <= 16 纹理槽预算
  if (uDitherOpacity < 0.999) {
    float ign = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
    if (uDitherOpacity < ign) discard;
  }
  ```
- **模式 2（高配细腻 · `64×64 BlueNoise` 档）**：
  - 直接复用 Phase F3 内置确定性 `64×64 R8` 蓝噪图（仅 `4 KB`，L1 缓存常驻），用无滤波整数取模 `texelFetch(uBlueNoise64, ivec2(gl_FragCoord.xy) & 63, 0).r`；过渡颗粒最均匀柔和。
- **关键工程护栏**：
  - **Opaque/AlphaTest 队列 + `depthWrite = true`**：角色极近距淡出时不再切换 `transparent = true`，彻底消除眼睛/铠甲/内衣多层面片相互穿透的鬼影，并 100% 兼容 GPU-Driven Meshlet 管线；
  - **Early-Z 保护**：当 `uDitherOpacity >= 0.999` 时不执行 `discard`（且在 Shader 宏/材质表层面未开启 Dither 的物体走零 `discard` 路径）；
  - **平滑过渡曲线**：近距角色（`< 1.1m → 0.35m` 平滑降至 `0.12`）与 `CAMERA_DITHER` 遮挡物均带 `0.15s` 平滑淡入/淡出，绝不闪烁。

---

## 5. `FTEditor` 3D 箭头直拖 Gizmo 升级设计

升级 [FtEditorViewportController.js](file:///h:/aiworks/openGamePrj/FTEngine/ft-editor/FtEditorViewportController.js) 与 [EditorCameraMath.js](file:///h:/aiworks/openGamePrj/FTEngine/ft-editor/EditorCameraMath.js)，实现完全对齐 Unity/UE 直觉的 3D 操纵柄：
1. **标准 3D 几何外观**：
   - **Translate 模式**：三轴（`+X 红 / +Y 绿 / +Z 蓝`）细杆 + 末端 **3D 实心圆锥箭头**（12 边锥体）+ 原点附近 3 块半透明 **双轴平移片（`XY / XZ / YZ`）**；
   - **Rotate 模式**：三色正交 3D 圆环（32 段，带旋转起始/当前扇形角度指示）；
   - **Scale 模式**：三轴细杆 + 末端 **3D 实心立方体端头** + 中心白盒（等比缩放）。
2. **屏幕恒定大小 & 置顶渲染**：
   - 按相机到物体中心的投影距离动态计算 `gizmoScale = clamp(dist * 0.14, 0.35, 25.0)`，保证远近视角下操纵柄在屏幕上始终保持舒适可点像素大小；
   - 在场景主 Pass 之后 **`gl.clear(gl.DEPTH_BUFFER_BIT)` 置顶绘制 Gizmo**，确保任何大建筑/地面永不遮挡轴箭头。
3. **鼠标悬停高亮 + 左键按下直接沿轴拖动（彻底告别 `Shift` 拖拽！）**：
   - 新增纯数学模块 **`GizmoAxisPicker`（无 DOM，可 100% Node 单测）**：
     - `pointermove` 时把鼠标射线与三条 3D 轴线段、双轴面片及圆环计算**屏幕空间像素距离**（命中阈值 `10px`），命中轴自动高亮为亮黄色并显示轴标签；
     - `pointerdown` 左键按下时：**优先判定是否命中 Gizmo 轴柄**——一旦命中（例如点中 `+X` 红色箭头或轴杆），**直接进入 `gizmo_drag` 状态并锁定该轴**；仅当未命中 Gizmo 时才触发场景物体 Raycast 点选！
   - **1:1 真实 3D 轴线投影拖拽算法**：
     - **单轴平移**：求鼠标射线与「包含目标 3D 轴线且最面向相机」辅助平面的交点，投影到该 3D 轴线上得到精确世界位移 `deltaMeters`，**任意视角下鼠标指针与箭头严格 1:1 粘合不飘移**；
     - **双轴面片平移**：直接与对应 `XY / XZ / YZ` 3D 平面求交；
     - **单轴旋转**：鼠标射线与旋转轴垂直平面求交，按前后向量夹角计算精确旋转角度；
     - **兼容全套既有特性**：支持 `World / Local` 坐标系切换、`Ctrl` 网格/角度吸附、单次拖拽合并为 1 条 `Undo/Redo` 事务，同步扩展 `window.__ftEditor.dragGizmoAxis(axis, delta)` 供 Agent 与自动化测试直调。

---

## 6. 分期落地路线图（Phase H1 → H3 · 零破坏渐进交付）

| 分期 | 目标版本 | 独占仓库边界 | 核心交付物 | 预计单测与实机验证 |
|---|---|---|---|---|
| **Phase H1（P0 · 立即解决体验痛点 + 物理地基下沉）** | `FTCommonTools v0.0.1.26` + `FTEngine v0.0.1.29` | 双线零冲突：`FTCommonTools/physics-core/` + `FTEngine/{physics,character-camera-rig,ft-pbr,ft-editor}/` | ① 下沉 `FTCommonTools/physics-core/`（碰撞形状 + 32B BLAS `TriangleFlatBvh` + 真 `SphereCast/CapsuleCast/Overlap/ClosestPoint` + 碰撞分层矩阵 + 物理材质 + 定长步进）；<br>② 建立 `FTEngine/physics/` 正式目录并合流 `scene-spatial/` 动静双宽相（废弃重复 8m 网格，保留 `physics-kit/` 兼容导出）；<br>③ `CameraSpringArm` 真连续球体弹簧臂 + 双档 `ScreenDoorDither`（IGN 零纹理槽 + 64×64 BlueNoise）彻底根治室内穿面与近距鬼影；<br>④ `FTEditor` 3D 箭头直拖 Gizmo（Translate 锥形箭头/双轴片、Rotate 圆环、Scale 方块、屏幕等大置顶、左键直拖 1:1 投影）。 | 补齐纯数学单测（含 `TriangleFlatBvh SphereCast` 零穿面、IGN/BlueNoise Dither Early-Z、Gizmo 轴拾取与 1:1 投影）+ 禁 WebGPU 3 图实机（1. 室内墙角/斜屋顶 0 穿面对比；2. 小柱子与近距角色 Dither 透视；3. `FTEditor` 3D 箭头悬停高亮与直接拖轴）+ 跨仓 `0 KB` 剥离复核。 |
| **Phase H2（P1 · 统一粒子 XPBD 求解器 + 柔体融球 + 布料 + 物理动画 + 力场）** | `FTCommonTools v0.0.1.27` + `FTEngine v0.0.1.30` | `FTCommonTools/physics-core/Xpbd*` + `FTEngine/physics/` | ① 16B 对齐 SoA `XpbdParticleSolver`（CPU JS + WGSL Compute 契约，支持 `100m` 漂移）；<br>② `ForceFieldVolume`（正反爆炸/漩涡/风/阻力浮力，联动 VFX/草丛/滚动场）；<br>③ `ClothSimulator` 布料、`SoftBodyMetaballSystem` 死亡粘结细胞（可断裂/自愈 + `ProxyVolumeBase` SDF 融球）、PBF 局部液滴、Shape-Matched 轻型碎块；<br>④ `PhysicalAnimationBlender`（次级骨骼弹簧 + 受击物理混合 + 双足 IK 贴地）。 | 1,000 粒子 XPBD `< 1.2ms` 基准、粘结细胞断裂/自愈测试、正反爆炸力场双向耦合测试 + 3 图实机（布料飘动 + 死亡粘结细胞 SDF 融球 + 正反爆炸力场掀飞碎块与粒子）。 |
| **Phase H3（P1 · 布娃娃 + `Plugins/rapier3d/` 可选重型插件 + 触发器/关节全闭环）** | `FTEngine v0.0.1.31` | 独占 `FTEngine/{physics,Plugins/rapier3d,ft-editor}/` | ① `RagdollController` 13 骨胶囊布娃娃（动画↔受击↔倒地↔休眠烘焙）；<br>② `FTEngine/Plugins/rapier3d/` 可选 WASM 适配器与双向耦合桥（默认 `0 KB` 零加载）；<br>③ `TriggerVolumeManager`、`JointConstraints`、`SleepingBodyManager` 与 `FTEditor` 物理调试线框/力场可视化。 | 布娃娃 10 具休眠 0 开销基准、`Plugins/rapier3d` 热插拔与零依赖回退测试、`Trigger onEnter/onStay/onExit` 闭环 + 3 图实机 + 全仓 `0 KB` 剥离终验。 |

---

## 7. 量化验收红线与工程护栏

1. **零耦合铁律**：`FTCommonTools/physics-core/` 严禁 `import` 同仓其他模块、严禁引入 DOM/Three.js；`FTEngine/physics/` 严禁引入 `ft-editor/`；`FTEngine/Plugins/rapier3d/` 严禁被 `FTEngine/index.js` 静态强依赖（确保未启用插件时正式包增加 `0 KB`）。
2. **室内 0 穿面硬指标**：对墙角、门框棱线、45° 斜屋顶与 `0.2m` 薄隔板执行 360° 环绕与急转扫描，`CameraSpringArm` `SphereCast` **近裁剪面穿透次数严格 `=== 0`**，单次 `TLAS → BLAS SphereCast` 耗时 **`< 0.15ms`**。
3. **WebGL2 16 纹理槽与显存零泄漏**：`ScreenDoorDither` 默认 IGN 模式 **0 额外纹理槽**；64×64 BlueNoise 模式复用 Phase F3 纹理 **0 额外显存**；4 轮场景/粒子/刚体切态显存净增严格 **`+0/+0`**；零 `readPixels`/`mapAsync`；零个人盘符与外网 CDN。
4. **大世界原点漂移不变性**：`TriangleFlatBvh`、`PhysicsWorld`、`XpbdParticleSolver`、`CameraSpringArm`、`ForceFieldVolume` 全部通过 `±100m` 三连原点漂移 **`0.000000m`** 误差校验（且 XPBD 粒子漂移后不产生虚假速度冲量）。
5. **正式包 `0 KB` 剥离铁律**：每一期收官均在单测中跨仓只读调用 `FTCommonTools` `WebBundlePackager` + `ReleaseBundleAuditor`，实证 `ft-editor/` 与 `editor-layouts/` 严格 **`0 KB` 残留**。

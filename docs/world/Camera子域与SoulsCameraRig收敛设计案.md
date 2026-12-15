# `world/camera/` 子域与 `SoulsCameraRig` 收敛技术设计案（`DESIGN-ENG-WORLD-CAMERA-001 v1.0`）

> 归属域：`FTEngine/world/camera/`（**L3 顶层世界编排域**）  
> 对应版本：`FTEngine v0.1.10.0`（决策 #58 Phase J-3A · 落实圆桌 `M-20261212-002` 5/5 全票共识方案 A）  
> 核心原则：践行 `SimpleFileBrain/8 制作经验分享.txt`「重构与精简 / 架构方案级根治 / 切块解耦」，**单段式权威弹簧臂、零 GC 只读位姿快照、L0→L4 DAG 0 违例、100% 向后兼容 `v0.1.9.1`**。

---

## 1. 背景与 5Why 根因分析

在 `v0.1.9.1` 之前，第三人称相机能力分散在两个同级 L2 域中：
1. `animation/character-camera-rig/ThirdPersonFollowCamera.js`（L2）：负责轨道角、魂系零阻尼跟随、RPG 三态切换与简化 5 射线防穿墙；
2. `physics/CameraSpringArm.js` 与 `physics/CameraOcclusionDitherController.js`（L2）：负责真连续 `SphereCast` + `overlapSphere` 防穿面与 `CAMERA_DITHER` 屏门淡出。

**痛点（导致两段式弹簧臂冲突）**：
- 若业务层先用 `ThirdPersonFollowCamera` 做一次射线缩臂，再把结果塞给 `physics/CameraSpringArm` 做二次球扫缩臂，会在室内门框/斜屋顶产生**双重滞回延迟与过缩抖动**；
- `animation/` 与 `physics/` 同属 L2，按 L0→L4 DAG 铁律不得互相引用，因此无法在 `animation/` 内直接收敛 `CameraSpringArm`；
- 渲染、UI 与音频子系统读取相机位姿时若直接持有可变相机对象，容易产生隐式耦合与每帧临时对象 GC。

---

## 2. L3 `world/camera/` 架构设计与 DAG 合规性

根据 `M-20261212-002` 5/5 全票共识方案 A，在 **L3 `world/`** 下新建独立子域 **`FTEngine/world/camera/`**：

```text
L2 animation/character-camera-rig/ThirdPersonFollowCamera.js  (纯数学运动学核，保留 0 破坏)
L2 animation/ft-animation/                                    (通用属性时间轴，复用 4 档运镜轨)
L2 physics/CameraSpringArm.js + CameraOcclusionDitherController.js (单段权威 SphereCast + Dither)
        ▲                  ▲                  ▲
        └──────────────────┼──────────────────┘
                           │ (严格单向 L3 → L2，0 向上依赖，0 同层横切)
                 L3 FTEngine/world/camera/
                 ├── CameraPoseSnapshot.js         (零 GC 预分配只读位姿快照 + View/Proj 矩阵)
                 ├── DeclarativeCameraTrackPlayer.js (4 档声明式运镜轨，复用 ft-animation)
                 ├── SoulsCameraRig.js             (统一单段式相机收口门面)
                 ├── ThirdPersonFollowCamera.js    (L3 薄重导出，100% 兼容)
                 ├── index.js
                 └── README.md
```

### 2.1 单段式弹簧臂收敛机制（根治两段式冲突）
- 当 `SoulsCameraRig` 绑定了 `physicsWorld`（或自定义 `springArm`）时：
  1. 底层 `ThirdPersonFollowCamera` 以 `wallCollisionResolver = null` 运行，**仅计算纯理想轨道位姿**（`pivotPosition`、`armDirection`、`desiredDistance`、`fovDegrees`、狭小空间轻过肩偏置与 `exploration` 严格 `damping = 0`）；
  2. 将理想位姿一次性移交 `physics/CameraSpringArm.solve(...)` 执行**唯一一段权威连续 `SphereCast` + `overlapSphere` 终点脱困**（遇阻 0 帧瞬切缩臂，离阻 0.12s 防抽搐滞回 + 临界阻尼回弹）；
  3. 同步调用 `physics/CameraOcclusionDitherController.update(...)` 计算极近距主角淡出与 `CAMERA_DITHER` 层小遮挡物屏门透明（严守 `depthWrite = true`）；
  4. 零分配写入预分配 `CameraPoseSnapshot`，对外仅暴露纯只读位姿视图。
- 当调用方未传入 `physicsWorld`（轻量纯数学预览场景）时，无缝回退至 `ThirdPersonFollowCamera` 可选 `wallCollisionResolver`，保持零门槛可用。

---

## 3. 核心契约与双游戏 100% 兼容承诺

### 3.1 `CameraPoseSnapshot`（零 GC 纯只读契约）
- 预分配内部 `Float32Array(16)` `viewMatrix` / `projectionMatrix`、`Float64Array(3)` / 复用向量槽，单帧 `update()` **零 `new Object` / 零 `new Float32Array` 分配**；
- 字段覆盖：`position`、`target`、`up`、`forwardXZ`、`rightXZ`、`fovDegrees`、`near`、`far`、`aspect`、`mode`、`mountPreset`、`currentDistance`、`desiredDistance`、`isWallBlocked`、`isInterior`、`playerFadeOpacity`、`occludedDitherCount`、`partAimUiLiftMeters`、`activeTrackId`、`activeTrackWeight`；
- 原生提供 `applyOriginShift(dx, dy, dz)`（`±100m` 三连漂移 `0.000000m` 误差）与 `syncToThreeCamera(threeCamera)`。

### 3.2 RPG 三态与 `Souls` 零眩晕兼容
| 相机状态 (`CAMERA_RIG_MODES`) | 跟随/轨道阻尼 | 典型用途 | `partAimUiLiftMeters` |
| :--- | :---: | :--- | :---: |
| `exploration` | **`followDamping = 0`, `orbitDamping = 0`** | 魂系/RPG 自由探索（根治 3D 眩晕） | `0.00 m` |
| `tactical_orbit` | `follow = 7.5`, `orbit = 10.0` | 回合战术俯瞰 / 敌群态势观察 | `0.00 m` |
| `part_aim_closeup` | `follow = 13.0`, `orbit = 16.0` | 机甲/Boss 部位瞄准特写 | **`+0.35 m`**（抬升注视点防底部战术 UI 遮挡目标部位） |

- 同时完整保留 `on_foot`（`pivotHeight = 1.55m`）与 `mech`（`pivotHeight = 3.35m`）双载具预设平滑过渡。

### 3.3 4 档声明式运镜轨（复用 `animation/ft-animation/`）
直接基于 `createFtAnimationPlayer` + `createFtAnimationTargetBinder`（零重复造时间轴轮子），预置 4 档标准声明式轨道，并支持业务传入自定义 `*.anim.json` 覆盖：
1. `t1_explore_transition`：入房/出房平滑视野与轻微焦距过渡；
2. `t2_tactical_sweep`：进入战术回合时的环绕拉升巡视轨；
3. `t3_part_aim_focus`：部位瞄准特写推镜轨（同步平滑过渡 `+0.35m` UI 抬升量与 `-14°` FOV）；
4. `t4_cinematic_cutscene`：演出/击破特写声明式轨（可配置事件帧与回正权重）。

---

## 4. 向后兼容与验收标准

1. **旧路径 100% 零破坏**：`FTEngine/animation/character-camera-rig/ThirdPersonFollowCamera.js` 与根目录兼容薄壳 `FTEngine/character-camera-rig/ThirdPersonFollowCamera.js` 全部原封保留，既有 `200` 条单测 0 回归；
2. **DAG 铁律 0 违例**：`DomainArchitectureDagAndCompatR1.test.mjs` 静态扫描验证 `world/camera/` 仅依赖 L1/L2，L2 零向上依赖 L3；
3. **量化红线**：单段弹簧臂 360° 室内墙角扫描 `0` 穿面、单次求解 `< 0.15ms`、稳态连续 `1000` 帧快照零新增对象分配、`±100m` 三连漂移误差 `<= 1e-6m`。

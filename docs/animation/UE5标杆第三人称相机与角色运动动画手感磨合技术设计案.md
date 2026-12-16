# UE5 标杆第三人称相机与角色运动动画手感磨合技术设计案

- **文档编号**：`DESIGN-ENG-FEEL-UE5-001`
- **版本**：`v1.2`（决策 #80 Phase N1+N2 已落地 `FTEngine v0.5.8.0`；决策 #81 Phase N3 已零拷贝消费 `FTCommonTools v0.1.5.2` `TwoBoneIkAndDamperMath.js` 落地 `FTEngine v0.5.9.0`，全三期完结正式随码归仓 `FTEngine/docs/animation/`）
- **归属域**：`FTEngine/docs/animation/`（随码单一真源，发包 `--release` 强制 `0 KB` 物理剥离）
- **上位依据**：
  - 人类主理人 `gamebox1` 2026-12-16 拍板决策：以 **UE5 第三人称相机 + 角色运动/动画体验** 为手感标杆；**`Tactical/Lyra`（干脆跟手）与 `Souls/Weighty`（写实沉稳）两套手感预设全都要且支持游戏内玩家实时切换**；遵循简化务实原则不照搬重型巨石
  - `FTEngine/docs/architecture/FTEngine三层零拷贝架构与Unity组件化及去妥协演进总案.md`（`DESIGN-ENG-ARCH-3.0`）
  - `FTEngine/docs/world/魂系第三人称摄影机细节需求与分阶段演进设计案.md`（`DESIGN-ENG-WORLD-CAMERA-002 v2.1`）
  - `FTEngine/docs/animation/魂系分层动作混合与BoneTexture压缩技术设计案.md`（`DESIGN-ENG-ANIM-ACTION-001 v1.0`）
  - `FTEngine/docs/architecture/纯核心单元与流程调度器KISS编码规范.md`（`SPEC-ENG-KISS-001 v1.0`）
  - `SimpleFileBrain/docsRules/大工程健壮度专项审计规范.md`（`SPEC-ENG-ROBUSTNESS-001 v1.0` · `R1~R8` 一票否决）
- **状态**：`[PHASE N1+N2 IMPLEMENTED]` · `[v1.2 IMPLEMENTED]`（成熟度：`[ENGINE_READY · 待 GW v0.4.0.0 实战磨练]`）

---

## 零、PM 审定 5 条强制条款（`PM-FEEL #1 ~ #5`，一票否决）

- **`PM-FEEL #1`（许可合规铁律）**：严禁提取或引入任何 Epic Games UE5 Starter Content / Lyra / GASP `.fbx/.glb` 商业动画资源（Unreal EULA 禁止用于非 UE 引擎）；全套实现严格保持 100% clean-room 原创数学/状态机 + 自有授权 Synty/Mecanim 或纯程序化兜底（`--no-commercial` 零 404）。
- **`PM-FEEL #2`（R2 相机单一真源 + 瞬移防飞屏）**：`CameraAxisLagMath.js` 与 `CameraModeBlendStack.js` 作为纯核心子单元无缝并轨至现有 `SoulsCameraRig.js`，严禁另建平行相机类；内置 `resetLagToTarget()` 及 `teleportSnapDistM = 4.0m` 单帧超距自动瞬移重置 + `applyOriginShift` 联动，彻底免疫传送/重生/原点漂移导致的相机横飞。
- **`PM-FEEL #3`（CMC 与战斗/空中/滞帧零打架）**：`CharacterLocomotionFeelKernel.js` 严格硬钳制 `dt <= 0.05s`；空中（`isGrounded === false`）启用 `airControlFactor` 且严禁套用地面摩擦与制动；提供 `externalOverrideActive`/`yieldToCombatMotion` 门控让权给翻滚/攻击根位移/顿帧；`visualMeshOffsetY` 硬限幅 `[-0.45, +0.45]m` 且瞬移/高空大落差即时归零防穿地。
- **`PM-FEEL #4`（R8 0 KB 物理剥离 + 4 轮 `+0/+0`）**：`FTEngine/editor/FeelTuningInspectorPanel.js` 严守 `!window.__FT_RELEASE_BUNDLE__`，经 `WebBundlePackager --release` 实证 `0 B` 物理剥离，4 轮挂载/销毁 `+0/+0`；接入控制台 `feel.Preset` / `feel.Status` / `feel.Export`。
- **`PM-FEEL #5`（KISS 行数守门与 R6 诚实成熟度）**：全部新建纯核严格 `<= 280L`、`0` 空 `catch`、`0` 跨层逆向导入、千帧 `0 GC`，未完成双游实战验证前诚实标 `[ENGINE_READY · 待 GW v0.4.0.0 实战磨练]`。

---

## 一、目标与核心设计哲学（KISS 降维打击 UE5 3A 手感）

1. **学数学与体感，不搬巨石与重库**：绝不移植 UE5 上万行 `UCharacterMovementComponent` 继承树或数百 MB 的全量 Motion Matching 动捕库；仅萃取 **20% 最核心的运动/相机/动画数学机制**，用极轻量的纯核心子单元达成 **85%~90% 的 UE5 3A 操控质感**。
2. **双预设原生共生，游戏内零延迟热切**：所有手感参数收口为纯数据 JSON 契约 **`LocomotionFeelPresets`**，内置两套官方权威预设——**`tactical_lyra`（现代干脆跟手）** 与 **`souls_weighty`（写实沉稳有惯性）**，支持玩家在游戏设置或运行中实时一键切换（`0ms` 不重置角色位置/相机朝向），并支持 `SaveSystem` 持久化。
3. **主角精细微调 × 群怪纯 GPU `AnimTexture` 性能分层**：斜坡双脚 IK、弯道倾身、原地转身、距离匹配仅对 **1~4 名主角/英雄单位** 启用轻量骨骼微调；场内几十上百只群怪继续 **100% 走纯 GPU `FTAT v2` 动画，零额外 CPU 开销**。

---

## 二、双预设核心参数对照表（游戏内一键热切）

| 维度 | 核心参数 | `tactical_lyra`（UE5 Lyra 现代干脆风） | `souls_weighty`（UE5 GASP / 老头环写实沉稳风） | 体感差异 |
| :--- | :--- | :---: | :---: | :--- |
| **地面起步** | `maxAcceleration` | `26.0 m/s²` | `14.5 m/s²` | Lyra 推杆即满速；Souls 有真实重心起步 |
| **转向抓地** | `groundFriction` | `8.5` | `5.2` | Lyra 急转如轨道；Souls 弯道带自然弧度 |
| **松手制动** | `brakingDeceleration` | `22.0 m/s²` | `12.0 m/s²` | Lyra 寸止利落；Souls 留 `0.18~0.28m` 踏实刹步 |
| **180° 急停折返** | `pivotEnabled / pivotDurationSec` | `true / 0.14s`（轻快点步） | `true / 0.24s`（明显刹车蹬地） | 告别原地瞬间 180° 纸片翻转 |
| **角色转向速率** | `rotationRateDegPerSec` | `720°/s` | `460°/s` | 兼顾灵活与重量感 |
| **台阶视觉抗抖** | `stepMeshSmoothTimeSec` | `0.07s` | `0.10s` | 上下 `<=0.35m` 连续台阶镜头与角色零瞬移跳帧 |
| **相机水平滞后** | `camHorizLagSpeed / maxLagDistM` | `14.0 / 0.35m` | `9.5 / 0.55m` | 旋转永远 `0ms` 瞬响；位移柔和有电影跟拍感 |
| **相机垂直滞后** | `camVertLagSpeed` | `11.0` | `8.0` | 小跳与踏台阶时不上下剧烈颠簸 |
| **冲刺/瞄准 Mode** | `sprintFovDelta / aimFovDelta` | `+5.5° / -12°` | `+3.5° / -9°` | `CameraMode` 权重平滑混合，消灭硬切跳变 |
| **避障非对称回弹** | `penetrationInSec / OutSec` | `0.025s / 0.28s` | `0.03s / 0.36s` | 撞墙瞬收零穿面，离墙柔吐不抽搐 |
| **弯道倾身 Lean** | `maxLeanAngleDeg` | `8.5°` | `12.0°` | 高速跑弯道脊柱自然压弯 |
| **原地转身阈值** | `turnInPlaceThresholdDeg` | `60°` | `70°` | 站立转镜超阈值脚步垫步跟转，告别木桩感 |

---

## 三、三大手感系统落地架构

### 3.1 UE5 相机质感增强（`FTEngine/world/camera/`）
- `CameraAxisLagMath.js`（`169L`）：旋转 `0ms` 直通 + XZ/Y 分轴指数阻尼 + `maxLagDistM` 硬限幅 + `resetLagToTarget()` + `teleportSnapDistM=4.0m` 瞬移防飞屏 + `±100m` 原点漂移同步；
- `CameraModeBlendStack.js`（`212L`）：5 态（`exploration / sprint / aim_over_shoulder / lock_on / interior_tight`）Cubic EaseInOut 混合 + Pitch 俯仰驱动曲线 + 非对称穿透缓冲参数，无缝并轨 `SoulsCameraRig.js` 与 `CameraSphereColliderComponent.js`。

### 3.2 UE5 CMC 精简运动物理学（`FTEngine/animation/locomotion-feel/`）
- `LocomotionFeelPresets.js`（`136L`）：双预设契约、`0ms` 热切、JSON 序列化；
- `CharacterLocomotionFeelKernel.js`（`200L`）：硬钳制 `dt <= 0.05s`、地面摩擦/加速/制动三分离 + `predictedStopDistanceMeters`、空中 `airControlFactor` 严禁套用地面摩擦制动、180° Pivot 窗、台阶 `visualMeshOffsetY` 硬限幅 `[-0.45,+0.45]m`（瞬移/大落差即时归零）、战斗让权门控与双朝向解耦。

### 3.3 UE5 主角动画 3A 质感四件套（`v0.5.9.0` Phase N3 落地）
- `LocomotionProceduralFeelSolver.js`（`<= 260L`）+ `HeroTwoBoneFootIkSolver.js`（`<= 200L`），零拷贝消费 `FTCommonTools v0.1.5.2` 的 `@ft/common/core-math/TwoBoneIkAndDamperMath.js`：
  1. **速率与距离匹配（PlayRate & Distance Matching）**：移动态 `playRate ∈ [0.65, 1.45]`；急停态依据 `predictedStopDistanceMeters` 反推 `stopMatchNormalizedTime = 1 - sqrt(d / D_total)`，脚底滑动误差 `<= 0.03m`；
  2. **弯道倾身（Additive Curve Lean）**：经 `stepCriticallyDampedSpring` 平滑限幅至双预设 `8.5° / 12.0°` 无震荡；
  3. **原地转身（Turn-In-Place）**：站立且相机偏航超 `60° / 70°` 稳定触发 `turn_left_90` / `turn_right_90` 并平滑归零 `rootYawOffsetRad`，起步 `0ms` 瞬退；
  4. **轻量步幅与朝向微调（Stride / Orientation Warping）**：`strideScale ∈ [0.45, 1.0]` + `±30°` 骨盆/躯干反向偏置，4 向剪辑丝滑覆盖 360°；
  5. **主角专属 Two-Bone Foot IK + 骨盆下沉**：仅当 `enableProceduralFootIk === true`（主角 1~4 单位）时采样左右脚地面高度并调用 `solveTwoBoneIk3D`（30° 斜坡贴地误差 `<= 0.015m`），群怪 `enableProceduralFootIk === false` 时 **0 射线 / 0 IK 调用直返**，并暴露 `applyHeroProceduralFeelToRig` 便捷薄适配器直连 50 骨骨架。

### 3.4 核心动作剪辑资产合规与双轨兜底（`PM-FEEL #1`）
- 严禁提取或引入任何 Epic Games UE5 商业动画资源；全量动作源限于自有合法授权 Synty/Mecanim、CC0 合规源或 100% 原创程序化曲线，`--no-commercial` 严格零 404。

---

## 四、已落地模块清单（严守 `SPEC-ENG-KISS-001 <= 280L` & L0→L4 DAG）

| 归属域 | 文件路径 | 核心职责 | 状态 |
| :--- | :--- | :--- | :---: |
| **L0 `FTCommonTools`** | `core-math/TwoBoneIkAndDamperMath.js` | 纯解析双骨 IK、临界阻尼弹簧与保单调俯仰曲线（`203L`） | 已落地 (`v0.1.5.2`) |
| **L2 `FTEngine`** | `animation/locomotion-feel/LocomotionFeelPresets.js` | 双预设契约、`0ms` 热切与 JSON 持久化（`136L`） | 已落地 (`v0.5.8.0`) |
| **L2 `FTEngine`** | `animation/locomotion-feel/CharacterLocomotionFeelKernel.js` | 精简 CMC 三分离、Pivot、台阶抗抖、空中与战斗让权（`200L`） | 已落地 (`v0.5.8.0`) |
| **L2 `FTEngine`** | `animation/locomotion-feel/HeroTwoBoneFootIkSolver.js` | 主角专属 Two-Bone Foot IK、骨盆下沉与 `applyHeroProceduralFeelToRig`（`<= 200L`） | 已落地 (`v0.5.9.0`) |
| **L2 `FTEngine`** | `animation/locomotion-feel/LocomotionProceduralFeelSolver.js` | 速率/距离匹配、弯道 Lean、Turn-In-Place、Stride/Orientation Warping（`<= 260L`） | 已落地 (`v0.5.9.0`) |
| **L3 `FTEngine`** | `world/camera/CameraAxisLagMath.js` + `CameraModeBlendStack.js` | 分轴相机 Lag + 4m 瞬移防飞屏 + 5 态权重混合栈与 Pitch 曲线（`169L`/`212L`） | 已落地 (`v0.5.8.0`) |
| **L4 `FTEngine`** | `editor/FeelTuningInspectorPanel.js`（`--release 0 B`） | 双预设 + Lean/TurnIP/FootIK 开关 + 10 滑块实时调参面板（`<= 280L`） | 已升级 (`v0.5.9.0`) |
| **Demo `FTEngine`** | `examples/ue5-locomotion-camera-gym-demo.html` | 6 大实测区 UE5 练功房（含 30° 斜坡双脚 Foot IK 特写与弯道 Lean 演示） | 已升级 (`v0.5.9.0`) |

---

## 五、全量验收测试矩阵（`TC-FEEL-01 ~ TC-FEEL-10` · 10/10 PASS）

1. **`TC-FEEL-01` ~ `TC-FEEL-06`**（`tests/PhaseN1N2Ue5LocomotionCameraFeel.test.mjs`）：双预设 100 次 `0ms` 热切与 JSON 往返、`feel.Preset/Status/Export`、CMC 三分离/Pivot/`dt<=0.05s`/空中不套摩擦/战斗让权、6 级 25cm 台阶抗抖与大落差归零、分轴 Lag/`maxLagDistM`/4m 瞬移防飞屏/`±100m` 漂移、5 态权重混合/Pitch 曲线/非对称避障回弹；
2. **`TC-FEEL-07` ~ `TC-FEEL-10`**（`tests/PhaseN3Ue5AnimationProceduralFeel.test.mjs`）：速率/距离匹配消滑步（`<=0.03m`）、弯道 Lean 限幅无抖动 + Turn-In-Place、30° 斜坡主角 Two-Bone Foot IK（`<=0.015m` + 骨盆下沉）与群怪 `enableProceduralFootIk=false` 严格 `0` 射线/`0` IK 调用、千帧 0 GC + 面板 4 轮 `+0/+0` + 跨仓 `--release 0 B` 物理剥离。

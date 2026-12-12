# FTEngine / character-controller

魂系（《艾尔登法环》/《黑暗之魂》级）通用角色控制器构件（L3 共享底座，纯逻辑零 DOM / WebGL 依赖，服务 `FeiTuGameWorld` 与 `FeiTuGamePrj_rpg`）。

## 模块组成

- **`RollVelocityCurve.js`**：分段翻滚速度衰减曲线（前 `0~52%` 爆发滚动覆盖无敌帧，后 `52~86%` 高次幂平滑衰减，`t >= 0.75` 时降至峰值 `< 15%`，`t >= 0.86` 彻底归零对齐起身落脚帧，根治起身滑步）；内置 `light` / `medium` / `heavy` 负重预设。
- **`SoulsCharacterController.js`**：
  - 完整 10 状态机：`IDLE` / `WALK` / `RUN` / `ATTACK` / `ROLL` / `LADDER_CLIMB` / `FALL` / `LAND` / `STAGGER` / `DEAD`；
  - 魂系输入缓冲（Input Buffer，默认 `0.18s`），取消窗第 0 帧自动消费连招/翻滚；
  - 复用 `traversal-optics-kit/LadderClimbAndRollController` 实现梯子攀爬/速降，并输出正向（`+`）/倒放（`-`）/停梯冻结（`0`）精准 `animationIntent.playbackRate`；
  - 真实重力与离地判定（离地高度 `> 0.35m` 自动切 `FALL`，触地分级切 `LAND`：`soft` / `medium` / `heavy` / `fatal` 并触发 `onFallImpact` 回调）；
  - 原生兼容 `WalkableSurfaceResolver` 与 `world-streaming` 100m 整格原点漂移（`applyOriginShift`）。
- **`CharacterGroundingAndSockets.js`**：
  - `groundObjectToFloorY(object3D, floorY, options)`：幂等贴地辅助函数，彻底杜绝 NPC/角色漂浮或陷地；
  - `HAND_SOCKET_CALIBRATION_PRESETS` / `findHandSocketBone` / `attachWeaponToHandSocket`：统一 Synty 50/71 骨与 BoxSouls 左右手武器手心挂点校准。

## 快速验证

```powershell
node --test .\character-controller\CharacterController.test.mjs
```

详细技术设计参见：`../../../SimpleFileBrain/EngineDev/animation/魂系第三人称摄影机与角色控制器技术设计案.md`。

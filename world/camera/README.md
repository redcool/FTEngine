# `FTEngine/world/camera/`（L3 第三人称相机编排子域）

> 版本：`v0.1.10.0`（Phase J-3A · 决策 #58）  
> 设计案：`../../docs/world/Camera子域与SoulsCameraRig收敛设计案.md`（另见 `../../docs/world/魂系第三人称摄影机细节需求与分阶段演进设计案.md`）

## 核心职责
- **`SoulsCameraRig.js`**：L3 统一第三人称相机总控，根治旧版「`ThirdPersonFollowCamera` 内部射线 + `physics/CameraSpringArm` 二次球扫」两段式弹簧臂冲突，改为单一权威 `SphereCast` + `overlapSphere` 终点脱困（360° 0 穿面）+ `CAMERA_DITHER` 屏门淡出。
- **`CameraPoseSnapshot.js`**：零 GC 预分配纯只读位姿快照（含 `viewMatrix` / `projectionMatrix`、`±100m` 原点漂移与 `syncToThreeCamera`）。
- **`DeclarativeCameraTrackPlayer.js`**：直接复用 L2 `animation/ft-animation/` 的 4 档声明式运镜轨（`t1_explore_transition` / `t2_tactical_sweep` / `t3_part_aim_focus` / `t4_cinematic_cutscene`）。
- **`ThirdPersonFollowCamera.js`**：L3 薄重导出，100% 向后兼容 `animation/character-camera-rig/ThirdPersonFollowCamera.js` 与根目录兼容薄壳。

## RPG 三态与魂系兼容
- `exploration`：严格保持 `followDamping = 0`、`orbitDamping = 0` 根治 3D 眩晕；
- `tactical_orbit`：战术俯瞰观察态；
- `part_aim_closeup`：机甲/Boss 部位瞄准特写，默认注入 `+0.35m` `partAimUiLiftMeters` 抬升注视点，防底部战术 HUD 遮挡弱点部位。

// index.js — FTEngine L3 world/camera 子域聚合导出入口（v0.3.0.0 Phase L3A）。
// 收敛 SoulsCameraRig（单段式权威 SphereCast 弹簧臂 + Dither + 4 档声明式运镜轨 + 零 GC 只读位姿快照）、通用屏震/顿帧控制器并薄重导出 ThirdPersonFollowCamera。

export * from './CameraPoseSnapshot.js';
export * from './DeclarativeCameraTrackPlayer.js';
export * from './ImpulseDecayMath.js';
export * from './CameraImpulseAndHitstop.js';
export * from './SoulsCameraRig.js';
export * from './ThirdPersonFollowCamera.js';

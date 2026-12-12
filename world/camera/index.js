// index.js — FTEngine L3 world/camera 子域聚合导出入口（v0.1.10.0 Phase J-3A）。
// 收敛 SoulsCameraRig（单段式权威 SphereCast 弹簧臂 + Dither + 4 档声明式运镜轨 + 零 GC 只读位姿快照）并薄重导出 ThirdPersonFollowCamera。

export * from './CameraPoseSnapshot.js';
export * from './DeclarativeCameraTrackPlayer.js';
export * from './SoulsCameraRig.js';
export * from './ThirdPersonFollowCamera.js';

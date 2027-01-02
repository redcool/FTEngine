# `FTPhysicalLensCamera` 物理透镜相机系统架构与演进计划（决策 #189 · `v0.38.0.0`）

> **更新时间**：2027-01-02 ｜ **所属版本**：`FTEngine v0.38.0.0`（决策 #189）  
> **架构总原则**：**100% 保留原有经典小孔相机（`FTCamera` / `world/camera/CameraComponent`）零破坏、零额外开销**，在其旁路并行建设商业级物理光学透镜相机 **`FTPhysicalLensCamera`**，允许游戏运行期与 `FTEditor` 检视器一键热切换 `pinhole ↔ physical_lens`。  
> **关联文档**：[计划中枢导航](./README.md) ｜ [14 域全景路线图](./ROADMAP.md) ｜ [当前在建与下阶段计划](./NEXT_PLANS.md) ｜ [Camera 子域设计案](../world/Camera子域与SoulsCameraRig收敛设计案.md)

---

## 一、双相机并行架构与单向分层（`L0 → L4`）

| 分层 | 模块路径 | 核心职责 | 严守边界 |
| :--- | :--- | :--- | :--- |
| **L0 数学与相机核** | `foundation/render-pipeline/FtPhysicalLensMath.js`<br>`foundation/render-pipeline/FtPhysicalLensCamera.js` | 画幅/焦距等效 FOV、高斯薄透镜 CoC 弥散圆、4 种原生曲面投影方程、Halton 光圈抖动采样位姿、6 套电影/局部镜头预设与 `ft.camera.physical-lens/v1` 状态机 | 零 `../`、零 DOM、零 Three.js、热路径 0 GC |
| **L2 双端光学后效** | `rendering/post-process/PhysicalLensWgslAndGlsl.js`<br>`rendering/post-process/WebGpuPhysicalLensPass.js` | WGSL（WebGPU）+ GLSL 300 es（WebGL2）同源光学着色器：物理 CoC 散景、5~9 边形光圈与变形宽银幕竖向椭圆、四角猫眼口径蚀、径向色散、Panini/鱼眼畸变与局部圆形 Eyebox 视差黑圈 | `<= 8` StorageBuffers、稳态 `0 BindGroup/帧`、4 轮 `+0/+0`、`audit:shaders` 双栈编译全绿 |
| **L3 游戏世界组件** | `world/camera/FtLensTemporalAccumController.js`<br>`world/camera/FtPhysicalLensCameraComponent.js` | 运动退回实时单帧 / 静止过场 4~16 帧光圈时间累积控制器、`pinhole ↔ physical_lens` 热切、临界阻尼 Rack Focus 自动追焦、狙击镜/凸面镜/水晶球局部透镜配置与 `ft.camera.physical-lens-state/v1` 快照 | 100% 保留 `CameraComponent.js` 不动、零 DOM、零 Three.js |
| **L4 编辑器检视器** | `editor/FtPhysicalLensInspectorView.js`<br>`editor/FtInspectorEntityViews.js` | 宋韵 `FTEditor 3.0` 相机检视栈：小孔↔物理透镜一键切换、6 套预设下拉、画幅与 4 模投影分段、焦距/光圈/对焦距离/挤压比/猫眼/色散/累积帧数无截断自由输入与金亮 `↺` | 0 `.innerHTML`、0 旧深蓝、0 Emoji、`--release 0 B` 物理剥离 |

---

## 二、四大核心物理光学方向

### 1. 原生非线性曲面投影（专配 `FT-VM` 像素级微三角）
- 传统光栅化使用线性小孔矩阵在 `115°~150°` 超广角下必然导致画面边缘严重拉伸；而 `FTEngine` 的 `FT-VM` 微簇（`1~2 px` 微三角）可在顶点级原生执行非线性曲面投影，彻底告别后效重采样锯齿：
  - **`pinhole`**：经典透视投影（零畸变基准）。
  - **`panini`**：横向柱面压缩抗边缘拉伸 + 纵向保持垂直建筑线条笔直，专治超广角动作/探索视口变形。
  - **`fisheye`**：等距球面鱼眼投影（`14mm` 穹顶/监控/极端特写）。
  - **`cylindrical`**：柱面宽银幕投影（车载全景与凸面后视镜）。

### 2. 光圈圆盘 Halton 抖动时间累积（Stochastic Thin-Lens + TAA）
- 传统后效景深在前景极度虚化物体背后无法“穿透”看到被遮挡的背景物体，且易出现边缘光晕渗漏。
- `FtPhysicalLensMath.computeApertureJitteredPose` 在**锁定焦平面不动**的前提下，沿真实物理光圈圆盘（由焦距与 `f-Stop` 决定半径）按低差异 Halton 序列对相机原点做微米~毫米级偏移；配合 `FtLensTemporalAccumController`：
  - **高速运动态**：自动复位累积计数并无缝回退至实时单帧光学后效（保 60FPS 零拖影）；
  - **过场 `Sequencer` / 拍照模式 / 慢动作 / 静止特写**：自动推进 `4~16` 帧时间累积（混合权重 `1 / accumCount`），无需硬件光追即可产出真实物理前焦半透明穿透景深。

### 3. 电影级光学质感与 6 套开箱工业预设
- 物理薄透镜高斯公式精确计算 CoC 弥散圆半径，驱动 5~9 边形光圈叶片与 **变形宽银幕竖向椭圆散景（`anamorphicRatio 1.0~2.0`）**、画面四角 **猫眼口径蚀（`catsEyeVignette`）** 以及边缘 **径向色散（`chromaticAberration`）**。
- 内置 6 套工业级预设（可一键套用并微调恢复默认 `↺`）：
  1. `24mm_wide_panini`（24mm 超广角 Panini 抗拉伸）
  2. `50mm_anamorphic_cinema`（50mm 电影变形宽银幕 · 8 帧光圈累积）
  3. `85mm_portrait_bokeh`（85mm 人像 f/1.4 柔焦散景 · 12 帧光圈累积）
  4. `14mm_fisheye_dome`（14mm 穹顶球面鱼眼）
  5. `sniper_scope_lens`（135mm 狙击瞄准镜局部透镜 + Eyebox 视差黑圈）
  6. `convex_rear_mirror`（18mm 车载柱面凸面后视镜）

### 4. 局部光学透镜模态（玩法直连）
- 与 `rendering/camera-stack` 的 PiP 离屏 RenderTarget 池天然协同：支持 **狙击瞄准镜（Dual-Render PiP + Eyebox 视差黑圈）**、**车载凸面后视镜（`mirrorX + cylindrical`）** 与 **魔法水晶球折射**，面向 FPS、载具竞速与奇幻 RPG 零拷贝开箱即用。

---

## 三、标准数据交集契约（JSON Snapshot）

- **底层光学快照**：`$schema: "ft.camera.physical-lens/v1"`（由 L0 `FtPhysicalLensCamera.getSnapshot()` 产出）。
- **游戏与编辑器状态契约**：`$schema: "ft.camera.physical-lens-state/v1"`（由 L3 `FtPhysicalLensCameraComponent` 产出，L4 `FtPhysicalLensInspectorView` 双向绑定）：
  - 核心字段：`cameraType ('pinhole'|'physical_lens')`、`presetId`、`sensorId`、`lensModel`、`focalLengthMm`、`fStop`、`focusDistanceM`、`anamorphicRatio`、`catsEyeVignette`、`chromaticAberration`、`apertureJitterFrames`、`apertureBlades`、`localLensMode`、`rackFocusEnabled`、`rackFocusSpeed`。

---

## 四、演进路线与实战定型（`v0.38.0.0 → v0.39+`）

1. **`v0.38.0.0`（决策 #189 · 当前落地）**：完成 L0 数学与 6 预设核、L2 WGSL+GLSL 双端后效 Pass、L3 追焦/时间累积组件与 L4 宋韵编辑器检视器全链贯通，100% 保留小孔 `FTCamera` 零回归。
2. **`v0.39+`（实战烤机）**：将 `FTPhysicalLensCamera` 接入 `v0920` / `v1170` 实时画面后效管线与 `Sequencer` 过场关键帧轨，并在 `FeiTuCart`（凸面后视镜 + 过弯微广角 Panini）等真实项目主路径验收定型（`[BATTLE_TESTED]`）。

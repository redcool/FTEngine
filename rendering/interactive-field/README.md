# `FTEngine/interactive-field/`

决策 #44 大世界架构 **Phase F2（`FTEngine v0.0.1.22`）** 「一场三用」局部动态滚动场。

## 核心能力 (`LocalInteractiveField2D.js`)
- **硬预算**：`256×256` Ping-Pong 缓冲 + RGBA8 上传视图总内存严格 **`768 KB < 1 MB`**，瓦片稀疏求解单步 **`< 0.15ms`**，`runtimeBufferAllocations === 0`。
- **整像素滚动 + `±100m` 三连漂移零跳变**：跟随主角整纹素平移不模糊、不撕裂，`applyOriginShift(±100m)` 零误差。
- **三核复用**：
  1. `wave`：2D 阻尼波动方程、V 字船尾迹（Wake）与岸边反射波；
  2. `advect_decay`：浓雾冲锋劈路 + 4~8s 顺风扩散回笼（供 Phase F3 `BoxSceneFog` 与零回读 `sampleFogDensity`）；
  3. `spring_decay`：0~60m 草丛踩踏 2D 倒伏与弹性回弹。

# FTEngine/world-scale-render — 大世界三环流式、静动分离 CSM 阴影与程序化植被散布（Phase C 运行期）

100% 专注运行期引擎内核（零外网 CDN、零盘符硬编码、WebGL2 + WebGPU 双轨同源），与离线 `FTCommonTools/hlod-bake-pipeline/` 零仓争用、正交解耦。

## 模块组成

| 文件 | 职责 | 核心硬指标 |
| :--- | :--- | :--- |
| `ThreeRingStreamingController.js` | 同心三环大世界流式调度器（近全精 `0~200m` / 中 HLOD `200~800m` / 远地标 `800m~5km`） | 滞回防抖、先就位中环再卸近环零空洞、5km 巨型地标（`MIL-05`/高架主塔）+ 八面体 Impostor + 地形 Clipmap、`<= 2.5ms/帧` 时间片挂载、100m 原点漂移 `0.000000m` 误差、开发态专用 `createHlodBakeEditorHook()`（生产态 0 加载） |
| `EventDrivenCsmShadowSystem.js` | 2~3 级 CSM 级联阴影 + 静动分离事件驱动平行光阴影 | Practical Split + 世界纹素网格对齐（Texel Snapping）零抖动；太阳静止帧 **`staticShadowDrawCalls === 0`**；仅在太阳跨阶段/Δangle > 1°、区块流式变化/100m 漂移、建筑炸毁/新建 3 类事件下分 2~3 帧切片刷新；近景 `0~35m` 动态阴影每帧刷新并输出 GLSL 300 es + WGSL `min(static, dynamic)` 片段 |
| `ProceduralFoliageScatterer.js` | `0~60m` 零 GC 植被与碎石程序化散布通道 | 严格 `entersBvh: false, entersPhysics: false, serializedPerInstanceJson: false`；`10,000+` 确定性实例、道路/建筑排除遮罩 0 误长、外圈 `50~60m` 高度沉地 + Bayer 4×4 Dither 平滑退场 + 根部地表底色混入、100m 原点漂移零跳跃 |

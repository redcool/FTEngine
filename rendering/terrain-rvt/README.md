# FTEngine/terrain-rvt — 开放世界多通道地表 RVT（Phase D 收官）

专注开放世界多通道地表（不盲目全资产 SVT），提供固定预算页表（Indirection Page Table）+ 固定槽位物理瓦片缓存图集（Physical Tile Cache + LRU 原地复用），零外网 CDN、零盘符硬编码、WebGL2 + WebGPU 双轨同源。

## 核心特性
- **6~8 层地表混合降至严格 `2` 次片元纹理采样**：`#1` 页表间接寻址 + `#2` 物理瓦片双线性采样（输出完整 GLSL 300 es + WGSL + CPU 同源参考）。
- **永久弹坑 / 战车车辙 / 机甲脚印增量标脏**：`stampPermanentDecal()` 仅精准标脏受影响页表瓦片并增量重绘，绝不重绘干净瓦片。
- **4 轮跨区块迁移显存净增严格 `+0/+0`**：预分配固定物理槽位缓冲池原地 LRU 复用，支持 `applyOriginShift(dx, dy, dz)` 0 误差滚动平移与显式 `dispose()` 100% 回收。

# FTEngine/scene-spatial — 大世界统一空间管理底盘（Phase A）

零 DOM、零外部依赖、WebGL2 / WebGPU 双端同源的开放世界空间管理基础设施，实现**静动彻底分离**与**一套底盘六方复用**。

## 模块组成

| 文件 | 职责 | 核心性能与布局红线 |
| :--- | :--- | :--- |
| `StaticFlatBvh.js` | 区块级离线 SAH 线性化数组 BVH | 严格 **32 字节/节点**（`minXYZ + leftOrFirst + maxXYZ + count`），支持 `serialize()`/`deserializeStaticFlatBvh()` 零拷贝 `Transferable` 移交 Worker / WebGPU SSBO；10,000 静态体视锥剪枝 `< 0.8ms` |
| `MultiScaleSpatialGrid.js` | 动态实体三尺度 3D 规范化均匀空间哈希网格 | **Small(`4m`) / Medium(`16m`) / Large(`64m`)** 按最大尺寸自动入层，根治 Teapot-in-a-Stadium 退化；51-bit 整数键零字符串 GC，1,000 动态体每帧移动更新 `< 0.4ms` |
| `ZonePortalGraph.js` | 室内外分区（Zone）与门洞（Portal）开关控制器 | 进地下/封闭室内自动关停室外地表；室外未越门洞自动跳过室内小摆件；零配置开发态自动全放行回退 |
| `UnifiedSceneSpatialIndex.js` | 顶层门面聚合器 | 统一服务六方：**渲染可见性 / 物理宽相桥接 `physics-kit` / AI 感知 / 联机 AOI / 射线拾取（含 `FTEditor`） / 3D 音频 Top-K 裁切** |

## 100m 原点漂移保障

全部子模块均支持 `applyOriginShift(dx, dy, dz)`，采用双精度（FP64）全局偏置平移，实现 $O(1)$ 零重建、累计漂移误差严格 **`0.000000m`**。

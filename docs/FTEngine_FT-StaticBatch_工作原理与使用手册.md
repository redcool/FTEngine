# FTEngine FT-StaticBatch 工作原理与使用手册

> **适用版本**：FTEngine `v0.9.7.0 ~ v0.20.x`（L0 零依赖静态合批核归位 `FTEngine/foundation/ft-instance/FtStaticBatchChunkMerger.js`；全引擎演进见 [路线图](./plan/ROADMAP.md)）
> **实机演示入口**：[v0970-ft-staticbatch-singleobject-demo.html](../examples/v0970-ft-staticbatch-singleobject-demo.html)（348 建筑 64m 静默合批 + 单物 O(1) 开关显隐 + SingleObject 对照台）

---

## 一、FT-StaticBatch 解决什么问题？与 Unity StaticBatching 有何本质区别？

游戏场景中大量**互不相同的静止物体**（异构墙体、掩体、货柜、路灯杆、管道、屋檐、废土道具）无法做 GPU Instancing（因为每个网格拓扑不同），若逐个提交会产生数百上千 DrawCall，造成移动端 CPU 瓶颈与发热。

### 与 Unity `StaticBatchingUtility` 的架构对比

| 维度 | Unity 传统 StaticBatching | **FTEngine `FT-StaticBatch`（独创架构）** |
|---|---|---|
| **顶点合并方式** | 合并为全局大 VB，单个物体保留为独立 **SubMesh** | 按 **`64m` 空间块 × `materialKey`** 自动分桶合并为独立块 VB + IB |
| **DrawCall 开销** | 传统管线每个 SubMesh 仍触发单独绘制调用（除非靠 SRP Batcher 减状态切换） | **每 64m 同材质块严格仅 1 次 DrawCall**（348 个建筑压至 ~32 块，DC 降幅 5~10×） |
| **单独隐藏/关闭某物体** | 跳过该 SubMesh 的绘制 | **独创 O(1) 索引段遮罩（`setItemVisible(id, false)`）**：仅清零该物体在块 `IndexBuffer` 中的索引段（退化为 0 面积三角，GPU 1 周期硬件丢弃），**不拆 SubMesh、不增加 DrawCall、不重建 VB！** |
| **加载/进区卡顿控制** | 一次性同步 Combine 易引起进区长卡顿 | **多帧时间切片静默合批（`stepMergeBudget({ maxChunksPerFrame, maxBudgetMs })`）**：每帧严格控制在 `2ms` 预算内后台静默合完，玩家跑图零掉帧 |
| **视锥剔除与大世界** | 依赖逐 SubMesh 裁剪 | 块级 **6 平面视锥 + 距离剔除** + 原生 `applyOriginShift(dx, dy, dz)` 支持 `±100m` 原点漂移 |

---

## 二、核心工作原理（4 阶段流水线）

模块源码：[FtStaticBatchChunkMerger.js](../foundation/ft-instance/FtStaticBatchChunkMerger.js)（L0 零 Three.js/DOM 依赖）

1. **阶段 1 · 空间归桶与 ID 注册（`addStaticMesh`）**
   - 根据物体世界坐标 `(wx, wz)` 自动映射到 `cx = floor(wx / chunkSize), cz = floor(wz / chunkSize)`，与 `materialKey` 组成唯一桶键 `${cx},${cz}|${materialKey}`；
   - 返回唯一句柄 `itemId`，后续凭此 ID 可随时单独关闭/恢复该物体的渲染。
2. **阶段 2 · 多帧时间切片静默合批（`stepMergeBudget`）**
   - 将每个待合并桶中的异构网格按其 `matrix16` 烘焙到世界空间连续的 `positions / normals / uvs` 中，并生成 **双份索引**：
     - `sourceIndices`：永久只读原始索引备份；
     - `indices`：实际上传 GPU 的动态可见索引缓冲；
     - `itemRanges`：记录每个 `itemId` 对应的 `{ indexOffset, indexCount, visible }`。
   - 若单块顶点 `<= 65,535` 自动选用紧凑 `Uint16Array`，超限时自动升级 `Uint32Array`。
3. **阶段 3 · 单物体 O(1) 索引段显隐控制（`setItemVisible`）**
   - **隐藏物体**：`chunk.indices.fill(0, indexOffset, indexOffset + indexCount)`，将 `chunk.indicesDirty = true`；渲染端只需标记 `geometry.index.needsUpdate = true`（WebGPU 可直接 `queue.writeBuffer` 局部更新该字节区间）；
   - **恢复物体**：从 `chunk.sourceIndices` 按区间拷回原索引；
   - **全块自动跳过**：当某块内所有物体都被隐藏（`visibleItemCount === 0`）时，自动置 `chunk.visible = false`，整块连 1 次 DrawCall 都省去！
4. **阶段 4 · 块级视锥剔除与原点漂移（`cullMergedChunks` / `applyOriginShift`）**
   - 合批同时算出该 64m 块的精确世界包围球 `[sx, sy, sz, sr]`，每帧 0 GC 执行 6 平面视锥 + 最大可见距离剔除；
   - 触发大世界原点漂移时同步平移所有已合并块与待合并桶坐标。

---

## 三、完整使用示例

```js
import * as THREE from 'three';
import { createFtStaticBatchChunkMerger } from '@ft/common/ft-instance/index.js';

// 1. 创建 64m 空间块静态合批器
const merger = createFtStaticBatchChunkMerger({
  chunkSize: 64,
  cullDistance: 420,
});

// 2. 登记任意异构静态网格（保留返回的 itemId 供运行期单独开关）
const wallId = merger.addStaticMesh({
  positions: wallGeo.attributes.position.array,
  normals: wallGeo.attributes.normal.array,
  uvs: wallGeo.attributes.uv.array,
  indices: wallGeo.index.array,
  x: 18, y: 2.5, z: -42, scale: 1.0, rotY: 0.4,
  materialKey: 'concrete',
});

// 3. 在渲染循环中按 2ms/帧预算静默合批（零卡顿）
const chunkMeshMap = new Map();
function stepStaticBatchUpload() {
  const newlyMerged = merger.stepMergeBudget({ maxChunksPerFrame: 1, maxBudgetMs: 2.0 });
  for (const ch of newlyMerged) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(ch.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(ch.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(ch.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(ch.indices, 1));
    const mesh = new THREE.Mesh(geo, materialTable[ch.materialKey]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkMeshMap.set(ch.key, mesh);
  }
}

// 4. 运行期单独隐藏/销毁某堵墙（0 额外 DrawCall、0 VB 重建！）
function destroyWall(itemId) {
  const res = merger.setItemVisible(itemId, false);
  if (res?.chunkKey) {
    const mesh = chunkMeshMap.get(res.chunkKey);
    if (mesh) {
      mesh.geometry.index.needsUpdate = true;
      mesh.visible = res.chunk.visible; // 块内全隐藏时自动关掉整块 DC
    }
  }
}

// 5. 每帧块级视锥剔除（可选）
const cullRes = merger.cullMergedChunks(vpMatrix16, cam.x, cam.y, cam.z);
for (const ch of merger.getMergedChunks()) {
  const m = chunkMeshMap.get(ch.key);
  if (m) m.visible = ch.visible;
}

// 6. 场景卸载彻底释放
for (const m of chunkMeshMap.values()) {
  scene.remove(m);
  m.geometry.dispose();
}
chunkMeshMap.clear();
merger.clear();
```

---

## 四、选型红线（什么时候不要用 FT-StaticBatch？）
1. **会频繁位移/旋转/缩放或带骨骼动画的物体**：请改走 **FT-SingleObject**（主角/Boss/机关）或 **FT-Instance**（群怪/动态道具）；`FT-StaticBatch` 只支持静止变换 + 单体开关显隐。
2. **极度重复的同款物体（如 10,000 棵同类树/草/石头）**：请改走 **FT-Instance**，否则静态合批会把相同顶点复制 10,000 份导致显存暴涨。
3. **百万面级超精细摄影测量扫描资产**：请改走 **FT-VM（VirtualMesh）**，享受 128-Tri 微簇 DAG 自动 LOD 与按页流式加载。
4. **切勿在每帧全量重新合并**：`FT-StaticBatch` 只需在进区/初始化时分帧合批一次，运行期仅通过 `setItemVisible` 做微秒级索引遮罩更新。

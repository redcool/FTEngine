# FTEngine FT-Instance 工作原理与使用手册

> **适用版本**：FTEngine `v0.9.7.0 ~ v0.20.x`（L0 零依赖基础核归位 `FTEngine/foundation/ft-instance/*`；全引擎演进见 [路线图](./plan/ROADMAP.md)）
> **实机演示入口**：[v0960-ft-instance-all-in-one-demo.html](../examples/v0960-ft-instance-all-in-one-demo.html)（全能 5 合 1 实战台）、[v0910-webgl2-cdlod-terrain-vdm-demo.html](../examples/v0910-webgl2-cdlod-terrain-vdm-demo.html)（纯 WebGL2 2-DC 保底台）

---

## 一、定位：什么时候必须用 FT-Instance？

FTEngine 的四大统一渲染轨各司其职，严禁混用：

| 渲染轨 | 典型场景 | 网格特征 | 单类 DrawCall |
|---|---|---|---|
| **FT-VM** | 超大规模写实山岩/建筑/高精度扫描 | 异构高模（数万~百万面/件） | 2~5 DC |
| **FT-Instance** | **地表 Patch / 树木石草 / AnimTexture 群怪 / 3D 特效粒子** | **共享基础拓扑 + GPU 变换/置换/骨骼驱动** | **1 DC / 类** |
| **FT-StaticBatch** | 异构静态建筑、路障、家具、废土哨站 | 互不相同的静止网格 | 1 DC / 64m 块 |
| **FT-SingleObject** | 主角、Boss、独立交互机关、剧情特写 | 独立材质、频繁独自显隐/动画 | 1 DC / 个 |

**核心心法**：只要画面中存在 **几十到数万个共享同一基础拓扑的物体**（哪怕外表通过高度图、VDM 矢量置换图或 AnimTexture 骨骼动画变得截然不同），一律优先走 **FT-Instance**，在 WebGL2（移动端/SteamDeck）与 WebGPU 上都能跑满帧且极低发热。

---

## 二、核心模块与工作原理

L0 基础核位于 `FTEngine/foundation/ft-instance/`（零 Three.js / DOM 硬依赖，可在 Worker / Node / WebGL2 / WebGPU 同构运行）：

### 1. 通用零 GC 实例化与 3 档 LOD 裁剪核（`FtInstanceBatchKernel.js`）
- **SoA 紧凑布局**：所有实例的 TRS（`posX/Y/Z`, `scale`, `rotY`）、包围球半径、自定义 4 通道 `customVec4`（如动画相位、阵营染色、受击闪白）全部存放在预分配 `Float32Array` 中，热循环 **严格 0 GC**。
- **6 平面视锥 + 距离 + 3 档 LOD 滞回裁剪**：
  - `extractFrustumPlanesInto(vp16, planes)` 提取 6 裁剪面；
  - 每次 `cullAndPack()` 仅将可见实例紧密打包进 `LOD0 / LOD1 / LOD2` 三个连续 GPU 槽位缓冲，带距离滞回（Hysteresis）防止边界处 LOD 反复跳变；
  - 支持 `applyOriginShift(dx, dy, dz)` 一键完成 `±100m` 大世界原点漂移无精度抖动。

### 2. CDLOD 四叉树地形块实例化（`CdlodTerrainQuadtree.js` → 1 DC）
- **原理**：复用 Unity/Strugar 经典 CDLOD 思想——全局只保留 **1 个基础网格 Patch**（`8×8` 或 `16×16` 顶点的正方形网格），CPU 四叉树按相机视锥与距离选出 200~600 个不同尺度的地形块 `(x, z, size, morphFactor)`，作为 `InstancedBufferAttribute` 一次 `drawElementsInstanced` 提交。
- **零裂缝保障**：
  - 高度图采用 **RG8 双通道 16-bit 编码**（误差 `< 0.003m`），顶点着色器做 **4-Tap 手动双线性采样** 避免硬件 8-bit 阶梯；
  - 逐顶点按 `morphFactor` 平滑把奇数顶点向偶数父顶点插值，相邻不同 LOD 块接缝处 **严格 0 T-Junction 裂缝**。

### 3. VDM 3D 矢量置换自然生态（`VdmDisplacementCatalog.js` → 1 DC）
- **原理**：把树木、灌木、玄武岩、悬挑蘑菇岩等 **8 类完全不同轮廓的物体** 离线烘焙到 1 张 `Texture2DArray`（每层存 3D 矢量置换 `Δx, Δy, Δz` + 配对法线与粗糙度）。
- **收益**：所有 5,000~50,000 棵自然物共享 **同一个 117 顶点基础球体 Mesh**，在顶点着色器按实例的 `layerIdx` 采样 VDM 阵列瞬间形变成 8 种不同生态物体，整片生态林 **仅需 1 次 DrawCall**！
- **裁剪防误裁**：`createVdmInstanceCuller` 自动按该层最大置换幅度 `layerMaxDisp[layerIdx]` 膨胀包围球，杜绝边缘物体弹窗闪现。

### 4. GPU AnimTexture 角色群实例化（1 DC 驱动 4,000+ 奔跑角色）
- 所有群怪共享同一套蒙皮网格 + 1 张 `BoneTexture`（`FTAT v2` 或 `rgba32float` 帧表），每个实例仅传入 2 个 `vec4`：`aInstPosYaw(x, y, z, yaw)` 与 `aInstMeta(scale, phase, speed, tint)`，VS 直接按 `phase + time * speed` 查表蒙皮，**0 CPU 骨骼循环、1 DC 驱动数千活体角色**。

### 5. 3D 网格粒子特效实例化（1 DC 驱动 10,000+ 3D 特效）
- 火星、碎片、能量晶簇、弹壳等全部通过 `InstancedBufferGeometry` + 仅传入出生点/初速/相位 2 个 `vec4`，轨迹/重力/自转 100% 在 VS 解析求值，**0 每帧 CPU 粒子更新、0 GC**。

---

## 三、标准接入方式（代码示例）

### A. 通用实例化批裁剪（`FtInstanceBatchKernel` + Three.js 适配）
```js
import { createFtInstanceBatchKernel } from '@ft/common/ft-instance/index.js';

// 1. 初始化固定容量实例核（0 运行期堆分配）
const kernel = createFtInstanceBatchKernel({
  maxInstances: 4000,
  lodDistances: [45, 130, 320],
  hysteresisMeters: 6,
});

// 2. 一次性登记实例（TRS + 自定义 4 浮点属性如动画相位/染色）
for (let i = 0; i < 4000; i += 1) {
  kernel.setInstanceTrs(i, x, y, z, scale, rotY, boundingRadius);
  kernel.setInstanceCustom4(i, animPhase, tintR, tintG, hitFlash);
}

// 3. 每帧零 GC 视锥 + 3 档 LOD 裁剪，回传紧凑矩阵上传 GPU
const res = kernel.cullAndPack(vpMatrix16, camX, camY, camZ);
// res.lodCounts = [lod0Count, lod1Count, lod2Count]
// res.lodMatrices[0..2] 直接拷贝至 3 档 Three.InstancedMesh.instanceMatrix.array

// 4. 大世界原点漂移（±100m 零精度抖动）
kernel.applyOriginShift(-shiftX, 0, -shiftZ);
```

### B. CDLOD 地形 + VDM 生态 2-DC 组合（WebGL2 / WebGPU 通用）
```js
import {
  createWebGl2CdlodTerrain,
  createWebGl2VdmNatureInstancer,
} from '../rendering/terrain/ThreeCdlodTerrainAndVdmRenderer.js';

const terrain = createWebGl2CdlodTerrain({ THREE, worldSize: 2048, heightScale: 120, patchGrid: 16 });
scene.add(terrain.mesh); // 1 DC

const nature = createWebGl2VdmNatureInstancer({ THREE, maxInstances: 20000, terrain });
scene.add(nature.mesh);  // 1 DC

// 每帧更新：仅更新四叉树可见块与可见实例缓冲
terrain.update(camera);
nature.update(camera);

// 卸载释放（4 轮创建/销毁严格 +0/+0 显存）
terrain.dispose();
nature.dispose();
```

---

## 四、工程铁律与排障清单
1. **PSO 零重编**：开启实例化对象后，必须把 `Instanced` 材质纳入 `runPsoMicroDrawWarmup`，严禁运行期切换 `#define USE_INSTANCING` 宏。
2. **包围球与 `frustumCulled`**：由 `FtInstanceBatchKernel` / `VdmInstanceCuller` 接管裁剪的 `InstancedMesh` 必须设置 `mesh.frustumCulled = false`，避免 Three.js 用原点默认小包围球整批误裁。
3. **Opaque 严禁 `discard`**：草木/毛发以外的不透明实例化材质严禁写 `discard`，保护移动端 TBDR Early-Z。
4. **卸载闭环**：切场景必须调用 `dispose()` 释放 `InstancedBufferGeometry`、`DataTexture` / `DataArrayTexture` 与材质，确保 4 轮压测 `geometries +0 / textures +0`。

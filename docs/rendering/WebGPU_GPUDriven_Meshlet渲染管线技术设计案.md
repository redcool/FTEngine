# WebGPU GPU-Driven（软件 Meshlet）高效渲染管线技术设计案

> **文档编号**：`FT-ENG-DES-20261208-GPU-DRIVEN`  
> **归属模块**：`FTEngine/gpu-driven-render/`（L3 宽基渲染构件 · WebGPU 满血增强 + WebGL2 无缝降级）  
> **协同底座**：`FTCommonTools/world-streaming`（田字 2×2 + 100m 原点漂移）、`FTCommonTools/data-memory`（16B 对齐缓冲）、`FTCommonTools/anim-texture`（GPU 骨骼纹理 + 挂点）、`FTEngine/prefab-assembly`、`FTEngine/box-render`  
> **撰稿角色**：`FTEngineMaster`（FT 引擎开发大师）  
> **状态**：正式定稿（v1.2 · Phase 1 已批准开工；半透明策略确定默认 WBOIT + 预留标准 GPU 排序 AlphaBlend）  
> **日期**：2026-12-08

---

## 1. 设计目标与双轨架构总览

### 1.1 核心目标
在浏览器与桌面 Web 环境下，基于 **WebGPU Compute Shader（Three.js TSL）** 与 **`IndirectStorageBufferAttribute` / `geometry.setIndirect()`**，以软件管线完整模拟 3A 现代引擎（UE5 Nanite / Frostbite / Assassin's Creed GPU-Driven）的 **Meshlet 粒度 GPU 自主剔除与间接绘制**：
1. **零 CPU-GPU 回读与零 CPU 剔除瓶颈**：相机一动，数万至数十万个 Meshlet 的视锥体剔除、背面法线锥剔除与 Hi-Z 遮挡剔除全部在 GPU Compute Shader 中 1 次并行完成，并通过 `atomicAdd` 直接填充 `IndirectDrawArgs` 缓冲区。
2. **极低 DrawCall 渲染海量场景与群怪**：无论视野内有多少废土建筑、碎石路障、植被或成百上千的敌群，按材质桶（Material Bucket）或 Mega-PBR 合并为 **1~4 次 `drawIndirect`**。
3. **WebGL2 / SteamDeck 100% 透明降级**：严格遵守工作室双轨硬约束——业务层只对接统一的 `GpuDrivenSceneRenderer` 契约；检测到浏览器/环境仅支持 WebGL2 时，自动退化为「CPU 田字 2×2 + 视锥剔除 + `InstancedMesh` / 常规 `Mesh` / `ThreeBoneTextureAdapter`」保底渲染，零功能缺失、零业务代码分叉。

### 1.2 端到端渲染管线数据流

```mermaid
flowchart TB
  subgraph Tier0["Tier 0: CPU 粗粒度流式管理 (毫秒级零逐体开销)"]
    WS["world-streaming 田字 2x2 区块\n+ 100m 整格原点漂移"]
    REG["Asset Meshlet Pool + Prefab Instance Table\n(资产级 Meshlet 描述符 + 活跃实例矩阵表)"]
    WS --> REG
  end

  subgraph Route{"运行时图形后端探测"}
    REG --> Route
  end

  subgraph WebGPUPath["WebGPU 高配轨道 (GPU-Driven 软件 Meshlet 管线)"]
    direction TB
    P0["Pass 0 · Reset Compute\n将 IndirectArgs.instanceCount 清零"]
    P1["Pass 1 · Meshlet Cull Compute (模拟 Task Shader)\n线程 = (ActiveInstance x Meshlet)\n1. 球体视锥剔除 (6 平面)\n2. 背面法线锥剔除 (仅静态)\n3. Hi-Z 上帧深度遮挡剔除 (Phase 2)"]
    P2["原子压缩 Compact\nslot = atomicAdd(indirectArgs.instanceCount, 1)\nvisibleMeshletList[slot] = pack(instanceId, meshletId)"]
    P3["Pass 2 · Single drawIndirect (geometry.setIndirect)\nVertex Pulling 拉取全局顶点/法线/UV\n(动态角色额外采样 anim-texture GPU 骨骼蒙皮)"]
    P4["Pass 3 · 生成本帧 Hi-Z Mip 链\n(供下一帧遮挡剔除复用)"]
    P0 --> P1 --> P2 --> P3 --> P4
  end

  subgraph WebGL2Path["WebGL2 保底轨道 (常规安全降级)"]
    GL1["CPU 田字区块 + 实例包围球视锥剔除"]
    GL2["静态物体 -> InstancedMesh / 合并 Mesh\n动态角色 -> SkinnedMesh / ThreeBoneTextureAdapter"]
    GL1 --> GL2
  end

  Route -- "支持 WebGPU + Compute + Indirect" --> P0
  Route -- "WebGL2 环境" --> GL1
```

---

## 2. 核心设计决策一：Meshlet 预处理时机深度对比

针对「加载期实时切分」与「整场景离线烘焙」两种直觉路径，我们在废土宇宙多项目 + `Prefab` 装配 + 田字 2×2 大世界场景下做量化对比：

| 对比维度 | 方案 1：场景加载时全量实时切分 | 方案 2：整张大场景离线烘焙大包 | **方案 3（推荐）：资产级离线预切 + 场景级动态实例化 + Worker 兜底** |
| --- | --- | --- | --- |
| **场景改动的迭代成本** | 零重烘（即时生效） | **极高**：移一棵树或一栋楼就得重烘整张图 | **零重烘**：只改轻量 JSON/二进制实例表，Prefab Meshlet 纹丝不动 |
| **首屏加载耗时** | **较慢**：百万面聚类耗时 300ms~3s，拖慢进图 | 极快（纯二进制直接上传 GPU） | **极快**：只上传去重后的资产 Meshlet 池 + 几 KB 实例矩阵表 |
| **跨关卡/多项目资产复用** | 每次重新计算 | **无法复用**：重复建筑按世界坐标展开，包体暴涨 5~20 倍 | **100% 复用**：同一栋楼/油桶在全场景放 500 个，GPU 只存 1 份 Meshlet 几何 |
| **程序化/动态物体兼容** | 原生支持 | 极难支持移动/破坏/程序化建筑 | **原生支持**：未预切或程序化资产走 Web Worker 异步切片 + IndexedDB 缓存 |
| **与田字 2×2 剔除协同** | 需按区块现切 | 需按区块拆大包，跨界难维护 | **天作之合**：每个 Instance 归属田字 `cellId`，区块卸载即从活跃实例表 O(1) 移除 |

### 推荐落地策略（三层结合）
1. **标准商业/自研 GLB 资产（主力）**：由 `AssetDev` 资产管线离线跑一次 `meshoptimizer`（或纯 JS 空间贪心聚类）生成 **资产级 Meshlet 数据（`.mlet.bin`）** 存放在局部模型空间。**美术与策划修改关卡布局、旋转缩放 Prefab、动态刷怪，永远不需要重新烘焙 Meshlet！**
2. **程序化几何体与临时模型（兜底）**：`FTEngine/procedural-assets/` 等运行时生成几何体，在首次构建时通过 **Web Worker** 异步切分 Meshlet（单模型 `< 5ms`），并用几何体哈希缓存到内存 / IndexedDB，二次进入 0ms 复用。
3. **田字 2×2 区块二级加速**：`FTCommonTools/world-streaming` 在 CPU 端只把当前活跃 `2×2` 田字区块（如 `4 × 100m × 100m`）的 `InstanceDescriptor` 与其 `meshletOffset / meshletCount` 送入 GPU 活跃列表；离玩家很远的区块根本不消耗 GPU Compute 线程，同时享受 `100m` 整格原点漂移防止大世界 FP32 抖动。

---

## 3. 核心设计决策二：WebGPU 单次 `drawIndirect` 的软件 Meshlet 最佳实践

### 3.1 关键技术约束：避免“Compute 拷贝整块 IndexBuffer”与依赖未普及的 MDI
标准 WebGPU 规范中，单次 `drawIndirect` / `drawIndexedIndirect` 已全面稳定（Three.js `WebGPURenderer` 通过 `IndirectStorageBufferAttribute` + `geometry.setIndirect(buffer)` 原生支持），但原生 `multiDrawIndexedIndirect`（MDI）并非全平台默认核心特性。

因此实现 **1 DrawCall 绘制任意数量可见 Meshlet** 有两种路线对比：
- **路线 A（推荐 · 固定上限 Meshlet 实例化 + Compact Visible-ID 列表 + Vertex Pulling）**：
  - 每个 Meshlet 固定三角形上限 **`MAX_TRIS = 64`**（即固定 **`192` 个顶角槽位**，顶点上限 `64` 个；末尾不满 64 三角形的 Meshlet 补退化索引 `(0, 0, 0)`，GPU 光栅器会 0 代价自动丢弃退化三角形）。
  - Compute 剔除通过时，仅需写入 **1 个 `u32` 或 `vec2<u32>`**（`instanceId + meshletId`，仅 **8 字节**！）到紧凑 `visibleWorkList`，并对 `indirectArgs[1]`（即 `instanceCount`）做 `atomicAdd(1u)`！
  - 渲染时使用非索引 `drawIndirect` 参数 `[vertexCount = 192, instanceCount = visibleCount, firstVertex = 0, firstInstance = 0]`——**整个视野数万个可见 Meshlet 严格 1 次 `drawIndirect` 完成！**
  - 在 Vertex Shader 中通过 `instanceIndex` 查 `visibleWorkList[instanceIndex]` 得到 `(instanceId, meshletId)`，再用 `vertexIndex (0..191)` 从 `MeshletIndexBuffer` 与 `GlobalVertexBuffer` 拉取顶点（**Vertex Pulling**）。
  - **带宽优势**：相比在 Compute 中逐个拷贝 192 个索引到 `VisibleIndexBuffer`，每通过一个 Meshlet 只需写 **8 字节** 而非 `768 字节`（**显存写带宽直降 96 倍！**）。
- **路线 B（备选 · 索引流压缩 `drawIndexedIndirect`）**：
  - 若业务坚持不改写传统 Vertex Attribute 绑定，可在 Compute 中为可见 Meshlet 执行 `base = atomicAdd(indirectArgs.indexCount, m.indexCount)` 并循环拷贝索引至 `VisibleIndexBuffer`，再单次 `drawIndexedIndirect`。优点是兼容常规材质属性，缺点是无法直接在单次 Draw 内区分不同实例的动态变换矩阵（静态大地图尚可，动态物体/群怪极受限）。

**结论**：`FTEngine/gpu-driven-render/` 主推 **路线 A（Fixed-64-Tri Meshlet Instancing + Vertex Pulling + `drawIndirect`）**，统一兼顾静态场景、海量实例化 Prefab 与动态蒙皮群怪！

---

## 4. 16 字节对齐 GPU 缓冲区布局（对接 `FTCommonTools/data-memory`）

所有结构严格按 WGSL / `std140` 16 字节对齐，可直接通过 `FTCommonTools/data-memory/AlignedStructLayout.js` 零拷贝打包为 `Float32Array` / `Uint32Array`：

### 4.1 `MeshletDescriptor`（每 Meshlet 48 Bytes = 3 × `vec4`）
| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| `0..15` | `vec4<f32>` | `boundSphere` (`cx, cy, cz, radius`) | 模型局部空间包围球（静态精确球 / 角色保守膨胀球） |
| `16..31` | `vec4<f32>` | `coneAxisAndCutoff` (`ax, ay, az, cutoff`) | 背面法线锥主轴与 `cos(angle + π/2)` 阈值；动态蒙皮设为 `cutoff = 1.0` 自动跳过背面剔除 |
| `32..47` | `vec4<u32>` | `vertexOffset, indexOffset, triCount, flags` | 全局顶点池起始偏移、全局索引池起始偏移、有效三角形数（`<=64`）、材质/类型标志位 |

### 4.2 `InstanceDescriptor`（每场景物体/角色实例 80 Bytes = 5 × `vec4`）
| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| `0..63` | `mat4x4<f32>` | `worldMatrix` | 经 `world-streaming` 100m 整格漂移后的相机相对世界矩阵 |
| `64..79` | `vec4<u32>` | `meshletStart, meshletCount, materialOrAnimId, flags` | 该实例引用的资产 Meshlet 范围、材质/VAT 动画参数行号、可见性/动态标志位 |

### 4.3 `WorkItem`（展开后的活跃任务项，8 Bytes = `vec2<u32>`）与 `IndirectDrawArgs`（16 Bytes）
- `ActiveWorkList[i] = (instanceId, meshletId)`：由 CPU 随田字 2×2 区块增删增量维护（静态帧零更新！）。
- `IndirectDrawArgs = [vertexCount: 192, instanceCount: atomic<u32>, firstVertex: 0, firstInstance: 0]`，直接绑定 `new THREE.IndirectStorageBufferAttribute(argsArray, 4)` + `geometry.setIndirect(indirectAttr)`。

---

## 5. GPU 剔除 Compute Shader 三阶段算法（TSL / WGSL）

### 5.1 数学剔除判据

#### 1) 视锥体 6 平面球体剔除（Frustum Culling）
将 Meshlet 局部包围球 $(\mathbf{c}_{\text{local}}, r_{\text{local}})$ 通过所属实例 `worldMatrix` 变换至世界空间：
$$\mathbf{c}_w = (\mathbf{M}_{\text{world}} \cdot [\mathbf{c}_{\text{local}}, 1])_{xyz}, \qquad s_{\max} = \max\big(\|\mathbf{M}_0\|, \|\mathbf{M}_1\|, \|\mathbf{M}_2\|\big), \qquad r_w = r_{\text{local}} \cdot s_{\max} + r_{\text{animPad}}$$
对相机 `viewProjection` 提取并归一化的 6 个视锥内向平面 $\Pi_k = (\mathbf{n}_k, d_k)$：
$$\exists\, k \in \{0..5\},\quad \mathbf{n}_k \cdot \mathbf{c}_w + d_k < -r_w \implies \text{剔除（不可见）}$$

#### 2) 背面法线锥剔除（Backface Normal Cone Culling，静态网格专用）
一个 Meshlet 内所有三角形面法线 $\hat{\mathbf{n}}_j$ 包围在主轴 $\hat{\mathbf{a}}$、半顶角 $\theta$ 的圆锥内。记世界空间法线锥轴 $\hat{\mathbf{a}}_w = \operatorname{normalize}(\mathbf{M}_{3\times 3}\hat{\mathbf{a}})$，当相机位置 $\mathbf{E}$ 满足：
$$\operatorname{dot}\!\left(\operatorname{normalize}(\mathbf{c}_w - \mathbf{E}),\; \hat{\mathbf{a}}_w\right) \ge \text{cutoff} = \sin\theta$$
（且考虑球体半径补偿 $\frac{\mathbf{c}_w - \mathbf{E}}{\|\mathbf{c}_w - \mathbf{E}\|} \cdot \hat{\mathbf{a}}_w \ge \text{cutoff} + \frac{r_w}{\|\mathbf{c}_w - \mathbf{E}\|}$），则该 Meshlet 内 **100% 的三角形均背对相机**，直接跳过整块！典型废土建筑与地形可再砍掉 **35%~45%** 几何量。

#### 3) 两阶段 Hi-Z 遮挡剔除（Phase 2 进阶）
- 每帧渲染结束后，对深度缓冲做 `max-depth`（常规 Z）或 `min-depth`（Reversed-Z）2×2 下采样生成 Hi-Z Mip 金字塔（`512×256 → 256×128 → ... → 1×1`）；
- 下一帧 Compute 中将世界包围球投影到屏幕 NDC 矩形 `[minX, maxX] × [minY, maxY]` 与最近深度 $z_{\text{near}}$，选择刚好覆盖该矩形的 Mip 层 $\ell = \lceil \log_2(\max(\text{widthPx}, \text{heightPx})) \rceil$，采样 4 角 Hi-Z 深度取最远值 $z_{\text{hiz}}$：若 $z_{\text{near}} > z_{\text{hiz}}$ 则判定完全被前方建筑/山体遮挡！
- **防新露物体闪帧（Two-Phase Occlusion）**：Phase 1 先画上帧可见物体刷新深度，再构建本帧 Hi-Z 并重测上帧被遮挡物体补画，实现 **0 闪帧** 精确遮挡剔除。

### 5.2 TSL Compute 核心管线结构（概念代码）

```js
// Pass 0: 每帧清零 IndirectArgs.instanceCount
const resetIndirectCompute = Fn(() => {
  indirectArgsStorage.element(1).assign(uint(0));
})().compute(1);

// Pass 1: 每个 GPU 线程处理 1 个 (instanceId, meshletId) 工作项
const cullMeshletsCompute = Fn(() => {
  const workIdx = instanceIndex;
  If(workIdx.lessThan(activeWorkCountUniform), () => {
    const work = activeWorkStorage.element(workIdx); // uvec2(instanceId, meshletId)
    const inst = instanceStorage.element(work.x);
    const mlet = meshletStorage.element(work.y);

    // 1. 世界包围球变换 + 视锥 6 平面检测
    const worldCenter = inst.worldMatrix.mul(vec4(mlet.boundSphere.xyz, 1.0)).xyz;
    const worldRadius = mlet.boundSphere.w.mul(inst.maxScale).add(inst.animPad);
    const inFrustum = testSphereFrustum6(worldCenter, worldRadius, frustumPlanesUniform);

    // 2. 静态物体启用背面法线锥剔除（动态蒙皮 cutoff >= 1.0 自动跳过）
    const frontFacing = testBackfaceCone(worldCenter, worldRadius, mlet.coneAxisAndCutoff, cameraPosUniform);

    // 3. 可选 Hi-Z 遮挡剔除（Phase 2）
    const notOccluded = testHiZOcclusion(worldCenter, worldRadius, prevViewProjUniform, hiZTexture);

    If(inFrustum.and(frontFacing).and(notOccluded), () => {
      const writeSlot = atomicAdd(indirectArgsStorage.element(1), uint(1));
      visibleWorkStorage.element(writeSlot).assign(work);
    });
  });
})().compute(maxActiveWorkCount);
```

---

## 6. 核心讨论解答：角色是否也可以用 Meshlet 渲染？

**结论：完全可以，但必须按「角色数量与渲染职责」分层使用，才能收益最大化且不踩动画/材质坑！**

### 6.1 三类角色的分层渲染策略

| 角色类型 | 典型数量 | 是否推荐走 Meshlet GPU-Driven | 推荐渲染方案与原因 |
| --- | --- | --- | --- |
| **海量群怪 / 废土丧尸 / 巡逻士兵 / 远景 NPC** | `50 ~ 2,000+` | **强烈推荐（核心收益区！）** | **Meshlet + `FTCommonTools/anim-texture` GPU 骨骼纹理蒙皮**！每只怪的 Meshlet 在 Vertex Pulling 阶段顺手采样 `BoneTexture` 完成 4 骨蒙皮，全战场千只活体怪仅需 **1~2 次 `drawIndirect`**，且单只高模怪超出屏幕一半身体都能被 Meshlet 精准裁剪！ |
| **大型 Boss / 巨型机甲（如 71 骨机甲）** | `1 ~ 5` | **按面数可选（>5万面推荐）** | 若巨型机甲全身部件极精细、常只露半身在屏幕内，可用 Meshlet 裁剪屏幕外肢体；若仅 1~2 万面，常规 `SkinnedMesh` 即可，无须增加复杂度。 |
| **主角 & 镜头特写 NPC** | `1 ~ 4` | **不推荐强塞进场景大合批** | 主角常需独立 PBR 特效、近距相机半透明淡出（`characterOpacityHint`）、`BoneSpringPhysics` 实时物理披风、动态手心换装武器与专属高亮轮廓。保留独立 `SkinnedMesh` 仅多 `1~4` 个 DrawCall，换来极高的视觉与玩法自由度。 |

### 6.2 角色走 Meshlet 必须解决的 3 个关键工程细节
1. **动态蒙皮包围球保守膨胀（杜绝挥臂/翻滚裁切闪烁）**：
   - 角色骨骼做攻击、翻滚、爬梯动作时，手脚 Meshlet 会大幅偏离 T-Pose 静止包围球。
   - **解法**：离线构建角色 Meshlet 时，基于该 Meshlet 关联的最大骨骼权重运动包络（或直接采样 `souls-action-pack` 动画库全帧极值），计算安全膨胀半径 $r_{\text{conservative}} = r_{\text{bind}} + \Delta r_{\text{anim}}$；或者粗粒度给该角色实例统一加 `animPad`（例如 `+0.45m`）。保证 **绝不误剔除任何一个可见肢体**。
2. **动态蒙皮必须关闭背面法线锥剔除**：
   - 关节弯曲会让同一 Meshlet 内的局部三角面翻转朝向，静态预计算的 `coneAxisAndCutoff` 不再成立。
   - **解法**：角色 Meshlet 统一写入 `coneAxisAndCutoff.w = 1.0`（或通过 `flags` 置 `IS_SKINNED` 位），Compute Shader 自动跳过背面锥测试，仅执行保守包围球视锥 + Hi-Z 剔除。
3. **骨骼矩阵零 CPU 上传（完美复用 `FTCommonTools/anim-texture`）**：
   - 工作室已完工验收的 `FTCommonTools/anim-texture/BoneTextureCodec.js` 与 `AnimTexturePlayback.js` 已经把 50/71 骨关键帧矩阵烘焙进了 `DataTexture`！
   - 角色实例表只需每帧写入 `16 Bytes` 动画状态（`clipIndex, normalizedTime, blendClipIndex, blendWeight`），Vertex Pulling Shader 在拉取顶点 `skinIndex/skinWeight` 时直接采样骨骼纹理完成蒙皮，**CPU 端彻底免除 `Skeleton.update()` 与矩阵上传开销！**

---

## 7. 与工作室现有体系的协同（含透明物体 Alpha Blend 与 `BoxRender` 黄金联动）

### 7.1 透明物体（Alpha Blend）GPU-Driven 支持方案
不透明（`Opaque`）与镂空（`AlphaTest`）桶开启深度写入（`depthWrite = true`），天然免疫 `atomicAdd` 并行写入导致的乱序；而半透明物体（`AlphaBlend`）关闭深度写入，核心难题在于**顺序相关性（Order Dependence）**。本架构按三类透明需求提供标准分桶支持，全部维持 **1 次 `drawIndirect`**：

| 透明材质桶 | 典型物体 | 是否需要排序 | GPU-Driven 落地方案 |
| --- | --- | --- | --- |
| **`AlphaTest`（首期 Phase 1）** | 铁丝网、废土植被、破洞铁皮 | 不需要（开深度写） | 独立材质桶，Fragment 内 `alpha < cutoff` 丢弃，享受完整视锥 + Hi-Z 剔除 |
| **`Additive` 加色透明（Phase 1.5/2）** | 光束、激光、全息投影、火星 | **不需要**（加法满足交换律） | 独立 `AdditiveBucket` + `atomicAdd` 1 次 `drawIndirect`，读取不透明深度做遮挡，零额外成本 |
| **`AlphaBlend` 半透明（两种模式按需选）** | 玻璃窗、水面、护盾、半透塑料布、烟雾 | 视方案而定 | **方案 A（Meshlet 级 GPU 深度排序）**：剔除 Compute 写入 `(workItem, cameraDistKey)` → 轻量 GPU Bitonic/Radix Sort 降序排远→近（`<0.15ms`）→ 1 次 `drawIndirect` 真 AlphaBlend。<br>**方案 B（WBOIT 顺序无关透明 · 强烈推荐配合 `BoxRender`）**：保持 `atomicAdd` 零排序 1 次 `drawIndirect` 写入 `AccumRT(RGBA16F) + RevealRT(R8)`，在 `BoxPostEffects` 全屏阶段 1 条公式合成，多层交叉透明（烟雾穿玻璃/多重护盾）0 穿帮、0 闪烁！ |

> **关键收益**：无论方案 A 还是方案 B，透明 Meshlet 都能直接拿 **不透明 Pass 产出的精确深度 / Hi-Z** 做遮挡剔除——墙体背后看不见的窗户与特效 100% 在 GPU 阶段直接砍掉，绝不浪费像素填充率！

### 7.2 与 `FTEngine/box-render/`（`BoxLighting` / `BoxPostEffects`）的黄金管线联动
将 GPU-Driven 几何管线与已验收的 `FTEngine/box-render/` 深度整合，可让 **GPU-Driven 材质极度精简（零多光源循环）**，把海量局部光源与氛围全权交给屏幕空间 Box 体系：

```mermaid
flowchart LR
  P1["1. GPU-Driven 不透明 + AlphaTest\n(1~2 drawIndirect · 仅太阳主光+环境光)"] --> RT["SceneColor + SceneDepth RT"]
  RT --> P2["2. BoxRender / BoxLighting\n几十~百盏 3D 盒体积光 + 5-tap 深度法线重建"]
  RT --> HIZ["复用 SceneDepth 下采样\n生成下帧 Hi-Z 深度金字塔 (零额外几何 Pass)"]
  P2 --> P3["3. GPU-Driven 透明桶\n(AlphaBlend GPU排序 或 WBOIT / Additive)"]
  P3 --> P4["4. BoxRender / BoxPostEffects\n(WBOIT 合成 + 五合一屏幕后效)"]
```

### 7.3 与其余工作室底座的协同
1. **与 `FTEngine/prefab-assembly/` 无缝对接**：`PrefabRegistry` 注册资产时，可附带可选 `meshletData`；WebGPU 下自动向 `GpuDrivenSceneRenderer` 登记实例，WebGL2 下沿用现有 `InstancedMesh` / 回退构建，业务零感知。
2. **与 `FTCommonTools/world-streaming` 100m 整格漂移联动**：`applyOriginShift(dx, dz)` 只需对活跃 `InstanceDescriptor` 的平移列批量偏移（或直接传 `originShiftUniform` 给 GPU，零缓冲重写！）。
3. **工程红线保障**：纯数学 Meshlet 切分器、包围球/法线锥计算器、16B 缓冲区打包器与 CPU 参考剔除器全部 **零 DOM / 零 WebGPU 硬依赖**，可在 Node 下毫秒级执行完备的 `node --test` 数学一致性校验（验证 GPU 算法逻辑与 CPU 参考实现 100% 集合一致！）。

---

## 8. SWOT 工程评审与分期落地计划

- **S（优势）**：一套固定上限 64-Tri Meshlet + Vertex Pulling + `drawIndirect` 架构同时通吃静态大世界与千人同屏群怪，且完美复用工作室既有的 `world-streaming`、`data-memory`、`anim-texture` 与 `prefab-assembly`，WebGL2 自动无缝保底。
- **W（不足）**：Vertex Pulling 模式需要定制 TSL 材质顶点入口（标准 `MeshStandardMaterial` 无法直接读取任意 StorageBuffer 顶点池，需基于 Three.js `MeshStandardNodeMaterial` 的 `positionNode` / `normalNode` / `uvNode` 节点覆写）；材质差异极大时需按 Material Bucket 分桶（通常 2~4 个桶：不透明 PBR、AlphaTest 植被、动态蒙皮群怪）。
- **O（可复用机会）**：阴影贴图（Shadow Map Pass）可直接复用同一套 Compute 剔除器（换成太阳光正交视锥矩阵），用 1 次 `drawIndirect` 极速生成全场景实时阴影；后续还能无缝平滑升级到 Meshlet 级 LOD（Cluster DAG / 类 Nanite 简化）。
- **T（风险与应对）**：
  - **风险**：不同浏览器/显卡对 WebGPU `WebGPURenderer` 版本的 TSL API 存在细微差异；
  - **应对**：严格做好能力检测（`navigator.gpu` + `storageBuffer` + `indirect` 能力探针），任何异常自动无感回落至 WebGL2 保底路径，确保 SteamDeck 与低配核显 100% 稳健运行。

### 建议分期实施路线（待您拍板后开工）

| 阶段 | 目标模块与核心交付 | 验收指标 |
| --- | --- | --- |
| **Phase 1（MVP 闭环 · 建议首期）** | 新增 `FTEngine/gpu-driven-render/`：<br>1. 纯 JS 空间聚类 **Meshlet 切分器**（输出 64-Tri Meshlet + Ritter/Welzl 包围球 + 背面法线锥，支持离线 CLI 与运行时 Worker）；<br>2. 16B 对齐 **GPU 缓冲区打包器**（复用 `data-memory`）；<br>3. WebGPU **TSL Compute 剔除**（视锥 6 平面 + 背面法线锥 + `atomicAdd` 写 `IndirectStorageBufferAttribute`）+ `geometry.setIndirect()` Vertex Pulling 渲染；<br>4. **WebGL2 自动降级通道** + 零构建双轨对比验证页（支持切换 GPU-Driven / 常规渲染对比 DrawCall 与剔除率）。 | Node 单测校验 Meshlet 切分无漏面、CPU/GPU 剔除数学 100% 一致；10 万+ 三角面废土场景实测 **1 DrawCall**、视野外剔除率 `> 75%`、WebGL2 降级 0 报错。 |
| **Phase 2（遮挡剔除 + 田字联动）** | 1. **Hi-Z 深度金字塔下采样 Compute** + 两阶段防闪帧遮挡剔除；<br>2. 对接 `world-streaming` 田字 2×2 动态挂卸载与 `100m` 原点漂移；<br>3. `AssetDev` 资产管线支持离线导出 `.mlet.bin` Sidecar。 | 密集废土城巷中，墙后被遮挡建筑 Meshlet 剔除率额外提升 `40%~65%`，镜头快甩 0 闪帧。 |
| **Phase 3（群怪角色 GPU-Driven 扩展）** | 新增 `GpuDrivenSkinnedMeshletPass`：结合 `FTCommonTools/anim-texture` 骨骼纹理 + 保守膨胀包围球，实现千级动态群怪/NPC 单次 `drawIndirect` 渲染 + 太阳光阴影 Pass 复用。 | 同屏 `500~1,000` 活体动作角色维持 `60fps`、DrawCall `<= 4`，零肢体误裁闪烁。 |

---

## 9. 已确认决策与开工前最后确认

- **已确认全部拍板项（2026-12-08 · 已启动 Phase 1 开发）**：
  1. 预处理策略：**「资产级离线预切 `.mlet.bin` + 场景级动态实例化 + 运行时 Worker/IndexedDB 兜底」**；
  2. 分期推进：**Phase 1 → Phase 2 → Phase 3**；
  3. 首期（Phase 1）聚焦 **不透明 PBR + AlphaTest**，并将海量局部光源与屏幕后效交由 `FTEngine/box-render/` 统一处理；
  4. 透明策略：**默认 WBOIT（`AccumRT RGBA16F + RevealRT R8`，零排序直连 `BoxPostEffects`，特效密集场景极高效）**，并在材质分桶与描述符协议中 **预留标准排序 `ALPHA_BLEND_SORTED` 与 `ADDITIVE`** 以备强不透明玻璃等特例按需启用。

# FTEngine 渲染引擎完整分层架构图谱（v0.9.4.0）

> 架构总纲：**「架构 + 独立零件 + 工具/接口串联成数据流」**  
> 仓库分工：**`FTEngine/foundation/*` = L0 引擎运行时基础内核（零 Three.js / 零 DOM / 16 模块同仓版本锁死）**；**`FTCommonTools` = 工作室离线工具链（烘焙/资产管线/MCP/QA/同步发布，原运行期路径保留 1 行薄转发壳实现 0 破坏平滑过渡）**。

---

## 一、全链路 6 层单向数据流图谱

```mermaid
flowchart TD
  L0["L0 契约与资源池\nVmWgslCommon(SSOT) · RenderTargetGenerationPool\nMaterialArrayRegistry · RenderPipelineContracts"]
  L1["L1 资产编解码与显存页池\nFtvmBinaryFormat · Rust/JS ClusterDagBaker\nClusterBvh8Builder · GpuPagePool(Range 206)"]
  L2["L2 场景数据源与空间索引\nExplicitSceneSource · ProceduralContinentSource\nISpatialCuller(FlatBVH / Hash3D / CullingGroup / Hybrid)"]
  L3["L3 GPU 多级可见性剔除\nChunkCull → InstanceCull → Bvh8Traverse → DagClusterCull\nTwo-Phase Hi-Z Pyramid"]
  L4["L4 纯几何光栅与阴影\nHwVisBuffer(4B/px r32uint) · SwSoftRaster(32-bit Atomic)\n3-Cascade Texel-Snapped CSM · WebGL2 CDLOD/VDM"]
  L5["L5 材质分拣与光照着色\n8×8 Tile Compute FT_PBR(Standard/Aniso/Charlie/ThinFilm/4S)\nFar Impostor · Power 3/5/9-Tap Shadow · Debug Views"]
  L6["L6 后处理、超分与上屏\nFT-TSR 时域超分 → FT-FrameGen ×2 → Linear Half-Pixel AA→Gamma(UI)→Backbuffer"]
  GOV["独立闭环调速器\nFrameBudgetGovernor(纯函数 · seq门控 · 0振荡)"]

  L0 --> L1 --> L2 --> L3 --> L4 --> L5 --> L6
  L6 -. "新鲜 Readback 包" .-> GOV
  GOV -. "effErrorPx" .-> L3
```

---

## 二、权威主力模块 vs 历史兼容层边界清册

> **铁律**：新功能与游戏接入一律使用**权威主力入口**；历史 `rendering/meshlet/*` 仅作老项目与历史单测兼容保留，不再在其上堆砌新逻辑。

| 层次 | 权威主力模块（新项目/引擎主干唯一选用） | 职责边界（只做一件小事） |
|---|---|---|
| **L0 契约/编排** | `FTEngine/foundation/virtual-mesh/VmWgslCommon.js` | 全管线 WGSL 结构体、Hi-Z、LOD 误差、线性 Debug 配色、命名偏移 SSOT |
| **L0 契约/编排** | `FTEngine/foundation/virtual-mesh/RenderTargetGenerationPool.js` | 单调版本号管理 VisBuffer/Depth 生命周期，杜绝 4K 切换漏绑 |
| **L0 契约/编排** | `FTEngine/foundation/virtual-mesh/MaterialArrayRegistry.js` | 材质表与 Albedo/ORM/Normal 三套 `Texture2DArray` 1:1 强校验 + 图例 SSOT |
| **L0 契约/编排** | `FTEngine/foundation/virtual-mesh/VirtualMeshRenderGraph.js` | L3→L6 显式单向流编排器，支持单 Pass 开关归因与逆序 0 泄漏释放 |
| **L0 契约/编排** | `FTEngine/rendering/pipeline/RenderPipelineContracts.js` | 引擎级 4 大契约与注册表（`IRenderPass / ISpatialCuller / IRenderTrack / MaterialRegistry`） |
| **L1 资产/页池** | `FTEngine/foundation/virtual-mesh/FtvmBinaryFormat.js` + `WebGpuVirtualMeshPagePool.js` + 离线 `FTCommonTools/virtual-mesh/baker-rs/` | 离线 18 级 Rust Cluster DAG 烘焙 + 固定显存 Demand-Paged HTTP 206 流式页池 |
| **L2 空间/场景源** | `FTEngine/foundation/spatial-index/SpatialCullerRegistry.js` + `BoundingSphereCullingGroup.js` | `ISpatialCuller` 统一空间剔除工具（`flat_bvh / hash_3d_space / culling_group / hybrid_scene`） |
| **L2 空间/场景源** | `FTEngine/foundation/virtual-mesh/ProceduralContinentSource.js` | 1B~100B 程序化大陆展开源（彻底脱离通用剔除器） |
| **L3~L6 WebGPU 轨** | `FTEngine/foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js` | 薄装配壳，串联 L3~L6 全部独立零件，对外提供统一 WebGPU 渲染能力 |
| **L3~L6 WebGL2 轨** | `FTEngine/rendering/terrain/ThreeCdlodTerrainAndVdmRenderer.js` + `SceneRenderTrackDispatcher.js` | 纯 WebGL2 2-DC CDLOD 地形 + VDM 植被 + FT-Instance 保底轨 |
| **引擎总入口** | `FTEngine/rendering/pipeline/FtUnifiedSceneRenderer.js` | 游戏项目一键接入：CPU 可插拔空间剔除 → WebGPU VirtualMesh / WebGL2 保底轨 |
| **历史兼容层** | `FTEngine/rendering/meshlet/*`（除 `SoftwareOccluderRasterizer.js` 与 `FtNaniteWgslRegistry.js`） | **仅作历史 Demo 与回归单测兼容保留**，新需求一律走 `@ft/engine/foundation/virtual-mesh` 与 `pipeline/FtUnifiedSceneRenderer` |

---

## 三、标准插件扩展方法（零侵入接入新算法）

### 1. 扩展空间剔除工具（`ISpatialCuller`）
```js
import { registerSpatialCuller, createSpatialCuller } from 'ft-engine/rendering/pipeline';

registerSpatialCuller('my_octree', (opts) => ({
  name: 'my_octree',
  getCapabilities: () => ({ dynamicUpdate: true, distanceBands: false, stateEvents: false, exactAabb: true, originShift: true }),
  setItems(items) { /* ... */ return items.length; },
  updateItem(id, x, y, z, r) {},
  removeItem(id) { return false; },
  applyOriginShift(dx, dy, dz) {},
  queryFrustum(planes24, camPos3) { return { ids: [], count: 0, stats: { backend: 'my_octree', tested: 0, visible: 0 } }; },
  querySphere(center3, radius) { return { ids: [], count: 0, stats: { backend: 'my_octree', tested: 0, visible: 0 } }; },
  dispose() {},
}));

// 在 FtUnifiedSceneRenderer 中一键热切换：
unifiedRenderer.switchCuller('my_octree', {}, sceneItems);
```

### 2. 扩展渲染通道（`IRenderPass`）与一键 A/B 性能归因
```js
import { createRenderGraphScheduler, RENDER_GRAPH_STAGES } from 'ft-engine/rendering/pipeline';

const graph = createRenderGraphScheduler();
graph.addPass({ name: 'water_refraction', stage: RENDER_GRAPH_STAGES.TRANSPARENT, execute(ctx) { /* 读 DepthRT 写 HdrRT */ } });
graph.setPassEnabled('water_refraction', false); // 一键关闭测出精确 GPU 耗时差
```

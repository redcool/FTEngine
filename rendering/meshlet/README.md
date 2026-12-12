# FTEngine / gpu-driven-render

WebGPU GPU-Driven（软件 Meshlet 管线 + TSL/WGSL Compute 剔除 + Hi-Z 两阶段防闪帧 + 群怪 `anim-texture` 蒙皮 + `drawIndirect`）与 WebGL2 自动降级双轨渲染构件（**Phase 1 + Phase 2 + Phase 3 完整版**）。

## 核心特性

1. **Phase 1 — 资产级预切 + 场景级动态实例化 + Compute 精剔 + 单次 `drawIndirect`**：
   - `MeshletBuilder.js`：纯 JS 3D 莫顿码空间聚类切分器（64-Tri / `192` 顶角槽位 + Ritter 包围球 + 背面法线锥）；
   - `GpuDrivenContracts.js`：`.mlet.bin`（魔数 `FTML`）资产级离线预切二进制编解码与严格 16B 对齐布局；
   - `GpuDrivenSceneBufferPool.js`：原生对接 `FTCommonTools/world-streaming` 田字 2×2 活跃区块过滤（`setActiveCells`）与 `100m` 原点漂移（`applyOriginShift`）；
   - `GpuDrivenShadersAndTSL.js`：完整 WGSL `ResetIndirectCompute` / `CullMeshletsCompute`（`atomicAdd`） / `Vertex Pulling`（Opaque PBR / AlphaTest / 默认 WBOIT）与 Three.js `IndirectStorageBufferAttribute` + `geometry.setIndirect()` 装配器。
2. **Phase 2 — Hi-Z 深度金字塔两阶段零闪帧遮挡剔除 + `BoxRender` 协同 + 异步 Worker 缓存**：
   - `HiZOcclusionPyramid.js`：2×2 保守 `max-depth` Hi-Z 金字塔、屏幕投影自适应 Mip 查询、`TwoPhaseOcclusionTracker`（遮挡移开同帧补画 0 闪帧）、WGSL Hi-Z 下采样 Compute 与 WGSL/GLSL 300 es WBOIT 全屏合成着色器（直连 `FTEngine/box-render/` `BoxLighting` + `BoxPostEffects`）；
   - `MeshletWorkerBridge.js`：FNV-1a 确定性几何哈希缓存 + 异步切片桥接（二次加载 0ms 瞬开）。
3. **Phase 3 — 千人群怪/NPC 蒙皮 Meshlet + 太阳光阴影 Pass 复用**：
   - `SkinnedMeshletCrowdPass.js`：100% 比特对齐 `FTCommonTools/anim-texture/BoneTextureCodec.js`（每骨 3 RGBA 纹素 = `3×4` 矩阵），每角色仅 `16B` 动画状态、保守膨胀包围球（强制跳过背面法线锥防挥臂误剔），同一套缓冲驱动 **主渲染 1 次 `drawIndirect` + 太阳光阴影 1 次 `drawIndirect`**！
4. **WebGL2 / SteamDeck 无缝降级**：无 WebGPU 环境自动切换 `webgl2` 轨道，业务零分叉。

## 快速验证

```powershell
# 运行 GPU-Driven 全量纯逻辑与契约单测
node --test .\gpu-driven-render\GpuDrivenRender.test.mjs

# 启动零构建浏览器双轨验证页（支持 WebGPU 原生 Compute+drawIndirect 与 WebGL2 无缝降级对比）
node .\examples\dev-server.mjs
# 访问：http://127.0.0.1:4181/examples/gpu-driven-meshlet-demo.html
```

详细架构设计参见：`../../../SimpleFileBrain/EngineDev/rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md`。

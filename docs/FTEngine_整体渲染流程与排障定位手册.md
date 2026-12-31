# FTEngine 整体渲染流程与排障定位手册（v0.20.x）

> **同步版本**：`FTEngine v0.20.x`（已升级 SFC 14 阶段 + `RenderQueue 1000~5000` + 默认 WBOIT、`32×18×24` 3D Clustered WebGPU 光照、4 平行光全阴影 + `4096²` 自适应 Shadow Atlas、`FTWater 2.1`、`FT-SRPBatcher` Bindless 材质池与 `FtRenderCameraStack`；完整路线见 [docs/plan/ROADMAP.md](./plan/ROADMAP.md)）  
> **用途**：固化 FTEngine **WebGPU 四轨单靶合流管线** 与 **WebGL2 双轨保底管线** 的端到端数据流图谱、每阶段输入/输出靶点与 GPU 耗时基线，并提供**「画面异常 → 节点开关/视效模式 → 根因源码」** 10 秒快查定位表。

---

## 一、核心架构铁律：单一靶点数据流

FTEngine 严守 **「零件零耦合 + 接口串联成流 + 全轨合写单靶」** 架构原则：
- **四大几何轨**（`FT-VM` / `FT-Instance` / `FT-StaticBatch` / `FT-SingleObject`）不各自开独立 RT，而是严格按阶段序汇入同一套渲染目标：
  1. **共享 32-bit Reversed-Z 深度靶**（`depth32float` + 合流 `mergedDepthTex: r32float`）
  2. **共享屏幕阴影图**（`ssShadowTex`: PCSS + GTAO 接触阴影合流掩码）
  3. **共享 Linear HDR A/B Ping-Pong 靶**（`rgba16float`，防跨像素采样读写冲突闪烁）
  4. **Gamma / UI 靶**（`rgba8unorm`，供 UI 与 Gamma 空间特效叠加）→ **Device Backbuffer Blit**

---

## 二、WebGPU 主力渲染流程全景图（RenderGraph 阶段序 `L3 → L6`）

```mermaid
flowchart TD
  S0["Stage L0/L1 · CPU 宏观粗剔除 & 流式页调度<br/>UnifiedSceneSpatialIndex / FlatBVH / Hash3D<br/>VmStreamingScheduler (速度预测预取 + Range206合并 + 字节/热控)"]

  subgraph L3["Stage L3 · 三级 GPU 剔除 (stage=30)"]
    C1["Pass -1/0 · Chunk 视锥 + Prev-Hi-Z 剔除<br/>WebGpuVirtualMeshChunkCull.js"]
    C2["Pass 0.5 · 8 叉 Cluster-Group BVH 遍历<br/>VirtualMeshClusterBvh.js"]
    C3["Pass 1 · DAG 屏幕误差 τ + HW/SW/Impostor 分流<br/>VirtualMeshWgslShaders.js"]
    C4["GPU-Driven Instance 剔除 (50K+ 实例 -> 3 级 LOD Indirect)<br/>WebGpuInstanceCuller.js"]
    C1 --> C2 --> C3
  end

  subgraph L4["Stage L4 · 光栅化、合靶深度与阴影 (stage=40~48)"]
    R1["HW VisBuffer (r32uint 4B/px) + Reversed-Z Depth (depth32float)"]
    R2["SW Compute 软光栅 (亚像素微簇 atomicMax -> swVisBuf + swDepthBuf)<br/>WebGpuVirtualMeshSwRaster.js"]
    R3["Phase 2 保守 Hi-Z 重测与零闪帧补绘<br/>WebGpuHiZPyramid.js"]
    R4["四轨合靶 Depth Prepass (FT-Instance / StaticBatch 1-DC / SingleObject)<br/>WebGpuUnifiedHybridPass.js"]
    R5["3-Cascade CSM (动静分离缓存 + 分帧刷新) + Min-Mip 金字塔<br/>WebGpuVirtualMeshCsm.js + WebGpuCsmMinMipPass.js"]
    R6["8x8 Tile 合流深度 (mergedDepthTex) + 256灯/60盏Tile 剔除<br/>WebGpuTileLightCuller.js"]
    R7["半分辨率 GTAO + 4-Step 接触阴影<br/>WebGpuScreenSpaceGtaoPass.js"]
    R8["[独立可选节点] 3级 Clipmap DDGI 探针分帧更新<br/>ClipmapDdgiSystem.js"]
    R9["全屏屏幕阴影图合成 (Min-Mip PCSS + 接触阴影 + 双边滤波)<br/>WebGpuScreenSpaceShadowPass.js"]
    R1 --> R2 --> R3 --> R4 --> R6
    R5 --> R9
    R6 --> R7 --> R9
    R6 --> R8
  end

  subgraph L5["Stage L5 · 延迟/前向同靶 HDR 着色与透明水体 (stage=50~58)"]
    P1["[可选] 8x8 Tile 5模型材质分桶 (Material Binning)<br/>WebGpuTileMaterialBinner.js"]
    P2["8x8 Tile FT_PBR Resolve (HW+SW合流 / 2x2 Quad Specular AA / PBR1五模型+多散射 / SH+DDGI)<br/>WebGpuTileMaterialResolve.js"]
    P3["四轨混合不透明 PBR 着色 (共享 RZ Depth / ssShadow / Linear HDR)<br/>WebGpuUnifiedHybridPass.js"]
    P4["极远距 8x8 半球八面体 64视角 3D Impostor (含 90° 天顶立体屋顶)<br/>WebGpuVirtualMeshImpostorPass.js"]
    P5["软岸边真折射水体 (读 mergedDepth + hdrA -> 写 hdrB -> Swap Ping-Pong)<br/>WebGpuVirtualMeshWaterPass.js"]
    P6["[独立可开关后处理] 4级 SSRC 辐射级联 / SSGI (备用/实验·留档)<br/>WebGpuRadianceCascadesPass.js + WebGpuSsgiPostPass.js"]
    P7["[独立简洁 1-Bounce GI 试验] ColorMipmap 法线 3-Tap 锥采一次漫射反弹 (默认关 · 一键 A/B 切换)<br/>ColorMipmapDynamicGi.js"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
  end

  subgraph L6["Stage L6 · 超分、帧生成、色调映射与上屏 (stage=60~65)"]
    O1["[可选] FT-TSR 时域超分 (Halton抖动 + 解析重投影 + 静态锁定)<br/>WebGpuFtTsrPass.js"]
    O2["[可选] FT-FrameGen x2 帧生成<br/>WebGpuFtFrameGenPass.js"]
    O3["Linear HDR -> ACES + 逐纹素 Karis 抗锯齿 -> Gamma/UI 靶 (rgba8unorm)<br/>WebGpuHdrGammaBlitPass.js"]
    O4["Gamma/UI 叠加 (onGammaOverlay) -> Device Backbuffer Blit"]
    O1 --> O2 --> O3 --> O4
  end

  S0 --> L3 --> L4 --> L5 --> L6
```

---

## 三、WebGPU 逐 Pass 规格与耗时基线表（1080p ~ 4K 参考）

| 阶段 | RenderGraph Pass 名 | 核心源码路径 | 输入资源 | 输出目标 | 典型 GPU 耗时 |
| :--- | :--- | :--- | :--- | :--- | :---: |
| `30` | `l3_chunk_bvh_dag_cull` | `foundation/virtual-mesh/WebGpuVirtualMeshChunkCull.js` + `VirtualMeshClusterBvh.js` | `chunks`, `bvh8`, `instances`, `prevHiZ` | `visibleDrawsGpu`, `cullFeedbackGpu` | `0.15 ~ 0.35 ms` |
| `40` | `l4_hw_sw_hiz_raster` | `WebGpuVirtualMeshRenderer.js` + `WebGpuVirtualMeshSwRaster.js` + `WebGpuUnifiedHybridPass.js` | `visibleDrawsGpu`, `pagePool`, `instCuller` | `hwVisTex(r32uint)`, `swVisBuf`, `depth32float`, `hiZ` | `0.40 ~ 0.85 ms` |
| `45` | `l4_csm_shadow` | `foundation/virtual-mesh/WebGpuVirtualMeshCsm.js` | `instances`, `clusters`, `pagePool` | `csmTex(depth32float×3)`（静置缓存命中跳过 `0 ms`） | `0.00 ~ 0.45 ms` |
| `45.5` | `l4_csm_min_mip` | `foundation/virtual-mesh/WebGpuCsmMinMipPass.js` | `csmTex` | `csmMinMipTex(r32float×3)` | `0.03 ms` |
| `46` | `l5_tile_depth_lights` | `foundation/virtual-mesh/WebGpuTileLightCuller.js` | `depth32float`, `swDepthBuf`, `lightsTex` | `mergedDepthTex(r32float)`, `tileLightTex(60灯/Tile)` | `0.08 ~ 0.15 ms` |
| `47` | `l5_ss_gtao_contact` | `foundation/virtual-mesh/WebGpuScreenSpaceGtaoPass.js` | `depth32float`, `swDepthBuf` | `ssAoContactTex(半分辨率 RG)` | `0.10 ~ 0.18 ms` |
| `47.5` | `l5_clipmap_ddgi_update` *(可选独立节点)* | `foundation/dynamic-gi/ClipmapDdgiSystem.js` | `prevIrrAtlas`, 太阳/环境参数 | `irrAtlas(rgba16float×3)`, `depthAtlas(rgba16float×3)` | `0.08 ~ 0.15 ms` |
| `48` | `l5_ss_shadow_mask` | `foundation/virtual-mesh/WebGpuScreenSpaceShadowPass.js` | `mergedDepthTex`, `csmTex`, `csmMinMipTex`, `ssAoContactTex` | `ssShadowTex`（屏幕阴影快捷靶） | `0.12 ~ 0.25 ms` |
| `50` | `l5_tile_pbr_resolve` | `foundation/virtual-mesh/WebGpuTileMaterialResolve.js` | `hwVisTex`, `swVisBuf`, `ssShadowTex`, `tileLightTex`, `3×PBR Array` | `hdrA(rgba16float)` | `0.25 ~ 0.60 ms` |
| `55` | `l5_far_impostor` + Hybrid Shade | `WebGpuUnifiedHybridPass.js` + `WebGpuVirtualMeshImpostorPass.js` | `hdrA`, `depth32float`, `ssShadowTex`, `8×8 Oct Atlas` | `hdrA(rgba16float)` | `0.10 ~ 0.25 ms` |
| `57` | `l5_water_transparent` | `foundation/virtual-mesh/WebGpuVirtualMeshWaterPass.js` | `hdrA`, `mergedDepthTex`, `ssShadowTex` | `hdrB` → Swap Ping-Pong | `0.08 ~ 0.18 ms` |
| `58` | `l5_ssgi_post` *(默认关 · 备用/实验留档)* | `foundation/dynamic-gi/WebGpuSsgiPostPass.js` | `colorPyramidTex`, `mergedDepthTex` | `hdrDst` → Swap Ping-Pong | `0.20 ~ 0.35 ms` |
| `58.5` | `l5_ssrc_gi` *(默认关 · 4级辐射级联)* | `foundation/dynamic-gi/WebGpuRadianceCascadesPass.js` | `hdrSrc`, `mergedDepthTex`（2张级联图集乒乓） | `hdrDst` → Swap Ping-Pong（支持 Box 遮罩） | `0.25 ~ 0.45 ms` |
| `58.8` | `l5_color_mipmap_gi` *(默认关 · 简洁 1-Bounce 漫射反弹试验，一键 A/B 切换)* | `foundation/dynamic-gi/ColorMipmapDynamicGi.js` | 共享 6 级 `ColorPyramid` Mip 2.5/3.5/4.5 + 法线 3-Tap 锥采 | `hdrDst` → Swap Ping-Pong（0 噪点 0 拖影） | `0.03 ~ 0.06 ms` |
| `58.9` | `l5_box_decals` *(可选 · 1-DC 实例化贴花)* | `foundation/decals/WebGpuBoxDecalAndSeamSystem.js` | `mergedDepthTex`, `decalAtlasTex` | 直接 Blend 合写 `hdrA`（0 额外全屏 RT） | `0.04 ~ 0.10 ms` |
| `59.0` | `l5_atmo_sky_froxel` *(物理大气 LUT + 可选 Froxel)* | `foundation/atmosphere/AtmosphericSkyLutSystem.js` | 太阳高度/浑浊度 + `invViewProj` | `skyLut(192×108)` + 可选 `froxel(80×45×32)` | `0.04 ~ 0.16 ms` |
| `59.2` | `l5_reflections` *(平面 SSPR / 备选 Hi-Z SSR)* | `rendering/reflections/SsprPlanarReflectionPass.js` + `foundation/reflections/WebGpuHiZSsrPass.js` | `hdrSrc`, `mergedDepthTex` | 平面 `atomicMin` 反射 / 多角度 SSR + Box 探针回退 | `0.12 ~ 0.30 ms` |
| `59.5` | `l5_simple_bloom_dof` *(备选 PowerPost 轻量后效)* | `foundation/post-process/WebGpuSimplePostPasses.js` | `hdrSrc`, `mergedDepthTex` | 1/4-Res SimpleBloom 显式求和 / 4~8-Tap SimpleDoF | `0.08 ~ 0.18 ms` |
| `60` | `l6_tsr_framegen_blit` | `WebGpuFtTsrPass.js` + `WebGpuHdrGammaBlitPass.js` | `hdrSrc`, `depth32float` | `gammaTex(rgba8unorm)` → `Backbuffer` | `0.10 ~ 0.25 ms` |

- **全引擎画质与防卡顿配套**：[`FtQualitySettings`](../foundation/quality-settings/FtQualitySettings.js)（对标 Unity `QualitySettings`，5 档一键统筹 WebGPU/WebGL2 全参数）+ [`StartupPsoPrewarmQueue`](../foundation/pso-prewarm/StartupPsoPrewarmQueue.js)（启动期异步 PSO 预热队列，消灭首帧编译掉帧）+ `FTCommonTools/ktx2-pipeline/pack-ktx2.mjs`（全自动 KTX2 BC7/ASTC 压图）。

---

## 四、WebGL2 保底渲染流程（移动端 / SteamDeck / 无 WebGPU 环境）

```mermaid
flowchart LR
  W1["CPU 空间索引<br/>FlatBVH / Hash3D / CullingGroup"] --> W2["CPU 128x64 软光栅 Hi-Z<br/>SoftwareOccluderRasterizer.js"]
  W2 --> W3["SceneRenderTrackDispatcher 四轨分发<br/>CDLOD 1-DC 地形 / VDM 1-DC 生态<br/>FT-Instance / FT-StaticBatch 64m / SingleObject"]
  W3 --> W4["6 变体零宏 FT_PBR (0-discard 保 Early-Z)<br/>SH16 漫射 + 双份 PMREM 镜面<br/>Bounds-Based CSM + Power 3/5-Tap"]
  W4 --> W5["FT_Water 真折射 / FT_Fur WBOIT<br/>ThreePostProcessComposer (MSAA4x 旁路 FXAA)<br/>Linear HDR -> ACES -> Gamma"]
```

- **跨平台着色器同源链路**：[`FT Shader Compiler`](../foundation/ft-shader-compiler/FtShaderCompiler.js) 接受统一 `FT Shader Schema` → 编译规范 `WGSL` → 离线调用 Rust `Naga`（`FTCommonTools/ft-shader-compiler/ft-shader-compile.mjs`）输出 `GLSL 300 es` / `HLSL` / `MSL`（无 Rust 时零依赖内置转译回退）。

---

## 五、画面异常 10 秒排障定位速查表

遇到任何画面瑕疵或掉帧，按下面 4 列直接定位到对应 Pass 与源码文件：

| 画面异常现象 | 第一时间切换的 `viewMode` / 开关 | 锁定所属管线节点 | 优先排查文件 |
| :--- | :--- | :--- | :--- |
| **物体边缘/整块闪现、消失或穿地破面** | 关 `Hi-Z`；切 `viewMode=6`（HW绿/SW洋红/远牌青） | `l3_chunk_bvh_dag_cull` / `l4_hw_sw_hiz_raster` | `WebGpuHiZPyramid.js` / `WebGpuVirtualMeshSwRaster.js` |
| **高空俯视远处建筑压成纸片** | 拉小 `impostorDist`，切 `90° 天顶俯视` | `l5_far_impostor` | `WebGpuVirtualMeshImpostorPass.js`（确认 8×8 八面体 `octGrid=8`） |
| **阴影边缘闪烁、屏幕边缘截断、中远景发淡漏光** | 切 `viewMode=4`（CSM级联）与 `viewMode=14`（屏幕阴影图）；关 `csmStaticCache` | `l4_csm_shadow` / `l5_ss_shadow_mask` | `WebGpuVirtualMeshCsm.js` / `WebGpuScreenSpaceShadowPass.js` / `ThreePowerShadowFilterPatch.js` |
| **1080p/1440p 高光金属闪烁或 AA 亮块变大** | 切 `viewMode=3`（法线）与 `viewMode=11`（粗糙度）；切换 `Half-Pixel AA / TSR` | `l5_tile_pbr_resolve` / `l6_tsr_framegen_blit` | `WebGpuTileMaterialResolve.js`（2×2 Quad Specular AA） / `WebGpuHdrGammaBlitPass.js` |
| **贴图糊、错位、UV 扭曲或全黑** | 依次切 `viewMode=5(UV棋盘)` → `8(Albedo)` → `9(Normal)` → `10(Metal)` → `11(Rough)` | 烘焙/上传阶段 / `l5_tile_pbr_resolve` | `FtvmBinaryFormat.js` / `VirtualMeshPbrTextureArrayBuilder.js` |
| **多盏动态光源后出现 8×8 彩色块化** | 开关动态光源；检查灯数是否 `>60/Tile` | `l5_tile_depth_lights` | `WebGpuTileLightCuller.js`（256-bit 掩码 + u8×4 打包） |
| **水面硬切、折射前景重影、整屏闪烁** | 开关水体折射；检查是否漏调 `swapHdrPingPong()` | `l5_water_transparent` | `WebGpuVirtualMeshWaterPass.js` / `WebGpuHdrGammaBlitPass.js` |
| **四轨之间前后遮挡穿帮或静态建筑隐藏不生效** | 切 `viewMode=6`（四轨热力图）；检查 `indicesDirty` | `l4_hw_sw_hiz_raster` / `l5_far_impostor` | `WebGpuUnifiedHybridPass.js` / `ThreeFtInstanceAdapter.js` |
| **动态 GI 薄墙漏光或亮度跳变** | 开关 `l5_clipmap_ddgi_update` 与 `l5_ssgi_post`；切换 `blendMode` | `l5_clipmap_ddgi_update` / `l5_ssgi_post` | `ClipmapDdgiSystem.js` / `WebGpuSsgiPostPass.js` |
| **GPU 帧率突然腰斩（CPU 不高）** | 打开 GPU Timestamp 分阶段耗时；用 `setPassEnabled(name, false)` 二分定位 | 按 `getPassSummary()` 逐 Pass 二分 | `WebGpuTimestampProfiler.js` / `VirtualMeshRenderGraph.js` |

---

## 7. SFC 数据驱动渲染调度架构（`foundation/render-pipeline/`）

借鉴 Unity SRP `SRPRenderFeatureControl`（SFC）设计理念，FTEngine 已将高层渲染流程抽象为**极轻、数据驱动的有序 Pass 列表**，同一套调度器无缝驱动 WebGPU 与 WebGL2：

| 核心组件 | 职责说明 | 关键 API / 文件 |
| :--- | :--- | :--- |
| **`FtRenderPipelineControl`** | 整帧唯一主调度器（已完全接管 `VirtualMeshRenderGraph`）：每帧顺序遍历 JSON Pass 列表，支持 `onBeforeFrame` / `onAfterFrame` / `onBeforePass` / `onAfterPass` / `addPassHook(passId)` 项目回调钩子、动态重排、分帧、首帧诊断与单步断点 | `loadPipelineRecipe` / `moveFeature` / `insertFeatureBefore` / `addPassHook` / `setFeatureInterrupt` / `getStartupReport` |
| **`createFtGraphicsBootstrap`** | 游戏项目 1 行极简启动门面（已由根入口 `FTEngine/index.js` 直接导出）：一键装配 JSON 配置中心 + 5 档画质 + SFC 管线与回调钩子 | `FTEngine/index.js` → `createFtGraphicsBootstrap({ backend, device, recipe, callbacks, passHooks })` |
| **`FtRenderTargetBlackboard`** | 全管线命名 RT 与共享资源黑板（Unity 规范全称：`_CameraColorAttachmentA/B` / `_CameraColorTexture` / `_CameraDepthAttachment` / `_CameraDepthTexture` / `_MainLightShadowmapTexture` / `_ScreenSpaceShadowmapTexture`），内建 HDR A/B 自动乒乓与分辨率自适应重建 | `declareTarget` / `setExternalTarget` / `bindExternalHdrPingPong` / `swapHdr` |
| **`FtCommandBuffer`** | 轻量双端命令编码封装，对上层 Pass 屏蔽底层 WebGPU/WebGL2 录制细节，自动统计 DrawCall / Dispatch / Blit | `setRenderTarget` / `dispatchCompute` / `drawInstanced` / `blitToTarget` |
| **`FtBuiltinSfcPasses`** | 内置 5 类标准 Pass：`create_render_target`、`set_render_target`、**`draw_objects`**（按 JSON `renderTrack` 选轨 `ft_vm / ft_instance / ft_static_batch / ft_single_object`）、`blit_to_target`（含 `isBlitOnce` 与 HDR 乒乓）、`custom_callback` | `registerBuiltinSfcPasses` / `default-pipeline.json` |
| **`WebGpuAtmosphereCompositePass`** | 物理大气 `192×108` Sky-View LUT 天空实景合成 + `80×45×32` 3D Froxel 体积雾叠加（0 Storage Buffer、复用 `ShaderLibrary`） | `foundation/atmosphere/WebGpuAtmosphereCompositePass.js` |
| **`WebGpuSoftParticlesPass`** | 1-DC GPU 软粒子（峡谷风沙/火星）：0 Storage Buffer、0-discard、读 `_CameraDepthTexture` 软深度羽化 + `_ScreenSpaceShadowmapTexture` 接收阴影，默认关闭 0 显存 | `foundation/post-process/WebGpuSoftParticlesPass.js` |
| **`FtPassProfilerOverlay (F9)`** | 全帧 SFC 管线瀑布条与交互调度浮层：按 **`F9`** 查看逐 Pass **真硬件 GPU ms + CPU ms**，行内一键热开关、打单步 **`interrupt` 断点**（画面实时冻结在中间 RT）、`↑/↓` 动态重排，并支持 **「💾 保存管线 JSON」** 一键落盘 | `editor/FtPassProfilerOverlay.js`（已接管大峡谷 `v0920` 全帧 18 Pass） |
| **`ShaderLibrary`（跨平台着色器抽象层）** | 对标 Unity `Core/SpaceTransforms/Color/Lighting.hlsl`（无 `ft` 前缀·驼峰命名）：自动屏蔽 WebGPU(Reversed-Z/UV向下) 与 WebGL2(正Z/UV向上) 语义差异，提供 `ComputeWorldSpacePosition` / `LinearEyeDepth` / `IsSkyDepth` / `SafeNormalize` / `ACESToneMapping` / `ComputeDirectionalPbr` 等全端等价原语 | `foundation/ft-shader-compiler/shader-library/`（`includes: ['core', 'space_depth', 'color', 'lighting', 'fragment_utils']`） |


# FTEngine 2027 图形与渲染域深度白盒审计与优化报告（`v0.34.0.0`）

- **审计编号**：`AUDIT-ENG-GFX-2027-01`（关联决策 `#185` / 工单 `T-20270101-017`）
- **审计范围**：`rendering/**`、`foundation/virtual-mesh/**`、`foundation/vfx/**`、`foundation/terrain/**`、`foundation/foliage/**`、`foundation/physics-core/*Wgsl*`、`backend-adapter/**`
- **基线版本**：`FTEngine v0.33.0.0`（`audit:three = 14 files`，`rendering/` 与 `foundation/` 已达成 `0` 裸 `THREE.*`）
- **审计口径**：严守 `SPEC-ENG-ROBUSTNESS-001 (R1~R8)`、KISS 单文件职责红线（推荐 `<= 320L`）、WebGPU `maxStorageBuffersPerShaderStage <= 8`、稳态 `0 createBindGroup/帧`、4 轮释放 `+0/+0`、全仓统一 `FT-GPU-Particle` (`ft-gpu-particle`) 命名规范。

---

## 1. 全域白盒问题清单（按 P0 / P1 / P2 分级）

| 编号 | 级别 | 命中模块（相对路径） | 根因与量化问题 | 本波处理状态 |
|---|---|---|---|---|
| **GFX-01** | **P0** | `rendering/terrain/ThreeTerrainAndWaterAdapter.js` | 单文件 `635L` 混装动态水体 GLSL3 着色器（84 行）、4-Splat 顶点色烘焙与弹坑局刷、动态水面 GPU 挂载与主编排器，且逐顶点烘焙/弹坑局刷每次分配 `[r,g,b]` 临时数组。 | **已实装根治**（拆为 3 模块：`ThreeTerrainAndWaterAdapter.js 238L` + `TerrainDynamicWaterMountHelper.js 201L` + `TerrainSurfaceMeshHelper.js 155L`，主文件 `-62.5%`，0 裸 `THREE.*` 回流） |
| **GFX-02** | **P0** | `foundation/virtual-mesh/WebGpuHdrGammaBlitPass.js` + `rendering/parity/FtDualBackendParityScene.js` + `rendering/post-process/PostProcessShaderSources.js` | 同场景双后端对比存在系统性色彩偏移：WebGPU Blit 走 ACES (`exposure=1.0, gamma=2.2`，且原 16B Uniform 中 `_pad0/_pad1` 闲置无法调曝光/Gamma)，而 WebGL2 默认走 GTTone (`uExposure=1.06, uWarmthTint=[1.03,1.0,0.96]`)；实测中灰 `0.18` 通道偏差高达 **`0.0872`（`8.72%` sRGB）**，`RMS = 0.0416`。 | **已实装根治**（新建 `FtParityColorCalibration.js` 锁死统一校准契约并接入 `validateParitySceneEquivalence` 防篡改；`WebGpuHdrGammaBlitPass.js` 零字节扩张启用 `exposure / invGamma` 校准，双端色偏降至 **`0.0000`**） |
| **GFX-03** | **P1** | `rendering/parity/FtEnvironmentAndFxRenderBridge.js` + `FtWaterAndParticleBridgeExt.js` | 热路径 `stepFrame()` 每帧在折射/WBOIT 评估与水面高度/浮筒采样回调处分配 4 组临时数组/对象及每帧箭头函数闭包；水体法线 `1 / Math.hypot(...)` 缺少 `1e-6` 下界保护。 | **已实装根治**（全部切换预分配 `scratch` 复用对象与固定绑定回调 `boundSampleWaterSurface`，补 `Math.max(1e-6, ...)` 除零防护，热路径零临时对象分配） |
| **GFX-04** | **P1** | `foundation/physics-core/FtParticlePhysicsStepper.js`（万级粒子压测缺口） | 决策 `#183` 已完成四形态（刚体/柔体/布料/水体浮力）双端核，但缺乏 `1,024 ~ 10,000` 粒子标准双端吞吐与数值偏差压测探针，不利于浏览器真实 Dawn WebGPU 压测复现。 | **已实装根治**（新建 L0 `FtParticlePhysicsBenchmark.js`，覆盖 `1,024 / 4,096 / 10,000` 混合四形态压测，支持注入真实 `GPUDevice` 与 `WorkerJobSystem`） |
| **GFX-05** | **P1** | `foundation/foliage/FtInstancedFoliageAndWindSystem.js` + `foundation/terrain/FtTerrainClipmapAndSplatSystem.js` + `foundation/vfx/FtGpuVfxGraph.js` | ① `evaluateFoliageVertexDisplacement()` 每次调用新建 `[0,0,0]`；② `readHeightTexel()` 对脏 `NaN` 高度纹素未钳制会传染法线计算；③ `FtGpuVfxGraph.step()` 触发 burst 时临时分配 `[ox, oy, oz]`。 | **已实装根治**（`SCRATCH_EVAL_BEND` 复用、`Number.isFinite` 高度纹素守卫、`scratchOrigin` 复用，L0 保持零跨模块与行预算全绿） |
| **GFX-06** | **P2** | `foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js`（历史回退路径） | 第 392 行采用近似平方 `texAlbSrgb * texAlbSrgb`（`gamma=2.0`）解码 Albedo，在暗部较 `pow(c, 2.2)` 略亮；主力管线 `WebGpuTileMaterialResolve.js` 已使用 sRGB 纹理视图硬件解码不受影响，但旧回退着色器仍需后续对齐。 | **已记账排期**（低风险回退路径，拟于后续波次随旧 VisBuffer 清理一并收口） |
| **GFX-07** | **P2** | 历史胖文件技术债 Top 10（`> 550L`） | `foundation/physics-core/CollisionShapes.js (1352L)`、`TriangleFlatBvh.js (858L)`、`anim-texture/SocketRegistry.js (857L)`、`rendering/interactive-field/LocalInteractiveField2D.js (820L)`、`post-process/ToneMapping.js (757L)`、`terrain/SemanticTerrainGenerator.js (744L)`、`box-render/BoxRenderShaders.js (727L)`、`reflections/SsprPlanarReflectionPass.js (695L)`、`vfx/DeclarativeGpuVfxSystem.js (646L)`、`sky/EnvironmentProbeSystem.js (612L)`。 | **已记账排期**（按调用热度与拆分收益列为 `v0.35+` 分批瘦身清单，见第 4 节） |

---

## 2. WebGPU StorageBuffer、BindGroup 与 Shader 编译预算核查

| 子系统 / Pass | 所在模块 | StorageBuffers（红线 `<= 8`） | 稳态 `createBindGroup/帧` | 释放周期（4 轮） |
|---|---|---:|---:|---|
| VirtualMesh Tile Material Resolve | `foundation/virtual-mesh/WebGpuTileMaterialResolve.js` | **8 / 8**（Group0=7 + Group1=1） | **0**（视图引用比对缓存） | `+0 / +0` |
| VirtualMesh Culling / Hi-Z / Shadow | `foundation/virtual-mesh/VirtualMeshWgslShaders.js` + `PbrResolveWgsl.js` | **<= 7 / 8** | **0** | `+0 / +0` |
| FT-GPU-Particle (`ft-gpu-particle`) | `foundation/vfx/FtGpuVfxWgsl.js` | **4 / 8**（Compute）/ **2 / 8**（Billboard） | **0**（首次创建永久复用） | `+0 / +0` |
| OBB 延迟贴花系统 | `foundation/vfx/FtDeferredDecalSystem.js` | **1 / 8** | **0** | `+0 / +0` |
| 100K 实例化植被风场 | `foundation/foliage/FtInstancedFoliageAndWindSystem.js` | **1 / 8** | **0**（持久缓冲同步） | `+0 / +0` |
| 屏幕空间透明折射 + WBOIT | `foundation/pbr-core/FtTranslucencyRefractionWgsl.js` | **0 / 8**（纯采样纹理 + Uniform） | **0** | `+0 / +0` |
| 统一粒子物理四形态双端核 | `foundation/physics-core/FtParticlePhysicsComputeWgsl.js` + `BodyWgsl.js` | **8 / 8**（单共享 BindGroup） | **0**（`cachedBindGroup`） | `+0 / +0` |
| 七域合流桥（主渲染 + 粒子物理） | `rendering/parity/FtEnvironmentAndFxRenderBridge.js` | **6 / 8**（渲染合流）/ **8 / 8**（独立粒子物理 Pass） | **0** | `+0 / +0` |

- **真实着色器编译基线**（`npm run audit:shaders`）：**GLSL 300 es 162/162 PASS**、**成对 `gl.linkProgram` 42/42 PASS**、**WGSL `webgpu_native` 241/241 PASS**，拆分 `ThreeTerrainAndWaterAdapter.js` 与升级 `WebGpuHdrGammaBlitPass.js` 后零编译错误与零重复注册。
- **跨框架解耦基线**（`npm run audit:three`）：**`files=14`（`rendering/` = 0、`foundation/` = 0、`globalRefs=394`）**，本波 0 回流。

---

## 3. 本波实装优化前后实测对比数据

### 3.1 `ThreeTerrainAndWaterAdapter.js` KISS 瘦身对比

| 指标 | 优化前（`v0.33.0.0`） | 优化后（`v0.34.0.0`） | 降幅 / 结论 |
|---|---:|---:|---|
| 主编排器行数 (`ThreeTerrainAndWaterAdapter.js`) | `635 L` | **`238 L`** | **`-62.5%`**（严守 `<= 320L`） |
| 拆出子模块行数 | — | `TerrainDynamicWaterMountHelper.js (201L)` + `TerrainSurfaceMeshHelper.js (155L)` | 全部 `<= 220L`，单一职责清晰 |
| `rendering/` 裸 `THREE.*` 数量 | `0` | **`0`** | 0 回流 |
| 逐顶点 Splat 采样临时数组分配 | 每顶点新建 `[r,g,b]` | 复用 `Float32Array(3)` `scratchRgb` | 逐顶点临时数组归零 |

### 3.2 WebGPU vs WebGL2 同场景色彩校准实测（7 阶 HDR 灰阶 `0.02 ~ 6.0`）

| 方案 | WebGPU 配置 | WebGL2 配置 | 最大通道色偏 | 中灰 (`0.18`) 色偏 | RMS 色偏 | 判定 |
|---|---|---|---:|---:|---:|---|
| 优化前（历史默认未校准） | ACES, `exp=1.0`, `gamma=2.2`, 中性白平衡 | GTTone, `exp=1.06`, `gamma=2.2`, 暖偏 `[1.03,1.0,0.96]` | **`0.0872`** (`8.72%`) | **`0.0872`** | `0.0416` | FAIL（系统性偏亮偏暖） |
| 优化后（`FT_PARITY_COLOR_CALIBRATION_DEFAULTS`） | ACES, `exp=1.0`, `gamma=2.2`, `[1,1,1]`, `lut=0` | ACES, `exp=1.0`, `gamma=2.2`, `[1,1,1]`, `lut=0` | **`0.0000`** (`0.00%`) | **`0.0000`** | **`0.0000`** | **PASS**（且纳入防篡改哈希守门） |

### 3.3 统一粒子物理双端 Compute 吞吐压测基准（`ft.physics.dual-benchmark/v1` · 混合四形态 · 10 帧 × 2 子步）

| 粒子规模 | StorageBuffers | 稳态 `BindGroup` 新建 | `webgpu_compute` 调度均值（含影子） | `cpu_worker_job` 帧均耗 | CPU 吞吐（粒子/秒） | GPU Workgroup 派发 | Worker 分块派发 | 双端最大位置偏差 | 释放后残留 GPU 缓冲 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1,024** | `8 / 8` | **`0`** | `0.75 ms` | `0.43 ms` | `~2.40M /s` | `980` | `260` | **`0.0000`** (`<1e-4`) | **`0`** |
| **4,096** | `8 / 8` | **`0`** | `0.89 ms` | `0.92 ms` | `~4.46M /s` | `3,860` | `980` | **`0.0000`** (`<1e-4`) | **`0`** |
| **10,000** | `8 / 8` | **`0`** | `1.96 ms` | `2.12 ms` | `~4.72M /s` | `9,440` | `2,420` | **`0.0000`** (`<1e-4`) | **`0`** |

> 注：以上为 Node 无头环境注入 `createDeterministicWebGpuComputeProbeDevice` + `WorkerJobSystem` 的确定性基线；同一基准函数 `runFtParticlePhysicsDualBenchmark({ gpuDevice })` 可直接在 Wave 2 `FTEngineQA` 浏览器真实 Dawn WebGPU 环境中注入物理 `GPUDevice` 采集真机 GPU 帧时与 MP4 录屏。

---

## 4. 后续图形演进与胖文件瘦身路线图（`v0.35+`）

1. **高优先级瘦身批次 A（运行期高频渲染域）**：拆解 `rendering/post-process/ToneMapping.js (757L)`（分离 LUT 烘焙/KTX2 解包与色调算子）、`rendering/interactive-field/LocalInteractiveField2D.js (820L)`（分离 Wave/Snow/Mud 三核）与 `rendering/sky/EnvironmentProbeSystem.js (612L)`。
2. **高优先级瘦身批次 B（L0 基础数学/骨骼域）**：拆解 `foundation/physics-core/CollisionShapes.js (1352L)`（按原始体/SAT-OBB/射线扫掠拆为 3~4 文件）与 `foundation/physics-core/TriangleFlatBvh.js (858L)`。
3. **跨后端真实像素级 SSIM 自动化**：Wave 2 QA 结合 `FT_PARITY_COLOR_CALIBRATION_DEFAULTS` 与 `WebGpuHdrGammaBlitPass.setColorCalibration()` 在同一浏览器实例中对同场景 WebGPU 与 WebGL2 帧缓存直出像素差与 SSIM 审计，持续守住 `< 5%` 视觉差异底线。

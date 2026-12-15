# `FTGraphics` 跨 WebGL2 / WebGPU 统一图形抽象层技术设计案

- **文档编号**：`DESIGN-ENG-GRAPHICS-001`（`v1.1` · 圆桌 `M-20261214-GRAPHICS-JOBS` 3/3 全票定案，纳入决策 #66 7 条强制条款）
- **归属域**：`FTEngine/rendering/graphics/`（L2 渲染最底层薄 RHI 门面，1:1 对应 `EngineDev/rendering/`）
- **实施基线**：`FTEngine v0.4.0.0`（Wave 1 Phase G-A 落地）→ `v0.4.1.0`（Wave 2 Phase G-B）→ `v0.4.2.0`（Wave 3 Phase G-C）
- **设计原则**：产品级 KISS（每文件 `<= 450L`）、薄 RHI 门面（不重造 Three.js）、热路径零 GC、严格 0 向上 `../` 重导出、完成并充分实测后可供全部游戏项目直接接入

---

## 1. 背景与核心目标

### 1.1 现存架构痛点
当前 `FTEngine` 已沉淀 4 组底层跨设备工具（`GraphicsCapabilityProbe`、`ComputeShaderTools`、`ShaderLibTools`、`GpuTextureAndBufferTools`），但缺乏统一的图形设备上下文门面：
1. **后端判断散落**：`ThreePostProcessComposer`、`ThreeOceanWaterMounter`、`SsprPlanarReflectionPass`、`TwoStageBvhMeshletCuller` 等模块各自判断 `backend === 'webgpu'` 或兜底回退；
2. **r170 视口/上下文坑易复发**：如夜班 R2 抓到的 `shadowMap.render()` 冲掉离屏 `viewport/scissor`、HiDPI `dpr=2` 错乘、`webglcontextrestored` 漏解绑等，若无统一图形层封死，新特效极易踩雷；
3. **游戏业务接入门槛高**：游戏项目同时要对接 WebGL2 与 WebGPU 时，需要了解底层扩展、纹理格式同构、DRS 子区、安全混合与显存回收细节。

### 1.2 核心目标
提供一套 **轻量、见名知意、面向意图** 的统一抽象层 **`FTGraphics`**：
- **业务与上层渲染模块只调用 `FTGraphics` 接口**，完全不感知底层究竟是 WebGL2 还是 WebGPU；
- **绝不重造第二个 Three.js**：场景图、相机、标准几何体继续沿用 Three.js，`FTGraphics` 聚焦收口 WebGL2 与 WebGPU 差异最大的 **6 组核心原语**；
- **开箱即用直供项目接入**：通过完整单测 + 真机 WebGL2/WebGPU 实测后，各游戏项目仅需初始化一次 `createFTGraphics(...)` 即可透传给 `FtWorldRenderPipeline` 及各挂载器，业务侧零后端分支。

---

## 2. 模块目录与 L0→L4 DAG 边界（严守 `SPEC-ENG-KISS-001 <= 450L`）

```text
FTEngine/rendering/graphics/
├── index.js                      # 唯一公开导出入口（向下纯导出，0 向上 ../ 重导出）
├── FtGraphicsContext.js          # 主门面调度器（<=400L）：设备探测、后端路由、生命周期与诊断快照
├── FtGraphicsTargetsAndPass.js   # 离屏 RenderTarget 预分配、物理 subrect 绑定、DRS 奇数视口防黑边（<=350L）
├── FtGraphicsResources.js        # 纹理/数组纹理/缓冲创建、vkFormat 同构守门、安全混合、显存总账（<=380L）
└── FtGraphicsComputeAndBatch.js  # Compute/RTT/CPU 统一派发、Instanced vs Indirect 批量几何提交（<=380L）
```

- **DAG 严格守门**：
  - 仅依赖 L1 `core/`（`EngineEventBus`、`NumericGuards`、`GpuResourceLifecycleContract`、`DeviceDispatchTools`）与同层最底工具 `rendering/common/*`、`rendering/device/GraphicsCapabilityProbe.js`；
  - 严禁依赖任何上层业务渲染子域（`post-process` / `terrain` / `water` / `sky` / `editor` / `Plugins`），严禁出现循环依赖。

---

## 3. 六大核心统一原语（API 契约）

### 3.1 设备上下文与生命周期（`createFTGraphics`）
```js
const gfx = await createFTGraphics({
  THREE,
  canvas,
  renderer,                    // 可选外部 Three.js renderer；缺省时按探测结果自动创建或无头 honest-simulated
  preferredBackend: 'auto',    // 'auto' | 'webgpu' | 'webgl2'（支持 ?backend= 覆盖）
  deviceProfile: null,         // 自动识别 PC / SteamDeck / Mobile / iOS
  eventBus: null,              // 自动接入 graphics:context_lost / graphics:context_restored
  profiler: null,              // 自动记账 VRAM / drawCalls / rtRebuildCount
});
```
- **三级能力探测**：统一委托 `probeGraphicsCapabilities`，按 `WebGPU → WebGL2 → 清晰中文不支持提示` 无异常收敛；
- **失上下文托管**：自动绑定 `webglcontextlost` / `webglcontextrestored`（及 WebGPU `device.lost`），`dispose()` 严格解绑防内存泄漏；
- **诚实无头模式**：无真实 GPU/Renderer 时 `gfx.isHeadless === true`，所有 GPU 操作返回 `{ executed: false, simulated: true }`，绝不造假。

### 3.2 离屏目标与物理子区绑定（`createRenderTarget` / `bindRenderTarget`）
- `gfx.createRenderTarget({ width, height, depthTexture, halfFloat, label })`：一次性预分配上限 RT，WebGL2 自动配 `THREE.DepthTexture`（无支持优雅降级），WebGPU 对齐 `depth24plus`；
- `gfx.bindRenderTarget(rtOrNull, { physW, physH, logicalW, logicalH, clearColor, clearDepth })`：
  - **离屏 RT**：直接写入 `rt.viewport.set(0, 0, physW, physH)`、`rt.scissor.set(0, 0, physW, physH)`、`rt.scissorTest = true` 后再 `setRenderTarget(rt)`，**彻底永久免疫 r170 `shadowMap.render()` 覆盖与 `dpr=2` 错乘**；
  - **主屏（`rt === null`）**：精准恢复 `setScissorTest(false)` + 逻辑视口 `(0, 0, logicalW, logicalH)`；
  - **热路径零 GC**：不创建临时对象，内部复用预分配 `renderStatsOut` 采集真实 `sceneDrawCalls / sceneTriangles`。

### 3.3 统一 Compute / GPGPU 派发（`dispatchCompute` / `beginComputeBatch`）
- 收口 `ComputeShaderTools.js`：
  - **WebGPU 轨**：走原生 `GPUComputePassEncoder`（支持单 Pass 多核合批 + 多 `@group` BindGroup 缓存 + 防 `0-workgroup` 拦截）；
  - **WebGL2 轨**：透明回退至绑定好的 RTT Fragment Pass 或 `WorkerJobSystem` / CPU 同源核，并诚实记录 `mode: 'webgpu' | 'webgl2_rtt' | 'worker_fallback' | 'cpu_fallback'`；
  - 上层调用方（粒子、弹坑形变、局部滚动场、SSPR、Meshlet 剔除）无需再写后端分支。

### 3.4 统一批量几何提交（`createGeometryBatch` / `submitBatch`）
- 封装两套后端最核心的绘制形态差异：
  - **WebGL2 轨**：统一管理 `THREE.InstancedMesh`（固定上限预分配、更新 `count` 与脏区间，严格 `1 DrawCall`）；
  - **WebGPU 轨**：无缝桥接 `drawIndexedIndirect` / `StorageBuffer` 间接绘制契约（服务 `TwoStageBvhMeshletCuller` 与千人群怪 `anim-texture`）。

### 3.5 资源创建、格式守门与显存总账（`createTexture*` / `resolveBlending` / `disposeResource`）
- `gfx.createTexture2D / createTexture2DArray / createTexture3D`：
  - 统一内置下沉至 `rendering/common/Ktx2HeaderAndFormatGuard.js` 的源 `vkFormat` 同构守门（RGBA8 禁截断、原生 ASTC 在无 WASM PC 端禁错拷 BC7）与默认/按需 `UNPACK_ALIGNMENT = 1` 安全上传（护航 R8 SDF & `256×16` LUT），严格保证 `rendering/graphics/` **0 导入 `rendering/pbr/` 等任何上层渲染子域**；
- `gfx.resolveBlending(intent)`：统一委托 `resolveSafeBlendingMode`，覆盖 0 伤冷铁并在移动端/后效合成硬禁硬件 `AdditiveBlending`；
- **WebGL2 零额外纹理槽**：严格 `<= 16` 纹理槽守门，不消耗业务已有槽位；
- **统一显存总账与 0-VRAM 休眠**：所有经 `FTGraphics` 创建的 RT / Texture / Buffer / Material 自动登记生命周期句柄，支持 `suspendResource(id)` / `resumeResource(id)` 0-VRAM 休眠与一键 `dispose()` 清零并直报 `FtProfiler`，从底层保证 **4 轮重载/切档严格 `+0/+0`**。

### 3.6 双轨着色器程序描述（`createShaderMaterial`）
- 统一接收 `{ glsl300Vert, glsl300Frag, wgsl, modules, uniforms, blendIntent }`，内部通过 `ShaderLibTools` 自动按当前后端拼装与编译，全部通过既有 `npm run audit:shaders` 真机编译门禁。

---

## 4. 圆桌定案补充强制条款（`M-20261214-GRAPHICS-JOBS` `v1.1` 定稿）

1. **DAG 零循环下沉（条款 #2）**：纯 KTX2 容器解析与 ZLIB/同构守门下沉至 L1 `core/worker-jobs/Ktx2BinaryCodec.js` 与 L2 `rendering/common/Ktx2HeaderAndFormatGuard.js`，`rendering/pbr/Ktx2RuntimeTranscoder.js` 保持 100% 兼容重导出，`rendering/graphics/` 0 导入任何上层渲染子域；
2. **`renderBackend` / `computeBackend` 诚实拆口与同步工厂（条款 #3）**：外部传入 Three.js `WebGLRenderer` 时 `renderBackend` 诚实报 `'webgl2'`，`computeBackend` 独立上报 `'webgpu' | 'webgl2_rtt' | 'worker_fallback' | 'cpu_fallback'`；同时提供异步 `createFTGraphics(...)` 与同步 **`createFTGraphicsSync(...)`** 兼容双游首帧与同步单测；
3. **5 项游戏接入硬契约（条款 #3）**：内生采集 `sceneDrawCalls / totalDrawCalls / sceneTriangles` 直写 `FtProfiler`；唯一托管 `webglcontextlost / webglcontextrestored`（及 WebGPU `device.lost`）幂等广播（`0→1`，`dispose()` 严格解绑）；`bindRenderTarget` 支持 Pass 1 托管 `NoToneMapping` 与 r170 离屏物理 `rt.viewport/scissor`；内置 `unpackAlignment = 1` 与 `suspendResource / resumeResource` 0-VRAM 休眠；
4. **2 段子域 0 向上 `../` 重导出（条款 #4）**：`rendering/graphics/index.js` 严格仅做纯向下导出，确保 `sync-ft-engine` 按需订阅零拉爆；
5. **三波正交并轨路线（条款 #7）**：Wave 1 `v0.4.0.0`（Phase G-A + J-A）→ Wave 2 `v0.4.1.0`（Phase G-B + J-B）→ Wave 3 `v0.4.2.0`（Phase G-C + J-C，双游一次性平滑直连）。

---

## 5. 渐进接入路线（零破坏现有业务）

| 阶段 | 对应波次 | 范围 | 验收硬指标 |
| :---: | :---: | :--- | :--- |
| **Phase G-A（底座落地）** | Wave 1 `v0.4.0.0` | 落地 `FTEngine/rendering/graphics/` 4 个子单元（`<=450L`）+ KTX2 下沉 `rendering/common/` + 完整单测 + WebGL2/WebGPU 对比实机 Demo | 全套 6 大原语单测 PASS；r170 `shadowMap` + `dpr=2` + `390×844 × DRS 0.75×` 0 裁切；4 轮资源开关 `+0/+0`；`audit:shaders` 全绿 |
| **Phase G-B（内部收敛）** | Wave 2 `v0.4.1.0` | `ThreePostProcessComposer`、`ThreeOceanWaterMounter`、`ThreeBoxEffectMounters`、`ThreeFoliageWindMounter`、`ThreeShellFurMounter`、`ThreeSsprMounter`、`SsprPlanarReflectionPass` 迁移为消费 `FTGraphics` | 彻底清零渲染子域散落的重复 `rt.viewport`、`webglcontextrestored`、混合模式与 `backend` 分支；全库单测 0 回归 |
| **Phase G-C（游戏直连）** | Wave 3 `v0.4.2.0` | `FtWorldRenderPipeline` 原生暴露 `pipeline.graphics`，向 `FeiTuGameWorld` / `FeiTuGamePrj_rpg` 提供 5 行直连手册 | 双游戏业务代码零直接触碰 `gl` / `navigator.gpu` / `rt.viewport` 底层细节 |

---

## 6. 精简 SWOT 分析

- **S（优势）**：一处封死全部跨 API 差异与 r170 视口/上下文/混合/纹理格式暗雷；直接降低双游戏与新特效开发门槛；天然兼容未来 Three.js 升版与 `OffscreenCanvas` 迁离主线程。
- **W（短板）**：Phase G-B 内部重构涉及 6~7 个已稳定渲染模块，需严守零破坏导出与逐项实拍复验。
- **O（机会）**：配合 `WorkerJobSystem` 零拷贝并行，形成“CPU 计算入 Worker、GPU 提交归 `FTGraphics`”的清晰全栈分工。
- **T（风险）**：须严防把 `FTGraphics` 写成“重写 Three.js 的臃肿巨石”——铁律只包 6 组跨 API 原语、单文件 `<= 450L`、热路径严格零 GC。

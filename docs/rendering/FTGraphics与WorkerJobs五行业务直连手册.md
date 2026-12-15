# FTGraphics 与 WorkerJobs 五行业务直连手册（`FTEngine v0.4.2.0`）

> 适用对象：`FeiTuGameWorld`（GW）、`FeiTuGamePrj_rpg`（RPG）及全部使用 `FTEngine >= v0.4.2.0` 的上层游戏项目。  
> 核心原则：**业务代码零 `webgl2`/`webgpu` 分支、零手写 r170 视口垫片、零重复 `webglcontextrestored` 监听、Worker 计算零拷贝（`copiedBytes === 0`）**。

---

## 1. 五行最小直连模板

### 1.1 `FeiTuGameWorld`（大世界 3D + 9 区块流式 + 千体剔除 + XPBD 碎块/烟尘）
```js
const graphics = createFTGraphicsSync({ THREE, renderer, canvas, eventBus, profiler });
const pipeline = createFtWorldRenderPipeline({ graphics, THREE, scene, renderer, viewportWidth: w, viewportHeight: h });
const workerSys = createWorkerJobSystem({ maxWorkers: 2 });
const xpbdChannel = createXpbdZeroCopyChannel({ workerJobSystem: workerSys, graphics: pipeline.graphics, maxParticles: 1024 });
// 帧循环：pipeline.update(dt, frameInput); pipeline.render(scene, camera); // 漂移：pipeline.applyOriginShift(dx, dy, dz); xpbdChannel.notifyOriginShift(dx, dy, dz);
```

### 1.2 `FeiTuGamePrj_rpg`（移动端优先 · 390×844 DPR=2 DRS=0.75× · 懒绑定切换）
```js
const pipeline = createFtWorldRenderPipeline({ THREE, scene, renderer, viewportWidth: 390, viewportHeight: 844 });
// 首帧同步立即可用（pipeline.graphics 自动就绪，renderBackend='webgl2'，0 额外纹理槽守 14/16）；
// 若异步探测升级 WebGPU Compute，随时无痛懒绑：pipeline.attachGraphics(await createFTGraphics({ THREE, renderer, canvas }));
const jobChannel = createZeroCopyJobChannel({ workerJobSystem: createWorkerJobSystem({ isMobile: true, maxWorkers: 2 }) });
const lutRes = await jobChannel.dispatchKtx2WholeDecode({ ktx2Url, mode: isNoCommercial ? 'no-commercial' : 'default' });
```

---

## 2. 一键退役的本地胶水清单（Wave 3 同步后可安全清理）

| 原业务侧手工胶水 | `v0.4.2.0` 原生接管点 | 关键红线保障 |
| :--- | :--- | :--- |
| r170 `shadowMap` + `dpr=2` 离屏视口/裁剪垫片 | `pipeline.graphics.bindRenderTarget(...)` | `390×844 × DPR=2 × DRS=0.75× -> 292×633` 0 黑边、`rtRebuildCount === 0` |
| 多处手写 `canvas.addEventListener('webglcontextrestored')` | `pipeline.graphics.registerRebuildHook(id, fn)` | 全链路唯一监听、`0→1` 单次幂等广播、`dispose()` 100% 解绑 |
| `AdditiveBlending` 移动端过曝/穿帮判断 | `pipeline.graphics.resolveBlending(intent)` | `0 伤冷铁` / 移动端拖尾 / Bloom 硬禁硬件加色混合 |
| KTX2 / 9 区块 BVH / 64³ 云噪 / 千体剔除 / XPBD 阻塞主线程 | `ZeroCopyJobChannel` + `XpbdZeroCopyChannel` | `copiedBytes === 0`、`try/finally` 100% 还缓冲、`originShiftEpoch + generationId` 先还池后丢弃 |
| 手动汇总 `renderer.info.render.calls` 到 Profiler | `pipeline.graphics.beginFrame() / endFrame()` | 内生直写 `FtProfiler`（`sceneDrawCalls / totalDrawCalls / sceneTriangles / computeBackend`） |

---

## 3. 双游同步与迁移校验口径（`FTCommonTools >= v0.0.1.43`）

1. **按需 2 段子域同步不拉爆**：在 `ft-engine-sync.config.json` 中仅声明所需子域（如 `rendering/graphics`、`core/worker-jobs`），`EngineModuleClosureResolver` 自动追齐两行/变量形式 `WorkerJobPoolWorker.js`；
2. **零破坏平滑升级**：不传 `graphics` 的老代码 100% 兼容（`FtWorldRenderPipeline` 自动同步创建内部 `FTGraphics`）；仅在需要多阶段共享或异步接管 WebGPU Compute 时传入外部 `graphics` 或调用 `pipeline.attachGraphics(gfx)`；
3. **强制验收四项**：
   - `node tools/sync-ft-engine.mjs --check` & `gate` **0 违规**；
   - `ReleaseBundleAuditor` 实证 `editor/` + `Plugins/` 严格 **`0 KB` 剥离**，且全部 `*Worker.js` 严格 **0 bare specifier**；
   - `--no-commercial` 模式下主线程前置短路 **0 fetch / 0 404**；
   - 切场景 / 失上下文 / 4 轮启停 `geometriesDelta === 0 && texturesDelta === 0`（严格 **`+0/+0`**）。

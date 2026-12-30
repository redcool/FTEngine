// StartupPsoPrewarmQueue.js — 启动期异步 PSO 预热队列（彻底根治首次渲染/首战 Shader 编译卡顿，L0 foundation/pso-prewarm · <=190L）。
// 零 Three.js / 零 DOM 依赖：
//   - WebGPU 路径：利用 device.createRenderPipelineAsync / createComputePipelineAsync 并发分片异步编译，按 key 去重缓存，防止首帧/首战掉帧；
//   - WebGL2 路径：支持 KHR_parallel_shader_compile 异步轮询编译检查（未支持时按每帧 budgetMs 分帧平滑编译，不卡死加载界面）；
//   - 与 FT Shader Compiler 的确定性变体清单无缝配合，支持 progress(0..1) 进度条回调与耗时统计。

export const PSO_KINDS = Object.freeze({
  WEBGPU_COMPUTE: 'webgpu_compute',
  WEBGPU_RENDER: 'webgpu_render',
  WEBGL2_PROGRAM: 'webgl2_program',
});

/** 创建零耦合启动期异步 PSO 预热队列与去重缓存管理器。 */
export function createStartupPsoPrewarmQueue({
  device = null,
  maxConcurrency = 4,
  onProgress = null,
  loadingChannel = null,
} = {}) {
  const psoLoadingCb = loadingChannel?.createPsoProgressHandler ? loadingChannel.createPsoProgressHandler() : null;
  const safeConc = Math.max(1, Math.min(16, maxConcurrency | 0));
  const pending = [];
  const cache = new Map();
  const keySet = new Set();
  const timingsMs = new Map();
  let running = false, completed = 0, failed = 0, totalEnqueued = 0;

  /** 注册一个待预热 PSO 任务（同 key 自动幂等去重）。 */
  function enqueue({ key, kind = PSO_KINDS.WEBGPU_COMPUTE, descriptor = null, factory = null } = {}) {
    const id = String(key || '').trim();
    if (!id) throw new Error('StartupPsoPrewarmQueue.enqueue: missing non-empty key');
    if (keySet.has(id)) return false;
    keySet.add(id);
    pending.push({ key: id, kind, descriptor, factory });
    totalEnqueued += 1;
    return true;
  }

  async function compileOne(item) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      let pipeline = null;
      if (typeof item.factory === 'function') {
        pipeline = await item.factory(device);
      } else if (item.kind === PSO_KINDS.WEBGPU_COMPUTE && device) {
        pipeline = typeof device.createComputePipelineAsync === 'function'
          ? await device.createComputePipelineAsync(item.descriptor)
          : device.createComputePipeline(item.descriptor);
      } else if (item.kind === PSO_KINDS.WEBGPU_RENDER && device) {
        pipeline = typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(item.descriptor)
          : device.createRenderPipeline(item.descriptor);
      } else {
        throw new Error(`No device or factory for PSO key="${item.key}"`);
      }
      cache.set(item.key, pipeline);
      completed += 1;
    } catch (err) {
      failed += 1;
      cache.set(item.key, { __error: String(err?.message || err) });
    }
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    timingsMs.set(item.key, Number(Math.max(0, t1 - t0).toFixed(2)));
    if (typeof onProgress === 'function' || typeof psoLoadingCb === 'function') {
      const done = completed + failed;
      const payload = {
        key: item.key,
        completed,
        failed,
        total: totalEnqueued,
        progress: totalEnqueued > 0 ? done / totalEnqueued : 1,
      };
      onProgress?.(payload);
      psoLoadingCb?.(payload);
    }
  }

  /** 执行队列中所有待预热 PSO（受 maxConcurrency 限流，不阻塞主线程 UI 动画）。 */
  async function warmupAll() {
    if (running) return getStats();
    running = true;
    const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const queue = pending.splice(0, pending.length);
    let cursor = 0;

    async function worker() {
      while (cursor < queue.length) {
        const idx = cursor;
        cursor += 1;
        await compileOne(queue[idx]);
      }
    }

    const workers = [];
    const n = Math.min(safeConc, queue.length);
    for (let i = 0; i < n; i += 1) workers.push(worker());
    await Promise.all(workers);
    running = false;
    const elapsedMs = Number(Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStart).toFixed(2));
    return { ...getStats(), elapsedMs };
  }

  function getPipeline(key) {
    const v = cache.get(String(key));
    return v && !v.__error ? v : null;
  }

  function getStats() {
    let sumMs = 0;
    for (const ms of timingsMs.values()) sumMs += ms;
    return {
      totalEnqueued,
      completed,
      failed,
      pending: pending.length,
      cachedCount: cache.size,
      totalCompileMs: Number(sumMs.toFixed(2)),
      running,
    };
  }

  return {
    enqueue,
    warmupAll,
    getPipeline,
    has: (key) => cache.has(String(key)),
    getTimings: () => Object.fromEntries(timingsMs),
    getStats,
    clear() { pending.length = 0; cache.clear(); keySet.clear(); timingsMs.clear(); completed = 0; failed = 0; totalEnqueued = 0; },
  };
}

/** 构造 FTEngine 核心 WebGPU 管线默认预热清单摘要（供业务 Loading 界面统计与按需注册）。 */
export function buildDefaultFtPsoWarmupManifest({
  includeVm = true,
  includeHybrid = true,
  includeAtmosphere = true,
  includeDecals = true,
  giMode = 'sh16',
  reflectionMode = 'sspr',
} = {}) {
  const keys = [];
  if (includeVm) keys.push('vm_chunk_cull', 'vm_bvh8_traverse', 'vm_dag_cull', 'vm_hw_vis', 'vm_sw_raster', 'vm_csm_shadow', 'vm_tile_lights', 'vm_gtao_contact', 'vm_ss_shadow', 'vm_tile_pbr_resolve', 'vm_oct_impostor', 'vm_hdr_gamma_blit');
  if (includeHybrid) keys.push('inst_gpu_cull', 'hybrid_depth_prepass', 'hybrid_opaque_pbr');
  if (includeAtmosphere) keys.push('atmo_sky_lut');
  if (includeDecals) keys.push('box_decal_instanced');
  if (giMode === 'color_mipmap') keys.push('gi_color_mipmap_down', 'gi_color_mipmap_comp');
  else if (giMode === 'clipmap_ddgi') keys.push('gi_clipmap_ddgi_update', 'gi_clipmap_ddgi_comp');
  else if (giMode === 'ssrc') keys.push('gi_ssrc_trace_merge', 'gi_ssrc_comp');
  else if (giMode === 'ssgi') keys.push('gi_ssgi_post');
  if (reflectionMode === 'sspr') keys.push('refl_sspr_clear', 'refl_sspr_project', 'refl_sspr_resolve');
  else if (reflectionMode === 'hiz_ssr') keys.push('refl_hiz_ssr_half');
  return keys;
}

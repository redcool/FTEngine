// WebGpuVirtualShadowMapPass.js — UE5 风格虚拟阴影图 VSM 三段 WebGPU 管线（Pass 1 屏幕深度按需页反馈 → Pass 2 稀疏脏页光栅化与动静页缓存 → Pass 3 视图/遥测导出，L0 · <=360L）。
// 严守：默认 atlas_adaptive 零显存驻留、4 轮切换 +0/+0 显存泄漏、稳态 0 createBindGroup/帧、单帧脏页硬预算封顶防爆帧、0 StorageBuffer 增量！

import {
  VSM_SHADOW_MODES, VSM_VIRTUAL_RESOLUTION, VSM_PAGE_SIZE, VSM_VIRTUAL_PAGES_PER_SIDE, VSM_CLIPMAP_LEVELS,
  VSM_CLIPMAP_PAGES_TOTAL, normalizeVsmShadowMode, createFtVirtualShadowMapAllocator,
} from './FtVirtualShadowMapAllocator.js';
import {
  WGSL_VSM_PAGE_REQUEST_COMPUTE, WGSL_VSM_PAGE_CLEAR_VERT, WGSL_VSM_PAGE_COPY_SHADER, WGSL_VSM_SHADOW_SAMPLER_HELPER,
} from './FtVirtualShadowMapWgsl.js';

export {
  VSM_SHADOW_MODES, VSM_VIRTUAL_RESOLUTION, VSM_PAGE_SIZE, VSM_VIRTUAL_PAGES_PER_SIDE, VSM_CLIPMAP_LEVELS,
  WGSL_VSM_PAGE_REQUEST_COMPUTE, WGSL_VSM_PAGE_CLEAR_VERT, WGSL_VSM_PAGE_COPY_SHADER, WGSL_VSM_SHADOW_SAMPLER_HELPER,
  normalizeVsmShadowMode,
};

const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
const VSM_FEEDBACK_MASK_WORDS = VSM_CLIPMAP_PAGES_TOTAL / 32; // 2048 u32 = 8192 B
const VSM_FEEDBACK_MASK_BYTES = VSM_FEEDBACK_MASK_WORDS * 4;

/** 创建 WebGPU UE5 风格虚拟阴影图三段管线（懒分配显存，切换回 atlas_adaptive 立即零泄漏释放）。 */
export function createWebGpuVirtualShadowMapPass({
  device, csm, instanceCullPipeline, meshesGpu, instancesGpu, clustersGpu,
  verticesGpu, indicesGpu, pageTableGpu, boneTexView, dummyHiZView,
  maxTaskTiles = 65536, maxShadowDraws = 131072, maxPagesPerFrame = 32,
  physicalPoolResolution = 'auto', enableStaticDynamicSplit = true, initialEnabled = false,
} = {}) {
  const deviceMaxTex2D = Math.max(1024, Math.trunc(Number(device.limits?.maxTextureDimension2D) || 4096));
  const slotCap = Math.max(4, Math.min(64, Math.trunc(Number(maxPagesPerFrame) || 32)));
  const safeTiles = Math.max(256, Math.trunc(maxTaskTiles)), safeDraws = Math.max(1024, Math.trunc(maxShadowDraws));
  const copyDstBit = GPUTextureUsage.COPY_DST || 2;
  const texBindBit = GPUTextureUsage.TEXTURE_BINDING || 4;
  const rtAttachBit = GPUTextureUsage.RENDER_ATTACHMENT || 16;
  const bufCopySrcBit = GPUBufferUsage.COPY_SRC || 4;
  const bufCopyDstBit = GPUBufferUsage.COPY_DST || 8;
  const bufMapReadBit = GPUBufferUsage.MAP_READ || 1;

  const allocator = createFtVirtualShadowMapAllocator({
    physicalPoolResolution, deviceMaxTextureDimension2D: deviceMaxTex2D,
    maxPagesPerFrame: slotCap, enableStaticDynamicSplit,
  });

  // 1×1 轻量占位纹理（atlas_adaptive 模式下 0 大图占用，TileResolve 绑定永不为 null）
  const fbPoolTex = device.createTexture({ size: [1, 1, 1], format: 'depth32float', usage: texBindBit | rtAttachBit });
  const fbPageTex = device.createTexture({ size: [1, 1, 1], format: 'r32uint', usage: texBindBit | copyDstBit });
  const fbMetaTex = device.createTexture({ size: [6, 4, 1], format: 'rgba32float', usage: texBindBit | copyDstBit });
  const fbPoolView = fbPoolTex.createView(), fbPageView = fbPageTex.createView(), fbMetaView = fbMetaTex.createView();

  const canCompute = typeof device.createComputePipeline === 'function';
  const canRender = typeof device.createRenderPipeline === 'function';
  const feedbackPipe = canCompute ? device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VSM_PAGE_REQUEST_COMPUTE }), entryPoint: 'main' },
  }) : null;
  const pageClearPipe = canRender ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: device.createShaderModule({ code: WGSL_VSM_PAGE_CLEAR_VERT }), entryPoint: 'main' },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  }) : null;
  const copyMod = canRender ? device.createShaderModule({ code: WGSL_VSM_PAGE_COPY_SHADER }) : null;
  const pageCopyPipe = copyMod ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: copyMod, entryPoint: 'vs_main' }, fragment: { module: copyMod, entryPoint: 'fs_main', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  }) : null;

  let enabled = false, debugOverlay = false, disposed = false, dynamicDirty = false, requestedRes = physicalPoolResolution;
  let gpuActive = false, poolInitialized = false, staticPoolInitialized = false, poolGeneration = 0;
  let physPoolTex = null, staticPoolTex = null, pageTableTex = null, clipmapMetaTex = null;
  let activePoolView = null, activeStaticView = null, activePageView = null, activeMetaView = null;
  let staticCopyBg = null, fbBg = null, lastFbDepthView = null, lastFbMetaView = null;
  let fbUniGpu = null, reqMaskGpu = null, reqReadbackGpu = null, taskTilesGpu = null, shadowDrawsGpu = null, dummyOcclGpu = null, dummyFbGpu = null;
  let instUniforms = [], cullUniforms = [], camUniforms = [], tileDispatches = [], shadowIndirects = [];
  let instBgs = [], cullBgs = [], renderBgs = [];
  let fbReadbackInFlight = false, pendingGpuFeedbackPages = [], staticPageRestorePasses = 0;

  const fbUniBuf = new ArrayBuffer(80), fbUniF32 = new Float32Array(fbUniBuf), fbUniU32 = new Uint32Array(fbUniBuf);
  const instBuf = new ArrayBuffer(304), instCpu = new Float32Array(instBuf), instU32 = new Uint32Array(instBuf);
  const cullCpu = new Float32Array(48), camCpu = new Float32Array(20);
  const resetTileCpu = new Uint32Array([0, 1, 1, 0]), resetDrawCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const lastMetaSnap = new Float32Array(VSM_CLIPMAP_LEVELS * 24);
  let lastMetaUploaded = false;

  function rebuildPoolTextures(size) {
    physPoolTex?.destroy(); staticPoolTex?.destroy();
    physPoolTex = device.createTexture({ size: [size, size, 1], format: 'depth32float', usage: rtAttachBit | texBindBit });
    staticPoolTex = device.createTexture({ size: [size, size, 1], format: 'depth32float', usage: rtAttachBit | texBindBit });
    activePoolView = physPoolTex.createView();
    activeStaticView = staticPoolTex.createView();
    staticCopyBg = pageCopyPipe ? device.createBindGroup({ layout: pageCopyPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: activeStaticView }] }) : null;
    poolGeneration += 1; poolInitialized = false; staticPoolInitialized = false;
  }

  function activateGpuResources() {
    if (gpuActive || disposed) return;
    gpuActive = true;
    const poolSize = allocator.physicalPoolResolution;
    rebuildPoolTextures(poolSize);
    pageTableTex = device.createTexture({ size: [VSM_VIRTUAL_PAGES_PER_SIDE, VSM_VIRTUAL_PAGES_PER_SIDE * VSM_CLIPMAP_LEVELS, 1], format: 'r32uint', usage: texBindBit | copyDstBit });
    clipmapMetaTex = device.createTexture({ size: [6, VSM_CLIPMAP_LEVELS, 1], format: 'rgba32float', usage: texBindBit | copyDstBit });
    activePageView = pageTableTex.createView(); activeMetaView = clipmapMetaTex.createView();
    lastFbDepthView = null; lastFbMetaView = null; fbBg = null; lastMetaUploaded = false;

    fbUniGpu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | bufCopyDstBit });
    reqMaskGpu = device.createBuffer({ size: VSM_FEEDBACK_MASK_BYTES, usage: GPUBufferUsage.STORAGE | bufCopyDstBit | bufCopySrcBit });
    reqReadbackGpu = device.createBuffer({ size: VSM_FEEDBACK_MASK_BYTES, usage: bufCopyDstBit | bufMapReadBit });
    taskTilesGpu = device.createBuffer({ size: safeTiles * 16, usage: GPUBufferUsage.STORAGE });
    shadowDrawsGpu = device.createBuffer({ size: safeDraws * 8, usage: GPUBufferUsage.STORAGE });
    dummyOcclGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
    dummyFbGpu = device.createBuffer({ size: 144, usage: GPUBufferUsage.STORAGE });

    instUniforms = []; cullUniforms = []; camUniforms = []; tileDispatches = []; shadowIndirects = [];
    instBgs = []; cullBgs = []; renderBgs = [];
    for (let s = 0; s < slotCap; s += 1) {
      const iu = device.createBuffer({ size: 304, usage: GPUBufferUsage.UNIFORM | bufCopyDstBit });
      const cu = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | bufCopyDstBit });
      const vu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | bufCopyDstBit });
      const td = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | bufCopyDstBit });
      const si = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | bufCopyDstBit });
      instUniforms.push(iu); cullUniforms.push(cu); camUniforms.push(vu); tileDispatches.push(td); shadowIndirects.push(si);
      instBgs.push(device.createBindGroup({ layout: instanceCullPipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: iu } }, { binding: 1, resource: { buffer: meshesGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: taskTilesGpu } },
        { binding: 4, resource: { buffer: td } }, { binding: 5, resource: dummyHiZView }, { binding: 6, resource: { buffer: dummyOcclGpu } }, { binding: 7, resource: { buffer: dummyFbGpu } },
      ] }));
      cullBgs.push(device.createBindGroup({ layout: csm.shadowCullPipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: cu } }, { binding: 1, resource: { buffer: clustersGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: taskTilesGpu } },
        { binding: 4, resource: { buffer: shadowDrawsGpu } }, { binding: 5, resource: { buffer: si } }, { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: { buffer: td } },
      ] }));
      renderBgs.push(device.createBindGroup({ layout: csm.shadowRenderPipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: vu } }, { binding: 1, resource: { buffer: clustersGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowDrawsGpu } },
        { binding: 4, resource: { buffer: verticesGpu } }, { binding: 5, resource: { buffer: indicesGpu } }, { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: boneTexView },
      ] }));
    }
  }

  function releaseGpuResources() {
    if (!gpuActive) return;
    gpuActive = false;
    physPoolTex?.destroy(); staticPoolTex?.destroy(); pageTableTex?.destroy(); clipmapMetaTex?.destroy();
    physPoolTex = null; staticPoolTex = null; pageTableTex = null; clipmapMetaTex = null;
    activePoolView = null; activeStaticView = null; activePageView = null; activeMetaView = null;
    staticCopyBg = null; fbBg = null; lastFbDepthView = null; lastFbMetaView = null;
    [fbUniGpu, reqMaskGpu, reqReadbackGpu, taskTilesGpu, shadowDrawsGpu, dummyOcclGpu, dummyFbGpu,
      ...instUniforms, ...cullUniforms, ...camUniforms, ...tileDispatches, ...shadowIndirects].forEach((b) => b?.destroy());
    fbUniGpu = null; reqMaskGpu = null; reqReadbackGpu = null; taskTilesGpu = null; shadowDrawsGpu = null; dummyOcclGpu = null; dummyFbGpu = null;
    instUniforms = []; cullUniforms = []; camUniforms = []; tileDispatches = []; shadowIndirects = [];
    instBgs = []; cullBgs = []; renderBgs = [];
    fbReadbackInFlight = false; pendingGpuFeedbackPages = [];
    allocator.resetAll();
  }

  function syncClipmapMeta(force = false) {
    const meta = allocator.clipmapMetaF32;
    let diff = force || !lastMetaUploaded;
    if (!diff) { for (let i = 0; i < meta.length; i += 1) { if (Math.abs(meta[i] - lastMetaSnap[i]) > 1e-6) { diff = true; break; } } }
    if (!diff) return;
    lastMetaSnap.set(meta); lastMetaUploaded = true;
    device.queue.writeTexture({ texture: clipmapMetaTex, origin: [0, 0, 0] }, meta, { bytesPerRow: 6 * 16, rowsPerImage: VSM_CLIPMAP_LEVELS }, [6, VSM_CLIPMAP_LEVELS, 1]);
  }

  function uploadPageTable() {
    device.queue.writeTexture(
      { texture: pageTableTex, origin: [0, 0, 0] },
      allocator.pageTableU32,
      { bytesPerRow: VSM_VIRTUAL_PAGES_PER_SIDE * 4, rowsPerImage: VSM_VIRTUAL_PAGES_PER_SIDE * VSM_CLIPMAP_LEVELS },
      [VSM_VIRTUAL_PAGES_PER_SIDE, VSM_VIRTUAL_PAGES_PER_SIDE * VSM_CLIPMAP_LEVELS, 1],
    );
  }

  function encodePageCull(encoder, job, s, camPos3, instanceCount, cullingMask, timeSec, instWg) {
    instCpu.set(job.vp16, 0); instCpu.set(job.vp16, 16);
    instCpu[32] = camPos3[0]; instCpu[33] = camPos3[1]; instCpu[34] = camPos3[2]; instCpu[35] = VSM_PAGE_SIZE * 0.5;
    instCpu[36] = 1.4; instCpu[37] = 1.0; instCpu[38] = instanceCount; instCpu[39] = safeDraws;
    instCpu.set(job.planes24, 40);
    instCpu[64] = 0; instCpu[65] = 0; instCpu[66] = 0; instCpu[67] = safeTiles;
    instCpu[68] = 0; instCpu[69] = 0; instCpu[70] = 1.0; instCpu[71] = 0;
    instU32[72] = cullingMask >>> 0; instU32[73] = 0; instU32[74] = 0; instU32[75] = 0;
    cullCpu.set(job.vp16, 0); cullCpu.set(job.planes24, 16);
    cullCpu[40] = camPos3[0]; cullCpu[41] = camPos3[1]; cullCpu[42] = camPos3[2]; cullCpu[43] = 1.4;
    cullCpu[44] = job.texelsPerMeter; cullCpu[45] = 1.0; cullCpu[46] = safeDraws; cullCpu[47] = job.mapId;
    camCpu.set(job.vp16, 0); camCpu[16] = timeSec; camCpu[17] = 0; camCpu[18] = 0; camCpu[19] = 0;
    device.queue.writeBuffer(instUniforms[s], 0, instCpu); device.queue.writeBuffer(cullUniforms[s], 0, cullCpu);
    device.queue.writeBuffer(camUniforms[s], 0, camCpu); device.queue.writeBuffer(tileDispatches[s], 0, resetTileCpu);
    device.queue.writeBuffer(shadowIndirects[s], 0, resetDrawCpu);
    const pInst = encoder.beginComputePass(); pInst.setPipeline(instanceCullPipeline); pInst.setBindGroup(0, instBgs[s]); pInst.dispatchWorkgroups(instWg, 1, 1); pInst.end();
    const pClu = encoder.beginComputePass(); pClu.setPipeline(csm.shadowCullPipeline); pClu.setBindGroup(0, cullBgs[s]); pClu.dispatchWorkgroupsIndirect(tileDispatches[s], 0); pClu.end();
  }

  /** 执行 VSM 三段管线前两段（Pass 1 屏幕深度按需页反馈 + Pass 2 仅脏页/新页稀疏光栅化），返回是否提交了异步反馈拷出。 */
  function encode(encoder, {
    width = 1280, height = 720, invVp16 = null, mergedDepthView = null,
    camPos3 = [0, 0, 0], camForward3 = [0, 0, -1], sunDir3 = [0.58, 0.72, 0.38],
    instanceCount = 0, cullingMask = 0xffffffff, timeSec = 0,
    hasDynamicMoving = false, extraPageRequests = null, onDynamicShadowRaster = null,
  } = {}) {
    if (disposed || !enabled || !gpuActive) return { renderedPages: 0, requestedPages: 0, didFeedbackCopy: false };
    allocator.updateClipmaps(camPos3, sunDir3);
    syncClipmapMeta(false);

    // Pass 1 · 屏幕深度按需页请求反馈（Compute 读 mergedDepthView 原子标记 8KB 位掩码，屏幕外 0 请求）
    let didFeedbackCopy = false;
    if (feedbackPipe && mergedDepthView && invVp16) {
      if (lastFbDepthView !== mergedDepthView || lastFbMetaView !== activeMetaView || !fbBg) {
        lastFbDepthView = mergedDepthView; lastFbMetaView = activeMetaView;
        fbBg = device.createBindGroup({
          layout: feedbackPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: fbUniGpu } }, { binding: 1, resource: mergedDepthView },
            { binding: 2, resource: activeMetaView }, { binding: 3, resource: { buffer: reqMaskGpu } },
          ],
        });
      }
      const stepPx = width >= 2560 ? 8 : 4;
      fbUniF32.set(invVp16, 0);
      fbUniU32[16] = Math.max(1, Math.trunc(width)); fbUniU32[17] = Math.max(1, Math.trunc(height));
      fbUniU32[18] = stepPx; fbUniU32[19] = VSM_CLIPMAP_LEVELS;
      device.queue.writeBuffer(fbUniGpu, 0, fbUniBuf);
      encoder.clearBuffer?.(reqMaskGpu, 0, VSM_FEEDBACK_MASK_BYTES);
      const pFb = encoder.beginComputePass();
      pFb.setPipeline(feedbackPipe); pFb.setBindGroup(0, fbBg);
      pFb.dispatchWorkgroups(Math.ceil(Math.ceil(width / stepPx) / 8), Math.ceil(Math.ceil(height / stepPx) / 8), 1);
      pFb.end();
      if (!fbReadbackInFlight && typeof encoder.copyBufferToBuffer === 'function' && typeof reqReadbackGpu?.mapAsync === 'function') {
        encoder.copyBufferToBuffer(reqMaskGpu, 0, reqReadbackGpu, 0, VSM_FEEDBACK_MASK_BYTES);
        didFeedbackCopy = true;
      }
    }

    // 合并 GPU 深度反馈页请求 + 相机前向视锥可见页（确保首帧零延迟出影，同时屏幕外 0 浪费）
    const frustumReqs = allocator.collectFrustumRequestedPages(camPos3, camForward3);
    const mergedReqs = pendingGpuFeedbackPages.length ? [...pendingGpuFeedbackPages, ...frustumReqs] : frustumReqs;
    if (Array.isArray(extraPageRequests) && extraPageRequests.length) mergedReqs.push(...extraPageRequests);
    const anyDyn = Boolean(hasDynamicMoving || dynamicDirty);
    dynamicDirty = false;

    const sched = allocator.processPageRequests(mergedReqs, { forceDynamicAll: false });
    uploadPageTable();

    // Pass 2 · 仅对新申请未缓存页或动态脏页执行精准 128×128 setViewport/setScissorRect 光栅化（depthLoadOp:'load' 绝不伤邻页！）
    const drawVm = instanceCount > 0 && (cullingMask >>> 0) !== 0;
    const instWg = Math.max(1, Math.ceil(Math.max(1, instanceCount) / 64));
    const useSplit = allocator.staticDynamicSplitEnabled;
    for (let i = 0; i < sched.renderJobs.length && i < slotCap; i += 1) {
      const job = sched.renderJobs[i];
      if (job.action === 'render_static') {
        if (drawVm) encodePageCull(encoder, job, i, camPos3, instanceCount, cullingMask, timeSec, instWg);
        const dstView = useSplit ? activeStaticView : activePoolView;
        const firstClr = useSplit ? !staticPoolInitialized : !poolInitialized;
        if (useSplit) staticPoolInitialized = true; else poolInitialized = true;
        const pSt = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: dstView, depthClearValue: 1.0, depthLoadOp: firstClr ? 'clear' : 'load', depthStoreOp: 'store' } });
        pSt.setViewport?.(job.pixelX, job.pixelY, job.pageSize, job.pageSize, 0, 1);
        pSt.setScissorRect?.(job.pixelX, job.pixelY, job.pageSize, job.pageSize);
        if (!firstClr && pageClearPipe) { pSt.setPipeline(pageClearPipe); pSt.draw?.(3, 1, 0, 0); }
        if (drawVm) { pSt.setPipeline(csm.shadowRenderPipeline); pSt.setBindGroup(0, renderBgs[i]); pSt.drawIndirect(shadowIndirects[i], 0); }
        pSt.end();
      }
      const needRestore = Boolean(useSplit && pageCopyPipe && staticCopyBg);
      const needDyn = Boolean((job.hasDynamicOverlay || anyDyn) && typeof onDynamicShadowRaster === 'function');
      if (needRestore || needDyn) {
        const firstAct = !poolInitialized; poolInitialized = true;
        const pAct = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: activePoolView, depthClearValue: 1.0, depthLoadOp: firstAct ? 'clear' : 'load', depthStoreOp: 'store' } });
        pAct.setViewport?.(job.pixelX, job.pixelY, job.pageSize, job.pageSize, 0, 1);
        pAct.setScissorRect?.(job.pixelX, job.pixelY, job.pageSize, job.pageSize);
        if (needRestore) { pAct.setPipeline(pageCopyPipe); pAct.setBindGroup(0, staticCopyBg); pAct.draw?.(3, 1, 0, 0); staticPageRestorePasses += 1; }
        if (needDyn) onDynamicShadowRaster(pAct, job);
        pAct.end();
      }
    }
    return { renderedPages: sched.renderedPages, requestedPages: sched.requestedPages, dynamicDirtyPages: sched.dynamicDirtyPages, didFeedbackCopy };
  }

  /** 在 queue.submit() 后触发非阻塞 GPU 屏幕深度反馈位掩码回读（零帧阻塞）。 */
  function pollFeedbackAfterSubmit(didFeedbackCopy) {
    if (!didFeedbackCopy || !gpuActive || disposed || fbReadbackInFlight) return;
    const rb = reqReadbackGpu;
    if (!rb || typeof rb.mapAsync !== 'function' || typeof globalThis.GPUMapMode === 'undefined') return;
    fbReadbackInFlight = true;
    rb.mapAsync(globalThis.GPUMapMode.READ).then(() => {
      if (!disposed && gpuActive && reqReadbackGpu === rb) {
        const mask = new Uint32Array(rb.getMappedRange());
        pendingGpuFeedbackPages = allocator.decodeFeedbackBitmask(mask, 512);
        rb.unmap();
      }
      fbReadbackInFlight = false;
    }).catch(() => { fbReadbackInFlight = false; });
  }

  function setEnabled(flag) {
    const next = Boolean(flag);
    if (disposed || next === enabled) return enabled;
    enabled = next;
    if (enabled) activateGpuResources();
    else releaseGpuResources();
    return enabled;
  }

  function setPhysicalPoolResolution(requested = 'auto') {
    requestedRes = requested;
    const info = allocator.setPhysicalPoolResolution(requested, deviceMaxTex2D);
    if (gpuActive && info.rebuilt) rebuildPoolTextures(info.effectiveResolution);
    return { ...info, poolGeneration };
  }

  if (initialEnabled) setEnabled(true);

  function dispose() {
    if (disposed) return;
    disposed = true; enabled = false;
    releaseGpuResources();
    fbPoolTex?.destroy(); fbPageTex?.destroy(); fbMetaTex?.destroy();
  }

  return {
    encode, pollFeedbackAfterSubmit, setEnabled, setPhysicalPoolResolution, allocator,
    setDebugOverlay(flag) { debugOverlay = Boolean(flag); return debugOverlay; },
    setStaticDynamicSplit(flag) { allocator.setStaticDynamicSplit(Boolean(flag)); },
    setDynamicCasters(list) { allocator.setDynamicCasters(list); },
    invalidateStaticPages() { allocator.invalidateStaticPages(); poolInitialized = false; staticPoolInitialized = false; },
    markDynamicDirty() { dynamicDirty = true; },
    get isEnabled() { return enabled; },
    get isDebugOverlayEnabled() { return debugOverlay; },
    get physicalPoolView() { return activePoolView || fbPoolView; },
    get staticPoolView() { return activeStaticView || fbPoolView; },
    get pageTableView() { return activePageView || fbPageView; },
    get clipmapMetaView() { return activeMetaView || fbMetaView; },
    get physicalPoolResolution() { return allocator.physicalPoolResolution; },
    get poolGeneration() { return poolGeneration; },
    get staticPageRestorePasses() { return staticPageRestorePasses; },
    get requestedPoolResolution() { return requestedRes; },
    getStats: () => allocator.getStats(enabled, debugOverlay),
    dispose,
  };
}

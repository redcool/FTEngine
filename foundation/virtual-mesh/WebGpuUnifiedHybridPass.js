// WebGpuUnifiedHybridPass.js — 四轨统一 WebGPU 混合渲染 Pass（FT-Instance GPU-Driven + FT-StaticBatch 跨材质 1-DC + FT-SingleObject，L0 · <=340L）。
// 严格落实「单一数据流多轨合靶」架构与决策 #140B/#145 零 BindGroup 抖动 + 四轨同源 BoxLight 受光投影：
//   1. Depth Prepass 写入与 FT-VM 完全一致的 32-bit Reversed-Z 深度缓冲（独立缓存 depthSlotBgs，稳态 0 createBindGroup/帧）；
//   2. encodeAdditionalShadowCasters 向主光复借 csmTex Layer 3..10 投射实时聚光/双聚光阴影（惰性缓存 localShadowBgs，稳态 0 分配）；
//   3. Opaque Shade Pass 与 FT-VM 共享同一 Linear HDR、屏幕阴影图、8×8 Tile BoxLight 与 11 层局部光实时阴影（独立缓存 shadeSlotBgs）！

import { MAX_SHADOW_ATLAS_TILES } from './WebGpuAdditionalLightShadowPass.js';
import {
  WGSL_UNIFIED_HYBRID_SHADER,
  WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER,
} from './WebGpuUnifiedHybridShaders.js';

export { WGSL_UNIFIED_HYBRID_SHADER, WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER };

/** 创建四轨统一 WebGPU 混合渲染子管线（与 FT-VM 共享同一 Reversed-Z 深度、屏幕阴影、8×8 Tile BoxLight 与 11 层局部阴影）。 */
export function createWebGpuUnifiedHybridPass({ device, hdrFormat = 'rgba16float', instanceCuller = null } = {}) {
  const mod = device.createShaderModule({ code: WGSL_UNIFIED_HYBRID_SHADER });
  const localShadowMod = device.createShaderModule({ code: WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER });
  const instVbl = [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] }];
  const staticVbl = [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }];

  const bgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'uint' } },
      { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d' } },
      { binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
    ],
  });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  const lsBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const lsPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [lsBgl] });

  const makePipes = (entry, buffers) => ({
    depth: device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: mod, entryPoint: entry, buffers },
      fragment: { module: mod, entryPoint: 'fsDepthOnly', targets: [] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    }),
    shade: device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: mod, entryPoint: entry, buffers },
      fragment: { module: mod, entryPoint: 'fsShade', targets: [{ format: hdrFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
    }),
  });
  const instPipes = makePipes('vsInstanced', instVbl);
  const staticPipes = makePipes('vsStaticOrSingle', staticVbl);
  const instLocalShadowPipe = device.createRenderPipeline({
    layout: lsPipeLayout, vertex: { module: localShadowMod, entryPoint: 'vsInstLocalShadow', buffers: instVbl },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
  });
  const batchLocalShadowPipe = device.createRenderPipeline({
    layout: lsPipeLayout, vertex: { module: localShadowMod, entryPoint: 'vsBatchLocalShadow', buffers: staticVbl },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
  });

  const dummyStorage = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE });
  const dummyWhiteTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyWhiteTex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyWhiteView = dummyWhiteTex.createView();
  const dummyDepthTex = device.createTexture({ size: [1, 1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyDepthTex }, new Float32Array([0.0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyDepthView = dummyDepthTex.createView();
  const dummyLightsTex = device.createTexture({ size: [4, 1, 1], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const dummyLightsView = dummyLightsTex.createView();
  const dummyTileTex = device.createTexture({ size: [4, 1, 1], format: 'rgba32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const dummyTileView = dummyTileTex.createView();
  const dummyAtlasTex = device.createTexture({ size: [1, 1, 1], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | (GPUTextureUsage.RENDER_ATTACHMENT || 0) });
  const dummyAtlasView = dummyAtlasTex.createView();
  const dummyMetaTex = device.createTexture({ size: [6, 1, 1], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const dummyMetaView = dummyMetaTex.createView();
  const dummyCmpSampler = typeof device.createSampler === 'function'
    ? device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' })
    : { isFallbackCmpSampler: true };

  // 5 槽 Uniform（0..2 = Instance LOD0..2, 3 = StaticBatch, 4 = SingleObject；144B header + 640B addShadow = 784B）
  const UNI_BYTES = 784;
  const uniformSlots = Array.from({ length: 5 }, () => device.createBuffer({ size: UNI_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const uBuf = new ArrayBuffer(UNI_BYTES), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);

  // 惰性按需分配局部光阴影投射 Uniform/BindGroup（8 层 × 2 tier = 16 槽，首帧未投局部影时 0 createBindGroup，投射后永久复用！）
  const lsUniCpu = new ArrayBuffer(80), lsF32 = new Float32Array(lsUniCpu), lsU32 = new Uint32Array(lsUniCpu);
  const lsUniforms = [];
  const lsBindGroups = [];

  const instLodMeshes = [];
  const staticChunks = new Map();
  let singleMesh = null;
  let enableInstance = true, enableStatic = true, enableSingle = true;
  let lastShadowView = null, lastAoView = null, lastMergedDepthView = null;
  let lastLightsView = null, lastTileView = null, lastAtlasView = null, lastMetaView = null, lastCmpSampler = null;
  let depthSlotBgs = [], shadeSlotBgs = [];
  let disposed = false;

  const makeGpuBuf = (typed, usage) => {
    const raw = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const b = device.createBuffer({ size: Math.max(16, (raw.byteLength + 3) & ~3), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, raw);
    return b;
  };

  function setInstanceLodMeshes(meshes) {
    instLodMeshes.forEach((m) => { m.vb?.destroy(); m.ib?.destroy(); });
    instLodMeshes.length = 0;
    for (const m of meshes || []) {
      instLodMeshes.push({
        vb: makeGpuBuf(m.verticesFloat32, GPUBufferUsage.VERTEX),
        ib: makeGpuBuf(m.indicesUint32, GPUBufferUsage.INDEX),
        indexCount: m.indicesUint32.length,
      });
    }
  }

  function uploadStaticChunk(chunkKey, { positions, normals, materialIds, indices, activeIndexCount = indices.length }) {
    const old = staticChunks.get(chunkKey);
    if (old) { old.vb.destroy(); old.ib.destroy(); }
    const vCount = Math.floor(positions.length / 3);
    const interleaved = new Float32Array(vCount * 7);
    for (let i = 0; i < vCount; i += 1) {
      const o = i * 7, o3 = i * 3;
      interleaved[o] = positions[o3]; interleaved[o + 1] = positions[o3 + 1]; interleaved[o + 2] = positions[o3 + 2];
      interleaved[o + 3] = normals[o3]; interleaved[o + 4] = normals[o3 + 1]; interleaved[o + 5] = normals[o3 + 2];
      interleaved[o + 6] = materialIds ? materialIds[i] : 0;
    }
    staticChunks.set(chunkKey, {
      vb: makeGpuBuf(interleaved, GPUBufferUsage.VERTEX),
      ib: makeGpuBuf(indices, GPUBufferUsage.INDEX),
      indexCount: indices.length,
      activeIndexCount: Math.min(indices.length, activeIndexCount),
    });
  }

  function updateStaticChunkIndices(chunkKey, indices, activeIndexCount) {
    const rec = staticChunks.get(chunkKey);
    if (!rec || disposed) return;
    device.queue.writeBuffer(rec.ib, 0, new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
    rec.activeIndexCount = Math.min(rec.indexCount, Math.max(0, Math.trunc(activeIndexCount)));
  }

  function uploadSingleObjectsInterleaved(interleavedFloat32, indicesUint32) {
    const vCount = Math.floor(interleavedFloat32.length / 7);
    if (!singleMesh || vCount > singleMesh.capacityVerts || indicesUint32.length > singleMesh.capacityIndices) {
      singleMesh?.vb?.destroy(); singleMesh?.ib?.destroy();
      singleMesh = {
        vb: makeGpuBuf(interleavedFloat32, GPUBufferUsage.VERTEX),
        ib: makeGpuBuf(indicesUint32, GPUBufferUsage.INDEX),
        indexCount: indicesUint32.length,
        capacityVerts: vCount,
        capacityIndices: indicesUint32.length,
      };
    } else {
      device.queue.writeBuffer(singleMesh.vb, 0, new Uint8Array(interleavedFloat32.buffer, interleavedFloat32.byteOffset, interleavedFloat32.byteLength));
      device.queue.writeBuffer(singleMesh.ib, 0, new Uint8Array(indicesUint32.buffer, indicesUint32.byteOffset, indicesUint32.byteLength));
      singleMesh.indexCount = indicesUint32.length;
    }
  }

  function makeBindGroupSet(sv, av, mdv, lv, tv, atv, mv, cs) {
    const instBuf = instanceCuller?.instanceGpu || dummyStorage;
    const visBuf = instanceCuller?.visibleIdsGpu || dummyStorage;
    return uniformSlots.map((ub) => device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: ub } }, { binding: 1, resource: { buffer: instBuf } },
        { binding: 2, resource: { buffer: visBuf } }, { binding: 3, resource: sv },
        { binding: 4, resource: av }, { binding: 5, resource: mdv },
        { binding: 6, resource: lv }, { binding: 7, resource: tv },
        { binding: 8, resource: atv }, { binding: 9, resource: cs }, { binding: 10, resource: mv },
      ],
    }));
  }

  function ensureDepthBindGroups() {
    if (depthSlotBgs.length === 5) return depthSlotBgs;
    depthSlotBgs = makeBindGroupSet(dummyWhiteView, dummyWhiteView, dummyDepthView, dummyLightsView, dummyTileView, dummyAtlasView, dummyMetaView, dummyCmpSampler);
    return depthSlotBgs;
  }

  function ensureShadeBindGroups(ssShadowView, ssAoView, mergedDepthView, lightsView, tileView, atlasView, metaView, cmpSamp) {
    const sv = ssShadowView || dummyWhiteView, av = ssAoView || dummyWhiteView, mdv = mergedDepthView || dummyDepthView;
    const lv = lightsView || dummyLightsView, tv = tileView || dummyTileView;
    const atv = atlasView || dummyAtlasView, mv = metaView || dummyMetaView, cs = cmpSamp || dummyCmpSampler;
    if (lastShadowView === sv && lastAoView === av && lastMergedDepthView === mdv && lastLightsView === lv && lastTileView === tv && lastAtlasView === atv && lastMetaView === mv && lastCmpSampler === cs && shadeSlotBgs.length === 5) {
      return shadeSlotBgs;
    }
    lastShadowView = sv; lastAoView = av; lastMergedDepthView = mdv; lastLightsView = lv; lastTileView = tv; lastAtlasView = atv; lastMetaView = mv; lastCmpSampler = cs;
    shadeSlotBgs = makeBindGroupSet(sv, av, mdv, lv, tv, atv, mv, cs);
    return shadeSlotBgs;
  }

  function ensureLocalShadowSlot(keyIdx) {
    if (!lsBindGroups[keyIdx]) {
      const ub = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const instBuf = instanceCuller?.instanceGpu || dummyStorage;
      const visBuf = instanceCuller?.visibleIdsGpu || dummyStorage;
      lsUniforms[keyIdx] = ub;
      lsBindGroups[keyIdx] = device.createBindGroup({
        layout: lsBgl,
        entries: [
          { binding: 0, resource: { buffer: ub } },
          { binding: 1, resource: { buffer: instBuf } },
          { binding: 2, resource: { buffer: visBuf } },
        ],
      });
    }
    return { ub: lsUniforms[keyIdx], bg: lsBindGroups[keyIdx] };
  }

  function writeSlotUniform(slotIdx, f, modeFlag, tierIdx = 0) {
    uF32.set(f.vp16, 0);
    uF32[16] = f.camPos3[0]; uF32[17] = f.camPos3[1]; uF32[18] = f.camPos3[2]; uF32[19] = f.fogDensity ?? 0.002;
    uF32[20] = f.sunDir3[0]; uF32[21] = f.sunDir3[1]; uF32[22] = f.sunDir3[2]; uF32[23] = f.sunIntensity ?? 3.1;
    uF32[24] = f.sunColor3?.[0] ?? 1.0; uF32[25] = f.sunColor3?.[1] ?? 0.93; uF32[26] = f.sunColor3?.[2] ?? 0.80; uF32[27] = f.timeSec ?? 0;
    uF32[28] = f.width; uF32[29] = f.height; uF32[30] = f.ssShadowView ? 1.0 : 0.0; uF32[31] = modeFlag;
    uU32[32] = tierIdx; uU32[33] = instanceCuller?.maxPerTier || 1; uU32[34] = f.viewMode || 0; uU32[35] = 0;
    if (f.addShadowVPs && f.addShadowVPs.length >= 128) uF32.set(f.addShadowVPs.subarray(0, 128), 36); else uF32.fill(0, 36, 164);
    if (f.addShadowParams && f.addShadowParams.length >= 32) uF32.set(f.addShadowParams.subarray(0, 32), 164); else uF32.fill(0, 164, 196);
    device.queue.writeBuffer(uniformSlots[slotIdx], 0, uBuf);
  }

  function drawTracks(pass, isDepthOnly, bgs) {
    let drawCalls = 0;
    if (enableInstance && instanceCuller && instLodMeshes.length > 0) {
      pass.setPipeline(isDepthOnly ? instPipes.depth : instPipes.shade);
      const tiers = Math.min(3, instLodMeshes.length);
      for (let t = 0; t < tiers; t += 1) {
        pass.setBindGroup(0, bgs[t]);
        pass.setVertexBuffer(0, instLodMeshes[t].vb);
        pass.setIndexBuffer(instLodMeshes[t].ib, 'uint32');
        pass.drawIndexedIndirect(instanceCuller.indirectArgsGpu, instanceCuller.getIndirectOffsetBytes(t));
        drawCalls += 1;
      }
    }
    if (enableStatic && staticChunks.size > 0) {
      pass.setPipeline(isDepthOnly ? staticPipes.depth : staticPipes.shade);
      pass.setBindGroup(0, bgs[3]);
      for (const ch of staticChunks.values()) {
        if (ch.activeIndexCount <= 0) continue;
        pass.setVertexBuffer(0, ch.vb); pass.setIndexBuffer(ch.ib, 'uint32');
        pass.drawIndexed(ch.activeIndexCount); drawCalls += 1;
      }
    }
    if (enableSingle && singleMesh && singleMesh.indexCount > 0) {
      pass.setPipeline(isDepthOnly ? staticPipes.depth : staticPipes.shade);
      pass.setBindGroup(0, bgs[4]);
      pass.setVertexBuffer(0, singleMesh.vb); pass.setIndexBuffer(singleMesh.ib, 'uint32');
      pass.drawIndexed(singleMesh.indexCount); drawCalls += 1;
    }
    return drawCalls;
  }

  function encodeDepthPrepass(encoder, f) {
    if (disposed || !f.depthView) return 0;
    const bgs = ensureDepthBindGroups();
    for (let t = 0; t < 3; t += 1) writeSlotUniform(t, f, 0.0, t);
    writeSlotUniform(3, f, 1.0, 0);
    writeSlotUniform(4, f, 2.0, 0);
    const pass = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: f.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    const dc = drawTracks(pass, true, bgs);
    pass.end();
    return dc;
  }

  function encodeAdditionalShadowCasters(depthPass, sliceInfo) {
    if (disposed || !depthPass || !sliceInfo) return 0;
    const s = Math.max(0, Math.min(MAX_SHADOW_ATLAS_TILES - 1, (sliceInfo.tileIndex ?? sliceInfo.sliceIndex) | 0));
    let dc = 0;
    if (enableInstance && instanceCuller && instLodMeshes.length > 0) {
      depthPass.setPipeline(instLocalShadowPipe);
      const tiers = Math.min(2, instLodMeshes.length);
      for (let t = 0; t < tiers; t += 1) {
        const slot = ensureLocalShadowSlot(s * 3 + t);
        lsF32.set(sliceInfo.vp16, 0);
        lsU32[16] = t; lsU32[17] = instanceCuller.maxPerTier || 1; lsU32[18] = 0; lsU32[19] = 0;
        device.queue.writeBuffer(slot.ub, 0, lsUniCpu);
        depthPass.setBindGroup(0, slot.bg);
        depthPass.setVertexBuffer(0, instLodMeshes[t].vb);
        depthPass.setIndexBuffer(instLodMeshes[t].ib, 'uint32');
        depthPass.drawIndexedIndirect(instanceCuller.indirectArgsGpu, instanceCuller.getIndirectOffsetBytes(t));
        dc += 1;
      }
    }
    const batchSlot = ensureLocalShadowSlot(s * 3 + 2);
    lsF32.set(sliceInfo.vp16, 0); lsU32[16] = 0; lsU32[17] = 1; lsU32[18] = 0; lsU32[19] = 0;
    device.queue.writeBuffer(batchSlot.ub, 0, lsUniCpu);
    if (enableStatic && staticChunks.size > 0) {
      depthPass.setPipeline(batchLocalShadowPipe);
      depthPass.setBindGroup(0, batchSlot.bg);
      for (const ch of staticChunks.values()) {
        if (ch.activeIndexCount > 0) { depthPass.setVertexBuffer(0, ch.vb); depthPass.setIndexBuffer(ch.ib, 'uint32'); depthPass.drawIndexed(ch.activeIndexCount); dc += 1; }
      }
    }
    if (enableSingle && singleMesh && singleMesh.indexCount > 0) {
      depthPass.setPipeline(batchLocalShadowPipe);
      depthPass.setBindGroup(0, batchSlot.bg);
      depthPass.setVertexBuffer(0, singleMesh.vb); depthPass.setIndexBuffer(singleMesh.ib, 'uint32');
      depthPass.drawIndexed(singleMesh.indexCount); dc += 1;
    }
    return dc;
  }

  function encodeOpaqueShade(encoder, f) {
    if (disposed || !f.hdrView || !f.depthView) return 0;
    const bgs = ensureShadeBindGroups(f.ssShadowView, f.ssAoContactView, f.mergedDepthView, f.lightsTexView, f.tileLightView, f.shadowAtlasView, f.shadowMetaView, f.shadowCmpSampler);
    for (let t = 0; t < 3; t += 1) writeSlotUniform(t, f, 0.0, t);
    writeSlotUniform(3, f, 1.0, 0);
    writeSlotUniform(4, f, 2.0, 0);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: f.hdrView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: f.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    const dc = drawTracks(pass, false, bgs);
    pass.end();
    return dc;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    instLodMeshes.forEach((m) => { m.vb?.destroy(); m.ib?.destroy(); });
    for (const ch of staticChunks.values()) { ch.vb?.destroy(); ch.ib?.destroy(); }
    staticChunks.clear();
    singleMesh?.vb?.destroy(); singleMesh?.ib?.destroy();
    uniformSlots.forEach((b) => b.destroy());
    lsUniforms.forEach((b) => b?.destroy());
    [dummyStorage, dummyWhiteTex, dummyDepthTex, dummyLightsTex, dummyTileTex, dummyAtlasTex, dummyMetaTex].forEach((r) => r.destroy());
  }

  return {
    setInstanceLodMeshes, uploadStaticChunk, updateStaticChunkIndices, uploadSingleObjectsInterleaved,
    encodeDepthPrepass, encodeAdditionalShadowCasters, encodeOpaqueShade, dispose,
    setTracksEnabled({ instance, staticBatch, singleObject } = {}) {
      if (instance !== undefined) enableInstance = Boolean(instance);
      if (staticBatch !== undefined) enableStatic = Boolean(staticBatch);
      if (singleObject !== undefined) enableSingle = Boolean(singleObject);
    },
    getStats: () => ({
      enableInstance, enableStatic, enableSingle,
      instanceLodTiers: instLodMeshes.length,
      staticChunkDrawCalls: [...staticChunks.values()].filter((c) => c.activeIndexCount > 0).length,
      singleObjectTris: Math.floor((singleMesh?.indexCount || 0) / 3),
    }),
  };
}

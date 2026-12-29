// WebGpuUnifiedHybridPass.js — 四轨统一 WebGPU 混合渲染 Pass（FT-Instance GPU-Driven + FT-StaticBatch 跨材质 1-DC + FT-SingleObject，L0 foundation/virtual-mesh · <=420L）。
// 严格落实「单一数据流多轨合靶」架构：
//   1. Depth Prepass 写入与 FT-VM 完全一致的 32-bit Reversed-Z 深度缓冲 → 自动参与 GTAO 接触阴影、屏幕阴影图与水体深度混合；
//   2. Opaque Shade Pass 与 FT-VM 共享同一 Linear HDR 目标、同一 ssShadowView 屏幕阴影图、同一 Single-Source FT_PBR 核心方程（来自 foundation/pbr-core/FtPbrCoreMath.js）！

import { buildFtPbrCoreWgsl } from '../pbr-core/FtPbrCoreMath.js';

const PBR_CORE_WGSL = buildFtPbrCoreWgsl();

export const WGSL_UNIFIED_HYBRID_SHADER = /* wgsl */ `
struct HybridUniforms {
  viewProj : mat4x4<f32>,
  camPosAndFog : vec4<f32>,         // xyz = camPos, w = fogDensity
  sunDirAndInt : vec4<f32>,         // xyz = sunDir, w = sunIntensity
  sunColorAndTime : vec4<f32>,      // rgb = sunColor, w = timeSec
  screenAndFlags : vec4<f32>,       // x = width, y = height, z = ssShadowOn, w = mode (0=inst, 1=static, 2=single)
  tierAndStride : vec4<u32>,        // x = tierIdx, y = maxPerTier, z = viewMode, w = 0
};
struct GpuInstanceItem {
  posAndRadius : vec4<f32>,
  yawAndScale : vec4<f32>,
  colorAndMat : vec4<f32>,
  lodAndFlags : vec4<f32>,
};
struct HybridVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) worldNorm : vec3<f32>,
  @location(2) baseColor : vec3<f32>,
  @location(3) matParams : vec4<f32>, // x = roughness, y = metallic, z = matId, w = trackId (1=inst,2=static,3=single)
};

@group(0) @binding(0) var<uniform> uHyb : HybridUniforms;
@group(0) @binding(1) var<storage, read> instances : array<GpuInstanceItem>;
@group(0) @binding(2) var<storage, read> visibleIds : array<u32>;
@group(0) @binding(3) var ssShadowTex : texture_2d<f32>;
@group(0) @binding(4) var ssAoTex : texture_2d<f32>;
@group(0) @binding(5) var mergedDepthTex : texture_2d<f32>;

${PBR_CORE_WGSL}

fn resolveMaterialStyle(matId : u32, tint : vec3<f32>) -> vec3<f32> {
  let id = matId % 6u;
  if (id == 0u) { return tint * vec3<f32>(0.92, 0.88, 0.82); } // 金属钢甲
  if (id == 1u) { return tint * vec3<f32>(0.76, 0.52, 0.34); } // 荒漠原木/陶土
  if (id == 2u) { return tint * vec3<f32>(0.68, 0.44, 0.32); } // 峡谷红砂岩
  if (id == 3u) { return tint * vec3<f32>(0.96, 0.50, 0.16); } // 工程涂装
  if (id == 4u) { return tint * vec3<f32>(0.95, 0.78, 0.36); } // 抛光金铜
  return tint * vec3<f32>(0.36, 0.86, 0.96);                   // 能源晶体
}

fn resolveRoughMetal(matId : u32) -> vec2<f32> {
  let id = matId % 6u;
  if (id == 0u) { return vec2<f32>(0.26, 0.92); }
  if (id == 1u) { return vec2<f32>(0.66, 0.04); }
  if (id == 2u) { return vec2<f32>(0.84, 0.02); }
  if (id == 3u) { return vec2<f32>(0.24, 0.08); }
  if (id == 4u) { return vec2<f32>(0.22, 0.94); }
  return vec2<f32>(0.18, 0.35);
}

@vertex
fn vsInstanced(
  @location(0) pos : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @builtin(instance_index) iid : u32
) -> HybridVsOut {
  var o : HybridVsOut;
  let slot = uHyb.tierAndStride.x * uHyb.tierAndStride.y + iid;
  let instIdx = select(0u, visibleIds[slot], slot < arrayLength(&visibleIds));
  let inst = instances[min(instIdx, max(1u, arrayLength(&instances)) - 1u)];
  let cy = cos(inst.yawAndScale.x);
  let sy = sin(inst.yawAndScale.x);
  let sp = pos * inst.yawAndScale.yzw;
  let rp = vec3<f32>(sp.x * cy - sp.z * sy, sp.y, sp.x * sy + sp.z * cy);
  let wp = inst.posAndRadius.xyz + rp;
  let wn = normalize(vec3<f32>(norm.x * cy - norm.z * sy, norm.y, norm.x * sy + norm.z * cy));
  var clip = uHyb.viewProj * vec4<f32>(wp, 1.0);
  clip.z = (clip.w - clip.z) * 0.5;
  o.clipPos = clip;
  o.worldPos = wp;
  o.worldNorm = wn;
  let matId = u32(max(0.0, inst.colorAndMat.w));
  o.baseColor = resolveMaterialStyle(matId, inst.colorAndMat.rgb);
  let rm = resolveRoughMetal(matId);
  o.matParams = vec4<f32>(rm.x, rm.y, f32(matId), 1.0);
  return o;
}

@vertex
fn vsStaticOrSingle(
  @location(0) pos : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) matIdF : f32
) -> HybridVsOut {
  var o : HybridVsOut;
  let wp = pos;
  var clip = uHyb.viewProj * vec4<f32>(wp, 1.0);
  clip.z = (clip.w - clip.z) * 0.5;
  o.clipPos = clip;
  o.worldPos = wp;
  o.worldNorm = normalize(norm);
  let matId = u32(max(0.0, matIdF));
  o.baseColor = resolveMaterialStyle(matId, vec3<f32>(1.0));
  let rm = resolveRoughMetal(matId);
  o.matParams = vec4<f32>(rm.x, rm.y, f32(matId), select(2.0, 3.0, uHyb.screenAndFlags.w > 1.5));
  return o;
}

@fragment
fn fsDepthOnly() {}

@fragment
fn fsShade(in : HybridVsOut) -> @location(0) vec4<f32> {
  // 严格在 Uniform 控制流顶部求屏幕导数与合流深度比较（包含 FT-VM SW 软光栅深度，杜绝前后穿透！）
  let n = normalize(in.worldNorm);
  let dndx = dpdx(n);
  let dndy = dpdy(n);
  let px = vec2<i32>(clamp(i32(in.clipPos.x), 0, max(0, i32(uHyb.screenAndFlags.x) - 1)), clamp(i32(in.clipPos.y), 0, max(0, i32(uHyb.screenAndFlags.y) - 1)));
  let mDim = textureDimensions(mergedDepthTex);
  if (mDim.x > 1u && mDim.y > 1u) {
    let mergedD = textureLoad(mergedDepthTex, min(px, vec2<i32>(i32(mDim.x) - 1, i32(mDim.y) - 1)), 0).r;
    if (in.clipPos.z + 0.00004 < mergedD) { discard; }
  }
  let trackId = u32(in.matParams.w + 0.5);
  let vm = uHyb.tierAndStride.z;
  if (vm == 6u) {
    if (trackId == 1u) { return vec4<f32>(0.18, 0.92, 0.42, 1.0); } // FT-Instance = 翠绿
    if (trackId == 2u) { return vec4<f32>(0.98, 0.68, 0.14, 1.0); } // FT-StaticBatch = 琥珀橙
    return vec4<f32>(0.96, 0.24, 0.62, 1.0);                         // FT-SingleObject = 玫红
  }
  let v = normalize(uHyb.camPosAndFog.xyz - in.worldPos);
  let l = normalize(uHyb.sunDirAndInt.xyz);
  let rough = ftPbrSpecularAaRoughness(in.matParams.x, dot(dndx, dndx) + dot(dndy, dndy));
  let metal = in.matParams.y;
  let linAlb = in.baseColor * in.baseColor;
  let shadow = select(1.0, textureLoad(ssShadowTex, px, 0).r, uHyb.screenAndFlags.z > 0.5);
  let aoDim = textureDimensions(ssAoTex);
  let aoPx = vec2<i32>(clamp(px.x * i32(aoDim.x) / max(1, i32(uHyb.screenAndFlags.x)), 0, max(0, i32(aoDim.x) - 1)), clamp(px.y * i32(aoDim.y) / max(1, i32(uHyb.screenAndFlags.y)), 0, max(0, i32(aoDim.y) - 1)));
  let aoSample = textureLoad(ssAoTex, aoPx, 0);
  let ao = clamp(aoSample.a, 0.25, 1.0);
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let bnLenSq = dot(rawBn, rawBn);
  let shDir = select(n, normalize(mix(n, rawBn * inverseSqrt(max(bnLenSq, 1e-4)), f32(uHyb.tierAndStride.w == 0u))), bnLenSq >= 0.05);
  let direct = ftPbrEvalDirect(n, v, l, linAlb, rough, metal, 0u, 0.0) * (uHyb.sunColorAndTime.rgb * uHyb.sunDirAndInt.w);
  let hemiSky = mix(vec3<f32>(0.24, 0.19, 0.15), vec3<f32>(0.42, 0.56, 0.78), shDir.y * 0.5 + 0.5);
  let amb = linAlb * (1.0 - metal * 0.65) * hemiSky * 0.42 * ao + mix(vec3<f32>(0.04), linAlb, metal) * hemiSky * (1.0 - rough * 0.65) * 0.28 * ao;
  var col = direct * shadow + amb;
  if (u32(in.matParams.z + 0.5) == 11u) {
    let fire = 0.85 + 0.15 * sin(uHyb.sunColorAndTime.w * 4.2 + in.worldPos.y * 1.3);
    col = col + vec3<f32>(3.6, 0.72, 0.14) * fire;
  } else if (u32(in.matParams.z + 0.5) % 6u == 5u) {
    let pulse = 0.75 + 0.25 * sin(uHyb.sunColorAndTime.w * 3.0 + in.worldPos.y * 0.5);
    col = col + vec3<f32>(0.18, 0.82, 1.0) * 1.15 * pulse;
  }
  let dist = length(uHyb.camPosAndFog.xyz - in.worldPos);
  let fogF = 1.0 - exp(-dist * uHyb.camPosAndFog.w);
  col = mix(col, vec3<f32>(0.46, 0.36, 0.28), clamp(fogF, 0.0, 0.85));
  return vec4<f32>(col, 1.0);
}
`;

/** 创建四轨统一 WebGPU 混合渲染子管线（与 FT-VM 共享同一 Reversed-Z 深度、同一屏幕阴影图与同一 Linear HDR）。 */
export function createWebGpuUnifiedHybridPass({ device, hdrFormat = 'rgba16float', instanceCuller = null }) {
  const mod = device.createShaderModule({ code: WGSL_UNIFIED_HYBRID_SHADER });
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
    ],
  });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  const makePipes = (entry, buffers) => ({
    depth: device.createRenderPipeline({
      layout: pipeLayout,
      vertex: { module: mod, entryPoint: entry, buffers },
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

  const dummyStorage = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE });
  const dummyWhiteTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyWhiteTex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyWhiteView = dummyWhiteTex.createView();
  const dummyDepthTex = device.createTexture({ size: [1, 1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyDepthTex }, new Float32Array([0.0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyDepthView = dummyDepthTex.createView();
  // 5 槽 Uniform（0..2 = Instance LOD0..2, 3 = StaticBatch, 4 = SingleObject）避免同帧 writeBuffer 互相覆盖
  const uniformSlots = Array.from({ length: 5 }, () => device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const uBuf = new ArrayBuffer(144), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);

  const instLodMeshes = [];   // [{ vb, ib, indexCount }]
  const staticChunks = new Map(); // chunkKey -> { vb, ib, indexCount, activeIndexCount }
  let singleMesh = null;      // { vb, ib, indexCount, capacityVerts }
  let enableInstance = true, enableStatic = true, enableSingle = true;
  let lastShadowView = null, lastAoView = null, lastMergedDepthView = null, depthSlotBgs = [], shadeSlotBgs = [];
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

  function makeBindGroupSet(sv, av, mdv) {
    const instBuf = instanceCuller?.instanceGpu || dummyStorage;
    const visBuf = instanceCuller?.visibleIdsGpu || dummyStorage;
    return uniformSlots.map((ub) => device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: ub } },
        { binding: 1, resource: { buffer: instBuf } },
        { binding: 2, resource: { buffer: visBuf } },
        { binding: 3, resource: sv },
        { binding: 4, resource: av },
        { binding: 5, resource: mdv },
      ],
    }));
  }

  function ensureDepthBindGroups() {
    if (depthSlotBgs.length !== 5) depthSlotBgs = makeBindGroupSet(dummyWhiteView, dummyWhiteView, dummyDepthView);
    return depthSlotBgs;
  }

  function ensureShadeBindGroups(ssShadowView, ssAoView, mergedDepthView) {
    const sv = ssShadowView || dummyWhiteView;
    const av = ssAoView || dummyWhiteView;
    const mdv = mergedDepthView || dummyDepthView;
    if (lastShadowView === sv && lastAoView === av && lastMergedDepthView === mdv && shadeSlotBgs.length === 5) return shadeSlotBgs;
    lastShadowView = sv; lastAoView = av; lastMergedDepthView = mdv;
    shadeSlotBgs = makeBindGroupSet(sv, av, mdv);
    return shadeSlotBgs;
  }

  function writeSlotUniform(slotIdx, f, modeFlag, tierIdx = 0) {
    uF32.set(f.vp16, 0);
    uF32[16] = f.camPos3[0]; uF32[17] = f.camPos3[1]; uF32[18] = f.camPos3[2]; uF32[19] = f.fogDensity ?? 0.002;
    uF32[20] = f.sunDir3[0]; uF32[21] = f.sunDir3[1]; uF32[22] = f.sunDir3[2]; uF32[23] = f.sunIntensity ?? 3.1;
    uF32[24] = f.sunColor3?.[0] ?? 1.0; uF32[25] = f.sunColor3?.[1] ?? 0.93; uF32[26] = f.sunColor3?.[2] ?? 0.80; uF32[27] = f.timeSec ?? 0;
    uF32[28] = f.width; uF32[29] = f.height; uF32[30] = f.ssShadowView ? 1.0 : 0.0; uF32[31] = modeFlag;
    uU32[32] = tierIdx; uU32[33] = instanceCuller?.maxPerTier || 1; uU32[34] = f.viewMode || 0; uU32[35] = 0;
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
        pass.setVertexBuffer(0, ch.vb);
        pass.setIndexBuffer(ch.ib, 'uint32');
        pass.drawIndexed(ch.activeIndexCount);
        drawCalls += 1;
      }
    }
    if (enableSingle && singleMesh && singleMesh.indexCount > 0) {
      pass.setPipeline(isDepthOnly ? staticPipes.depth : staticPipes.shade);
      pass.setBindGroup(0, bgs[4]);
      pass.setVertexBuffer(0, singleMesh.vb);
      pass.setIndexBuffer(singleMesh.ib, 'uint32');
      pass.drawIndexed(singleMesh.indexCount);
      drawCalls += 1;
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

  function encodeOpaqueShade(encoder, f) {
    if (disposed || !f.hdrView || !f.depthView) return 0;
    const bgs = ensureShadeBindGroups(f.ssShadowView, f.ssAoContactView, f.mergedDepthView);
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
    dummyStorage.destroy(); dummyWhiteTex.destroy(); dummyDepthTex.destroy();
  }

  return {
    setInstanceLodMeshes, uploadStaticChunk, updateStaticChunkIndices, uploadSingleObjectsInterleaved,
    encodeDepthPrepass, encodeOpaqueShade, dispose,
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

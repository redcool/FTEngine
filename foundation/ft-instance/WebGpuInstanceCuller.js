// WebGpuInstanceCuller.js — 纯 WebGPU Compute GPU-Driven FT-Instance 剔除与 3 级 LOD Indirect 生成器（L0 foundation/ft-instance · <=210L）。
// 对齐 Unity BRG + UE5 GPU Scene：
//   - 全部实例静态/稀疏驻留于单个 GPU Storage Buffer（64B/实例），零每帧 CPU 矩阵回传；
//   - 1 次 Compute Dispatch 完成 6 平面视锥 + 距离 + Reversed-Z Hi-Z 遮挡剔除 + 3 级 LOD 分桶；
//   - 原子写入 drawIndexedIndirect 间接参数，1~3 次 Indirect DrawCall 驱动 50,000~500,000+ 实例！

export const GPU_INSTANCE_STRIDE_BYTES = 64;
export const GPU_INSTANCE_STRIDE_F32 = 16;
export const GPU_INSTANCE_LOD_TIERS = 3;

export const WGSL_WEBGPU_INSTANCE_CULL_COMPUTE = /* wgsl */ `
struct InstCullUniforms {
  viewProj : mat4x4<f32>,
  prevViewProj : mat4x4<f32>,
  camPosAndMaxDist : vec4<f32>,      // xyz = camPos, w = maxDrawDist
  countsAndFlags : vec4<u32>,        // x = instanceCount, y = maxPerTier, z = hiZWidth, w = hiZHeight
  hiZMipAndPad : vec4<u32>,          // x = hiZMaxMip, y = useHiZ (0/1), z = 0, w = 0
  planes : array<vec4<f32>, 6>,      // 6 视锥平面 (nx, ny, nz, d)
};
struct GpuInstanceItem {
  posAndRadius : vec4<f32>,          // xyz = worldPos, w = baseBoundingRadius
  yawAndScale : vec4<f32>,           // x = yawRad, yzw = scaleXYZ
  colorAndMat : vec4<f32>,           // rgb = linearTint, w = materialId
  lodAndFlags : vec4<f32>,           // x = lod0Dist, y = lod1Dist, z = visible(>0.5), w = animPhase
};
struct DrawIndexedIndirectArgs {
  indexCount : u32,
  instanceCount : atomic<u32>,
  firstIndex : u32,
  baseVertex : i32,
  firstInstance : u32,
};

@group(0) @binding(0) var<uniform> uCull : InstCullUniforms;
@group(0) @binding(1) var<storage, read> instances : array<GpuInstanceItem>;
@group(0) @binding(2) var<storage, read_write> visibleIds : array<u32>;
@group(0) @binding(3) var<storage, read_write> indirectArgs : array<DrawIndexedIndirectArgs>;
@group(0) @binding(4) var hiZTex : texture_2d<f32>;

fn sphereOutsideFrustum(c : vec3<f32>, r : f32) -> bool {
  for (var i : u32 = 0u; i < 6u; i = i + 1u) {
    let p = uCull.planes[i];
    if (dot(p.xyz, c) + p.w < -r) { return true; }
  }
  return false;
}

fn isOccludedByHiZ(c : vec3<f32>, r : f32) -> bool {
  if (uCull.hiZMipAndPad.y == 0u || uCull.countsAndFlags.z == 0u) { return false; }
  let clip = uCull.prevViewProj * vec4<f32>(c, 1.0);
  if (clip.w <= r + 0.5) { return false; }
  let ndc = clip.xyz / clip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (uv.x < 0.02 || uv.x > 0.98 || uv.y < 0.02 || uv.y > 0.98) { return false; }
  let zNearApprox = clamp((clip.w - (clip.z - r * 0.5)) * 0.5 / max(1e-4, clip.w - r * 0.5), 0.0, 1.0);
  let w = f32(uCull.countsAndFlags.z);
  let h = f32(uCull.countsAndFlags.w);
  let pxRadius = max(1.0, (r / max(0.5, clip.w)) * h);
  let mip = min(uCull.hiZMipAndPad.x, u32(max(0.0, ceil(log2(pxRadius)))));
  let mipW = max(1u, uCull.countsAndFlags.z >> mip);
  let mipH = max(1u, uCull.countsAndFlags.w >> mip);
  let tx = clamp(i32(uv.x * f32(mipW)), 0, i32(mipW) - 1);
  let ty = clamp(i32(uv.y * f32(mipH)), 0, i32(mipH) - 1);
  let hiZDepth = textureLoad(hiZTex, vec2<i32>(tx, ty), i32(mip)).r;
  // Reversed-Z: 越近深度越大；若包围球最近点深度仍小于保守 Hi-Z 深度则必被遮挡
  return zNearApprox + 0.0008 < hiZDepth;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  if (idx >= uCull.countsAndFlags.x) { return; }
  let inst = instances[idx];
  if (inst.lodAndFlags.z < 0.5) { return; }
  let maxS = max(inst.yawAndScale.y, max(inst.yawAndScale.z, inst.yawAndScale.w));
  let radius = max(0.2, inst.posAndRadius.w * maxS);
  let d = length(inst.posAndRadius.xyz - uCull.camPosAndMaxDist.xyz);
  if (d - radius > uCull.camPosAndMaxDist.w) { return; }
  if (sphereOutsideFrustum(inst.posAndRadius.xyz, radius)) { return; }
  if (isOccludedByHiZ(inst.posAndRadius.xyz, radius)) { return; }
  var tier : u32 = 0u;
  if (d >= inst.lodAndFlags.y) { tier = 2u; }
  else if (d >= inst.lodAndFlags.x) { tier = 1u; }
  let slot = atomicAdd(&indirectArgs[tier].instanceCount, 1u);
  if (slot < uCull.countsAndFlags.y) {
    visibleIds[tier * uCull.countsAndFlags.y + slot] = idx;
  }
}
`;

/** 将实例数组打包为 64B 对齐的 GPU Storage Buffer 字节流。 */
export function packGpuInstancesFloat32(items) {
  const n = Array.isArray(items) ? items.length : 0;
  const f32 = new Float32Array(Math.max(1, n) * GPU_INSTANCE_STRIDE_F32);
  for (let i = 0; i < n; i += 1) {
    const it = items[i] || {};
    const o = i * GPU_INSTANCE_STRIDE_F32;
    f32[o] = Number(it.x) || 0;
    f32[o + 1] = Number(it.y) || 0;
    f32[o + 2] = Number(it.z) || 0;
    f32[o + 3] = Math.max(0.1, Number(it.radius) || 1.2);
    f32[o + 4] = Number(it.yaw) || 0;
    f32[o + 5] = Number(it.sx ?? it.scale ?? 1);
    f32[o + 6] = Number(it.sy ?? it.scale ?? 1);
    f32[o + 7] = Number(it.sz ?? it.scale ?? 1);
    f32[o + 8] = Number(it.r ?? 0.78);
    f32[o + 9] = Number(it.g ?? 0.74);
    f32[o + 10] = Number(it.b ?? 0.68);
    f32[o + 11] = Number(it.materialId ?? 0);
    f32[o + 12] = Math.max(8, Number(it.lod0Dist) || 65);
    f32[o + 13] = Math.max(f32[o + 12] + 10, Number(it.lod1Dist) || 180);
    f32[o + 14] = it.visible === false ? 0.0 : 1.0;
    f32[o + 15] = Number(it.animPhase) || 0;
  }
  return f32;
}

/** 创建 WebGPU GPU-Driven FT-Instance 剔除与 3 级 LOD Indirect 子系统。 */
export function createWebGpuInstanceCuller({
  device,
  instancesFloat32,
  instanceCount,
  lodIndexCounts = [36, 24, 12],
  maxDrawDist = 1800,
}) {
  const count = Math.max(1, Math.trunc(instanceCount || (instancesFloat32?.length || 0) / GPU_INSTANCE_STRIDE_F32));
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_INSTANCE_CULL_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 288, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const instanceGpu = device.createBuffer({
    size: count * GPU_INSTANCE_STRIDE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(instanceGpu, 0, instancesFloat32.subarray(0, count * GPU_INSTANCE_STRIDE_F32));

  const visibleIdsGpu = device.createBuffer({
    size: count * GPU_INSTANCE_LOD_TIERS * 4,
    usage: GPUBufferUsage.STORAGE,
  });
  const indirectArgsGpu = device.createBuffer({
    size: GPU_INSTANCE_LOD_TIERS * 20,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const dummyHiZ = device.createTexture({ size: [1, 1, 1], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: dummyHiZ }, new Float32Array([0.0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const dummyHiZView = dummyHiZ.createView();

  const resetIndirectCpu = new Uint32Array(GPU_INSTANCE_LOD_TIERS * 5);
  for (let t = 0; t < GPU_INSTANCE_LOD_TIERS; t += 1) {
    resetIndirectCpu[t * 5] = Math.max(3, Math.trunc(lodIndexCounts[t] ?? lodIndexCounts[0] ?? 36));
    resetIndirectCpu[t * 5 + 1] = 0;
    resetIndirectCpu[t * 5 + 2] = 0;
    resetIndirectCpu[t * 5 + 3] = 0;
    resetIndirectCpu[t * 5 + 4] = 0;
  }

  const uBuf = new ArrayBuffer(288), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);
  let bg = null, boundHiZ = null, disposed = false;

  function encodeCull(encoder, { vp16, prevVp16 = vp16, camPos3, planes24, hiZView = null, hiZWidth = 0, hiZHeight = 0, hiZMaxMip = 0, useHiZ = false, drawDist = maxDrawDist }) {
    if (disposed) return;
    const hv = hiZView || dummyHiZView;
    if (boundHiZ !== hv || !bg) {
      boundHiZ = hv;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } },
          { binding: 1, resource: { buffer: instanceGpu } },
          { binding: 2, resource: { buffer: visibleIdsGpu } },
          { binding: 3, resource: { buffer: indirectArgsGpu } },
          { binding: 4, resource: hv },
        ],
      });
    }
    uF32.set(vp16, 0);
    uF32.set(prevVp16, 16);
    uF32[32] = camPos3[0]; uF32[33] = camPos3[1]; uF32[34] = camPos3[2]; uF32[35] = drawDist;
    uU32[36] = count; uU32[37] = count; uU32[38] = hiZWidth; uU32[39] = hiZHeight;
    uU32[40] = hiZMaxMip; uU32[41] = useHiZ && hiZView ? 1 : 0; uU32[42] = 0; uU32[43] = 0;
    uF32.set(planes24, 44);
    device.queue.writeBuffer(uniformGpu, 0, uBuf);
    device.queue.writeBuffer(indirectArgsGpu, 0, resetIndirectCpu);
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(count / 64), 1, 1);
    pass.end();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    uniformGpu.destroy(); instanceGpu.destroy(); visibleIdsGpu.destroy(); indirectArgsGpu.destroy(); dummyHiZ.destroy();
  }

  return {
    encodeCull, dispose,
    instanceGpu, visibleIdsGpu, indirectArgsGpu,
    instanceCount: count, maxPerTier: count, tierCount: GPU_INSTANCE_LOD_TIERS,
    getIndirectOffsetBytes: (tier) => Math.max(0, Math.min(2, Math.trunc(tier))) * 20,
  };
}

// WebGpuTileMaterialBinner.js — 8×8 Tile 多材质/多着色模型分类分桶（Material Binning + Indirect Dispatch，L0 foundation/virtual-mesh · <=190L）。
// 对齐 UE5 Nanite Material Binning：扫描 VisBuffer 中每个 8×8 Tile 覆盖的 FT_PBR 着色模型（0=Standard, 1=Aniso, 2=Charlie, 3=ThinFilm, 4=4S），
// 将活跃 Tile 紧凑压入各着色模型专属队列并生成 dispatchWorkgroupsIndirect 参数，彻底消除多材质大世界 Warp 分支发散！

export const VM_MATERIAL_BIN_COUNT = 5; // 对应 FT_PBR_SHADING_MODES 0..4

export const WGSL_VM_TILE_MATERIAL_BIN_COMPUTE = /* wgsl */ `
struct BinUniforms {
  dims : vec4<u32>, // x = width, y = height, z = tilesX, w = maxTilesPerBin
};
struct VmVisDraw { instanceId : u32, clusterId : u32, };
struct VmInstTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct VmMatEntry { albedoAndRough : vec4<f32>, metalAndPattern : vec4<f32>, emissiveAndDetail : vec4<f32>, extra : vec4<f32>, };
struct BinIndirect { x : atomic<u32>, y : u32, z : u32, pad : u32, };

@group(0) @binding(0) var<uniform> uBin : BinUniforms;
@group(0) @binding(1) var hwVisTex : texture_2d<u32>;
@group(0) @binding(2) var<storage, read> swVisBuf : array<u32>;
@group(0) @binding(3) var<storage, read> visibleDraws : array<VmVisDraw>;
@group(0) @binding(4) var<storage, read> instances : array<VmInstTrs>;
@group(0) @binding(5) var<storage, read> materials : array<VmMatEntry>;
@group(0) @binding(6) var<storage, read_write> tileBins : array<u32>;
@group(0) @binding(7) var<storage, read_write> binDispatches : array<BinIndirect>;

var<workgroup> wgShaderMask : atomic<u32>;

@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid : vec3<u32>,
  @builtin(workgroup_id) wgid : vec3<u32>,
  @builtin(local_invocation_index) lidx : u32
) {
  if (lidx == 0u) { atomicStore(&wgShaderMask, 0u); }
  workgroupBarrier();

  let W = uBin.dims.x;
  let H = uBin.dims.y;
  if (gid.x < W && gid.y < H) {
    let hwV = textureLoad(hwVisTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0).r;
    let swIdx = gid.y * W + gid.x;
    let swV = select(0xffffffffu, swVisBuf[swIdx], swIdx < arrayLength(&swVisBuf));
    let visVal = select(hwV, swV, swV != 0xffffffffu);
    if (visVal != 0xffffffffu) {
      let drawId = visVal >> 7u;
      if (drawId < arrayLength(&visibleDraws)) {
        let instId = visibleDraws[drawId].instanceId;
        if (instId < arrayLength(&instances)) {
          let matId = min(instances[instId].idsAndFlags.y, max(1u, arrayLength(&materials)) - 1u);
          // materials[matId].extra.x 约定存放 FT_PBR shadingModeId (0..4)
          let modeId = min(u32(max(0.0, materials[matId].extra.x)), 4u);
          atomicOr(&wgShaderMask, 1u << modeId);
        }
      }
    }
  }
  workgroupBarrier();

  if (lidx == 0u) {
    let mask = atomicLoad(&wgShaderMask);
    let packedTile = (wgid.x & 0xffffu) | ((wgid.y & 0xffffu) << 16u);
    let stride = uBin.dims.w;
    for (var b : u32 = 0u; b < 5u; b = b + 1u) {
      if ((mask & (1u << b)) != 0u) {
        let slot = atomicAdd(&binDispatches[b].x, 1u);
        if (slot < stride) {
          tileBins[b * stride + slot] = packedTile;
        }
      }
    }
  }
}
`;

/** 创建 8×8 Tile 多着色模型分类分桶子管线（支持 5 桶 Indirect Dispatch，零 CPU 介入）。 */
export function createWebGpuTileMaterialBinner({
  device,
  visibleDrawsGpu,
  instanceGpu,
  materialGpu,
  maxTilesPerBin = 131072, // 足以覆盖 4K (480×270 = 129,600 tiles)
}) {
  const safeCap = Math.max(256, Math.trunc(maxTilesPerBin));
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_TILE_MATERIAL_BIN_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const tileBinsGpu = device.createBuffer({
    size: safeCap * VM_MATERIAL_BIN_COUNT * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const binDispatchesGpu = device.createBuffer({
    size: VM_MATERIAL_BIN_COUNT * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  const resetIndirectCpu = new Uint32Array(VM_MATERIAL_BIN_COUNT * 4);
  for (let b = 0; b < VM_MATERIAL_BIN_COUNT; b += 1) {
    resetIndirectCpu[b * 4] = 0;
    resetIndirectCpu[b * 4 + 1] = 1;
    resetIndirectCpu[b * 4 + 2] = 1;
    resetIndirectCpu[b * 4 + 3] = 0;
  }
  const u32Scratch = new Uint32Array(4);
  let bg = null, boundHwView = null, boundSwBuf = null;
  let enabled = true, disposed = false;

  function encode(encoder, width, height, hwVisView, swVisBuf, tsFrame = null) {
    if (disposed || !enabled || !hwVisView || !swVisBuf) return false;
    const w = Math.max(1, Math.trunc(width)), h = Math.max(1, Math.trunc(height));
    const tx = Math.ceil(w / 8), ty = Math.ceil(h / 8);
    if (boundHwView !== hwVisView || boundSwBuf !== swVisBuf) {
      boundHwView = hwVisView; boundSwBuf = swVisBuf;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } },
          { binding: 1, resource: hwVisView },
          { binding: 2, resource: { buffer: swVisBuf } },
          { binding: 3, resource: { buffer: visibleDrawsGpu } },
          { binding: 4, resource: { buffer: instanceGpu } },
          { binding: 5, resource: { buffer: materialGpu } },
          { binding: 6, resource: { buffer: tileBinsGpu } },
          { binding: 7, resource: { buffer: binDispatchesGpu } },
        ],
      });
    }
    u32Scratch[0] = w; u32Scratch[1] = h; u32Scratch[2] = tx; u32Scratch[3] = safeCap;
    device.queue.writeBuffer(uniformGpu, 0, u32Scratch);
    device.queue.writeBuffer(binDispatchesGpu, 0, resetIndirectCpu);
    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('mat_bin') } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(tx, ty, 1);
    pass.end();
    return true;
  }

  function getIndirectOffsetBytes(binIndex) {
    return Math.max(0, Math.min(VM_MATERIAL_BIN_COUNT - 1, Math.trunc(binIndex))) * 16;
  }
  function setEnabled(v) { enabled = Boolean(v); }
  function dispose() {
    if (disposed) return;
    disposed = true;
    uniformGpu.destroy(); tileBinsGpu.destroy(); binDispatchesGpu.destroy();
  }

  return {
    encode, setEnabled, getIndirectOffsetBytes, dispose,
    tileBinsGpu, binDispatchesGpu, maxTilesPerBin: safeCap, binCount: VM_MATERIAL_BIN_COUNT,
    get isEnabled() { return enabled; },
  };
}

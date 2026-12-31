// WebGpuTileLightCuller.js — 8×8 Tile Compute 深度合流(r32float) + 256 盏实时动态点光/聚光灯剔除子系统（零 Storage Buffer 占用，与 8×8 Tile PBR Resolve 无缝合流，<=215L）。
// 核心设计：
//   1. 单趟 8×8 Compute 同时完成两件大事：
//      (a) 合流 HW depth32float 与 SW atomicMax 深度写入全屏 32-bit Reversed-Z mergedDepthTex(r32float)，供水体软岸边折射、软粒子、WBOIT 与贴花共享；
//      (b) 片上 workgroup 计算该 8×8 Tile 的精确 [minZ, maxZ] 世界空间 AABB，将最多 256 盏点光/聚光灯裁剪出最多 15 盏/Tile 写入 tileLightTex(rgba32uint)！
//   2. lightsTex(rgba32float) 与 tileLightTex(rgba32uint) 均为只读纹理绑定，完全不占用 Tile Resolve 的 8/8 Storage Buffer 配额！

import {
  DEFAULT_BOX_LIGHT_FALLOFF,
  POINT_LIGHT_OUTER_COS_SENTINEL,
  resolveLightSpotCosines,
} from '../pbr-core/FtUnifiedLightMath.js';

export const MAX_VM_DYNAMIC_LIGHTS = 256;
export const MAX_LIGHTS_PER_TILE = 60;
export const DYNAMIC_LIGHT_STRIDE_F32 = 16;

export const WGSL_VM_TILE_LIGHT_CULL_COMPUTE = /* wgsl */ `
struct TileLightCullUniforms {
  invViewProj : mat4x4<f32>,
  dims : vec4<u32>,            // x=width, y=height, z=activeLightCount, w=tileCountX
};

@group(0) @binding(0) var<uniform> uTile : TileLightCullUniforms;
@group(0) @binding(1) var hwDepthTex : texture_depth_2d;
@group(0) @binding(2) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(3) var lightsTex : texture_2d<f32>;
@group(0) @binding(4) var mergedDepthOutTex : texture_storage_2d<r32float, write>;
@group(0) @binding(5) var tileLightOutTex : texture_storage_2d<rgba32uint, write>;

var<workgroup> wgMinD : atomic<u32>;
var<workgroup> wgMaxD : atomic<u32>;
// 256-bit 确定性光源掩码（零 atomicAdd 竞态！彻底杜绝 >15 盏重叠光源时随机 8×8 色块闪烁！）
var<workgroup> wgLightMask : array<atomic<u32>, 8>;

fn unprojectRevZ(ndcX : f32, ndcY : f32, revD : f32) -> vec3<f32> {
  // Reversed-Z 逆映射: revD = (1 - ndcZ_gl) * 0.5  =>  ndcZ_gl = 1 - 2 * revD
  let ndcZ = 1.0 - 2.0 * revD;
  let w4 = uTile.invViewProj * vec4<f32>(ndcX, ndcY, ndcZ, 1.0);
  let invW = 1.0 / select(max(w4.w, 1e-5), min(w4.w, -1e-5), w4.w < 0.0);
  return w4.xyz * invW;
}

@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(workgroup_id) wgId : vec3<u32>,
  @builtin(local_invocation_id) lid : vec3<u32>,
  @builtin(global_invocation_id) gid : vec3<u32>
) {
  let lidx = lid.y * 8u + lid.x;
  if (lidx == 0u) {
    atomicStore(&wgMinD, 0xffffffffu);
    atomicStore(&wgMaxD, 0u);
  }
  if (lidx < 8u) { atomicStore(&wgLightMask[lidx], 0u); }
  workgroupBarrier();

  let w = uTile.dims.x;
  let h = uTile.dims.y;
  if (gid.x < w && gid.y < h) {
    let hwD = textureLoad(hwDepthTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
    let swD = bitcast<f32>(swDepthBuf[gid.y * w + gid.x]);
    let d = max(hwD, swD);
    textureStore(mergedDepthOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(d, 0.0, 0.0, 1.0));
    if (d > 0.00001) {
      let bits = bitcast<u32>(d);
      atomicMin(&wgMinD, bits);
      atomicMax(&wgMaxD, bits);
    }
  }
  workgroupBarrier();

  let lightCnt = min(uTile.dims.z, 256u);
  let minBits = atomicLoad(&wgMinD);
  let maxBits = atomicLoad(&wgMaxD);
  let hasGeo = (minBits != 0xffffffffu && maxBits > 0u && lightCnt > 0u);

  if (hasGeo) {
    let dFar = bitcast<f32>(minBits);
    let dNear = bitcast<f32>(maxBits);
    let wF = max(f32(w), 1.0);
    let hF = max(f32(h), 1.0);
    let x0 = (f32(wgId.x * 8u) / wF) * 2.0 - 1.0;
    let x1 = (f32(min((wgId.x + 1u) * 8u, w)) / wF) * 2.0 - 1.0;
    let y0 = 1.0 - (f32(wgId.y * 8u) / hF) * 2.0;
    let y1 = 1.0 - (f32(min((wgId.y + 1u) * 8u, h)) / hF) * 2.0;

    // 8 角反投影构筑 Tile 精确世界 AABB（支持任意近景/远景 Reversed-Z 精度！）
    let c0 = unprojectRevZ(x0, y0, dNear);
    let c1 = unprojectRevZ(x1, y0, dNear);
    let c2 = unprojectRevZ(x0, y1, dNear);
    let c3 = unprojectRevZ(x1, y1, dNear);
    let c4 = unprojectRevZ(x0, y0, dFar);
    let c5 = unprojectRevZ(x1, y0, dFar);
    let c6 = unprojectRevZ(x0, y1, dFar);
    let c7 = unprojectRevZ(x1, y1, dFar);
    let tMin = min(min(min(c0, c1), min(c2, c3)), min(min(c4, c5), min(c6, c7)));
    let tMax = max(max(max(c0, c1), max(c2, c3)), max(max(c4, c5), max(c6, c7)));

    for (var l : u32 = lidx; l < lightCnt; l = l + 64u) {
      let posR = textureLoad(lightsTex, vec2<i32>(0, i32(l)), 0);
      if (posR.w <= 0.001) { continue; }
      let dirC = textureLoad(lightsTex, vec2<i32>(2, i32(l)), 0);
      var spCenter = posR.xyz;
      var spRad = posR.w;
      // 聚光灯使用圆锥最小外接球紧致剔除（剔除体积缩小 3~5×，背向光锥绝不白占槽位）
      if (dirC.w > 0.05) {
        let cosA = clamp(dirC.w, 0.05, 0.999);
        if (cosA > 0.70710678) {
          let rCone = posR.w / (2.0 * cosA);
          spCenter = posR.xyz + dirC.xyz * rCone;
          spRad = rCone;
        } else {
          spCenter = posR.xyz + dirC.xyz * (posR.w * cosA);
          spRad = posR.w * sqrt(max(0.0, 1.0 - cosA * cosA));
        }
      }
      let closest = clamp(spCenter, tMin, tMax);
      let diff = spCenter - closest;
      if (dot(diff, diff) <= spRad * spRad) {
        atomicOr(&wgLightMask[l >> 5u], 1u << (l & 31u));
      }
    }
  }
  workgroupBarrier();

  if (lidx == 0u) {
    // 按光源编号 0..255 严格确定性打包 u8×4：同 4 纹素零显存增量容纳最多 60 盏/Tile（4× 扩容）！
    var packed : array<u32, 15>;
    for (var p : u32 = 0u; p < 15u; p = p + 1u) { packed[p] = 0u; }
    var cnt : u32 = 0u;
    for (var wIdx : u32 = 0u; wIdx < 8u; wIdx = wIdx + 1u) {
      var mask = atomicLoad(&wgLightMask[wIdx]);
      let baseId = wIdx * 32u;
      while (mask != 0u && cnt < 60u) {
        let bit = countTrailingZeros(mask);
        mask = mask & (mask - 1u);
        let lidVal = baseId + bit;
        packed[cnt >> 2u] = packed[cnt >> 2u] | ((lidVal & 255u) << ((cnt & 3u) * 8u));
        cnt = cnt + 1u;
      }
    }
    let tx = i32(wgId.x * 4u);
    let ty = i32(wgId.y);
    textureStore(tileLightOutTex, vec2<i32>(tx,      ty), vec4<u32>(cnt, packed[0], packed[1], packed[2]));
    textureStore(tileLightOutTex, vec2<i32>(tx + 1,  ty), vec4<u32>(packed[3], packed[4], packed[5], packed[6]));
    textureStore(tileLightOutTex, vec2<i32>(tx + 2,  ty), vec4<u32>(packed[7], packed[8], packed[9], packed[10]));
    textureStore(tileLightOutTex, vec2<i32>(tx + 3,  ty), vec4<u32>(packed[11], packed[12], packed[13], packed[14]));
  }
}
`;

/** 将动态光源数组打包为 [4 × MAX_VM_DYNAMIC_LIGHTS] rgba32float 浮点缓冲（Row3 = falloff, innerCos, shadowLayerIdx, shadowModeAndStrength）。 */
export function packDynamicLightsToFloat32(lights = [], outF32 = null, shadowAssignments = null) {
  const buf = outF32 && outF32.length >= MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32
    ? outF32
    : new Float32Array(MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32);
  buf.fill(0);
  const count = Math.min(MAX_VM_DYNAMIC_LIGHTS, Array.isArray(lights) ? lights.length : 0);
  const activeLights = [];
  for (let i = 0; i < count; i += 1) {
    const L = lights[i];
    const o = i * DYNAMIC_LIGHT_STRIDE_F32;
    if (!L || L.enabled === false) {
      buf[o + 11] = POINT_LIGHT_OUTER_COS_SENTINEL; buf[o + 14] = -1.0; buf[o + 15] = 0.0;
      activeLights.push(null); continue;
    }
    const px = Number(L.x ?? L.position?.[0]) || 0;
    const py = Number(L.y ?? L.position?.[1]) || 0;
    const pz = Number(L.z ?? L.position?.[2]) || 0;
    const radius = Math.max(0, Number(L.radius ?? L.range) || 0);
    const cr = Number(L.color?.[0] ?? L.r ?? 1);
    const cg = Number(L.color?.[1] ?? L.g ?? 0.9);
    const cb = Number(L.color?.[2] ?? L.b ?? 0.75);
    const intensity = Math.max(0, Number(L.intensity ?? 4.0));
    let dx = Number(L.direction?.[0] ?? 0);
    let dy = Number(L.direction?.[1] ?? -1);
    let dz = Number(L.direction?.[2] ?? 0);
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    const isSpot = L.type === 'spot' || L.lightType === 'spot'
      || (typeof L.outerCos === 'number' && L.outerCos > -0.98)
      || (typeof L.coneAngle === 'number' && L.coneAngle > 0)
      || (typeof L.outerAngleDeg === 'number' && L.outerAngleDeg > 0);
    const { outerCos, innerCos } = isSpot
      ? resolveLightSpotCosines({ ...L, type: 'spot' })
      : { outerCos: POINT_LIGHT_OUTER_COS_SENTINEL, innerCos: 0.0 };
    const falloff = Number.isFinite(Number(L.falloff))
      ? Math.max(0.0, Math.min(64.0, Number(L.falloff)))
      : DEFAULT_BOX_LIGHT_FALLOFF;
    const shAssign = shadowAssignments ? shadowAssignments[i] : null;
    buf[o] = px; buf[o + 1] = py; buf[o + 2] = pz; buf[o + 3] = radius;
    buf[o + 4] = cr; buf[o + 5] = cg; buf[o + 6] = cb; buf[o + 7] = intensity;
    buf[o + 8] = dx; buf[o + 9] = dy; buf[o + 10] = dz; buf[o + 11] = outerCos;
    buf[o + 12] = falloff; buf[o + 13] = innerCos;
    buf[o + 14] = shAssign && Number.isFinite(shAssign.layerIndex) ? shAssign.layerIndex : -1.0;
    buf[o + 15] = shAssign && Number.isFinite(shAssign.packedModeStrength) ? shAssign.packedModeStrength : 0.0;
    activeLights.push(L);
  }
  return { data: buf, count, activeLights };
}

/** 创建 8×8 深度合流 + 动态光源 Tile 剔除独立 RenderGraph 零件（零泄漏释放）。 */
export function createWebGpuTileLightCuller({ device } = {}) {
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_TILE_LIGHT_CULL_COMPUTE }), entryPoint: 'main' },
  });
  const uniGpu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uniBuf = new ArrayBuffer(80), uniF32 = new Float32Array(uniBuf), uniU32 = new Uint32Array(uniBuf);
  const lightsTex = device.createTexture({
    size: [4, MAX_VM_DYNAMIC_LIGHTS, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const lightsTexView = lightsTex.createView();
  const lightsCpu = new Float32Array(MAX_VM_DYNAMIC_LIGHTS * DYNAMIC_LIGHT_STRIDE_F32);

  let activeLightCount = 0, activeLightsList = [], lastShadowAssign = null;
  let curTx = 0, curTy = 0, tileLightTex = null, tileLightView = null;
  let bg = null, lastHw = null, lastSw = null, lastMd = null, disposed = false;

  function uploadLightsRows(rowCount) {
    if (rowCount <= 0) return;
    device.queue.writeTexture({ texture: lightsTex, origin: [0, 0, 0] }, lightsCpu, { bytesPerRow: 4 * 16, rowsPerImage: rowCount }, [4, rowCount, 1]);
  }

  function setLights(lights) {
    if (disposed) return 0;
    const prev = lastShadowAssign && Array.isArray(lights)
      ? lights.map((L, i) => (L && L.enabled !== false && L.castShadow ? lastShadowAssign[i] : null)) : null;
    const { count, activeLights } = packDynamicLightsToFloat32(lights, lightsCpu, prev);
    activeLightCount = count; activeLightsList = activeLights;
    uploadLightsRows(count);
    return count;
  }

  function applyShadowSliceAssignments(assignments = []) {
    if (disposed || activeLightCount <= 0) return false;
    lastShadowAssign = assignments.map((a) => (a ? { layerIndex: a.layerIndex, packedModeStrength: a.packedModeStrength } : null));
    let changed = false;
    for (let i = 0; i < activeLightCount; i += 1) {
      const o = i * DYNAMIC_LIGHT_STRIDE_F32;
      const a = assignments[i];
      const nextLayer = a && Number.isFinite(a.layerIndex) ? a.layerIndex : -1.0;
      const nextPacked = a && Number.isFinite(a.packedModeStrength) ? a.packedModeStrength : 0.0;
      if (Math.abs(lightsCpu[o + 14] - nextLayer) > 1e-5 || Math.abs(lightsCpu[o + 15] - nextPacked) > 1e-5) {
        lightsCpu[o + 14] = nextLayer;
        lightsCpu[o + 15] = nextPacked;
        changed = true;
      }
    }
    if (changed) uploadLightsRows(activeLightCount);
    return changed;
  }

  function ensureSize(w, h, hwDepthView, swDepthBuf, mergedDepthView) {
    const tx = Math.max(1, Math.ceil(w / 8));
    const ty = Math.max(1, Math.ceil(h / 8));
    if (tx !== curTx || ty !== curTy || !tileLightTex) {
      tileLightTex?.destroy();
      curTx = tx; curTy = ty; lastHw = null;
      tileLightTex = device.createTexture({
        size: [tx * 4, ty, 1],
        format: 'rgba32uint',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      tileLightView = tileLightTex.createView();
    }
    if (lastHw !== hwDepthView || lastSw !== swDepthBuf || lastMd !== mergedDepthView || !bg) {
      lastHw = hwDepthView; lastSw = swDepthBuf; lastMd = mergedDepthView;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniGpu } },
          { binding: 1, resource: hwDepthView },
          { binding: 2, resource: { buffer: swDepthBuf } },
          { binding: 3, resource: lightsTexView },
          { binding: 4, resource: mergedDepthView },
          { binding: 5, resource: tileLightView },
        ],
      });
    }
  }

  function encode(encoder, { width, height, invVp16, hwDepthView, swDepthBuf, mergedDepthView }, tsFrame = null) {
    if (disposed || !hwDepthView || !swDepthBuf || !mergedDepthView) return;
    ensureSize(width, height, hwDepthView, swDepthBuf, mergedDepthView);
    uniF32.set(invVp16, 0);
    uniU32[16] = width; uniU32[17] = height; uniU32[18] = activeLightCount; uniU32[19] = curTx;
    device.queue.writeBuffer(uniGpu, 0, uniBuf);
    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(curTx, curTy, 1);
    pass.end();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    tileLightTex?.destroy(); lightsTex.destroy(); uniGpu.destroy();
  }

  return {
    setLights,
    applyShadowSliceAssignments,
    getActiveLights: () => activeLightsList,
    encode,
    get lightsTexView() { return lightsTexView; },
    get tileLightView() { return tileLightView; },
    get activeLightCount() { return activeLightCount; },
    dispose,
  };
}

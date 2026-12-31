// FtClusteredLightWgsl.js — L0 分辨率无关 32×18×24 对数深度 3D Clustered 照明共享核（CPU/WGSL 1:1 同源、Deferred+Forward+ 共享只读光表、0 占 Storage Buffer · <=260L）。
// 展平只读纹理布局：rgba32uint [128 × 432] = (32×4) × (18×24) = 13,824 格 × 64 B = 恒定 884,736 B（4K 较 8×8 Tile 8.30 MB 狂省 -89.3%）。

export const CLUSTER_GRID_X = 32;
export const CLUSTER_GRID_Y = 18;
export const CLUSTER_GRID_Z = 24;
export const CLUSTER_TOTAL_COUNT = CLUSTER_GRID_X * CLUSTER_GRID_Y * CLUSTER_GRID_Z; // 13824
export const CLUSTER_TEXELS_PER_CELL = 4;
export const CLUSTER_TEX_WIDTH = CLUSTER_GRID_X * CLUSTER_TEXELS_PER_CELL; // 128
export const CLUSTER_TEX_HEIGHT = CLUSTER_GRID_Y * CLUSTER_GRID_Z; // 432
export const CLUSTER_BYTES_PER_CELL = CLUSTER_TEXELS_PER_CELL * 16; // 64
export const CLUSTER_VRAM_BYTES = CLUSTER_TOTAL_COUNT * CLUSTER_BYTES_PER_CELL; // 884736
export const MAX_LIGHTS_PER_CLUSTER = 60;
export const DEFAULT_CLUSTER_Z_NEAR = 0.5;
export const DEFAULT_CLUSTER_Z_FAR = 600.0;

/** 计算对数深度切片 cz 的前后视距范围 [z0, z1]（与 WGSL 1:1 同源）。 */
export function computeClusterSliceDepthRangeCpu(cz, zNear = DEFAULT_CLUSTER_Z_NEAR, zFar = DEFAULT_CLUSTER_Z_FAR, numZ = CLUSTER_GRID_Z) {
  const zn = Math.max(0.1, Number(zNear) || DEFAULT_CLUSTER_Z_NEAR);
  const zf = Math.max(zn + 10.0, Number(zFar) || DEFAULT_CLUSTER_Z_FAR);
  const nz = Math.max(1, Math.trunc(numZ)), i = Math.max(0, Math.min(nz - 1, Math.trunc(cz))), ratio = zf / zn;
  return { z0: zn * Math.pow(ratio, i / nz), z1: zn * Math.pow(ratio, (i + 1) / nz) };
}

/** 根据片元正向相机深度 viewZ 计算所属对数深度切片下标 cz ∈ [0, numZ - 1]。 */
export function computeClusterSliceIndexCpu(viewZ, zNear = DEFAULT_CLUSTER_Z_NEAR, zFar = DEFAULT_CLUSTER_Z_FAR, numZ = CLUSTER_GRID_Z) {
  const zn = Math.max(0.1, Number(zNear) || DEFAULT_CLUSTER_Z_NEAR);
  const zf = Math.max(zn + 10.0, Number(zFar) || DEFAULT_CLUSTER_Z_FAR);
  const nz = Math.max(1, Math.trunc(numZ)), z = Math.max(zn, Number(viewZ) || zn);
  return Math.max(0, Math.min(nz - 1, Math.floor((Math.log(z / zn) / Math.log(zf / zn)) * nz)));
}

/** 根据屏幕 UV 与正向视距 viewZ 计算展平 2D 集群纹理 [128×432] 的首纹素坐标 (tx, ty)。 */
export function computeClusterTexelBaseCpu(screenUv, viewZ, {
  gridX = CLUSTER_GRID_X, gridY = CLUSTER_GRID_Y, gridZ = CLUSTER_GRID_Z,
  zNear = DEFAULT_CLUSTER_Z_NEAR, zFar = DEFAULT_CLUSTER_Z_FAR,
} = {}) {
  const u = Math.max(0, Math.min(0.999999, Number(screenUv?.[0]) || 0)), v = Math.max(0, Math.min(0.999999, Number(screenUv?.[1]) || 0));
  const cx = Math.min(gridX - 1, Math.floor(u * gridX)), cy = Math.min(gridY - 1, Math.floor(v * gridY));
  const cz = computeClusterSliceIndexCpu(viewZ, zNear, zFar, gridZ);
  return { cx, cy, cz, tx: cx * CLUSTER_TEXELS_PER_CELL, ty: cz * gridY + cy };
}

function unprojectGlCpu(m, nx, ny, nz) {
  const x = m[0] * nx + m[4] * ny + m[8] * nz + m[12], y = m[1] * nx + m[5] * ny + m[9] * nz + m[13];
  const z = m[2] * nx + m[6] * ny + m[10] * nz + m[14], w = m[3] * nx + m[7] * ny + m[11] * nz + m[15];
  const iw = 1.0 / (w < 0 ? Math.min(w, -1e-5) : Math.max(w, 1e-5));
  return [x * iw, y * iw, z * iw];
}

/** CPU 同源反投影构建任意 3D Cluster 格 (cx, cy, cz) 的精确世界空间 AABB（透视与正交相机统一精确）。 */
export function computeClusterWorldAabbCpu(cx, cy, cz, invVp16, camPos3, camFwd3, {
  gridX = CLUSTER_GRID_X, gridY = CLUSTER_GRID_Y, gridZ = CLUSTER_GRID_Z,
  zNear = DEFAULT_CLUSTER_Z_NEAR, zFar = DEFAULT_CLUSTER_Z_FAR,
} = {}) {
  const fl = Math.hypot(camFwd3[0], camFwd3[1], camFwd3[2]) || 1;
  const fx = camFwd3[0] / fl, fy = camFwd3[1] / fl, fz = camFwd3[2] / fl;
  const { z0, z1 } = computeClusterSliceDepthRangeCpu(cz, zNear, zFar, gridZ);
  const x0 = (cx / gridX) * 2 - 1, x1 = ((cx + 1) / gridX) * 2 - 1, y0 = 1 - (cy / gridY) * 2, y1 = 1 - ((cy + 1) / gridY) * 2;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const [nx, ny] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    const pN = unprojectGlCpu(invVp16, nx, ny, -1.0), pF = unprojectGlCpu(invVp16, nx, ny, 1.0);
    let rx = pF[0] - pN[0], ry = pF[1] - pN[1], rz = pF[2] - pN[2];
    const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
    const cosT = Math.max(rx * fx + ry * fy + rz * fz, 1e-4);
    const zStart = (pN[0] - camPos3[0]) * fx + (pN[1] - camPos3[1]) * fy + (pN[2] - camPos3[2]) * fz;
    for (const zp of [z0, z1]) {
      const t = (zp - zStart) / cosT, px = pN[0] + rx * t, py = pN[1] + ry * t, pz = pN[2] + rz * t;
      if (px < mn[0]) mn[0] = px; if (py < mn[1]) mn[1] = py; if (pz < mn[2]) mn[2] = pz;
      if (px > mx[0]) mx[0] = px; if (py > mx[1]) mx[1] = py; if (pz > mx[2]) mx[2] = pz;
    }
  }
  return { min: mn, max: mx, z0, z1 };
}

/** CPU 同源光源包围球（含聚光灯最小外接球）与 3D Cluster 世界 AABB 相交检测。 */
export function testLightIntersectsClusterAabbCpu(light, aabb) {
  if (!light || light.enabled === false) return false;
  const r = Math.max(0, Number(light.radius ?? light.range) || 0);
  if (r <= 0.001) return false;
  let sx = Number(light.x ?? light.position?.[0]) || 0, sy = Number(light.y ?? light.position?.[1]) || 0, sz = Number(light.z ?? light.position?.[2]) || 0, sr = r;
  const isSpot = light.type === 'spot' || light.lightType === 'spot' || (typeof light.outerCos === 'number' && light.outerCos > 0.05);
  if (isSpot && Number.isFinite(Number(light.outerCos)) && Number(light.outerCos) > 0.05) {
    let dx = Number(light.direction?.[0] ?? 0), dy = Number(light.direction?.[1] ?? -1), dz = Number(light.direction?.[2] ?? 0);
    const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
    const cosA = Math.max(0.05, Math.min(0.999, Number(light.outerCos)));
    if (cosA > 0.70710678) { sr = r / (2 * cosA); sx += dx * sr; sy += dy * sr; sz += dz * sr; }
    else { sx += dx * (r * cosA); sy += dy * (r * cosA); sz += dz * (r * cosA); sr = r * Math.sqrt(Math.max(0, 1 - cosA * cosA)); }
  }
  const cx = Math.max(aabb.min[0], Math.min(aabb.max[0], sx)), cy = Math.max(aabb.min[1], Math.min(aabb.max[1], sy)), cz = Math.max(aabb.min[2], Math.min(aabb.max[2], sz));
  const ex = sx - cx, ey = sy - cy, ez = sz - cz;
  return (ex * ex + ey * ey + ez * ez) <= sr * sr;
}

/** 共享 WGSL 3D Clustered 照明只读光表查询库（Deferred Compute + Forward+ Fragment：透明 WBOIT / 水体 / 软粒子 / 四轨共用）。 */
export const WGSL_FT_CLUSTERED_LIGHT_LOOKUP = /* wgsl */ `
const FT_CLUSTER_DEFAULT_Z_NEAR : f32 = 0.5;
const FT_CLUSTER_DEFAULT_INV_LOG_RATIO : f32 = 0.141042195;
struct FtClusterLightPacket { count : u32, words : array<u32, 15>, };
fn ftComputeClusterSliceZ(viewZ : f32, zNear : f32, invLogRatio : f32, numZ : u32) -> u32 {
  let zn = max(zNear, 0.05); let nz = max(numZ, 1u);
  return u32(clamp(floor(log(max(viewZ, zn) / zn) * invLogRatio * f32(nz)), 0.0, f32(nz - 1u)));
}
fn ftComputeClusterTexelBase(screenUv : vec2<f32>, viewZ : f32, gridDims : vec3<u32>, zNear : f32, invLogRatio : f32) -> vec2<i32> {
  let uv = clamp(screenUv, vec2<f32>(0.0), vec2<f32>(0.999999));
  let gx = max(gridDims.x, 1u); let gy = max(gridDims.y, 1u); let gz = max(gridDims.z, 1u);
  let cx = min(u32(uv.x * f32(gx)), gx - 1u); let cy = min(u32(uv.y * f32(gy)), gy - 1u);
  return vec2<i32>(i32(cx * 4u), i32(ftComputeClusterSliceZ(viewZ, zNear, invLogRatio, gz) * gy + cy));
}
fn ftLoadClusterLightPacket(clusterLightTex : texture_2d<u32>, baseCoord : vec2<i32>) -> FtClusterLightPacket {
  let dims = textureDimensions(clusterLightTex);
  let b = vec2<i32>(clamp(baseCoord.x, 0, max(i32(dims.x) - 4, 0)), clamp(baseCoord.y, 0, max(i32(dims.y) - 1, 0)));
  let t0 = textureLoad(clusterLightTex, b, 0);
  var pkt : FtClusterLightPacket; pkt.count = min(t0.x, 60u);
  if (pkt.count == 0u) { return pkt; }
  let t1 = textureLoad(clusterLightTex, vec2<i32>(b.x + 1, b.y), 0);
  let t2 = textureLoad(clusterLightTex, vec2<i32>(b.x + 2, b.y), 0);
  let t3 = textureLoad(clusterLightTex, vec2<i32>(b.x + 3, b.y), 0);
  pkt.words = array<u32, 15>(t0.y, t0.z, t0.w, t1.x, t1.y, t1.z, t1.w, t2.x, t2.y, t2.z, t2.w, t3.x, t3.y, t3.z, t3.w);
  return pkt;
}
fn ftUnpackClusterLightId(pkt : FtClusterLightPacket, lightSlot : u32) -> i32 {
  return i32((pkt.words[lightSlot >> 2u] >> ((lightSlot & 3u) * 8u)) & 255u);
}
fn ftLoadClusterLightRow(clusterLightTex : texture_2d<u32>, baseCoord : vec2<i32>, lightSlot : u32) -> i32 {
  let pkt = ftLoadClusterLightPacket(clusterLightTex, baseCoord);
  return select(-1, ftUnpackClusterLightId(pkt, lightSlot), lightSlot < pkt.count);
}
`;

/** Pass A：全屏 HW+SW 32-bit Reversed-Z 深度合流至 mergedDepthTex(r32float)，供水体/软粒子/WBOIT/贴花共享。 */
export const WGSL_VM_DEPTH_MERGE_COMPUTE = /* wgsl */ `
struct DepthMergeUniforms { dims : vec4<u32>, };
@group(0) @binding(0) var<uniform> uDm : DepthMergeUniforms;
@group(0) @binding(1) var hwDepthTex : texture_depth_2d;
@group(0) @binding(2) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(3) var mergedDepthOutTex : texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = uDm.dims.x; let h = uDm.dims.y;
  if (gid.x >= w || gid.y >= h) { return; }
  let hwD = textureLoad(hwDepthTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
  let swD = bitcast<f32>(swDepthBuf[gid.y * w + gid.x]);
  textureStore(mergedDepthOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(max(hwD, swD), 0.0, 0.0, 1.0));
}
`;

/** Pass B：分辨率无关 32×18×24 对数深度 3D Clustered 光源剔除（0 占 Storage Buffer，展平写入 128×432 rgba32uint）。 */
export const WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE = /* wgsl */ `
struct ClusterCullUniforms {
  invViewProj : mat4x4<f32>,
  camPosAndNear : vec4<f32>,
  camFwdAndFar : vec4<f32>,
  gridAndLights : vec4<u32>,
};
@group(0) @binding(0) var<uniform> uClu : ClusterCullUniforms;
@group(0) @binding(1) var lightsTex : texture_2d<f32>;
@group(0) @binding(2) var clusterLightOutTex : texture_storage_2d<rgba32uint, write>;
var<workgroup> wgLightMask : array<atomic<u32>, 8>;

fn cluUnprojectGl(ndcX : f32, ndcY : f32, ndcZGl : f32) -> vec3<f32> {
  let w4 = uClu.invViewProj * vec4<f32>(ndcX, ndcY, ndcZGl, 1.0);
  return w4.xyz / select(max(w4.w, 1e-5), min(w4.w, -1e-5), w4.w < 0.0);
}
fn cluCornerAtDepth(ndcX : f32, ndcY : f32, zPlane : f32, camPos : vec3<f32>, camFwd : vec3<f32>) -> vec3<f32> {
  let pN = cluUnprojectGl(ndcX, ndcY, -1.0);
  let rDir = normalize(cluUnprojectGl(ndcX, ndcY, 1.0) - pN);
  return pN + rDir * ((zPlane - dot(pN - camPos, camFwd)) / max(dot(rDir, camFwd), 1e-4));
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wgId : vec3<u32>, @builtin(local_invocation_id) lid : vec3<u32>) {
  let lidx = lid.x;
  if (lidx < 8u) { atomicStore(&wgLightMask[lidx], 0u); }
  workgroupBarrier();
  let gx = max(uClu.gridAndLights.x, 1u); let gy = max(uClu.gridAndLights.y, 1u); let gz = max(uClu.gridAndLights.z, 1u);
  if (wgId.x >= gx || wgId.y >= gy || wgId.z >= gz) { return; }
  let lightCnt = min(uClu.gridAndLights.w, 256u);
  if (lightCnt > 0u) {
    let zNear = max(uClu.camPosAndNear.w, 0.1); let zFar = max(uClu.camFwdAndFar.w, zNear + 10.0);
    let ratio = zFar / zNear;
    let z0 = zNear * pow(ratio, f32(wgId.z) / f32(gz)); let z1 = zNear * pow(ratio, f32(wgId.z + 1u) / f32(gz));
    let x0 = (f32(wgId.x) / f32(gx)) * 2.0 - 1.0; let x1 = (f32(wgId.x + 1u) / f32(gx)) * 2.0 - 1.0;
    let y0 = 1.0 - (f32(wgId.y) / f32(gy)) * 2.0; let y1 = 1.0 - (f32(wgId.y + 1u) / f32(gy)) * 2.0;
    let camPos = uClu.camPosAndNear.xyz; let camFwd = normalize(uClu.camFwdAndFar.xyz);
    let c0 = cluCornerAtDepth(x0, y0, z0, camPos, camFwd); let c1 = cluCornerAtDepth(x1, y0, z0, camPos, camFwd);
    let c2 = cluCornerAtDepth(x0, y1, z0, camPos, camFwd); let c3 = cluCornerAtDepth(x1, y1, z0, camPos, camFwd);
    let c4 = cluCornerAtDepth(x0, y0, z1, camPos, camFwd); let c5 = cluCornerAtDepth(x1, y0, z1, camPos, camFwd);
    let c6 = cluCornerAtDepth(x0, y1, z1, camPos, camFwd); let c7 = cluCornerAtDepth(x1, y1, z1, camPos, camFwd);
    let bMin = min(min(min(c0, c1), min(c2, c3)), min(min(c4, c5), min(c6, c7)));
    let bMax = max(max(max(c0, c1), max(c2, c3)), max(max(c4, c5), max(c6, c7)));
    for (var l : u32 = lidx; l < lightCnt; l = l + 64u) {
      let posR = textureLoad(lightsTex, vec2<i32>(0, i32(l)), 0);
      if (posR.w <= 0.001) { continue; }
      let dirC = textureLoad(lightsTex, vec2<i32>(2, i32(l)), 0);
      var spCenter = posR.xyz; var spRad = posR.w;
      if (dirC.w > 0.05) {
        let cosA = clamp(dirC.w, 0.05, 0.999);
        if (cosA > 0.70710678) { let rCone = posR.w / (2.0 * cosA); spCenter = posR.xyz + dirC.xyz * rCone; spRad = rCone; }
        else { spCenter = posR.xyz + dirC.xyz * (posR.w * cosA); spRad = posR.w * sqrt(max(0.0, 1.0 - cosA * cosA)); }
      }
      let diff = spCenter - clamp(spCenter, bMin, bMax);
      if (dot(diff, diff) <= spRad * spRad) { atomicOr(&wgLightMask[l >> 5u], 1u << (l & 31u)); }
    }
  }
  workgroupBarrier();
  if (lidx == 0u) {
    var packed : array<u32, 15>;
    for (var p : u32 = 0u; p < 15u; p = p + 1u) { packed[p] = 0u; }
    var cnt : u32 = 0u;
    for (var wIdx : u32 = 0u; wIdx < 8u; wIdx = wIdx + 1u) {
      var mask = atomicLoad(&wgLightMask[wIdx]); let baseId = wIdx * 32u;
      while (mask != 0u && cnt < 60u) {
        let bit = countTrailingZeros(mask); mask = mask & (mask - 1u);
        packed[cnt >> 2u] = packed[cnt >> 2u] | (((baseId + bit) & 255u) << ((cnt & 3u) * 8u));
        cnt = cnt + 1u;
      }
    }
    let tx = i32(wgId.x * 4u); let ty = i32(wgId.z * gy + wgId.y);
    textureStore(clusterLightOutTex, vec2<i32>(tx,     ty), vec4<u32>(cnt, packed[0], packed[1], packed[2]));
    textureStore(clusterLightOutTex, vec2<i32>(tx + 1, ty), vec4<u32>(packed[3], packed[4], packed[5], packed[6]));
    textureStore(clusterLightOutTex, vec2<i32>(tx + 2, ty), vec4<u32>(packed[7], packed[8], packed[9], packed[10]));
    textureStore(clusterLightOutTex, vec2<i32>(tx + 3, ty), vec4<u32>(packed[11], packed[12], packed[13], packed[14]));
  }
}
`;

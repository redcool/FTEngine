// FtWaterUnifiedCubeMesh.js — FTWater 2.1 单 Mesh 共享边界顶点密网格封闭 Cube 构建器（L0 foundation/water · <=220L）。
// 顶面密网格与 4 面垂直侧壁物理共享同一圈顶部边界顶点索引：1 次 DrawCall、顶侧 0.000000m 几何无缝、0 模板剔除。

import { evaluateSharedWaterSurfaceCpu } from './FtWaterWaveEvalCommon.js';

const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));

/**
 * 构建单 Mesh 共享边界顶点密网格 Cube（position.xz=水平坐标, position.y=wallV∈[0..1], aWaterMeta=[isTop, wallV]）。
 * 顶面全部顶点 wallV=1，四周侧壁顶行直接复用顶面外圈顶点索引，确保顶/侧边界物理共点 0 误差。
 */
export function buildUnifiedWaterCubeGeometryData({
  minX = -19.6,
  maxX = 19.6,
  minZ = -23.8,
  maxZ = 11.2,
  bottomY = -6.5,
  stepMeters = 0.5,
  verticalRows = 8,
} = {}) {
  const x0 = Math.min(Number(minX) || -19.6, Number(maxX) || 19.6);
  const x1 = Math.max(Number(minX) || -19.6, Number(maxX) || 19.6);
  const z0 = Math.min(Number(minZ) || -23.8, Number(maxZ) || 11.2);
  const z1 = Math.max(Number(minZ) || -23.8, Number(maxZ) || 11.2);
  const bY = Number.isFinite(Number(bottomY)) ? Number(bottomY) : -6.5;
  const step = Math.max(0.15, Number(stepMeters) || 0.5);
  const vRows = Math.max(2, Math.min(24, Math.trunc(verticalRows) || 8));

  const spanX = Math.max(0.5, x1 - x0);
  const spanZ = Math.max(0.5, z1 - z0);
  const nx = Math.max(2, Math.min(256, Math.round(spanX / step)));
  const nz = Math.max(2, Math.min(256, Math.round(spanZ / step)));
  const topStride = nx + 1;
  const topVertCount = topStride * (nz + 1);

  // 逆时针俯视绕行顶面外圈：front(z=z1: x0->x1) -> right(x=x1: z1->z0) -> back(z=z0: x1->x0) -> left(x=x0: z0->z1)
  const perimeterIndices = [];
  const perimeterOutN = [];
  const perimeterU = [];
  let uAcc = 0;
  const pushPerim = (ix, iz, nxOut, nzOut, uVal) => {
    perimeterIndices.push(iz * topStride + ix);
    perimeterOutN.push(nxOut, nzOut);
    perimeterU.push(uVal);
  };
  for (let ix = 0; ix < nx; ix += 1) pushPerim(ix, nz, 0, 1, uAcc + (ix / nx) * spanX);
  uAcc += spanX;
  for (let iz = nz; iz > 0; iz -= 1) pushPerim(nx, iz, 1, 0, uAcc + ((nz - iz) / nz) * spanZ);
  uAcc += spanZ;
  for (let ix = nx; ix > 0; ix -= 1) pushPerim(ix, 0, 0, -1, uAcc + ((nx - ix) / nx) * spanX);
  uAcc += spanX;
  for (let iz = 0; iz < nz; iz += 1) pushPerim(0, iz, -1, 0, uAcc + (iz / nz) * spanZ);

  const perimCount = perimeterIndices.length;
  const sideVertCount = vRows * perimCount;
  const totalVertCount = topVertCount + sideVertCount;

  const positions = new Float32Array(totalVertCount * 3);
  const normals = new Float32Array(totalVertCount * 3);
  const uvs = new Float32Array(totalVertCount * 2);
  const waterMeta = new Float32Array(totalVertCount * 2); // [isTop, wallV]

  // 1) 顶面密网格顶点 (0 .. topVertCount - 1)
  for (let iz = 0; iz <= nz; iz += 1) {
    const vz = iz / nz;
    const lz = z0 + spanZ * vz;
    for (let ix = 0; ix <= nx; ix += 1) {
      const vx = ix / nx;
      const lx = x0 + spanX * vx;
      const vi = iz * topStride + ix;
      positions[vi * 3] = lx;
      positions[vi * 3 + 1] = 1.0;
      positions[vi * 3 + 2] = lz;
      normals[vi * 3] = 0.0;
      normals[vi * 3 + 1] = 1.0;
      normals[vi * 3 + 2] = 0.0;
      uvs[vi * 2] = vx;
      uvs[vi * 2 + 1] = vz;
      waterMeta[vi * 2] = 1.0;
      waterMeta[vi * 2 + 1] = 1.0;
    }
  }

  // 2) 四周垂直侧壁下方行 (r = 0..vRows-1, wallV = r/vRows)，顶行 r=vRows 物理共享 perimeterIndices
  for (let r = 0; r < vRows; r += 1) {
    const wallV = r / vRows;
    const rowBase = topVertCount + r * perimCount;
    for (let p = 0; p < perimCount; p += 1) {
      const topVi = perimeterIndices[p];
      const vi = rowBase + p;
      positions[vi * 3] = positions[topVi * 3];
      positions[vi * 3 + 1] = wallV;
      positions[vi * 3 + 2] = positions[topVi * 3 + 2];
      normals[vi * 3] = perimeterOutN[p * 2];
      normals[vi * 3 + 1] = 0.0;
      normals[vi * 3 + 2] = perimeterOutN[p * 2 + 1];
      uvs[vi * 2] = perimeterU[p];
      uvs[vi * 2 + 1] = wallV;
      waterMeta[vi * 2] = 0.0;
      waterMeta[vi * 2 + 1] = wallV;
    }
  }

  const topTriCount = nx * nz * 2;
  const sideTriCount = perimCount * vRows * 2;
  const triCount = topTriCount + sideTriCount;
  const indices = totalVertCount > 65535 ? new Uint32Array(triCount * 3) : new Uint16Array(triCount * 3);
  let ptr = 0;

  // 顶面三角形（俯视 CCW，法线朝 +Y）
  for (let iz = 0; iz < nz; iz += 1) {
    for (let ix = 0; ix < nx; ix += 1) {
      const a = iz * topStride + ix;
      const b = (iz + 1) * topStride + ix;
      const c = b + 1;
      const d = a + 1;
      indices[ptr++] = a; indices[ptr++] = b; indices[ptr++] = c;
      indices[ptr++] = a; indices[ptr++] = c; indices[ptr++] = d;
    }
  }

  // 四周侧壁三角形（面向外侧 CCW，顶条直接引用 perimeterIndices 共享顶点）
  const ringVert = (r, p) => (r === vRows ? perimeterIndices[p] : topVertCount + r * perimCount + p);
  for (let r = 0; r < vRows; r += 1) {
    for (let p = 0; p < perimCount; p += 1) {
      const pNext = (p + 1) % perimCount;
      const bl = ringVert(r, p);
      const br = ringVert(r, pNext);
      const tl = ringVert(r + 1, p);
      const tr = ringVert(r + 1, pNext);
      indices[ptr++] = bl; indices[ptr++] = br; indices[ptr++] = tr;
      indices[ptr++] = bl; indices[ptr++] = tr; indices[ptr++] = tl;
    }
  }

  return {
    positions,
    normals,
    uvs,
    waterMeta,
    indices,
    vertCount: totalVertCount,
    topVertCount,
    sideVertCount,
    triCount,
    topTriCount,
    sideTriCount,
    sharedPerimeterIndices: new Uint32Array(perimeterIndices),
    sharedPerimeterCount: perimCount,
    gridCols: nx,
    gridRows: nz,
    verticalRows: vRows,
    drawCalls: 1,
    bounds: { minX: x0, maxX: x1, minZ: z0, maxZ: z1, bottomY: bY },
  };
}

/** CPU 同源单 Mesh Cube 顶点位移求值器（wallV=1 与顶面 0.000000m 共享坐标）。 */
export function evaluateUnifiedCubeVertexCpu(localX, wallV, localZ, { bottomY = -6.5, ...waveOpts } = {}) {
  const v = clamp01(Number(wallV) || 0);
  const surf = evaluateSharedWaterSurfaceCpu(localX, localZ, waveOpts);
  const dispX = surf.worldPos[0] - localX;
  const dispZ = surf.worldPos[2] - localZ;
  return {
    worldPos: [
      localX + dispX * v,
      bottomY * (1 - v) + surf.worldPos[1] * v,
      localZ + dispZ * v,
    ],
    surfaceY: surf.worldPos[1],
    isTopEdge: v >= 0.999999,
  };
}

export const WGSL_FTWATER_UNIFIED_CUBE_SHADER = /* wgsl */ `
struct FtUnifiedCubeUniforms {
  viewProj : mat4x4<f32>,
  camAndTime : vec4<f32>,
  boxLevelAndBottom : vec4<f32>,
  topColor : vec4<f32>,
  sideDeepColor : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uCube : FtUnifiedCubeUniforms;

struct CubeVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) wallV : f32,
  @location(2) surfaceY : f32,
};

@vertex
fn vsUnifiedWaterCube(@location(0) pos : vec3<f32>, @location(1) waterAttr : vec2<f32>) -> CubeVsOut {
  var o : CubeVsOut;
  let wv = clamp(waterAttr.y, 0.0, 1.0);
  let t = uCube.camAndTime.w;
  let waveY = uCube.boxLevelAndBottom.x + 0.24 * sin(pos.x * 0.26 + t * 1.4) * cos(pos.z * 0.22 - t * 1.1);
  let waveX = 0.12 * cos(pos.x * 0.26 + t * 1.4) * wv;
  let wy = mix(uCube.boxLevelAndBottom.y, waveY, wv);
  o.worldPos = vec3<f32>(pos.x + waveX, wy, pos.z);
  o.wallV = wv;
  o.surfaceY = waveY;
  o.clipPos = uCube.viewProj * vec4<f32>(o.worldPos, 1.0);
  return o;
}

@fragment
fn fsUnifiedWaterCube(in : CubeVsOut) -> @location(0) vec4<f32> {
  if (in.wallV < 0.998) {
    let subDepth = max(0.0, in.surfaceY - in.worldPos.y);
    let vol = mix(uCube.topColor.rgb * 0.45, uCube.sideDeepColor.rgb, clamp(subDepth / 5.5, 0.0, 1.0));
    let meniscus = smoothstep(0.08, 0.0, subDepth) * vec3<f32>(0.18, 0.36, 0.44);
    return vec4<f32>(vol + meniscus, 0.90);
  }
  return vec4<f32>(uCube.topColor.rgb, 0.94);
}
`;

// WebGpuAdditionalLightShadowPass.js — 4096×4096 自适应 2D Shadow Atlas 阴影管线（最多 3 辅助平行光 + 32~64 聚光/双抛物面点光 · 0 Storage 增量 · <=360L）。
// 核心架构：1. 共享单张 4096² depth32float 2D Atlas（降级自动 2048²）+ 6×64 元数据纹理；2. 四叉自适应 1024²/512²/256² 分配 + 子瓦片深度清空保静态缓存 0 重绘；3. 100% 向后兼容既有 API 与 D145/D165 单测。

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { WGSL_VIRTUAL_MESH_SHADOW_VERT } from './VirtualMeshPbrResolveWgsl.js';
import { FT_LOCAL_SHADOW_MODES, resolveLightSpotCosines } from '../pbr-core/FtUnifiedLightMath.js';
import {
  DEFAULT_SHADOW_ATLAS_SIZE,
  FALLBACK_SHADOW_ATLAS_SIZE,
  MAX_SHADOW_ATLAS_TILES,
  SHADOW_ATLAS_META_STRIDE_F32,
  SHADOW_TILE_MODES,
  selectPrimaryAndAdditionalDirLights,
  buildTexelSnappedDirOrthoMatrix,
  verifyShadowAtlasNoOverlap,
  allocateAdaptiveShadowAtlasTiles,
  WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT,
  WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
} from './FtShadowAtlasAllocator.js';

export {
  DEFAULT_SHADOW_ATLAS_SIZE,
  FALLBACK_SHADOW_ATLAS_SIZE,
  MAX_SHADOW_ATLAS_TILES,
  SHADOW_ATLAS_META_STRIDE_F32,
  SHADOW_TILE_MODES,
  selectPrimaryAndAdditionalDirLights,
  buildTexelSnappedDirOrthoMatrix,
  verifyShadowAtlasNoOverlap,
  allocateAdaptiveShadowAtlasTiles,
  WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT,
  WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
};

export const CSM_BASE_SHADOW_LAYERS = 3;
export const MAX_ADDITIONAL_SHADOW_SLICES = 8;
export const DEFAULT_DUAL_SPOT_FOV_DEG = 148.0;
export const DUAL_PARABOLOID_NDC_SCALE = 0.88;
const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
const DEG_TO_RAD = Math.PI / 180;

function norm3(x, y, z, fb = [0, -1, 0]) { const l = Math.hypot(x, y, z); return l > 1e-6 ? [x / l, y / l, z / l] : [...fb]; }

function buildLightBasis(dir3) {
  const [fx, fy, fz] = norm3(Number(dir3[0]) || 0, Number(dir3[1]) || 0, Number(dir3[2]) || 0, [0, -1, 0]);
  const up = Math.abs(fy) > 0.97 ? [0, 0, -1] : [0, 1, 0];
  let rx = fy * up[2] - fz * up[1], ry = fz * up[0] - fx * up[2], rz = fx * up[1] - fy * up[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  return { fx, fy, fz, rx, ry, rz, ux: ry * fz - rz * fy, uy: rz * fx - rx * fz, uz: rx * fy - ry * fx };
}

/** 构建列主序 OpenGL NDC Z∈[-w,w] 透视 ViewProj 矩阵（聚光灯专用，与 WGSL_VIRTUAL_MESH_SHADOW_VERT 及 WebGL2 严格 1:1 同构）。 */
export function buildPerspectiveLightViewProj(pos3, dir3, fovRad, nearPlane, farPlane, out16 = new Float32Array(16)) {
  const { fx, fy, fz, rx, ry, rz, ux, uy, uz } = buildLightBasis(dir3);
  const px = Number(pos3[0]) || 0, py = Number(pos3[1]) || 0, pz = Number(pos3[2]) || 0;
  const tx = -(rx * px + ry * py + rz * pz), ty = -(ux * px + uy * py + uz * pz), tz = (fx * px + fy * py + fz * pz);
  const safeFov = Math.max(0.12, Math.min(2.84, Number(fovRad) || 1.2));
  const near = Math.max(0.08, Number(nearPlane) || 0.2), far = Math.max(near + 0.5, Number(farPlane) || 20.0);
  const f = 1.0 / Math.tan(safeFov * 0.5), nf = 1.0 / (near - far), p10 = (far + near) * nf, p14 = (2.0 * far * near) * nf;
  out16.set([f * rx, f * ux, p10 * (-fx), fx, f * ry, f * uy, p10 * (-fy), fy, f * rz, f * uz, p10 * (-fz), fz, f * tx, f * ty, p10 * tz + p14, -tz]);
  return out16;
}

/** 构建点光双抛物面刚体光源空间矩阵：世界坐标映射为 (dot(R,p-P), dot(U,p-P), dot(F,p-P))，正前半球 z>=0。 */
export function buildDualParaboloidLightMatrix(pos3, dir3, out16 = new Float32Array(16)) {
  const { fx, fy, fz, rx, ry, rz, ux, uy, uz } = buildLightBasis(dir3);
  const px = Number(pos3[0]) || 0, py = Number(pos3[1]) || 0, pz = Number(pos3[2]) || 0;
  out16.set([rx, ux, fx, 0, ry, uy, fy, 0, rz, uz, fz, 0, -(rx * px + ry * py + rz * pz), -(ux * px + uy * py + uz * pz), -(fx * px + fy * py + fz * pz), 1]);
  return out16;
}

/** 构建点光双抛物面半球 6 个向内世界空间包围平面（赤道背后留 0.28×R 重叠裕量）。 */
export function buildHemisphereBoundsPlanes6(pos3, dir3, radius, out24 = new Float32Array(24)) {
  const { fx, fy, fz, rx, ry, rz, ux, uy, uz } = buildLightBasis(dir3);
  const px = Number(pos3[0]) || 0, py = Number(pos3[1]) || 0, pz = Number(pos3[2]) || 0, r = Math.max(0.5, Number(radius) || 16);
  const dR = rx * px + ry * py + rz * pz, dU = ux * px + uy * py + uz * pz, dF = fx * px + fy * py + fz * pz;
  out24.set([-rx, -ry, -rz, dR + r, rx, ry, rz, -dR + r, -ux, -uy, -uz, dU + r, ux, uy, uz, -dU + r, -fx, -fy, -fz, dF + r, fx, fy, fz, -dF + r * 0.28]);
  return out24;
}

/** 计算点光双半球背靠背主轴（默认 -Y 向下主覆盖地面/角色 + +Y 向上覆盖穹顶/高墙）。 */
export function computeDualSpotAxes(axisHint3 = null) {
  const b = Array.isArray(axisHint3) && axisHint3.length >= 3
    ? norm3(Number(axisHint3[0]) || 0, Number(axisHint3[1]) || 0, Number(axisHint3[2]) || 0, [0, -1, 0]) : [0, -1, 0];
  return { dir0: [b[0] || 0, b[1] || 0, b[2] || 0], dir1: [-b[0] || 0, -b[1] || 0, -b[2] || 0] };
}

/** CPU 同源评估双抛物面 360°×360° 采样覆盖权重（与 WGSL 1:1 对齐）。 */
export function evalDualParaboloidCoverageCpu(worldPos3, lightPos3, dir0 = [0, -1, 0], dir1 = [0, 1, 0], nearP = 0.2, farP = 25.0) {
  const ss = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const evalOne = (dir) => {
    const m = buildDualParaboloidLightMatrix(lightPos3, dir);
    const px = m[0] * worldPos3[0] + m[4] * worldPos3[1] + m[8] * worldPos3[2] + m[12];
    const py = m[1] * worldPos3[0] + m[5] * worldPos3[1] + m[9] * worldPos3[2] + m[13];
    const pz = m[2] * worldPos3[0] + m[6] * worldPos3[1] + m[10] * worldPos3[2] + m[14];
    const dist = Math.hypot(px, py, pz);
    if (dist <= nearP || dist >= farP) return { w: 0, u: -1, v: -1, inBounds: false };
    const dx = px / dist, dy = py / dist, dz = pz / dist;
    if (dz < -0.10) return { w: 0, u: -1, v: -1, inBounds: false };
    const halfS = DUAL_PARABOLOID_NDC_SCALE * 0.5, u = (dx / (1 + dz)) * halfS + 0.5, v = 0.5 - (dy / (1 + dz)) * halfS;
    if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998) return { w: 0, u, v, inBounds: false };
    return { w: ss(-0.08, 0.06, dz), u, v, inBounds: true };
  };
  const h0 = evalOne(dir0), h1 = evalOne(dir1);
  return { w0: h0.w, w1: h1.w, coverage: Math.min(1, h0.w + h1.w), u0: h0.u, v0: h0.v, u1: h1.u, v1: h1.v, inBounds0: h0.inBounds, inBounds1: h1.inBounds };
}

/** 兼容旧版 8 层局部光切片分配接口（底层统一委托给 4096² 自适应 Atlas 分配器，100% 兼容既有单测）。 */
export function allocateAdditionalLightShadowSlices(activeLights = [], camPos3 = [0, 0, 0], {
  maxSlices = MAX_ADDITIONAL_SHADOW_SLICES, baseLayer = CSM_BASE_SHADOW_LAYERS, shadowMapSize = 1024,
} = {}) {
  const plan = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: [], localLights: activeLights, camPos3,
    atlasSize: shadowMapSize >= 1024 ? DEFAULT_SHADOW_ATLAS_SIZE : FALLBACK_SHADOW_ATLAS_SIZE,
    maxTiles: Math.max(0, Math.min(MAX_SHADOW_ATLAS_TILES, Math.trunc(maxSlices))),
    baseLayer, buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  return { assignments: plan.localAssignments, slices: plan.tiles, usedSliceCount: plan.usedTiles };
}

/** 共享 WGSL 局部光 4-Tap RGSS PCF 采样库（兼容 csmTex 2DArray 四轨采样与 ftResolveLocalShadowFactor 缝合）。 */
export const WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER = /* wgsl */ `
const FT_ADD_SHADOW_PCF4 : array<vec2<f32>, 4> = array<vec2<f32>, 4>(
  vec2<f32>(-0.62, -0.24), vec2<f32>( 0.24, -0.62), vec2<f32>(-0.24,  0.62), vec2<f32>( 0.62,  0.24)
);
fn ftSampleShadow4TapRgss(csmTex : texture_depth_2d_array, cmpSampler : sampler_comparison, uvC : vec2<f32>, rUv : f32, layerIdx : i32, zSafe : f32) -> f32 {
  let s0 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[0] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s1 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[1] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s2 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[2] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  let s3 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvC + FT_ADD_SHADOW_PCF4[3] * rUv, vec2<f32>(0.002), vec2<f32>(0.998)), layerIdx, zSafe);
  return (s0 + s1 + s2 + s3) * 0.25;
}
fn ftSamplePerspectiveSlice4Tap(
  csmTex : texture_depth_2d_array, cmpSampler : sampler_comparison,
  wp : vec3<f32>, nGeom : vec3<f32>, lDir : vec3<f32>, layerIdx : i32, lvp : mat4x4<f32>, param : vec4<f32>
) -> vec2<f32> {
  let slope = clamp(1.0 - max(dot(nGeom, lDir), 0.0), 0.0, 1.0);
  if (param.w < 0.0) {
    let farP = -param.w; let nearP = clamp(farP * 0.02, 0.15, 1.0);
    let rawDist = length((lvp * vec4<f32>(wp, 1.0)).xyz);
    if (rawDist <= nearP || rawDist >= farP) { return vec2<f32>(1.0, 0.0); }
    let pL = (lvp * vec4<f32>(wp + nGeom * (rawDist * param.y * (0.45 + 1.55 * slope)), 1.0)).xyz;
    let dist = length(pL);
    if (dist <= nearP || dist >= farP) { return vec2<f32>(1.0, 0.0); }
    let d = pL / dist;
    if (d.z < -0.10) { return vec2<f32>(1.0, 0.0); }
    let u = (d.x / (1.0 + d.z)) * 0.44 + 0.5; let v = 0.5 - (d.y / (1.0 + d.z)) * 0.44;
    if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998) { return vec2<f32>(1.0, 0.0); }
    let zSafe = clamp(clamp((dist - nearP) / max(farP - nearP, 0.1), 0.0, 1.0) - param.z * (1.0 + slope * 1.8), 0.0, 1.0);
    return vec2<f32>(ftSampleShadow4TapRgss(csmTex, cmpSampler, vec2<f32>(u, v), param.x * 1.25, layerIdx, zSafe), smoothstep(-0.08, 0.06, d.z));
  }
  let rawClip = lvp * vec4<f32>(wp, 1.0); let nearP = max(param.w, 0.05);
  if (rawClip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let clip = lvp * vec4<f32>(wp + nGeom * (rawClip.w * param.y * (0.45 + 1.55 * slope)), 1.0);
  if (clip.w <= nearP) { return vec2<f32>(1.0, 0.0); }
  let invW = 1.0 / clip.w;
  let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  if (u <= 0.002 || u >= 0.998 || v <= 0.002 || v >= 0.998 || z < 0.0 || z > 1.0) { return vec2<f32>(1.0, 0.0); }
  let edgeWeight = smoothstep(0.003, 0.068, min(min(u, 1.0 - u), min(v, 1.0 - v)));
  return vec2<f32>(ftSampleShadow4TapRgss(csmTex, cmpSampler, vec2<f32>(u, v), param.x * 1.15, layerIdx, clamp(z - param.z * (1.0 + slope * 1.6), 0.0, 1.0)), edgeWeight);
}
fn ftResolveLocalShadowFactor(s0 : vec2<f32>, s1 : vec2<f32>, isDualSpot : bool, strength : f32) -> f32 {
  var rawLit : f32 = 1.0;
  if (!isDualSpot) { rawLit = mix(1.0, s0.x, s0.y); }
  else {
    let wSum = s0.y + s1.y;
    if (wSum > 1e-4) { rawLit = mix(1.0, (s0.x * s0.y + s1.x * s1.y) / wSum, clamp(wSum, 0.0, 1.0)); }
  }
  return mix(1.0, rawLit, clamp(strength, 0.0, 1.0));
}
`;

/** 创建 4096×4096 自适应 2D Shadow Atlas 子管线（支持 3 辅助平行光 + 32~64 局部阴影灯 + 子瓦片静态缓存 + 稳态 0 BindGroup）。 */
export function createWebGpuAdditionalLightShadowPass({
  device, csm, instanceCullPipeline, meshesGpu, instancesGpu, clustersGpu,
  verticesGpu, indicesGpu, pageTableGpu, boneTexView, dummyHiZView,
  maxTaskTiles = 131072, maxShadowDraws = 262144, enableStaticCache = true, atlasSize = DEFAULT_SHADOW_ATLAS_SIZE,
} = {}) {
  const maxDim = Number(device.limits?.maxTextureDimension2D) || DEFAULT_SHADOW_ATLAS_SIZE;
  const effAtlasSize = Math.min(maxDim >= 4096 ? DEFAULT_SHADOW_ATLAS_SIZE : FALLBACK_SHADOW_ATLAS_SIZE, atlasSize >= 4096 ? 4096 : 2048);
  const tileCap = MAX_SHADOW_ATLAS_TILES;
  const safeTiles = Math.max(256, Math.trunc(maxTaskTiles)), safeDraws = Math.max(1024, Math.trunc(maxShadowDraws));
  const shadowTaskTilesGpu = device.createBuffer({ size: safeTiles * 16, usage: GPUBufferUsage.STORAGE });
  const shadowDrawsGpu = device.createBuffer({ size: safeDraws * 8, usage: GPUBufferUsage.STORAGE });
  const dummyOcclGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  const dummyFbGpu = device.createBuffer({ size: 144, usage: GPUBufferUsage.STORAGE });

  const shadowAtlasTex = device.createTexture({
    size: [effAtlasSize, effAtlasSize, 1], format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const atlasView = shadowAtlasTex.createView();
  const shadowMetaTex = device.createTexture({
    size: [6, tileCap, 1], format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const metaView = shadowMetaTex.createView();

  const canCreatePipe = typeof device.createRenderPipeline === 'function';
  const dpShadowRenderPipeline = canCreatePipe ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_SHADOW_VERT }), entryPoint: 'main' },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.85 },
  }) : csm.shadowRenderPipeline;
  const atlasTileClearPipeline = canCreatePipe ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: device.createShaderModule({ code: WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT }), entryPoint: 'main' },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  }) : null;

  const instUniforms = [], cullUniforms = [], camUniforms = [], tileDispatches = [], shadowIndirects = [];
  const instBgs = [], cullBgs = [], renderBgs = [], dpRenderBgs = [];
  for (let s = 0; s < tileCap; s += 1) {
    const iu = device.createBuffer({ size: 304, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const cu = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const vu = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const td = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
    const si = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
    instUniforms.push(iu); cullUniforms.push(cu); camUniforms.push(vu); tileDispatches.push(td); shadowIndirects.push(si);
    instBgs.push(device.createBindGroup({ layout: instanceCullPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: iu } }, { binding: 1, resource: { buffer: meshesGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowTaskTilesGpu } },
      { binding: 4, resource: { buffer: td } }, { binding: 5, resource: dummyHiZView }, { binding: 6, resource: { buffer: dummyOcclGpu } }, { binding: 7, resource: { buffer: dummyFbGpu } },
    ] }));
    cullBgs.push(device.createBindGroup({ layout: csm.shadowCullPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: cu } }, { binding: 1, resource: { buffer: clustersGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowTaskTilesGpu } },
      { binding: 4, resource: { buffer: shadowDrawsGpu } }, { binding: 5, resource: { buffer: si } }, { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: { buffer: td } },
    ] }));
    const rEntries = [
      { binding: 0, resource: { buffer: vu } }, { binding: 1, resource: { buffer: clustersGpu } }, { binding: 2, resource: { buffer: instancesGpu } }, { binding: 3, resource: { buffer: shadowDrawsGpu } },
      { binding: 4, resource: { buffer: verticesGpu } }, { binding: 5, resource: { buffer: indicesGpu } }, { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: boneTexView },
    ];
    const rBg = device.createBindGroup({ layout: csm.shadowRenderPipeline.getBindGroupLayout(0), entries: rEntries });
    renderBgs.push(rBg);
    dpRenderBgs.push(dpShadowRenderPipeline === csm.shadowRenderPipeline ? rBg : device.createBindGroup({ layout: dpShadowRenderPipeline.getBindGroupLayout(0), entries: rEntries }));
  }

  const vpFloat32 = new Float32Array(MAX_ADDITIONAL_SHADOW_SLICES * 16), paramsFloat32 = new Float32Array(MAX_ADDITIONAL_SHADOW_SLICES * 4);
  const dirTileIndices = new Int32Array([-1, -1, -1]);
  const lastMetaF32 = new Float32Array(tileCap * SHADOW_ATLAS_META_STRIDE_F32);
  const instBuf = new ArrayBuffer(304), instCpu = new Float32Array(instBuf), instU32 = new Uint32Array(instBuf);
  const cullCpu = new Float32Array(48), camCpu = new Float32Array(20), planesScratch = new Float32Array(24);
  const resetTileCpu = new Uint32Array([0, 1, 1, 0]), resetDrawCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const cachedPoseKeys = new Array(tileCap).fill('');
  let staticCacheOn = Boolean(enableStaticCache), dynamicDirty = false, atlasInitialized = false;
  let lastActiveTiles = 0, lastRenderedTiles = 0, lastDirShadows = 0, lastLocalShadows = 0, totalTileEvals = 0, cachedTileSkips = 0, disposed = false;

  function syncMetaTexture(metaF32, force = false) {
    let diff = force;
    if (!diff) { for (let i = 0; i < metaF32.length; i += 1) { if (Math.abs(metaF32[i] - lastMetaF32[i]) > 1e-6) { diff = true; break; } } }
    if (!diff) return;
    lastMetaF32.set(metaF32);
    device.queue.writeTexture({ texture: shadowMetaTex, origin: [0, 0, 0] }, metaF32, { bytesPerRow: 6 * 16, rowsPerImage: tileCap }, [6, tileCap, 1]);
  }

  function encode(encoder, { tileLightCuller, additionalDirLights = [], camPos3 = [0, 0, 0], camForward3 = [0, 0, -1], instanceCount = 0, cullingMask = 0xffffffff, timeSec = 0, hasDynamicMoving = false, forceAll = false, onAdditionalShadowRaster = null } = {}) {
    if (disposed) return { activeSlices: 0, renderedSlices: 0 };
    const activeLights = tileLightCuller?.getActiveLights?.() || [];
    const hasDir = Array.isArray(additionalDirLights) && additionalDirLights.length > 0;
    if (!activeLights.length && !hasDir) {
      if (lastActiveTiles > 0) {
        vpFloat32.fill(0); paramsFloat32.fill(0); dirTileIndices.fill(-1); cachedPoseKeys.fill('');
        syncMetaTexture(new Float32Array(tileCap * SHADOW_ATLAS_META_STRIDE_F32), true);
        lastActiveTiles = 0; lastRenderedTiles = 0; lastDirShadows = 0; lastLocalShadows = 0;
      }
      return { activeSlices: 0, renderedSlices: 0 };
    }
    const plan = allocateAdaptiveShadowAtlasTiles({
      additionalDirLights, localLights: activeLights, camPos3, camForward3,
      atlasSize: effAtlasSize, maxTiles: tileCap, baseLayer: CSM_BASE_SHADOW_LAYERS,
      buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
    });
    tileLightCuller?.applyShadowSliceAssignments?.(plan.localAssignments);
    dirTileIndices.set(plan.dirTileIndices);
    syncMetaTexture(plan.metaFloat32, !atlasInitialized);
    vpFloat32.fill(0); paramsFloat32.fill(0);
    const anyDyn = Boolean(hasDynamicMoving || dynamicDirty), instWg = Math.max(1, Math.ceil(Math.max(1, instanceCount) / 64));
    dynamicDirty = false;
    let rendered = 0;

    for (let i = 0; i < plan.tiles.length; i += 1) {
      const t = plan.tiles[i], s = t.tileIndex;
      if (s < MAX_ADDITIONAL_SHADOW_SLICES) { vpFloat32.set(t.vp16, s * 16); paramsFloat32.set(t.params4, s * 4); }
      totalTileEvals += 1;
      if (staticCacheOn && t.isStatic && !forceAll && !anyDyn && atlasInitialized && cachedPoseKeys[s] === t.poseKey) { cachedTileSkips += 1; continue; }
      cachedPoseKeys[s] = t.poseKey; rendered += 1;

      const drawVm = instanceCount > 0 && (cullingMask >>> 0) !== 0;
      if (drawVm) {
        if (t.isDualParaboloid) buildHemisphereBoundsPlanes6(t.pos3, t.dir3, t.radius, planesScratch);
        else if (t.planes24) planesScratch.set(t.planes24);
        else extractFrustumPlanes6Into(t.vp16, planesScratch);
        const projScale = t.isDirectional || t.isDualParaboloid ? t.size * 0.5 : (t.size * 0.5) / Math.max(0.1, Math.tan((t.fovRad || 1.2) * 0.5));
        const approxTpm = t.isDirectional ? t.size / Math.max(8, t.halfExt * 2) : t.size / Math.max(2.0, t.radius * 0.75);
        instCpu.set(t.vp16, 0); instCpu.set(t.vp16, 16);
        instCpu[32] = t.pos3[0]; instCpu[33] = t.pos3[1]; instCpu[34] = t.pos3[2]; instCpu[35] = projScale;
        instCpu[36] = 1.6; instCpu[37] = t.near; instCpu[38] = instanceCount; instCpu[39] = safeDraws;
        instCpu.set(planesScratch, 40);
        instCpu[64] = 0; instCpu[65] = 0; instCpu[66] = 0; instCpu[67] = safeTiles;
        instCpu[68] = 0; instCpu[69] = 0; instCpu[70] = t.isDirectional ? 1.0 : 0.0; instCpu[71] = 0;
        instU32[72] = cullingMask >>> 0; instU32[73] = 0; instU32[74] = 0; instU32[75] = 0;
        cullCpu.set(t.vp16, 0); cullCpu.set(planesScratch, 16);
        cullCpu[40] = t.pos3[0]; cullCpu[41] = t.pos3[1]; cullCpu[42] = t.pos3[2]; cullCpu[43] = 1.6;
        cullCpu[44] = approxTpm; cullCpu[45] = t.near; cullCpu[46] = safeDraws; cullCpu[47] = t.tileIndex;
        camCpu.set(t.vp16, 0); camCpu[16] = timeSec; camCpu[17] = t.isDualParaboloid ? 1.0 : 0.0; camCpu[18] = t.near; camCpu[19] = t.far;
        device.queue.writeBuffer(instUniforms[s], 0, instCpu); device.queue.writeBuffer(cullUniforms[s], 0, cullCpu);
        device.queue.writeBuffer(camUniforms[s], 0, camCpu); device.queue.writeBuffer(tileDispatches[s], 0, resetTileCpu); device.queue.writeBuffer(shadowIndirects[s], 0, resetDrawCpu);
        const pInst = encoder.beginComputePass(); pInst.setPipeline(instanceCullPipeline); pInst.setBindGroup(0, instBgs[s]); pInst.dispatchWorkgroups(instWg, 1, 1); pInst.end();
        const pClu = encoder.beginComputePass(); pClu.setPipeline(csm.shadowCullPipeline); pClu.setBindGroup(0, cullBgs[s]); pClu.dispatchWorkgroupsIndirect(tileDispatches[s], 0); pClu.end();
      }
      const needFullClear = !atlasInitialized;
      atlasInitialized = true;
      const pDepth = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: atlasView, depthClearValue: 1.0, depthLoadOp: needFullClear ? 'clear' : 'load', depthStoreOp: 'store' } });
      pDepth.setViewport?.(t.x, t.y, t.size, t.size, 0, 1);
      pDepth.setScissorRect?.(t.x, t.y, t.size, t.size);
      if (!needFullClear && atlasTileClearPipeline) { pDepth.setPipeline(atlasTileClearPipeline); pDepth.draw?.(3, 1, 0, 0); }
      if (drawVm) { pDepth.setPipeline(t.isDualParaboloid ? dpShadowRenderPipeline : csm.shadowRenderPipeline); pDepth.setBindGroup(0, t.isDualParaboloid ? dpRenderBgs[s] : renderBgs[s]); pDepth.drawIndirect(shadowIndirects[s], 0); }
      if (typeof onAdditionalShadowRaster === 'function' && !t.isDualParaboloid && !t.isDirectional) onAdditionalShadowRaster(pDepth, t);
      pDepth.end();
    }
    for (let s = plan.usedTiles; s < tileCap; s += 1) cachedPoseKeys[s] = '';
    lastActiveTiles = plan.usedTiles; lastRenderedTiles = rendered; lastDirShadows = plan.dirShadowCount; lastLocalShadows = plan.localShadowCount;
    return { activeSlices: lastActiveTiles, renderedSlices: lastRenderedTiles };
  }

  const getAtlasStats = () => ({
    atlasSize: effAtlasSize, usedTiles: lastActiveTiles, totalCapacity: tileCap,
    dirShadowCount: lastDirShadows, localShadowCount: lastLocalShadows, renderedTilesThisFrame: lastRenderedTiles,
    staticCacheHitRate: totalTileEvals > 0 ? Number((cachedTileSkips / totalTileEvals).toFixed(3)) : 0,
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    shadowAtlasTex.destroy(); shadowMetaTex.destroy();
    [shadowTaskTilesGpu, shadowDrawsGpu, dummyOcclGpu, dummyFbGpu, ...instUniforms, ...cullUniforms, ...camUniforms, ...tileDispatches, ...shadowIndirects].forEach((b) => b?.destroy());
  }

  return {
    encode, vpFloat32, paramsFloat32, dirTileIndices, atlasView, metaView, getAtlasStats,
    markDynamicDirty() { dynamicDirty = true; }, invalidateAll() { cachedPoseKeys.fill(''); atlasInitialized = false; },
    setStaticCacheEnabled(v) { staticCacheOn = Boolean(v); if (!staticCacheOn) cachedPoseKeys.fill(''); },
    getStats: () => ({ maxSlices: tileCap, activeSlices: lastActiveTiles, renderedSlices: lastRenderedTiles, staticCacheEnabled: staticCacheOn, ...getAtlasStats() }),
    dispose,
  };
}

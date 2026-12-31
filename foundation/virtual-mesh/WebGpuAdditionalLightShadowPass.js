// WebGpuAdditionalLightShadowPass.js — 4096²/2048² 自适应 2D Shadow Atlas 阴影管线（4 平行光全阴影 + 64 局部灯 + 真正动静分离双缓存 · 0 Storage 增量 · <=360L）。

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { WGSL_VIRTUAL_MESH_SHADOW_VERT } from './VirtualMeshPbrResolveWgsl.js';
import { FT_LOCAL_SHADOW_MODES } from '../pbr-core/FtUnifiedLightMath.js';
import {
  DEFAULT_SHADOW_ATLAS_SIZE, FALLBACK_SHADOW_ATLAS_SIZE, MAX_SHADOW_ATLAS_TILES, SHADOW_ATLAS_META_STRIDE_F32, SHADOW_TILE_MODES,
  selectPrimaryAndAdditionalDirLights, buildTexelSnappedDirOrthoMatrix, verifyShadowAtlasNoOverlap, allocateAdaptiveShadowAtlasTiles,
  WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT, WGSL_SHADOW_ATLAS_SAMPLER_HELPER,
} from './FtShadowAtlasAllocator.js';
import { WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER } from './FtShadowAtlasWgsl.js';
import { resolveAdaptiveShadowAtlasResolution } from './FtShadowTierPolicy.js';
import { createFtShadowStaticDynamicCache } from './FtShadowStaticDynamicCache.js';

export {
  DEFAULT_SHADOW_ATLAS_SIZE, FALLBACK_SHADOW_ATLAS_SIZE, MAX_SHADOW_ATLAS_TILES, SHADOW_ATLAS_META_STRIDE_F32, SHADOW_TILE_MODES,
  selectPrimaryAndAdditionalDirLights, buildTexelSnappedDirOrthoMatrix, verifyShadowAtlasNoOverlap, allocateAdaptiveShadowAtlasTiles,
  WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT, WGSL_SHADOW_ATLAS_SAMPLER_HELPER, WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER,
};

export const CSM_BASE_SHADOW_LAYERS = 3;
export const MAX_ADDITIONAL_SHADOW_SLICES = 8;
export const DEFAULT_DUAL_SPOT_FOV_DEG = 148.0;
export const DUAL_PARABOLOID_NDC_SCALE = 0.88;
const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
const norm3 = (x, y, z, fb = [0, -1, 0]) => { const l = Math.hypot(x, y, z); return l > 1e-6 ? [x / l, y / l, z / l] : [...fb]; };

/** WebGPU 规范合规的单瓦片深度恢复着色器（textureLoad + @builtin(frag_depth) 配合 setScissorRect，规避 Dawn 禁止 depth32float 局部 copyTextureToTexture 报错）。 */
export const WGSL_SHADOW_ATLAS_TILE_COPY_SHADER = /* wgsl */ `
@group(0) @binding(0) var srcStaticDepthAtlas : texture_depth_2d;
@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(p[vid], 1.0, 1.0);
}
@fragment
fn fs_main(@builtin(position) fc : vec4<f32>) -> @builtin(frag_depth) f32 {
  return textureLoad(srcStaticDepthAtlas, vec2<i32>(fc.xy), 0);
}
`;

function buildLightBasis(dir3) {
  const [fx, fy, fz] = norm3(Number(dir3[0]) || 0, Number(dir3[1]) || 0, Number(dir3[2]) || 0, [0, -1, 0]);
  const up = Math.abs(fy) > 0.97 ? [0, 0, -1] : [0, 1, 0];
  let rx = fy * up[2] - fz * up[1], ry = fz * up[0] - fx * up[2], rz = fx * up[1] - fy * up[0];
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  return { fx, fy, fz, rx, ry, rz, ux: ry * fz - rz * fy, uy: rz * fx - rx * fz, uz: rx * fy - ry * fx };
}

/** 构建列主序 OpenGL NDC Z∈[-w,w] 透视 ViewProj 矩阵（聚光灯专用，与 WGSL 及 WebGL2 严格 1:1 同构）。 */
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

/** 兼容旧版 8 层局部光切片分配接口（底层统一委托给 4096²/2048² 自适应 Atlas 分配器）。 */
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

/** 创建 4096²/2048² 自适应 2D Shadow Atlas 子管线（3 辅助平行光 + 64 局部灯 + 真动静分离双缓存 + 稳态 0 BindGroup）。 */
export function createWebGpuAdditionalLightShadowPass({
  device, csm, instanceCullPipeline, meshesGpu, instancesGpu, clustersGpu,
  verticesGpu, indicesGpu, pageTableGpu, boneTexView, dummyHiZView,
  maxTaskTiles = 131072, maxShadowDraws = 262144, enableStaticCache = true,
  enableStaticDynamicSplit = true, atlasSize = 'auto',
} = {}) {
  const deviceMaxTex2D = Math.max(1024, Math.trunc(Number(device.limits?.maxTextureDimension2D) || DEFAULT_SHADOW_ATLAS_SIZE));
  let resState = resolveAdaptiveShadowAtlasResolution(atlasSize, deviceMaxTex2D);
  const tileCap = MAX_SHADOW_ATLAS_TILES;
  const safeTiles = Math.max(256, Math.trunc(maxTaskTiles)), safeDraws = Math.max(1024, Math.trunc(maxShadowDraws));
  const shadowTaskTilesGpu = device.createBuffer({ size: safeTiles * 16, usage: GPUBufferUsage.STORAGE });
  const shadowDrawsGpu = device.createBuffer({ size: safeDraws * 8, usage: GPUBufferUsage.STORAGE });
  const dummyOcclGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  const dummyFbGpu = device.createBuffer({ size: 144, usage: GPUBufferUsage.STORAGE });

  const copyDstBit = GPUTextureUsage.COPY_DST || 2;
  const atlasUsage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
  let shadowAtlasTex = null, staticShadowAtlasTex = null, atlasView = null, staticAtlasView = null, staticCopyBg = null;
  let atlasGeneration = 0, atlasInitialized = false, staticAtlasInitialized = false, staticTileRestorePasses = 0;

  const sdCache = createFtShadowStaticDynamicCache({ tileCapacity: tileCap, enabled: enableStaticDynamicSplit });
  const shadowMetaTex = device.createTexture({ size: [6, tileCap, 1], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | copyDstBit });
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
  const copyMod = canCreatePipe ? device.createShaderModule({ code: WGSL_SHADOW_ATLAS_TILE_COPY_SHADER }) : null;
  const atlasTileCopyPipeline = copyMod ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: copyMod, entryPoint: 'vs_main' }, fragment: { module: copyMod, entryPoint: 'fs_main', targets: [] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  }) : null;

  function rebuildAtlasTextures(nextSize) {
    shadowAtlasTex?.destroy(); staticShadowAtlasTex?.destroy();
    shadowAtlasTex = device.createTexture({ size: [nextSize, nextSize, 1], format: 'depth32float', usage: atlasUsage });
    staticShadowAtlasTex = device.createTexture({ size: [nextSize, nextSize, 1], format: 'depth32float', usage: atlasUsage });
    atlasView = shadowAtlasTex.createView();
    staticAtlasView = staticShadowAtlasTex.createView();
    staticCopyBg = atlasTileCopyPipeline ? device.createBindGroup({ layout: atlasTileCopyPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: staticAtlasView }] }) : null;
    atlasGeneration += 1;
    atlasInitialized = false; staticAtlasInitialized = false;
    sdCache.resetAll();
  }
  rebuildAtlasTextures(resState.effectiveResolution);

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
  const dirTileIndices = new Int32Array([-1, -1, -1]), lastMetaF32 = new Float32Array(tileCap * SHADOW_ATLAS_META_STRIDE_F32);
  const instBuf = new ArrayBuffer(304), instCpu = new Float32Array(instBuf), instU32 = new Uint32Array(instBuf);
  const cullCpu = new Float32Array(48), camCpu = new Float32Array(20), planesScratch = new Float32Array(24);
  const resetTileCpu = new Uint32Array([0, 1, 1, 0]), resetDrawCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  let staticCacheOn = Boolean(enableStaticCache), dynamicDirty = false, disposed = false;
  let lastActiveTiles = 0, lastRenderedTiles = 0, lastDirShadows = 0, lastLocalShadows = 0, totalTileEvals = 0, cachedTileSkips = 0;

  function syncMetaTexture(metaF32, force = false) {
    let diff = force;
    if (!diff) { for (let i = 0; i < metaF32.length; i += 1) { if (Math.abs(metaF32[i] - lastMetaF32[i]) > 1e-6) { diff = true; break; } } }
    if (!diff) return;
    lastMetaF32.set(metaF32);
    device.queue.writeTexture({ texture: shadowMetaTex, origin: [0, 0, 0] }, metaF32, { bytesPerRow: 6 * 16, rowsPerImage: tileCap }, [6, tileCap, 1]);
  }

  function encodeTileCull(encoder, t, s, instanceCount, cullingMask, timeSec, instWg) {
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

  function encode(encoder, { tileLightCuller, additionalDirLights = [], camPos3 = [0, 0, 0], camForward3 = [0, 0, -1], instanceCount = 0, cullingMask = 0xffffffff, timeSec = 0, hasDynamicMoving = false, dynamicCasters = null, forceAll = false, onAdditionalShadowRaster = null, onDynamicShadowRaster = null } = {}) {
    if (disposed) return { activeSlices: 0, renderedSlices: 0 };
    if (Array.isArray(dynamicCasters)) sdCache.setDynamicCasters(dynamicCasters);
    const activeLights = tileLightCuller?.getActiveLights?.() || [];
    const hasDir = Array.isArray(additionalDirLights) && additionalDirLights.length > 0;
    if (!activeLights.length && !hasDir) {
      if (lastActiveTiles > 0) {
        vpFloat32.fill(0); paramsFloat32.fill(0); dirTileIndices.fill(-1); sdCache.clearUnusedSlots(0);
        syncMetaTexture(new Float32Array(tileCap * SHADOW_ATLAS_META_STRIDE_F32), true);
        lastActiveTiles = 0; lastRenderedTiles = 0; lastDirShadows = 0; lastLocalShadows = 0;
      }
      return { activeSlices: 0, renderedSlices: 0 };
    }
    const plan = allocateAdaptiveShadowAtlasTiles({
      additionalDirLights, localLights: activeLights, camPos3, camForward3,
      atlasSize: resState.effectiveResolution, maxTiles: tileCap, baseLayer: CSM_BASE_SHADOW_LAYERS,
      buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
    });
    tileLightCuller?.applyShadowSliceAssignments?.(plan.localAssignments);
    dirTileIndices.set(plan.dirTileIndices);
    syncMetaTexture(plan.metaFloat32, !atlasInitialized);
    vpFloat32.fill(0); paramsFloat32.fill(0);
    const anyDyn = Boolean(hasDynamicMoving || dynamicDirty), instWg = Math.max(1, Math.ceil(Math.max(1, instanceCount) / 64));
    const drawVm = instanceCount > 0 && (cullingMask >>> 0) !== 0;
    dynamicDirty = false;
    let rendered = 0;

    for (let i = 0; i < plan.tiles.length; i += 1) {
      const t = plan.tiles[i], s = t.tileIndex;
      if (s < MAX_ADDITIONAL_SHADOW_SLICES) { vpFloat32.set(t.vp16, s * 16); paramsFloat32.set(t.params4, s * 4); }
      totalTileEvals += 1;
      const act = sdCache.evaluateTileAction(t, { forceAll: forceAll || !staticCacheOn || !atlasInitialized, externalDynamicDirty: anyDyn });
      if (act.action === 'cache_hit') { cachedTileSkips += 1; continue; }
      rendered += 1;

      if (act.needsStaticRender) {
        if (drawVm) encodeTileCull(encoder, t, s, instanceCount, cullingMask, timeSec, instWg);
        const targetView = sdCache.isEnabled ? staticAtlasView : atlasView;
        const needFullClear = sdCache.isEnabled ? !staticAtlasInitialized : !atlasInitialized;
        if (sdCache.isEnabled) staticAtlasInitialized = true;
        atlasInitialized = true;
        const pDepth = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: targetView, depthClearValue: 1.0, depthLoadOp: needFullClear ? 'clear' : 'load', depthStoreOp: 'store' } });
        pDepth.setViewport?.(t.x, t.y, t.size, t.size, 0, 1); pDepth.setScissorRect?.(t.x, t.y, t.size, t.size);
        if (!needFullClear && atlasTileClearPipeline) { pDepth.setPipeline(atlasTileClearPipeline); pDepth.draw?.(3, 1, 0, 0); }
        if (drawVm) { pDepth.setPipeline(t.isDualParaboloid ? dpShadowRenderPipeline : csm.shadowRenderPipeline); pDepth.setBindGroup(0, t.isDualParaboloid ? dpRenderBgs[s] : renderBgs[s]); pDepth.drawIndirect(shadowIndirects[s], 0); }
        if (typeof onAdditionalShadowRaster === 'function' && !t.isDualParaboloid && !t.isDirectional) onAdditionalShadowRaster(pDepth, t);
        pDepth.end();
      }
      const doRestore = Boolean(act.needsCopyFromStatic && sdCache.isEnabled && atlasTileCopyPipeline && staticCopyBg);
      const doDyn = Boolean(act.needsDynamicOverlay && typeof onDynamicShadowRaster === 'function');
      if (doRestore || doDyn) {
        const pDyn = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: atlasView, depthClearValue: 1.0, depthLoadOp: 'load', depthStoreOp: 'store' } });
        pDyn.setViewport?.(t.x, t.y, t.size, t.size, 0, 1); pDyn.setScissorRect?.(t.x, t.y, t.size, t.size);
        if (doRestore) { pDyn.setPipeline(atlasTileCopyPipeline); pDyn.setBindGroup(0, staticCopyBg); pDyn.draw?.(3, 1, 0, 0); staticTileRestorePasses += 1; }
        if (doDyn) onDynamicShadowRaster(pDyn, t, act.overlappingCasters);
        pDyn.end();
      }
    }
    sdCache.clearUnusedSlots(plan.usedTiles);
    lastActiveTiles = plan.usedTiles; lastRenderedTiles = rendered; lastDirShadows = plan.dirShadowCount; lastLocalShadows = plan.localShadowCount;
    return { activeSlices: lastActiveTiles, renderedSlices: lastRenderedTiles };
  }

  function setAtlasResolution(requested = 'auto') {
    if (disposed) return resState;
    const next = resolveAdaptiveShadowAtlasResolution(requested, deviceMaxTex2D);
    const changed = next.effectiveResolution !== resState.effectiveResolution;
    resState = next;
    if (changed) rebuildAtlasTextures(resState.effectiveResolution);
    return { ...resState, atlasGeneration, rebuilt: changed };
  }

  const getAtlasStats = () => ({
    atlasSize: resState.effectiveResolution, usedTiles: lastActiveTiles, totalCapacity: tileCap,
    dirShadowCount: lastDirShadows, localShadowCount: lastLocalShadows, renderedTilesThisFrame: lastRenderedTiles,
    staticCacheHitRate: totalTileEvals > 0 ? Number((cachedTileSkips / totalTileEvals).toFixed(3)) : 0,
  });

  const getShadowAtlasStats = () => {
    const base = getAtlasStats(), sd = sdCache.getStats();
    return {
      ...base, requestedResolution: resState.requestedResolution, effectiveResolution: resState.effectiveResolution,
      deviceMaxTex2D, staticDynamicSplitEnabled: sd.staticDynamicSplitEnabled, staticCacheHits: sd.staticCacheHits,
      staticRedraws: sd.staticRedraws, dynamicOverlayDraws: sd.dynamicOverlayDraws, staticTileRestorePasses, activeTileCount: lastActiveTiles,
    };
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    shadowAtlasTex?.destroy(); staticShadowAtlasTex?.destroy(); shadowMetaTex.destroy();
    [shadowTaskTilesGpu, shadowDrawsGpu, dummyOcclGpu, dummyFbGpu, ...instUniforms, ...cullUniforms, ...camUniforms, ...tileDispatches, ...shadowIndirects].forEach((b) => b?.destroy());
  }

  return {
    encode, vpFloat32, paramsFloat32, dirTileIndices,
    get atlasView() { return atlasView; }, get staticAtlasView() { return staticAtlasView; }, get metaView() { return metaView; }, get atlasGeneration() { return atlasGeneration; },
    setAtlasResolution, setStaticDynamicSplit: (v) => sdCache.setEnabled(Boolean(v)), invalidateStaticShadows: () => sdCache.invalidateStatic(),
    setDynamicShadowCasters: (c) => sdCache.setDynamicCasters(c), getAtlasStats, getShadowAtlasStats,
    markDynamicDirty() { dynamicDirty = true; }, invalidateAll() { sdCache.resetAll(); atlasInitialized = false; staticAtlasInitialized = false; },
    setStaticCacheEnabled(v) { staticCacheOn = Boolean(v); if (!staticCacheOn) sdCache.invalidateStatic(); },
    getStats: () => ({ maxSlices: tileCap, activeSlices: lastActiveTiles, renderedSlices: lastRenderedTiles, staticCacheEnabled: staticCacheOn, ...getShadowAtlasStats() }),
    dispose,
  };
}

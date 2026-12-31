// WebGpuAdditionalLightShadowPass.js — 复借主光 csmTex 2DArray (Layer 3..10, 0 新增纹理槽) 的聚光灯(1层透视)与点光 360°×360° 无盲区双抛物面(2层)实时 GPU 阴影管线（L0 · <=360L）。
// 核心架构：1. 零新增纹理绑定复借 csmTex Layer 3..10；2. 聚光 1 层透视 + 点光 2 层双抛物面(0.88 缩放 + 赤道 ±6° 重叠消除 ±16° 水平盲带)；3. 严滤 enabled===false、禁 extraParams.z=1 误杀大地形与 0.5mm 稳定 poseKey 静态零重绘。

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { WGSL_VIRTUAL_MESH_SHADOW_VERT } from './VirtualMeshPbrResolveWgsl.js';
import { FT_LOCAL_SHADOW_MODES, resolveLightSpotCosines } from '../pbr-core/FtUnifiedLightMath.js';

export const CSM_BASE_SHADOW_LAYERS = 3;
export const MAX_ADDITIONAL_SHADOW_SLICES = 8;
export const DEFAULT_DUAL_SPOT_FOV_DEG = 148.0;
export const DUAL_PARABOLOID_NDC_SCALE = 0.88;
const MAX_VERTS_PER_INDIRECT_CLUSTER = 128 * 3;
const DEG_TO_RAD = Math.PI / 180;

function norm3(x, y, z, fb = [0, -1, 0]) {
  const l = Math.hypot(x, y, z);
  return l > 1e-6 ? [x / l, y / l, z / l] : [...fb];
}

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
  out16[0] = f * rx;  out16[1] = f * ux;  out16[2] = p10 * (-fx); out16[3] = fx;
  out16[4] = f * ry;  out16[5] = f * uy;  out16[6] = p10 * (-fy); out16[7] = fy;
  out16[8] = f * rz;  out16[9] = f * uz;  out16[10] = p10 * (-fz); out16[11] = fz;
  out16[12] = f * tx; out16[13] = f * ty; out16[14] = p10 * tz + p14; out16[15] = -tz;
  return out16;
}

/** 构建点光双抛物面(Dual-Paraboloid)刚体光源空间矩阵：世界坐标映射为 (dot(R,p-P), dot(U,p-P), dot(F,p-P))，正前半球 z>=0。 */
export function buildDualParaboloidLightMatrix(pos3, dir3, out16 = new Float32Array(16)) {
  const { fx, fy, fz, rx, ry, rz, ux, uy, uz } = buildLightBasis(dir3);
  const px = Number(pos3[0]) || 0, py = Number(pos3[1]) || 0, pz = Number(pos3[2]) || 0;
  out16.set([rx, ux, fx, 0, ry, uy, fy, 0, rz, uz, fz, 0, -(rx * px + ry * py + rz * pz), -(ux * px + uy * py + uz * pz), -(fx * px + fy * py + fz * pz), 1]);
  return out16;
}

/** 构建点光双抛物面半球 6 个向内世界空间包围平面（赤道背后留 0.28×R 重叠裕量，确保跨赤道物体零漏剔）。 */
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

/** CPU 同源评估双抛物面 360°×360° 采样覆盖权重（与 WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER 1:1 对齐，用于单测严验零赤道盲区）。 */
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

function buildSlicePoseKey(lightKey, mode, coneIdx, pos3, dir3, fovOrScale, near, far) {
  const q = (v) => Math.round((Number(v) || 0) * 2000);
  return `${lightKey}:${mode}:${coneIdx}|${q(pos3[0])},${q(pos3[1])},${q(pos3[2])}|${q(dir3[0])},${q(dir3[1])},${q(dir3[2])}|${q(fovOrScale)}|${q(near)}|${q(far)}`;
}

/** 纯 CPU 确定性局部光阴影切片分配与矩阵构建（严格跳过 enabled===false；Spot 占 1 层，Point 双抛物面占 2 连续层，上限 8 层）。 */
export function allocateAdditionalLightShadowSlices(activeLights = [], camPos3 = [0, 0, 0], {
  maxSlices = MAX_ADDITIONAL_SHADOW_SLICES, baseLayer = CSM_BASE_SHADOW_LAYERS, dualSpotFovDeg = DEFAULT_DUAL_SPOT_FOV_DEG, shadowMapSize = 1024,
} = {}) {
  const cap = Math.max(0, Math.min(MAX_ADDITIONAL_SHADOW_SLICES, Math.trunc(maxSlices)));
  const invMapSize = 1.0 / Math.max(128, Number(shadowMapSize) || 1024);
  const assignments = activeLights.map(() => ({ layerIndex: -1.0, mode: FT_LOCAL_SHADOW_MODES.NONE, packedModeStrength: 0.0 }));
  const candidates = [];

  for (let i = 0; i < activeLights.length; i += 1) {
    const L = activeLights[i];
    if (!L || L.enabled === false || !L.castShadow) continue;
    const strength = Number.isFinite(Number(L.shadowStrength)) ? Math.max(0, Math.min(1, Number(L.shadowStrength))) : 1.0;
    const rawRadius = Number(L.radius ?? L.range ?? 16), intensity = Math.max(0, Number(L.intensity ?? 1));
    if (strength <= 0.001 || intensity <= 0.001 || !Number.isFinite(rawRadius) || rawRadius <= 0.001) continue;
    const radius = Math.max(0.5, rawRadius);
    const px = Number(L.x ?? L.position?.[0] ?? 0), py = Number(L.y ?? L.position?.[1] ?? 2), pz = Number(L.z ?? L.position?.[2] ?? 0);
    const dx = px - (Number(camPos3?.[0]) || 0), dy = py - (Number(camPos3?.[1]) || 0), dz = pz - (Number(camPos3?.[2]) || 0);
    const isSpot = L.type === 'spot' || L.lightType === 'spot' || Number(L.outerCos) > -1;
    candidates.push({
      lightIndex: i, lightKey: L.id != null ? String(L.id) : String(i), light: L, isSpot,
      pos3: [px, py, pz], radius, strength, priority: Number(L.shadowPriority) || 0, distSq: dx * dx + dy * dy + dz * dz,
    });
  }
  candidates.sort((a, b) => (b.priority - a.priority) || (a.distSq - b.distSq) || (a.lightIndex - b.lightIndex));

  const slices = [];
  let cursor = 0;
  for (const c of candidates) {
    if (cursor >= cap) break;
    const near = Math.max(0.15, Math.min(1.0, c.radius * 0.02)), far = Math.max(near + 0.5, c.radius);
    const isStatic = c.light.isStatic !== false;
    const normalBiasScale = Number.isFinite(Number(c.light.shadowNormalBias)) ? Math.max(0.1, Number(c.light.shadowNormalBias)) : 1.35;
    const zBiasBase = Number.isFinite(Number(c.light.shadowBias)) ? Math.max(0.00005, Number(c.light.shadowBias)) : 0.00045;

    if (c.isSpot) {
      const { outerCos } = resolveLightSpotCosines({ ...c.light, type: 'spot' });
      const fovRad = Math.max(0.16, Math.min(2.76, Math.acos(Math.max(-0.98, Math.min(0.9995, outerCos))) * 2.1));
      const dir3 = norm3(c.light.direction?.[0] ?? 0, c.light.direction?.[1] ?? -1, c.light.direction?.[2] ?? 0);
      const sliceIdx = cursor++, layerIdx = baseLayer + sliceIdx, texelPerMeter = (2.0 * Math.tan(fovRad * 0.5)) * invMapSize;
      slices.push({
        sliceIndex: sliceIdx, layerIndex: layerIdx, lightIndex: c.lightIndex, mode: FT_LOCAL_SHADOW_MODES.SPOT_1LAYER,
        isDualParaboloid: false, pos3: c.pos3, dir3, fovRad, near, far, radius: c.radius, isStatic,
        vp16: buildPerspectiveLightViewProj(c.pos3, dir3, fovRad, near, far),
        params4: [invMapSize, texelPerMeter * normalBiasScale, zBiasBase, near],
        poseKey: buildSlicePoseKey(c.lightKey, 1, 0, c.pos3, dir3, fovRad, near, far),
      });
      assignments[c.lightIndex] = { layerIndex: layerIdx, mode: FT_LOCAL_SHADOW_MODES.SPOT_1LAYER, packedModeStrength: Math.max(0.001, Math.min(1.0, c.strength)) };
    } else if (cursor + 2 <= cap) {
      const fovRad = Math.max(132, Math.min(162, Number(c.light.dualSpotFovDeg) || dualSpotFovDeg)) * DEG_TO_RAD;
      const { dir0, dir1 } = computeDualSpotAxes(c.light.dualSpotAxis || c.light.direction || null);
      const baseSlice = cursor, cones = [dir0, dir1]; cursor += 2;
      for (let k = 0; k < 2; k += 1) {
        const sIdx = baseSlice + k;
        slices.push({
          sliceIndex: sIdx, layerIndex: baseLayer + sIdx, lightIndex: c.lightIndex, mode: FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER,
          isDualParaboloid: true, pos3: c.pos3, dir3: cones[k], fovRad, near, far, radius: c.radius, isStatic,
          vp16: buildDualParaboloidLightMatrix(c.pos3, cones[k]),
          params4: [invMapSize, normalBiasScale * 2.2 * invMapSize, zBiasBase * 1.4, -far],
          poseKey: buildSlicePoseKey(c.lightKey, 2, k, c.pos3, cones[k], DUAL_PARABOLOID_NDC_SCALE, near, far),
        });
      }
      assignments[c.lightIndex] = {
        layerIndex: baseLayer + baseSlice, mode: FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER,
        packedModeStrength: 2.0 + Math.max(0.001, Math.min(1.0, c.strength)),
      };
    }
  }
  return { assignments, slices, usedSliceCount: cursor };
}

/** 共享 WGSL 局部光 4-Tap RGSS PCF 采样库：param.w<0 走 360° 无盲区双抛物面，param.w>=0 走透视聚光（兼容 @compute 与 @fragment）。 */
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
  let zSafe = clamp(z - param.z * (1.0 + slope * 1.6), 0.0, 1.0);
  return vec2<f32>(ftSampleShadow4TapRgss(csmTex, cmpSampler, vec2<f32>(u, v), param.x * 1.15, layerIdx, zSafe), edgeWeight);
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

/** 创建 WebGPU 附加局部光阴影子管线（复借主光 csmTex Layer 3..10 + 静态脏缓存 0 重绘 + 预建 8 槽 BindGroup 稳态 0 分配）。 */
export function createWebGpuAdditionalLightShadowPass({
  device, csm, instanceCullPipeline, meshesGpu, instancesGpu, clustersGpu,
  verticesGpu, indicesGpu, pageTableGpu, boneTexView, dummyHiZView,
  maxTaskTiles = 131072, maxShadowDraws = 262144, enableStaticCache = true,
} = {}) {
  const layerViews = csm?.additionalLayerViews || [], sliceCap = Math.min(MAX_ADDITIONAL_SHADOW_SLICES, layerViews.length);
  const safeTiles = Math.max(256, Math.trunc(maxTaskTiles)), safeDraws = Math.max(1024, Math.trunc(maxShadowDraws));
  const shadowTaskTilesGpu = device.createBuffer({ size: safeTiles * 16, usage: GPUBufferUsage.STORAGE });
  const shadowDrawsGpu = device.createBuffer({ size: safeDraws * 8, usage: GPUBufferUsage.STORAGE });
  const dummyOcclGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  const dummyFbGpu = device.createBuffer({ size: 144, usage: GPUBufferUsage.STORAGE });
  const dpShadowRenderPipeline = typeof device.createRenderPipeline === 'function' ? device.createRenderPipeline({
    layout: 'auto', vertex: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_SHADOW_VERT }), entryPoint: 'main' },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.85 },
  }) : csm.shadowRenderPipeline;

  const instUniforms = [], cullUniforms = [], camUniforms = [], tileDispatches = [], shadowIndirects = [];
  const instBgs = [], cullBgs = [], renderBgs = [], dpRenderBgs = [];
  for (let s = 0; s < sliceCap; s += 1) {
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
  const instBuf = new ArrayBuffer(304), instCpu = new Float32Array(instBuf), instU32 = new Uint32Array(instBuf);
  const cullCpu = new Float32Array(48), camCpu = new Float32Array(20), planesScratch = new Float32Array(24);
  const resetTileCpu = new Uint32Array([0, 1, 1, 0]), resetDrawCpu = new Uint32Array([MAX_VERTS_PER_INDIRECT_CLUSTER, 0, 0, 0]);
  const cachedPoseKeys = new Array(MAX_ADDITIONAL_SHADOW_SLICES).fill('');
  let staticCacheOn = Boolean(enableStaticCache), dynamicDirty = false;
  let lastActiveSlices = 0, lastRenderedSlices = 0, totalSliceEvals = 0, cachedSliceSkips = 0, disposed = false;

  function encode(encoder, { tileLightCuller, camPos3 = [0, 0, 0], instanceCount = 0, cullingMask = 0xffffffff, timeSec = 0, hasDynamicMoving = false, forceAll = false, onAdditionalShadowRaster = null } = {}) {
    if (disposed || !tileLightCuller || sliceCap <= 0) return { activeSlices: 0, renderedSlices: 0 };
    const activeLights = tileLightCuller.getActiveLights();
    if (!activeLights.length) {
      if (lastActiveSlices > 0) { vpFloat32.fill(0); paramsFloat32.fill(0); cachedPoseKeys.fill(''); lastActiveSlices = 0; lastRenderedSlices = 0; }
      return { activeSlices: 0, renderedSlices: 0 };
    }
    const plan = allocateAdditionalLightShadowSlices(activeLights, camPos3, { maxSlices: sliceCap, baseLayer: CSM_BASE_SHADOW_LAYERS, shadowMapSize: csm.shadowMapSize });
    tileLightCuller.applyShadowSliceAssignments(plan.assignments);
    vpFloat32.fill(0); paramsFloat32.fill(0);
    const anyDyn = Boolean(hasDynamicMoving || dynamicDirty), instWg = Math.max(1, Math.ceil(Math.max(1, instanceCount) / 64));
    dynamicDirty = false;
    let rendered = 0;

    for (let i = 0; i < plan.slices.length; i += 1) {
      const sl = plan.slices[i], s = sl.sliceIndex;
      vpFloat32.set(sl.vp16, s * 16); paramsFloat32.set(sl.params4, s * 4);
      totalSliceEvals += 1;
      if (staticCacheOn && sl.isStatic && !forceAll && !anyDyn && cachedPoseKeys[s] === sl.poseKey) { cachedSliceSkips += 1; continue; }
      cachedPoseKeys[s] = sl.poseKey; rendered += 1;

      const drawVm = instanceCount > 0 && (cullingMask >>> 0) !== 0;
      if (drawVm) {
        if (sl.isDualParaboloid) buildHemisphereBoundsPlanes6(sl.pos3, sl.dir3, sl.radius, planesScratch);
        else extractFrustumPlanes6Into(sl.vp16, planesScratch);
        const projScale = sl.isDualParaboloid ? csm.shadowMapSize * 0.5 : (csm.shadowMapSize * 0.5) / Math.max(0.1, Math.tan(sl.fovRad * 0.5));
        const approxTpm = csm.shadowMapSize / Math.max(2.0, sl.radius * 0.75);
        instCpu.set(sl.vp16, 0); instCpu.set(sl.vp16, 16);
        instCpu[32] = sl.pos3[0]; instCpu[33] = sl.pos3[1]; instCpu[34] = sl.pos3[2]; instCpu[35] = projScale;
        instCpu[36] = 1.6; instCpu[37] = sl.near; instCpu[38] = instanceCount; instCpu[39] = safeDraws;
        instCpu.set(planesScratch, 40);
        instCpu[64] = 0; instCpu[65] = 0; instCpu[66] = 0; instCpu[67] = safeTiles;
        instCpu[68] = 0; instCpu[69] = 0; instCpu[70] = 0.0; instCpu[71] = 0;
        instU32[72] = cullingMask >>> 0; instU32[73] = 0; instU32[74] = 0; instU32[75] = 0;
        cullCpu.set(sl.vp16, 0); cullCpu.set(planesScratch, 16);
        cullCpu[40] = sl.pos3[0]; cullCpu[41] = sl.pos3[1]; cullCpu[42] = sl.pos3[2]; cullCpu[43] = 1.6;
        cullCpu[44] = approxTpm; cullCpu[45] = sl.near; cullCpu[46] = safeDraws; cullCpu[47] = sl.layerIndex;
        camCpu.set(sl.vp16, 0); camCpu[16] = timeSec; camCpu[17] = sl.isDualParaboloid ? 1.0 : 0.0; camCpu[18] = sl.near; camCpu[19] = sl.far;
        device.queue.writeBuffer(instUniforms[s], 0, instCpu); device.queue.writeBuffer(cullUniforms[s], 0, cullCpu);
        device.queue.writeBuffer(camUniforms[s], 0, camCpu); device.queue.writeBuffer(tileDispatches[s], 0, resetTileCpu); device.queue.writeBuffer(shadowIndirects[s], 0, resetDrawCpu);
        const pInst = encoder.beginComputePass(); pInst.setPipeline(instanceCullPipeline); pInst.setBindGroup(0, instBgs[s]); pInst.dispatchWorkgroups(instWg, 1, 1); pInst.end();
        const pClu = encoder.beginComputePass(); pClu.setPipeline(csm.shadowCullPipeline); pClu.setBindGroup(0, cullBgs[s]); pClu.dispatchWorkgroupsIndirect(tileDispatches[s], 0); pClu.end();
      }
      const pDepth = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: layerViews[s], depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      if (drawVm) { pDepth.setPipeline(sl.isDualParaboloid ? dpShadowRenderPipeline : csm.shadowRenderPipeline); pDepth.setBindGroup(0, sl.isDualParaboloid ? dpRenderBgs[s] : renderBgs[s]); pDepth.drawIndirect(shadowIndirects[s], 0); }
      if (typeof onAdditionalShadowRaster === 'function' && !sl.isDualParaboloid) onAdditionalShadowRaster(pDepth, sl);
      pDepth.end();
    }
    for (let s = plan.usedSliceCount; s < sliceCap; s += 1) cachedPoseKeys[s] = '';
    lastActiveSlices = plan.usedSliceCount; lastRenderedSlices = rendered;
    return { activeSlices: lastActiveSlices, renderedSlices: lastRenderedSlices };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    [shadowTaskTilesGpu, shadowDrawsGpu, dummyOcclGpu, dummyFbGpu, ...instUniforms, ...cullUniforms, ...camUniforms, ...tileDispatches, ...shadowIndirects].forEach((b) => b?.destroy());
  }

  return {
    encode, vpFloat32, paramsFloat32, markDynamicDirty() { dynamicDirty = true; }, invalidateAll() { cachedPoseKeys.fill(''); },
    setStaticCacheEnabled(v) { staticCacheOn = Boolean(v); if (!staticCacheOn) cachedPoseKeys.fill(''); },
    getStats: () => ({ maxSlices: sliceCap, activeSlices: lastActiveSlices, renderedSlices: lastRenderedSlices, staticCacheEnabled: staticCacheOn, staticCacheHitRate: totalSliceEvals > 0 ? Number((cachedSliceSkips / totalSliceEvals).toFixed(3)) : 0 }),
    dispose,
  };
}

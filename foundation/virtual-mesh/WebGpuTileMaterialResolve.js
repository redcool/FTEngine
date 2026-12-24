// WebGpuTileMaterialResolve.js — 8×8 Tile Compute Shader 材质分拣延迟着色管线（合流 HW+SW 混合 VisBuffer + 全能 FT_PBR pbr1 特性 + Power 3/5/9-Tap CSM + Linear HDR Storage 输出，FTCommonTools v0.2.7.0 · <=280L）。
// 核心突破：
//   1. 脱离 Fragment Shader 2×2 Quad 限制，按 @workgroup_size(8,8,1) 8×8 Tile 调度，片上 workgroup 共享 tileMatMask 识别同材质纯块零分支发散！
//   2. 自动合流 HW VisBuffer 与 Wave B Compute SW 软光栅 VisBuffer（支持 viewMode=6 实时热力图：绿=硬件光栅 / 洋红=Compute 软光栅 / 青=极远距 Impostor！）；
//   3. 支持 pbr1 全能着色（Standard GGX / GGX Aniso / CharlieD 布料 / ThinFilm 薄膜虹彩 / 3层 4S 皮肤透红）+ 齐次解析重心坐标与 ddx/ddy！

import { WGSL_VM_DEBUG_PALETTES, WGSL_VM_SKINNING_HELPER } from './VmWgslCommon.js';

export const VIRTUAL_MESH_MATERIAL_ID_COLORS = Object.freeze([
  '#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#a855f7', '#f97316', '#06b6d4', '#ec4899',
]);

export const WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE = /* wgsl */ `
struct VmPbrResolveUniforms {
  viewProj : mat4x4<f32>,
  lightVP0 : mat4x4<f32>,
  lightVP1 : mat4x4<f32>,
  lightVP2 : mat4x4<f32>,
  resolutionAndMode : vec4<u32>,   // x=w, y=h, z=mode(0=lit,1=meshlet,2=lod,3=normals,4=csm,5=uv,6=hw_sw_imp,7=matId,8=albedo,9=normalMap,10=metallic,11=roughness,12=ao,13=vertexColor), w=shadowFilter(0..4)
  camPosAndFog : vec4<f32>,
  sunDirAndIntensity : vec4<f32>,
  sunColorAndBias : vec4<f32>,
  cascadeSplits : vec4<f32>,
  shCoeffs : array<vec4<f32>, 9>,
};
struct VmClusterMeta {
  boundSphere : vec4<f32>, coneAndCutoff : vec4<f32>, lodErrors : vec4<f32>,
  geomRange : vec4<u32>, selfLodSphere : vec4<f32>, parentLodSphere : vec4<f32>,
};
struct VmGpuPageEntry { slotBaseVertex : u32, slotFirstIndex : u32, activeMinLod : u32, missingChildPage : u32, };
struct VmInstanceTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmPackedVertex { posAndU : vec4<f32>, normAndV : vec4<f32>, extraAttr : vec4<u32>, };
struct VmMaterialEntry {
  albedoAndRough : vec4<f32>,      // rgb=tint, a=roughness
  metalAndPattern : vec4<f32>,     // x=metallic, y=aoStr, z=emissiveStr, w=pbr1Flags(0=Std,1=Aniso,2=Charlie,3=ThinFilm,4=4S)
  emissiveAndDetail : vec4<f32>,   // rgb=emissive, w=uvTiling
  extra : vec4<f32>,               // x=rim, y=dust, z=bumpStr, w=subSurface/thinFilmStr
};

// Group 0: 7 Storage Buffers + Group 1: 1 Storage Buffer = 严格 8/8 Storage Buffers (100% 符合 WebGPU 核心底线 <= 8!)
@group(0) @binding(0) var<uniform> uRes : VmPbrResolveUniforms;
@group(0) @binding(1) var<storage, read> clusters : array<VmClusterMeta>;
@group(0) @binding(2) var<storage, read> instances : array<VmInstanceTrs>;
@group(0) @binding(3) var<storage, read> visibleDraws : array<VmPairItem>;
@group(0) @binding(4) var<storage, read> vertices : array<VmPackedVertex>;
@group(0) @binding(5) var<storage, read> indices : array<u32>;
@group(0) @binding(6) var<storage, read> pageTable : array<VmGpuPageEntry>;
@group(0) @binding(7) var<storage, read> materials : array<VmMaterialEntry>;

// Group 1: 纹理、SW VisBuffer 与 Linear HDR 输出靶
@group(1) @binding(0) var hwVisTex : texture_2d<u32>;
@group(1) @binding(1) var<storage, read> swVisBuf : array<u32>;
@group(1) @binding(2) var csmTex : texture_depth_2d_array;
@group(1) @binding(3) var shadowCmpSampler : sampler_comparison;
@group(1) @binding(4) var albedoArrayTex : texture_2d_array<f32>;
@group(1) @binding(5) var ormArrayTex : texture_2d_array<f32>;
@group(1) @binding(6) var normalArrayTex : texture_2d_array<f32>;
@group(1) @binding(7) var pbrSampler : sampler;
@group(1) @binding(8) var hdrOutTex : texture_storage_2d<rgba16float, write>;
@group(1) @binding(9) var boneTex : texture_2d<f32>;
@group(1) @binding(10) var ssAoContactTex : texture_2d<f32>;
@group(1) @binding(11) var lightsTex : texture_2d<f32>;
@group(1) @binding(12) var tileLightTex : texture_2d<u32>;

var<workgroup> wgTileMatMask : atomic<u32>;

const POISSON9 : array<vec2<f32>, 9> = array<vec2<f32>, 9>(
  vec2<f32>(0.0, 0.0), vec2<f32>(0.94, 0.14), vec2<f32>(-0.88, -0.22),
  vec2<f32>(0.21, 0.91), vec2<f32>(-0.28, -0.89), vec2<f32>(0.64, -0.68),
  vec2<f32>(-0.62, 0.71), vec2<f32>(0.42, 0.36), vec2<f32>(-0.41, -0.39)
);

fn rvRotQuat(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
${WGSL_VM_SKINNING_HELPER}
fn vmDecodeTanOct16(packed : u32) -> vec4<f32> {
  let ox = (f32(packed & 127u) / 127.0) * 2.0 - 1.0;
  let oy = (f32((packed >> 7u) & 127u) / 127.0) * 2.0 - 1.0;
  var t = vec3<f32>(ox, oy, 1.0 - abs(ox) - abs(oy));
  if (t.z < 0.0) {
    t = vec3<f32>((1.0 - abs(t.y)) * select(-1.0, 1.0, t.x >= 0.0), (1.0 - abs(t.x)) * select(-1.0, 1.0, t.y >= 0.0), t.z);
  }
  let sg = select(1.0, -1.0, ((packed >> 14u) & 1u) != 0u);
  return vec4<f32>(normalize(t), sg);
}
fn hash21(p : vec2<f32>) -> f32 { return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715)))); }
fn ftHsvToRgb(hsv : vec3<f32>) -> vec3<f32> {
  let k = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(hsv.xxx + k.xyz) * 6.0 - k.www);
  return hsv.z * mix(k.xxx, clamp(p - k.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), hsv.y);
}
fn ftCharlieD(rough : f32, ndh : f32) -> f32 {
  let invR = 1.0 / max(rough, 0.06);
  return (2.0 + invR) * pow(max(1.0 - ndh * ndh, 0.0078125), invR * 0.5) / 6.2831853;
}
fn evalSh9Irradiance(n : vec3<f32>) -> vec3<f32> {
  var irr = uRes.shCoeffs[0].rgb * 0.282095 + uRes.shCoeffs[1].rgb * (0.488603 * n.y) + uRes.shCoeffs[2].rgb * (0.488603 * n.z) + uRes.shCoeffs[3].rgb * (0.488603 * n.x);
  irr += uRes.shCoeffs[4].rgb * (1.092548 * n.x * n.y) + uRes.shCoeffs[5].rgb * (1.092548 * n.y * n.z) + uRes.shCoeffs[6].rgb * (0.315392 * (3.0 * n.z * n.z - 1.0));
  irr += uRes.shCoeffs[7].rgb * (1.092548 * n.x * n.z) + uRes.shCoeffs[8].rgb * (0.546274 * (n.x * n.x - n.y * n.y));
  return max(irr, vec3<f32>(0.04, 0.045, 0.055));
}

fn sampleCsmShadow(wp : vec3<f32>, n : vec3<f32>, cascade : i32, lvp : mat4x4<f32>, fragXy : vec2<f32>, fm : u32) -> f32 {
  let slope = clamp(1.0 - max(dot(n, normalize(uRes.sunDirAndIntensity.xyz)), 0.0), 0.0, 1.0);
  let baseBias = select(select(0.11, 0.30, cascade == 1), 0.72, cascade >= 2);
  let clip = lvp * vec4<f32>(wp + n * (baseBias * (1.0 + slope * 2.2)), 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5; let v = 0.5 - clip.y * invW * 0.5; let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  let inB = u >= 0.01 && u <= 0.99 && v >= 0.01 && v <= 0.99 && z >= 0.0 && z <= 1.0;
  let uvS = clamp(vec2<f32>(u, v), vec2<f32>(0.002), vec2<f32>(0.998));
  let zSafe = clamp(z - select(select(0.0014, 0.0018, cascade == 1), 0.0028, cascade >= 2) * (1.0 + slope * 1.8), 0.0, 1.0);
  let texel = 1.0 / max(uRes.cascadeSplits.w, 256.0); let psize = texel * max(0.5, uRes.sunColorAndBias.w);
  if (fm == 1u) { return select(1.0, textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe), inB); }
  if (fm == 2u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return select(1.0, c0 * 0.2 + cL * 0.4 + cT * 0.4, inB);
  }
  if (fm == 3u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cR = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cB = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return select(1.0, c0 * 0.2 + (cL + cT) * 0.25 + (cR + cB) * 0.15, inB);
  }
  let ang = hash21(fragXy) * 6.2831853; let ca = cos(ang); let sa = sin(ang); let r = texel * max(1.0, uRes.sunColorAndBias.w * 1.4);
  var sum : f32 = 0.0;
  for (var k : u32 = 0u; k < 9u; k = k + 1u) {
    let o = POISSON9[k];
    sum += textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * r, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  }
  return select(1.0, sum / 9.0, inB);
}

fn evalFtPbrShadow(wp : vec3<f32>, n : vec3<f32>, viewDist : f32, fragXy : vec2<f32>) -> vec2<f32> {
  let fm = uRes.resolutionAndMode.w;
  if (fm == 0u) { return vec2<f32>(1.0, 0.0); }
  let sp0 = uRes.cascadeSplits.x; let sp1 = uRes.cascadeSplits.y; let sp2 = uRes.cascadeSplits.z;
  if (viewDist < sp0) {
    let s0 = sampleCsmShadow(wp, n, 0, uRes.lightVP0, fragXy, fm);
    if (viewDist > sp0 * 0.85) { return vec2<f32>(mix(s0, sampleCsmShadow(wp, n, 1, uRes.lightVP1, fragXy, fm), smoothstep(sp0 * 0.85, sp0, viewDist)), 0.0); }
    return vec2<f32>(s0, 0.0);
  }
  if (viewDist < sp1) {
    let s1 = sampleCsmShadow(wp, n, 1, uRes.lightVP1, fragXy, fm);
    if (viewDist > sp1 * 0.85) { return vec2<f32>(mix(s1, sampleCsmShadow(wp, n, 2, uRes.lightVP2, fragXy, fm), smoothstep(sp1 * 0.85, sp1, viewDist)), 1.0); }
    return vec2<f32>(s1, 1.0);
  }
  if (viewDist < sp2) { return vec2<f32>(mix(sampleCsmShadow(wp, n, 2, uRes.lightVP2, fragXy, fm), 1.0, smoothstep(sp2 * 0.85, sp2, viewDist)), 2.0); }
  return vec2<f32>(1.0, 2.0);
}
fn vmHashRgb(id : u32) -> vec3<f32> {
  var h : u32 = id * 747796405u + 2891336453u; h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; h = (h >> 22u) ^ h;
  return mix(vec3<f32>(0.22), vec3<f32>(0.96), vec3<f32>(f32((h >> 16u) & 255u) / 255.0, f32((h >> 8u) & 255u) / 255.0, f32(h & 255u) / 255.0));
}
fn vmUvCheckerRgb(uv : vec2<f32>, cellsPerTile : f32) -> vec3<f32> {
  let g = uv * cellsPerTile;
  let cell = vec2<i32>(floor(g));
  let sub = fract(g);
  let parity = ((cell.x + cell.y) & 1) != 0;
  let macroQ = ((cell.x >> 2) & 1) + (((cell.y >> 2) & 1) << 1);
  let tint = select(
    select(vec3<f32>(0.16, 0.36, 0.68), vec3<f32>(0.14, 0.50, 0.36), macroQ == 1),
    select(vec3<f32>(0.62, 0.38, 0.14), vec3<f32>(0.54, 0.20, 0.34), macroQ == 3),
    macroQ >= 2
  );
  let tileCol = select(tint * 0.42, mix(vec3<f32>(0.78), tint, 0.28), parity);
  let border = min(min(sub.x, 1.0 - sub.x), min(sub.y, 1.0 - sub.y));
  let lineMask = smoothstep(0.03, 0.075, border);
  return tileCol * (0.35 + 0.65 * lineMask);
}
${WGSL_VM_DEBUG_PALETTES}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(local_invocation_index) lidx : u32) {
  let wU = uRes.resolutionAndMode.x; let hU = uRes.resolutionAndMode.y;
  if (lidx == 0u) { atomicStore(&wgTileMatMask, 0u); }
  workgroupBarrier();
  let inScreen = gid.x < wU && gid.y < hU;
  var vis : u32 = 0xffffffffu; var isSw : bool = false;
  if (inScreen) {
    let swV = swVisBuf[gid.y * wU + gid.x];
    if (swV != 0xffffffffu) { vis = swV & 0x7fffffffu; isSw = true; }
    else { vis = textureLoad(hwVisTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0).r; }
  }
  var matIdx : u32 = 0u;
  var draw : VmPairItem;
  if (inScreen && vis != 0xffffffffu) {
    let dIdx = min(vis >> 7u, arrayLength(&visibleDraws) - 1u);
    draw = visibleDraws[dIdx];
    if (isSw && draw.clusterId > 0u) { draw.clusterId = draw.clusterId - 1u; }
    let subMat = (clusters[draw.clusterId].geomRange.w >> 16u) & 0xffffu;
    matIdx = min(instances[draw.instanceId].idsAndFlags.y + subMat, arrayLength(&materials) - 1u);
    atomicOr(&wgTileMatMask, 1u << (matIdx & 31u));
  }
  workgroupBarrier();
  if (!inScreen) { return; }

  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let resF = vec2<f32>(max(f32(wU), 1.0), max(f32(hU), 1.0));
  let fragXy = vec2<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5);
  let screenUv = fragXy / resF;
  let sunDir = normalize(uRes.sunDirAndIntensity.xyz);
  if (vis == 0xffffffffu) {
    let ndcBg = vec2<f32>(screenUv.x * 2.0 - 1.0, 1.0 - screenUv.y * 2.0);
    let r0 = vec3<f32>(uRes.viewProj[0].x, uRes.viewProj[1].x, uRes.viewProj[2].x);
    let r1 = vec3<f32>(uRes.viewProj[0].y, uRes.viewProj[1].y, uRes.viewProj[2].y);
    let r3 = vec3<f32>(uRes.viewProj[0].w, uRes.viewProj[1].w, uRes.viewProj[2].w);
    let rayRaw = cross(r0 - ndcBg.x * r3, r1 - ndcBg.y * r3);
    let rayDir = normalize(select(-rayRaw, rayRaw, dot(rayRaw, r3) > 0.0));
    let horizonCol = vec3<f32>(0.54, 0.43, 0.34);
    var bgCol = mix(horizonCol, vec3<f32>(0.14, 0.28, 0.48), pow(clamp(rayDir.y * 2.2, 0.0, 1.0), 0.72));
    if (rayDir.y < -0.0005 && uRes.camPosAndFog.y > 0.0) {
      let tGnd = -uRes.camPosAndFog.y / rayDir.y;
      let hitP = uRes.camPosAndFog.xyz + rayDir * tGnd;
      let ripple = 0.94 + 0.06 * sin(hitP.x * 0.32 + sin(hitP.z * 0.14) * 1.4);
      let gndSh = evalFtPbrShadow(hitP, vec3<f32>(0.0, 1.0, 0.0), tGnd, fragXy).x;
      let sandLin = vec3<f32>(0.58, 0.46, 0.33) * ripple * (0.34 + 0.66 * max(sunDir.y, 0.08) * gndSh);
      let fogG = 1.0 - exp(-tGnd * uRes.camPosAndFog.w * 0.85);
      bgCol = mix(sandLin, horizonCol, clamp(fogG, 0.0, 0.95));
    }
    textureStore(hdrOutTex, coord, vec4<f32>(bgCol * 1.05, 1.0));
    return;
  }

  // 1. 仅按需读取 3 顶点坐标算解析重心与 ddx/ddy（兼容 HW & SW 混合 VisBuffer + safeWSum 除零护栏）
  let triId = vis & 127u;
  let clu = clusters[draw.clusterId];
  let inst = instances[draw.instanceId];
  let pEntry = pageTable[min(u32(max(0.0, round(clu.lodErrors.z))), arrayLength(&pageTable) - 1u)];
  let idxBase = pEntry.slotFirstIndex + clu.geomRange.x + triId * 3u;
  let vBase = pEntry.slotBaseVertex + clu.geomRange.z;
  let v0 = vertices[vBase + indices[idxBase]]; let v1 = vertices[vBase + indices[idxBase + 1u]]; let v2 = vertices[vBase + indices[idxBase + 2u]];
  let s = inst.posAndScale.w;
  let sc3 = inst.scaleAndAnim.xyz;
  let invSc3 = vec3<f32>(1.0) / max(abs(sc3), vec3<f32>(0.0001));
  let sgnSc3 = sign(select(vec3<f32>(1.0), sc3, abs(sc3) > vec3<f32>(0.0001)));
  let sk0 = vmSkinPosNorm(v0.posAndU.xyz, v0.normAndV.xyz, v0.extraAttr, inst.scaleAndAnim.w, boneTex);
  let sk1 = vmSkinPosNorm(v1.posAndU.xyz, v1.normAndV.xyz, v1.extraAttr, inst.scaleAndAnim.w, boneTex);
  let sk2 = vmSkinPosNorm(v2.posAndU.xyz, v2.normAndV.xyz, v2.extraAttr, inst.scaleAndAnim.w, boneTex);
  let wTime = uRes.shCoeffs[0].w;
  let wp0 = inst.posAndScale.xyz + rvRotQuat(vmApplyWpoWind(sk0[0], inst.posAndScale.xyz, inst.idsAndFlags.z, wTime) * sc3, inst.quat);
  let wp1 = inst.posAndScale.xyz + rvRotQuat(vmApplyWpoWind(sk1[0], inst.posAndScale.xyz, inst.idsAndFlags.z, wTime) * sc3, inst.quat);
  let wp2 = inst.posAndScale.xyz + rvRotQuat(vmApplyWpoWind(sk2[0], inst.posAndScale.xyz, inst.idsAndFlags.z, wTime) * sc3, inst.quat);

  let c0 = uRes.viewProj * vec4<f32>(wp0, 1.0); let c1 = uRes.viewProj * vec4<f32>(wp1, 1.0); let c2 = uRes.viewProj * vec4<f32>(wp2, 1.0);
  let e0 = cross(vec3<f32>(c1.x, c1.y, c1.w), vec3<f32>(c2.x, c2.y, c2.w));
  let e1 = cross(vec3<f32>(c2.x, c2.y, c2.w), vec3<f32>(c0.x, c0.y, c0.w));
  let e2 = cross(vec3<f32>(c0.x, c0.y, c0.w), vec3<f32>(c1.x, c1.y, c1.w));
  let ndcP = vec3<f32>(screenUv.x * 2.0 - 1.0, 1.0 - screenUv.y * 2.0, 1.0);
  let wVec = vec3<f32>(dot(e0, ndcP), dot(e1, ndcP), dot(e2, ndcP));
  let wSum = wVec.x + wVec.y + wVec.z; let validTri = abs(wSum) > 1e-12;
  let invSum = 1.0 / select(select(-1e-12, 1e-12, wSum >= 0.0), wSum, validTri);
  let bary = select(vec3<f32>(0.333333), wVec * invSum, validTri);
  let dwDx = vec3<f32>(e0.x, e1.x, e2.x) * (2.0 / resF.x); let dwDy = vec3<f32>(e0.y, e1.y, e2.y) * (-2.0 / resF.y);
  let dBaryDx = select(vec3<f32>(0.0), (dwDx - bary * (dwDx.x + dwDx.y + dwDx.z)) * invSum, validTri);
  let dBaryDy = select(vec3<f32>(0.0), (dwDy - bary * (dwDy.x + dwDy.y + dwDy.z)) * invSum, validTri);

  let wp = wp0 * bary.x + wp1 * bary.y + wp2 * bary.z;
  let wn0 = rvRotQuat(sk0[1] * invSc3 * sgnSc3, inst.quat);
  let wn1 = rvRotQuat(sk1[1] * invSc3 * sgnSc3, inst.quat);
  let wn2 = rvRotQuat(sk2[1] * invSc3 * sgnSc3, inst.quat);
  let nGeom = normalize(wn0 * bary.x + wn1 * bary.y + wn2 * bary.z);

  // 2. 8×8 Tile 材质分拣 + 双轨自动 UV（有真实/自动 UV0 时走 1-Tap 原生 UV + 解析 ddx/ddy + TBN；无 UV 巨型地形自动走物体空间 Triplanar！）
  let tileMask = atomicLoad(&wgTileMatMask);
  let mat = materials[matIdx];
  let layerI = i32(min(matIdx, max(1u, textureNumLayers(albedoArrayTex)) - 1u));
  let bumpStr = select(0.85, mat.extra.z, mat.extra.z > 0.01);
  let attrFlags = v0.extraAttr.w & 0xffffu;
  let hasAuthoredUv = (attrFlags & 1u) != 0u;
  let vColSrgb = unpack4x8unorm(v0.extraAttr.x).rgb * bary.x
    + unpack4x8unorm(v1.extraAttr.x).rgb * bary.y
    + unpack4x8unorm(v2.extraAttr.x).rgb * bary.z;
  let vColLin = pow(max(vColSrgb, vec3<f32>(0.0)), vec3<f32>(2.2));

  var texAlbSrgb : vec3<f32>;
  var texOrm : vec4<f32>;
  var texNrmRaw : vec3<f32>;
  var n : vec3<f32>;
  var uvCheckerCol : vec3<f32>;

  if (hasAuthoredUv) {
    let uvTileA = select(1.0, mat.emissiveAndDetail.w, mat.emissiveAndDetail.w > 1.01);
    let uv0 = vec2<f32>(v0.posAndU.w, v0.normAndV.w) * uvTileA;
    let uv1 = vec2<f32>(v1.posAndU.w, v1.normAndV.w) * uvTileA;
    let uv2 = vec2<f32>(v2.posAndU.w, v2.normAndV.w) * uvTileA;
    let uvCoord = uv0 * bary.x + uv1 * bary.y + uv2 * bary.z;
    uvCheckerCol = vmUvCheckerRgb(uvCoord, 24.0);
    let dUvDx = clamp(uv0 * dBaryDx.x + uv1 * dBaryDx.y + uv2 * dBaryDx.z, vec2<f32>(-1.5), vec2<f32>(1.5));
    let dUvDy = clamp(uv0 * dBaryDy.x + uv1 * dBaryDy.y + uv2 * dBaryDy.z, vec2<f32>(-1.5), vec2<f32>(1.5));
    texAlbSrgb = textureSampleGrad(albedoArrayTex, pbrSampler, uvCoord, layerI, dUvDx, dUvDy).rgb;
    texOrm = textureSampleGrad(ormArrayTex, pbrSampler, uvCoord, layerI, dUvDx, dUvDy);
    texNrmRaw = textureSampleGrad(normalArrayTex, pbrSampler, uvCoord, layerI, dUvDx, dUvDy).xyz;
    let tn = (texNrmRaw * 2.0 - vec3<f32>(1.0)) * vec3<f32>(bumpStr, bumpStr, 1.0);
    var T : vec3<f32>;
    var B : vec3<f32>;
    if ((attrFlags & 512u) != 0u) {
      let t0 = vmDecodeTanOct16(v0.extraAttr.w >> 16u);
      let t1 = vmDecodeTanOct16(v1.extraAttr.w >> 16u);
      let t2 = vmDecodeTanOct16(v2.extraAttr.w >> 16u);
      let tW = rvRotQuat(t0.xyz * bary.x + t1.xyz * bary.y + t2.xyz * bary.z, inst.quat);
      let tOrtho = tW - nGeom * dot(nGeom, tW);
      let tLen = length(tOrtho);
      let upF = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(nGeom.y) > 0.92);
      T = select(normalize(cross(upF, nGeom)), tOrtho / max(tLen, 1e-6), tLen > 1e-5);
      B = cross(nGeom, T) * t0.w;
      n = normalize(T * tn.x + B * tn.y + nGeom * tn.z);
    } else {
      let dp1 = wp1 - wp0; let dp2 = wp2 - wp0;
      let du1 = uv1 - uv0; let du2 = uv2 - uv0;
      let det = du1.x * du2.y - du2.x * du1.y;
      if (abs(det) > 1e-8) {
        let invD = 1.0 / det;
        let tRaw = (dp1 * du2.y - dp2 * du1.y) * invD;
        let bRaw = (dp2 * du1.x - dp1 * du2.x) * invD;
        let tOrtho = tRaw - nGeom * dot(nGeom, tRaw);
        let bOrtho = bRaw - nGeom * dot(nGeom, bRaw);
        let tLen = length(tOrtho); let bLen = length(bOrtho);
        let upF = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(nGeom.y) > 0.92);
        T = select(normalize(cross(upF, nGeom)), tOrtho / max(tLen, 1e-6), tLen > 1e-5);
        B = select(cross(nGeom, T), bOrtho / max(bLen, 1e-6), bLen > 1e-5);
        // glTF/WebGPU v 向下增长而 OpenGL 法线图 +G 向上，故沿 -B 叠加 tn.y
        n = normalize(T * tn.x - B * tn.y + nGeom * tn.z);
      } else {
        n = nGeom;
      }
    }
  } else {
    let lp = sk0[0] * bary.x + sk1[0] * bary.y + sk2[0] * bary.z;
    let lnRaw = sk0[1] * bary.x + sk1[1] * bary.y + sk2[1] * bary.z;
    let ln = normalize(select(vec3<f32>(0.0, 1.0, 0.0), lnRaw, length(lnRaw) > 1e-6));
    let uvScale = max(0.08, mat.emissiveAndDetail.w * 1.15);
    let sp = lp * (s * uvScale);
    let dSpDx = clamp((v0.posAndU.xyz * dBaryDx.x + v1.posAndU.xyz * dBaryDx.y + v2.posAndU.xyz * dBaryDx.z) * (s * uvScale), vec3<f32>(-1.5), vec3<f32>(1.5));
    let dSpDy = clamp((v0.posAndU.xyz * dBaryDy.x + v1.posAndU.xyz * dBaryDy.y + v2.posAndU.xyz * dBaryDy.z) * (s * uvScale), vec3<f32>(-1.5), vec3<f32>(1.5));
    let wPow = pow(abs(ln), vec3<f32>(6.0));
    let wTri = wPow / max(wPow.x + wPow.y + wPow.z, 1e-5);
    let uvX = sp.zy; let uvY = sp.xz; let uvZ = sp.xy;
    texAlbSrgb = textureSampleGrad(albedoArrayTex, pbrSampler, uvX, layerI, dSpDx.zy, dSpDy.zy).rgb * wTri.x
      + textureSampleGrad(albedoArrayTex, pbrSampler, uvY, layerI, dSpDx.xz, dSpDy.xz).rgb * wTri.y
      + textureSampleGrad(albedoArrayTex, pbrSampler, uvZ, layerI, dSpDx.xy, dSpDy.xy).rgb * wTri.z;
    texOrm = textureSampleGrad(ormArrayTex, pbrSampler, uvX, layerI, dSpDx.zy, dSpDy.zy) * wTri.x
      + textureSampleGrad(ormArrayTex, pbrSampler, uvY, layerI, dSpDx.xz, dSpDy.xz) * wTri.y
      + textureSampleGrad(ormArrayTex, pbrSampler, uvZ, layerI, dSpDx.xy, dSpDy.xy) * wTri.z;
    let nrX = textureSampleGrad(normalArrayTex, pbrSampler, uvX, layerI, dSpDx.zy, dSpDy.zy).xyz;
    let nrY = textureSampleGrad(normalArrayTex, pbrSampler, uvY, layerI, dSpDx.xz, dSpDy.xz).xyz;
    let nrZ = textureSampleGrad(normalArrayTex, pbrSampler, uvZ, layerI, dSpDx.xy, dSpDy.xy).xyz;
    texNrmRaw = nrX * wTri.x + nrY * wTri.y + nrZ * wTri.z;
    let tnX = (nrX * 2.0 - vec3<f32>(1.0)) * vec3<f32>(bumpStr, bumpStr, 1.0);
    let tnY = (nrY * 2.0 - vec3<f32>(1.0)) * vec3<f32>(bumpStr, bumpStr, 1.0);
    let tnZ = (nrZ * 2.0 - vec3<f32>(1.0)) * vec3<f32>(bumpStr, bumpStr, 1.0);
    let sx = select(-1.0, 1.0, ln.x >= 0.0); let sy = select(-1.0, 1.0, ln.y >= 0.0); let sz = select(-1.0, 1.0, ln.z >= 0.0);
    let nTriX = vec3<f32>(tnX.z * sx, tnX.y + ln.y, tnX.x + ln.z);
    let nTriY = vec3<f32>(tnY.x + ln.x, tnY.z * sy, tnY.y + ln.z);
    let nTriZ = vec3<f32>(tnZ.x + ln.x, tnZ.y + ln.y, tnZ.z * sz);
    n = normalize(rvRotQuat(normalize(nTriX * wTri.x + nTriY * wTri.y + nTriZ * wTri.z) * invSc3 * sgnSc3, inst.quat));
    uvCheckerCol = vmUvCheckerRgb(uvX, 8.0) * wTri.x + vmUvCheckerRgb(uvY, 8.0) * wTri.y + vmUvCheckerRgb(uvZ, 8.0) * wTri.z;
  }

  let viewVec = uRes.camPosAndFog.xyz - wp; let viewDist = max(length(viewVec), 0.001); let V = viewVec / viewDist;
  let ndl = max(dot(n, sunDir), 0.0);
  let shRes = evalFtPbrShadow(wp, nGeom, viewDist, fragXy);
  let aoDims = textureDimensions(ssAoContactTex);
  let aoCoord = vec2<i32>(min(i32(gid.x >> 1u), i32(max(1u, aoDims.x)) - 1), min(i32(gid.y >> 1u), i32(max(1u, aoDims.y)) - 1));
  let ssAoContact = textureLoad(ssAoContactTex, aoCoord, 0);
  let shadow = min(shRes.x, ssAoContact.g);
  let mode = uRes.resolutionAndMode.z;

  // 预计算最终 PBR 材质四通道（严格物理线性空间，供 Lit 与 8~13 PBR 逐层通道排障共用唯一真源！）
  let dustAmt = smoothstep(0.55, 0.94, n.y) * mat.extra.y;
  let albLin = pow(max(texAlbSrgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let tintLin = pow(max(mat.albedoAndRough.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let baseCol = mix(albLin * mix(vec3<f32>(1.0), tintLin * 1.38, 0.55) * vColLin, vec3<f32>(0.36, 0.25, 0.16), dustAmt);
  let rough = clamp(mix(mat.albedoAndRough.a, texOrm.g, 0.52) + dustAmt * 0.16, 0.08, 0.96);
  let metal = clamp(max(texOrm.b, mat.metalAndPattern.x * (0.65 + 0.35 * texOrm.r)) * (1.0 - dustAmt * 0.50), 0.0, 1.0);
  let ao = mix(1.0, clamp(texOrm.r, 0.25, 1.0), mat.metalAndPattern.y) * ssAoContact.r;

  if (mode == 1u) { textureStore(hdrOutTex, coord, vec4<f32>(vmHashRgb((draw.clusterId * 2654435761u) ^ (bitcast<u32>(inst.posAndScale.x) * 73856093u) ^ (bitcast<u32>(inst.posAndScale.z) * 19349663u)) * (0.35 + 0.65 * ndl), 1.0)); return; }
  if (mode == 2u) { textureStore(hdrOutTex, coord, vec4<f32>(vmLodRgb(clu.geomRange.w & 0xffffu) * (0.35 + 0.65 * ndl), 1.0)); return; }
  if (mode == 3u) { textureStore(hdrOutTex, coord, vec4<f32>(n * 0.5 + vec3<f32>(0.5), 1.0)); return; }
  if (mode == 4u) {
    let cCol = select(select(vec3<f32>(0.2, 0.9, 0.4), vec3<f32>(0.95, 0.8, 0.15), shRes.y > 0.5), vec3<f32>(0.95, 0.25, 0.3), shRes.y > 1.5);
    textureStore(hdrOutTex, coord, vec4<f32>(cCol * (0.3 + 0.7 * shadow) * (0.35 + 0.65 * ndl), 1.0)); return;
  }
  if (mode == 5u) {
    textureStore(hdrOutTex, coord, vec4<f32>(uvCheckerCol * (0.45 + 0.55 * ndl), 1.0)); return;
  }
  if (mode == 6u) {
    // 混合光栅 + 8×8 Tile 材质纯度热力图：绿=HW硬件光栅 / 亮洋红=SW Compute软光栅 / 淡金边=HW多材质Tile
    let isPureTile = (tileMask & (tileMask - 1u)) == 0u;
    let baseH = select(vec3<f32>(0.18, 0.86, 0.44), vec3<f32>(0.98, 0.16, 0.82), isSw);
    let colH = select(mix(baseH, vec3<f32>(1.0, 0.86, 0.2), select(0.20, 0.0, isPureTile)), baseH, isSw);
    textureStore(hdrOutTex, coord, vec4<f32>(colH * (0.42 + 0.58 * ndl), 1.0)); return;
  }
  if (mode == 7u) { textureStore(hdrOutTex, coord, vec4<f32>(vmMatIdRgb(matIdx) * (0.38 + 0.62 * ndl), 1.0)); return; }
  if (mode == 8u) { textureStore(hdrOutTex, coord, vec4<f32>(baseCol, 1.0)); return; }
  if (mode == 9u) { textureStore(hdrOutTex, coord, vec4<f32>(texNrmRaw * texNrmRaw, 1.0)); return; }
  if (mode == 10u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(metal * metal), 1.0)); return; }
  if (mode == 11u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(rough * rough), 1.0)); return; }
  if (mode == 12u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(ao * ao), 1.0)); return; }
  if (mode == 13u) { textureStore(hdrOutTex, coord, vec4<f32>(vColLin, 1.0)); return; }

  // 3. FT_PBR pbr1 全能着色（Standard GGX / CharlieD / ThinFilm / 3层 4S）+ SH9 GI + 多瓣天地太阳 IBL + Power 3-Tap CSM
  let H = normalize(sunDir + V);
  let ndh = max(dot(n, H), 0.0); let ndv = max(dot(n, V), 0.001); let vdh = max(dot(V, H), 0.0);
  let a = rough * rough; let a2 = a * a; let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / max(3.14159265 * denom * denom, 0.0001);
  let k = ((rough + 1.0) * (rough + 1.0)) * 0.125;
  let G = (ndv / (ndv * (1.0 - k) + k)) * (ndl / (ndl * (1.0 - k) + k));
  var F0 = mix(vec3<f32>(0.04), baseCol, metal);
  let pbrMode = u32(max(0.0, round(mat.metalAndPattern.w)));
  if (pbrMode == 3u) { F0 *= mix(vec3<f32>(1.0), ftHsvToRgb(vec3<f32>(fract((1.0 - ndv) * 1.8), 0.85, 1.0)), clamp(mat.extra.w, 0.0, 1.0)); }
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - vdh, 5.0);
  var specDirect = (D * G * F) / max(4.0 * ndv * ndl, 0.001);
  if (pbrMode == 2u) { specDirect += vec3<f32>(ftCharlieD(rough, ndh) * 0.35); }
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metal);
  var directLight = (kD * baseCol * 0.3183099 + specDirect) * (uRes.sunColorAndBias.rgb * uRes.sunDirAndIntensity.w) * ndl * shadow;

  // 3b. 8×8 Tile 动态点光/聚光灯着色（零 Storage Buffer 增量：tileLightTex + lightsTex，Lisyarus 平滑物理衰减 + 聚光圆锥！）
  let tileBaseX = i32((gid.x >> 3u) * 4u);
  let tileY = i32(gid.y >> 3u);
  let tl0 = textureLoad(tileLightTex, vec2<i32>(tileBaseX, tileY), 0);
  let tileLCnt = min(tl0.x, 15u);
  if (tileLCnt > 0u) {
    let tl1 = textureLoad(tileLightTex, vec2<i32>(tileBaseX + 1, tileY), 0);
    let tl2 = textureLoad(tileLightTex, vec2<i32>(tileBaseX + 2, tileY), 0);
    let tl3 = textureLoad(tileLightTex, vec2<i32>(tileBaseX + 3, tileY), 0);
    var lIds = array<u32, 15>(
      tl0.y, tl0.z, tl0.w,
      tl1.x, tl1.y, tl1.z, tl1.w,
      tl2.x, tl2.y, tl2.z, tl2.w,
      tl3.x, tl3.y, tl3.z, tl3.w
    );
    for (var li : u32 = 0u; li < tileLCnt; li = li + 1u) {
      let lRow = i32(lIds[li]);
      let lPosR = textureLoad(lightsTex, vec2<i32>(0, lRow), 0);
      let toL = lPosR.xyz - wp;
      let dist = length(toL);
      if (dist >= lPosR.w || dist < 0.001) { continue; }
      let L = toL / dist;
      let ndlL = max(dot(n, L), 0.0);
      if (ndlL <= 0.0) { continue; }
      let lColI = textureLoad(lightsTex, vec2<i32>(1, lRow), 0);
      let lDirC = textureLoad(lightsTex, vec2<i32>(2, lRow), 0);
      let s = dist / max(lPosR.w, 0.001);
      let s2 = s * s;
      let w0 = max(1.0 - s2, 0.0);
      var atten = (w0 * w0) / (1.0 + 4.0 * s2);
      if (lDirC.w > -0.99) {
        let spotCos = dot(-L, normalize(lDirC.xyz));
        atten *= smoothstep(lDirC.w, min(0.999, lDirC.w + 0.14), spotCos);
      }
      let HL = normalize(L + V);
      let ndhL = max(dot(n, HL), 0.0);
      let vdhL = max(dot(V, HL), 0.0);
      let dL = a2 / max(3.14159265 * pow(ndhL * ndhL * (a2 - 1.0) + 1.0, 2.0), 0.0001);
      let gL = (ndv / (ndv * (1.0 - k) + k)) * (ndlL / (ndlL * (1.0 - k) + k));
      let fL = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - vdhL, 5.0);
      let specL = (dL * gL * fL) / max(4.0 * ndv * ndlL, 0.001);
      let kdL = (vec3<f32>(1.0) - fL) * (1.0 - metal);
      directLight += (kdL * baseCol * 0.3183099 + specL) * (lColI.rgb * lColI.w * atten) * ndlL;
    }
  }

  let irr = evalSh9Irradiance(n);
  let R = reflect(-V, n);
  let skyRefl = mix(vec3<f32>(0.38, 0.27, 0.19), vec3<f32>(0.48, 0.66, 0.92), smoothstep(-0.2, 0.65, R.y));
  let horizonGlow = vec3<f32>(0.85, 0.64, 0.44) * exp(-abs(R.y) * 5.5) * 0.45;
  let sunGlint = uRes.sunColorAndBias.rgb * pow(max(dot(R, sunDir), 0.0), mix(64.0, 4.0, rough)) * (1.0 - rough * 0.75) * 1.15;
  let envCol = (skyRefl + horizonGlow + sunGlint * (0.35 + 0.65 * shadow));
  let envSpec = envCol * mix(F0, vec3<f32>(1.0), pow(1.0 - ndv, 4.0) * (1.0 - rough)) * (1.15 - rough * 0.68);
  let ambient = (kD * baseCol * irr + envSpec * 0.85) * ao;
  let emissive = mat.emissiveAndDetail.rgb * mat.metalAndPattern.z * texOrm.a;
  var color = directLight + ambient + emissive;
  color = mix(color, vec3<f32>(0.46, 0.36, 0.28), clamp(1.0 - exp(-viewDist * uRes.camPosAndFog.w), 0.0, 0.88));
  textureStore(hdrOutTex, coord, vec4<f32>(color, 1.0));
}
`;

/** 创建 8×8 Tile Compute 材质分拣延迟着色器（合流 HW+SW 混合 VisBuffer，直接写入 Linear HDR rgba16float 存储纹理）。 */
export function createWebGpuTileMaterialResolve({
  device, resolveUniformGpu, clusterMetaGpu, instanceGpu, visibleDrawsGpu, vertexPoolGpu, indexPoolGpu, pageTableGpu, materialGpu,
  csmArrayView, shadowCmpSampler, pbrTexArrays, boneTexView,
}) {
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE }), entryPoint: 'main' },
  });
  const bg0 = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: resolveUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } },
      { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: visibleDrawsGpu } },
      { binding: 4, resource: { buffer: vertexPoolGpu } }, { binding: 5, resource: { buffer: indexPoolGpu } },
      { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: { buffer: materialGpu } },
    ],
  });
  let bg1 = null, lastKey = null, lastHw = null, lastSw = null, lastAo = null, lastLt = null, lastTl = null, disposed = false;

  function encode(encoder, width, height, { hwVisView, swVisBuf, hdrStorageView, ssAoContactView, lightsTexView, tileLightView }, tsFrame = null) {
    if (disposed || !hwVisView || !swVisBuf || !hdrStorageView || !ssAoContactView || !lightsTexView || !tileLightView) return;
    if (lastKey !== hdrStorageView || lastHw !== hwVisView || lastSw !== swVisBuf || lastAo !== ssAoContactView || lastLt !== lightsTexView || lastTl !== tileLightView || !bg1) {
      lastKey = hdrStorageView; lastHw = hwVisView; lastSw = swVisBuf; lastAo = ssAoContactView; lastLt = lightsTexView; lastTl = tileLightView;
      bg1 = device.createBindGroup({
        layout: pipe.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: hwVisView }, { binding: 1, resource: { buffer: swVisBuf } },
          { binding: 2, resource: csmArrayView }, { binding: 3, resource: shadowCmpSampler },
          { binding: 4, resource: pbrTexArrays.albedoArrayView }, { binding: 5, resource: pbrTexArrays.ormArrayView },
          { binding: 6, resource: pbrTexArrays.normalArrayView }, { binding: 7, resource: pbrTexArrays.pbrSampler },
          { binding: 8, resource: hdrStorageView }, { binding: 9, resource: boneTexView },
          { binding: 10, resource: ssAoContactView }, { binding: 11, resource: lightsTexView },
          { binding: 12, resource: tileLightView },
        ],
      });
    }
    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg0);
    pass.setBindGroup(1, bg1);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
  }

  return { encode, dispose: () => { disposed = true; } };
}


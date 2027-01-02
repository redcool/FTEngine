// WebGpuTileMaterialResolve.js — 8×8 Tile Compute 材质分拣延迟着色管线（HW+SW VisBuffer + FT_PBR pbr1 + 4096² Shadow Atlas + 4平行光阴影，L0 · <=450L）。
import { WGSL_VM_DEBUG_PALETTES, WGSL_VM_SKINNING_HELPER } from './VmWgslCommon.js';
import { WGSL_VM_PCSS_SHADOW_HELPER } from './WebGpuCsmMinMipPass.js';
import { WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER } from './WebGpuScreenSpaceShadowPass.js';
import { getVmTileCsmFallbackWgsl, WGSL_VM_TILE_PBR1_HELPERS } from './VirtualMeshTileResolveHelpersWgsl.js';
import { buildFtUnifiedLightWgsl } from '../pbr-core/FtUnifiedLightMath.js';
import { WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER, WGSL_SHADOW_ATLAS_SAMPLER_HELPER } from './WebGpuAdditionalLightShadowPass.js';
import { WGSL_FT_CLUSTERED_LIGHT_LOOKUP } from './FtClusteredLightWgsl.js';
import { WGSL_VSM_SHADOW_SAMPLER_HELPER } from './FtVirtualShadowMapWgsl.js';
import { compileWebGpuModuleWithDiagnostics } from '../ft-shader-compiler/FtLiveShaderRegistry.js';

export const VIRTUAL_MESH_MATERIAL_ID_COLORS = Object.freeze([
  '#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#a855f7', '#f97316', '#06b6d4', '#ec4899',
]);

export const WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE = /* wgsl */ `
struct VmPbrResolveUniforms {
  viewProj : mat4x4<f32>, lightVP0 : mat4x4<f32>, lightVP1 : mat4x4<f32>, lightVP2 : mat4x4<f32>,
  resolutionAndMode : vec4<u32>, camPosAndFog : vec4<f32>, sunDirAndIntensity : vec4<f32>,
  sunColorAndBias : vec4<f32>, cascadeSplits : vec4<f32>, shCoeffs : array<vec4<f32>, 9>,
  envSkyZenith : vec4<f32>, envSkyHorizon : vec4<f32>, envGroundAlbedo : vec4<f32>, envReflGround : vec4<f32>,
  envReflSky : vec4<f32>, envHorizonGlow : vec4<f32>, envDustColor : vec4<f32>, envFogColor : vec4<f32>,
  sh16Band3 : array<vec4<f32>, 7>, addShadowVPs : array<mat4x4<f32>, 7>, sunShadowColorAndMode : vec4<f32>, addDirShadowColors : array<vec4<f32>, 3>, addShadowParams : array<vec4<f32>, 8>,
  addDirLightDirs : array<vec4<f32>, 3>, addDirLightCols : array<vec4<f32>, 3>,
};
struct VmClusterMeta { boundSphere : vec4<f32>, coneAndCutoff : vec4<f32>, lodErrors : vec4<f32>, geomRange : vec4<u32>, selfLodSphere : vec4<f32>, parentLodSphere : vec4<f32>, };
struct VmGpuPageEntry { slotBaseVertex : u32, slotFirstIndex : u32, activeMinLod : u32, missingChildPage : u32, };
struct VmInstanceTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmPackedVertex { posAndU : vec4<f32>, normAndV : vec4<f32>, extraAttr : vec4<u32>, };
struct VmMaterialEntry { albedoAndRough : vec4<f32>, metalAndPattern : vec4<f32>, emissiveAndDetail : vec4<f32>, extra : vec4<f32>, };

// Group 0: 7 Storage Buffers + Group 1: 1 Storage Buffer = 严格 8/8 Storage Buffers (<= 8 WebGPU 底线!)
@group(0) @binding(0) var<uniform> uRes : VmPbrResolveUniforms;
@group(0) @binding(1) var<storage, read> clusters : array<VmClusterMeta>;
@group(0) @binding(2) var<storage, read> instances : array<VmInstanceTrs>;
@group(0) @binding(3) var<storage, read> visibleDraws : array<VmPairItem>;
@group(0) @binding(4) var<storage, read> vertices : array<VmPackedVertex>;
@group(0) @binding(5) var<storage, read> indices : array<u32>;
@group(0) @binding(6) var<storage, read> pageTable : array<VmGpuPageEntry>;
@group(0) @binding(7) var<storage, read> materials : array<VmMaterialEntry>;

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
@group(1) @binding(13) var csmMinMipTex : texture_2d_array<f32>;
@group(1) @binding(14) var ssShadowTex : texture_2d<f32>;
@group(1) @binding(15) var shadowAtlasTex : texture_depth_2d;
@group(1) @binding(16) var shadowMetaTex : texture_2d<f32>;
@group(1) @binding(17) var vsmPhysicalPoolTex : texture_depth_2d;
@group(1) @binding(18) var vsmPageTableTex : texture_2d<u32>;
@group(1) @binding(19) var vsmClipmapMetaTex : texture_2d<f32>;

var<workgroup> wgTileMatMask : atomic<u32>;
var<workgroup> wgTileNorm : array<vec3<f32>, 64>;

fn rvRotQuat(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
${WGSL_VM_SKINNING_HELPER}
${WGSL_VM_PCSS_SHADOW_HELPER}
${WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER}
${WGSL_VM_TILE_PBR1_HELPERS}
${buildFtUnifiedLightWgsl()}
${WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER}${WGSL_SHADOW_ATLAS_SAMPLER_HELPER}
${WGSL_FT_CLUSTERED_LIGHT_LOOKUP}
${WGSL_VSM_SHADOW_SAMPLER_HELPER}
${getVmTileCsmFallbackWgsl()}
${WGSL_VM_DEBUG_PALETTES}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>, @builtin(local_invocation_index) lidx : u32) {
  let wU = uRes.resolutionAndMode.x; let hU = uRes.resolutionAndMode.y;
  if (lidx == 0u) { atomicStore(&wgTileMatMask, 0u); }
  wgTileNorm[lidx] = vec3<f32>(0.0);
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
  let tileMask = atomicLoad(&wgTileMatMask);
  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let resF = vec2<f32>(max(f32(wU), 1.0), max(f32(hU), 1.0));
  let fragXy = vec2<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5);
  let screenUv = fragXy / resF;
  let sunDir = normalize(uRes.sunDirAndIntensity.xyz);
  let hasGeo = inScreen && vis != 0xffffffffu;

  var wp = vec3<f32>(0.0); var nGeom = vec3<f32>(0.0, 1.0, 0.0); var n = nGeom;
  var surfT = vec3<f32>(1.0, 0.0, 0.0); var surfB = vec3<f32>(0.0, 0.0, 1.0);
  var wn0 = nGeom; var wn1 = nGeom; var wn2 = nGeom;
  var dBaryDx = vec3<f32>(0.0); var dBaryDy = vec3<f32>(0.0);
  var texAlbSrgb = vec3<f32>(0.5); var texOrm = vec4<f32>(1.0, 0.5, 0.0, 0.0);
  var texNrmRaw = vec3<f32>(0.5, 0.5, 1.0); var vColLin = vec3<f32>(1.0); var uvCheckerCol = vec3<f32>(0.5);
  var clu : VmClusterMeta; var inst : VmInstanceTrs; var mat : VmMaterialEntry;

  if (hasGeo) {
    let triId = vis & 127u;
    clu = clusters[draw.clusterId]; inst = instances[draw.instanceId]; mat = materials[matIdx];
    let pEntry = pageTable[min(u32(max(0.0, round(clu.lodErrors.z))), arrayLength(&pageTable) - 1u)];
    let idxBase = pEntry.slotFirstIndex + clu.geomRange.x + triId * 3u;
    let vBase = pEntry.slotBaseVertex + clu.geomRange.z;
    let v0 = vertices[vBase + indices[idxBase]]; let v1 = vertices[vBase + indices[idxBase + 1u]]; let v2 = vertices[vBase + indices[idxBase + 2u]];
    let s = inst.posAndScale.w; let sc3 = inst.scaleAndAnim.xyz;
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
    dBaryDx = select(vec3<f32>(0.0), (dwDx - bary * (dwDx.x + dwDx.y + dwDx.z)) * invSum, validTri);
    dBaryDy = select(vec3<f32>(0.0), (dwDy - bary * (dwDy.x + dwDy.y + dwDy.z)) * invSum, validTri);

    wp = wp0 * bary.x + wp1 * bary.y + wp2 * bary.z;
    wn0 = rvRotQuat(sk0[1] * invSc3 * sgnSc3, inst.quat);
    wn1 = rvRotQuat(sk1[1] * invSc3 * sgnSc3, inst.quat);
    wn2 = rvRotQuat(sk2[1] * invSc3 * sgnSc3, inst.quat);
    nGeom = normalize(wn0 * bary.x + wn1 * bary.y + wn2 * bary.z);

    let layerI = i32(min(matIdx, max(1u, textureNumLayers(albedoArrayTex)) - 1u));
    let bumpStr = select(0.85, mat.extra.z, mat.extra.z > 0.01);
    let attrFlags = v0.extraAttr.w & 0xffffu;
    let hasAuthoredUv = (attrFlags & 1u) != 0u;
    let vColSrgb = unpack4x8unorm(v0.extraAttr.x).rgb * bary.x + unpack4x8unorm(v1.extraAttr.x).rgb * bary.y + unpack4x8unorm(v2.extraAttr.x).rgb * bary.z;
    vColLin = pow(max(vColSrgb, vec3<f32>(0.0)), vec3<f32>(2.2));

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
      let upF = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(nGeom.y) > 0.92);
      if ((attrFlags & 512u) != 0u) {
        let t0 = vmDecodeTanOct16(v0.extraAttr.w >> 16u); let t1 = vmDecodeTanOct16(v1.extraAttr.w >> 16u); let t2 = vmDecodeTanOct16(v2.extraAttr.w >> 16u);
        let tW = rvRotQuat(t0.xyz * bary.x + t1.xyz * bary.y + t2.xyz * bary.z, inst.quat);
        let tOrtho = tW - nGeom * dot(nGeom, tW); let tLen = length(tOrtho);
        surfT = select(normalize(cross(upF, nGeom)), tOrtho / max(tLen, 1e-6), tLen > 1e-5);
        surfB = cross(nGeom, surfT) * t0.w;
        n = normalize(surfT * tn.x + surfB * tn.y + nGeom * tn.z);
      } else {
        let dp1 = wp1 - wp0; let dp2 = wp2 - wp0; let du1 = uv1 - uv0; let du2 = uv2 - uv0;
        let det = du1.x * du2.y - du2.x * du1.y;
        if (abs(det) > 1e-8) {
          let invD = 1.0 / det;
          let tRaw = (dp1 * du2.y - dp2 * du1.y) * invD; let bRaw = (dp2 * du1.x - dp1 * du2.x) * invD;
          let tOrtho = tRaw - nGeom * dot(nGeom, tRaw); let bOrtho = bRaw - nGeom * dot(nGeom, bRaw);
          let tLen = length(tOrtho); let bLen = length(bOrtho);
          surfT = select(normalize(cross(upF, nGeom)), tOrtho / max(tLen, 1e-6), tLen > 1e-5);
          surfB = select(cross(nGeom, surfT), bOrtho / max(bLen, 1e-6), bLen > 1e-5);
          n = normalize(surfT * tn.x - surfB * tn.y + nGeom * tn.z);
        } else { n = nGeom; surfT = normalize(cross(upF, n)); surfB = cross(n, surfT); }
      }
    } else {
      let lp = sk0[0] * bary.x + sk1[0] * bary.y + sk2[0] * bary.z;
      let lnRaw = sk0[1] * bary.x + sk1[1] * bary.y + sk2[1] * bary.z;
      let ln = normalize(select(vec3<f32>(0.0, 1.0, 0.0), lnRaw, length(lnRaw) > 1e-6));
      let uvScale = max(0.08, mat.emissiveAndDetail.w * 1.15); let sp = lp * (s * uvScale);
      let dSpDx = clamp((v0.posAndU.xyz * dBaryDx.x + v1.posAndU.xyz * dBaryDx.y + v2.posAndU.xyz * dBaryDx.z) * (s * uvScale), vec3<f32>(-1.5), vec3<f32>(1.5));
      let dSpDy = clamp((v0.posAndU.xyz * dBaryDy.x + v1.posAndU.xyz * dBaryDy.y + v2.posAndU.xyz * dBaryDy.z) * (s * uvScale), vec3<f32>(-1.5), vec3<f32>(1.5));
      let wPow = pow(abs(ln), vec3<f32>(6.0)); let wTri = wPow / max(wPow.x + wPow.y + wPow.z, 1e-5);
      let uvX = sp.zy; let uvY = sp.xz; let uvZ = sp.xy;
      texAlbSrgb = textureSampleGrad(albedoArrayTex, pbrSampler, uvX, layerI, dSpDx.zy, dSpDy.zy).rgb * wTri.x + textureSampleGrad(albedoArrayTex, pbrSampler, uvY, layerI, dSpDx.xz, dSpDy.xz).rgb * wTri.y + textureSampleGrad(albedoArrayTex, pbrSampler, uvZ, layerI, dSpDx.xy, dSpDy.xy).rgb * wTri.z;
      texOrm = textureSampleGrad(ormArrayTex, pbrSampler, uvX, layerI, dSpDx.zy, dSpDy.zy) * wTri.x + textureSampleGrad(ormArrayTex, pbrSampler, uvY, layerI, dSpDx.xz, dSpDy.xz) * wTri.y + textureSampleGrad(ormArrayTex, pbrSampler, uvZ, layerI, dSpDx.xy, dSpDy.xy) * wTri.z;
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
      let upF2 = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.y) > 0.92);
      surfT = normalize(cross(upF2, n)); surfB = cross(n, surfT);
      uvCheckerCol = vmUvCheckerRgb(uvX, 8.0) * wTri.x + vmUvCheckerRgb(uvY, 8.0) * wTri.y + vmUvCheckerRgb(uvZ, 8.0) * wTri.z;
    }
    wgTileNorm[lidx] = n;
  }
  workgroupBarrier();
  if (!inScreen) { return; }
  let isOrthoCam = uRes.envReflGround.w > 0.5;
  let camFwdRaw = vec3<f32>(uRes.envSkyZenith.w, uRes.envSkyHorizon.w, uRes.envGroundAlbedo.w);
  let camFwdW = select(vec3<f32>(0.0, 0.0, -1.0), normalize(camFwdRaw), length(camFwdRaw) > 1e-4);
  if (vis == 0xffffffffu) {
    let ndcBg = vec2<f32>(screenUv.x * 2.0 - 1.0, 1.0 - screenUv.y * 2.0);
    let r0 = vec3<f32>(uRes.viewProj[0].x, uRes.viewProj[1].x, uRes.viewProj[2].x);
    let r1 = vec3<f32>(uRes.viewProj[0].y, uRes.viewProj[1].y, uRes.viewProj[2].y);
    let r3 = vec3<f32>(uRes.viewProj[0].w, uRes.viewProj[1].w, uRes.viewProj[2].w);
    let rayRaw = cross(r0 - ndcBg.x * r3, r1 - ndcBg.y * r3);
    let perspRay = normalize(select(-rayRaw, rayRaw, dot(rayRaw, r3) > 0.0));
    let rayDir = select(perspRay, camFwdW, isOrthoCam);
    let horizonCol = uRes.envSkyHorizon.rgb;
    var bgCol = mix(horizonCol, uRes.envSkyZenith.rgb, pow(clamp(rayDir.y * 2.2, 0.0, 1.0), 0.72));
    if (rayDir.y < -0.0005 && uRes.camPosAndFog.y > 0.0) {
      let tGnd = -uRes.camPosAndFog.y / rayDir.y;
      let hitP = uRes.camPosAndFog.xyz + rayDir * tGnd;
      let ripple = 0.94 + 0.06 * sin(hitP.x * 0.32 + sin(hitP.z * 0.14) * 1.4);
      let gndSh = select(evalFtPbrShadow(hitP, vec3<f32>(0.0, 1.0, 0.0), tGnd, fragXy).x, ftSampleVsmVirtualShadow(vsmPhysicalPoolTex, vsmPageTableTex, vsmClipmapMetaTex, shadowCmpSampler, hitP, vec3<f32>(0.0, 1.0, 0.0), sunDir, fragXy, uRes.sunColorAndBias.w).x, uRes.envHorizonGlow.w > 0.5);
      let gndLin = uRes.envGroundAlbedo.rgb * ripple * (0.34 + 0.66 * max(sunDir.y, 0.08) * gndSh);
      bgCol = mix(gndLin, horizonCol, clamp(1.0 - exp(-tGnd * uRes.camPosAndFog.w * 0.85), 0.0, 0.95));
    }
    textureStore(hdrOutTex, coord, vec4<f32>(bgCol * 1.05, 1.0));
    return;
  }

  let nQuadH = wgTileNorm[lidx ^ 1u]; let nQuadV = wgTileNorm[lidx ^ 8u];
  let dnqX = select(vec3<f32>(0.0), nQuadH - n, dot(nQuadH, nQuadH) > 0.5);
  let dnqY = select(vec3<f32>(0.0), nQuadV - n, dot(nQuadV, nQuadV) > 0.5);
  let quadNormVar = dot(dnqX, dnqX) + dot(dnqY, dnqY);

  let viewVec = uRes.camPosAndFog.xyz - wp;
  let radialDist = max(length(viewVec), 0.001);
  // 正交模式下严格使用平行视线 -camForward 与沿视线平面深度，彻底根治贴近地面时掠射角 Fresnel 爆白假光源与球状雾失真！
  let V = select(viewVec / radialDist, -camFwdW, isOrthoCam);
  let viewDist = select(radialDist, max(0.001, dot(wp - uRes.camPosAndFog.xyz, camFwdW)), isOrthoCam);
  let ndl = max(dot(n, sunDir), 0.0);
  let aoDims = textureDimensions(ssAoContactTex);
  let aoCoord = vec2<i32>(min(i32(gid.x >> 1u), i32(max(1u, aoDims.x)) - 1), min(i32(gid.y >> 1u), i32(max(1u, aoDims.y)) - 1));
  let ssAoContact = textureLoad(ssAoContactTex, aoCoord, 0);
  var shadow : f32 = 1.0; var cascadeVis : f32 = 0.0; var penumbraVis : f32 = 0.0; var vsmDbg = vec4<f32>(1.0, 0.0, 0.0, 1.0);
  if (uRes.envHorizonGlow.w > 0.5) {
    vsmDbg = ftSampleVsmVirtualShadow(vsmPhysicalPoolTex, vsmPageTableTex, vsmClipmapMetaTex, shadowCmpSampler, wp, nGeom, sunDir, fragXy, uRes.sunColorAndBias.w);
    let contactOcc = mix(1.0, clamp(0.38 + 0.62 * ssAoContact.a, 0.38, 1.0), 1.0 - clamp(ssAoContact.a, 0.0, 1.0));
    shadow = min(vsmDbg.x, contactOcc); cascadeVis = vsmDbg.y;
  } else if (uRes.shCoeffs[1].w > 0.5) {
    let ssS = vmSampleScreenSpaceShadow(ssShadowTex, gid.xy, vec2<u32>(wU, hU));
    shadow = ssS.r; cascadeVis = ssS.g * 2.0; penumbraVis = ssS.b;
  } else {
    let shRes = evalFtPbrShadow(wp, nGeom, viewDist, fragXy);
    let contactOcc = mix(1.0, clamp(0.38 + 0.62 * ssAoContact.a, 0.38, 1.0), 1.0 - clamp(ssAoContact.a, 0.0, 1.0));
    shadow = min(shRes.x, contactOcc); cascadeVis = shRes.y;
  }
  let mode = uRes.resolutionAndMode.z;

  let dustAmt = smoothstep(0.55, 0.94, n.y) * mat.extra.y;
  let albLin = pow(max(texAlbSrgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let tintLin = pow(max(mat.albedoAndRough.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let baseCol = mix(albLin * mix(vec3<f32>(1.0), tintLin * 1.38, 0.55) * vColLin, uRes.envDustColor.rgb, dustAmt);
  let rough = clamp(mat.albedoAndRough.a * mix(0.68, 1.24, texOrm.g) + dustAmt * 0.12 * mat.albedoAndRough.a, 0.03, 0.98);
  let metal = clamp(max(texOrm.b, mat.metalAndPattern.x * (0.65 + 0.35 * texOrm.r)) * (1.0 - dustAmt * 0.50), 0.0, 1.0);
  let ao = mix(1.0, clamp(texOrm.r, 0.25, 1.0), mat.metalAndPattern.y) * clamp(ssAoContact.a, 0.0, 1.0);

  if (mode == 1u) { textureStore(hdrOutTex, coord, vec4<f32>(vmHashRgb((draw.clusterId * 2654435761u) ^ (bitcast<u32>(inst.posAndScale.x) * 73856093u) ^ (bitcast<u32>(inst.posAndScale.z) * 19349663u)) * (0.35 + 0.65 * ndl), 1.0)); return; }
  if (mode == 2u) { textureStore(hdrOutTex, coord, vec4<f32>(vmLodRgb(clu.geomRange.w & 0xffffu) * (0.35 + 0.65 * ndl), 1.0)); return; }
  if (mode == 3u) { textureStore(hdrOutTex, coord, vec4<f32>(n * 0.5 + vec3<f32>(0.5), 1.0)); return; }
  if (mode == 4u) { let cCol = select(select(vec3<f32>(0.2, 0.9, 0.4), vec3<f32>(0.95, 0.8, 0.15), cascadeVis > 0.5), vec3<f32>(0.95, 0.25, 0.3), cascadeVis > 1.5); textureStore(hdrOutTex, coord, vec4<f32>(cCol * (0.3 + 0.7 * shadow) * (0.35 + 0.65 * ndl), 1.0)); return; }
  if (mode == 5u) { textureStore(hdrOutTex, coord, vec4<f32>(uvCheckerCol * (0.45 + 0.55 * ndl), 1.0)); return; }
  if (mode == 6u) { let isPureTile = (tileMask & (tileMask - 1u)) == 0u; let baseH = select(vec3<f32>(0.18, 0.86, 0.44), vec3<f32>(0.98, 0.16, 0.82), isSw); textureStore(hdrOutTex, coord, vec4<f32>(select(mix(baseH, vec3<f32>(1.0, 0.86, 0.2), select(0.20, 0.0, isPureTile)), baseH, isSw) * (0.42 + 0.58 * ndl), 1.0)); return; }
  if (mode == 7u) { textureStore(hdrOutTex, coord, vec4<f32>(vmMatIdRgb(matIdx) * (0.38 + 0.62 * ndl), 1.0)); return; }
  if (mode == 8u) { textureStore(hdrOutTex, coord, vec4<f32>(baseCol, 1.0)); return; }
  if (mode == 9u) { textureStore(hdrOutTex, coord, vec4<f32>(texNrmRaw * texNrmRaw, 1.0)); return; }
  if (mode == 10u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(metal * metal), 1.0)); return; }
  if (mode == 11u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(rough * rough), 1.0)); return; }
  if (mode == 12u) { textureStore(hdrOutTex, coord, vec4<f32>(vec3<f32>(ao * ao), 1.0)); return; }
  if (mode == 13u) { textureStore(hdrOutTex, coord, vec4<f32>(vColLin, 1.0)); return; }
  if (mode == 14u) { let penEdge = penumbraVis * (1.0 - abs(shadow * 2.0 - 1.0)); textureStore(hdrOutTex, coord, vec4<f32>(mix(vec3<f32>(shadow * shadow), vec3<f32>(0.10, 0.86, 0.96), clamp(penEdge * 0.75, 0.0, 0.75)), 1.0)); return; }
  if (mode == 15u) { let cLit = clamp(ssAoContact.a, 0.0, 1.0); textureStore(hdrOutTex, coord, vec4<f32>(mix(vec3<f32>(0.06, 0.08, 0.14), vec3<f32>(0.96, 0.95, 0.92), cLit * cLit), 1.0)); return; }

  // FT_PBR pbr1 五模型 + 可热配屏幕几何法线方差 Specular AA + 粗糙金属多散射补偿（太阳光与 60 盏 Tile 光共用 ftEvalPbr1DirectLight！）
  let dnDx = wn0 * dBaryDx.x + wn1 * dBaryDx.y + wn2 * dBaryDx.z;
  let dnDy = wn0 * dBaryDy.x + wn1 * dBaryDy.y + wn2 * dBaryDy.z;
  let rawSpecVar = max(0.50 * (dot(dnDx, dnDx) + dot(dnDy, dnDy)), 0.48 * quadNormVar);
  let roughAa = ftEvalTileSpecularAaRoughness(rough, rawSpecVar, uRes.sh16Band3[1].w, uRes.sh16Band3[5].w);
  let ndv = max(dot(n, V), 0.001);
  let a = roughAa * roughAa; let a2 = a * a; let k = ((roughAa + 1.0) * (roughAa + 1.0)) * 0.125;
  var F0 = mix(vec3<f32>(0.04), baseCol, metal);
  let pbrMode = u32(max(0.0, round(mat.metalAndPattern.w)));
  let extraStr = clamp(mat.extra.w, 0.0, 2.0);
  if (pbrMode == 3u) { F0 *= mix(vec3<f32>(1.0), ftHsvToRgb(vec3<f32>(fract((1.0 - ndv) * 1.8), 0.85, 1.0)), clamp(extraStr, 0.0, 1.0)); }
  let msGain = ftRoughMetalMultiScatterGain(F0, roughAa, ndv);
  var directLight = vec3<f32>(0.0);
  let sunShCol = clamp(uRes.sunShadowColorAndMode.rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  for (var di : u32 = 0u; di < 4u; di = di + 1u) {
    let isMain = di == 0u; let aIdx = select(di - 1u, 0u, isMain);
    let dInt = select(uRes.addDirLightDirs[aIdx].w, uRes.sunDirAndIntensity.w, isMain);
    if (dInt > 1e-4) {
      let dDir = normalize(select(uRes.addDirLightDirs[aIdx].xyz, sunDir, isMain));
      var dVis : f32 = select(1.0, shadow, isMain);
      if (!isMain && uRes.addDirLightCols[aIdx].w >= 0.5) {
        let dSh = ftSampleAtlasShadowTile4Tap(shadowAtlasTex, shadowMetaTex, shadowCmpSampler, wp, nGeom, dDir, i32(round(uRes.addDirLightCols[aIdx].w)) - 1);
        dVis = mix(1.0, dSh.x, dSh.y);
      }
      let dShFac = ftApplyShadowColor(dVis, select(clamp(uRes.addDirShadowColors[aIdx].rgb, vec3<f32>(0.0), vec3<f32>(1.0)), sunShCol, isMain));
      if (max(dShFac.x, max(dShFac.y, dShFac.z)) > 0.001) { directLight += ftEvalPbr1DirectLight(n, surfT, surfB, V, dDir, baseCol, F0, msGain, roughAa, a2, k, metal, pbrMode, extraStr, select(uRes.addDirLightCols[aIdx].rgb, uRes.sunColorAndBias.rgb, isMain) * dInt * dShFac); }
    }
  }
  let cluZNear = select(FT_CLUSTER_DEFAULT_Z_NEAR, uRes.shCoeffs[8].w, uRes.shCoeffs[8].w > 1e-4);
  let cluInvLog = select(FT_CLUSTER_DEFAULT_INV_LOG_RATIO, uRes.envReflSky.w, uRes.envReflSky.w > 1e-5);
  let cluBase = ftComputeClusterTexelBase(screenUv, max(cluZNear, dot(wp - uRes.camPosAndFog.xyz, camFwdW)), vec3<u32>(32u, 18u, 24u), cluZNear, cluInvLog);
  let cluPkt = ftLoadClusterLightPacket(tileLightTex, cluBase);
  if (cluPkt.count > 0u) {
    for (var li : u32 = 0u; li < cluPkt.count; li = li + 1u) {
      let lRow = ftUnpackClusterLightId(cluPkt, li);
      let lPosR = textureLoad(lightsTex, vec2<i32>(0, lRow), 0); let lColI = textureLoad(lightsTex, vec2<i32>(1, lRow), 0);
      let lDirC = textureLoad(lightsTex, vec2<i32>(2, lRow), 0); let lExt = textureLoad(lightsTex, vec2<i32>(3, lRow), 0);
      let toL = lPosR.xyz - wp; let distSq = dot(toL, toL);
      let atten = ftEvalUnifiedLocalLightAtten(toL, lPosR.w, lColI.w, lExt.x, lDirC.xyz, lDirC.w, lExt.y);
      if (atten <= 0.0005 || distSq <= 1e-6) { continue; }
      let L = toL * inverseSqrt(distSq);
      var locShFac = vec3<f32>(1.0);
      if (lExt.w > 0.001 && lExt.z >= 3.0) {
        let tile0 = i32(round(lExt.z)) - 3; let dual = lExt.w > 1.5;
        let s0 = ftSampleAtlasShadowTile4Tap(shadowAtlasTex, shadowMetaTex, shadowCmpSampler, wp, nGeom, L, tile0);
        var s1 = vec2<f32>(1.0, 0.0);
        if (dual && tile0 < 63) { s1 = ftSampleAtlasShadowTile4Tap(shadowAtlasTex, shadowMetaTex, shadowCmpSampler, wp, nGeom, L, tile0 + 1); }
        let mCol = ftLoadAtlasTileShadowColor(shadowMetaTex, tile0);
        locShFac = ftResolveLocalShadowColorFactor(s0, s1, dual, mCol.rgb, mCol.w, select(lExt.w, lExt.w - 2.0, dual));
      }
      if (max(locShFac.x, max(locShFac.y, locShFac.z)) > 0.001) { directLight += ftEvalPbr1DirectLight(n, surfT, surfB, V, L, baseCol, F0, msGain, roughAa, a2, k, metal, pbrMode, extraStr, lColI.rgb * atten * locShFac); }
    }
  }

  let shDir = ftDecodeTileGtaoBentNormal(ssAoContact, n, uRes.sh16Band3[0].w);
  let irr = ftEvalTileSh16Irradiance(shDir, uRes.shCoeffs, uRes.sh16Band3);
  let skyVis = clamp(select(1.0, uRes.sh16Band3[2].w, uRes.sh16Band3[6].w > 0.5), 0.0, 1.0);
  let iblInt = select(1.0, max(0.0, uRes.sh16Band3[3].w), uRes.sh16Band3[6].w > 0.5);
  let roughIbl = clamp(roughAa + uRes.sh16Band3[4].w, 0.03, 0.98);
  let R = reflect(-V, n);
  let skyRefl = mix(uRes.envReflGround.rgb, uRes.envReflSky.rgb * mix(0.22, 1.0, skyVis), smoothstep(-0.2, 0.65, R.y));
  let horizonGlow = uRes.envHorizonGlow.rgb * exp(-abs(R.y) * 5.5) * (0.45 * mix(0.25, 1.0, skyVis));
  let sunGlint = uRes.sunColorAndBias.rgb * pow(max(dot(R, sunDir), 0.0), mix(56.0, 4.0, roughIbl)) * (1.0 - roughIbl * 0.78) * (1.12 * skyVis);
  let envCol = (skyRefl + horizonGlow + sunGlint * (0.35 + 0.65 * shadow)) * iblInt;
  let fEnv = mix(F0, vec3<f32>(1.0), pow(1.0 - ndv, 4.0) * (1.0 - roughIbl));
  let kDEnv = (vec3<f32>(1.0) - fEnv) * (1.0 - metal);
  let envSpec = envCol * fEnv * msGain * (1.12 - roughIbl * 0.68);
  let ambient = (kDEnv * baseCol * irr + envSpec * 0.85) * ao;
  let emissive = mat.emissiveAndDetail.rgb * mat.metalAndPattern.z * texOrm.a;
  var color = directLight + ambient + emissive;
  color = mix(color, uRes.envFogColor.rgb, clamp(1.0 - exp(-viewDist * uRes.camPosAndFog.w), 0.0, 0.88));
  if (uRes.envHorizonGlow.w > 0.5 && uRes.envDustColor.w > 0.5) { color = ftApplyVsmDebugOverlay(color, vsmDbg); }
  textureStore(hdrOutTex, coord, vec4<f32>(color, rough));
}
`;

/** 创建 8×8 Tile Compute 材质分拣延迟着色器（合流 HW+SW 混合 VisBuffer，支持 Adaptive Atlas 与 UE5 VSM 无缝切换）。 */
export function createWebGpuTileMaterialResolve({
  device, resolveUniformGpu, clusterMetaGpu, instanceGpu, visibleDrawsGpu, vertexPoolGpu, indexPoolGpu, pageTableGpu, materialGpu,
  csmArrayView, shadowCmpSampler, pbrTexArrays, boneTexView, shadowAtlasView = null, shadowMetaView = null,
  vsmPhysicalPoolView = null, vsmPageTableView = null, vsmClipmapMetaView = null,
}) {
  let pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE }), entryPoint: 'main' } });
  const copyDst = GPUTextureUsage.COPY_DST || 2, rtAtt = GPUTextureUsage.RENDER_ATTACHMENT || 0;
  const resolveOptView = (v, fbSize, fmt, extraUsage) => {
    if (typeof v === 'function') return { get: v, tex: null };
    if (v) return { get: () => v, tex: null };
    const t = device.createTexture({ size: fbSize, format: fmt, usage: GPUTextureUsage.TEXTURE_BINDING | extraUsage });
    const tv = t.createView();
    return { get: () => tv, tex: t };
  };
  const atV = resolveOptView(shadowAtlasView, [1, 1, 1], 'depth32float', rtAtt);
  const mtV = resolveOptView(shadowMetaView, [6, 1, 1], 'rgba32float', copyDst);
  const vpV = resolveOptView(vsmPhysicalPoolView, [1, 1, 1], 'depth32float', rtAtt);
  const vtV = resolveOptView(vsmPageTableView, [1, 1, 1], 'r32uint', copyDst);
  const vmV = resolveOptView(vsmClipmapMetaView, [6, 4, 1], 'rgba32float', copyDst);
  const makeBg0 = (p) => device.createBindGroup({
    layout: p.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: resolveUniformGpu } }, { binding: 1, resource: { buffer: clusterMetaGpu } }, { binding: 2, resource: { buffer: instanceGpu } }, { binding: 3, resource: { buffer: visibleDrawsGpu } },
      { binding: 4, resource: { buffer: vertexPoolGpu } }, { binding: 5, resource: { buffer: indexPoolGpu } }, { binding: 6, resource: { buffer: pageTableGpu } }, { binding: 7, resource: { buffer: materialGpu } },
    ],
  });
  let bg0 = makeBg0(pipe), bg1 = null, lastKey = null, lastHw = null, lastSw = null, lastAo = null, lastLt = null, lastTl = null, lastMm = null, lastSs = null, lastAt = null, lastVp = null, lastVt = null, lastVm = null, disposed = false;

  async function recompileShader(code) {
    if (disposed) return { ok: false, compileMs: 0, diagnostics: [] };
    const r = await compileWebGpuModuleWithDiagnostics(device, code);
    if (!r.ok) return { ok: false, compileMs: r.compileMs, diagnostics: r.diagnostics };
    try {
      pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: r.module, entryPoint: 'main' } });
      bg0 = makeBg0(pipe); bg1 = null;
      return { ok: true, compileMs: r.compileMs, diagnostics: r.diagnostics };
    } catch (err) { return { ok: false, compileMs: r.compileMs, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }] }; }
  }

  function encode(encoder, width, height, { hwVisView, swVisBuf, hdrStorageView, ssAoContactView, lightsTexView, tileLightView, csmMinMipView, ssShadowView }, tsFrame = null) {
    if (disposed || !hwVisView || !swVisBuf || !hdrStorageView || !ssAoContactView || !lightsTexView || !tileLightView || !csmMinMipView || !ssShadowView) return;
    const curAt = atV.get(), curMt = mtV.get(), curVp = vpV.get(), curVt = vtV.get(), curVm = vmV.get();
    if (lastKey !== hdrStorageView || lastHw !== hwVisView || lastSw !== swVisBuf || lastAo !== ssAoContactView || lastLt !== lightsTexView || lastTl !== tileLightView || lastMm !== csmMinMipView || lastSs !== ssShadowView || lastAt !== curAt || lastVp !== curVp || lastVt !== curVt || lastVm !== curVm || !bg1) {
      lastKey = hdrStorageView; lastHw = hwVisView; lastSw = swVisBuf; lastAo = ssAoContactView; lastLt = lightsTexView; lastTl = tileLightView; lastMm = csmMinMipView; lastSs = ssShadowView; lastAt = curAt; lastVp = curVp; lastVt = curVt; lastVm = curVm;
      bg1 = device.createBindGroup({
        layout: pipe.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: hwVisView }, { binding: 1, resource: { buffer: swVisBuf } }, { binding: 2, resource: csmArrayView },
          { binding: 3, resource: shadowCmpSampler }, { binding: 4, resource: pbrTexArrays.albedoArrayView }, { binding: 5, resource: pbrTexArrays.ormArrayView },
          { binding: 6, resource: pbrTexArrays.normalArrayView }, { binding: 7, resource: pbrTexArrays.pbrSampler }, { binding: 8, resource: hdrStorageView },
          { binding: 9, resource: boneTexView }, { binding: 10, resource: ssAoContactView }, { binding: 11, resource: lightsTexView },
          { binding: 12, resource: tileLightView }, { binding: 13, resource: csmMinMipView }, { binding: 14, resource: ssShadowView },
          { binding: 15, resource: curAt }, { binding: 16, resource: curMt },
          { binding: 17, resource: curVp }, { binding: 18, resource: curVt }, { binding: 19, resource: curVm },
        ],
      });
    }
    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    pass.setPipeline(pipe); pass.setBindGroup(0, bg0); pass.setBindGroup(1, bg1);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); pass.end();
  }

  return { encode, recompileShader, getShaderSource: () => WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE, dispose: () => { disposed = true; [atV.tex, mtV.tex, vpV.tex, vtV.tex, vmV.tex].forEach((t) => t?.destroy()); } };
}

// WebGpuUnifiedHybridShaders.js — 四轨统一混合渲染 WGSL 着色器源码（共享 Reversed-Z / 合流 SW 深度 / 屏幕阴影 / 8×8 Tile BoxLight + 11 层局部阴影 · <=220L）。
// 原位扩展 WebGpuUnifiedHybridPass 主管线着色器并补充四轨局部光透视阴影投射着色器，单文件严格 <=420L。

import { buildFtPbrCoreWgsl } from '../pbr-core/FtPbrCoreMath.js';
import { buildFtUnifiedLightWgsl } from '../pbr-core/FtUnifiedLightMath.js';
import { WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER, WGSL_SHADOW_ATLAS_SAMPLER_HELPER } from './WebGpuAdditionalLightShadowPass.js';
import { WGSL_FT_CLUSTERED_LIGHT_LOOKUP } from './FtClusteredLightWgsl.js';

const PBR_CORE_WGSL = buildFtPbrCoreWgsl();
const UNIFIED_LIGHT_WGSL = buildFtUnifiedLightWgsl();

export const WGSL_UNIFIED_HYBRID_SHADER = /* wgsl */ `
struct HybridUniforms {
  viewProj : mat4x4<f32>,
  camPosAndFog : vec4<f32>,         // xyz = camPos, w = fogDensity
  sunDirAndInt : vec4<f32>,         // xyz = sunDir, w = sunIntensity
  sunColorAndTime : vec4<f32>,      // rgb = sunColor, w = timeSec
  screenAndFlags : vec4<f32>,       // x = width, y = height, z = ssShadowOn, w = mode (0=inst, 1=static, 2=single)
  tierAndStride : vec4<u32>,        // x = tierIdx, y = maxPerTier, z = viewMode, w = 0
  addShadowVPs : array<mat4x4<f32>, 8>,
  addShadowParams : array<vec4<f32>, 8>,
};
struct GpuInstanceItem {
  posAndRadius : vec4<f32>,
  yawAndScale : vec4<f32>,
  colorAndMat : vec4<f32>,
  lodAndFlags : vec4<f32>,
};
struct HybridVsOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) worldNorm : vec3<f32>,
  @location(2) baseColor : vec3<f32>,
  @location(3) matParams : vec4<f32>, // x = roughness, y = metallic, z = matId, w = trackId (1=inst,2=static,3=single)
};

@group(0) @binding(0) var<uniform> uHyb : HybridUniforms;
@group(0) @binding(1) var<storage, read> instances : array<GpuInstanceItem>;
@group(0) @binding(2) var<storage, read> visibleIds : array<u32>;
@group(0) @binding(3) var ssShadowTex : texture_2d<f32>;
@group(0) @binding(4) var ssAoTex : texture_2d<f32>;
@group(0) @binding(5) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(6) var lightsTex : texture_2d<f32>;
@group(0) @binding(7) var tileLightTex : texture_2d<u32>;
@group(0) @binding(8) var shadowAtlasTex : texture_depth_2d;
@group(0) @binding(9) var shadowCmpSampler : sampler_comparison;
@group(0) @binding(10) var shadowMetaTex : texture_2d<f32>;

${PBR_CORE_WGSL}
${UNIFIED_LIGHT_WGSL}
${WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER}${WGSL_SHADOW_ATLAS_SAMPLER_HELPER}
${WGSL_FT_CLUSTERED_LIGHT_LOOKUP}

fn resolveMaterialStyle(matId : u32, tint : vec3<f32>) -> vec3<f32> {
  if (matId == 11u) { return tint * vec3<f32>(0.98, 0.42, 0.12); }
  let id = matId % 6u;
  if (id == 0u) { return tint * vec3<f32>(0.92, 0.88, 0.82); }
  if (id == 1u) { return tint * vec3<f32>(0.76, 0.52, 0.34); }
  if (id == 2u) { return tint * vec3<f32>(0.68, 0.44, 0.32); }
  if (id == 3u) { return tint * vec3<f32>(0.96, 0.50, 0.16); }
  if (id == 4u) { return tint * vec3<f32>(0.95, 0.78, 0.36); }
  return tint * vec3<f32>(0.36, 0.86, 0.96);
}

fn resolveRoughMetal(matId : u32) -> vec2<f32> {
  if (matId == 11u) { return vec2<f32>(0.24, 0.05); }
  let id = matId % 6u;
  if (id == 0u) { return vec2<f32>(0.26, 0.92); }
  if (id == 1u) { return vec2<f32>(0.66, 0.04); }
  if (id == 2u) { return vec2<f32>(0.84, 0.02); }
  if (id == 3u) { return vec2<f32>(0.24, 0.08); }
  if (id == 4u) { return vec2<f32>(0.22, 0.94); }
  return vec2<f32>(0.18, 0.35);
}

@vertex
fn vsInstanced(@location(0) pos : vec3<f32>, @location(1) norm : vec3<f32>, @builtin(instance_index) iid : u32) -> HybridVsOut {
  var o : HybridVsOut;
  let slot = uHyb.tierAndStride.x * uHyb.tierAndStride.y + iid;
  let instIdx = select(0u, visibleIds[slot], slot < arrayLength(&visibleIds));
  let inst = instances[min(instIdx, max(1u, arrayLength(&instances)) - 1u)];
  let cy = cos(inst.yawAndScale.x); let sy = sin(inst.yawAndScale.x);
  let sp = pos * inst.yawAndScale.yzw;
  let wp = inst.posAndRadius.xyz + vec3<f32>(sp.x * cy - sp.z * sy, sp.y, sp.x * sy + sp.z * cy);
  let wn = normalize(vec3<f32>(norm.x * cy - norm.z * sy, norm.y, norm.x * sy + norm.z * cy));
  var clip = uHyb.viewProj * vec4<f32>(wp, 1.0);
  clip.z = (clip.w - clip.z) * 0.5;
  o.clipPos = clip; o.worldPos = wp; o.worldNorm = wn;
  let matId = u32(max(0.0, inst.colorAndMat.w));
  o.baseColor = resolveMaterialStyle(matId, inst.colorAndMat.rgb);
  let rm = resolveRoughMetal(matId);
  o.matParams = vec4<f32>(rm.x, rm.y, f32(matId), 1.0);
  return o;
}

@vertex
fn vsStaticOrSingle(@location(0) pos : vec3<f32>, @location(1) norm : vec3<f32>, @location(2) matIdF : f32) -> HybridVsOut {
  var o : HybridVsOut;
  var clip = uHyb.viewProj * vec4<f32>(pos, 1.0);
  clip.z = (clip.w - clip.z) * 0.5;
  o.clipPos = clip; o.worldPos = pos; o.worldNorm = normalize(norm);
  let matId = u32(max(0.0, matIdF));
  o.baseColor = resolveMaterialStyle(matId, vec3<f32>(1.0));
  let rm = resolveRoughMetal(matId);
  o.matParams = vec4<f32>(rm.x, rm.y, f32(matId), select(2.0, 3.0, uHyb.screenAndFlags.w > 1.5));
  return o;
}

@fragment
fn fsDepthOnly() {}

@fragment
fn fsShade(in : HybridVsOut) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNorm);
  let dndx = dpdx(n); let dndy = dpdy(n);
  let px = vec2<i32>(clamp(i32(in.clipPos.x), 0, max(0, i32(uHyb.screenAndFlags.x) - 1)), clamp(i32(in.clipPos.y), 0, max(0, i32(uHyb.screenAndFlags.y) - 1)));
  let mDim = textureDimensions(mergedDepthTex);
  if (mDim.x > 1u && mDim.y > 1u) {
    let mergedD = textureLoad(mergedDepthTex, min(px, vec2<i32>(i32(mDim.x) - 1, i32(mDim.y) - 1)), 0).r;
    if (in.clipPos.z + 0.00004 < mergedD) { discard; }
  }
  let trackId = u32(in.matParams.w + 0.5);
  let vm = uHyb.tierAndStride.z;
  if (vm == 6u) {
    if (trackId == 1u) { return vec4<f32>(0.18, 0.92, 0.42, 1.0); }
    if (trackId == 2u) { return vec4<f32>(0.98, 0.68, 0.14, 1.0); }
    return vec4<f32>(0.96, 0.24, 0.62, 1.0);
  }
  let v = normalize(uHyb.camPosAndFog.xyz - in.worldPos);
  let l = normalize(uHyb.sunDirAndInt.xyz);
  let rough = ftPbrSpecularAaRoughness(in.matParams.x, dot(dndx, dndx) + dot(dndy, dndy));
  let metal = in.matParams.y;
  let linAlb = in.baseColor * in.baseColor;
  let shadow = select(1.0, textureLoad(ssShadowTex, px, 0).r, uHyb.screenAndFlags.z > 0.5);
  if (vm == 14u) { return vec4<f32>(vec3<f32>(shadow), 1.0); }
  let aoDim = textureDimensions(ssAoTex);
  let aoPx = vec2<i32>(clamp(px.x * i32(aoDim.x) / max(1, i32(uHyb.screenAndFlags.x)), 0, max(0, i32(aoDim.x) - 1)), clamp(px.y * i32(aoDim.y) / max(1, i32(uHyb.screenAndFlags.y)), 0, max(0, i32(aoDim.y) - 1)));
  let aoSample = textureLoad(ssAoTex, aoPx, 0);
  let ao = clamp(aoSample.a, 0.25, 1.0);
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let bnLenSq = dot(rawBn, rawBn);
  let shDir = select(n, normalize(mix(n, rawBn * inverseSqrt(max(bnLenSq, 1e-4)), f32(uHyb.tierAndStride.w == 0u))), bnLenSq >= 0.05);
  let direct = ftPbrEvalDirect(n, v, l, linAlb, rough, metal, 0u, 0.0) * (uHyb.sunColorAndTime.rgb * uHyb.sunDirAndInt.w);

  // 32×18×24 3D Clustered 60 盏动态点光/聚光灯统一 BoxLight Lisyarus + 双锥聚光 + 4-Tap PCF 实时局部阴影（四轨 Forward+ 与 Deferred 共享光表！）
  var dynDirect = vec3<f32>(0.0);
  let cluUv = in.clipPos.xy / max(uHyb.screenAndFlags.xy, vec2<f32>(1.0));
  let isOrthoHyb = abs(uHyb.viewProj[0].w) + abs(uHyb.viewProj[1].w) + abs(uHyb.viewProj[2].w) < 1e-5;
  let cluViewZ = max(FT_CLUSTER_DEFAULT_Z_NEAR, select(1.0 / max(in.clipPos.w, 1e-5), length(in.worldPos - uHyb.camPosAndFog.xyz), isOrthoHyb));
  let cluPkt = ftLoadClusterLightPacket(tileLightTex, ftComputeClusterTexelBase(cluUv, cluViewZ, vec3<u32>(32u, 18u, 24u), FT_CLUSTER_DEFAULT_Z_NEAR, FT_CLUSTER_DEFAULT_INV_LOG_RATIO));
  if (cluPkt.count > 0u) {
    for (var li : u32 = 0u; li < cluPkt.count; li = li + 1u) {
      let lId = ftUnpackClusterLightId(cluPkt, li);
      let l0 = textureLoad(lightsTex, vec2<i32>(0, lId), 0); let l1 = textureLoad(lightsTex, vec2<i32>(1, lId), 0);
      let l2 = textureLoad(lightsTex, vec2<i32>(2, lId), 0); let l3 = textureLoad(lightsTex, vec2<i32>(3, lId), 0);
      let toL = l0.xyz - in.worldPos; let distSq = dot(toL, toL);
      let atten = ftEvalUnifiedLocalLightAtten(toL, l0.w, l1.a, l3.x, l2.xyz, l2.w, l3.y);
      if (atten > 0.0005 && distSq > 1e-6) {
        let lDir = toL * inverseSqrt(distSq);
        var locVis : f32 = 1.0;
        if (l3.w > 0.001 && l3.z >= 3.0) {
          let tile0 = i32(round(l3.z)) - 3; let dual = l3.w > 1.5;
          let s0 = ftSampleAtlasShadowTile4Tap(shadowAtlasTex, shadowMetaTex, shadowCmpSampler, in.worldPos, n, lDir, tile0);
          var s1 = vec2<f32>(1.0, 0.0);
          if (dual && tile0 < 63) { s1 = ftSampleAtlasShadowTile4Tap(shadowAtlasTex, shadowMetaTex, shadowCmpSampler, in.worldPos, n, lDir, tile0 + 1); }
          locVis = ftResolveLocalShadowFactor(s0, s1, dual, select(l3.w, l3.w - 2.0, dual));
        }
        if (locVis > 0.001) {
          dynDirect += ftPbrEvalDirect(n, v, lDir, linAlb, rough, metal, 0u, 0.0) * (l1.rgb * (atten * locVis));
        }
      }
    }
  }

  let hemiSky = mix(vec3<f32>(0.24, 0.19, 0.15), vec3<f32>(0.42, 0.56, 0.78), shDir.y * 0.5 + 0.5);
  let amb = linAlb * (1.0 - metal * 0.65) * hemiSky * 0.42 * ao + mix(vec3<f32>(0.04), linAlb, metal) * hemiSky * (1.0 - rough * 0.65) * 0.28 * ao;
  var col = direct * shadow + dynDirect + amb;
  if (u32(in.matParams.z + 0.5) == 11u) {
    let fire = 0.85 + 0.15 * sin(uHyb.sunColorAndTime.w * 4.2 + in.worldPos.y * 1.3);
    col = col + vec3<f32>(3.6, 0.72, 0.14) * fire;
  } else if (u32(in.matParams.z + 0.5) % 6u == 5u) {
    let pulse = 0.75 + 0.25 * sin(uHyb.sunColorAndTime.w * 3.0 + in.worldPos.y * 0.5);
    col = col + vec3<f32>(0.18, 0.82, 1.0) * 1.15 * pulse;
  }
  let dist = length(uHyb.camPosAndFog.xyz - in.worldPos);
  col = mix(col, vec3<f32>(0.46, 0.36, 0.28), clamp(1.0 - exp(-dist * uHyb.camPosAndFog.w), 0.0, 0.85));
  return vec4<f32>(col, 1.0);
}
`;

/** 四轨附加局部光透视阴影投射着色器（向 csmTex Layer 3..10 投射 FT-Instance / FT-StaticBatch / FT-SingleObject 实时阴影）。 */
export const WGSL_UNIFIED_HYBRID_LOCAL_SHADOW_SHADER = /* wgsl */ `
struct LocalShadowUni {
  lightViewProj : mat4x4<f32>,
  tierAndStride : vec4<u32>,
};
struct GpuInstanceItem {
  posAndRadius : vec4<f32>, yawAndScale : vec4<f32>, colorAndMat : vec4<f32>, lodAndFlags : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uLs : LocalShadowUni;
@group(0) @binding(1) var<storage, read> instances : array<GpuInstanceItem>;
@group(0) @binding(2) var<storage, read> visibleIds : array<u32>;

@vertex
fn vsInstLocalShadow(@location(0) pos : vec3<f32>, @location(1) norm : vec3<f32>, @builtin(instance_index) iid : u32) -> @builtin(position) vec4<f32> {
  let _n = norm.x;
  let slot = uLs.tierAndStride.x * uLs.tierAndStride.y + iid;
  let instIdx = select(0u, visibleIds[slot], slot < arrayLength(&visibleIds));
  let inst = instances[min(instIdx, max(1u, arrayLength(&instances)) - 1u)];
  let cy = cos(inst.yawAndScale.x); let sy = sin(inst.yawAndScale.x);
  let sp = pos * inst.yawAndScale.yzw;
  let wp = inst.posAndRadius.xyz + vec3<f32>(sp.x * cy - sp.z * sy, sp.y, sp.x * sy + sp.z * cy);
  var clip = uLs.lightViewProj * vec4<f32>(wp, 1.0);
  clip.z = clip.z * 0.5 + clip.w * 0.5;
  return clip;
}

@vertex
fn vsBatchLocalShadow(@location(0) pos : vec3<f32>, @location(1) norm : vec3<f32>, @location(2) matIdF : f32) -> @builtin(position) vec4<f32> {
  let _unused = norm.x + matIdF;
  var clip = uLs.lightViewProj * vec4<f32>(pos, 1.0);
  clip.z = clip.z * 0.5 + clip.w * 0.5;
  return clip;
}
`;

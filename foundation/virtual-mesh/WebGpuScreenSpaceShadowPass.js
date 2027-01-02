// WebGpuScreenSpaceShadowPass.js — 独立可开关「屏幕空间合流阴影图」RenderGraph 零件（CSM/优化PCSS + AO接触阴影单趟合流 + 深度保边双边滤波，<=420L）。
// 单趟从合流深度反推坐标采样 CSM 并与 GTAO 接触阴影 min() 合流，输出 rgba8unorm 屏幕阴影图，独立 ss_shadow 计时桶，下游按屏幕坐标 1 次读取。

import { WGSL_VM_PCSS_SHADOW_HELPER } from './WebGpuCsmMinMipPass.js';
import { WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER } from '../shadows/FtShadowTransmittanceAndCutoff.js';

export const SHADOW_FILTER_MODE_IDS = Object.freeze({
  off: 0, hard: 1, power3: 2, power5: 3, pcf9: 4, pcss: 5, pcss_fast3: 6,
});

/** 通用下游快捷读取函数（1 行按屏幕坐标取最终合流阴影：兼容全分辨率 / 半分辨率 / 1×1 白回退纹理，零越界！）。 */
export const WGSL_VM_SAMPLE_SCREEN_SPACE_SHADOW_HELPER = /* wgsl */ `
fn vmSampleScreenSpaceShadow(ssTex : texture_2d<f32>, fullCoord : vec2<u32>, fullDims : vec2<u32>) -> vec4<f32> {
  let td = textureDimensions(ssTex);
  let sx = min((fullCoord.x * td.x) / max(fullDims.x, 1u), max(td.x, 1u) - 1u);
  let sy = min((fullCoord.y * td.y) / max(fullDims.y, 1u), max(td.y, 1u) - 1u);
  return textureLoad(ssTex, vec2<i32>(i32(sx), i32(sy)), 0);
}
`;

export const WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE = /* wgsl */ `
struct SsShadowUniforms {
  invViewProj : mat4x4<f32>,
  lightVP0 : mat4x4<f32>,
  lightVP1 : mat4x4<f32>,
  lightVP2 : mat4x4<f32>,
  camPosAndPcf : vec4<f32>,     // xyz = camPos, w = pcfRadiusTexels
  sunDirAndMaxPen : vec4<f32>,  // xyz = sunDir, w = pcssMaxRadiusTexels
  cascadeSplits : vec4<f32>,    // x=sp0, y=sp1, z=sp2, w=shadowMapSize
  penumbraScales : vec4<f32>,   // x=scale0, y=scale1, z=scale2, w=csmEnabled(0/1)
  normalBiases : vec4<f32>,     // x=nb0, y=nb1, z=nb2, w=0
  zBiases : vec4<f32>,          // x=zb0, y=zb1, z=zb2, w=0
  dimsAndMode : vec4<u32>,      // x=outW, y=outH, z=fullW, w=fullH
  flags : vec4<u32>,            // x=filterMode(0..6), y=fuseContact(0/1), z=stepPx(1/2), w=transmittanceEnabled(0/1)
};

@group(0) @binding(0) var<uniform> uS : SsShadowUniforms;
@group(0) @binding(1) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(2) var csmTex : texture_depth_2d_array;
@group(0) @binding(3) var shadowCmpSampler : sampler_comparison;
@group(0) @binding(4) var csmMinMipTex : texture_2d_array<f32>;
@group(0) @binding(5) var ssAoContactTex : texture_2d<f32>;
@group(0) @binding(6) var rawShadowOutTex : texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(7) var shadowTransTex : texture_2d<f32>;
@group(0) @binding(8) var shadowTransSampler : sampler;

const SS_POISSON9 : array<vec2<f32>, 9> = array<vec2<f32>, 9>(
  vec2<f32>(0.0, 0.0), vec2<f32>(0.94, 0.14), vec2<f32>(-0.88, -0.22),
  vec2<f32>(0.21, 0.91), vec2<f32>(-0.28, -0.89), vec2<f32>(0.64, -0.68),
  vec2<f32>(-0.62, 0.71), vec2<f32>(0.42, 0.36), vec2<f32>(-0.41, -0.39)
);

${WGSL_VM_PCSS_SHADOW_HELPER}
${WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER}

fn ssLoadDepth(fc : vec2<i32>) -> f32 {
  let c = clamp(fc, vec2<i32>(0), vec2<i32>(i32(uS.dimsAndMode.z) - 1, i32(uS.dimsAndMode.w) - 1));
  return textureLoad(mergedDepthTex, c, 0).r;
}

fn ssReconstructWp(uv : vec2<f32>, revZ : f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - 2.0 * revZ, 1.0);
  let w4 = uS.invViewProj * ndc;
  return w4.xyz / select(select(-1e-6, 1e-6, w4.w >= 0.0), w4.w, abs(w4.w) > 1e-6);
}

fn ssProjectCascadeEdge(wp : vec3<f32>, lvp : mat4x4<f32>) -> vec2<f32> {
  let clip = lvp * vec4<f32>(wp, 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5;
  let v = 0.5 - clip.y * invW * 0.5;
  let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  let edge = max(abs(u - 0.5), abs(v - 0.5));
  return vec2<f32>(edge, select(1.0, 0.0, z >= 0.004 && z <= 0.996));
}

fn ssSampleCascade(wp : vec3<f32>, n : vec3<f32>, cascade : i32, lvp : mat4x4<f32>, fragXy : vec2<f32>, fm : u32, penScale : f32) -> vec2<f32> {
  let slope = clamp(1.0 - max(dot(n, normalize(uS.sunDirAndMaxPen.xyz)), 0.0), 0.0, 1.0);
  let baseBias = select(select(uS.normalBiases.x, uS.normalBiases.y, cascade == 1), uS.normalBiases.z, cascade >= 2);
  let clip = lvp * vec4<f32>(wp + n * (baseBias * (1.0 + slope * 1.8)), 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5;
  let v = 0.5 - clip.y * invW * 0.5;
  let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  let inB = u >= 0.01 && u <= 0.99 && v >= 0.01 && v <= 0.99 && z >= 0.0 && z <= 1.0;
  if (!inB) { return vec2<f32>(1.0, 0.0); }
  let uvS = clamp(vec2<f32>(u, v), vec2<f32>(0.002), vec2<f32>(0.998));
  let baseZb = select(select(uS.zBiases.x, uS.zBiases.y, cascade == 1), uS.zBiases.z, cascade >= 2);
  let zBias = baseZb * (1.0 + slope * 1.6);
  let zSafe = clamp(z - zBias, 0.0, 1.0);
  let texel = 1.0 / max(uS.cascadeSplits.w, 256.0);
  let psize = texel * max(0.5, uS.camPosAndPcf.w);

  if (fm == 1u) { return vec2<f32>(textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe), 0.0); }
  if (fm == 2u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return vec2<f32>(c0 * 0.2 + cL * 0.4 + cT * 0.4, 0.12);
  }
  if (fm == 3u) {
    let c0 = textureSampleCompareLevel(csmTex, shadowCmpSampler, uvS, cascade, zSafe);
    let cL = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(-psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cT = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, -psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cR = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(psize, 0.0), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    let cB = textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(0.0, psize), vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
    return vec2<f32>(c0 * 0.2 + (cL + cT) * 0.25 + (cR + cB) * 0.15, 0.18);
  }
  if (fm == 5u) {
    return vmEvalOptimizedPcss(
      csmTex, shadowCmpSampler, csmMinMipTex, uvS, cascade, zSafe, zBias, texel,
      penScale, uS.sunDirAndMaxPen.w, fragXy
    );
  }
  if (fm == 6u) {
    return vmEvalPcssFast3(
      csmTex, shadowCmpSampler, csmMinMipTex, uvS, cascade, zSafe, zBias, texel,
      penScale, uS.sunDirAndMaxPen.w, fragXy
    );
  }
  let ang = vmIgnHash(fragXy) * 6.2831853;
  let ca = cos(ang); let sa = sin(ang);
  let r = texel * max(1.0, uS.camPosAndPcf.w * 1.4);
  var sum : f32 = 0.0;
  for (var k : u32 = 0u; k < 9u; k = k + 1u) {
    let o = SS_POISSON9[k];
    sum += textureSampleCompareLevel(csmTex, shadowCmpSampler, clamp(uvS + vec2<f32>(o.x * ca - o.y * sa, o.x * sa + o.y * ca) * r, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  }
  return vec2<f32>(sum / 9.0, 0.35);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uS.dimsAndMode.x || gid.y >= uS.dimsAndMode.y) { return; }
  let stepI = i32(max(1u, uS.flags.z));
  let fc = vec2<i32>(i32(gid.x) * stepI, i32(gid.y) * stepI);
  let fullRes = vec2<f32>(max(f32(uS.dimsAndMode.z), 1.0), max(f32(uS.dimsAndMode.w), 1.0));
  let dC = ssLoadDepth(fc);
  if (dC <= 0.00001) {
    textureStore(rawShadowOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(1.0, 0.0, 0.0, 0.0));
    return;
  }

  let fragXy = vec2<f32>(f32(fc.x) + 0.5, f32(fc.y) + 0.5);
  let uv = fragXy / fullRes;
  let wp = ssReconstructWp(uv, dC);
  // 投影无关真视线方向（同时精确支持透视与负近面正交投影，杜绝正交相机下法线反相导致的阴影破面与自遮挡闪烁）
  let rayNear = ssReconstructWp(uv, min(1.0, dC + 0.02));
  let rayFar = ssReconstructWp(uv, max(0.0, dC - 0.02));
  let rayDelta = rayNear - rayFar;
  let V = select(normalize(uS.camPosAndPcf.xyz - wp), normalize(rayDelta), length(rayDelta) > 1e-5);

  // 最小深度差分估几何法线（防跨物体边缘法线飞边）
  let dR = ssLoadDepth(fc + vec2<i32>(stepI, 0));
  let dL = ssLoadDepth(fc - vec2<i32>(stepI, 0));
  let dU = ssLoadDepth(fc - vec2<i32>(0, stepI));
  let dD = ssLoadDepth(fc + vec2<i32>(0, stepI));
  let pxStep = vec2<f32>(f32(stepI)) / fullRes;
  let useR = dR > 0.00001 && (dL <= 0.00001 || abs(dR - dC) <= abs(dL - dC));
  let useD = dD > 0.00001 && (dU <= 0.00001 || abs(dD - dC) <= abs(dU - dC));
  let wpX = select(
    ssReconstructWp(uv - vec2<f32>(pxStep.x, 0.0), select(dC, dL, dL > 0.00001)) - wp,
    wp - ssReconstructWp(uv + vec2<f32>(pxStep.x, 0.0), dR),
    useR
  );
  let wpY = select(
    ssReconstructWp(uv - vec2<f32>(0.0, pxStep.y), select(dC, dU, dU > 0.00001)) - wp,
    wp - ssReconstructWp(uv + vec2<f32>(0.0, pxStep.y), dD),
    useD
  );
  let nRaw = cross(wpY, wpX);
  let nLen = length(nRaw);
  var N = select(V, nRaw / max(nLen, 1e-6), nLen > 1e-6);
  if (dot(N, V) < 0.0) { N = -N; }

  let fm = uS.flags.x;
  var shLit : f32 = 1.0;
  var cascNorm : f32 = 0.0;
  var penNorm : f32 = 0.0;

  if (uS.penumbraScales.w > 0.5 && fm != 0u) {
    // 基于真实光照空间包围盒（Bounds-Based）选级联 + 外缘 7% 顺滑跨级联过渡：
    // 彻底根治旋转相机或宽屏/4K 视锥左右边缘落出 C0 框导致的直线阴影截断！
    let b0 = ssProjectCascadeEdge(wp, uS.lightVP0);
    let b1 = ssProjectCascadeEdge(wp, uS.lightVP1);
    let b2 = ssProjectCascadeEdge(wp, uS.lightVP2);
    let in0 = b0.y < 0.5 && b0.x < 0.485;
    let in1 = b1.y < 0.5 && b1.x < 0.485;
    let in2 = b2.y < 0.5 && b2.x < 0.485;

    if (in0) {
      let r0 = ssSampleCascade(wp, N, 0, uS.lightVP0, fragXy, fm, uS.penumbraScales.x);
      shLit = r0.x; penNorm = r0.y; cascNorm = 0.0;
      if (b0.x > 0.415 && in1) {
        let r1 = ssSampleCascade(wp, N, 1, uS.lightVP1, fragXy, fm, uS.penumbraScales.y);
        let t = smoothstep(0.415, 0.485, b0.x);
        shLit = mix(r0.x, r1.x, t); penNorm = mix(r0.y, r1.y, t);
      }
    } else if (in1) {
      let r1 = ssSampleCascade(wp, N, 1, uS.lightVP1, fragXy, fm, uS.penumbraScales.y);
      shLit = r1.x; penNorm = r1.y; cascNorm = 0.5;
      if (b1.x > 0.415 && in2) {
        let r2 = ssSampleCascade(wp, N, 2, uS.lightVP2, fragXy, fm, uS.penumbraScales.z);
        let t = smoothstep(0.415, 0.485, b1.x);
        shLit = mix(r1.x, r2.x, t); penNorm = mix(r1.y, r2.y, t);
      }
    } else if (in2) {
      let r2 = ssSampleCascade(wp, N, 2, uS.lightVP2, fragXy, fm, uS.penumbraScales.z);
      shLit = mix(r2.x, 1.0, smoothstep(0.425, 0.485, b2.x));
      penNorm = r2.y; cascNorm = 1.0;
    } else {
      cascNorm = 1.0;
    }
  }

  // 单趟合流 GTAO + Bent Normal 方向性接触微阴影（关闭 GTAO 时 ssAoContactTex 为 [128,128,128,255] 中性纹理，a=1.0 零干扰）
  if (uS.flags.y != 0u) {
    let aoDims = textureDimensions(ssAoContactTex);
    let aoX = min((u32(fc.x) * aoDims.x) / max(uS.dimsAndMode.z, 1u), max(aoDims.x, 1u) - 1u);
    let aoY = min((u32(fc.y) * aoDims.y) / max(uS.dimsAndMode.w, 1u), max(aoDims.y, 1u) - 1u);
    let aoSample = textureLoad(ssAoContactTex, vec2<i32>(i32(aoX), i32(aoY)), 0);
    let aoVal = clamp(aoSample.a, 0.0, 1.0);
    if (aoVal < 0.995) {
      let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
      let bnLenSq = dot(rawBn, rawBn);
      let bn = select(N, rawBn * inverseSqrt(max(bnLenSq, 1e-4)), bnLenSq >= 0.05);
      let sunDirN = normalize(uS.sunDirAndMaxPen.xyz);
      let coneVis = clamp((dot(bn, sunDirN) + aoVal) / max(0.35, 1.0 + aoVal), 0.38, 1.0);
      let contact = mix(1.0, min(coneVis, clamp(0.38 + 0.62 * aoVal, 0.38, 1.0)), clamp((1.0 - aoVal) * 1.35, 0.0, 1.0));
      shLit = min(shLit, contact);
    }
  }

  if (uS.flags.w != 0u && uS.penumbraScales.w > 0.5) {
    shLit = shLit * ftSampleShadowTransmittance(shadowTransTex, shadowTransSampler, wp, uS.lightVP0, 1.0);
  }
  textureStore(rawShadowOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(clamp(shLit, 0.0, 1.0), cascNorm, clamp(penNorm, 0.0, 1.0), clamp(dC, 0.0, 1.0)));
}
`;

// 方案 A 核心：固定整数步长 + 连续高斯 Sigma(pen) 的分离式 H+V 7-Tap 深度保边双边滤波（彻底消除 round() 步长量化跳变与旋转闪烁，0 漏光！）
export const WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE = /* wgsl */ `
struct SsBlurUni { outW : u32, outH : u32, dirX : i32, dirY : i32, };
@group(0) @binding(0) var<uniform> uB : SsBlurUni;
@group(0) @binding(1) var rawShadowInTex : texture_2d<f32>;
@group(0) @binding(2) var blurShadowOutTex : texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uB.outW || gid.y >= uB.outH) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let center = textureLoad(rawShadowInTex, c, 0);
  if (center.a <= 0.00001) {
    textureStore(blurShadowOutTex, c, center);
    return;
  }
  // 连续高斯方差 sigma 随半影宽度 center.b 平滑递增：接触影(0) sigma=0.45 锁死锐利，宽半影(1) sigma=2.15 顺滑覆盖 ±3px（0 整数步长量化闪烁！）
  let pen = center.b;
  let sigma = mix(0.45, 2.15, pen);
  let inv2Sig2 = 0.5 / (sigma * sigma);
  var sum = center.r;
  var wSum : f32 = 1.0;
  let maxC = vec2<i32>(i32(uB.outW) - 1, i32(uB.outH) - 1);
  let dir = vec2<i32>(uB.dirX, uB.dirY);

  for (var step : i32 = 1; step <= 3; step = step + 1) {
    let off = dir * step;
    let sf = f32(step);
    let gw = exp(-sf * sf * inv2Sig2);
    let sP = textureLoad(rawShadowInTex, clamp(c + off, vec2<i32>(0), maxC), 0);
    let sN = textureLoad(rawShadowInTex, clamp(c - off, vec2<i32>(0), maxC), 0);
    let wP = exp(-abs(sP.a - center.a) * 260.0) * gw;
    let wN = exp(-abs(sN.a - center.a) * 260.0) * gw;
    sum += sP.r * wP + sN.r * wN;
    wSum += wP + wN;
  }
  textureStore(blurShadowOutTex, c, vec4<f32>(sum / max(wSum, 0.001), center.g, center.b, center.a));
}
`;

/** 创建独立可开关屏幕阴影图 Pass（CSM/PCSS/方案A 3-Tap旋转左L + AO接触阴影单趟合流 + 分离式 H+V 深度保边双边滤波，零泄漏释放）。 */
export function createWebGpuScreenSpaceShadowPass({
  device, csmArrayView, shadowCmpSampler,
  enabled = true, halfRes = false, bilateralBlur = true, maxPenumbraTexels = 6.0,
} = {}) {
  const rawPipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE }), entryPoint: 'main' },
  });
  const blurPipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_VM_SCREEN_SPACE_SHADOW_BILATERAL_COMPUTE }), entryPoint: 'main' },
  });

  const uniGpu = device.createBuffer({ size: 384, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const blurUniH = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const blurUniV = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uniBuf = new ArrayBuffer(384), uF32 = new Float32Array(uniBuf), uU32 = new Uint32Array(uniBuf);

  const whiteTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: whiteTex }, new Uint8Array([255, 0, 0, 0]), { bytesPerRow: 4 }, [1, 1, 1]);
  const whiteView = whiteTex.createView();
  const transFbTex = device.createTexture({ size: [1, 1, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: transFbTex }, new Uint8Array([255]), { bytesPerRow: 1 }, [1, 1, 1]);
  const transFbView = transFbTex.createView();
  const transLinSampler = typeof device.createSampler === 'function' ? device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' }) : shadowCmpSampler;

  let curW = 0, curH = 0, rawTex = null, rawView = null, tmpTex = null, tmpView = null, outTex = null, outView = null;
  let rawBg = null, blurBgH = null, blurBgV = null, lastDepth = null, lastMinMip = null, lastAo = null, lastTrans = null;
  let isEnabled = Boolean(enabled), useHalfRes = Boolean(halfRes), useBilateral = Boolean(bilateralBlur);
  let maxPen = Math.max(1.5, Math.min(12, Number(maxPenumbraTexels) || 6.0));
  let lastView = whiteView, disposed = false;

  function retireTextures(a, b, c) {
    if (!a && !b && !c) return;
    if (typeof device.queue?.onSubmittedWorkDone === 'function') {
      device.queue.onSubmittedWorkDone().then(() => { a?.destroy(); b?.destroy(); c?.destroy(); }, () => { a?.destroy(); b?.destroy(); c?.destroy(); });
    } else {
      a?.destroy(); b?.destroy(); c?.destroy();
    }
  }

  function ensureSize(fullW, fullH, mergedDepthView, csmMinMipView, ssAoContactView, shadowTransView = null) {
    const tw = useHalfRes ? Math.max(1, fullW >> 1) : Math.max(1, fullW);
    const th = useHalfRes ? Math.max(1, fullH >> 1) : Math.max(1, fullH);
    const effTrans = shadowTransView || transFbView;
    if (tw !== curW || th !== curH || !rawTex) {
      retireTextures(rawTex, tmpTex, outTex);
      curW = tw; curH = th; lastDepth = null;
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      rawTex = device.createTexture({ size: [tw, th, 1], format: 'rgba8unorm', usage });
      tmpTex = device.createTexture({ size: [tw, th, 1], format: 'rgba8unorm', usage });
      outTex = device.createTexture({ size: [tw, th, 1], format: 'rgba8unorm', usage });
      rawView = rawTex.createView(); tmpView = tmpTex.createView(); outView = outTex.createView();
      device.queue.writeBuffer(blurUniH, 0, new Int32Array([tw, th, 1, 0]));
      device.queue.writeBuffer(blurUniV, 0, new Int32Array([tw, th, 0, 1]));
      blurBgH = device.createBindGroup({ layout: blurPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: blurUniH } }, { binding: 1, resource: rawView }, { binding: 2, resource: tmpView }] });
      blurBgV = device.createBindGroup({ layout: blurPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: blurUniV } }, { binding: 1, resource: tmpView }, { binding: 2, resource: outView }] });
    }
    if (lastDepth !== mergedDepthView || lastMinMip !== csmMinMipView || lastAo !== ssAoContactView || lastTrans !== effTrans || !rawBg) {
      lastDepth = mergedDepthView; lastMinMip = csmMinMipView; lastAo = ssAoContactView; lastTrans = effTrans;
      rawBg = device.createBindGroup({
        layout: rawPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: mergedDepthView },
          { binding: 2, resource: csmArrayView }, { binding: 3, resource: shadowCmpSampler },
          { binding: 4, resource: csmMinMipView }, { binding: 5, resource: ssAoContactView },
          { binding: 6, resource: rawView }, { binding: 7, resource: effTrans }, { binding: 8, resource: transLinSampler },
        ],
      });
    }
  }

  function encode(encoder, {
    fullW, fullH, invVp16, csmMats, camPos3, sunDir3, splits3, shadowMapSize,
    pcfRadiusTexels = 1.15, penumbraScales3 = [250, 180, 120],
    normalBias3 = [0.06, 0.24, 0.55], zBias3 = [0.0006, 0.0012, 0.0020],
    csmEnabled = true, filterMode = 6, fuseContact = true, transmittanceEnabled = false,
    mergedDepthView, csmMinMipView, ssAoContactView, shadowTransView = null,
  }, tsFrame = null) {
    if (disposed || !isEnabled || !mergedDepthView || !csmMinMipView || !ssAoContactView) { lastView = whiteView; return whiteView; }
    ensureSize(fullW, fullH, mergedDepthView, csmMinMipView, ssAoContactView, shadowTransView);

    uF32.set(invVp16, 0);
    if (csmMats) { uF32.set(csmMats[0], 16); uF32.set(csmMats[1], 32); uF32.set(csmMats[2], 48); }
    uF32[64] = camPos3[0]; uF32[65] = camPos3[1]; uF32[66] = camPos3[2]; uF32[67] = pcfRadiusTexels;
    uF32[68] = sunDir3[0]; uF32[69] = sunDir3[1]; uF32[70] = sunDir3[2]; uF32[71] = maxPen;
    uF32[72] = splits3[0]; uF32[73] = splits3[1]; uF32[74] = splits3[2]; uF32[75] = shadowMapSize;
    uF32[76] = penumbraScales3[0]; uF32[77] = penumbraScales3[1]; uF32[78] = penumbraScales3[2]; uF32[79] = csmEnabled ? 1.0 : 0.0;
    uF32[80] = normalBias3[0]; uF32[81] = normalBias3[1]; uF32[82] = normalBias3[2]; uF32[83] = 0;
    uF32[84] = zBias3[0]; uF32[85] = zBias3[1]; uF32[86] = zBias3[2]; uF32[87] = 0;
    uU32[88] = curW; uU32[89] = curH; uU32[90] = fullW; uU32[91] = fullH;
    uU32[92] = filterMode; uU32[93] = fuseContact ? 1 : 0; uU32[94] = useHalfRes ? 2 : 1; uU32[95] = transmittanceEnabled && shadowTransView ? 1 : 0;
    device.queue.writeBuffer(uniGpu, 0, uniBuf);

    const tsW = tsFrame?.passWrites?.('ss_shadow');
    const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    p1.setPipeline(rawPipe); p1.setBindGroup(0, rawBg);
    p1.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1);
    p1.end();

    // 仅在启用双边滤波且（PCSS / 方案A pcss_fast3 / PCF9 / 半分辨率）时跑 H+V 分离式深度保边滤波，全分辨 Hard/Power3 零冗余直出！
    const doBlur = useBilateral && (useHalfRes || filterMode === 4 || filterMode === 5 || filterMode === 6);
    if (doBlur) {
      const pH = encoder.beginComputePass();
      pH.setPipeline(blurPipe); pH.setBindGroup(0, blurBgH);
      pH.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1);
      pH.end();
      const pV = encoder.beginComputePass();
      pV.setPipeline(blurPipe); pV.setBindGroup(0, blurBgV);
      pV.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1);
      pV.end();
      lastView = outView;
      return outView;
    }
    lastView = rawView;
    return rawView;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    rawTex?.destroy(); tmpTex?.destroy(); outTex?.destroy(); whiteTex.destroy(); transFbTex.destroy(); uniGpu.destroy(); blurUniH.destroy(); blurUniV.destroy();
  }

  return {
    encode,
    setEnabled(flag) { isEnabled = Boolean(flag); if (!isEnabled) lastView = whiteView; },
    setHalfRes(flag) { useHalfRes = Boolean(flag); },
    setBilateralBlur(flag) { useBilateral = Boolean(flag); },
    setMaxPenumbraTexels(v) { maxPen = Math.max(1.5, Math.min(12, Number(v) || 6.0)); },
    get isEnabled() { return isEnabled; },
    get isHalfRes() { return useHalfRes; },
    get isBilateralBlur() { return useBilateral; },
    getOutputView: () => (isEnabled ? lastView : whiteView),
    getWhiteView: () => whiteView,
    dispose,
  };
}

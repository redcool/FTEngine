// WebGpuScreenSpaceGtaoPass.js — 半分辨率 Reversed-Z Horizon GTAO + 零显存增量 Bent Normal 打包 Pass（L5 前置增强，<=420L）。
// 零 Three.js/DOM 依赖、0 额外纹理；输入 HW depth32float + SW swDepthBuf 合并最近深度，输出单张 rgba8unorm：
//   rgb = bentNormal * 0.5 + 0.5 (未遮蔽半球世界平均方向), a = ao (Horizon GTAO × 近距接触微遮蔽)！

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { compileWebGpuModuleWithDiagnostics } from '../ft-shader-compiler/FtLiveShaderRegistry.js';

/** WGSL 通用 GTAO (rgb=bentNormal*0.5+0.5, a=ao) 解包与中性 1×1 纹理自动回退辅助段。 */
export const WGSL_GTAO_BENT_NORMAL_DECODE_HELPER = /* wgsl */ `
fn ftUnpackGtaoAo(aoSample : vec4<f32>) -> f32 {
  return clamp(aoSample.a, 0.0, 1.0);
}
fn ftDecodeGtaoBentNormal(aoSample : vec4<f32>, geomNormal : vec3<f32>, bentStrength : f32) -> vec3<f32> {
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let lenSq = dot(rawBn, rawBn);
  if (bentStrength <= 0.001 || lenSq < 0.05) { return geomNormal; }
  let bn = rawBn * inverseSqrt(lenSq);
  return normalize(mix(geomNormal, bn, clamp(bentStrength, 0.0, 1.0)));
}
`;

/** WebGL2 GLSL 300 es 同源 GTAO Bent Normal + AO 解包辅助段。 */
export const GLSL300_GTAO_BENT_NORMAL_DECODE_HELPER = /* glsl */ `
float ftUnpackGtaoAo(vec4 aoSample) {
  return clamp(aoSample.a, 0.0, 1.0);
}
vec3 ftDecodeGtaoBentNormal(vec4 aoSample, vec3 geomNormal, float bentStrength) {
  vec3 rawBn = aoSample.rgb * 2.0 - vec3(1.0);
  float lenSq = dot(rawBn, rawBn);
  if (bentStrength <= 0.001 || lenSq < 0.05) return geomNormal;
  vec3 bn = rawBn * inversesqrt(lenSq);
  return normalize(mix(geomNormal, bn, clamp(bentStrength, 0.0, 1.0)));
}
`;

/** CPU 同源 Horizon GTAO + Bent Normal 计算与 rgba8unorm (rgb=bentNormal*0.5+0.5, a=ao) 编解码参考核。 */
export function evaluateHorizonGtaoBentNormalCpu({
  normal = [0, 1, 0], tangentRight = [1, 0, 0], tangentDown = [0, 0, 1],
  horizonCos6 = [0, 0, 0, 0, 0, 0], startAngleRad = 0, distFade = 1.0, contactLit = 1.0,
} = {}) {
  const nl = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nl, ny = normal[1] / nl, nz = normal[2] / nl;
  const fade = Math.max(0, Math.min(1, Number(distFade) ?? 1));
  let occ = 0, bx = 0, by = 0, bz = 0;
  for (let i = 0; i < 6; i += 1) {
    const a = startAngleRad + i * 1.0471975511965976, dx = Math.cos(a), dy = Math.sin(a);
    const mc = Math.max(0, Math.min(1, Number(horizonCos6[i]) || 0));
    occ += mc;
    const sx = tangentRight[0] * dx + tangentDown[0] * dy, sy = tangentRight[1] * dx + tangentDown[1] * dy, sz = tangentRight[2] * dx + tangentDown[2] * dy;
    const sl = Math.hypot(sx, sy, sz) || 1;
    bx -= (sx / sl) * mc; by -= (sy / sl) * mc; bz -= (sz / sl) * mc;
  }
  const gtao = Math.max(0.35, Math.min(1.0, 1.0 - (occ / 6.0) * 0.85 * fade));
  const cLit = Math.max(0.38, Math.min(1.0, Number(contactLit) ?? 1));
  const ao = Math.max(0.25, Math.min(1.0, gtao * (1.0 + (cLit - 1.0) * 0.42)));
  const rx = nx + bx * (0.42 * fade), ry = ny + by * (0.42 * fade), rz = nz + bz * (0.42 * fade);
  const rl = Math.hypot(rx, ry, rz) || 1;
  return { ao, gtao, bentNormal: [rx / rl, ry / rl, rz / rl] };
}

export function packGtaoBentNormalRgba8Cpu(bentNormal3, ao) {
  const nl = Math.hypot(bentNormal3?.[0] || 0, bentNormal3?.[1] || 0, bentNormal3?.[2] || 0);
  const enc = (v) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));
  const aByte = Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, Number(ao) ?? 1)) * 255)));
  if (nl < 1e-4) return new Uint8Array([128, 128, 128, aByte]);
  return new Uint8Array([enc(bentNormal3[0] / nl), enc(bentNormal3[1] / nl), enc(bentNormal3[2] / nl), aByte]);
}

export function unpackGtaoBentNormalRgba8Cpu(rgba4, geomNormal3 = [0, 1, 0], bentStrength = 1.0) {
  const ao = Math.max(0, Math.min(1, (Number(rgba4?.[3]) ?? 255) / 255));
  const gl = Math.hypot(geomNormal3[0], geomNormal3[1], geomNormal3[2]) || 1;
  const gx = geomNormal3[0] / gl, gy = geomNormal3[1] / gl, gz = geomNormal3[2] / gl;
  const rx = ((Number(rgba4?.[0]) ?? 128) / 255) * 2 - 1;
  const ry = ((Number(rgba4?.[1]) ?? 128) / 255) * 2 - 1;
  const rz = ((Number(rgba4?.[2]) ?? 128) / 255) * 2 - 1;
  const lenSq = rx * rx + ry * ry + rz * rz;
  const s = Math.max(0, Math.min(1, Number(bentStrength) ?? 1));
  if (s <= 0.001 || lenSq < 0.05) return { ao, bentNormal: [gx, gy, gz] };
  const inv = 1 / Math.sqrt(lenSq);
  const mx = gx * (1 - s) + rx * inv * s, my = gy * (1 - s) + ry * inv * s, mz = gz * (1 - s) + rz * inv * s;
  const ml = Math.hypot(mx, my, mz) || 1;
  return { ao, bentNormal: [mx / ml, my / ml, mz / ml] };
}

export const WGSL_VM_SS_GTAO_CONTACT_COMPUTE = /* wgsl */ `
struct GtaoUniforms {
  viewProj    : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  camPosAndRad: vec4<f32>,  // xyz = camPos, w = aoRadiusMeters
  sunDirAndLen: vec4<f32>,  // xyz = sunDir, w = contactShadowMaxDistMeters
  dimsAndFlags: vec4<u32>,  // x = halfW, y = halfH, z = fullW, w = fullH
};

@group(0) @binding(0) var<uniform> uG : GtaoUniforms;
@group(0) @binding(1) var hwDepthTex : texture_depth_2d;
@group(0) @binding(2) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(3) var rawOutTex : texture_storage_2d<rgba8unorm, write>;

fn loadMergedDepth(fullCoord : vec2<i32>) -> f32 {
  let fx = clamp(fullCoord.x, 0, i32(uG.dimsAndFlags.z) - 1);
  let fy = clamp(fullCoord.y, 0, i32(uG.dimsAndFlags.w) - 1);
  let hwD = textureLoad(hwDepthTex, vec2<i32>(fx, fy), 0);
  let swIdx = u32(fy) * uG.dimsAndFlags.z + u32(fx);
  let swD = select(0.0, bitcast<f32>(swDepthBuf[swIdx]), swIdx < arrayLength(&swDepthBuf));
  return max(hwD, swD);
}

fn reconstructWorldPos(uv : vec2<f32>, revZ : f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - 2.0 * revZ, 1.0);
  let w4 = uG.invViewProj * ndc;
  return w4.xyz / select(select(-1e-6, 1e-6, w4.w >= 0.0), w4.w, abs(w4.w) > 1e-6);
}

fn hash12(p : vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uG.dimsAndFlags.x || gid.y >= uG.dimsAndFlags.y) { return; }
  let fullRes = vec2<f32>(f32(uG.dimsAndFlags.z), f32(uG.dimsAndFlags.w));
  let fc = vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u));
  let uv = (vec2<f32>(f32(fc.x) + 0.5, f32(fc.y) + 0.5)) / fullRes;
  let dC = loadMergedDepth(fc);
  if (dC <= 0.00001) {
    textureStore(rawOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(0.5, 0.5, 0.5, 1.0));
    return;
  }

  let wpC = reconstructWorldPos(uv, dC);
  let camDist = max(0.25, length(wpC - uG.camPosAndRad.xyz));
  let dR = loadMergedDepth(fc + vec2<i32>(2, 0));
  let dL = loadMergedDepth(fc - vec2<i32>(2, 0));
  let dU = loadMergedDepth(fc - vec2<i32>(0, 2));
  let dD = loadMergedDepth(fc + vec2<i32>(0, 2));
  let pxStep = vec2<f32>(2.0) / fullRes;
  let wpX = select(
    reconstructWorldPos(uv - vec2<f32>(pxStep.x, 0.0), dL) - wpC,
    wpC - reconstructWorldPos(uv + vec2<f32>(pxStep.x, 0.0), dR),
    abs(dR - dC) <= abs(dL - dC)
  );
  let wpY = select(
    reconstructWorldPos(uv - vec2<f32>(0.0, pxStep.y), dU) - wpC,
    wpC - reconstructWorldPos(uv + vec2<f32>(0.0, pxStep.y), dD),
    abs(dD - dC) <= abs(dU - dC)
  );
  let nRaw = cross(wpY, wpX);
  let nLen = length(nRaw);
  let rayDelta = reconstructWorldPos(uv, min(1.0, dC + 0.02)) - reconstructWorldPos(uv, max(0.0, dC - 0.02));
  let V = select(normalize(uG.camPosAndRad.xyz - wpC), normalize(rayDelta), length(rayDelta) > 1e-5);
  var N = select(V, nRaw / max(nLen, 1e-6), nLen > 1e-6);
  if (dot(N, V) < 0.0) { N = -N; }

  let upFallback = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(N.y) > 0.92);
  let rawRight = -wpX - N * dot(N, -wpX);
  let tRight = select(normalize(cross(upFallback, N)), rawRight / max(length(rawRight), 1e-6), length(rawRight) > 1e-6);
  let orthoDown = cross(N, tRight);
  let rawDown = -wpY - N * dot(N, -wpY);
  let tDown = select(orthoDown, -orthoDown, length(rawDown) > 1e-6 && dot(orthoDown, rawDown) < 0.0);

  // 1. 6-方向 × 2-步 Horizon GTAO + 顺手累算未遮蔽半球平均方向 Bent Normal（6 对称方向在平坦面严格抵消，0 旋转哈希噪点）
  let radM = max(0.25, uG.camPosAndRad.w);
  let pxRad = clamp((radM * fullRes.y * 0.42) / camDist, 3.0, 38.0);
  let ang0 = hash12(vec2<f32>(f32(gid.x), f32(gid.y))) * 6.2831853;
  var occ : f32 = 0.0;
  var bentLateral = vec3<f32>(0.0);
  for (var i : u32 = 0u; i < 6u; i = i + 1u) {
    let a = ang0 + f32(i) * 1.04719755;
    let dir2 = vec2<f32>(cos(a), sin(a));
    var maxCos : f32 = 0.0;
    for (var st : u32 = 1u; st <= 2u; st = st + 1u) {
      let offPx = dir2 * (pxRad * f32(st) * 0.5);
      let sCoord = fc + vec2<i32>(i32(round(offPx.x)), i32(round(offPx.y)));
      let sUv = (vec2<f32>(f32(sCoord.x) + 0.5, f32(sCoord.y) + 0.5)) / fullRes;
      if (sUv.x < 0.005 || sUv.x > 0.995 || sUv.y < 0.005 || sUv.y > 0.995) { continue; }
      let dS = loadMergedDepth(sCoord);
      if (dS <= 0.00001) { continue; }
      let diff = reconstructWorldPos(sUv, dS) - wpC;
      let dist = length(diff);
      if (dist > 0.01 && dist < radM * 1.65) {
        let horizon = max(0.0, dot(diff / dist, N) - 0.14);
        let falloff = clamp(1.0 - (dist / (radM * 1.65)), 0.0, 1.0);
        maxCos = max(maxCos, horizon * falloff);
      }
    }
    occ += maxCos;
    let latVec = tRight * dir2.x + tDown * dir2.y;
    bentLateral -= (latVec / max(length(latVec), 1e-6)) * maxCos;
  }
  let edgeFade = smoothstep(0.0, 0.045, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  let distFade = (1.0 - smoothstep(45.0, 140.0, camDist)) * edgeFade;
  let gtao = clamp(1.0 - (occ / 6.0) * 0.85 * distFade, 0.35, 1.0);
  let bRaw = N + bentLateral * (0.42 * distFade);
  let bentNormal = bRaw / max(length(bRaw), 1e-6);

  // 2. 4-Step 屏幕空间接触微遮蔽合入 ao 通道（rgb = bentNormal * 0.5 + 0.5, a = ao，严格 0 额外纹理！）
  let sunDir = normalize(uG.sunDirAndLen.xyz);
  let maxStepM = min(uG.sunDirAndLen.w, max(0.18, camDist * 0.045));
  var contactLit : f32 = 1.0;
  if (camDist < 75.0 && dot(N, sunDir) > 0.05 && edgeFade > 0.01) {
    let jitter = 0.5 + 0.5 * hash12(vec2<f32>(f32(gid.y) + 7.1, f32(gid.x) + 3.7));
    for (var s : u32 = 1u; s <= 4u; s = s + 1u) {
      let t = (f32(s) - 0.5 + jitter * 0.35) * (maxStepM * 0.25);
      let sampleWp = wpC + N * (0.015 + camDist * 0.0012) + sunDir * t;
      let clip = uG.viewProj * vec4<f32>(sampleWp, 1.0);
      if (clip.w <= 0.05) { break; }
      let suv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
      if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) { break; }
      let rayRevZ = clamp((clip.w - clip.z) * 0.5 / clip.w, 0.0, 1.0);
      let sc = vec2<i32>(i32(suv.x * fullRes.x), i32(suv.y * fullRes.y));
      let hitRevZ = loadMergedDepth(sc);
      if (hitRevZ > rayRevZ) {
        let hitWp = reconstructWorldPos(suv, hitRevZ);
        let thick = length(hitWp - sampleWp);
        if (thick > 0.012 && thick < maxStepM * 1.15) {
          let fade = 1.0 - smoothstep(0.55, 1.0, f32(s) * 0.25);
          contactLit = min(contactLit, mix(1.0, 0.38, fade * (1.0 - smoothstep(35.0, 75.0, camDist)) * edgeFade));
          break;
        }
      }
    }
  }
  let ao = clamp(gtao * mix(1.0, contactLit, 0.42), 0.25, 1.0);
  textureStore(rawOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(bentNormal * 0.5 + vec3<f32>(0.5), ao));
}
`;

export const WGSL_VM_SS_GTAO_BLUR_COMPUTE = /* wgsl */ `
struct BlurParams { halfW : u32, halfH : u32, fullW : u32, fullH : u32, };
@group(0) @binding(0) var<uniform> uB : BlurParams;
@group(0) @binding(1) var rawInTex : texture_2d<f32>;
@group(0) @binding(2) var blurOutTex : texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(3) var hwDepthTex : texture_depth_2d;

fn loadBlurDepth(hc : vec2<i32>) -> f32 {
  let fx = clamp(hc.x * 2, 0, max(0, i32(uB.fullW) - 1));
  let fy = clamp(hc.y * 2, 0, max(0, i32(uB.fullH) - 1));
  return textureLoad(hwDepthTex, vec2<i32>(fx, fy), 0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= uB.halfW || gid.y >= uB.halfH) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let center = textureLoad(rawInTex, c, 0);
  let bnC = center.rgb * 2.0 - vec3<f32>(1.0);
  let lenSqC = dot(bnC, bnC);
  if (lenSqC < 0.05) {
    textureStore(blurOutTex, c, vec4<f32>(0.5, 0.5, 0.5, center.a));
    return;
  }
  let dC = loadBlurDepth(c);
  let nC = bnC * inverseSqrt(lenSqC);
  var sumBn = nC * 2.0;
  var sumAo = center.a * 2.0;
  var wSum : f32 = 2.0;
  for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
      if (dx == 0 && dy == 0) { continue; }
      let sc = vec2<i32>(clamp(c.x + dx, 0, i32(uB.halfW) - 1), clamp(c.y + dy, 0, i32(uB.halfH) - 1));
      let s = textureLoad(rawInTex, sc, 0);
      let bnS = s.rgb * 2.0 - vec3<f32>(1.0);
      let ls = dot(bnS, bnS);
      if (ls < 0.05) { continue; }
      let nS = bnS * inverseSqrt(ls);
      let dS = loadBlurDepth(sc);
      let relD = abs(dS - dC) / max(max(dC, dS), 0.0005);
      let w = exp(-relD * 28.0) * pow(max(0.05, dot(nC, nS)), 2.0);
      sumBn += nS * w;
      sumAo += s.a * w;
      wSum += w;
    }
  }
  let outBn = select(nC, normalize(sumBn), dot(sumBn, sumBn) > 1e-6);
  textureStore(blurOutTex, c, vec4<f32>(outBn * 0.5 + vec3<f32>(0.5), clamp(sumAo / max(wSum, 0.001), 0.0, 1.0)));
}
`;

/** 创建半分辨率 GTAO + Bent Normal 独立 RenderGraph 零件（rgb=bentNormal*0.5+0.5, a=ao，直连 lighting-gi.json 热更）。 */
export function createWebGpuScreenSpaceGtaoPass({
  device, configRegistry = null, aoRadiusMeters = undefined, contactShadowMaxDist = undefined,
  bentNormalEnabled = undefined, bentNormalStrength = undefined,
} = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const initGtao = reg?.getDomain?.('lighting-gi')?.gtao;
  let curAoRadius = Math.max(0.25, Math.min(4.0, Number(aoRadiusMeters ?? initGtao?.aoRadiusMeters) || 1.15));
  let curContactDist = Math.max(0.1, Math.min(2.0, Number(contactShadowMaxDist ?? initGtao?.contactShadowMaxDist) || 0.55));
  let curBentEnabled = Boolean(bentNormalEnabled ?? initGtao?.bentNormalEnabled ?? true);
  let curBentStrength = Math.max(0, Math.min(1.0, Number(bentNormalStrength ?? initGtao?.bentNormalStrength ?? 1.0)));

  let rawPipe = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VM_SS_GTAO_CONTACT_COMPUTE }), entryPoint: 'main' },
  });
  const blurPipe = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_VM_SS_GTAO_BLUR_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const blurUniGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uBuf = new ArrayBuffer(176), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);

  // 1×1 中性回退纹理：[128,128,128,255] => a=1.0 (AO=1.0)，rgb 解码长度 <0.05 自动回退原始几何法线！
  const whiteTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: whiteTex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
  const whiteView = whiteTex.createView();

  let curW = 0, curH = 0, rawTex = null, rawView = null, outTex = null, outView = null;
  let rawBg = null, blurBg = null, lastDepth = null, lastSw = null;
  let enabled = true, disposed = false;

  const unsubConfig = reg?.onChange ? reg.onChange(({ domain, values }) => {
    if (disposed || domain !== 'lighting-gi' || !values?.gtao) return;
    curAoRadius = Math.max(0.25, Math.min(4.0, Number(values.gtao.aoRadiusMeters) || curAoRadius));
    curContactDist = Math.max(0.1, Math.min(2.0, Number(values.gtao.contactShadowMaxDist) || curContactDist));
    if (values.gtao.bentNormalEnabled !== undefined) curBentEnabled = Boolean(values.gtao.bentNormalEnabled);
    if (values.gtao.bentNormalStrength !== undefined && Number.isFinite(Number(values.gtao.bentNormalStrength))) {
      curBentStrength = Math.max(0, Math.min(1.0, Number(values.gtao.bentNormalStrength)));
    }
  }) : () => {};

  function ensureSize(fullW, fullH, hwDepthView, swDepthBuf) {
    const hw = Math.max(1, fullW >> 1), hh = Math.max(1, fullH >> 1);
    if (hw !== curW || hh !== curH || !rawTex) {
      rawTex?.destroy(); outTex?.destroy();
      curW = hw; curH = hh; lastDepth = null; lastSw = null;
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      rawTex = device.createTexture({ size: [hw, hh, 1], format: 'rgba8unorm', usage });
      outTex = device.createTexture({ size: [hw, hh, 1], format: 'rgba8unorm', usage });
      rawView = rawTex.createView(); outView = outTex.createView();
      device.queue.writeBuffer(blurUniGpu, 0, new Uint32Array([hw, hh, fullW, fullH]));
    }
    if (lastDepth !== hwDepthView || lastSw !== swDepthBuf || !rawBg || !blurBg) {
      lastDepth = hwDepthView; lastSw = swDepthBuf;
      rawBg = device.createBindGroup({
        layout: rawPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } },
          { binding: 1, resource: hwDepthView },
          { binding: 2, resource: { buffer: swDepthBuf } },
          { binding: 3, resource: rawView },
        ],
      });
      blurBg = device.createBindGroup({
        layout: blurPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: blurUniGpu } },
          { binding: 1, resource: rawView },
          { binding: 2, resource: outView },
          { binding: 3, resource: hwDepthView },
        ],
      });
    }
  }

  function encode(encoder, { fullW, fullH, vp16, invVp16, camPos3, sunDir3, hwDepthView, swDepthBuf }, tsFrame = null) {
    if (disposed || !enabled || !hwDepthView || !swDepthBuf) return whiteView;
    ensureSize(fullW, fullH, hwDepthView, swDepthBuf);
    uF32.set(vp16, 0);
    uF32.set(invVp16, 16);
    uF32[32] = camPos3[0]; uF32[33] = camPos3[1]; uF32[34] = camPos3[2]; uF32[35] = curAoRadius;
    uF32[36] = sunDir3[0]; uF32[37] = sunDir3[1]; uF32[38] = sunDir3[2]; uF32[39] = curContactDist;
    uU32[40] = curW; uU32[41] = curH; uU32[42] = fullW; uU32[43] = fullH;
    device.queue.writeBuffer(uniformGpu, 0, uBuf);
    const tsW = tsFrame?.passWrites?.('ss_gtao');
    const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    p1.setPipeline(rawPipe); p1.setBindGroup(0, rawBg); p1.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1); p1.end();
    const p2 = encoder.beginComputePass();
    p2.setPipeline(blurPipe); p2.setBindGroup(0, blurBg); p2.dispatchWorkgroups(Math.ceil(curW / 8), Math.ceil(curH / 8), 1); p2.end();
    return outView;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubConfig();
    rawTex?.destroy(); outTex?.destroy(); whiteTex.destroy(); uniformGpu.destroy(); blurUniGpu.destroy();
  }

  async function recompileShader(code) {
    if (disposed) return { ok: false, compileMs: 0, diagnostics: [] };
    const res = await compileWebGpuModuleWithDiagnostics(device, code);
    if (!res.ok) return { ok: false, compileMs: res.compileMs, diagnostics: res.diagnostics };
    try {
      rawPipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: res.module, entryPoint: 'main' } });
      rawBg = null;
      return { ok: true, compileMs: res.compileMs, diagnostics: res.diagnostics };
    } catch (err) {
      return { ok: false, compileMs: res.compileMs, diagnostics: [{ type: 'error', lineNum: 1, linePos: 1, message: err?.message || String(err) }] };
    }
  }

  return {
    encode,
    recompileShader,
    getShaderSource: () => WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
    setEnabled(flag) { enabled = Boolean(flag); },
    setBentNormalEnabled(flag) { curBentEnabled = Boolean(flag); return curBentEnabled; },
    setBentNormalStrength(v) { if (Number.isFinite(Number(v))) curBentStrength = Math.max(0, Math.min(1.0, Number(v))); return curBentStrength; },
    getEffectiveBentNormalStrength: () => (enabled && curBentEnabled ? curBentStrength : 0.0),
    setParams({ aoRadiusMeters: r, contactShadowMaxDist: d, bentNormalEnabled: bOn, bentNormalStrength: bStr } = {}) {
      if (Number.isFinite(r)) curAoRadius = Math.max(0.25, Math.min(4.0, r));
      if (Number.isFinite(d)) curContactDist = Math.max(0.1, Math.min(2.0, d));
      if (bOn !== undefined) curBentEnabled = Boolean(bOn);
      if (Number.isFinite(bStr)) curBentStrength = Math.max(0, Math.min(1.0, bStr));
    },
    getStats: () => ({ enabled, aoRadiusMeters: curAoRadius, contactShadowMaxDist: curContactDist, bentNormalEnabled: curBentEnabled, bentNormalStrength: curBentStrength, channelPacking: 'rgb=bentNormal*0.5+0.5,a=ao' }),
    get isEnabled() { return enabled; },
    get isBentNormalEnabled() { return curBentEnabled; },
    getOutputView: () => (enabled && outView ? outView : whiteView),
    getWhiteView: () => whiteView,
    dispose,
  };
}

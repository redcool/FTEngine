// MicroLumenCompositePass.js — 决策 #141 高端第 4 档「微 Lumen」轻融合 GI Pass（近场 1-Bounce ColorMip + 屏外/远场零条带 Clipmap DDGI，L0 · <=240L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、零 Surface Cache 负担；稳态 0 BindGroup 重建，总开销压在 ~0.6~0.8ms！

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { DEFAULT_DDGI_CASCADES, WGSL_CLIPMAP_DDGI_SAMPLE_HELPER } from './ClipmapDdgiSystem.js';
import { WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER } from './ColorMipmapGiShaders.js';

function smoothstepCpu(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** CPU 同源「微 Lumen」近场 1-Bounce ColorMip × 屏外/远场 Clipmap DDGI 连续轻融合参考求值器。 */
export function evaluateMicroLumenFusionCpu({
  coneRgb = [0, 0, 0],
  hitConfidence = 1.0,
  camDist = 10.0,
  nearDistanceMeters = 32.0,
  farBlendSpanMeters = 24.0,
  firstGain = 0.22,
  ddgiRgb = [0, 0, 0],
  ddgiCoverage = 1.0,
  ddgiIntensity = 0.48,
  ddgiFallbackWeight = 0.92,
  gtao = 1.0,
  aoModulation = 0.72,
  maxBounceLum = 1.8,
} = {}) {
  const nearD = Math.max(1.0, Number(nearDistanceMeters) || 32.0);
  const spanD = Math.max(1.0, Number(farBlendSpanMeters) || 24.0);
  const nearFieldFactor = 1.0 - smoothstepCpu(nearD, nearD + spanD, Math.max(0, Number(camDist) || 0));
  const hitConf = Math.max(0, Math.min(1, Number(hitConfidence) ?? 1));
  const localWeight = Math.max(0, Math.min(1, hitConf * nearFieldFactor));
  const ddgiWeight = 1.0 - localWeight;
  const g1 = Math.max(0, Math.min(0.35, Number(firstGain) ?? 0.22));
  const lumCap = Math.max(0.25, Number(maxBounceLum) || 1.8);
  const aoFactor = (1.0 - Math.max(0, Math.min(1, Number(aoModulation) ?? 0.72)))
    + Math.max(0, Math.min(1, Number(aoModulation) ?? 0.72)) * Math.max(0, Math.min(1, Number(gtao) ?? 1));
  const ddgiScale = Math.max(0, Math.min(1, Number(ddgiCoverage) ?? 1))
    * Math.max(0, Number(ddgiIntensity) ?? 0.48) * 0.28 * Math.max(0, Number(ddgiFallbackWeight) ?? 0.92);
  const rgb = [0, 1, 2].map((i) => {
    const nearB = Math.max(0, Number(coneRgb[i]) || 0) * g1;
    const farB = Math.max(0, Number(ddgiRgb[i]) || 0) * ddgiScale;
    return Math.min(lumCap, (nearB * localWeight + farB * ddgiWeight) * aoFactor);
  });
  return { rgb, localWeight, ddgiWeight, nearFieldFactor };
}

export const WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE = /* wgsl */ `
struct MicroLumenUniforms {
  invViewProj   : mat4x4<f32>,
  viewProj      : mat4x4<f32>,
  dimsAndGains  : vec4<f32>, // x=width, y=height, z=firstGain, w=maxBounceLum
  camAndDdgi    : vec4<f32>, // xyz=camPos, w=ddgiIntensity
  blendParams   : vec4<f32>, // x=nearDistM, y=farBlendSpanM, z=ddgiFallbackWeight, w=aoModulation
  bentAndPad    : vec4<f32>, // x=bentNormalStrength, y=0, z=0, w=0
  c0OrigSpace   : vec4<f32>,
  c1OrigSpace   : vec4<f32>,
  c2OrigSpace   : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uMl : MicroLumenUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var colorPyramidTex : texture_2d<f32>;
@group(0) @binding(4) var pyrSamp : sampler;
@group(0) @binding(5) var ddgiIrrTex : texture_2d_array<f32>;
@group(0) @binding(6) var ddgiDepthTex : texture_2d_array<f32>;
@group(0) @binding(7) var atlasSamp : sampler;
@group(0) @binding(8) var ssAoTex : texture_2d<f32>;
@group(0) @binding(9) var hdrDstOut : texture_storage_2d<rgba16float, write>;

${WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER}
${WGSL_CLIPMAP_DDGI_SAMPLE_HELPER}

fn mlWorldPosUv(uv : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uMl.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uMl.dimsAndGains.x);
  let hI = i32(uMl.dimsAndGains.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  if (dC <= 0.00001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }
  let dims = vec2<f32>(f32(wI), f32(hI));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let wpC = mlWorldPosUv(uv, dC);
  let pxR = vec2<i32>(min(wI - 1, px.x + 1), px.y);
  let pxL = vec2<i32>(max(0, px.x - 1), px.y);
  let pxU = vec2<i32>(px.x, max(0, px.y - 1));
  let pxD = vec2<i32>(px.x, min(hI - 1, px.y + 1));
  let dR = max(0.00001, textureLoad(mergedDepthTex, pxR, 0).r);
  let dL = max(0.00001, textureLoad(mergedDepthTex, pxL, 0).r);
  let dU = max(0.00001, textureLoad(mergedDepthTex, pxU, 0).r);
  let dD = max(0.00001, textureLoad(mergedDepthTex, pxD, 0).r);
  let dxVec = select(wpC - mlWorldPosUv((vec2<f32>(pxL) + 0.5) / dims, dL), mlWorldPosUv((vec2<f32>(pxR) + 0.5) / dims, dR) - wpC, abs(dR - dC) <= abs(dC - dL));
  let dyVec = select(wpC - mlWorldPosUv((vec2<f32>(pxD) + 0.5) / dims, dD), mlWorldPosUv((vec2<f32>(pxU) + 0.5) / dims, dU) - wpC, abs(dU - dC) <= abs(dC - dD));
  let nRaw = cross(dxVec, dyVec);
  let toCam = uMl.camAndDdgi.xyz - wpC;
  let camDist = length(toCam);
  let vDir = toCam / max(camDist, 1e-4);
  var n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  if (dot(n, vDir) < 0.0) { n = -n; }

  let aoDim = vec2<i32>(textureDimensions(ssAoTex));
  let aoPx = clamp(vec2<i32>(uv * vec2<f32>(f32(aoDim.x), f32(aoDim.y))), vec2<i32>(0), aoDim - vec2<i32>(1));
  let aoSample = textureLoad(ssAoTex, aoPx, 0);
  let gtao = clamp(aoSample.a, 0.0, 1.0);
  let rawBn = aoSample.rgb * 2.0 - vec3<f32>(1.0);
  let bnLenSq = dot(rawBn, rawBn);
  let giDir = select(n, normalize(mix(n, rawBn * inverseSqrt(max(bnLenSq, 1e-4)), clamp(uMl.bentAndPad.x, 0.0, 1.0))), bnLenSq >= 0.05 && uMl.bentAndPad.x > 0.001);

  let nearFactor = 1.0 - smoothstep(uMl.blendParams.x, uMl.blendParams.x + max(1.0, uMl.blendParams.y), camDist);
  var nearBounce = vec3<f32>(0.0);
  var localWeight : f32 = 0.0;
  if (nearFactor > 0.005 && uMl.dimsAndGains.z > 0.0005) {
    let cone = ftSampleColorPyramid1BounceConeWithHit(
      colorPyramidTex, pyrSamp, mergedDepthTex, uMl.viewProj,
      wpC, giDir, uMl.camAndDdgi.xyz, uv, dC, uMl.dimsAndGains.w
    );
    localWeight = clamp(cone.a * nearFactor, 0.0, 1.0);
    nearBounce = max(cone.rgb, vec3<f32>(0.0)) * clamp(uMl.dimsAndGains.z, 0.0, 0.35);
  }
  var farDdgiBounce = vec3<f32>(0.0);
  if (localWeight < 0.995 && uMl.camAndDdgi.w > 0.001 && uMl.blendParams.z > 0.001) {
    let ddgi = ftSampleClipmapDdgi3Cascades(
      ddgiIrrTex, ddgiDepthTex, atlasSamp, wpC, giDir, vDir,
      uMl.c0OrigSpace, uMl.c1OrigSpace, uMl.c2OrigSpace, vec3<i32>(8, 4, 8)
    );
    farDdgiBounce = max(ddgi.rgb, vec3<f32>(0.0)) * (ddgi.a * uMl.camAndDdgi.w * 0.28 * uMl.blendParams.z);
  }
  let aoFactor = mix(1.0 - clamp(uMl.blendParams.w, 0.0, 1.0), 1.0, gtao);
  let fused = min((nearBounce * localWeight + farDdgiBounce * (1.0 - localWeight)) * aoFactor, vec3<f32>(max(0.25, uMl.dimsAndGains.w)));
  textureStore(hdrDstOut, px, vec4<f32>(baseSample.rgb + fused, baseSample.a));
}
`;

/** 创建「微 Lumen」轻融合 WebGPU Pass（共享 6 级 Soft-Reinhard ColorPyramid + 3 级零条带 Clipmap DDGI，稳态 0 BindGroup 分配）。 */
export function createWebGpuMicroLumenPass({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  colorPyramidPass,
  ddgiSystem,
} = {}) {
  let pipe = null, uniGpu = null, whiteAoTex = null, whiteAoView = null;
  const bgCache = [];
  const uF32 = new Float32Array(60);
  let execCount = 0, bindGroupCreateCount = 0, disposed = false;

  function ensureGpu() {
    if (pipe || !device) return;
    pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_MICRO_LUMEN_COMPOSITE_COMPUTE }), entryPoint: 'main' } });
    uniGpu = device.createBuffer({ size: 240, usage: (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x08) });
    whiteAoTex = device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4) | (globalThis.GPUTextureUsage?.COPY_DST ?? 2) });
    device.queue.writeTexture({ texture: whiteAoTex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
    whiteAoView = whiteAoTex.createView();
  }

  function encode(encoder, { width, height, vp16, invVp16, camPos3, sunDir3, hdrSrcView, mergedDepthView, ssAoContactView = null, hdrDstView, frameTag = -1 }, tsFrame = null) {
    if (disposed || !device || !colorPyramidPass || !ddgiSystem || !hdrSrcView || !mergedDepthView || !hdrDstView || !invVp16 || !camPos3) return false;
    ensureGpu();
    const dom = configRegistry.getDomain('lighting-gi');
    const cm = dom.colorMipmap || {}, ml = dom.microLumen || {}, gt = dom.gtao || {};
    const pyrView = colorPyramidPass.encodeBuild(encoder, { width, height, hdrSrcView, frameTag, maxLumOverride: cm.emissiveMaxIntensity });
    if (!pyrView) return false;
    ddgiSystem.encodeUpdate(encoder, { camPos3, sunDir3 });
    const ddgiSt = ddgiSystem.getStats();

    for (let i = 0; i < 8; i += 1) uF32[i] = invVp16[i];
    for (let r = 0; r < 4; r += 1) { uF32[8 + r] = -2.0 * invVp16[8 + r]; uF32[12 + r] = invVp16[8 + r] + invVp16[12 + r]; }
    if (vp16?.length >= 16) uF32.set(vp16.subarray ? vp16.subarray(0, 16) : vp16.slice(0, 16), 16);
    else { uF32.fill(0, 16, 32); uF32[16] = 1; uF32[21] = 1; uF32[26] = 1; uF32[31] = 1; }
    uF32[32] = width; uF32[33] = height; uF32[34] = cm.gain ?? 0.22; uF32[35] = cm.maxBounceLum ?? 1.8;
    uF32[36] = camPos3[0]; uF32[37] = camPos3[1]; uF32[38] = camPos3[2]; uF32[39] = ddgiSt.giIntensity ?? 0.48;
    uF32[40] = ml.nearDistanceMeters ?? 32.0; uF32[41] = ml.farBlendSpanMeters ?? 24.0; uF32[42] = ml.ddgiFallbackWeight ?? 0.92; uF32[43] = cm.aoModulation ?? 0.72;
    uF32[44] = (gt.bentNormalEnabled !== false) ? (gt.bentNormalStrength ?? 1.0) : 0.0; uF32[45] = 0; uF32[46] = 0; uF32[47] = 0;
    for (let c = 0; c < 3; c += 1) {
      const o = ddgiSt.origins[c] || [0, 0, 0];
      uF32[48 + c * 4] = o[0]; uF32[49 + c * 4] = o[1]; uF32[50 + c * 4] = o[2];
      uF32[51 + c * 4] = ddgiSt.spacings?.[c] ?? DEFAULT_DDGI_CASCADES[c].spacing;
    }
    device.queue.writeBuffer(uniGpu, 0, uF32);

    const effAo = ssAoContactView || whiteAoView;
    const irrV = ddgiSystem.getIrradianceView(), depV = ddgiSystem.getDepthView();
    let bg = null;
    for (let i = 0; i < bgCache.length; i += 1) {
      const c = bgCache[i];
      if (c.s === hdrSrcView && c.d === mergedDepthView && c.p === pyrView && c.ir === irrV && c.dp === depV && c.ao === effAo && c.o === hdrDstView) { bg = c.bg; break; }
    }
    if (!bg) {
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: mergedDepthView }, { binding: 3, resource: pyrView },
          { binding: 4, resource: colorPyramidPass.getSampler() }, { binding: 5, resource: irrV },
          { binding: 6, resource: depV }, { binding: 7, resource: ddgiSystem.atlasSampler },
          { binding: 8, resource: effAo }, { binding: 9, resource: hdrDstView },
        ],
      });
      bindGroupCreateCount += 1;
      if (bgCache.length >= 8) bgCache.shift();
      bgCache.push({ s: hdrSrcView, d: mergedDepthView, p: pyrView, ir: irrV, dp: depV, ao: effAo, o: hdrDstView, bg });
    }
    const tsW = tsFrame?.passWrites?.('color_mip_gi');
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe); pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    execCount += 1;
    return true;
  }

  return {
    encode,
    getStats: () => ({ execCount, bindGroupCreateCount, disposed }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      bgCache.length = 0;
      uniGpu?.destroy(); whiteAoTex?.destroy();
    },
  };
}

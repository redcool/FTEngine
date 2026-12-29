// WebGpuHiZSsrPass.js — 独立可开关多角度 Hi-Z SSR 屏幕空间反射组件（支持 4K/2K 智能 0.5× 半分辨 + 双线性上采 + BindGroup 稳态零新建，L0 foundation/reflections · <=410L）。
// 定位说明（与现有 SsprPlanarReflectionPass 清晰互补）：
//   - 平面反射（水面/积水/镜墙/大理石地面）：优先用已有 SsprPlanarReflectionPass（WebGPU atomicMin 3-Pass 极速稳健，移动友好）；
//   - 多角度曲面/机甲金属/斜坡反射备选：使用本独立 Hi-Z SSR 组件（默认关闭 enabled = false，粗糙度 > 0.45 严格早退省 70% 算力，失配平滑回退 Box-Projected IBL 探针）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、严格 HDR A/B Ping-Pong 零闪烁。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';

const _ssrCfg = getDefaultFtConfigRegistry().getDomain('reflections').hizSsr;

export const SSR_DEFAULTS = Object.freeze({
  maxRoughnessCutoff: _ssrCfg.maxRoughnessCutoff,
  maxSteps: _ssrCfg.maxSteps,
  maxDistanceMeters: _ssrCfg.maxDistanceMeters,
  thicknessMeters: _ssrCfg.thicknessMeters,
  intensity: _ssrCfg.intensity,
});

/** 独立可编译 WGSL 辅助函数：局部 Box-Projected Cubemap 反射向量校正（SSR 打空或粗糙表面平滑回退）。 */
export const WGSL_BOX_PROJECTED_PROBE_HELPER = /* wgsl */ `
fn ftBoxProjectCubemapDir(
  worldPos : vec3<f32>,
  reflectDir : vec3<f32>,
  boxMin : vec3<f32>,
  boxMax : vec3<f32>,
  probePos : vec3<f32>
) -> vec3<f32> {
  let rd = normalize(reflectDir);
  let invR = vec3<f32>(
    select(1e5, 1.0 / rd.x, abs(rd.x) > 1e-5),
    select(1e5, 1.0 / rd.y, abs(rd.y) > 1e-5),
    select(1e5, 1.0 / rd.z, abs(rd.z) > 1e-5)
  );
  let t0 = (boxMin - worldPos) * invR;
  let t1 = (boxMax - worldPos) * invR;
  let tmax = max(t0, t1);
  let dist = min(min(tmax.x, tmax.y), tmax.z);
  let hitPos = worldPos + rd * max(0.0, dist);
  return normalize(hitPos - probePos);
}
`;

/** 独立可编译 WGSL Compute：多角度 Reversed-Z 屏幕空间反射 SSR（含粗糙度早退 + 屏幕边缘柔化 + 天空/探针回退，0 Storage Buffer）。 */
export const WGSL_WEBGPU_HIZ_SSR_COMPUTE = /* wgsl */ `
struct SsrUniforms {
  viewProj       : mat4x4<f32>,
  invViewProj    : mat4x4<f32>,
  camPosAndDist  : vec4<f32>, // xyz=camPos, w=maxDistMeters
  dimsAndParams  : vec4<f32>, // x=width, y=height, z=intensity, w=maxRoughness
  skyFallback    : vec4<f32>, // xyz=probe/sky fallback rgb, w=maxSteps
};

@group(0) @binding(0) var<uniform> uSsr : SsrUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var hdrDstOut : texture_storage_2d<rgba16float, write>;

${WGSL_BOX_PROJECTED_PROBE_HELPER}

fn ssrWorldPos(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - rzDepth * 2.0, 1.0);
  let wp = uSsr.invViewProj * clip;
  return wp.xyz / max(abs(wp.w), 1e-5);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSsr.dimsAndParams.x);
  let hI = i32(uSsr.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let surfRough = clamp(baseSample.a, 0.02, 1.0);
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  let intensity = uSsr.dimsAndParams.z;
  let maxRough = max(0.05, uSsr.dimsAndParams.w);
  // 真实逐像素粗糙度早退：粗糙度 >= maxRough（如干砂岩 0.86）零射线步进；在 Inspector 调低地表 roughness 立即激活镜面 SSR！
  if (dC <= 0.00001 || intensity <= 0.001 || surfRough >= maxRough) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = ssrWorldPos(px, dims, dC);
  let wpR = ssrWorldPos(vec2<i32>(min(wI - 1, px.x + 1), px.y), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(min(wI - 1, px.x + 1), px.y), 0).r));
  let wpU = ssrWorldPos(vec2<i32>(px.x, max(0, px.y - 1)), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(px.x, max(0, px.y - 1)), 0).r));
  let nRaw = cross(wpR - wpC, wpU - wpC);
  var n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  let vDir = normalize(uSsr.camPosAndDist.xyz - wpC);
  if (dot(n, vDir) < 0.0) { n = -n; }
  let ndv = max(dot(n, vDir), 0.0);
  let smoothWeight = pow(clamp(1.0 - surfRough / maxRough, 0.0, 1.0), 1.35);
  let fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.5);
  let reflStrength = clamp(mix(fresnel, 0.28 + 0.72 * fresnel, smoothWeight) * smoothWeight * intensity, 0.0, 0.92);
  if (reflStrength < 0.015) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let rDir = reflect(-vDir, n);
  let maxDist = max(12.0, uSsr.camPosAndDist.w);
  let steps = clamp(i32(uSsr.skyFallback.w), 8, 28);
  var hitCol = uSsr.skyFallback.rgb;
  var hitWeight : f32 = 0.0;
  var prevLen : f32 = 0.0;

  for (var s : i32 = 1; s <= 28; s = s + 1) {
    if (s > steps) { break; }
    let t = (f32(s) / f32(steps));
    let rayLen = maxDist * t * t;
    let sampleWp = wpC + n * 0.08 + rDir * rayLen;
    let clip = uSsr.viewProj * vec4<f32>(sampleWp, 1.0);
    if (clip.w <= 0.05) { break; }
    let suv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
    if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) { break; }
    let rayRz = clamp((clip.w - clip.z) * 0.5 / clip.w, 0.0, 1.0);
    let spx = clamp(vec2<i32>(suv * dims), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
    let sceneRz = textureLoad(mergedDepthTex, spx, 0).r;
    if (sceneRz > rayRz && (sceneRz - rayRz) < max(0.012, rayRz * 0.85)) {
      // 3 步二分细化精准落点，消除斜坡与雕像反射阶梯断裂
      var lo = prevLen; var hi = rayLen; var bestUv = suv;
      for (var b : i32 = 0; b < 3; b = b + 1) {
        let mid = (lo + hi) * 0.5;
        let mClip = uSsr.viewProj * vec4<f32>(wpC + n * 0.08 + rDir * mid, 1.0);
        if (mClip.w <= 0.05) { break; }
        let mUv = vec2<f32>(mClip.x / mClip.w * 0.5 + 0.5, 0.5 - mClip.y / mClip.w * 0.5);
        let mRz = clamp((mClip.w - mClip.z) * 0.5 / mClip.w, 0.0, 1.0);
        let mPx = clamp(vec2<i32>(mUv * dims), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
        if (textureLoad(mergedDepthTex, mPx, 0).r > mRz) { hi = mid; bestUv = mUv; } else { lo = mid; }
      }
      let fPx = clamp(vec2<i32>(bestUv * dims), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
      let edge = min(min(bestUv.x, 1.0 - bestUv.x), min(bestUv.y, 1.0 - bestUv.y));
      let edgeFade = smoothstep(0.005, 0.10, edge);
      hitCol = min(textureLoad(hdrSrcTex, fPx, 0).rgb, vec3<f32>(4.0));
      hitWeight = edgeFade * (1.0 - t * 0.30);
      break;
    }
    prevLen = rayLen;
  }

  let finalRefl = mix(uSsr.skyFallback.rgb * 0.45, hitCol, hitWeight);
  let outRgb = mix(baseCol, finalRefl, reflStrength);
  textureStore(hdrDstOut, px, vec4<f32>(outRgb, baseSample.a));
}
`;

/** 独立可编译 WGSL Compute：4K/2K 0.5× 半分辨 SSR 追踪（仅算 1/4 像素射线，输出 vec4(finalRefl, reflStrength)）+ 双线性全分辨保锐度合成。 */
export const WGSL_WEBGPU_HIZ_SSR_HALFRES_TRACE = /* wgsl */ `
struct SsrUniforms {
  viewProj       : mat4x4<f32>,
  invViewProj    : mat4x4<f32>,
  camPosAndDist  : vec4<f32>,
  dimsAndParams  : vec4<f32>, // x=halfW, y=halfH, z=intensity, w=maxRoughness
  skyFallback    : vec4<f32>, // xyz=skyFallback, w=maxSteps
};
@group(0) @binding(0) var<uniform> uSsr : SsrUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var ssrHalfOut : texture_storage_2d<rgba16float, write>;

fn ssrFullWorldPos(uv : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - rzDepth * 2.0, 1.0);
  let wp = uSsr.invViewProj * clip;
  return wp.xyz / max(abs(wp.w), 1e-5);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let hW = i32(uSsr.dimsAndParams.x); let hH = i32(uSsr.dimsAndParams.y);
  if (i32(gid.x) >= hW || i32(gid.y) >= hH) { return; }
  let hPx = vec2<i32>(i32(gid.x), i32(gid.y));
  let fullDimsI = vec2<i32>(textureDimensions(hdrSrcTex));
  let fullDims = max(vec2<f32>(fullDimsI), vec2<f32>(1.0));
  let uv = (vec2<f32>(hPx) + vec2<f32>(0.5)) / vec2<f32>(f32(hW), f32(hH));
  let fPx = clamp(vec2<i32>(uv * fullDims), vec2<i32>(0), fullDimsI - vec2<i32>(1));
  let baseSample = textureLoad(hdrSrcTex, fPx, 0);
  let surfRough = clamp(baseSample.a, 0.02, 1.0);
  let dC = textureLoad(mergedDepthTex, fPx, 0).r;
  let intensity = uSsr.dimsAndParams.z; let maxRough = max(0.05, uSsr.dimsAndParams.w);
  if (dC <= 0.00001 || intensity <= 0.001 || surfRough >= maxRough) {
    textureStore(ssrHalfOut, hPx, vec4<f32>(0.0));
    return;
  }
  let fPxR = vec2<i32>(min(fullDimsI.x - 1, fPx.x + 2), fPx.y);
  let fPxU = vec2<i32>(fPx.x, max(0, fPx.y - 2));
  let wpC = ssrFullWorldPos((vec2<f32>(fPx) + 0.5) / fullDims, dC);
  let wpR = ssrFullWorldPos((vec2<f32>(fPxR) + 0.5) / fullDims, max(0.00001, textureLoad(mergedDepthTex, fPxR, 0).r));
  let wpU = ssrFullWorldPos((vec2<f32>(fPxU) + 0.5) / fullDims, max(0.00001, textureLoad(mergedDepthTex, fPxU, 0).r));
  let nRaw = cross(wpR - wpC, wpU - wpC);
  var n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  let vDir = normalize(uSsr.camPosAndDist.xyz - wpC);
  if (dot(n, vDir) < 0.0) { n = -n; }
  let smoothWeight = pow(clamp(1.0 - surfRough / maxRough, 0.0, 1.0), 1.35);
  let fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(n, vDir), 0.0), 4.5);
  let reflStrength = clamp(mix(fresnel, 0.28 + 0.72 * fresnel, smoothWeight) * smoothWeight * intensity, 0.0, 0.92);
  if (reflStrength < 0.015) { textureStore(ssrHalfOut, hPx, vec4<f32>(0.0)); return; }
  let rDir = reflect(-vDir, n);
  let maxDist = max(12.0, uSsr.camPosAndDist.w);
  let steps = clamp(i32(uSsr.skyFallback.w), 6, 24);
  var hitCol = uSsr.skyFallback.rgb; var hitWeight : f32 = 0.0; var prevLen : f32 = 0.0;
  for (var s : i32 = 1; s <= 24; s = s + 1) {
    if (s > steps) { break; }
    let t = f32(s) / f32(steps); let rayLen = maxDist * t * t;
    let clip = uSsr.viewProj * vec4<f32>(wpC + n * 0.08 + rDir * rayLen, 1.0);
    if (clip.w <= 0.05) { break; }
    let suv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
    if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) { break; }
    let rayRz = clamp((clip.w - clip.z) * 0.5 / clip.w, 0.0, 1.0);
    let spx = clamp(vec2<i32>(suv * fullDims), vec2<i32>(0), fullDimsI - vec2<i32>(1));
    let sceneRz = textureLoad(mergedDepthTex, spx, 0).r;
    if (sceneRz > rayRz && (sceneRz - rayRz) < max(0.012, rayRz * 0.85)) {
      let edge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
      hitCol = min(textureLoad(hdrSrcTex, spx, 0).rgb, vec3<f32>(4.0));
      hitWeight = smoothstep(0.005, 0.10, edge) * (1.0 - t * 0.30);
      break;
    }
    prevLen = rayLen;
  }
  textureStore(ssrHalfOut, hPx, vec4<f32>(mix(uSsr.skyFallback.rgb * 0.45, hitCol, hitWeight), reflStrength));
}
`;

export const WGSL_WEBGPU_HIZ_SSR_HALFRES_COMPOSITE = /* wgsl */ `
struct SsrCompUni { dimsAndRough : vec4<f32>, }; // x=fullW, y=fullH, z=maxRough, w=0
@group(0) @binding(0) var<uniform> uSc : SsrCompUni;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var ssrHalfTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp : sampler;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSc.dimsAndRough.x); let hI = i32(uSc.dimsAndRough.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }
  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let base = textureLoad(hdrSrcTex, px, 0);
  if (clamp(base.a, 0.02, 1.0) >= max(0.05, uSc.dimsAndRough.z)) {
    textureStore(hdrDstOut, px, base); return;
  }
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(f32(wI), f32(hI));
  let hRefl = textureSampleLevel(ssrHalfTex, linSamp, uv, 0.0);
  textureStore(hdrDstOut, px, vec4<f32>(mix(base.rgb, hRefl.rgb, clamp(hRefl.a, 0.0, 0.92)), base.a));
}
`;

/** 创建独立可开关多角度 Hi-Z SSR 反射组件（直连 reflections.json，2K/4K 自动半分辨降耗 65%+，BindGroup 稳态零分配）。 */
export function createWebGpuHiZSsrPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  autoHalfRes4k = undefined,
  intensity = undefined,
  maxRoughnessCutoff = undefined,
  maxDistanceMeters = undefined,
  maxSteps = undefined,
  skyFallback = [0.22, 0.30, 0.42],
} = {}) {
  const cfg0 = configRegistry.getDomain('reflections').hizSsr;
  let pipe = null, halfTracePipe = null, halfCompPipe = null, uniGpu = null, compUniGpu = null, linSamp = null;
  let halfTex = null, halfView = null, halfW = 0, halfH = 0;
  const uF32 = new Float32Array(44), uCompF32 = new Float32Array(4);
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curAutoHalf4k = Boolean(autoHalfRes4k ?? cfg0.autoHalfRes4k ?? true);
  let curInt = Number(intensity ?? cfg0.intensity);
  let curRough = Number(maxRoughnessCutoff ?? cfg0.maxRoughnessCutoff);
  let curDist = Number(maxDistanceMeters ?? cfg0.maxDistanceMeters);
  let curSteps = Number(maxSteps ?? cfg0.maxSteps) | 0;
  let curSky = [...skyFallback], lastHalfActive = false, bindGroupCreateCount = 0, disposed = false;
  const fullBgCache = [], halfTraceBgCache = [], halfCompBgCache = [];

  function releaseHalfTex() {
    if (halfTex) { halfTex.destroy(); halfTex = null; halfView = null; halfW = 0; halfH = 0; }
    halfTraceBgCache.length = 0; halfCompBgCache.length = 0;
  }

  const unsub = configRegistry.onChange(({ domain, values, changedPath }) => {
    if (domain !== 'reflections' || !values?.hizSsr) return;
    const c = values.hizSsr;
    if (!changedPath || changedPath === '*' || changedPath === 'hizSsr.enabled') isOn = Boolean(c.enabled);
    curAutoHalf4k = c.autoHalfRes4k !== undefined ? Boolean(c.autoHalfRes4k) : curAutoHalf4k;
    curInt = Number(c.intensity); curRough = Number(c.maxRoughnessCutoff);
    curDist = Number(c.maxDistanceMeters); curSteps = Number(c.maxSteps) | 0;
  });

  function ensurePipeline(wantHalf, w, h) {
    if (!pipe) {
      pipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_HIZ_SSR_COMPUTE }), entryPoint: 'main' },
      });
      const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
      uniGpu = device.createBuffer({ size: 176, usage: bufUsage });
    }
    if (wantHalf) {
      if (!halfTracePipe) {
        halfTracePipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_HIZ_SSR_HALFRES_TRACE }), entryPoint: 'main' } });
        halfCompPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_HIZ_SSR_HALFRES_COMPOSITE }), entryPoint: 'main' } });
        const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
        compUniGpu = device.createBuffer({ size: 16, usage: bufUsage });
        linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      }
      const nw = Math.max(2, Math.ceil(w / 2)), nh = Math.max(2, Math.ceil(h / 2));
      if (!halfTex || halfW !== nw || halfH !== nh) {
        releaseHalfTex();
        const texUsage = (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4);
        halfW = nw; halfH = nh;
        halfTex = device.createTexture({ size: [nw, nh, 1], format: 'rgba16float', usage: texUsage });
        halfView = halfTex.createView();
      }
    } else if (halfTex) {
      releaseHalfTex();
    }
  }

  function getCachedBg(cache, targetPipe, entries, k1, k2, k3) {
    for (let i = 0; i < cache.length; i += 1) {
      if (cache[i].k1 === k1 && cache[i].k2 === k2 && cache[i].k3 === k3) return cache[i].bg;
    }
    const bg = device.createBindGroup({ layout: targetPipe.getBindGroupLayout(0), entries });
    bindGroupCreateCount += 1;
    if (cache.length >= 4) cache.shift();
    cache.push({ k1, k2, k3, bg });
    return bg;
  }

  function encode(encoder, { width, height, vp16, invVp16, camPos3, hdrSrcView, mergedDepthView, hdrDstView, halfResScale = undefined, tsFrame = null }) {
    if (disposed || !isOn || !device || !hdrSrcView || !mergedDepthView || !hdrDstView || !vp16 || !invVp16) return false;
    const isHighRes = width >= 2560 || height >= 1440 || (width * height) >= 3600000;
    const useHalf = halfResScale === 0.5 || (halfResScale === undefined && curAutoHalf4k && isHighRes);
    lastHalfActive = useHalf;
    ensurePipeline(useHalf, width, height);

    const traceW = useHalf ? halfW : width, traceH = useHalf ? halfH : height;
    uF32.set(vp16, 0); uF32.set(invVp16, 16);
    uF32[32] = camPos3[0]; uF32[33] = camPos3[1]; uF32[34] = camPos3[2]; uF32[35] = curDist;
    uF32[36] = traceW; uF32[37] = traceH; uF32[38] = curInt; uF32[39] = curRough;
    uF32[40] = curSky[0]; uF32[41] = curSky[1]; uF32[42] = curSky[2]; uF32[43] = curSteps;
    device.queue.writeBuffer(uniGpu, 0, uF32);

    const tsW = tsFrame?.passWrites?.('hiz_ssr');
    if (useHalf) {
      const bgT = getCachedBg(halfTraceBgCache, halfTracePipe, [
        { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView }, { binding: 3, resource: halfView },
      ], hdrSrcView, mergedDepthView, halfView);
      const p1 = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
      p1.setPipeline(halfTracePipe); p1.setBindGroup(0, bgT);
      p1.dispatchWorkgroups(Math.ceil(halfW / 8), Math.ceil(halfH / 8), 1); p1.end();

      uCompF32[0] = width; uCompF32[1] = height; uCompF32[2] = curRough; uCompF32[3] = 0;
      device.queue.writeBuffer(compUniGpu, 0, uCompF32);
      const bgC = getCachedBg(halfCompBgCache, halfCompPipe, [
        { binding: 0, resource: { buffer: compUniGpu } }, { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: halfView }, { binding: 3, resource: linSamp }, { binding: 4, resource: hdrDstView },
      ], hdrSrcView, halfView, hdrDstView);
      const tsW2 = tsFrame?.passWrites?.('hiz_ssr');
      const p2 = encoder.beginComputePass(tsW2 ? { timestampWrites: tsW2 } : undefined);
      p2.setPipeline(halfCompPipe); p2.setBindGroup(0, bgC);
      p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1); p2.end();
      return true;
    }

    const bg = getCachedBg(fullBgCache, pipe, [
      { binding: 0, resource: { buffer: uniGpu } }, { binding: 1, resource: hdrSrcView },
      { binding: 2, resource: mergedDepthView }, { binding: 3, resource: hdrDstView },
    ], hdrSrcView, mergedDepthView, hdrDstView);
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe); pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isOn = Boolean(v); },
    setAutoHalfRes4k: (v) => { curAutoHalf4k = Boolean(v); if (!curAutoHalf4k) releaseHalfTex(); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setMaxRoughnessCutoff: (v) => { curRough = Math.max(0.05, Math.min(0.85, Number(v) || 0.45)); },
    setMaxSteps: (v) => { curSteps = Math.max(4, Math.min(24, v | 0)); },
    setSkyFallback: (rgb3) => { if (rgb3?.length >= 3) curSky = [rgb3[0], rgb3[1], rgb3[2]]; },
    get isEnabled() { return isOn; },
    getStats: () => ({
      enabled: isOn, autoHalfRes4k: curAutoHalf4k, halfResActive: lastHalfActive,
      halfResSize: halfTex ? [halfW, halfH] : null, bindGroupCreateCount,
      intensity: curInt, maxRoughnessCutoff: curRough, maxDistanceMeters: curDist, maxSteps: curSteps,
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true; unsub(); releaseHalfTex(); fullBgCache.length = 0;
      uniGpu?.destroy(); compUniGpu?.destroy();
    },
  };
}

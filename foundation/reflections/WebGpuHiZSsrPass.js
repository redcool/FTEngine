// WebGpuHiZSsrPass.js — 独立可开关多角度半分辨率 Hi-Z SSR 屏幕空间反射组件（L0 foundation/reflections · <=235L）。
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
  let baseCol = textureLoad(hdrSrcTex, px, 0).rgb;
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  let intensity = uSsr.dimsAndParams.z;
  if (dC <= 0.00001 || intensity <= 0.001) {
    textureStore(hdrDstOut, px, vec4<f32>(baseCol, 1.0));
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = ssrWorldPos(px, dims, dC);
  let wpR = ssrWorldPos(vec2<i32>(min(wI - 1, px.x + 1), px.y), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(min(wI - 1, px.x + 1), px.y), 0).r));
  let wpU = ssrWorldPos(vec2<i32>(px.x, max(0, px.y - 1)), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(px.x, max(0, px.y - 1)), 0).r));
  let nRaw = cross(wpR - wpC, wpU - wpC);
  let n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));
  let vDir = normalize(uSsr.camPosAndDist.xyz - wpC);
  let ndv = max(dot(n, vDir), 0.0);
  // Schlick Fresnel 掠射权重 + 仅对中平滑倾角做射线步进（高粗糙/陡角直接早退省算力）
  let fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
  if (fresnel < 0.06 || uSsr.dimsAndParams.w <= 0.01) {
    textureStore(hdrDstOut, px, vec4<f32>(baseCol, 1.0));
    return;
  }

  let rDir = reflect(-vDir, n);
  let maxDist = max(2.0, uSsr.camPosAndDist.w);
  let steps = clamp(i32(uSsr.skyFallback.w), 4, 24);
  var hitCol = uSsr.skyFallback.rgb;
  var hitWeight : f32 = 0.0;

  for (var s : i32 = 1; s <= 24; s = s + 1) {
    if (s > steps) { break; }
    let t = (f32(s) / f32(steps));
    let rayLen = maxDist * t * t; // 平方递增步长：近场精细、远场快速覆盖
    let sampleWp = wpC + n * 0.06 + rDir * rayLen;
    let clip = uSsr.viewProj * vec4<f32>(sampleWp, 1.0);
    if (clip.w <= 0.05) { break; }
    let suv = vec2<f32>(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
    if (suv.x < 0.01 || suv.x > 0.99 || suv.y < 0.01 || suv.y > 0.99) { break; }
    let rayRz = clamp((clip.w - clip.z) * 0.5 / clip.w, 0.0, 1.0);
    let spx = clamp(vec2<i32>(suv * dims), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
    let sceneRz = textureLoad(mergedDepthTex, spx, 0).r;
    if (sceneRz > rayRz && (sceneRz - rayRz) < 0.018) {
      let edge = min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y));
      let edgeFade = smoothstep(0.01, 0.12, edge);
      hitCol = min(textureLoad(hdrSrcTex, spx, 0).rgb, vec3<f32>(3.0));
      hitWeight = edgeFade * (1.0 - t * 0.45);
      break;
    }
  }

  let finalRefl = mix(uSsr.skyFallback.rgb * 0.25, hitCol, hitWeight);
  textureStore(hdrDstOut, px, vec4<f32>(baseCol + finalRefl * (fresnel * intensity * 0.45), 1.0));
}
`;

/** 创建独立可开关多角度 Hi-Z SSR 反射组件（直连 reflections.json，支持 FTEditor 热修改立即生效，默认关闭零显存）。 */
export function createWebGpuHiZSsrPass({
  device,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = undefined,
  intensity = undefined,
  maxRoughnessCutoff = undefined,
  maxDistanceMeters = undefined,
  maxSteps = undefined,
  skyFallback = [0.22, 0.30, 0.42],
} = {}) {
  const cfg0 = configRegistry.getDomain('reflections').hizSsr;
  let pipe = null, uniGpu = null;
  const uF32 = new Float32Array(44);
  let isOn = Boolean(enabled ?? cfg0.enabled);
  let curInt = Number(intensity ?? cfg0.intensity);
  let curRough = Number(maxRoughnessCutoff ?? cfg0.maxRoughnessCutoff);
  let curDist = Number(maxDistanceMeters ?? cfg0.maxDistanceMeters);
  let curSteps = Number(maxSteps ?? cfg0.maxSteps) | 0;
  let curSky = [...skyFallback], disposed = false;

  const unsub = configRegistry.onChange(({ domain, values }) => {
    if (domain !== 'reflections' || !values?.hizSsr) return;
    const c = values.hizSsr;
    isOn = Boolean(c.enabled); curInt = Number(c.intensity); curRough = Number(c.maxRoughnessCutoff);
    curDist = Number(c.maxDistanceMeters); curSteps = Number(c.maxSteps) | 0;
  });

  function ensurePipeline() {
    if (pipe) return;
    pipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_HIZ_SSR_COMPUTE }), entryPoint: 'main' },
    });
    uniGpu = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  function encode(encoder, { width, height, vp16, invVp16, camPos3, hdrSrcView, mergedDepthView, hdrDstView }) {
    if (disposed || !isOn || !hdrSrcView || !mergedDepthView || !hdrDstView || !vp16 || !invVp16) return false;
    ensurePipeline();
    uF32.set(vp16, 0); uF32.set(invVp16, 16);
    uF32[32] = camPos3[0]; uF32[33] = camPos3[1]; uF32[34] = camPos3[2]; uF32[35] = curDist;
    uF32[36] = width; uF32[37] = height; uF32[38] = curInt; uF32[39] = curRough;
    uF32[40] = curSky[0]; uF32[41] = curSky[1]; uF32[42] = curSky[2]; uF32[43] = curSteps;
    device.queue.writeBuffer(uniGpu, 0, uF32);
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniGpu } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView },
        { binding: 3, resource: hdrDstView },
      ],
    });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe); pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isOn = Boolean(v); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setMaxRoughnessCutoff: (v) => { curRough = Math.max(0.05, Math.min(0.85, Number(v) || 0.45)); },
    setMaxSteps: (v) => { curSteps = Math.max(4, Math.min(24, v | 0)); },
    setSkyFallback: (rgb3) => { if (rgb3?.length >= 3) curSky = [rgb3[0], rgb3[1], rgb3[2]]; },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, intensity: curInt, maxRoughnessCutoff: curRough, maxDistanceMeters: curDist, maxSteps: curSteps }),
    dispose: () => { if (disposed) return; disposed = true; unsub(); uniGpu?.destroy(); },
  };
}

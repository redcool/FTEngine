// WebGpuAtmosphereCompositePass.js — 物理大气 192×108 Sky-View LUT 与 80×45×32 3D Froxel 体积雾实景合成 Pass（L0 foundation/atmosphere · <=225L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、4 槽视图键缓存 GPUBindGroup（稳态 0.00/帧）：
//   - 天空像素（IsSkyDepth）：直接采样 Hillaire 2020 非线性仰角 Sky-View LUT 渲染真实日夜天空穹顶与太阳 Mie 光晕；
//   - 几何像素：开启 Froxel 雾时采样 3D Froxel 网格叠加体积散射与透射率（丁达尔光束），LUT-Only 时以近零开销叠加空气透视。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import { buildCoreShaderWgsl, buildSpaceDepthShaderWgsl } from '../ft-shader-compiler/shader-library/index.js';

/** 独立可编译 WGSL Compute：物理大气 Sky-View LUT 天空合成 + 3D Froxel 体积雾实景叠加（0 Storage Buffer）。 */
export const WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE = /* wgsl */ `
${buildCoreShaderWgsl()}
${buildSpaceDepthShaderWgsl()}

struct AtmoCompositeUniforms {
  invViewProj     : mat4x4<f32>,
  camPosAndMaxFog : vec4<f32>, // xyz=camPos, w=maxFogDistMeters
  dimsAndFlags    : vec4<f32>, // x=width, y=height, z=froxelEnabled(0/1), w=blendStrength
  sunDirAndInt    : vec4<f32>, // xyz=sunDir, w=aerialStrength
};

@group(0) @binding(0) var<uniform> uAtmoComp : AtmoCompositeUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var depthTex : texture_2d<f32>;
@group(0) @binding(3) var skyLutTex : texture_2d<f32>;
@group(0) @binding(4) var froxelTex : texture_3d<f32>;
@group(0) @binding(5) var linearSamp : sampler;
@group(0) @binding(6) var hdrDstOut : texture_storage_2d<rgba16float, write>;

fn SampleSkyViewLut(viewDir : vec3<f32>) -> vec3<f32> {
  let d = SafeNormalize(viewDir);
  let az = atan2(d.z, d.x);
  let u = fract(az / TWO_PI + 1.0);
  let elev = asin(clamp(d.y, -1.0, 1.0));
  let s = select(-1.0, 1.0, elev >= 0.0);
  let vSigned = s * sqrt(abs(elev) / (PI * 0.5));
  let v = clamp(vSigned * 0.5 + 0.5, 0.004, 0.996);
  return textureSampleLevel(skyLutTex, linearSamp, vec2<f32>(u, v), 0.0).rgb;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uAtmoComp.dimsAndFlags.x);
  let hI = i32(uAtmoComp.dimsAndFlags.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let dims = vec2<f32>(f32(wI), f32(hI));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let rawD = textureLoad(depthTex, px, 0).r;
  let strength = Saturate(uAtmoComp.dimsAndFlags.w);
  if (strength <= 0.001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let camPos = uAtmoComp.camPosAndMaxFog.xyz;
  let isSky = IsSkyDepth(rawD);
  let probeDepth = select(rawD, 0.001, isSky);
  let worldPos = ComputeWorldSpacePosition(uv, probeDepth, uAtmoComp.invViewProj);
  let toPoint = worldPos - camPos;
  let distM = length(toPoint);
  let viewDir = SafeNormalize(toPoint);
  let skyCol = SampleSkyViewLut(viewDir);

  if (isSky) {
    let outSky = mix(baseCol, skyCol, strength);
    textureStore(hdrDstOut, px, vec4<f32>(ClampHdr(outSky, 64.0), 1.0));
    return;
  }

  let maxFog = max(20.0, uAtmoComp.camPosAndMaxFog.w);
  let distNorm = Saturate(distM / maxFog);
  var outCol = baseCol;
  if (uAtmoComp.dimsAndFlags.z > 0.5) {
    let sliceZ = clamp(pow(distNorm, 0.72), 0.01, 0.99);
    let frox = textureSampleLevel(froxelTex, linearSamp, vec3<f32>(uv.x, uv.y, sliceZ), 0.0);
    let tr = clamp(frox.a, 0.12, 1.0);
    let fogged = baseCol * tr + frox.rgb * (1.0 - tr) * 2.2;
    outCol = mix(baseCol, fogged, strength);
  } else {
    let aerial = Saturate(1.0 - exp(-distM * 0.0016 * max(0.2, uAtmoComp.sunDirAndInt.w))) * 0.62 * strength;
    outCol = mix(baseCol, skyCol, aerial);
  }
  textureStore(hdrDstOut, px, vec4<f32>(ClampHdr(outCol, 64.0), baseSample.a));
}
`;

/** 创建物理大气 Sky LUT + 3D Froxel 体积雾实景合成 Pass（严格惰性分配、0 Storage Buffer、BindGroup 稳态零新建、支持配置热更）。 */
export function createWebGpuAtmosphereCompositePass({
  device = null,
  configRegistry = null,
  enabled = false,
  blendStrength = 1.0,
  aerialStrength = 1.0,
} = {}) {
  const reg = configRegistry || getDefaultFtConfigRegistry();
  const initAtmo = reg?.getDomain?.('atmosphere-post')?.atmosphere;
  let isEnabled = Boolean(enabled);
  let curStrength = Math.max(0, Math.min(1.5, Number(blendStrength) || 1.0));
  let curAerial = Math.max(0, Math.min(3.0, Number(aerialStrength) || 1.0));
  let cfgMaxFogDist = Number(initAtmo?.maxFogDistMeters) || 260;
  let cfgFroxelOn = Boolean(initAtmo?.enableFroxelFog);
  let bindGroupCreateCount = 0;
  let disposed = false;

  let pipe = null, uniBuf = null, linearSamp = null, fallbackFroxelTex = null, fallbackFroxelView = null;
  const bgCache = []; // 4 槽环缓存兼容 HDR A/B Ping-Pong 与双视角预览，稳态 0.00/帧新建
  const uF32 = new Float32Array(28); // mat4(16) + 3*vec4(12) = 28 f32 = 112B

  const unsubConfig = reg?.onChange ? reg.onChange(({ domain, values }) => {
    if (disposed || domain !== 'atmosphere-post' || !values?.atmosphere) return;
    cfgMaxFogDist = Math.max(20, Number(values.atmosphere.maxFogDistMeters) || cfgMaxFogDist);
    cfgFroxelOn = Boolean(values.atmosphere.enableFroxelFog);
  }) : () => {};

  function ensureGpu() {
    if (pipe || !device || disposed) return Boolean(pipe);
    pipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE }), entryPoint: 'main' },
    });
    const bufUsage = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x8);
    const texUsage = (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4) | (globalThis.GPUTextureUsage?.COPY_DST ?? 2);
    uniBuf = device.createBuffer({ size: uF32.byteLength, usage: bufUsage });
    linearSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
    fallbackFroxelTex = device.createTexture({ size: [1, 1, 1], dimension: '3d', format: 'rgba16float', usage: texUsage });
    fallbackFroxelView = fallbackFroxelTex.createView({ dimension: '3d' });
    return true;
  }

  function resolveBindGroup(hdrSrcView, depthView, skyLutView, effFroxelView, hdrDstView) {
    for (let i = 0; i < bgCache.length; i += 1) {
      const e = bgCache[i];
      if (e.s === hdrSrcView && e.d === depthView && e.k === skyLutView && e.f === effFroxelView && e.o === hdrDstView) return e.bg;
    }
    const bg = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniBuf } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: depthView },
        { binding: 3, resource: skyLutView },
        { binding: 4, resource: effFroxelView },
        { binding: 5, resource: linearSamp },
        { binding: 6, resource: hdrDstView },
      ],
    });
    bindGroupCreateCount += 1;
    if (bgCache.length >= 4) bgCache.shift();
    bgCache.push({ s: hdrSrcView, d: depthView, k: skyLutView, f: effFroxelView, o: hdrDstView, bg });
    return bg;
  }

  function encode(encoder, {
    width = 1,
    height = 1,
    invVp16,
    camPos3 = [0, 2, 0],
    sunDir3 = [0.5, 0.7, 0.5],
    maxFogDistMeters = undefined,
    froxelEnabled = undefined,
    hdrSrcView = null,
    depthView = null,
    skyLutView = null,
    froxelView = null,
    hdrDstView = null,
    tsFrame = null,
  } = {}) {
    if (disposed || !isEnabled || !hdrSrcView || !depthView || !skyLutView || !hdrDstView || !invVp16) return false;
    if (!ensureGpu()) return false;

    const useFroxel = (froxelEnabled !== undefined ? Boolean(froxelEnabled) : cfgFroxelOn) && Boolean(froxelView);
    const effFogDist = Number(maxFogDistMeters ?? cfgMaxFogDist) || 260;
    uF32.set(invVp16, 0);
    uF32[16] = camPos3[0] || 0; uF32[17] = camPos3[1] || 0; uF32[18] = camPos3[2] || 0; uF32[19] = effFogDist;
    uF32[20] = Math.max(1, width); uF32[21] = Math.max(1, height); uF32[22] = useFroxel ? 1.0 : 0.0; uF32[23] = curStrength;
    uF32[24] = sunDir3[0] || 0.5; uF32[25] = sunDir3[1] || 0.7; uF32[26] = sunDir3[2] || 0.5; uF32[27] = curAerial;
    device.queue.writeBuffer(uniBuf, 0, uF32);

    const effFroxelView = useFroxel ? froxelView : fallbackFroxelView;
    const bg = resolveBindGroup(hdrSrcView, depthView, skyLutView, effFroxelView, hdrDstView);
    const tsW = tsFrame?.passWrites?.('atmosphere_sky');
    const pass = encoder.beginComputePass(tsW ? { timestampWrites: tsW } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isEnabled = Boolean(v); },
    setBlendStrength: (v) => { curStrength = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setAerialStrength: (v) => { curAerial = Math.max(0, Math.min(3.0, Number(v) || 0)); },
    get isEnabled() { return isEnabled; },
    get isGpuAllocated() { return Boolean(pipe); },
    getStats: () => ({ enabled: isEnabled, blendStrength: curStrength, aerialStrength: curAerial, maxFogDistMeters: cfgMaxFogDist, bindGroupCreateCount }),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      bgCache.length = 0;
      uniBuf?.destroy?.();
      fallbackFroxelTex?.destroy?.();
      pipe = null; uniBuf = null; fallbackFroxelTex = null; fallbackFroxelView = null;
    },
  };
}

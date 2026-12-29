// WebGpuColorPyramidPass.js — 决策 #134/#141 共享 6 级保色 Soft-Reinhard + Karis/Kawase HDR Color Pyramid（L0 · <=260L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer：
//   - Mip 0 采用人类拍板的亮度保色改良 Reinhard：L = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4); c_out = c * (maxIntensity / (L + 1.0))
//     + 9-tap Karis 亮度逆加权 w = 1/(1+luma)，C∞ 平滑渐近上界 < maxIntensity 防爆防萤火虫，完整保留超 1.0 自发光火盆/熔岩/霓虹饱和色相与渗色能量；
//   - Mip 1..5 采用 5-tap Dual-Kawase 平滑下采样，单帧自动去重同步服务 ColorMipmap GI、微 Lumen 与 SSGI。

export const COLOR_PYRAMID_MIP_COUNT = 6;

export const WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE = /* wgsl */ `
struct PyramidLevelUniforms {
  dimsAndClamp : vec4<f32>, // x=dstW, y=dstH, z=invSrcW, w=invSrcH
  extraParams  : vec4<f32>, // x=maxIntensity (emissiveMaxIntensity)
};

@group(0) @binding(0) var<uniform> uPyr : PyramidLevelUniforms;
@group(0) @binding(1) var srcHdrTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp : sampler;
@group(0) @binding(3) var dstMipOut : texture_storage_2d<rgba16float, write>;

fn pyrLuma(c : vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)); }

fn ftSoftReinhardHuePreserve(c : vec3<f32>, maxIntensity : f32) -> vec3<f32> {
  let L = max(dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  return c * (maxIntensity / (L + 1.0));
}

fn sampleClampedKaris(uv : vec2<f32>, maxIntensity : f32) -> vec4<f32> {
  let raw = max(textureSampleLevel(srcHdrTex, linSamp, clamp(uv, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb, vec3<f32>(0.0));
  let c = ftSoftReinhardHuePreserve(raw, maxIntensity);
  let w = 1.0 / (1.0 + pyrLuma(c));
  return vec4<f32>(c * w, w);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dstW = i32(uPyr.dimsAndClamp.x);
  let dstH = i32(uPyr.dimsAndClamp.y);
  if (i32(gid.x) >= dstW || i32(gid.y) >= dstH) { return; }
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dstW), f32(dstH));
  let t = vec2<f32>(uPyr.dimsAndClamp.z, uPyr.dimsAndClamp.w);
  let m = clamp(uPyr.extraParams.x, 0.5, 6.0);
  var acc = sampleClampedKaris(uv, m) * 4.0;
  acc += sampleClampedKaris(uv + vec2<f32>(-t.x, -t.y), m) + sampleClampedKaris(uv + vec2<f32>(t.x, -t.y), m);
  acc += sampleClampedKaris(uv + vec2<f32>(-t.x,  t.y), m) + sampleClampedKaris(uv + vec2<f32>(t.x,  t.y), m);
  acc += (sampleClampedKaris(uv + vec2<f32>(-2.0 * t.x, 0.0), m) + sampleClampedKaris(uv + vec2<f32>(2.0 * t.x, 0.0), m)) * 0.5;
  acc += (sampleClampedKaris(uv + vec2<f32>(0.0, -2.0 * t.y), m) + sampleClampedKaris(uv + vec2<f32>(0.0, 2.0 * t.y), m)) * 0.5;
  textureStore(dstMipOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(acc.rgb / max(acc.w, 1e-5), 1.0));
}
`;

export const WGSL_COLOR_PYRAMID_DOWNSAMPLE_COMPUTE = /* wgsl */ `
struct PyramidLevelUniforms {
  dimsAndClamp : vec4<f32>,
  extraParams  : vec4<f32>,
};

@group(0) @binding(0) var<uniform> uPyr : PyramidLevelUniforms;
@group(0) @binding(1) var prevMipTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp : sampler;
@group(0) @binding(3) var dstMipOut : texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dstW = i32(uPyr.dimsAndClamp.x);
  let dstH = i32(uPyr.dimsAndClamp.y);
  if (i32(gid.x) >= dstW || i32(gid.y) >= dstH) { return; }
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(dstW), f32(dstH));
  let h = vec2<f32>(uPyr.dimsAndClamp.z, uPyr.dimsAndClamp.w);
  let lo = vec2<f32>(0.001);
  let hi = vec2<f32>(0.999);
  var c = textureSampleLevel(prevMipTex, linSamp, uv, 0.0).rgb * 0.5;
  c += textureSampleLevel(prevMipTex, linSamp, clamp(uv + vec2<f32>(-h.x, -h.y), lo, hi), 0.0).rgb * 0.125;
  c += textureSampleLevel(prevMipTex, linSamp, clamp(uv + vec2<f32>( h.x, -h.y), lo, hi), 0.0).rgb * 0.125;
  c += textureSampleLevel(prevMipTex, linSamp, clamp(uv + vec2<f32>(-h.x,  h.y), lo, hi), 0.0).rgb * 0.125;
  c += textureSampleLevel(prevMipTex, linSamp, clamp(uv + vec2<f32>( h.x,  h.y), lo, hi), 0.0).rgb * 0.125;
  textureStore(dstMipOut, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(c, 1.0));
}
`;

/** CPU 同源保色改良 Soft-Reinhard：c_out = c * (maxIntensity / (max(L, 1e-4) + 1.0))（严格保色相比例且 luma(c_out) < maxIntensity）。 */
export function softReinhardHuePreserveCpu(rgb3, maxIntensity = 2.4) {
  const m = Math.max(0.5, Math.min(6.0, Number(maxIntensity) || 2.4));
  const r = Math.max(0, Number(rgb3?.[0]) || 0);
  const g = Math.max(0, Number(rgb3?.[1]) || 0);
  const b = Math.max(0, Number(rgb3?.[2]) || 0);
  const L = Math.max(0.2126 * r + 0.7152 * g + 0.0722 * b, 1e-4);
  const s = m / (L + 1.0);
  return [r * s, g * s, b * s];
}

/** 纯 CPU 同源 6 级 Soft-Reinhard + Karis/Kawase Color Pyramid 参考构建器（Mip 0 保色限幅+Karis，Mip 1..5 线性下采样）。 */
export function buildCpuColorPyramid6(srcRgbaF32, srcWidth, srcHeight, maxIntensity = 2.4) {
  const safeMax = Math.max(0.5, Math.min(6.0, Number(maxIntensity) || 2.4));
  const levels = [];
  let prevW = Math.max(1, Math.trunc(srcWidth)), prevH = Math.max(1, Math.trunc(srcHeight)), prevData = srcRgbaF32;
  const readPx = (buf, w, h, x, y) => {
    const o = (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4;
    return [Math.max(0, buf[o] || 0), Math.max(0, buf[o + 1] || 0), Math.max(0, buf[o + 2] || 0)];
  };
  for (let mip = 0; mip < COLOR_PYRAMID_MIP_COUNT; mip += 1) {
    const dstW = Math.max(1, prevW >> 1), dstH = Math.max(1, prevH >> 1);
    const dst = new Float32Array(dstW * dstH * 4);
    for (let y = 0; y < dstH; y += 1) {
      for (let x = 0; x < dstW; x += 1) {
        const sx = Math.min(prevW - 1, x * 2), sy = Math.min(prevH - 1, y * 2);
        const taps = [readPx(prevData, prevW, prevH, sx, sy), readPx(prevData, prevW, prevH, sx + 1, sy), readPx(prevData, prevW, prevH, sx, sy + 1), readPx(prevData, prevW, prevH, sx + 1, sy + 1)];
        let rS = 0, gS = 0, bS = 0, wS = 0;
        for (let k = 0; k < 4; k += 1) {
          const [r, g, b] = mip === 0 ? softReinhardHuePreserveCpu(taps[k], safeMax) : taps[k];
          const w = mip === 0 ? (1 / (1 + (0.2126 * r + 0.7152 * g + 0.0722 * b))) : 1.0;
          rS += r * w; gS += g * w; bS += b * w; wS += w;
        }
        const o = (y * dstW + x) * 4, invW = 1 / Math.max(1e-6, wS);
        dst[o] = rS * invW; dst[o + 1] = gS * invW; dst[o + 2] = bS * invW; dst[o + 3] = 1.0;
      }
    }
    levels.push({ mip, width: dstW, height: dstH, data: dst });
    prevW = dstW; prevH = dstH; prevData = dst;
  }
  return { mipCount: COLOR_PYRAMID_MIP_COUNT, levels };
}

/** 创建可共享 WebGPU 6 级保色 Soft-Reinhard HDR Color Pyramid Pass（单帧同源自动去重，稳态零 BindGroup 重建）。 */
export function createWebGpuColorPyramidPass({ device = null, maxLum = undefined, emissiveMaxIntensity = undefined, configRegistry = null } = {}) {
  let mip0Pipe = null, downPipe = null, linearSampler = null, pyramidTex = null, fullPyramidView = null;
  const mipViews = [], levelUnis = [], downBindGroups = [], mip0BgCache = [];
  let allocSrcW = 0, allocSrcH = 0;
  const initCfgMax = configRegistry?.getDomain?.('lighting-gi')?.colorMipmap?.emissiveMaxIntensity;
  let curMaxLum = Math.max(0.5, Math.min(6.0, Number(emissiveMaxIntensity ?? maxLum ?? initCfgMax) || 2.4));
  let buildCount = 0, lastBuiltSrc = null, lastBuiltTag = -1, disposed = false;
  const mipDims = Array.from({ length: COLOR_PYRAMID_MIP_COUNT }, () => [1, 1]);
  const uScratch = new Float32Array(8);

  const unsubCfg = configRegistry?.onChange ? configRegistry.onChange(({ domain, values }) => {
    if (disposed || domain !== 'lighting-gi' || values?.colorMipmap?.emissiveMaxIntensity === undefined) return;
    const v = Number(values.colorMipmap.emissiveMaxIntensity);
    if (Number.isFinite(v)) curMaxLum = Math.max(0.5, Math.min(6.0, v));
  }) : () => {};

  function destroyPyramidTex() {
    pyramidTex?.destroy();
    pyramidTex = null; fullPyramidView = null;
    mipViews.length = 0; downBindGroups.length = 0; mip0BgCache.length = 0;
  }

  function ensurePipelines() {
    if (mip0Pipe || !device) return;
    mip0Pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_COLOR_PYRAMID_MIP0_KARIS_COMPUTE }), entryPoint: 'main' } });
    downPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_COLOR_PYRAMID_DOWNSAMPLE_COMPUTE }), entryPoint: 'main' } });
    linearSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    for (let i = 0; i < COLOR_PYRAMID_MIP_COUNT; i += 1) {
      levelUnis.push(device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }
  }

  function ensurePyramidTexture(srcW, srcH) {
    if (pyramidTex && allocSrcW === srcW && allocSrcH === srcH) return;
    destroyPyramidTex();
    allocSrcW = srcW; allocSrcH = srcH;
    const m0W = Math.max(1, srcW >> 1), m0H = Math.max(1, srcH >> 1);
    const maxHwMips = Math.max(1, Math.min(COLOR_PYRAMID_MIP_COUNT, Math.floor(Math.log2(Math.max(m0W, m0H))) + 1));
    pyramidTex = device.createTexture({ size: [m0W, m0H, 1], mipLevelCount: maxHwMips, format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    fullPyramidView = pyramidTex.createView({ baseMipLevel: 0, mipLevelCount: maxHwMips });
    let w = m0W, h = m0H;
    for (let i = 0; i < maxHwMips; i += 1) {
      mipDims[i] = [w, h];
      mipViews.push(pyramidTex.createView({ baseMipLevel: i, mipLevelCount: 1 }));
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
    }
    for (let i = 1; i < maxHwMips; i += 1) {
      downBindGroups.push(device.createBindGroup({
        layout: downPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: levelUnis[i] } },
          { binding: 1, resource: mipViews[i - 1] },
          { binding: 2, resource: linearSampler },
          { binding: 3, resource: mipViews[i] },
        ],
      }));
    }
  }

  function encodeBuild(encoder, { width, height, hdrSrcView, frameTag = -1, maxLumOverride = undefined } = {}) {
    if (disposed || !device || !hdrSrcView || width <= 0 || height <= 0) return null;
    if (frameTag >= 0 && frameTag === lastBuiltTag && hdrSrcView === lastBuiltSrc && width === allocSrcW && height === allocSrcH && fullPyramidView) {
      return fullPyramidView;
    }
    ensurePipelines();
    ensurePyramidTexture(Math.trunc(width), Math.trunc(height));
    const effMaxLum = Math.max(0.5, Math.min(6.0, Number(maxLumOverride ?? curMaxLum) || 2.4));
    const activeMips = mipViews.length;
    let srcW = width, srcH = height;
    for (let i = 0; i < activeMips; i += 1) {
      const [dstW, dstH] = mipDims[i];
      uScratch[0] = dstW; uScratch[1] = dstH; uScratch[2] = 1 / Math.max(1, srcW); uScratch[3] = 1 / Math.max(1, srcH);
      uScratch[4] = effMaxLum; uScratch[5] = 0; uScratch[6] = 0; uScratch[7] = 0;
      device.queue.writeBuffer(levelUnis[i], 0, uScratch);
      srcW = dstW; srcH = dstH;
    }
    let bgMip0 = null;
    for (let i = 0; i < mip0BgCache.length; i += 1) {
      if (mip0BgCache[i].src === hdrSrcView) { bgMip0 = mip0BgCache[i].bg; break; }
    }
    if (!bgMip0) {
      bgMip0 = device.createBindGroup({
        layout: mip0Pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: levelUnis[0] } },
          { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: linearSampler },
          { binding: 3, resource: mipViews[0] },
        ],
      });
      if (mip0BgCache.length >= 4) mip0BgCache.shift();
      mip0BgCache.push({ src: hdrSrcView, bg: bgMip0 });
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(mip0Pipe); pass.setBindGroup(0, bgMip0);
    pass.dispatchWorkgroups(Math.ceil(mipDims[0][0] / 8), Math.ceil(mipDims[0][1] / 8), 1);
    if (activeMips > 1) {
      pass.setPipeline(downPipe);
      for (let i = 1; i < activeMips; i += 1) {
        pass.setBindGroup(0, downBindGroups[i - 1]);
        pass.dispatchWorkgroups(Math.ceil(mipDims[i][0] / 8), Math.ceil(mipDims[i][1] / 8), 1);
      }
    }
    pass.end();
    lastBuiltSrc = hdrSrcView; lastBuiltTag = frameTag; buildCount += 1;
    return fullPyramidView;
  }

  return {
    encodeBuild,
    setMaxLum: (v) => { curMaxLum = Math.max(0.5, Math.min(6.0, Number(v) || 2.4)); return curMaxLum; },
    setEmissiveMaxIntensity: (v) => { curMaxLum = Math.max(0.5, Math.min(6.0, Number(v) || 2.4)); return curMaxLum; },
    getPyramidView: () => fullPyramidView,
    getMipView: (lvl = 0) => mipViews[Math.max(0, Math.min(mipViews.length - 1, lvl))] || null,
    getSampler: () => { ensurePipelines(); return linearSampler; },
    getMipCount: () => mipViews.length,
    getStats: () => ({ mipCount: mipViews.length, srcSize: [allocSrcW, allocSrcH], buildCount, maxLum: curMaxLum, emissiveMaxIntensity: curMaxLum, disposed }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubCfg();
      destroyPyramidTex();
      levelUnis.forEach((b) => b.destroy());
      levelUnis.length = 0;
    },
  };
}

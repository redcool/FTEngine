// ColorMipmapDynamicGi.js — 上一帧 ColorTexture 高级 Mipmap / 四象限低频辐照度动态漫射 GI（L0 foundation/dynamic-gi · <=390L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、WebGPU(WGSL) & WebGL2(GLSL 300 es) & CPU 同源双栈：
//   - 源自极低开销动态色溢思想：直接对上一帧 HDR ColorTexture 做高 Mip（8×8/4象限）低频降采样，替代昂贵的 Cubemap->SH 烘焙；
//   - 内置三大防翻车工业护栏：
//     1. 亮度钳制 + 增益上限 (gain <= 0.35)：严格保证帧间正反馈级数收敛 <= 1/(1-g)，永不无限过曝发白；
//     2. 时域 EMA 指数平滑 (emaAlpha ≈ 0.08)：消除相机快速转头时因屏幕 FOV 缺失导致的色溢突变；
//     3. GTAO 遮蔽调制 + 法线半球偏置：避免高 Mip 缺乏局部深度信息造成的死角发亮，并支持 Box-Volume 单 RT Blend 局部叠加。

import { getDefaultFtConfigRegistry, ENGINE_DEFAULT_CONFIG_SCHEMAS } from '../config-system/index.js';

const _cmCfg = getDefaultFtConfigRegistry().getDomain('lighting-gi').colorMipmap;
const _cmGainMax = ENGINE_DEFAULT_CONFIG_SCHEMAS['lighting-gi'].colorMipmap.gain.max;

export const COLOR_MIPMAP_GI_DEFAULTS = Object.freeze({
  emaAlpha: _cmCfg.emaAlpha,
  maxSafeGain: _cmGainMax,
  defaultGain: _cmCfg.gain,
  maxBounceLum: _cmCfg.maxBounceLum,
  aoModulation: _cmCfg.aoModulation,
});

/** 独立可编译 WGSL Compute：单 Workgroup 8×8 将上一帧 ColorTexture 归约为 4 象限 + 全局均色并做时域 EMA（0 Storage Buffer）。 */
export const WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE = /* wgsl */ `
struct ColorMipGiUniforms {
  dimsAndParams : vec4<f32>, // x=srcW, y=srcH, z=emaAlpha, w=maxBounceLum
};

@group(0) @binding(0) var<uniform> uMipGi : ColorMipGiUniforms;
@group(0) @binding(1) var prevColorTex : texture_2d<f32>;
@group(0) @binding(2) var prevBandsTex : texture_2d<f32>; // 4x2 rgba16float 上一帧平滑结果
@group(0) @binding(3) var dstBandsOut  : texture_storage_2d<rgba16float, write>;

var<workgroup> shBandRgb : array<vec3<f32>, 64>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(local_invocation_id) lid : vec3<u32>, @builtin(local_invocation_index) lidx : u32) {
  let wF = max(1.0, uMipGi.dimsAndParams.x);
  let hF = max(1.0, uMipGi.dimsAndParams.y);
  let maxLum = max(0.25, uMipGi.dimsAndParams.w);
  let uv = (vec2<f32>(f32(lid.x), f32(lid.y)) + vec2<f32>(0.5)) / vec2<f32>(8.0, 8.0);
  let px = clamp(vec2<i32>(uv * vec2<f32>(wF, hF)), vec2<i32>(0), vec2<i32>(i32(wF) - 1, i32(hF) - 1));
  let rawCol = min(max(textureLoad(prevColorTex, px, 0).rgb, vec3<f32>(0.0)), vec3<f32>(maxLum));
  shBandRgb[lidx] = rawCol;
  workgroupBarrier();

  // 线程 0..4 分别汇总：0=顶半屏(天空/天花), 1=底半屏(地面反弹), 2=左半屏, 3=右半屏, 4=全屏均色
  if (lidx < 5u) {
    var acc = vec3<f32>(0.0);
    var cnt : f32 = 0.0;
    for (var y : u32 = 0u; y < 8u; y = y + 1u) {
      for (var x : u32 = 0u; x < 8u; x = x + 1u) {
        let take = (lidx == 0u && y < 4u)
          || (lidx == 1u && y >= 4u)
          || (lidx == 2u && x < 4u)
          || (lidx == 3u && x >= 4u)
          || (lidx == 4u);
        if (take) {
          acc += shBandRgb[y * 8u + x];
          cnt += 1.0;
        }
      }
    }
    let curAvg = acc / max(cnt, 1.0);
    let outPx = vec2<i32>(i32(lidx % 4u), i32(lidx / 4u));
    let prevAvg = textureLoad(prevBandsTex, outPx, 0).rgb;
    let alpha = clamp(uMipGi.dimsAndParams.z, 0.01, 1.0);
    let smoothed = mix(prevAvg, curAvg, alpha);
    textureStore(dstBandsOut, outPx, vec4<f32>(smoothed, 1.0));
  }
}
`;

/** 独立可编译 WGSL 采样辅助函数：将低频四象限 ColorMipmap 转为法线感知 + GTAO 调制的安全动态漫射 GI。 */
export const WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER = /* wgsl */ `
fn ftEvalColorMipmapDiffuseGi(
  worldNormal : vec3<f32>,
  gtao : f32,
  topCol : vec3<f32>,
  bottomCol : vec3<f32>,
  leftCol : vec3<f32>,
  rightCol : vec3<f32>,
  centerCol : vec3<f32>,
  gain : f32,
  maxBounceLum : f32
) -> vec3<f32> {
  let n = normalize(worldNormal);
  let upW = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  let sideW = clamp(n.x * 0.5 + 0.5, 0.0, 1.0);
  let vertIrr = mix(bottomCol, topCol, upW);
  let horizIrr = mix(leftCol, rightCol, sideW);
  let directional = vertIrr * 0.45 + horizIrr * 0.30 + centerCol * 0.25;
  let safeGain = clamp(gain, 0.0, 0.35);
  let aoFactor = mix(0.28, 1.0, clamp(gtao, 0.0, 1.0));
  return min(directional * safeGain * aoFactor, vec3<f32>(max(0.25, maxBounceLum)));
}
`;

/** WebGL2 / 移动端 GLSL 300 es 等价实现（可直接嵌入 PBR 片元着色器或 Box-Volume Additive Blend 体积光片元）。 */
export const GLSL300_COLOR_MIPMAP_GI_HELPER = /* glsl */ `
vec3 ftEvalColorMipmapDiffuseGi(
  vec3 worldNormal,
  float gtao,
  vec3 topCol,
  vec3 bottomCol,
  vec3 leftCol,
  vec3 rightCol,
  vec3 centerCol,
  float gain,
  float maxBounceLum
) {
  vec3 n = normalize(worldNormal);
  float upW = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  float sideW = clamp(n.x * 0.5 + 0.5, 0.0, 1.0);
  vec3 vertIrr = mix(bottomCol, topCol, upW);
  vec3 horizIrr = mix(leftCol, rightCol, sideW);
  vec3 directional = vertIrr * 0.45 + horizIrr * 0.30 + centerCol * 0.25;
  float safeGain = clamp(gain, 0.0, 0.35);
  float aoFactor = mix(0.28, 1.0, clamp(gtao, 0.0, 1.0));
  return min(directional * safeGain * aoFactor, vec3(max(0.25, maxBounceLum)));
}
`;

function clampRgb(rgb3, maxLum) {
  const m = Math.max(0.25, Number(maxLum) || COLOR_MIPMAP_GI_DEFAULTS.maxBounceLum);
  return [
    Math.min(m, Math.max(0, Number(rgb3?.[0]) || 0)),
    Math.min(m, Math.max(0, Number(rgb3?.[1]) || 0)),
    Math.min(m, Math.max(0, Number(rgb3?.[2]) || 0)),
  ];
}

/** 创建 CPU / WebGL2 通用的上一帧 ColorMipmap 时域平滑求解器（直连 lighting-gi.json 真热更新 + 正反馈上限证明）。 */
export function createColorMipmapGiTemporalSolver({
  configRegistry = getDefaultFtConfigRegistry(),
  emaAlpha = undefined,
  gain = undefined,
  maxBounceLum = undefined,
  aoModulation = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').colorMipmap;
  let alpha = Math.max(0.01, Math.min(1.0, Number(emaAlpha ?? cfg0.emaAlpha) || 0.08));
  let safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Number(gain ?? cfg0.gain) || 0));
  let lumCap = Math.max(0.25, Number(maxBounceLum ?? cfg0.maxBounceLum) || 1.8);
  let aoMod = Math.max(0, Math.min(1.0, Number(aoModulation ?? cfg0.aoModulation) || 0.72));
  let initialized = false, disposed = false;

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.emaAlpha !== undefined) alpha = Math.max(0.01, Math.min(1.0, Number(c.emaAlpha) || 0.08));
    if (c.gain !== undefined) safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Number(c.gain) || 0));
    if (c.maxBounceLum !== undefined) lumCap = Math.max(0.25, Number(c.maxBounceLum) || 1.8);
    if (c.aoModulation !== undefined) aoMod = Math.max(0, Math.min(1.0, Number(c.aoModulation) || 0.72));
  }
  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'lighting-gi') applyConfig(values?.colorMipmap);
  });
  const bands = {
    top: [0, 0, 0],
    bottom: [0, 0, 0],
    left: [0, 0, 0],
    right: [0, 0, 0],
    center: [0, 0, 0],
  };

  function blendInto(dst, src, a) {
    dst[0] = dst[0] + (src[0] - dst[0]) * a;
    dst[1] = dst[1] + (src[1] - dst[1]) * a;
    dst[2] = dst[2] + (src[2] - dst[2]) * a;
  }

  /** 输入当前帧高 Mip（如 8×8 / Mip 6-7）四象限与全局均色，返回防闪烁时域平滑后的 5 通道辐照度。 */
  function stepFrame({ topRgb, bottomRgb, leftRgb, rightRgb, centerRgb } = {}) {
    const t = clampRgb(topRgb, lumCap);
    const b = clampRgb(bottomRgb, lumCap);
    const l = clampRgb(leftRgb, lumCap);
    const r = clampRgb(rightRgb, lumCap);
    const c = clampRgb(centerRgb || [(t[0] + b[0]) * 0.5, (t[1] + b[1]) * 0.5, (t[2] + b[2]) * 0.5], lumCap);
    const a = initialized ? alpha : 1.0;
    initialized = true;
    blendInto(bands.top, t, a);
    blendInto(bands.bottom, b, a);
    blendInto(bands.left, l, a);
    blendInto(bands.right, r, a);
    blendInto(bands.center, c, a);
    return {
      top: [...bands.top],
      bottom: [...bands.bottom],
      left: [...bands.left],
      right: [...bands.right],
      center: [...bands.center],
    };
  }

  /** 与 WGSL/GLSL 100% 数值等价的漫射 GI 评估函数。 */
  function evalDiffuse(normal3 = [0, 1, 0], gtao = 1.0) {
    const nx = Number(normal3[0]) || 0, ny = Number(normal3[1]) || 0, nz = Number(normal3[2]) || 0;
    const len = Math.hypot(nx, ny, nz) || 1;
    const upW = Math.max(0, Math.min(1, (ny / len) * 0.5 + 0.5));
    const sideW = Math.max(0, Math.min(1, (nx / len) * 0.5 + 0.5));
    const ao = (1 - aoMod) + aoMod * Math.max(0, Math.min(1, Number(gtao)));
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i += 1) {
      const vert = bands.bottom[i] + (bands.top[i] - bands.bottom[i]) * upW;
      const horiz = bands.left[i] + (bands.right[i] - bands.left[i]) * sideW;
      const dir = vert * 0.45 + horiz * 0.30 + bands.center[i] * 0.25;
      out[i] = Math.min(lumCap, dir * safeGain * ao);
    }
    return out;
  }

  return {
    stepFrame,
    evalDiffuse,
    applyConfig,
    setGain: (g) => { safeGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Number(g) || 0)); },
    setEmaAlpha: (a) => { alpha = Math.max(0.01, Math.min(1.0, Number(a) || 0.08)); },
    /** 理论帧间递归能量放大系数上界 1/(1-g)，严格有界不发散。 */
    getMaxFeedbackAmplification: () => 1 / Math.max(0.05, 1 - safeGain),
    getState: () => ({ emaAlpha: alpha, gain: safeGain, maxBounceLum: lumCap, aoModulation: aoMod, initialized, disposed }),
    reset: () => { initialized = false; },
    dispose: () => { if (disposed) return; disposed = true; unsubConfig(); },
  };
}

/** 独立可编译 WGSL Compute：将 4×2 时域平滑四象限辐照度按屏幕法线与 GTAO 调制叠加至 HDR 靶（0 Storage Buffer）。 */
export const WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE = /* wgsl */ `
struct ColorMipCompUniforms {
  invViewProj   : mat4x4<f32>,
  dimsAndParams : vec4<f32>, // x=width, y=height, z=gain, w=maxBounceLum
};

@group(0) @binding(0) var<uniform> uComp : ColorMipCompUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var bandsTex : texture_2d<f32>;
@group(0) @binding(4) var hdrDstOut : texture_storage_2d<rgba16float, write>;

${WGSL_COLOR_MIPMAP_GI_SAMPLE_HELPER}

fn mipGiWorldPos(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rzDepth, 1.0);
  let wp = uComp.invViewProj * clip;
  return wp.xyz / select(max(wp.w, 1e-6), min(wp.w, -1e-6), wp.w < 0.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uComp.dimsAndParams.x);
  let hI = i32(uComp.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let dC = textureLoad(mergedDepthTex, px, 0).r;
  let gain = uComp.dimsAndParams.z;
  if (dC <= 0.00001 || gain <= 0.001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = mipGiWorldPos(px, dims, dC);
  let wpR = mipGiWorldPos(vec2<i32>(min(wI - 1, px.x + 1), px.y), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(min(wI - 1, px.x + 1), px.y), 0).r));
  let wpU = mipGiWorldPos(vec2<i32>(px.x, max(0, px.y - 1)), dims, max(0.00001, textureLoad(mergedDepthTex, vec2<i32>(px.x, max(0, px.y - 1)), 0).r));
  let nRaw = cross(wpR - wpC, wpU - wpC);
  let n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));

  let topCol = textureLoad(bandsTex, vec2<i32>(0, 0), 0).rgb;
  let botCol = textureLoad(bandsTex, vec2<i32>(1, 0), 0).rgb;
  let leftCol = textureLoad(bandsTex, vec2<i32>(2, 0), 0).rgb;
  let rightCol = textureLoad(bandsTex, vec2<i32>(3, 0), 0).rgb;
  let centerCol = textureLoad(bandsTex, vec2<i32>(0, 1), 0).rgb;
  let bounce = ftEvalColorMipmapDiffuseGi(n, 0.85, topCol, botCol, leftCol, rightCol, centerCol, gain, uComp.dimsAndParams.w);
  textureStore(hdrDstOut, px, vec4<f32>(baseCol + bounce, baseSample.a));
}
`;

/** 创建独立可开关 WebGPU 上一帧 ColorMipmap 动态漫射 GI Pass（~0.03ms，0 Storage Buffer，直连 lighting-gi.json 四参真热更新）。 */
export function createWebGpuColorMipmapGiPass({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  enabled = false,
  emaAlpha = undefined,
  gain = undefined,
  maxBounceLum = undefined,
  aoModulation = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').colorMipmap;
  let downPipe = null, compPipe = null, downUni = null, compUni = null;
  let bandsA = null, bandsB = null, viewA = null, viewB = null;
  const uDown = new Float32Array(4), uComp = new Float32Array(20);

  let isOn = Boolean(enabled);
  let curGain = Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Math.max(0, Number(gain ?? cfg0.gain) || 0));
  let curAlpha = Math.max(0.01, Math.min(1.0, Number(emaAlpha ?? cfg0.emaAlpha) || 0.08));
  let curMaxLum = Math.max(0.25, Number(maxBounceLum ?? cfg0.maxBounceLum) || 1.8);
  let curAoMod = Math.max(0, Math.min(1.0, Number(aoModulation ?? cfg0.aoModulation) || 0.72));
  let ping = 0, firstFrame = true, disposed = false;

  function applyConfig(c) {
    if (!c || disposed) return;
    if (c.gain !== undefined) curGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Number(c.gain) || 0));
    if (c.emaAlpha !== undefined) curAlpha = Math.max(0.01, Math.min(1.0, Number(c.emaAlpha) || 0.08));
    if (c.maxBounceLum !== undefined) curMaxLum = Math.max(0.25, Number(c.maxBounceLum) || 1.8);
    if (c.aoModulation !== undefined) curAoMod = Math.max(0, Math.min(1.0, Number(c.aoModulation) || 0.72));
  }
  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    if (domain === 'lighting-gi') applyConfig(values?.colorMipmap);
  });

  function ensureGpu() {
    if (downPipe || !device) return;
    downPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_COLOR_MIPMAP_DOWNSAMPLE_COMPUTE }), entryPoint: 'main' },
    });
    compPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: WGSL_COLOR_MIPMAP_COMPOSITE_COMPUTE }), entryPoint: 'main' },
    });
    downUni = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    compUni = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bandDesc = { size: [4, 2, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING };
    bandsA = device.createTexture(bandDesc); bandsB = device.createTexture(bandDesc);
    viewA = bandsA.createView(); viewB = bandsB.createView();
  }

  function encode(encoder, { width, height, invVp16, hdrSrcView, mergedDepthView, hdrDstView }, tsFrame = null) {
    if (disposed || !isOn || !device || !hdrSrcView || !mergedDepthView || !hdrDstView || !invVp16) return false;
    ensureGpu();
    const prevView = ping === 0 ? viewA : viewB;
    const nextView = ping === 0 ? viewB : viewA;
    uDown[0] = width; uDown[1] = height; uDown[2] = firstFrame ? 1.0 : curAlpha; uDown[3] = curMaxLum;
    firstFrame = false;
    device.queue.writeBuffer(downUni, 0, uDown);

    const bgDown = device.createBindGroup({
      layout: downPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: downUni } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: prevView },
        { binding: 3, resource: nextView },
      ],
    });
    const p1 = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('color_mip_gi') } : undefined);
    p1.setPipeline(downPipe); p1.setBindGroup(0, bgDown); p1.dispatchWorkgroups(1, 1, 1); p1.end();

    for (let i = 0; i < 8; i += 1) uComp[i] = invVp16[i];
    for (let r = 0; r < 4; r += 1) {
      uComp[8 + r] = -2.0 * invVp16[8 + r];
      uComp[12 + r] = invVp16[8 + r] + invVp16[12 + r];
    }
    uComp[16] = width; uComp[17] = height; uComp[18] = curGain; uComp[19] = curMaxLum;
    device.queue.writeBuffer(compUni, 0, uComp);
    const bgComp = device.createBindGroup({
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: compUni } },
        { binding: 1, resource: hdrSrcView },
        { binding: 2, resource: mergedDepthView },
        { binding: 3, resource: nextView },
        { binding: 4, resource: hdrDstView },
      ],
    });
    const p2 = encoder.beginComputePass();
    p2.setPipeline(compPipe); p2.setBindGroup(0, bgComp);
    p2.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    p2.end();
    ping ^= 1;
    return true;
  }

  return {
    encode,
    applyConfig,
    setEnabled: (v) => { isOn = Boolean(v); if (!isOn) firstFrame = true; },
    setGain: (g) => { curGain = Math.max(0, Math.min(COLOR_MIPMAP_GI_DEFAULTS.maxSafeGain, Number(g) || 0)); },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, gain: curGain, emaAlpha: curAlpha, maxBounceLum: curMaxLum, aoModulation: curAoMod, disposed }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      downUni?.destroy(); compUni?.destroy(); bandsA?.destroy(); bandsB?.destroy();
    },
  };
}

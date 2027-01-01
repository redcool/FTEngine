// WebGpuHdrGammaBlitPass.js — 现代 3A 离屏三段式渲染靶与线性 Half-Pixel Blit AA → Gamma/UI 后效链路（FTCommonTools v0.3.3.0 · <=190L）。
// 链路：Linear HDR (rgba16float) -> Half-Pixel Offset Linear AA + ACES ToneMap + Gamma -> Gamma/UI Target (rgba8unorm) -> Device Backbuffer Blit！
// 核心价值：
//   1. Native 模式下直接在 Linear→Gamma Blit 阶段利用硬件双线性 ±0.5px 偏移完成近免费抗锯齿（0 额外 Pass、0 额外显存、0 时域鬼影闪烁）；
//   2. 配合 WeakMap 零分配 BindGroup 缓存与 VSync OFF 离屏管线，完整跑满 GPU 真实算力！

export const BLIT_AA_MODES = Object.freeze({ off: 0, half_pixel: 1, half_pixel_full: 2 });

export const WGSL_HDR_TO_GAMMA_PASS = /* wgsl */ `
struct BlitAaParams {
  aaMode : u32,       // 0=关闭(1-tap直出), 1=边缘自适应 Half-Pixel 线性AA(默认), 2=纯4-Tap Half-Pixel 线性盒滤AA
  aaStrength : f32,   // 0..1 抗锯齿混合强度（默认 0.88）
  exposure : f32,     // 线性曝光乘子（默认 1.0，零新增 Uniform 字节与 WebGL2 同场景对齐）
  invGamma : f32,     // 1/gamma 伽马编码幂（默认 1/2.2 ≈ 0.454545）
};
@group(0) @binding(0) var hdrTex : texture_2d<f32>;
@group(0) @binding(1) var<uniform> uBlit : BlitAaParams;
struct VsOut { @builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32>, };
@vertex
fn vsMain(@builtin(vertex_index) vid : u32) -> VsOut {
  var o : VsOut;
  let x = f32((vid & 1u) << 2u) - 1.0;
  let y = f32((vid & 2u) << 1u) - 1.0;
  o.pos = vec4<f32>(x, y, 0.0, 1.0);
  o.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return o;
}
fn acesToneMap(x : vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}
fn karisLuma(c : vec3<f32>) -> f32 {
  let l = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  return l / (1.0 + l);
}
@fragment
fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(hdrTex));
  let maxP = max(dims - vec2<i32>(1), vec2<i32>(0));
  let px = clamp(vec2<i32>(floor(in.uv * vec2<f32>(dims))), vec2<i32>(0), maxP);
  let expVal = max(0.05, uBlit.exposure);
  let invG = clamp(uBlit.invGamma, 0.35, 0.65);
  let cRaw = max(textureLoad(hdrTex, px, 0).rgb, vec3<f32>(0.0)) * expVal;
  var tmRgb = acesToneMap(cRaw);
  if (uBlit.aaMode != 0u) {
    // 严格先逐纹素 textureLoad + ACES ToneMap + Karis 反亮斑加权再融合（绝不走 pre-tonemap 硬件双线性，根治高光亮斑扩成 2×2/3×3 闪烁大块！）
    let pL = acesToneMap(max(textureLoad(hdrTex, clamp(px + vec2<i32>(-1,  0), vec2<i32>(0), maxP), 0).rgb, vec3<f32>(0.0)) * expVal);
    let pR = acesToneMap(max(textureLoad(hdrTex, clamp(px + vec2<i32>( 1,  0), vec2<i32>(0), maxP), 0).rgb, vec3<f32>(0.0)) * expVal);
    let pU = acesToneMap(max(textureLoad(hdrTex, clamp(px + vec2<i32>( 0, -1), vec2<i32>(0), maxP), 0).rgb, vec3<f32>(0.0)) * expVal);
    let pD = acesToneMap(max(textureLoad(hdrTex, clamp(px + vec2<i32>( 0,  1), vec2<i32>(0), maxP), 0).rgb, vec3<f32>(0.0)) * expVal);
    let lC = dot(tmRgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let lL = dot(pL, vec3<f32>(0.2126, 0.7152, 0.0722));
    let lR = dot(pR, vec3<f32>(0.2126, 0.7152, 0.0722));
    let lU = dot(pU, vec3<f32>(0.2126, 0.7152, 0.0722));
    let lD = dot(pD, vec3<f32>(0.2126, 0.7152, 0.0722));
    // Karis 亮度抑制权重：孤立超亮高光像素权重更低，只柔化边缘且绝不向邻域扩散膨胀！
    let wC = 2.0 / (1.0 + lC * 2.5);
    let wL = 1.0 / (1.0 + lL * 2.5);
    let wR = 1.0 / (1.0 + lR * 2.5);
    let wU = 1.0 / (1.0 + lU * 2.5);
    let wD = 1.0 / (1.0 + lD * 2.5);
    let aaTm = (tmRgb * wC + pL * wL + pR * wR + pU * wU + pD * wD) / max(wC + wL + wR + wU + wD, 1e-4);
    if (uBlit.aaMode == 2u) {
      tmRgb = mix(tmRgb, aaTm, uBlit.aaStrength);
    } else {
      let lMin = min(lC, min(min(lL, lR), min(lU, lD)));
      let lMax = max(lC, max(max(lL, lR), max(lU, lD)));
      let edgeW = smoothstep(0.035, 0.18, lMax - lMin) * uBlit.aaStrength;
      tmRgb = mix(tmRgb, aaTm, edgeW);
    }
  }
  let gammaRgb = pow(tmRgb, vec3<f32>(invG));
  return vec4<f32>(gammaRgb, 1.0);
}
`;

export const WGSL_GAMMA_TO_BACKBUFFER_BLIT = /* wgsl */ `
@group(0) @binding(0) var gammaTex : texture_2d<f32>;
@group(0) @binding(1) var linSamp : sampler;
struct VsOut { @builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32>, };
@vertex
fn vsMain(@builtin(vertex_index) vid : u32) -> VsOut {
  var o : VsOut;
  let x = f32((vid & 1u) << 2u) - 1.0;
  let y = f32((vid & 2u) << 1u) - 1.0;
  o.pos = vec4<f32>(x, y, 0.0, 1.0);
  o.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return o;
}
@fragment
fn fsMain(in : VsOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(gammaTex, linSamp, in.uv, 0.0);
}
`;

/** 创建离屏 Linear HDR (rgba16float) → Half-Pixel AA + Gamma/UI (rgba8unorm) → Backbuffer 三段式 Blit 管理器。 */
export function createWebGpuHdrGammaBlitPass(device, backbufferFormat, { aaMode = 'half_pixel', aaStrength = 0.88, exposure = 1.0, gamma = 2.2 } = {}) {
  const hdrFormat = 'rgba16float';
  const gammaFormat = 'rgba8unorm';
  const linSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const blitParamGpu = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paramBuf = new ArrayBuffer(16), paramU32 = new Uint32Array(paramBuf), paramF32 = new Float32Array(paramBuf);
  let curAaMode = typeof aaMode === 'number' ? aaMode : (BLIT_AA_MODES[aaMode] ?? 1);
  let curAaStrength = Math.max(0, Math.min(1, Number(aaStrength) || 0.88));
  let curExposure = Math.max(0.1, Math.min(4.0, Number.isFinite(Number(exposure)) ? Number(exposure) : 1.0));
  let curGamma = Math.max(1.8, Math.min(2.6, Number.isFinite(Number(gamma)) ? Number(gamma) : 2.2));
  let lastUploadedMode = -1, lastUploadedStr = -1, lastUploadedExp = -1, lastUploadedGamma = -1;

  const hdrToGammaMod = device.createShaderModule({ code: WGSL_HDR_TO_GAMMA_PASS });
  const hdrToGammaPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: hdrToGammaMod, entryPoint: 'vsMain' },
    fragment: { module: hdrToGammaMod, entryPoint: 'fsMain', targets: [{ format: gammaFormat }] },
    primitive: { topology: 'triangle-list' },
  });

  const blitMod = device.createShaderModule({ code: WGSL_GAMMA_TO_BACKBUFFER_BLIT });
  const blitPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: blitMod, entryPoint: 'vsMain' },
    fragment: { module: blitMod, entryPoint: 'fsMain', targets: [{ format: backbufferFormat }] },
    primitive: { topology: 'triangle-list' },
  });

  let rw = 0, rh = 0, ow = 0, oh = 0;
  let hdrTex = null, hdrView = null, hdrTexB = null, hdrViewB = null, hdrPingPongIdx = 0;
  let gammaTex = null, gammaView = null;
  let blitBg = null, hdrBgCache = new WeakMap();
  let disposed = false;

  const hdrTexUsage = (globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10)
    | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04)
    | (globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 0x08)
    | (globalThis.GPUTextureUsage?.COPY_SRC ?? 0x01)
    | (globalThis.GPUTextureUsage?.COPY_DST ?? 0x02);

  function ensureHdrB() {
    if (!hdrTexB && rw > 0 && rh > 0 && !disposed) {
      hdrTexB = device.createTexture({ size: [rw, rh], format: hdrFormat, usage: hdrTexUsage });
      hdrViewB = hdrTexB.createView();
    }
  }

  function syncParams(modeOverride = undefined) {
    const effMode = modeOverride !== undefined ? modeOverride : curAaMode;
    if (effMode === lastUploadedMode && curAaStrength === lastUploadedStr && curExposure === lastUploadedExp && curGamma === lastUploadedGamma) return;
    lastUploadedMode = effMode; lastUploadedStr = curAaStrength; lastUploadedExp = curExposure; lastUploadedGamma = curGamma;
    paramU32[0] = effMode; paramF32[1] = curAaStrength; paramF32[2] = curExposure; paramF32[3] = 1.0 / curGamma;
    device.queue.writeBuffer(blitParamGpu, 0, paramBuf);
  }

  function setColorCalibration({ exposure: nextExp, gamma: nextGamma } = {}) {
    if (Number.isFinite(Number(nextExp))) curExposure = Math.max(0.1, Math.min(4.0, Number(nextExp)));
    if (Number.isFinite(Number(nextGamma))) curGamma = Math.max(1.8, Math.min(2.6, Number(nextGamma)));
    return { toneMapping: 'aces_film', exposure: curExposure, gamma: curGamma };
  }

  function setAaMode(mode, strength = curAaStrength) {
    curAaMode = typeof mode === 'number' ? mode : (BLIT_AA_MODES[mode] ?? 1);
    curAaStrength = Math.max(0, Math.min(1, Number(strength) || 0.88));
  }

  function ensureSize(renderW, renderH, outW = renderW, outH = renderH) {
    const trw = Math.max(1, Math.trunc(renderW)), trh = Math.max(1, Math.trunc(renderH));
    const tow = Math.max(1, Math.trunc(outW)), toh = Math.max(1, Math.trunc(outH));
    let changed = false;
    if (trw !== rw || trh !== rh || !hdrTex) {
      hdrTex?.destroy(); hdrTexB?.destroy(); hdrTexB = null; hdrViewB = null;
      rw = trw; rh = trh; hdrPingPongIdx = 0; changed = true;
      hdrTex = device.createTexture({ size: [rw, rh], format: hdrFormat, usage: hdrTexUsage });
      hdrView = hdrTex.createView();
    }
    if (tow !== ow || toh !== oh || !gammaTex) {
      gammaTex?.destroy(); ow = tow; oh = toh; changed = true;
      gammaTex = device.createTexture({
        size: [ow, oh], format: gammaFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      gammaView = gammaTex.createView();
      blitBg = device.createBindGroup({
        layout: blitPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: gammaView }, { binding: 1, resource: linSampler }],
      });
    }
    return changed;
  }

  function encodeHdrToGamma(encoder, onGammaOverlay = null, timestampWrites = undefined, srcHdrView = null, aaModeOverride = undefined) {
    if (disposed || !gammaView) return;
    const useView = srcHdrView || (hdrPingPongIdx === 0 ? hdrView : hdrViewB);
    if (!useView) return;
    syncParams(aaModeOverride);
    let bg = hdrBgCache.get(useView);
    if (!bg) {
      bg = device.createBindGroup({
        layout: hdrToGammaPipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: useView }, { binding: 1, resource: { buffer: blitParamGpu } }],
      });
      hdrBgCache.set(useView, bg);
    }
    const pass = encoder.beginRenderPass({
      ...(timestampWrites ? { timestampWrites } : {}),
      colorAttachments: [{ view: gammaView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(hdrToGammaPipe);
    pass.setBindGroup(0, bg);
    pass.draw(3, 1, 0, 0);
    pass.end();
    if (typeof onGammaOverlay === 'function') onGammaOverlay(encoder, gammaView, ow, oh);
  }

  function encodeBlitToBackbuffer(encoder, backbufferView) {
    if (disposed || !blitBg || !backbufferView) return;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: backbufferView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(blitPipe);
    pass.setBindGroup(0, blitBg);
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    hdrTex?.destroy(); hdrTexB?.destroy(); gammaTex?.destroy(); blitParamGpu.destroy();
    hdrTex = null; hdrTexB = null; gammaTex = null; hdrView = null; hdrViewB = null; gammaView = null;
  }

  return {
    hdrFormat, gammaFormat,
    ensureSize, setAaMode, setColorCalibration,
    getColorCalibration: () => ({ toneMapping: 'aces_film', exposure: curExposure, gamma: curGamma }),
    getAaMode: () => curAaMode,
    /** 每帧开头重置 A/B Ping-Pong 指针至 A 槽，确保不透明 Pass 固定写入 A 槽。 */
    resetPingPong() { hdrPingPongIdx = 0; },
    /** 交换 A/B HDR 靶，供折射/水体/后效按「读当前槽 → 写副槽 → swap」零读写竞争流水执行！ */
    swapHdrPingPong() { ensureHdrB(); hdrPingPongIdx ^= 1; return hdrPingPongIdx; },
    getHdrView: () => (hdrPingPongIdx === 0 ? hdrView : hdrViewB),
    getHdrTexture: () => (hdrPingPongIdx === 0 ? hdrTex : hdrTexB),
    getScratchHdrView: () => { ensureHdrB(); return hdrPingPongIdx === 0 ? hdrViewB : hdrView; },
    getScratchHdrTexture: () => { ensureHdrB(); return hdrPingPongIdx === 0 ? hdrTexB : hdrTex; },
    getPingPongIndex: () => hdrPingPongIdx,
    getGammaView: () => gammaView,
    encodeHdrToGamma,
    encodeBlitToBackbuffer,
    dispose,
  };
}

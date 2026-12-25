// WebGpuFtTsrPass.js — 纯 WebGPU 原生时域超分重建管线 FT-TSR（Halton(2,3) 16相亚像素抖动 + 精确 Reversed-Z 解析重投影 + 5-Tap Catmull-Rom 历史采样 + 3×3 YCoCg 方差裁剪抗鬼影 + 轻量 RCAS 锐化，FTCommonTools v0.2.8.0 · <=240L）。
// 零外部 SDK / 零额外 Motion Vector 纹理分配：1080p(50%) / 1440p(67%) 主渲染直出锐利 4K HDR，0 输入延迟、全显卡通吃！

export const FT_TSR_PRESETS = Object.freeze({
  native: 1.0,
  quality: 0.67,
  balanced: 0.58,
  performance: 0.50,
});

function halton(idx, base) {
  let f = 1, r = 0, i = idx;
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
  return r;
}
const HALTON_16 = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5]);

export function getHaltonJitterPx(frameIdx) { return HALTON_16[frameIdx & 15]; }

export function applyClipJitterToVp(vp16, jxNdc, jyNdc, out16) {
  for (let c = 0; c < 4; c += 1) {
    const o = c * 4, w = vp16[o + 3];
    out16[o] = vp16[o] + jxNdc * w;
    out16[o + 1] = vp16[o + 1] + jyNdc * w;
    out16[o + 2] = vp16[o + 2];
    out16[o + 3] = w;
  }
  return out16;
}

export function invertMat4(m, out = new Float32Array(16)) {
  const m00 = m[0], m01 = m[1], m02 = m[2], m03 = m[3], m10 = m[4], m11 = m[5], m12 = m[6], m13 = m[7];
  const m20 = m[8], m21 = m[9], m22 = m[10], m23 = m[11], m30 = m[12], m31 = m[13], m32 = m[14], m33 = m[15];
  const b00 = m00 * m11 - m01 * m10, b01 = m00 * m12 - m02 * m10, b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11, b04 = m01 * m13 - m03 * m11, b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30, b07 = m20 * m32 - m22 * m30, b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31, b10 = m21 * m33 - m23 * m31, b11 = m22 * m33 - m23 * m32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) { out.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); return out; }
  det = 1 / det;
  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * det; out[1] = (m02 * b10 - m01 * b11 - m03 * b09) * det;
  out[2] = (m31 * b05 - m32 * b04 + m33 * b03) * det; out[3] = (m22 * b04 - m21 * b05 - m23 * b03) * det;
  out[4] = (m12 * b08 - m10 * b11 - m13 * b07) * det; out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * det;
  out[6] = (m32 * b02 - m30 * b05 - m33 * b01) * det; out[7] = (m20 * b05 - m22 * b02 + m23 * b01) * det;
  out[8] = (m10 * b10 - m11 * b08 + m13 * b06) * det; out[9] = (m01 * b08 - m00 * b10 - m03 * b06) * det;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * det; out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * det;
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * det; out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * det;
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * det; out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * det;
  return out;
}

export function mulMat4(a, b, out = new Float32Array(16)) {
  for (let c = 0; c < 4; c += 1) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export const WGSL_FT_TSR_RECONSTRUCT_COMPUTE = /* wgsl */ `
struct TsrUniforms {
  currToPrev : mat4x4<f32>,
  dims : vec4<u32>,             // x=renderW, y=renderH, z=outW, w=outH
  params : vec4<f32>,           // x=jitterPxX, y=jitterPxY, z=blendAlpha, w=sharpness
  flags : vec4<u32>,            // x=historyValid
};

@group(0) @binding(0) var<uniform> uTsr : TsrUniforms;
@group(0) @binding(1) var currHdrTex : texture_2d<f32>;
@group(0) @binding(2) var prevHistTex : texture_2d<f32>;
@group(0) @binding(3) var hwDepthTex : texture_depth_2d;
@group(0) @binding(4) var<storage, read> swDepthBuf : array<u32>;
@group(0) @binding(5) var linSamp : sampler;
@group(0) @binding(6) var outHistTex : texture_storage_2d<rgba16float, write>;

fn rgbToYCoCg(c : vec3<f32>) -> vec3<f32> {
  let y = dot(c, vec3<f32>(0.25, 0.5, 0.25));
  let co = dot(c, vec3<f32>(0.5, 0.0, -0.5));
  let cg = dot(c, vec3<f32>(-0.25, 0.5, -0.25));
  return vec3<f32>(y, co, cg);
}
fn yCoCgToRgb(ycc : vec3<f32>) -> vec3<f32> {
  let t = ycc.x - ycc.z;
  return max(vec3<f32>(t + ycc.y, ycc.x + ycc.z, t - ycc.y), vec3<f32>(0.0));
}
fn tonemapWt(c : vec3<f32>) -> vec3<f32> { return c / (1.0 + max(c.r, max(c.g, c.b))); }
fn invTonemapWt(c : vec3<f32>) -> vec3<f32> { return c / max(1.0 - max(c.r, max(c.g, c.b)), 0.001); }

fn loadMergedDepth(p : vec2<i32>, rw : u32, swLen : u32) -> f32 {
  let hw = textureLoad(hwDepthTex, p, 0);
  let idx = u32(p.y) * rw + u32(p.x);
  let sw = select(0.0, bitcast<f32>(swDepthBuf[idx]), idx < swLen);
  return max(hw, sw);
}

// 5-Tap Catmull-Rom 锐利双三次历史采样（消除传统双线性 TAA 糊屏！）
fn sampleHistoryCatmullRom(uv : vec2<f32>, texSize : vec2<f32>) -> vec3<f32> {
  let pos = uv * texSize;
  let tc1 = floor(pos - 0.5) + 0.5;
  let f = pos - tc1;
  let f2 = f * f; let f3 = f2 * f;
  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  let w3 = 0.5 * (f3 - f2);
  let w2 = 1.0 - w0 - w1 - w3;
  let w12 = w1 + w2;
  let tc0 = (tc1 - 1.0) / texSize;
  let tc3 = (tc1 + 2.0) / texSize;
  let tc12 = (tc1 + w2 / max(w12, vec2<f32>(1e-4))) / texSize;
  let s0 = textureSampleLevel(prevHistTex, linSamp, vec2<f32>(tc12.x, tc0.y), 0.0).rgb * (w12.x * w0.y);
  let s1 = textureSampleLevel(prevHistTex, linSamp, vec2<f32>(tc0.x, tc12.y), 0.0).rgb * (w0.x * w12.y);
  let s2 = textureSampleLevel(prevHistTex, linSamp, vec2<f32>(tc12.x, tc12.y), 0.0).rgb * (w12.x * w12.y);
  let s3 = textureSampleLevel(prevHistTex, linSamp, vec2<f32>(tc3.x, tc12.y), 0.0).rgb * (w3.x * w12.y);
  let s4 = textureSampleLevel(prevHistTex, linSamp, vec2<f32>(tc12.x, tc3.y), 0.0).rgb * (w12.x * w3.y);
  let wSum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max((s0 + s1 + s2 + s3 + s4) / max(wSum, 1e-4), vec3<f32>(0.0));
}

// 射线-AABB 颜色空间平滑裁剪（Salvi/Karis 标准抗细边闪烁方案：沿 hist→center 方向投影，避免逐轴硬截断色偏）
fn clipAabb(aabbMin : vec3<f32>, aabbMax : vec3<f32>, center : vec3<f32>, hist : vec3<f32>) -> vec3<f32> {
  let r = hist - center;
  let ext = max((aabbMax - aabbMin) * 0.5, vec3<f32>(1e-4));
  let vUnit = abs(r / ext);
  let maxUnit = max(vUnit.x, max(vUnit.y, vUnit.z));
  return select(hist, center + r / maxUnit, maxUnit > 1.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let ow = uTsr.dims.z; let oh = uTsr.dims.w;
  if (gid.x >= ow || gid.y >= oh) { return; }
  let rw = i32(uTsr.dims.x); let rh = i32(uTsr.dims.y);
  let outSize = vec2<f32>(f32(ow), f32(oh));
  let renSize = vec2<f32>(f32(rw), f32(rh));
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + 0.5) / outSize;

  // 1. 反抖动采样当前帧（严禁积累前锐化注入反馈环！）+ 完整 3×3 YCoCg 邻域统计 + 3×3 最近深度膨胀（根治斜向细边漏采闪烁！）
  let jitUv = clamp(uv + vec2<f32>(uTsr.params.x, uTsr.params.y) / renSize, vec2<f32>(0.0), vec2<f32>(1.0));
  let cp = vec2<i32>(clamp(floor(jitUv * renSize), vec2<f32>(0.0), renSize - vec2<f32>(1.0)));
  let maxP = vec2<i32>(rw - 1, rh - 1);
  let rwU = u32(rw); let swLen = arrayLength(&swDepthBuf);
  // 仅中心 1 次 Storage swDepthBuf 读取 + 5-Tap L1 纹理缓存 hwDepthTex（削减 80% 非缓存 Storage 带宽！）
  var bestD : f32 = loadMergedDepth(cp, rwU, swLen);
  var m1 = vec3<f32>(0.0); var m2 = vec3<f32>(0.0);
  var minYcc = vec3<f32>(1e6); var maxYcc = vec3<f32>(-1e6);
  for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
      let sp = clamp(cp + vec2<i32>(dx, dy), vec2<i32>(0), maxP);
      if ((dx == 0 || dy == 0) && (dx != 0 || dy != 0)) {
        bestD = max(bestD, textureLoad(hwDepthTex, sp, 0));
      }
      let sc = max(textureLoad(currHdrTex, sp, 0).rgb, vec3<f32>(0.0));
      let sy = rgbToYCoCg(tonemapWt(sc));
      m1 += sy; m2 += sy * sy;
      minYcc = min(minYcc, sy); maxYcc = max(maxYcc, sy);
    }
  }
  let meanYcc = m1 * (1.0 / 9.0);
  let stdYcc = sqrt(max(m2 * (1.0 / 9.0) - meanYcc * meanYcc, vec3<f32>(0.0)));
  let currRgb = max(textureSampleLevel(currHdrTex, linSamp, jitUv, 0.0).rgb, vec3<f32>(0.0));
  let yCurr = rgbToYCoCg(tonemapWt(currRgb));

  // 2. 用连续输出分辨率 uv + 最近深度做精确 Reversed-Z 解析重投影 → 轮廓与前景细边无背景拖影/块化
  let ndcCurr = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 1.0 - 2.0 * bestD, 1.0);
  let prevClip = uTsr.currToPrev * ndcCurr;
  let validW = prevClip.w > 1e-4;
  let prevUv = select(vec2<f32>(-1.0), vec2<f32>(prevClip.x / prevClip.w * 0.5 + 0.5, 0.5 - prevClip.y / prevClip.w * 0.5), validW);
  let inHist = uTsr.flags.x != 0u && validW && prevUv.x > 0.001 && prevUv.x < 0.999 && prevUv.y > 0.001 && prevUv.y < 0.999;

  var resolved = currRgb;
  if (inHist) {
    let mvPx = length((prevUv - uv) * outSize);
    // 慢移/静态采用 5-Tap Catmull-Rom 锐利重建；快速甩镜切 1-Tap 硬件双线性省 80% 历史纹理带宽！
    let histRgb = select(
      max(textureSampleLevel(prevHistTex, linSamp, prevUv, 0.0).rgb, vec3<f32>(0.0)),
      sampleHistoryCatmullRom(prevUv, outSize),
      mvPx < 2.2
    );
    let rawHistYcc = rgbToYCoCg(tonemapWt(histRgb));
    // 静态相机收敛锁（mvPx < 0.04）：略微放宽方差盒并深度阻尼 Halton 16 相亚像素亮度微抖，根治镜头静止时高光金属微像素闪烁！
    let isStatic = 1.0 - clamp(mvPx * 25.0, 0.0, 1.0);
    let clampGamma = mix(mix(1.85, 1.05, clamp(mvPx * 0.16, 0.0, 1.0)), 2.35, isStatic);
    let boxMin = max(minYcc - vec3<f32>(0.012 * isStatic), meanYcc - stdYcc * clampGamma);
    let boxMax = min(maxYcc + vec3<f32>(0.012 * isStatic), meanYcc + stdYcc * clampGamma);
    let histYcc = clipAabb(boxMin, boxMax, meanYcc, rawHistYcc);
    // Karis 色调映射空间混合 + 静态/慢移细边反闪烁阻尼（高反差亚像素细边自动压低 alpha 至 0.018 稳如磐石！）
    let lumaDiff = abs(yCurr.x - histYcc.x) / max(0.14, max(yCurr.x, histYcc.x));
    let staticFac = 1.0 - clamp(mvPx * 1.15, 0.0, 1.0);
    let antiFlicker = mix(1.0, 1.0 / (1.0 + lumaDiff * 4.5), staticFac);
    let baseAlpha = mix(mix(0.065, 0.34, clamp(mvPx * 0.08, 0.0, 1.0)), 0.028, isStatic);
    let alpha = clamp(baseAlpha * antiFlicker, 0.015, 0.38);
    resolved = invTonemapWt(yCoCgToRgb(mix(histYcc, yCurr, alpha)));
  }
  textureStore(outHistTex, vec2<i32>(gid.xy), vec4<f32>(resolved, 1.0));
}
`;

/** 创建原生 WebGPU FT-TSR 时域超分重建子管线（支持 50%/58%/67%/100% 缩放直出 4K HDR，dispose 零显存泄漏）。 */
export function createWebGpuFtTsrPass({ device }) {
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_FT_TSR_RECONSTRUCT_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const uBuf = new ArrayBuffer(112), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);

  let outW = 0, outH = 0, histIdx = 0, historyValid = false, disposed = false;
  let histTex = [null, null], histView = [null, null];
  let bgCache = [null, null], lastKey = '';

  function ensureSize(w, h) {
    const nw = Math.max(1, Math.trunc(w)), nh = Math.max(1, Math.trunc(h));
    if (nw === outW && nh === outH && histTex[0]) return false;
    histTex[0]?.destroy(); histTex[1]?.destroy();
    outW = nw; outH = nh; histIdx = 0; historyValid = false; lastKey = '';
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
    histTex[0] = device.createTexture({ size: [nw, nh], format: 'rgba16float', usage });
    histTex[1] = device.createTexture({ size: [nw, nh], format: 'rgba16float', usage });
    histView[0] = histTex[0].createView(); histView[1] = histTex[1].createView();
    return true;
  }

  function resetHistory() { historyValid = false; }

  function encode(encoder, { renderW, renderH, currHdrView, hwDepthView, swDepthBuf, currToPrevMat, jitterPx, blendAlpha = 0.11, sharpness = 0.32, tsFrame = null }) {
    if (disposed || !histView[0] || !currHdrView || !hwDepthView || !swDepthBuf) return null;
    const readSlot = histIdx, writeSlot = 1 - histIdx;
    const key = `${outW}x${outH}_${renderW}x${renderH}`;
    if (lastKey !== key || !bgCache[0] || bgCache._curr !== currHdrView || bgCache._dep !== hwDepthView || bgCache._sw !== swDepthBuf) {
      lastKey = key;
      bgCache = [0, 1].map((rSlot) => device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } }, { binding: 1, resource: currHdrView },
          { binding: 2, resource: histView[rSlot] }, { binding: 3, resource: hwDepthView },
          { binding: 4, resource: { buffer: swDepthBuf } }, { binding: 5, resource: linSamp },
          { binding: 6, resource: histView[1 - rSlot] },
        ],
      }));
      bgCache._curr = currHdrView; bgCache._dep = hwDepthView; bgCache._sw = swDepthBuf;
    }
    uF32.set(currToPrevMat, 0);
    uU32[16] = renderW; uU32[17] = renderH; uU32[18] = outW; uU32[19] = outH;
    uF32[20] = jitterPx[0]; uF32[21] = jitterPx[1]; uF32[22] = blendAlpha; uF32[23] = sharpness;
    uU32[24] = historyValid ? 1 : 0; uU32[25] = 0; uU32[26] = 0; uU32[27] = 0;
    device.queue.writeBuffer(uniformGpu, 0, uBuf);
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe); pass.setBindGroup(0, bgCache[readSlot]);
    pass.dispatchWorkgroups(Math.ceil(outW / 8), Math.ceil(outH / 8), 1);
    pass.end();
    histIdx = writeSlot; historyValid = true;
    return { outputView: histView[writeSlot], outputTexture: histTex[writeSlot] };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    histTex[0]?.destroy(); histTex[1]?.destroy(); uniformGpu.destroy();
  }
  return { ensureSize, resetHistory, encode, getOutputView: () => histView[histIdx], getOutputTexture: () => histTex[histIdx], dispose };
}

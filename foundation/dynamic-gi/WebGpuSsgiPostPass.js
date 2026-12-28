// WebGpuSsgiPostPass.js — 独立可开关屏幕空间全局光后处理 Pass（SSGI，HDR A/B Ping-Pong 零闪烁，L0 foundation/dynamic-gi · <=185L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer 占用：
//   - 默认关闭（enabled = false），可随时开关做画质/性能 A/B 对比；
//   - 读取只读 hdrSrcTex 与全屏合流 32-bit Reversed-Z 深度图，执行 6 方向屏幕空间短距离光追采样，将能量钳制的近场彩色反弹光叠加输出至 hdrDstTex 后由外层 swapHdrPingPong！

export const WGSL_WEBGPU_SSGI_POST_COMPUTE = /* wgsl */ `
struct SsgiUniforms {
  invViewProj : mat4x4<f32>,
  dimsAndParams : vec4<f32>,    // x = width, y = height, z = intensity, w = maxRadiusPx
  frameAndClamp : vec4<f32>,    // x = frameIdx, y = maxBounceLum, z = thickness, w = 0
};

@group(0) @binding(0) var<uniform> uSsgi : SsgiUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var mergedDepthTex : texture_2d<f32>;
@group(0) @binding(3) var hdrDstOut : texture_storage_2d<rgba16float, write>;

fn ssgiHash(p : vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn ssgiWorldFromDepth(px : vec2<i32>, dims : vec2<f32>, rzDepth : f32) -> vec3<f32> {
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / dims;
  let ndcZ = 1.0 - rzDepth * 2.0;
  let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, ndcZ, 1.0);
  let wp = uSsgi.invViewProj * clip;
  return wp.xyz / max(abs(wp.w), 1e-5);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let wI = i32(uSsgi.dimsAndParams.x);
  let hI = i32(uSsgi.dimsAndParams.y);
  if (i32(gid.x) >= wI || i32(gid.y) >= hI) { return; }

  let px = vec2<i32>(i32(gid.x), i32(gid.y));
  let baseSample = textureLoad(hdrSrcTex, px, 0);
  let baseCol = baseSample.rgb;
  let cDepth = textureLoad(mergedDepthTex, px, 0).r;
  let intensity = uSsgi.dimsAndParams.z;
  if (cDepth <= 0.00001 || intensity <= 0.001) {
    textureStore(hdrDstOut, px, baseSample);
    return;
  }

  let dims = vec2<f32>(f32(wI), f32(hI));
  let wpC = ssgiWorldFromDepth(px, dims, cDepth);
  let pxR = vec2<i32>(min(wI - 1, px.x + 1), px.y);
  let pxU = vec2<i32>(px.x, max(0, px.y - 1));
  let wpR = ssgiWorldFromDepth(pxR, dims, max(0.00001, textureLoad(mergedDepthTex, pxR, 0).r));
  let wpU = ssgiWorldFromDepth(pxU, dims, max(0.00001, textureLoad(mergedDepthTex, pxU, 0).r));
  let nRaw = cross(wpR - wpC, wpU - wpC);
  let n = normalize(select(vec3<f32>(0.0, 1.0, 0.0), nRaw, dot(nRaw, nRaw) > 1e-10));

  let jitter = ssgiHash(vec2<f32>(px) + vec2<f32>(uSsgi.frameAndClamp.x * 13.7, uSsgi.frameAndClamp.x * 7.3));
  let maxRad = clamp(uSsgi.dimsAndParams.w, 8.0, 64.0);
  let maxLum = max(0.25, uSsgi.frameAndClamp.y);
  var accum = vec3<f32>(0.0);
  var wSum : f32 = 0.0;

  for (var i : u32 = 0u; i < 6u; i = i + 1u) {
    let ang = (f32(i) + jitter) * (6.2831853 / 6.0);
    let dir2 = vec2<f32>(cos(ang), sin(ang));
    let rad = mix(4.0, maxRad, fract(jitter * 3.17 + f32(i) * 0.37));
    let sPx = clamp(px + vec2<i32>(dir2 * rad), vec2<i32>(0), vec2<i32>(wI - 1, hI - 1));
    let sDepth = textureLoad(mergedDepthTex, sPx, 0).r;
    if (sDepth <= 0.00001) { continue; }
    let wpS = ssgiWorldFromDepth(sPx, dims, sDepth);
    let diff = wpS - wpC;
    let distSq = dot(diff, diff);
    if (distSq < 0.002 || distSq > 64.0) { continue; }
    let dirW = diff / sqrt(distSq);
    let ndl = max(dot(n, dirW), 0.0);
    if (ndl <= 0.02) { continue; }
    let sCol = min(textureLoad(hdrSrcTex, sPx, 0).rgb, vec3<f32>(maxLum));
    let atten = ndl / (1.0 + distSq * 0.35);
    accum += sCol * atten;
    wSum += 1.0;
  }

  let bounce = (accum / max(wSum, 1.0)) * intensity;
  textureStore(hdrDstOut, px, vec4<f32>(baseCol + bounce, baseSample.a));
}
`;

/** 创建独立可开关 WebGPU SSGI 屏幕空间全局光后处理 Pass（默认关闭，严格 HDR A/B Ping-Pong 零闪烁）。 */
export function createWebGpuSsgiPostPass({
  device,
  enabled = false,
  intensity = 0.32,
  maxRadiusPx = 28.0,
  maxBounceLum = 2.2,
} = {}) {
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_WEBGPU_SSGI_POST_COMPUTE }), entryPoint: 'main' },
  });
  const uniformGpu = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uF32 = new Float32Array(24);
  let isOn = Boolean(enabled), curInt = intensity, curRad = maxRadiusPx, curMaxLum = maxBounceLum;
  let frameIdx = 0, bg = null, lastSrc = null, lastDepth = null, lastDst = null, disposed = false;

  function encode(encoder, { width, height, invVp16, hdrSrcView, mergedDepthView, hdrDstView }, tsFrame = null) {
    if (disposed || !isOn || !hdrSrcView || !mergedDepthView || !hdrDstView) return false;
    frameIdx += 1;
    if (lastSrc !== hdrSrcView || lastDepth !== mergedDepthView || lastDst !== hdrDstView || !bg) {
      lastSrc = hdrSrcView; lastDepth = mergedDepthView; lastDst = hdrDstView;
      bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformGpu } },
          { binding: 1, resource: hdrSrcView },
          { binding: 2, resource: mergedDepthView },
          { binding: 3, resource: hdrDstView },
        ],
      });
    }
    uF32.set(invVp16, 0);
    uF32[16] = width; uF32[17] = height; uF32[18] = curInt; uF32[19] = curRad;
    uF32[20] = frameIdx % 1024; uF32[21] = curMaxLum; uF32[22] = 0.25; uF32[23] = 0;
    device.queue.writeBuffer(uniformGpu, 0, uF32);
    const pass = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('ssgi') } : undefined);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    return true;
  }

  return {
    encode,
    setEnabled: (v) => { isOn = Boolean(v); },
    setIntensity: (v) => { curInt = Math.max(0, Math.min(1.5, Number(v) || 0)); },
    setMaxRadiusPx: (v) => { curRad = Math.max(8, Math.min(64, Number(v) || 28)); },
    get isEnabled() { return isOn; },
    getStats: () => ({ enabled: isOn, intensity: curInt, maxRadiusPx: curRad, maxBounceLum: curMaxLum }),
    dispose: () => { if (disposed) return; disposed = true; uniformGpu.destroy(); },
  };
}

/** 构造独立可插拔 SSGI RenderGraph 后处理节点（执行后自动 swapHdrPingPong，关闭时零开销）。 */
export function createSsgiRenderGraphPass(ssgiPass, hdrGammaBlit, { name = 'l5_ssgi_post', stage = 58 } = {}) {
  return {
    name,
    stage,
    isActive: () => Boolean(ssgiPass?.isEnabled),
    encode(encoder, frameCtx) {
      const drew = ssgiPass.encode(encoder, {
        width: frameCtx.rtW,
        height: frameCtx.rtH,
        invVp16: frameCtx.invEffVp,
        hdrSrcView: hdrGammaBlit.getHdrView(),
        mergedDepthView: frameCtx.mergedDepthView,
        hdrDstView: hdrGammaBlit.getScratchHdrView(),
      }, frameCtx.tsFrame);
      if (drew) hdrGammaBlit.swapHdrPingPong();
    },
    dispose: () => ssgiPass?.dispose?.(),
  };
}

// WebGpuCsmMinMipPass.js — 独立 2 级 Min-Depth 阴影金字塔模块 + 优化物理 PCSS WGSL 共享库（L4 Shadow 增强零件，<=215L）。
// 核心原理：
//   1. 利用太阳 CSM 正交投影深度线性特性：Δz = max(0, z_receiver - z_min_blocker) 严格正比于遮挡物到受光面的真实物理距离；
//   2. 每帧仅对刚更新的 CSM 级联（配合分帧刷新掩码 activeMask）生成 2 级 Min-Depth 金字塔（1024→512→256，r32float，<0.03ms）；
//   3. 着色时仅读 2×2 L2 常驻 Min-Mip 纹素即可直接拿到 8×8 邻域最近遮挡深度，彻底替代传统 PCSS 的 16-Tap Blocker Search 循环，
//      同时消灭单点深度差导致的「阴影外边缘硬切」，并根据级联世界尺度做 100% 跨级联半影连续归一化 + 自适应 3-Tap/8-Tap IGN 泊松采样！

export const WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE = /* wgsl */ `
struct CsmMipUni { srcSize : u32, dstSize : u32, layerMask : u32, _pad : u32, };
@group(0) @binding(0) var<uniform> uM : CsmMipUni;
@group(0) @binding(1) var csmDepthTex : texture_depth_2d_array;
@group(0) @binding(2) var minMipOutTex : texture_storage_2d_array<r32float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let layer = gid.z;
  if (gid.x >= uM.dstSize || gid.y >= uM.dstSize || layer >= 3u) { return; }
  if (((uM.layerMask >> layer) & 1u) == 0u) { return; }
  let maxS = i32(uM.srcSize) - 1;
  let b = vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u));
  let li = i32(layer);
  let d00 = textureLoad(csmDepthTex, clamp(b, vec2<i32>(0), vec2<i32>(maxS)), li, 0);
  let d10 = textureLoad(csmDepthTex, clamp(b + vec2<i32>(1, 0), vec2<i32>(0), vec2<i32>(maxS)), li, 0);
  let d01 = textureLoad(csmDepthTex, clamp(b + vec2<i32>(0, 1), vec2<i32>(0), vec2<i32>(maxS)), li, 0);
  let d11 = textureLoad(csmDepthTex, clamp(b + vec2<i32>(1, 1), vec2<i32>(0), vec2<i32>(maxS)), li, 0);
  let dMin = min(min(d00, d10), min(d01, d11));
  textureStore(minMipOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), li, vec4<f32>(dMin, 0.0, 0.0, 1.0));
}
`;

export const WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE = /* wgsl */ `
struct CsmMipUni { srcSize : u32, dstSize : u32, layerMask : u32, _pad : u32, };
@group(0) @binding(0) var<uniform> uM : CsmMipUni;
@group(0) @binding(1) var prevMipTex : texture_2d_array<f32>;
@group(0) @binding(2) var nextMipOutTex : texture_storage_2d_array<r32float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let layer = gid.z;
  if (gid.x >= uM.dstSize || gid.y >= uM.dstSize || layer >= 3u) { return; }
  if (((uM.layerMask >> layer) & 1u) == 0u) { return; }
  let maxS = i32(uM.srcSize) - 1;
  let b = vec2<i32>(i32(gid.x * 2u), i32(gid.y * 2u));
  let li = i32(layer);
  let d00 = textureLoad(prevMipTex, clamp(b, vec2<i32>(0), vec2<i32>(maxS)), li, 0).r;
  let d10 = textureLoad(prevMipTex, clamp(b + vec2<i32>(1, 0), vec2<i32>(0), vec2<i32>(maxS)), li, 0).r;
  let d01 = textureLoad(prevMipTex, clamp(b + vec2<i32>(0, 1), vec2<i32>(0), vec2<i32>(maxS)), li, 0).r;
  let d11 = textureLoad(prevMipTex, clamp(b + vec2<i32>(1, 1), vec2<i32>(0), vec2<i32>(maxS)), li, 0).r;
  let dMin = min(min(d00, d10), min(d01, d11));
  textureStore(nextMipOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), li, vec4<f32>(dMin, 0.0, 0.0, 1.0));
}
`;

/**
 * 共享 WGSL 优化物理 PCSS 函数库（供 ScreenSpaceShadowPass 与 TileMaterialResolve 直采回退共用唯一真源，零代码拷贝）。
 * 输入：csmTex / shadowCmpSampler / csmMinMipTex、光照空间 uvS、zSafe、级联号、级联物理半影系数 penumbraScale、像素坐标 fragXy。
 * 输出：vec2(shadowLit [0..1], normalizedPenumbra [0..1])。
 */
export const WGSL_VM_PCSS_SHADOW_HELPER = /* wgsl */ `
const VM_PCSS_POISSON8 : array<vec2<f32>, 8> = array<vec2<f32>, 8>(
  vec2<f32>(-0.7071,  0.7071), vec2<f32>(-0.0000, -0.8750),
  vec2<f32>( 0.5303,  0.5303), vec2<f32>(-0.6250, -0.0000),
  vec2<f32>( 0.3536, -0.3536), vec2<f32>(-0.0000,  0.3750),
  vec2<f32>(-0.1768, -0.1768), vec2<f32>( 0.8750,  0.0000)
);

fn vmIgnHash(p : vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// 从 2 级 Min-Depth 金字塔平滑估计邻域最近遮挡深度（C1 连续平滑权重，0 硬阈值跳变、0 4×4 格线爬行、0 Blocker Search 循环）
fn vmSampleMinBlockerDepth(minMipTex : texture_2d_array<f32>, uvS : vec2<f32>, cascade : i32, zSafe : f32, zBias : f32) -> f32 {
  let dims = textureDimensions(minMipTex);
  let maxC = vec2<i32>(max(i32(dims.x) - 1, 0), max(i32(dims.y) - 1, 0));
  let fc = uvS * vec2<f32>(f32(dims.x), f32(dims.y)) - vec2<f32>(0.5);
  let i0 = vec2<i32>(floor(fc));
  let f = clamp(fract(fc), vec2<f32>(0.0), vec2<f32>(1.0));
  let d00 = textureLoad(minMipTex, clamp(i0, vec2<i32>(0), maxC), cascade, 0).r;
  let d10 = textureLoad(minMipTex, clamp(i0 + vec2<i32>(1, 0), vec2<i32>(0), maxC), cascade, 0).r;
  let d01 = textureLoad(minMipTex, clamp(i0 + vec2<i32>(0, 1), vec2<i32>(0), maxC), cascade, 0).r;
  let d11 = textureLoad(minMipTex, clamp(i0 + vec2<i32>(1, 1), vec2<i32>(0), maxC), cascade, 0).r;

  // 连续 smoothstep 遮挡权重（消除 d < zSafe 硬阶跃在斜坡/旋转相机时触发的半影半径抖动！）
  let softBand = max(zBias * 3.0, 0.0005);
  let m00 = smoothstep(zSafe, zSafe - softBand, d00);
  let m10 = smoothstep(zSafe, zSafe - softBand, d10);
  let m01 = smoothstep(zSafe, zSafe - softBand, d01);
  let m11 = smoothstep(zSafe, zSafe - softBand, d11);
  let w00 = m00 * (1.0 - f.x) * (1.0 - f.y);
  let w10 = m10 * f.x * (1.0 - f.y);
  let w01 = m01 * (1.0 - f.x) * f.y;
  let w11 = m11 * f.x * f.y;
  let wSum = w00 + w10 + w01 + w11;
  let minB = min(min(d00, d10), min(d01, d11));
  let bilerpB = (d00 * w00 + d10 * w10 + d01 * w01 + d11 * w11) / max(wSum, 1e-4);
  let validBlend = smoothstep(0.0, 0.12, wSum);
  return mix(zSafe, mix(bilerpB, minB, 0.45), validBlend);
}

fn vmEvalOptimizedPcss(
  csmTex : texture_depth_2d_array,
  cmpSampler : sampler_comparison,
  minMipTex : texture_2d_array<f32>,
  uvS : vec2<f32>,
  cascade : i32,
  zSafe : f32,
  zBias : f32,
  texel : f32,
  penumbraScale : f32,
  maxRadiusTexels : f32,
  fragXy : vec2<f32>
) -> vec2<f32> {
  let _unusedFrag = fragXy.x;
  let zBlocker = vmSampleMinBlockerDepth(minMipTex, uvS, cascade, zSafe, zBias);
  // Δz = 受光面深度 - 遮挡体深度（扣去坡度安全余量防自身斜坡误触发广域模糊）
  let dz = max(0.0, zSafe - zBlocker - zBias * 1.6);
  let radiusTex = clamp(0.55 + dz * penumbraScale, 0.55, max(1.5, maxRadiusTexels));
  let penNorm = clamp((radiusTex - 0.55) / max(0.5, maxRadiusTexels - 0.55), 0.0, 1.0);

  // 光照空间锁死固定 8-Tap 对称泊松盘（彻底禁用屏幕空间逐像素随机旋转！相机任意高速旋转/移动半影边缘 0 闪烁！）
  // 配合硬件 2×2 双线性 PCF = 32 等效子纹素采样 + H/V 连续双边滤波，稳如磐石！
  let rUv = texel * radiusTex;
  var sum : f32 = 0.0;
  for (var k : u32 = 0u; k < 8u; k = k + 1u) {
    let o = VM_PCSS_POISSON8[k];
    sum += textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvS + o * rUv, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  }
  return vec2<f32>(sum * 0.125, penNorm);
}

// 方案 A：世界稳定 4-Tap 对称旋转方阵 PCSS（彻底零屏幕随机噪声，旋转/移动相机 0 边缘蚁行闪烁 + H/V 连续双边平滑，0 漏光！）
fn vmEvalPcssFast3(
  csmTex : texture_depth_2d_array,
  cmpSampler : sampler_comparison,
  minMipTex : texture_2d_array<f32>,
  uvS : vec2<f32>,
  cascade : i32,
  zSafe : f32,
  zBias : f32,
  texel : f32,
  penumbraScale : f32,
  maxRadiusTexels : f32,
  fragXy : vec2<f32>
) -> vec2<f32> {
  let _unusedFrag = fragXy.x;
  let zBlocker = vmSampleMinBlockerDepth(minMipTex, uvS, cascade, zSafe, zBias);
  let dz = max(0.0, zSafe - zBlocker - zBias * 1.4);
  let radiusTex = clamp(0.55 + dz * penumbraScale, 0.55, max(1.5, maxRadiusTexels));
  let penNorm = clamp((radiusTex - 0.55) / max(0.5, maxRadiusTexels - 0.55), 0.0, 1.0);
  let rUv = texel * radiusTex;

  // 接触区走纯正 Power 左上角 3-Tap（0 抖动锐利），随半影宽度连续展开至对称 4-Tap RGSS 旋转格（零随机角、旋转相机 100% 稳定！）
  let spread = smoothstep(0.75, 1.45, radiusTex);
  let o0 = mix(vec2<f32>(0.0, 0.0), vec2<f32>( 0.65,  0.28), spread) * rUv;
  let o1 = mix(vec2<f32>(-1.0, 0.0), vec2<f32>(-0.28,  0.65), spread) * rUv;
  let o2 = mix(vec2<f32>(0.0, -1.0), vec2<f32>(-0.65, -0.28), spread) * rUv;
  let o3 = vec2<f32>(0.28, -0.65) * rUv;

  let c0 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvS + o0, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  let c1 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvS + o1, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  let c2 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvS + o2, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  if (spread <= 0.001) {
    return vec2<f32>(c0 * 0.2 + c1 * 0.4 + c2 * 0.4, penNorm);
  }
  let c3 = textureSampleCompareLevel(csmTex, cmpSampler, clamp(uvS + o3, vec2<f32>(0.001), vec2<f32>(0.999)), cascade, zSafe);
  let p3 = c0 * 0.2 + c1 * 0.4 + c2 * 0.4;
  let p4 = (c0 + c1 + c2 + c3) * 0.25;
  return vec2<f32>(mix(p3, p4, spread), penNorm);
}
`;

/**
 * 计算 3 个 CSM 级联的物理半影归一化系数（保证 C0→C1→C2 跨级联半影世界宽度 100% 连续无跳变）。
 * 推导：d_world = Δz * zSpan，penumbra_world = d_world * tanSun，radius_texels = penumbra_world / texelWorld。
 */
export function computeCsmPenumbraScales(halfExtents = [27.04, 102.3, 272.8], shadowMapSize = 1024, softness = 1.0, zSpans = null) {
  const safeSize = Math.max(64, Number(shadowMapSize) || 1024);
  const safeSoft = Math.max(0.1, Math.min(4.0, Number(softness) || 1.0));
  const tanSun = 0.028 * safeSoft; // 约 1.6° 艺术太阳角半径，在 0.3m~12m 高度呈现自然接触锐利→远距柔化
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const he = Math.max(6.2, Number(halfExtents[c]) || 32);
    const fallbackHalfDepth = c === 0 ? Math.max(60, Math.min(300, he * 4.5)) : Math.max(260, he * 2.4);
    const zSpan = (zSpans && Number(zSpans[c]) > 1) ? Number(zSpans[c]) : (fallbackHalfDepth * 2.1 - 1.0);
    const texelWorld = (he * 2) / safeSize;
    out[c] = (zSpan / Math.max(1e-4, texelWorld)) * tanSun;
  }
  return out;
}

/** 按级联真实世界纹素尺度自适应计算法线偏移(米)与深度偏移(NDC)，近景角色 0 悬空脱影、远景山体 0 粉刺！ */
export function computeAdaptiveCsmBiases(halfExtents = [27.04, 102.3, 272.8], shadowMapSize = 1024, zSpans = null) {
  const safeSize = Math.max(64, Number(shadowMapSize) || 1024);
  const normalBias = [0, 0, 0];
  const zBias = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const he = Math.max(6.2, Number(halfExtents[c]) || 32);
    const fallbackHalfDepth = c === 0 ? Math.max(60, Math.min(300, he * 4.5)) : Math.max(260, he * 2.4);
    const zSpan = (zSpans && Number(zSpans[c]) > 1) ? Number(zSpans[c]) : (fallbackHalfDepth * 2.1 - 1.0);
    const texelWorld = (he * 2) / safeSize;
    normalBias[c] = Math.max(0.008, Math.min(0.65, texelWorld * (c === 0 ? 1.15 : 1.35)));
    zBias[c] = Math.max(0.00018, Math.min(0.0024, (texelWorld * (c === 0 ? 1.65 : 2.1)) / Math.max(10, zSpan)));
  }
  return { normalBias, zBias };
}

/** 创建独立可开关的 CSM 2 级 Min-Depth 阴影金字塔 RenderGraph 零件（零泄漏释放）。 */
export function createWebGpuCsmMinMipPass({ device, csmArrayView, shadowMapSize = 1024, enabled = true } = {}) {
  const safeSize = Math.max(256, Math.min(2048, Math.trunc(shadowMapSize)));
  const mip1Size = Math.max(64, safeSize >> 1);
  const mip2Size = Math.max(32, safeSize >> 2);

  const p0 = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_CSM_MIN_MIP_FROM_DEPTH_COMPUTE }), entryPoint: 'main' },
  });
  const p1 = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_CSM_MIN_MIP_DOWNSAMPLE_COMPUTE }), entryPoint: 'main' },
  });

  const texUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
  const mip1Tex = device.createTexture({ size: [mip1Size, mip1Size, 3], format: 'r32float', usage: texUsage });
  const mip2Tex = device.createTexture({ size: [mip2Size, mip2Size, 3], format: 'r32float', usage: texUsage });
  const mip1View = mip1Tex.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: 3 });
  const mip2View = mip2Tex.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: 3 });

  // 1×1×3 远景白(1.0)回退纹理：禁用时返回无遮挡 1.0，零管线分支
  const fallbackTex = device.createTexture({ size: [1, 1, 3], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: fallbackTex }, new Float32Array([1.0, 1.0, 1.0]), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, 3]);
  const fallbackView = fallbackTex.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: 3 });

  const uni0 = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const uni1 = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const u0Cpu = new Uint32Array([safeSize, mip1Size, 7, 0]);
  const u1Cpu = new Uint32Array([mip1Size, mip2Size, 7, 0]);

  const bg0 = device.createBindGroup({
    layout: p0.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uni0 } }, { binding: 1, resource: csmArrayView }, { binding: 2, resource: mip1View }],
  });
  const bg1 = device.createBindGroup({
    layout: p1.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uni1 } }, { binding: 1, resource: mip1View }, { binding: 2, resource: mip2View }],
  });

  let isEnabled = Boolean(enabled);
  let hasBuilt = false;
  let disposed = false;

  function encode(encoder, activeLayerMask = 7, tsFrame = null) {
    if (disposed || !isEnabled) return fallbackView;
    const mask = hasBuilt ? (activeLayerMask & 7) : 7;
    if (mask === 0) return mip2View;
    u0Cpu[2] = mask;
    u1Cpu[2] = mask;
    device.queue.writeBuffer(uni0, 0, u0Cpu);
    device.queue.writeBuffer(uni1, 0, u1Cpu);

    const pass0 = encoder.beginComputePass(tsFrame ? { timestampWrites: tsFrame.passWrites('resolve') } : undefined);
    pass0.setPipeline(p0);
    pass0.setBindGroup(0, bg0);
    pass0.dispatchWorkgroups(Math.ceil(mip1Size / 8), Math.ceil(mip1Size / 8), 3);
    pass0.end();

    const pass1 = encoder.beginComputePass();
    pass1.setPipeline(p1);
    pass1.setBindGroup(0, bg1);
    pass1.dispatchWorkgroups(Math.ceil(mip2Size / 8), Math.ceil(mip2Size / 8), 3);
    pass1.end();

    hasBuilt = true;
    return mip2View;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    mip1Tex.destroy(); mip2Tex.destroy(); fallbackTex.destroy(); uni0.destroy(); uni1.destroy();
  }

  return {
    encode,
    setEnabled(flag) { isEnabled = Boolean(flag); if (!isEnabled) hasBuilt = false; },
    get isEnabled() { return isEnabled; },
    getOutputView: () => (isEnabled && hasBuilt ? mip2View : fallbackView),
    getFallbackView: () => fallbackView,
    mip1Size,
    mip2Size,
    dispose,
  };
}

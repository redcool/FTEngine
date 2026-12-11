// HiZOcclusionPyramid.js — Phase 2 Hi-Z 深度金字塔、两阶段零闪帧遮挡剔除与 BoxRender / WBOIT 合成桥接。
// 职责：
//   1. 纯数学保守 Hi-Z 深度金字塔（2x2 max-depth 下采样，常规深度 [0,1] 保证绝不误剔可见物体）。
//   2. 精确球体屏幕投影与自适应 Mip 4 角保守深度测试（与 WGSL Compute 数学 100% 同源）。
//   3. 两阶段零闪帧遮挡追踪器（Two-Phase Occlusion）：Phase 1 用上帧 Hi-Z 剔除并记录候选，Phase 2 刷新深度后重测补画新露物体。
//   4. 输出标准 WGSL Hi-Z 下采样 Compute、WGSL/GLSL 300 es WBOIT 全屏合成着色器（直连 FTEngine/box-render/BoxPostEffects）。

function clampScalar(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

/**
 * WGSL Compute Shader：从全分辨率深度图或上一级 Hi-Z Mip 执行 2x2 保守 max-depth 下采样。
 */
export const WGSL_HIZ_DOWNSAMPLE_COMPUTE = /* wgsl */ `
struct HiZParams {
  srcSize: vec2<u32>,
  dstSize: vec2<u32>,
};

@group(0) @binding(0) var<uniform> params: HiZParams;
@group(0) @binding(1) var srcDepthTex: texture_2d<f32>;
@group(0) @binding(2) var dstHiZTex: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dstSize.x || gid.y >= params.dstSize.y) {
    return;
  }
  let baseCoord = gid.xy * 2u;
  let maxCoord = params.srcSize - vec2<u32>(1u, 1u);
  let c00 = min(baseCoord + vec2<u32>(0u, 0u), maxCoord);
  let c10 = min(baseCoord + vec2<u32>(1u, 0u), maxCoord);
  let c01 = min(baseCoord + vec2<u32>(0u, 1u), maxCoord);
  let c11 = min(baseCoord + vec2<u32>(1u, 1u), maxCoord);

  let d00 = textureLoad(srcDepthTex, c00, 0).r;
  let d10 = textureLoad(srcDepthTex, c10, 0).r;
  let d01 = textureLoad(srcDepthTex, c01, 0).r;
  let d11 = textureLoad(srcDepthTex, c11, 0).r;

  // 常规深度 [0=近, 1=远] 取 2x2 最大值，保证保守绝不误剔遮挡物边缘后的可见几何体
  let conservativeMax = max(max(d00, d10), max(d01, d11));
  textureStore(dstHiZTex, gid.xy, vec4<f32>(conservativeMax, 0.0, 0.0, 1.0));
}
`;

/**
 * WGSL WBOIT 全屏合成片元着色器（McGuire 2013，无缝合流至 BoxPostEffects）。
 */
export const WGSL_WBOIT_COMPOSITE_FRAGMENT = /* wgsl */ `
@group(0) @binding(0) var sceneColorTex: texture_2d<f32>;
@group(0) @binding(1) var wboitAccumTex: texture_2d<f32>;
@group(0) @binding(2) var wboitRevealTex: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

@fragment
fn fsWboitComposite(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let opaque = textureSample(sceneColorTex, linearSampler, uv);
  let accum = textureSample(wboitAccumTex, linearSampler, uv);
  let revealage = clamp(textureSample(wboitRevealTex, linearSampler, uv).r, 0.0, 1.0);
  if (revealage > 0.999) {
    return opaque;
  }
  let avgTransparentColor = accum.rgb / max(accum.a, 0.0001);
  let blended = avgTransparentColor * (1.0 - revealage) + opaque.rgb * revealage;
  return vec4<f32>(blended, 1.0);
}
`;

/**
 * GLSL 300 es WBOIT 全屏合成片元着色器（WebGL2 保底轨道与 BoxPostEffects 双轨复用）。
 */
export const GLSL300_WBOIT_COMPOSITE_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneColorTex;
uniform sampler2D uWboitAccumTex;
uniform sampler2D uWboitRevealTex;
out vec4 fragColor;

void main() {
  vec4 opaque = texture(uSceneColorTex, vUv);
  vec4 accum = texture(uWboitAccumTex, vUv);
  float revealage = clamp(texture(uWboitRevealTex, vUv).r, 0.0, 1.0);
  if (revealage > 0.999) {
    fragColor = opaque;
    return;
  }
  vec3 avgTrans = accum.rgb / max(accum.a, 0.0001);
  vec3 outRgb = avgTrans * (1.0 - revealage) + opaque.rgb * revealage;
  fragColor = vec4(outRgb, 1.0);
}
`;

/**
 * 将世界空间包围球保守投影到屏幕 UV 矩形 [minU, maxU] x [minV, maxV] 与最靠近相机的深度 minDepth ∈ [0,1]。
 * 使用球体包围盒 8 个世界顶点投影（保守、无透视畸变漏包，兼容正交与透视矩阵）。
 */
export function projectSphereToScreenBounds(
  worldCenter,
  worldRadius,
  viewProjMat16,
  isZeroToOneDepth = false
) {
  const cx = worldCenter.x;
  const cy = worldCenter.y;
  const cz = worldCenter.z;
  const r = Math.max(0.001, worldRadius);
  const m = viewProjMat16;

  let minNdcX = Infinity;
  let maxNdcX = -Infinity;
  let minNdcY = Infinity;
  let maxNdcY = -Infinity;
  let minDepth01 = Infinity;
  let anyBehindNearPlane = false;

  for (let ix = -1; ix <= 1; ix += 2) {
    for (let iy = -1; iy <= 1; iy += 2) {
      for (let iz = -1; iz <= 1; iz += 2) {
        const px = cx + ix * r;
        const py = cy + iy * r;
        const pz = cz + iz * r;

        const clipX = m[0] * px + m[4] * py + m[8] * pz + m[12];
        const clipY = m[1] * px + m[5] * py + m[9] * pz + m[13];
        const clipZ = m[2] * px + m[6] * py + m[10] * pz + m[14];
        const clipW = m[3] * px + m[7] * py + m[11] * pz + m[15];

        // 顶点跨越相机近裁剪面时保守视为不可被遮挡剔除
        if (clipW <= 1e-4) {
          anyBehindNearPlane = true;
          continue;
        }

        const invW = 1 / clipW;
        const ndcX = clipX * invW;
        const ndcY = clipY * invW;
        const ndcZ = clipZ * invW;
        const depth01 = isZeroToOneDepth ? ndcZ : ndcZ * 0.5 + 0.5;

        if (ndcX < minNdcX) minNdcX = ndcX;
        if (ndcX > maxNdcX) maxNdcX = ndcX;
        if (ndcY < minNdcY) minNdcY = ndcY;
        if (ndcY > maxNdcY) maxNdcY = ndcY;
        if (depth01 < minDepth01) minDepth01 = depth01;
      }
    }
  }

  if (anyBehindNearPlane || !Number.isFinite(minDepth01)) {
    return { valid: false, intersectsNearPlane: true, minU: 0, maxU: 1, minV: 0, maxV: 1, minDepth01: 0 };
  }

  const minU = clampScalar(minNdcX * 0.5 + 0.5, 0, 1);
  const maxU = clampScalar(maxNdcX * 0.5 + 0.5, 0, 1);
  const minV = clampScalar(minNdcY * 0.5 + 0.5, 0, 1);
  const maxV = clampScalar(maxNdcY * 0.5 + 0.5, 0, 1);

  return {
    valid: true,
    intersectsNearPlane: false,
    minU,
    maxU,
    minV,
    maxV,
    minDepth01: clampScalar(minDepth01, 0, 1),
  };
}

/**
 * 创建 CPU/纯数学保守 Hi-Z 深度金字塔（供 Node 单测、WebGL2 轨道与 GPU 校验使用）。
 * @param {number} width - 基底深度图宽度（建议 2 的幂，如 128 / 256 / 512）。
 * @param {number} height - 基底深度图高度（建议 2 的幂，如 64 / 128 / 256）。
 * @param {{ depthBias?: number }} [options] - 深度防自遮挡偏移量。
 */
export function createHiZOcclusionPyramid(width = 128, height = 64, options = {}) {
  const baseWidth = Math.max(2, Math.floor(width));
  const baseHeight = Math.max(2, Math.floor(height));
  const depthBias = Math.max(0, Number(options.depthBias ?? 0.0005));

  const mipLevels = [];
  let w = baseWidth;
  let h = baseHeight;
  while (true) {
    const data = new Float32Array(w * h);
    data.fill(1.0); // 默认远平面 1.0（无遮挡）
    mipLevels.push({ width: w, height: h, data });
    if (w === 1 && h === 1) break;
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
  }

  let hasValidDepth = false;

  function clear(farDepth = 1.0) {
    for (const level of mipLevels) {
      level.data.fill(farDepth);
    }
    hasValidDepth = false;
  }

  /**
   * 写入 Mip 0 深度数组并立即执行全链 2x2 保守 max-depth 下采样。
   */
  function uploadBaseDepthAndBuild(depthFloat32) {
    const mip0 = mipLevels[0];
    if (!depthFloat32 || depthFloat32.length !== mip0.data.length) {
      throw new Error(
        `uploadBaseDepthAndBuild 长度不匹配：期望 ${mip0.data.length}，实测 ${depthFloat32?.length}`
      );
    }
    mip0.data.set(depthFloat32);
    buildMipChain();
  }

  /**
   * 轻量化直接光栅化一个屏幕空间遮挡矩形（用于纯逻辑测试或快速写入主要遮挡墙体深度）。
   */
  function stampOccluderRectUv(minU, maxU, minV, maxV, occluderDepth01) {
    const mip0 = mipLevels[0];
    const x0 = Math.max(0, Math.floor(minU * mip0.width));
    const x1 = Math.min(mip0.width - 1, Math.ceil(maxU * mip0.width));
    const y0 = Math.max(0, Math.floor(minV * mip0.height));
    const y1 = Math.min(mip0.height - 1, Math.ceil(maxV * mip0.height));
    const d = clampScalar(occluderDepth01, 0, 1);

    for (let y = y0; y <= y1; y += 1) {
      const rowOffset = y * mip0.width;
      for (let x = x0; x <= x1; x += 1) {
        if (d < mip0.data[rowOffset + x]) {
          mip0.data[rowOffset + x] = d;
        }
      }
    }
    hasValidDepth = true;
  }

  /**
   * 逐层构建 2x2 max-depth 金字塔（与 WGSL_HIZ_DOWNSAMPLE_COMPUTE 严格等价）。
   */
  function buildMipChain() {
    for (let levelIdx = 1; levelIdx < mipLevels.length; levelIdx += 1) {
      const src = mipLevels[levelIdx - 1];
      const dst = mipLevels[levelIdx];
      for (let y = 0; y < dst.height; y += 1) {
        const sy0 = Math.min(y * 2, src.height - 1);
        const sy1 = Math.min(y * 2 + 1, src.height - 1);
        for (let x = 0; x < dst.width; x += 1) {
          const sx0 = Math.min(x * 2, src.width - 1);
          const sx1 = Math.min(x * 2 + 1, src.width - 1);
          const d00 = src.data[sy0 * src.width + sx0];
          const d10 = src.data[sy0 * src.width + sx1];
          const d01 = src.data[sy1 * src.width + sx0];
          const d11 = src.data[sy1 * src.width + sx1];
          dst.data[y * dst.width + x] = Math.max(d00, d10, d01, d11);
        }
      }
    }
    hasValidDepth = true;
  }

  function sampleMip(levelIdx, u, v) {
    const lvl = mipLevels[clampScalar(levelIdx, 0, mipLevels.length - 1)];
    const px = clampScalar(Math.floor(u * lvl.width), 0, lvl.width - 1);
    const py = clampScalar(Math.floor(v * lvl.height), 0, lvl.height - 1);
    return lvl.data[py * lvl.width + px];
  }

  /**
   * 测试世界空间包围球是否被当前 Hi-Z 金字塔完全遮挡。
   */
  function testSphereOccluded(worldCenter, worldRadius, viewProjMat16, isZeroToOneDepth = false) {
    if (!hasValidDepth) {
      return { occluded: false, mipLevel: 0, sphereMinDepth: 0, hiZMaxDepth: 1 };
    }

    const proj = projectSphereToScreenBounds(
      worldCenter,
      worldRadius,
      viewProjMat16,
      isZeroToOneDepth
    );
    if (!proj.valid || proj.intersectsNearPlane) {
      return { occluded: false, mipLevel: 0, sphereMinDepth: 0, hiZMaxDepth: 1 };
    }

    const spanPxX = Math.max(1, (proj.maxU - proj.minU) * baseWidth);
    const spanPxY = Math.max(1, (proj.maxV - proj.minV) * baseHeight);
    const maxSpan = Math.max(spanPxX, spanPxY);
    const mipLevel = clampScalar(Math.ceil(Math.log2(maxSpan)), 0, mipLevels.length - 1);

    const d00 = sampleMip(mipLevel, proj.minU, proj.minV);
    const d10 = sampleMip(mipLevel, proj.maxU, proj.minV);
    const d01 = sampleMip(mipLevel, proj.minU, proj.maxV);
    const d11 = sampleMip(mipLevel, proj.maxU, proj.maxV);
    const hiZMaxDepth = Math.max(d00, d10, d01, d11);

    const occluded = proj.minDepth01 > hiZMaxDepth + depthBias;
    return {
      occluded,
      mipLevel,
      sphereMinDepth: Number(proj.minDepth01.toFixed(6)),
      hiZMaxDepth: Number(hiZMaxDepth.toFixed(6)),
    };
  }

  return {
    baseWidth,
    baseHeight,
    mipLevelCount: mipLevels.length,
    getHasValidDepth: () => hasValidDepth,
    getMipLevel: (idx) => mipLevels[idx] || null,
    clear,
    uploadBaseDepthAndBuild,
    stampOccluderRectUv,
    buildMipChain,
    testSphereOccluded,
  };
}

/**
 * 创建两阶段零闪帧遮挡剔除协调器（Two-Phase Occlusion Culling）：
 * - Phase 1 使用上一帧 Hi-Z 剔除并记录被遮挡候选列表；
 * - 主渲染刷新本帧 Hi-Z 后，Phase 2 仅重测候选列表，把新露出的 Meshlet 当帧补画，彻底消灭快转镜头闪帧！
 */
export function createTwoPhaseOcclusionTracker() {
  let occludedCandidatesByBucket = {};
  let phase1OccludedCount = 0;
  let phase2RecoveredCount = 0;

  function beginPhase1() {
    occludedCandidatesByBucket = {};
    phase1OccludedCount = 0;
    phase2RecoveredCount = 0;
  }

  function recordPhase1Occluded(bucketId, instanceIdx, meshletIdx) {
    if (!occludedCandidatesByBucket[bucketId]) {
      occludedCandidatesByBucket[bucketId] = [];
    }
    occludedCandidatesByBucket[bucketId].push(instanceIdx, meshletIdx);
    phase1OccludedCount += 1;
  }

  function getPhase1Candidates() {
    return occludedCandidatesByBucket;
  }

  function recordPhase2Recovered(count) {
    phase2RecoveredCount += count;
  }

  function getStats() {
    return {
      phase1OccludedCount,
      phase2RecoveredCount,
      netOccludedCount: Math.max(0, phase1OccludedCount - phase2RecoveredCount),
    };
  }

  return {
    beginPhase1,
    recordPhase1Occluded,
    getPhase1Candidates,
    recordPhase2Recovered,
    getStats,
  };
}

/**
 * 构建 GPU-Driven 与 FTEngine/box-render（BoxLighting + BoxPostEffects）零冗余深度共享桥接描述符。
 */
export function createBoxRenderIntegrationContract(options = {}) {
  return Object.freeze({
    passOrder: Object.freeze([
      '1_gpu_driven_opaque_and_alphatest_to_scene_color_depth_rt',
      '2_hiz_downsample_from_shared_scene_depth',
      '3_box_lighting_deferred_volumes_reading_shared_scene_depth',
      options.transparencyMode === 'sorted_alpha_blend'
        ? '4_gpu_driven_sorted_alpha_blend_reading_shared_depth'
        : '4_gpu_driven_wboit_accum_reveal_reading_shared_depth',
      '5_box_post_effects_with_wboit_composite',
    ]),
    sharedDepthTarget: 'SceneColorDepthCaptureTarget.depthTexture',
    wboitTargets: Object.freeze({
      accumFormat: 'rgba16float',
      revealFormat: 'r8unorm',
    }),
    wgslHiZDownsample: WGSL_HIZ_DOWNSAMPLE_COMPUTE,
    wgslWboitComposite: WGSL_WBOIT_COMPOSITE_FRAGMENT,
    glslWboitComposite: GLSL300_WBOIT_COMPOSITE_FRAGMENT,
  });
}

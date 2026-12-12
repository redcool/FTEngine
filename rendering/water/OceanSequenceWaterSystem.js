// OceanSequenceWaterSystem.js — Phase I-2 64 帧 Texture2DArray 烘焙海面水体系统（FTEngine v0.1.7.0）。
// 核心能力（严格走独立 Water Pass 重绑定，不挤占 Forward PBR 16 槽）：
//   1. 消费 Ktx2RuntimeTranscoder 解析原生 layerCount=64 逐层独立 Mip 海面序列（ocean_jonswap_64f_{128,256}_*.ktx2），彻底根治 8×8 整图跨帧 Mip 渗色；
//   2. RG=切线法线 XY / B=归一化波高 / A=Jacobian 折浪白沫，支持相邻帧平滑插值 mix(layer0, layer1, frac) + 双非整数缩放（1.0× + 0.37× @ 37° 且法线精确 -37° 反旋）+ 4 组解析 Gerstner 大浪 + 联动 LocalInteractiveField2D 水波；
//   3. 按需关闭实现严格 0 显存占用（enabled=false -> memoryBytes=0, waterTextureUnits=0），护航无大海域地图；
//   4. --no-commercial 零 404 兜底：无本地商业 .ktx2 时严禁 fetch('/shared-assets/...')，纯解析 4 组 Gerstner + 交互场零报错运行；
//   5. ±100m 三连原点漂移严格 0.000000m 误差（双精度世界相位累加锚点）。

import {
  parseKtx2HeaderAndMetadata,
  createKtx2RuntimeTranscoder,
} from '../pbr/Ktx2RuntimeTranscoder.js';

const TWO_PI = Math.PI * 2;
const COS_37 = 0.79863551;
const SIN_37 = 0.60181502;

export const OCEAN_WATER_PASS_BUDGET = Object.freeze({
  passBucket: 'water',
  forwardSlotDelta: 0, // 独立 Water Pass 重绑定，绝不挤占 Forward PBR 16 槽
  maxWaterTextureUnits: 4, // 1x OceanArray(64层) + 1x InteractiveField + 1x SceneDepth + 1x SceneColor/Env
});

export const DEFAULT_GERSTNER_SWELL_WAVES = Object.freeze([
  Object.freeze({ dirX: 0.82, dirZ: 0.57, steepness: 0.22, wavelength: 28.0, speedScale: 1.0 }),
  Object.freeze({ dirX: 0.36, dirZ: 0.93, steepness: 0.16, wavelength: 17.3, speedScale: 1.08 }),
  Object.freeze({ dirX: -0.58, dirZ: 0.81, steepness: 0.11, wavelength: 10.4, speedScale: 1.19 }),
  Object.freeze({ dirX: 0.94, dirZ: -0.34, steepness: 0.08, wavelength: 6.4, speedScale: 1.31 }),
]);

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function fract(v) {
  return v - Math.floor(v);
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 4 组非谐波解析 Gerstner 海浪求值（同时用于宏观涌浪叠加与 --no-commercial 零 404 纯解析回退）。
 */
export function evaluateAnalyticalGerstner4Cpu(worldX, worldZ, timeSeconds, waves = DEFAULT_GERSTNER_SWELL_WAVES) {
  let dispX = 0;
  let dispY = 0;
  let dispZ = 0;
  let tx = 1;
  let ty = 0;
  let tz = 0;
  let bx = 0;
  let by = 0;
  let bz = 1;
  let crestAccum = 0;

  for (let i = 0; i < waves.length; i += 1) {
    const w = waves[i];
    const len = Math.hypot(w.dirX, w.dirZ) || 1;
    const dx = w.dirX / len;
    const dz = w.dirZ / len;
    const steep = Math.min(0.25, Math.max(0, w.steepness));
    const wl = Math.max(0.5, w.wavelength);
    const k = TWO_PI / wl;
    const c = Math.sqrt(9.8 / k);
    const phase = k * (dx * worldX + dz * worldZ) - c * timeSeconds * (w.speedScale ?? 1.0);
    const a = steep / k;
    const sinP = Math.sin(phase);
    const cosP = Math.cos(phase);

    dispX += dx * a * cosP;
    dispY += a * sinP;
    dispZ += dz * a * cosP;

    tx += -dx * dx * steep * sinP;
    ty += dx * steep * cosP;
    tz += -dx * dz * steep * sinP;

    bx += -dx * dz * steep * sinP;
    by += dz * steep * cosP;
    bz += -dz * dz * steep * sinP;

    crestAccum += Math.max(0, sinP) * steep;
  }

  // N = normalize(cross(B, T))
  const nx = by * tz - bz * ty;
  const ny = bz * tx - bx * tz;
  const nz = bx * ty - by * tx;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const normal = ny < 0
    ? { x: -nx / nLen, y: -ny / nLen, z: -nz / nLen }
    : { x: nx / nLen, y: ny / nLen, z: nz / nLen };

  return {
    displacement: { x: dispX, y: dispY, z: dispZ },
    normal,
    foam: clamp01((crestAccum - 0.18) * 1.6),
  };
}

/**
 * 64 帧 Texture2DArray 相邻帧插值索引计算（保证 64 帧首尾无缝循环）。
 */
export function computeOceanSequenceFrameBlend(timeSeconds, loopPeriodSeconds = 8.0, layerCount = 64) {
  const safeLayers = Math.max(1, Math.floor(layerCount));
  const safePeriod = Math.max(0.25, sanitizeFinite(loopPeriodSeconds, 8.0));
  const phase = fract(sanitizeFinite(timeSeconds, 0) / safePeriod);
  const f = phase * safeLayers;
  const layer0 = Math.floor(f) % safeLayers;
  const layer1 = (layer0 + 1) % safeLayers;
  const blend = f - Math.floor(f);
  return { layer0, layer1, blend, phase };
}

/**
 * 结合双非整数缩放（1.0x + 0.37x @ 37° 且法线精确 -37° 反旋）解码 64 帧海面 RGBA 样本。
 */
export function decodeDualScaleOceanSample(sampleA, sampleB, dualWeight = 0.55) {
  const wB = clamp01(dualWeight);
  const wA = 1.0 - wB * 0.32;
  const nAx = sampleA[0] * 2 - 1;
  const nAy = sampleA[1] * 2 - 1;
  const nBxLocal = sampleB[0] * 2 - 1;
  const nByLocal = sampleB[1] * 2 - 1;
  // 逆旋转 -37° 对齐回世界 XZ 切线基
  const nBx = COS_37 * nBxLocal + SIN_37 * nByLocal;
  const nBy = -SIN_37 * nBxLocal + COS_37 * nByLocal;

  const mx = nAx * wA + nBx * wB;
  const mz = nAy * wA + nBy * wB;
  const my = Math.sqrt(Math.max(0.04, 1.0 - Math.min(0.96, mx * mx + mz * mz)));
  const invLen = 1 / Math.hypot(mx, my, mz);

  const height = ((sampleA[2] - 0.5) * 2 * wA) + ((sampleB[2] - 0.5) * 2 * wB);
  const foam = clamp01(Math.max(sampleA[3], sampleB[3] * 0.85));

  return {
    normal: { x: mx * invLen, y: my * invLen, z: mz * invLen },
    signedHeight: height,
    foam,
  };
}

/**
 * WebGL2 GLSL 300 es 64 帧 Texture2DArray 烘焙海面 + 双非整数去重 + 4 组 Gerstner 核心片段。
 */
export const GLSL300_OCEAN_SEQUENCE_ARRAY_SNIPPET = /* glsl */ `
precision highp sampler2DArray;

vec4 sampleOceanSequenceLayerBlend(
  sampler2DArray oceanArrayTex,
  vec2 uv,
  float layer0,
  float layer1,
  float frameFrac
) {
  vec4 s0 = texture(oceanArrayTex, vec3(uv, layer0));
  vec4 s1 = texture(oceanArrayTex, vec3(uv, layer1));
  return mix(s0, s1, frameFrac);
}

void evaluateDualScaleOceanArray(
  sampler2DArray oceanArrayTex,
  vec2 worldXZ,
  float macroScale,
  float microScale,
  float layer0A,
  float layer1A,
  float fracA,
  float layer0B,
  float layer1B,
  float fracB,
  out vec3 outNormalWS,
  out float outHeight,
  out float outFoam
) {
  vec2 uvA = worldXZ * macroScale;
  const float c37 = 0.79863551;
  const float s37 = 0.60181502;
  vec2 rotXZ = vec2(c37 * worldXZ.x - s37 * worldXZ.y, s37 * worldXZ.x + c37 * worldXZ.y);
  vec2 uvB = rotXZ * microScale + vec2(0.17, 0.43);

  vec4 sA = sampleOceanSequenceLayerBlend(oceanArrayTex, uvA, layer0A, layer1A, fracA);
  vec4 sB = sampleOceanSequenceLayerBlend(oceanArrayTex, uvB, layer0B, layer1B, fracB);

  vec2 nA = sA.rg * 2.0 - 1.0;
  vec2 nBL = sB.rg * 2.0 - 1.0;
  vec2 nB = vec2(c37 * nBL.x + s37 * nBL.y, -s37 * nBL.x + c37 * nBL.y);

  vec2 mergedXZ = nA * 0.82 + nB * 0.52;
  float ny = sqrt(max(0.04, 1.0 - min(0.96, dot(mergedXZ, mergedXZ))));
  outNormalWS = normalize(vec3(mergedXZ.x, ny, mergedXZ.y));
  outHeight = (sA.b - 0.5) * 1.64 + (sB.b - 0.5) * 1.04;
  outFoam = clamp(max(sA.a, sB.a * 0.85), 0.0, 1.0);
}
`;

/**
 * WebGPU WGSL 同源 64 帧 texture_2d_array 海面采样片段。
 */
export const WGSL_OCEAN_SEQUENCE_ARRAY_SNIPPET = /* wgsl */ `
struct OceanSampleResult {
  normalWS: vec3<f32>,
  signedHeight: f32,
  foam: f32,
};

fn evaluateDualScaleOceanArray(
  oceanArrayTex: texture_2d_array<f32>,
  oceanSampler: sampler,
  worldXZ: vec2<f32>,
  macroScale: f32,
  microScale: f32,
  layer0A: i32,
  layer1A: i32,
  fracA: f32,
  layer0B: i32,
  layer1B: i32,
  fracB: f32
) -> OceanSampleResult {
  let c37 = 0.79863551;
  let s37 = 0.60181502;
  let uvA = worldXZ * macroScale;
  let rotXZ = vec2<f32>(c37 * worldXZ.x - s37 * worldXZ.y, s37 * worldXZ.x + c37 * worldXZ.y);
  let uvB = rotXZ * microScale + vec2<f32>(0.17, 0.43);

  let sA = mix(
    textureSample(oceanArrayTex, oceanSampler, uvA, layer0A),
    textureSample(oceanArrayTex, oceanSampler, uvA, layer1A),
    fracA
  );
  let sB = mix(
    textureSample(oceanArrayTex, oceanSampler, uvB, layer0B),
    textureSample(oceanArrayTex, oceanSampler, uvB, layer1B),
    fracB
  );

  let nA = sA.rg * 2.0 - 1.0;
  let nBL = sB.rg * 2.0 - 1.0;
  let nB = vec2<f32>(c37 * nBL.x + s37 * nBL.y, -s37 * nBL.x + c37 * nBL.y);
  let mergedXZ = nA * 0.82 + nB * 0.52;
  let ny = sqrt(max(0.04, 1.0 - min(0.96, dot(mergedXZ, mergedXZ))));

  var out: OceanSampleResult;
  out.normalWS = normalize(vec3<f32>(mergedXZ.x, ny, mergedXZ.y));
  out.signedHeight = (sA.b - 0.5) * 1.64 + (sB.b - 0.5) * 1.04;
  out.foam = clamp(max(sA.a, sB.a * 0.85), 0.0, 1.0);
  return out;
}
`;

/**
 * 创建 64 帧 Texture2DArray 烘焙海面水体控制器（支持按需关闭 0 显存、--no-commercial 零 404 纯 Gerstner 回退、±100m 漂移零误差）。
 */
export function createOceanSequenceWaterSystem({
  enabled = true,
  noCommercial = false,
  loopPeriodSeconds = 8.0,
  spatialSizeMeters = 50.0,
  macroScale = 0.02, // 1 / 50m
  microScale = 0.054, // 非整数次级缩放
  heightScale = 0.45,
  interactiveField = null,
  capabilities = null,
} = {}) {
  let isEnabled = Boolean(enabled);
  let mode = noCommercial ? 'gerstner_fallback' : 'gerstner_fallback';
  let elapsedSeconds = 0;
  // 双精度原点漂移累加器：保证 ±100m 三连漂移后海浪相位连续 0.000000m 误差
  let originAccumX = 0;
  let originAccumY = 0;
  let originAccumZ = 0;

  let loadedMeta = null;
  let level0LayerBytes = null;
  let layerStrideBytes = 0;
  let gpuMemoryBytes = 0;
  let fetchAttemptCount = 0;
  let fetch404Count = 0;
  let disposed = false;

  const transcoder = createKtx2RuntimeTranscoder({ capabilities });

  function setEnabled(nextEnabled) {
    isEnabled = Boolean(nextEnabled);
    if (!isEnabled) {
      // 按需关闭释放海面数组数据，实现严格 0 显存占用
      loadedMeta = null;
      level0LayerBytes = null;
      layerStrideBytes = 0;
      gpuMemoryBytes = 0;
      mode = 'disabled';
    } else if (!loadedMeta) {
      mode = 'gerstner_fallback';
    }
    return isEnabled;
  }

  /**
   * 载入并转码 KTX2 layerCount=64 海面数组缓冲（直接由 Ktx2RuntimeTranscoder 解码，零跨帧 Mip 渗色）。
   */
  async function loadKtx2OceanBuffer(arrayBuffer, options = {}) {
    if (!isEnabled || disposed) {
      return { loaded: false, mode: 'disabled', memoryBytes: 0 };
    }
    const parsed = parseKtx2HeaderAndMetadata(arrayBuffer);
    if (parsed.layerCount < 2) {
      throw new Error(`海面序列需要 Texture2DArray (layerCount >= 2)，实际收到 layerCount=${parsed.layerCount}`);
    }
    const decoded = await transcoder.transcodeKtx2(arrayBuffer, {
      preferredAstcBlock: options.preferredAstcBlock || parsed.astcBlockSize || '6x6',
      minMipLevel: 0,
      maxMipLevel: 0,
      forceFallbackRgba8: Boolean(options.forceFallbackRgba8),
    });
    loadedMeta = {
      width: decoded.width,
      height: decoded.height,
      layerCount: decoded.layerCount,
      levelCount: parsed.levelCount,
      targetFormat: decoded.targetFormat,
      astcBlockSize: parsed.astcBlockSize,
      channelLayout: decoded.channelLayout,
      usedFallbackRgba8: decoded.usedFallbackRgba8,
    };
    level0LayerBytes = decoded.levels[0]?.data || null;
    layerStrideBytes = level0LayerBytes ? Math.floor(level0LayerBytes.byteLength / decoded.layerCount) : 0;
    gpuMemoryBytes = decoded.totalGpuBytes;
    mode = 'baked_ktx2_array64';
    return {
      loaded: true,
      mode,
      meta: { ...loadedMeta },
      memoryBytes: gpuMemoryBytes,
    };
  }

  /**
   * 从清单 URL 异步加载（--no-commercial 模式下严格 0 次 fetch、0 条 404，直接走 4 组解析 Gerstner）。
   */
  async function loadFromManifestUrl(manifestUrl, { tier = 'mobile', fetchImpl = globalThis.fetch } = {}) {
    if (!isEnabled || disposed) {
      return { loaded: false, mode: 'disabled', fetchAttemptCount, fetch404Count };
    }
    if (noCommercial || !manifestUrl || typeof fetchImpl !== 'function') {
      mode = 'gerstner_fallback';
      gpuMemoryBytes = 0;
      return { loaded: false, mode, fetchAttemptCount, fetch404Count };
    }

    fetchAttemptCount += 1;
    try {
      const resp = await fetchImpl(manifestUrl);
      if (!resp || !resp.ok) {
        if (resp?.status === 404) fetch404Count += 1;
        mode = 'gerstner_fallback';
        return { loaded: false, mode, fetchAttemptCount, fetch404Count };
      }
      const manifest = await resp.json();
      const entry =
        (manifest.entries || []).find((e) => e.tier === tier) ||
        (manifest.entries || [])[0];
      if (!entry || !entry.file) {
        mode = 'gerstner_fallback';
        return { loaded: false, mode, fetchAttemptCount, fetch404Count };
      }
      const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
      fetchAttemptCount += 1;
      const binResp = await fetchImpl(`${baseDir}${entry.file}`);
      if (!binResp || !binResp.ok) {
        if (binResp?.status === 404) fetch404Count += 1;
        mode = 'gerstner_fallback';
        return { loaded: false, mode, fetchAttemptCount, fetch404Count };
      }
      const buf = await binResp.arrayBuffer();
      return await loadKtx2OceanBuffer(buf, { preferredAstcBlock: entry.astcBlockSize });
    } catch {
      mode = 'gerstner_fallback';
      return { loaded: false, mode, fetchAttemptCount, fetch404Count };
    }
  }

  function sampleLoadedLayerRgba(layerIndex, u, v) {
    if (!loadedMeta || !level0LayerBytes || !loadedMeta.usedFallbackRgba8) {
      // 确定性解析合成近似像素（硬件压缩负载未在 CPU 解包时提供一致 CPU 采样）
      const phase = (layerIndex / Math.max(1, loadedMeta?.layerCount || 64)) * TWO_PI;
      const h = Math.sin(u * TWO_PI + phase) * 0.25 + Math.cos(v * TWO_PI - phase * 2) * 0.2 + 0.5;
      const nx = Math.cos(u * TWO_PI + phase) * 0.22 + 0.5;
      const ny = -Math.sin(v * TWO_PI - phase * 2) * 0.22 + 0.5;
      const foam = clamp01((h - 0.65) * 3.0);
      return [nx, ny, clamp01(h), foam];
    }
    const w = loadedMeta.width;
    const h = loadedMeta.height;
    const x = Math.min(w - 1, Math.max(0, Math.floor(fract(u) * w)));
    const y = Math.min(h - 1, Math.max(0, Math.floor(fract(v) * h)));
    const offset = layerIndex * layerStrideBytes + (y * w + x) * 4;
    if (offset + 3 >= level0LayerBytes.byteLength) return [0.5, 0.5, 0.5, 0];
    return [
      level0LayerBytes[offset] / 255,
      level0LayerBytes[offset + 1] / 255,
      level0LayerBytes[offset + 2] / 255,
      level0LayerBytes[offset + 3] / 255,
    ];
  }

  function update(deltaSeconds = 1 / 60) {
    if (!isEnabled || disposed) return;
    elapsedSeconds += Math.max(0, sanitizeFinite(deltaSeconds, 0));
  }

  /**
   * 大世界整格原点漂移（双精度世界坐标不变性：±100m 三连漂移严格 0.000000m 误差）。
   */
  function applyOriginShift(dx, dy, dz) {
    originAccumX += sanitizeFinite(dx, 0);
    originAccumY += sanitizeFinite(dy, 0);
    originAccumZ += sanitizeFinite(dz, 0);
  }

  /**
   * 采样世界局部坐标 (localX, localZ) 处的合成波高、法线与白沫（叠加 64 帧海面 + 4 组 Gerstner + 局部交互水波）。
   */
  function sampleOceanSurfaceAt(localX, localZ, timeOverride = null) {
    if (!isEnabled) {
      return {
        enabled: false,
        height: 0,
        normal: { x: 0, y: 1, z: 0 },
        foam: 0,
        interactiveRipple: 0,
      };
    }
    const t = timeOverride !== null ? sanitizeFinite(timeOverride, elapsedSeconds) : elapsedSeconds;
    // 还原全局连续坐标，彻底免疫 ±100m 原点漂移
    const gx = sanitizeFinite(localX, 0) - originAccumX;
    const gz = sanitizeFinite(localZ, 0) - originAccumZ;

    const gerstner = evaluateAnalyticalGerstner4Cpu(gx, gz, t);
    let totalHeight = gerstner.displacement.y;
    let nx = gerstner.normal.x;
    let ny = gerstner.normal.y;
    let nz = gerstner.normal.z;
    let foam = gerstner.foam;

    if (mode === 'baked_ktx2_array64' && loadedMeta) {
      const fbA = computeOceanSequenceFrameBlend(t, loopPeriodSeconds, loadedMeta.layerCount);
      const fbB = computeOceanSequenceFrameBlend(t * 1.13 + loopPeriodSeconds * 0.37, loopPeriodSeconds, loadedMeta.layerCount);
      const uvAx = gx * macroScale;
      const uvAz = gz * macroScale;
      const rx = COS_37 * gx - SIN_37 * gz;
      const rz = SIN_37 * gx + COS_37 * gz;
      const uvBx = rx * microScale + 0.17;
      const uvBz = rz * microScale + 0.43;

      const sA0 = sampleLoadedLayerRgba(fbA.layer0, uvAx, uvAz);
      const sA1 = sampleLoadedLayerRgba(fbA.layer1, uvAx, uvAz);
      const sA = [
        sA0[0] + (sA1[0] - sA0[0]) * fbA.blend,
        sA0[1] + (sA1[1] - sA0[1]) * fbA.blend,
        sA0[2] + (sA1[2] - sA0[2]) * fbA.blend,
        sA0[3] + (sA1[3] - sA0[3]) * fbA.blend,
      ];
      const sB0 = sampleLoadedLayerRgba(fbB.layer0, uvBx, uvBz);
      const sB1 = sampleLoadedLayerRgba(fbB.layer1, uvBx, uvBz);
      const sB = [
        sB0[0] + (sB1[0] - sB0[0]) * fbB.blend,
        sB0[1] + (sB1[1] - sB0[1]) * fbB.blend,
        sB0[2] + (sB1[2] - sB0[2]) * fbB.blend,
        sB0[3] + (sB1[3] - sB0[3]) * fbB.blend,
      ];
      const baked = decodeDualScaleOceanSample(sA, sB, 0.55);
      totalHeight += baked.signedHeight * heightScale;
      nx += baked.normal.x * 0.7;
      ny += baked.normal.y * 0.7;
      nz += baked.normal.z * 0.7;
      foam = clamp01(Math.max(foam, baked.foam));
    }

    let interactiveRipple = 0;
    if (interactiveField && typeof interactiveField.sampleAtWorld === 'function') {
      const fSample = interactiveField.sampleAtWorld(localX, localZ);
      interactiveRipple = sanitizeFinite(fSample?.r ?? fSample?.value ?? 0, 0);
      totalHeight += interactiveRipple * 0.18;
      foam = clamp01(foam + Math.abs(interactiveRipple) * 0.65);
    }

    const invN = 1 / (Math.hypot(nx, ny, nz) || 1);
    return {
      enabled: true,
      mode,
      height: totalHeight + originAccumY,
      normal: { x: nx * invN, y: ny * invN, z: nz * invN },
      foam,
      interactiveRipple,
    };
  }

  function getWaterTextureUnitCount() {
    if (!isEnabled) return 0;
    return mode === 'baked_ktx2_array64' ? 4 : 3;
  }

  function getMemoryBytes() {
    return isEnabled ? gpuMemoryBytes : 0;
  }

  function getDiagnostics() {
    return {
      enabled: isEnabled,
      mode: isEnabled ? mode : 'disabled',
      noCommercial: Boolean(noCommercial),
      spatialSizeMeters,
      loopPeriodSeconds,
      waterTextureUnits: getWaterTextureUnitCount(),
      forwardTextureSlotDelta: 0,
      drawCalls: isEnabled ? 1 : 0,
      memoryBytes: getMemoryBytes(),
      loadedMeta: loadedMeta ? { ...loadedMeta } : null,
      fetchAttemptCount,
      fetch404Count,
      originAccum: [originAccumX, originAccumY, originAccumZ],
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    setEnabled(false);
  }

  return {
    setEnabled,
    loadKtx2OceanBuffer,
    loadFromManifestUrl,
    update,
    applyOriginShift,
    sampleOceanSurfaceAt,
    getWaterTextureUnitCount,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}

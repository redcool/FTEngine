// OceanSequenceWaterSystem.js — 64 帧 Texture2DArray 烘焙海面水体系统（FTW2 零拷贝容器 + KTX2 BC5/BC7/ASTC6x6 分级，<=400L）。
// 铁律：支持 Blender 离线烘焙 .ftwater.bin 与 KTX2 双源压缩分级对比、关闭 0 显存、--no-commercial 0-404 回退、±100m 原点漂移 0 误差。

import { parseKtx2HeaderAndMetadata, createKtx2RuntimeTranscoder } from '../pbr/Ktx2RuntimeTranscoder.js';
import { FT_WATER_KTX2_TIERS, computeWaterBakedVramComparison, tryLoadWaterKtx2FromManifest } from './FtWaterKtx2TierLoader.js';

const TWO_PI = Math.PI * 2;
const COS_37 = 0.79863551;
const SIN_37 = 0.60181502;
export const FTW2_MAGIC_U32 = 0x32575446; // Little-Endian "FTW2"
export const FTW2_CHANNEL_PACK = Object.freeze({ DISP_FOAM: 1, NORMAL_HEIGHT: 2 });
export const OCEAN_WATER_PASS_BUDGET = Object.freeze({ passBucket: 'water', forwardSlotDelta: 0, maxWaterTextureUnits: 4 });
export const DEFAULT_GERSTNER_SWELL_WAVES = Object.freeze([
  Object.freeze({ dirX: 0.82, dirZ: 0.57, steepness: 0.22, wavelength: 28.0, speedScale: 1.0 }),
  Object.freeze({ dirX: 0.36, dirZ: 0.93, steepness: 0.16, wavelength: 17.3, speedScale: 1.08 }),
  Object.freeze({ dirX: -0.58, dirZ: 0.81, steepness: 0.11, wavelength: 10.4, speedScale: 1.19 }),
  Object.freeze({ dirX: 0.94, dirZ: -0.34, steepness: 0.08, wavelength: 6.4, speedScale: 1.31 }),
]);

const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
const fract = (v) => v - Math.floor(v);
const sanitizeFinite = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

/** 解析 FTW2 (.ftwater.bin) 64 字节固定头并返回零拷贝 RGBA8 64 层像素视图（0 解压发热）。 */
export function parseFtw2BinaryContainer(inputBuffer) {
  const isView = ArrayBuffer.isView(inputBuffer);
  const ab = isView ? inputBuffer.buffer : inputBuffer;
  const baseOffset = isView ? inputBuffer.byteOffset : 0;
  const byteLength = isView ? inputBuffer.byteLength : ab?.byteLength || 0;
  if (!(ab instanceof ArrayBuffer) || byteLength < 64) throw new Error(`FTW2 容器长度不足 64 字节（实际 ${byteLength}）`);
  const dv = new DataView(ab, baseOffset, byteLength);
  const magicU32 = dv.getUint32(0, true);
  if (magicU32 !== FTW2_MAGIC_U32) throw new Error(`FTW2 魔数校验失败: 0x${magicU32.toString(16)}`);
  const version = dv.getUint32(4, true);
  if (version !== 1) throw new Error(`不支持的 FTW2 版本: ${version}`);
  const width = dv.getUint32(8, true), height = dv.getUint32(12, true), layerCount = dv.getUint32(16, true);
  const channelPackId = dv.getUint32(20, true), tileMeters = dv.getFloat32(24, true), loopPeriodSec = dv.getFloat32(28, true);
  const minDisp = [dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true)];
  const maxDisp = [dv.getFloat32(44, true), dv.getFloat32(48, true), dv.getFloat32(52, true)];
  const headerBytes = dv.getUint32(56, true), payloadBytes = dv.getUint32(60, true);
  const expectedBytes = width * height * layerCount * 4;
  if (headerBytes !== 64 || payloadBytes !== expectedBytes || byteLength < headerBytes + payloadBytes) {
    throw new Error(`FTW2 负载尺寸失配: header=${headerBytes}, payload=${payloadBytes}, expected=${expectedBytes}`);
  }
  return {
    magic: 'FTW2', version, width, height, layerCount, channelPackId, tileMeters, loopPeriodSec,
    minDisp, maxDisp, headerBytes, payloadBytes, pixels: new Uint8Array(ab, baseOffset + 64, payloadBytes),
  };
}

/** 构造确定性合成 FTW2 二进制容器（供无外部商业资产环境单测零磁盘校验）。 */
export function buildSyntheticFtw2Buffer({
  width = 16, height = 16, layerCount = 64, channelPackId = 1,
  tileMeters = 32.0, loopPeriodSec = 8.0, minDisp = [-0.65, -0.78, -0.31], maxDisp = [0.65, 0.78, 0.31],
} = {}) {
  const payloadBytes = width * height * layerCount * 4;
  const ab = new ArrayBuffer(64 + payloadBytes), dv = new DataView(ab);
  dv.setUint32(0, FTW2_MAGIC_U32, true); dv.setUint32(4, 1, true);
  dv.setUint32(8, width, true); dv.setUint32(12, height, true); dv.setUint32(16, layerCount, true);
  dv.setUint32(20, channelPackId, true); dv.setFloat32(24, tileMeters, true); dv.setFloat32(28, loopPeriodSec, true);
  for (let i = 0; i < 3; i += 1) { dv.setFloat32(32 + i * 4, minDisp[i], true); dv.setFloat32(44 + i * 4, maxDisp[i], true); }
  dv.setUint32(56, 64, true); dv.setUint32(60, payloadBytes, true);
  const px = new Uint8Array(ab, 64, payloadBytes);
  for (let lv = 0; lv < layerCount; lv += 1) {
    const ph = (lv / layerCount) * TWO_PI, base = lv * width * height * 4;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const u = (x / width) * TWO_PI, v = (y / height) * TWO_PI;
        const h = 0.5 + 0.28 * Math.sin(u + ph) + 0.18 * Math.cos(v - ph);
        const o = base + (y * width + x) * 4;
        px[o] = Math.round(clamp01(0.5 + 0.22 * Math.cos(u + ph)) * 255);
        px[o + 1] = Math.round(clamp01(channelPackId === 1 ? h : 0.5 - 0.22 * Math.sin(v - ph)) * 255);
        px[o + 2] = Math.round(clamp01(channelPackId === 1 ? 0.5 + 0.18 * Math.sin(v - ph) : h) * 255);
        px[o + 3] = Math.round(clamp01((h - 0.64) * 2.6) * 255);
      }
    }
  }
  return ab;
}

/** 4 组非谐波解析 Gerstner 海浪求值（用于宏观涌浪叠加与 --no-commercial 零 404 纯解析回退）。 */
export function evaluateAnalyticalGerstner4Cpu(worldX, worldZ, timeSeconds, waves = DEFAULT_GERSTNER_SWELL_WAVES) {
  let dispX = 0, dispY = 0, dispZ = 0, tx = 1, ty = 0, tz = 0, bx = 0, by = 0, bz = 1, crestAccum = 0;
  for (let i = 0; i < waves.length; i += 1) {
    const w = waves[i], len = Math.hypot(w.dirX, w.dirZ) || 1, dx = w.dirX / len, dz = w.dirZ / len;
    const steep = Math.min(0.25, Math.max(0, w.steepness)), k = TWO_PI / Math.max(0.5, w.wavelength);
    const phase = k * (dx * worldX + dz * worldZ) - Math.sqrt(9.8 * k) * timeSeconds * (w.speedScale ?? 1.0);
    const a = steep / k, sinP = Math.sin(phase), cosP = Math.cos(phase);
    dispX += dx * a * cosP; dispY += a * sinP; dispZ += dz * a * cosP;
    tx += -dx * dx * steep * sinP; ty += dx * steep * cosP; tz += -dx * dz * steep * sinP;
    bx += -dx * dz * steep * sinP; by += dz * steep * cosP; bz += -dz * dz * steep * sinP;
    crestAccum += Math.max(0, sinP) * steep;
  }
  const nx = by * tz - bz * ty, ny = bz * tx - bx * tz, nz = bx * ty - by * tx;
  const s = (ny < 0 ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1);
  return { displacement: { x: dispX, y: dispY, z: dispZ }, normal: { x: nx * s, y: ny * s, z: nz * s }, foam: clamp01((crestAccum - 0.18) * 1.6) };
}

/** 64 帧 Texture2DArray 相邻帧插值索引计算（保证 frame[63]->frame[0] 无缝闭环）。 */
export function computeOceanSequenceFrameBlend(timeSeconds, loopPeriodSeconds = 8.0, layerCount = 64) {
  const safeLayers = Math.max(1, Math.floor(layerCount));
  const safePeriod = Math.max(0.25, sanitizeFinite(loopPeriodSeconds, 8.0));
  const phase = fract(sanitizeFinite(timeSeconds, 0) / safePeriod), f = phase * safeLayers;
  const layer0 = Math.floor(f) % safeLayers;
  return { layer0, layer1: (layer0 + 1) % safeLayers, blend: f - Math.floor(f), phase };
}

/** 双非整数缩放（1.0x @ 0° + 0.37x @ 37° 且法线精确 -37° 反旋）解码 64 帧海面样本。 */
export function decodeDualScaleOceanSample(sampleA, sampleB, dualWeight = 0.55) {
  const wB = clamp01(dualWeight), wA = 1.0 - wB * 0.32;
  const nAx = sampleA[0] * 2 - 1, nAy = sampleA[1] * 2 - 1, nBxL = sampleB[0] * 2 - 1, nByL = sampleB[1] * 2 - 1;
  const mx = nAx * wA + (COS_37 * nBxL + SIN_37 * nByL) * wB;
  const mz = nAy * wA + (-SIN_37 * nBxL + COS_37 * nByL) * wB;
  const my = Math.sqrt(Math.max(0.04, 1.0 - Math.min(0.96, mx * mx + mz * mz)));
  const invLen = 1 / Math.hypot(mx, my, mz);
  return {
    normal: { x: mx * invLen, y: my * invLen, z: mz * invLen },
    signedHeight: (sampleA[2] - 0.5) * 2 * wA + (sampleB[2] - 0.5) * 2 * wB,
    foam: clamp01(Math.max(sampleA[3], sampleB[3] * 0.85)),
  };
}

export const GLSL300_OCEAN_SEQUENCE_ARRAY_SNIPPET = /* glsl */ `
precision highp sampler2DArray;
vec4 sampleOceanSequenceLayerBlend(sampler2DArray oceanArrayTex, vec2 uv, float layer0, float layer1, float frameFrac) {
  return mix(texture(oceanArrayTex, vec3(uv, layer0)), texture(oceanArrayTex, vec3(uv, layer1)), frameFrac);
}
void evaluateDualScaleOceanArray(
  sampler2DArray oceanArrayTex, vec2 worldXZ, float macroScale, float microScale,
  float l0A, float l1A, float fA, float l0B, float l1B, float fB,
  out vec3 outNormalWS, out float outHeight, out float outFoam
) {
  const float c37 = 0.79863551; const float s37 = 0.60181502;
  vec2 rotXZ = vec2(c37 * worldXZ.x - s37 * worldXZ.y, s37 * worldXZ.x + c37 * worldXZ.y);
  vec4 sA = sampleOceanSequenceLayerBlend(oceanArrayTex, worldXZ * macroScale, l0A, l1A, fA);
  vec4 sB = sampleOceanSequenceLayerBlend(oceanArrayTex, rotXZ * microScale + vec2(0.17, 0.43), l0B, l1B, fB);
  vec2 nA = sA.rg * 2.0 - 1.0; vec2 nBL = sB.rg * 2.0 - 1.0;
  vec2 mergedXZ = nA * 0.82 + vec2(c37 * nBL.x + s37 * nBL.y, -s37 * nBL.x + c37 * nBL.y) * 0.52;
  float ny = sqrt(max(0.04, 1.0 - min(0.96, dot(mergedXZ, mergedXZ))));
  outNormalWS = normalize(vec3(mergedXZ.x, ny, mergedXZ.y));
  outHeight = (sA.b - 0.5) * 1.64 + (sB.b - 0.5) * 1.04;
  outFoam = clamp(max(sA.a, sB.a * 0.85), 0.0, 1.0);
}
`;

export const WGSL_OCEAN_SEQUENCE_ARRAY_SNIPPET = /* wgsl */ `
struct OceanSampleResult { normalWS: vec3<f32>, signedHeight: f32, foam: f32 };
fn evaluateDualScaleOceanArray(
  oceanArrayTex: texture_2d_array<f32>, oceanSampler: sampler, worldXZ: vec2<f32>,
  macroScale: f32, microScale: f32, l0A: i32, l1A: i32, fA: f32, l0B: i32, l1B: i32, fB: f32
) -> OceanSampleResult {
  let c37 = 0.79863551; let s37 = 0.60181502;
  let uvA = worldXZ * macroScale;
  let uvB = vec2<f32>(c37 * worldXZ.x - s37 * worldXZ.y, s37 * worldXZ.x + c37 * worldXZ.y) * microScale + vec2<f32>(0.17, 0.43);
  let sA = mix(textureSample(oceanArrayTex, oceanSampler, uvA, l0A), textureSample(oceanArrayTex, oceanSampler, uvA, l1A), fA);
  let sB = mix(textureSample(oceanArrayTex, oceanSampler, uvB, l0B), textureSample(oceanArrayTex, oceanSampler, uvB, l1B), fB);
  let nA = sA.rg * 2.0 - 1.0; let nBL = sB.rg * 2.0 - 1.0;
  let mergedXZ = nA * 0.82 + vec2<f32>(c37 * nBL.x + s37 * nBL.y, -s37 * nBL.x + c37 * nBL.y) * 0.52;
  var out: OceanSampleResult;
  out.normalWS = normalize(vec3<f32>(mergedXZ.x, sqrt(max(0.04, 1.0 - min(0.96, dot(mergedXZ, mergedXZ)))), mergedXZ.y));
  out.signedHeight = (sA.b - 0.5) * 1.64 + (sB.b - 0.5) * 1.04;
  out.foam = clamp(max(sA.a, sB.a * 0.85), 0.0, 1.0);
  return out;
}
`;

/** 创建 64 帧海面水体控制器（支持 FTW2 .ftwater.bin 与 KTX2 BC5/BC7/ASTC6x6 双源、关闭 0 显存、--no-commercial 零 404）。 */
export function createOceanSequenceWaterSystem({
  enabled = true, noCommercial = false, loopPeriodSeconds = 8.0, spatialSizeMeters = 32.0,
  macroScale = 0.03125, microScale = 0.08446, heightScale = 0.45, interactiveField = null,
  capabilities = null, preferredCompression = FT_WATER_KTX2_TIERS.AUTO,
} = {}) {
  let isEnabled = Boolean(enabled), mode = 'gerstner_fallback';
  let elapsedSeconds = 0, originAccumX = 0, originAccumY = 0, originAccumZ = 0;
  let loadedMeta = null, level0LayerBytes = null, ftw2Disp = null, ftw2Norm = null;
  let layerStrideBytes = 0, gpuMemoryBytes = 0, fetchAttemptCount = 0, fetch404Count = 0, disposed = false;
  let activeCompression = preferredCompression;
  let lastVramComparison = computeWaterBakedVramComparison({ width: 256, height: 256, layerCount: 64, capabilities, preferredTier: activeCompression });
  const transcoder = createKtx2RuntimeTranscoder({ capabilities });

  function setEnabled(nextEnabled) {
    isEnabled = Boolean(nextEnabled);
    if (!isEnabled) {
      loadedMeta = null; level0LayerBytes = null; ftw2Disp = null; ftw2Norm = null;
      layerStrideBytes = 0; gpuMemoryBytes = 0; mode = 'disabled';
    } else if (!loadedMeta) mode = 'gerstner_fallback';
    return isEnabled;
  }

  function loadFtw2OceanBuffers(dispFoamBuffer, normalHeightBuffer = null) {
    if (!isEnabled || disposed) return { loaded: false, mode: 'disabled', memoryBytes: 0 };
    const disp = parseFtw2BinaryContainer(dispFoamBuffer);
    const norm = normalHeightBuffer ? parseFtw2BinaryContainer(normalHeightBuffer) : null;
    ftw2Disp = disp; ftw2Norm = norm;
    loopPeriodSeconds = disp.loopPeriodSec || loopPeriodSeconds;
    spatialSizeMeters = disp.tileMeters || spatialSizeMeters;
    macroScale = 1 / Math.max(1, spatialSizeMeters);
    microScale = 1 / Math.max(0.5, spatialSizeMeters * 0.37);
    loadedMeta = { container: 'FTW2', width: disp.width, height: disp.height, layerCount: disp.layerCount, tileMeters: disp.tileMeters, loopPeriodSec: disp.loopPeriodSec, minDisp: [...disp.minDisp], maxDisp: [...disp.maxDisp] };
    level0LayerBytes = (norm || disp).pixels;
    layerStrideBytes = disp.width * disp.height * 4;
    gpuMemoryBytes = disp.payloadBytes + (norm ? norm.payloadBytes : 0);
    lastVramComparison = computeWaterBakedVramComparison({ width: disp.width, height: disp.height, layerCount: disp.layerCount, capabilities, preferredTier: activeCompression });
    mode = 'blender_baked_ftw2_array64';
    return { loaded: true, mode, meta: { ...loadedMeta }, memoryBytes: gpuMemoryBytes, dispPack: disp, normPack: norm };
  }

  async function loadKtx2OceanBuffer(arrayBuffer, options = {}) {
    if (!isEnabled || disposed) return { loaded: false, mode: 'disabled', memoryBytes: 0 };
    const parsed = parseKtx2HeaderAndMetadata(arrayBuffer);
    if (parsed.layerCount < 2) throw new Error(`海面序列需要 layerCount >= 2，实际 ${parsed.layerCount}`);
    const decoded = await transcoder.transcodeKtx2(arrayBuffer, {
      preferredAstcBlock: options.preferredAstcBlock || parsed.astcBlockSize || '6x6',
      minMipLevel: 0, maxMipLevel: 0, forceFallbackRgba8: Boolean(options.forceFallbackRgba8),
    });
    ftw2Disp = null; ftw2Norm = null;
    loadedMeta = { width: decoded.width, height: decoded.height, layerCount: decoded.layerCount, levelCount: parsed.levelCount, targetFormat: decoded.targetFormat, astcBlockSize: parsed.astcBlockSize, channelLayout: decoded.channelLayout, usedFallbackRgba8: decoded.usedFallbackRgba8 };
    level0LayerBytes = decoded.levels[0]?.data || null;
    layerStrideBytes = level0LayerBytes ? Math.floor(level0LayerBytes.byteLength / decoded.layerCount) : 0;
    gpuMemoryBytes = decoded.totalGpuBytes;
    lastVramComparison = computeWaterBakedVramComparison({ width: decoded.width, height: decoded.height, layerCount: decoded.layerCount, capabilities, preferredTier: activeCompression });
    mode = 'baked_ktx2_array64';
    return { loaded: true, mode, meta: { ...loadedMeta }, memoryBytes: gpuMemoryBytes };
  }

  async function loadFromManifestUrl(manifestUrl, { tier = 'calm_coastal', fetchImpl = globalThis.fetch } = {}) {
    if (!isEnabled || disposed) return { loaded: false, mode: 'disabled', fetchAttemptCount, fetch404Count };
    if (noCommercial || !manifestUrl || typeof fetchImpl !== 'function') {
      mode = 'gerstner_fallback'; gpuMemoryBytes = 0;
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
      if (Array.isArray(manifest.tiers) && manifest.tiers.length > 0) {
        const ktxRes = await tryLoadWaterKtx2FromManifest(manifest, { tier, noCommercial, capabilities, preferredTier: activeCompression, fetchImpl });
        lastVramComparison = ktxRes.comparison;
        if (ktxRes.loaded && ktxRes.dispDecoded) {
          ftw2Disp = null; ftw2Norm = null;
          loadedMeta = { container: 'KTX2', width: ktxRes.dispDecoded.width, height: ktxRes.dispDecoded.height, layerCount: ktxRes.dispDecoded.layerCount, targetFormat: ktxRes.profile.dispFormat, normFormat: ktxRes.profile.normFormat, compressionTier: ktxRes.profile.tier, usedFallbackRgba8: ktxRes.dispDecoded.usedFallbackRgba8 };
          level0LayerBytes = ktxRes.dispDecoded.levels[0]?.data || null;
          layerStrideBytes = level0LayerBytes ? Math.floor(level0LayerBytes.byteLength / ktxRes.dispDecoded.layerCount) : 0;
          gpuMemoryBytes = ktxRes.totalGpuBytes; mode = 'baked_ktx2_array64';
          return { loaded: true, mode, meta: { ...loadedMeta }, memoryBytes: gpuMemoryBytes, ktx2Comparison: lastVramComparison };
        }
        const t = manifest.tiers.find((x) => x.id === tier) || manifest.tiers[0];
        const dispUrl = t?.files?.dispFoam?.url, normUrl = t?.files?.normalHeight?.url;
        if (!dispUrl) { mode = 'gerstner_fallback'; return { loaded: false, mode, fetchAttemptCount, fetch404Count }; }
        fetchAttemptCount += normUrl ? 2 : 1;
        const [dResp, nResp] = await Promise.all([fetchImpl(dispUrl), normUrl ? fetchImpl(normUrl) : Promise.resolve(null)]);
        if (!dResp?.ok || (normUrl && !nResp?.ok)) {
          if (dResp?.status === 404 || nResp?.status === 404) fetch404Count += 1;
          mode = 'gerstner_fallback'; return { loaded: false, mode, fetchAttemptCount, fetch404Count };
        }
        const [dBuf, nBuf] = await Promise.all([dResp.arrayBuffer(), nResp ? nResp.arrayBuffer() : Promise.resolve(null)]);
        return loadFtw2OceanBuffers(dBuf, nBuf);
      }
      const entry = (manifest.entries || []).find((e) => e.tier === tier) || (manifest.entries || [])[0];
      if (!entry?.file) { mode = 'gerstner_fallback'; return { loaded: false, mode, fetchAttemptCount, fetch404Count }; }
      const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
      fetchAttemptCount += 1;
      const binResp = await fetchImpl(`${baseDir}${entry.file}`);
      if (!binResp?.ok) {
        if (binResp?.status === 404) fetch404Count += 1;
        mode = 'gerstner_fallback'; return { loaded: false, mode, fetchAttemptCount, fetch404Count };
      }
      return await loadKtx2OceanBuffer(await binResp.arrayBuffer(), { preferredAstcBlock: entry.astcBlockSize });
    } catch (err) {
      mode = 'gerstner_fallback';
      return { loaded: false, mode, error: err?.message || String(err), fetchAttemptCount, fetch404Count };
    }
  }

  function sampleBytesLayer(bytes, w, h, stride, layerIndex, u, v) {
    if (!bytes) {
      const ph = (layerIndex / Math.max(1, loadedMeta?.layerCount || 64)) * TWO_PI;
      const hh = Math.sin(u * TWO_PI + ph) * 0.25 + Math.cos(v * TWO_PI - ph * 2) * 0.2 + 0.5;
      return [Math.cos(u * TWO_PI + ph) * 0.22 + 0.5, -Math.sin(v * TWO_PI - ph * 2) * 0.22 + 0.5, clamp01(hh), clamp01((hh - 0.65) * 3.0)];
    }
    const x = Math.min(w - 1, Math.max(0, Math.floor(fract(u) * w))), y = Math.min(h - 1, Math.max(0, Math.floor(fract(v) * h)));
    const o = layerIndex * stride + (y * w + x) * 4;
    return o + 3 >= bytes.byteLength ? [0.5, 0.5, 0.5, 0] : [bytes[o] / 255, bytes[o + 1] / 255, bytes[o + 2] / 255, bytes[o + 3] / 255];
  }

  function sampleBlendedPack(bytes, w, h, stride, fb, u, v) {
    const a = sampleBytesLayer(bytes, w, h, stride, fb.layer0, u, v), b = sampleBytesLayer(bytes, w, h, stride, fb.layer1, u, v);
    return [a[0] + (b[0] - a[0]) * fb.blend, a[1] + (b[1] - a[1]) * fb.blend, a[2] + (b[2] - a[2]) * fb.blend, a[3] + (b[3] - a[3]) * fb.blend];
  }

  function update(dt = 1 / 60) { if (isEnabled && !disposed) elapsedSeconds += Math.max(0, sanitizeFinite(dt, 0)); }
  function applyOriginShift(dx, dy, dz) { originAccumX += sanitizeFinite(dx, 0); originAccumY += sanitizeFinite(dy, 0); originAccumZ += sanitizeFinite(dz, 0); }

  function setCompressionTier(nextTier) {
    activeCompression = nextTier || FT_WATER_KTX2_TIERS.AUTO;
    const w = loadedMeta?.width || 256, h = loadedMeta?.height || 256, l = loadedMeta?.layerCount || 64;
    lastVramComparison = computeWaterBakedVramComparison({ width: w, height: h, layerCount: l, capabilities, preferredTier: activeCompression });
    return lastVramComparison;
  }

  function sampleOceanSurfaceAt(localX, localZ, timeOverride = null) {
    if (!isEnabled) return { enabled: false, height: 0, displacement: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, foam: 0, interactiveRipple: 0 };
    const t = timeOverride !== null ? sanitizeFinite(timeOverride, elapsedSeconds) : elapsedSeconds;
    const gx = sanitizeFinite(localX, 0) - originAccumX, gz = sanitizeFinite(localZ, 0) - originAccumZ;
    const gerstner = evaluateAnalyticalGerstner4Cpu(gx, gz, t);
    let dx = gerstner.displacement.x, dy = gerstner.displacement.y, dz = gerstner.displacement.z;
    let nx = gerstner.normal.x, ny = gerstner.normal.y, nz = gerstner.normal.z, foam = gerstner.foam;

    if ((mode === 'baked_ktx2_array64' || mode === 'blender_baked_ftw2_array64') && loadedMeta) {
      const fbA = computeOceanSequenceFrameBlend(t, loopPeriodSeconds, loadedMeta.layerCount);
      const fbB = computeOceanSequenceFrameBlend(t + loopPeriodSeconds * 0.37, loopPeriodSeconds, loadedMeta.layerCount);
      const rx = COS_37 * gx - SIN_37 * gz, rz = SIN_37 * gx + COS_37 * gz, w = loadedMeta.width, h = loadedMeta.height;
      const srcBytes = mode === 'baked_ktx2_array64' && !loadedMeta.usedFallbackRgba8 ? null : level0LayerBytes;
      const sA = sampleBlendedPack(srcBytes, w, h, layerStrideBytes, fbA, gx * macroScale, gz * macroScale);
      const sB = sampleBlendedPack(srcBytes, w, h, layerStrideBytes, fbB, rx * microScale + 0.17, rz * microScale + 0.43);
      if (ftw2Disp) {
        const dA = sampleBlendedPack(ftw2Disp.pixels, w, h, layerStrideBytes, fbA, gx * macroScale, gz * macroScale);
        const dB = sampleBlendedPack(ftw2Disp.pixels, w, h, layerStrideBytes, fbB, rx * microScale + 0.17, rz * microScale + 0.43);
        const dec = (s, i) => ftw2Disp.minDisp[i] + (ftw2Disp.maxDisp[i] - ftw2Disp.minDisp[i]) * s[i];
        const bxL = dec(dB, 0) * 0.37, bzL = dec(dB, 2) * 0.37;
        dx = dec(dA, 0) + (COS_37 * bxL + SIN_37 * bzL); dy = dec(dA, 1) + dec(dB, 1) * 0.37; dz = dec(dA, 2) + (-SIN_37 * bxL + COS_37 * bzL);
        const bakedN = decodeDualScaleOceanSample(sA, sB, 0.37);
        nx = bakedN.normal.x; ny = bakedN.normal.y; nz = bakedN.normal.z; foam = clamp01(Math.max(dA[3], dB[3] * 0.78));
      } else {
        const baked = decodeDualScaleOceanSample(sA, sB, 0.55);
        dy += baked.signedHeight * heightScale; nx += baked.normal.x * 0.7; ny += baked.normal.y * 0.7; nz += baked.normal.z * 0.7;
        foam = clamp01(Math.max(foam, baked.foam));
      }
    }
    let interactiveRipple = 0;
    if (interactiveField && typeof interactiveField.sampleAtWorld === 'function') {
      const fSample = interactiveField.sampleAtWorld(localX, localZ);
      interactiveRipple = sanitizeFinite(fSample?.r ?? fSample?.value ?? 0, 0);
      dy += interactiveRipple * 0.18; foam = clamp01(foam + Math.abs(interactiveRipple) * 0.65);
    }
    const invN = 1 / (Math.hypot(nx, ny, nz) || 1);
    return { enabled: true, mode, height: dy + originAccumY, displacement: { x: dx, y: dy, z: dz }, normal: { x: nx * invN, y: ny * invN, z: nz * invN }, foam, interactiveRipple };
  }

  return {
    setEnabled, loadFtw2OceanBuffers, loadKtx2OceanBuffer, loadFromManifestUrl, setCompressionTier, update, applyOriginShift, sampleOceanSurfaceAt,
    getFtw2Packs: () => ({ dispPack: ftw2Disp, normPack: ftw2Norm }),
    getKtx2VramComparison: () => ({ ...lastVramComparison }),
    getWaterTextureUnitCount: () => (!isEnabled ? 0 : (mode === 'gerstner_fallback' ? 3 : 4)),
    getMemoryBytes: () => (isEnabled ? gpuMemoryBytes : 0),
    getDiagnostics: () => ({
      enabled: isEnabled, mode: isEnabled ? mode : 'disabled', noCommercial: Boolean(noCommercial),
      spatialSizeMeters, loopPeriodSeconds, waterTextureUnits: !isEnabled ? 0 : (mode === 'gerstner_fallback' ? 3 : 4),
      forwardTextureSlotDelta: 0, drawCalls: isEnabled ? 1 : 0, memoryBytes: isEnabled ? gpuMemoryBytes : 0,
      loadedMeta: loadedMeta ? { ...loadedMeta } : null, ktx2Comparison: { ...lastVramComparison },
      fetchAttemptCount, fetch404Count, originAccum: [originAccumX, originAccumY, originAccumZ], disposed,
    }),
    dispose() { if (!disposed) { disposed = true; setEnabled(false); } },
  };
}

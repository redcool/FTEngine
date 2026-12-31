// Ktx2RuntimeTranscoder.js — 本地离线 KTX2/Basis 运行期解析、三轨硬件格式决策、P0-1 整包零拷贝 Worker 解码与纯 JS RGBA8 兜底（FTEngine v0.4.0.0 <= 420L）。
// 圆桌 M-20261214-GRAPHICS-JOBS 条款 #2/#5：纯容器解析、ZLIB 解压与源 vkFormat 同构守门下沉至 rendering/common/Ktx2HeaderAndFormatGuard.js，本模块保留 100% 兼容重导出。

import { decodeNormalXyUnorm8, reconstructNormalFromXy } from './FtPbrShaderCore.js';
import {
  FT_TEXTURE_SEMANTIC_PROFILES,
  GPU_TEXTURE_FORMATS,
  UI_TEXTURE_ALLOWED_FORMATS,
  UI_TEXTURE_FORBIDDEN_FORMATS,
  probeGpuTextureFormatCapabilities,
  resolveDefaultCompressedTexturePolicy,
  resolveOptimalTextureFormat,
  validateUiTextureFormat,
} from '../common/GpuTextureAndBufferTools.js';
import {
  FORMAT_BITS_PER_PIXEL, FORMAT_BLOCK_SPECS, KTX2_HEADER_BYTES, KTX2_MAGIC_BYTES, KTX2_VK_FORMATS,
  calculatePbrSetVramComparison, estimateTextureVramBytes, evaluateKtx2SourceFormatGuard,
  guardKtx2TextureFormat, parseKtx2HeaderAndMetadata, resolveAstcBlockFromVkFormat, unpackKtx2LevelPayload,
} from '../common/Ktx2HeaderAndFormatGuard.js';

export {
  GPU_TEXTURE_FORMATS, FT_TEXTURE_SEMANTIC_PROFILES, UI_TEXTURE_ALLOWED_FORMATS, UI_TEXTURE_FORBIDDEN_FORMATS,
  resolveDefaultCompressedTexturePolicy, validateUiTextureFormat,
  KTX2_MAGIC_BYTES, KTX2_HEADER_BYTES, KTX2_VK_FORMATS,
  FORMAT_BITS_PER_PIXEL, FORMAT_BLOCK_SPECS, resolveAstcBlockFromVkFormat,
  estimateTextureVramBytes, calculatePbrSetVramComparison, parseKtx2HeaderAndMetadata,
  evaluateKtx2SourceFormatGuard, guardKtx2TextureFormat,
};

const textEncoder = new TextEncoder();

function writeUint64FromNumber(view, byteOffset, value) {
  view.setUint32(byteOffset, value >>> 0, true);
  view.setUint32(byteOffset + 4, Math.floor(value / 4294967296) >>> 0, true);
}

export function detectCompressedTextureSupport(glOrAdapterOrMock = null) {
  const caps = probeGpuTextureFormatCapabilities(glOrAdapterOrMock);
  return { bc7: caps.bc7, bc5: caps.bc5, astc: caps.astc, etc2: caps.etc2, source: caps.source };
}

export function selectTranscodeTargetFormat(capabilities, options = {}) {
  return resolveOptimalTextureFormat(capabilities, options);
}

export function buildRuntimeTestKtx2Buffer({
  width = 16, height = 16, rgbaPixels = null, mipLevels = 1, layerCount = 0,
  vkFormat = null, astcBlockSize = null, profile = 'uastc', channelLayout = 'rgba_srgb', colorSpace = null,
} = {}) {
  const w = Math.max(4, Math.floor(width));
  const h = Math.max(4, Math.floor(height));
  const levels = Math.max(1, Math.min(Math.floor(Math.log2(Math.max(w, h))) + 1, Math.floor(mipLevels)));
  const rawLayerCount = Math.max(0, Math.floor(layerCount || 0));
  const effectiveLayers = Math.max(1, rawLayerCount);
  const resolvedSpace = colorSpace || (channelLayout === 'rgba_srgb' ? 'srgb' : 'linear');

  const levelPayloads = [];
  let lw = w; let lh = h;
  for (let lv = 0; lv < levels; lv += 1) {
    const layerStride = lw * lh * 4;
    const buf = new Uint8Array(layerStride * effectiveLayers);
    if (lv === 0 && rgbaPixels && rgbaPixels.length >= buf.length) {
      buf.set(rgbaPixels.subarray(0, buf.length));
    } else {
      for (let layer = 0; layer < effectiveLayers; layer += 1) {
        const baseOff = layer * layerStride;
        for (let y = 0; y < lh; y += 1) {
          for (let x = 0; x < lw; x += 1) {
            const idx = baseOff + (y * lw + x) * 4;
            if (channelLayout === 'normal_xy_linear' || channelLayout === 'dual_normal_rg_ba_linear') {
              const u = (x / Math.max(1, lw - 1)) * 2 - 1;
              const v = (y / Math.max(1, lh - 1)) * 2 - 1;
              buf[idx] = Math.round((Math.sin(u * Math.PI) * 0.45 * 0.5 + 0.5) * 255);
              buf[idx + 1] = Math.round((Math.cos(v * Math.PI) * 0.45 * 0.5 + 0.5) * 255);
              buf[idx + 2] = channelLayout === 'dual_normal_rg_ba_linear' ? Math.round((Math.sin(u * Math.PI * 3) * 0.25 + 0.5) * 255) : 255;
              buf[idx + 3] = channelLayout === 'dual_normal_rg_ba_linear' ? Math.round((Math.cos(v * Math.PI * 3) * 0.25 + 0.5) * 255) : 255;
            } else {
              buf[idx] = (x * 17 + lv * 29 + layer * 7) & 255;
              buf[idx + 1] = (y * 19 + lv * 31 + layer * 11) & 255;
              buf[idx + 2] = ((x ^ y) * 13 + 96 + layer * 5) & 255;
              buf[idx + 3] = 255;
            }
          }
        }
      }
    }
    levelPayloads.push({ width: lw, height: lh, data: buf });
    lw = Math.max(1, lw >> 1);
    lh = Math.max(1, lh >> 1);
  }

  const dfdBytes = new Uint8Array(28);
  new DataView(dfdBytes.buffer).setUint32(0, 28, true);
  dfdBytes[12] = 1; dfdBytes[13] = 1; dfdBytes[14] = resolvedSpace === 'srgb' ? 2 : 1;

  const kvdPairs = [
    ['KTXwriter', 'FTEngine-RuntimeTestKtx2'],
    ['ft_profile', String(profile)],
    ['ft_channel_layout', String(channelLayout)],
    ['ft_color_space', resolvedSpace],
  ];
  if (rawLayerCount > 0) kvdPairs.push(['ft_layer_count', String(rawLayerCount)]);
  if (astcBlockSize) kvdPairs.push(['ft_astc_block_size', String(astcBlockSize)]);

  const encodedKvdChunks = [];
  let kvdLen = 0;
  for (const [k, v] of kvdPairs) {
    const kb = textEncoder.encode(k);
    const vb = textEncoder.encode(v);
    const rawLen = kb.length + 1 + vb.length + 1;
    const chunk = new Uint8Array(4 + ((rawLen + 3) & ~3));
    new DataView(chunk.buffer).setUint32(0, rawLen, true);
    chunk.set(kb, 4); chunk[4 + kb.length] = 0; chunk.set(vb, 4 + kb.length + 1);
    encodedKvdChunks.push(chunk);
    kvdLen += chunk.byteLength;
  }

  const dfdOffset = KTX2_HEADER_BYTES + levels * 24;
  const kvdOffset = dfdOffset + dfdBytes.byteLength;
  let dataCursor = (kvdOffset + kvdLen + 15) & ~15;
  const levelOffsets = [];
  for (let lv = 0; lv < levels; lv += 1) {
    levelOffsets.push(dataCursor);
    dataCursor = (dataCursor + levelPayloads[lv].data.byteLength + 15) & ~15;
  }

  const out = new ArrayBuffer(dataCursor);
  const outBytes = new Uint8Array(out);
  const view = new DataView(out);
  for (let i = 0; i < KTX2_MAGIC_BYTES.length; i += 1) outBytes[i] = KTX2_MAGIC_BYTES[i];
  const resolvedVkFormat = vkFormat ?? (resolvedSpace === 'srgb' ? KTX2_VK_FORMATS.VK_FORMAT_R8G8B8A8_SRGB : KTX2_VK_FORMATS.VK_FORMAT_R8G8B8A8_UNORM);
  view.setUint32(12, resolvedVkFormat, true); view.setUint32(16, 1, true);
  view.setUint32(20, w, true); view.setUint32(24, h, true); view.setUint32(28, 0, true);
  view.setUint32(32, rawLayerCount, true); view.setUint32(36, 1, true); view.setUint32(40, levels, true);
  view.setUint32(44, 0, true); view.setUint32(48, dfdOffset, true); view.setUint32(52, dfdBytes.byteLength, true);
  view.setUint32(56, kvdOffset, true); view.setUint32(60, kvdLen, true);
  writeUint64FromNumber(view, 64, 0); writeUint64FromNumber(view, 72, 0);

  for (let lv = 0; lv < levels; lv += 1) {
    const off = KTX2_HEADER_BYTES + lv * 24;
    writeUint64FromNumber(view, off, levelOffsets[lv]);
    writeUint64FromNumber(view, off + 8, levelPayloads[lv].data.byteLength);
    writeUint64FromNumber(view, off + 16, levelPayloads[lv].data.byteLength);
  }
  outBytes.set(dfdBytes, dfdOffset);
  let kc = kvdOffset;
  for (const chunk of encodedKvdChunks) { outBytes.set(chunk, kc); kc += chunk.byteLength; }
  for (let lv = 0; lv < levels; lv += 1) outBytes.set(levelPayloads[lv].data, levelOffsets[lv]);
  return out;
}

export function createKtx2RuntimeTranscoder(options = {}) {
  const capabilities = detectCompressedTextureSupport(options.capabilities || null);
  const wasmTranscoder = typeof options.wasmTranscoder === 'function' ? options.wasmTranscoder : null;
  const workerBridge = typeof options.workerBridge === 'function' ? options.workerBridge : null;
  const zeroCopyChannel = options.zeroCopyChannel || null;

  let totalTranscoded = 0; let workerTranscodeCount = 0;
  let zeroCopyWholeCount = 0; let fallbackRgba8Count = 0;

  async function transcodeViaZeroCopyChannel(channel, rawBuffer, activeCaps, transcodeOptions) {
    const res = await channel.dispatchKtx2WholeDecode({
      rawKtx2Buffer: rawBuffer, capabilities: activeCaps,
      minMipLevel: transcodeOptions.minMipLevel, maxMipLevel: transcodeOptions.maxMipLevel,
      preferredAstcBlock: transcodeOptions.preferredAstcBlock, forceFallbackRgba8: Boolean(transcodeOptions.forceFallbackRgba8),
      assetUrl: transcodeOptions.assetUrl || '', abortToken: transcodeOptions.abortToken || null,
    });
    const packedBuf = res.packedLevelsBuf;
    const packedBytes = packedBuf instanceof ArrayBuffer ? new Uint8Array(packedBuf) : new Uint8Array(0);
    const levelOffsets = Array.isArray(res.levelOffsets) ? res.levelOffsets : [];
    const decodedLevels = levelOffsets.map((m) => ({
      level: m.level, width: m.width, height: m.height, byteOffset: m.byteOffset, byteLength: m.byteLength,
      data: packedBytes.subarray(m.byteOffset, m.byteOffset + m.byteLength),
    }));
    totalTranscoded += 1; workerTranscodeCount += 1; zeroCopyWholeCount += 1;
    if (!res.isBlockCompressed) fallbackRgba8Count += 1;
    const uncompressedRgba8Bytes = estimateTextureVramBytes(res.width, res.height, GPU_TEXTURE_FORMATS.RGBA8_UNORM, decodedLevels.length || 1, res.layerCount);
    return {
      width: res.width, height: res.height, layerCount: res.layerCount, isTextureArray: res.isTextureArray,
      astcBlockSize: res.astcBlockSize, levelCount: res.levelCount, decodedLevelRange: res.decodedLevelRange,
      targetFormat: res.targetFormat, isBlockCompressed: res.isBlockCompressed, sourceVkFormat: res.sourceVkFormat,
      sourceFormatMismatch: res.sourceFormatMismatch, unpackedSupercompression: res.unpackedSupercompression,
      channelLayout: res.channelLayout, colorSpace: res.colorSpace, profile: res.profile, kvd: res.kvd || {},
      levels: decodedLevels, packedLevelsBuf: packedBuf, levelOffsets, returnedRawBuffer: res.returnedRawBuffer || null,
      copiedBytes: res.copiedBytes ?? 0, totalGpuBytes: res.totalGpuBytes, uncompressedRgba8Bytes,
      vramSavingRatio: uncompressedRgba8Bytes > 0 ? 1 - res.totalGpuBytes / uncompressedRgba8Bytes : 0,
      usedWorker: true, usedZeroCopyWholeDecode: true, usedFallbackRgba8: !res.isBlockCompressed,
      transferables: packedBuf instanceof ArrayBuffer ? [packedBuf] : [],
    };
  }

  async function transcodeKtx2(arrayBuffer, transcodeOptions = {}) {
    const activeCaps = transcodeOptions.capabilities ? detectCompressedTextureSupport(transcodeOptions.capabilities) : capabilities;
    const activeChannel = transcodeOptions.zeroCopyChannel || zeroCopyChannel;
    if (activeChannel?.dispatchKtx2WholeDecode && transcodeOptions.useWorker !== false && arrayBuffer instanceof ArrayBuffer) {
      return transcodeViaZeroCopyChannel(activeChannel, arrayBuffer, activeCaps, transcodeOptions);
    }

    const parsed = parseKtx2HeaderAndMetadata(arrayBuffer);
    const targetFormat = selectTranscodeTargetFormat(activeCaps, {
      channelLayout: parsed.ftChannelLayout, colorSpace: parsed.ftColorSpace,
      preferredAstcBlock: transcodeOptions.preferredAstcBlock || parsed.astcBlockSize || '4x4',
      forceFallbackRgba8: Boolean(transcodeOptions.forceFallbackRgba8),
    });

    const isCompressedTarget = (FORMAT_BITS_PER_PIXEL[targetFormat] ?? 32) < 32;
    const minLevel = Math.max(0, Math.min(parsed.levelCount - 1, Math.floor(transcodeOptions.minMipLevel ?? 0)));
    const maxLevel = Math.max(minLevel, Math.min(parsed.levelCount - 1, Math.floor(transcodeOptions.maxMipLevel ?? parsed.levelCount - 1)));
    const srcBytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);

    const hasExt = Boolean((workerBridge && transcodeOptions.useWorker !== false) || wasmTranscoder);
    const guard = evaluateKtx2SourceFormatGuard(parsed, targetFormat, { hasExternalTranscoder: hasExt, isCompressedTarget });
    const effectiveCompressed = guard.effectiveCompressed;

    const decodedLevels = [];
    const transferables = [];
    let totalGpuBytes = 0; let usedWorker = false; let usedFallbackRgba8 = !effectiveCompressed; let unpackedSupercompression = false;

    for (let lv = minLevel; lv <= maxLevel; lv += 1) {
      const info = parsed.levels[lv];
      const rawSlice = info.byteOffset + info.byteLength <= srcBytes.byteLength
        ? srcBytes.subarray(info.byteOffset, info.byteOffset + info.byteLength) : new Uint8Array(0);
      const expectedRgba8 = info.width * info.height * 4 * parsed.layerCount;
      let unpacked = { ok: false, decompressed: false, bytes: rawSlice };
      try {
        unpacked = unpackKtx2LevelPayload(rawSlice, parsed, info.uncompressedByteLength || expectedRgba8);
        if (unpacked.decompressed) unpackedSupercompression = true;
      } catch (err) {
        unpacked = { ok: false, decompressed: false, bytes: rawSlice, error: err?.message || String(err) };
      }
      const payloadBytes = unpacked.ok ? unpacked.bytes : rawSlice;

      let outData;
      if (workerBridge && transcodeOptions.useWorker !== false) {
        const wRes = await workerBridge({ level: lv, width: info.width, height: info.height, targetFormat, channelLayout: parsed.ftChannelLayout, payload: rawSlice });
        outData = wRes instanceof Uint8Array ? wRes : new Uint8Array(wRes.buffer || wRes);
        usedWorker = true;
      } else if (wasmTranscoder && isCompressedTarget) {
        const wRes = await wasmTranscoder(rawSlice, { level: lv, width: info.width, height: info.height, targetFormat, channelLayout: parsed.ftChannelLayout });
        outData = wRes instanceof Uint8Array ? wRes : new Uint8Array(wRes.buffer || wRes);
      } else if (effectiveCompressed) {
        const expectedBytes = estimateTextureVramBytes(info.width, info.height, targetFormat, 1, parsed.layerCount);
        outData = new Uint8Array(expectedBytes);
        const copyLen = Math.min(expectedBytes, payloadBytes.byteLength);
        if (copyLen > 0) outData.set(payloadBytes.subarray(0, copyLen), 0);
      } else {
        usedFallbackRgba8 = true;
        outData = new Uint8Array(expectedRgba8);
        if (unpacked.ok && payloadBytes.byteLength >= expectedRgba8) {
          outData.set(payloadBytes.subarray(0, expectedRgba8));
        } else {
          const isDual = parsed.ftChannelLayout === 'dual_normal_rg_ba_linear';
          const isNorm = isDual || parsed.ftChannelLayout === 'normal_xy_linear';
          for (let i = 0; i < expectedRgba8; i += 4) {
            if (isNorm) { outData[i] = 128; outData[i + 1] = 128; outData[i + 2] = isDual ? 128 : 255; outData[i + 3] = isDual ? 128 : 255; }
            else { outData[i] = 180; outData[i + 1] = 176; outData[i + 2] = 168; outData[i + 3] = 255; }
          }
        }
      }

      totalGpuBytes += outData.byteLength;
      transferables.push(outData.buffer);
      decodedLevels.push({ level: lv, width: info.width, height: info.height, byteLength: outData.byteLength, data: outData });
    }

    totalTranscoded += 1;
    if (usedWorker) workerTranscodeCount += 1;
    if (usedFallbackRgba8) fallbackRgba8Count += 1;
    const uncompressedRgba8Bytes = estimateTextureVramBytes(parsed.pixelWidth, parsed.pixelHeight, GPU_TEXTURE_FORMATS.RGBA8_UNORM, maxLevel - minLevel + 1, parsed.layerCount);

    return {
      width: parsed.pixelWidth, height: parsed.pixelHeight, layerCount: parsed.layerCount, isTextureArray: parsed.isTextureArray,
      astcBlockSize: parsed.astcBlockSize, levelCount: parsed.levelCount, decodedLevelRange: [minLevel, maxLevel],
      targetFormat: effectiveCompressed ? targetFormat : GPU_TEXTURE_FORMATS.RGBA8_UNORM, isBlockCompressed: effectiveCompressed,
      sourceVkFormat: parsed.vkFormat, sourceFormatMismatch: guard.sourceFormatMismatch, unpackedSupercompression,
      channelLayout: parsed.ftChannelLayout, colorSpace: parsed.ftColorSpace, profile: parsed.ftProfile, kvd: parsed.kvd,
      levels: decodedLevels, totalGpuBytes, uncompressedRgba8Bytes,
      vramSavingRatio: uncompressedRgba8Bytes > 0 ? 1 - totalGpuBytes / uncompressedRgba8Bytes : 0,
      usedWorker, usedZeroCopyWholeDecode: false, usedFallbackRgba8, transferables,
    };
  }

  function sampleReconstructedNormal(rgbaBytes, width, x, y) {
    const idx = (y * width + x) * 4;
    return decodeNormalXyUnorm8(rgbaBytes[idx], rgbaBytes[idx + 1]);
  }

  return {
    capabilities, parseKtx2HeaderAndMetadata,
    selectTranscodeTargetFormat: (opts) => selectTranscodeTargetFormat(capabilities, opts),
    transcodeKtx2, sampleReconstructedNormal, reconstructNormalFromXy,
    getStats: () => ({ capabilities, totalTranscoded, workerTranscodeCount, zeroCopyWholeCount, fallbackRgba8Count }),
  };
}

// Ktx2HeaderAndFormatGuard.js — L2 渲染公共层 KTX2 容器解析、显存估算与源 vkFormat 同构守门单源入口（FTEngine v0.4.0.0 · 圆桌条款 #2）。
// 架构职责：
//   1. 下沉纯 KTX2 容器解析、ZLIB 解压与源 vkFormat 同构守门至 rendering/common/（共享 L1 Ktx2BinaryCodec），
//      彻底保证 rendering/graphics/ 零导入 rendering/pbr/ 等上层渲染子域（0 循环依赖、0 DAG 违规）；
//   2. rendering/pbr/Ktx2RuntimeTranscoder.js 与 Ktx2ZlibInflateUnit.js 100% 保持兼容重导出。

import { GPU_TEXTURE_FORMATS } from './GpuTextureAndBufferTools.js';
import {
  KTX2_HEADER_BYTES,
  KTX2_MAGIC_BYTES,
  KTX2_VK_FORMATS,
  evaluateKtx2SourceFormatGuard,
  inflateRawSync,
  inflateZlibSync,
  parseKtx2HeaderAndMetadata,
  resolveAstcBlockFromVkFormat,
  unpackKtx2LevelPayload,
} from '../../core/worker-jobs/Ktx2BinaryCodec.js';

export {
  KTX2_MAGIC_BYTES,
  KTX2_HEADER_BYTES,
  KTX2_VK_FORMATS,
  resolveAstcBlockFromVkFormat,
  inflateRawSync,
  inflateZlibSync,
  unpackKtx2LevelPayload,
  parseKtx2HeaderAndMetadata,
  evaluateKtx2SourceFormatGuard,
};

export const FORMAT_BITS_PER_PIXEL = Object.freeze({
  [GPU_TEXTURE_FORMATS.BC7_RGBA]: 8,
  [GPU_TEXTURE_FORMATS.BC7_SRGB]: 8,
  [GPU_TEXTURE_FORMATS.BC5_RG]: 8,
  [GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA]: 8,
  [GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB]: 8,
  [GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA]: 3.56,
  [GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB]: 3.56,
  [GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA]: 2,
  [GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB]: 2,
  [GPU_TEXTURE_FORMATS.ETC2_RGBA]: 8,
  [GPU_TEXTURE_FORMATS.RGBA8_UNORM]: 32,
  [GPU_TEXTURE_FORMATS.RGBA8_SRGB]: 32,
});

export const FORMAT_BLOCK_SPECS = Object.freeze({
  [GPU_TEXTURE_FORMATS.BC7_RGBA]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.BC7_SRGB]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.BC5_RG]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA]: Object.freeze({ bw: 6, bh: 6, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB]: Object.freeze({ bw: 6, bh: 6, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA]: Object.freeze({ bw: 8, bh: 8, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ASTC_8X8_SRGB]: Object.freeze({ bw: 8, bh: 8, bytesPerBlock: 16 }),
  [GPU_TEXTURE_FORMATS.ETC2_RGBA]: Object.freeze({ bw: 4, bh: 4, bytesPerBlock: 16 }),
});

/**
 * 精确估算纹理（含完整或部分 Mip 链及可选 Texture2DArray layerCount）在显存中占用的字节数。
 */
export function estimateTextureVramBytes(
  width,
  height,
  format = GPU_TEXTURE_FORMATS.RGBA8_UNORM,
  mipCount = 1,
  layerCount = 1
) {
  const safeLevels = Math.max(1, Math.floor(mipCount));
  const effectiveLayers = Math.max(1, Math.floor(layerCount || 1));
  const blockSpec = FORMAT_BLOCK_SPECS[format] || null;
  let totalBytes = 0;
  let w = Math.max(1, Math.floor(width));
  let h = Math.max(1, Math.floor(height));

  for (let level = 0; level < safeLevels; level += 1) {
    if (blockSpec) {
      const blocksX = Math.max(1, Math.ceil(w / blockSpec.bw));
      const blocksY = Math.max(1, Math.ceil(h / blockSpec.bh));
      totalBytes += blocksX * blocksY * blockSpec.bytesPerBlock * effectiveLayers;
    } else {
      totalBytes += w * h * 4 * effectiveLayers;
    }
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  return totalBytes;
}

/**
 * 计算整套 PBR 纹理（Albedo + Normal XY + ORM）在 BC7/BC5 与 ASTC 4×4 下相对 RGBA8 的显存降幅。
 */
export function calculatePbrSetVramComparison(width = 2048, height = 2048, mipCount = null) {
  const levels = mipCount ?? Math.floor(Math.log2(Math.max(width, height))) + 1;
  const rgba8Bytes = estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.RGBA8_UNORM, levels) * 3;
  const bcBytes =
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.BC7_SRGB, levels) +
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.BC5_RG, levels) +
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.BC7_RGBA, levels);
  const astcBytes =
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB, levels) +
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA, levels) +
    estimateTextureVramBytes(width, height, GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA, levels);

  return {
    width,
    height,
    mipLevels: levels,
    rgba8TotalBytes: rgba8Bytes,
    bc7Bc5TotalBytes: bcBytes,
    astc4x4TotalBytes: astcBytes,
    bcSavingRatio: 1 - bcBytes / rgba8Bytes,
    astcSavingRatio: 1 - astcBytes / rgba8Bytes,
  };
}

/**
 * 对原始 KTX2 缓冲或已解析头执行一步同构守门（供 FTGraphicsResources 与 Ktx2RuntimeTranscoder 共用）。
 */
export function guardKtx2TextureFormat({
  parsedHeader = null,
  sourceVkFormat = null,
  supercompressionScheme = 0,
  targetFormat = GPU_TEXTURE_FORMATS.RGBA8_UNORM,
  hasExternalTranscoder = false,
} = {}) {
  const isCompressedTarget = (FORMAT_BITS_PER_PIXEL[targetFormat] ?? 32) < 32;
  const hdr = parsedHeader || {
    vkFormat: Number(sourceVkFormat ?? 0),
    supercompressionScheme: Number(supercompressionScheme ?? 0),
  };
  return evaluateKtx2SourceFormatGuard(hdr, targetFormat, {
    hasExternalTranscoder,
    isCompressedTarget,
  });
}

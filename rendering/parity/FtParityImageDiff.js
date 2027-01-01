// FtParityImageDiff.js — 跨后端（WebGPU vs WebGL2）同场景像素级 SSIM、通道差、RMS 与热图统计对比器（L2 · 零 DOM/Three · <=160L）。
// 设计说明：采用单趟非重叠滑块偏移方差算法，全程零临时 TypedArray 分配，避免大分辨率帧对比造成热路径 GC 抖动。

import { evaluateLumaRec709Cpu } from '../common/ShaderLibTools.js';

export const FT_PARITY_IMAGE_DIFF_SCHEMA = 'ft.parity.image-diff/v1';

export const FT_PARITY_IMAGE_DIFF_DEFAULTS = Object.freeze({
  windowSize: 8,
  channelTolerance: 4,
  maxAllowedPixelDiffPct: 5.0,
  minPassSsim: 0.92,
  c1: 6.5025,  // (0.01 * 255)^2
  c2: 58.5225, // (0.03 * 255)^2
});

const clampRange = (value, lo, hi) => (value < lo ? lo : value > hi ? hi : value);
const round4 = (value) => Math.round(value * 10000) / 10000;
const round6 = (value) => Math.round(value * 1000000) / 1000000;
const readFinite = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };

function writeHeatmapPixel(buffer, offset, delta, tolerance) {
  if (delta === 0) { buffer[offset] = 0; buffer[offset + 1] = 32; buffer[offset + 2] = 16; }
  else if (delta <= tolerance) { buffer[offset] = 40; buffer[offset + 1] = 180; buffer[offset + 2] = 90; }
  else if (delta <= 32) { buffer[offset] = 240; buffer[offset + 1] = 180; buffer[offset + 2] = 30; }
  else { buffer[offset] = 255; buffer[offset + 1] = 48; buffer[offset + 2] = 48; }
  buffer[offset + 3] = 255;
}

/**
 * 计算两幅同尺寸 RGBA8 帧缓存的均值 SSIM、最大通道差、RMS 像素差、超阈值差异占比与区块热图统计。
 * @param {Uint8Array|Uint8ClampedArray|number[]} rgbaA 基准帧（例如 WebGPU）
 * @param {Uint8Array|Uint8ClampedArray|number[]} rgbaB 对照帧（例如 WebGL2）
 * @param {number} width 图像宽度（像素）
 * @param {number} height 图像高度（像素）
 * @param {object} [options] 可选配置（支持传入 outHeatmapRgba 实现零分配热图直写）
 */
export function computeParitySsimAndDelta(rgbaA, rgbaB, width, height, options = {}) {
  const safeWidth = Math.trunc(Number(width));
  const safeHeight = Math.trunc(Number(height));
  if (!Number.isFinite(safeWidth) || !Number.isFinite(safeHeight) || safeWidth <= 0 || safeHeight <= 0) {
    throw new RangeError(`FtParityImageDiff: 非法图像尺寸 (${width}x${height})`);
  }
  const pixelCount = safeWidth * safeHeight;
  const requiredLength = pixelCount * 4;
  if (!rgbaA || !rgbaB || rgbaA.length < requiredLength || rgbaB.length < requiredLength) {
    throw new RangeError(`FtParityImageDiff: RGBA 缓冲长度不足，需要至少 ${requiredLength} 字节`);
  }

  const windowSize = clampRange(Math.trunc(readFinite(options.windowSize, FT_PARITY_IMAGE_DIFF_DEFAULTS.windowSize)), 2, 32);
  const tolerance = clampRange(Math.trunc(readFinite(options.channelTolerance, FT_PARITY_IMAGE_DIFF_DEFAULTS.channelTolerance)), 0, 255);
  const maxAllowedPixelDiffPct = Math.max(0, readFinite(options.maxAllowedPixelDiffPct, FT_PARITY_IMAGE_DIFF_DEFAULTS.maxAllowedPixelDiffPct));
  const minPassSsim = clampRange(readFinite(options.minPassSsim, FT_PARITY_IMAGE_DIFF_DEFAULTS.minPassSsim), -1, 1);
  const c1 = Math.max(1e-6, readFinite(options.c1, FT_PARITY_IMAGE_DIFF_DEFAULTS.c1));
  const c2 = Math.max(1e-6, readFinite(options.c2, FT_PARITY_IMAGE_DIFF_DEFAULTS.c2));
  const outHeatmap = options.outHeatmapRgba && options.outHeatmapRgba.length >= requiredLength ? options.outHeatmapRgba : null;

  let maxChannelDiff = 0, channelSqErrorSum = 0, diffPixelCount = 0;
  let exactBins = 0, subtleBins = 0, moderateBins = 0, severeBins = 0;
  let blockCount = 0, ssimSum = 0, minBlockSsim = 1.0;
  let worstBlockX = 0, worstBlockY = 0, worstBlockMaxDelta = 0;
  let worstBlockW = Math.min(windowSize, safeWidth), worstBlockH = Math.min(windowSize, safeHeight);

  for (let blockY = 0; blockY < safeHeight; blockY += windowSize) {
    const endY = Math.min(safeHeight, blockY + windowSize);
    for (let blockX = 0; blockX < safeWidth; blockX += windowSize) {
      const endX = Math.min(safeWidth, blockX + windowSize);
      let sampleCount = 0, baseLumaA = 0, baseLumaB = 0;
      let sumDa = 0, sumDb = 0, sumDa2 = 0, sumDb2 = 0, sumDaDb = 0, blockMaxDelta = 0;

      for (let py = blockY; py < endY; py += 1) {
        const rowBase = py * safeWidth;
        for (let px = blockX; px < endX; px += 1) {
          const offset = (rowBase + px) * 4;
          const rA = rgbaA[offset], gA = rgbaA[offset + 1], bA = rgbaA[offset + 2];
          const rB = rgbaB[offset], gB = rgbaB[offset + 1], bB = rgbaB[offset + 2];
          const dR = Math.abs(rA - rB), dG = Math.abs(gA - gB), dB = Math.abs(bA - bB);
          const pixelDelta = dR >= dG ? (dR >= dB ? dR : dB) : (dG >= dB ? dG : dB);

          if (pixelDelta > maxChannelDiff) maxChannelDiff = pixelDelta;
          if (pixelDelta > blockMaxDelta) blockMaxDelta = pixelDelta;
          channelSqErrorSum += dR * dR + dG * dG + dB * dB;
          if (pixelDelta > tolerance) diffPixelCount += 1;
          if (pixelDelta === 0) exactBins += 1;
          else if (pixelDelta <= tolerance) subtleBins += 1;
          else if (pixelDelta <= 32) moderateBins += 1;
          else severeBins += 1;
          if (outHeatmap) writeHeatmapPixel(outHeatmap, offset, pixelDelta, tolerance);

          // 以块首像素为平移基准，防止高亮平坦区单趟方差计算发生浮点抵消
          const lumaA = evaluateLumaRec709Cpu(rA, gA, bA);
          const lumaB = evaluateLumaRec709Cpu(rB, gB, bB);
          if (sampleCount === 0) { baseLumaA = lumaA; baseLumaB = lumaB; }
          const deltaA = lumaA - baseLumaA;
          const deltaB = lumaB - baseLumaB;
          sumDa += deltaA; sumDb += deltaB;
          sumDa2 += deltaA * deltaA; sumDb2 += deltaB * deltaB; sumDaDb += deltaA * deltaB;
          sampleCount += 1;
        }
      }

      const invCount = 1 / Math.max(1, sampleCount);
      const meanA = baseLumaA + sumDa * invCount;
      const meanB = baseLumaB + sumDb * invCount;
      const invVarDenom = 1 / Math.max(1, sampleCount > 1 ? sampleCount - 1 : 1);
      const varA = Math.max(0, (sumDa2 - sumDa * sumDa * invCount) * invVarDenom);
      const varB = Math.max(0, (sumDb2 - sumDb * sumDb * invCount) * invVarDenom);
      const covAB = (sumDaDb - sumDa * sumDb * invCount) * invVarDenom;

      const numerator = (2 * meanA * meanB + c1) * (2 * covAB + c2);
      const denominator = (meanA * meanA + meanB * meanB + c1) * (varA + varB + c2);
      const blockSsim = denominator > 1e-12 ? clampRange(numerator / denominator, -1, 1) : 1.0;

      ssimSum += blockSsim;
      blockCount += 1;
      if (blockSsim < minBlockSsim - 1e-9 || (Math.abs(blockSsim - minBlockSsim) <= 1e-9 && blockMaxDelta > worstBlockMaxDelta)) {
        minBlockSsim = blockSsim;
        worstBlockX = blockX; worstBlockY = blockY;
        worstBlockW = endX - blockX; worstBlockH = endY - blockY;
        worstBlockMaxDelta = blockMaxDelta;
      }
    }
  }

  const meanSsim = round6(blockCount > 0 ? ssimSum / blockCount : 1.0);
  const rmsPixelDiff = round4(Math.sqrt(channelSqErrorSum / Math.max(1, pixelCount * 3)));
  const pixelDiffPct = round4((diffPixelCount / Math.max(1, pixelCount)) * 100);
  const psnrDb = rmsPixelDiff > 1e-6 ? round4(20 * Math.log10(255 / rmsPixelDiff)) : 100;

  return {
    schema: FT_PARITY_IMAGE_DIFF_SCHEMA,
    width: safeWidth,
    height: safeHeight,
    pixelCount,
    blockCount,
    ssim: meanSsim,
    minBlockSsim: round6(minBlockSsim),
    maxChannelDiff,
    maxChannelDiffNorm: round4(maxChannelDiff / 255),
    rmsPixelDiff,
    rmsPixelDiffNorm: round4(rmsPixelDiff / 255),
    psnrDb,
    diffPixelCount,
    pixelDiffPct,
    withinTolerance: meanSsim >= minPassSsim && pixelDiffPct <= maxAllowedPixelDiffPct,
    heatmap: {
      bins: { exact: exactBins, subtle: subtleBins, moderate: moderateBins, severe: severeBins },
      worstBlock: { x: worstBlockX, y: worstBlockY, width: worstBlockW, height: worstBlockH, ssim: round6(minBlockSsim), maxDelta: worstBlockMaxDelta },
    },
  };
}

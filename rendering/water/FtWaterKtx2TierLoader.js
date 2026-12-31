// FtWaterKtx2TierLoader.js — FTWater 2.1 烘焙水体 KTX2（BC5 法线 / BC7 位移 / ASTC 6×6 移动）压缩分级探测、显存对比与 0-404 回退（<=220L）。

import {
  GPU_TEXTURE_FORMATS,
  detectCompressedTextureSupport,
  estimateTextureVramBytes,
  createKtx2RuntimeTranscoder,
  buildRuntimeTestKtx2Buffer,
} from '../pbr/Ktx2RuntimeTranscoder.js';

export const FT_WATER_KTX2_TIERS = Object.freeze({
  AUTO: 'auto',
  DESKTOP_BC7_BC5: 'desktop_bc7_bc5',
  MOBILE_ASTC_6X6: 'mobile_astc_6x6',
  UNCOMPRESSED_RGBA8: 'uncompressed_rgba8',
});

export const FT_WATER_DEFAULT_TILING_OFFSET = Object.freeze({
  tileScaleA: 2.4,
  tileScaleB: 0.89,
  offsetX: 0.0,
  offsetZ: 0.0,
  rotAngleRad: 0.6457718, // 37 deg 非谐波错角
});

const MB = 1024 * 1024;

/** 根据硬件纹理能力与用户偏好决议水体 KTX2 压缩档位（桌面 BC7+BC5 / 移动 ASTC 6×6 / 兜底 RGBA8）。 */
export function resolveWaterKtx2CompressionProfile(glOrCaps = null, preferredTier = FT_WATER_KTX2_TIERS.AUTO) {
  const caps = detectCompressedTextureSupport(glOrCaps);
  if (preferredTier === FT_WATER_KTX2_TIERS.UNCOMPRESSED_RGBA8) {
    return { tier: FT_WATER_KTX2_TIERS.UNCOMPRESSED_RGBA8, dispFormat: GPU_TEXTURE_FORMATS.RGBA8_UNORM, normFormat: GPU_TEXTURE_FORMATS.RGBA8_UNORM, astcBlock: null, caps };
  }
  if (preferredTier === FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6 || (preferredTier === FT_WATER_KTX2_TIERS.AUTO && caps.astc && !caps.bc7)) {
    return { tier: FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6, dispFormat: GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, normFormat: GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, astcBlock: '6x6', caps };
  }
  if (preferredTier === FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5 || (preferredTier === FT_WATER_KTX2_TIERS.AUTO && (caps.bc7 || caps.bc5))) {
    return {
      tier: FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5,
      dispFormat: caps.bc7 || preferredTier === FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5 ? GPU_TEXTURE_FORMATS.BC7_RGBA : GPU_TEXTURE_FORMATS.RGBA8_UNORM,
      normFormat: caps.bc5 || preferredTier === FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5 ? GPU_TEXTURE_FORMATS.BC5_RG : GPU_TEXTURE_FORMATS.RGBA8_UNORM,
      astcBlock: null,
      caps,
    };
  }
  return { tier: FT_WATER_KTX2_TIERS.UNCOMPRESSED_RGBA8, dispFormat: GPU_TEXTURE_FORMATS.RGBA8_UNORM, normFormat: GPU_TEXTURE_FORMATS.RGBA8_UNORM, astcBlock: null, caps };
}

/**
 * 计算烘焙水体 2DArray（位移+法线双图集）未压缩 RGBA8 vs 桌面 BC7+BC5 vs 移动 ASTC 6×6 显存占用与节省率对比。
 * 示例：256²×64 双图集 -> 未压缩 32.00 MB / 桌面 BC7+BC5 8.00 MB (-75.0%) / 移动 ASTC 6×6 ~3.73 MB (-88.3%)。
 */
export function computeWaterBakedVramComparison({
  width = 256,
  height = 256,
  layerCount = 64,
  mipLevels = 1,
  capabilities = null,
  preferredTier = FT_WATER_KTX2_TIERS.AUTO,
} = {}) {
  const w = Math.max(16, Math.trunc(width) || 256);
  const h = Math.max(16, Math.trunc(height) || 256);
  const layers = Math.max(1, Math.trunc(layerCount) || 64);
  const mips = Math.max(1, Math.trunc(mipLevels) || 1);

  const rgba8Single = estimateTextureVramBytes(w, h, GPU_TEXTURE_FORMATS.RGBA8_UNORM, mips, layers);
  const bc7Disp = estimateTextureVramBytes(w, h, GPU_TEXTURE_FORMATS.BC7_RGBA, mips, layers);
  const bc5Norm = estimateTextureVramBytes(w, h, GPU_TEXTURE_FORMATS.BC5_RG, mips, layers);
  const astcSingle = estimateTextureVramBytes(w, h, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, mips, layers);

  const rgba8TotalBytes = rgba8Single * 2;
  const bc7Bc5TotalBytes = bc7Disp + bc5Norm;
  const astc6x6TotalBytes = astcSingle * 2;
  const activeProfile = resolveWaterKtx2CompressionProfile(capabilities, preferredTier);
  const activeTotalBytes = activeProfile.tier === FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6
    ? astc6x6TotalBytes
    : activeProfile.tier === FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5
      ? bc7Bc5TotalBytes
      : rgba8TotalBytes;

  const pct = (bytes) => Number(((1 - bytes / Math.max(1, rgba8TotalBytes)) * 100).toFixed(1));
  return {
    width: w,
    height: h,
    layerCount: layers,
    activeTier: activeProfile.tier,
    activeDispFormat: activeProfile.dispFormat,
    activeNormFormat: activeProfile.normFormat,
    rgba8Bytes: rgba8TotalBytes,
    rgba8Mb: Number((rgba8TotalBytes / MB).toFixed(2)),
    desktopBc7Bc5Bytes: bc7Bc5TotalBytes,
    desktopBc7Bc5Mb: Number((bc7Bc5TotalBytes / MB).toFixed(2)),
    desktopSavingPercent: pct(bc7Bc5TotalBytes),
    mobileAstc6x6Bytes: astc6x6TotalBytes,
    mobileAstc6x6Mb: Number((astc6x6TotalBytes / MB).toFixed(2)),
    mobileSavingPercent: pct(astc6x6TotalBytes),
    activeBytes: activeTotalBytes,
    activeMb: Number((activeTotalBytes / MB).toFixed(2)),
    activeSavingPercent: pct(activeTotalBytes),
  };
}

/** 构造合成 2DArray KTX2 烘焙水体双包（BC7 位移 + BC5/ASTC 法线测试缓冲，供无商业资产环境单测 0-404 验证）。 */
export function buildSyntheticWaterKtx2Pair({ width = 16, height = 16, layerCount = 8, astcBlockSize = '6x6' } = {}) {
  const dispKtx2 = buildRuntimeTestKtx2Buffer({
    width, height, layerCount, mipLevels: 1, astcBlockSize,
    channelLayout: 'rgba_linear', colorSpace: 'linear',
  });
  const normKtx2 = buildRuntimeTestKtx2Buffer({
    width, height, layerCount, mipLevels: 1, astcBlockSize,
    channelLayout: 'normal_xy_linear', colorSpace: 'linear',
  });
  return { dispKtx2, normKtx2 };
}

/**
 * 优先解析并转码水体 KTX2（BC7 位移 + BC5 法线 / ASTC 6×6）双包；若无 KTX2 或 --no-commercial 则平滑回退，严格 0-404。
 */
export async function transcodeWaterKtx2PairBuffers(dispKtx2Buf, normKtx2Buf = null, {
  capabilities = null,
  preferredTier = FT_WATER_KTX2_TIERS.AUTO,
  forceFallbackRgba8 = false,
} = {}) {
  const profile = resolveWaterKtx2CompressionProfile(capabilities, preferredTier);
  const transcoder = createKtx2RuntimeTranscoder({ capabilities: profile.caps });
  const dispDec = await transcoder.transcodeKtx2(dispKtx2Buf, {
    preferredAstcBlock: profile.astcBlock || '6x6',
    minMipLevel: 0, maxMipLevel: 0,
    forceFallbackRgba8: Boolean(forceFallbackRgba8 || profile.tier === FT_WATER_KTX2_TIERS.UNCOMPRESSED_RGBA8),
  });
  const normDec = normKtx2Buf
    ? await transcoder.transcodeKtx2(normKtx2Buf, {
        preferredAstcBlock: profile.astcBlock || '6x6',
        minMipLevel: 0, maxMipLevel: 0,
        forceFallbackRgba8: Boolean(forceFallbackRgba8 || profile.tier === FT_WATER_KTX2_TIERS.UNCOMPRESSED_RGBA8),
      })
    : null;
  const comparison = computeWaterBakedVramComparison({
    width: dispDec.width,
    height: dispDec.height,
    layerCount: dispDec.layerCount,
    capabilities: profile.caps,
    preferredTier: profile.tier,
  });
  return {
    loaded: true,
    profile,
    dispDecoded: dispDec,
    normDecoded: normDec,
    totalGpuBytes: dispDec.totalGpuBytes + (normDec ? normDec.totalGpuBytes : 0),
    comparison,
  };
}

/**
 * 按 manifest 探测加载 KTX2 压缩水体；在 --no-commercial 或 manifest 未含 KTX2 条目时严格 0 额外网络请求与 0-404 回退。
 */
export async function tryLoadWaterKtx2FromManifest(manifest, {
  tier = 'calm_coastal',
  noCommercial = false,
  capabilities = null,
  preferredTier = FT_WATER_KTX2_TIERS.AUTO,
  fetchImpl = globalThis.fetch,
} = {}) {
  const tierInfo = Array.isArray(manifest?.tiers)
    ? manifest.tiers.find((x) => x?.id === tier) || manifest.tiers[0]
    : null;
  const w = tierInfo?.width || (tier === 'open_ocean' ? 256 : 128);
  const layers = tierInfo?.frames || tierInfo?.layerCount || 64;
  const profile = resolveWaterKtx2CompressionProfile(capabilities, preferredTier);
  const comparison = computeWaterBakedVramComparison({ width: w, height: w, layerCount: layers, capabilities, preferredTier });
  const kf = tierInfo?.ktx2Files;
  let dispUrl = null, normUrl = null;
  if (kf) {
    if (profile.tier === FT_WATER_KTX2_TIERS.MOBILE_ASTC_6X6 && kf.dispFoamAstc6x6?.url) {
      dispUrl = kf.dispFoamAstc6x6.url;
    } else if (profile.tier === FT_WATER_KTX2_TIERS.DESKTOP_BC7_BC5 && kf.dispFoamBc7?.url) {
      dispUrl = kf.dispFoamBc7.url;
      normUrl = kf.normalXyBc5?.url || null;
    }
  } else if (tierInfo?.files?.dispKtx2?.url) {
    dispUrl = tierInfo.files.dispKtx2.url;
    normUrl = tierInfo.files.normKtx2?.url || null;
  }
  if (noCommercial || !dispUrl || typeof fetchImpl !== 'function') {
    return { loaded: false, usedFallback: true, reason: noCommercial ? 'no_commercial' : 'no_ktx2_for_profile', comparison, fetch404Count: 0 };
  }
  try {
    const [dResp, nResp] = await Promise.all([fetchImpl(dispUrl), normUrl ? fetchImpl(normUrl) : Promise.resolve(null)]);
    if (!dResp?.ok || (normUrl && !nResp?.ok)) {
      const f404 = (dResp?.status === 404 ? 1 : 0) + (nResp?.status === 404 ? 1 : 0);
      return { loaded: false, usedFallback: true, reason: 'http_not_ok', comparison, fetch404Count: f404 };
    }
    const [dBuf, nBuf] = await Promise.all([dResp.arrayBuffer(), nResp ? nResp.arrayBuffer() : Promise.resolve(null)]);
    const res = await transcodeWaterKtx2PairBuffers(dBuf, nBuf, { capabilities, preferredTier });
    return { ...res, usedFallback: false, fetch404Count: 0 };
  } catch (err) {
    return { loaded: false, usedFallback: true, reason: err?.message || String(err), comparison, fetch404Count: 0 };
  }
}

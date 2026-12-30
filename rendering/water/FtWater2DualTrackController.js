// FtWater2DualTrackController.js — FTWater 2.0 高配 WebGPU 3 级联 FFT ∥ 全设备零发热 Blender 64 帧烘焙 ∥ Gerstner 保底统一双轨调度器（决策 #136 Wave 2 · <=360L）。
// 核心契约：
//   1. 自动硬件分级选轨或手动 0ms 热切：fft_webgpu ↔ blender_baked (calm_coastal 8MB / open_ocean 32MB) ↔ gerstner_fallback；
//   2. --no-commercial 预探能力端，严格 0 次商业资产请求、0 条 HTTP 404、0 控制台报错；
//   3. 为 WebGPU 原生渲染与 Three.js WebGL2 DataArrayTexture 渲染统一输出 3 级联实时 Stockham FFT 切片或 64 层零拷贝 FTW2 烘焙切片。

import { createFtCrestClipmapGrid } from './FtCrestClipmapGrid.js';
import {
  buildJonswapInitialSpectrumCpu,
  evaluateOceanFftCascadeCpu,
} from './OceanJonswapStockhamMath.js';
import { createWebGpuOceanFftCompute } from './WebGpuOceanFftCompute.js';
import {
  computeOceanSequenceFrameBlend,
  createOceanSequenceWaterSystem,
  evaluateAnalyticalGerstner4Cpu,
} from './OceanSequenceWaterSystem.js';

export const FT_WATER2_TRACKS = Object.freeze({ FFT_WEBGPU: 'fft_webgpu', BLENDER_BAKED: 'blender_baked', GERSTNER_FALLBACK: 'gerstner_fallback' });
export const FT_WATER2_BAKED_TIERS = Object.freeze({ CALM_COASTAL: 'calm_coastal', OPEN_OCEAN: 'open_ocean' });
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function sampleRgbaArrayBilinear(bytes, N, layer, u, v, out4) {
  const fx = (u - Math.floor(u)) * N - 0.5;
  const fy = (v - Math.floor(v)) * N - 0.5;
  const ix = Math.floor(fx), iy = Math.floor(fy);
  const tx = fx - ix, ty = fy - iy;
  const x0 = ((ix % N) + N) % N, y0 = ((iy % N) + N) % N;
  const x1 = (x0 + 1) % N, y1 = (y0 + 1) % N;
  const base = layer * N * N * 4;
  const i00 = base + (y0 * N + x0) * 4, i10 = base + (y0 * N + x1) * 4;
  const i01 = base + (y1 * N + x0) * 4, i11 = base + (y1 * N + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  const s = 1 / 255;
  out4[0] = (bytes[i00] * w00 + bytes[i10] * w10 + bytes[i01] * w01 + bytes[i11] * w11) * s;
  out4[1] = (bytes[i00 + 1] * w00 + bytes[i10 + 1] * w10 + bytes[i01 + 1] * w01 + bytes[i11 + 1] * w11) * s;
  out4[2] = (bytes[i00 + 2] * w00 + bytes[i10 + 2] * w10 + bytes[i01 + 2] * w01 + bytes[i11 + 2] * w11) * s;
  out4[3] = (bytes[i00 + 3] * w00 + bytes[i10 + 3] * w10 + bytes[i01 + 3] * w01 + bytes[i11 + 3] * w11) * s;
  return out4;
}

/** 根据设备能力与商业资产可用性推荐默认水体计算轨。 */
export function resolveRecommendedWater2Track({
  hasWebGpuCompute = false,
  isMobileOrIntegrated = false,
  batterySaver = false,
  noCommercial = false,
  bakedAvailable = true,
} = {}) {
  if (hasWebGpuCompute && !isMobileOrIntegrated && !batterySaver) return FT_WATER2_TRACKS.FFT_WEBGPU;
  if (!noCommercial && bakedAvailable) return FT_WATER2_TRACKS.BLENDER_BAKED;
  return FT_WATER2_TRACKS.GERSTNER_FALLBACK;
}

/**
 * 将 3 级联实时 Stockham Butterfly IFFT 输出零分配打包至 RGBA8 DataArrayTexture 缓冲（供 WebGL2 视口实时共享 3 级联 FFT 波面）。
 */
export function packLiveStockhamFftToRgba8Into(spectrumPack, timeSeconds, choppiness, foamThreshold, dispOut, normOut, rangeOut) {
  const N = spectrumPack.resolution;
  const slicePixels = N * N;
  for (let c = 0; c < 3; c += 1) {
    const cas = evaluateOceanFftCascadeCpu(spectrumPack, c, timeSeconds, choppiness, foamThreshold);
    let maxAbs = 0.05;
    for (let i = 0; i < slicePixels; i += 1) {
      maxAbs = Math.max(maxAbs, Math.abs(cas.dispX[i]), Math.abs(cas.dispY[i]), Math.abs(cas.dispZ[i]));
    }
    const span = maxAbs * 2.0;
    rangeOut[c] = maxAbs;
    const base = c * slicePixels * 4;
    for (let i = 0; i < slicePixels; i += 1) {
      const o = base + i * 4;
      dispOut[o] = Math.round(clamp01((cas.dispX[i] + maxAbs) / span) * 255);
      dispOut[o + 1] = Math.round(clamp01((cas.dispY[i] + maxAbs) / span) * 255);
      dispOut[o + 2] = Math.round(clamp01((cas.dispZ[i] + maxAbs) / span) * 255);
      dispOut[o + 3] = Math.round(clamp01(cas.jacobianFoam[i]) * 255);
      normOut[o] = Math.round(clamp01(0.5 - cas.slopeX[i] * 0.45) * 255);
      normOut[o + 1] = Math.round(clamp01(0.5 - cas.slopeZ[i] * 0.45) * 255);
      normOut[o + 2] = Math.round(clamp01((cas.dispY[i] + maxAbs) / span) * 255);
      normOut[o + 3] = dispOut[o + 3];
    }
  }
}

/** 创建 FTWater 2.0 双轨+保底统一水体控制器（集成 Crest Clipmap + WebGPU FFT + Blender 64 帧烘焙）。 */
export function createFtWater2DualTrackController({
  enabled = true,
  preferredTrack = null,
  bakedTier = null,
  isMobileOrIntegrated = false,
  noCommercial = false,
  bakedManifestUrl = '/shared-assets/water/blender-ocean-baked/manifest.json',
  capabilitiesUrl = '/__demo-capabilities.json',
  webgpuDevice = null,
  fftResolution = 128,
  liveCpuFftBridgeResolution = 64,
  clipmapConfig = {},
  windSpeed = 12.0,
  windDir = [0.82, 0.57],
  waveAmplitude = 1.0,
  choppiness = 1.18,
  foamThreshold = 0.78,
  fetchImpl = globalThis.fetch,
} = {}) {
  let isEnabled = Boolean(enabled);
  let commercialDisabled = Boolean(noCommercial);
  let bakedServerAvailable = !commercialDisabled;
  const defaultBakedTier = isMobileOrIntegrated ? FT_WATER2_BAKED_TIERS.CALM_COASTAL : FT_WATER2_BAKED_TIERS.OPEN_OCEAN;
  let activeBakedTier = (bakedTier === FT_WATER2_BAKED_TIERS.CALM_COASTAL || bakedTier === FT_WATER2_BAKED_TIERS.OPEN_OCEAN) ? bakedTier : defaultBakedTier;
  let activeTrack = preferredTrack || resolveRecommendedWater2Track({
    hasWebGpuCompute: Boolean(webgpuDevice),
    isMobileOrIntegrated,
    noCommercial: commercialDisabled,
    bakedAvailable: bakedServerAvailable,
  });

  let curWindSpeed = Math.max(1.5, Number(windSpeed) || 12.0);
  let curWaveAmp = Math.max(0.0, Number(waveAmplitude) || 1.0);
  let curChoppiness = Math.max(0.0, Number(choppiness) || 1.18);
  let curFoamThreshold = Number.isFinite(Number(foamThreshold)) ? Number(foamThreshold) : 0.78;
  let elapsedSeconds = 0;
  let trackSwitchCount = 0;
  let lastGpuDispatchMs = 0;
  let disposed = false;

  const clipmap = createFtCrestClipmapGrid(clipmapConfig);
  const oceanSeq = createOceanSequenceWaterSystem({ enabled: isEnabled, noCommercial: commercialDisabled });
  let webgpuFft = webgpuDevice && isEnabled
    ? createWebGpuOceanFftCompute(webgpuDevice, { resolution: fftResolution, windSpeed: curWindSpeed, windDir, choppiness: curChoppiness, foamThreshold: curFoamThreshold })
    : null;

  const bridgeN = [32, 64].includes(Number(liveCpuFftBridgeResolution)) ? Number(liveCpuFftBridgeResolution) : 64;
  let liveSpec = buildJonswapInitialSpectrumCpu({ resolution: bridgeN, windSpeed: curWindSpeed, windDir });
  const liveFftDispRgba = new Uint8Array(bridgeN * bridgeN * 3 * 4);
  const liveFftNormRgba = new Uint8Array(bridgeN * bridgeN * 3 * 4);
  const liveFftMaxRange = new Float32Array([0.35, 0.85, 1.85]);
  const sampleScratchD = new Float32Array(4);
  const sampleScratchN = new Float32Array(4);
  let liveFftDirty = true;

  function applyServerCapabilities(cap) {
    if (!cap || disposed) return false;
    if (cap.noCommercialMode || cap.water2BakedAvailable === false) {
      commercialDisabled = Boolean(cap.noCommercialMode);
      bakedServerAvailable = false;
      if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED) activeTrack = FT_WATER2_TRACKS.GERSTNER_FALLBACK;
      return false;
    }
    if (cap.water2BakedAvailable) bakedServerAvailable = true;
    return bakedServerAvailable;
  }

  function attachWebGpuDevice(dev) {
    if (disposed || !isEnabled || !dev || webgpuFft) return Boolean(webgpuFft);
    webgpuFft = createWebGpuOceanFftCompute(dev, { resolution: fftResolution, windSpeed: curWindSpeed, windDir, choppiness: curChoppiness, foamThreshold: curFoamThreshold });
    return true;
  }

  async function probeCapabilitiesAndLoadBaked(targetTier = activeBakedTier) {
    if (!isEnabled || disposed) return { loaded: false, track: 'disabled' };
    activeBakedTier = targetTier === FT_WATER2_BAKED_TIERS.OPEN_OCEAN ? FT_WATER2_BAKED_TIERS.OPEN_OCEAN : FT_WATER2_BAKED_TIERS.CALM_COASTAL;
    if (commercialDisabled || typeof fetchImpl !== 'function') {
      bakedServerAvailable = false;
      if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED) activeTrack = FT_WATER2_TRACKS.GERSTNER_FALLBACK;
      return { loaded: false, track: activeTrack, reason: 'no_commercial' };
    }
    if (capabilitiesUrl) {
      try {
        const capResp = await fetchImpl(capabilitiesUrl);
        if (capResp?.ok && !applyServerCapabilities(await capResp.json())) {
          return { loaded: false, track: activeTrack, reason: 'capability_disabled' };
        }
      } catch (err) { void err; }
    }
    const res = await oceanSeq.loadFromManifestUrl(bakedManifestUrl, { tier: activeBakedTier, fetchImpl });
    if (!res.loaded && activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED) activeTrack = FT_WATER2_TRACKS.GERSTNER_FALLBACK;
    return { loaded: res.loaded, track: activeTrack, tier: activeBakedTier, memoryBytes: oceanSeq.getMemoryBytes() };
  }

  function loadBakedBuffersDirect(dispBuffer, normBuffer = null, tierLabel = FT_WATER2_BAKED_TIERS.CALM_COASTAL) {
    if (!isEnabled || disposed) return { loaded: false, track: 'disabled' };
    activeBakedTier = tierLabel;
    const res = oceanSeq.loadFtw2OceanBuffers(dispBuffer, normBuffer);
    return { loaded: res.loaded, track: activeTrack, tier: activeBakedTier, meta: res.meta, memoryBytes: res.memoryBytes };
  }

  async function setTrack(nextTrack) {
    if (disposed) return activeTrack;
    const valid = Object.values(FT_WATER2_TRACKS).includes(nextTrack) ? nextTrack : FT_WATER2_TRACKS.GERSTNER_FALLBACK;
    if (valid === FT_WATER2_TRACKS.BLENDER_BAKED && (commercialDisabled || !bakedServerAvailable) && !oceanSeq.getFtw2Packs().dispPack) {
      activeTrack = FT_WATER2_TRACKS.GERSTNER_FALLBACK;
      return activeTrack;
    }
    if (valid !== activeTrack) trackSwitchCount += 1;
    activeTrack = valid;
    if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED && !oceanSeq.getFtw2Packs().dispPack) {
      await probeCapabilitiesAndLoadBaked(activeBakedTier);
    }
    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) liveFftDirty = true;
    return activeTrack;
  }

  function setWaveParams(params = {}) {
    let rebuild = false;
    if (Number.isFinite(Number(params.windSpeed)) && Math.abs(Number(params.windSpeed) - curWindSpeed) > 1e-3) {
      curWindSpeed = Math.max(1.5, Number(params.windSpeed));
      rebuild = true;
    }
    if (Number.isFinite(Number(params.waveAmplitude))) curWaveAmp = Math.max(0, Number(params.waveAmplitude));
    if (Number.isFinite(Number(params.choppiness))) curChoppiness = Math.max(0, Number(params.choppiness));
    if (Number.isFinite(Number(params.foamThreshold))) curFoamThreshold = Number(params.foamThreshold);
    if (rebuild) {
      liveSpec = buildJonswapInitialSpectrumCpu({ resolution: bridgeN, windSpeed: curWindSpeed, windDir });
      webgpuFft?.rebuildSpectrum({ windSpeed: curWindSpeed, windDir });
    }
    webgpuFft?.setParams({ choppiness: curChoppiness, foamThreshold: curFoamThreshold });
    liveFftDirty = true;
  }

  function update(dtSeconds = 1 / 60, cameraLocalX = 0, cameraLocalZ = 0, webgpuCommandEncoder = null) {
    if (!isEnabled || disposed) return { activeTrack: 'disabled', drawCalls: 0 };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    elapsedSeconds += dt;
    clipmap.updateCamera(cameraLocalX, cameraLocalZ);
    oceanSeq.update(dt);

    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (webgpuFft && webgpuCommandEncoder) {
        webgpuFft.dispatch(webgpuCommandEncoder, elapsedSeconds);
      }
      if (dt > 0 || liveFftDirty) {
        packLiveStockhamFftToRgba8Into(liveSpec, elapsedSeconds, curChoppiness, curFoamThreshold, liveFftDispRgba, liveFftNormRgba, liveFftMaxRange);
        liveFftDirty = false;
      }
      lastGpuDispatchMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    }

    const packs = oceanSeq.getFtw2Packs();
    const period = packs.dispPack?.loopPeriodSec || 8.0;
    const layers = packs.dispPack?.layerCount || 64;
    const frameA = computeOceanSequenceFrameBlend(elapsedSeconds, period, layers);
    const frameB = computeOceanSequenceFrameBlend(elapsedSeconds + period * 0.37, period, layers);
    return { activeTrack, elapsedSeconds, frameA, frameB, drawCalls: 1 };
  }

  function sampleSurfaceCpu(localX, localZ) {
    if (!isEnabled) return { height: 0, displacement: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, foam: 0 };
    const [ox, oy, oz] = clipmap.getOriginAccum();
    const gx = (Number(localX) || 0) - ox, gz = (Number(localZ) || 0) - oz;
    if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED && oceanSeq.getFtw2Packs().dispPack) {
      const s = oceanSeq.sampleOceanSurfaceAt(localX, localZ, elapsedSeconds);
      return {
        height: (s.height - oy) * curWaveAmp + oy,
        displacement: { x: s.displacement.x * curWaveAmp, y: s.displacement.y * curWaveAmp, z: s.displacement.z * curWaveAmp },
        normal: s.normal,
        foam: s.foam,
      };
    }
    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) {
      if (liveFftDirty) {
        packLiveStockhamFftToRgba8Into(liveSpec, elapsedSeconds, curChoppiness, curFoamThreshold, liveFftDispRgba, liveFftNormRgba, liveFftMaxRange);
        liveFftDirty = false;
      }
      let dx = 0, dy = 0, dz = 0, nx = 0, nz = 0, foam = 0;
      for (let c = 0; c < 3; c += 1) {
        const L = Math.max(1.0, liveSpec.cascadeLengths[c]);
        const d = sampleRgbaArrayBilinear(liveFftDispRgba, bridgeN, c, gx / L, gz / L, sampleScratchD);
        const n = sampleRgbaArrayBilinear(liveFftNormRgba, bridgeN, c, gx / L, gz / L, sampleScratchN);
        const rng = liveFftMaxRange[c];
        dx += (d[0] * 2 - 1) * rng; dy += (d[1] * 2 - 1) * rng; dz += (d[2] * 2 - 1) * rng;
        nx += (n[0] * 2 - 1) / 0.9; nz += (n[1] * 2 - 1) / 0.9;
        if (d[3] > foam) foam = d[3];
      }
      const invLen = 1 / Math.hypot(nx, 1.0, nz);
      return {
        height: dy * curWaveAmp + oy,
        displacement: { x: dx * curWaveAmp, y: dy * curWaveAmp, z: dz * curWaveAmp },
        normal: { x: nx * invLen, y: invLen, z: nz * invLen },
        foam: clamp01(foam),
      };
    }
    const g = evaluateAnalyticalGerstner4Cpu(gx, gz, elapsedSeconds);
    return {
      height: g.displacement.y * curWaveAmp + oy,
      displacement: { x: g.displacement.x * curWaveAmp, y: g.displacement.y * curWaveAmp, z: g.displacement.z * curWaveAmp },
      normal: g.normal,
      foam: g.foam,
    };
  }

  function setEnabled(flag) {
    if (disposed) return false;
    isEnabled = Boolean(flag);
    oceanSeq.setEnabled(isEnabled);
    if (!isEnabled && webgpuFft) { webgpuFft.dispose(); webgpuFft = null; }
    return isEnabled;
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    clipmap.applyOriginShift(dx, dy, dz);
    oceanSeq.applyOriginShift(dx, dy, dz);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    setEnabled(false);
    clipmap.dispose();
    oceanSeq.dispose();
    webgpuFft?.dispose();
    webgpuFft = null;
  }

  return {
    clipmap,
    oceanSeq,
    get activeTrack() { return isEnabled ? activeTrack : 'disabled'; },
    get activeBakedTier() { return activeBakedTier; },
    getLiveFftBridgeBuffers: () => ({ resolution: bridgeN, cascadeLengths: liveSpec.cascadeLengths, dispRgba: liveFftDispRgba, normRgba: liveFftNormRgba, maxRange: liveFftMaxRange }),
    getWebGpuFft: () => webgpuFft,
    applyServerCapabilities,
    attachWebGpuDevice,
    probeCapabilitiesAndLoadBaked,
    loadBakedBuffersDirect,
    setTrack,
    setBakedTier: async (tier) => probeCapabilitiesAndLoadBaked(tier),
    setWaveParams, setEnabled, update, sampleSurfaceCpu, applyOriginShift,
    getMemoryBytes: () => (!isEnabled ? 0 : oceanSeq.getMemoryBytes() + (webgpuFft ? webgpuFft.getDiagnostics().vramBytes : 0)),
    getDiagnostics: () => ({
      enabled: isEnabled,
      activeTrack: isEnabled ? activeTrack : 'disabled',
      activeBakedTier,
      noCommercial: commercialDisabled,
      bakedServerAvailable,
      trackSwitchCount,
      windSpeed: curWindSpeed,
      waveAmplitude: curWaveAmp,
      choppiness: curChoppiness,
      lastComputeMs: Number(lastGpuDispatchMs.toFixed(3)),
      clipmap: clipmap.getDiagnostics(),
      oceanSeq: oceanSeq.getDiagnostics(),
      webgpuFft: webgpuFft ? webgpuFft.getDiagnostics() : null,
      memoryBytes: !isEnabled ? 0 : oceanSeq.getMemoryBytes() + (webgpuFft ? webgpuFft.getDiagnostics().vramBytes : 0),
      disposed,
    }),
    dispose,
  };
}

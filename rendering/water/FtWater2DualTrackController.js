// FtWater2DualTrackController.js — FTWater 2.2 高配异步 Worker Crest FFT ∥ 零发热烘焙/KTX2 ∥ Gerstner + 交互物理统一调度器（<=340L）。

import { createFtCrestClipmapGrid } from './FtCrestClipmapGrid.js';
import { buildJonswapInitialSpectrumCpu, evaluateOceanFftCascadeCpu } from './OceanJonswapStockhamMath.js';
import { createPersistentFoamState, stepPersistentFoamCascadeCpu } from './FtWaterCrestFftUpgrades.js';
import { createWebGpuOceanFftCompute } from './WebGpuOceanFftCompute.js';
import { computeOceanSequenceFrameBlend, createOceanSequenceWaterSystem, evaluateAnalyticalGerstner4Cpu } from './OceanSequenceWaterSystem.js';
import { FT_WATER_FLOW_PRESETS } from './FtWaterFlowMap.js';
import { createFtWaterInteractionAndPhysics } from './FtWaterInteractionAndPhysics.js';
import { createFtWaterFftWorkerClient } from './FtWaterFftWorkerClient.js';

export const FT_WATER2_TRACKS = Object.freeze({ FFT_WEBGPU: 'fft_webgpu', BLENDER_BAKED: 'blender_baked', GERSTNER_FALLBACK: 'gerstner_fallback' });
export const FT_WATER2_BAKED_TIERS = Object.freeze({ CALM_COASTAL: 'calm_coastal', OPEN_OCEAN: 'open_ocean' });
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function sampleRgbaArrayBilinear(bytes, N, layer, u, v, out4) {
  const fx = (u - Math.floor(u)) * N - 0.5, fy = (v - Math.floor(v)) * N - 0.5;
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const x0 = ((ix % N) + N) % N, y0 = ((iy % N) + N) % N, x1 = (x0 + 1) % N, y1 = (y0 + 1) % N;
  const base = layer * N * N * 4;
  const i00 = base + (y0 * N + x0) * 4, i10 = base + (y0 * N + x1) * 4, i01 = base + (y1 * N + x0) * 4, i11 = base + (y1 * N + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty, s = 1 / 255;
  out4[0] = (bytes[i00] * w00 + bytes[i10] * w10 + bytes[i01] * w01 + bytes[i11] * w11) * s;
  out4[1] = (bytes[i00 + 1] * w00 + bytes[i10 + 1] * w10 + bytes[i01 + 1] * w01 + bytes[i11 + 1] * w11) * s;
  out4[2] = (bytes[i00 + 2] * w00 + bytes[i10 + 2] * w10 + bytes[i01 + 2] * w01 + bytes[i11 + 2] * w11) * s;
  out4[3] = (bytes[i00 + 3] * w00 + bytes[i10 + 3] * w10 + bytes[i01 + 3] * w01 + bytes[i11 + 3] * w11) * s;
  return out4;
}

/** 根据设备能力与商业资产可用性推荐默认水体计算轨。 */
export function resolveRecommendedWater2Track({
  hasWebGpuCompute = false, isMobileOrIntegrated = false, batterySaver = false, noCommercial = false, bakedAvailable = true,
} = {}) {
  if (hasWebGpuCompute && !isMobileOrIntegrated && !batterySaver) return FT_WATER2_TRACKS.FFT_WEBGPU;
  if (!noCommercial && bakedAvailable) return FT_WATER2_TRACKS.BLENDER_BAKED;
  return FT_WATER2_TRACKS.GERSTNER_FALLBACK;
}

/**
 * 将 3 级联实时 Stockham FFT 输出（含高锐度位移切线法线与持久化拖尾白沫）零分配打包至 RGBA8 DataArrayTexture 缓冲。
 */
export function packLiveStockhamFftToRgba8Into(
  spectrumPack, timeSeconds, choppiness, foamThreshold, dispOut, normOut, rangeOut,
  { persistentFoamState = null, dtSeconds = 1 / 60, foamFadeRate = 0.85, cascadeMask = 7, waterDepthMeters = 0 } = {}
) {
  const N = spectrumPack.resolution, slicePixels = N * N;
  for (let c = 0; c < 3; c += 1) {
    if ((cascadeMask & (1 << c)) === 0) continue;
    const cas = evaluateOceanFftCascadeCpu(spectrumPack, c, timeSeconds, choppiness, foamThreshold, { waterDepthMeters });
    const foamArr = persistentFoamState
      ? stepPersistentFoamCascadeCpu(persistentFoamState, c, cas.jacobianFoam, dtSeconds, { fadeRate: foamFadeRate, tileMeters: spectrumPack.cascadeLengths[c] })
      : cas.jacobianFoam;
    let maxAbs = 0.05;
    for (let i = 0; i < slicePixels; i += 1) maxAbs = Math.max(maxAbs, Math.abs(cas.dispX[i]), Math.abs(cas.dispY[i]), Math.abs(cas.dispZ[i]));
    const span = maxAbs * 2.0;
    rangeOut[c] = maxAbs;
    const base = c * slicePixels * 4;
    const sX = cas.sharpSlopeX || cas.slopeX, sZ = cas.sharpSlopeZ || cas.slopeZ;
    for (let i = 0; i < slicePixels; i += 1) {
      const o = base + i * 4;
      dispOut[o] = Math.round(clamp01((cas.dispX[i] + maxAbs) / span) * 255);
      dispOut[o + 1] = Math.round(clamp01((cas.dispY[i] + maxAbs) / span) * 255);
      dispOut[o + 2] = Math.round(clamp01((cas.dispZ[i] + maxAbs) / span) * 255);
      dispOut[o + 3] = Math.round(clamp01(foamArr[i]) * 255);
      normOut[o] = Math.round(clamp01(0.5 - sX[i] * 0.48) * 255);
      normOut[o + 1] = Math.round(clamp01(0.5 - sZ[i] * 0.48) * 255);
      normOut[o + 2] = dispOut[o + 1];
      normOut[o + 3] = dispOut[o + 3];
    }
  }
}

/** 创建 FTWater 2.1 双轨+保底统一水体控制器（Crest 级联 FFT/持久白沫 + Blender/KTX2 烘焙 + Clipmap）。 */
export function createFtWater2DualTrackController({
  enabled = true, preferredTrack = null, bakedTier = null, isMobileOrIntegrated = false, noCommercial = false,
  bakedManifestUrl = '/shared-assets/water/blender-ocean-baked/manifest.json', capabilitiesUrl = '/__demo-capabilities.json',
  webgpuDevice = null, webgpuConsumeFft = false, fftResolution = 128, liveCpuFftBridgeResolution = 64,
  useWorkerFft = true, workerFactory = null, clipmapConfig = {},
  windSpeed = 12.0, windDir = [0.82, 0.57], waveAmplitude = 1.0, choppiness = 1.18, foamThreshold = 0.78,
  foamFadeRate = 0.85, waterDepthMeters = 0, directionalSpread = 0.28, capabilities = null,
  enableInteraction = true, enableWaterPhysics = true, flowPreset = FT_WATER_FLOW_PRESETS.STILL_OCEAN,
  flowStrength = 0.45, flowSpeedMps = 3.2, flowBounds = null, interactionFieldResolution = 128,
  interactionFieldWorldSize = 48, sharedVfxPool = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  let isEnabled = Boolean(enabled), commercialDisabled = Boolean(noCommercial), bakedServerAvailable = !commercialDisabled;
  let webgpuFftConsumeEnabled = Boolean(webgpuConsumeFft);
  const defaultBakedTier = isMobileOrIntegrated ? FT_WATER2_BAKED_TIERS.CALM_COASTAL : FT_WATER2_BAKED_TIERS.OPEN_OCEAN;
  let activeBakedTier = (bakedTier === FT_WATER2_BAKED_TIERS.CALM_COASTAL || bakedTier === FT_WATER2_BAKED_TIERS.OPEN_OCEAN) ? bakedTier : defaultBakedTier;
  let activeTrack = preferredTrack || resolveRecommendedWater2Track({
    hasWebGpuCompute: Boolean(webgpuDevice), isMobileOrIntegrated, noCommercial: commercialDisabled, bakedAvailable: bakedServerAvailable,
  });

  let curWindSpeed = Math.max(1.5, Number(windSpeed) || 12.0), curWaveAmp = Math.max(0.0, Number(waveAmplitude) || 1.0);
  let curChoppiness = Math.max(0.0, Number(choppiness) || 1.18), curFoamThreshold = Number.isFinite(Number(foamThreshold)) ? Number(foamThreshold) : 0.78;
  let curFoamFadeRate = Math.max(0.05, Number(foamFadeRate) || 0.85), curWaterDepth = Math.max(0, Number(waterDepthMeters) || 0);
  let elapsedSeconds = 0, trackSwitchCount = 0, lastGpuDispatchMs = 0, bridgeFrameIdx = 0, disposed = false;
  let webgpuFftDispatchedFrames = 0, webgpuFftSkippedIdleDispatches = 0;

  const clipmap = createFtCrestClipmapGrid(clipmapConfig);
  const oceanSeq = createOceanSequenceWaterSystem({ enabled: isEnabled, noCommercial: commercialDisabled, capabilities });
  const interactionPhysics = createFtWaterInteractionAndPhysics({
    enableInteraction: isEnabled && enableInteraction, enableWaterPhysics: isEnabled && enableWaterPhysics,
    flowPreset, flowStrength, flowSpeedMps, flowBounds,
    fieldResolution: interactionFieldResolution, fieldWorldSize: interactionFieldWorldSize, sharedVfxPool,
  });
  let webgpuFft = webgpuDevice && isEnabled
    ? createWebGpuOceanFftCompute(webgpuDevice, { resolution: fftResolution, windSpeed: curWindSpeed, windDir, choppiness: curChoppiness, foamThreshold: curFoamThreshold, waterDepthMeters: curWaterDepth })
    : null;

  const bridgeN = [32, 64, 128].includes(Number(liveCpuFftBridgeResolution)) ? Number(liveCpuFftBridgeResolution) : 64;
  let liveSpec = buildJonswapInitialSpectrumCpu({ resolution: bridgeN, windSpeed: curWindSpeed, windDir, waterDepthMeters: curWaterDepth, directionalSpread });
  const persistentFoam = createPersistentFoamState(bridgeN, 3);
  const liveFftDispRgba = new Uint8Array(bridgeN * bridgeN * 3 * 4);
  const liveFftNormRgba = new Uint8Array(bridgeN * bridgeN * 3 * 4);
  const liveFftMaxRange = new Float32Array([0.35, 0.85, 1.85]);
  const sampleScratchD = new Float32Array(4), sampleScratchN = new Float32Array(4);
  let liveFftDirty = true, liveFftUploadDirty = false, hasInitialLiveFftFrame = false, syncSpecDirty = false;
  const makeFftWorker = () => createFtWaterFftWorkerClient({
    resolution: bridgeN, windSpeed: curWindSpeed, windDir, choppiness: curChoppiness, foamThreshold: curFoamThreshold,
    foamFadeRate: curFoamFadeRate, waterDepthMeters: curWaterDepth, directionalSpread,
    useWorker: Boolean(useWorkerFft), workerFactory, onFrameReady: () => { liveFftUploadDirty = true; },
  });
  let fftWorker = isEnabled ? makeFftWorker() : null;

  function runSyncLiveFftStep(dtVal, mask = 7) {
    if (syncSpecDirty) {
      liveSpec = buildJonswapInitialSpectrumCpu({ resolution: bridgeN, windSpeed: curWindSpeed, windDir, waterDepthMeters: curWaterDepth, directionalSpread });
      syncSpecDirty = false;
    }
    packLiveStockhamFftToRgba8Into(liveSpec, elapsedSeconds, curChoppiness, curFoamThreshold, liveFftDispRgba, liveFftNormRgba, liveFftMaxRange, {
      persistentFoamState: persistentFoam, dtSeconds: Math.max(dtVal, 1 / 60), foamFadeRate: curFoamFadeRate, cascadeMask: mask, waterDepthMeters: curWaterDepth,
    });
    hasInitialLiveFftFrame = true; liveFftDirty = false; liveFftUploadDirty = true; bridgeFrameIdx += 1;
  }

  function applyServerCapabilities(cap) {
    if (!cap || disposed) return false;
    if (cap.noCommercialMode || cap.water2BakedAvailable === false) {
      commercialDisabled = Boolean(cap.noCommercialMode); bakedServerAvailable = false;
      if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED) activeTrack = FT_WATER2_TRACKS.GERSTNER_FALLBACK;
      return false;
    }
    if (cap.water2BakedAvailable) bakedServerAvailable = true;
    return bakedServerAvailable;
  }

  function attachWebGpuDevice(dev, opts = {}) {
    if (disposed || !isEnabled || !dev) return Boolean(webgpuFft);
    if (typeof opts?.consumeFft === 'boolean') webgpuFftConsumeEnabled = opts.consumeFft;
    if (webgpuFft) return true;
    webgpuFft = createWebGpuOceanFftCompute(dev, { resolution: fftResolution, windSpeed: curWindSpeed, windDir, choppiness: curChoppiness, foamThreshold: curFoamThreshold, waterDepthMeters: curWaterDepth });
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
    return { loaded: res.loaded, track: activeTrack, tier: activeBakedTier, memoryBytes: oceanSeq.getMemoryBytes(), ktx2Comparison: oceanSeq.getKtx2VramComparison() };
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
    if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED && !oceanSeq.getFtw2Packs().dispPack) await probeCapabilitiesAndLoadBaked(activeBakedTier);
    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) liveFftDirty = true;
    return activeTrack;
  }

  function setWaveParams(params = {}) {
    let rebuild = false;
    if (Number.isFinite(Number(params.windSpeed)) && Math.abs(Number(params.windSpeed) - curWindSpeed) > 1e-3) {
      curWindSpeed = Math.max(1.5, Number(params.windSpeed)); rebuild = true;
    }
    if (Number.isFinite(Number(params.waterDepthMeters)) && Math.abs(Number(params.waterDepthMeters) - curWaterDepth) > 1e-3) {
      curWaterDepth = Math.max(0, Number(params.waterDepthMeters)); rebuild = true;
    }
    if (Number.isFinite(Number(params.waveAmplitude))) curWaveAmp = Math.max(0, Number(params.waveAmplitude));
    if (Number.isFinite(Number(params.choppiness))) curChoppiness = Math.max(0, Number(params.choppiness));
    if (Number.isFinite(Number(params.foamThreshold))) curFoamThreshold = Number(params.foamThreshold);
    if (Number.isFinite(Number(params.foamFadeRate))) curFoamFadeRate = Math.max(0.05, Number(params.foamFadeRate));
    if (rebuild) {
      syncSpecDirty = true;
      webgpuFft?.rebuildSpectrum({ windSpeed: curWindSpeed, windDir, waterDepthMeters: curWaterDepth });
    }
    webgpuFft?.setParams({ choppiness: curChoppiness, foamThreshold: curFoamThreshold, waterDepthMeters: curWaterDepth });
    fftWorker?.setParams({ windSpeed: curWindSpeed, waterDepthMeters: curWaterDepth, choppiness: curChoppiness, foamThreshold: curFoamThreshold, foamFadeRate: curFoamFadeRate, rebuildSpectrum: rebuild });
    liveFftDirty = true;
  }

  function update(dtSeconds = 1 / 60, cameraLocalX = 0, cameraLocalZ = 0, webgpuCommandEncoder = null) {
    if (!isEnabled || disposed) return { activeTrack: 'disabled', drawCalls: 0 };
    const dt = Math.max(0, Number(dtSeconds) || 0);
    elapsedSeconds += dt;
    clipmap.updateCamera(cameraLocalX, cameraLocalZ);
    oceanSeq.update(dt);
    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) {
      const t0 = nowMs();
      if (webgpuFft && webgpuCommandEncoder) {
        if (webgpuFftConsumeEnabled) { webgpuFft.dispatch(webgpuCommandEncoder, elapsedSeconds); webgpuFftDispatchedFrames += 1; }
        else { webgpuFftSkippedIdleDispatches += 1; }
      }
      if (!hasInitialLiveFftFrame) { runSyncLiveFftStep(dt, 7); }
      else if (dt > 0 || liveFftDirty) {
        if (fftWorker?.isWorkerActive()) {
          fftWorker.requestStep(elapsedSeconds, Math.max(dt, 1 / 60), liveFftDispRgba, liveFftNormRgba, liveFftMaxRange);
          liveFftDirty = false;
        } else {
          runSyncLiveFftStep(dt, liveFftDirty || bridgeN <= 64 ? 7 : ((bridgeFrameIdx & 1) === 0 ? 3 : 5));
        }
      }
      lastGpuDispatchMs = nowMs() - t0;
    }
    const packs = oceanSeq.getFtw2Packs(), period = packs.dispPack?.loopPeriodSec || 8.0, layers = packs.dispPack?.layerCount || 64;
    const ipStep = interactionPhysics.step(dt, sampleSurfaceCpu, null, { focusX: cameraLocalX, focusZ: cameraLocalZ });
    return {
      activeTrack, elapsedSeconds, drawCalls: 1, interactionAndPhysics: ipStep,
      frameA: computeOceanSequenceFrameBlend(elapsedSeconds, period, layers),
      frameB: computeOceanSequenceFrameBlend(elapsedSeconds + period * 0.37, period, layers),
    };
  }

  function sampleSurfaceCpu(localX, localZ) {
    if (!isEnabled) return { height: 0, displacement: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, foam: 0 };
    const [ox, oy, oz] = clipmap.getOriginAccum();
    const gx = (Number(localX) || 0) - ox, gz = (Number(localZ) || 0) - oz;
    if (activeTrack === FT_WATER2_TRACKS.BLENDER_BAKED && oceanSeq.getFtw2Packs().dispPack) {
      const s = oceanSeq.sampleOceanSurfaceAt(localX, localZ, elapsedSeconds);
      return { height: (s.height - oy) * curWaveAmp + oy, displacement: { x: s.displacement.x * curWaveAmp, y: s.displacement.y * curWaveAmp, z: s.displacement.z * curWaveAmp }, normal: s.normal, foam: s.foam };
    }
    if (activeTrack === FT_WATER2_TRACKS.FFT_WEBGPU) {
      if (!hasInitialLiveFftFrame || (liveFftDirty && !fftWorker?.isWorkerActive())) runSyncLiveFftStep(1 / 60, 7);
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
      return { height: dy * curWaveAmp + oy, displacement: { x: dx * curWaveAmp, y: dy * curWaveAmp, z: dz * curWaveAmp }, normal: { x: nx * invLen, y: invLen, z: nz * invLen }, foam: clamp01(foam) };
    }
    const g = evaluateAnalyticalGerstner4Cpu(gx, gz, elapsedSeconds);
    return { height: g.displacement.y * curWaveAmp + oy, displacement: { x: g.displacement.x * curWaveAmp, y: g.displacement.y * curWaveAmp, z: g.displacement.z * curWaveAmp }, normal: g.normal, foam: g.foam };
  }

  function setEnabled(flag) {
    if (disposed) return false;
    isEnabled = Boolean(flag); oceanSeq.setEnabled(isEnabled);
    if (!isEnabled) {
      interactionPhysics.setInteractionEnabled(false); interactionPhysics.setWaterPhysicsEnabled(false);
      if (webgpuFft) { webgpuFft.dispose(); webgpuFft = null; }
      if (fftWorker) { fftWorker.dispose(); fftWorker = null; }
    } else if (!fftWorker) { fftWorker = makeFftWorker(); }
    return isEnabled;
  }

  return {
    clipmap, oceanSeq, waterInteractionPhysics: interactionPhysics,
    get activeTrack() { return isEnabled ? activeTrack : 'disabled'; },
    get activeBakedTier() { return activeBakedTier; },
    getLiveFftBridgeBuffers: () => ({ resolution: bridgeN, cascadeLengths: liveSpec.cascadeLengths, dispRgba: liveFftDispRgba, normRgba: liveFftNormRgba, maxRange: liveFftMaxRange, persistentFoam: persistentFoam.current }),
    consumeLiveFftDirtyFlag: () => { const wDirty = Boolean(fftWorker?.consumeDirtyFlag()); const d = liveFftUploadDirty || wDirty; liveFftUploadDirty = false; return d; },
    setWebGpuFftConsumeEnabled: (flag) => { webgpuFftConsumeEnabled = Boolean(flag); return webgpuFftConsumeEnabled; },
    getWebGpuFft: () => webgpuFft,
    getFftWorkerClient: () => fftWorker,
    applyServerCapabilities, attachWebGpuDevice, probeCapabilitiesAndLoadBaked, loadBakedBuffersDirect, setTrack,
    setBakedTier: async (tier) => probeCapabilitiesAndLoadBaked(tier),
    setCompressionTier: (tier) => oceanSeq.setCompressionTier(tier),
    setWaveParams, setEnabled, update, sampleSurfaceCpu,
    sampleSurfaceHeightAndNormal: (x, z) => { const base = sampleSurfaceCpu(x, z), rip = interactionPhysics.sampleRippleAt(x, z); return { ...base, height: base.height + rip.height * 0.25, rippleHeight: rip.height, rippleFoam: rip.foamMask }; },
    setInteractionEnabled: (flag) => interactionPhysics.setInteractionEnabled(isEnabled && flag), isInteractionEnabled: () => interactionPhysics.isInteractionEnabled(),
    setWaterPhysicsEnabled: (flag) => interactionPhysics.setWaterPhysicsEnabled(isEnabled && flag), isWaterPhysicsEnabled: () => interactionPhysics.isWaterPhysicsEnabled(),
    setWaterPhysicsParams: (p) => interactionPhysics.setWaterPhysicsParams(p), setFlowPreset: (preset, opts = {}) => interactionPhysics.setFlowParams({ preset, ...opts }),
    registerFloatingBody: (spec) => interactionPhysics.registerFloatingBody(spec), unregisterFloatingBody: (id) => interactionPhysics.unregisterFloatingBody(id),
    listFloatingBodies: () => interactionPhysics.listFloatingBodies(), injectWaterImpulse: (x, z, strength, radius, opts) => interactionPhysics.injectWaterImpulse(x, z, strength, radius, opts),
    updateWadingActor: (spec, dt) => interactionPhysics.updateWadingActor(spec, dt, sampleSurfaceCpu), stepWaterPhysics: (dt = 1 / 60) => interactionPhysics.step(dt, sampleSurfaceCpu),
    consumeSplashEvents: () => interactionPhysics.consumeSplashEvents(), getActiveRippleRings: () => interactionPhysics.getActiveRippleRings(),
    getWaterInteractionAndPhysicsStats: () => interactionPhysics.getStats(), getWaterPhysicsStats: () => interactionPhysics.getStats(),
    applyOriginShift(dx = 0, dy = 0, dz = 0) { clipmap.applyOriginShift(dx, dy, dz); oceanSeq.applyOriginShift(dx, dy, dz); interactionPhysics.applyOriginShift(dx, dy, dz); },
    getMemoryBytes: () => (!isEnabled ? 0 : oceanSeq.getMemoryBytes() + (webgpuFft ? webgpuFft.getDiagnostics().vramBytes : 0)),
    getDiagnostics: () => ({
      enabled: isEnabled, activeTrack: isEnabled ? activeTrack : 'disabled', activeBakedTier, noCommercial: commercialDisabled,
      bakedServerAvailable, trackSwitchCount, windSpeed: curWindSpeed, waveAmplitude: curWaveAmp, choppiness: curChoppiness,
      waterDepthMeters: curWaterDepth, liveFftBridgeResolution: bridgeN, persistentFoamEnabled: true,
      workerFftActive: Boolean(fftWorker?.isWorkerActive()), mainThreadFftMs: Number(lastGpuDispatchMs.toFixed(3)),
      workerFftStats: fftWorker ? fftWorker.getStats() : null,
      webgpuFftConsumeEnabled, webgpuFftDispatchedFrames, webgpuFftSkippedIdleDispatches,
      interactionEnabled: interactionPhysics.isInteractionEnabled(), waterPhysicsEnabled: interactionPhysics.isWaterPhysicsEnabled(),
      interactionAndPhysics: interactionPhysics.getStats(),
      lastComputeMs: Number(lastGpuDispatchMs.toFixed(3)), clipmap: clipmap.getDiagnostics(), oceanSeq: oceanSeq.getDiagnostics(),
      webgpuFft: webgpuFft ? webgpuFft.getDiagnostics() : null,
      memoryBytes: !isEnabled ? 0 : oceanSeq.getMemoryBytes() + (webgpuFft ? webgpuFft.getDiagnostics().vramBytes : 0), disposed,
    }),
    dispose() { if (!disposed) { disposed = true; setEnabled(false); interactionPhysics.dispose(); clipmap.dispose(); oceanSeq.dispose(); fftWorker?.dispose(); fftWorker = null; webgpuFft?.dispose(); webgpuFft = null; } },
  };
}

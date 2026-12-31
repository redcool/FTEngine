// OceanJonswapStockhamMath.js — FTWater 2.1 JONSWAP/Crest 海浪方向谱、浅水色散与 1D/2D Stockham Butterfly IFFT 核（<=225L）。
// 零 DOM / 零 Three.js：提供确定性初始频谱 H0(k)、浅水色散 ω²=gk·tanh(kh)、高锐度位移法线与 Parseval/厄米对称求值。

import {
  CREST_OCEAN_FFT_CASCADES,
  computeShallowWaterDispersion,
  computeFiniteDiffSharpNormalsCpu,
} from './FtWaterCrestFftUpgrades.js';

const TWO_PI = Math.PI * 2;
const GRAVITY = 9.81;

export const DEFAULT_OCEAN_FFT_CASCADES = CREST_OCEAN_FFT_CASCADES;

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

function createMulberry32(seed = 1362026) {
  let a = (Number(seed) || 1362026) >>> 0;
  return function nextRand() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormalPair(rng) {
  const u1 = Math.max(1e-7, rng()), u2 = rng();
  const mag = Math.sqrt(-2.0 * Math.log(u1));
  return [mag * Math.cos(TWO_PI * u2), mag * Math.sin(TWO_PI * u2)];
}

/** JONSWAP + Phillips 方向展宽 + 浅水色散带通频谱（消除多级联能量重计与呆板单向条纹）。 */
export function evaluateJonswapDirectionalSpectrum(kx, kz, {
  windSpeed = 11.5,
  windDir = [0.82, 0.57],
  fetchMeters = 35000,
  gamma = 3.3,
  waterDepthMeters = 0,
  directionalSpread = 0.28,
  bandMinK = 0,
  bandMaxK = 1e6,
  dampingLength = 0.015,
} = {}) {
  const kLen = Math.hypot(kx, kz);
  if (kLen < 1e-6) return 0;
  const u10 = Math.max(1.5, Number(windSpeed) || 11.5);
  const fetch = Math.max(1000, Number(fetchMeters) || 120000);
  const alpha = 0.076 * (((u10 * u10) / (fetch * GRAVITY)) ** 0.22);
  const omegaP = 22.0 * (((GRAVITY * GRAVITY) / (u10 * fetch)) ** (1 / 3));
  const { omega, dOmegaDk } = computeShallowWaterDispersion(kLen, waterDepthMeters, GRAVITY);
  const sigma = omega <= omegaP ? 0.07 : 0.09;
  const rExp = Math.exp(-(((omega - omegaP) ** 2) / (2 * sigma * sigma * omegaP * omegaP)));
  const sOmega = ((alpha * GRAVITY * GRAVITY) / (omega ** 5)) * Math.exp(-1.25 * ((omegaP / omega) ** 4)) * (gamma ** rExp);

  const wLen = Math.hypot(windDir[0], windDir[1]) || 1;
  const cosTheta = (kx * (windDir[0] / wLen) + kz * (windDir[1] / wLen)) / kLen;
  const halfCos = Math.max(0, 0.5 + 0.5 * cosTheta);
  const spread = clamp01(Number.isFinite(Number(directionalSpread)) ? Number(directionalSpread) : 0.28);
  const dirSpread = (halfCos ** 6) * (0.94 - spread * 0.42) + (halfCos ** 2) * (0.06 + spread * 0.42);
  const lowCut = bandMinK > 0 ? Math.exp(-((bandMinK / kLen) ** 4)) : 1.0;
  const highCut = Math.exp(-((kLen / Math.max(0.1, bandMaxK)) ** 4)) * Math.exp(-kLen * kLen * dampingLength * dampingLength);
  return Math.max(0, sOmega * (dOmegaDk / kLen) * dirSpread * lowCut * highCut);
}

/** 构建 3 级联确定性初始 JONSWAP 复频谱缓冲：vec4(h0_re(k), h0_im(k), h0_re(-k), -h0_im(-k))。 */
export function buildJonswapInitialSpectrumCpu({
  resolution = 128,
  cascadeLengths = DEFAULT_OCEAN_FFT_CASCADES,
  windSpeed = 11.5,
  windDir = [0.82, 0.57],
  fetchMeters = 35000,
  waterDepthMeters = 0,
  directionalSpread = 0.28,
  amplitudeScale = 1.0,
  seed = 1362026,
} = {}) {
  const N = [32, 64, 128, 256].includes(Number(resolution)) ? Number(resolution) : 128;
  const lengths = [
    Math.max(2, Number(cascadeLengths[0]) || 11.0),
    Math.max(8, Number(cascadeLengths[1]) || 47.0),
    Math.max(32, Number(cascadeLengths[2]) || 193.0),
  ];
  const cascadeCount = 3;
  const h0Raw = new Float32Array(cascadeCount * N * N * 2);
  const h0Data = new Float32Array(cascadeCount * N * N * 4);
  const rng = createMulberry32(seed);

  for (let c = 0; c < cascadeCount; c += 1) {
    const L = lengths[c], dk = TWO_PI / L;
    const nextMaxK = c + 1 < cascadeCount ? (N * 0.36) * (TWO_PI / lengths[c + 1]) : 0;
    const bandMinK = nextMaxK * 0.85, bandMaxK = (N * 0.5) * dk * 0.92;
    const base2 = c * N * N * 2;
    for (let iy = 0; iy < N; iy += 1) {
      const my = iy <= (N >> 1) ? iy : iy - N;
      for (let ix = 0; ix < N; ix += 1) {
        const mx = ix <= (N >> 1) ? ix : ix - N;
        const [gRe, gIm] = sampleStandardNormalPair(rng);
        if ((mx === 0 && my === 0) || ix === (N >> 1) || iy === (N >> 1)) continue;
        const spec = evaluateJonswapDirectionalSpectrum(mx * dk, my * dk, {
          windSpeed, windDir, fetchMeters, waterDepthMeters, directionalSpread,
          bandMinK, bandMaxK, dampingLength: L / (N * 2.2),
        });
        const amp = Math.sqrt(spec * dk * dk) * Math.SQRT1_2 * amplitudeScale;
        const idx = base2 + (iy * N + ix) * 2;
        h0Raw[idx] = gRe * amp;
        h0Raw[idx + 1] = gIm * amp;
      }
    }
    const base4 = c * N * N * 4;
    for (let iy = 0; iy < N; iy += 1) {
      const negY = (N - iy) % N;
      for (let ix = 0; ix < N; ix += 1) {
        const negX = (N - ix) % N;
        const pIdx = base2 + (iy * N + ix) * 2, nIdx = base2 + (negY * N + negX) * 2;
        const outIdx = base4 + (iy * N + ix) * 4;
        h0Data[outIdx] = h0Raw[pIdx]; h0Data[outIdx + 1] = h0Raw[pIdx + 1];
        h0Data[outIdx + 2] = h0Raw[nIdx]; h0Data[outIdx + 3] = -h0Raw[nIdx + 1];
      }
    }
  }
  return { resolution: N, log2Res: Math.round(Math.log2(N)), cascadeCount, cascadeLengths: lengths, waterDepthMeters: Number(waterDepthMeters) || 0, h0Data };
}

/** 1D Stockham Auto-Sort Radix-2 FFT / IFFT（0 位反转表，O(N log2 N)）。 */
export function stockhamFft1dCpu(reIn, imIn, inverse = true, normalizeInverse = false) {
  const N = reIn.length, log2N = Math.round(Math.log2(N)), halfN = N >> 1;
  let srcRe = Float64Array.from(reIn), srcIm = Float64Array.from(imIn);
  let dstRe = new Float64Array(N), dstIm = new Float64Array(N);
  const sign = inverse ? 1.0 : -1.0;
  for (let s = 0; s < log2N; s += 1) {
    const m = 1 << s;
    for (let t = 0; t < halfN; t += 1) {
      const q = t >> s, r = t & (m - 1);
      const aRe = srcRe[t], aIm = srcIm[t], bRe = srcRe[t + halfN], bIm = srcIm[t + halfN];
      const theta = (sign * Math.PI * r) / m, c = Math.cos(theta), sn = Math.sin(theta);
      const wbRe = bRe * c - bIm * sn, wbIm = bRe * sn + bIm * c;
      const j0 = (q << (s + 1)) + r, j1 = j0 + m;
      dstRe[j0] = aRe + wbRe; dstIm[j0] = aIm + wbIm;
      dstRe[j1] = aRe - wbRe; dstIm[j1] = aIm - wbIm;
    }
    let tmp = srcRe; srcRe = dstRe; dstRe = tmp;
    tmp = srcIm; srcIm = dstIm; dstIm = tmp;
  }
  if (normalizeInverse && inverse) {
    for (let i = 0; i < N; i += 1) { srcRe[i] /= N; srcIm[i] /= N; }
  }
  return { re: srcRe, im: srcIm };
}

/** CPU 同源 2D Stockham Butterfly 海浪级联求值（支持浅水色散与 3D 位移切线高锐度法线）。 */
export function evaluateOceanFftCascadeCpu(spectrumPack, cascadeIndex = 0, timeSeconds = 0, choppiness = 1.15, foamThreshold = 0.78, options = {}) {
  const N = spectrumPack.resolution, L = spectrumPack.cascadeLengths[cascadeIndex], dk = TWO_PI / L, size = N * N;
  const depthM = Number.isFinite(Number(options.waterDepthMeters)) ? Number(options.waterDepthMeters) : (spectrumPack.waterDepthMeters || 0);
  const c1Re = new Float64Array(size), c1Im = new Float64Array(size);
  const c2Re = new Float64Array(size), c2Im = new Float64Array(size);
  const hSpecRe = new Float64Array(size), hSpecIm = new Float64Array(size);
  const base4 = cascadeIndex * size * 4;

  for (let iy = 0; iy < N; iy += 1) {
    const kz = (iy <= (N >> 1) ? iy : iy - N) * dk;
    for (let ix = 0; ix < N; ix += 1) {
      const kx = (ix <= (N >> 1) ? ix : ix - N) * dk, kLen = Math.hypot(kx, kz), idx = iy * N + ix;
      if (kLen < 1e-7) continue;
      const o = base4 + idx * 4;
      const disp = computeShallowWaterDispersion(kLen, depthM, GRAVITY);
      const w = disp.omega * timeSeconds, c = Math.cos(w), s = Math.sin(w);
      const hRe = (spectrumPack.h0Data[o] * c - spectrumPack.h0Data[o + 1] * s) + (spectrumPack.h0Data[o + 2] * c + spectrumPack.h0Data[o + 3] * s);
      const hIm = (spectrumPack.h0Data[o] * s + spectrumPack.h0Data[o + 1] * c) + (-spectrumPack.h0Data[o + 2] * s + spectrumPack.h0Data[o + 3] * c);
      hSpecRe[idx] = hRe; hSpecIm[idx] = hIm;
      const invK = choppiness / kLen;
      const dxRe = -(kx * invK) * hIm, dxIm = (kx * invK) * hRe;
      c1Re[idx] = hRe - dxIm; c1Im[idx] = hIm + dxRe;
      c2Re[idx] = -(kz * invK) * hIm; c2Im[idx] = (kz * invK) * hRe;
    }
  }

  const lineRe = new Float64Array(N), lineIm = new Float64Array(N);
  for (const [bRe, bIm] of [[c1Re, c1Im], [c2Re, c2Im], [hSpecRe, hSpecIm]]) {
    for (let y = 0; y < N; y += 1) {
      for (let x = 0; x < N; x += 1) { lineRe[x] = bRe[y * N + x]; lineIm[x] = bIm[y * N + x]; }
      const r = stockhamFft1dCpu(lineRe, lineIm, true, false);
      for (let x = 0; x < N; x += 1) { bRe[y * N + x] = r.re[x]; bIm[y * N + x] = r.im[x]; }
    }
    for (let x = 0; x < N; x += 1) {
      for (let y = 0; y < N; y += 1) { lineRe[y] = bRe[y * N + x]; lineIm[y] = bIm[y * N + x]; }
      const r = stockhamFft1dCpu(lineRe, lineIm, true, false);
      for (let y = 0; y < N; y += 1) { bRe[y * N + x] = r.re[y]; bIm[y * N + x] = r.im[y]; }
    }
  }

  const dispX = new Float32Array(size), dispY = new Float32Array(size), dispZ = new Float32Array(size);
  const slopeX = new Float32Array(size), slopeZ = new Float32Array(size), jacobianFoam = new Float32Array(size);
  let maxImagResidual = 0;
  for (let i = 0; i < size; i += 1) {
    dispY[i] = c1Re[i]; dispX[i] = c1Im[i]; dispZ[i] = c2Re[i];
    maxImagResidual = Math.max(maxImagResidual, Math.abs(hSpecIm[i]), Math.abs(c2Im[i]));
  }
  const inv2Step = 0.5 / (L / N);
  for (let y = 0; y < N; y += 1) {
    const ym = (y + N - 1) % N, yp = (y + 1) % N;
    for (let x = 0; x < N; x += 1) {
      const xm = (x + N - 1) % N, xp = (x + 1) % N, i = y * N + x;
      slopeX[i] = (dispY[y * N + xp] - dispY[y * N + xm]) * inv2Step;
      slopeZ[i] = (dispY[yp * N + x] - dispY[ym * N + x]) * inv2Step;
      const jxx = 1.0 + (dispX[y * N + xp] - dispX[y * N + xm]) * inv2Step;
      const jzz = 1.0 + (dispZ[yp * N + x] - dispZ[ym * N + x]) * inv2Step;
      const jxz = (dispX[yp * N + x] - dispX[ym * N + x]) * inv2Step;
      const jzx = (dispZ[y * N + xp] - dispZ[y * N + xm]) * inv2Step;
      jacobianFoam[i] = clamp01((foamThreshold - (jxx * jzz - jxz * jzx)) * 1.65);
    }
  }
  const { sharpSlopeX, sharpSlopeZ } = computeFiniteDiffSharpNormalsCpu(dispX, dispY, dispZ, N, L);
  return { dispX, dispY, dispZ, slopeX, slopeZ, sharpSlopeX, sharpSlopeZ, jacobianFoam, maxImagResidual };
}

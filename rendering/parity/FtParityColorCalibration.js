// FtParityColorCalibration.js — WebGPU vs WebGL2 同场景曝光/色调映射/Gamma 色彩校准契约与 CPU 1:1 校验核（L2 · 零 DOM/Three · <=160L）。
// 根治 WebGPU(ACES, exp=1.0, gamma=2.2) 与 WebGL2(默认 GTTone, exp=1.06, warmth=[1.03,1.0,0.96]) 同场景对比系统性色偏，
// 强制双后端在同场景对比中共享同一套曝光、算子、伽马与白平衡参数。

export const FT_PARITY_COLOR_CALIBRATION_SCHEMA = 'ft.parity.color-calibration/v1';

export const FT_PARITY_COLOR_CALIBRATION_DEFAULTS = Object.freeze({
  schema: FT_PARITY_COLOR_CALIBRATION_SCHEMA,
  toneMapping: 'aces_film',
  exposure: 1.0,
  gamma: 2.2,
  warmthTint: Object.freeze([1.0, 1.0, 1.0]),
  lutIntensity: 0.0,
  iblIntensity: 1.0,
  srgbDecodeMode: 'exact_2_2',
});

/** 历史上未校准前的双端默认基线（用于量化审计对比校准前后色偏降幅）。 */
export const FT_LEGACY_UNALIGNED_BACKEND_PRESETS = Object.freeze({
  webgpu: Object.freeze({ toneMapping: 'aces_film', exposure: 1.0, gamma: 2.2, warmthTint: Object.freeze([1.0, 1.0, 1.0]), lutIntensity: 0.0 }),
  webgl2: Object.freeze({ toneMapping: 'gt_tone', exposure: 1.06, gamma: 2.2, warmthTint: Object.freeze([1.03, 1.0, 0.96]), lutIntensity: 0.0 }),
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const round4 = (v) => Math.round(v * 10000) / 10000;

/** 归一化同场景色彩校准参数（防 NaN 与越界，确保双端可序列化比对）。 */
export function normalizeParityColorCalibration(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const toneRaw = String(src.toneMapping || FT_PARITY_COLOR_CALIBRATION_DEFAULTS.toneMapping).toLowerCase();
  const toneMapping = toneRaw === 'gt_tone' ? 'gt_tone' : 'aces_film';
  const tint = Array.isArray(src.warmthTint) && src.warmthTint.length >= 3 ? src.warmthTint : FT_PARITY_COLOR_CALIBRATION_DEFAULTS.warmthTint;
  return {
    schema: FT_PARITY_COLOR_CALIBRATION_SCHEMA,
    toneMapping,
    exposure: round4(clamp(safeNum(src.exposure, FT_PARITY_COLOR_CALIBRATION_DEFAULTS.exposure), 0.1, 4.0)),
    gamma: round4(clamp(safeNum(src.gamma, FT_PARITY_COLOR_CALIBRATION_DEFAULTS.gamma), 1.8, 2.6)),
    warmthTint: [
      round4(clamp(safeNum(tint[0], 1.0), 0.5, 1.5)),
      round4(clamp(safeNum(tint[1], 1.0), 0.5, 1.5)),
      round4(clamp(safeNum(tint[2], 1.0), 0.5, 1.5)),
    ],
    lutIntensity: round4(clamp(safeNum(src.lutIntensity, 0.0), 0.0, 1.0)),
    iblIntensity: round4(clamp(safeNum(src.iblIntensity, 1.0), 0.0, 2.5)),
    srgbDecodeMode: String(src.srgbDecodeMode || 'exact_2_2') === 'pow2_approx' ? 'pow2_approx' : 'exact_2_2',
  };
}

/** Narkowicz ACES Filmic（与 WebGpuHdrGammaBlitPass.js acesToneMap 1:1 精确同源）。 */
export function evaluateAcesFilmicChannel(x) {
  const v = Math.max(0, safeNum(x, 0));
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0, 1);
}

/** Uchimura GTTone（与 PostProcessShaderSources.js ftToneGtChannel 1:1 精确同源）。 */
export function evaluateGtToneChannel(x) {
  const v = Math.max(0, safeNum(x, 0));
  const P = 1.0, a = 1.0, m = 0.22, l = 0.4, c = 1.33;
  const l0 = ((P - m) * l) / a;
  const S0 = m + l0, S1 = m + a * l0;
  const CP = -((a * P) / (P - S1)) / P;
  const t0 = clamp(v / m, 0, 1);
  const w0 = 1.0 - (t0 * t0 * (3.0 - 2.0 * t0));
  const w2 = v >= m + l0 ? 1.0 : 0.0;
  const w1 = 1.0 - w0 - w2;
  const T = m * Math.pow(v / m, c);
  const L = m + a * (v - m);
  const S = P - (P - S1) * Math.exp(CP * (v - S0));
  return clamp(T * w0 + L * w1 + S * w2, 0, 1);
}

/** CPU 同源评估 HDR 线性颜色经 Exposure → ToneMapping → 1/Gamma 输出的 sRGB 值（支持 outSrgb 零 GC 复用）。 */
export function evaluateParityColorPipelineCpu(linearRgb, calibration = FT_PARITY_COLOR_CALIBRATION_DEFAULTS, outSrgb = null) {
  const dst = outSrgb || [0, 0, 0];
  const cal = calibration?.schema === FT_PARITY_COLOR_CALIBRATION_SCHEMA ? calibration : normalizeParityColorCalibration(calibration);
  const invGamma = 1.0 / Math.max(1.0, cal.gamma);
  const mapFn = cal.toneMapping === 'gt_tone' ? evaluateGtToneChannel : evaluateAcesFilmicChannel;
  for (let ch = 0; ch < 3; ch += 1) {
    const lin = Math.max(0, safeNum(linearRgb?.[ch], 0)) * cal.exposure * cal.warmthTint[ch];
    dst[ch] = Math.pow(clamp(mapFn(lin), 0, 1), invGamma);
  }
  return dst;
}

const DEFAULT_TEST_RADIANCES = Object.freeze([0.02, 0.08, 0.18, 0.5, 1.0, 2.5, 6.0]);
const SCRATCH_A = new Float32Array(3);
const SCRATCH_B = new Float32Array(3);
const SCRATCH_LIN = new Float32Array(3);

/** 量化测量 WebGPU 与 WebGL2 两套色彩校准参数在 7 阶 HDR 灰阶上的最大通道色偏、中灰(0.18)色偏与 RMS 色偏。 */
export function measureDualBackendColorDrift(webgpuCal, webgl2Cal, {
  maxAllowedChannelDrift = 0.005,
  testRadiances = DEFAULT_TEST_RADIANCES,
} = {}) {
  const a = normalizeParityColorCalibration(webgpuCal);
  const b = normalizeParityColorCalibration(webgl2Cal);
  const mismatches = [];
  if (a.toneMapping !== b.toneMapping) mismatches.push(`toneMapping:${a.toneMapping}!=${b.toneMapping}`);
  if (Math.abs(a.exposure - b.exposure) > 1e-4) mismatches.push(`exposure:${a.exposure}!=${b.exposure}`);
  if (Math.abs(a.gamma - b.gamma) > 1e-4) mismatches.push(`gamma:${a.gamma}!=${b.gamma}`);
  if (Math.abs(a.lutIntensity - b.lutIntensity) > 1e-4) mismatches.push(`lutIntensity:${a.lutIntensity}!=${b.lutIntensity}`);
  for (let c = 0; c < 3; c += 1) {
    if (Math.abs(a.warmthTint[c] - b.warmthTint[c]) > 1e-4) { mismatches.push('warmthTint_mismatch'); break; }
  }

  let maxChannelDrift = 0, midGrayDrift = 0, sqSum = 0, sampleCount = 0;
  for (let i = 0; i < testRadiances.length; i += 1) {
    const rad = safeNum(testRadiances[i], 0.18);
    SCRATCH_LIN[0] = rad; SCRATCH_LIN[1] = rad; SCRATCH_LIN[2] = rad;
    evaluateParityColorPipelineCpu(SCRATCH_LIN, a, SCRATCH_A);
    evaluateParityColorPipelineCpu(SCRATCH_LIN, b, SCRATCH_B);
    let localMax = 0;
    for (let ch = 0; ch < 3; ch += 1) {
      const diff = Math.abs(SCRATCH_A[ch] - SCRATCH_B[ch]);
      if (diff > localMax) localMax = diff;
      sqSum += diff * diff;
      sampleCount += 1;
    }
    if (localMax > maxChannelDrift) maxChannelDrift = localMax;
    if (Math.abs(rad - 0.18) < 1e-3) midGrayDrift = localMax;
  }
  const rmsDrift = sampleCount > 0 ? Math.sqrt(sqSum / sampleCount) : 0;
  return {
    withinTolerance: maxChannelDrift <= maxAllowedChannelDrift && mismatches.length === 0,
    maxChannelDrift: round4(maxChannelDrift),
    midGrayDrift: round4(midGrayDrift),
    rmsDrift: round4(rmsDrift),
    maxAllowedChannelDrift,
    mismatches,
    webgpu: a,
    webgl2: b,
  };
}

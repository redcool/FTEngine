// ToneMappingOperatorsAndShaders.js — 色调映射算子数学（GTTone / ACESFilm / Lottes）、预设契约与 GLSL300/WGSL 同源着色器片段（L2 · <=300L）。
// 单一职责：集中维护色调映射三档曲线、室内保底可读亮度护栏与双端着色器源码，供 ToneMappingLutToolkit 与 ToneMapping 调度器零拷贝复用。

export const INTERIOR_MIN_AMBIENT_FLOOR_GUARD = 0.26;

export const TONE_MAP_OPERATORS = Object.freeze({
  GT_TONE: 'gt_tone',
  ACES_FILM: 'aces_film',
  LOTTES: 'lottes',
});

export const TONE_MAP_PRESETS = Object.freeze({
  STEEL_VILLAGE_DAWN: Object.freeze({
    id: 'steel_village_dawn',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.06,
    contrast: 1.02,
    warmthTint: [1.03, 1.00, 0.96],
    saturation: 1.04,
    interiorMinAmbientFloor: 0.26,
    lutPresetId: 'steelbone_morning',
  }),
  DUSK_COMBAT_RUST: Object.freeze({
    id: 'dusk_combat_rust',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.10,
    contrast: 1.08,
    warmthTint: [1.09, 0.96, 0.88],
    saturation: 1.08,
    interiorMinAmbientFloor: 0.26,
    lutPresetId: 'wasteland_dusk_battle',
  }),
  INTERIOR_RUIN_EXPLORE: Object.freeze({
    id: 'interior_ruin_explore',
    operator: TONE_MAP_OPERATORS.GT_TONE,
    exposure: 1.08,
    contrast: 1.00,
    warmthTint: [1.02, 1.00, 0.98],
    saturation: 0.98,
    interiorMinAmbientFloor: 0.28,
    lutPresetId: 'neutral',
  }),
});

export function clampUnitScalar(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstepRange(edge0, edge1, value) {
  const ratio = clampUnitScalar((value - edge0) / Math.max(1e-6, edge1 - edge0));
  return ratio * ratio * (3 - 2 * ratio);
}

function stepThreshold(edge, value) {
  return value < edge ? 0.0 : 1.0;
}

/**
 * Uchimura 2017 GTTone（单通道，废土暖色高光平滑滚降不偏灰）。
 */
export function evaluateGtToneChannel(x) {
  const maxBrightness = 1.0;
  const contrast = 1.0;
  const linearStart = 0.22;
  const linearLength = 0.4;
  const blackTightness = 1.33;
  const pedestal = 0.0;

  const inputValue = Math.max(0, Number(x) || 0);
  const scaledLength = ((maxBrightness - linearStart) * linearLength) / contrast;
  const shoulderStart = linearStart + scaledLength;
  const shoulderMid = linearStart + contrast * scaledLength;
  const shoulderScale = (contrast * maxBrightness) / Math.max(1e-5, maxBrightness - shoulderMid);
  const shoulderSlope = -shoulderScale / maxBrightness;

  const toeWeight = 1.0 - smoothstepRange(0.0, linearStart, inputValue);
  const shoulderWeight = stepThreshold(shoulderStart, inputValue);
  const linearWeight = 1.0 - toeWeight - shoulderWeight;

  const toeCurve = linearStart * Math.pow(inputValue / linearStart, blackTightness) + pedestal;
  const linearCurve = linearStart + contrast * (inputValue - linearStart);
  const shoulderCurve = maxBrightness - (maxBrightness - shoulderMid) * Math.exp(shoulderSlope * (inputValue - shoulderStart));
  return clampUnitScalar(toeCurve * toeWeight + linearCurve * linearWeight + shoulderCurve * shoulderWeight);
}

/**
 * ACES Filmic（Narkowicz 近似）。
 */
export function evaluateAcesFilmChannel(x) {
  const inputValue = Math.max(0, Number(x) || 0);
  return clampUnitScalar((inputValue * (2.51 * inputValue + 0.03)) / (inputValue * (2.43 * inputValue + 0.59) + 0.14));
}

/**
 * Lottes / AMD Tonemapper（保护高光色度并保留中间调对比）。
 */
export function evaluateLottesChannel(x) {
  const inputValue = Math.max(0, Number(x) || 0);
  const contrastA = 1.6;
  const shoulderD = 0.977;
  const hdrMax = 8.0;
  const midIn = 0.18;
  const midOut = 0.267;
  const denomSpan = (Math.pow(hdrMax, contrastA * shoulderD) - Math.pow(midIn, contrastA * shoulderD)) * midOut;
  const coeffB = (-Math.pow(midIn, contrastA) + Math.pow(hdrMax, contrastA) * midOut) / denomSpan;
  const coeffC = (Math.pow(hdrMax, contrastA * shoulderD) * Math.pow(midIn, contrastA) - Math.pow(hdrMax, contrastA) * Math.pow(midIn, contrastA * shoulderD) * midOut) / denomSpan;
  const powered = Math.pow(inputValue, contrastA);
  return clampUnitScalar(powered / (Math.pow(inputValue, contrastA * shoulderD) * coeffB + coeffC));
}

export const GLSL300_TONEMAPPING_SNIPPET = /* glsl */ `
// FTEngine Stage R3A: GTTone (Uchimura) / ACESFilm / Lottes + Interior Ambient Floor Guard
vec3 ftToneAcesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float ftToneGtChannel(float x) {
  const float P = 1.0;
  const float a = 1.0;
  const float m = 0.22;
  const float l = 0.4;
  const float c = 1.33;
  float l0 = ((P - m) * l) / a;
  float S0 = m + l0;
  float S1 = m + a * l0;
  float C2 = (a * P) / (P - S1);
  float CP = -C2 / P;
  float w0 = 1.0 - smoothstep(0.0, m, x);
  float w2 = step(m + l0, x);
  float w1 = 1.0 - w0 - w2;
  float T = m * pow(max(x, 0.0) / m, c);
  float L = m + a * (x - m);
  float S = P - (P - S1) * exp(CP * (x - S0));
  return clamp(T * w0 + L * w1 + S * w2, 0.0, 1.0);
}

vec3 ftToneGt(vec3 col) {
  return vec3(ftToneGtChannel(col.r), ftToneGtChannel(col.g), ftToneGtChannel(col.b));
}

vec3 ftToneLottes(vec3 x) {
  vec3 v = max(x, vec3(0.0));
  vec3 a = vec3(1.6);
  vec3 d = vec3(0.977);
  vec3 pa = pow(v, a);
  return clamp(pa / (pow(v, a * d) * 1.155 + 0.184), 0.0, 1.0);
}

vec3 ftSampleStripLut256x16(sampler2D uLutTex, vec3 srgb) {
  // 256x16 Strip LUT: CLAMP_TO_EDGE + LINEAR, 无 Mip, AF=1, 0 额外 Pass
  vec3 c = clamp(srgb, 0.0, 1.0);
  float blueSlice = c.b * 15.0;
  float slice0 = floor(blueSlice);
  float slice1 = min(15.0, slice0 + 1.0);
  float fracB = blueSlice - slice0;

  float uOffset = (0.5 + c.r * 15.0) / 256.0;
  float vCoord = (0.5 + c.g * 15.0) / 16.0;
  vec3 col0 = texture(uLutTex, vec2(slice0 / 16.0 + uOffset, vCoord)).rgb;
  vec3 col1 = texture(uLutTex, vec2(slice1 / 16.0 + uOffset, vCoord)).rgb;
  return mix(col0, col1, fracB);
}

vec3 ftApplyToneMapping(vec3 hdr, int opMode, float exposure, vec3 warmthTint, float interiorFloor) {
  float safeFloor = max(interiorFloor, 0.26);
  vec3 linear = max(vec3(safeFloor * 0.5), max(hdr, vec3(0.0)) * exposure * warmthTint);
  if (opMode == 1) return ftToneAcesFilm(linear);
  if (opMode == 2) return ftToneLottes(linear);
  return ftToneGt(linear);
}

vec3 ftApplyToneAndColorGrading(
  vec3 hdr,
  int opMode,
  float exposure,
  vec3 warmthTint,
  float interiorFloor,
  bool isInterior,
  sampler2D uLutTexA,
  sampler2D uLutTexB,
  float lutBlend,
  float lutIntensity
) {
  float effectiveFloor = isInterior ? max(interiorFloor, 0.26) : 0.0;
  vec3 linear = max(vec3(effectiveFloor * 0.5), max(hdr, vec3(0.0)) * exposure * warmthTint);
  vec3 mapped = opMode == 1 ? ftToneAcesFilm(linear) : (opMode == 2 ? ftToneLottes(linear) : ftToneGt(linear));
  if (lutIntensity > 0.001) {
    vec3 lutA = ftSampleStripLut256x16(uLutTexA, mapped);
    vec3 lutB = ftSampleStripLut256x16(uLutTexB, mapped);
    vec3 graded = mix(mapped, mix(lutA, lutB, clamp(lutBlend, 0.0, 1.0)), clamp(lutIntensity, 0.0, 1.0));
    if (isInterior) {
      float floorGuard = ftToneGtChannel(effectiveFloor * 0.5) * 0.92;
      graded = max(graded, vec3(floorGuard));
    }
    return graded;
  }
  return mapped;
}
`;

export const WGSL_TONEMAPPING_SNIPPET = /* wgsl */ `
fn ftToneAcesFilm(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn ftSampleStripLut256x16(lutTex: texture_2d<f32>, lutSampler: sampler, srgb: vec3<f32>) -> vec3<f32> {
  let c = clamp(srgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let blueSlice = c.b * 15.0;
  let slice0 = floor(blueSlice);
  let slice1 = min(15.0, slice0 + 1.0);
  let fracB = blueSlice - slice0;
  let uOffset = (0.5 + c.r * 15.0) / 256.0;
  let vCoord = (0.5 + c.g * 15.0) / 16.0;
  let col0 = textureSampleLevel(lutTex, lutSampler, vec2<f32>(slice0 / 16.0 + uOffset, vCoord), 0.0).rgb;
  let col1 = textureSampleLevel(lutTex, lutSampler, vec2<f32>(slice1 / 16.0 + uOffset, vCoord), 0.0).rgb;
  return mix(col0, col1, fracB);
}
`;

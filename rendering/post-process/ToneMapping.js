// ToneMapping.js — L2 渲染域三档电影级色调映射 + 零额外 Pass ColorGrading 256×16 Strip LUT（FTEngine v0.1.10.0 Phase J-3A）。
import { clampDrsUv, computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';
import {
  GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET,
  evaluateLumaRec709Cpu,
} from '../common/ShaderLibTools.js';
import { parseKtx2HeaderAndMetadata } from '../pbr/Ktx2RuntimeTranscoder.js';
import { unpackKtx2LevelPayload } from '../pbr/Ktx2ZlibInflateUnit.js';
// 核心能力：
//   1. 支持 ACESFilm / GTTone（Uchimura 2017 废土暖色调默认推荐，高亮不偏黄发灰）/ Lottes（AMD）三档算子；
//   2. 零额外 Pass、零额外 RT 并入 256×16 3D Strip LUT ColorGrading（锁定 CLAMP_TO_EDGE + LINEAR、无 Mip、AF=1，归属独立 Post Pass 不挤占 Forward 16 槽）；
//   3. 支持消费 SharedAssets/textures-ktx2/luts/ 4 套 LUT（neutral / steelbone_morning / wasteland_dusk_battle / baihe_acid_mist）及 --no-commercial 零 404 程序化恒等/色调兜底，支持 0.4s 平滑过渡；
//   4. 严格尊重 EnvironmentProbeVolume 室内保底可读亮度护航（Phase I-3 硬底线 interiorMinAmbientFloor >= 0.26），严禁把暗部压成死黑。

export const INTERIOR_MIN_AMBIENT_FLOOR_GUARD = 0.26;

export const COLOR_GRADING_LUT_SAMPLER_CONTRACT = Object.freeze({
  width: 256,
  height: 16,
  cubeSize: 16,
  wrapS: 'CLAMP_TO_EDGE',
  wrapT: 'CLAMP_TO_EDGE',
  minFilter: 'LINEAR',
  magFilter: 'LINEAR',
  generateMipmaps: false,
  anisotropy: 1,
  extraPasses: 0,
  extraRenderTargets: 0,
  passOwner: 'post',
});

export const COLOR_GRADING_LUT_PRESETS = Object.freeze({
  NEUTRAL: Object.freeze({
    id: 'neutral',
    file: 'lut_neutral_256x16.ktx2',
    relativeUrl: '/shared-assets/textures-ktx2/luts/lut_neutral_256x16.ktx2',
    lift: [0.0, 0.0, 0.0],
    gamma: [1.0, 1.0, 1.0],
    gain: [1.0, 1.0, 1.0],
    saturation: 1.0,
    contrast: 1.0,
    intensity: 1.0,
  }),
  STEELBONE_MORNING: Object.freeze({
    id: 'steelbone_morning',
    file: 'lut_steelbone_morning_256x16.ktx2',
    relativeUrl: '/shared-assets/textures-ktx2/luts/lut_steelbone_morning_256x16.ktx2',
    lift: [0.015, 0.010, 0.004],
    gamma: [1.02, 1.00, 0.97],
    gain: [1.04, 1.01, 0.96],
    saturation: 1.04,
    contrast: 1.02,
    intensity: 0.9,
  }),
  WASTELAND_DUSK_BATTLE: Object.freeze({
    id: 'wasteland_dusk_battle',
    file: 'lut_wasteland_dusk_battle_256x16.ktx2',
    relativeUrl: '/shared-assets/textures-ktx2/luts/lut_wasteland_dusk_battle_256x16.ktx2',
    lift: [0.025, 0.006, -0.008],
    gamma: [1.06, 0.96, 0.89],
    gain: [1.10, 0.95, 0.86],
    saturation: 1.10,
    contrast: 1.08,
    intensity: 0.95,
  }),
  BAIHE_ACID_MIST: Object.freeze({
    id: 'baihe_acid_mist',
    file: 'lut_baihe_acid_mist_256x16.ktx2',
    relativeUrl: '/shared-assets/textures-ktx2/luts/lut_baihe_acid_mist_256x16.ktx2',
    lift: [-0.005, 0.020, 0.012],
    gamma: [0.95, 1.05, 0.99],
    gain: [0.92, 1.06, 0.98],
    saturation: 1.02,
    contrast: 1.04,
    intensity: 0.9,
  }),
});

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

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function step(edge, x) {
  return x < edge ? 0.0 : 1.0;
}

/**
 * Uchimura 2017 GTTone（单通道，废土暖色高光平滑滚降不偏灰）。
 */
export function evaluateGtToneChannel(x) {
  const P = 1.0;   // max display brightness
  const a = 1.0;   // contrast
  const m = 0.22;  // linear section start
  const l = 0.4;   // linear section length
  const c = 1.33;  // black tightness
  const b = 0.0;   // pedestal

  const v = Math.max(0, Number(x) || 0);
  const l0 = ((P - m) * l) / a;
  const S0 = m + l0;
  const S1 = m + a * l0;
  const C2 = (a * P) / Math.max(1e-5, P - S1);
  const CP = -C2 / P;

  const w0 = 1.0 - smoothstep(0.0, m, v);
  const w2 = step(m + l0, v);
  const w1 = 1.0 - w0 - w2;

  const T = m * Math.pow(v / m, c) + b;
  const L = m + a * (v - m);
  const S = P - (P - S1) * Math.exp(CP * (v - S0));
  return clamp01(T * w0 + L * w1 + S * w2);
}

/**
 * ACES Filmic（Narkowicz 近似）。
 */
export function evaluateAcesFilmChannel(x) {
  const v = Math.max(0, Number(x) || 0);
  return clamp01((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14));
}

/**
 * Lottes / AMD Tonemapper（保护高光色度并保留中间调对比）。
 */
export function evaluateLottesChannel(x) {
  const v = Math.max(0, Number(x) || 0);
  const a = 1.6;
  const d = 0.977;
  const hdrMax = 8.0;
  const midIn = 0.18;
  const midOut = 0.267;
  const b = (-Math.pow(midIn, a) + Math.pow(hdrMax, a) * midOut) / ((Math.pow(hdrMax, a * d) - Math.pow(midIn, a * d)) * midOut);
  const c = (Math.pow(hdrMax, a * d) * Math.pow(midIn, a) - Math.pow(hdrMax, a) * Math.pow(midIn, a * d) * midOut) / ((Math.pow(hdrMax, a * d) - Math.pow(midIn, a * d)) * midOut);
  const pa = Math.pow(v, a);
  return clamp01(pa / (Math.pow(v, a * d) * b + c));
}

/**
 * 生成 256×16 RGBA8 程序化 Strip LUT（用于 --no-commercial 零 404 兜底及 CPU/GPU 同源基线）。
 * 严格布局：16 张 16×16 蓝色切片横向拼接（width=256, height=16），CLAMP_TO_EDGE + LINEAR、无 Mip、AF=1。
 */
export function generateProceduralStripLut256x16(presetOrId = 'neutral') {
  const preset =
    typeof presetOrId === 'string'
      ? Object.values(COLOR_GRADING_LUT_PRESETS).find((p) => p.id === presetOrId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL
      : presetOrId || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
  const width = 256;
  const height = 16;
  const cubeSize = 16;
  const data = new Uint8Array(width * height * 4);
  const lift = preset.lift || [0, 0, 0];
  const gamma = preset.gamma || [1, 1, 1];
  const gain = preset.gain || [1, 1, 1];
  const sat = Number.isFinite(Number(preset.saturation)) ? Number(preset.saturation) : 1.0;
  const contrast = Number.isFinite(Number(preset.contrast)) ? Number(preset.contrast) : 1.0;

  for (let y = 0; y < height; y += 1) {
    const gIn = y / (cubeSize - 1);
    for (let bIdx = 0; bIdx < cubeSize; bIdx += 1) {
      const bIn = bIdx / (cubeSize - 1);
      for (let rIdx = 0; rIdx < cubeSize; rIdx += 1) {
        const rIn = rIdx / (cubeSize - 1);
        const x = bIdx * cubeSize + rIdx;

        // Lift -> Gamma -> Gain -> Contrast -> Saturation
        let r = clamp01(Math.pow(clamp01(rIn + lift[0]), 1.0 / Math.max(0.2, gamma[0])) * gain[0]);
        let g = clamp01(Math.pow(clamp01(gIn + lift[1]), 1.0 / Math.max(0.2, gamma[1])) * gain[1]);
        let b = clamp01(Math.pow(clamp01(bIn + lift[2]), 1.0 / Math.max(0.2, gamma[2])) * gain[2]);

        r = clamp01((r - 0.5) * contrast + 0.5);
        g = clamp01((g - 0.5) * contrast + 0.5);
        b = clamp01((b - 0.5) * contrast + 0.5);

        const luma = evaluateLumaRec709Cpu(r, g, b);
        r = clamp01(luma + (r - luma) * sat);
        g = clamp01(luma + (g - luma) * sat);
        b = clamp01(luma + (b - luma) * sat);

        const idx = (y * width + x) * 4;
        data[idx] = Math.round(r * 255);
        data[idx + 1] = Math.round(g * 255);
        data[idx + 2] = Math.round(b * 255);
        data[idx + 3] = 255;
      }
    }
  }

  return {
    id: preset.id,
    width,
    height,
    cubeSize,
    sampler: { ...COLOR_GRADING_LUT_SAMPLER_CONTRACT },
    data,
    byteLength: data.byteLength,
  };
}

/**
 * CPU 同源 256×16 3D Strip LUT 三线性采样（与 GLSL ftSampleStripLut256x16 精确一致）。
 */
export function evaluateStripLut256x16Rgb(rgb, lutBuffer, intensity = 1.0) {
  const rIn = clamp01(Number(rgb?.[0]) || 0);
  const gIn = clamp01(Number(rgb?.[1]) || 0);
  const bIn = clamp01(Number(rgb?.[2]) || 0);
  const data = lutBuffer?.data || lutBuffer;
  if (!data || data.length < 256 * 16 * 4) {
    return [Number(rIn.toFixed(5)), Number(gIn.toFixed(5)), Number(bIn.toFixed(5))];
  }

  const maxIdx = 15;
  const rPos = rIn * maxIdx;
  const gPos = gIn * maxIdx;
  const bPos = bIn * maxIdx;
  const r0 = Math.floor(rPos);
  const g0 = Math.floor(gPos);
  const b0 = Math.floor(bPos);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);
  const rf = rPos - r0;
  const gf = gPos - g0;
  const bf = bPos - b0;

  const sampleTexel = (ri, gi, bi) => {
    const x = bi * 16 + ri;
    const idx = (gi * 256 + x) * 4;
    return [data[idx] / 255, data[idx + 1] / 255, data[idx + 2] / 255];
  };

  const lerp3 = (a, b, t) => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];

  const c000 = sampleTexel(r0, g0, b0);
  const c100 = sampleTexel(r1, g0, b0);
  const c010 = sampleTexel(r0, g1, b0);
  const c110 = sampleTexel(r1, g1, b0);
  const c001 = sampleTexel(r0, g0, b1);
  const c101 = sampleTexel(r1, g0, b1);
  const c011 = sampleTexel(r0, g1, b1);
  const c111 = sampleTexel(r1, g1, b1);

  const c00 = lerp3(c000, c100, rf);
  const c10 = lerp3(c010, c110, rf);
  const c01 = lerp3(c001, c101, rf);
  const c11 = lerp3(c011, c111, rf);
  const c0 = lerp3(c00, c10, gf);
  const c1 = lerp3(c01, c11, gf);
  const graded = lerp3(c0, c1, bf);
  const w = clamp01(Number(intensity) ?? 1.0);
  return [
    Number((rIn + (graded[0] - rIn) * w).toFixed(5)),
    Number((gIn + (graded[1] - gIn) * w).toFixed(5)),
    Number((bIn + (graded[2] - bIn) * w).toFixed(5)),
  ];
}

/**
 * 解析/加载 SharedAssets 4 套 256×16 LUT，支持 --no-commercial 零 404 程序化兜底。
 */
export async function resolveColorGradingLutResource(
  presetId = 'steelbone_morning',
  { mode = 'default', baseUrl = '', fetcher = null } = {}
) {
  const preset =
    Object.values(COLOR_GRADING_LUT_PRESETS).find((p) => p.id === presetId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
  if (mode === 'no-commercial' || typeof fetcher !== 'function') {
    const proc = generateProceduralStripLut256x16(preset);
    return {
      presetId: preset.id,
      source: 'procedural_fallback',
      networkFetched: false,
      url: null,
      ...proc,
    };
  }
  const url = `${String(baseUrl || '').replace(/\/$/, '')}${preset.relativeUrl}`;
  try {
    const res = await fetcher(url);
    if (res && res.ok) {
      const ab = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : null;
      if (ab && ab.byteLength >= 80) {
        const p = parseKtx2HeaderAndMetadata(ab);
        const lv0 = p.levels[0];
        const src = new Uint8Array(ab);
        const raw = lv0 && lv0.byteOffset + lv0.byteLength <= src.byteLength ? src.subarray(lv0.byteOffset, lv0.byteOffset + lv0.byteLength) : new Uint8Array(0);
        const unp = unpackKtx2LevelPayload(raw, p, 256 * 16 * 4);
        if (unp.ok && p.pixelWidth === 256 && p.pixelHeight === 16 && unp.bytes.byteLength >= 16384) {
          return { presetId: preset.id, source: 'shared_assets_ktx2', networkFetched: true, url, ktx2ByteLength: ab.byteLength, width: 256, height: 16, data: new Uint8Array(unp.bytes.subarray(0, 16384)), byteLength: 16384 };
        }
      }
    }
  } catch {}
  const proc = generateProceduralStripLut256x16(preset);
  return {
    presetId: preset.id,
    source: 'procedural_fallback',
    networkFetched: false,
    url,
    ...proc,
  };
}

/**
 * CPU 同源 RGB 色调映射 + 可选 256×16 Strip LUT ColorGrading（显式护航 interiorMinAmbientFloor >= 0.26 室内保底可读亮度）。
 */
export function evaluateToneMapRgb(
  rgb,
  {
    operator = TONE_MAP_OPERATORS.GT_TONE,
    exposure = 1.06,
    warmthTint = [1, 1, 1],
    interiorMinAmbientFloor = INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
    isInterior = false,
    lutData = null,
    lutIntensity = 0.0,
  } = {}
) {
  const fn =
    operator === TONE_MAP_OPERATORS.ACES_FILM
      ? evaluateAcesFilmChannel
      : operator === TONE_MAP_OPERATORS.LOTTES
        ? evaluateLottesChannel
        : evaluateGtToneChannel;

  const exp = Math.max(0.1, Number(exposure) || 1.0);
  const guardedFloor = Math.max(INTERIOR_MIN_AMBIENT_FLOOR_GUARD, Number(interiorMinAmbientFloor) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD);
  const floorVal = isInterior ? guardedFloor * 0.5 : 0;

  const out = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const tint = Number.isFinite(Number(warmthTint?.[i])) ? Number(warmthTint[i]) : 1.0;
    const linear = Math.max(floorVal, Math.max(0, Number(rgb[i]) || 0) * exp * tint);
    out[i] = Number(fn(linear).toFixed(5));
  }
  if (lutData && lutIntensity > 1e-4) {
    const graded = evaluateStripLut256x16Rgb(out, lutData, lutIntensity);
    // 室内底光护航：LUT 调色绝不可把室内暗部压低于 interiorMinAmbientFloor 保护底线
    if (isInterior) {
      const minPost = fn(floorVal) * 0.92;
      return [
        Number(Math.max(minPost, graded[0]).toFixed(5)),
        Number(Math.max(minPost, graded[1]).toFixed(5)),
        Number(Math.max(minPost, graded[2]).toFixed(5)),
      ];
    }
    return graded;
  }
  return out;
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

/**
 * 创建运行期色调映射 + 零额外 Pass ColorGrading 256×16 LUT 平滑过渡控制器。
 */
export function createToneMappingController({
  initialPreset = TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN,
  initialLutPresetId = null,
  lutIntensity = 0.9,
  lutEnabled = true,
} = {}) {
  const clone = (p) => ({
    id: String(p?.id || 'custom'),
    operator: Object.values(TONE_MAP_OPERATORS).includes(p?.operator) ? p.operator : TONE_MAP_OPERATORS.GT_TONE,
    exposure: Number.isFinite(Number(p?.exposure)) ? Number(p.exposure) : 1.06,
    contrast: Number.isFinite(Number(p?.contrast)) ? Number(p.contrast) : 1.02,
    warmthTint: Array.isArray(p?.warmthTint) ? [...p.warmthTint] : [1, 1, 1],
    saturation: Number.isFinite(Number(p?.saturation)) ? Number(p.saturation) : 1.0,
    interiorMinAmbientFloor: Math.max(INTERIOR_MIN_AMBIENT_FLOOR_GUARD, Number(p?.interiorMinAmbientFloor) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD),
    lutPresetId: String(p?.lutPresetId || 'neutral'),
  });

  let current = clone(initialPreset);
  let startState = clone(current);
  let targetState = clone(current);
  let transitionDuration = 0;
  let transitionElapsed = 0;
  let transitioning = false;

  // 256×16 ColorGrading Strip LUT 平滑过渡状态（默认 0.4s，0 额外 Pass / 0 额外 RT）
  let activeLutId = String(initialLutPresetId || current.lutPresetId || 'steelbone_morning');
  let targetLutId = activeLutId;
  let lutBlend = 1.0;
  let lutTransitionDuration = 0;
  let lutTransitionElapsed = 0;
  let lutTransitioning = false;
  let activeLutIntensity = lutEnabled === false ? 0.0 : clamp01(Number(lutIntensity) ?? 0.9);
  const lutCache = new Map();

  function getOrBuildProceduralLut(presetId) {
    const key = String(presetId || 'neutral');
    if (!lutCache.has(key)) {
      lutCache.set(key, generateProceduralStripLut256x16(key));
    }
    return lutCache.get(key);
  }

  // 仅当启用 LUT 且强度 > 0 时按需构建，lutEnabled: false 或 lutIntensity === 0 严格 0 VRAM
  if (activeLutIntensity > 1e-4) {
    getOrBuildProceduralLut(activeLutId);
  }

  function resolvePreset(presetOrId) {
    if (typeof presetOrId === 'string') {
      const found = Object.values(TONE_MAP_PRESETS).find((p) => p.id === presetOrId);
      if (found) return clone(found);
    }
    return clone(presetOrId || current);
  }

  function transitionToPreset(presetOrId, durationSeconds = 0.6) {
    const next = resolvePreset(presetOrId);
    const dur = Math.max(0, Number(durationSeconds) || 0);
    if (next.lutPresetId && next.lutPresetId !== targetLutId) {
      transitionLutPreset(next.lutPresetId, Math.min(0.4, dur));
    }
    if (dur <= 1e-4) {
      current = next;
      startState = clone(next);
      targetState = clone(next);
      transitioning = false;
      transitionDuration = 0;
      transitionElapsed = 0;
      return getState();
    }
    startState = clone(current);
    targetState = next;
    transitionDuration = dur;
    transitionElapsed = 0;
    transitioning = true;
    return getState();
  }

  function transitionLutPreset(lutPresetId, durationSeconds = 0.4) {
    const found =
      Object.values(COLOR_GRADING_LUT_PRESETS).find((p) => p.id === lutPresetId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
    getOrBuildProceduralLut(found.id);
    const dur = Math.max(0, Number(durationSeconds) ?? 0.4);
    if (dur <= 1e-4 || found.id === activeLutId) {
      activeLutId = found.id;
      targetLutId = found.id;
      current.lutPresetId = found.id;
      lutBlend = 1.0;
      lutTransitionDuration = 0;
      lutTransitionElapsed = 0;
      lutTransitioning = false;
      return getState();
    }
    targetLutId = found.id;
    lutTransitionDuration = dur;
    lutTransitionElapsed = 0;
    lutBlend = 0.0;
    lutTransitioning = true;
    return getState();
  }

  function setLutIntensity(intensity) {
    activeLutIntensity = clamp01(Number(intensity) ?? activeLutIntensity);
    return activeLutIntensity;
  }

  function setOperator(op) {
    if (Object.values(TONE_MAP_OPERATORS).includes(op)) {
      current.operator = op;
      targetState.operator = op;
    }
    return current.operator;
  }

  function setInteriorMinAmbientFloor(floorVal) {
    const clamped = Math.max(INTERIOR_MIN_AMBIENT_FLOOR_GUARD, Number(floorVal) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD);
    current.interiorMinAmbientFloor = clamped;
    targetState.interiorMinAmbientFloor = clamped;
    return clamped;
  }

  function update(deltaSeconds = 1 / 60) {
    const dt = Math.max(0, Number(deltaSeconds) || 0);
    if (transitioning) {
      transitionElapsed = Math.min(transitionDuration, transitionElapsed + dt);
      const rawT = transitionDuration > 0 ? transitionElapsed / transitionDuration : 1;
      const t = rawT * rawT * (3 - 2 * rawT);

      current.exposure = Number((startState.exposure + (targetState.exposure - startState.exposure) * t).toFixed(5));
      current.contrast = Number((startState.contrast + (targetState.contrast - startState.contrast) * t).toFixed(5));
      current.saturation = Number((startState.saturation + (targetState.saturation - startState.saturation) * t).toFixed(5));
      current.interiorMinAmbientFloor = Number(
        Math.max(
          INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
          startState.interiorMinAmbientFloor + (targetState.interiorMinAmbientFloor - startState.interiorMinAmbientFloor) * t
        ).toFixed(5)
      );
      for (let i = 0; i < 3; i += 1) {
        current.warmthTint[i] = Number(
          (startState.warmthTint[i] + (targetState.warmthTint[i] - startState.warmthTint[i]) * t).toFixed(5)
        );
      }

      if (transitionElapsed >= transitionDuration) {
        current.id = targetState.id;
        current.operator = targetState.operator;
        transitioning = false;
      }
    }

    if (lutTransitioning) {
      lutTransitionElapsed = Math.min(lutTransitionDuration, lutTransitionElapsed + dt);
      const rawL = lutTransitionDuration > 0 ? lutTransitionElapsed / lutTransitionDuration : 1;
      lutBlend = Number((rawL * rawL * (3 - 2 * rawL)).toFixed(4));
      if (lutTransitionElapsed >= lutTransitionDuration) {
        activeLutId = targetLutId;
        current.lutPresetId = targetLutId;
        lutBlend = 1.0;
        lutTransitioning = false;
      }
    }

    return getState();
  }

  function getState() {
    return {
      ...current,
      warmthTint: [...current.warmthTint],
      transitioning,
      transitionProgress: transitionDuration > 0 ? Number((transitionElapsed / transitionDuration).toFixed(4)) : 1,
      colorGrading: {
        mergedIntoToneMappingPass: true,
        extraPasses: 0,
        extraRenderTargets: 0,
        lutEnabled: activeLutIntensity > 1e-4,
        lutMemoryBytes: Array.from(lutCache.values()).reduce((sum, item) => sum + (item?.byteLength || 0), 0),
        activeLutId,
        targetLutId,
        lutBlend,
        lutTransitioning,
        lutIntensity: activeLutIntensity,
        sampler: { ...COLOR_GRADING_LUT_SAMPLER_CONTRACT },
      },
    };
  }

  function evaluateWithActiveLut(rgb, extra = {}) {
    const useLut = extra.applyLut !== false && activeLutIntensity > 1e-4;
    if (!useLut) {
      return evaluateToneMapRgb(rgb, {
        operator: current.operator,
        exposure: current.exposure,
        warmthTint: current.warmthTint,
        interiorMinAmbientFloor: current.interiorMinAmbientFloor,
        ...extra,
      });
    }
    const lutA = getOrBuildProceduralLut(activeLutId);
    const colA = evaluateToneMapRgb(rgb, {
      operator: current.operator,
      exposure: current.exposure,
      warmthTint: current.warmthTint,
      interiorMinAmbientFloor: current.interiorMinAmbientFloor,
      lutData: lutA,
      lutIntensity: activeLutIntensity,
      ...extra,
    });
    if (!lutTransitioning || activeLutId === targetLutId) return colA;
    const lutB = getOrBuildProceduralLut(targetLutId);
    const colB = evaluateToneMapRgb(rgb, {
      operator: current.operator,
      exposure: current.exposure,
      warmthTint: current.warmthTint,
      interiorMinAmbientFloor: current.interiorMinAmbientFloor,
      lutData: lutB,
      lutIntensity: activeLutIntensity,
      ...extra,
    });
    return [
      Number((colA[0] + (colB[0] - colA[0]) * lutBlend).toFixed(5)),
      Number((colA[1] + (colB[1] - colA[1]) * lutBlend).toFixed(5)),
      Number((colA[2] + (colB[2] - colA[2]) * lutBlend).toFixed(5)),
    ];
  }

  return {
    transitionToPreset,
    transitionLutPreset,
    setLutIntensity,
    setOperator,
    setInteriorMinAmbientFloor,
    getActiveLutData: () => getOrBuildProceduralLut(activeLutId),
    getTargetLutData: () => getOrBuildProceduralLut(targetLutId),
    resolveLutResource: (presetId, opts) => resolveColorGradingLutResource(presetId || activeLutId, opts),
    update,
    evaluateRgb: evaluateWithActiveLut,
    getState,
    clampDrsUv,
    computeDrsSubrectLayout,
    shaders: {
      glsl300: `${GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET}\n${GLSL300_TONEMAPPING_SNIPPET}`,
      wgsl: WGSL_TONEMAPPING_SNIPPET,
    },
  };
}

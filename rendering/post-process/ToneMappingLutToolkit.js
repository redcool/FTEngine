// ToneMappingLutToolkit.js — 256×16 3D Strip LUT 预设、程序化生成、KTX2 实时解包与 CPU 同源评估工具（L2 · <=260L）。
// 单一职责：承接 ColorGrading LUT 资产解析（含 --no-commercial 零 404 程序化兜底）与 CPU 三线性采样，供 ToneMapping 调度器按需调用。

import { evaluateLumaRec709Cpu } from '../common/ShaderLibTools.js';
import { parseKtx2HeaderAndMetadata } from '../pbr/Ktx2RuntimeTranscoder.js';
import { unpackKtx2LevelPayload } from '../pbr/Ktx2ZlibInflateUnit.js';
import {
  INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
  TONE_MAP_OPERATORS,
  clampUnitScalar,
  evaluateAcesFilmChannel,
  evaluateGtToneChannel,
  evaluateLottesChannel,
} from './ToneMappingOperatorsAndShaders.js';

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

/**
 * 生成 256×16 RGBA8 程序化 Strip LUT（用于 --no-commercial 零 404 兜底及 CPU/GPU 同源基线）。
 * 严格布局：16 张 16×16 蓝色切片横向拼接（width=256, height=16），CLAMP_TO_EDGE + LINEAR、无 Mip、AF=1。
 */
export function generateProceduralStripLut256x16(presetOrId = 'neutral') {
  const preset =
    typeof presetOrId === 'string'
      ? Object.values(COLOR_GRADING_LUT_PRESETS).find((item) => item.id === presetOrId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL
      : presetOrId || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
  const width = 256;
  const height = 16;
  const cubeSize = 16;
  const data = new Uint8Array(width * height * 4);
  const lift = preset.lift || [0, 0, 0];
  const gamma = preset.gamma || [1, 1, 1];
  const gain = preset.gain || [1, 1, 1];
  const saturation = Number.isFinite(Number(preset.saturation)) ? Number(preset.saturation) : 1.0;
  const contrast = Number.isFinite(Number(preset.contrast)) ? Number(preset.contrast) : 1.0;

  for (let row = 0; row < height; row += 1) {
    const greenIn = row / (cubeSize - 1);
    for (let blueIndex = 0; blueIndex < cubeSize; blueIndex += 1) {
      const blueIn = blueIndex / (cubeSize - 1);
      for (let redIndex = 0; redIndex < cubeSize; redIndex += 1) {
        const redIn = redIndex / (cubeSize - 1);
        const col = blueIndex * cubeSize + redIndex;

        // 按 Lift -> Gamma -> Gain -> Contrast -> Saturation 顺序烘焙颜色立方体
        let red = clampUnitScalar(Math.pow(clampUnitScalar(redIn + lift[0]), 1.0 / Math.max(0.2, gamma[0])) * gain[0]);
        let green = clampUnitScalar(Math.pow(clampUnitScalar(greenIn + lift[1]), 1.0 / Math.max(0.2, gamma[1])) * gain[1]);
        let blue = clampUnitScalar(Math.pow(clampUnitScalar(blueIn + lift[2]), 1.0 / Math.max(0.2, gamma[2])) * gain[2]);

        red = clampUnitScalar((red - 0.5) * contrast + 0.5);
        green = clampUnitScalar((green - 0.5) * contrast + 0.5);
        blue = clampUnitScalar((blue - 0.5) * contrast + 0.5);

        const luma = evaluateLumaRec709Cpu(red, green, blue);
        red = clampUnitScalar(luma + (red - luma) * saturation);
        green = clampUnitScalar(luma + (green - luma) * saturation);
        blue = clampUnitScalar(luma + (blue - luma) * saturation);

        const offset = (row * width + col) * 4;
        data[offset] = Math.round(red * 255);
        data[offset + 1] = Math.round(green * 255);
        data[offset + 2] = Math.round(blue * 255);
        data[offset + 3] = 255;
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
  const redIn = clampUnitScalar(Number(rgb?.[0]) || 0);
  const greenIn = clampUnitScalar(Number(rgb?.[1]) || 0);
  const blueIn = clampUnitScalar(Number(rgb?.[2]) || 0);
  const data = lutBuffer?.data || lutBuffer;
  if (!data || data.length < 256 * 16 * 4) {
    return [Number(redIn.toFixed(5)), Number(greenIn.toFixed(5)), Number(blueIn.toFixed(5))];
  }

  const maxIndex = 15;
  const redPos = redIn * maxIndex;
  const greenPos = greenIn * maxIndex;
  const bluePos = blueIn * maxIndex;
  const r0 = Math.floor(redPos);
  const g0 = Math.floor(greenPos);
  const b0 = Math.floor(bluePos);
  const r1 = Math.min(maxIndex, r0 + 1);
  const g1 = Math.min(maxIndex, g0 + 1);
  const b1 = Math.min(maxIndex, b0 + 1);
  const redFrac = redPos - r0;
  const greenFrac = greenPos - g0;
  const blueFrac = bluePos - b0;

  const sampleTexel = (ri, gi, bi) => {
    const offset = (gi * 256 + bi * 16 + ri) * 4;
    return [data[offset] / 255, data[offset + 1] / 255, data[offset + 2] / 255];
  };
  const lerpRgb = (a, b, factor) => [
    a[0] + (b[0] - a[0]) * factor,
    a[1] + (b[1] - a[1]) * factor,
    a[2] + (b[2] - a[2]) * factor,
  ];

  const c00 = lerpRgb(sampleTexel(r0, g0, b0), sampleTexel(r1, g0, b0), redFrac);
  const c10 = lerpRgb(sampleTexel(r0, g1, b0), sampleTexel(r1, g1, b0), redFrac);
  const c01 = lerpRgb(sampleTexel(r0, g0, b1), sampleTexel(r1, g0, b1), redFrac);
  const c11 = lerpRgb(sampleTexel(r0, g1, b1), sampleTexel(r1, g1, b1), redFrac);
  const graded = lerpRgb(lerpRgb(c00, c10, greenFrac), lerpRgb(c01, c11, greenFrac), blueFrac);
  const parsedIntensity = Number(intensity);
  const weight = Number.isFinite(parsedIntensity) ? clampUnitScalar(parsedIntensity) : 1.0;

  return [
    Number((redIn + (graded[0] - redIn) * weight).toFixed(5)),
    Number((greenIn + (graded[1] - greenIn) * weight).toFixed(5)),
    Number((blueIn + (graded[2] - blueIn) * weight).toFixed(5)),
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
    Object.values(COLOR_GRADING_LUT_PRESETS).find((item) => item.id === presetId) || COLOR_GRADING_LUT_PRESETS.NEUTRAL;
  if (mode === 'no-commercial' || typeof fetcher !== 'function') {
    const procedural = generateProceduralStripLut256x16(preset);
    return { presetId: preset.id, source: 'procedural_fallback', networkFetched: false, url: null, ...procedural };
  }
  const url = `${String(baseUrl || '').replace(/\/$/, '')}${preset.relativeUrl}`;
  let lastFetchError = null;
  try {
    const response = await fetcher(url);
    if (response && response.ok) {
      const arrayBuffer = typeof response.arrayBuffer === 'function' ? await response.arrayBuffer() : null;
      if (arrayBuffer && arrayBuffer.byteLength >= 80) {
        const parsed = parseKtx2HeaderAndMetadata(arrayBuffer);
        const level0 = parsed.levels[0];
        const sourceBytes = new Uint8Array(arrayBuffer);
        const rawLevel =
          level0 && level0.byteOffset + level0.byteLength <= sourceBytes.byteLength
            ? sourceBytes.subarray(level0.byteOffset, level0.byteOffset + level0.byteLength)
            : new Uint8Array(0);
        const unpacked = unpackKtx2LevelPayload(rawLevel, parsed, 256 * 16 * 4);
        if (unpacked.ok && parsed.pixelWidth === 256 && parsed.pixelHeight === 16 && unpacked.bytes.byteLength >= 16384) {
          return {
            presetId: preset.id,
            source: 'shared_assets_ktx2',
            networkFetched: true,
            url,
            ktx2ByteLength: arrayBuffer.byteLength,
            width: 256,
            height: 16,
            data: new Uint8Array(unpacked.bytes.subarray(0, 16384)),
            byteLength: 16384,
          };
        }
      }
    }
  } catch (fetchError) {
    // 资产服离线或 KTX2 载荷损坏时记录异常并无缝降级为程序化 Strip LUT，避免阻断渲染
    lastFetchError = fetchError;
  }
  const procedural = generateProceduralStripLut256x16(preset);
  return {
    presetId: preset.id,
    source: 'procedural_fallback',
    networkFetched: false,
    url,
    fallbackReason: lastFetchError ? String(lastFetchError.message || lastFetchError) : null,
    ...procedural,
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
  const channelMapper =
    operator === TONE_MAP_OPERATORS.ACES_FILM
      ? evaluateAcesFilmChannel
      : operator === TONE_MAP_OPERATORS.LOTTES
        ? evaluateLottesChannel
        : evaluateGtToneChannel;

  const safeExposure = Math.max(0.1, Number(exposure) || 1.0);
  const guardedFloor = Math.max(
    INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
    Number(interiorMinAmbientFloor) || INTERIOR_MIN_AMBIENT_FLOOR_GUARD
  );
  const floorValue = isInterior ? guardedFloor * 0.5 : 0;

  const mappedRgb = [0, 0, 0];
  for (let channel = 0; channel < 3; channel += 1) {
    const tint = Number.isFinite(Number(warmthTint?.[channel])) ? Number(warmthTint[channel]) : 1.0;
    const linear = Math.max(floorValue, Math.max(0, Number(rgb[channel]) || 0) * safeExposure * tint);
    mappedRgb[channel] = Number(channelMapper(linear).toFixed(5));
  }
  if (lutData && lutIntensity > 1e-4) {
    const graded = evaluateStripLut256x16Rgb(mappedRgb, lutData, lutIntensity);
    // 室内底光护航：LUT 调色绝不可把室内暗部压低于 interiorMinAmbientFloor 保护底线
    if (isInterior) {
      const minPostValue = channelMapper(floorValue) * 0.92;
      return [
        Number(Math.max(minPostValue, graded[0]).toFixed(5)),
        Number(Math.max(minPostValue, graded[1]).toFixed(5)),
        Number(Math.max(minPostValue, graded[2]).toFixed(5)),
      ];
    }
    return graded;
  }
  return mappedRgb;
}

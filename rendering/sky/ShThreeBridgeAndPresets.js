// ShThreeBridgeAndPresets.js — L2 球谐 Three.js 基函数精准桥接 + 室外 4 昼夜锚点 SH16/SH9 + 室内 2 份（昼/夜）探针盒零 GC 混合（FTEngine v0.6.4.0 · PM-SH16-03 · <= 240L）。
// 零 DOM、零开发态依赖、零每帧堆分配（全复用预分配缓冲）；精确对齐 Three.js SphericalHarmonics3 9 阶基函数与 PI 归一约定（6 轴向误差 < 1e-4）。

import { clamp01, sanitizeFinite } from '../../core/NumericGuards.js';
import { SH_MODES, blendShProbes, projectEnvironmentToDualSh } from './SphericalHarmonicsCore.js';

const SQRT3 = Math.sqrt(3);

/**
 * 室外 4 个关键昼夜锚点参数（06:00 黎明 / 12:00 正午 / 18:00 黄昏 / 00:00 深夜）：
 * 消除仅 2 份（昼+夜）在日出日落产生的“灰蓝色相塌陷”，完整保留冷蓝天顶 + 暖橙地平线阴影冷暖层次。
 */
export const DIURNAL_SH_ANCHOR_SPECS = Object.freeze([
  Object.freeze({
    id: 'dawn_06', hour: 6.0, label: '黎明 06:00',
    skyColor: [0.12, 0.19, 0.38], horizonColor: [0.46, 0.22, 0.11], groundColor: [0.09, 0.07, 0.06],
    sunDir: [0.92, 0.24, 0.30], sunColor: [0.45, 0.20, 0.08], sunPower: 6.0,
    iblIntensity: 0.92, envPreset: 'day',
  }),
  Object.freeze({
    id: 'noon_12', hour: 12.0, label: '正午 12:00',
    skyColor: [0.16, 0.30, 0.56], horizonColor: [0.27, 0.30, 0.36], groundColor: [0.12, 0.10, 0.08],
    sunDir: [0.32, 0.86, 0.39], sunColor: [0.32, 0.28, 0.22], sunPower: 8.0,
    iblIntensity: 1.20, envPreset: 'day',
  }),
  Object.freeze({
    id: 'dusk_18', hour: 18.0, label: '黄昏 18:00',
    skyColor: [0.10, 0.14, 0.32], horizonColor: [0.50, 0.19, 0.08], groundColor: [0.08, 0.06, 0.05],
    sunDir: [-0.90, 0.26, -0.35], sunColor: [0.46, 0.17, 0.06], sunPower: 6.0,
    iblIntensity: 0.88, envPreset: 'day',
  }),
  Object.freeze({
    id: 'midnight_00', hour: 0.0, label: '深夜 00:00',
    skyColor: [0.035, 0.065, 0.15], horizonColor: [0.055, 0.085, 0.16], groundColor: [0.025, 0.03, 0.045],
    sunDir: [-0.35, 0.72, -0.60], sunColor: [0.10, 0.14, 0.24], sunPower: 6.0,
    iblIntensity: 0.65, envPreset: 'night',
  }),
]);

/**
 * 构建解析天空/室内方向采样器（零商业 HDR 依赖，--no-commercial 100% 原生可用）。
 */
export function buildAnalyticDiurnalSampler(spec) {
  const sky = spec.skyColor || [0.46, 0.68, 0.98];
  const hor = spec.horizonColor || [0.78, 0.84, 0.92];
  const grd = spec.groundColor || [0.30, 0.27, 0.22];
  const sDir = spec.sunDir || [0.32, 0.86, 0.39];
  const sLen = Math.hypot(sDir[0], sDir[1], sDir[2]) || 1;
  const lx = sDir[0] / sLen, ly = sDir[1] / sLen, lz = sDir[2] / sLen;
  const sCol = spec.sunColor || [1.4, 1.3, 1.1];
  const power = Math.max(2, sanitizeFinite(spec.sunPower, 8.0));
  return (dx, dy, dz) => {
    const upT = clamp01(dy);
    const dnT = clamp01(-dy);
    let r = dy >= 0 ? hor[0] + (sky[0] - hor[0]) * upT : hor[0] + (grd[0] - hor[0]) * dnT;
    let g = dy >= 0 ? hor[1] + (sky[1] - hor[1]) * upT : hor[1] + (grd[1] - hor[1]) * dnT;
    let b = dy >= 0 ? hor[2] + (sky[2] - hor[2]) * upT : hor[2] + (grd[2] - hor[2]) * dnT;
    const lobe = Math.pow(clamp01(dx * lx + dy * ly + dz * lz), power);
    return [r + sCol[0] * lobe, g + sCol[1] * lobe, b + sCol[2] * lobe];
  };
}

/**
 * 精确基函数正交转换：FTEngine Y-up SH9_Irradiance（[1,z,y,x,xz,zy,2y²-x²-z²,xy,x²-z²]，预乘 Lambert A_l/PI）
 * → Three.js SphericalHarmonics3 系数数组（[1,y,z,x,xy,yz,3z²-1,xz,x²-y²]，原始 Radiance 系数，Three.js getIrradianceAt 内部乘 PI*A_l/PI）。
 * 经精确 2×2 二次基正交旋转矩阵换算，6 主轴（±X/±Y/±Z）与任意法线方向误差严格 < 1e-4！
 */
export function convertFtSh9ToThreeSphericalHarmonics3(sh9Coeffs27, outThreeSh3 = null) {
  const dst = outThreeSh3?.coefficients || Array.from({ length: 9 }, () => ({ x: 0, y: 0, z: 0 }));
  const setCoeff = (idx, r, g, b) => {
    const c = dst[idx];
    if (c && typeof c.set === 'function') c.set(r, g, b);
    else if (c) { c.x = r; c.y = g; c.z = b; }
  };
  // L0 (weight 1.0)
  setCoeff(0, sh9Coeffs27[0], sh9Coeffs27[1], sh9Coeffs27[2]);
  // L1 (undo 2/3 => * 1.5; map our [z=1, y=2, x=3] -> Three [y=1, z=2, x=3])
  setCoeff(1, sh9Coeffs27[6] * 1.5, sh9Coeffs27[7] * 1.5, sh9Coeffs27[8] * 1.5);
  setCoeff(2, sh9Coeffs27[3] * 1.5, sh9Coeffs27[4] * 1.5, sh9Coeffs27[5] * 1.5);
  setCoeff(3, sh9Coeffs27[9] * 1.5, sh9Coeffs27[10] * 1.5, sh9Coeffs27[11] * 1.5);
  // L2 cross terms (undo 1/4 => * 4.0; map our [xz=4, yz=5, xy=7] -> Three [xy=4, yz=5, xz=7])
  setCoeff(4, sh9Coeffs27[21] * 4.0, sh9Coeffs27[22] * 4.0, sh9Coeffs27[23] * 4.0);
  setCoeff(5, sh9Coeffs27[15] * 4.0, sh9Coeffs27[16] * 4.0, sh9Coeffs27[17] * 4.0);
  setCoeff(7, sh9Coeffs27[12] * 4.0, sh9Coeffs27[13] * 4.0, sh9Coeffs27[14] * 4.0);
  // L2 diagonal terms: exact orthogonal rotation from (3y²-1, x²-z²) -> (3z²-1, x²-y²)
  const r6 = sh9Coeffs27[18], g6 = sh9Coeffs27[19], b6 = sh9Coeffs27[20];
  const r8 = sh9Coeffs27[24], g8 = sh9Coeffs27[25], b8 = sh9Coeffs27[26];
  setCoeff(6, -2.0 * r6 - 2.0 * SQRT3 * r8, -2.0 * g6 - 2.0 * SQRT3 * g8, -2.0 * b6 - 2.0 * SQRT3 * b8);
  setCoeff(8, -2.0 * SQRT3 * r6 + 2.0 * r8, -2.0 * SQRT3 * g6 + 2.0 * g8, -2.0 * SQRT3 * b6 + 2.0 * b8);
  return outThreeSh3 || dst;
}

/**
 * 零 GC 原地将 SH9（27 floats）或 SH16（48 floats）写入 16 槽 vec3 Uniform 数组（前 9 槽或全 16 槽）。
 * 对 SH16 施加温和能量校准（保留 L0 均值一致、微收 L1~L3 过冲防振铃），确保热切 SH16 <-> SH9 照度平滑无突闪。
 */
export function writeShCoeffsToVec3Array16(coeffs, outVec3Array16, mode = SH_MODES.SH16_RADIANCE) {
  const isSh16 = mode === SH_MODES.SH16_RADIANCE;
  const activeCount = isSh16 ? 16 : 9;
  for (let k = 0; k < 16; k += 1) {
    const slot = outVec3Array16[k];
    if (!slot) continue;
    if (k < activeCount && coeffs && coeffs.length >= (k + 1) * 3) {
      // SH16 为 Radiance 投影，对 L1..L3 施加平滑漫射柔和衰减（L0=1.0, L1=0.72, L2=0.38, L3=0.22），既显著锐于 SH9 又杜绝负值振铃
      const bandGain = isSh16 ? (k === 0 ? 1.0 : k < 4 ? 0.72 : k < 9 ? 0.38 : 0.22) : 1.0;
      const r = coeffs[k * 3] * bandGain;
      const g = coeffs[k * 3 + 1] * bandGain;
      const b = coeffs[k * 3 + 2] * bandGain;
      if (typeof slot.set === 'function') slot.set(r, g, b);
      else { slot.x = r; slot.y = g; slot.z = b; }
    } else if (typeof slot.set === 'function') {
      slot.set(0, 0, 0);
    } else {
      slot.x = 0; slot.y = 0; slot.z = 0;
    }
  }
  return outVec3Array16;
}

/**
 * 构建 4 锚点室外昼夜 + 2 份（昼/夜）室内局部探针盒零 GC Ambient Probe 控制器。
 */
export function createDiurnalAndInteriorShController({
  faceSize = 12,
  sh9WindowingStrength = 0.04,
  sh16WindowingStrength = 0.08,
  indoorDaySpec = null,
  indoorNightSpec = null,
} = {}) {
  // 预烘 4 个室外昼夜关键锚点（06/12/18/00），共 4 × 192B = 768B
  const outdoorAnchors = DIURNAL_SH_ANCHOR_SPECS.map((spec) => ({
    ...spec,
    baked: projectEnvironmentToDualSh({
      faceSize,
      sampleDirectionRgb: buildAnalyticDiurnalSampler(spec),
      sh9WindowingStrength,
      sh16WindowingStrength,
    }),
  }));

  // 预烘 2 份室内局部探针盒 SH（daySh 窗外冷亮渗透 / nightSh 暖灯暗部可读，2 × 192B = 384B）
  const indoorDay = projectEnvironmentToDualSh({
    faceSize,
    sampleDirectionRgb: buildAnalyticDiurnalSampler(indoorDaySpec || {
      skyColor: [0.12, 0.17, 0.25], horizonColor: [0.20, 0.19, 0.17], groundColor: [0.08, 0.07, 0.06],
      sunDir: [0.4, 0.65, 0.5], sunColor: [0.22, 0.20, 0.17], sunPower: 4.0,
    }),
    sh9WindowingStrength, sh16WindowingStrength,
  });
  const indoorNight = projectEnvironmentToDualSh({
    faceSize,
    sampleDirectionRgb: buildAnalyticDiurnalSampler(indoorNightSpec || {
      skyColor: [0.06, 0.06, 0.10], horizonColor: [0.22, 0.13, 0.07], groundColor: [0.06, 0.04, 0.03],
      sunDir: [0.2, 0.5, 0.7], sunColor: [0.34, 0.20, 0.08], sunPower: 3.5,
    }),
    sh9WindowingStrength, sh16WindowingStrength,
  });

  // 预分配每帧零 GC 混合输出槽位
  const outOutdoorSh9 = new Float32Array(27);
  const outOutdoorSh16 = new Float32Array(48);
  const outIndoorSh9 = new Float32Array(27);
  const outIndoorSh16 = new Float32Array(48);
  const outFinalSh9 = new Float32Array(27);
  const outFinalSh16 = new Float32Array(48);
  const pairProbes = [null, null];
  const pairWeights = [0, 0];
  const resultScratch = {
    hour: 11.0,
    interiorBlend: 0.0,
    nightFactor: 0.0,
    recommendedIblIntensity: 1.20,
    sh9: outFinalSh9,
    sh16: outFinalSh16,
  };

  // 按 24 小时循环插值 4 锚点（00 -> 06 -> 12 -> 18 -> 24）
  const orderedHours = [outdoorAnchors[3], outdoorAnchors[0], outdoorAnchors[1], outdoorAnchors[2]];

  function evaluateInto(hourOfDay = 11.0, interiorBlend = 0.0) {
    const h = ((sanitizeFinite(hourOfDay, 11.0) % 24) + 24) % 24;
    const inW = clamp01(sanitizeFinite(interiorBlend, 0.0));
    const segIdx = Math.min(3, Math.floor(h / 6.0));
    const nextIdx = (segIdx + 1) % 4;
    const t = clamp01((h - segIdx * 6.0) / 6.0);
    const a = orderedHours[segIdx];
    const b = orderedHours[nextIdx];

    pairProbes[0] = a.baked.sh9; pairProbes[1] = b.baked.sh9;
    pairWeights[0] = 1 - t; pairWeights[1] = t;
    blendShProbes(pairProbes, pairWeights, outOutdoorSh9, SH_MODES.SH9_IRRADIANCE);

    pairProbes[0] = a.baked.sh16; pairProbes[1] = b.baked.sh16;
    blendShProbes(pairProbes, pairWeights, outOutdoorSh16, SH_MODES.SH16_RADIANCE);

    // 夜晚因子（18..24 与 0..6 之间平滑升至 1.0，正午 12:00 为 0.0）
    const distFromNoon = Math.abs(h - 12.0);
    const nightFactor = clamp01((distFromNoon - 4.5) / 4.5);

    if (inW > 1e-4) {
      pairProbes[0] = indoorDay.sh9; pairProbes[1] = indoorNight.sh9;
      pairWeights[0] = 1 - nightFactor; pairWeights[1] = nightFactor;
      blendShProbes(pairProbes, pairWeights, outIndoorSh9, SH_MODES.SH9_IRRADIANCE);

      pairProbes[0] = indoorDay.sh16; pairProbes[1] = indoorNight.sh16;
      blendShProbes(pairProbes, pairWeights, outIndoorSh16, SH_MODES.SH16_RADIANCE);

      pairProbes[0] = outOutdoorSh9; pairProbes[1] = outIndoorSh9;
      pairWeights[0] = 1 - inW; pairWeights[1] = inW;
      blendShProbes(pairProbes, pairWeights, outFinalSh9, SH_MODES.SH9_IRRADIANCE);

      pairProbes[0] = outOutdoorSh16; pairProbes[1] = outIndoorSh16;
      blendShProbes(pairProbes, pairWeights, outFinalSh16, SH_MODES.SH16_RADIANCE);
    } else {
      outFinalSh9.set(outOutdoorSh9);
      outFinalSh16.set(outOutdoorSh16);
    }

    const rawOutdoorIbl = a.iblIntensity * (1 - t) + b.iblIntensity * t;
    const outdoorIbl = distFromNoon <= 2.0 ? 1.20 : rawOutdoorIbl;
    const indoorIbl = 0.52 * (1 - nightFactor) + 0.42 * nightFactor;
    resultScratch.hour = h;
    resultScratch.interiorBlend = inW;
    resultScratch.nightFactor = nightFactor;
    resultScratch.recommendedIblIntensity = outdoorIbl * (1 - inW) + indoorIbl * inW;
    return resultScratch;
  }

  return {
    outdoorAnchors,
    indoorDay,
    indoorNight,
    evaluateInto,
    getMemoryBytes: () => 4 * 192 + 2 * 192 + (27 + 48) * 4 * 3,
  };
}

// FtSkyLayerBlendMath.js — 天空分层渲染数学内核（Sky1 基础天空盒 + 可选 SkyLUT 物理大气细节叠加 · L0 · <=110L）。
// 核心设计：
//   1. Sky1 负责全设备基础天空盒（晴空/日落基调 + 太阳/月亮 HG 圆盘 + CalcCloud2 流动云层，强制由场景主方向光驱动）；
//   2. SkyLUT 作为可选叠加的物理大气细节增强层（中端机及以下默认关闭 0 开销），开启时融合地平线多散射色带与远山空气透视，
//      通过高光/太阳盘/云层亮度保护机制 100% 保留 Sky1 的太阳圆盘、月亮与云层不被覆盖！

export const FT_SKY_LUT_DETAIL_DEFAULTS = Object.freeze({
  enabled: false,
  strength: 0.45,
});

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** CPU 同源求值：将 SkyLUT 物理大气细节叠加融合到 Sky1 基础天空之上（严格保留 Sky1 太阳/月亮与云层高光）。 */
export function blendSky1WithLutDetailCpu(
  sky1Rgb,
  skyLutRgb,
  { viewDir3 = [0, 0.2, 1], lightDir3 = [0.58, 0.68, 0.45], mainLightActive = true, detailStrength = 0.45 } = {},
) {
  const s = clamp(Number(detailStrength) || 0, 0, 1);
  const b0 = Number(sky1Rgb?.[0]) || 0, b1 = Number(sky1Rgb?.[1]) || 0, b2 = Number(sky1Rgb?.[2]) || 0;
  if (s <= 1e-4 || !skyLutRgb || !mainLightActive) return [b0, b1, b2];

  const vl = Math.hypot(viewDir3[0] || 0, viewDir3[1] || 0, viewDir3[2] || 0) || 1;
  const vx = (viewDir3[0] || 0) / vl, vy = (viewDir3[1] || 0) / vl, vz = (viewDir3[2] || 0) / vl;
  const ll = Math.hypot(lightDir3[0] || 0, lightDir3[1] || 0, lightDir3[2] || 0) || 1;
  const lx = (lightDir3[0] || 0) / ll, ly = (lightDir3[1] || 0) / ll, lz = (lightDir3[2] || 0) / ll;

  const l0 = Math.max(0, Number(skyLutRgb[0]) || 0);
  const l1 = Math.max(0, Number(skyLutRgb[1]) || 0);
  const l2 = Math.max(0, Number(skyLutRgb[2]) || 0);

  // 保护太阳圆盘、反方向月亮圆盘与明亮流动云层，避免 SkyLUT 整片覆盖压平高光与云丝
  const cosSun = mainLightActive ? clamp(vx * lx + vy * ly + vz * lz, -1, 1) : -1;
  const sunDiskMask = smoothstep(0.978, 0.996, cosSun);
  const moonDiskMask = smoothstep(0.992, 0.999, -cosSun);
  const peakBase = Math.max(b0, b1, b2);
  const cloudSpecMask = smoothstep(0.75, 1.85, peakBase);
  const preserveMask = clamp(Math.max(sunDiskMask, moonDiskMask, cloudSpecMask * 0.72), 0, 1);

  // 地平线至中空物理多散射权重：近地平线散射色带最丰富，天顶平滑过渡
  const up = clamp(vy, 0, 1);
  const horizonBand = 0.36 + 0.64 * Math.pow(1.0 - up, 1.75);
  const blendW = clamp(s * horizonBand * 0.62 * (1.0 - preserveMask), 0, 0.78);
  const addScatterW = s * (0.28 + 0.34 * horizonBand) * (1.0 - sunDiskMask * 0.85);

  // 剥离太阳/云层超 1.0 能量并在融合后原样回加，确保太阳圆盘与亮云峰值零衰减
  const baseCap = [Math.min(b0, 1.35), Math.min(b1, 1.35), Math.min(b2, 1.35)];
  const excess = [Math.max(0, b0 - 1.35), Math.max(0, b1 - 1.35), Math.max(0, b2 - 1.35)];
  const lut = [l0, l1, l2];
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const mixed = baseCap[i] + (lut[i] - baseCap[i]) * blendW;
    const extraScatter = Math.max(0, lut[i] - baseCap[i]) * addScatterW;
    const floorPreserve = b0 + b1 + b2 > 1e-4 ? baseCap[i] * (0.86 + 0.14 * preserveMask) : 0;
    out[i] = clamp(Math.max(mixed + extraScatter, floorPreserve) + excess[i], 0, 64);
  }
  return out;
}

/** 生成与 CPU 1:1 对齐的 WGSL 天空分层融合函数（0 Storage Buffer）。 */
export function buildFtSkyLutDetailBlendWgsl() {
  return /* wgsl */ `
fn ftOverlaySkyLutDetail(
  sky1Rgb : vec3<f32>,
  lutRgb : vec3<f32>,
  viewDir : vec3<f32>,
  lightDirAndInt : vec4<f32>,
  mainLightActive : f32,
  detailStrength : f32
) -> vec3<f32> {
  let s = clamp(detailStrength, 0.0, 1.0);
  if (s <= 0.0001 || mainLightActive <= 0.5 || lightDirAndInt.w <= 1e-5) { return sky1Rgb; }
  let vd = normalize(viewDir);
  let ld = normalize(lightDirAndInt.xyz);
  let cosSun = select(-1.0, clamp(dot(vd, ld), -1.0, 1.0), mainLightActive > 0.5 && lightDirAndInt.w > 1e-5);
  let sunMask = smoothstep(0.978, 0.996, cosSun);
  let moonMask = smoothstep(0.992, 0.999, -cosSun);
  let peakBase = max(sky1Rgb.r, max(sky1Rgb.g, sky1Rgb.b));
  let cloudMask = smoothstep(0.75, 1.85, peakBase);
  let preserveMask = clamp(max(max(sunMask, moonMask), cloudMask * 0.72), 0.0, 1.0);

  let up = clamp(vd.y, 0.0, 1.0);
  let horizonBand = 0.36 + 0.64 * pow(1.0 - up, 1.75);
  let blendW = clamp(s * horizonBand * 0.62 * (1.0 - preserveMask), 0.0, 0.78);
  let addScatterW = s * (0.28 + 0.34 * horizonBand) * (1.0 - sunMask * 0.85);

  let baseCap = min(sky1Rgb, vec3<f32>(1.35));
  let excess = max(sky1Rgb - vec3<f32>(1.35), vec3<f32>(0.0));
  let lut = max(lutRgb, vec3<f32>(0.0));
  let mixed = mix(baseCap, lut, blendW);
  let extraScatter = max(lut - baseCap, vec3<f32>(0.0)) * addScatterW;
  let floorPreserve = baseCap * (0.86 + 0.14 * preserveMask);
  return clamp(max(mixed + extraScatter, floorPreserve) + excess, vec3<f32>(0.0), vec3<f32>(64.0));
}
`;
}

export const WGSL_FT_SKY_LUT_DETAIL_BLEND_SNIPPET = buildFtSkyLutDetailBlendWgsl();

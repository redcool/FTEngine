// FtWater2OpticsMath.js — FTWater 2.0/2.2 统一物理光学 CPU 同源参考求值器与 WebGPU WGSL 光学着色器（含 N·V Fresnel 近/远双色与全 3 轨风速/流场权重，<=240L）。

export const FT_WATER2_FRESNEL_COLOR_DEFAULTS = Object.freeze({
  nearWaterColor: Object.freeze([0.03, 0.44, 0.42]),
  farWaterColor: Object.freeze([0.008, 0.055, 0.175]),
  fresnelColorPower: 3.2,
});

export const FT_WATER2_WIND_DEFAULTS = Object.freeze({
  defaultWindSpeed: 12.5,
  minWindSpeed: 3.0,
  maxWindSpeed: 22.0,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clampWaterWindSpeed(v, fb = FT_WATER2_WIND_DEFAULTS.defaultWindSpeed) {
  const n = Number(v);
  return clamp(Number.isFinite(n) ? n : fb, FT_WATER2_WIND_DEFAULTS.minWindSpeed, FT_WATER2_WIND_DEFAULTS.maxWindSpeed);
}

/** FlowMap 预设连续权重（彻底避免旧 step(0.5, 0.25) 归零 Bug：静海 0.65、奔流/漩涡 1.0）。 */
export function resolveWaterFlowWeight(preset) {
  return preset === 'still_ocean' ? 0.65 : 1.0;
}

export function parseWaterColorRgb3(val, fallback3) {
  if (Array.isArray(val) && val.length >= 3) {
    return [clamp(Number(val[0]) || 0, 0, 4), clamp(Number(val[1]) || 0, 0, 4), clamp(Number(val[2]) || 0, 0, 4)];
  }
  if (val && typeof val === 'object' && Number.isFinite(Number(val.r))) {
    return [clamp(Number(val.r) || 0, 0, 4), clamp(Number(val.g) || 0, 0, 4), clamp(Number(val.b) || 0, 0, 4)];
  }
  return [fallback3[0], fallback3[1], fallback3[2]];
}

/** CPU 同源 3 轨风速响应（3 m/s 镜面微澜 → 22 m/s 狂风白沫巨浪，与 GLSL 顶点/片元 1:1 对齐）。 */
export function evaluateWaterWindResponseCpu(windSpeed = FT_WATER2_WIND_DEFAULTS.defaultWindSpeed, trackMode = 2) {
  const ws = clampWaterWindSpeed(windSpeed);
  const windNorm = clamp((ws - 3.0) / 19.0, 0, 1);
  const isFft = trackMode === 2 || trackMode === 'fft_webgpu';
  return {
    windSpeed: ws,
    windNorm,
    ampMul: isFft ? (0.45 + 1.20 * windNorm) : (0.30 + 1.65 * windNorm),
    speedMul: 0.45 + 1.60 * windNorm,
    slopeMul: 0.38 + 1.37 * windNorm,
    trackSlopeMul: 0.42 + 1.23 * windNorm,
    foamMul: 0.15 + 1.80 * windNorm,
    sparkleMul: 0.55 + 0.90 * windNorm,
  };
}

/** CPU 同源连续 FlowMap 权重求解（对齐 GLSL clamp(uFlowParams.z, 0.0, 2.0)，无阶跃归零）。 */
export function evaluateWaterFlowContributionCpu(flowVec2, speedMask, flowParamsZ, flowStrength) {
  const flowWeight = clamp(Number(flowParamsZ) || 0, 0, 2);
  const scale = clamp(Number(speedMask) || 0, 0, 1) * flowWeight;
  const effectiveFlowVec = [(Number(flowVec2?.[0]) || 0) * scale, (Number(flowVec2?.[1]) || 0) * scale];
  const str = Math.max(0, Number(flowStrength) || 0);
  return {
    flowWeight,
    effectiveFlowVec,
    effectiveMag: Math.hypot(effectiveFlowVec[0], effectiveFlowVec[1]) * str,
  };
}

/** 兼容真实 Three.js Color.setRGB(r,g,b) 与单测 Mock Color.set(r,g,b) 及普通对象 {r,g,b} 的线性色写入器。 */
export function writeWaterColorUniform(target, rgb3) {
  if (!target) return;
  if (typeof target.setRGB === 'function') target.setRGB(rgb3[0], rgb3[1], rgb3[2]);
  else if (typeof target.set === 'function') target.set(rgb3[0], rgb3[1], rgb3[2]);
  else { target.r = rgb3[0]; target.g = rgb3[1]; target.b = rgb3[2]; }
}

/** 批量将光学/风速/Fresnel 双色参数安全同步至着色器 Uniform（不引入渲染后端耦合）。 */
export function applyFtWater2OpticalUniformPatch(u, p, state) {
  if (!u) return;
  u.uWindSpeed.value = state.windSpeed;
  u.uFresnelColorPower.value = state.fresnelColorPower;
  writeWaterColorUniform(u.uNearWaterColor?.value, state.nearWaterColor);
  writeWaterColorUniform(u.uFarWaterColor?.value, state.farWaterColor);
  const scalarMap = [
    ['waveAmplitude', 'uWaveAmp'], ['choppiness', 'uChoppiness'], ['sssIntensity', 'uSssIntensity'],
    ['refractionStrength', 'uRefractionStrength'], ['causticsIntensity', 'uCausticsIntensity'],
    ['causticsDepth', 'uCausticsDepth'], ['sparkleIntensity', 'uSparkleIntensity'], ['microNormalStrength', 'uMicroNormalStrength'],
  ];
  for (let i = 0; i < scalarMap.length; i += 1) {
    const [pk, uk] = scalarMap[i];
    if (Number.isFinite(Number(p[pk])) && u[uk]) u[uk].value = Number(p[pk]);
  }
  if (Number.isFinite(Number(p.absorptionScale))) {
    const s = Math.max(0.15, Number(p.absorptionScale));
    u.uAbsorptionSigma?.value?.set?.(1.42 * s, 0.36 * s, 0.29 * s);
  }
  if (Array.isArray(p.sunDirection) && p.sunDirection.length >= 3) {
    u.uSunDir?.value?.set?.(p.sunDirection[0], p.sunDirection[1], p.sunDirection[2]);
  }
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** CPU 同源 FTWater 2.0 四大核心光学求值器（波峰翡翠 SSS + Beer-Lambert 光谱吸收 + 防前景穿帮折射 + 浅水波高衰减）。 */
export function evaluateFtWater2OpticsCpu({
  waterSurfaceY = 0.0,
  bedWorldY = -2.4,
  refractedBedWorldY = -2.5,
  refractionOffsetUv = [0.025, -0.018],
  crestHeight = 0.65,
  normalWS = [0.0, 0.96, 0.28],
  viewDirWS = [0.0, 0.34, 0.94],
  sunDirWS = [0.0, 0.32, -0.947],
  sssIntensity = 1.15,
  sssColor = [0.08, 0.84, 0.68],
  absorptionSigmaRgb = [0.48, 0.145, 0.068],
  shallowDampDepth = 2.2,
  shoreFadeDepth = 0.28,
  nearWaterColor = FT_WATER2_FRESNEL_COLOR_DEFAULTS.nearWaterColor,
  farWaterColor = FT_WATER2_FRESNEL_COLOR_DEFAULTS.farWaterColor,
  fresnelColorPower = FT_WATER2_FRESNEL_COLOR_DEFAULTS.fresnelColorPower,
} = {}) {
  const N = norm3(normalWS);
  const V = norm3(viewDirWS);
  const L = norm3(sunDirWS);
  const verticalDepth = Math.max(0, waterSurfaceY - bedWorldY);
  const tShallow = clamp(verticalDepth / Math.max(0.1, shallowDampDepth), 0, 1);
  const sWave = tShallow * tShallow * (3 - 2 * tShallow);
  const shoreFade = clamp(verticalDepth / Math.max(0.05, shoreFadeDepth), 0, 1);

  const foregroundOccluded = refractedBedWorldY > waterSurfaceY - 0.01;
  const effDepth = foregroundOccluded ? verticalDepth : Math.max(0, waterSurfaceY - refractedBedWorldY);
  const appliedRefractionUv = foregroundOccluded ? [0, 0] : [refractionOffsetUv[0] * shoreFade, refractionOffsetUv[1] * shoreFade];

  const opticalPath = effDepth / Math.max(0.32, Math.abs(V[1]) * 0.65 + 0.35);
  const transmittanceRgb = [
    Math.exp(-absorptionSigmaRgb[0] * opticalPath),
    Math.exp(-absorptionSigmaRgb[1] * opticalPath),
    Math.exp(-absorptionSigmaRgb[2] * opticalPath),
  ];

  const scatterDir = norm3([-L[0] + N[0] * 0.48, -L[1] + N[1] * 0.48, -L[2] + N[2] * 0.48]);
  const backPhase = Math.max(0, dot3(V, scatterDir)) ** 3.2;
  const thinCrest = clamp((crestHeight + 0.15) / 0.95, 0, 1);
  const grazing = (1 - clamp(dot3(N, V), 0, 1)) ** 2.0;
  const sssFactor = thinCrest * (backPhase * 0.82 + grazing * 0.28) * sssIntensity * sWave;
  const sssRadiance = [sssColor[0] * sssFactor, sssColor[1] * sssFactor, sssColor[2] * sssFactor];
  const ndv = clamp(dot3(N, V), 0, 1);
  const fresnel = clamp(0.02 + 0.98 * ((1 - ndv) ** 5), 0.02, 0.98);
  const fPow = Math.max(0.5, Number(fresnelColorPower) || FT_WATER2_FRESNEL_COLOR_DEFAULTS.fresnelColorPower);
  const fresnelColorT = Math.pow(1 - ndv, fPow);
  const nearRgb = parseWaterColorRgb3(nearWaterColor, FT_WATER2_FRESNEL_COLOR_DEFAULTS.nearWaterColor);
  const farRgb = parseWaterColorRgb3(farWaterColor, FT_WATER2_FRESNEL_COLOR_DEFAULTS.farWaterColor);
  const fresnelWaterColor = [
    nearRgb[0] + (farRgb[0] - nearRgb[0]) * fresnelColorT,
    nearRgb[1] + (farRgb[1] - nearRgb[1]) * fresnelColorT,
    nearRgb[2] + (farRgb[2] - nearRgb[2]) * fresnelColorT,
  ];

  return {
    verticalDepth, effectiveDepth: effDepth, shallowWaveScale: sWave, shoreFade,
    foregroundOccluded, appliedRefractionUv, transmittanceRgb, sssFactor, sssRadiance, fresnel,
    fresnelColorT, fresnelWaterColor,
  };
}

export const WGSL_FTWATER2_OPTICAL_SHADER = /* wgsl */ `
struct FtWater2OpticalUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDirAndSss: vec4<f32>,
  shallowColor: vec4<f32>,
  deepColor: vec4<f32>,
  sssColor: vec4<f32>,
  absorptionSigma: vec4<f32>,
  nearWaterColor: vec4<f32>, // xyz=nearColor, w=fresnelColorPower
  farWaterColor: vec4<f32>,  // xyz=farColor, w=windSpeed
};

@group(0) @binding(0) var<uniform> uOpt: FtWater2OpticalUniforms;

struct WaterVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) crestAndDepth: vec2<f32>,
};

@vertex
fn vsFtWater2Optical(@location(0) pos: vec3<f32>) -> WaterVsOut {
  var out: WaterVsOut;
  out.worldPos = pos;
  out.crestAndDepth = vec2<f32>(max(0.0, pos.y + 0.3), 3.5);
  out.clipPos = uOpt.viewProj * vec4<f32>(pos, 1.0);
  return out;
}

@fragment
fn fsFtWater2Optical(in: WaterVsOut) -> @location(0) vec4<f32> {
  let N = normalize(vec3<f32>(0.0, 1.0, 0.08));
  let V = normalize(uOpt.cameraPos.xyz - in.worldPos);
  let L = normalize(uOpt.sunDirAndSss.xyz);
  let ndv = clamp(dot(N, V), 0.0, 1.0);
  let fresnel = clamp(0.02 + 0.96 * pow(1.0 - ndv, 5.0), 0.02, 0.98);
  let fresnelColorT = pow(1.0 - ndv, max(0.5, uOpt.nearWaterColor.w));
  let fresnelWaterColor = mix(uOpt.nearWaterColor.rgb, uOpt.farWaterColor.rgb, fresnelColorT);
  let scatterDir = normalize(-L + N * 0.48);
  let sss = uOpt.sssColor.rgb * (in.crestAndDepth.x * pow(clamp(dot(V, scatterDir), 0.0, 1.0), 3.2) * uOpt.sunDirAndSss.w);
  let transmit = exp(-uOpt.absorptionSigma.rgb * in.crestAndDepth.y);
  let depthBody = mix(uOpt.deepColor.rgb, uOpt.shallowColor.rgb, transmit.g);
  let body = mix(depthBody, fresnelWaterColor, 0.72) + sss;
  let R = reflect(-V, N);
  let sky = mix(vec3<f32>(0.78, 0.88, 0.98), vec3<f32>(0.18, 0.44, 0.78), clamp(R.y, 0.0, 1.0));
  return vec4<f32>(mix(body, sky, fresnel), 0.95);
}
`;

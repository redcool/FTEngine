// FtWater2OpticsMath.js — FTWater 2.0 统一物理光学 CPU 同源参考求值器与 WebGPU WGSL 光学着色器（决策 #136 Wave 2 · <=140L）。

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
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

  return {
    verticalDepth, effectiveDepth: effDepth, shallowWaveScale: sWave, shoreFade,
    foregroundOccluded, appliedRefractionUv, transmittanceRgb, sssFactor, sssRadiance, fresnel,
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
  let scatterDir = normalize(-L + N * 0.48);
  let sss = uOpt.sssColor.rgb * (in.crestAndDepth.x * pow(clamp(dot(V, scatterDir), 0.0, 1.0), 3.2) * uOpt.sunDirAndSss.w);
  let transmit = exp(-uOpt.absorptionSigma.rgb * in.crestAndDepth.y);
  let body = mix(uOpt.deepColor.rgb, uOpt.shallowColor.rgb, transmit.g) + sss;
  let R = reflect(-V, N);
  let sky = mix(vec3<f32>(0.78, 0.88, 0.98), vec3<f32>(0.18, 0.44, 0.78), clamp(R.y, 0.0, 1.0));
  return vec4<f32>(mix(body, sky, fresnel), 0.95);
}
`;

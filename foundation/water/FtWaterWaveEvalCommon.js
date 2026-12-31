// FtWaterWaveEvalCommon.js — 顶面水体与侧面水体断面 100% 同源的波浪位移求值核（L0 foundation/water · <=170L）。
// 铁律：顶面 Crest Clipmap 顶点与侧面断面 FtWaterSideVolumeMesh 顶边共享同一 GLSL/CPU 位移公式，确保任意时刻波高咬合误差 === 0 (<=1e-6m)。

const GERSTNER_6_WAVES = Object.freeze([
  Object.freeze([0.32, 0.94, 0.21, 26.0]),
  Object.freeze([-0.26, 0.96, 0.16, 16.5]),
  Object.freeze([0.68, 0.73, 0.13, 10.8]),
  Object.freeze([-0.55, 0.83, 0.10, 7.1]),
  Object.freeze([0.86, 0.51, 0.07, 4.6]),
  Object.freeze([-0.78, 0.62, 0.05, 2.9]),
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function estimateSharedCoastalDepthCpu(gx, gz, waterLevelY = 0, seabedShape = [4.0, 0.14, 1.4, 0.0]) {
  if (!seabedShape || seabedShape[3] < 0.5) return 12.0;
  const cove = Math.sin(gx * 0.075) * seabedShape[2] + Math.cos(gx * 0.032) * (seabedShape[2] * 0.65);
  const shelf = (gz - seabedShape[0] + cove) * seabedShape[1];
  const dropOff = Math.min(0.0, gz + 4.5) * 0.34;
  return Math.max(0.0, waterLevelY - (shelf + dropOff));
}

/** CPU 同源 3D 波浪表面位移求值器（与 GLSL ftEvalSharedWaterSurface 逐项一致，供顶/侧无缝对齐校验与物理浮力复用）。 */
export function evaluateSharedWaterSurfaceCpu(localX, localZ, {
  originOffset = [0, 0],
  waterLevelY = 0.0,
  timeSeconds = 0.0,
  waveAmp = 0.62,
  choppiness = 1.22,
  shallowDampDepth = 2.3,
  seabedShape = [4.0, 0.14, 1.4, 0.0],
  customTrackDisp = null,
} = {}) {
  const gx = localX - (originOffset[0] || 0);
  const gz = localZ - (originOffset[1] || 0);
  const depth = estimateSharedCoastalDepthCpu(gx, gz, waterLevelY, seabedShape);
  const shallowScale = smoothstep(0.0, Math.max(0.25, shallowDampDepth), depth);

  let dx = 0, dy = 0, dz = 0, sx = 0, sz = 0, foam = 0;
  if (customTrackDisp) {
    dx = Number(customTrackDisp[0]) || 0;
    dy = Number(customTrackDisp[1]) || 0;
    dz = Number(customTrackDisp[2]) || 0;
    foam = Number(customTrackDisp[3]) || 0;
  } else {
    let crest = 0;
    for (let i = 0; i < GERSTNER_6_WAVES.length; i += 1) {
      const w = GERSTNER_6_WAVES[i];
      const dl = Math.hypot(w[0], w[1]) || 1;
      const wx = w[0] / dl, wz = w[1] / dl;
      const k = 6.28318530718 / w[3], st = w[2], a = st / k;
      const ph = k * (wx * gx + wz * gz) - Math.sqrt(9.81 * k) * timeSeconds;
      const s = Math.sin(ph), c = Math.cos(ph);
      dx += wx * (a * c * choppiness);
      dz += wz * (a * c * choppiness);
      dy += a * s;
      sx += wx * (st * c);
      sz += wz * (st * c);
      crest += Math.max(0, s) * st;
    }
    foam = clamp((crest - 0.22) * 1.95, 0, 1);
  }
  const nLen = Math.hypot(-sx, 1.0, -sz) || 1;
  const ampScale = waveAmp * (0.06 + 0.94 * shallowScale);
  return {
    worldPos: [localX + dx * ampScale * 0.82, waterLevelY + dy * ampScale, localZ + dz * ampScale * 0.82],
    trackNormal: [-sx / nLen, 1.0 / nLen, -sz / nLen],
    crestHeight: dy * shallowScale,
    jacobianFoam: foam * shallowScale,
    shallowScale,
  };
}

/** 顶面与侧面断面共用的 GLSL 300 es 顶点波浪位移片段（覆盖 FFT 3 级联 / Blender 64 帧烘焙 / Gerstner 6 波三轨）。 */
export const GLSL300_FTWATER_SHARED_WAVE_EVAL = /* glsl */ `
precision highp sampler2DArray;
uniform vec2 uOriginOffset;
uniform float uWaterLevelY;
uniform float uTime;
uniform int uTrackMode;
uniform float uWaveAmp;
uniform float uChoppiness;
uniform float uShallowDampDepth;
uniform sampler2DArray uWaveDispArrayTex;
uniform vec4 uBakedParamsA;
uniform vec4 uBakedParamsB;
uniform vec4 uWaveTilingOffset;
uniform float uWaveTilingAngle;
uniform vec3 uBakedMinDisp;
uniform vec3 uBakedMaxDisp;
uniform vec3 uFftCascadeLengths;
uniform vec3 uFftMaxRanges;
uniform vec4 uSeabedShape;

float ftEstimateCoastalDepth(vec2 gxz) {
  if (uSeabedShape.w < 0.5) return 12.0;
  float cove = sin(gxz.x * 0.075) * uSeabedShape.z + cos(gxz.x * 0.032) * (uSeabedShape.z * 0.65);
  float shelf = (gxz.y - uSeabedShape.x + cove) * uSeabedShape.y;
  float dropOff = min(0.0, gxz.y + 4.5) * 0.34;
  return max(0.0, uWaterLevelY - (shelf + dropOff));
}

vec4 ftSampleArrayLerp(vec2 uv, float l0, float l1, float f) {
  return mix(textureLod(uWaveDispArrayTex, vec3(uv, l0), 0.0), textureLod(uWaveDispArrayTex, vec3(uv, l1), 0.0), f);
}

void ftEvalGerstner6(vec2 gxz, float t, out vec3 disp, out vec3 nrm, out float foam) {
  disp = vec3(0.0); vec2 slope = vec2(0.0); float crest = 0.0;
  vec4 waves[6] = vec4[6](
    vec4(0.32, 0.94, 0.21, 26.0), vec4(-0.26, 0.96, 0.16, 16.5), vec4(0.68, 0.73, 0.13, 10.8),
    vec4(-0.55, 0.83, 0.10, 7.1), vec4(0.86, 0.51, 0.07, 4.6), vec4(-0.78, 0.62, 0.05, 2.9)
  );
  for (int i = 0; i < 6; i++) {
    vec2 d = normalize(waves[i].xy);
    float k = 6.2831853 / waves[i].w, st = waves[i].z, a = st / k;
    float ph = k * dot(d, gxz) - sqrt(9.81 * k) * t;
    float s = sin(ph), c = cos(ph);
    disp.xz += d * (a * c * uChoppiness); disp.y += a * s;
    slope += d * (st * c); crest += max(0.0, s) * st;
  }
  nrm = normalize(vec3(-slope.x, 1.0, -slope.y));
  foam = clamp((crest - 0.22) * 1.95, 0.0, 1.0);
}

void ftEvalSharedWaterSurface(vec2 localXZ, out vec3 worldPos, out vec3 trkN, out float crestH, out float jacFoam, out float shallowScale) {
  vec2 gxz = localXZ - uOriginOffset;
  shallowScale = smoothstep(0.0, max(0.25, uShallowDampDepth), ftEstimateCoastalDepth(gxz));
  vec3 disp = vec3(0.0); trkN = vec3(0.0, 1.0, 0.0); jacFoam = 0.0;
  if (uTrackMode == 2) {
    vec4 c0 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.x), 0.0), 0.0);
    vec4 c1 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.y), 1.0), 0.0);
    vec4 c2 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.z), 2.0), 0.0);
    vec3 rClamp = min(uFftMaxRanges, vec3(0.14, 0.36, 0.68));
    vec3 fftD = (c0.rgb * 2.0 - 1.0) * (rClamp.x * 0.75) + (c1.rgb * 2.0 - 1.0) * (rClamp.y * 0.95) + (c2.rgb * 2.0 - 1.0) * (rClamp.z * 1.10);
    float sp1 = dot(gxz, vec2(0.285, 0.175)) + uTime * 1.52, sp2 = dot(gxz, vec2(-0.465, 0.245)) + uTime * 1.86;
    disp = fftD + vec3(-0.14 * cos(sp1) + 0.08 * cos(sp2), 0.27 * sin(sp1) + 0.16 * sin(sp2), -0.16 * cos(sp1) * uChoppiness);
    trkN = normalize(vec3(-(0.27 * 0.285 * cos(sp1) - 0.16 * 0.465 * cos(sp2)), 1.0, -(0.27 * 0.175 * cos(sp1) + 0.16 * 0.245 * cos(sp2))));
    jacFoam = clamp(max(c1.a * 0.72, c2.a * 0.88), 0.0, 1.0);
  } else if (uTrackMode == 1) {
    float ang = uWaveTilingAngle > 1e-4 ? uWaveTilingAngle : 0.6457718;
    float cR = cos(ang); float sR = sin(ang);
    float tileM = max(2.0, uBakedParamsA.w);
    float scA = uWaveTilingOffset.x > 0.05 ? uWaveTilingOffset.x : 1.0;
    float scB = uWaveTilingOffset.y > 0.05 ? uWaveTilingOffset.y : 2.7027;
    vec2 rotXZ = vec2(cR * gxz.x - sR * gxz.y, sR * gxz.x + cR * gxz.y);
    vec4 s1 = ftSampleArrayLerp((gxz / tileM) * scA + uWaveTilingOffset.zw, uBakedParamsA.x, uBakedParamsA.y, uBakedParamsA.z);
    vec4 s2 = ftSampleArrayLerp((rotXZ / tileM) * scB + uWaveTilingOffset.zw + vec2(0.17, 0.43), uBakedParamsB.x, uBakedParamsB.y, uBakedParamsB.z);
    vec3 d1 = mix(uBakedMinDisp, uBakedMaxDisp, s1.rgb);
    vec3 d2L = mix(uBakedMinDisp, uBakedMaxDisp, s2.rgb) * (0.37 * uBakedParamsB.w);
    disp = vec3(d1.x + cR * d2L.x + sR * d2L.z, (d1.y + d2L.y) * 1.18, d1.z - sR * d2L.x + cR * d2L.z);
    jacFoam = clamp(max(s1.a, s2.a * 0.78), 0.0, 1.0);
  } else {
    ftEvalGerstner6(gxz, uTime, disp, trkN, jacFoam);
  }
  float ampScale = uWaveAmp * (0.06 + 0.94 * shallowScale);
  worldPos = vec3(localXZ.x + disp.x * ampScale * 0.82, uWaterLevelY + disp.y * ampScale, localXZ.y + disp.z * ampScale * 0.82);
  crestH = disp.y * shallowScale;
  jacFoam *= shallowScale;
}
`;

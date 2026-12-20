// FtPbrEnvAndDitherSnippets.js — FT_PBR 环境光(Top-2 IBL + SH9/SH16) 与双档屏门透明(ScreenDoorDither) 着色器片段子单元（SPEC-ENG-KISS-001 <=150L）。

import {
  GLSL300_COMMON_IGN_SNIPPET,
  WGSL_COMMON_IGN_SNIPPET,
} from '../common/ShaderLibTools.js';

export const FT_PBR_ENVIRONMENT_TEXTURE_BUDGET = Object.freeze({
  MAX_WEBGL2_TEXTURE_UNITS: 16,
  PBR_SURFACE_SLOTS: 4,
  CSM_AND_FOG_SLOTS: 3,
  MAX_LOCAL_IBL_SLOTS: 2,
  GLOBAL_IBL_SLOTS: 1,
  SH_TEXTURE_SLOTS: 0,
  TOTAL_TEXTURE_UNITS_USED: 10,
});

export const GLSL300_FT_PBR_ENV_IBL_SH_SNIPPET = /* glsl */ `
uniform samplerCube uIblProbe0;
uniform samplerCube uIblProbe1;
uniform samplerCube uIblGlobal;
uniform vec4 uIblWeightsAndMip;
uniform vec4 uProbe0PosBoxProj;
uniform vec3 uProbe0BoxMin;
uniform vec3 uProbe0BoxMax;
uniform vec4 uProbe1PosBoxProj;
uniform vec3 uProbe1BoxMin;
uniform vec3 uProbe1BoxMax;
uniform vec3 uShBlendedCoeffs[16];
uniform int uShMode;
uniform float uInteriorMinAmbient;

vec3 boxProjectDir(vec3 rDir, vec3 wPos, vec4 pPosFlag, vec3 bMin, vec3 bMax) {
  if (pPosFlag.w < 0.5) return rDir;
  vec3 safeR = mix(rDir, vec3(1e-5), lessThan(abs(rDir), vec3(1e-5)));
  vec3 bMaxMin = mix(bMin, bMax, greaterThan(safeR, vec3(0.0)));
  vec3 rb = (bMaxMin - wPos) / safeR;
  float fa = min(min(rb.x, rb.y), rb.z);
  return normalize((wPos - pPosFlag.xyz) + safeR * fa);
}

vec3 sampleUnifiedFtPbrEnvironment(vec3 worldPos, vec3 N, vec3 V, vec3 diffColor, vec3 specColor, float roughness, float ao) {
  vec3 R = reflect(-V, N);
  float mip = roughness * (1.7 - 0.7 * roughness) * uIblWeightsAndMip.w;
  vec3 ibl = vec3(0.0);
  if (uIblWeightsAndMip.x > 0.01) {
    vec3 r0 = boxProjectDir(R, worldPos, uProbe0PosBoxProj, uProbe0BoxMin, uProbe0BoxMax);
    ibl += uIblWeightsAndMip.x * textureLod(uIblProbe0, r0, mip).rgb;
  }
  if (uIblWeightsAndMip.y > 0.01) {
    vec3 r1 = boxProjectDir(R, worldPos, uProbe1PosBoxProj, uProbe1BoxMin, uProbe1BoxMax);
    ibl += uIblWeightsAndMip.y * textureLod(uIblProbe1, r1, mip).rgb;
  }
  if (uIblWeightsAndMip.z > 0.01) {
    ibl += uIblWeightsAndMip.z * textureLod(uIblGlobal, R, mip).rgb;
  }
  float nv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - nv, 4.0);
  float a = max(0.045, roughness);
  float surfRed = 1.0 / (a * a * a * a + 1.0);
  vec3 giSpec = ibl * surfRed * mix(specColor, vec3(clamp(1.0 - roughness + max(specColor.r, max(specColor.g, specColor.b)), 0.0, 1.0)), fresnel);

  vec3 d = normalize(N);
  float x = d.x, y = d.y, z = d.z, xx = x * x, yy = y * y, zz = z * z;
  vec3 sh =
    uShBlendedCoeffs[0] * 0.28209479 + uShBlendedCoeffs[1] * (0.48860251 * z) +
    uShBlendedCoeffs[2] * (0.48860251 * y) + uShBlendedCoeffs[3] * (0.48860251 * x) +
    uShBlendedCoeffs[4] * (1.09254843 * x * z) + uShBlendedCoeffs[5] * (1.09254843 * z * y) +
    uShBlendedCoeffs[6] * (0.31539157 * (2.0 * yy - xx - zz)) +
    uShBlendedCoeffs[7] * (1.09254843 * x * y) + uShBlendedCoeffs[8] * (0.54627422 * (xx - zz));
  if (uShMode == 1) {
    sh +=
      uShBlendedCoeffs[9]  * (0.59004359 * (3.0 * xx - zz) * z) +
      uShBlendedCoeffs[10] * (2.89061144 * x * z * y) +
      uShBlendedCoeffs[11] * (0.45704580 * z * (4.0 * yy - xx - zz)) +
      uShBlendedCoeffs[12] * (0.37317633 * y * (2.0 * yy - 3.0 * xx - 3.0 * zz)) +
      uShBlendedCoeffs[13] * (0.45704580 * x * (4.0 * yy - xx - zz)) +
      uShBlendedCoeffs[14] * (1.44530572 * (xx - zz) * y) +
      uShBlendedCoeffs[15] * (0.59004359 * (xx - 3.0 * zz) * x);
  }
  vec3 giDiff = max(max(sh, vec3(0.0)), vec3(uInteriorMinAmbient)) * diffColor;
  return (giDiff + giSpec) * ao;
}
`;

export const WGSL_FT_PBR_ENV_IBL_SH_SNIPPET = /* wgsl */ `
struct FtPbrEnvProbeUniforms {
  iblWeightsAndMip: vec4<f32>,
  probe0PosBoxProj: vec4<f32>,
  probe0BoxMin: vec4<f32>,
  probe0BoxMax: vec4<f32>,
  probe1PosBoxProj: vec4<f32>,
  probe1BoxMin: vec4<f32>,
  probe1BoxMax: vec4<f32>,
  shCoeffs: array<vec4<f32>, 16>,
};
`;

export const GLSL300_SCREEN_DOOR_DITHER_SNIPPET = /* glsl */ `
uniform float uDitherOpacity;
uniform int uDitherMode;
uniform sampler2D uSharedBlueNoise64;
${GLSL300_COMMON_IGN_SNIPPET}
float evalInterleavedGradientNoise(vec2 pixelCoord) {
  return ftIgnNoise(floor(pixelCoord));
}

void applyScreenDoorDither(vec2 fragCoord) {
  if (uDitherOpacity >= 0.999) return;
  float threshold = (uDitherMode == 1)
    ? texelFetch(uSharedBlueNoise64, ivec2(fragCoord) & 63, 0).r
    : evalInterleavedGradientNoise(fragCoord);
  if (uDitherOpacity < threshold) {
    discard;
  }
}
`;

export const WGSL_SCREEN_DOOR_DITHER_SNIPPET = /* wgsl */ `
${WGSL_COMMON_IGN_SNIPPET}
fn evalInterleavedGradientNoise(pixelCoord: vec2<f32>) -> f32 {
  return ftIgnNoise(floor(pixelCoord));
}

fn shouldDiscardScreenDoorDither(fragCoord: vec2<f32>, opacity: f32, mode: u32, blueNoiseSample: f32) -> bool {
  if (opacity >= 0.999) {
    return false;
  }
  let threshold = select(evalInterleavedGradientNoise(fragCoord), blueNoiseSample, mode == 1u);
  return opacity < threshold;
}
`;

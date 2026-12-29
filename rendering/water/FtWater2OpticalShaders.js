// FtWater2OpticalShaders.js — FTWater 2.0 对标 PowerWater 标杆统一物理光学着色层（4频微法线太阳碎波闪耀 + 晶莹孔雀青折射 + Windwaker蕾丝泡沫 + Sky1云影反射，决策 #140 · <=340L）。
// 铁律：1) 彻底废弃生硬发白的 Voronoi 直线网格焦散，改用柔和折射调制的双层 Simplex/Noise3 自然水下光斑；
//       2) 顶面与 FtWaterSideVolumeMesh 100% 共用 GLSL300_FTWATER_SHARED_WAVE_EVAL，确保断面顶缘波浪 0 裂缝同步；
//       3) GLSL 300 es + WGSL 双轨通过 audit:shaders 真编译与 gl.linkProgram 门禁。

import { GLSL300_FTWATER_SHARED_WAVE_EVAL } from '../../foundation/water/FtWaterWaveEvalCommon.js';

export {
  evaluateFtWater2OpticsCpu,
  WGSL_FTWATER2_OPTICAL_SHADER,
} from './FtWater2OpticsMath.js';

export const THREE_GLSL3_FTWATER2_VERT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform vec4 uRingCenters[10];
uniform vec4 uClipmapParams;
uniform vec2 uCameraLocalXZ;
uniform vec4 uCutawayBoxBounds; // xy: minXZ, zw: maxXZ
uniform float uCutawayBoxEnabled;

out vec3 vWorldPos;
out vec3 vTrackNormal;
out vec2 vRawLocalXZ;
out float vCrestHeight;
out float vJacobianFoam;
out float vShallowScale;

${GLSL300_FTWATER_SHARED_WAVE_EVAL}

void main() {
  int rIdx = clamp(int(floor(position.y + 0.5)), 0, 9);
  vec4 rc = uRingCenters[rIdx];
  float gridU = position.x, k = float(rIdx), gridV = position.z;
  float stepM = uClipmapParams.x * exp2(k), halfCells = uClipmapParams.y;
  float innerBlend = k < 0.5 ? 1.0 : clamp((max(abs(gridU), abs(gridV)) - halfCells * 0.5) * 0.25, 0.0, 1.0);
  vec2 centerXZ = mix(rc.zw, rc.xy, innerBlend);
  vec2 camOff = clamp((uCameraLocalXZ - rc.xy) / stepM, vec2(-1.0), vec2(1.0));
  float distCheb = max(abs(gridU - camOff.x), abs(gridV - camOff.y));
  float morphAlpha = (k >= uClipmapParams.z - 1.5) ? 0.0 : smoothstep(halfCells - 10.0, halfCells - 1.0, distCheb);
  vec2 morphedUV = vec2(gridU, gridV) - morphAlpha * (vec2(gridU, gridV) - 2.0 * floor(vec2(gridU, gridV) * 0.5));
  vec2 localXZ = centerXZ + morphedUV * stepM;
  vRawLocalXZ = localXZ;

  vec3 worldPos, trkN;
  float crestH, jacFoam, shallowScale;
  ftEvalSharedWaterSurface(localXZ, worldPos, trkN, crestH, jacFoam, shallowScale);
  vWorldPos = worldPos;
  vTrackNormal = trkN;
  vCrestHeight = crestH;
  vJacobianFoam = jacFoam;
  vShallowScale = shallowScale;
  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

export const THREE_GLSL3_FTWATER2_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2DArray;

in vec3 vWorldPos;
in vec3 vTrackNormal;
in vec2 vRawLocalXZ;
in float vCrestHeight;
in float vJacobianFoam;
in float vShallowScale;

uniform vec4 uCutawayBoxBounds;
uniform float uCutawayBoxEnabled;
uniform sampler2DArray uWaveNormArrayTex;
uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uNoise4LayersTex;
uniform sampler2D uNoise3LayersTex;
uniform sampler2D uFlowSpeedNoiseTex;
uniform sampler2D uWindwakerFoamTex;
uniform sampler2D uFractalSimplexTex;
uniform float uHasSceneCapture;
uniform mat4 uInvViewProj;
uniform mat4 uViewProj;
uniform vec2 uViewportSize;
uniform vec2 uOriginOffset;
uniform float uTime;
uniform int uTrackMode;
uniform vec4 uBakedParamsA;
uniform vec4 uBakedParamsB;
uniform vec3 uFftCascadeLengths;
uniform vec3 uSunDir;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSssColor;
uniform vec3 uSkyZenithColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uFoamColor;
uniform vec3 uAbsorptionSigma;
uniform float uSssIntensity;
uniform float uRefractionStrength;
uniform float uCausticsIntensity;
uniform float uCausticsDepth;
uniform float uShoreFadeDepth;
uniform float uFoamDepth;
uniform float uSparkleIntensity;
uniform float uMicroNormalStrength;

out vec4 fragColor;

vec3 ftReconstructWorldPos(vec2 uv, float d01) {
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, d01 * 2.0 - 1.0, 1.0);
  return wp.xyz / max(abs(wp.w), 1e-5);
}

vec3 ftAcesTonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float ftGgxD(float ndh, float rough) {
  float a = rough * rough, a2 = a * a;
  float d = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-6);
}

vec3 ftEvalSky1Reflection(vec3 R, vec3 L, float t) {
  float up = clamp(R.y, 0.0, 1.0);
  vec3 sky = mix(uSkyHorizonColor, uSkyZenithColor, pow(up, 0.58));
  float h = 0.095;
  float shellDist = (sqrt(up * up + h * (2.0 + h)) - up) / h;
  vec2 cUv = R.xz * (shellDist * 0.21) + vec2(0.010, 0.007) * t;
  float cTex = texture(uFractalSimplexTex, cUv).r;
  float cMask = smoothstep(0.46, 0.78, cTex) * smoothstep(0.02, 0.22, up) * 0.36;
  sky = mix(sky, vec3(0.58, 0.65, 0.76), cMask);
  sky += vec3(1.0, 0.96, 0.88) * pow(max(dot(R, L), 0.0), 190.0) * 1.15;
  return sky;
}

void main() {
  if (uCutawayBoxEnabled > 0.5) {
    if (vRawLocalXZ.x < uCutawayBoxBounds.x || vRawLocalXZ.x > uCutawayBoxBounds.z ||
        vRawLocalXZ.y < uCutawayBoxBounds.y || vRawLocalXZ.y > uCutawayBoxBounds.w) {
      discard;
    }
  }
  vec2 gxz = vWorldPos.xz - uOriginOffset;
  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = max(length(viewVec), 0.01);
  vec3 V = viewVec / viewDist, L = normalize(uSunDir);

  vec3 geomN = normalize(cross(dFdy(vWorldPos), dFdx(vWorldPos)));
  if (geomN.y < 0.0) geomN = -geomN;
  vec2 trackSlope = vec2(0.0);
  float texFoam = vJacobianFoam;

  if (uTrackMode == 2) {
    vec4 n0 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.x), 0.0));
    vec4 n1 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.y), 1.0));
    vec4 n2 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.z), 2.0));
    trackSlope = (n0.rg * 2.0 - 1.0) * 0.92 + (n1.rg * 2.0 - 1.0) * 1.18 + (n2.rg * 2.0 - 1.0) * 1.32;
    texFoam = max(texFoam, max(n1.a * 0.82, n2.a));
  } else if (uTrackMode == 1) {
    const float c37 = 0.79863551; const float s37 = 0.60181502;
    float tileM = max(2.0, uBakedParamsA.w);
    vec2 uv1 = gxz / tileM;
    vec2 rotXZ = vec2(c37 * gxz.x - s37 * gxz.y, s37 * gxz.x + c37 * gxz.y);
    vec2 uv2 = rotXZ / (tileM * 0.37) + vec2(0.17, 0.43);
    vec4 a = mix(texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.x)), texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.y)), uBakedParamsA.z);
    vec4 b = mix(texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.x)), texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.y)), uBakedParamsB.z);
    vec2 n1 = a.rg * 2.0 - 1.0, n2L = b.rg * 2.0 - 1.0;
    trackSlope = n1 * 0.95 + vec2(c37 * n2L.x + s37 * n2L.y, -s37 * n2L.x + c37 * n2L.y) * (0.58 * uBakedParamsB.w);
    texFoam = max(texFoam, max(a.a, b.a * 0.72));
  } else {
    trackSlope = vTrackNormal.xz * 0.58;
  }

  // 1. PowerWater 4 频段流场碎波微法线（强化中高频碎波斜率，打碎大块白斑为满海晶莹细碎的太阳波光）
  vec4 flowS = texture(uFlowSpeedNoiseTex, gxz * 0.045 + vec2(uTime * 0.012, -uTime * 0.009));
  vec2 flowOff = (flowS.rg - 0.5) * 0.36;
  float spd = 0.84 + flowS.b * 0.36;
  vec2 waveAniso = vec2(gxz.x * 0.86, gxz.y * 1.18);

  vec3 n3Band1 = texture(uNoise3LayersTex, waveAniso * 0.14 + flowOff * 0.50 + vec2(uTime * 0.038, uTime * 0.026) * spd).rgb - 0.5;
  vec2 rotGxz = vec2(waveAniso.x * 0.82 - waveAniso.y * 0.57, waveAniso.x * 0.57 + waveAniso.y * 0.82);
  vec3 n3Band2 = texture(uNoise3LayersTex, rotGxz * 0.34 - flowOff * 0.42 + vec2(-uTime * 0.052, uTime * 0.041) * spd).rgb - 0.5;
  vec4 n4Band3 = texture(uNoise4LayersTex, waveAniso * 0.78 + flowOff * 0.28 + vec2(uTime * 0.082, -uTime * 0.064) * spd) - 0.5;
  vec4 n4Band4 = texture(uNoise4LayersTex, rotGxz * 1.62 - flowOff * 0.20 + vec2(-uTime * 0.105, -uTime * 0.086) * spd) - 0.5;

  float fineAtten = exp(-viewDist * 0.012);
  vec2 micro4Freq = (
    vec2(n3Band1.r - n3Band1.b * 0.45, n3Band1.g - n3Band1.b * 0.45) * 0.34 +
    vec2(n3Band2.g, n3Band2.b - n3Band2.r * 0.35) * 0.46 +
    (n4Band3.rg + n4Band3.ba * 0.60) * (0.52 * fineAtten) +
    (n4Band4.gb - n4Band4.ra * 0.50) * (0.34 * fineAtten)
  ) * uMicroNormalStrength;

  vec2 nXZ = geomN.xz * 0.90 + trackSlope * (0.28 + 0.40 * vShallowScale) + micro4Freq;
  vec3 N = normalize(vec3(nXZ.x, 1.0, nXZ.y));
  vec3 Nsparkle = normalize(vec3(geomN.xz * 0.55 + trackSlope * 0.22 + micro4Freq * 1.65, 1.0).xzy);

  float ndv = clamp(dot(N, V), 0.001, 1.0);
  float fresnel = clamp(0.022 + 0.76 * pow(1.0 - ndv, 4.8), 0.022, 0.80);

  // 2. 锐利细碎 GGX 太阳碎钻闪耀（rough=0.11 颗粒分明的跃动碎银波光，压低大面积泛白雾光）
  vec3 H = normalize(L + V);
  float dSharp = min(ftGgxD(max(dot(Nsparkle, H), 0.0), 0.11), 95.0);
  vec3 glintH = normalize(vec3(L.x * 0.62, max(0.60, L.y), L.z * 0.68) + V);
  float dGlint = min(ftGgxD(max(dot(Nsparkle, glintH), 0.0), 0.12), 70.0);
  float dSheen = min(ftGgxD(max(dot(N, H), 0.0), 0.28), 2.0);
  vec3 sunSparkles = vec3(0.98, 0.995, 1.0) * ((dSharp * 0.068 + dGlint * 0.042 + dSheen * 0.009) * uSparkleIntensity);

  // 3. 迎光浪尖翡翠次表面散射 SSS
  float backLit = pow(clamp(dot(V, normalize(-L + N * 0.52)), 0.0, 1.0), 3.0);
  float crestRidge = smoothstep(0.06, 0.52, vCrestHeight);
  vec3 rawSss = uSssColor * (crestRidge * (backLit * 0.82 + 0.22) * uSssIntensity * vShallowScale);
  vec3 sssDirect = rawSss / (vec3(1.0) + rawSss);

  vec3 R = reflect(-V, N);
  R = normalize(vec3(R.x, max(0.015, R.y), R.z));
  vec3 envReflect = ftEvalSky1Reflection(R, L, uTime);

  if (uHasSceneCapture > 0.5) {
    vec2 screenUV = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float rawBedD = texture(uSceneDepthTex, screenUV).r;
    vec3 bedWorldPos = ftReconstructWorldPos(screenUV, rawBedD);
    float vertDepth = max(0.0, vWorldPos.y - bedWorldPos.y);
    float shoreFade = smoothstep(0.0, max(0.04, uShoreFadeDepth), vertDepth);
    float shallowSoft = smoothstep(0.0, max(0.14, uShoreFadeDepth * 1.8), vertDepth);

    vec2 refrUv = clamp(screenUV + N.xz * (uRefractionStrength * shallowSoft / max(1.0, viewDist * 0.045)), vec2(0.002), vec2(0.998));
    float refrRawD = texture(uSceneDepthTex, refrUv).r;
    vec3 refrBedPos = ftReconstructWorldPos(refrUv, refrRawD);
    if (refrBedPos.y > vWorldPos.y - 0.01 || refrRawD <= gl_FragCoord.z + 0.00001) {
      refrUv = screenUV;
      refrBedPos = bedWorldPos;
      refrRawD = rawBedD;
    }
    float effDepth = refrRawD >= 0.9996 ? 14.0 : max(0.0, vWorldPos.y - refrBedPos.y);
    // WebGLRenderTarget (captureTarget) 内部已存储线性 HDR 辐射度，严禁二次 pow(2.2) 压黑水下岩床暗部！
    vec3 refractedLinear = refrRawD >= 0.9996 ? uDeepColor : texture(uSceneColorTex, refrUv).rgb;

    // 4. 柔和受波浪折射扰动的自然水下光斑（彻底废弃生硬发白的直线 Voronoi 网格！）
    vec2 causUv = (refrBedPos.xz - L.xz * (effDepth / max(0.28, L.y))) * 0.16 + N.xz * 0.28;
    float cSimpA = texture(uFractalSimplexTex, causUv + vec2(uTime * 0.028, uTime * 0.019)).r;
    float cSimpB = texture(uNoise3LayersTex, causUv * 1.62 - vec2(uTime * 0.024, -uTime * 0.031)).g;
    float softDapple = smoothstep(0.32, 0.78, cSimpA * cSimpB * 2.25);
    float cMask = smoothstep(0.05, 0.35, effDepth) * (1.0 - smoothstep(1.2, max(1.8, uCausticsDepth), effDepth)) * exp(-viewDist * 0.011);
    vec3 causticsRgb = vec3(0.14, 0.68, 0.66) * (softDapple * uCausticsIntensity * 0.52 * cMask);

    // 5. 晶莹孔雀青浅海透射 (0.4~2.2m) -> 深海厚重蓝宝石蔚蓝 (>3.8m) 指数吸收
    float optPath = effDepth / max(0.45, abs(V.y) * 0.74 + 0.26);
    vec3 transmit = exp(-uAbsorptionSigma * optPath);
    float turquoiseBand = exp(-effDepth * 0.62);
    vec3 bodyScatter = mix(uDeepColor, uShallowColor, turquoiseBand);
    vec3 turquoiseTint = mix(vec3(0.96, 1.0, 1.0), vec3(0.14, 0.95, 0.88), clamp(effDepth * 0.68, 0.0, 0.94));
    vec3 underwater = (refractedLinear * turquoiseTint + causticsRgb) * transmit + bodyScatter * (vec3(1.0) - transmit) + sssDirect * 0.28;

    // 浅海滩带抑制镜面天空冲淡以凸显晶莹孔雀青透底，深海保留清澈蓝宝石菲涅尔与太阳碎钻闪耀
    float deepFresnelBoost = mix(0.38, 1.0, clamp(effDepth * 0.32, 0.0, 1.0));
    vec3 lit = mix(underwater, envReflect * 0.88, fresnel * deepFresnelBoost * (0.30 + 0.70 * shallowSoft)) + sunSparkles * shallowSoft;

    // 6. WindwakerFoam.png 双层错速流场蕾丝泡沫（浸水礁岩/石台岸线平滑蚀刻 + 浪峰轻柔白沫）
    vec2 fmUv1 = gxz * 0.26 + flowOff * 0.65 + N.xz * 0.16 + vec2(uTime * 0.032, -uTime * 0.024);
    vec2 fmUv2 = rotGxz * 0.42 - flowOff * 0.52 - N.xz * 0.12 + vec2(-uTime * 0.026, uTime * 0.034);
    float fmA = texture(uWindwakerFoamTex, fmUv1).r;
    float fmB = texture(uWindwakerFoamTex, fmUv2).r;
    float windwakerLace = fmA * 0.58 + fmB * 0.54;

    float shoreProx = (1.0 - smoothstep(0.02, max(0.24, uFoamDepth), effDepth)) * smoothstep(0.004, 0.04, effDepth);
    float waveLap = 0.5 + 0.5 * sin(effDepth * 10.5 - uTime * 2.3 + flowS.a * 4.2);
    float shoreCut = mix(0.92, 0.48, shoreProx * (0.62 + 0.38 * waveLap));
    float shoreFoam = smoothstep(shoreCut, shoreCut + 0.16, windwakerLace) * shoreProx * 0.78;

    float crestFactor = smoothstep(0.56, 0.92, texFoam) * smoothstep(0.26, 0.60, vCrestHeight);
    float crestFoam = smoothstep(0.68, 0.90, windwakerLace * (0.55 + 0.65 * crestFactor)) * crestFactor * shallowSoft * 0.34;
    float totalFoam = clamp(shoreFoam + crestFoam, 0.0, 0.80);
    lit = mix(lit, uFoamColor * (0.82 + 0.18 * max(dot(N, L), 0.25)), totalFoam);

    lit = mix(uSkyHorizonColor * 0.90, lit, clamp(exp(-viewDist * 0.0016), 0.20, 1.0));
    fragColor = vec4(pow(ftAcesTonemap(lit), vec3(1.0 / 2.2)), clamp(shoreFade + totalFoam * 0.6, 0.0, 1.0));
    return;
  }

  vec3 fallbackLit = mix(mix(uDeepColor, uShallowColor, 0.35) + sssDirect * 0.4, envReflect, fresnel) + sunSparkles;
  fragColor = vec4(pow(ftAcesTonemap(fallbackLit), vec3(1.0 / 2.2)), 0.94);
}
`;

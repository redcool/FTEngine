// FtWater2OpticalShaders.js — FTWater 2.1 统一物理光学着色器（单 Mesh 密网格 Cube 顶/侧合批 + 双相位 FlowMap 水流 + 烘焙 TilingOffset + 4频碎闪 + 孔雀青折射，<=340L）。
import { GLSL300_FTWATER_SHARED_WAVE_EVAL } from '../../foundation/water/FtWaterWaveEvalCommon.js';
import { GLSL300_FTWATER_FLOWMAP_SNIPPET } from './FtWaterFlowMap.js';

export { evaluateFtWater2OpticsCpu, WGSL_FTWATER2_OPTICAL_SHADER } from './FtWater2OpticsMath.js';

export const THREE_GLSL3_FTWATER2_VERT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2DArray;

uniform vec4 uRingCenters[10];
uniform vec4 uClipmapParams;
uniform vec2 uCameraLocalXZ;
uniform vec4 uCutawayBoxBounds;
uniform float uCutawayBoxEnabled;
uniform float uUnifiedCubeMode;
uniform float uSideBottomY;
uniform float uWindSpeed;

out vec3 vWorldPos;
out vec3 vTrackNormal;
out vec2 vRawLocalXZ;
out float vCrestHeight;
out float vJacobianFoam;
out float vShallowScale;
out float vWallV;
out float vSurfaceY;

${GLSL300_FTWATER_SHARED_WAVE_EVAL}

void main() {
  vec2 localXZ;
  float wallV = 1.0;
  if (uUnifiedCubeMode > 0.5) {
    localXZ = position.xz;
    wallV = clamp(position.y, 0.0, 1.0);
  } else {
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
    localXZ = centerXZ + morphedUV * stepM;
  }
  vRawLocalXZ = localXZ;

  vec3 surfPos, trkN;
  float crestH, jacFoam, shallowScale;
  ftEvalSharedWaterSurface(localXZ, surfPos, trkN, crestH, jacFoam, shallowScale);
  // 全 3 轨海面风速 U10 (3..22 m/s) 物理振幅与浪花联动，杜绝 FFT 归一化或 Baked/Gerstner 吃掉风速变化
  float windNorm = clamp((uWindSpeed - 3.0) / 19.0, 0.0, 1.0);
  float windAmpMul = (uTrackMode == 2) ? mix(0.45, 1.65, windNorm) : mix(0.30, 1.95, windNorm);
  vec3 wDelta = vec3(surfPos.x - localXZ.x, surfPos.y - uWaterLevelY, surfPos.z - localXZ.y) * windAmpMul;
  surfPos = vec3(localXZ.x + wDelta.x, uWaterLevelY + wDelta.y, localXZ.y + wDelta.z);
  crestH *= windAmpMul;
  jacFoam = clamp(jacFoam * mix(0.25, 1.75, windNorm), 0.0, 1.0);
  vec2 horizDisp = (surfPos.xz - localXZ) * wallV;
  vec3 worldPos = uUnifiedCubeMode > 0.5
    ? vec3(localXZ.x + horizDisp.x, mix(uSideBottomY, surfPos.y, wallV), localXZ.y + horizDisp.y)
    : surfPos;
  vWorldPos = worldPos;
  vTrackNormal = trkN;
  vCrestHeight = crestH;
  vJacobianFoam = jacFoam;
  vShallowScale = shallowScale;
  vWallV = wallV;
  vSurfaceY = surfPos.y;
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
in float vWallV;
in float vSurfaceY;

uniform vec4 uCutawayBoxBounds;
uniform float uCutawayBoxEnabled;
uniform float uUnifiedCubeMode;
uniform sampler2DArray uWaveNormArrayTex;
uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uNoise4LayersTex;
uniform sampler2D uNoise3LayersTex;
uniform sampler2D uFlowSpeedNoiseTex;
uniform sampler2D uWindwakerFoamTex;
uniform sampler2D uFractalSimplexTex;
uniform sampler2D uFlowMapTex;
uniform vec4 uFlowMapBounds;
uniform vec4 uFlowParams; // x: flowStrength, y: flowSpeed, z: enabled, w: presetId
uniform float uHasSceneCapture;
uniform mat4 uInvViewProj;
uniform mat4 uViewProj;
uniform vec2 uViewportSize;
uniform vec2 uOriginOffset;
uniform float uTime;
uniform int uTrackMode;
uniform vec4 uBakedParamsA;
uniform vec4 uBakedParamsB;
uniform vec4 uWaveTilingOffset;
uniform float uWaveTilingAngle;
uniform vec3 uFftCascadeLengths;
uniform vec3 uSunDir;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uNearWaterColor;
uniform vec3 uFarWaterColor;
uniform float uFresnelColorPower;
uniform float uWindSpeed;
uniform vec3 uSssColor;
uniform vec3 uSkyZenithColor;
uniform vec3 uSkyHorizonColor;
uniform vec3 uFoamColor;
uniform vec3 uAbsorptionSigma;
uniform vec3 uSideTopVolumeColor;
uniform vec3 uSideDeepVolumeColor;
uniform vec3 uSideAbsorptionSigma;
uniform float uSssIntensity;
uniform float uRefractionStrength;
uniform float uCausticsIntensity;
uniform float uCausticsDepth;
uniform float uShoreFadeDepth;
uniform float uFoamDepth;
uniform float uSparkleIntensity;
uniform float uMicroNormalStrength;

out vec4 fragColor;

${GLSL300_FTWATER_FLOWMAP_SNIPPET}

vec3 ftReconstructWorldPos(vec2 uv, float d01) {
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, d01 * 2.0 - 1.0, 1.0);
  return wp.xyz / max(abs(wp.w), 1e-5);
}
vec3 ftAcesTonemap(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float ftGgxD(float ndh, float rough) { float a = rough * rough, a2 = a * a, d = ndh * ndh * (a2 - 1.0) + 1.0; return a2 / max(3.14159265 * d * d, 1e-6); }

vec3 ftEvalSky1Reflection(vec3 R, vec3 L, float t) {
  float up = clamp(R.y, 0.0, 1.0);
  vec3 sky = mix(uSkyHorizonColor, uSkyZenithColor, pow(up, 0.58));
  float h = 0.095, shellDist = (sqrt(up * up + h * (2.0 + h)) - up) / h;
  float cTex = texture(uFractalSimplexTex, R.xz * (shellDist * 0.21) + vec2(0.010, 0.007) * t).r;
  sky = mix(sky, vec3(0.58, 0.65, 0.76), smoothstep(0.46, 0.78, cTex) * smoothstep(0.02, 0.22, up) * 0.36);
  return sky + vec3(1.0, 0.96, 0.88) * pow(max(dot(R, L), 0.0), 190.0) * 1.15;
}

vec4 ftShadeUnifiedCubeSide(vec3 V, vec3 faceN) {
  float subDepth = max(0.0, vSurfaceY - vWorldPos.y);
  vec3 N = dot(faceN, V) < 0.0 ? -faceN : faceN;
  vec2 sideU = vec2((vWorldPos.x + vWorldPos.z) * 0.11 + uTime * 0.018, vWorldPos.y * 0.14 - uTime * 0.012);
  vec2 ripple = (texture(uNoise4LayersTex, sideU).rg - 0.5) * 2.0;
  vec3 volCol = mix(uSideTopVolumeColor, uSideDeepVolumeColor, clamp(subDepth / 5.4, 0.0, 1.0));
  float meniscus = smoothstep(0.045, 0.0, subDepth);
  vec3 meniscusGlow = vec3(0.20, 0.44, 0.52) * meniscus * 0.26;
  float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.2) * 0.10;
  vec4 outCol = vec4(pow(ftAcesTonemap(volCol + vec3(0.18, 0.34, 0.46) * fresnel + meniscusGlow), vec3(1.0 / 2.2)), 0.86);
  if (uHasSceneCapture > 0.5) {
    vec2 screenUv = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float rawD = texture(uSceneDepthTex, screenUv).r;
    if (rawD <= gl_FragCoord.z + 0.000005) {
      outCol = vec4(0.0, 0.0, 0.0, -1.0);
    } else {
      vec2 refrUv = clamp(screenUv + ripple * 0.007, vec2(0.002), vec2(0.998));
      float refrD = texture(uSceneDepthTex, refrUv).r;
      if (refrD <= gl_FragCoord.z + 0.00001) { refrUv = screenUv; refrD = rawD; }
      vec3 behindPos = ftReconstructWorldPos(refrUv, refrD);
      vec3 behindLin = texture(uSceneColorTex, refrUv).rgb;
      float inX = smoothstep(uCutawayBoxBounds.x - 1.5, uCutawayBoxBounds.x + 1.5, behindPos.x) * (1.0 - smoothstep(uCutawayBoxBounds.z - 1.5, uCutawayBoxBounds.z + 1.5, behindPos.x));
      float inZ = smoothstep(uCutawayBoxBounds.y - 1.5, uCutawayBoxBounds.y + 1.5, behindPos.z) * (1.0 - smoothstep(uCutawayBoxBounds.w + 0.1, uCutawayBoxBounds.w + 1.2, behindPos.z));
      float inBox = (refrD < 0.9995) ? (inX * inZ * (1.0 - smoothstep(vSurfaceY - 0.15, vSurfaceY + 0.65, behindPos.y))) : 0.0;
      float geomDist = clamp(length(behindPos - vWorldPos), 0.0, 28.0);
      float nearRock = inBox * (1.0 - smoothstep(2.0, 4.2, geomDist)) * (1.0 - smoothstep(4.6, 6.2, subDepth));
      vec2 cUv = vec2(behindPos.x * 0.24 + behindPos.z * 0.14, behindPos.y * 0.24 + behindPos.z * 0.12);
      float caus = smoothstep(0.42, 0.82, texture(uFractalSimplexTex, cUv + vec2(uTime * 0.028, -uTime * 0.022)).r * texture(uFractalSimplexTex, cUv * 1.65 - vec2(uTime * 0.024, uTime * 0.026)).r * 2.1) * exp(-max(0.0, vSurfaceY - behindPos.y) * 0.45) * nearRock;
      behindLin = mix(volCol, behindLin * 1.14 + vec3(0.07, 0.20, 0.23) * caus * 0.26, nearRock);
      vec3 transmit = exp(-uSideAbsorptionSigma * mix(16.0, geomDist, nearRock) * (0.82 + subDepth * 0.07));
      vec3 body = behindLin * transmit + volCol * (vec3(1.0) - transmit) + vec3(0.12, 0.25, 0.34) * fresnel + meniscusGlow;
      outCol = vec4(pow(ftAcesTonemap(body), vec3(1.0 / 2.2)), clamp(max(mix(1.0, smoothstep(0.0, 0.025, geomDist), nearRock), meniscus * 0.85), 0.0, 1.0));
    }
  }
  return outCol;
}

void main() {
  if (uUnifiedCubeMode < 0.5 && uCutawayBoxEnabled > 0.5) {
    if (vRawLocalXZ.x < uCutawayBoxBounds.x || vRawLocalXZ.x > uCutawayBoxBounds.z || vRawLocalXZ.y < uCutawayBoxBounds.y || vRawLocalXZ.y > uCutawayBoxBounds.w) discard;
  }
  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = max(length(viewVec), 0.01);
  vec3 V = viewVec / viewDist, L = normalize(uSunDir);
  vec3 geomN = normalize(cross(dFdy(vWorldPos), dFdx(vWorldPos)));
  if (uUnifiedCubeMode > 0.5 && (vWallV < 0.995 || (vWallV < 0.9996 && abs(geomN.y) < 0.65))) {
    vec4 sideCol = ftShadeUnifiedCubeSide(V, geomN);
    if (sideCol.a < 0.0) discard;
    fragColor = sideCol;
    return;
  }
  if (geomN.y < 0.0) geomN = -geomN;

  vec2 gxz = vWorldPos.xz - uOriginOffset;
  vec2 trackSlope = vec2(0.0);
  float texFoam = vJacobianFoam;
  if (uTrackMode == 2) {
    vec4 n0 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.x), 0.0));
    vec4 n1 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.y), 1.0));
    vec4 n2 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.z), 2.0));
    trackSlope = (n0.rg * 2.0 - 1.0) * 1.05 + (n1.rg * 2.0 - 1.0) * 1.24 + (n2.rg * 2.0 - 1.0) * 1.32;
    texFoam = max(texFoam, max(n0.a * 0.72, max(n1.a * 0.88, n2.a)));
  } else if (uTrackMode == 1) {
    float ang = uWaveTilingAngle > 1e-4 ? uWaveTilingAngle : 0.6457718;
    float cR = cos(ang), sR = sin(ang), tileM = max(2.0, uBakedParamsA.w);
    float scA = uWaveTilingOffset.x > 0.05 ? uWaveTilingOffset.x : 1.0, scB = uWaveTilingOffset.y > 0.05 ? uWaveTilingOffset.y : 2.7027;
    vec2 uv1 = (gxz / tileM) * scA + uWaveTilingOffset.zw;
    vec2 rotXZ = vec2(cR * gxz.x - sR * gxz.y, sR * gxz.x + cR * gxz.y);
    vec2 uv2 = (rotXZ / tileM) * scB + uWaveTilingOffset.zw + vec2(0.17, 0.43);
    vec4 a = mix(texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.x)), texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.y)), uBakedParamsA.z);
    vec4 b = mix(texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.x)), texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.y)), uBakedParamsB.z);
    vec2 n1 = a.rg * 2.0 - 1.0, n2L = b.rg * 2.0 - 1.0;
    trackSlope = n1 * 0.98 + vec2(cR * n2L.x + sR * n2L.y, -sR * n2L.x + cR * n2L.y) * (0.58 * uBakedParamsB.w);
    texFoam = max(texFoam, max(a.a, b.a * 0.75));
  } else {
    trackSlope = vTrackNormal.xz * 0.58;
  }

  // 双相位 FlowMap 水流场采样（连续权重 clamp(uFlowParams.z, 0..2) 彻底根治静海归零 Bug，并驱动全 3 轨风速微浪）
  float windNorm = clamp((uWindSpeed - 3.0) / 19.0, 0.0, 1.0);
  float windSpeedMul = mix(0.45, 2.05, windNorm), windSlopeMul = mix(0.38, 1.75, windNorm), windFoamMul = mix(0.15, 1.95, windNorm);
  trackSlope *= mix(0.42, 1.65, windNorm);
  vec2 flowMapUv = clamp((vRawLocalXZ - uFlowMapBounds.xy) / max(vec2(1.0), uFlowMapBounds.zw - uFlowMapBounds.xy), vec2(0.002), vec2(0.998));
  vec4 fmSample = texture(uFlowMapTex, flowMapUv);
  vec2 flowDir = (fmSample.rg * 2.0 - 1.0) * fmSample.a * clamp(uFlowParams.z, 0.0, 2.0);
  float flowMag = length(flowDir) * max(0.0, uFlowParams.x);
  vec2 fOff0, fOff1; float fW;
  ftEvalFlowDualPhase(flowDir, fmSample.b, uTime, uFlowParams.y, uFlowParams.x, fOff0, fOff1, fW);

  vec4 flowS = texture(uFlowSpeedNoiseTex, gxz * 0.045 + vec2(uTime * 0.012, -uTime * 0.009) * windSpeedMul);
  vec2 flowOff = (flowS.rg - 0.5) * 0.36; float spd = (0.84 + flowS.b * 0.36) * windSpeedMul;
  vec2 waveAniso = vec2(gxz.x * 0.86, gxz.y * 1.18);
  vec2 rotGxz = vec2(waveAniso.x * 0.82 - waveAniso.y * 0.57, waveAniso.x * 0.57 + waveAniso.y * 0.82);
  vec2 b1Uv = waveAniso * 0.14 + flowOff * 0.50 + vec2(uTime * 0.038, uTime * 0.026) * spd;
  vec2 b2Uv = rotGxz * 0.34 - flowOff * 0.42 + vec2(-uTime * 0.052, uTime * 0.041) * spd;
  vec3 n3Band1 = mix(texture(uNoise3LayersTex, b1Uv + fOff0 * 1.45).rgb, texture(uNoise3LayersTex, b1Uv + fOff1 * 1.45).rgb, fW) - 0.5;
  vec3 n3Band2 = mix(texture(uNoise3LayersTex, b2Uv + fOff0 * 1.90).rgb, texture(uNoise3LayersTex, b2Uv + fOff1 * 1.90).rgb, fW) - 0.5;
  vec2 b3Uv = waveAniso * 0.78 + flowOff * 0.28 + vec2(uTime * 0.082, -uTime * 0.064) * spd;
  vec4 n4Band3 = mix(texture(uNoise4LayersTex, b3Uv + fOff0 * 2.40).rgba, texture(uNoise4LayersTex, b3Uv + fOff1 * 2.40).rgba, fW) - 0.5;
  vec4 n4Band4 = texture(uNoise4LayersTex, rotGxz * 1.62 - flowOff * 0.20 + vec2(-uTime * 0.105, -uTime * 0.086) * spd + mix(fOff0, fOff1, fW) * 1.6) - 0.5;

  float fineAtten = exp(-viewDist * 0.012);
  vec2 micro4Freq = (
    vec2(n3Band1.r - n3Band1.b * 0.45, n3Band1.g - n3Band1.b * 0.45) * 0.34 +
    vec2(n3Band2.g, n3Band2.b - n3Band2.r * 0.35) * 0.46 +
    (n4Band3.rg + n4Band3.ba * 0.60) * (0.52 * fineAtten) + (n4Band4.gb - n4Band4.ra * 0.50) * (0.34 * fineAtten)
  ) * (uMicroNormalStrength * windSlopeMul);

  vec2 nXZ = geomN.xz * 0.85 + trackSlope * (0.32 + 0.42 * vShallowScale) + micro4Freq;
  vec3 N = normalize(vec3(nXZ.x, 1.0, nXZ.y));
  vec3 Nsparkle = normalize(vec3(geomN.xz * 0.55 + trackSlope * 0.24 + micro4Freq * 1.65, 1.0).xzy);
  float ndv = clamp(dot(N, V), 0.001, 1.0), fresnel = clamp(0.022 + 0.76 * pow(1.0 - ndv, 4.8), 0.022, 0.80);
  float fresnelColorT = pow(1.0 - clamp(ndv, 0.0, 1.0), max(0.5, uFresnelColorPower));
  vec3 fresnelWaterColor = mix(uNearWaterColor, uFarWaterColor, fresnelColorT);

  vec3 H = normalize(L + V), glintH = normalize(vec3(L.x * 0.62, max(0.60, L.y), L.z * 0.68) + V);
  vec3 sunSparkles = vec3(0.98, 0.995, 1.0) * ((min(ftGgxD(max(dot(Nsparkle, H), 0.0), 0.11), 95.0) * 0.068 + min(ftGgxD(max(dot(Nsparkle, glintH), 0.0), 0.12), 70.0) * 0.042 + min(ftGgxD(max(dot(N, H), 0.0), 0.28), 2.0) * 0.009) * uSparkleIntensity * mix(0.55, 1.45, windNorm));
  float backLit = pow(clamp(dot(V, normalize(-L + N * 0.52)), 0.0, 1.0), 3.0);
  vec3 rawSss = uSssColor * (smoothstep(0.06, 0.52, vCrestHeight) * (backLit * 0.82 + 0.22) * uSssIntensity * vShallowScale);
  vec3 sssDirect = rawSss / (vec3(1.0) + rawSss);
  vec3 R = reflect(-V, N); R = normalize(vec3(R.x, max(0.015, R.y), R.z));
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
    if (refrBedPos.y > vWorldPos.y - 0.01 || refrRawD <= gl_FragCoord.z + 0.00001) { refrUv = screenUV; refrBedPos = bedWorldPos; refrRawD = rawBedD; }
    float effDepth = refrRawD >= 0.9996 ? 14.0 : max(0.0, vWorldPos.y - refrBedPos.y);
    vec3 refractedLinear = refrRawD >= 0.9996 ? uDeepColor : texture(uSceneColorTex, refrUv).rgb;

    vec2 causUv = (refrBedPos.xz - L.xz * (effDepth / max(0.28, L.y))) * 0.16 + N.xz * 0.28;
    float softDapple = smoothstep(0.32, 0.78, texture(uFractalSimplexTex, causUv + vec2(uTime * 0.028, uTime * 0.019)).r * texture(uNoise3LayersTex, causUv * 1.62 - vec2(uTime * 0.024, -uTime * 0.031)).g * 2.25);
    float cMask = smoothstep(0.05, 0.35, effDepth) * (1.0 - smoothstep(1.2, max(1.8, uCausticsDepth), effDepth)) * exp(-viewDist * 0.011);
    vec3 causticsRgb = vec3(0.14, 0.68, 0.66) * (softDapple * uCausticsIntensity * 0.52 * cMask);

    vec3 transmit = exp(-uAbsorptionSigma * (effDepth / max(0.45, abs(V.y) * 0.74 + 0.26)));
    vec3 bodyScatter = mix(mix(uDeepColor, uShallowColor, exp(-effDepth * 0.62)), fresnelWaterColor, 0.72);
    vec3 turquoiseTint = mix(vec3(0.96, 1.0, 1.0), vec3(0.14, 0.95, 0.88), clamp(effDepth * 0.68, 0.0, 0.94));
    vec3 underwater = (refractedLinear * turquoiseTint + causticsRgb) * transmit + bodyScatter * (vec3(1.0) - transmit) + sssDirect * 0.28;
    vec3 lit = mix(underwater, envReflect * 0.88, fresnel * mix(0.38, 1.0, clamp(effDepth * 0.32, 0.0, 1.0)) * (0.30 + 0.70 * shallowSoft)) + sunSparkles * shallowSoft;

    vec2 fmUv1 = gxz * 0.26 + flowOff * 0.65 + N.xz * 0.16 + vec2(uTime * 0.032, -uTime * 0.024) * windSpeedMul;
    vec2 fmUv2 = rotGxz * 0.42 - flowOff * 0.52 - N.xz * 0.12 + vec2(-uTime * 0.026, uTime * 0.034) * windSpeedMul;
    float fmA = mix(texture(uWindwakerFoamTex, fmUv1 + fOff0 * 1.85).r, texture(uWindwakerFoamTex, fmUv1 + fOff1 * 1.85).r, fW);
    float fmB = mix(texture(uWindwakerFoamTex, fmUv2 + fOff0 * 1.45).r, texture(uWindwakerFoamTex, fmUv2 + fOff1 * 1.45).r, fW);
    float windwakerLace = fmA * 0.58 + fmB * 0.54;
    float shoreProx = (1.0 - smoothstep(0.02, max(0.24, uFoamDepth), effDepth)) * smoothstep(0.004, 0.04, effDepth);
    float shoreCut = mix(0.92, 0.48, shoreProx * (0.62 + 0.38 * (0.5 + 0.5 * sin(effDepth * 10.5 - uTime * 2.3 + flowS.a * 4.2))));
    float shoreFoam = smoothstep(shoreCut, shoreCut + 0.16, windwakerLace) * shoreProx * 0.78;
    float crestFactor = smoothstep(0.42, 0.88, texFoam) * smoothstep(0.14, 0.54, vCrestHeight);
    float crestFoam = smoothstep(0.58, 0.86, windwakerLace * (0.55 + 0.68 * crestFactor)) * crestFactor * shallowSoft * 0.42 * windFoamMul;
    float windWhitecap = smoothstep(0.48, 0.86, windwakerLace * mix(0.65, 1.25, windNorm)) * smoothstep(0.32, 0.96, windNorm) * smoothstep(-0.04, 0.42, vCrestHeight) * shallowSoft * 0.46;
    float flowStreak = smoothstep(0.54, 0.88, windwakerLace) * clamp(flowMag * 0.68, 0.0, 0.55) * shallowSoft * 0.42;
    float totalFoam = clamp(shoreFoam + crestFoam + windWhitecap + flowStreak, 0.0, 0.88);
    lit = mix(lit, uFoamColor * (0.82 + 0.18 * max(dot(N, L), 0.25)), totalFoam);
    lit = mix(uSkyHorizonColor * 0.90, lit, clamp(exp(-viewDist * 0.0016), 0.20, 1.0));
    fragColor = vec4(pow(ftAcesTonemap(lit), vec3(1.0 / 2.2)), clamp(shoreFade + totalFoam * 0.6, 0.0, 1.0));
    return;
  }
  vec3 fallbackBody = mix(mix(uDeepColor, uShallowColor, 0.35), fresnelWaterColor, 0.78);
  fragColor = vec4(pow(ftAcesTonemap(mix(fallbackBody + sssDirect * 0.4, envReflect, fresnel) + sunSparkles), vec3(1.0 / 2.2)), 0.94);
}
`;

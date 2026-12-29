// FtWater2OpticalShaders.js — FTWater 2.0 统一物理光学着色层（迎光浪尖翡翠 SSS + 色散网状焦散 + Beer-Lambert 光谱吸收 + 防穿帮折射 + 真实环境反射/粗 SSR，决策 #136 Wave 2 · <=375L）。
// 两轨（WebGPU 3 级联 JONSWAP FFT / Blender 64 帧零发热烘焙 / 解析 Gerstner 保底）100% 共用同一光学管线，GLSL 300 es + WGSL 双轨通过 audit:shaders 门禁。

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
uniform vec2 uOriginOffset;
uniform float uWaterLevelY;
uniform float uTime;
uniform int uTrackMode;
uniform float uWaveAmp;
uniform float uChoppiness;
uniform sampler2DArray uWaveDispArrayTex;
uniform vec4 uBakedParamsA;
uniform vec4 uBakedParamsB;
uniform vec3 uBakedMinDisp;
uniform vec3 uBakedMaxDisp;
uniform vec3 uFftCascadeLengths;
uniform vec3 uFftMaxRanges;
uniform vec4 uSeabedShape;

out vec3 vWorldPos;
out vec3 vTrackNormal;
out float vCrestHeight;
out float vJacobianFoam;
out float vShallowScale;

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
  disp = vec3(0.0);
  vec2 slope = vec2(0.0);
  float crest = 0.0;
  vec4 waves[6] = vec4[6](
    vec4(0.32, 0.94, 0.21, 26.0), vec4(-0.26, 0.96, 0.16, 16.5), vec4(0.68, 0.73, 0.13, 10.8),
    vec4(-0.55, 0.83, 0.10, 7.1), vec4(0.86, 0.51, 0.07, 4.6), vec4(-0.78, 0.62, 0.05, 2.9)
  );
  for (int i = 0; i < 6; i++) {
    vec2 d = normalize(waves[i].xy);
    float k = 6.2831853 / waves[i].w;
    float st = waves[i].z, a = st / k;
    float ph = k * dot(d, gxz) - sqrt(9.81 * k) * t;
    float s = sin(ph), c = cos(ph);
    disp.xz += d * (a * c * uChoppiness);
    disp.y += a * s;
    slope += d * (st * c);
    crest += max(0.0, s) * st;
  }
  nrm = normalize(vec3(-slope.x, 1.0, -slope.y));
  foam = clamp((crest - 0.22) * 1.95, 0.0, 1.0);
}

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
  vec2 gxz = localXZ - uOriginOffset;

  float shallowScale = smoothstep(0.0, max(0.25, uClipmapParams.w), ftEstimateCoastalDepth(gxz));
  vec3 disp = vec3(0.0), trkN = vec3(0.0, 1.0, 0.0);
  float jacFoam = 0.0;

  if (uTrackMode == 2) {
    vec4 c0 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.x), 0.0), 0.0);
    vec4 c1 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.y), 1.0), 0.0);
    vec4 c2 = textureLod(uWaveDispArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.z), 2.0), 0.0);
    vec3 rClamp = min(uFftMaxRanges, vec3(0.14, 0.36, 0.68));
    vec3 fftD = (c0.rgb * 2.0 - 1.0) * (rClamp.x * 0.75)
      + (c1.rgb * 2.0 - 1.0) * (rClamp.y * 0.95)
      + (c2.rgb * 2.0 - 1.0) * (rClamp.z * 1.10);
    float swellPh1 = dot(gxz, vec2(0.052, 0.215)) + uTime * 1.45;
    float swellPh2 = dot(gxz, vec2(-0.078, 0.155)) + uTime * 1.12;
    vec3 coastSwell = vec3(
      -0.08 * cos(swellPh1) + 0.05 * cos(swellPh2),
      0.24 * sin(swellPh1) + 0.14 * sin(swellPh2),
      -0.20 * cos(swellPh1) * uChoppiness
    );
    disp = fftD + coastSwell;
    trkN = normalize(vec3(
      -(0.24 * 0.052 * cos(swellPh1) - 0.14 * 0.078 * cos(swellPh2)),
      1.0,
      -(0.24 * 0.215 * cos(swellPh1) + 0.14 * 0.155 * cos(swellPh2))
    ));
    jacFoam = clamp(max(c1.a * 0.72, c2.a * 0.88), 0.0, 1.0);
  } else if (uTrackMode == 1) {
    const float c37 = 0.79863551; const float s37 = 0.60181502;
    float tileM = max(2.0, uBakedParamsA.w);
    vec2 rotXZ = vec2(c37 * gxz.x - s37 * gxz.y, s37 * gxz.x + c37 * gxz.y);
    vec4 s1 = ftSampleArrayLerp(gxz / tileM, uBakedParamsA.x, uBakedParamsA.y, uBakedParamsA.z);
    vec4 s2 = ftSampleArrayLerp(rotXZ / (tileM * 0.37) + vec2(0.17, 0.43), uBakedParamsB.x, uBakedParamsB.y, uBakedParamsB.z);
    vec3 d1 = mix(uBakedMinDisp, uBakedMaxDisp, s1.rgb);
    vec3 d2L = mix(uBakedMinDisp, uBakedMaxDisp, s2.rgb) * (0.37 * uBakedParamsB.w);
    vec2 d2XZ = vec2(c37 * d2L.x + s37 * d2L.z, -s37 * d2L.x + c37 * d2L.z);
    disp = vec3(d1.x + d2XZ.x, (d1.y + d2L.y) * 1.18, d1.z + d2XZ.y);
    jacFoam = clamp(max(s1.a, s2.a * 0.78), 0.0, 1.0);
  } else {
    ftEvalGerstner6(gxz, uTime, disp, trkN, jacFoam);
  }

  float ampScale = uWaveAmp * (0.06 + 0.94 * shallowScale);
  vec3 worldPos = vec3(localXZ.x + disp.x * ampScale * 0.82, uWaterLevelY + disp.y * ampScale, localXZ.y + disp.z * ampScale * 0.82);
  vWorldPos = worldPos;
  vTrackNormal = trkN;
  vCrestHeight = disp.y * shallowScale;
  vJacobianFoam = jacFoam * shallowScale;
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
in float vCrestHeight;
in float vJacobianFoam;
in float vShallowScale;

uniform sampler2DArray uWaveNormArrayTex;
uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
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

out vec4 fragColor;

float ftHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float ftNoise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(ftHash21(i), ftHash21(i + vec2(1.0, 0.0)), u.x), mix(ftHash21(i + vec2(0.0, 1.0)), ftHash21(i + vec2(1.0, 1.0)), u.x), u.y);
}

float ftCausticFilament(vec2 p, float t) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 h = vec2(ftHash21(i + g), ftHash21(i + g + vec2(17.3, 41.9)));
      vec2 o = g + 0.5 + 0.43 * sin(t + 6.28318 * h) - f;
      float d = dot(o, o);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  return pow(clamp(1.0 - smoothstep(0.0, 0.22, sqrt(d2) - sqrt(d1)), 0.0, 1.0), 2.5);
}

vec3 ftReconstructWorldPos(vec2 uv, float d01) {
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, d01 * 2.0 - 1.0, 1.0);
  return wp.xyz / max(abs(wp.w), 1e-5);
}

vec3 ftEvalTrueSkyReflection(vec3 R, vec3 L) {
  float up = clamp(R.y, 0.0, 1.0);
  vec3 sky = mix(uSkyHorizonColor, uSkyZenithColor, pow(up, 0.52));
  float sunAzimuth = pow(max(dot(normalize(vec3(R.x, max(0.03, R.y), R.z)), L), 0.0), 10.0);
  sky += vec3(1.0, 0.74, 0.42) * sunAzimuth * (1.0 - up * 0.7) * 0.42;
  sky += vec3(1.0, 0.94, 0.78) * pow(max(dot(R, L), 0.0), 180.0) * 1.45;
  return sky;
}

vec3 ftAcesTonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 gxz = vWorldPos.xz - uOriginOffset;
  // 由真实 3D 顶点位移曲面偏导重建几何宏法线，再叠合高频级联斜率细节（波峰背光/迎光立体感拉满）
  vec3 geomN = normalize(cross(dFdy(vWorldPos), dFdx(vWorldPos)));
  if (geomN.y < 0.0) geomN = -geomN;
  vec2 detailXZ = vec2(0.0);
  float texFoam = vJacobianFoam;

  if (uTrackMode == 2) {
    vec4 n0 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.x), 0.0));
    vec4 n1 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.y), 1.0));
    vec4 n2 = texture(uWaveNormArrayTex, vec3(gxz / max(1.0, uFftCascadeLengths.z), 2.0));
    detailXZ = ((n0.rg * 2.0 - 1.0) * 1.15 + (n1.rg * 2.0 - 1.0) * 1.45 + (n2.rg * 2.0 - 1.0) * 1.65);
    texFoam = max(texFoam, max(n1.a * 0.85, n2.a));
  } else if (uTrackMode == 1) {
    const float c37 = 0.79863551; const float s37 = 0.60181502;
    float tileM = max(2.0, uBakedParamsA.w);
    vec2 uv1 = gxz / tileM;
    vec2 rotXZ = vec2(c37 * gxz.x - s37 * gxz.y, s37 * gxz.x + c37 * gxz.y);
    vec2 uv2 = rotXZ / (tileM * 0.37) + vec2(0.17, 0.43);
    vec4 a = mix(texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.x)), texture(uWaveNormArrayTex, vec3(uv1, uBakedParamsA.y)), uBakedParamsA.z);
    vec4 b = mix(texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.x)), texture(uWaveNormArrayTex, vec3(uv2, uBakedParamsB.y)), uBakedParamsB.z);
    vec2 n1 = a.rg * 2.0 - 1.0, n2L = b.rg * 2.0 - 1.0;
    detailXZ = n1 * 1.05 + vec2(c37 * n2L.x + s37 * n2L.y, -s37 * n2L.x + c37 * n2L.y) * (0.62 * uBakedParamsB.w);
    texFoam = max(texFoam, max(a.a, b.a * 0.75));
  } else {
    detailXZ = vTrackNormal.xz * 0.65;
  }

  vec2 micro = vec2(
    ftNoise2(gxz * 2.3 + vec2(uTime * 0.55, -uTime * 0.36)) - 0.5,
    ftNoise2(gxz * 5.2 + vec2(-uTime * 0.42, uTime * 0.61)) - 0.5
  ) * 0.16;
  vec2 nXZ = geomN.xz * 0.95 + detailXZ * (0.28 + 0.52 * vShallowScale) + micro * (0.35 + 0.45 * vShallowScale);
  vec3 N = normalize(vec3(nXZ.x, 1.0, nXZ.y));

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = max(length(viewVec), 0.01);
  vec3 V = viewVec / viewDist, L = normalize(uSunDir), H = normalize(L + V);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = clamp(0.02 + 0.86 * pow(1.0 - ndv, 5.2), 0.02, 0.88);

  // 1. 迎光浪尖翡翠次表面散射 SSS（柔和能量软钳制，通透翡翠玻璃质感绝不过曝荧光化）
  float backLit = pow(clamp(dot(V, normalize(-L + N * 0.55)), 0.0, 1.0), 3.2);
  float crestRidge = smoothstep(0.10, 0.58, vCrestHeight);
  float frontSlope = clamp(0.48 - dot(N, L), 0.0, 1.0);
  vec3 rawSss = uSssColor * (crestRidge * (backLit * 0.85 + frontSlope * 0.34) * uSssIntensity * vShallowScale);
  vec3 sssDirect = rawSss / (vec3(1.0) + rawSss * 1.15);

  // 2. 真实深蔚蓝环境反射 + 粗粒度 5 步 SSR + 锐利太阳粼粼星芒
  vec3 R = reflect(-V, N);
  R = normalize(vec3(R.x, max(0.02, R.y), R.z));
  vec3 envReflect = ftEvalTrueSkyReflection(R, L);
  float ndh = max(dot(N, H), 0.0);
  vec3 sunGlitter = vec3(1.0, 0.94, 0.80) * (pow(ndh, 72.0) * 0.26 + pow(ndh, 640.0) * 3.8);

  if (uHasSceneCapture > 0.5) {
    vec2 screenUV = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float ssrHit = 0.0;
    vec3 ssrCol = vec3(0.0);
    for (int s = 1; s <= 5; s++) {
      vec3 marchPos = vWorldPos + R * (float(s) * 2.1);
      vec4 clipP = uViewProj * vec4(marchPos, 1.0);
      vec2 mUv = (clipP.xy / max(abs(clipP.w), 1e-4)) * 0.5 + 0.5;
      if (mUv.x > 0.01 && mUv.x < 0.99 && mUv.y > 0.01 && mUv.y < 0.99 && clipP.w > 0.0) {
        float sceneD = texture(uSceneDepthTex, mUv).r;
        if (sceneD < 0.9995) {
          vec3 hitPos = ftReconstructWorldPos(mUv, sceneD);
          if (hitPos.y > vWorldPos.y + 0.08 && abs(hitPos.y - marchPos.y) < 2.5) {
            ssrCol = pow(texture(uSceneColorTex, mUv).rgb, vec3(2.2));
            ssrHit = smoothstep(0.01, 0.14, min(min(mUv.x, 1.0 - mUv.x), min(mUv.y, 1.0 - mUv.y))) * 0.74;
            break;
          }
        }
      }
    }
    envReflect = mix(envReflect, ssrCol, ssrHit);

    float rawBedD = texture(uSceneDepthTex, screenUV).r;
    vec3 bedWorldPos = ftReconstructWorldPos(screenUV, rawBedD);
    float vertDepth = max(0.0, vWorldPos.y - bedWorldPos.y);
    float shoreFade = smoothstep(0.0, max(0.06, uShoreFadeDepth), vertDepth);
    float shallowSoft = smoothstep(0.0, max(0.16, uShoreFadeDepth * 2.0), vertDepth);

    vec2 refrUv = clamp(screenUV + N.xz * (uRefractionStrength * shallowSoft / max(1.0, viewDist * 0.055)), vec2(0.002), vec2(0.998));
    float refrRawD = texture(uSceneDepthTex, refrUv).r;
    vec3 refrBedPos = ftReconstructWorldPos(refrUv, refrRawD);
    if (refrBedPos.y > vWorldPos.y - 0.012 || refrRawD <= gl_FragCoord.z + 0.00001) {
      refrUv = screenUV;
      refrBedPos = bedWorldPos;
    }
    float effDepth = max(0.0, vWorldPos.y - refrBedPos.y);
    vec3 refractedLinear = pow(texture(uSceneColorTex, refrUv).rgb, vec3(2.2));

    vec2 causticProj = refrBedPos.xz - L.xz * (effDepth / max(0.26, L.y));
    vec2 dispShift = N.xz * 0.022 + vec2(0.007, -0.005);
    float cR = ftCausticFilament(causticProj * 1.28 + dispShift + vec2(uTime * 0.16, uTime * 0.11), uTime * 1.22) * 0.68
      + ftCausticFilament(causticProj * 2.15 + dispShift - vec2(uTime * 0.12, -uTime * 0.14), uTime * 1.48) * 0.42;
    float cG = ftCausticFilament(causticProj * 1.28 + vec2(uTime * 0.16, uTime * 0.11), uTime * 1.22) * 0.68
      + ftCausticFilament(causticProj * 2.15 - vec2(uTime * 0.12, -uTime * 0.14), uTime * 1.48) * 0.42;
    float cB = ftCausticFilament(causticProj * 1.28 - dispShift + vec2(uTime * 0.16, uTime * 0.11), uTime * 1.22) * 0.68
      + ftCausticFilament(causticProj * 2.15 - dispShift - vec2(uTime * 0.12, -uTime * 0.14), uTime * 1.48) * 0.42;
    float cMask = smoothstep(0.06, 0.34, effDepth) * (1.0 - smoothstep(0.85, max(1.3, uCausticsDepth), effDepth)) * exp(-viewDist * 0.009);
    vec3 causticsRgb = vec3(cR * 1.06, cG * 1.02, cB * 0.95) * (uCausticsIntensity * 1.38 * cMask);

    vec3 transmit = exp(-uAbsorptionSigma * (effDepth / max(0.32, abs(V.y) * 0.65 + 0.35)));
    vec3 bodyScatter = mix(uDeepColor, uShallowColor, exp(-effDepth * 0.34));
    vec3 underwater = (refractedLinear + causticsRgb) * transmit + bodyScatter * (vec3(1.0) - transmit) + sssDirect * 0.72;
    vec3 lit = mix(underwater, envReflect, fresnel * (0.34 + 0.66 * shallowSoft)) + sunGlitter * shallowSoft + sssDirect * 0.18;

    float bLow = ftNoise2(gxz * 3.2 + N.xz * 1.6 + vec2(uTime * 0.15, -uTime * 0.19));
    float bMid = ftNoise2(gxz * 11.5 - vec2(uTime * 0.34, uTime * 0.26));
    float bFine = ftNoise2(gxz * 26.0 + vec2(uTime * 0.48, -uTime * 0.38));
    float bubble = clamp(bMid * 0.52 + bFine * 0.48, 0.0, 1.0);
    float lacy = pow(bubble, 1.45);
    float lap = 0.5 + 0.5 * sin(effDepth * 14.0 - uTime * 2.7 + bLow * 3.6);
    float shoreBand = smoothstep(0.015, 0.11, effDepth) * (1.0 - smoothstep(0.12, max(0.24, uFoamDepth * 0.78), effDepth));
    float shoreThresh = mix(0.74, 0.38, shoreBand * (0.45 + 0.55 * lap));
    float shoreFoam = smoothstep(shoreThresh, shoreThresh + 0.18, lacy) * shoreBand * 0.82;
    float crestMask = smoothstep(0.48, 0.88, texFoam) * smoothstep(0.24, 0.62, vCrestHeight);
    float whitecap = smoothstep(0.42, 0.78, crestMask * (0.35 + 0.85 * lacy)) * shallowSoft * 0.72;
    float totalFoam = clamp(shoreFoam + whitecap, 0.0, 0.85);
    lit = mix(lit, uFoamColor * (0.78 + 0.22 * max(dot(N, L), 0.25)), totalFoam);

    lit = mix(uSkyHorizonColor * 0.88, lit, clamp(exp(-viewDist * 0.0018), 0.18, 1.0));
    fragColor = vec4(pow(ftAcesTonemap(lit), vec3(1.0 / 2.2)), clamp(shoreFade + totalFoam * 0.58, 0.0, 1.0));
    return;
  }

  vec3 fallbackLit = mix(mix(uShallowColor, uDeepColor, 0.72) + sssDirect, envReflect, fresnel) + sunGlitter;
  fragColor = vec4(pow(ftAcesTonemap(fallbackLit), vec3(1.0 / 2.2)), 0.94);
}
`;

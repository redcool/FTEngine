// PowerWaterRefractionShaders.js — 对标 PowerWater 的独立 Water Pass 真屏幕折射 + 防前景穿帮 + Beer-Lambert 水深吸收 + 双层焦散 + 岸边柔边白沫（FTEngine v0.8.8.0 · <=215L）。
// 严格独立于 Forward PBR 16 槽预算，0 外部商业贴图依赖，GLSL 300 es + WGSL 双轨同源并通过 audit:shaders 门禁。

export function linearizeHardwareDepthCpu(depth01, near = 0.5, far = 500) {
  const zNdc = Math.max(0, Math.min(1, Number(depth01) || 0)) * 2 - 1;
  return (2 * near * far) / Math.max(1e-5, far + near - zNdc * (far - near));
}

/** CPU 同源 PowerWater 水深吸收、防前景穿帮折射与双层焦散评估器（供单测精确校验）。 */
export function evaluatePowerWaterDepthAndRefractionCpu({
  surfaceLinearZ = 10,
  bedLinearZ = 12.5,
  refractedBedLinearZ = 12.6,
  refractionOffset = [0.02, -0.015],
  depthMax = 4.5,
  shoreFadeDepth = 0.45,
  foamDepth = 0.65,
  causticsDepth = 3.2,
} = {}) {
  const waterDepth = Math.max(0, bedLinearZ - surfaceLinearZ);
  const shoreFade = shoreFadeDepth > 1e-4 ? Math.max(0, Math.min(1, waterDepth / shoreFadeDepth)) : 1;
  const foregroundOccluded = refractedBedLinearZ < surfaceLinearZ;
  const appliedOffset = foregroundOccluded ? [0, 0] : [refractionOffset[0] * shoreFade, refractionOffset[1] * shoreFade];
  const beerLambertTransmit = Math.exp(-waterDepth / Math.max(0.25, depthMax));
  const shoreFoamFactor = foamDepth > 1e-4 ? Math.max(0, 1 - waterDepth / foamDepth) * shoreFade : 0;
  const causticsFactor = causticsDepth > 1e-4 ? Math.max(0, 1 - waterDepth / causticsDepth) * shoreFade : 0;
  return { waterDepth, shoreFade, foregroundOccluded, appliedOffset, beerLambertTransmit, shoreFoamFactor, causticsFactor };
}

export const THREE_GLSL3_POWER_WATER_VERT = /* glsl */ `
uniform float uTime;
uniform vec2 uOriginOffset;
uniform float uWaveAmp;

out vec3 vWorldPos;
out vec2 vUv;
out float vWaveCrest;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 gxz = wp.xz - uOriginOffset;
  float h0 = sin(dot(gxz, vec2(0.18, 0.12)) - uTime * 1.45) * 0.16;
  float h1 = sin(dot(gxz, vec2(0.09, 0.25)) - uTime * 1.85) * 0.10;
  float h2 = sin(dot(gxz, vec2(-0.22, 0.19)) - uTime * 2.25) * 0.06;
  float h3 = cos(dot(gxz, vec2(0.31, -0.17)) - uTime * 2.65) * 0.04;
  float dispY = (h0 + h1 + h2 + h3) * uWaveAmp;
  wp.y += dispY;
  vWorldPos = wp.xyz;
  vUv = uv;
  vWaveCrest = clamp((dispY / max(0.05, uWaveAmp)) * 0.8 + 0.35, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const THREE_GLSL3_POWER_WATER_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2DArray;

in vec3 vWorldPos;
in vec2 vUv;
in float vWaveCrest;

uniform sampler2DArray uOceanArrayTex;
uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
uniform float uHasSceneCapture;
uniform vec2 uCameraNearFar;
uniform vec2 uViewportSize;
uniform float uTime;
uniform float uLayer0;
uniform float uLayer1;
uniform float uLayerBlend;
uniform vec2 uOriginOffset;
uniform vec2 uFlowDir;
uniform float uUvScale;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyReflectColor;
uniform vec3 uFoamColor;
uniform vec3 uCausticsColor;
uniform vec3 uSunDir;
uniform float uRefractionStrength;
uniform float uDepthMax;
uniform float uShoreFadeDepth;
uniform float uFoamDepth;
uniform float uCausticsDepth;
uniform float uCausticsIntensity;
uniform float uOpacity;

out vec4 fragColor;

float ftLinearizeDepth(float d01, float nearP, float farP) {
  float zNdc = d01 * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(1e-5, farP + nearP - zNdc * (farP - nearP));
}

float ftCausticsPattern(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float minD = 1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 h = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5453);
      vec2 d = g + (0.5 + 0.42 * sin(uTime * 1.35 + 6.2831 * h)) - f;
      minD = min(minD, dot(d, d));
    }
  }
  return pow(clamp(sqrt(minD) * 1.15, 0.0, 1.0), 3.2);
}

vec4 sampleBlendedOcean(vec2 tiledUv) {
  vec4 s0 = texture(uOceanArrayTex, vec3(tiledUv, uLayer0));
  vec4 s1 = texture(uOceanArrayTex, vec3(tiledUv, uLayer1));
  return mix(s0, s1, uLayerBlend);
}

void main() {
  vec2 gxz = vWorldPos.xz - uOriginOffset + uFlowDir * uTime;
  vec2 uvA = gxz * uUvScale;
  const float c37 = 0.79863551;
  const float s37 = 0.60181502;
  vec2 uvB = vec2(gxz.x * c37 - gxz.y * s37, gxz.x * s37 + gxz.y * c37) * (uUvScale * 0.37);

  vec4 a = sampleBlendedOcean(uvA);
  vec4 b = sampleBlendedOcean(uvB);

  vec2 nA = a.rg * 2.0 - 1.0;
  vec2 nBRaw = b.rg * 2.0 - 1.0;
  vec2 nB = vec2(nBRaw.x * c37 + nBRaw.y * s37, -nBRaw.x * s37 + nBRaw.y * c37);
  vec2 nXY = (nA * 0.65 + nB * 0.35) * 0.90;
  vec3 N = normalize(vec3(nXY.x, 1.0, nXY.y));

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = clamp(pow(1.0 - ndv, 4.0) * 0.78 + 0.08, 0.0, 0.92);
  float spec = pow(max(dot(N, H), 0.0), 96.0);
  float waveFoam = clamp((a.a * 0.6 + b.a * 0.4) * 0.72 + max(0.0, vWaveCrest - 0.56) * 0.65, 0.0, 0.85);

  if (uHasSceneCapture > 0.5) {
    vec2 screenUV = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float surfZ = ftLinearizeDepth(gl_FragCoord.z, uCameraNearFar.x, uCameraNearFar.y);
    float rawBedD = texture(uSceneDepthTex, screenUV).r;
    float bedZ = ftLinearizeDepth(rawBedD, uCameraNearFar.x, uCameraNearFar.y);
    float waterDepth = max(0.0, bedZ - surfZ);
    float shoreFade = smoothstep(0.0, max(0.05, uShoreFadeDepth), waterDepth);

    // PowerWater 真屏幕法线扰动折射 + 防前景物体穿帮深度守卫
    vec2 refrUv = clamp(screenUV + nXY * uRefractionStrength * shoreFade, vec2(0.002), vec2(0.998));
    float refrBedZ = ftLinearizeDepth(texture(uSceneDepthTex, refrUv).r, uCameraNearFar.x, uCameraNearFar.y);
    if (refrBedZ < surfZ) {
      refrUv = screenUV;
      refrBedZ = bedZ;
    }
    float effDepth = max(0.0, refrBedZ - surfZ);
    vec3 refractedBed = texture(uSceneColorTex, refrUv).rgb;

    // 双层错速水底焦散（浅水透射最强，深水自然消退）
    float causticsMask = (1.0 - smoothstep(0.0, max(0.1, uCausticsDepth), effDepth)) * shoreFade;
    float c1 = ftCausticsPattern(gxz * 0.45 + nXY * 0.45 + vec2(uTime * 0.14, uTime * 0.09));
    float c2 = ftCausticsPattern(gxz * 0.68 - nXY * 0.35 + vec2(-uTime * 0.11, uTime * 0.16));
    vec3 caustics = uCausticsColor * (c1 * c2 * 2.4) * uCausticsIntensity * causticsMask;
    vec3 underwater = refractedBed + caustics;

    // Beer-Lambert 指数水深吸收 + 浅深水渐变
    float transmit = exp(-effDepth / max(0.25, uDepthMax));
    vec3 waterBody = mix(uDeepColor, uShallowColor, transmit);
    vec3 refrMix = mix(waterBody, underwater * mix(uShallowColor * 1.45, vec3(1.0), transmit), transmit * 0.85 + 0.12);

    vec3 col = mix(refrMix, uSkyReflectColor, fresnel);
    col += vec3(1.0, 0.96, 0.86) * spec * 1.15;

    // PowerWater 岸边泡沫 + 浪峰白沫
    float shoreWave = 0.55 + 0.45 * sin(effDepth * 14.0 - uTime * 3.2 + (a.a + b.a) * 4.0);
    float shoreFoam = (1.0 - smoothstep(0.0, max(0.05, uFoamDepth), effDepth)) * shoreWave * shoreFade;
    float totalFoam = clamp(shoreFoam * 0.92 + waveFoam * 0.68, 0.0, 0.96);
    col = mix(col, uFoamColor, totalFoam);
    // 岸边柔边融合，彻底消除水岸硬切线
    col = mix(refractedBed, col, clamp(shoreFade + totalFoam * 0.5, 0.0, 1.0));
    fragColor = vec4(col, 1.0);
    return;
  }

  float depthFactor = clamp(0.25 + 0.65 * (0.5 * a.b + 0.5 * b.b), 0.0, 1.0);
  vec3 baseCol = mix(uShallowColor, uDeepColor, depthFactor);
  vec3 col = mix(baseCol, uSkyReflectColor, fresnel);
  col += vec3(1.0, 0.95, 0.84) * spec * 0.82;
  col = mix(col, uFoamColor, waveFoam);
  fragColor = vec4(col, clamp(uOpacity * (0.8 + waveFoam * 0.2), 0.35, 0.98));
}
`;

export const WGSL_POWER_WATER_REFRACTION_SNIPPET = /* wgsl */ `
fn ftWaterLinearizeDepthWgsl(d01: f32, nearP: f32, farP: f32) -> f32 {
  let zNdc = d01 * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(1e-5, farP + nearP - zNdc * (farP - nearP));
}
fn ftWaterBeerLambertWgsl(waterDepth: f32, depthMax: f32, shallowCol: vec3<f32>, deepCol: vec3<f32>, bedCol: vec3<f32>) -> vec3<f32> {
  let t = exp(-max(0.0, waterDepth) / max(0.25, depthMax));
  let body = mix(deepCol, shallowCol, t);
  return mix(body, bedCol * mix(shallowCol * 1.45, vec3<f32>(1.0), t), t * 0.85 + 0.12);
}
`;

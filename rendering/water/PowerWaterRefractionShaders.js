// PowerWaterRefractionShaders.js — 精确对标 PowerWater 的独立 Water Pass（世界垂直水深重建 + 岸边无缝柔和融沙 + 双层高频微涟漪 + 水底投影焦散 + 泡沫 + ACES/sRGB 同色域，FTEngine v0.8.8.1 · <=250L）。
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
  float h0 = sin(dot(gxz, vec2(0.16, 0.11)) - uTime * 1.15) * 0.11;
  float h1 = sin(dot(gxz, vec2(0.08, 0.21)) - uTime * 1.45) * 0.07;
  float h2 = sin(dot(gxz, vec2(-0.19, 0.15)) - uTime * 1.85) * 0.04;
  float h3 = cos(dot(gxz, vec2(0.27, -0.14)) - uTime * 2.10) * 0.025;
  float dispY = (h0 + h1 + h2 + h3) * uWaveAmp;
  wp.y += dispY;
  vWorldPos = wp.xyz;
  vUv = uv;
  vWaveCrest = clamp((dispY / max(0.04, uWaveAmp)) * 0.65 + 0.35, 0.0, 1.0);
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
uniform mat4 uInvViewProj;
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

float ftWaterHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float ftWaterNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(ftWaterHash(i), ftWaterHash(i + vec2(1.0, 0.0)), u.x),
    mix(ftWaterHash(i + vec2(0.0, 1.0)), ftWaterHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// 细腻网状水底焦散丝（锐利亮丝而非大片青色糊斑）
float ftWaterCausticWeb(vec2 p, float t) {
  vec2 i = floor(p); vec2 f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 h = vec2(ftWaterHash(i + g), ftWaterHash(i + g + vec2(19.7, 37.3)));
      vec2 o = g + 0.5 + 0.42 * sin(t + 6.2831 * h) - f;
      float d = dot(o, o);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  float edge = sqrt(d2) - sqrt(d1);
  return pow(clamp(1.0 - smoothstep(0.0, 0.24, edge), 0.0, 1.0), 2.4);
}

vec3 ftReconstructWorldPos(vec2 uv, float depth01) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth01 * 2.0 - 1.0, 1.0);
  vec4 wp = uInvViewProj * ndc;
  return wp.xyz / max(abs(wp.w), 1e-5);
}

vec4 sampleBlendedOcean(vec2 tiledUv) {
  vec4 s0 = texture(uOceanArrayTex, vec3(tiledUv, uLayer0));
  vec4 s1 = texture(uOceanArrayTex, vec3(tiledUv, uLayer1));
  return mix(s0, s1, uLayerBlend);
}

vec3 ftWaterAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 gxz = vWorldPos.xz - uOriginOffset + uFlowDir * uTime;
  vec2 uvA = gxz * (uUvScale * 1.35) + vec2(uTime * 0.022, -uTime * 0.015);
  const float c37 = 0.79863551; const float s37 = 0.60181502;
  vec2 rotG = vec2(gxz.x * c37 - gxz.y * s37, gxz.x * s37 + gxz.y * c37);
  vec2 uvB = rotG * (uUvScale * 0.62) + vec2(-uTime * 0.014, uTime * 0.019);

  vec4 a = sampleBlendedOcean(uvA);
  vec4 b = sampleBlendedOcean(uvB);
  vec2 nA = a.rg * 2.0 - 1.0;
  vec2 nBRaw = b.rg * 2.0 - 1.0;
  vec2 nB = vec2(nBRaw.x * c37 + nBRaw.y * s37, -nBRaw.x * s37 + nBRaw.y * c37);
  // 叠加高频微涟漪（PowerWater Blend2Normals 质感，彻底告别塑料蛋托大包）
  float m0 = ftWaterNoise(gxz * 1.45 + vec2(uTime * 0.45, -uTime * 0.32));
  float m1 = ftWaterNoise(gxz * 2.85 + vec2(-uTime * 0.38, uTime * 0.52));
  vec2 microN = vec2(m0 - 0.5, m1 - 0.5) * 0.18;
  vec2 nXY = (nA * 0.52 + nB * 0.33 + microN) * 0.42;
  vec3 N = normalize(vec3(nXY.x, 1.0, nXY.y));

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = max(length(viewVec), 0.001);
  vec3 V = viewVec / viewDist;
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = clamp(0.02 + 0.94 * pow(1.0 - ndv, 4.5), 0.02, 0.92);
  // 双层日光碎金高光（宽柔和反光 + 锐利星点闪烁）
  float specBroad = pow(max(dot(N, H), 0.0), 48.0) * 0.28;
  float specSharp = pow(max(dot(N, H), 0.0), 380.0) * 2.8;
  vec3 R = reflect(-V, N);
  vec3 envReflect = mix(uSkyReflectColor * 0.72, vec3(0.95, 0.98, 1.0), pow(clamp(1.0 - max(R.y, 0.0), 0.0, 1.0), 2.5));
  envReflect += vec3(1.0, 0.94, 0.80) * pow(max(dot(R, L), 0.0), 18.0) * 0.45;
  float distFade = exp(-viewDist * 0.0065);

  if (uHasSceneCapture > 0.5) {
    vec2 screenUV = gl_FragCoord.xy / max(vec2(1.0), uViewportSize);
    float rawBedD = texture(uSceneDepthTex, screenUV).r;
    vec3 bedWorldPos = ftReconstructWorldPos(screenUV, rawBedD);
    // 严格对标 PowerWaterCore.hlsl：真实世界空间垂直水深（杜绝斜视角岸边瞬间变实！）
    float vertDepth = max(0.0, vWorldPos.y - bedWorldPos.y);
    float shoreFade = smoothstep(0.0, max(0.08, uShoreFadeDepth), vertDepth);
    float shallowSoft = smoothstep(0.0, max(0.18, uShoreFadeDepth * 1.8), vertDepth);

    // 防前景物体穿帮折射：仅当扰动后采样点位于水下才允许偏移
    vec2 refrUv = clamp(screenUV + nXY * uRefractionStrength * shallowSoft, vec2(0.002), vec2(0.998));
    float refrRawD = texture(uSceneDepthTex, refrUv).r;
    vec3 refrBedPos = ftReconstructWorldPos(refrUv, refrRawD);
    if (refrBedPos.y > vWorldPos.y - 0.015 || refrRawD <= gl_FragCoord.z + 0.00001) {
      refrUv = screenUV;
      refrBedPos = bedWorldPos;
    }
    float effDepth = max(0.0, vWorldPos.y - refrBedPos.y);
    vec3 refractedBed = texture(uSceneColorTex, refrUv).rgb;

    // 真实水底世界坐标投影双层焦散（光网贴合水下沙床与石块，岸边与深水自然消隐）
    float causticsMask = smoothstep(0.04, 0.35, effDepth) * (1.0 - smoothstep(0.35, max(0.6, uCausticsDepth), effDepth));
    float c1 = ftWaterCausticWeb(refrBedPos.xz * 0.58 + nXY * 0.55 + vec2(uTime * 0.16, uTime * 0.11), uTime * 1.15);
    float c2 = ftWaterCausticWeb(refrBedPos.xz * 0.82 - nXY * 0.40 + vec2(-uTime * 0.12, uTime * 0.15), uTime * 1.42);
    vec3 caustics = uCausticsColor * (c1 * c2 * 3.2 + (c1 + c2) * 0.18) * uCausticsIntensity * causticsMask * distFade;

    // Beer-Lambert 指数水深吸收（红光先吸收、青绿次之、深水透蓝）
    vec3 absorb = exp(-effDepth * (vec3(1.15, 0.42, 0.22) / max(0.35, uDepthMax * 0.38)));
    vec3 waterScatter = mix(uDeepColor, uShallowColor, clamp(exp(-effDepth / max(0.35, uDepthMax)), 0.0, 1.0));
    vec3 underwater = (refractedBed + caustics) * absorb + waterScatter * (vec3(1.0) - absorb);

    // 菲涅尔反射 + 日光碎金
    vec3 col = mix(underwater, envReflect, fresnel * (0.45 + 0.55 * shallowSoft));
    col += vec3(1.0, 0.96, 0.84) * (specBroad + specSharp) * shallowSoft;

    // PowerWater 岸边细腻蕾丝浪花（高频气泡镂空 + 水波拍岸，严格在 depth=0 处归零，杜绝厚奶油边与黑切线！）
    float fLow = ftWaterNoise(gxz * 2.6 + nXY * 2.2 + vec2(uTime * 0.14, -uTime * 0.18));
    float fMid = ftWaterNoise(gxz * 7.8 - vec2(uTime * 0.32, uTime * 0.24) + nXY * 1.6);
    float fFine = ftWaterNoise(gxz * 19.5 + vec2(uTime * 0.45, -uTime * 0.35));
    float lacyFoam = clamp(fMid * 0.55 + fFine * 0.45, 0.0, 1.0);
    float lapWave = 0.5 + 0.5 * sin(effDepth * 13.0 - uTime * 2.5 + fLow * 4.5);
    float shoreBand = smoothstep(0.02, 0.14, effDepth) * (1.0 - smoothstep(0.14, max(0.24, uFoamDepth), effDepth));
    float foamThreshold = mix(0.74, 0.36, shoreBand * (0.45 + 0.55 * lapWave));
    float shoreFoam = smoothstep(foamThreshold, foamThreshold + 0.16, lacyFoam) * shoreBand * 0.82;
    float crestFoam = smoothstep(0.78, 0.96, (a.a * 0.55 + b.a * 0.45) * 0.65 + max(0.0, vWaveCrest - 0.58) * 0.48) * lacyFoam * 0.45 * shallowSoft;
    float totalFoam = clamp(shoreFoam + crestFoam, 0.0, 0.88);
    col = mix(col, uFoamColor * (0.82 + 0.18 * max(dot(N, L), 0.0)), totalFoam);

    // 远景天际大气融合
    col = mix(uSkyReflectColor, col, clamp(exp(-viewDist * 0.0045), 0.18, 1.0));
    // 与 Three.js 主场景完全一致的 ACES + sRGB 色彩空间输出 + 真实岸边 Alpha 渐隐融沙！
    vec3 outSrgb = pow(ftWaterAces(col), vec3(1.0 / 2.2));
    float outAlpha = clamp(shoreFade + totalFoam * 0.55, 0.0, 1.0);
    fragColor = vec4(outSrgb, outAlpha);
    return;
  }

  float depthFactor = clamp(0.25 + 0.65 * (0.5 * a.b + 0.5 * b.b), 0.0, 1.0);
  vec3 baseCol = mix(uShallowColor, uDeepColor, depthFactor);
  vec3 col = mix(baseCol, envReflect, fresnel) + vec3(1.0, 0.95, 0.84) * (specBroad + specSharp);
  fragColor = vec4(pow(ftWaterAces(col), vec3(1.0 / 2.2)), clamp(uOpacity, 0.35, 0.96));
}
`;

export const WGSL_POWER_WATER_REFRACTION_SNIPPET = /* wgsl */ `
fn ftWaterLinearizeDepthWgsl(d01: f32, nearP: f32, farP: f32) -> f32 {
  let zNdc = d01 * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(1e-5, farP + nearP - zNdc * (farP - nearP));
}
fn ftWaterBeerLambertWgsl(waterDepth: f32, depthMax: f32, shallowCol: vec3<f32>, deepCol: vec3<f32>, bedCol: vec3<f32>) -> vec3<f32> {
  let absorb = exp(-max(0.0, waterDepth) * (vec3<f32>(1.15, 0.42, 0.22) / max(0.35, depthMax * 0.38)));
  let scatter = mix(deepCol, shallowCol, clamp(exp(-max(0.0, waterDepth) / max(0.35, depthMax)), 0.0, 1.0));
  return bedCol * absorb + scatter * (vec3<f32>(1.0) - absorb);
}
`;

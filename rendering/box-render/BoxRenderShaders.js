// BoxRenderShaders.js — FTEngine/box-render 的 WebGL2 GLSL 300 es 保底着色器库与 WebGPU WGSL 双轨算子。
// 完整实现 Box 系列体积代理与屏幕后期着色器（WebGL2 GLSL300 + WebGPU WGSL）：
//   1. FullscreenLib.hlsl — TransformObjectToNdcHClip（全屏 _ScreenRange 与 3D 盒局部光栅化双模式）
//   2. ScreenTextures.hlsl — 基础 dFdx/dFdy 与 PM 修复版 5-tap 原始深度改良屏幕法线 + 可选 MRT 法线接入位
//   3. BoxLighting.shader + BoxVolumeLib.hlsl — dir/point/spot 光照、Light Cookie 与盒内 3D 体积烟雾散射
//   4. Box_PostEffects.shader — 单 Pass 五合一后效盒（噪声扭曲、镜头畸变、双轴 Box Blur、径向色差、椭圆暗角）

/**
 * 生成 WebGL2 GLSL 300 es 顶点公共段：支持全屏/局部 _ScreenRange 与 3D Box 局部光栅化双模式。
 * @returns {string} GLSL 300 es 公共顶点函数代码。
 */
export function buildBoxTransformVertexHelpersGlsl300() {
  return `
vec2 remapNdcToScreenRange(vec2 ndcPosition, vec4 screenRange) {
  vec4 ndcRange = screenRange * 2.0 - 1.0;
  vec2 ndc01 = ndcPosition * 0.5 + 0.5;
  return mix(ndcRange.xy, ndcRange.zw, ndc01);
}

vec4 transformObjectToNdcOrClip(
  vec3 localPosition,
  float fullScreenOn,
  vec4 screenRange,
  mat4 modelViewMatrix,
  mat4 projectionMatrix
) {
  if (fullScreenOn > 0.5) {
    // 单位立方体或 Quad 的局部 XY 落在 [-0.5, 0.5]，乘 2 展开至 [-1, 1] 并映射到目标屏幕矩形
    vec2 remappedNdc = remapNdcToScreenRange(localPosition.xy * 2.0, screenRange);
    return vec4(remappedNdc, -1.0, 1.0);
  }
  return projectionMatrix * modelViewMatrix * vec4(localPosition, 1.0);
}
`;
}

/**
 * 生成 WebGL2 GLSL 300 es 屏幕深度/法线重建与 3D 体积散射公共片段库。
 * @returns {string} GLSL 300 es 公共片元辅助函数代码。
 */
export function buildBoxScreenAndVolumeHelpersGlsl300() {
  return `
vec3 safeNormalizeNormal(vec3 normalVector) {
  float lengthSquared = dot(normalVector, normalVector);
  return lengthSquared > 1e-12 ? normalVector * inversesqrt(lengthSquared) : vec3(0.0, 1.0, 0.0);
}

bool isTooFarDepth(float rawDepth) {
  return rawDepth >= 0.99995 || rawDepth <= 0.00001;
}

vec3 screenToWorldPosition(vec2 screenUv, float rawDepth, mat4 inverseViewProjectionMatrix) {
  float ndcZ = rawDepth * 2.0 - 1.0;
  vec4 clipPos = vec4(screenUv * 2.0 - 1.0, ndcZ, 1.0);
  vec4 worldPos = inverseViewProjectionMatrix * clipPos;
  return worldPos.xyz / max(abs(worldPos.w), 1e-8) * sign(worldPos.w);
}

// 1) 基础导数法线（先保底可用，且需置于动态分支外部避免导数未定义）
vec3 reconstructWorldNormalDerivative(vec3 worldPos) {
  return safeNormalizeNormal(cross(dFdx(worldPos), dFdy(worldPos)));
}

// 2) 改良 5-tap 原始深度法线重建（参考 Yuwen Wu / Wicked Engine 与最新 ScreenTextures.hlsl）
// 在原始硬件 rawDepth（与 1/eyeZ 线性相关）空间做外推误差择优，无除零 NaN 且显著消除 2x2 块化与剪影伪影
vec3 reconstructWorldNormalImproved5Tap(
  sampler2D depthTexture,
  vec2 screenUv,
  vec2 texelSize,
  mat4 inverseViewProjectionMatrix
) {
  float rawDepth = textureLod(depthTexture, screenUv, 0.0).r;

  vec4 horizontalTaps;
  horizontalTaps.x = textureLod(depthTexture, screenUv - vec2(texelSize.x * 1.0, 0.0), 0.0).r;
  horizontalTaps.y = textureLod(depthTexture, screenUv + vec2(texelSize.x * 1.0, 0.0), 0.0).r;
  horizontalTaps.z = textureLod(depthTexture, screenUv - vec2(texelSize.x * 2.0, 0.0), 0.0).r;
  horizontalTaps.w = textureLod(depthTexture, screenUv + vec2(texelSize.x * 2.0, 0.0), 0.0).r;

  vec4 verticalTaps;
  verticalTaps.x = textureLod(depthTexture, screenUv - vec2(0.0, texelSize.y * 1.0), 0.0).r;
  verticalTaps.y = textureLod(depthTexture, screenUv + vec2(0.0, texelSize.y * 1.0), 0.0).r;
  verticalTaps.z = textureLod(depthTexture, screenUv - vec2(0.0, texelSize.y * 2.0), 0.0).r;
  verticalTaps.w = textureLod(depthTexture, screenUv + vec2(0.0, texelSize.y * 2.0), 0.0).r;

  vec2 horizontalError = abs((2.0 * horizontalTaps.xy - horizontalTaps.zw) - rawDepth);
  vec3 centerWorld = screenToWorldPosition(screenUv, rawDepth, inverseViewProjectionMatrix);

  vec3 horizontalDeriv;
  if (horizontalError.x > horizontalError.y) {
    horizontalDeriv =
      screenToWorldPosition(screenUv + vec2(texelSize.x, 0.0), horizontalTaps.y, inverseViewProjectionMatrix) -
      centerWorld;
  } else {
    horizontalDeriv =
      centerWorld -
      screenToWorldPosition(screenUv - vec2(texelSize.x, 0.0), horizontalTaps.x, inverseViewProjectionMatrix);
  }

  vec2 verticalError = abs((2.0 * verticalTaps.xy - verticalTaps.zw) - rawDepth);
  vec3 verticalDeriv;
  if (verticalError.x > verticalError.y) {
    verticalDeriv =
      screenToWorldPosition(screenUv + vec2(0.0, texelSize.y), verticalTaps.y, inverseViewProjectionMatrix) -
      centerWorld;
  } else {
    verticalDeriv =
      centerWorld -
      screenToWorldPosition(screenUv - vec2(0.0, texelSize.y), verticalTaps.x, inverseViewProjectionMatrix);
  }

  return safeNormalizeNormal(cross(horizontalDeriv, verticalDeriv));
}

// 复刻 SDF.hlsl rayBoxDst：支持相机位于盒外或盒内
vec2 evaluateRayBoxDistance(vec3 boundsMin, vec3 boundsMax, vec3 rayOrigin, vec3 rayDirection) {
  vec3 safeDir = vec3(
    abs(rayDirection.x) < 1e-6 ? (rayDirection.x < 0.0 ? -1e-6 : 1e-6) : rayDirection.x,
    abs(rayDirection.y) < 1e-6 ? (rayDirection.y < 0.0 ? -1e-6 : 1e-6) : rayDirection.y,
    abs(rayDirection.z) < 1e-6 ? (rayDirection.z < 0.0 ? -1e-6 : 1e-6) : rayDirection.z
  );
  vec3 invDir = 1.0 / safeDir;
  vec3 t0 = (boundsMin - rayOrigin) * invDir;
  vec3 t1 = (boundsMax - rayOrigin) * invDir;
  vec3 tMin = min(t0, t1);
  vec3 tMax = max(t0, t1);
  float dstA = max(max(tMin.x, tMin.y), tMin.z);
  float dstB = min(tMax.x, min(tMax.y, tMax.z));
  float dstToBox = max(0.0, dstA);
  float dstInsideBox = max(0.0, dstB - dstToBox);
  return vec2(dstToBox, dstInsideBox);
}

// 零外部贴图依赖的 3D 平滑价值噪声（对应 BoxVolumeLib.hlsl 解析噪声通道，开箱即可呈现流动体积光尘）
float hash31Procedural(vec3 cell) {
  cell = fract(cell * 0.1031);
  cell += dot(cell, cell.yzx + 33.33);
  return fract((cell.x + cell.y) * cell.z);
}

float evaluateProceduralVolumeNoise3D(vec3 samplePoint) {
  vec3 cellIndex = floor(samplePoint);
  vec3 localFrac = fract(samplePoint);
  vec3 smoothFrac = localFrac * localFrac * (3.0 - 2.0 * localFrac);

  float n000 = hash31Procedural(cellIndex + vec3(0.0, 0.0, 0.0));
  float n100 = hash31Procedural(cellIndex + vec3(1.0, 0.0, 0.0));
  float n010 = hash31Procedural(cellIndex + vec3(0.0, 1.0, 0.0));
  float n110 = hash31Procedural(cellIndex + vec3(1.0, 1.0, 0.0));
  float n001 = hash31Procedural(cellIndex + vec3(0.0, 0.0, 1.0));
  float n101 = hash31Procedural(cellIndex + vec3(1.0, 0.0, 1.0));
  float n011 = hash31Procedural(cellIndex + vec3(0.0, 1.0, 1.0));
  float n111 = hash31Procedural(cellIndex + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, smoothFrac.x);
  float nx10 = mix(n010, n110, smoothFrac.x);
  float nx01 = mix(n001, n101, smoothFrac.x);
  float nx11 = mix(n011, n111, smoothFrac.x);
  float nxy0 = mix(nx00, nx10, smoothFrac.y);
  float nxy1 = mix(nx01, nx11, smoothFrac.y);
  return mix(nxy0, nxy1, smoothFrac.z);
}
`;
}

/**
 * 构建 BoxLighting WebGL2 GLSL 300 es 顶点着色器。
 * @returns {string} 顶点着色器完整源码。
 */
export function buildBoxLightingVertexShaderGlsl300() {
  return `#version 300 es
precision highp float;

layout(location = 0) in vec3 position;
layout(location = 1) in vec2 uv;

uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uFullScreenOn;
uniform vec4 uScreenRange;

out vec2 vUv;
out vec3 vBoundsMin;
out vec3 vBoundsMax;

${buildBoxTransformVertexHelpersGlsl300()}

void main() {
  gl_Position = transformObjectToNdcOrClip(
    position,
    uFullScreenOn,
    uScreenRange,
    modelViewMatrix,
    projectionMatrix
  );
  vUv = uv;

  // 复刻 BoxLighting.shader：按盒体世界矩阵三轴绝对值之和的一半推导紧致世界空间 AABB
  vec3 rightAxis = modelMatrix[0].xyz;
  vec3 upAxis = modelMatrix[1].xyz;
  vec3 forwardAxis = modelMatrix[2].xyz;
  vec3 boxCenter = modelMatrix[3].xyz;
  vec3 halfExtents = (abs(rightAxis) + abs(upAxis) + abs(forwardAxis)) * 0.5;
  vBoundsMin = boxCenter - halfExtents;
  vBoundsMax = boxCenter + halfExtents;
}
`;
}

/**
 * 构建 BoxLighting WebGL2 GLSL 300 es 片元着色器（支持 dir/point/spot、Light Cookie、3 档法线切换与盒内体积烟雾）。
 * @returns {string} 片元着色器完整源码。
 */
export function buildBoxLightingFragmentShaderGlsl300() {
  return `#version 300 es
precision highp float;

in vec2 vUv;
in vec3 vBoundsMin;
in vec3 vBoundsMax;

uniform sampler2D uSceneColorTexture;
uniform sampler2D uSceneDepthTexture;
uniform sampler2D uSceneNormalTexture;
uniform sampler2D uLightCookieTexture;

uniform vec2 uScreenSize;
uniform mat4 uInverseViewProjectionMatrix;
uniform vec3 uCameraWorldPosition;
uniform float uTimeSeconds;

uniform int uNormalReconstructionMode; // 0=dFdx/dFdy, 1=Improved 5-tap, 2=MRT Normal Texture
uniform float uDebugVisualizeNormal;

uniform int uLightType; // 0=dir, 1=point, 2=spot
uniform vec3 uLightWorldPosition;
uniform vec3 uLightWorldDirection; // 单位出射方向（从光源指向受照方向）
uniform vec3 uLightColor;
uniform float uLightRadius;
uniform float uLightIntensity;
uniform float uLightFalloff;
uniform vec2 uSpotLightCosAngles; // x=outerCos, y=innerCos
uniform float uUseLightCookie;

uniform float uVolumeEnabled;
uniform vec3 uVolumeColor;
uniform float uVolumeDensity;
uniform float uWholeVolumeAttenuation;
uniform float uVolumeExtinction;
uniform float uVolumeTexScale;
uniform float uVolumeTexSpeed;

out vec4 outColor;

${buildBoxScreenAndVolumeHelpersGlsl300()}

float evaluateLisyarusDistanceAtten(float distanceSquared, float radius, float intensity, float falloff) {
  float radiusSquared = max(1e-6, radius * radius);
  float s2 = distanceSquared / radiusSquared;
  if (s2 >= 1.0) {
    return 0.0;
  }
  float oneMinusS2 = 1.0 - s2;
  return intensity * (oneMinusS2 * oneMinusS2) / (1.0 + falloff * s2);
}

float evaluateSpotConeAtten(vec3 spotForwardDir, vec3 lightToSurfaceDir, vec2 cosAngles) {
  float cosValue = dot(spotForwardDir, lightToSurfaceDir);
  float smoothCone = smoothstep(cosAngles.x, cosAngles.y, cosValue);
  return max(0.0, cosValue) * smoothCone;
}

vec4 evaluateBoxVolumeScattering(
  vec3 boundsMin,
  vec3 boundsMax,
  vec3 surfaceWorldPos,
  vec3 viewRayDir,
  bool hitSky,
  vec3 scatterLightColor,
  float lightSpatialWeight
) {
  vec2 boxDst = evaluateRayBoxDistance(boundsMin, boundsMax, uCameraWorldPosition, viewRayDir);
  float tEntry = boxDst.x;
  float tInside = boxDst.y;
  float tExit = tEntry + tInside;

  if (tInside <= 1e-4 || tExit <= 1e-4) {
    return vec4(0.0, 0.0, 0.0, 1.0);
  }

  float surfaceDistance = hitSky ? tExit : distance(surfaceWorldPos, uCameraWorldPosition);
  float tHit = min(tExit, surfaceDistance);
  float thickness = max(0.0, tHit - tEntry);
  if (thickness <= 1e-4) {
    return vec4(0.0, 0.0, 0.0, 1.0);
  }

  // 沿视线 3 点分层采样 3D 流动噪声（复刻 BoxVolumeLib.hlsl 移动端零重型 Raymarch 思路）
  vec3 entryWorld = uCameraWorldPosition + viewRayDir * tEntry;
  vec3 stepWorld = viewRayDir * (thickness / 3.0);
  vec3 timeDrift = vec3(uTimeSeconds * uVolumeTexSpeed * 0.6, uTimeSeconds * uVolumeTexSpeed, -uTimeSeconds * uVolumeTexSpeed * 0.4);

  float dustSum = 0.0;
  for (int stepIndex = 0; stepIndex < 3; stepIndex++) {
    vec3 samplePoint = entryWorld + stepWorld * (float(stepIndex) + 0.5);
    float sampleNoise = evaluateProceduralVolumeNoise3D(samplePoint * uVolumeTexScale + timeDrift);
    // 叠加局部盒内径向柔边，消除 AABB 边界硬切感
    vec3 boxCenter = (boundsMin + boundsMax) * 0.5;
    vec3 boxHalf = max((boundsMax - boundsMin) * 0.5, vec3(0.001));
    vec3 normLocal = abs((samplePoint - boxCenter) / boxHalf);
    float edgeFade = clamp(1.0 - max(max(normLocal.x, normLocal.y), normLocal.z), 0.0, 1.0);
    dustSum += (0.45 + 0.55 * sampleNoise) * smoothstep(0.0, 0.35, edgeFade);
  }
  float averageDust = dustSum / 3.0;

  // Beer-Lambert 消光 + 散射
  float opticalDepth = uVolumeDensity * averageDust * thickness * uVolumeExtinction;
  float transmittance = exp(-opticalDepth);
  float inScattering = 1.0 - transmittance;
  vec3 scatteredRadiance = scatterLightColor * lightSpatialWeight * inScattering;
  return vec4(scatteredRadiance, transmittance);
}

void main() {
  vec2 screenUv = gl_FragCoord.xy / max(uScreenSize, vec2(1.0));
  vec2 texelSize = 1.0 / max(uScreenSize, vec2(1.0));
  vec4 sceneColor = texture(uSceneColorTexture, screenUv);
  float rawDepth = textureLod(uSceneDepthTexture, screenUv, 0.0).r;
  bool isFarSky = isTooFarDepth(rawDepth);

  vec3 worldPos = screenToWorldPosition(screenUv, rawDepth, uInverseViewProjectionMatrix);

  // dFdx/dFdy 严格放在动态分支之外计算，确保 WebGL2 硬件 2x2 Quad 导数始终有效
  vec3 worldNormal = reconstructWorldNormalDerivative(worldPos);
  if (uNormalReconstructionMode == 1) {
    worldNormal = reconstructWorldNormalImproved5Tap(
      uSceneDepthTexture,
      screenUv,
      texelSize,
      uInverseViewProjectionMatrix
    );
  } else if (uNormalReconstructionMode == 2) {
    worldNormal = safeNormalizeNormal(texture(uSceneNormalTexture, screenUv).xyz * 2.0 - 1.0);
  }

  // 法线调试可视化模式：直接输出世界法线 [0, 1] 颜色，便于一秒目视对比 dFdx/dFdy vs 改良 5-tap 边缘质量
  if (uDebugVisualizeNormal > 0.5) {
    vec3 debugColor = isFarSky ? vec3(0.05, 0.07, 0.1) : (worldNormal * 0.5 + 0.5);
    outColor = vec4(debugColor, 1.0);
    return;
  }

  vec3 toLightDir;
  float distanceAttenuation = 1.0;
  float spotAttenuation = 1.0;

  if (uLightType == 0) {
    toLightDir = normalize(-uLightWorldDirection);
    distanceAttenuation = uLightIntensity;
  } else {
    vec3 lightVector = uLightWorldPosition - worldPos;
    float distanceSquared = max(dot(lightVector, lightVector), 1e-6);
    toLightDir = lightVector * inversesqrt(distanceSquared);
    distanceAttenuation = evaluateLisyarusDistanceAtten(
      distanceSquared,
      uLightRadius,
      uLightIntensity,
      uLightFalloff
    );
    if (uLightType == 2) {
      spotAttenuation = evaluateSpotConeAtten(
        normalize(uLightWorldDirection),
        -toLightDir,
        uSpotLightCosAngles
      );
    }
  }

  float ndotl = max(dot(worldNormal, toLightDir), 0.0);
  float surfaceVisibility = isFarSky ? 0.0 : 1.0;
  float lightingAtten = distanceAttenuation * spotAttenuation * ndotl * surfaceVisibility;

  // 叠加场景反照率与光源色，实现真实的延迟表面照明
  vec3 surfaceRadiance = sceneColor.rgb * uLightColor * lightingAtten;

  if (uUseLightCookie > 0.5) {
    vec4 cookieSample = texture(uLightCookieTexture, vUv);
    surfaceRadiance *= cookieSample.rgb;
    lightingAtten *= cookieSample.a;
  }

  vec3 finalRadiance = surfaceRadiance;
  float finalAlpha = lightingAtten;

  if (uVolumeEnabled > 0.5) {
    vec3 viewRayDir = normalize(worldPos - uCameraWorldPosition);
    // 盒内体积散射使用盒心到表面的空间权重 + wholeVolumeAttenuation 保底，确保即使表面背光也能看见光束烟尘
    float volumeWeight = clamp(
      (uLightType == 0 ? 1.0 : clamp(distanceAttenuation * spotAttenuation, 0.0, 1.5)) +
      uWholeVolumeAttenuation,
      0.0,
      2.0
    );
    vec4 volumeResult = evaluateBoxVolumeScattering(
      vBoundsMin,
      vBoundsMax,
      worldPos,
      viewRayDir,
      isFarSky,
      uLightColor + uVolumeColor,
      volumeWeight
    );
    finalRadiance = finalRadiance * volumeResult.a + volumeResult.rgb;
    finalAlpha = clamp(finalAlpha + (1.0 - volumeResult.a) * volumeWeight, 0.0, 1.0);
  }

  outColor = vec4(finalRadiance, finalAlpha);
}
`;
}

/**
 * 构建 BoxPostEffects WebGL2 GLSL 300 es 顶点着色器。
 * @returns {string} 顶点着色器完整源码。
 */
export function buildBoxPostEffectsVertexShaderGlsl300() {
  return `#version 300 es
precision highp float;

layout(location = 0) in vec3 position;
layout(location = 1) in vec2 uv;

uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float uFullScreenOn;
uniform vec4 uScreenRange;

out vec2 vUv;
out vec3 vBoundsMin;
out vec3 vBoundsMax;

${buildBoxTransformVertexHelpersGlsl300()}

void main() {
  gl_Position = transformObjectToNdcOrClip(
    position,
    uFullScreenOn,
    uScreenRange,
    modelViewMatrix,
    projectionMatrix
  );
  vUv = uv;

  vec3 rightAxis = modelMatrix[0].xyz;
  vec3 upAxis = modelMatrix[1].xyz;
  vec3 forwardAxis = modelMatrix[2].xyz;
  vec3 boxCenter = modelMatrix[3].xyz;
  vec3 halfExtents = (abs(rightAxis) + abs(upAxis) + abs(forwardAxis)) * 0.5;
  vBoundsMin = boxCenter - halfExtents;
  vBoundsMax = boxCenter + halfExtents;
}
`;
}

/**
 * 构建 BoxPostEffects WebGL2 GLSL 300 es 片元着色器（单 Pass 五合一后效盒，零重型 Composer）。
 * 支持全屏与 3D 局部辐射/毒雾/水下区域盒平滑混合。
 * @returns {string} 片元着色器完整源码。
 */
export function buildBoxPostEffectsFragmentShaderGlsl300() {
  return `#version 300 es
precision highp float;

in vec2 vUv;
in vec3 vBoundsMin;
in vec3 vBoundsMax;

uniform sampler2D uSceneColorTexture;
uniform sampler2D uSceneDepthTexture;
uniform vec2 uScreenSize;
uniform mat4 uInverseViewProjectionMatrix;
uniform vec3 uCameraWorldPosition;
uniform float uTimeSeconds;

uniform float uFullScreenOn;
uniform float uBoxWorldMaskEnabled;
uniform float uBoxEdgeSoftness;

// 1) 动态噪声 UV 扭曲
uniform float uNoiseEnabled;
uniform float uNoiseTexelScale;
uniform vec2 uNoiseDirection;
uniform float uNoiseSpeed;
uniform float uNoiseScale;

// 2) 镜头畸变
uniform float uLensDistortionEnabled;
uniform float uLensDistortionIntensity;
uniform float uLensDistortionAmplitude;
uniform vec2 uLensDistortionCenter;
uniform float uLensDistortionScale;

// 3) 双轴 Box Blur
uniform float uBlurEnabled;
uniform float uBlurSize;
uniform int uBlurStepCount;

// 4) 径向色差
uniform float uChromaticEnabled;
uniform vec2 uChromaticCenter;
uniform float uChromaticScale;

// 5) 椭圆暗角
uniform float uVignetteEnabled;
uniform float uVignetteRoundOn;
uniform float uVignetteIntensity;
uniform vec2 uVignetteCenter;
uniform vec2 uVignetteRange;
uniform vec2 uVignetteOval;
uniform vec4 uVignetteColorInner;
uniform vec4 uVignetteColorOuter;

out vec4 outColor;

${buildBoxScreenAndVolumeHelpersGlsl300()}

float evaluateNoise2D(vec2 uvPoint) {
  return evaluateProceduralVolumeNoise3D(vec3(uvPoint, uTimeSeconds * 0.25)) * 2.0 - 1.0;
}

vec4 sampleDualAxisBoxBlur(vec2 baseUv, vec2 texelSize, float blurSize, int stepCount) {
  int clampedSteps = clamp(stepCount, 1, 10);
  float halfStep = float(clampedSteps) * 0.5;
  vec2 horizontalStep = texelSize * blurSize * vec2(1.0, 0.0);
  vec2 verticalStep = texelSize * blurSize * vec2(0.0, 1.0);
  vec4 accumHorizontal = vec4(0.0);
  vec4 accumVertical = vec4(0.0);

  for (int index = 0; index < 10; index++) {
    if (index >= clampedSteps) break;
    float offsetFactor = float(index) - halfStep;
    accumHorizontal += texture(uSceneColorTexture, clamp(baseUv + horizontalStep * offsetFactor, vec2(0.001), vec2(0.999)));
    accumVertical += texture(uSceneColorTexture, clamp(baseUv + verticalStep * offsetFactor, vec2(0.001), vec2(0.999)));
  }

  return (accumHorizontal + accumVertical) / (2.0 * float(clampedSteps));
}

void main() {
  vec2 rawScreenUv = gl_FragCoord.xy / max(uScreenSize, vec2(1.0));
  vec2 texelSize = 1.0 / max(uScreenSize, vec2(1.0));
  float aspectRatio = uScreenSize.x / max(uScreenSize.y, 1.0);

  // 在 3D 局部区域盒模式下，根据视线穿行盒体厚度计算柔和立体区域权重，避免遮挡背景时出现生硬矩形贴片感
  float regionMask = 1.0;
  if (uFullScreenOn < 0.5 && uBoxWorldMaskEnabled > 0.5) {
    float rawDepth = textureLod(uSceneDepthTexture, rawScreenUv, 0.0).r;
    vec3 worldPos = screenToWorldPosition(rawScreenUv, rawDepth, uInverseViewProjectionMatrix);
    vec3 viewDir = normalize(worldPos - uCameraWorldPosition);
    vec2 boxDst = evaluateRayBoxDistance(vBoundsMin, vBoundsMax, uCameraWorldPosition, viewDir);
    float surfaceDistance = isTooFarDepth(rawDepth) ? (boxDst.x + boxDst.y) : distance(worldPos, uCameraWorldPosition);
    float effectiveThickness = max(0.0, min(boxDst.x + boxDst.y, surfaceDistance) - boxDst.x);
    vec3 boxSize = max(vBoundsMax - vBoundsMin, vec3(0.001));
    float referenceSpan = min(min(boxSize.x, boxSize.y), boxSize.z);
    regionMask = smoothstep(0.0, max(0.02, referenceSpan * uBoxEdgeSoftness), effectiveThickness);
    if (regionMask <= 0.001) {
      discard;
    }
  }

  vec2 workingUv = rawScreenUv;

  // 1. 动态噪声 UV 扭曲（热浪 / 辐射波纹 / 水下晃动）
  if (uNoiseEnabled > 0.5) {
    vec2 noiseUv = workingUv * uNoiseTexelScale + uNoiseDirection * uTimeSeconds * uNoiseSpeed;
    float noiseOffset = evaluateNoise2D(noiseUv) * uNoiseScale * regionMask;
    workingUv += vec2(noiseOffset, noiseOffset * 0.85) * 0.2;
  }

  // 2. 镜头畸变（复刻 Colors.hlsl ApplyLensDistorionUVOffset）
  if (uLensDistortionEnabled > 0.5) {
    vec2 distScale = vec2(uLensDistortionIntensity, uLensDistortionIntensity * aspectRatio) * uLensDistortionAmplitude;
    vec2 centeredUv = (workingUv - uLensDistortionCenter) * uLensDistortionScale;
    vec2 distortionOffset = centeredUv * (1.0 - centeredUv.yx * centeredUv.yx) * distScale.yx;
    workingUv += distortionOffset * regionMask;
  }

  workingUv = clamp(workingUv, vec2(0.001), vec2(0.999));

  // 3. 基础采样或双轴 Box Blur
  vec4 originalColor = texture(uSceneColorTexture, rawScreenUv);
  vec4 effectColor = texture(uSceneColorTexture, workingUv);
  if (uBlurEnabled > 0.5) {
    effectColor = sampleDualAxisBoxBlur(workingUv, texelSize, uBlurSize, uBlurStepCount);
  }

  // 4. 径向色差（复刻 Box_PostEffects.shader 按中心平方距离分离 RGB 通道）
  if (uChromaticEnabled > 0.5) {
    vec2 uvDir = workingUv - uChromaticCenter;
    float distSquared = dot(uvDir, uvDir);
    vec2 chromaOffset = uvDir * distSquared * uChromaticScale * regionMask;
    vec3 chromaColor;
    chromaColor.r = texture(uSceneColorTexture, workingUv).r;
    chromaColor.g = texture(uSceneColorTexture, clamp(workingUv + chromaOffset, vec2(0.001), vec2(0.999))).g;
    chromaColor.b = texture(uSceneColorTexture, clamp(workingUv + chromaOffset * 2.0, vec2(0.001), vec2(0.999))).b;
    effectColor.rgb = mix(effectColor.rgb, chromaColor, 0.45);
  }

  // 5. 椭圆暗角与区域染色（复刻 Colors.hlsl CalcVignette）
  if (uVignetteEnabled > 0.5) {
    vec2 vigDir = workingUv - uVignetteCenter;
    if (uVignetteRoundOn > 0.5) {
      vigDir.x *= aspectRatio;
    }
    vigDir /= max(abs(uVignetteOval), vec2(0.01));
    float vigDist = length(vigDir);
    float vigAtten = smoothstep(uVignetteRange.x, uVignetteRange.y, vigDist);
    vec4 vignetteColor = mix(uVignetteColorInner, uVignetteColorOuter, vigAtten) * uVignetteIntensity;
    effectColor.rgb = mix(effectColor.rgb, vignetteColor.rgb, clamp(vignetteColor.a, 0.0, 1.0));
  }

  outColor = vec4(mix(originalColor.rgb, effectColor.rgb, regionMask), 1.0);
}
`;
}

/**
 * 提供与 WebGL2 GLSL 300 es 字节与数学同源的 WebGPU WGSL 双轨接口片段（供 WebGPURenderer / TSL 增强通道接入）。
 * @returns {{ normalReconstructionWgsl: string, boxLightingUniformStructWgsl: string, boxPostUniformStructWgsl: string }} WGSL 源码片段集合。
 */
export function buildBoxRenderWebGpuWgslSnippets() {
  const normalReconstructionWgsl = `// FTEngine/box-render — WebGPU WGSL 改良 5-tap 原始深度屏幕法线重建算子
// 与 WebGL2 reconstructWorldNormalImproved5Tap 严格同源，适配 WebGPU [0, 1] 深度范围。

fn screenToWorldWgsl(screenUv: vec2<f32>, rawDepth: f32, invViewProj: mat4x4<f32>) -> vec3<f32> {
  let clipPos = vec4<f32>(screenUv.x * 2.0 - 1.0, (1.0 - screenUv.y) * 2.0 - 1.0, rawDepth, 1.0);
  let worldPos = invViewProj * clipPos;
  return worldPos.xyz / worldPos.w;
}

fn reconstructWorldNormalImproved5TapWgsl(
  depthTex: texture_depth_2d,
  pixelCoord: vec2<i32>,
  screenUv: vec2<f32>,
  texelSize: vec2<f32>,
  invViewProj: mat4x4<f32>
) -> vec3<f32> {
  let rawDepth = textureLoad(depthTex, pixelCoord, 0);
  let hLeft1 = textureLoad(depthTex, pixelCoord + vec2<i32>(-1, 0), 0);
  let hRight1 = textureLoad(depthTex, pixelCoord + vec2<i32>(1, 0), 0);
  let hLeft2 = textureLoad(depthTex, pixelCoord + vec2<i32>(-2, 0), 0);
  let hRight2 = textureLoad(depthTex, pixelCoord + vec2<i32>(2, 0), 0);

  let vDown1 = textureLoad(depthTex, pixelCoord + vec2<i32>(0, 1), 0);
  let vUp1 = textureLoad(depthTex, pixelCoord + vec2<i32>(0, -1), 0);
  let vDown2 = textureLoad(depthTex, pixelCoord + vec2<i32>(0, 2), 0);
  let vUp2 = textureLoad(depthTex, pixelCoord + vec2<i32>(0, -2), 0);

  let centerWorld = screenToWorldWgsl(screenUv, rawDepth, invViewProj);
  let heLeft = abs((2.0 * hLeft1 - hLeft2) - rawDepth);
  let heRight = abs((2.0 * hRight1 - hRight2) - rawDepth);
  let hDeriv = select(
    centerWorld - screenToWorldWgsl(screenUv - vec2<f32>(texelSize.x, 0.0), hLeft1, invViewProj),
    screenToWorldWgsl(screenUv + vec2<f32>(texelSize.x, 0.0), hRight1, invViewProj) - centerWorld,
    heLeft > heRight
  );

  let veDown = abs((2.0 * vDown1 - vDown2) - rawDepth);
  let veUp = abs((2.0 * vUp1 - vUp2) - rawDepth);
  let vDeriv = select(
    centerWorld - screenToWorldWgsl(screenUv + vec2<f32>(0.0, texelSize.y), vDown1, invViewProj),
    screenToWorldWgsl(screenUv - vec2<f32>(0.0, texelSize.y), vUp1, invViewProj) - centerWorld,
    veDown > veUp
  );

  let normalVec = cross(hDeriv, vDeriv);
  let lenSq = dot(normalVec, normalVec);
  return select(vec3<f32>(0.0, 1.0, 0.0), normalVec * inverseSqrt(lenSq), lenSq > 1e-12);
}`;

  const boxLightingUniformStructWgsl = `struct BoxLightingUniforms {
  inverseViewProjectionMatrix: mat4x4<f32>,
  cameraWorldPosition: vec3<f32>,
  timeSeconds: f32,
  lightWorldPosition: vec3<f32>,
  lightRadius: f32,
  lightWorldDirection: vec3<f32>,
  lightIntensity: f32,
  lightColor: vec3<f32>,
  lightFalloff: f32,
  spotCosAngles: vec2<f32>,
  lightType: u32,
  normalReconstructionMode: u32,
  volumeColor: vec3<f32>,
  volumeDensity: f32,
  volumeExtinction: f32,
  volumeTexScale: f32,
  volumeTexSpeed: f32,
  wholeVolumeAttenuation: f32,
};`;

  const boxPostUniformStructWgsl = `struct BoxPostEffectsUniforms {
  inverseViewProjectionMatrix: mat4x4<f32>,
  screenRange: vec4<f32>,
  vignetteColorInner: vec4<f32>,
  vignetteColorOuter: vec4<f32>,
  screenSize: vec2<f32>,
  noiseDirection: vec2<f32>,
  chromaticCenter: vec2<f32>,
  vignetteCenter: vec2<f32>,
  vignetteRange: vec2<f32>,
  vignetteOval: vec2<f32>,
  lensDistortionCenter: vec2<f32>,
  timeSeconds: f32,
  blurSize: f32,
  chromaticScale: f32,
  vignetteIntensity: f32,
};`;

  return {
    normalReconstructionWgsl,
    boxLightingUniformStructWgsl,
    boxPostUniformStructWgsl,
  };
}

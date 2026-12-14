// ProceduralSkyShaders.js — L2 天空域纯无耦合 GLSL 300 es / WGSL 过程天空与 1-Tap 3D 远景云着色器子单元（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 严守零 DOM、零 Three.js、零反向导入父模块。

export const GLSL300_PROCEDURAL_SKY_VERT = /* glsl */ `#version 300 es
precision highp float;

in vec3 aPosition;

uniform mat4 uViewProjNoTranslate;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTint;
uniform vec3 uGroundColor;
uniform vec4 uSkyAtmoParams; // x=atmosphereThickness, y=exposure, z=mobileSingleStep(0/1), w=0

out vec3 vRayDir;
out vec3 vSkyColor;
out vec3 vGroundColor;
out vec3 vSunColor;

float atmoScale(float inCos) {
  float x = 1.0 - clamp(inCos, -1.0, 1.0);
  return 0.25 * exp(-0.00287 + x * (0.459 + x * (3.83 + x * (-6.80 + x * 5.25))));
}

float rayleighPhase(vec3 lightDir, vec3 negRay) {
  float c = dot(lightDir, negRay);
  return 0.75 + 0.75 * c * c;
}

void main() {
  vec3 eyeRay = normalize(aPosition);
  vRayDir = eyeRay;

  vec3 tintGamma = pow(max(uSkyTint, vec3(1e-4)), vec3(1.0 / 2.2));
  vec3 waveLen = mix(vec3(0.50, 0.42, 0.325), vec3(0.80, 0.72, 0.625), 1.0 - tintGamma);
  vec3 kInvWavelength = 1.0 / pow(waveLen, vec3(4.0));

  float kRayleigh = 0.0025 * pow(max(uSkyAtmoParams.x, 0.01), 2.5);
  float kKrESun = kRayleigh * 20.0;
  float kKr4PI = kRayleigh * 12.5663706;
  float kKmESun = 0.02;
  float kKm4PI = 0.01256637;
  float kOuter2 = 1.050625;
  float kScale = 40.0;
  float kScaleOverDepth = 160.0;
  vec3 camPos = vec3(0.0, 1.0001, 0.0);

  vec3 cIn = vec3(0.0);
  vec3 cOut = vec3(0.0);

  if (eyeRay.y >= 0.0) {
    float far = sqrt(kOuter2 + eyeRay.y * eyeRay.y - 1.0) - eyeRay.y;
    float sampleLen = far * 0.5;
    float scaledLen = sampleLen * kScale;

    if (uSkyAtmoParams.z > 0.5) {
      float startCos = dot(eyeRay, camPos);
      vec3 sp = camPos + eyeRay * 0.02;
      float lightCos = dot(uSunDir, sp);
      float scatter = clamp(atmoScale(startCos) + atmoScale(lightCos), 0.0, 50.0);
      vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
      vec3 frontColor = atten * scaledLen;
      cIn = frontColor * kInvWavelength * kKrESun;
      cOut = frontColor * kKmESun;
    } else {
      float startDepth = exp(kScaleOverDepth * -0.0001);
      float startOffset = startDepth * atmoScale(dot(eyeRay, camPos) / 1.0001);
      vec3 sampleRay = eyeRay * sampleLen;
      vec3 sp = camPos + sampleRay * 0.5;
      vec3 frontColor = vec3(0.0);
      for (int i = 0; i < 2; i++) {
        float h = length(sp);
        float d = exp(kScaleOverDepth * (1.0 - h));
        float lAng = dot(uSunDir, sp) / h;
        float cAng = dot(eyeRay, sp) / h;
        float scatter = clamp(startOffset + d * (atmoScale(lAng) - atmoScale(cAng)), 0.0, 50.0);
        vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
        frontColor += atten * (d * scaledLen);
        sp += sampleRay;
      }
      cIn = frontColor * kInvWavelength * kKrESun;
      cOut = frontColor * kKmESun;
    }
  } else {
    float far = -0.0001 / min(-0.001, eyeRay.y);
    vec3 pos = camPos + far * eyeRay;
    float d0 = exp(-0.0001 / 0.25);
    float cScale = atmoScale(dot(-eyeRay, pos));
    float lScale = atmoScale(dot(uSunDir, pos));
    float scatter = clamp(d0 * (lScale + cScale) - d0 * cScale, 0.0, 50.0);
    vec3 atten = exp(-scatter * (kInvWavelength * kKr4PI + kKm4PI));
    vec3 frontColor = atten * (d0 * (far * 0.5 * kScale));
    cIn = frontColor * (kInvWavelength * kKrESun + kKmESun);
    cOut = clamp(atten, 0.0, 1.0);
  }

  float exposure = uSkyAtmoParams.y;
  vGroundColor = exposure * (cIn + uGroundColor * cOut);
  vSkyColor = exposure * cIn * rayleighPhase(uSunDir, -eyeRay);
  float lightInt = clamp(length(uSunColor), 0.25, 1.0);
  vSunColor = 15.0 * clamp(cOut, 0.0, 1.0) * (uSunColor / lightInt);

  vec4 clip = uViewProjNoTranslate * vec4(aPosition, 1.0);
  gl_Position = clip.xyww;
}
`;

export const GLSL300_PROCEDURAL_SKY_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;

in vec3 vRayDir;
in vec3 vSkyColor;
in vec3 vGroundColor;
in vec3 vSunColor;

uniform sampler3D uCloudNoise3D;
uniform vec3 uSunDir;
uniform vec4 uCelestialRanges;  // xy=sunSizeRange, zw=moonSizeRange
uniform vec4 uCloudDomeScale;   // xy=domeProjection(0.032, 0.06), z=cloudScale, w=cloudIntensity
uniform vec4 uCloudDistHeight;  // xy=distribution(min,max), z=disappearHeight, w=silverLiningStrength
uniform vec4 uCloudScroll;      // xyz=windScrollOffset, w=cloudEnabled(0/1)
uniform vec3 uCloudMaxColor;
uniform vec3 uCloudMinColor;

out vec4 fragColor;

float hgPhase(float g, float cosT) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1e-5, 1.0 + g2 - 2.0 * g * cosT), 1.5);
}

float diskAtten(vec3 dir, vec3 ray, vec2 rng) {
  float s = smoothstep(rng.x, rng.y, clamp(dot(dir, ray), 0.0, 1.0));
  return clamp(s * s * (1.0 + 0.08 * min(25.0, hgPhase(0.88, s))), 0.0, 3.0);
}

void main() {
  vec3 ray = normalize(vRayDir);
  float horizonT = clamp(ray.y / 0.02, 0.0, 1.0);
  vec3 col = mix(vGroundColor, vSkyColor, horizonT);

  if (ray.y > 0.0) {
    float sunDisk = diskAtten(uSunDir, ray, uCelestialRanges.xy);
    float moonDisk = diskAtten(-uSunDir, ray, uCelestialRanges.zw);
    col += vSunColor * sunDisk + vec3(0.68, 0.78, 0.96) * moonDisk * 0.85;

    if (uCloudScroll.w > 0.5) {
      vec3 cloudPos = ray / (max(ray.y, uCloudDomeScale.x) + uCloudDomeScale.y);
      vec3 cloudUv = cloudPos * uCloudDomeScale.z + uCloudScroll.xyz;
      // 2-Tap 细节偏移腐蚀：主云团 + 高频细节柔化边缘与体素硬边，消除云块感
      vec4 noise = texture(uCloudNoise3D, cloudUv);
      vec4 detailTap = texture(uCloudNoise3D, cloudUv * 2.15 + vec3(uCloudScroll.x * 0.45, 0.17, -uCloudScroll.z * 0.35));
      float upAtten = max(0.08, clamp(uSunDir.y, 0.0, 1.0));
      float detailFbm = mix(noise.y, detailTap.z, 0.55);
      float baseDensity = clamp((1.0 - noise.x) - (1.0 - detailFbm) * 0.28, 0.0, 1.0);
      float shapeAtten = clamp(mix(0.32, 1.0, detailFbm) * (0.65 + 0.35 * (1.0 - detailTap.x)), 0.18, 1.0);
      float rawCloud = smoothstep(uCloudDistHeight.x * 0.85, uCloudDistHeight.y, baseDensity) * uCloudDomeScale.w;
      float horizonFade = smoothstep(0.0, 0.26, ray.y - uCloudDistHeight.z);
      float cloudAlpha = clamp(rawCloud * horizonFade * shapeAtten, 0.0, 0.90);

      float silver = pow(clamp(dot(uSunDir, ray), 0.0, 1.0), 8.0) * uCloudDistHeight.w * upAtten;
      vec3 cloudLit = mix(uCloudMinColor, uCloudMaxColor, clamp(shapeAtten * upAtten + 0.24, 0.0, 1.0)) + vSunColor * (silver * 0.12);
      col = mix(col, cloudLit, cloudAlpha);
    }
  }

  fragColor = vec4(col, 1.0);
}
`;

export const WGSL_PROCEDURAL_SKY_SHADER = /* wgsl */ `
struct ProceduralSkyUniforms {
  viewProjNoTranslate: mat4x4<f32>,
  sunDirAndThickness: vec4<f32>,  // xyz=sunDir, w=atmosphereThickness
  sunColorExposure: vec4<f32>,    // rgb=sunColor, a=exposure
  skyTintMode: vec4<f32>,         // rgb=skyTint, a=mobileSingleStep
  groundColor: vec4<f32>,         // rgb=groundColor, a=0
  celestialRanges: vec4<f32>,     // xy=sunRange, zw=moonRange
  cloudDomeScale: vec4<f32>,      // xy=(0.032, 0.06), z=scale, w=intensity
  cloudDistHeight: vec4<f32>,     // xy=dist, z=disappearHeight, w=silverLining
  cloudScroll: vec4<f32>,         // xyz=scroll, w=enabled
  cloudMaxColor: vec4<f32>,
  cloudMinColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uSky: ProceduralSkyUniforms;
@group(0) @binding(1) var uCloudNoise3D: texture_3d<f32>;
@group(0) @binding(2) var uCloudSampler: sampler;

fn projectCloudDomePos(ray: vec3<f32>) -> vec3<f32> {
  return ray / (max(ray.y, uSky.cloudDomeScale.x) + uSky.cloudDomeScale.y);
}

fn sampleFarCloudOneTap(ray: vec3<f32>, skyCol: vec3<f32>, sunCol: vec3<f32>) -> vec3<f32> {
  let cloudPos = projectCloudDomePos(ray);
  let cloudUv = cloudPos * uSky.cloudDomeScale.z + uSky.cloudScroll.xyz;
  let noise = textureSample(uCloudNoise3D, uCloudSampler, cloudUv);
  let detailTap = textureSample(uCloudNoise3D, uCloudSampler, cloudUv * 2.15 + vec3<f32>(uSky.cloudScroll.x * 0.45, 0.17, -uSky.cloudScroll.z * 0.35));
  let upAtten = max(0.08, clamp(uSky.sunDirAndThickness.y, 0.0, 1.0));
  let detailFbm = mix(noise.y, detailTap.z, 0.55);
  let baseDensity = clamp((1.0 - noise.x) - (1.0 - detailFbm) * 0.28, 0.0, 1.0);
  let shapeAtten = clamp(mix(0.32, 1.0, detailFbm) * (0.65 + 0.35 * (1.0 - detailTap.x)), 0.18, 1.0);
  let rawCloud = smoothstep(uSky.cloudDistHeight.x * 0.85, uSky.cloudDistHeight.y, baseDensity) * uSky.cloudDomeScale.w;
  let horizonFade = smoothstep(0.0, 0.26, ray.y - uSky.cloudDistHeight.z);
  let cloudAlpha = clamp(rawCloud * horizonFade * shapeAtten, 0.0, 0.90);
  let silver = pow(clamp(dot(uSky.sunDirAndThickness.xyz, ray), 0.0, 1.0), 8.0) * uSky.cloudDistHeight.w * upAtten;
  let cloudLit = mix(uSky.cloudMinColor.rgb, uSky.cloudMaxColor.rgb, clamp(shapeAtten * upAtten + 0.24, 0.0, 1.0)) + sunCol * (silver * 0.12);
  return mix(skyCol, cloudLit, cloudAlpha);
}
`;

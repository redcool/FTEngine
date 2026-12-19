// PostProcessShaderSources.js — L2 后处理纯无耦合子单元：GLSL 300 es 着色器真源与预分配 GPU 资源建毁器（FTEngine v0.3.1.0 · 决策 #63 Phase L3B · SPEC-ENG-KISS-001）。
// 职责：
//   1. 集中托管 ThreePostProcessComposer 的 4 份 GLSL 300 es 着色器源码（Quad / Bloom Down / Bloom Up / 满屏合成含全屏均匀 uInteriorBlend）；
//   2. 集中托管预分配上限 RenderTarget、256×16 Strip LUT DataTexture 与 3 套 ShaderMaterial 的一次性创建与统一回收，确保主合成器 ThreePostProcessComposer.js <= 500L。

import {
  GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET,
  GLSL300_COMMON_IGN_SNIPPET,
  GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET,
} from '../common/ShaderLibTools.js';
import { computeSimpleBloomPyramid } from './SimpleBloomPass.js';

export const THREE_GLSL3_POST_QUAD_VERT = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
uniform sampler2D uSourceTex;
uniform vec2 uSrcHalfTexel;
uniform vec2 uSrcDrsUvMax;
uniform int uIsPrefilter;
uniform float uThreshold;
uniform float uSoftKnee;
uniform float uBloomClamp;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}

vec3 ftPrefilter(vec3 c) {
  c = min(max(c, vec3(0.0)), vec3(uBloomClamp));
  float br = max(c.r, max(c.g, c.b));
  float knee = max(0.0001, uThreshold * uSoftKnee);
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 0.00001);
  float contrib = max(soft, br - uThreshold) / max(br, 0.00001);
  return min(c * contrib, vec3(uBloomClamp));
}

void main() {
  vec2 srcUv = vUv * uSrcDrsUvMax;
  vec2 d = uSrcHalfTexel * 2.0;
  vec3 s0 = texture(uSourceTex, ftClampDrsUvWithBounds(srcUv + vec2(-d.x, -d.y), uSrcHalfTexel, uSrcDrsUvMax)).rgb;
  vec3 s1 = texture(uSourceTex, ftClampDrsUvWithBounds(srcUv + vec2( d.x, -d.y), uSrcHalfTexel, uSrcDrsUvMax)).rgb;
  vec3 s2 = texture(uSourceTex, ftClampDrsUvWithBounds(srcUv + vec2(-d.x,  d.y), uSrcHalfTexel, uSrcDrsUvMax)).rgb;
  vec3 s3 = texture(uSourceTex, ftClampDrsUvWithBounds(srcUv + vec2( d.x,  d.y), uSrcHalfTexel, uSrcDrsUvMax)).rgb;
  vec3 s4 = texture(uSourceTex, ftClampDrsUvWithBounds(srcUv, uSrcHalfTexel, uSrcDrsUvMax)).rgb;
  vec3 avg = (s0 + s1 + s2 + s3) * 0.125 + s4 * 0.5;
  vec3 outCol = uIsPrefilter == 1 ? ftPrefilter(avg) : min(avg, vec3(uBloomClamp));
  fragColor = vec4(outCol, 1.0);
}
`;

export const THREE_GLSL3_BLOOM_UPSAMPLE_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
uniform sampler2D uLowMipTex;
uniform sampler2D uHighMipTex;
uniform vec2 uLowHalfTexel;
uniform vec2 uLowDrsUvMax;
uniform vec2 uHighHalfTexel;
uniform vec2 uHighDrsUvMax;
uniform float uBloomClamp;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}

void main() {
  vec2 lowUv = vUv * uLowDrsUvMax;
  vec2 d = uLowHalfTexel * 1.5;
  vec3 b0 = texture(uLowMipTex, ftClampDrsUvWithBounds(lowUv + vec2(-d.x, -d.y), uLowHalfTexel, uLowDrsUvMax)).rgb;
  vec3 b1 = texture(uLowMipTex, ftClampDrsUvWithBounds(lowUv + vec2( d.x, -d.y), uLowHalfTexel, uLowDrsUvMax)).rgb;
  vec3 b2 = texture(uLowMipTex, ftClampDrsUvWithBounds(lowUv + vec2(-d.x,  d.y), uLowHalfTexel, uLowDrsUvMax)).rgb;
  vec3 b3 = texture(uLowMipTex, ftClampDrsUvWithBounds(lowUv + vec2( d.x,  d.y), uLowHalfTexel, uLowDrsUvMax)).rgb;
  vec3 highSrc = texture(uHighMipTex, ftClampDrsUvWithBounds(vUv * uHighDrsUvMax, uHighHalfTexel, uHighDrsUvMax)).rgb;
  fragColor = vec4(min(highSrc + (b0 + b1 + b2 + b3) * 0.25 * 0.72, vec3(uBloomClamp)), 1.0);
}
`;

export const THREE_GLSL3_POST_COMPOSITE_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
uniform sampler2D uSceneTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uBloomTex;
uniform sampler2D uLutTex;
uniform vec2 uSceneHalfTexel;
uniform vec2 uSceneDrsUvMax;
uniform vec2 uBloomHalfTexel;
uniform vec2 uBloomDrsUvMax;
uniform float uBloomIntensity;
uniform float uBloomClamp;
uniform float uGtaoActive;
uniform float uHasDepthTex;
uniform vec2 uCameraNearFar;
uniform float uGtaoIntensity;
uniform float uDofBlurStrength;
uniform float uExposure;
uniform vec3 uWarmthTint;
uniform float uInteriorFloor;
uniform float uInteriorBlend;
uniform float uInteriorPreviewRect;
uniform float uLutIntensity;
uniform float uAaEnabled;
uniform float uPauseBlurSize;
uniform float uPauseVignetteIntensity;
uniform vec2 uPauseVignetteRange;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}
${GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET}
${GLSL300_COMMON_IGN_SNIPPET}

float ftToneGtChannel(float x) {
  const float P = 1.0;
  const float a = 1.0;
  const float m = 0.22;
  const float l = 0.4;
  const float c = 1.33;
  float l0 = ((P - m) * l) / a;
  float S0 = m + l0;
  float S1 = m + a * l0;
  float C2 = (a * P) / (P - S1);
  float CP = -C2 / P;
  float w0 = 1.0 - smoothstep(0.0, m, x);
  float w2 = step(m + l0, x);
  float w1 = 1.0 - w0 - w2;
  float T = m * pow(max(x, 0.0) / m, c);
  float L = m + a * (x - m);
  float S = P - (P - S1) * exp(CP * (x - S0));
  return clamp(T * w0 + L * w1 + S * w2, 0.0, 1.0);
}

vec3 ftSampleStripLut256x16(vec3 srgb) {
  vec3 c = clamp(srgb, 0.0, 1.0);
  float blueSlice = c.b * 15.0;
  float slice0 = floor(blueSlice);
  float slice1 = min(15.0, slice0 + 1.0);
  float fracB = blueSlice - slice0;
  float uOff = (0.5 + c.r * 15.0) / 256.0;
  float vCoord = (0.5 + c.g * 15.0) / 16.0;
  vec3 col0 = texture(uLutTex, vec2(slice0 / 16.0 + uOff, vCoord)).rgb;
  vec3 col1 = texture(uLutTex, vec2(slice1 / 16.0 + uOff, vCoord)).rgb;
  return mix(col0, col1, fracB);
}

float ftLinearizeDepth(float rawDepth, float zNear, float zFar) {
  float denom = max(1e-5, zFar - rawDepth * (zFar - zNear));
  return (zNear * zFar) / denom;
}

float ftEvalDepthEdgePreservingGtao(vec2 sUv) {
  float rawC = texture(uSceneDepthTex, sUv).r;
  if (rawC >= 0.9995) return 1.0;
  float zNear = max(0.01, uCameraNearFar.x);
  float zFar = max(zNear + 1.0, uCameraNearFar.y);
  float dC = ftLinearizeDepth(rawC, zNear, zFar);
  // 决策 #91 模块 B 5Why 治本：对称配对接触 AO + 前景大深度跳变轮廓截断，彻底消灭活动相机时 NPC 周围暗晕与噪点残影！
  float maxContactRange = clamp(dC * 0.048, 0.14, 0.52);
  float bias = max(0.012, dC * 0.006);
  float ign = ftIgnNoise(gl_FragCoord.xy);
  float rotAng = ign * 6.2831853;
  mat2 rotM = mat2(cos(rotAng), -sin(rotAng), sin(rotAng), cos(rotAng));
  float radJitter = 0.75 + 0.45 * fract(ign * 7.31);
  float distScale = clamp(6.0 / max(2.5, dC), 0.45, 1.0);
  vec2 stepUv = uSceneHalfTexel * (3.2 * radJitter * distScale);
  vec2 dirs[4];
  dirs[0] = vec2(1.0, 0.0); dirs[1] = vec2(0.0, 1.0);
  dirs[2] = vec2(0.7071, 0.7071); dirs[3] = vec2(-0.7071, 0.7071);
  float occ = 0.0;
  float validPairs = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 off = (rotM * dirs[i]) * stepUv;
    float dP = ftLinearizeDepth(texture(uSceneDepthTex, ftClampDrsUvWithBounds(sUv + off, uSceneHalfTexel, uSceneDrsUvMax)).r, zNear, zFar);
    float dM = ftLinearizeDepth(texture(uSceneDepthTex, ftClampDrsUvWithBounds(sUv - off, uSceneHalfTexel, uSceneDrsUvMax)).r, zNear, zFar);
    float diffP = dC - dP;
    float diffM = dC - dM;
    float maxJump = max(abs(diffP), abs(diffM));
    float pairW = 1.0 - smoothstep(maxContactRange * 0.45, maxContactRange, maxJump);
    float concavity = 0.5 * (diffP + diffM);
    occ += smoothstep(bias, maxContactRange * 0.55, concavity) * pairW;
    validPairs += pairW;
  }
  float silhouetteFade = smoothstep(1.2, 2.8, validPairs);
  float ao = 1.0 - clamp((occ * 0.25) * silhouetteFade * clamp(uGtaoIntensity, 0.0, 1.25), 0.0, 0.48);
  return clamp(ao, 0.52, 1.0);
}

// v0.6.7.0：Half-Pixel Offset FXAA 3.11 Console（4× ±0.5px 硬件双线性采样 + 感知伽马亮度门控，0 额外帧缓冲、0 双边残影）
float ftPerceptualEdgeLuma(vec3 c) { return ftLumaRec709(sqrt(clamp(c, vec3(0.0), vec3(1.0)))); }

vec3 ftSampleSceneEdgeLumaAa(vec2 sUv) {
  vec3 cM = texture(uSceneTex, sUv).rgb;
  if (uAaEnabled < 0.5) return cM;
  vec2 halfPx = uSceneHalfTexel;
  vec3 cNW = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(-halfPx.x,  halfPx.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
  vec3 cNE = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2( halfPx.x,  halfPx.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
  vec3 cSW = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(-halfPx.x, -halfPx.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
  vec3 cSE = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2( halfPx.x, -halfPx.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
  float lM = ftPerceptualEdgeLuma(cM);
  float lNW = ftPerceptualEdgeLuma(cNW); float lNE = ftPerceptualEdgeLuma(cNE);
  float lSW = ftPerceptualEdgeLuma(cSW); float lSE = ftPerceptualEdgeLuma(cSE);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.045, lMax * 0.14)) return cM;
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
  float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  vec2 px = halfPx * 2.0;
  vec2 dirStep = clamp(dir / (min(abs(dir.x), abs(dir.y)) + dirReduce), vec2(-1.25), vec2(1.25)) * px;
  vec3 rgbA = 0.5 * (texture(uSceneTex, ftClampDrsUvWithBounds(sUv + dirStep * -0.25, uSceneHalfTexel, uSceneDrsUvMax)).rgb + texture(uSceneTex, ftClampDrsUvWithBounds(sUv + dirStep * 0.25, uSceneHalfTexel, uSceneDrsUvMax)).rgb);
  vec3 rgbB = rgbA * 0.5 + 0.25 * (texture(uSceneTex, ftClampDrsUvWithBounds(sUv + dirStep * -0.5, uSceneHalfTexel, uSceneDrsUvMax)).rgb + texture(uSceneTex, ftClampDrsUvWithBounds(sUv + dirStep * 0.5, uSceneHalfTexel, uSceneDrsUvMax)).rgb);
  float lB = ftPerceptualEdgeLuma(rgbB);
  return (lB < lMin || lB > lMax) ? rgbA : rgbB;
}

void main() {
  vec2 sUv = ftClampDrsUvWithBounds(vUv * uSceneDrsUvMax, uSceneHalfTexel, uSceneDrsUvMax);
  vec3 sceneCol = ftSampleSceneEdgeLumaAa(sUv);
  if (uPauseBlurSize > 0.001) {
    vec2 pTex = uSceneHalfTexel * (2.0 * uPauseBlurSize);
    vec3 bx = sceneCol;
    vec3 by = sceneCol;
    for (int i = 1; i <= 3; i++) {
      float fi = float(i);
      bx += texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(pTex.x * fi, 0.0), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      bx += texture(uSceneTex, ftClampDrsUvWithBounds(sUv - vec2(pTex.x * fi, 0.0), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      by += texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(0.0, pTex.y * fi), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      by += texture(uSceneTex, ftClampDrsUvWithBounds(sUv - vec2(0.0, pTex.y * fi), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
    }
    sceneCol = (bx + by) * (0.5 / 7.0);
  }

  if (uGtaoActive > 0.5) {
    if (uHasDepthTex > 0.5) {
      sceneCol *= ftEvalDepthEdgePreservingGtao(sUv);
    } else {
      vec2 stepUv = uSceneHalfTexel * 4.0;
      vec3 nCol = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(0.0, stepUv.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      vec3 sCol = texture(uSceneTex, ftClampDrsUvWithBounds(sUv - vec2(0.0, stepUv.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      float lC = ftLumaRec709(sceneCol);
      float lAvg = 0.5 * (ftLumaRec709(nCol) + ftLumaRec709(sCol));
      sceneCol *= clamp(1.0 - max(0.0, lAvg - lC) * 0.35, 0.78, 1.0);
    }
  }

  if (uDofBlurStrength > 0.001) {
    float edgeMask = smoothstep(0.22, 0.65, length(vUv - vec2(0.5)));
    float blurRadius = edgeMask * uDofBlurStrength;
    if (blurRadius > 0.001) {
      vec2 dofOff = uSceneHalfTexel * (4.0 * blurRadius);
      vec3 d0 = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2( dofOff.x, 0.0), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      vec3 d1 = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(-dofOff.x, 0.0), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      vec3 d2 = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(0.0,  dofOff.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      vec3 d3 = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(0.0, -dofOff.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
      sceneCol = mix(sceneCol, (d0 + d1 + d2 + d3) * 0.25, clamp(blurRadius, 0.0, 0.65));
    }
  }

  vec3 bloomCol = min(texture(uBloomTex, ftClampDrsUvWithBounds(vUv * uBloomDrsUvMax, uBloomHalfTexel, uBloomDrsUvMax)).rgb, vec3(uBloomClamp));
  vec3 hdr = sceneCol + bloomCol * uBloomIntensity;

  // 室内掩体保底底光护航（v0.3.0.0 根治左下象限硬编码：由 uInteriorBlend 驱动全屏均匀底光；uInteriorPreviewRect 默认 0.0 关闭）
  float previewRectMask = smoothstep(0.46, 0.22, vUv.x) * smoothstep(0.85, 0.30, vUv.y);
  float interiorMask = mix(clamp(uInteriorBlend, 0.0, 1.0), max(clamp(uInteriorBlend, 0.0, 1.0), previewRectMask), step(0.5, uInteriorPreviewRect));
  float floorGuard = interiorMask * max(uInteriorFloor, 0.26) * 0.14;
  vec3 linear = max(vec3(floorGuard), hdr * uExposure * uWarmthTint);
  vec3 mappedLinear = vec3(ftToneGtChannel(linear.r), ftToneGtChannel(linear.g), ftToneGtChannel(linear.b));
  vec3 mappedSrgb = pow(max(mappedLinear, vec3(0.0)), vec3(1.0 / 2.2));
  vec3 graded = mix(mappedSrgb, ftSampleStripLut256x16(mappedSrgb), uLutIntensity);
  if (uPauseVignetteIntensity > 0.001) {
    float pDist = length((vUv - vec2(0.5)) * 2.0);
    float pVig = smoothstep(uPauseVignetteRange.x, max(uPauseVignetteRange.x + 0.01, uPauseVignetteRange.y), pDist);
    float pDim = 1.0 - clamp(0.18 * uPauseVignetteIntensity, 0.0, 0.45);
    graded *= pDim * (1.0 - pVig * clamp(uPauseVignetteIntensity, 0.0, 0.85));
  }
  fragColor = vec4(graded, 1.0);
}
`;

function makeVec2(THREE, x, y) {
  if (THREE && typeof THREE.Vector2 === 'function') return new THREE.Vector2(x, y);
  return { x, y, set(nx, ny) { this.x = nx; this.y = ny; return this; } };
}

function makeVec3(THREE, x, y, z) {
  if (THREE && typeof THREE.Vector3 === 'function') return new THREE.Vector3(x, y, z);
  return { x, y, z, set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; } };
}

/**
 * 一次性预分配后效全套 GPU 资源（sceneRt + 4 级 Dual-Kawase RT + 256×16 LUT + 3 套 GLSL3 ShaderMaterial）。
 */
export function allocatePostProcessGpuResources({
  THREE,
  renderer,
  allocMaxW,
  allocMaxH,
  toneMapping,
  blendDecision,
  interiorBlend,
  interiorPreviewRect,
  lutIntensity,
  msaaSamples = 0,
  aaEnabled = true,
}) {
  const isWebGl2 = renderer.capabilities?.isWebGL2 !== false;
  const maxHwSamples = Number.isFinite(Number(renderer.capabilities?.maxSamples))
    ? Math.max(0, Math.trunc(Number(renderer.capabilities.maxSamples)))
    : (isWebGl2 ? 4 : 0);
  const resolvedMsaaSamples = isWebGl2 ? Math.min(maxHwSamples, Math.max(0, Math.trunc(Number(msaaSamples) || 0))) : 0;
  const rtType = isWebGl2 && THREE.HalfFloatType !== undefined ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const bytesPerPixel = isWebGl2 ? 8 : 4;
  let rtAllocationCount = 0;
  let memoryBytes = 0;

  const makeRt = (w, h, withDepth = false, attachDepthTex = false, samples = 0) => {
    const rw = Math.max(1, Math.trunc(w));
    const rh = Math.max(1, Math.trunc(h));
    let depthTexture = null;
    if (withDepth && attachDepthTex && isWebGl2 && typeof THREE.DepthTexture === 'function') {
      depthTexture = new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType ?? THREE.UnsignedShortType);
      if (THREE.DepthFormat !== undefined) depthTexture.format = THREE.DepthFormat;
      depthTexture.minFilter = THREE.NearestFilter ?? THREE.LinearFilter;
      depthTexture.magFilter = THREE.NearestFilter ?? THREE.LinearFilter;
      depthTexture.generateMipmaps = false;
    }
    const rtOpts = {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat, type: rtType,
      depthBuffer: withDepth, depthTexture: depthTexture || undefined, stencilBuffer: false,
      resolveDepthBuffer: Boolean(withDepth && attachDepthTex), resolveStencilBuffer: false, generateMipmaps: false,
    };
    if (samples > 0) rtOpts.samples = samples;
    const rt = new THREE.WebGLRenderTarget(rw, rh, rtOpts);
    if (withDepth && attachDepthTex) { rt.resolveDepthBuffer = true; rt.resolveStencilBuffer = false; }
    if (depthTexture && !rt.depthTexture) rt.depthTexture = depthTexture;
    if (rt.texture) {
      rt.texture.wrapS = THREE.ClampToEdgeWrapping; rt.texture.wrapT = THREE.ClampToEdgeWrapping; rt.texture.anisotropy = 1;
    }
    rtAllocationCount += 1;
    const sampleMul = samples > 1 ? samples : 1;
    memoryBytes += rw * rh * (bytesPerPixel * sampleMul + (withDepth ? 4 * sampleMul : 0));
    return rt;
  };

  const sceneRt = makeRt(allocMaxW, allocMaxH, true, true, resolvedMsaaSamples);
  const hasDepthTexture = Boolean(sceneRt.depthTexture);
  const maxPyramid = computeSimpleBloomPyramid({
    maxWidth: allocMaxW, maxHeight: allocMaxH, baseWidth: allocMaxW, baseHeight: allocMaxH, drsScale: 1.0, activeLevels: 4,
  });
  const bloomDownRts = maxPyramid.levels.map((lv) => makeRt(lv.allocWidth, lv.allocHeight, false));
  const bloomUpRts = maxPyramid.levels.map((lv) => makeRt(lv.allocWidth, lv.allocHeight, false));

  const lutDataObj = toneMapping?.getActiveLutData ? toneMapping.getActiveLutData() : { data: new Uint8Array(256 * 16 * 4) };
  let lutTex = null;
  if (typeof THREE.DataTexture === 'function') {
    lutTex = new THREE.DataTexture(new Uint8Array(lutDataObj.data), 256, 16, THREE.RGBAFormat, THREE.UnsignedByteType);
    lutTex.wrapS = THREE.ClampToEdgeWrapping; lutTex.wrapT = THREE.ClampToEdgeWrapping;
    lutTex.minFilter = THREE.LinearFilter; lutTex.magFilter = THREE.LinearFilter;
    lutTex.generateMipmaps = false; lutTex.anisotropy = 1; lutTex.needsUpdate = true;
    memoryBytes += 256 * 16 * 4;
  }

  const glslVersionOpt = THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {};
  const safePostBlending = THREE.NoBlending !== undefined ? THREE.NoBlending : blendDecision.blending;
  const baseMatOpts = { ...glslVersionOpt, blending: safePostBlending, depthTest: false, depthWrite: false, vertexShader: THREE_GLSL3_POST_QUAD_VERT };

  const bloomDownMat = new THREE.ShaderMaterial({
    ...baseMatOpts, fragmentShader: THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
    uniforms: {
      uSourceTex: { value: null }, uSrcHalfTexel: { value: makeVec2(THREE, 0.5 / allocMaxW, 0.5 / allocMaxH) },
      uSrcDrsUvMax: { value: makeVec2(THREE, 1, 1) }, uIsPrefilter: { value: 1 },
      uThreshold: { value: 1.19 }, uSoftKnee: { value: 0.35 }, uBloomClamp: { value: 3.5 },
    },
  });

  const bloomUpMat = new THREE.ShaderMaterial({
    ...baseMatOpts, fragmentShader: THREE_GLSL3_BLOOM_UPSAMPLE_FRAG,
    uniforms: {
      uLowMipTex: { value: null }, uHighMipTex: { value: null },
      uLowHalfTexel: { value: makeVec2(THREE, 0.01, 0.01) }, uLowDrsUvMax: { value: makeVec2(THREE, 1, 1) },
      uHighHalfTexel: { value: makeVec2(THREE, 0.01, 0.01) }, uHighDrsUvMax: { value: makeVec2(THREE, 1, 1) },
      uBloomClamp: { value: 3.5 },
    },
  });

  const finalCompositeMat = new THREE.ShaderMaterial({
    ...baseMatOpts, fragmentShader: THREE_GLSL3_POST_COMPOSITE_FRAG,
    uniforms: {
      uSceneTex: { value: sceneRt.texture }, uSceneDepthTex: { value: sceneRt.depthTexture || sceneRt.texture },
      uBloomTex: { value: bloomUpRts[0]?.texture || sceneRt.texture }, uLutTex: { value: lutTex },
      uSceneHalfTexel: { value: makeVec2(THREE, 0.5 / allocMaxW, 0.5 / allocMaxH) }, uSceneDrsUvMax: { value: makeVec2(THREE, 1, 1) },
      uBloomHalfTexel: { value: makeVec2(THREE, 0.5 / (maxPyramid.levels[0]?.allocWidth || 1), 0.5 / (maxPyramid.levels[0]?.allocHeight || 1)) },
      uBloomDrsUvMax: { value: makeVec2(THREE, 1, 1) }, uBloomIntensity: { value: 0.26 }, uBloomClamp: { value: 3.5 },
      uGtaoActive: { value: 1.0 }, uHasDepthTex: { value: hasDepthTexture ? 1.0 : 0.0 },
      uCameraNearFar: { value: makeVec2(THREE, 0.1, 200.0) }, uGtaoIntensity: { value: 0.72 },
      uDofBlurStrength: { value: 0.0 }, uExposure: { value: 1.06 },
      uWarmthTint: { value: makeVec3(THREE, 1.03, 1.0, 0.96) }, uInteriorFloor: { value: 0.26 },
      uInteriorBlend: { value: interiorBlend }, uInteriorPreviewRect: { value: interiorPreviewRect ? 1.0 : 0.0 },
      uLutIntensity: { value: lutIntensity }, uAaEnabled: { value: aaEnabled ? 1.0 : 0.0 },
      uPauseBlurSize: { value: 0.0 }, uPauseVignetteIntensity: { value: 0.0 },
      uPauseVignetteRange: { value: makeVec2(THREE, 0.30, 0.94) },
    },
  });

  const postScene = new THREE.Scene();
  const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postQuadGeo = new THREE.PlaneGeometry(2, 2);
  const postQuad = new THREE.Mesh(postQuadGeo, finalCompositeMat);
  postScene.add(postQuad);

  return {
    sceneRt, hasDepthTexture, msaaSamples: resolvedMsaaSamples, bloomDownRts, bloomUpRts, maxPyramid, lutTex,
    postScene, postCamera, postQuadGeo, postQuad,
    bloomDownMat, bloomUpMat, finalCompositeMat, rtAllocationCount, memoryBytes,
  };
}

/**
 * 统一释放后效全套预分配 GPU 资源。
 */
export function disposePostProcessGpuResources(gpu) {
  if (!gpu) return;
  if (gpu.sceneRt?.depthTexture?.dispose) gpu.sceneRt.depthTexture.dispose();
  if (gpu.sceneRt?.dispose) gpu.sceneRt.dispose();
  for (const rt of gpu.bloomDownRts || []) if (rt?.dispose) rt.dispose();
  for (const rt of gpu.bloomUpRts || []) if (rt?.dispose) rt.dispose();
  if (gpu.lutTex?.dispose) gpu.lutTex.dispose();
  if (gpu.postQuadGeo?.dispose) gpu.postQuadGeo.dispose();
  if (gpu.bloomDownMat?.dispose) gpu.bloomDownMat.dispose();
  if (gpu.bloomUpMat?.dispose) gpu.bloomUpMat.dispose();
  if (gpu.finalCompositeMat?.dispose) gpu.finalCompositeMat.dispose();
}

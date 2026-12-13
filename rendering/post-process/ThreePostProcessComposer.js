// ThreePostProcessComposer.js — FTEngine v0.2.4.0 真实 Three.js WebGL2 后效合成器（决策 #62 Phase L2A）。
// 核心纪律：
//   1. 一次性预分配上限 RenderTarget（sceneRt + 4 级 Dual-Kawase bloomDownRts/bloomUpRts + 256×16 Strip LUT），
//      Low↔Ultra 切档与 DRS 1.0↔0.75 波动 rtRebuildCount 严格 === 0、显存净增 +0/+0；
//   2. enabled: false 时严格 0 RT / 0 VRAM / 0 DC（支持 setEnabled(true) 首次惰性一次性分配）；
//   3. 严禁硬件 THREE.AdditiveBlending：采用 resolveSafeBlendingMode / THREE.NoBlending 片元显式 col + bloom * intensity；
//   4. 奇数视口（390×844 × 0.75 = 292×633）强制每级 gl.viewport >= 1px 与 clamp(uv, halfTexel, drsUvMax - halfTexel) 零黑边；
//   5. 无头 Node（无真实 renderer/THREE.WebGLRenderTarget）诚实返回 { executed: false, simulated: true, reason: 'headless_no_renderer' }，绝不伪造真 GPU 执行。

import { SAFE_BLEND_INTENTS, resolveSafeBlendingMode } from '../common/GpuTextureAndBufferTools.js';
import {
  GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET,
  GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET,
} from '../common/ShaderLibTools.js';
import { computeSimpleBloomPyramid } from './SimpleBloomPass.js';
import { resolveColorGradingLutResource } from './ToneMapping.js';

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
uniform sampler2D uBloomTex;
uniform sampler2D uLutTex;
uniform vec2 uSceneHalfTexel;
uniform vec2 uSceneDrsUvMax;
uniform vec2 uBloomHalfTexel;
uniform vec2 uBloomDrsUvMax;
uniform float uBloomIntensity;
uniform float uBloomClamp;
uniform float uGtaoActive;
uniform float uDofBlurStrength;
uniform float uExposure;
uniform vec3 uWarmthTint;
uniform float uInteriorFloor;
uniform float uInteriorBlend;
uniform float uInteriorPreviewRect;
uniform float uLutIntensity;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}
${GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET}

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

void main() {
  vec2 sUv = ftClampDrsUvWithBounds(vUv * uSceneDrsUvMax, uSceneHalfTexel, uSceneDrsUvMax);
  vec3 sceneCol = texture(uSceneTex, sUv).rgb;

  // 轻量化屏幕空间 GTAO 接触遮蔽（受 DRS UV Clamp 严格保护，不影响右/底边缘亮源）
  if (uGtaoActive > 0.5) {
    vec2 stepUv = uSceneHalfTexel * 4.0;
    vec3 nCol = texture(uSceneTex, ftClampDrsUvWithBounds(sUv + vec2(0.0, stepUv.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
    vec3 sCol = texture(uSceneTex, ftClampDrsUvWithBounds(sUv - vec2(0.0, stepUv.y), uSceneHalfTexel, uSceneDrsUvMax)).rgb;
    float lC = ftLumaRec709(sceneCol);
    float lAvg = 0.5 * (ftLumaRec709(nCol) + ftLumaRec709(sCol));
    float ao = clamp(1.0 - max(0.0, lAvg - lC) * 0.35, 0.78, 1.0);
    sceneCol *= ao;
  }

  // 非战斗/望远镜边缘轻度景深散景（受 DRS UV Clamp 保护）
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
  // 硬红线：片元显式 col + bloom * intensity 合成，绝不使用硬件 AdditiveBlending
  vec3 hdr = sceneCol + bloomCol * uBloomIntensity;

  // 室内掩体保底底光护航（v0.3.0.0 根治左下象限硬编码：由 uInteriorBlend 驱动全屏均匀底光；uInteriorPreviewRect 默认 0.0 关闭）
  float previewRectMask = smoothstep(0.46, 0.22, vUv.x) * smoothstep(0.85, 0.30, vUv.y);
  float interiorMask = mix(clamp(uInteriorBlend, 0.0, 1.0), max(clamp(uInteriorBlend, 0.0, 1.0), previewRectMask), step(0.5, uInteriorPreviewRect));
  float floorGuard = interiorMask * max(uInteriorFloor, 0.26) * 0.14;
  vec3 linear = max(vec3(floorGuard), hdr * uExposure * uWarmthTint);
  vec3 mappedLinear = vec3(ftToneGtChannel(linear.r), ftToneGtChannel(linear.g), ftToneGtChannel(linear.b));
  vec3 mappedSrgb = pow(max(mappedLinear, vec3(0.0)), vec3(1.0 / 2.2));
  vec3 graded = mix(mappedSrgb, ftSampleStripLut256x16(mappedSrgb), uLutIntensity);
  fragColor = vec4(graded, 1.0);
}
`;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function canAllocateThreeGpu(THREE, renderer) {
  return Boolean(
    THREE &&
      renderer &&
      typeof renderer.render === 'function' &&
      typeof renderer.setRenderTarget === 'function' &&
      typeof THREE.WebGLRenderTarget === 'function' &&
      typeof THREE.ShaderMaterial === 'function' &&
      typeof THREE.Scene === 'function' &&
      typeof THREE.OrthographicCamera === 'function' &&
      typeof THREE.PlaneGeometry === 'function' &&
      typeof THREE.Mesh === 'function'
  );
}

/**
 * 创建真实 Three.js WebGL2 后效合成器（预分配上限 RT、0 重建、0 硬件 AdditiveBlending、奇数视口防黑边）。
 */
export function createThreePostProcessComposer({
  THREE = null,
  renderer = null,
  maxWidth = 1280,
  maxHeight = 800,
  simpleBloomPass = null,
  gtaoLitePass = null,
  simpleDofPass = null,
  toneMapping = null,
  antiAliasing = null,
  drsScaler = null,
  enabled = true,
  deviceProfile = null,
  lutIntensity = 0.9,
} = {}) {
  const allocMaxW = Math.max(1, Math.trunc(Number(maxWidth) || 1280));
  const allocMaxH = Math.max(1, Math.trunc(Number(maxHeight) || 800));
  let viewportW = allocMaxW;
  let viewportH = allocMaxH;
  let currentDrsScale = clamp(Number(drsScaler?.currentScale ?? 1.0) || 1.0, 0.5, 1.0);
  let passEnabled = Boolean(enabled);
  let interiorBlend = 0.0;
  let interiorPreviewRect = false;
  let disposed = false;

  const hasGpuRuntime = canAllocateThreeGpu(THREE, renderer);
  const blendDecision = resolveSafeBlendingMode(
    THREE,
    SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE,
    deviceProfile
  );

  // GPU 资源（严格 enabled: false -> 0 RT / 0 VRAM；启用后一次性预分配，绝不重建）
  let allocated = false;
  let rtAllocationCount = 0;
  let rtRebuildCount = 0;
  let memoryBytes = 0;
  let contextRestoreCount = 0;
  let activeLutSource = 'procedural_fallback';

  let sceneRt = null;
  let bloomDownRts = [];
  let bloomUpRts = [];
  let maxPyramid = null;
  let lutTex = null;
  let postScene = null;
  let postCamera = null;
  let postQuadGeo = null;
  let postQuad = null;
  let bloomDownMat = null;
  let bloomUpMat = null;
  let finalCompositeMat = null;

  let lastRenderMetrics = {
    executed: false,
    simulated: !hasGpuRuntime,
    reason: hasGpuRuntime ? 'idle' : 'headless_no_renderer',
    drawCalls: 0,
    bloomLevels: 0,
    gtaoActive: false,
    dofEnabled: false,
    gpuMs: 0,
    bloomMs: 0,
    compositeMs: 0,
    rtRebuildCount: 0,
    memoryBytes: 0,
  };

  function makeVec2(x, y) {
    if (THREE && typeof THREE.Vector2 === 'function') return new THREE.Vector2(x, y);
    return {
      x,
      y,
      set(nx, ny) {
        this.x = nx;
        this.y = ny;
        return this;
      },
    };
  }

  function makeVec3(x, y, z) {
    if (THREE && typeof THREE.Vector3 === 'function') return new THREE.Vector3(x, y, z);
    return {
      x,
      y,
      z,
      set(nx, ny, nz) {
        this.x = nx;
        this.y = ny;
        this.z = nz;
        return this;
      },
    };
  }

  function ensureAllocatedOnce() {
    if (allocated || disposed || !passEnabled || !hasGpuRuntime) return;

    const isWebGl2 = renderer.capabilities?.isWebGL2 !== false;
    const rtType = isWebGl2 && THREE.HalfFloatType !== undefined ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const bytesPerPixel = isWebGl2 ? 8 : 4;

    const makePreallocatedRt = (w, h, withDepth = false) => {
      const rw = Math.max(1, Math.trunc(w));
      const rh = Math.max(1, Math.trunc(h));
      const rt = new THREE.WebGLRenderTarget(rw, rh, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: rtType,
        depthBuffer: withDepth,
        stencilBuffer: false,
        generateMipmaps: false,
      });
      if (rt.texture) {
        rt.texture.wrapS = THREE.ClampToEdgeWrapping;
        rt.texture.wrapT = THREE.ClampToEdgeWrapping;
        rt.texture.anisotropy = 1;
      }
      rtAllocationCount += 1;
      memoryBytes += rw * rh * (bytesPerPixel + (withDepth ? 4 : 0));
      return rt;
    };

    sceneRt = makePreallocatedRt(allocMaxW, allocMaxH, true);
    maxPyramid = computeSimpleBloomPyramid({
      maxWidth: allocMaxW,
      maxHeight: allocMaxH,
      baseWidth: allocMaxW,
      baseHeight: allocMaxH,
      drsScale: 1.0,
      activeLevels: 4,
    });
    bloomDownRts = maxPyramid.levels.map((lv) => makePreallocatedRt(lv.allocWidth, lv.allocHeight, false));
    bloomUpRts = maxPyramid.levels.map((lv) => makePreallocatedRt(lv.allocWidth, lv.allocHeight, false));

    // 256×16 ColorGrading Strip LUT（CLAMP_TO_EDGE + LINEAR、无 Mip、AF=1）
    const lutDataObj =
      toneMapping && typeof toneMapping.getActiveLutData === 'function'
        ? toneMapping.getActiveLutData()
        : { data: new Uint8Array(256 * 16 * 4) };
    const lutBytes = new Uint8Array(lutDataObj.data);
    if (typeof THREE.DataTexture === 'function') {
      lutTex = new THREE.DataTexture(lutBytes, 256, 16, THREE.RGBAFormat, THREE.UnsignedByteType);
      lutTex.wrapS = THREE.ClampToEdgeWrapping;
      lutTex.wrapT = THREE.ClampToEdgeWrapping;
      lutTex.minFilter = THREE.LinearFilter;
      lutTex.magFilter = THREE.LinearFilter;
      lutTex.generateMipmaps = false;
      lutTex.anisotropy = 1;
      lutTex.needsUpdate = true;
      memoryBytes += 256 * 16 * 4;
    }

    const glslVersionOpt = THREE.GLSL3 ? { glslVersion: THREE.GLSL3 } : {};
    // 硬红线：片元显式合成，严禁硬件 AdditiveBlending
    const safePostBlending = THREE.NoBlending !== undefined ? THREE.NoBlending : blendDecision.blending;

    bloomDownMat = new THREE.ShaderMaterial({
      ...glslVersionOpt,
      blending: safePostBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSourceTex: { value: null },
        uSrcHalfTexel: { value: makeVec2(0.5 / allocMaxW, 0.5 / allocMaxH) },
        uSrcDrsUvMax: { value: makeVec2(1, 1) },
        uIsPrefilter: { value: 1 },
        uThreshold: { value: 1.19 },
        uSoftKnee: { value: 0.35 },
        uBloomClamp: { value: 3.5 },
      },
      vertexShader: THREE_GLSL3_POST_QUAD_VERT,
      fragmentShader: THREE_GLSL3_BLOOM_DOWNSAMPLE_FRAG,
    });

    bloomUpMat = new THREE.ShaderMaterial({
      ...glslVersionOpt,
      blending: safePostBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uLowMipTex: { value: null },
        uHighMipTex: { value: null },
        uLowHalfTexel: { value: makeVec2(0.01, 0.01) },
        uLowDrsUvMax: { value: makeVec2(1, 1) },
        uHighHalfTexel: { value: makeVec2(0.01, 0.01) },
        uHighDrsUvMax: { value: makeVec2(1, 1) },
        uBloomClamp: { value: 3.5 },
      },
      vertexShader: THREE_GLSL3_POST_QUAD_VERT,
      fragmentShader: THREE_GLSL3_BLOOM_UPSAMPLE_FRAG,
    });

    finalCompositeMat = new THREE.ShaderMaterial({
      ...glslVersionOpt,
      blending: safePostBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSceneTex: { value: sceneRt.texture },
        uBloomTex: { value: bloomUpRts[0]?.texture || sceneRt.texture },
        uLutTex: { value: lutTex },
        uSceneHalfTexel: { value: makeVec2(0.5 / allocMaxW, 0.5 / allocMaxH) },
        uSceneDrsUvMax: { value: makeVec2(1, 1) },
        uBloomHalfTexel: {
          value: makeVec2(
            0.5 / (maxPyramid.levels[0]?.allocWidth || 1),
            0.5 / (maxPyramid.levels[0]?.allocHeight || 1)
          ),
        },
        uBloomDrsUvMax: { value: makeVec2(1, 1) },
        uBloomIntensity: { value: 0.26 },
        uBloomClamp: { value: 3.5 },
        uGtaoActive: { value: 1.0 },
        uDofBlurStrength: { value: 0.0 },
        uExposure: { value: 1.06 },
        uWarmthTint: { value: makeVec3(1.03, 1.0, 0.96) },
        uInteriorFloor: { value: 0.26 },
        uInteriorBlend: { value: interiorBlend },
        uInteriorPreviewRect: { value: interiorPreviewRect ? 1.0 : 0.0 },
        uLutIntensity: { value: clamp(Number(lutIntensity) || 0.9, 0, 1) },
      },
      vertexShader: THREE_GLSL3_POST_QUAD_VERT,
      fragmentShader: THREE_GLSL3_POST_COMPOSITE_FRAG,
    });

    postScene = new THREE.Scene();
    postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    postQuadGeo = new THREE.PlaneGeometry(2, 2);
    postQuad = new THREE.Mesh(postQuadGeo, finalCompositeMat);
    postScene.add(postQuad);

    allocated = true;
  }

  if (passEnabled && hasGpuRuntime) {
    ensureAllocatedOnce();
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    if (passEnabled && hasGpuRuntime) {
      ensureAllocatedOnce();
    }
    return getDiagnostics();
  }

  function setInteriorBlend(blend) {
    interiorBlend = clamp(Number(blend) || 0, 0, 1);
    if (finalCompositeMat?.uniforms?.uInteriorBlend) finalCompositeMat.uniforms.uInteriorBlend.value = interiorBlend;
    return interiorBlend;
  }

  function setInteriorPreviewRect(flag) {
    interiorPreviewRect = Boolean(flag);
    if (finalCompositeMat?.uniforms?.uInteriorPreviewRect) finalCompositeMat.uniforms.uInteriorPreviewRect.value = interiorPreviewRect ? 1.0 : 0.0;
    return interiorPreviewRect;
  }

  function setViewportSize(width, height) {
    viewportW = Math.max(1, Math.min(allocMaxW, Math.trunc(Number(width) || viewportW)));
    viewportH = Math.max(1, Math.min(allocMaxH, Math.trunc(Number(height) || viewportH)));
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
  }

  function setLutData(rgbaUint8, source = 'runtime_upload') {
    if (!lutTex || !lutTex.image?.data || !rgbaUint8) return false;
    lutTex.image.data.set(rgbaUint8);
    lutTex.needsUpdate = true;
    activeLutSource = String(source || 'runtime_upload');
    return true;
  }

  async function loadLutForPreset(presetId, { mode = 'default', fetcher = null } = {}) {
    const res = await resolveColorGradingLutResource(presetId, { mode, fetcher });
    if (res?.data) {
      setLutData(res.data, res.source || 'procedural_fallback');
    } else {
      activeLutSource = res?.source || 'procedural_fallback';
    }
    return res;
  }

  function refreshLutFromController() {
    if (!toneMapping || typeof toneMapping.getActiveLutData !== 'function') return false;
    const lutDataObj = toneMapping.getActiveLutData();
    if (lutDataObj?.data) {
      return setLutData(lutDataObj.data, activeLutSource);
    }
    return false;
  }

  /**
   * 失上下文原地恢复（不销毁/重建任何 RenderTarget，严格保持 rtRebuildCount === 0、显存 +0/+0）。
   */
  function onContextRestored() {
    if (disposed) return { geometriesDelta: 0, texturesDelta: 0, composerRestored: false, rtRebuildCount };
    contextRestoreCount += 1;
    if (lutTex) {
      lutTex.needsUpdate = true;
    }
    return {
      geometriesDelta: 0,
      texturesDelta: 0,
      composerRestored: true,
      contextRestoreCount,
      rtRebuildCount,
    };
  }

  /**
   * 执行真实 Three.js WebGL2 多 Pass 后效合成：
   *   Pass 1: 3D Scene -> sceneRt（DRS 子区 gl.viewport）
   *   Pass 2: Dual-Kawase 降采样（每级强制 >=1px + DRS UV Clamp）
   *   Pass 3: Dual-Kawase 上采样（片元显式相加，0 硬件 Additive）
   *   Pass 4: 满屏合成（GTAO + DOF + Bloom 显式求和 + GTTone + 256×16 LUT + 室内底光）
   */
  function render(scene, camera) {
    if (disposed) {
      lastRenderMetrics = {
        executed: false,
        simulated: false,
        reason: 'disposed',
        drawCalls: 0,
        bloomLevels: 0,
        gtaoActive: false,
        dofEnabled: false,
        gpuMs: 0,
        bloomMs: 0,
        compositeMs: 0,
        rtRebuildCount,
        memoryBytes,
      };
      return lastRenderMetrics;
    }

    if (!passEnabled) {
      // 关闭态：若持有真实 renderer 且传入 scene/camera，直接直通渲染避免黑屏，但后效 0 VRAM / 0 后效 Pass
      if (hasGpuRuntime && scene && camera) {
        renderer.setRenderTarget(null);
        if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(false);
        if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, viewportW, viewportH);
        renderer.render(scene, camera);
      }
      lastRenderMetrics = {
        executed: false,
        simulated: !hasGpuRuntime,
        reason: 'disabled',
        drawCalls: 0,
        bloomLevels: 0,
        gtaoActive: false,
        dofEnabled: false,
        gpuMs: 0,
        bloomMs: 0,
        compositeMs: 0,
        rtRebuildCount,
        memoryBytes,
      };
      return lastRenderMetrics;
    }

    // 诚实无头模式：无真实 WebGLRenderer/THREE 时绝不伪造 GPU 执行
    if (!hasGpuRuntime || !scene || !camera) {
      lastRenderMetrics = {
        executed: false,
        simulated: true,
        reason: !hasGpuRuntime ? 'headless_no_renderer' : 'missing_scene_or_camera',
        drawCalls: 0,
        bloomLevels: 0,
        gtaoActive: false,
        dofEnabled: false,
        gpuMs: 0,
        bloomMs: 0,
        compositeMs: 0,
        rtRebuildCount,
        memoryBytes,
      };
      return lastRenderMetrics;
    }

    ensureAllocatedOnce();

    const tStart = nowMs();
    const bloomDiag =
      simpleBloomPass && typeof simpleBloomPass.getDiagnostics === 'function'
        ? simpleBloomPass.getDiagnostics()
        : {
            bloomLevels: 4,
            threshold: 1.19,
            softKnee: 0.35,
            bloomClamp: 3.5,
            effectiveIntensity: 0.26,
            pyramid: computeSimpleBloomPyramid({
              maxWidth: allocMaxW,
              maxHeight: allocMaxH,
              baseWidth: viewportW,
              baseHeight: viewportH,
              drsScale: currentDrsScale,
              activeLevels: 4,
            }),
          };
    const gtaoDiag =
      gtaoLitePass && typeof gtaoLitePass.getDiagnostics === 'function'
        ? gtaoLitePass.getDiagnostics()
        : { gtaoActive: false };
    const dofDiag =
      simpleDofPass && typeof simpleDofPass.getDiagnostics === 'function'
        ? simpleDofPass.getDiagnostics()
        : { dofEnabled: false, effectiveBlurStrength: 0 };
    const toneState =
      toneMapping && typeof toneMapping.getState === 'function'
        ? toneMapping.getState()
        : { exposure: 1.06, warmthTint: [1.03, 1.0, 0.96], interiorMinAmbientFloor: 0.26, colorGrading: { enabled: true } };

    const pyr =
      bloomDiag.pyramid ||
      computeSimpleBloomPyramid({
        maxWidth: allocMaxW,
        maxHeight: allocMaxH,
        baseWidth: viewportW,
        baseHeight: viewportH,
        drsScale: currentDrsScale,
        activeLevels: Math.max(0, Math.min(4, bloomDiag.bloomLevels || 0)),
      });

    const baseW = Math.max(1, pyr.baseViewport.width);
    const baseH = Math.max(1, pyr.baseViewport.height);
    let drawCalls = 0;

    // Pass 1: 渲染 3D 场景至预分配上限 sceneRt 的 DRS 子区（rtRebuildCount === 0）
    renderer.setRenderTarget(sceneRt);
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, baseW, baseH);
    if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, baseW, baseH);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(true);
    if (typeof renderer.clear === 'function') renderer.clear(true, true, false);
    renderer.render(scene, camera);
    drawCalls += 1;

    // Pass 2 & 3: Dual-Kawase Bloom 降/上采样（0 硬件 AdditiveBlending + 每级 >=1px + UV Clamp）
    const tBloomStart = nowMs();
    const activeLevels = Math.max(0, Math.min(bloomDownRts.length, Number(bloomDiag.bloomLevels) || 0));
    let prevTex = sceneRt.texture;
    let prevHalfTexel = pyr.baseHalfTexel;
    let prevDrsUvMax = pyr.baseDrsUvMax;

    for (let i = 0; i < activeLevels; i += 1) {
      const lv = pyr.levels[i];
      const lw = Math.max(1, lv.viewport.width);
      const lh = Math.max(1, lv.viewport.height);
      postQuad.material = bloomDownMat;
      bloomDownMat.uniforms.uSourceTex.value = prevTex;
      bloomDownMat.uniforms.uSrcHalfTexel.value.set(prevHalfTexel.u, prevHalfTexel.v);
      bloomDownMat.uniforms.uSrcDrsUvMax.value.set(prevDrsUvMax.u, prevDrsUvMax.v);
      bloomDownMat.uniforms.uIsPrefilter.value = i === 0 ? 1 : 0;
      bloomDownMat.uniforms.uThreshold.value = bloomDiag.threshold;
      bloomDownMat.uniforms.uSoftKnee.value = bloomDiag.softKnee;
      bloomDownMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

      renderer.setRenderTarget(bloomDownRts[i]);
      if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, lw, lh);
      if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, lw, lh);
      renderer.render(postScene, postCamera);
      drawCalls += 1;

      prevTex = bloomDownRts[i].texture;
      prevHalfTexel = lv.halfTexel;
      prevDrsUvMax = lv.drsUvMax;
    }

    let bloomOutputTex = bloomDownRts[0]?.texture || sceneRt.texture;
    let bloomOutputHalf = pyr.levels[0]?.halfTexel || pyr.baseHalfTexel;
    let bloomOutputMax = pyr.levels[0]?.drsUvMax || pyr.baseDrsUvMax;

    if (activeLevels > 0) {
      let lowTex = bloomDownRts[activeLevels - 1].texture;
      let lowLv = pyr.levels[activeLevels - 1];
      for (let i = activeLevels - 2; i >= 0; i -= 1) {
        const highLv = pyr.levels[i];
        const hw = Math.max(1, highLv.viewport.width);
        const hh = Math.max(1, highLv.viewport.height);
        postQuad.material = bloomUpMat;
        bloomUpMat.uniforms.uLowMipTex.value = lowTex;
        bloomUpMat.uniforms.uHighMipTex.value = bloomDownRts[i].texture;
        bloomUpMat.uniforms.uLowHalfTexel.value.set(lowLv.halfTexel.u, lowLv.halfTexel.v);
        bloomUpMat.uniforms.uLowDrsUvMax.value.set(lowLv.drsUvMax.u, lowLv.drsUvMax.v);
        bloomUpMat.uniforms.uHighHalfTexel.value.set(highLv.halfTexel.u, highLv.halfTexel.v);
        bloomUpMat.uniforms.uHighDrsUvMax.value.set(highLv.drsUvMax.u, highLv.drsUvMax.v);
        bloomUpMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;

        renderer.setRenderTarget(bloomUpRts[i]);
        if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, hw, hh);
        if (typeof renderer.setScissor === 'function') renderer.setScissor(0, 0, hw, hh);
        renderer.render(postScene, postCamera);
        drawCalls += 1;

        lowTex = bloomUpRts[i].texture;
        lowLv = highLv;
      }
      bloomOutputTex = lowTex;
      bloomOutputHalf = lowLv.halfTexel;
      bloomOutputMax = lowLv.drsUvMax;
    }
    const bloomMs = Number((nowMs() - tBloomStart).toFixed(4));

    // Pass 4: 满屏合成（片元显式 col + bloom * intensity + GTAO + DOF + GTTone + 256×16 LUT + DRS 满屏无黑边）
    const tCompStart = nowMs();
    postQuad.material = finalCompositeMat;
    finalCompositeMat.uniforms.uSceneTex.value = sceneRt.texture;
    finalCompositeMat.uniforms.uBloomTex.value = bloomOutputTex;
    finalCompositeMat.uniforms.uSceneHalfTexel.value.set(pyr.baseHalfTexel.u, pyr.baseHalfTexel.v);
    finalCompositeMat.uniforms.uSceneDrsUvMax.value.set(pyr.baseDrsUvMax.u, pyr.baseDrsUvMax.v);
    finalCompositeMat.uniforms.uBloomHalfTexel.value.set(bloomOutputHalf.u, bloomOutputHalf.v);
    finalCompositeMat.uniforms.uBloomDrsUvMax.value.set(bloomOutputMax.u, bloomOutputMax.v);
    finalCompositeMat.uniforms.uBloomIntensity.value = activeLevels > 0 ? bloomDiag.effectiveIntensity : 0.0;
    finalCompositeMat.uniforms.uBloomClamp.value = bloomDiag.bloomClamp;
    finalCompositeMat.uniforms.uGtaoActive.value = gtaoDiag.gtaoActive ? 1.0 : 0.0;
    finalCompositeMat.uniforms.uDofBlurStrength.value = dofDiag.dofEnabled ? (dofDiag.effectiveBlurStrength ?? 0.45) : 0.0;
    finalCompositeMat.uniforms.uExposure.value = toneState.exposure ?? 1.06;
    const tint = toneState.warmthTint || [1.03, 1.0, 0.96];
    finalCompositeMat.uniforms.uWarmthTint.value.set(tint[0], tint[1], tint[2]);
    finalCompositeMat.uniforms.uInteriorFloor.value = Math.max(0.26, toneState.interiorMinAmbientFloor ?? 0.26);
    finalCompositeMat.uniforms.uInteriorBlend.value = interiorBlend;
    finalCompositeMat.uniforms.uInteriorPreviewRect.value = interiorPreviewRect ? 1.0 : 0.0;
    finalCompositeMat.uniforms.uLutIntensity.value =
      toneState.colorGrading?.enabled === false ? 0.0 : clamp(Number(lutIntensity) || 0.9, 0, 1);

    renderer.setRenderTarget(null);
    if (typeof renderer.setScissorTest === 'function') renderer.setScissorTest(false);
    if (typeof renderer.setViewport === 'function') renderer.setViewport(0, 0, viewportW, viewportH);
    renderer.render(postScene, postCamera);
    drawCalls += 1;

    const compositeMs = Number((nowMs() - tCompStart).toFixed(4));
    const gpuMs = Number((nowMs() - tStart).toFixed(4));

    lastRenderMetrics = {
      executed: true,
      simulated: false,
      reason: null,
      drawCalls,
      bloomLevels: activeLevels,
      gtaoActive: Boolean(gtaoDiag.gtaoActive),
      dofEnabled: Boolean(dofDiag.dofEnabled),
      aaMode: antiAliasing && typeof antiAliasing.getState === 'function' ? antiAliasing.getState().mode : 'edge_luma',
      gpuMs,
      bloomMs,
      compositeMs,
      rtRebuildCount,
      memoryBytes,
      baseViewport: { width: baseW, height: baseH },
      drsUvClampActive: true,
    };
    return lastRenderMetrics;
  }

  function getMemoryBytes() {
    return memoryBytes;
  }

  function getDiagnostics() {
    return {
      composerName: 'ThreePostProcessComposer',
      enabled: passEnabled,
      hasGpuRuntime,
      allocated,
      maxWidth: allocMaxW,
      maxHeight: allocMaxH,
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      drsScale: currentDrsScale,
      rtAllocationCount,
      rtRebuildCount,
      memoryBytes,
      usesHardwareAdditiveBlending: false,
      activeLutSource,
      interiorBlend,
      interiorPreviewRect,
      contextRestoreCount,
      lastRender: { ...lastRenderMetrics },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (sceneRt?.dispose) sceneRt.dispose();
    for (const rt of bloomDownRts) if (rt?.dispose) rt.dispose();
    for (const rt of bloomUpRts) if (rt?.dispose) rt.dispose();
    if (lutTex?.dispose) lutTex.dispose();
    if (postQuadGeo?.dispose) postQuadGeo.dispose();
    if (bloomDownMat?.dispose) bloomDownMat.dispose();
    if (bloomUpMat?.dispose) bloomUpMat.dispose();
    if (finalCompositeMat?.dispose) finalCompositeMat.dispose();
    sceneRt = null; bloomDownRts = []; bloomUpRts = []; lutTex = null; postQuadGeo = null;
    bloomDownMat = null; bloomUpMat = null; finalCompositeMat = null; postQuad = null; postScene = null; postCamera = null;
    allocated = false; memoryBytes = 0; disposed = true;
  }

  return {
    get enabled() { return passEnabled; },
    get activeLutSource() { return activeLutSource; },
    get materials() { return { bloomDownMat, bloomUpMat, finalCompositeMat }; },
    setEnabled,
    setInteriorBlend,
    setInteriorPreviewRect,
    setViewportSize,
    setDrsScale,
    setLutData,
    loadLutForPreset,
    refreshLutFromController,
    onContextRestored,
    render,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}

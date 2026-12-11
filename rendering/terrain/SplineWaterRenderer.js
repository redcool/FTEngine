// SplineWaterRenderer.js — Phase F2 样条河道深度水体渲染器（消费 Phase F1 RiverSpline + 共享 DepthTexture + Phase F2 LocalInteractiveField2D('Wave')）。
// 核心能力：
//   1. 岸边柔边消锯齿（Shore Soft-Edge Alpha）+ Beer-Lambert 深浅水体吸收 + 岸线/礁石白沫。
//   2. 全血高配轨（full）：双层错向滚动法线 + 波动方程梯度法线扰动（折射与高光碎波）+ 菲涅尔反射 + 浪尖白沫。
//   3. 省电/关法线降级轨（power_save_no_normal）：0 次法线采样，直接以 Wave 梯度驱动连贯动态 V 字白沫（Foam Mask）与柔和亮边，
//      绝不退化为死板廉价的静态圆圈贴片！
//   4. 零外部依赖、零 GPU 回读、100% 兼容 ±100m 大世界原点漂移。

export const WATER_QUALITY_TIERS = Object.freeze({
  FULL: 'full',
  POWER_SAVE_NO_NORMAL: 'power_save_no_normal',
});

export const DEFAULT_SPLINE_WATER_CONFIG = Object.freeze({
  qualityTier: WATER_QUALITY_TIERS.FULL,
  shoreSoftEdgeMeters: 0.24,
  foamDepthMeters: 0.42,
  maxDepthMeters: 3.4,
  shallowColor: [0.22, 0.49, 0.52],
  deepColor: [0.05, 0.14, 0.19],
  foamColor: [0.89, 0.95, 0.98],
  skyReflectColor: [0.56, 0.68, 0.76],
  absorptionExtinction: [0.68, 0.34, 0.24],
  normalScrollSpeedA: [0.045, 0.085],
  normalScrollSpeedB: [-0.038, 0.062],
  normalStrength: 0.46,
  waveNormalStrength: 1.35,
  fresnelF0: 0.02,
  fresnelPower: 5.0,
  wakeFoamBoostFull: 0.85,
  wakeFoamBoostPowerSave: 1.25,
  wakeCrestBrightBoost: 0.34,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixScalar(a, b, t) {
  return a + (b - a) * t;
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

/**
 * WebGL2 GLSL 300 es 样条河道水体顶点着色器。
 */
export const GLSL300_SPLINE_WATER_VERT = /* glsl */ `#version 300 es
precision highp float;

in vec3 aPosition;
in vec2 aUv;
in float aRiverWidth;

uniform mat4 uViewProj;
uniform vec3 uOriginShift;
uniform float uTime;

out vec3 vWorldPos;
out vec2 vUv;
out float vRiverWidth;
out vec4 vClipPos;

void main() {
  vec3 wp = aPosition + uOriginShift;
  // 极微弱纵向水面呼吸起伏，不破坏岸线贴合
  wp.y += sin(wp.x * 0.35 + wp.z * 0.28 + uTime * 1.4) * 0.012;
  vWorldPos = wp;
  vUv = aUv;
  vRiverWidth = aRiverWidth;
  vClipPos = uViewProj * vec4(wp, 1.0);
  gl_Position = vClipPos;
}
`;

/**
 * WebGL2 GLSL 300 es 样条河道深度水体片元着色器。
 * 支持 uUseNormals == 1（全血双层法线 + 折射高光 + 菲涅尔）与 uUseNormals == 0（省电无 normal 轨：直接以 Wave 梯度驱动动态 V 字白沫与亮边）。
 */
export const GLSL300_SPLINE_WATER_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec2 vUv;
in float vRiverWidth;
in vec4 vClipPos;

uniform sampler2D uDepthTex;
uniform sampler2D uWaveFieldTex; // LocalInteractiveField2D('Wave'): R=height, G=gradX, B=gradZ, A=foamMask
uniform sampler2D uWaterNormalTex;

uniform vec4 uFieldBounds; // xy = centerXZ, z = halfExtent, w = texelSize
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uFoamColor;
uniform vec3 uSkyReflectColor;
uniform vec3 uExtinction;
uniform vec4 uWaterParams; // x = shoreSoftEdge, y = foamDepth, z = time, w = useNormals (1 or 0)
uniform vec2 uNearFar;     // x = near, y = far

out vec4 fragColor;

float linearizeDepth(float ndcDepth, float nearZ, float farZ) {
  float z = ndcDepth * 2.0 - 1.0;
  return (2.0 * nearZ * farZ) / max(1e-4, farZ + nearZ - z * (farZ - nearZ));
}

void main() {
  vec2 screenUv = (vClipPos.xy / max(1e-5, vClipPos.w)) * 0.5 + 0.5;
  float sceneRawDepth = texture(uDepthTex, screenUv).r;
  float sceneLin = linearizeDepth(sceneRawDepth, uNearFar.x, uNearFar.y);
  float waterLin = linearizeDepth(gl_FragCoord.z, uNearFar.x, uNearFar.y);
  float waterDepth = max(0.0, sceneLin - waterLin);

  // 采样局部滚动 Wave 交互场（边界外平滑衰减为 0）
  vec2 fieldUv = (vWorldPos.xz - (uFieldBounds.xy - vec2(uFieldBounds.z))) / max(1e-4, uFieldBounds.z * 2.0);
  float inField = step(0.0, fieldUv.x) * step(fieldUv.x, 1.0) * step(0.0, fieldUv.y) * step(fieldUv.y, 1.0);
  vec2 edgeFade2 = smoothstep(0.0, 0.08, fieldUv) * (1.0 - smoothstep(0.92, 1.0, fieldUv));
  float fieldMask = inField * edgeFade2.x * edgeFade2.y;

  vec4 waveSample = texture(uWaveFieldTex, clamp(fieldUv, 0.0, 1.0));
  float waveHeight = (waveSample.r * 2.0 - 1.0) * fieldMask;
  vec2 waveGrad = (waveSample.gb * 2.0 - 1.0) * fieldMask;
  float wakeFoam = waveSample.a * fieldMask;

  // 1. 岸边柔边消锯齿 + Beer-Lambert 深浅水体吸收
  float shoreAlpha = smoothstep(0.0, max(0.02, uWaterParams.x), waterDepth);
  vec3 transmittance = exp(-uExtinction * waterDepth);
  vec3 waterBody = mix(uDeepColor, uShallowColor, clamp(transmittance, 0.0, 1.0));

  // 2. 岸线/礁石白沫（沿河道流速轻微摆动）
  float t = uWaterParams.z;
  float shoreRipple = 0.5 + 0.5 * sin(vUv.y * 18.0 - t * 3.1 + sin(vUv.x * 12.0) * 1.4);
  float shoreFoam = (1.0 - smoothstep(0.02, max(0.06, uWaterParams.y), waterDepth)) * (0.55 + 0.45 * shoreRipple);

  vec3 viewDir = normalize(uCameraPos - vWorldPos);
  vec3 sunDir = normalize(uSunDir);
  vec3 finalColor;

  if (uWaterParams.w > 0.5) {
    // 全血高配轨：双层错向滚动法线 + Wave 梯度法线扰动（折射与高光碎波）+ 菲涅尔反射
    vec2 uvA = vWorldPos.xz * 0.14 + vec2(0.045, 0.085) * t;
    vec2 uvB = vWorldPos.xz * 0.21 + vec2(-0.038, 0.062) * t;
    vec3 nA = texture(uWaterNormalTex, uvA).xyz * 2.0 - 1.0;
    vec3 nB = texture(uWaterNormalTex, uvB).xyz * 2.0 - 1.0;
    vec3 normal = normalize(vec3(
      (nA.x + nB.x) * 0.28 - waveGrad.x * 1.35,
      1.0,
      (nA.y + nB.y) * 0.28 - waveGrad.y * 1.35
    ));

    float ndotv = clamp(dot(normal, viewDir), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);
    vec3 halfVec = normalize(sunDir + viewDir);
    float spec = pow(max(dot(normal, halfVec), 0.0), 96.0) * (1.0 + length(waveGrad) * 1.6);

    float dynamicFoam = clamp(shoreFoam + wakeFoam * 0.85 + max(0.0, waveHeight) * 0.25, 0.0, 1.0);
    vec3 litWater = mix(waterBody, uSkyReflectColor, fresnel * 0.72) + uSunColor * spec * 1.15;
    finalColor = mix(litWater, uFoamColor, dynamicFoam);
  } else {
    // 省电/关法线降级轨：0 次法线采样，直接以 Wave 梯度驱动连贯动态 V 字白沫与柔和亮边
    float gradMag = length(waveGrad);
    float ndotvFlat = clamp(viewDir.y, 0.0, 1.0);
    float fresnelFlat = 0.02 + 0.98 * pow(1.0 - ndotvFlat, 4.2);
    float wakeCrestBright = clamp(max(0.0, waveHeight) * 0.65 + gradMag * 0.55, 0.0, 0.55);
    float dynamicWakeFoam = clamp(shoreFoam + wakeFoam * 1.25 + gradMag * 0.72, 0.0, 1.0);

    vec3 baseWater = mix(waterBody, uSkyReflectColor, fresnelFlat * 0.52);
    baseWater += uSunColor * (wakeCrestBright * 0.34);
    finalColor = mix(baseWater, uFoamColor, dynamicWakeFoam);
  }

  float finalAlpha = clamp(shoreAlpha * (0.76 + (1.0 - transmittance.r) * 0.22), 0.0, 0.98);
  fragColor = vec4(finalColor, finalAlpha);
}
`;

/**
 * WebGPU WGSL 同源样条深度水体着色器（含全血轨与省电无 normal 轨）。
 */
export const WGSL_SPLINE_WATER_SHADER = /* wgsl */ `
struct WaterUniforms {
  viewProj: mat4x4<f32>,
  originShift: vec4<f32>,
  fieldBounds: vec4<f32>,  // xy=centerXZ, z=halfExtent, w=texelSize
  cameraPosTime: vec4<f32>, // xyz=cameraPos, w=time
  sunDirTier: vec4<f32>,    // xyz=sunDir, w=useNormals (1.0 or 0.0)
  shallowColor: vec4<f32>,  // rgb, a=shoreSoftEdge
  deepColor: vec4<f32>,     // rgb, a=foamDepth
  foamColor: vec4<f32>,     // rgb, a=fresnelF0
  extinction: vec4<f32>,    // rgb, a=maxDepth
};

@group(0) @binding(0) var<uniform> uWater: WaterUniforms;
@group(0) @binding(1) var uWaveFieldTex: texture_2d<f32>;
@group(0) @binding(2) var uWaterSampler: sampler;

struct WaterOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) uv: vec2<f32>,
};

@vertex
fn vs_main(@location(0) pos: vec3<f32>, @location(1) uv: vec2<f32>) -> WaterOut {
  var out: WaterOut;
  let wp = pos + uWater.originShift.xyz;
  out.worldPos = wp;
  out.uv = uv;
  out.clipPos = uWater.viewProj * vec4<f32>(wp, 1.0);
  return out;
}

@fragment
fn fs_main(in: WaterOut) -> @location(0) vec4<f32> {
  let halfExt = max(1e-4, uWater.fieldBounds.z);
  let fieldUv = (in.worldPos.xz - (uWater.fieldBounds.xy - vec2<f32>(halfExt))) / (halfExt * 2.0);
  let waveSample = textureSample(uWaveFieldTex, uWaterSampler, clamp(fieldUv, vec2<f32>(0.0), vec2<f32>(1.0)));
  let waveHeight = waveSample.r * 2.0 - 1.0;
  let waveGrad = waveSample.gb * 2.0 - 1.0;
  let wakeFoam = waveSample.a;

  let approxDepth = clamp((0.5 - abs(in.uv.x - 0.5)) * 2.0 * uWater.extinction.a, 0.0, uWater.extinction.a);
  let shoreAlpha = smoothstep(0.0, max(0.02, uWater.shallowColor.a), approxDepth);
  let trans = exp(-uWater.extinction.xyz * approxDepth);
  let body = mix(uWater.deepColor.xyz, uWater.shallowColor.xyz, clamp(trans, vec3<f32>(0.0), vec3<f32>(1.0)));
  let shoreFoam = 1.0 - smoothstep(0.02, max(0.06, uWater.deepColor.a), approxDepth);

  let viewDir = normalize(uWater.cameraPosTime.xyz - in.worldPos);
  let sunDir = normalize(uWater.sunDirTier.xyz);
  let useNormals = uWater.sunDirTier.w > 0.5;
  var col = body;
  if (useNormals) {
    let n = normalize(vec3<f32>(-waveGrad.x * 1.35, 1.0, -waveGrad.y * 1.35));
    let fresnel = uWater.foamColor.a + (1.0 - uWater.foamColor.a) * pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 5.0);
    let spec = pow(max(dot(n, normalize(sunDir + viewDir)), 0.0), 96.0);
    let foam = clamp(shoreFoam + wakeFoam * 0.85, 0.0, 1.0);
    col = mix(body + vec3<f32>(fresnel * 0.35 + spec), uWater.foamColor.xyz, foam);
  } else {
    let gradMag = length(waveGrad);
    let wakeCrest = clamp(max(0.0, waveHeight) * 0.65 + gradMag * 0.55, 0.0, 0.55);
    let foam = clamp(shoreFoam + wakeFoam * 1.25 + gradMag * 0.72, 0.0, 1.0);
    col = mix(body + vec3<f32>(wakeCrest * 0.34), uWater.foamColor.xyz, foam);
  }
  return vec4<f32>(col, clamp(shoreAlpha * 0.92, 0.0, 0.98));
}
`;

/**
 * 确定性 CPU 同源水体像素求值器（用于单测验证全血轨与省电关法线轨 V 字白沫及岸线柔边）。
 */
export function evaluateSplineWaterPixelCpu(params = {}) {
  const cfg = { ...DEFAULT_SPLINE_WATER_CONFIG, ...(params.config || {}) };
  const qualityTier = params.qualityTier || cfg.qualityTier;
  const useNormals = qualityTier !== WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL;
  const waterDepth = Math.max(0, Number(params.waterDepth ?? 0.8));
  const waveSample = params.waveSample || { height: 0, gradX: 0, gradZ: 0, foamMask: 0 };
  const viewDir = normalize3(
    Number(params.viewDir?.[0] ?? 0),
    Number(params.viewDir?.[1] ?? 0.65),
    Number(params.viewDir?.[2] ?? 0.76)
  );
  const sunDir = normalize3(
    Number(params.sunDir?.[0] ?? 0.4),
    Number(params.sunDir?.[1] ?? 0.78),
    Number(params.sunDir?.[2] ?? 0.48)
  );
  const time = Number(params.time ?? 0);
  const wx = Number(params.worldX ?? 0);
  const wz = Number(params.worldZ ?? 0);

  const shoreAlpha = smoothstep(0.0, Math.max(0.02, cfg.shoreSoftEdgeMeters), waterDepth);
  const transR = Math.exp(-cfg.absorptionExtinction[0] * waterDepth);
  const transG = Math.exp(-cfg.absorptionExtinction[1] * waterDepth);
  const transB = Math.exp(-cfg.absorptionExtinction[2] * waterDepth);

  const bodyR = mixScalar(cfg.deepColor[0], cfg.shallowColor[0], clamp(transR, 0, 1));
  const bodyG = mixScalar(cfg.deepColor[1], cfg.shallowColor[1], clamp(transG, 0, 1));
  const bodyB = mixScalar(cfg.deepColor[2], cfg.shallowColor[2], clamp(transB, 0, 1));

  const shoreRipple = 0.5 + 0.5 * Math.sin(wz * 1.4 - time * 3.1 + Math.sin(wx * 0.9) * 1.2);
  const shoreFoam =
    (1 - smoothstep(0.02, Math.max(0.06, cfg.foamDepthMeters), waterDepth)) * (0.55 + 0.45 * shoreRipple);

  const gradX = Number(waveSample.gradX) || 0;
  const gradZ = Number(waveSample.gradZ) || 0;
  const waveHeight = Number(waveSample.height) || 0;
  const wakeFoamRaw = clamp(Number(waveSample.foamMask) || 0, 0, 1);
  const gradMag = Math.hypot(gradX, gradZ);

  let normalSamples = 0;
  let foamMask = 0;
  let specular = 0;
  let crestBright = 0;
  let r = bodyR;
  let g = bodyG;
  let b = bodyB;

  if (useNormals) {
    normalSamples = 2;
    const nAx = Math.sin(wx * 0.9 + time * 1.6) * 0.25;
    const nAz = Math.cos(wz * 0.85 + time * 1.3) * 0.25;
    const nBx = Math.cos(wx * 1.35 - time * 1.2) * 0.2;
    const nBz = Math.sin(wz * 1.25 + time * 1.5) * 0.2;
    const normal = normalize3(
      (nAx + nBx) * cfg.normalStrength - gradX * cfg.waveNormalStrength,
      1.0,
      (nAz + nBz) * cfg.normalStrength - gradZ * cfg.waveNormalStrength
    );
    const ndotv = clamp(normal[0] * viewDir[0] + normal[1] * viewDir[1] + normal[2] * viewDir[2], 0, 1);
    const fresnel = cfg.fresnelF0 + (1 - cfg.fresnelF0) * Math.pow(1 - ndotv, cfg.fresnelPower);
    const half = normalize3(sunDir[0] + viewDir[0], sunDir[1] + viewDir[1], sunDir[2] + viewDir[2]);
    const ndoth = Math.max(0, normal[0] * half[0] + normal[1] * half[1] + normal[2] * half[2]);
    specular = Math.pow(ndoth, 96) * (1 + gradMag * 1.6);

    foamMask = clamp(shoreFoam + wakeFoamRaw * cfg.wakeFoamBoostFull + Math.max(0, waveHeight) * 0.25, 0, 1);
    r = mixScalar(bodyR, cfg.skyReflectColor[0], fresnel * 0.72) + specular * 1.15;
    g = mixScalar(bodyG, cfg.skyReflectColor[1], fresnel * 0.72) + specular * 1.08;
    b = mixScalar(bodyB, cfg.skyReflectColor[2], fresnel * 0.72) + specular * 0.96;
  } else {
    // 省电无 normal 轨：0 次法线贴图采样，由 Wave 梯度直接驱动连贯动态 V 字白沫与柔和亮边
    normalSamples = 0;
    const ndotvFlat = clamp(viewDir[1], 0, 1);
    const fresnelFlat = cfg.fresnelF0 + (1 - cfg.fresnelF0) * Math.pow(1 - ndotvFlat, 4.2);
    crestBright = clamp(Math.max(0, waveHeight) * 0.65 + gradMag * 0.55, 0, 0.55);
    foamMask = clamp(shoreFoam + wakeFoamRaw * cfg.wakeFoamBoostPowerSave + gradMag * 0.72, 0, 1);

    r = mixScalar(bodyR, cfg.skyReflectColor[0], fresnelFlat * 0.52) + crestBright * cfg.wakeCrestBrightBoost;
    g = mixScalar(bodyG, cfg.skyReflectColor[1], fresnelFlat * 0.52) + crestBright * cfg.wakeCrestBrightBoost;
    b = mixScalar(bodyB, cfg.skyReflectColor[2], fresnelFlat * 0.52) + crestBright * cfg.wakeCrestBrightBoost;
  }

  r = mixScalar(r, cfg.foamColor[0], foamMask);
  g = mixScalar(g, cfg.foamColor[1], foamMask);
  b = mixScalar(b, cfg.foamColor[2], foamMask);

  const alpha = clamp(shoreAlpha * (0.76 + (1 - transR) * 0.22), 0, 0.98);
  return {
    qualityTier,
    useNormals,
    normalSamples,
    color: [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)],
    alpha: Number(alpha.toFixed(4)),
    shoreAlpha: Number(shoreAlpha.toFixed(4)),
    shoreFoam: Number(shoreFoam.toFixed(4)),
    wakeFoamMask: Number(foamMask.toFixed(4)),
    crestBright: Number(crestBright.toFixed(4)),
    specular: Number(specular.toFixed(4)),
    usesStaticCircleDecal: false,
  };
}

/**
 * 创建样条河道深度水体渲染控制器（挂接 RiverSpline 网格 + LocalInteractiveField2D('Wave') + 共享 DepthTexture）。
 */
export function createSplineWaterRenderer(options = {}) {
  const config = { ...DEFAULT_SPLINE_WATER_CONFIG, ...(options.config || {}) };
  let qualityTier =
    options.qualityTier === WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL
      ? WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL
      : config.qualityTier;
  let interactiveField = options.interactiveField || null;
  let riverMeshes = Array.isArray(options.riverRibbonMeshes) ? [...options.riverRibbonMeshes] : [];
  let elapsedTime = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  function setQualityTier(tier) {
    qualityTier =
      tier === WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL
        ? WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL
        : WATER_QUALITY_TIERS.FULL;
  }

  function setInteractiveField(field) {
    interactiveField = field || null;
  }

  function bindRiverMeshes(meshes) {
    riverMeshes = Array.isArray(meshes) ? [...meshes] : [];
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return;
    elapsedTime += Math.max(0, Math.min(0.1, Number(dtSec) || 0));
  }

  function evaluateAtWorldPos(worldX, worldZ, waterDepth, viewDir, sunDir) {
    const waveSample =
      interactiveField && typeof interactiveField.sampleWave === 'function'
        ? interactiveField.sampleWave(worldX, worldZ)
        : { height: 0, gradX: 0, gradZ: 0, foamMask: 0 };
    return evaluateSplineWaterPixelCpu({
      config,
      qualityTier,
      waterDepth,
      waveSample,
      viewDir,
      sunDir,
      time: elapsedTime,
      worldX,
      worldZ,
    });
  }

  function getUniformPacket(cameraPos = { x: 0, y: 8, z: 12 }, sunDir = { x: 0.4, y: 0.78, z: 0.48 }) {
    const fieldDiag = interactiveField && typeof interactiveField.getDiagnostics === 'function'
      ? interactiveField.getDiagnostics()
      : null;
    const center = fieldDiag?.center || { x: 0, z: 0 };
    const halfExtent = fieldDiag ? fieldDiag.worldSizeMeters * 0.5 : 32;
    const texelSize = fieldDiag ? fieldDiag.texelSizeMeters : 0.25;
    return {
      uOriginShift: [originShiftX, originShiftY, originShiftZ],
      uFieldBounds: [center.x, center.z, halfExtent, texelSize],
      uCameraPos: [Number(cameraPos.x) || 0, Number(cameraPos.y) || 8, Number(cameraPos.z) || 12],
      uSunDir: [Number(sunDir.x) || 0.4, Number(sunDir.y) || 0.78, Number(sunDir.z) || 0.48],
      uShallowColor: [...config.shallowColor],
      uDeepColor: [...config.deepColor],
      uFoamColor: [...config.foamColor],
      uSkyReflectColor: [...config.skyReflectColor],
      uExtinction: [...config.absorptionExtinction],
      uWaterParams: [
        config.shoreSoftEdgeMeters,
        config.foamDepthMeters,
        elapsedTime,
        qualityTier === WATER_QUALITY_TIERS.FULL ? 1.0 : 0.0,
      ],
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originShiftX += Number(dx) || 0;
    originShiftY += Number(dy) || 0;
    originShiftZ += Number(dz) || 0;
  }

  function getTotalRiverVertexCount() {
    let total = 0;
    for (let i = 0; i < riverMeshes.length; i += 1) {
      total += riverMeshes[i]?.vertexCount || 0;
    }
    return total;
  }

  function getTotalRiverTriangleCount() {
    let total = 0;
    for (let i = 0; i < riverMeshes.length; i += 1) {
      const idxLen = riverMeshes[i]?.indices?.length || 0;
      total += Math.floor(idxLen / 3);
    }
    return total;
  }

  function getDiagnostics() {
    const fieldDiag = interactiveField && typeof interactiveField.getDiagnostics === 'function'
      ? interactiveField.getDiagnostics()
      : null;
    return {
      waterQualityTier: qualityTier,
      useNormals: qualityTier === WATER_QUALITY_TIERS.FULL,
      usesStaticCircleDecal: false,
      riverMeshCount: riverMeshes.length,
      riverVertexCount: getTotalRiverVertexCount(),
      riverTriangleCount: getTotalRiverTriangleCount(),
      interactiveFieldConnected: Boolean(interactiveField),
      interactiveFieldMemBytes: fieldDiag?.interactiveFieldMemBytes ?? 0,
      waveStepMs: fieldDiag?.waveStepMs ?? 0,
      elapsedTime: Number(elapsedTime.toFixed(3)),
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    riverMeshes.length = 0;
    interactiveField = null;
  }

  return {
    config,
    getQualityTier: () => qualityTier,
    setQualityTier,
    setInteractiveField,
    bindRiverMeshes,
    update,
    evaluateAtWorldPos,
    getUniformPacket,
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Vertex: GLSL300_SPLINE_WATER_VERT,
      glsl300Fragment: GLSL300_SPLINE_WATER_FRAG,
      wgsl: WGSL_SPLINE_WATER_SHADER,
    },
  };
}

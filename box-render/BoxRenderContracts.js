// BoxRenderContracts.js — FTEngine/box-render 纯数学与参数契约模块（零 DOM / 零 WebGL 依赖）。
// 移植自 PowerXXX/pbrTemplatePrj/Box（BoxLighting / Box_PostEffects / FullscreenLib / ScreenTextures / BoxVolumeLib），
// 并在 CPU 端保留与 WebGL2 GLSL 300 es / WebGPU WGSL 完全同源的数学求解函数，支持 Node 端 100% 确定性单测。

const DEGREES_TO_RADIANS = Math.PI / 180;
const MINIMUM_VECTOR_LENGTH_SQUARED = 1e-12;

export const BOX_LIGHT_TYPES = Object.freeze({
  DIRECTIONAL: 0,
  POINT: 1,
  SPOT: 2,
});

export const NORMAL_RECONSTRUCTION_MODES = Object.freeze({
  DERIVATIVE_DFDX: 0,
  IMPROVED_DEPTH_5TAP: 1,
  MRT_NORMAL_TEXTURE: 2,
});

export const BOX_RENDER_BACKENDS = Object.freeze({
  WEBGL2: 'webgl2',
  WEBGPU: 'webgpu',
});

export const BOX_POST_PRESETS = Object.freeze({
  RADIATION_ZONE: Object.freeze({
    noiseEnabled: true,
    noiseTexelScale: 8.0,
    noiseDirection: [0.35, 1.0],
    noiseSpeed: 0.75,
    noiseScale: 0.045,
    blurEnabled: true,
    blurSize: 1.6,
    blurStepCount: 4,
    chromaticAberrationEnabled: true,
    chromaticCenter: [0.5, 0.5],
    chromaticScale: 0.055,
    vignetteEnabled: true,
    vignetteRoundOn: true,
    vignetteIntensity: 0.78,
    vignetteCenter: [0.5, 0.5],
    vignetteRange: [0.22, 0.92],
    vignetteOval: [1.0, 1.0],
    vignetteColorInner: [0.16, 0.42, 0.24, 0.14],
    vignetteColorOuter: [0.05, 0.22, 0.1, 0.72],
    lensDistortionEnabled: true,
    lensDistortionIntensity: 0.35,
    lensDistortionAmplitude: 0.025,
    lensDistortionCenter: [0.5, 0.5],
    lensDistortionScale: 1.0,
  }),
  UNDERWATER_TOXIC: Object.freeze({
    noiseEnabled: true,
    noiseTexelScale: 6.0,
    noiseDirection: [0.6, 0.4],
    noiseSpeed: 0.5,
    noiseScale: 0.06,
    blurEnabled: true,
    blurSize: 2.2,
    blurStepCount: 5,
    chromaticAberrationEnabled: true,
    chromaticCenter: [0.5, 0.5],
    chromaticScale: 0.035,
    vignetteEnabled: true,
    vignetteRoundOn: true,
    vignetteIntensity: 0.85,
    vignetteCenter: [0.5, 0.5],
    vignetteRange: [0.18, 0.85],
    vignetteOval: [1.0, 1.0],
    vignetteColorInner: [0.04, 0.26, 0.34, 0.2],
    vignetteColorOuter: [0.02, 0.11, 0.18, 0.8],
    lensDistortionEnabled: true,
    lensDistortionIntensity: 0.5,
    lensDistortionAmplitude: 0.03,
    lensDistortionCenter: [0.5, 0.5],
    lensDistortionScale: 1.0,
  }),
});

function sanitizeFiniteNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function clampScalar(value, minimumValue, maximumValue) {
  if (value < minimumValue) return minimumValue;
  if (value > maximumValue) return maximumValue;
  return value;
}

function sanitizeScreenRange(rawRange) {
  const source = Array.isArray(rawRange) && rawRange.length >= 4 ? rawRange : [0, 0, 1, 1];
  const minX = clampScalar(sanitizeFiniteNumber(source[0], 0), 0, 1);
  const minY = clampScalar(sanitizeFiniteNumber(source[1], 0), 0, 1);
  const maxX = clampScalar(sanitizeFiniteNumber(source[2], 1), minX, 1);
  const maxY = clampScalar(sanitizeFiniteNumber(source[3], 1), minY, 1);
  return Object.freeze([minX, minY, maxX, maxY]);
}

function sanitizeColorRgba(rawColor, fallback) {
  const source = Array.isArray(rawColor) ? rawColor : fallback;
  return Object.freeze([
    Math.max(0, sanitizeFiniteNumber(source[0], fallback[0])),
    Math.max(0, sanitizeFiniteNumber(source[1], fallback[1])),
    Math.max(0, sanitizeFiniteNumber(source[2], fallback[2])),
    clampScalar(sanitizeFiniteNumber(source[3], fallback[3]), 0, 1),
  ]);
}

function sanitizeColorRgb(rawColor, fallback) {
  const source = Array.isArray(rawColor) ? rawColor : fallback;
  return Object.freeze([
    Math.max(0, sanitizeFiniteNumber(source[0], fallback[0])),
    Math.max(0, sanitizeFiniteNumber(source[1], fallback[1])),
    Math.max(0, sanitizeFiniteNumber(source[2], fallback[2])),
  ]);
}

function sanitizeVector2(rawVector, fallback) {
  const source = Array.isArray(rawVector) ? rawVector : fallback;
  return Object.freeze([
    sanitizeFiniteNumber(source[0], fallback[0]),
    sanitizeFiniteNumber(source[1], fallback[1]),
  ]);
}

/**
 * 构建并校验 BoxRender 公共管线配置。
 * @param {object} [options] - 管线配置参数。
 * @returns {object} 冻结的配置对象。
 */
export function createBoxRenderConfig(options = {}) {
  const preferredBackend =
    options.preferredBackend === BOX_RENDER_BACKENDS.WEBGPU
      ? BOX_RENDER_BACKENDS.WEBGPU
      : BOX_RENDER_BACKENDS.WEBGL2;
  const normalMode = Number(
    options.normalReconstructionMode ?? NORMAL_RECONSTRUCTION_MODES.IMPROVED_DEPTH_5TAP
  );
  if (
    normalMode !== NORMAL_RECONSTRUCTION_MODES.DERIVATIVE_DFDX &&
    normalMode !== NORMAL_RECONSTRUCTION_MODES.IMPROVED_DEPTH_5TAP &&
    normalMode !== NORMAL_RECONSTRUCTION_MODES.MRT_NORMAL_TEXTURE
  ) {
    throw new Error(`非法 normalReconstructionMode: ${String(options.normalReconstructionMode)}`);
  }

  return Object.freeze({
    preferredBackend,
    normalReconstructionMode: normalMode,
    enableMrtNormalSlot: Boolean(options.enableMrtNormalSlot),
    depthBufferBits: options.depthBufferBits === 32 ? 32 : 24,
    resolutionScale: clampScalar(sanitizeFiniteNumber(options.resolutionScale, 1.0), 0.25, 2.0),
  });
}

/**
 * 构建并校验 BoxLighting 延迟体积光参数契约（支持 dir / point / spot、Cookie 与盒内 3D 体积雾）。
 * @param {object} [options] - 光源参数。
 * @returns {object} 冻结的 BoxLight 配置。
 */
export function createBoxLightConfig(options = {}) {
  const lightType = Math.floor(sanitizeFiniteNumber(options.lightType, BOX_LIGHT_TYPES.POINT));
  if (
    lightType !== BOX_LIGHT_TYPES.DIRECTIONAL &&
    lightType !== BOX_LIGHT_TYPES.POINT &&
    lightType !== BOX_LIGHT_TYPES.SPOT
  ) {
    throw new Error(`lightType 必须为 0(dir) / 1(point) / 2(spot)，收到: ${options.lightType}`);
  }

  const outerAngleDegrees = clampScalar(sanitizeFiniteNumber(options.spotOuterAngleDegrees, 45), 1, 179);
  const innerAngleDegrees = clampScalar(
    sanitizeFiniteNumber(options.spotInnerAngleDegrees, outerAngleDegrees * 0.65),
    0,
    outerAngleDegrees
  );

  const normalMode = Math.floor(
    sanitizeFiniteNumber(
      options.normalReconstructionMode,
      NORMAL_RECONSTRUCTION_MODES.IMPROVED_DEPTH_5TAP
    )
  );

  return Object.freeze({
    fullScreenOn: Boolean(options.fullScreenOn ?? false),
    screenRange: sanitizeScreenRange(options.screenRange),
    normalReconstructionMode: clampScalar(normalMode, 0, 2),
    lightType,
    lightColor: sanitizeColorRgb(options.lightColor, [1, 1, 1]),
    radius: Math.max(0.05, sanitizeFiniteNumber(options.radius, 10.0)),
    intensity: Math.max(0, sanitizeFiniteNumber(options.intensity, 4.0)),
    falloff: Math.max(0.01, sanitizeFiniteNumber(options.falloff, 4.0)),
    spotOuterAngleDegrees: outerAngleDegrees,
    spotInnerAngleDegrees: innerAngleDegrees,
    useLightCookie: Boolean(options.useLightCookie ?? false),
    volumeEnabled: Boolean(options.volumeEnabled ?? false),
    volumeColor: sanitizeColorRgb(options.volumeColor, [0, 0, 0]),
    volumeDensity: clampScalar(sanitizeFiniteNumber(options.volumeDensity, 0.45), 0, 4),
    wholeVolumeAttenuation: clampScalar(
      sanitizeFiniteNumber(options.wholeVolumeAttenuation, 0.15),
      0,
      2
    ),
    volumeExtinction: clampScalar(sanitizeFiniteNumber(options.volumeExtinction, 0.85), 0, 8),
    volumeTexScale: Math.max(0.05, sanitizeFiniteNumber(options.volumeTexScale, 0.45)),
    volumeTexSpeed: clampScalar(sanitizeFiniteNumber(options.volumeTexSpeed, 0.25), -5, 5),
    useVolumeTexture3D: Boolean(options.useVolumeTexture3D ?? false),
    debugVisualizeNormal: Boolean(options.debugVisualizeNormal ?? false),
  });
}

/**
 * 构建并校验 BoxPostEffects 单 Pass 五合一后效盒参数契约（支持全屏与 3D 局部区域盒）。
 * @param {object} [options] - 后效参数（可选 preset 预设键）。
 * @returns {object} 冻结的 BoxPostEffects 配置。
 */
export function createBoxPostEffectsConfig(options = {}) {
  const presetValues =
    options.preset && BOX_POST_PRESETS[options.preset] ? BOX_POST_PRESETS[options.preset] : {};
  const merged = { ...presetValues, ...options };

  const vignetteRangeRaw = sanitizeVector2(merged.vignetteRange, [0.2, 0.95]);
  const vignetteMin = clampScalar(vignetteRangeRaw[0], 0, 2);
  const vignetteMax = Math.max(vignetteMin + 0.001, clampScalar(vignetteRangeRaw[1], 0.001, 2.5));

  const vignetteOvalRaw = sanitizeVector2(merged.vignetteOval, [1, 1]);
  const safeOvalX = Math.abs(vignetteOvalRaw[0]) < 0.01 ? 1 : vignetteOvalRaw[0];
  const safeOvalY = Math.abs(vignetteOvalRaw[1]) < 0.01 ? 1 : vignetteOvalRaw[1];

  return Object.freeze({
    fullScreenOn: Boolean(merged.fullScreenOn ?? false),
    screenRange: sanitizeScreenRange(merged.screenRange),
    boxWorldMaskEnabled: Boolean(merged.boxWorldMaskEnabled ?? !merged.fullScreenOn),
    boxEdgeSoftness: clampScalar(sanitizeFiniteNumber(merged.boxEdgeSoftness, 0.18), 0.001, 0.5),
    noiseEnabled: Boolean(merged.noiseEnabled ?? false),
    noiseTexelScale: Math.max(0.1, sanitizeFiniteNumber(merged.noiseTexelScale, 8.0)),
    noiseDirection: sanitizeVector2(merged.noiseDirection, [1, 1]),
    noiseSpeed: sanitizeFiniteNumber(merged.noiseSpeed, 0.8),
    noiseScale: clampScalar(sanitizeFiniteNumber(merged.noiseScale, 0.04), 0, 1),
    blurEnabled: Boolean(merged.blurEnabled ?? false),
    blurSize: clampScalar(sanitizeFiniteNumber(merged.blurSize, 1.5), 0, 10),
    blurStepCount: Math.round(clampScalar(sanitizeFiniteNumber(merged.blurStepCount, 4), 1, 10)),
    chromaticAberrationEnabled: Boolean(merged.chromaticAberrationEnabled ?? false),
    chromaticCenter: sanitizeVector2(merged.chromaticCenter, [0.5, 0.5]),
    chromaticScale: clampScalar(sanitizeFiniteNumber(merged.chromaticScale, 0.04), -0.25, 0.25),
    vignetteEnabled: Boolean(merged.vignetteEnabled ?? false),
    vignetteRoundOn: Boolean(merged.vignetteRoundOn ?? true),
    vignetteIntensity: clampScalar(sanitizeFiniteNumber(merged.vignetteIntensity, 0.75), 0, 1),
    vignetteCenter: sanitizeVector2(merged.vignetteCenter, [0.5, 0.5]),
    vignetteRange: Object.freeze([vignetteMin, vignetteMax]),
    vignetteOval: Object.freeze([safeOvalX, safeOvalY]),
    vignetteColorInner: sanitizeColorRgba(merged.vignetteColorInner, [1, 1, 1, 0]),
    vignetteColorOuter: sanitizeColorRgba(merged.vignetteColorOuter, [0, 0, 0, 0.85]),
    lensDistortionEnabled: Boolean(merged.lensDistortionEnabled ?? false),
    lensDistortionIntensity: clampScalar(sanitizeFiniteNumber(merged.lensDistortionIntensity, 0), -4, 4),
    lensDistortionAmplitude: clampScalar(sanitizeFiniteNumber(merged.lensDistortionAmplitude, 0.02), 0, 0.2),
    lensDistortionCenter: sanitizeVector2(merged.lensDistortionCenter, [0.5, 0.5]),
    lensDistortionScale: clampScalar(sanitizeFiniteNumber(merged.lensDistortionScale, 1.0), 0.1, 4),
  });
}

/**
 * 复刻 FullscreenLib.hlsl 的 RemapNdcToScreenPos：将标准 NDC [-1, 1] 映射到屏幕矩形范围 [0, 1]。
 * @param {number} ndcX - 原始 NDC X（[-1, 1]）。
 * @param {number} ndcY - 原始 NDC Y（[-1, 1]）。
 * @param {readonly number[]} [screenRange] - [minX, minY, maxX, maxY]，范围 [0, 1]。
 * @returns {{ x: number, y: number }} 映射后的 NDC 坐标。
 */
export function remapNdcToScreenRange(ndcX, ndcY, screenRange = [0, 0, 1, 1]) {
  const rangeMinX = screenRange[0] * 2 - 1;
  const rangeMinY = screenRange[1] * 2 - 1;
  const rangeMaxX = screenRange[2] * 2 - 1;
  const rangeMaxY = screenRange[3] * 2 - 1;

  const normalizedX = ndcX * 0.5 + 0.5;
  const normalizedY = ndcY * 0.5 + 0.5;

  return {
    x: rangeMinX + (rangeMaxX - rangeMinX) * normalizedX,
    y: rangeMinY + (rangeMaxY - rangeMinY) * normalizedY,
  };
}

/**
 * 由单位盒（[-0.5, 0.5]^3）的列主序 4x4 模型矩阵计算世界空间紧致 AABB（复刻 BoxLighting.shader 顶点公式）。
 * 无论盒体如何旋转或非均匀缩放，均可准确包裹全部 8 个顶点用于体积雾射线裁剪。
 * @param {Float32Array | number[]} modelMatrixElements - 列主序 4x4 矩阵。
 * @returns {{ boundsMin: { x: number, y: number, z: number }, boundsMax: { x: number, y: number, z: number } }} 世界空间 AABB。
 */
export function computeBoxWorldBoundsFromMatrix4(modelMatrixElements) {
  const halfExtentX =
    (Math.abs(modelMatrixElements[0]) +
      Math.abs(modelMatrixElements[4]) +
      Math.abs(modelMatrixElements[8])) *
    0.5;
  const halfExtentY =
    (Math.abs(modelMatrixElements[1]) +
      Math.abs(modelMatrixElements[5]) +
      Math.abs(modelMatrixElements[9])) *
    0.5;
  const halfExtentZ =
    (Math.abs(modelMatrixElements[2]) +
      Math.abs(modelMatrixElements[6]) +
      Math.abs(modelMatrixElements[10])) *
    0.5;

  const centerX = modelMatrixElements[12];
  const centerY = modelMatrixElements[13];
  const centerZ = modelMatrixElements[14];

  return {
    boundsMin: {
      x: centerX - halfExtentX,
      y: centerY - halfExtentY,
      z: centerZ - halfExtentZ,
    },
    boundsMax: {
      x: centerX + halfExtentX,
      y: centerY + halfExtentY,
      z: centerZ + halfExtentZ,
    },
  };
}

/**
 * 复刻 LightingAtten.hlsl 的 Lisyarus 平滑有限半径点/聚光距离衰减公式。
 * 保证在 radius 边界处光照强度与一阶导数均平滑归零，杜绝 3D 光照盒边界生硬切线。
 * @param {number} distanceSquared - 光源到像素表面的平方距离。
 * @param {number} radius - 光源影响半径。
 * @param {number} maxIntensity - 最大光强。
 * @param {number} [falloff=4] - 衰减陡峭度。
 * @returns {number} 距离衰减系数（非负）。
 */
export function evaluateBoxLightDistanceAttenuation(
  distanceSquared,
  radius,
  maxIntensity,
  falloff = 4
) {
  const radiusSquared = Math.max(1e-6, radius * radius);
  const ratioSquared = Math.max(0, distanceSquared) / radiusSquared;
  if (ratioSquared >= 1) {
    return 0;
  }
  const oneMinusRatioSquared = 1 - ratioSquared;
  return (maxIntensity * oneMinusRatioSquared * oneMinusRatioSquared) / (1 + falloff * ratioSquared);
}

/**
 * 复刻 LightingAtten.hlsl 的聚光灯圆锥角衰减计算（以余弦半角做 smoothstep）。
 * @param {{ x: number, y: number, z: number }} spotForwardDirection - 聚光灯出射单位方向（从光源指向目标）。
 * @param {{ x: number, y: number, z: number }} lightToSurfaceDirection - 从光源指向像素表面的单位向量。
 * @param {number} outerAngleDegrees - 外锥全角（度）。
 * @param {number} innerAngleDegrees - 内锥全角（度）。
 * @returns {number} 范围 [0, 1] 的角度衰减。
 */
export function evaluateBoxLightSpotAttenuation(
  spotForwardDirection,
  lightToSurfaceDirection,
  outerAngleDegrees,
  innerAngleDegrees
) {
  const outerCos = Math.cos(clampScalar(outerAngleDegrees, 1, 179) * DEGREES_TO_RADIANS * 0.5);
  const innerCos = Math.cos(
    clampScalar(innerAngleDegrees, 0, outerAngleDegrees) * DEGREES_TO_RADIANS * 0.5
  );
  const cosineAngle =
    spotForwardDirection.x * lightToSurfaceDirection.x +
    spotForwardDirection.y * lightToSurfaceDirection.y +
    spotForwardDirection.z * lightToSurfaceDirection.z;

  if (cosineAngle <= outerCos) {
    return 0;
  }
  const span = Math.max(1e-5, innerCos - outerCos);
  const factor = clampScalar((cosineAngle - outerCos) / span, 0, 1);
  const smoothFactor = factor * factor * (3 - 2 * factor);
  return Math.max(0, cosineAngle) * smoothFactor;
}

/**
 * 复刻 SDF.hlsl 的 rayBoxDst：计算视线与世界空间 AABB 的入射距离和盒内穿行厚度（支持相机处于盒内）。
 * @param {{ x: number, y: number, z: number }} boundsMin - 包围盒最小角。
 * @param {{ x: number, y: number, z: number }} boundsMax - 包围盒最大角。
 * @param {{ x: number, y: number, z: number }} rayOrigin - 射线起点（相机位置）。
 * @param {{ x: number, y: number, z: number }} rayDirection - 单位射线方向。
 * @returns {{ distanceToBox: number, distanceInsideBox: number }} 入射距离与盒内有效长度。
 */
export function evaluateRayBoxDistance(boundsMin, boundsMax, rayOrigin, rayDirection) {
  const safeInverse = (component) =>
    Math.abs(component) < 1e-8 ? (component < 0 ? -1e8 : 1e8) : 1 / component;

  const inverseX = safeInverse(rayDirection.x);
  const inverseY = safeInverse(rayDirection.y);
  const inverseZ = safeInverse(rayDirection.z);

  const t0x = (boundsMin.x - rayOrigin.x) * inverseX;
  const t1x = (boundsMax.x - rayOrigin.x) * inverseX;
  const t0y = (boundsMin.y - rayOrigin.y) * inverseY;
  const t1y = (boundsMax.y - rayOrigin.y) * inverseY;
  const t0z = (boundsMin.z - rayOrigin.z) * inverseZ;
  const t1z = (boundsMax.z - rayOrigin.z) * inverseZ;

  const minX = Math.min(t0x, t1x);
  const maxX = Math.max(t0x, t1x);
  const minY = Math.min(t0y, t1y);
  const maxY = Math.max(t0y, t1y);
  const minZ = Math.min(t0z, t1z);
  const maxZ = Math.max(t0z, t1z);

  const entryDistance = Math.max(minX, minY, minZ);
  const exitDistance = Math.min(maxX, maxY, maxZ);

  const distanceToBox = Math.max(0, entryDistance);
  const distanceInsideBox = Math.max(0, exitDistance - distanceToBox);
  return { distanceToBox, distanceInsideBox };
}

/**
 * 将 WebGL2 / OpenGL 屏幕 UV ([0, 1]^2) 与原始硬件深度 rawDepth ([0, 1]) 通过 inverseViewProjection 反解为世界坐标。
 * @param {number} screenU - 屏幕 U（向右递增）。
 * @param {number} screenV - 屏幕 V（向上递增）。
 * @param {number} rawDepth - 硬件深度缓冲区采样值 [0, 1]。
 * @param {Float32Array | number[]} inverseViewProjectionMatrix - 列主序 4x4 逆视图投影矩阵。
 * @returns {{ x: number, y: number, z: number }} 世界空间三维坐标。
 */
export function reconstructWorldPositionFromRawDepth(
  screenU,
  screenV,
  rawDepth,
  inverseViewProjectionMatrix
) {
  const ndcX = screenU * 2 - 1;
  const ndcY = screenV * 2 - 1;
  const ndcZ = rawDepth * 2 - 1;

  const worldX =
    inverseViewProjectionMatrix[0] * ndcX +
    inverseViewProjectionMatrix[4] * ndcY +
    inverseViewProjectionMatrix[8] * ndcZ +
    inverseViewProjectionMatrix[12];
  const worldY =
    inverseViewProjectionMatrix[1] * ndcX +
    inverseViewProjectionMatrix[5] * ndcY +
    inverseViewProjectionMatrix[9] * ndcZ +
    inverseViewProjectionMatrix[13];
  const worldZ =
    inverseViewProjectionMatrix[2] * ndcX +
    inverseViewProjectionMatrix[6] * ndcY +
    inverseViewProjectionMatrix[10] * ndcZ +
    inverseViewProjectionMatrix[14];
  const worldW =
    inverseViewProjectionMatrix[3] * ndcX +
    inverseViewProjectionMatrix[7] * ndcY +
    inverseViewProjectionMatrix[11] * ndcZ +
    inverseViewProjectionMatrix[15];

  const inverseW = Math.abs(worldW) > 1e-8 ? 1 / worldW : 1;
  return {
    x: worldX * inverseW,
    y: worldY * inverseW,
    z: worldZ * inverseW,
  };
}

/**
 * CPU 同源移植最新版 ScreenTextures.hlsl 的 ReconstructNormalFromRawDepthCore（Yuwen Wu / Wicked Engine 5-tap 算法）。
 * 通过比较左右 / 上下两侧在硬件 rawDepth（与 1/eyeZ 线性相关）空间的外推误差 abs(2 * d1 - d2 - d0)，
 * 自动选择共面一侧求切向量，在 WebGL2 右手系（+u 向右、+v 向上）下以 cross(hDeriv, vDeriv) 保证法线朝向相机，
 * 彻底消除传统 cross(dFdx, dFdy) 在物体剪影边缘的 2x2 块化与伪影。
 * @param {number} rawDepthCenter - 中心像素原始硬件深度 [0, 1]。
 * @param {{ left1: number, right1: number, left2: number, right2: number }} horizontalTaps - 水平 ±1px/±2px 原始深度。
 * @param {{ down1: number, up1: number, down2: number, up2: number }} verticalTaps - 垂直 ±1px/±2px 原始深度。
 * @param {number} screenU - 中心屏幕 U。
 * @param {number} screenV - 中心屏幕 V。
 * @param {number} texelSizeX - 1 / screenWidth。
 * @param {number} texelSizeY - 1 / screenHeight。
 * @param {Float32Array | number[]} inverseViewProjectionMatrix - 列主序逆视图投影矩阵。
 * @returns {{ x: number, y: number, z: number }} 归一化世界空间法线向量。
 */
export function reconstructNormalFromRawDepth5Tap(
  rawDepthCenter,
  horizontalTaps,
  verticalTaps,
  screenU,
  screenV,
  texelSizeX,
  texelSizeY,
  inverseViewProjectionMatrix
) {
  const leftError = Math.abs(2.0 * horizontalTaps.left1 - horizontalTaps.left2 - rawDepthCenter);
  const rightError = Math.abs(2.0 * horizontalTaps.right1 - horizontalTaps.right2 - rawDepthCenter);

  const centerWorld = reconstructWorldPositionFromRawDepth(
    screenU,
    screenV,
    rawDepthCenter,
    inverseViewProjectionMatrix
  );

  let horizontalDeriv;
  if (leftError > rightError) {
    const rightWorld = reconstructWorldPositionFromRawDepth(
      screenU + texelSizeX,
      screenV,
      horizontalTaps.right1,
      inverseViewProjectionMatrix
    );
    horizontalDeriv = {
      x: rightWorld.x - centerWorld.x,
      y: rightWorld.y - centerWorld.y,
      z: rightWorld.z - centerWorld.z,
    };
  } else {
    const leftWorld = reconstructWorldPositionFromRawDepth(
      screenU - texelSizeX,
      screenV,
      horizontalTaps.left1,
      inverseViewProjectionMatrix
    );
    horizontalDeriv = {
      x: centerWorld.x - leftWorld.x,
      y: centerWorld.y - leftWorld.y,
      z: centerWorld.z - leftWorld.z,
    };
  }

  const downError = Math.abs(2.0 * verticalTaps.down1 - verticalTaps.down2 - rawDepthCenter);
  const upError = Math.abs(2.0 * verticalTaps.up1 - verticalTaps.up2 - rawDepthCenter);

  let verticalDeriv;
  if (downError > upError) {
    const upWorld = reconstructWorldPositionFromRawDepth(
      screenU,
      screenV + texelSizeY,
      verticalTaps.up1,
      inverseViewProjectionMatrix
    );
    verticalDeriv = {
      x: upWorld.x - centerWorld.x,
      y: upWorld.y - centerWorld.y,
      z: upWorld.z - centerWorld.z,
    };
  } else {
    const downWorld = reconstructWorldPositionFromRawDepth(
      screenU,
      screenV - texelSizeY,
      verticalTaps.down1,
      inverseViewProjectionMatrix
    );
    verticalDeriv = {
      x: centerWorld.x - downWorld.x,
      y: centerWorld.y - downWorld.y,
      z: centerWorld.z - downWorld.z,
    };
  }

  // 右手系 OpenGL（+u 向右、+v 向上）：cross(horizontalDeriv, verticalDeriv) 严格指向相机正面
  const normalX = horizontalDeriv.y * verticalDeriv.z - horizontalDeriv.z * verticalDeriv.y;
  const normalY = horizontalDeriv.z * verticalDeriv.x - horizontalDeriv.x * verticalDeriv.z;
  const normalZ = horizontalDeriv.x * verticalDeriv.y - horizontalDeriv.y * verticalDeriv.x;

  const lengthSquared = normalX * normalX + normalY * normalY + normalZ * normalZ;
  if (lengthSquared <= MINIMUM_VECTOR_LENGTH_SQUARED) {
    return { x: 0, y: 1, z: 0 };
  }
  const inverseLength = 1 / Math.sqrt(lengthSquared);
  return {
    x: normalX * inverseLength,
    y: normalY * inverseLength,
    z: normalZ * inverseLength,
  };
}

/**
 * 复刻 Colors.hlsl 的 CalcVignette 衰减权重计算，用于单测校验椭圆暗角边界行为。
 * @param {number} screenU - 屏幕 U。
 * @param {number} screenV - 屏幕 V。
 * @param {object} postConfig - 由 createBoxPostEffectsConfig 产出的配置。
 * @param {number} [aspectRatio=1] - 屏幕宽高比（width / height）。
 * @returns {number} 范围 [0, 1] 的暗角平滑过渡因子。
 */
export function evaluateVignetteWeight(screenU, screenV, postConfig, aspectRatio = 1) {
  let deltaX = screenU - postConfig.vignetteCenter[0];
  let deltaY = screenV - postConfig.vignetteCenter[1];
  if (postConfig.vignetteRoundOn) {
    deltaX *= aspectRatio;
  }
  deltaX /= postConfig.vignetteOval[0];
  deltaY /= postConfig.vignetteOval[1];

  const distance = Math.hypot(deltaX, deltaY);
  const rangeMin = postConfig.vignetteRange[0];
  const rangeMax = postConfig.vignetteRange[1];
  const factor = clampScalar((distance - rangeMin) / Math.max(1e-5, rangeMax - rangeMin), 0, 1);
  return factor * factor * (3 - 2 * factor);
}

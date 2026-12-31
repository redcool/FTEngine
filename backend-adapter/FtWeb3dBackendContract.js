// FtWeb3dBackendContract.js — L1 跨 Web 3D 框架统一抽象契约（零 Three.js/零 DOM · 供 Three/Babylon/PlayCanvas/自研 WebGPU 驱动实现 · <=240L）。

export const FT_WEB3D_CONTRACT_VERSION = 'ft.web3d.backend/v1';

export const FT_COLOR_SPACES = Object.freeze({
  SRGB: 'srgb',
  LINEAR: 'linear',
  NONE: 'none',
});

export const FT_TONE_MAPPINGS = Object.freeze({
  NONE: 'none',
  LINEAR: 'linear',
  REINHARD: 'reinhard',
  CINEON: 'cineon',
  ACES_FILMIC: 'aces_filmic',
  AGX: 'agx',
  NEUTRAL: 'neutral',
});

export const FT_SHADOW_MAP_TYPES = Object.freeze({
  BASIC: 'basic',
  PCF: 'pcf',
  PCF_SOFT: 'pcf_soft',
  VSM: 'vsm',
});

export const FT_TEXTURE_FILTERS = Object.freeze({
  NEAREST: 'nearest',
  LINEAR: 'linear',
  NEAREST_MIPMAP_NEAREST: 'nearest_mipmap_nearest',
  LINEAR_MIPMAP_LINEAR: 'linear_mipmap_linear',
});

export const FT_TEXTURE_WRAPS = Object.freeze({
  CLAMP_TO_EDGE: 'clamp_to_edge',
  REPEAT: 'repeat',
  MIRRORED_REPEAT: 'mirrored_repeat',
});

export const FT_TEXTURE_FORMATS = Object.freeze({
  RGBA: 'rgba',
  RGB: 'rgb',
  RG: 'rg',
  RED: 'red',
  DEPTH: 'depth',
  DEPTH_STENCIL: 'depth_stencil',
});

export const FT_TEXTURE_TYPES = Object.freeze({
  UNSIGNED_BYTE: 'unsigned_byte',
  HALF_FLOAT: 'half_float',
  FLOAT: 'float',
  UNSIGNED_SHORT: 'unsigned_short',
  UNSIGNED_INT: 'unsigned_int',
});

export const FT_MATERIAL_SIDES = Object.freeze({
  FRONT: 'front',
  BACK: 'back',
  DOUBLE: 'double',
});

export const FT_DRIVER_REQUIRED_METHODS = Object.freeze([
  'createRenderer',
  'setOutputColorSpace',
  'setToneMapping',
  'configureShadowMap',
  'disposeRenderer',
  'createDataTexture',
  'createDataArrayTexture',
  'createCompressedTexture',
  'createRenderTarget',
  'setTextureColorSpace',
  'createShaderMaterial',
  'createPbrMaterial',
  'patchMaterialShader',
  'createBufferGeometry',
  'createMesh',
  'createInstancedMesh',
  'createGroup',
  'createPerspectiveCamera',
  'createOrthographicCamera',
  'disposeResource',
  'capabilities',
]);

export const FT_MATH_REQUIRED_METHODS = Object.freeze([
  'createVec2',
  'createVec3',
  'createVec4',
  'createMat3',
  'createMat4',
  'createQuat',
  'createEuler',
  'createBox3',
  'createSphere',
  'createRay',
  'createFrustum',
  'createColor',
]);

const VALID_COLOR_SPACE_SET = new Set(Object.values(FT_COLOR_SPACES));
const VALID_TONE_MAPPING_SET = new Set(Object.values(FT_TONE_MAPPINGS));
const VALID_SHADOW_TYPE_SET = new Set(Object.values(FT_SHADOW_MAP_TYPES));

/** 将外部颜色空间别名归一化为契约枚举值，隔离各框架私有常量命名。 */
export function normalizeColorSpace(space, fallback = FT_COLOR_SPACES.SRGB) {
  if (typeof space !== 'string') return fallback;
  const lowered = space.trim().toLowerCase();
  if (VALID_COLOR_SPACE_SET.has(lowered)) return lowered;
  if (lowered === 'srgb-linear' || lowered === 'linear-srgb') return FT_COLOR_SPACES.LINEAR;
  if (lowered === '' || lowered === 'no-color-space') return FT_COLOR_SPACES.NONE;
  return fallback;
}

/** 将色调映射别名归一化为契约枚举值。 */
export function normalizeToneMapping(mode, fallback = FT_TONE_MAPPINGS.ACES_FILMIC) {
  if (typeof mode !== 'string') return fallback;
  const lowered = mode.trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (VALID_TONE_MAPPING_SET.has(lowered)) return lowered;
  if (lowered === 'aces' || lowered === 'acesfilmic') return FT_TONE_MAPPINGS.ACES_FILMIC;
  return fallback;
}

/** 将阴影贴图过滤模式归一化为契约枚举值。 */
export function normalizeShadowMapType(shadowType, fallback = FT_SHADOW_MAP_TYPES.PCF_SOFT) {
  if (typeof shadowType !== 'string') return fallback;
  const lowered = shadowType.trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (VALID_SHADOW_TYPE_SET.has(lowered)) return lowered;
  return fallback;
}

/** 严格校验候选驱动对象是否完整实现 IFtWeb3dBackendDriver 全部方法、math 构造与 capabilities()。 */
export function validateWeb3dBackendDriver(driver) {
  const missingMethods = [];
  const missingMathMethods = [];
  const errors = [];

  if (!driver || typeof driver !== 'object') {
    return {
      valid: false,
      missingMethods: [...FT_DRIVER_REQUIRED_METHODS],
      missingMathMethods: [...FT_MATH_REQUIRED_METHODS],
      errors: ['驱动实例必须为非空对象'],
      capabilities: null,
    };
  }

  for (let index = 0; index < FT_DRIVER_REQUIRED_METHODS.length; index += 1) {
    const methodName = FT_DRIVER_REQUIRED_METHODS[index];
    if (typeof driver[methodName] !== 'function') missingMethods.push(methodName);
  }

  if (!driver.math || typeof driver.math !== 'object') {
    for (let index = 0; index < FT_MATH_REQUIRED_METHODS.length; index += 1) {
      missingMathMethods.push(FT_MATH_REQUIRED_METHODS[index]);
    }
    errors.push('缺少 driver.math 数学对象工厂集合');
  } else {
    for (let index = 0; index < FT_MATH_REQUIRED_METHODS.length; index += 1) {
      const mathName = FT_MATH_REQUIRED_METHODS[index];
      if (typeof driver.math[mathName] !== 'function') missingMathMethods.push(mathName);
    }
  }

  let capabilityReport = null;
  if (typeof driver.capabilities === 'function') {
    try {
      capabilityReport = driver.capabilities();
    } catch (error) {
      errors.push(`capabilities() 执行抛出异常: ${error?.message || String(error)}`);
    }
    if (!capabilityReport || typeof capabilityReport !== 'object') {
      errors.push('capabilities() 必须返回非空描述对象');
    } else {
      if (typeof capabilityReport.driverName !== 'string' || !capabilityReport.driverName.trim()) {
        errors.push('capabilities.driverName 必须为非空字符串');
      }
      if (typeof capabilityReport.driverVersion !== 'string' || !capabilityReport.driverVersion.trim()) {
        errors.push('capabilities.driverVersion 必须为非空字符串');
      }
      if (typeof capabilityReport.supportsWebGpu !== 'boolean') {
        errors.push('capabilities.supportsWebGpu 必须为布尔值');
      }
      if (!Number.isFinite(capabilityReport.maxTextureDimension2D) || capabilityReport.maxTextureDimension2D <= 0) {
        errors.push('capabilities.maxTextureDimension2D 必须为正有限数值');
      }
    }
  }

  if (missingMethods.length > 0) errors.push(`缺少驱动方法: ${missingMethods.join(', ')}`);
  if (missingMathMethods.length > 0) errors.push(`缺少数学构造器: ${missingMathMethods.join(', ')}`);

  return {
    valid: errors.length === 0,
    missingMethods,
    missingMathMethods,
    errors,
    capabilities: capabilityReport,
  };
}

/** 断言驱动符合 IFtWeb3dBackendDriver 契约，不合规则立即显式抛错（禁止静默降级）。 */
export function assertValidWeb3dBackendDriver(driver, contextLabel = 'IFtWeb3dBackendDriver') {
  const report = validateWeb3dBackendDriver(driver);
  if (!report.valid) {
    throw new Error(`[${contextLabel}] 后端驱动不符合契约 ${FT_WEB3D_CONTRACT_VERSION}: ${report.errors.join('；')}`);
  }
  return report.capabilities;
}

// ShaderApiPlatform.js — 跨平台着色器硬件语义契约（对标 Unity Core API/*.hlsl，L0 foundation/ft-shader-compiler/shader-library · <=105L）。
// 统一屏蔽 WebGPU (WGSL) / WebGL2 (GLSL 300 es) / DX12 (HLSL) / Metal (MSL) 之间的深度方向、NDC Z 范围、UV-Y 原点与硬件槽位差异。

export const SHADER_PLATFORM_PROFILES = Object.freeze({
  webgpu: Object.freeze({
    target: 'wgsl',
    isReversedZ: true,
    uvStartsAtTop: true,
    nearClipValue: 1.0,
    farClipValue: 0.0,
    hasCompute: true,
    maxStorageBuffers: 8,
    maxTextureUnits: 16,
  }),
  webgl2: Object.freeze({
    target: 'glsl300',
    isReversedZ: false,
    uvStartsAtTop: false,
    nearClipValue: -1.0,
    farClipValue: 1.0,
    hasCompute: false,
    maxStorageBuffers: 0,
    maxTextureUnits: 16,
  }),
  hlsl: Object.freeze({
    target: 'hlsl',
    isReversedZ: true,
    uvStartsAtTop: true,
    nearClipValue: 1.0,
    farClipValue: 0.0,
    hasCompute: true,
    maxStorageBuffers: 8,
    maxTextureUnits: 16,
  }),
  msl: Object.freeze({
    target: 'msl',
    isReversedZ: true,
    uvStartsAtTop: true,
    nearClipValue: 1.0,
    farClipValue: 0.0,
    hasCompute: true,
    maxStorageBuffers: 8,
    maxTextureUnits: 16,
  }),
});

/** 根据编译目标（wgsl / glsl300 / hlsl / msl 或 webgpu / webgl2）解析平台语义契约。 */
export function resolveShaderPlatformProfile(target = 'wgsl', overrides = null) {
  const key = String(target || 'wgsl').toLowerCase().trim();
  const base = (key === 'glsl300' || key === 'webgl2')
    ? SHADER_PLATFORM_PROFILES.webgl2
    : (SHADER_PLATFORM_PROFILES[key] || SHADER_PLATFORM_PROFILES.webgpu);
  if (!overrides || typeof overrides !== 'object') return base;
  const isReversedZ = overrides.isReversedZ !== undefined ? Boolean(overrides.isReversedZ) : base.isReversedZ;
  const uvStartsAtTop = overrides.uvStartsAtTop !== undefined ? Boolean(overrides.uvStartsAtTop) : base.uvStartsAtTop;
  return Object.freeze({
    ...base,
    ...overrides,
    isReversedZ,
    uvStartsAtTop,
    nearClipValue: overrides.nearClipValue ?? (isReversedZ ? 1.0 : -1.0),
    farClipValue: overrides.farClipValue ?? (isReversedZ ? 0.0 : 1.0),
  });
}

function fmtFloat(v) {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? `${n}.0` : String(n);
}

/** 生成 WGSL 平台能力常量段（无引擎前缀，与 Unity API 宏语义一致）。 */
export function buildPlatformDefinesWgsl(profile = SHADER_PLATFORM_PROFILES.webgpu) {
  const p = profile?.target ? profile : resolveShaderPlatformProfile('wgsl', profile);
  return [
    '// --- ShaderLibrary: Platform Defines (WGSL) ---',
    `const PLATFORM_REVERSED_Z : f32 = ${p.isReversedZ ? '1.0' : '0.0'};`,
    `const PLATFORM_UV_STARTS_AT_TOP : f32 = ${p.uvStartsAtTop ? '1.0' : '0.0'};`,
    `const PLATFORM_NEAR_CLIP_VALUE : f32 = ${fmtFloat(p.nearClipValue)};`,
    `const PLATFORM_FAR_CLIP_VALUE : f32 = ${fmtFloat(p.farClipValue)};`,
  ].join('\n');
}

/** 生成 GLSL 300 es 平台能力常量段（WebGL2 同源语义）。 */
export function buildPlatformDefinesGlsl300(profile = SHADER_PLATFORM_PROFILES.webgl2) {
  const p = profile?.target ? profile : resolveShaderPlatformProfile('glsl300', profile);
  return [
    '// --- ShaderLibrary: Platform Defines (GLSL 300 es) ---',
    `const float PLATFORM_REVERSED_Z = ${p.isReversedZ ? '1.0' : '0.0'};`,
    `const float PLATFORM_UV_STARTS_AT_TOP = ${p.uvStartsAtTop ? '1.0' : '0.0'};`,
    `const float PLATFORM_NEAR_CLIP_VALUE = ${fmtFloat(p.nearClipValue)};`,
    `const float PLATFORM_FAR_CLIP_VALUE = ${fmtFloat(p.farClipValue)};`,
  ].join('\n');
}

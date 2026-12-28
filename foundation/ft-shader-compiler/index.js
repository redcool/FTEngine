// index.js — FTEngine L0 foundation/ft-shader-compiler 跨平台统一着色器编译器出口。

export {
  FT_SHADER_STAGES,
  FT_SHADER_TARGETS,
  FT_SHADER_LIMITS,
  defineFtShaderSchema,
  validateFtShaderSchema,
} from './FtShaderSchema.js';

export {
  compileSchemaToWgsl,
  transpileSchemaToGlsl300Builtin,
  createFtShaderCompiler,
} from './FtShaderCompiler.js';

export {
  compileWebGpuModuleWithDiagnostics,
  buildCompactShaderDiff,
  createFtLiveShaderRegistry,
} from './FtLiveShaderRegistry.js';

export * as shaderLibrary from './shader-library/index.js';
export {
  SHADER_LIBRARY_MODULES,
  SHADER_PLATFORM_PROFILES,
  resolveShaderPlatformProfile,
  resolveShaderLibraryModule,
  expandShaderLibraryIncludes,
} from './shader-library/index.js';
export {
  SHADER_LIBRARY_AUDIT_SCHEMA,
  WGSL_SHADER_LIBRARY_INTEGRATION_FRAG,
  GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG,
} from './shader-library/ShaderLibraryAuditFixture.js';

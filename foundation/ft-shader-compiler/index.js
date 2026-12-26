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

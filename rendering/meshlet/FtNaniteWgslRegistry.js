// FtNaniteWgslRegistry.js — FTEngine 零拷贝注册 @ft/common/ft-nanite 原生 WebGPU WGSL 四件套（FTEngine v0.8.0.0 · <=40L）。
// 仅薄引用，确保 npm run audit:shaders 真原生 WebGPU WGSL 编译器 100% 校验 FT-Nanite 全部 Compute/VisBuffer 着色器。

import {
  WGSL_FT_NANITE_DAG_CULL_COMPUTE as _CULL,
  WGSL_FT_NANITE_VISBUFFER_VERT as _VERT,
  WGSL_FT_NANITE_VISBUFFER_FRAG as _FRAG,
  WGSL_FT_NANITE_VISBUFFER_RESOLVE_COMPUTE as _RESOLVE,
} from '@ft/common/ft-nanite/index.js';

export const WGSL_FT_NANITE_DAG_CULL_COMPUTE = _CULL;
export const WGSL_FT_NANITE_VISBUFFER_VERT = _VERT;
export const WGSL_FT_NANITE_VISBUFFER_FRAG = _FRAG;
export const WGSL_FT_NANITE_VISBUFFER_RESOLVE_COMPUTE = _RESOLVE;

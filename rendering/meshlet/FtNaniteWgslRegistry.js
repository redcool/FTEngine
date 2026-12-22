// FtNaniteWgslRegistry.js — FTEngine 零拷贝注册 @ft/common/virtual-mesh 原生 WebGPU WGSL 五件套（FTEngine v0.8.1.0 · <=40L）。
// 仅薄引用，确保 npm run audit:shaders 真原生 WebGPU WGSL 编译器 100% 校验 VirtualMesh 全部 Compute/VisBuffer/Resolve 着色器。

import {
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE as _CULL,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT as _VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG as _FRAG,
  WGSL_VIRTUAL_MESH_RESOLVE_VERT as _RVERT,
  WGSL_VIRTUAL_MESH_RESOLVE_FRAG as _RFRAG,
} from '@ft/common/virtual-mesh/index.js';

export const WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE = _CULL;
export const WGSL_VIRTUAL_MESH_VISBUFFER_VERT = _VERT;
export const WGSL_VIRTUAL_MESH_VISBUFFER_FRAG = _FRAG;
export const WGSL_VIRTUAL_MESH_RESOLVE_VERT = _RVERT;
export const WGSL_VIRTUAL_MESH_RESOLVE_FRAG = _RFRAG;

// FtNaniteWgslRegistry.js — FTEngine 零拷贝注册 @ft/common/virtual-mesh 与 @ft/common/gpu-hiz 全部原生 WebGPU WGSL（FTEngine v0.8.3.0 · <=40L）。
// 确保 npm run audit:shaders 真原生 WebGPU WGSL 编译器 100% 校验全部 VirtualMesh + Two-Phase GPU Hi-Z 着色器。

import {
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE as _CULL,
  WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE as _P2,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT as _VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG as _FRAG,
  WGSL_VIRTUAL_MESH_RESOLVE_VERT as _RVERT,
  WGSL_VIRTUAL_MESH_RESOLVE_FRAG as _RFRAG,
} from '@ft/common/virtual-mesh/index.js';
import {
  WGSL_HIZ_DEPTH_TO_R32_COMPUTE as _HIZ_COPY,
  WGSL_HIZ_DOWNSAMPLE_COMPUTE as _HIZ_DOWN,
  WGSL_HIZ_CLEAR_COMPUTE as _HIZ_CLR,
} from '@ft/common/gpu-hiz/index.js';

export const WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE = _CULL;
export const WGSL_VIRTUAL_MESH_HIZ_PHASE2_COMPUTE = _P2;
export const WGSL_VIRTUAL_MESH_VISBUFFER_VERT = _VERT;
export const WGSL_VIRTUAL_MESH_VISBUFFER_FRAG = _FRAG;
export const WGSL_VIRTUAL_MESH_RESOLVE_VERT = _RVERT;
export const WGSL_VIRTUAL_MESH_RESOLVE_FRAG = _RFRAG;
export const WGSL_HIZ_DEPTH_TO_R32_COMPUTE = _HIZ_COPY;
export const WGSL_HIZ_DOWNSAMPLE_COMPUTE = _HIZ_DOWN;
export const WGSL_HIZ_CLEAR_COMPUTE = _HIZ_CLR;

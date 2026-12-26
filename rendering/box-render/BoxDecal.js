// BoxDecal.js — L2 延迟贴花盒薄门面（全面收口至 L0 foundation/decals/UnifiedBoxDecalSystem 统一调度与 FT Shader Compiler 单真源，<=45L）。
// 零重复环形池、零重复着色器拷贝：WebGPU 1-DC 实例化与 WebGL2 均由同一 L0 控制器与 decals.json 驱动，100% 兼容原有 Phase F3 / I2 契约。

import {
  BOX_DECAL_KINDS,
  DEFAULT_BOX_UP_CLIP_THRESHOLD,
  computeBoxUpClipFactor,
  evaluateBoxDecalProjectionCpu,
  WGSL_UNIFIED_BOX_DECAL_FRAG,
  GLSL300_UNIFIED_BOX_DECAL_FRAG,
  createUnifiedBoxDecalSystem,
} from '../../foundation/decals/index.js';

export {
  BOX_DECAL_KINDS,
  DEFAULT_BOX_UP_CLIP_THRESHOLD,
  computeBoxUpClipFactor,
  evaluateBoxDecalProjectionCpu,
};

/** 经 FT Shader Compiler 从统一 WGSL Schema 编译产出的 WebGL2 GLSL 300 es 贴花片元着色器。 */
export const GLSL300_BOX_DECAL_FRAG = GLSL300_UNIFIED_BOX_DECAL_FRAG;

/** 统一 L0 WGSL 贴花投射着色器源码。 */
export const WGSL_BOX_DECAL_SNIPPET = WGSL_UNIFIED_BOX_DECAL_FRAG;

/** 创建统一池化 BoxDecal 管理器（直接委托 L0 createUnifiedBoxDecalSystem，默认 webgl2，亦可传入 backend:'webgpu'）。 */
export function createBoxDecalPool(options = {}) {
  return createUnifiedBoxDecalSystem({
    backend: options.backend || 'webgl2',
    ...options,
  });
}

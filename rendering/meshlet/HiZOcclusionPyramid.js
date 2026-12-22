// HiZOcclusionPyramid.js — FTEngine 零拷贝薄桥接：Hi-Z 遮挡金字塔核直引 @ft/common/gpu-hiz，仅保留 FTEngine 专属 WBOIT/BoxRender 合成桥接（FTEngine v0.8.3.0 · <=95L）。

import {
  WGSL_HIZ_DOWNSAMPLE_COMPUTE as _WGSL_HIZ_DOWNSAMPLE,
  WGSL_HIZ_DEPTH_TO_R32_COMPUTE as _WGSL_HIZ_COPY,
  WGSL_HIZ_CLEAR_COMPUTE as _WGSL_HIZ_CLEAR,
  projectSphereToScreenBounds,
  createHiZOcclusionPyramid,
  createTwoPhaseOcclusionTracker,
  createWebGpuHiZPyramid,
} from '@ft/common/gpu-hiz/index.js';

export const WGSL_HIZ_DOWNSAMPLE_COMPUTE = _WGSL_HIZ_DOWNSAMPLE;
export const WGSL_HIZ_DEPTH_TO_R32_COMPUTE = _WGSL_HIZ_COPY;
export const WGSL_HIZ_CLEAR_COMPUTE = _WGSL_HIZ_CLEAR;
export {
  projectSphereToScreenBounds,
  createHiZOcclusionPyramid,
  createTwoPhaseOcclusionTracker,
  createWebGpuHiZPyramid,
};

/** WGSL WBOIT 全屏合成片元着色器（McGuire 2013，无缝合流至 BoxPostEffects）。 */
export const WGSL_WBOIT_COMPOSITE_FRAGMENT = /* wgsl */ `
@group(0) @binding(0) var sceneColorTex: texture_2d<f32>;
@group(0) @binding(1) var wboitAccumTex: texture_2d<f32>;
@group(0) @binding(2) var wboitRevealTex: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

@fragment
fn fsWboitComposite(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let opaque = textureSample(sceneColorTex, linearSampler, uv);
  let accum = textureSample(wboitAccumTex, linearSampler, uv);
  let revealage = clamp(textureSample(wboitRevealTex, linearSampler, uv).r, 0.0, 1.0);
  if (revealage > 0.999) {
    return opaque;
  }
  let avgTransparentColor = accum.rgb / max(accum.a, 0.0001);
  let blended = avgTransparentColor * (1.0 - revealage) + opaque.rgb * revealage;
  return vec4<f32>(blended, 1.0);
}
`;

/** GLSL 300 es WBOIT 全屏合成片元着色器（WebGL2 保底轨道与 BoxPostEffects 双轨复用）。 */
export const GLSL300_WBOIT_COMPOSITE_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneColorTex;
uniform sampler2D uWboitAccumTex;
uniform sampler2D uWboitRevealTex;
out vec4 fragColor;

void main() {
  vec4 opaque = texture(uSceneColorTex, vUv);
  vec4 accum = texture(uWboitAccumTex, vUv);
  float revealage = clamp(texture(uWboitRevealTex, vUv).r, 0.0, 1.0);
  if (revealage > 0.999) {
    fragColor = opaque;
    return;
  }
  vec3 avgTrans = accum.rgb / max(accum.a, 0.0001);
  vec3 outRgb = avgTrans * (1.0 - revealage) + opaque.rgb * revealage;
  fragColor = vec4(outRgb, 1.0);
}
`;

/** 构建 GPU-Driven 与 FTEngine/box-render（BoxLighting + BoxPostEffects）零冗余深度共享桥接描述符。 */
export function createBoxRenderIntegrationContract(options = {}) {
  return Object.freeze({
    passOrder: Object.freeze([
      '1_gpu_driven_opaque_and_alphatest_to_scene_color_depth_rt',
      '2_hiz_downsample_from_shared_scene_depth',
      '3_box_lighting_deferred_volumes_reading_shared_scene_depth',
      options.transparencyMode === 'sorted_alpha_blend'
        ? '4_gpu_driven_sorted_alpha_blend_reading_shared_depth'
        : '4_gpu_driven_wboit_accum_reveal_reading_shared_depth',
      '5_box_post_effects_with_wboit_composite',
    ]),
    sharedDepthTarget: 'SceneColorDepthCaptureTarget.depthTexture',
    wboitTargets: Object.freeze({ accumFormat: 'rgba16float', revealFormat: 'r8unorm' }),
    wgslHiZDownsample: WGSL_HIZ_DOWNSAMPLE_COMPUTE,
    wgslWboitComposite: WGSL_WBOIT_COMPOSITE_FRAGMENT,
    glslWboitComposite: GLSL300_WBOIT_COMPOSITE_FRAGMENT,
  });
}

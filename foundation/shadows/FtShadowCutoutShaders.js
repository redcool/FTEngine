// FtShadowCutoutShaders.js — L0 双模镂空/透光阴影双端着色器真源（Mode 1 零像素丢弃乘法透光图 + Mode 2 后置 AlphaTest 阴影 · 0 ../ 0 DOM · <=150L）。

/** Mode 1 WebGPU WGSL 光源空间透光率图着色器（严格零像素丢弃保移动端 TBDR Early-Z，仅输出单通道透光率供硬件乘法混合）。 */
export const WGSL_FT_SHADOW_TRANSMITTANCE_PASS = /* wgsl */ `
struct FtShadowTransUniforms {
  lightViewProj : mat4x4<f32>,
  opacityAndPad : vec4<f32>, // x = shadowOpacity [0..1]
};
struct FtShadowTransOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};
@group(0) @binding(0) var<uniform> uTrans : FtShadowTransUniforms;
@group(0) @binding(1) var albedoAlphaTex : texture_2d<f32>;
@group(0) @binding(2) var linearSampler : sampler;

@vertex
fn vsMain(@location(0) worldPos : vec3<f32>, @location(1) uv0 : vec2<f32>) -> FtShadowTransOut {
  var out : FtShadowTransOut;
  var clip = uTrans.lightViewProj * vec4<f32>(worldPos, 1.0);
  clip.z = clip.z * 0.5 + clip.w * 0.5;
  out.clipPos = clip;
  out.uv = uv0;
  return out;
}

@fragment
fn fsMain(in : FtShadowTransOut) -> @location(0) vec4<f32> {
  let alpha = clamp(textureSample(albedoAlphaTex, linearSampler, in.uv).a, 0.0, 1.0);
  let transmittance = clamp(1.0 - alpha * clamp(uTrans.opacityAndPad.x, 0.0, 1.0), 0.0, 1.0);
  return vec4<f32>(transmittance, 1.0, 1.0, 1.0);
}
`;

/** Mode 1 WebGPU WGSL 透光率图单次采样辅助函数（嵌入 ScreenSpaceShadow / Resolve，一步合流 0 额外 1080p RT）。 */
export const WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER = /* wgsl */ `
fn ftSampleShadowTransmittance(transTex : texture_2d<f32>, linSamp : sampler, wp : vec3<f32>, lightVP : mat4x4<f32>, enabled : f32) -> f32 {
  if (enabled < 0.5) { return 1.0; }
  let clip = lightVP * vec4<f32>(wp, 1.0);
  let invW = 1.0 / max(clip.w, 0.0001);
  let u = clip.x * invW * 0.5 + 0.5;
  let v = 0.5 - clip.y * invW * 0.5;
  let z = (clip.z * 0.5 + clip.w * 0.5) * invW;
  let inB = u >= 0.005 && u <= 0.995 && v >= 0.005 && v <= 0.995 && z >= 0.0 && z <= 1.0;
  let uvSafe = clamp(vec2<f32>(u, v), vec2<f32>(0.002), vec2<f32>(0.998));
  let tVal = textureSampleLevel(transTex, linSamp, uvSafe, 0.0).r;
  return select(1.0, clamp(tVal, 0.0, 1.0), inB);
}
`;

/** Mode 1 WebGL2 GLSL 300 es 透光率图顶点着色器（与 FRAG 自动成对 gl.linkProgram 校验）。 */
export const GLSL300_FT_SHADOW_TRANSMITTANCE_VERT = /* glsl */ `#version 300 es
precision highp float;
in vec3 aWorldPos;
in vec2 aUv;
uniform mat4 uLightViewProj;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = uLightViewProj * vec4(aWorldPos, 1.0);
}
`;

/** Mode 1 WebGL2 GLSL 300 es 透光率图片元着色器（零像素丢弃保硬件 Early-Z，仅输出单通道透光率供乘法混合）。 */
export const GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uAlbedoAlphaTex;
uniform float uShadowOpacity;
out vec4 fragColor;
void main() {
  float alpha = clamp(texture(uAlbedoAlphaTex, vUv).a, 0.0, 1.0);
  float transmittance = clamp(1.0 - alpha * clamp(uShadowOpacity, 0.0, 1.0), 0.0, 1.0);
  fragColor = vec4(transmittance, 1.0, 1.0, 1.0);
}
`;

/** Mode 2 WebGPU WGSL 后置 AlphaTest 精确镂空阴影投射着色器（默认关闭，仅在 2450..2500 队列且 Cascade 0 显式启用）。 */
export const WGSL_FT_SHADOW_CASTER_CUTOFF_PASS = /* wgsl */ `
struct FtShadowCutoffUniforms {
  lightViewProj : mat4x4<f32>,
  cutoffAndCascade : vec4<f32>, // x = shadowCasterCutoff, y = cascadeIdx
};
struct FtShadowCutoffOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};
@group(0) @binding(0) var<uniform> uCut : FtShadowCutoffUniforms;
@group(0) @binding(1) var albedoAlphaTex : texture_2d<f32>;
@group(0) @binding(2) var linearSampler : sampler;

@vertex
fn vsMain(@location(0) worldPos : vec3<f32>, @location(1) uv0 : vec2<f32>) -> FtShadowCutoffOut {
  var out : FtShadowCutoffOut;
  var clip = uCut.lightViewProj * vec4<f32>(worldPos, 1.0);
  clip.z = clip.z * 0.5 + clip.w * 0.5;
  out.clipPos = clip;
  out.uv = uv0;
  return out;
}

@fragment
fn fsMain(in : FtShadowCutoffOut) {
  let a = textureSample(albedoAlphaTex, linearSampler, in.uv).a;
  if (uCut.cutoffAndCascade.x > 0.001 && a < uCut.cutoffAndCascade.x) { discard; }
}
`;

/** Mode 2 WebGL2 GLSL 300 es 后置 AlphaTest 阴影顶点着色器。 */
export const GLSL300_FT_SHADOW_CASTER_CUTOFF_VERT = /* glsl */ `#version 300 es
precision highp float;
in vec3 aWorldPos;
in vec2 aUv;
uniform mat4 uLightViewProj;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = uLightViewProj * vec4(aWorldPos, 1.0);
}
`;

/** Mode 2 WebGL2 GLSL 300 es 后置 AlphaTest 阴影片元着色器。 */
export const GLSL300_FT_SHADOW_CASTER_CUTOFF_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uAlbedoAlphaTex;
uniform float uShadowCasterCutoff;
out vec4 fragColor;
void main() {
  float a = texture(uAlbedoAlphaTex, vUv).a;
  if (uShadowCasterCutoff > 0.001 && a < uShadowCasterCutoff) discard;
  fragColor = vec4(1.0);
}
`;

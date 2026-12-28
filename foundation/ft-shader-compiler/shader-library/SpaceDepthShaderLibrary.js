// SpaceDepthShaderLibrary.js — 跨平台空间变换与深度重建抽象层（对标 Unity SpaceTransforms.hlsl + DeclareDepthTexture.hlsl，无引擎前缀·驼峰命名，L0 · <=170L）。
// 彻底统一 WebGPU (Reversed-Z + UV-Y 向下) 与 WebGL2 (正 Z + UV-Y 向上)，上层业务着色器零平台判断分支！

/** 生成全阶段通用 WGSL 空间与深度函数（可用于 @vertex / @fragment / @compute，不含 fragment 专属导数）。 */
export function buildSpaceDepthShaderWgsl() {
  return `// --- ShaderLibrary: SpaceTransforms & Depth (WGSL) ---
fn ScreenUvToNdc(screenUv : vec2<f32>) -> vec2<f32> {
  let ndcY = mix(screenUv.y * 2.0 - 1.0, 1.0 - screenUv.y * 2.0, PLATFORM_UV_STARTS_AT_TOP);
  return vec2<f32>(screenUv.x * 2.0 - 1.0, ndcY);
}

fn ClipToScreenUv(clipPos : vec4<f32>) -> vec2<f32> {
  let ndc = clipPos.xy / max(abs(clipPos.w), 1e-5);
  let uvY = mix(ndc.y * 0.5 + 0.5, 0.5 - ndc.y * 0.5, PLATFORM_UV_STARTS_AT_TOP);
  return vec2<f32>(ndc.x * 0.5 + 0.5, uvY);
}

fn RawDepthToNdcZ(rawDepth : f32) -> f32 {
  // 正 Z (WebGL2): [0..1] -> [-1..1]; Reversed-Z (WebGPU/DX12/Metal): [1..0] -> [-1..1]（适配 Three.js 约定 invViewProj）
  return mix(rawDepth * 2.0 - 1.0, 1.0 - rawDepth * 2.0, PLATFORM_REVERSED_Z);
}

fn IsSkyDepth(rawDepth : f32) -> bool {
  return select(rawDepth >= 0.99999, rawDepth <= 0.00001, PLATFORM_REVERSED_Z > 0.5);
}

fn CompareCloserDepth(depthA : f32, depthB : f32) -> bool {
  let closerForward = (depthA < depthB);
  let closerReversed = (depthA > depthB);
  return select(closerForward, closerReversed, PLATFORM_REVERSED_Z > 0.5);
}

fn LinearEyeDepth(rawDepth : f32, nearPlane : f32, farPlane : f32) -> f32 {
  let d = clamp(rawDepth, 0.0, 1.0);
  let z01 = mix(d, 1.0 - d, PLATFORM_REVERSED_Z);
  let denom = max(farPlane - z01 * (farPlane - nearPlane), 1e-5);
  return (nearPlane * farPlane) / denom;
}

fn ComputeWorldSpacePosition(screenUv : vec2<f32>, rawDepth : f32, invViewProj : mat4x4<f32>) -> vec3<f32> {
  let ndcXY = ScreenUvToNdc(screenUv);
  let ndcZ = RawDepthToNdcZ(rawDepth);
  let worldH = invViewProj * vec4<f32>(ndcXY, ndcZ, 1.0);
  return worldH.xyz / max(abs(worldH.w), 1e-5);
}
`;
}

/** 生成全阶段通用 GLSL 300 es 空间与深度函数（与 WGSL 100% 语义等价）。 */
export function buildSpaceDepthShaderGlsl300() {
  return `// --- ShaderLibrary: SpaceTransforms & Depth (GLSL 300 es) ---
vec2 ScreenUvToNdc(vec2 screenUv) {
  float ndcY = mix(screenUv.y * 2.0 - 1.0, 1.0 - screenUv.y * 2.0, PLATFORM_UV_STARTS_AT_TOP);
  return vec2(screenUv.x * 2.0 - 1.0, ndcY);
}

vec2 ClipToScreenUv(vec4 clipPos) {
  vec2 ndc = clipPos.xy / max(abs(clipPos.w), 1e-5);
  float uvY = mix(ndc.y * 0.5 + 0.5, 0.5 - ndc.y * 0.5, PLATFORM_UV_STARTS_AT_TOP);
  return vec2(ndc.x * 0.5 + 0.5, uvY);
}

float RawDepthToNdcZ(float rawDepth) {
  return mix(rawDepth * 2.0 - 1.0, 1.0 - rawDepth * 2.0, PLATFORM_REVERSED_Z);
}

bool IsSkyDepth(float rawDepth) {
  return (PLATFORM_REVERSED_Z > 0.5) ? (rawDepth <= 0.00001) : (rawDepth >= 0.99999);
}

bool CompareCloserDepth(float depthA, float depthB) {
  return (PLATFORM_REVERSED_Z > 0.5) ? (depthA > depthB) : (depthA < depthB);
}

float LinearEyeDepth(float rawDepth, float nearPlane, float farPlane) {
  float d = clamp(rawDepth, 0.0, 1.0);
  float z01 = mix(d, 1.0 - d, PLATFORM_REVERSED_Z);
  float denom = max(farPlane - z01 * (farPlane - nearPlane), 1e-5);
  return (nearPlane * farPlane) / denom;
}

vec3 ComputeWorldSpacePosition(vec2 screenUv, float rawDepth, mat4 invViewProj) {
  vec2 ndcXY = ScreenUvToNdc(screenUv);
  float ndcZ = RawDepthToNdcZ(rawDepth);
  vec4 worldH = invViewProj * vec4(ndcXY, ndcZ, 1.0);
  return worldH.xyz / max(abs(worldH.w), 1e-5);
}
`;
}

/** 生成 Fragment 阶段专属屏幕导数工具函数（WGSL: dpdx/dpdy），独立拆出避免 Compute/Vertex 阶段触发 WebGPU 导数校验报错。 */
export function buildFragmentUtilsShaderWgsl() {
  return `// --- ShaderLibrary: Fragment Derivative Utilities (WGSL) ---
fn ReconstructWorldNormalFromPosition(worldPos : vec3<f32>) -> vec3<f32> {
  let nRaw = cross(dpdx(worldPos), dpdy(worldPos));
  let lenSq = dot(nRaw, nRaw);
  return select(vec3<f32>(0.0, 1.0, 0.0), nRaw * inverseSqrt(max(lenSq, 1e-12)), lenSq > 1e-12);
}
`;
}

/** 生成 Fragment 阶段专属屏幕导数工具函数（GLSL 300 es: dFdx/dFdy）。 */
export function buildFragmentUtilsShaderGlsl300() {
  return `// --- ShaderLibrary: Fragment Derivative Utilities (GLSL 300 es) ---
vec3 ReconstructWorldNormalFromPosition(vec3 worldPos) {
  vec3 nRaw = cross(dFdx(worldPos), dFdy(worldPos));
  float lenSq = dot(nRaw, nRaw);
  return (lenSq > 1e-12) ? (nRaw * inversesqrt(max(lenSq, 1e-12))) : vec3(0.0, 1.0, 0.0);
}
`;
}

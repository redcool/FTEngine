// SsprPlanarReflectionPassWgsl.js — WebGPU 任意平面 SSPR 三阶段 WGSL Compute 着色器单一真源（L2 · <=140L）。
// 阶段：CSHashClear（清哈希哨兵）-> CSHashProject（任意平面 atomicMin 投影）-> CSResolve（2~3 步补洞与边缘淡出输出）。

import { composeShaderSource } from '../common/ShaderLibTools.js';

const SSPR_UNIFORMS_STRUCT_WGSL = /* wgsl */ `
struct SsprUniforms {
  plane: vec4<f32>,
  invViewProj: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  activeSize: vec2<u32>,
  allocSize: vec2<u32>,
  halfTexel: vec2<f32>,
  drsUvMax: vec2<f32>,
  holeFillSteps: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};
`;

export const WGSL_SSPR_HASH_CLEAR = composeShaderSource({
  target: 'wgsl',
  modules: ['thread'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read_write> ssprHashBuffer: array<atomic<u32>>;

@compute @workgroup_size(8, 8, 1)
fn csHashClear(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  let idx = ftFlatIndex2D(id.xy, uSspr.allocSize.x);
  atomicStore(&ssprHashBuffer[idx], 0xffffffffu);
}
`,
});

export const WGSL_SSPR_HASH_PROJECT = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'normal', 'viewport'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read_write> ssprHashBuffer: array<atomic<u32>>;
@group(0) @binding(2) var uDepthTex: texture_2d<f32>;
@group(0) @binding(3) var uLinearSampler: sampler;

fn ftClampDrsUv(uv: vec2<f32>) -> vec2<f32> {
  return ftClampDrsUvWithBounds(uv, uSspr.halfTexel, uSspr.drsUvMax);
}

@compute @workgroup_size(8, 8, 1)
fn csHashProject(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  let normUv = ftPixelCenterUv(id.xy, uSspr.activeSize);
  let drsUv = ftClampDrsUv(normUv * uSspr.drsUvMax);
  let depth = textureSampleLevel(uDepthTex, uLinearSampler, drsUv, 0.0).r;
  if (depth >= 0.9999) { return; }

  let ndc = vec4<f32>(normUv.x * 2.0 - 1.0, (1.0 - normUv.y) * 2.0 - 1.0, depth, 1.0);
  let worldH = uSspr.invViewProj * ndc;
  if (abs(worldH.w) < 1e-5) { return; }
  let worldPos = worldH.xyz / worldH.w;

  // 任意平面方程 dot(n, worldPos) + d >= 0 才参与投影
  let signedDist = dot(uSspr.plane.xyz, worldPos) + uSspr.plane.w;
  if (signedDist < 0.0) { return; }

  let reflectedWorld = worldPos - 2.0 * signedDist * uSspr.plane.xyz;
  let reflectClip = uSspr.viewProj * vec4<f32>(reflectedWorld, 1.0);
  if (reflectClip.w <= 0.0001) { return; }

  let reflectNdc = reflectClip.xy / reflectClip.w;
  let reflectUv = vec2<f32>(reflectNdc.x * 0.5 + 0.5, 0.5 - reflectNdc.y * 0.5);
  if (reflectUv.x < 0.0 || reflectUv.x >= 1.0 || reflectUv.y < 0.0 || reflectUv.y >= 1.0) { return; }

  let dstX = min(uSspr.activeSize.x - 1u, u32(reflectUv.x * f32(uSspr.activeSize.x)));
  let dstY = min(uSspr.activeSize.y - 1u, u32(reflectUv.y * f32(uSspr.activeSize.y)));
  let distQ = min(4095u, u32(clamp(signedDist / 40.0, 0.0, 1.0) * 4095.0));
  let packed = ftPackPixelKey10_10_12(id.x, id.y, distQ);
  let dstIdx = ftFlatIndex2D(vec2<u32>(dstX, dstY), uSspr.allocSize.x);
  atomicMin(&ssprHashBuffer[dstIdx], packed);
}
`,
});

export const WGSL_SSPR_HASH_RESOLVE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'normal', 'viewport'],
  sharedStructs: [SSPR_UNIFORMS_STRUCT_WGSL],
  body: /* wgsl */ `
@group(0) @binding(0) var<uniform> uSspr: SsprUniforms;
@group(0) @binding(1) var<storage, read> ssprHashBuffer: array<u32>;
@group(0) @binding(2) var uSceneColorTex: texture_2d<f32>;
@group(0) @binding(3) var uLinearSampler: sampler;
@group(0) @binding(4) var uOutputReflTex: texture_storage_2d<rgba16float, write>;

fn ftClampDrsUv(uv: vec2<f32>) -> vec2<f32> {
  return ftClampDrsUvWithBounds(uv, uSspr.halfTexel, uSspr.drsUvMax);
}

@compute @workgroup_size(8, 8, 1)
fn csHashResolve(@builtin(global_invocation_id) id: vec3<u32>) {
  if (ftIsOutOfBounds2D(id.xy, uSspr.activeSize)) { return; }
  var key = ssprHashBuffer[ftFlatIndex2D(id.xy, uSspr.allocSize.x)];
  if (key == 0xffffffffu) {
    // 2~3 步轻量邻域补洞（替代 32~64 步重型 SSR）
    let maxStep = min(3u, max(1u, uSspr.holeFillSteps));
    for (var r: u32 = 1u; r <= maxStep; r = r + 1u) {
      if (id.x + r < uSspr.activeSize.x) { key = min(key, ssprHashBuffer[id.y * uSspr.allocSize.x + (id.x + r)]); }
      if (id.x >= r) { key = min(key, ssprHashBuffer[id.y * uSspr.allocSize.x + (id.x - r)]); }
      if (id.y + r < uSspr.activeSize.y) { key = min(key, ssprHashBuffer[(id.y + r) * uSspr.allocSize.x + id.x]); }
      if (id.y >= r) { key = min(key, ssprHashBuffer[(id.y - r) * uSspr.allocSize.x + id.x]); }
      if (key != 0xffffffffu) { break; }
    }
  }
  if (key == 0xffffffffu) {
    textureStore(uOutputReflTex, vec2<i32>(id.xy), vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return;
  }
  let srcXY = ftUnpackPixelKeyXY(key);
  let srcNormUv = ftPixelCenterUv(srcXY, uSspr.activeSize);
  let col = textureSampleLevel(uSceneColorTex, uLinearSampler, ftClampDrsUv(srcNormUv * uSspr.drsUvMax), 0.0).rgb;
  let edgeFade = smoothstep(0.0, 0.08, srcNormUv.y) * smoothstep(0.0, 0.08, 1.0 - srcNormUv.y);
  textureStore(uOutputReflTex, vec2<i32>(id.xy), vec4<f32>(col, edgeFade));
}
`,
});

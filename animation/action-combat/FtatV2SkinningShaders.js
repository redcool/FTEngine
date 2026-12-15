// FtatV2SkinningShaders.js — FTEngine v0.5.5.0 FTAT v2 2-Texel Pos+Quat GPU 蒙皮着色器封装（<= 120L）。
// 零拷贝直引 @ft/common/anim-texture 的 buildPosQuat2TexelGlslSnippet / buildPosQuat2TexelWgslSnippet，
// 供 WebGL2 / WebGPU 运行时与 npm run audit:shaders 真编译+成对 linkProgram 门禁使用。

import {
  FTAT_LAYOUT,
  TEXELS_PER_BONE_V2,
  buildPosQuat2TexelGlslSnippet,
  buildPosQuat2TexelWgslSnippet,
} from '@ft/common/anim-texture/index.js';

export { FTAT_LAYOUT, TEXELS_PER_BONE_V2, buildPosQuat2TexelGlslSnippet, buildPosQuat2TexelWgslSnippet };

const POS_QUAT_GLSL_SNIPPET = buildPosQuat2TexelGlslSnippet();
const POS_QUAT_WGSL_SNIPPET = buildPosQuat2TexelWgslSnippet();

/** WebGL2 GLSL 300 es 2-Texel Pos+Quat 四层动作混合蒙皮顶点着色器（每骨仅 2 次采样，0 额外纹理槽）。 */
export const GLSL3_FTAT_V2_SKINNING_VERT = `#version 300 es
precision highp float;
precision highp int;

in vec3 aPosition;
in vec3 aNormal;
in vec2 aUv;
in vec4 aSkinIndex;
in vec4 aSkinWeight;

uniform mat4 uModelMatrix;
uniform mat4 uViewProjectionMatrix;
uniform sampler2D uBoneTexture;
uniform vec2 uBoneTexSize;
uniform int uActiveBlendSlots;
uniform vec4 uBlendSlots[10]; // [frameA, frameB, frac, weight]

out vec3 vWorldNormal;
out vec2 vUv;

${POS_QUAT_GLSL_SNIPPET}

void sampleBlendedPosQuat(float boneIdx, out vec4 outQ, out vec4 outPS) {
  vec4 accQ = vec4(0.0);
  vec4 accPS = vec4(0.0);
  vec4 refQ = vec4(0.0, 0.0, 0.0, 1.0);
  int slotCount = clamp(uActiveBlendSlots, 1, 10);
  for (int i = 0; i < 10; i++) {
    if (i >= slotCount) break;
    vec4 slot = uBlendSlots[i];
    if (slot.w <= 0.0001) continue;
    vec4 qS;
    vec4 psS;
    ftSampleBonePosQuat(uBoneTexture, uBoneTexSize, boneIdx, slot.x, slot.y, slot.z, qS, psS);
    if (i == 0) refQ = qS;
    else if (dot(refQ, qS) < 0.0) qS = -qS;
    accQ += qS * slot.w;
    accPS += psS * slot.w;
  }
  float lenQ = length(accQ);
  outQ = lenQ > 0.0001 ? accQ / lenQ : vec4(0.0, 0.0, 0.0, 1.0);
  outPS = accPS;
}

void main() {
  vec3 skinnedPos = vec3(0.0);
  vec3 skinnedNorm = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    float w = aSkinWeight[k];
    if (w <= 0.0001) continue;
    vec4 qB;
    vec4 psB;
    sampleBlendedPosQuat(aSkinIndex[k], qB, psB);
    skinnedPos += (ftQuatRotate(qB, aPosition * psB.w) + psB.xyz) * w;
    skinnedNorm += ftQuatRotate(qB, aNormal) * w;
  }
  vec4 worldPos = uModelMatrix * vec4(skinnedPos, 1.0);
  vWorldNormal = normalize(mat3(uModelMatrix) * skinnedNorm);
  vUv = aUv;
  gl_Position = uViewProjectionMatrix * worldPos;
}
`;

/** WebGL2 GLSL 300 es 2-Texel Pos+Quat 蒙皮配对片元着色器。 */
export const GLSL3_FTAT_V2_SKINNING_FRAG = `#version 300 es
precision highp float;

in vec3 vWorldNormal;
in vec2 vUv;

uniform vec3 uBaseColor;
uniform vec3 uSunDir;

out vec4 fragColor;

void main() {
  vec3 n = normalize(vWorldNormal);
  float ndl = max(dot(n, normalize(uSunDir)), 0.0);
  vec3 col = uBaseColor * (0.28 + 0.72 * ndl);
  fragColor = vec4(col, 1.0);
}
`;

/** WebGPU WGSL 2-Texel Pos+Quat 4 层混合计算着色器（原生通过 Dawn/Tint 校验）。 */
export const WGSL_FTAT_V2_SKINNING_SHADER = `
struct FtatV2Params {
  boneCount: u32,
  activeSlots: u32,
  _pad0: u32,
  _pad1: u32,
  blendSlots: array<vec4<f32>, 10>,
};

@group(0) @binding(0) var boneTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: FtatV2Params;
@group(0) @binding(2) var<storage, read_write> outPositions: array<vec4<f32>>;

${POS_QUAT_WGSL_SNIPPET}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let boneIdx = gid.x;
  if (boneIdx >= params.boneCount) { return; }
  let slots = min(params.activeSlots, 10u);
  var accQ = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  var accPS = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  var refQ = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  for (var i: u32 = 0u; i < slots; i = i + 1u) {
    let slot = params.blendSlots[i];
    if (slot.w <= 0.0001) { continue; }
    let sampleMat = ftSampleBonePosQuatWgsl(boneTex, i32(boneIdx), i32(slot.x), i32(slot.y), slot.z);
    var qS = sampleMat[0];
    let psS = sampleMat[1];
    if (i == 0u) { refQ = qS; }
    else if (dot(refQ, qS) < 0.0) { qS = -qS; }
    accQ = accQ + qS * slot.w;
    accPS = accPS + psS * slot.w;
  }
  let qLen = length(accQ);
  let finalQ = select(vec4<f32>(0.0, 0.0, 0.0, 1.0), accQ / qLen, qLen > 0.0001);
  let rotated = ftQuatRotateWgsl(finalQ, vec3<f32>(0.0, 1.0, 0.0) * accPS.w) + accPS.xyz;
  outPositions[boneIdx] = vec4<f32>(rotated, 1.0);
}
`;

// SocketRegistryGpuShaders.js — 角色挂点 WebGL2 GLSL 顶点片段、WebGPU WGSL Compute 算子与材质挂接适配（L0 零 DOM/零跨模块 · <=250L）。
// 单一职责：隔离双轨着色器源码生成与去缩放逆绑定补偿矩阵计算，保持 SocketRegistry 主编排器短小纯粹。

import { DEFAULT_MAX_GPU_BLEND_CLIPS } from './MultiClipBlendTree.js';
import { buildBoneTextureVertexDeclarations } from './ThreeBoneTextureAdapter.js';

/**
 * 预计算每根骨骼的去缩放逆绑定补偿矩阵：(boneInverses[i] * bindMatrix)^-1 * diag(1/sx, 1/sy, 1/sz)。
 * 用于抵消厘米骨架缩放，使挂点米制武器与角色手骨严丝合缝、零缩放畸变。
 */
export function computeUnscaledBoneSocketCompensationMatrices(threeNamespace, skinnedMesh) {
  if (!skinnedMesh || !skinnedMesh.skeleton) return null;

  const boneInverses = skinnedMesh.skeleton.boneInverses || [];
  const bindMatrix = skinnedMesh.bindMatrix ? skinnedMesh.bindMatrix.clone() : new threeNamespace.Matrix4();
  const scratchPosition = new threeNamespace.Vector3();
  const scratchQuaternion = new threeNamespace.Quaternion();
  const scratchScale = new threeNamespace.Vector3();
  const inverseScaleMatrix = new threeNamespace.Matrix4();

  return boneInverses.map((boneInverse) => {
    const combinedInverse = new threeNamespace.Matrix4().multiplyMatrices(boneInverse, bindMatrix).invert();
    combinedInverse.decompose(scratchPosition, scratchQuaternion, scratchScale);
    const invX = Math.abs(scratchScale.x) > 1e-6 ? 1 / scratchScale.x : 1;
    const invY = Math.abs(scratchScale.y) > 1e-6 ? 1 / scratchScale.y : 1;
    const invZ = Math.abs(scratchScale.z) > 1e-6 ? 1 / scratchScale.z : 1;
    inverseScaleMatrix.makeScale(invX, invY, invZ);
    return combinedInverse.multiply(inverseScaleMatrix);
  });
}

/**
 * 生成 WebGL2 GLSL 单骨骼 GPU 直驱挂点顶点着色器片段（SteamDeck 保底路径）。
 */
export function buildGpuSocketVertexGlslSnippet(maxActiveClips = DEFAULT_MAX_GPU_BLEND_CLIPS) {
  const safeMaxClips = Math.max(2, Math.min(16, Math.floor(Number(maxActiveClips))));
  return `
#define FT_MAX_SOCKET_BLEND_CLIPS ${safeMaxClips}
uniform vec4 uMultiClipBlendSlots[FT_MAX_SOCKET_BLEND_CLIPS];
uniform int uMultiClipActiveCount;
uniform float uSocketBoneIndex;
uniform mat4 uSocketBakedMatrix;

void evaluateGpuSocketTransform(
  vec3 sourcePosition,
  vec3 sourceNormal,
  out vec3 socketSkinnedPosition,
  out vec3 socketSkinnedNormal
) {
  vec4 bindSpacePosition = uSocketBakedMatrix * vec4(sourcePosition, 1.0);
  vec3 bindSpaceNormal = normalize(mat3(uSocketBakedMatrix) * sourceNormal);

  vec4 blendedRow0 = vec4(0.0);
  vec4 blendedRow1 = vec4(0.0);
  vec4 blendedRow2 = vec4(0.0);
  float totalWeight = 0.0;

  for (int clipSlot = 0; clipSlot < FT_MAX_SOCKET_BLEND_CLIPS; clipSlot++) {
    if (clipSlot >= uMultiClipActiveCount) {
      break;
    }
    vec4 slotData = uMultiClipBlendSlots[clipSlot];
    float clipWeight = slotData.w;
    if (clipWeight <= 0.0001) {
      continue;
    }
    vec4 row0, row1, row2;
    sampleInterpolatedBoneRows(uSocketBoneIndex, slotData.x, slotData.y, slotData.z, row0, row1, row2);
    blendedRow0 += row0 * clipWeight;
    blendedRow1 += row1 * clipWeight;
    blendedRow2 += row2 * clipWeight;
    totalWeight += clipWeight;
  }

  if (totalWeight > 0.0001) {
    float inverseWeight = 1.0 / totalWeight;
    blendedRow0 *= inverseWeight;
    blendedRow1 *= inverseWeight;
    blendedRow2 *= inverseWeight;
    socketSkinnedPosition = vec3(
      dot(blendedRow0, bindSpacePosition),
      dot(blendedRow1, bindSpacePosition),
      dot(blendedRow2, bindSpacePosition)
    );
    socketSkinnedNormal = normalize(vec3(
      dot(blendedRow0.xyz, bindSpaceNormal),
      dot(blendedRow1.xyz, bindSpaceNormal),
      dot(blendedRow2.xyz, bindSpaceNormal)
    ));
  } else {
    socketSkinnedPosition = bindSpacePosition.xyz;
    socketSkinnedNormal = bindSpaceNormal;
  }
}
`;
}

/**
 * 生成 WebGPU WGSL Compute Shader 批量挂点矩阵求值算子（80B 绑定规格输入 / 64B 世界矩阵输出）。
 */
export function buildGpuSocketComputeWgslSnippet(maxActiveClips = DEFAULT_MAX_GPU_BLEND_CLIPS) {
  const safeMaxClips = Math.max(2, Math.min(16, Math.floor(Number(maxActiveClips))));
  return `// FTCommonTools/anim-texture/SocketRegistry — WebGPU WGSL Compute 批量挂点求值算子
// 数学公式与 WebGL2 evaluateGpuSocketTransform 及 CPU evaluateSocketsToBuffer 严格同源。

const FT_MAX_SOCKET_BLEND_CLIPS: u32 = ${safeMaxClips}u;

struct BlendClipSlot {
  frameIndexA: f32,
  frameIndexB: f32,
  frameFraction: f32,
  normalizedWeight: f32,
};

struct ActorBlendInstance {
  worldMatrix: mat4x4<f32>,
  activeClipCount: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
  slots: array<BlendClipSlot, FT_MAX_SOCKET_BLEND_CLIPS>,
};

struct SocketBindingSpec {
  actorIndex: u32,
  boneIndex: i32,
  padding0: u32,
  padding1: u32,
  socketBakedMatrix: mat4x4<f32>,
};

@group(0) @binding(0) var boneAnimTexture: texture_2d<f32>;
@group(0) @binding(1) var<storage, read> actorInstances: array<ActorBlendInstance>;
@group(0) @binding(2) var<storage, read> socketSpecs: array<SocketBindingSpec>;
@group(0) @binding(3) var<storage, read_write> outSocketWorldMatrices: array<mat4x4<f32>>;

fn loadBoneRow(boneIndex: i32, frameRow: i32, rowOffset: i32) -> vec4<f32> {
  return textureLoad(boneAnimTexture, vec2<i32>(boneIndex * 3 + rowOffset, frameRow), 0);
}

@compute @workgroup_size(64)
fn computeCharacterSockets(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let socketFlatIndex = globalId.x;
  if (socketFlatIndex >= arrayLength(&socketSpecs)) {
    return;
  }

  let spec = socketSpecs[socketFlatIndex];
  let actor = actorInstances[spec.actorIndex];

  if (spec.boneIndex < 0) {
    outSocketWorldMatrices[socketFlatIndex] = actor.worldMatrix * spec.socketBakedMatrix;
    return;
  }

  var blendedRow0 = vec4<f32>(0.0);
  var blendedRow1 = vec4<f32>(0.0);
  var blendedRow2 = vec4<f32>(0.0);
  var weightSum: f32 = 0.0;

  for (var clipSlot: u32 = 0u; clipSlot < FT_MAX_SOCKET_BLEND_CLIPS; clipSlot = clipSlot + 1u) {
    if (clipSlot >= actor.activeClipCount) {
      break;
    }
    let slot = actor.slots[clipSlot];
    if (slot.normalizedWeight <= 0.0001) {
      continue;
    }
    let frameA = i32(slot.frameIndexA);
    let frameB = i32(slot.frameIndexB);
    let sampledRow0 = mix(loadBoneRow(spec.boneIndex, frameA, 0), loadBoneRow(spec.boneIndex, frameB, 0), slot.frameFraction);
    let sampledRow1 = mix(loadBoneRow(spec.boneIndex, frameA, 1), loadBoneRow(spec.boneIndex, frameB, 1), slot.frameFraction);
    let sampledRow2 = mix(loadBoneRow(spec.boneIndex, frameA, 2), loadBoneRow(spec.boneIndex, frameB, 2), slot.frameFraction);
    blendedRow0 = blendedRow0 + sampledRow0 * slot.normalizedWeight;
    blendedRow1 = blendedRow1 + sampledRow1 * slot.normalizedWeight;
    blendedRow2 = blendedRow2 + sampledRow2 * slot.normalizedWeight;
    weightSum = weightSum + slot.normalizedWeight;
  }

  let inverseWeight = select(1.0, 1.0 / weightSum, weightSum > 0.0001);
  let row0 = blendedRow0 * inverseWeight;
  let row1 = blendedRow1 * inverseWeight;
  let row2 = blendedRow2 * inverseWeight;

  // 将 3 行仿射矩阵还原为 WGSL 列主序 mat4x4<f32>
  let skinMatrix = mat4x4<f32>(
    vec4<f32>(row0.x, row1.x, row2.x, 0.0),
    vec4<f32>(row0.y, row1.y, row2.y, 0.0),
    vec4<f32>(row0.z, row1.z, row2.z, 0.0),
    vec4<f32>(row0.w, row1.w, row2.w, 1.0)
  );

  outSocketWorldMatrices[socketFlatIndex] = actor.worldMatrix * skinMatrix * spec.socketBakedMatrix;
}`;
}

/**
 * 为注入材质注入 WebGL2 GPU 直驱挂点着色器（兼容常规 PBR 材质与深度阴影通道）。
 */
export function patchMaterialWithGpuSocketAttachment(
  _threeNamespace,
  material,
  actorUniformBag,
  socketUniformBag,
  options = {}
) {
  const maxActiveClips = Math.max(2, Math.min(16, Math.floor(Number(options.maxActiveClips ?? DEFAULT_MAX_GPU_BLEND_CLIPS))));
  const isDepthOnlyMaterial = Boolean(material.isMeshDepthMaterial || material.isMeshDistanceMaterial);

  material.customProgramCacheKey = () =>
    `ft_gpu_socket_attach_${maxActiveClips}_${isDepthOnlyMaterial ? 'depth' : 'color'}`;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, actorUniformBag, socketUniformBag);
    const declarations = `\n${buildBoneTextureVertexDeclarations()}\n${buildGpuSocketVertexGlslSnippet(maxActiveClips)}\n`;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${declarations}`);

    if (!isDepthOnlyMaterial && shader.vertexShader.includes('#include <beginnormal_vertex>')) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 gpuSocketPosition;
        vec3 gpuSocketNormal;
        evaluateGpuSocketTransform(position, objectNormal, gpuSocketPosition, gpuSocketNormal);
        objectNormal = gpuSocketNormal;`
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = gpuSocketPosition;`
      );
    } else {
      // 深度材质将 beginnormal_vertex 包在 USE_DISPLACEMENTMAP 宏内，需在 begin_vertex 单段求值
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 gpuSocketPosition;
        vec3 gpuSocketNormal;
        evaluateGpuSocketTransform(position, vec3(0.0, 1.0, 0.0), gpuSocketPosition, gpuSocketNormal);
        transformed = gpuSocketPosition;`
      );
    }
  };

  material.needsUpdate = true;
  return material;
}

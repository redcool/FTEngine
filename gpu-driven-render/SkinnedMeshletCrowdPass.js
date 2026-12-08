// SkinnedMeshletCrowdPass.js — Phase 3 群怪/NPC GPU-Driven 蒙皮 Meshlet Pass（直连 FTCommonTools/anim-texture + 太阳光阴影 Pass 复用）。
// 职责：
//   1. 100% 比特对齐 FTCommonTools/anim-texture/BoneTextureCodec.js 布局（每骨 3 RGBA 纹素 = 3x4 矩阵，宽 boneCount*3，高 totalFrames）。
//   2. 为动态蒙皮角色切分保守膨胀包围球 Meshlet（强制 IS_SKINNED 标志跳过背面法线锥，杜绝挥臂/翻滚裁切闪烁）。
//   3. 每角色实例每帧仅上传 16B 动画状态 [frameA, frameB, blendWeight, animPadMeters]，彻底免除 CPU Skeleton.update()。
//   4. 一份群怪缓冲同时服务「主相机渲染」与「太阳光正交阴影（Shadow Map）」双视锥剔除，各输出 1 次 drawIndirect！

import {
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  MESHLET_FLAGS,
} from './GpuDrivenContracts.js';
import { buildMeshletsFromGeometry } from './MeshletBuilder.js';
import {
  composeTrsMat4,
  createGpuDrivenSceneBufferPool,
} from './GpuDrivenSceneBufferPool.js';
import {
  cullMeshletWorkListCpuReference,
  extractFrustumPlanesFromMatrix,
} from './MeshletCullingReference.js';

export const CROWD_ANIM_STATE_FLOATS = 4; // 16B: [frameA, frameB, blendWeight, animPadMeters]
export const CROWD_ANIM_STATE_BYTES = 16;

/**
 * WGSL 群怪蒙皮 Meshlet Vertex Pulling 着色器：
 * 直接采样 FTCommonTools/anim-texture 产出的 BoneTexture（宽=boneCount*3, 高=totalFrames），
 * 完成 4 骨双帧插值 GPU 实时蒙皮，同屏千只活体角色仅需 1 次 drawIndirect！
 */
export const WGSL_SKINNED_MESHLET_VERTEX_PULLING = /* wgsl */ `
struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  sunDirectionAndMode: vec4<f32>,
  boneTexMeta: vec4<u32>, // x = boneCount, y = totalFrames, z = pad, w = pad
};

struct SkinnedVertex {
  posPad: vec4<f32>,
  nrmPad: vec4<f32>,
  uvAndBoneIds: vec4<f32>,  // xy = uv, z = bitcast(packed4xU8 boneIndices), w = pad
  boneWeights: vec4<f32>,   // 4 根骨骼权重和 = 1.0
};

struct MeshletDescriptor {
  boundSphere: vec4<f32>,
  coneAxisAndCutoff: vec4<f32>,
  offsetsAndMeta: vec4<u32>,
};

struct InstanceDescriptor {
  col0: vec4<f32>,
  col1: vec4<f32>,
  col2: vec4<f32>,
  col3: vec4<f32>,
  meshletMeta: vec4<u32>,
  extraParams: vec4<f32>,
};

struct CrowdAnimState {
  frameA: f32,
  frameB: f32,
  blendWeight: f32,
  animPadMeters: f32,
};

struct WorkItem {
  instanceId: u32,
  meshletId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) baseColor: vec3<f32>,
};

@group(0) @binding(0) var<uniform> frameUniforms: FrameUniforms;
@group(0) @binding(1) var<storage, read> skinnedVertices: array<SkinnedVertex>;
@group(0) @binding(2) var<storage, read> globalIndices: array<u32>;
@group(0) @binding(3) var<storage, read> meshlets: array<MeshletDescriptor>;
@group(0) @binding(4) var<storage, read> instances: array<InstanceDescriptor>;
@group(0) @binding(5) var<storage, read> animStates: array<CrowdAnimState>;
@group(0) @binding(6) var<storage, read> visibleWorkList: array<WorkItem>;
@group(0) @binding(7) var boneMatrixTex: texture_2d<f32>;

fn fetchBoneRows(boneIndex: u32, frameRow: u32) -> array<vec4<f32>, 3> {
  let baseX = boneIndex * 3u;
  let r0 = textureLoad(boneMatrixTex, vec2<u32>(baseX + 0u, frameRow), 0);
  let r1 = textureLoad(boneMatrixTex, vec2<u32>(baseX + 1u, frameRow), 0);
  let r2 = textureLoad(boneMatrixTex, vec2<u32>(baseX + 2u, frameRow), 0);
  return array<vec4<f32>, 3>(r0, r1, r2);
}

fn transformByBoneRows(rows: array<vec4<f32>, 3>, p: vec4<f32>) -> vec3<f32> {
  return vec3<f32>(dot(rows[0], p), dot(rows[1], p), dot(rows[2], p));
}

@vertex
fn vsSkinnedMain(
  @builtin(vertex_index) vertexIdx: u32,
  @builtin(instance_index) instanceIdx: u32
) -> VsOut {
  let work = visibleWorkList[instanceIdx];
  let inst = instances[work.instanceId];
  let mlet = meshlets[work.meshletId];
  let anim = animStates[work.instanceId];

  let pulledIndex = globalIndices[mlet.offsetsAndMeta.y + vertexIdx];
  let v = skinnedVertices[pulledIndex];

  let packedBones = bitcast<u32>(v.uvAndBoneIds.z);
  let b0 = packedBones & 255u;
  let b1 = (packedBones >> 8u) & 255u;
  let b2 = (packedBones >> 16u) & 255u;
  let b3 = (packedBones >> 24u) & 255u;

  let maxRow = max(frameUniforms.boneTexMeta.y, 1u) - 1u;
  let rowA = min(u32(max(anim.frameA, 0.0)), maxRow);
  let rowB = min(u32(max(anim.frameB, 0.0)), maxRow);
  let blend = clamp(anim.blendWeight, 0.0, 1.0);

  let localP = vec4<f32>(v.posPad.xyz, 1.0);
  let localN = vec4<f32>(v.nrmPad.xyz, 0.0);

  var skinnedPos = vec3<f32>(0.0);
  var skinnedNrm = vec3<f32>(0.0);
  let boneIds = array<u32, 4>(b0, b1, b2, b3);
  let weights = array<f32, 4>(v.boneWeights.x, v.boneWeights.y, v.boneWeights.z, v.boneWeights.w);

  for (var i: u32 = 0u; i < 4u; i = i + 1u) {
    let w = weights[i];
    if (w > 0.0001) {
      let rowsA = fetchBoneRows(boneIds[i], rowA);
      let rowsB = fetchBoneRows(boneIds[i], rowB);
      let pA = transformByBoneRows(rowsA, localP);
      let pB = transformByBoneRows(rowsB, localP);
      let nA = transformByBoneRows(rowsA, localN);
      let nB = transformByBoneRows(rowsB, localN);
      skinnedPos = skinnedPos + mix(pA, pB, blend) * w;
      skinnedNrm = skinnedNrm + mix(nA, nB, blend) * w;
    }
  }

  let worldMat = mat4x4<f32>(inst.col0, inst.col1, inst.col2, inst.col3);
  let rotMat = mat3x3<f32>(inst.col0.xyz, inst.col1.xyz, inst.col2.xyz);

  var out: VsOut;
  out.clipPos = frameUniforms.viewProjection * (worldMat * vec4<f32>(skinnedPos, 1.0));
  out.worldNormal = normalize(rotMat * normalize(skinnedNrm));
  let packedRgb = bitcast<u32>(inst.extraParams.z);
  out.baseColor = vec3<f32>(
    f32((packedRgb >> 16u) & 255u) / 255.0,
    f32((packedRgb >> 8u) & 255u) / 255.0,
    f32(packedRgb & 255u) / 255.0
  );
  return out;
}
`;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 构建角色专用的保守膨胀蒙皮 Meshlet 资产（强制开启 IS_SKINNED 跳过背面法线锥，防止挥臂裁切闪烁）。
 */
export function buildSkinnedMeshletsFromGeometry(geometryInput, options = {}) {
  return buildMeshletsFromGeometry(geometryInput, {
    ...options,
    materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
    isSkinned: true,
    animPadMeters: Math.max(0.15, sanitizeFinite(options.animPadMeters, 0.45)),
  });
}

/**
 * 创建千人级群怪/NPC GPU-Driven 蒙皮 Meshlet 控制器（直连 FTCommonTools/anim-texture + 主/阴影双 Pass 复用）。
 */
export function createSkinnedMeshletCrowdController(options = {}) {
  const boneCount = Math.max(1, Math.floor(sanitizeFinite(options.boneCount, 50)));
  const totalFrames = Math.max(1, Math.floor(sanitizeFinite(options.totalFrames, 120)));
  const defaultAnimPadMeters = Math.max(0.1, sanitizeFinite(options.defaultAnimPadMeters, 0.45));

  const bufferPool = createGpuDrivenSceneBufferPool();
  const crowdAnimById = new Map();

  function registerCharacterArchetype(archetypeId, geometryOrMeshletAsset, buildOptions = {}) {
    const asset =
      geometryOrMeshletAsset && geometryOrMeshletAsset.descriptorWords
        ? geometryOrMeshletAsset
        : buildSkinnedMeshletsFromGeometry(geometryOrMeshletAsset, {
            ...buildOptions,
            animPadMeters: buildOptions.animPadMeters ?? defaultAnimPadMeters,
          });
    return bufferPool.registerAsset(archetypeId, asset);
  }

  function addAgent(spec) {
    const id = String(spec.agentId || spec.instanceId || '').trim();
    if (!id) throw new Error('addAgent 需要非空 agentId');
    const animPad = Math.max(0.1, sanitizeFinite(spec.animPadMeters, defaultAnimPadMeters));

    const inst = bufferPool.addInstance({
      instanceId: id,
      assetId: spec.archetypeId || spec.assetId,
      cellKey: spec.cellKey || null,
      worldMatrix:
        spec.worldMatrix || composeTrsMat4(spec.position, spec.rotationY ?? 0, spec.scale ?? 1),
      materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
      flags: MESHLET_FLAGS.IS_SKINNED,
      animPadMeters: animPad,
      colorRgb: spec.colorRgb || [0.76, 0.42, 0.34],
      visible: spec.visible !== false,
    });

    const animRec = {
      agentId: id,
      clipStartFrame: Math.max(0, sanitizeFinite(spec.clipStartFrame, 0)),
      clipFrameCount: Math.max(1, sanitizeFinite(spec.clipFrameCount, Math.min(30, totalFrames))),
      frameRateFps: Math.max(1, sanitizeFinite(spec.frameRateFps, 30)),
      phaseSeconds: Math.max(0, sanitizeFinite(spec.phaseSeconds, 0)),
      frameA: 0,
      frameB: 0,
      blendWeight: 0,
      animPadMeters: animPad,
    };
    crowdAnimById.set(id, animRec);
    return { instance: inst, animState: animRec };
  }

  function removeAgent(agentId) {
    crowdAnimById.delete(agentId);
    return bufferPool.removeInstance(agentId);
  }

  function setActiveCells(cellKeysIterable) {
    bufferPool.setActiveCells(cellKeysIterable);
  }

  function applyOriginShift(deltaX, deltaZ) {
    bufferPool.applyOriginShift(deltaX, deltaZ);
  }

  /**
   * 批量推进全体群怪骨骼动画帧（每只角色仅写 16B，零 CPU 骨骼矩阵乘法！）。
   */
  function updateAnimations(deltaSeconds) {
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    const packed = bufferPool.packGpuBuffers();
    const animBuffer = new Float32Array(Math.max(1, packed.instanceCount) * CROWD_ANIM_STATE_FLOATS);

    for (let i = 0; i < packed.instances.length; i += 1) {
      const id = packed.instances[i].instanceId;
      const rec = crowdAnimById.get(id);
      if (!rec) continue;
      rec.phaseSeconds += dt;
      const localFrameFloat = (rec.phaseSeconds * rec.frameRateFps) % rec.clipFrameCount;
      const f0 = Math.floor(localFrameFloat);
      const f1 = (f0 + 1) % rec.clipFrameCount;
      rec.frameA = Math.min(totalFrames - 1, rec.clipStartFrame + f0);
      rec.frameB = Math.min(totalFrames - 1, rec.clipStartFrame + f1);
      rec.blendWeight = localFrameFloat - f0;

      const base = i * CROWD_ANIM_STATE_FLOATS;
      animBuffer[base + 0] = rec.frameA;
      animBuffer[base + 1] = rec.frameB;
      animBuffer[base + 2] = rec.blendWeight;
      animBuffer[base + 3] = rec.animPadMeters;
    }

    return {
      agentCount: packed.instances.length,
      animStateBuffer: animBuffer,
      boneTextureSpec: {
        width: boneCount * 3,
        height: totalFrames,
        boneCount,
        totalFrames,
      },
    };
  }

  /**
   * 同一套群怪 Meshlet 缓冲同时驱动「主相机渲染」与可选「太阳光阴影 Pass」各自 1 次 drawIndirect！
   */
  function cullMainAndShadowPasses(mainCameraState, optionsPass = {}) {
    const packed = bufferPool.packGpuBuffers();
    const hiZPyramid = optionsPass.hiZPyramid || null;

    // 主相机剔除（动态蒙皮自动跳过背面法线锥，支持可选 Hi-Z 墙后遮挡剔除）
    const mainCull = cullMeshletWorkListCpuReference(packed, mainCameraState, {
      enableFrustumCulling: true,
      enableBackfaceConeCulling: false, // 群怪蒙皮强制禁用背面法线锥防误剔
    });

    let hiZOccludedCount = 0;
    const opaqueMain = mainCull.visibleByBucket[MATERIAL_BUCKETS.OPAQUE_PBR];
    let finalMainVisibleData = opaqueMain.data;
    let finalMainVisibleCount = opaqueMain.visibleCount;

    if (hiZPyramid && hiZPyramid.getHasValidDepth() && opaqueMain.visibleCount > 0) {
      const surviving = [];
      const instF = packed.instanceDescriptorFloats;
      const mletF = packed.meshletDescriptorFloats;
      const vp = mainCameraState.viewProjectionMatrix;
      const zeroToOne = Boolean(mainCameraState.isZeroToOneDepth);

      for (let i = 0; i < opaqueMain.visibleCount; i += 1) {
        const instIdx = opaqueMain.data[i * 2];
        const mletIdx = opaqueMain.data[i * 2 + 1];
        const iBase = instIdx * 24;
        const mBase = mletIdx * 12;
        const lx = mletF[mBase + 0], ly = mletF[mBase + 1], lz = mletF[mBase + 2];
        const wx = instF[iBase + 0] * lx + instF[iBase + 4] * ly + instF[iBase + 8] * lz + instF[iBase + 12];
        const wy = instF[iBase + 1] * lx + instF[iBase + 5] * ly + instF[iBase + 9] * lz + instF[iBase + 13];
        const wz = instF[iBase + 2] * lx + instF[iBase + 6] * ly + instF[iBase + 10] * lz + instF[iBase + 14];
        const wr = mletF[mBase + 3] * instF[iBase + 20] + instF[iBase + 21];

        const occ = hiZPyramid.testSphereOccluded({ x: wx, y: wy, z: wz }, wr, vp, zeroToOne);
        if (occ.occluded) {
          hiZOccludedCount += 1;
        } else {
          surviving.push(instIdx, mletIdx);
        }
      }
      finalMainVisibleCount = surviving.length / 2;
      finalMainVisibleData = new Uint32Array(surviving);
    }

    const mainIndirectArgs = new Uint32Array([
      MESHLET_FIXED_INDEX_COUNT,
      finalMainVisibleCount,
      0,
      0,
    ]);

    // 太阳光正交阴影 Pass 复用同一份缓冲执行独立视锥剔除（1 次 drawIndirect）
    let shadowPass = null;
    if (optionsPass.sunShadowCameraState) {
      const shadowFrustum =
        optionsPass.sunShadowCameraState.frustumPlanes ||
        extractFrustumPlanesFromMatrix(
          optionsPass.sunShadowCameraState.viewProjectionMatrix,
          Boolean(optionsPass.sunShadowCameraState.isZeroToOneDepth)
        );
      const shadowCull = cullMeshletWorkListCpuReference(
        packed,
        {
          position: optionsPass.sunShadowCameraState.position || { x: 0, y: 100, z: 0 },
          frustumPlanes: shadowFrustum,
        },
        {
          enableFrustumCulling: true,
          enableBackfaceConeCulling: false,
        }
      );
      const shadowVisible = shadowCull.visibleByBucket[MATERIAL_BUCKETS.OPAQUE_PBR];
      shadowPass = {
        visibleCount: shadowVisible.visibleCount,
        visibleData: shadowVisible.data,
        indirectArgs: new Uint32Array([MESHLET_FIXED_INDEX_COUNT, shadowVisible.visibleCount, 0, 0]),
        drawCalls: shadowVisible.visibleCount > 0 ? 1 : 0,
      };
    }

    return {
      packedPool: packed,
      mainPass: {
        visibleCount: finalMainVisibleCount,
        visibleData: finalMainVisibleData,
        indirectArgs: mainIndirectArgs,
        drawCalls: finalMainVisibleCount > 0 ? 1 : 0,
        hiZOccludedCount,
      },
      shadowPass,
      stats: {
        totalAgents: packed.instanceCount,
        activeAgents: packed.activeInstanceCount,
        totalActiveMeshlets: mainCull.stats.totalActiveWorkItems,
        mainVisibleMeshlets: finalMainVisibleCount,
        mainHiZOccludedMeshlets: hiZOccludedCount,
        shadowVisibleMeshlets: shadowPass ? shadowPass.visibleCount : 0,
        totalIndirectDrawCalls:
          (finalMainVisibleCount > 0 ? 1 : 0) + (shadowPass && shadowPass.visibleCount > 0 ? 1 : 0),
      },
    };
  }

  function dispose() {
    crowdAnimById.clear();
    bufferPool.clear();
  }

  return {
    bufferPool,
    boneCount,
    totalFrames,
    registerCharacterArchetype,
    addAgent,
    removeAgent,
    setActiveCells,
    applyOriginShift,
    updateAnimations,
    cullMainAndShadowPasses,
    dispose,
  };
}

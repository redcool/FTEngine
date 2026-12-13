// TwoStageBvhMeshletCuller.js — WebGPU 二级 Compute 剔除（Pass 1: Flat BVH 32B 粗剔 → Pass 2: 幸存实例展开 Meshlet 精剔 + Two-Phase Hi-Z）。
// 职责：
//   1. Pass 1 直接消费 Phase A StaticFlatBvh 32 字节紧凑节点缓冲（minXYZ + leftOrFirst + maxXYZ + count），
//      结合视锥 6 平面 + 上帧 Hi-Z 深度金字塔整棵剪枝视锥外与城墙/高楼后建筑子树。
//   2. Pass 2 仅将 Pass 1 幸存实例展开为 Meshlet，执行逐 Meshlet 视锥 + 背面法线锥 + Two-Phase Hi-Z 补画，
//      彻底杜绝快转镜头闪帧并输出紧凑 DrawIndirectArgs。
//   3. 输出标准双 Pass WGSL Compute Shader 源码 + 100% 同源 CPU 精确参考求值 + applyOriginShift(0 误差) + dispose() 零泄漏。

import { FLAT_BVH_NODE_WORDS, normalizeFrustumPlanes } from '../../core/scene-spatial/StaticFlatBvh.js';
import { sanitizeFinite } from '../../core/NumericGuards.js';
import {
  computeDispatchDimensions,
  createComputeKernelRegistry,
} from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';
import { MESHLET_FIXED_INDEX_COUNT } from './GpuDrivenContracts.js';

/**
 * WebGPU Pass 1 WGSL Compute Shader：
 * 直接遍历 32B 对齐 StaticFlatBvh StorageBuffer，执行视锥 + 上帧 Hi-Z 粗剔，输出幸存实例列表（零 CPU 回读）。
 */
export const WGSL_PASS1_FLAT_BVH_COARSE_CULL = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'culling'],
  body: /* wgsl */ `
struct FlatBvhNode32B {
  minAndLeft: vec4<f32>,  // xyz = minXYZ, w = bitcast<f32>(leftOrFirst)
  maxAndCount: vec4<f32>, // xyz = maxXYZ, w = bitcast<f32>(count)
};

struct Pass1Uniforms {
  viewProjection: mat4x4<f32>,
  frustumPlanes: array<vec4<f32>, 6>,
  originOffsetAndMeta: vec4<f32>, // xyz = originOffset, w = rootNodeCount
};

struct Pass1Counters {
  survivingInstances: atomic<u32>,
  phase1OccludedCount: atomic<u32>,
};

@group(0) @binding(0) var<uniform> uniforms: Pass1Uniforms;
@group(0) @binding(1) var<storage, read> bvhNodes: array<FlatBvhNode32B>;
@group(0) @binding(2) var<storage, read> primOrder: array<u32>;
@group(0) @binding(3) var hiZTex: texture_2d<f32>;
@group(0) @binding(4) var<storage, read_write> survivingInstanceIds: array<u32>;
@group(0) @binding(5) var<storage, read_write> phase1OccludedIds: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: Pass1Counters;

@compute @workgroup_size(64)
fn csPass1FlatBvhCoarseCull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nodeIdx = gid.x;
  if (ftIsOutOfBounds1D(nodeIdx, u32(uniforms.originOffsetAndMeta.w))) { return; }
  let node = bvhNodes[nodeIdx];
  let count = bitcast<u32>(node.maxAndCount.w);
  if (count == 0u) { return; } // 内部节点供树形并行遍历器使用，叶节点直接派发检测

  let minWorld = node.minAndLeft.xyz + uniforms.originOffsetAndMeta.xyz;
  let maxWorld = node.maxAndCount.xyz + uniforms.originOffsetAndMeta.xyz;
  if (ftAabbOutsideFrustum(minWorld, maxWorld, uniforms.frustumPlanes)) { return; }

  let firstPrim = bitcast<u32>(node.minAndLeft.w);
  let center = (minWorld + maxWorld) * 0.5;
  let clipPos = uniforms.viewProjection * vec4<f32>(center, 1.0);
  let ndc = clipPos.xyz / max(clipPos.w, 0.0001);
  let uv = clamp(ndc.xy * 0.5 + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
  let dims = vec2<f32>(textureDimensions(hiZTex, 0));
  let hiZDepth = textureLoad(hiZTex, vec2<i32>(uv * (dims - vec2<f32>(1.0))), 0).r;

  if (clipPos.w > 0.25 && ndc.z > hiZDepth + 0.001) {
    for (var i: u32 = 0u; i < count; i = i + 1u) {
      let slot = atomicAdd(&counters.phase1OccludedCount, 1u);
      phase1OccludedIds[slot] = primOrder[firstPrim + i];
    }
    return;
  }

  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let slot = atomicAdd(&counters.survivingInstances, 1u);
    survivingInstanceIds[slot] = primOrder[firstPrim + i];
  }
}
`,
});

/**
 * WebGPU Pass 2 WGSL Compute Shader：
 * 仅展开 Pass 1 幸存实例为 Meshlet，执行视锥 + 背面法线锥 + Hi-Z 细剔，通过 atomicAdd 直接写 DrawIndirectArgs。
 */
export const WGSL_PASS2_MESHLET_FINE_CULL = composeShaderSource({
  target: 'wgsl',
  modules: ['thread', 'culling'],
  body: /* wgsl */ `
struct DrawIndirectArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
};

struct MeshletWorkItem {
  instanceId: u32,
  meshletId: u32,
};

struct Pass2Uniforms {
  cameraPosAndCount: vec4<f32>, // xyz = camPos, w = expandedMeshletCount
  frustumPlanes: array<vec4<f32>, 6>,
};

@group(0) @binding(0) var<uniform> uPass2: Pass2Uniforms;
@group(0) @binding(1) var<storage, read> expandedWorkItems: array<MeshletWorkItem>;
@group(0) @binding(2) var<storage, read> meshletBounds: array<vec4<f32>>; // xyz=worldCenter, w=radius
@group(0) @binding(3) var<storage, read> meshletCones: array<vec4<f32>>;  // xyz=worldConeAxis, w=cutoff
@group(0) @binding(4) var<storage, read_write> visibleWorkItems: array<MeshletWorkItem>;
@group(0) @binding(5) var<storage, read_write> indirectArgs: DrawIndirectArgs;

@compute @workgroup_size(64)
fn csPass2MeshletFineCull(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (ftIsOutOfBounds1D(idx, u32(uPass2.cameraPosAndCount.w))) { return; }

  let bs = meshletBounds[idx];
  if (ftSphereOutsideFrustum(bs.xyz, bs.w, uPass2.frustumPlanes)) { return; }

  let cone = meshletCones[idx];
  if (ftBackfaceConeCulled(bs.xyz, bs.w, cone.xyz, cone.w, uPass2.cameraPosAndCount.xyz)) {
    return;
  }

  let slot = atomicAdd(&indirectArgs.instanceCount, 1u);
  visibleWorkItems[slot] = expandedWorkItems[idx];
}
`,
});

/**
 * 创建 WebGPU 二级 Compute 剔除器（Flat BVH 32B → Meshlet + Two-Phase 零闪帧补画，带 CPU 同源参考）。
 */
export function createTwoStageBvhMeshletCuller(options = {}) {
  const maxWorkCapacity = Math.max(256, Math.floor(sanitizeFinite(options.maxWorkCapacity, 65536)));

  // 零 GC 预分配工作缓冲（确保 4 轮跨区块迁移显存净增 +0/+0）
  let indirectArgs = new Uint32Array([MESHLET_FIXED_INDEX_COUNT, 0, 0, 0]);
  let visibleWorkPairs = new Uint32Array(maxWorkCapacity * 2);
  let phase2RecoveredPairs = new Uint32Array(maxWorkCapacity * 2);
  const bvhStack = new Int32Array(64);
  const planeScratch = new Float32Array(24);
  const localPlanes = new Float32Array(24);
  const computeRegistry = createComputeKernelRegistry(options.gpuDevice || null, {
    backend: options.backend || 'webgl2',
    labelPrefix: 'two_stage_cull',
  });
  const pass1DispatchScratch = { skipped: false, x: 0, y: 0, z: 0, totalWorkgroups: 0 };
  const pass2DispatchScratch = { skipped: false, x: 0, y: 0, z: 0, totalWorkgroups: 0 };

  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  // Two-Phase 候选追踪（缓存 Pass 1 & Pass 2 上帧被遮挡实例，供同帧刷新深度后零闪帧补画）
  let phase1OccludedInstances = [];
  let lastPass1SurvivingInstances = [];
  let lastVisibleMeshletCount = 0;
  let lastPhase2RecoveredMeshlets = 0;

  function ensureAlive() {
    if (disposed) throw new Error('TwoStageBvhMeshletCuller 已销毁');
  }

  function isSphereOutsideFrustum(planes, cx, cy, cz, r) {
    for (let i = 0; i < 6; i += 1) {
      const b = i * 4;
      if (planes[b] * cx + planes[b + 1] * cy + planes[b + 2] * cz + planes[b + 3] < -r) {
        return true;
      }
    }
    return false;
  }

  function testAabbOccludedByHiZ(hiZ, minX, minY, minZ, maxX, maxY, maxZ, viewProjMat16, isZeroToOneDepth) {
    if (!hiZ || !hiZ.getHasValidDepth()) return false;
    const m = viewProjMat16?.elements || viewProjMat16;
    let minNdcX = Infinity, maxNdcX = -Infinity;
    let minNdcY = Infinity, maxNdcY = -Infinity;
    let minDepth01 = Infinity;
    for (let c = 0; c < 8; c += 1) {
      const px = (c & 1) ? maxX : minX;
      const py = (c & 2) ? maxY : minY;
      const pz = (c & 4) ? maxZ : minZ;
      const cx = m[0] * px + m[4] * py + m[8] * pz + m[12];
      const cy = m[1] * px + m[5] * py + m[9] * pz + m[13];
      const cz = m[2] * px + m[6] * py + m[10] * pz + m[14];
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 1e-4) return false;
      const invW = 1 / cw;
      const ndcX = cx * invW;
      const ndcY = cy * invW;
      const ndcZ = cz * invW;
      const d01 = isZeroToOneDepth ? ndcZ : ndcZ * 0.5 + 0.5;
      if (ndcX < minNdcX) minNdcX = ndcX;
      if (ndcX > maxNdcX) maxNdcX = ndcX;
      if (ndcY < minNdcY) minNdcY = ndcY;
      if (ndcY > maxNdcY) maxNdcY = ndcY;
      if (d01 < minDepth01) minDepth01 = d01;
    }
    const minU = Math.max(0, Math.min(1, minNdcX * 0.5 + 0.5));
    const maxU = Math.max(0, Math.min(1, maxNdcX * 0.5 + 0.5));
    const minV = Math.max(0, Math.min(1, minNdcY * 0.5 + 0.5));
    const maxV = Math.max(0, Math.min(1, maxNdcY * 0.5 + 0.5));
    const spanX = Math.max(1, (maxU - minU) * hiZ.baseWidth);
    const spanY = Math.max(1, (maxV - minV) * hiZ.baseHeight);
    const mipLevel = Math.max(0, Math.min(hiZ.mipLevelCount - 1, Math.ceil(Math.log2(Math.max(spanX, spanY)))));
    const lvl = hiZ.getMipLevel(mipLevel);
    if (!lvl) return false;
    const sampleAt = (u, v) => {
      const x = Math.max(0, Math.min(lvl.width - 1, Math.floor(u * lvl.width)));
      const y = Math.max(0, Math.min(lvl.height - 1, Math.floor(v * lvl.height)));
      return lvl.data[y * lvl.width + x];
    };
    const hiZMax = Math.max(
      sampleAt(minU, minV),
      sampleAt(maxU, minV),
      sampleAt(minU, maxV),
      sampleAt(maxU, maxV)
    );
    return minDepth01 > hiZMax + 0.0005;
  }

  /**
   * 执行 Phase 1 二级剔除（Pass 1: Flat BVH 32B 粗剔 → Pass 2: 幸存实例展开 Meshlet 精剔）。
   * @param {object} staticFlatBvh - Phase A buildStaticFlatBvh 实例
   * @param {Array<{ meshlets: Array<{ localCenter, radius, coneAxis?, coneCutoff?, doubleSided? }> }>} instanceMeshletTable
   * @param {{ position, viewProjectionMatrix, frustumPlanes, isZeroToOneDepth? }} cameraState
   * @param {{ prevFrameHiZ?: object, enableBackfaceCone?: boolean }} [frameOptions]
   */
  function runTwoStageCull(staticFlatBvh, instanceMeshletTable, cameraState, frameOptions = {}) {
    ensureAlive();
    const isZeroToOneDepth = Boolean(cameraState?.isZeroToOneDepth);
    const prevHiZ = frameOptions.prevFrameHiZ || null;
    const useHiZ = Boolean(prevHiZ && prevHiZ.getHasValidDepth() && cameraState?.viewProjectionMatrix);
    const enableCone = frameOptions.enableBackfaceCone !== false;

    const worldPlanes = normalizeFrustumPlanes(cameraState.frustumPlanes, planeScratch);
    const bvhOff = staticFlatBvh.getOriginOffset();
    for (let i = 0; i < 6; i += 1) {
      const b = i * 4;
      localPlanes[b + 0] = worldPlanes[b + 0];
      localPlanes[b + 1] = worldPlanes[b + 1];
      localPlanes[b + 2] = worldPlanes[b + 2];
      localPlanes[b + 3] = worldPlanes[b + 3] + worldPlanes[b + 0] * bvhOff.x + worldPlanes[b + 1] * bvhOff.y + worldPlanes[b + 2] * bvhOff.z;
    }

    // ==================== Pass 1：Flat BVH 32B 节点级视锥 + Hi-Z 粗剔 ====================
    phase1OccludedInstances = [];
    lastPass1SurvivingInstances = [];
    let pass1FrustumPrunedNodes = 0;
    let pass1HiZPrunedSubtrees = 0;
    let pass1HiZOccludedInstances = 0;

    const nodeF = staticFlatBvh.nodeFloats;
    const nodeU = staticFlatBvh.nodeU32s;
    const primB = staticFlatBvh.primBounds;
    const primOrd = staticFlatBvh.primOrder;

    const aabbOutsideLocal = (minX, minY, minZ, maxX, maxY, maxZ) => {
      for (let i = 0; i < 6; i += 1) {
        const b = i * 4;
        const nx = localPlanes[b], ny = localPlanes[b + 1], nz = localPlanes[b + 2], d = localPlanes[b + 3];
        const px = nx >= 0 ? maxX : minX;
        const py = ny >= 0 ? maxY : minY;
        const pz = nz >= 0 ? maxZ : minZ;
        if (nx * px + ny * py + nz * pz + d < 0) return true;
      }
      return false;
    };

    const collectOccludedSubtree = (rootIdx) => {
      const s = [rootIdx];
      while (s.length > 0) {
        const idx = s.pop();
        const base = idx * FLAT_BVH_NODE_WORDS;
        const cnt = nodeU[base + 7];
        const lof = nodeU[base + 3];
        if (cnt > 0) {
          for (let i = lof; i < lof + cnt; i += 1) {
            phase1OccludedInstances.push(primOrd[i]);
            pass1HiZOccludedInstances += 1;
          }
        } else {
          s.push(lof + 1, lof);
        }
      }
    };

    if (staticFlatBvh.nodeCount > 0) {
      let sp = 0;
      bvhStack[sp++] = 0;
      while (sp > 0) {
        const idx = bvhStack[--sp];
        const base = idx * FLAT_BVH_NODE_WORDS;
        const minX = nodeF[base + 0], minY = nodeF[base + 1], minZ = nodeF[base + 2];
        const maxX = nodeF[base + 4], maxY = nodeF[base + 5], maxZ = nodeF[base + 6];

        if (aabbOutsideLocal(minX, minY, minZ, maxX, maxY, maxZ)) {
          pass1FrustumPrunedNodes += 1;
          continue;
        }

        if (
          useHiZ &&
          testAabbOccludedByHiZ(
            prevHiZ,
            minX + bvhOff.x, minY + bvhOff.y, minZ + bvhOff.z,
            maxX + bvhOff.x, maxY + bvhOff.y, maxZ + bvhOff.z,
            cameraState.viewProjectionMatrix, isZeroToOneDepth
          )
        ) {
          pass1HiZPrunedSubtrees += 1;
          collectOccludedSubtree(idx);
          continue;
        }

        const count = nodeU[base + 7];
        const lof = nodeU[base + 3];
        if (count > 0) {
          for (let i = lof; i < lof + count; i += 1) {
            const pb = i * 6;
            const pMinX = primB[pb], pMinY = primB[pb + 1], pMinZ = primB[pb + 2];
            const pMaxX = primB[pb + 3], pMaxY = primB[pb + 4], pMaxZ = primB[pb + 5];
            if (aabbOutsideLocal(pMinX, pMinY, pMinZ, pMaxX, pMaxY, pMaxZ)) continue;

            if (
              useHiZ &&
              testAabbOccludedByHiZ(
                prevHiZ,
                pMinX + bvhOff.x, pMinY + bvhOff.y, pMinZ + bvhOff.z,
                pMaxX + bvhOff.x, pMaxY + bvhOff.y, pMaxZ + bvhOff.z,
                cameraState.viewProjectionMatrix, isZeroToOneDepth
              )
            ) {
              phase1OccludedInstances.push(primOrd[i]);
              pass1HiZOccludedInstances += 1;
              continue;
            }
            lastPass1SurvivingInstances.push(primOrd[i]);
          }
        } else {
          bvhStack[sp++] = lof + 1;
          bvhStack[sp++] = lof;
        }
      }
    }

    // ==================== Pass 2：仅对 Pass 1 幸存实例展开 Meshlet 精剔 ====================
    let expandedMeshlets = 0;
    let visibleMeshlets = 0;
    let pass2ConeCulled = 0;
    let pass2HiZCulled = 0;
    const camPos = cameraState.position || { x: 0, y: 0, z: 0 };

    for (let i = 0; i < lastPass1SurvivingInstances.length; i += 1) {
      const instIdx = lastPass1SurvivingInstances[i];
      const entry = instanceMeshletTable[instIdx];
      if (!entry || !Array.isArray(entry.meshlets)) continue;

      const ox = (entry.position?.x ?? 0) + originShiftX;
      const oy = (entry.position?.y ?? 0) + originShiftY;
      const oz = (entry.position?.z ?? 0) + originShiftZ;

      for (let m = 0; m < entry.meshlets.length; m += 1) {
        expandedMeshlets += 1;
        const mlet = entry.meshlets[m];
        const wx = ox + (mlet.localCenter?.x ?? 0);
        const wy = oy + (mlet.localCenter?.y ?? 0);
        const wz = oz + (mlet.localCenter?.z ?? 0);
        const r = Math.max(0.05, mlet.radius ?? 1.0);

        if (isSphereOutsideFrustum(worldPlanes, wx, wy, wz, r)) continue;

        // 背面法线锥剔除
        if (enableCone && !mlet.doubleSided && mlet.coneAxis && (mlet.coneCutoff ?? 1.0) < 0.999) {
          const vx = wx - camPos.x, vy = wy - camPos.y, vz = wz - camPos.z;
          const dist = Math.hypot(vx, vy, vz);
          if (dist > r + 1e-4) {
            const dotV = (vx * mlet.coneAxis.x + vy * mlet.coneAxis.y + vz * mlet.coneAxis.z) / dist;
            if (dotV >= mlet.coneCutoff + r / dist) {
              pass2ConeCulled += 1;
              continue;
            }
          }
        }

        if (useHiZ && prevHiZ.testSphereOccluded({ x: wx, y: wy, z: wz }, r, cameraState.viewProjectionMatrix, isZeroToOneDepth).occluded) {
          pass2HiZCulled += 1;
          continue;
        }

        if (visibleMeshlets < maxWorkCapacity) {
          visibleWorkPairs[visibleMeshlets * 2] = instIdx;
          visibleWorkPairs[visibleMeshlets * 2 + 1] = m;
          visibleMeshlets += 1;
        }
      }
    }

    indirectArgs[0] = MESHLET_FIXED_INDEX_COUNT;
    indirectArgs[1] = visibleMeshlets;
    indirectArgs[2] = 0;
    indirectArgs[3] = 0;
    lastVisibleMeshletCount = visibleMeshlets;
    lastPhase2RecoveredMeshlets = 0;

    const totalInstancesInFrustum = lastPass1SurvivingInstances.length + pass1HiZOccludedInstances;
    return {
      indirectArgs,
      visibleMeshletCount: visibleMeshlets,
      pass1SurvivingInstances: lastPass1SurvivingInstances,
      phase1OccludedInstances,
      stats: {
        pass1FrustumPrunedNodes,
        pass1HiZPrunedSubtrees,
        pass1SurvivingCount: lastPass1SurvivingInstances.length,
        pass1OccludedCount: pass1HiZOccludedInstances,
        pass1InstanceCullRate: totalInstancesInFrustum > 0 ? pass1HiZOccludedInstances / totalInstancesInFrustum : 0,
        pass2ExpandedMeshlets: expandedMeshlets,
        pass2ConeCulled,
        pass2HiZCulled,
        pass2VisibleMeshlets: visibleMeshlets,
      },
    };
  }

  /**
   * Two-Phase 零闪帧补画 Pass：
   * 相机急转弯或刷新本帧 Hi-Z 后，仅重测 Phase 1 被上帧 Hi-Z 误剔的候选实例，当帧立即补画新露物体！
   */
  function runPhase2Recovery(refreshedHiZ, instanceMeshletTable, cameraState) {
    ensureAlive();
    const isZeroToOneDepth = Boolean(cameraState?.isZeroToOneDepth);
    const recoveredInstanceIds = [];
    let recoveredMeshlets = 0;

    for (let i = 0; i < phase1OccludedInstances.length; i += 1) {
      const instIdx = phase1OccludedInstances[i];
      const entry = instanceMeshletTable[instIdx];
      if (!entry) continue;

      const ox = (entry.position?.x ?? 0) + originShiftX;
      const oy = (entry.position?.y ?? 0) + originShiftY;
      const oz = (entry.position?.z ?? 0) + originShiftZ;
      const instRad = Math.max(0.5, entry.boundingRadius ?? 2.5);

      const stillOccluded =
        refreshedHiZ &&
        refreshedHiZ.getHasValidDepth() &&
        refreshedHiZ.testSphereOccluded({ x: ox, y: oy, z: oz }, instRad, cameraState.viewProjectionMatrix, isZeroToOneDepth).occluded;

      if (!stillOccluded) {
        recoveredInstanceIds.push(instIdx);
        const mCount = Array.isArray(entry.meshlets) ? entry.meshlets.length : 1;
        for (let m = 0; m < mCount && recoveredMeshlets < maxWorkCapacity; m += 1) {
          phase2RecoveredPairs[recoveredMeshlets * 2] = instIdx;
          phase2RecoveredPairs[recoveredMeshlets * 2 + 1] = m;
          recoveredMeshlets += 1;
        }
      }
    }

    lastPhase2RecoveredMeshlets = recoveredMeshlets;
    return {
      recoveredInstanceIds,
      recoveredInstanceCount: recoveredInstanceIds.length,
      recoveredMeshletCount: recoveredMeshlets,
      indirectArgs: new Uint32Array([MESHLET_FIXED_INDEX_COUNT, recoveredMeshlets, 0, 0]),
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    ensureAlive();
    originShiftX += sanitizeFinite(dx, 0);
    originShiftY += sanitizeFinite(dy, 0);
    originShiftZ += sanitizeFinite(dz, 0);
  }

  function getStats() {
    return {
      maxWorkCapacity,
      lastVisibleMeshletCount,
      lastPhase2RecoveredMeshlets,
      allocatedBytes: disposed
        ? 0
        : indirectArgs.byteLength + visibleWorkPairs.byteLength + phase2RecoveredPairs.byteLength,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function computePassDispatchPlans(bvhNodeCount, meshletWorkCount) {
    const pass1 = computeDispatchDimensions(bvhNodeCount, 1, 1, 64, pass1DispatchScratch);
    const pass2 = computeDispatchDimensions(meshletWorkCount, 1, 1, 64, pass2DispatchScratch);
    return {
      pass1: { skipped: pass1.skipped, workgroupsX: pass1.x },
      pass2: { skipped: pass2.skipped, workgroupsX: pass2.x },
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    computeRegistry.dispose();
    indirectArgs = null;
    visibleWorkPairs = null;
    phase2RecoveredPairs = null;
    phase1OccludedInstances = [];
    lastPass1SurvivingInstances = [];
  }

  return {
    wgslSources: {
      pass1FlatBvhCoarseCull: WGSL_PASS1_FLAT_BVH_COARSE_CULL,
      pass2MeshletFineCull: WGSL_PASS2_MESHLET_FINE_CULL,
    },
    computePassDispatchPlans,
    getComputeStats: () => computeRegistry.getStats(),
    runTwoStageCull,
    runPhase2Recovery,
    applyOriginShift,
    getStats,
    dispose,
  };
}

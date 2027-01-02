// VirtualMeshShadowPassWgsl.js — VirtualMesh GPU-Driven 阴影视锥/动静位掩码裁剪与深度光栅顶点 WGSL（L0 · 决策 #192 拆瘦自 VirtualMeshPbrResolveWgsl · <=160L）。
// 独立于 Resolve 延迟着色器，确保 CSM 与 Shadow Atlas 共享唯一 0-discard 阴影深度光栅源。

import { WGSL_VM_SKINNING_HELPER } from './VmWgslCommon.js';

/** 1. GPU-Driven 阴影视锥+粗 DAG 裁剪（支持动静位掩码 shadowMobilityFilter：0=ALL, 1=STATIC, 2=DYNAMIC）。 */
export const WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE = /* wgsl */ `
struct VmShadowCullUniforms {
  lightViewProj : mat4x4<f32>,
  frustumPlanes : array<vec4<f32>, 6>,
  camPosAndShadowTau : vec4<f32>, // xyz = mainCamPos, w = shadowErrorTexels
  projAndCounts : vec4<f32>,      // x = orthoTexelsPerMeter, y = nearP, z = maxDraws, w = cascadeIdx + shadowMobilityFilter * 16 (0=ALL,1=STATIC,2=DYNAMIC)
};
struct VmClusterMeta {
  boundSphere : vec4<f32>, coneAndCutoff : vec4<f32>, lodErrors : vec4<f32>,
  geomRange : vec4<u32>, selfLodSphere : vec4<f32>, parentLodSphere : vec4<f32>,
};
struct VmGpuPageEntry { slotBaseVertex : u32, slotFirstIndex : u32, activeMinLod : u32, missingChildPage : u32, };
struct VmInstanceTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct VmTaskTile { instanceId : u32, clusterStart : u32, clusterCount : u32, _pad : u32, };
struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmIndirectDrawArgs { vertexCount : u32, instanceCount : atomic<u32>, firstVertex : u32, firstInstance : u32, };

struct VmDispatchCountRead { wgX : u32, wgY : u32, wgZ : u32, count : u32, };
@group(0) @binding(0) var<uniform> uSc : VmShadowCullUniforms;
@group(0) @binding(1) var<storage, read> clusters : array<VmClusterMeta>;
@group(0) @binding(2) var<storage, read> instances : array<VmInstanceTrs>;
@group(0) @binding(3) var<storage, read> taskTiles : array<VmTaskTile>;
@group(0) @binding(4) var<storage, read_write> shadowDraws : array<VmPairItem>;
@group(0) @binding(5) var<storage, read_write> shadowIndirect : VmIndirectDrawArgs;
@group(0) @binding(6) var<storage, read> pageTable : array<VmGpuPageEntry>;
@group(0) @binding(7) var<storage, read> tileDispRead : VmDispatchCountRead;

fn smRotQuat(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn smEvalOrthoErr(wErr : f32, texelsPerMeter : f32) -> f32 {
  if (wErr <= 0.0) { return 0.0; }
  if (wErr >= 1.0e20) { return 1.0e30; }
  return wErr * texelsPerMeter;
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(workgroup_id) wgId : vec3<u32>, @builtin(num_workgroups) numWg : vec3<u32>, @builtin(local_invocation_id) lid : vec3<u32>) {
  let totalTiles = min(tileDispRead.count, arrayLength(&taskTiles));
  let tau = uSc.camPosAndShadowTau.w;
  let tpm = uSc.projAndCounts.x;
  let maxD = u32(uSc.projAndCounts.z);
  let shadowMobilityFilter = (u32(max(0.0, uSc.projAndCounts.w)) >> 4u) & 3u;
  let pCnt = arrayLength(&pageTable);

  for (var tileIdx : u32 = wgId.x; tileIdx < totalTiles; tileIdx = tileIdx + max(1u, numWg.x)) {
    let tile = taskTiles[tileIdx];
    let inst = instances[tile.instanceId];
    let isDynamicInst = (inst.idsAndFlags.z & 8u) != 0u || inst.scaleAndAnim.w >= 0.0;
    if ((shadowMobilityFilter == 1u && isDynamicInst) || (shadowMobilityFilter == 2u && !isDynamicInst)) { continue; }
    let s = max(inst.posAndScale.w, 0.0001);
    for (var k : u32 = 0u; k < 4u; k = k + 1u) {
      let localIdx = lid.x + k * 64u;
      if (localIdx >= tile.clusterCount) { break; }
      let cid = tile.clusterStart + localIdx;
      let clu = clusters[cid];
      let pEntry = pageTable[min(u32(max(0.0, round(clu.lodErrors.z))), pCnt - 1u)];
      let cluLod = clu.geomRange.w & 0xffffu;
      if (pEntry.slotBaseVertex == 0xffffffffu || cluLod < pEntry.activeMinLod) { continue; }
      let selfErr = smEvalOrthoErr(clu.lodErrors.x * s, tpm);
      let parErr = smEvalOrthoErr(clu.lodErrors.y * s, tpm);
      if (parErr <= tau || (selfErr > tau && cluLod > pEntry.activeMinLod)) { continue; }
      let wc = inst.posAndScale.xyz + smRotQuat(clu.boundSphere.xyz * inst.scaleAndAnim.xyz, inst.quat);
      let dynPad = select(1.0, 1.35, inst.scaleAndAnim.w >= 0.0 || (inst.idsAndFlags.z & 4u) != 0u);
      let wr = clu.boundSphere.w * s * dynPad;
      var culled : bool = false;
      for (var p : u32 = 0u; p < 6u; p = p + 1u) {
        let pl = uSc.frustumPlanes[p];
        if (dot(pl.xyz, wc) + pl.w < -wr) { culled = true; break; }
      }
      if (culled) { continue; }
      let slot = atomicAdd(&shadowIndirect.instanceCount, 1u);
      if (slot < maxD) { shadowDraws[slot] = VmPairItem(tile.instanceId, cid); }
    }
  }
}
`;

/** 2. 极薄零片元 CSM / Shadow Atlas 深度顶点着色器（同时支持正交/透视与点光双抛物面 360° 投影）。 */
export const WGSL_VIRTUAL_MESH_SHADOW_VERT = /* wgsl */ `
struct VmShadowCam { lightViewProj : mat4x4<f32>, timeAndPad : vec4<f32>, };
struct VmClusterMeta {
  boundSphere : vec4<f32>, coneAndCutoff : vec4<f32>, lodErrors : vec4<f32>,
  geomRange : vec4<u32>, selfLodSphere : vec4<f32>, parentLodSphere : vec4<f32>,
};
struct VmGpuPageEntry { slotBaseVertex : u32, slotFirstIndex : u32, activeMinLod : u32, missingChildPage : u32, };
struct VmInstanceTrs { posAndScale : vec4<f32>, quat : vec4<f32>, scaleAndAnim : vec4<f32>, idsAndFlags : vec4<u32>, };
struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmPackedVertex { posAndU : vec4<f32>, normAndV : vec4<f32>, extraAttr : vec4<u32>, };

@group(0) @binding(0) var<uniform> uCam : VmShadowCam;
@group(0) @binding(1) var<storage, read> clusters : array<VmClusterMeta>;
@group(0) @binding(2) var<storage, read> instances : array<VmInstanceTrs>;
@group(0) @binding(3) var<storage, read> shadowDraws : array<VmPairItem>;
@group(0) @binding(4) var<storage, read> vertices : array<VmPackedVertex>;
@group(0) @binding(5) var<storage, read> indices : array<u32>;
@group(0) @binding(6) var<storage, read> pageTable : array<VmGpuPageEntry>;
@group(0) @binding(7) var boneTex : texture_2d<f32>;

fn svRotQuat(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
${WGSL_VM_SKINNING_HELPER}

@vertex
fn main(@builtin(vertex_index) vid : u32, @builtin(instance_index) drawIdx : u32) -> @builtin(position) vec4<f32> {
  if (drawIdx >= arrayLength(&shadowDraws)) { return vec4<f32>(0.0, 0.0, 2.0, 1.0); }
  let draw = shadowDraws[drawIdx];
  let clu = clusters[draw.clusterId];
  let pEntry = pageTable[min(u32(max(0.0, round(clu.lodErrors.z))), arrayLength(&pageTable) - 1u)];
  if (vid >= clu.geomRange.y || pEntry.slotBaseVertex == 0xffffffffu) { return vec4<f32>(0.0, 0.0, 2.0, 1.0); }
  let v = vertices[pEntry.slotBaseVertex + clu.geomRange.z + indices[pEntry.slotFirstIndex + clu.geomRange.x + vid]];
  let inst = instances[draw.instanceId];
  let skP = vmSkinPosNorm(v.posAndU.xyz, v.normAndV.xyz, v.extraAttr, inst.scaleAndAnim.w, boneTex)[0];
  let pAnim = vmApplyWpoWind(skP, inst.posAndScale.xyz, inst.idsAndFlags.z, uCam.timeAndPad.x);
  let wp = inst.posAndScale.xyz + svRotQuat(pAnim * inst.scaleAndAnim.xyz, inst.quat);
  if (uCam.timeAndPad.y > 0.5) {
    let pL = (uCam.lightViewProj * vec4<f32>(wp, 1.0)).xyz;
    let dist = max(length(pL), 1e-5);
    let d = pL / dist;
    let denom = max(0.35, 1.0 + d.z);
    let nearP = max(uCam.timeAndPad.z, 0.05);
    let farP = max(uCam.timeAndPad.w, nearP + 0.5);
    let zLin = (dist - nearP) / (farP - nearP);
    let clipZ = select(zLin, 1.2 + (-0.22 - d.z) * 2.0, d.z < -0.22);
    return vec4<f32>((d.x / denom) * 0.88, (d.y / denom) * 0.88, clipZ, 1.0);
  }
  var clip = uCam.lightViewProj * vec4<f32>(wp, 1.0);
  clip.z = clip.z * 0.5 + clip.w * 0.5;
  return clip;
}
`;

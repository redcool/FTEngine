// VmWgslCommon.js — VirtualMesh 全管线 WGSL 单一真源（SSOT：共享结构体、Named 字节偏移常量、Hi-Z 遮挡查询、LOD 单调误差、Reversed-Z 与单调感知 Debug 配色，<=270L）。
// 彻底消灭 6 处 WGSL 结构体/公式复制粘贴，任一数学契约修复 1 处自动同步全部 GPU Pass！

/** 统一间接参数与反馈缓冲命名偏移表（零魔数硬编码，全 Pass 共享唯一布局定义）。 */
export const CHUNK_META_STRIDE_BYTES = 32; // boundSphere(4*f32) + instStart(u32) + instCount(u32) + seed(u32) + flags(u32)
export const VM_INSTANCE_STRIDE_BYTES = 64; // 4 × vec4: posAndScale + quat + scaleAndAnim + idsAndFlags
export const VM_INSTANCE_STRIDE_F32 = 16;
export const VM_INSTANCE_FLAG_SKINNED = 1;
export const VM_INSTANCE_FLAG_ALPHA_TEST = 2;
export const VM_INSTANCE_FLAG_WIND_SWAY = 4;
export const VM_INSTANCE_FLAG_DYNAMIC = 8; // bit 3：动态实体标志（CSM 真动静双层阴影过滤分流）
export const VM_SHADOW_MOBILITY_FILTER = Object.freeze({ ALL: 0, STATIC_ONLY: 1, DYNAMIC_ONLY: 2 });
export const VM_FB_OFFSET = Object.freeze({
  PHASE1_DRAW: 0,
  PHASE2_DISPATCH: 16,
  SW_DISPATCH: 32,
  IMPOSTOR_DRAW: 48,
  TELEMETRY_BASE: 64,
  TASK_TILE_COUNT: 108,
  HEADER_BYTES: 128,
  STREAMING_FEEDBACK: 128,
});

/** 将任意实例对象（兼容旧 rotY/标量 scale 与新 3D quaternion/euler/非均匀 scale/animRow）打包为 64B VmInstanceTrs。 */
export function packVmInstanceTrsInto(it, meshId, defaultMatId, outF32, outU32, slotIdx) {
  const o = slotIdx * VM_INSTANCE_STRIDE_F32;
  const px = Number(it.x ?? it.position?.[0]) || 0;
  const py = Number(it.y ?? it.position?.[1]) || 0;
  const pz = Number(it.z ?? it.position?.[2]) || 0;
  let sx = 1, sy = 1, sz = 1;
  if (Array.isArray(it.scale) || ArrayBuffer.isView(it.scale)) {
    sx = Number(it.scale[0]) || 1; sy = Number(it.scale[1]) || 1; sz = Number(it.scale[2]) || 1;
  } else if (typeof it.scale === 'number' && Number.isFinite(it.scale)) {
    sx = sy = sz = it.scale;
  }
  const boundScale = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
  let qx = 0, qy = 0, qz = 0, qw = 1;
  if (it.quaternion && it.quaternion.length >= 4) {
    qx = Number(it.quaternion[0]) || 0; qy = Number(it.quaternion[1]) || 0;
    qz = Number(it.quaternion[2]) || 0; qw = it.quaternion[3] != null ? Number(it.quaternion[3]) : 1;
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= ql; qy /= ql; qz /= ql; qw /= ql;
  } else if (it.rotation && it.rotation.length >= 3) {
    // XYZ Euler -> unit quaternion
    const hx = (Number(it.rotation[0]) || 0) * 0.5;
    const hy = (Number(it.rotation[1]) || 0) * 0.5;
    const hz = (Number(it.rotation[2]) || 0) * 0.5;
    const cx = Math.cos(hx), sxr = Math.sin(hx), cy = Math.cos(hy), syr = Math.sin(hy), cz = Math.cos(hz), szr = Math.sin(hz);
    qx = sxr * cy * cz + cx * syr * szr;
    qy = cx * syr * cz - sxr * cy * szr;
    qz = cx * cy * szr + sxr * syr * cz;
    qw = cx * cy * cz - sxr * syr * szr;
  } else {
    const ry = Number(it.rotY ?? it.rotationY) || 0;
    if (ry !== 0) { qy = Math.sin(ry * 0.5); qw = Math.cos(ry * 0.5); }
  }
  const animRow = typeof it.animRow === 'number' && Number.isFinite(it.animRow) ? it.animRow : -1.0;
  const matId = it.materialId != null ? Math.max(0, Math.trunc(Number(it.materialId))) : defaultMatId;
  const rawFlags = Number(it.flags) || 0;
  const wantsDynamic = it.isDynamic === true || it.isStatic === false || (rawFlags & VM_INSTANCE_FLAG_DYNAMIC) !== 0;
  const dynamicFlag = it.isStatic === true && it.isDynamic !== true ? 0 : (wantsDynamic ? VM_INSTANCE_FLAG_DYNAMIC : 0);
  const baseFlags = (animRow >= 0 ? VM_INSTANCE_FLAG_SKINNED : 0) | (it.alphaTest ? VM_INSTANCE_FLAG_ALPHA_TEST : 0) | (it.windSway ? VM_INSTANCE_FLAG_WIND_SWAY : 0) | dynamicFlag | (rawFlags & ~15);
  const flags = it.layer != null
    ? ((baseFlags & ~(31 << 8)) | ((Math.max(0, Math.min(31, Math.trunc(Number(it.layer) || 0))) & 31) << 8))
    : baseFlags;
  outF32[o] = px; outF32[o + 1] = py; outF32[o + 2] = pz; outF32[o + 3] = boundScale;
  outF32[o + 4] = qx; outF32[o + 5] = qy; outF32[o + 6] = qz; outF32[o + 7] = qw;
  outF32[o + 8] = sx; outF32[o + 9] = sy; outF32[o + 10] = sz; outF32[o + 11] = animRow;
  outU32[o + 12] = meshId >>> 0; outU32[o + 13] = matId >>> 0; outU32[o + 14] = flags >>> 0; outU32[o + 15] = (Number(it.userId) || 0) >>> 0;
}

export const WGSL_VM_CULL_UNIFORMS_STRUCT = /* wgsl */ `
struct VmCullUniforms {
  viewProj : mat4x4<f32>,
  prevViewProj : mat4x4<f32>,
  cameraPosAndProjScale : vec4<f32>,
  errorAndCounts : vec4<f32>,
  frustumPlanes : array<vec4<f32>, 6>,
  hiZParams : vec4<f32>,
  extraParams : vec4<f32>,
  cullingMaskAndPad : vec4<u32>,
};
`;

export const WGSL_VM_CORE_DATA_STRUCTS = /* wgsl */ `
struct VmMeshMeta {
  rootSphere : vec4<f32>,
  clusterRange : vec4<u32>,
};
struct VmClusterMeta {
  boundSphere : vec4<f32>,
  coneAndCutoff : vec4<f32>,
  lodErrors : vec4<f32>,
  geomRange : vec4<u32>,
  selfLodSphere : vec4<f32>,
  parentLodSphere : vec4<f32>,
};
struct VmGpuPageEntry {
  slotBaseVertex : u32,
  slotFirstIndex : u32,
  activeMinLod : u32,
  missingChildPage : u32,
};
struct VmInstanceTrs {
  posAndScale  : vec4<f32>, // xyz = world pos, w = boundScale (<= 0 disabled)
  quat         : vec4<f32>, // xyzw = unit quaternion (0,0,0,1 = identity)
  scaleAndAnim : vec4<f32>, // xyz = non-uniform scale (sx,sy,sz), w = animRow (< 0 static, >= 0 boneTex row)
  idsAndFlags  : vec4<u32>, // x = meshId, y = materialId, z = flags, w = userId
};
fn vmRotQuat(v : vec3<f32>, q : vec4<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn vmTransformPoint(localP : vec3<f32>, inst : VmInstanceTrs) -> vec3<f32> {
  return inst.posAndScale.xyz + vmRotQuat(localP * inst.scaleAndAnim.xyz, inst.quat);
}
fn vmTransformNormal(localN : vec3<f32>, inst : VmInstanceTrs) -> vec3<f32> {
  let invS = vec3<f32>(1.0) / max(abs(inst.scaleAndAnim.xyz), vec3<f32>(0.0001));
  let sgn = sign(select(vec3<f32>(1.0), inst.scaleAndAnim.xyz, abs(inst.scaleAndAnim.xyz) > vec3<f32>(0.0001)));
  return normalize(vmRotQuat(localN * invS * sgn, inst.quat));
}
fn vmEvalLodGroupErrPx(lodSphere : vec4<f32>, rawErr : f32, inst : VmInstanceTrs, camPos : vec3<f32>, projScale : f32, nearPlane : f32, isOrtho : bool) -> f32 {
  if (rawErr <= 0.0) { return 0.0; }
  if (rawErr >= 1.0e20) { return 1.0e30; }
  let scale3 = max(abs(inst.scaleAndAnim.xyz), vec3<f32>(0.0001));
  let center = vmTransformPoint(lodSphere.xyz, inst);
  let toCam = camPos - center;
  let rawDist = max(length(toCam), 0.0001);
  let dirL = abs(vmRotQuat(toCam / rawDist, vec4<f32>(-inst.quat.xyz, inst.quat.w)));
  let effS = dot(dirL, scale3) / max(dirL.x + dirL.y + dirL.z, 1e-4);
  if (isOrtho) { return rawErr * effS * projScale; }
  let effDist = max(nearPlane, rawDist - lodSphere.w * effS);
  let qStep = max(0.02, effDist * 0.015);
  let qDist = max(nearPlane, floor(effDist / qStep + 0.5) * qStep);
  return (rawErr * effS * projScale) / qDist;
}
struct VmTaskTile { instanceId : u32, clusterStart : u32, clusterCount : u32, _pad : u32, };
struct VmPairItem { instanceId : u32, clusterId : u32, };
struct VmIndirectDrawArgs { vertexCount : u32, instanceCount : atomic<u32>, firstVertex : u32, firstInstance : u32, };
struct VmDispatchCounter { workgroupsX : atomic<u32>, workgroupsY : u32, workgroupsZ : u32, count : atomic<u32>, };
struct VmDispatchRead {
  drawVertexCount : u32, drawInstanceCount : u32, drawFirstVertex : u32, drawFirstInstance : u32,
  workgroupsX : u32, workgroupsY : u32, workgroupsZ : u32, count : u32,
};
`;

export const WGSL_VM_FEEDBACK_STRUCT = /* wgsl */ `
struct VmCullFeedbackBuf {
  drawVertexCount : u32, drawInstanceCount : atomic<u32>, drawFirstVertex : u32, drawFirstInstance : u32,
  occlWgX : atomic<u32>, occlWgY : u32, occlWgZ : u32, occlCount : atomic<u32>,
  swWgX : atomic<u32>, swWgY : u32, swWgZ : u32, swCount : atomic<u32>,
  impVertexCount : u32, impInstanceCount : atomic<u32>, impFirstVertex : u32, impFirstInstance : u32,
  inFrustumInsts : atomic<u32>, renderedHwTris : atomic<u32>, renderedSwTris : atomic<u32>, visibleChunks : atomic<u32>,
  nearDynAlloc : atomic<u32>, midDynAlloc : atomic<u32>, instSurviving : atomic<u32>, instHiZCulled : atomic<u32>,
  dagTestedClusters : atomic<u32>, overflowFlags : atomic<u32>, instTileCount : atomic<u32>, taskTileCount : atomic<u32>,
  nonPriSwAlloc : atomic<u32>, nonPriHwAlloc : atomic<u32>, _r2 : u32, _r3 : u32,
  streamingFeedback : array<atomic<u32>>,
};
`;

export const WGSL_VM_MATH_AND_HIZ_FUNCS = /* wgsl */ `
fn vmEvalProjErrPx(worldErr : f32, dist : f32, radius : f32, projScale : f32, nearPlane : f32) -> f32 {
  if (worldErr <= 0.0) { return 0.0; }
  if (worldErr >= 1.0e20) { return 1.0e30; }
  return (worldErr * projScale) / max(nearPlane, dist - radius);
}
fn vmEvalProjErrPxEx(worldErr : f32, dist : f32, radius : f32, projScale : f32, nearPlane : f32, isOrtho : bool) -> f32 {
  if (worldErr <= 0.0) { return 0.0; }
  if (worldErr >= 1.0e20) { return 1.0e30; }
  if (isOrtho) { return worldErr * projScale; }
  return (worldErr * projScale) / max(nearPlane, dist - radius);
}
fn vmTestSphereHiZOccluded(worldCenter : vec3<f32>, worldRadius : f32, vp : mat4x4<f32>, hiZTex : texture_2d<f32>, hiZParams : vec4<f32>) -> bool {
  if (hiZParams.x <= 0.0) { return false; }
  var minU : f32 = 1e6; var maxU : f32 = -1e6;
  var minV : f32 = 1e6; var maxV : f32 = -1e6;
  var maxD : f32 = 0.0;
  for (var mask : u32 = 0u; mask < 8u; mask = mask + 1u) {
    let sx = select(-1.0, 1.0, (mask & 1u) != 0u);
    let sy = select(-1.0, 1.0, (mask & 2u) != 0u);
    let sz = select(-1.0, 1.0, (mask & 4u) != 0u);
    let wp = worldCenter + vec3<f32>(sx, sy, sz) * worldRadius;
    let clip = vp * vec4<f32>(wp, 1.0);
    if (clip.w <= 0.05) { return false; }
    let invW = 1.0 / clip.w;
    let u = clip.x * invW * 0.5 + 0.5;
    let v = 0.5 - clip.y * invW * 0.5;
    let dRev = clamp((clip.w - clip.z) * 0.5 * invW, 0.0, 1.0);
    if (dRev >= 1.0) { return false; }
    minU = min(minU, u); maxU = max(maxU, u);
    minV = min(minV, v); maxV = max(maxV, v);
    maxD = max(maxD, dRev);
  }
  if (minU < 0.0 || maxU > 1.0 || minV < 0.0 || maxV > 1.0) { return false; }
  let spanPx = max(1.0, max((maxU - minU) * hiZParams.x, (maxV - minV) * hiZParams.y));
  let mip = min(u32(hiZParams.z), u32(ceil(log2(spanPx))));
  let mipW = max(1u, u32(hiZParams.x) >> mip); let mipH = max(1u, u32(hiZParams.y) >> mip);
  let x0 = min(mipW - 1u, u32(minU * f32(mipW))); let x1 = min(mipW - 1u, u32(maxU * f32(mipW)));
  let y0 = min(mipH - 1u, u32(minV * f32(mipH))); let y1 = min(mipH - 1u, u32(maxV * f32(mipH)));
  let d00 = textureLoad(hiZTex, vec2<i32>(i32(x0), i32(y0)), i32(mip)).r;
  let d10 = textureLoad(hiZTex, vec2<i32>(i32(x1), i32(y0)), i32(mip)).r;
  let d01 = textureLoad(hiZTex, vec2<i32>(i32(x0), i32(y1)), i32(mip)).r;
  let d11 = textureLoad(hiZTex, vec2<i32>(i32(x1), i32(y1)), i32(mip)).r;
  return maxD < min(min(d00, d10), min(d01, d11)) * 0.9985;
}
`;

export const WGSL_VM_SKINNING_HELPER = /* wgsl */ `
fn vmSkinPosNorm(localP : vec3<f32>, localN : vec3<f32>, extraAttr : vec4<u32>, animRowF : f32, boneTex : texture_2d<f32>) -> array<vec3<f32>, 2> {
  if (animRowF < 0.0 || (extraAttr.w & 256u) == 0u) {
    return array<vec3<f32>, 2>(localP, localN);
  }
  let dims = textureDimensions(boneTex);
  let maxBones = max(1u, dims.x / 3u);
  let row = i32(clamp(u32(round(animRowF)), 0u, max(1u, dims.y) - 1u));
  let bIdx = extraAttr.y;
  let bWgt = extraAttr.z;
  var accP = vec3<f32>(0.0);
  var accN = vec3<f32>(0.0);
  var wSum : f32 = 0.0;
  for (var k : u32 = 0u; k < 4u; k = k + 1u) {
    let wByte = (bWgt >> (k * 8u)) & 255u;
    if (wByte == 0u) { continue; }
    let w = f32(wByte) * (1.0 / 255.0);
    let bi = min((bIdx >> (k * 8u)) & 255u, maxBones - 1u);
    let col = i32(bi * 3u);
    let r0 = textureLoad(boneTex, vec2<i32>(col, row), 0);
    let r1 = textureLoad(boneTex, vec2<i32>(col + 1, row), 0);
    let r2 = textureLoad(boneTex, vec2<i32>(col + 2, row), 0);
    let p4 = vec4<f32>(localP, 1.0);
    accP += vec3<f32>(dot(r0, p4), dot(r1, p4), dot(r2, p4)) * w;
    accN += vec3<f32>(dot(r0.xyz, localN), dot(r1.xyz, localN), dot(r2.xyz, localN)) * w;
    wSum += w;
  }
  if (wSum < 0.01) { return array<vec3<f32>, 2>(localP, localN); }
  let invW = 1.0 / wSum;
  let nLen = length(accN);
  let nOut = select(localN, accN / max(nLen, 1e-6), nLen > 1e-5);
  return array<vec3<f32>, 2>(accP * invW, nOut);
}
fn vmApplyWpoWind(localP : vec3<f32>, worldBase : vec3<f32>, flags : u32, timeSec : f32) -> vec3<f32> {
  if ((flags & 4u) == 0u) { return localP; }
  let h = max(0.0, localP.y);
  let bend = h * h * 0.035;
  let ph = timeSec * 2.2 + worldBase.x * 0.37 + worldBase.z * 0.29 + localP.y * 0.9;
  let gust = sin(ph) + 0.35 * sin(ph * 2.3 + 1.1);
  return localP + vec3<f32>(gust * bend, 0.0, cos(ph * 0.85) * bend * 0.65);
}
`;

export const WGSL_VM_DEBUG_PALETTES = /* wgsl */ `
fn vmLodRgb(lod : u32) -> vec3<f32> {
  if (lod == 0u) { return vec3<f32>(0.12, 0.88, 0.44); } // L0 · 翠绿（最高精近景）
  if (lod == 1u) { return vec3<f32>(0.58, 0.90, 0.18); } // L1 · 黄绿
  if (lod == 2u) { return vec3<f32>(0.98, 0.80, 0.14); } // L2 · 金黄
  if (lod == 3u) { return vec3<f32>(0.98, 0.44, 0.14); } // L3 · 橙红
  if (lod == 4u) { return vec3<f32>(0.88, 0.20, 0.62); } // L4 · 品红
  return vec3<f32>(0.44, 0.20, 0.84);                    // L5+ · 深紫（远景粗阶）
}
fn vmMatIdRgb(mid : u32) -> vec3<f32> {
  let k = mid % 10u;
  if (k == 0u) { return vec3<f32>(0.045, 0.225, 0.915); }
  if (k == 1u) { return vec3<f32>(0.915, 0.340, 0.004); }
  if (k == 2u) { return vec3<f32>(0.006, 0.490, 0.220); }
  if (k == 3u) { return vec3<f32>(0.865, 0.058, 0.058); }
  if (k == 4u) { return vec3<f32>(0.390, 0.090, 0.925); }
  if (k == 5u) { return vec3<f32>(0.950, 0.170, 0.010); }
  if (k == 6u) { return vec3<f32>(0.004, 0.470, 0.660); }
  if (k == 7u) { return vec3<f32>(0.840, 0.068, 0.320); }
  if (k == 8u) { return vec3<f32>(0.240, 0.780, 0.040); }
  return vec3<f32>(0.940, 0.720, 0.040);
}
`;

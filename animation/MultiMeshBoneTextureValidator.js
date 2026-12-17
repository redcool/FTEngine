// MultiMeshBoneTextureValidator.js — GPU AnimTexture 多子网格骨骼名称/逆矩阵/局部变换校验与对齐核（FTEngine v0.6.1.0 · 决策 #84 B3 · <= 250L）。
// 根治多子网格 SkinnedMesh 共用首子网格 VAT 时，因骨骼顺序/局部节点变换/bindMatrix/boneInverses 失配导致的跑步与 360° 翻滚顶点拉扯错位。

import {
  FLOATS_PER_BONE,
  createBoneTextureAtlas,
  writeColumnMajorMatrixToAtlas,
  multiplyColumnMajorMatrix4,
} from '@ft/common/anim-texture/index.js';

export const normalizeBoneNameForPairing = (rawName) => String(rawName || '').trim().replace(/^mixamorig[:_]/i, '').toLowerCase();

function getMatElems(mat) {
  if (!mat) return null;
  if (mat.elements?.length >= 16) return mat.elements;
  if ((ArrayBuffer.isView(mat) || Array.isArray(mat)) && mat.length >= 16) return mat;
  return null;
}

function identityMat4(out = new Float32Array(16)) {
  out.fill(0); out[0] = 1; out[5] = 1; out[10] = 1; out[15] = 1;
  return out;
}

function maxMatDiff(a, b) {
  if (!a || !b) return Infinity;
  let d = 0;
  for (let i = 0; i < 16; i += 1) { const v = Math.abs(a[i] - b[i]); if (v > d) d = v; }
  return d;
}

/** 通用 4x4 列主序矩阵求逆（兼容含旋转/缩放/平移的任意可逆仿射与绑定矩阵）。 */
export function invertColumnMajorMatrix4(m, out = new Float32Array(16)) {
  const m00 = m[0], m01 = m[4], m02 = m[8], m03 = m[12], m10 = m[1], m11 = m[5], m12 = m[9], m13 = m[13];
  const m20 = m[2], m21 = m[6], m22 = m[10], m23 = m[14], m30 = m[3], m31 = m[7], m32 = m[11], m33 = m[15];
  const b00 = m00 * m11 - m10 * m01, b01 = m00 * m21 - m20 * m01, b02 = m00 * m31 - m30 * m01;
  const b03 = m10 * m21 - m20 * m11, b04 = m10 * m31 - m30 * m11, b05 = m20 * m31 - m30 * m21;
  const b06 = m02 * m13 - m12 * m03, b07 = m02 * m23 - m22 * m03, b08 = m02 * m33 - m32 * m03;
  const b09 = m12 * m23 - m22 * m13, b10 = m12 * m33 - m32 * m13, b11 = m22 * m33 - m32 * m23;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return identityMat4(out);
  const inv = 1 / det;
  out[0] = (m11 * b11 - m21 * b10 + m31 * b09) * inv; out[1] = (m20 * b10 - m10 * b11 - m30 * b09) * inv;
  out[2] = (m13 * b05 - m23 * b04 + m33 * b03) * inv; out[3] = (m22 * b04 - m12 * b05 - m32 * b03) * inv;
  out[4] = (m21 * b08 - m01 * b11 - m31 * b07) * inv; out[5] = (m00 * b11 - m20 * b08 + m30 * b07) * inv;
  out[6] = (m23 * b02 - m03 * b05 - m33 * b01) * inv; out[7] = (m02 * b05 - m22 * b02 + m32 * b01) * inv;
  out[8] = (m01 * b10 - m11 * b08 + m31 * b06) * inv; out[9] = (m10 * b08 - m00 * b10 - m30 * b06) * inv;
  out[10] = (m03 * b04 - m13 * b02 + m33 * b00) * inv; out[11] = (m12 * b02 - m02 * b04 - m32 * b00) * inv;
  out[12] = (m11 * b07 - m01 * b09 - m21 * b06) * inv; out[13] = (m00 * b09 - m10 * b07 + m20 * b06) * inv;
  out[14] = (m13 * b01 - m03 * b03 - m23 * b00) * inv; out[15] = (m02 * b03 - m12 * b01 + m22 * b00) * inv;
  return out;
}

/** 按骨骼名称（严禁盲信下标）校验并构造子网格到主 VAT 图集的骨骼重映射表与 bindMatrix 差分校正矩阵。 */
export function validateAndBuildBoneRemap({ atlasBoneNames, subMesh, primaryBindMatrix = null, primaryBoneInverses = null, tolerance = 1e-3 } = {}) {
  const names = Array.isArray(atlasBoneNames) ? atlasBoneNames : [];
  const exactMap = new Map();
  const normMap = new Map();
  for (let i = 0; i < names.length; i += 1) {
    exactMap.set(names[i], i);
    const nk = normalizeBoneNameForPairing(names[i]);
    if (!normMap.has(nk)) normMap.set(nk, i);
  }

  const subBones = subMesh?.skeleton?.bones || [];
  const subInverses = subMesh?.skeleton?.boneInverses || [];
  const remapTable = new Int32Array(subBones.length);
  const missingBoneNames = [];
  let remapRequired = false, boneInverseMismatchCount = 0, maxBoneInverseDiff = 0;

  for (let j = 0; j < subBones.length; j += 1) {
    const bName = subBones[j]?.name || `bone_${j}`;
    let targetIdx = exactMap.has(bName) ? exactMap.get(bName) : normMap.get(normalizeBoneNameForPairing(bName));
    if (targetIdx === undefined) { targetIdx = -1; missingBoneNames.push(bName); }
    remapTable[j] = targetIdx;
    if (targetIdx !== j) remapRequired = true;
    if (targetIdx >= 0 && Array.isArray(primaryBoneInverses) && primaryBoneInverses[targetIdx] && subInverses[j]) {
      const diff = maxMatDiff(getMatElems(primaryBoneInverses[targetIdx]), getMatElems(subInverses[j]));
      if (diff > maxBoneInverseDiff) maxBoneInverseDiff = diff;
      if (diff > tolerance) boneInverseMismatchCount += 1;
    }
  }

  const pBind = getMatElems(primaryBindMatrix) || identityMat4();
  const sBind = getMatElems(subMesh?.bindMatrix) || getMatElems(subMesh?.matrixWorld) || identityMat4();
  const bindDeltaElements = new Float32Array(16);
  multiplyColumnMajorMatrix4(invertColumnMajorMatrix4(pBind, new Float32Array(16)), sBind, bindDeltaElements);
  const bindMatrixDiffMax = maxMatDiff(bindDeltaElements, identityMat4());
  const bindDeltaRequired = bindMatrixDiffMax > tolerance;
  return {
    valid: missingBoneNames.length === 0,
    subMeshName: String(subMesh?.name || 'UnnamedSubMesh'),
    subBoneCount: subBones.length,
    atlasBoneCount: names.length,
    remapTable, remapRequired, bindDeltaRequired, bindDeltaElements, bindMatrixDiffMax,
    boneInverseMismatchCount, maxBoneInverseDiff, missingBoneNames,
    requiresDedicatedAtlas: missingBoneNames.length > 0 || boneInverseMismatchCount > 0,
  };
}

/** 按骨骼名称重映射子网格 skinIndex，并将 bindMatrix/局部节点差异精确烘焙入顶点坐标与法线。 */
export function alignSubMeshGeometryToBoneAtlas(subMesh, atlas, {
  primarySkinnedMesh = null, primaryBindMatrix = null, primaryBoneInverses = null, cloneGeometry = true, tolerance = 1e-3,
} = {}) {
  if (!subMesh?.geometry) throw new Error('[MultiMeshBoneTextureValidator] subMesh 缺少 geometry');
  const report = validateAndBuildBoneRemap({
    atlasBoneNames: atlas?.boneNames || [], subMesh,
    primaryBindMatrix: primaryBindMatrix || primarySkinnedMesh?.bindMatrix || null,
    primaryBoneInverses: primaryBoneInverses || primarySkinnedMesh?.skeleton?.boneInverses || null,
    tolerance,
  });

  const geo = cloneGeometry && typeof subMesh.geometry.clone === 'function' ? subMesh.geometry.clone() : subMesh.geometry;
  const skinIdxAttr = geo.attributes?.skinIndex;
  let remappedVertexRefs = 0;

  if (skinIdxAttr && report.remapRequired) {
    const arr = skinIdxAttr.array;
    const nextArr = new arr.constructor(arr.length);
    const remap = report.remapTable;
    for (let i = 0; i < arr.length; i += 1) {
      const oldIdx = Math.trunc(arr[i]);
      const mapped = oldIdx >= 0 && oldIdx < remap.length && remap[oldIdx] >= 0 ? remap[oldIdx] : 0;
      nextArr[i] = mapped;
      if (mapped !== oldIdx) remappedVertexRefs += 1;
    }
    skinIdxAttr.array = nextArr;
    skinIdxAttr.needsUpdate = true;
  }

  if (report.bindDeltaRequired) {
    const d = report.bindDeltaElements;
    const posAttr = geo.attributes?.position;
    if (posAttr?.array) {
      const p = posAttr.array;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i], y = p[i + 1], z = p[i + 2];
        p[i] = d[0] * x + d[4] * y + d[8] * z + d[12];
        p[i + 1] = d[1] * x + d[5] * y + d[9] * z + d[13];
        p[i + 2] = d[2] * x + d[6] * y + d[10] * z + d[14];
      }
      posAttr.needsUpdate = true;
    }
    const normAttr = geo.attributes?.normal;
    if (normAttr?.array) {
      const invD = invertColumnMajorMatrix4(d, new Float32Array(16));
      const n = normAttr.array;
      for (let i = 0; i < n.length; i += 3) {
        const nx = n[i], ny = n[i + 1], nz = n[i + 2];
        const rx = invD[0] * nx + invD[1] * ny + invD[2] * nz;
        const ry = invD[4] * nx + invD[5] * ny + invD[6] * nz;
        const rz = invD[8] * nx + invD[9] * ny + invD[10] * nz;
        const len = Math.hypot(rx, ry, rz) || 1;
        n[i] = rx / len; n[i + 1] = ry / len; n[i + 2] = rz / len;
      }
      normAttr.needsUpdate = true;
    }
  }

  geo.userData = {
    ...(geo.userData || {}),
    ftVatAligned: true, ftVatRemappedRefs: remappedVertexRefs,
    ftVatBindDeltaApplied: report.bindDeltaRequired, ftVatRequiresDedicatedAtlas: report.requiresDedicatedAtlas,
  };
  return { geometry: geo, report, remappedVertexRefs };
}

/** 当子网格拥有独立 boneInverses 时，为其直接烘焙统一根空间专用 VAT 图集。 */
export function bakeUnifiedRootSpaceAtlasForSubMesh({
  boneNames, boneWorldMatricesPerFrame, subBoneInverses, subBindMatrix, rootWorldInversePerFrame, clips, sampleFrameRate = 30, precision = 'float32',
}) {
  const boneCount = boneNames.length;
  const totalFrames = boneWorldMatricesPerFrame.length;
  const floatData = new Float32Array(boneCount * totalFrames * FLOATS_PER_BONE);
  const sBind = getMatElems(subBindMatrix) || identityMat4();
  const tmpA = new Float32Array(16), tmpB = new Float32Array(16), tmpFinal = new Float32Array(16), idMat = identityMat4();
  for (let f = 0; f < totalFrames; f += 1) {
    const rInv = getMatElems(rootWorldInversePerFrame?.[f]) || idMat;
    const frameBones = boneWorldMatricesPerFrame[f];
    for (let b = 0; b < boneCount; b += 1) {
      multiplyColumnMajorMatrix4(rInv, getMatElems(frameBones[b]) || idMat, tmpA);
      multiplyColumnMajorMatrix4(getMatElems(subBoneInverses[b]) || idMat, sBind, tmpB);
      multiplyColumnMajorMatrix4(tmpA, tmpB, tmpFinal);
      writeColumnMajorMatrixToAtlas(floatData, boneCount, f, b, tmpFinal);
    }
  }
  return createBoneTextureAtlas({ boneCount, totalFrames, sampleFrameRate, precision, boneNames, clips, floatData });
}

/** 1:1 复现 GPU VAT 着色器 evaluateClipSkinning 公式（零 GC 写入 out3）。 */
export function evaluateGpuVatVertexInto(atlas, frameIndex, vx, vy, vz, idx0, idx1, idx2, idx3, w0, w1, w2, w3, out3) {
  const f = Math.max(0, Math.min(atlas.totalFrames - 1, Math.trunc(frameIndex)));
  const data = atlas.floatData, bCount = atlas.boneCount;
  const idxs = [idx0, idx1, idx2, idx3], wts = [w0, w1, w2, w3];
  let ox = 0, oy = 0, oz = 0;
  for (let k = 0; k < 4; k += 1) {
    if (wts[k] <= 0) continue;
    const bi = Math.max(0, Math.min(bCount - 1, Math.trunc(idxs[k])));
    const base = (f * bCount + bi) * FLOATS_PER_BONE;
    ox += (data[base] * vx + data[base + 1] * vy + data[base + 2] * vz + data[base + 3]) * wts[k];
    oy += (data[base + 4] * vx + data[base + 5] * vy + data[base + 6] * vz + data[base + 7]) * wts[k];
    oz += (data[base + 8] * vx + data[base + 9] * vy + data[base + 10] * vz + data[base + 11]) * wts[k];
  }
  out3[0] = ox; out3[1] = oy; out3[2] = oz;
  return out3;
}

/** 1:1 复现 Three.js CPU SkinnedMesh 蒙皮公式（输出至 animationRoot 空间）。 */
export function evaluateCpuSkinnedVertexInto({
  boneWorldMatrices, boneInverses, bindMatrix, bindMatrixInverse = null, meshWorldMatrix = null, rootWorldInverse = null,
  vx, vy, vz, idx0, idx1, idx2, idx3, w0, w1, w2, w3,
}, out3) {
  const sBind = getMatElems(bindMatrix) || identityMat4();
  const sBindInv = getMatElems(bindMatrixInverse) || invertColumnMajorMatrix4(sBind, new Float32Array(16));
  const mWorld = getMatElems(meshWorldMatrix) || sBind;
  const rInv = getMatElems(rootWorldInverse) || identityMat4();
  const bx = sBind[0] * vx + sBind[4] * vy + sBind[8] * vz + sBind[12];
  const by = sBind[1] * vx + sBind[5] * vy + sBind[9] * vz + sBind[13];
  const bz = sBind[2] * vx + sBind[6] * vy + sBind[10] * vz + sBind[14];
  const idxs = [idx0, idx1, idx2, idx3], wts = [w0, w1, w2, w3];
  const tmpBone = new Float32Array(16), postMat = new Float32Array(16), rootPost = new Float32Array(16);
  let wx = 0, wy = 0, wz = 0;
  for (let k = 0; k < 4; k += 1) {
    if (wts[k] <= 0) continue;
    const bi = Math.trunc(idxs[k]);
    multiplyColumnMajorMatrix4(getMatElems(boneWorldMatrices[bi]), getMatElems(boneInverses[bi]), tmpBone);
    wx += (tmpBone[0] * bx + tmpBone[4] * by + tmpBone[8] * bz + tmpBone[12]) * wts[k];
    wy += (tmpBone[1] * bx + tmpBone[5] * by + tmpBone[9] * bz + tmpBone[13]) * wts[k];
    wz += (tmpBone[2] * bx + tmpBone[6] * by + tmpBone[10] * bz + tmpBone[14]) * wts[k];
  }
  multiplyColumnMajorMatrix4(mWorld, sBindInv, postMat);
  multiplyColumnMajorMatrix4(rInv, postMat, rootPost);
  out3[0] = rootPost[0] * wx + rootPost[4] * wy + rootPost[8] * wz + rootPost[12];
  out3[1] = rootPost[1] * wx + rootPost[5] * wy + rootPost[9] * wz + rootPost[13];
  out3[2] = rootPost[2] * wx + rootPost[6] * wy + rootPost[10] * wz + rootPost[14];
  return out3;
}

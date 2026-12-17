// GpuVatMultiMeshParity.test.mjs — 决策 #84 Wave 2 B3（FTEngine v0.6.1.0）GPU AnimTexture 多子网格顶点配对硬单测：
//   构造 50 骨人形角色 + 3 组多子网格（含独立局部偏移/旋转/缩放节点、打乱重排骨骼下标、以及独立 boneInverses），
//   对比 Idle / Run / Roll(360° 翻滚) 全程多帧中 GPU VAT 顶点坐标与 Three.js CPU 蒙皮公式的逐顶点误差：
//   1. 未对齐前复现大位移翻滚帧严重拉扯错位 (>0.30m)；
//   2. 经 MultiMeshBoneTextureValidator 对齐后全程所有帧逐顶点误差严格 < 0.015m！

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FLOATS_PER_BONE,
  createBoneTextureAtlas,
  writeColumnMajorMatrixToAtlas,
  multiplyColumnMajorMatrix4,
} from '@ft/common/anim-texture/index.js';
import {
  CharacterAnimationComponent,
  invertColumnMajorMatrix4,
  validateAndBuildBoneRemap,
  alignSubMeshGeometryToBoneAtlas,
  bakeUnifiedRootSpaceAtlasForSubMesh,
  evaluateGpuVatVertexInto,
  evaluateCpuSkinnedVertexInto,
} from '../animation/index.js';

function makeTrsMatrix(tx, ty, tz, rx, ry, rz, sx = 1, sy = 1, sz = 1) {
  const cx = Math.cos(rx), sxr = Math.sin(rx);
  const cy = Math.cos(ry), syr = Math.sin(ry);
  const cz = Math.cos(rz), szr = Math.sin(rz);
  // Rz * Ry * Rx * Scale
  const m = new Float32Array(16);
  const r00 = cz * cy, r01 = cz * syr * sxr - szr * cx, r02 = cz * syr * cx + szr * sxr;
  const r10 = szr * cy, r11 = szr * syr * sxr + cz * cx, r12 = szr * syr * cx - cz * sxr;
  const r20 = -syr, r21 = cy * sxr, r22 = cy * cx;
  m[0] = r00 * sx; m[1] = r10 * sx; m[2] = r20 * sx; m[3] = 0;
  m[4] = r01 * sy; m[5] = r11 * sy; m[6] = r21 * sy; m[7] = 0;
  m[8] = r02 * sz; m[9] = r12 * sz; m[10] = r22 * sz; m[11] = 0;
  m[12] = tx; m[13] = ty; m[14] = tz; m[15] = 1;
  return m;
}

function makeMockGeometry(positions, normals, skinIndices, skinWeights) {
  return {
    attributes: {
      position: { array: new Float32Array(positions), needsUpdate: false },
      normal: { array: new Float32Array(normals), needsUpdate: false },
      skinIndex: { array: new Uint16Array(skinIndices), needsUpdate: false },
      skinWeight: { array: new Float32Array(skinWeights), needsUpdate: false },
    },
    userData: {},
    clone() {
      return makeMockGeometry(
        this.attributes.position.array,
        this.attributes.normal.array,
        this.attributes.skinIndex.array,
        this.attributes.skinWeight.array,
      );
    },
  };
}

/**
 * 构建 50 骨层级骨架（Idle 10 帧 + Run 12 帧 + 360° Roll 14 帧 = 36 帧），输出每帧全部 50 根骨骼世界矩阵。
 */
function build50BoneRigMotion() {
  const BONE_COUNT = 50;
  const boneNames = [];
  const restWorldMats = [];
  const restInverses = [];
  for (let i = 0; i < BONE_COUNT; i += 1) {
    boneNames.push(i === 0 ? 'Hips' : i === 1 ? 'Spine' : i === 2 ? 'Chest' : i === 3 ? 'Head' : `Bone_${String(i).padStart(2, '0')}`);
    const rest = makeTrsMatrix((i % 5 - 2) * 0.08, 0.04 * i, ((i % 3) - 1) * 0.05, 0, 0, 0);
    restWorldMats.push(rest);
    restInverses.push(invertColumnMajorMatrix4(rest, new Float32Array(16)));
  }

  const clips = [
    { name: 'Idle', startFrame: 0, endFrame: 9, durationSeconds: 10 / 30, sampleFrameRate: 30, isLooping: true },
    { name: 'Run', startFrame: 10, endFrame: 21, durationSeconds: 12 / 30, sampleFrameRate: 30, isLooping: true },
    { name: 'Roll', startFrame: 22, endFrame: 35, durationSeconds: 14 / 30, sampleFrameRate: 30, isLooping: false },
  ];
  const totalFrames = 36;
  const boneWorldPerFrame = [];

  for (let f = 0; f < totalFrames; f += 1) {
    const frameMats = [];
    for (let b = 0; b < BONE_COUNT; b += 1) {
      let tx = (b % 5 - 2) * 0.08;
      let ty = 0.04 * b;
      let tz = ((b % 3) - 1) * 0.05;
      let rx = 0, ry = 0, rz = 0;
      if (f < 10) {
        // Idle 轻微呼吸起伏
        const p = (f / 10) * Math.PI * 2;
        ty += Math.sin(p) * 0.03;
        rx = Math.sin(p) * 0.04;
      } else if (f < 22) {
        // Run 大幅摆臂、迈腿与前倾冲刺位移
        const p = ((f - 10) / 12) * Math.PI * 2;
        const limbSign = b % 2 === 0 ? 1 : -1;
        ty += Math.abs(Math.sin(p)) * 0.14;
        tz += Math.sin(p) * 0.38 * limbSign;
        rx = Math.sin(p) * 0.72 * limbSign + 0.22;
        ry = Math.cos(p) * 0.35;
      } else {
        // Roll 完整 360° 翻滚旋转 + 2.4m 前冲弧线
        const t = (f - 22) / 13;
        const rollAngle = t * Math.PI * 2;
        tz += t * 2.4;
        ty = 0.45 + Math.sin(t * Math.PI) * 0.42 + (b * 0.015) * Math.cos(rollAngle);
        rx = rollAngle;
        ry = Math.sin(rollAngle) * 0.45;
        rz = Math.sin(rollAngle * 2) * 0.28;
      }
      frameMats.push(makeTrsMatrix(tx, ty, tz, rx, ry, rz));
    }
    boneWorldPerFrame.push(frameMats);
  }
  return { BONE_COUNT, boneNames, restInverses, clips, totalFrames, boneWorldPerFrame };
}

test('B3-01: 50 骨多子网格角色（重排骨骼下标 + 独立偏移/旋转/缩放 bindMatrix）在 Idle/Run/360° Roll 全程逐顶点误差 < 0.015m', () => {
  const { BONE_COUNT, boneNames, restInverses, clips, totalFrames, boneWorldPerFrame } = build50BoneRigMotion();
  // 模拟常见 glTF/FBX 根节点自带非单位变换与主网格 bindMatrix
  const rootWorld = makeTrsMatrix(0.5, 0.0, -0.3, 0, 0.25, 0, 1, 1, 1);
  const rootWorldInv = invertColumnMajorMatrix4(rootWorld, new Float32Array(16));
  const primaryBind = makeTrsMatrix(0.1, 0.0, 0.05, 0, 0.1, 0, 1, 1, 1);

  // 1) 烘焙主子网格共享 BoneTexture Atlas
  const floatData = new Float32Array(BONE_COUNT * totalFrames * FLOATS_PER_BONE);
  const tmpA = new Float32Array(16), tmpB = new Float32Array(16), tmpFinal = new Float32Array(16);
  for (let f = 0; f < totalFrames; f += 1) {
    for (let b = 0; b < BONE_COUNT; b += 1) {
      multiplyColumnMajorMatrix4(rootWorldInv, boneWorldPerFrame[f][b], tmpA);
      multiplyColumnMajorMatrix4(restInverses[b], primaryBind, tmpB);
      multiplyColumnMajorMatrix4(tmpA, tmpB, tmpFinal);
      writeColumnMajorMatrixToAtlas(floatData, BONE_COUNT, f, b, tmpFinal);
    }
  }
  const primaryAtlas = createBoneTextureAtlas({
    boneCount: BONE_COUNT, totalFrames, sampleFrameRate: 30, precision: 'float32', boneNames, clips, floatData,
  });

  const primaryMesh = {
    name: 'Hero_Body_Primary',
    bindMatrix: { elements: primaryBind },
    skeleton: { bones: boneNames.map((n) => ({ name: n })), boneInverses: restInverses.map((e) => ({ elements: e })) },
  };

  // 2) 构造子网格 B（头盔/肩甲）：骨骼数组完全倒序重排 + 自身带局部偏移、旋转与非均匀缩放 bindMatrix！
  const permB = [];
  for (let i = 0; i < BONE_COUNT; i += 1) permB.push((BONE_COUNT - 1 - i + 7) % BONE_COUNT);
  const subBindB = makeTrsMatrix(0.32, 0.45, -0.18, 0.22, -0.65, 0.14, 1.08, 0.96, 1.04);
  const subInversesB = permB.map((origIdx) => ({ elements: restInverses[origIdx] }));
  const subBonesB = permB.map((origIdx) => ({ name: boneNames[origIdx] }));

  // 构造 24 个测试顶点（双/四骨混合权重，覆盖头部、四肢与躯干）
  const vertCount = 24;
  const posArr = [], normArr = [], idxArr = [], wtArr = [];
  for (let v = 0; v < vertCount; v += 1) {
    posArr.push(((v % 4) - 1.5) * 0.25, 0.2 + (v / vertCount) * 1.4, (((v >> 2) % 3) - 1) * 0.22);
    normArr.push(0, 1, 0);
    const b0 = (v * 3) % BONE_COUNT;
    const b1 = (v * 5 + 11) % BONE_COUNT;
    const b2 = (v * 7 + 23) % BONE_COUNT;
    idxArr.push(b0, b1, b2, 0);
    wtArr.push(0.55, 0.30, 0.15, 0.0);
  }
  const subMeshB = {
    name: 'Hero_ArmorHelmet_SubMeshB',
    bindMatrix: { elements: subBindB },
    matrixWorld: { elements: subBindB },
    skeleton: { bones: subBonesB, boneInverses: subInversesB },
    geometry: makeMockGeometry(posArr, normArr, idxArr, wtArr),
  };

  // 先验证「未对齐前」盲用 primaryAtlas 必然出现严重顶点错位 (>0.30m)
  const outGpu = new Float32Array(3);
  const outCpu = new Float32Array(3);
  let maxUnalignedErr = 0;
  for (let f = 22; f < totalFrames; f += 1) {
    const subWorldMatsB = permB.map((origIdx) => boneWorldPerFrame[f][origIdx]);
    for (let v = 0; v < vertCount; v += 1) {
      evaluateGpuVatVertexInto(
        primaryAtlas, f,
        posArr[v * 3], posArr[v * 3 + 1], posArr[v * 3 + 2],
        idxArr[v * 4], idxArr[v * 4 + 1], idxArr[v * 4 + 2], idxArr[v * 4 + 3],
        wtArr[v * 4], wtArr[v * 4 + 1], wtArr[v * 4 + 2], wtArr[v * 4 + 3],
        outGpu,
      );
      evaluateCpuSkinnedVertexInto({
        boneWorldMatrices: subWorldMatsB, boneInverses: subInversesB,
        bindMatrix: subBindB, meshWorldMatrix: subBindB, rootWorldInverse: rootWorldInv,
        vx: posArr[v * 3], vy: posArr[v * 3 + 1], vz: posArr[v * 3 + 2],
        idx0: idxArr[v * 4], idx1: idxArr[v * 4 + 1], idx2: idxArr[v * 4 + 2], idx3: idxArr[v * 4 + 3],
        w0: wtArr[v * 4], w1: wtArr[v * 4 + 1], w2: wtArr[v * 4 + 2], w3: wtArr[v * 4 + 3],
      }, outCpu);
      const err = Math.hypot(outGpu[0] - outCpu[0], outGpu[1] - outCpu[1], outGpu[2] - outCpu[2]);
      if (err > maxUnalignedErr) maxUnalignedErr = err;
    }
  }
  assert.ok(maxUnalignedErr > 0.30, `未对齐多子网格在翻滚帧应复现严重错位 (>0.30m)，实得 ${maxUnalignedErr.toFixed(4)}m`);

  // 3) 经 MultiMeshBoneTextureValidator + CharacterAnimationComponent 对齐后，全 36 帧（Idle + Run + 360° Roll）逐顶点误差必须 < 0.015m！
  const animComp = new CharacterAnimationComponent({ rigId: 'hero_50bone', atlas: primaryAtlas });
  const [aligned] = animComp.alignSubMeshesToAtlas([subMeshB], { primarySkinnedMesh: primaryMesh });
  assert.equal(aligned.report.valid, true);
  assert.equal(aligned.report.remapRequired, true);
  assert.equal(aligned.report.bindDeltaRequired, true);
  assert.equal(aligned.report.requiresDedicatedAtlas, false);
  assert.ok(aligned.remappedVertexRefs > 0);
  assert.equal(animComp.getModeDiagnostics().multiMeshAlignmentCount, 1);

  const alignedPos = aligned.geometry.attributes.position.array;
  const alignedIdx = aligned.geometry.attributes.skinIndex.array;
  const alignedWt = aligned.geometry.attributes.skinWeight.array;

  let maxAlignedErr = 0;
  for (let f = 0; f < totalFrames; f += 1) {
    const subWorldMatsB = permB.map((origIdx) => boneWorldPerFrame[f][origIdx]);
    for (let v = 0; v < vertCount; v += 1) {
      evaluateGpuVatVertexInto(
        primaryAtlas, f,
        alignedPos[v * 3], alignedPos[v * 3 + 1], alignedPos[v * 3 + 2],
        alignedIdx[v * 4], alignedIdx[v * 4 + 1], alignedIdx[v * 4 + 2], alignedIdx[v * 4 + 3],
        alignedWt[v * 4], alignedWt[v * 4 + 1], alignedWt[v * 4 + 2], alignedWt[v * 4 + 3],
        outGpu,
      );
      evaluateCpuSkinnedVertexInto({
        boneWorldMatrices: subWorldMatsB, boneInverses: subInversesB,
        bindMatrix: subBindB, meshWorldMatrix: subBindB, rootWorldInverse: rootWorldInv,
        vx: posArr[v * 3], vy: posArr[v * 3 + 1], vz: posArr[v * 3 + 2],
        idx0: idxArr[v * 4], idx1: idxArr[v * 4 + 1], idx2: idxArr[v * 4 + 2], idx3: idxArr[v * 4 + 3],
        w0: wtArr[v * 4], w1: wtArr[v * 4 + 1], w2: wtArr[v * 4 + 2], w3: wtArr[v * 4 + 3],
      }, outCpu);
      const err = Math.hypot(outGpu[0] - outCpu[0], outGpu[1] - outCpu[1], outGpu[2] - outCpu[2]);
      if (err > maxAlignedErr) maxAlignedErr = err;
    }
  }
  assert.ok(maxAlignedErr < 0.015, `对齐后 Idle/Run/360° Roll 全程逐顶点误差必须 < 0.015m，实得 ${maxAlignedErr.toFixed(6)}m`);
  animComp.onDestroy();
});

test('B3-02: 独立 boneInverses 子网格自动检出 requiresDedicatedAtlas 并烘焙统一根空间图集 (误差 < 0.015m)', () => {
  const { BONE_COUNT, boneNames, restInverses, clips, totalFrames, boneWorldPerFrame } = build50BoneRigMotion();
  const rootWorldInv = invertColumnMajorMatrix4(makeTrsMatrix(0, 0, 0, 0, 0, 0), new Float32Array(16));
  // 刻意篡改第 3 根骨骼 (Head) 的逆绑定矩阵模拟独立静息姿态子网格
  const customSubInverses = restInverses.map((m, idx) =>
    idx === 3 ? makeTrsMatrix(0.25, -0.4, 0.15, 0.3, 0.5, -0.2) : m,
  );
  const customBind = makeTrsMatrix(0, 0.12, 0, 0, 0.3, 0);
  const subMeshC = {
    name: 'Hero_CustomRestHead',
    bindMatrix: { elements: customBind },
    skeleton: { bones: boneNames.map((n) => ({ name: n })), boneInverses: customSubInverses.map((e) => ({ elements: e })) },
  };
  const check = validateAndBuildBoneRemap({
    atlasBoneNames: boneNames, subMesh: subMeshC,
    primaryBoneInverses: restInverses,
  });
  assert.equal(check.boneInverseMismatchCount, 1);
  assert.equal(check.requiresDedicatedAtlas, true);

  const dedicatedAtlas = bakeUnifiedRootSpaceAtlasForSubMesh({
    boneNames, boneWorldMatricesPerFrame: boneWorldPerFrame,
    subBoneInverses: customSubInverses, subBindMatrix: customBind,
    rootWorldInversePerFrame: new Array(totalFrames).fill(rootWorldInv),
    clips,
  });

  const outGpu = new Float32Array(3), outCpu = new Float32Array(3);
  let maxErr = 0;
  for (let f = 0; f < totalFrames; f += 1) {
    evaluateGpuVatVertexInto(dedicatedAtlas, f, 0.12, 0.35, -0.08, 3, 2, 1, 0, 0.7, 0.2, 0.1, 0, outGpu);
    evaluateCpuSkinnedVertexInto({
      boneWorldMatrices: boneWorldPerFrame[f], boneInverses: customSubInverses,
      bindMatrix: customBind, meshWorldMatrix: customBind, rootWorldInverse: rootWorldInv,
      vx: 0.12, vy: 0.35, vz: -0.08, idx0: 3, idx1: 2, idx2: 1, idx3: 0, w0: 0.7, w1: 0.2, w2: 0.1, w3: 0,
    }, outCpu);
    const err = Math.hypot(outGpu[0] - outCpu[0], outGpu[1] - outCpu[1], outGpu[2] - outCpu[2]);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 0.015, `专用根空间图集逐顶点误差必须 < 0.015m，实得 ${maxErr.toFixed(6)}m`);
});

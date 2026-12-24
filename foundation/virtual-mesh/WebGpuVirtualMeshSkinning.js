// WebGpuVirtualMeshSkinning.js — VirtualMesh GPU 骨骼蒙皮纹理子系统（Skin4 + rgba32float BoneTex，零 Storage Buffer 占用，与 anim-texture 无缝对接，<=215L）。
// 设计：每块骨骼占 3 个 rgba32float 纹素（3×4 仿射矩阵行主序：row0=[m0,m4,m8,m12], row1=[m1,m5,m9,m13], row2=[m2,m6,m10,m14]）。
//       行 0 永久存单位静息矩阵；行 1..N 存动画关键帧（支持外部 anim-texture 烘焙数据直传或内置程序化拟真循环动画）。

export const DEFAULT_MAX_SKIN_BONES = 128;
export const DEFAULT_MAX_SKIN_FRAMES = 256;

/**
 * 远景骨骼动画降频（Animation Tick Rate LOD）：
 *   - < 25m：全速（baseFps，默认 30Hz）
 *   - 25..65m：半频（15Hz，每 2 帧步进）
 *   - > 65m：四分之一频（7.5Hz，每 4 帧步进）
 * 兼顾千人同屏 GPU BoneTex Cache 命中率与 CPU 更新带宽！
 */
export function computeDistanceLodAnimRow(timeSec, distMeters, phaseOffset = 0, frameCount = 60, baseFps = 30) {
  const safeCount = Math.max(1, Math.trunc(frameCount));
  const rawTick = Math.floor(Math.max(0, Number(timeSec) || 0) * Math.max(1, Number(baseFps) || 30));
  const d = Math.max(0, Number(distMeters) || 0);
  const step = d < 25 ? 1 : (d < 65 ? 2 : 4);
  const quantized = Math.floor(rawTick / step) * step;
  return 1 + ((quantized + Math.max(0, Math.trunc(phaseOffset))) % safeCount);
}

/** 将 N 个列主序 4×4 矩阵（Float32Array, length >= boneCount*16）打包为 3×4 行主序纹素行（length = maxBones * 12）。 */
export function packBoneMatricesRow(mat4List, maxBones = DEFAULT_MAX_SKIN_BONES, outRow = null) {
  const row = outRow && outRow.length >= maxBones * 12 ? outRow : new Float32Array(maxBones * 12);
  const count = mat4List ? Math.min(maxBones, Math.floor(mat4List.length / 16)) : 0;
  for (let b = 0; b < count; b += 1) {
    const s = b * 16;
    const d = b * 12;
    row[d] = mat4List[s];     row[d + 1] = mat4List[s + 4]; row[d + 2] = mat4List[s + 8];  row[d + 3] = mat4List[s + 12];
    row[d + 4] = mat4List[s + 1]; row[d + 5] = mat4List[s + 5]; row[d + 6] = mat4List[s + 9];  row[d + 7] = mat4List[s + 13];
    row[d + 8] = mat4List[s + 2]; row[d + 9] = mat4List[s + 6]; row[d + 10] = mat4List[s + 10]; row[d + 11] = mat4List[s + 14];
  }
  for (let b = count; b < maxBones; b += 1) {
    const d = b * 12;
    row[d] = 1; row[d + 1] = 0; row[d + 2] = 0; row[d + 3] = 0;
    row[d + 4] = 0; row[d + 5] = 1; row[d + 6] = 0; row[d + 7] = 0;
    row[d + 8] = 0; row[d + 9] = 0; row[d + 10] = 1; row[d + 11] = 0;
  }
  return row;
}

/** 列主序 4×4 矩阵乘法 C = A * B。 */
function mulMat4(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    const c4 = c * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    o[c4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    o[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    o[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return o;
}

/** 构造绕指定关节枢轴 (px,py,pz) 旋转并叠加局部平移 (tx,ty,tz) 的列主序 4×4 仿射矩阵。 */
function makePivotRotMat4(px, py, pz, rx, ry, rz, tx = 0, ty = 0, tz = 0) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const r00 = cz * cy, r01 = cz * sy * sx - sz * cx, r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy, r11 = sz * sy * sx + cz * cx, r12 = sz * sy * cx - cz * sx;
  const r20 = -sy,     r21 = cy * sx,                r22 = cy * cx;
  const ox = px + tx - (r00 * px + r01 * py + r02 * pz);
  const oy = py + ty - (r10 * px + r11 * py + r12 * pz);
  const oz = pz + tz - (r20 * px + r21 * py + r22 * pz);
  return new Float32Array([r00, r10, r20, 0, r01, r11, r21, 0, r02, r12, r22, 0, ox, oy, oz, 1]);
}

function writeMat4ToBoneRow(row, boneIdx, m) {
  const d = boneIdx * 12;
  row[d]     = m[0]; row[d + 1] = m[4]; row[d + 2]  = m[8];  row[d + 3]  = m[12];
  row[d + 4] = m[1]; row[d + 5] = m[5]; row[d + 6]  = m[9];  row[d + 7]  = m[13];
  row[d + 8] = m[2]; row[d + 9] = m[6]; row[d + 10] = m[10]; row[d + 11] = m[14];
}

/**
 * 构建一套真正父子层级联动的 60 帧人形拟真待机/律动骨骼帧表（零跳变、零颈/肩撕裂）：
 *   Hips(0) → Spine(11..13) → Neck/Head(38..40) + LeftArm(14..37) + RightArm(41..63)，
 *   将 Mixamo T-Pose 双臂自然放松下垂并叠加柔和呼吸、上身微摆、自然挥臂与头部轻转！
 */
export function buildProceduralHumanoidSkinFrames({ frameCount = 60, maxBones = DEFAULT_MAX_SKIN_BONES } = {}) {
  const frames = new Float32Array(frameCount * maxBones * 12);
  const rowBuf = new Float32Array(maxBones * 12);
  const ident = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  for (let f = 0; f < frameCount; f += 1) {
    const ph = (f / frameCount) * Math.PI * 2;
    const s1 = Math.sin(ph);
    const c1 = Math.cos(ph);
    const s2 = Math.sin(ph * 2);
    packBoneMatricesRow(null, maxBones, rowBuf);

    // 1. 骨盆重心微摆（双脚扎地，骨盆轻微呼吸沉浮 + 柔和左右移重）
    const mHips = makePivotRotMat4(0, 0.96, 0.08, s2 * 0.02, s1 * 0.05, s1 * 0.02, s1 * 0.015, s2 * 0.012, 0);
    const mSpine1 = mulMat4(mHips, makePivotRotMat4(0, 1.07, 0.07, s2 * 0.025, s1 * 0.04, s1 * 0.018));
    const mChest = mulMat4(mSpine1, makePivotRotMat4(0, 1.22, 0.07, s2 * 0.03, s1 * 0.05, s1 * 0.015));
    // 2. 头部严格绕颈部枢轴 (0, 1.34, 0.06) 继承胸腔矩阵，绝不拉裂脖子！
    const mHead = mulMat4(mChest, makePivotRotMat4(0, 1.34, 0.06, 0.04 + s2 * 0.045, s1 * 0.16, -s1 * 0.05));

    // 3. 左臂/右臂脱离 T-Pose 自然下垂（肩部 -58°/+58° 下垂 + 前臂自然微曲 + 动态挥摆！）
    const lArmDown = -0.98 + s1 * 0.24;
    const rArmDown =  0.98 + s1 * 0.24;
    const mLShoulder = mulMat4(mChest, makePivotRotMat4(0.11, 1.25, 0.05, 0, 0, lArmDown * 0.12));
    const mLUpper = mulMat4(mLShoulder, makePivotRotMat4(0.18, 1.25, 0.04, 0.08 + c1 * 0.10, -0.08 + s1 * 0.12, lArmDown * 0.88));
    const mLFore = mulMat4(mLUpper, makePivotRotMat4(0.42, 1.24, 0.04, 0.06, -0.26 - s2 * 0.12, -0.14 + s1 * 0.10));

    const mRShoulder = mulMat4(mChest, makePivotRotMat4(-0.11, 1.25, 0.05, 0, 0, rArmDown * 0.12));
    const mRUpper = mulMat4(mRShoulder, makePivotRotMat4(-0.18, 1.25, 0.04, 0.08 - c1 * 0.10, 0.08 + s1 * 0.12, rArmDown * 0.88));
    const mRFore = mulMat4(mRUpper, makePivotRotMat4(-0.42, 1.24, 0.04, 0.06, 0.26 + s2 * 0.12, 0.14 + s1 * 0.10));

    // 4. 下肢柔和微跟随骨盆沉浮，双脚牢牢贴地
    const mLThigh = makePivotRotMat4(0.09, 0.88, 0.04, s2 * 0.025, 0, 0, s1 * 0.008, s2 * 0.006, 0);
    const mRThigh = makePivotRotMat4(-0.09, 0.88, 0.04, -s2 * 0.025, 0, 0, s1 * 0.008, s2 * 0.006, 0);

    const nB = Math.min(64, maxBones);
    for (let b = 0; b < nB; b += 1) {
      let m = ident;
      if (b === 0) m = mHips;
      else if (b === 1) m = mLThigh;
      else if (b === 6) m = mRThigh;
      else if (b >= 2 && b <= 9) m = ident;
      else if (b === 11) m = mHips;
      else if (b === 12) m = mSpine1;
      else if (b === 13) m = mChest;
      else if (b === 14) m = mLShoulder;
      else if (b === 15) m = mLUpper;
      else if (b >= 16 && b <= 37) m = mLFore;
      else if (b >= 38 && b <= 40) m = mHead;
      else if (b === 41) m = mRShoulder;
      else if (b === 42) m = mRUpper;
      else if (b >= 43 && b <= 63) m = mRFore;
      writeMat4ToBoneRow(rowBuf, b, m);
    }
    frames.set(rowBuf, f * maxBones * 12);
  }
  return { frameCount, maxBones, data: frames };
}

/**
 * 创建 WebGPU VirtualMesh 骨骼蒙皮纹理子系统（rgba32float 纹理，完全不占用 8/8 Storage Buffer 配额）。
 */
export function createWebGpuVirtualMeshSkinning({
  device,
  maxBones = DEFAULT_MAX_SKIN_BONES,
  maxFrames = DEFAULT_MAX_SKIN_FRAMES,
  initProceduralClip = true,
} = {}) {
  const safeBones = Math.max(16, Math.min(256, Math.trunc(maxBones)));
  const safeFrames = Math.max(2, Math.min(1024, Math.trunc(maxFrames)));
  const texWidth = safeBones * 3;
  const boneTex = device.createTexture({
    size: [texWidth, safeFrames, 1],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const boneTexView = boneTex.createView();
  const rowScratch = new Float32Array(safeBones * 12);
  let disposed = false;

  // 行 0 永久写入单位静息矩阵
  packBoneMatricesRow(null, safeBones, rowScratch);
  device.queue.writeTexture(
    { texture: boneTex, origin: [0, 0, 0] },
    rowScratch,
    { bytesPerRow: texWidth * 16, rowsPerImage: 1 },
    [texWidth, 1, 1]
  );

  let clipFrameCount = 0;
  if (initProceduralClip && safeFrames > 1) {
    const cnt = Math.min(60, safeFrames - 1);
    const clip = buildProceduralHumanoidSkinFrames({ frameCount: cnt, maxBones: safeBones });
    device.queue.writeTexture(
      { texture: boneTex, origin: [0, 1, 0] },
      clip.data,
      { bytesPerRow: texWidth * 16, rowsPerImage: cnt },
      [texWidth, cnt, 1]
    );
    clipFrameCount = cnt;
  }

  function uploadBoneFrameMatrices(frameRow, mat4List) {
    if (disposed) return false;
    const row = Math.max(0, Math.min(safeFrames - 1, Math.trunc(frameRow)));
    packBoneMatricesRow(mat4List, safeBones, rowScratch);
    device.queue.writeTexture(
      { texture: boneTex, origin: [0, row, 0] },
      rowScratch,
      { bytesPerRow: texWidth * 16, rowsPerImage: 1 },
      [texWidth, 1, 1]
    );
    if (row > clipFrameCount) clipFrameCount = row;
    return true;
  }

  /** 对接 foundation/anim-texture 导出的连续骨骼矩阵帧缓冲，一键上传至 GPU 蒙皮纹理。 */
  function uploadFromAnimTextureClip({ startRow = 1, frameCount = 1, matricesPerFrame = 64, mat4Data }) {
    if (disposed || !mat4Data) return 0;
    const cnt = Math.min(frameCount, safeFrames - startRow);
    const strideF = matricesPerFrame * 16;
    for (let f = 0; f < cnt; f += 1) {
      uploadBoneFrameMatrices(startRow + f, mat4Data.subarray(f * strideF, (f + 1) * strideF));
    }
    return cnt;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    boneTex.destroy();
  }

  return {
    boneTex,
    boneTexView,
    maxBones: safeBones,
    maxFrames: safeFrames,
    get clipFrameCount() { return clipFrameCount; },
    uploadBoneFrameMatrices,
    uploadFromAnimTextureClip,
    dispose,
  };
}

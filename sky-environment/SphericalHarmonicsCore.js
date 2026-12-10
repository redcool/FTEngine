// SphericalHarmonicsCore.js — Phase G2 独立运行期球谐环境光内核（零 DOM、零开发期编辑器依赖、零 GPU 回读）。
// 核心设计：
//   1. 精确双精度实球谐基函数常数 Y0..Y15（严格对齐 sqrt(./PI)，消除截断偏差）；
//   2. 确定性 Cubemap 逐纹素精确立体角积分（Exact Solid Angle Jacobian，100% 确定性零随机色偏噪点）；
//   3. 双模式并存：
//      - SH9_Irradiance（默认物理 PBR 档）：9 系数 × RGB = 27 floats，打包为 7×vec4（112B/探针），预乘 Lambert 核 (1, 2/3, 1/4)，严格能量守恒零振铃；
//      - SH16_Radiance（高清晰增强档）：16 系数 × RGB = 48 floats，打包为 12×vec4（192B/探针），保留 L0~L3 全部高频环境方向细节；
//   4. 可选 Hanning 抗振铃窗函数（windowingStrength）+ 输出 max(col, 0.0) 保护，抑制极高对比太阳 HDR 负值振铃；
//   5. CPU 端零 GC 多探针线性预混（blendShProbes），片元着色器永远仅做 1 次 SH 求值（0 额外纹理单元）。

export const SH_MODES = Object.freeze({
  SH9_IRRADIANCE: 'SH9_Irradiance',
  SH16_RADIANCE: 'SH16_Radiance',
});

export const SH_LAYOUT_BYTES = Object.freeze({
  SH9_VEC4_COUNT: 7,
  SH9_FLOAT_COUNT: 28,
  SH9_BYTES: 112,      // 7 * 16B
  SH16_VEC4_COUNT: 12,
  SH16_FLOAT_COUNT: 48,
  SH16_BYTES: 192,     // 12 * 16B
});

const PI = Math.PI;

/**
 * 精确双精度实球谐基函数归一常数（L0=1, L1=3, L2=5, L3=7，共 16 阶）。
 */
export const SH_BASIS_CONSTANTS = Object.freeze({
  C0: 0.5 * Math.sqrt(1.0 / PI),             // Y0:  0.28209479177387814
  C1: Math.sqrt(3.0 / (4.0 * PI)),           // Y1..Y3: 0.4886025119029199
  C2_XY: 0.5 * Math.sqrt(15.0 / PI),         // Y4,Y5,Y7: 1.0925484305920792
  C2_Z2: 0.25 * Math.sqrt(5.0 / PI),         // Y6:  0.31539156525252005
  C2_X2Y2: 0.25 * Math.sqrt(15.0 / PI),      // Y8:  0.5462742152960396
  C3_3X2Z: 0.25 * Math.sqrt(35.0 / (2 * PI)),// Y9,Y15: 0.5900435899266435
  C3_XYZ: 0.5 * Math.sqrt(105.0 / PI),       // Y10: 2.890611442640554
  C3_Z4Y2: 0.25 * Math.sqrt(21.0 / (2 * PI)),// Y11,Y13: 0.4570457994644658
  C3_Y2Y2: 0.25 * Math.sqrt(7.0 / PI),       // Y12: 0.3731763325901154
  C3_X2Z2Y: 0.25 * Math.sqrt(105.0 / PI),    // Y14: 1.445305721320277
});

/**
 * Lambertian 余弦卷积核归一化权重 A_l / PI（L3 严格为 0）。
 */
export const LAMBERT_CONVOLUTION_BAND_WEIGHTS = Object.freeze([
  1.0,       // l = 0: PI / PI
  2.0 / 3.0, // l = 1: (2*PI/3) / PI
  0.25,      // l = 2: (PI/4) / PI
  0.0,       // l = 3: 0 / PI
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 零 GC 计算指定单位法线 n=(nx,ny,nz) 处的全部 16 阶实球谐基函数值 Y0..Y15。
 */
export function evaluateSh16BasisInto(nx, ny, nz, out16) {
  const len = Math.hypot(nx, ny, nz) || 1;
  const x = nx / len;
  const y = ny / len;
  const z = nz / len;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;

  // Band 0 (l = 0)
  out16[0] = SH_BASIS_CONSTANTS.C0;
  // Band 1 (l = 1)
  out16[1] = SH_BASIS_CONSTANTS.C1 * z;
  out16[2] = SH_BASIS_CONSTANTS.C1 * y;
  out16[3] = SH_BASIS_CONSTANTS.C1 * x;
  // Band 2 (l = 2)
  out16[4] = SH_BASIS_CONSTANTS.C2_XY * x * z;
  out16[5] = SH_BASIS_CONSTANTS.C2_XY * z * y;
  out16[6] = SH_BASIS_CONSTANTS.C2_Z2 * (2.0 * yy - xx - zz);
  out16[7] = SH_BASIS_CONSTANTS.C2_XY * x * y;
  out16[8] = SH_BASIS_CONSTANTS.C2_X2Y2 * (xx - zz);
  // Band 3 (l = 3)
  out16[9] = SH_BASIS_CONSTANTS.C3_3X2Z * (3.0 * xx - zz) * z;
  out16[10] = SH_BASIS_CONSTANTS.C3_XYZ * x * z * y;
  out16[11] = SH_BASIS_CONSTANTS.C3_Z4Y2 * z * (4.0 * yy - xx - zz);
  out16[12] = SH_BASIS_CONSTANTS.C3_Y2Y2 * y * (2.0 * yy - 3.0 * xx - 3.0 * zz);
  out16[13] = SH_BASIS_CONSTANTS.C3_Z4Y2 * x * (4.0 * yy - xx - zz);
  out16[14] = SH_BASIS_CONSTANTS.C3_X2Z2Y * (xx - zz) * y;
  out16[15] = SH_BASIS_CONSTANTS.C3_3X2Z * (xx - 3.0 * zz) * x;
  return out16;
}

/**
 * 计算 Cubemap 面单纹素的精确立体角 dOmega（四顶点面积差分公式，6 面总和严格 === 4*PI）。
 */
function areaElement(x, y) {
  return Math.atan2(x * y, Math.sqrt(x * x + y * y + 1.0));
}

export function computeCubemapTexelSolidAngle(ix, iy, faceSize) {
  const inv = 1.0 / faceSize;
  const u = (ix + 0.5) * inv * 2.0 - 1.0;
  const v = (iy + 0.5) * inv * 2.0 - 1.0;
  const x0 = u - inv;
  const y0 = v - inv;
  const x1 = u + inv;
  const y1 = v + inv;
  return areaElement(x0, y0) - areaElement(x0, y1) - areaElement(x1, y0) + areaElement(x1, y1);
}

/**
 * 将 Cubemap 6 面索引 (faceIndex 0..5) 与 [-1..1]^2 坐标映射至单位方向向量（+X/-X/+Y/-Y/+Z/-Z）。
 */
export function cubemapFaceUvToDirection(faceIndex, u, v, outDir = [0, 0, 0]) {
  let x = 0, y = 0, z = 0;
  switch (faceIndex) {
    case 0: x = 1; y = -v; z = -u; break;  // +X
    case 1: x = -1; y = -v; z = u; break;  // -X
    case 2: x = u; y = 1; z = v; break;    // +Y
    case 3: x = u; y = -1; z = -v; break;  // -Y
    case 4: x = u; y = -v; z = 1; break;   // +Z
    default: x = -u; y = -v; z = -1; break;// -Z
  }
  const inv = 1.0 / Math.hypot(x, y, z);
  outDir[0] = x * inv;
  outDir[1] = y * inv;
  outDir[2] = z * inv;
  return outDir;
}

/**
 * Hanning / 窗口化抗振铃滤波（压制极高对比度太阳 HDR 下的负值振铃，l=0 严格保持 1.0）。
 */
export function applyHanningWindowToSh(coeffs48, windowingStrength = 0.15, bandCount = 4) {
  const s = clamp(sanitizeFinite(windowingStrength, 0.15), 0, 1);
  if (s <= 1e-6) return coeffs48;
  const wMax = bandCount + 1;
  for (let i = 0; i < (bandCount === 3 ? 9 : 16); i += 1) {
    const l = i === 0 ? 0 : i < 4 ? 1 : i < 9 ? 2 : 3;
    const hanning = 0.5 * (1.0 + Math.cos((PI * l) / wMax));
    const factor = 1.0 - s + s * hanning;
    const off = i * 3;
    coeffs48[off] *= factor;
    coeffs48[off + 1] *= factor;
    coeffs48[off + 2] *= factor;
  }
  return coeffs48;
}

/**
 * 将 9 阶 RGB 系数（27 floats）打包为严格 112B（7×vec4 = 28 floats）紧凑 GPU Uniform 布局。
 * 布局：[c0..c8 的 R/G/B 依次紧凑存储，末槽 w=0 补齐 16B 对齐]。
 */
export function packSh9ToVec4Buffer(coeffs27, out28 = new Float32Array(28)) {
  for (let i = 0; i < 27; i += 1) out28[i] = coeffs27[i];
  out28[27] = 0;
  return out28;
}

/**
 * 将 16 阶 RGB 系数（48 floats）打包为严格 192B（12×vec4 = 48 floats）紧凑 GPU Uniform 布局。
 */
export function packSh16ToVec4Buffer(coeffs48, out48 = new Float32Array(48)) {
  for (let i = 0; i < 48; i += 1) out48[i] = coeffs48[i];
  return out48;
}

/**
 * 使用精确 Cubemap 立体角确定性积分，从任意方向采样器（或 6 面 Cubemap 浮点数据）同时投影生成：
 *   - sh9Irradiance（27 floats + 112B packedVec4，预乘 Lambert 核，严格能量守恒）
 *   - sh16Radiance（48 floats + 192B packedVec4，保留 L0~L3 高频方向细节 + 可选 Hanning 抗振铃）
 */
export function projectEnvironmentToDualSh({
  sampleDirectionRgb,
  faceSize = 16,
  sh16WindowingStrength = 0.15,
  sh9WindowingStrength = 0.0,
} = {}) {
  if (typeof sampleDirectionRgb !== 'function') {
    throw new Error('projectEnvironmentToDualSh 需要提供 sampleDirectionRgb(dx, dy, dz) 回调');
  }
  const size = Math.max(4, Math.min(64, Math.trunc(sanitizeFinite(faceSize, 16))));
  const rawCoeffs = new Float64Array(48);
  const basis = new Float64Array(16);
  const dir = [0, 0, 0];
  let totalSolidAngle = 0;

  for (let face = 0; face < 6; face += 1) {
    for (let iy = 0; iy < size; iy += 1) {
      const v = ((iy + 0.5) / size) * 2.0 - 1.0;
      for (let ix = 0; ix < size; ix += 1) {
        const u = ((ix + 0.5) / size) * 2.0 - 1.0;
        const dOmega = computeCubemapTexelSolidAngle(ix, iy, size);
        totalSolidAngle += dOmega;
        cubemapFaceUvToDirection(face, u, v, dir);
        const rgb = sampleDirectionRgb(dir[0], dir[1], dir[2]);
        const r = sanitizeFinite(rgb?.[0], 0);
        const g = sanitizeFinite(rgb?.[1], 0);
        const b = sanitizeFinite(rgb?.[2], 0);

        evaluateSh16BasisInto(dir[0], dir[1], dir[2], basis);
        for (let k = 0; k < 16; k += 1) {
          const w = basis[k] * dOmega;
          const off = k * 3;
          rawCoeffs[off] += r * w;
          rawCoeffs[off + 1] += g * w;
          rawCoeffs[off + 2] += b * w;
        }
      }
    }
  }

  // 归一化修正微小浮点舍入（6 面精确总立体角 === 4*PI）
  const solidNorm = (4.0 * PI) / Math.max(1e-6, totalSolidAngle);
  const sh9 = new Float32Array(27);
  const sh16 = new Float32Array(48);

  for (let k = 0; k < 16; k += 1) {
    const l = k === 0 ? 0 : k < 4 ? 1 : k < 9 ? 2 : 3;
    const off = k * 3;
    const r = rawCoeffs[off] * solidNorm;
    const g = rawCoeffs[off + 1] * solidNorm;
    const b = rawCoeffs[off + 2] * solidNorm;

    // SH16_Radiance：直接保留原始辐射亮度投影系数
    sh16[off] = r;
    sh16[off + 1] = g;
    sh16[off + 2] = b;

    // SH9_Irradiance：仅 L0~L2 且预乘 Lambert 余弦卷积核 A_l / PI
    if (k < 9) {
      const lambertW = LAMBERT_CONVOLUTION_BAND_WEIGHTS[l];
      sh9[off] = r * lambertW;
      sh9[off + 1] = g * lambertW;
      sh9[off + 2] = b * lambertW;
    }
  }

  if (sh9WindowingStrength > 0) applyHanningWindowToSh(sh9, sh9WindowingStrength, 3);
  if (sh16WindowingStrength > 0) applyHanningWindowToSh(sh16, sh16WindowingStrength, 4);

  return {
    faceSize: size,
    totalSolidAngle: Number(totalSolidAngle.toFixed(6)),
    sh9,
    sh9PackedVec4: packSh9ToVec4Buffer(sh9),
    sh9ByteLength: SH_LAYOUT_BYTES.SH9_BYTES,
    sh16,
    sh16PackedVec4: packSh16ToVec4Buffer(sh16),
    sh16ByteLength: SH_LAYOUT_BYTES.SH16_BYTES,
  };
}

/**
 * 从 6 面 Float32Array/Uint8Array Cubemap 数据直接投影 SH9 & SH16（确定性立体角积分）。
 */
export function projectCubemapFacesToDualSh(faces6, faceSize, options = {}) {
  const isFloat = faces6[0] instanceof Float32Array;
  const inv255 = 1 / 255;
  const sampleFace = (dx, dy, dz) => {
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    let face = 0, u = 0, v = 0;
    if (ax >= ay && ax >= az) {
      if (dx > 0) { face = 0; u = -dz / ax; v = -dy / ax; }
      else { face = 1; u = dz / ax; v = -dy / ax; }
    } else if (ay >= ax && ay >= az) {
      if (dy > 0) { face = 2; u = dx / ay; v = dz / ay; }
      else { face = 3; u = dx / ay; v = -dz / ay; }
    } else {
      if (dz > 0) { face = 4; u = dx / az; v = -dy / az; }
      else { face = 5; u = -dx / az; v = -dy / az; }
    }
    const ix = clamp(Math.floor((u * 0.5 + 0.5) * faceSize), 0, faceSize - 1);
    const iy = clamp(Math.floor((v * 0.5 + 0.5) * faceSize), 0, faceSize - 1);
    const off = (iy * faceSize + ix) * 4;
    const arr = faces6[face];
    if (isFloat) return [arr[off], arr[off + 1], arr[off + 2]];
    return [arr[off] * inv255, arr[off + 1] * inv255, arr[off + 2] * inv255];
  };
  return projectEnvironmentToDualSh({ ...options, faceSize, sampleDirectionRgb: sampleFace });
}

const SCRATCH_BASIS_16 = new Float64Array(16);

/**
 * 零 GC CPU 求值 SH9_Irradiance（含 max(col, 0.0) 抗负值保护）。
 */
export function evaluateSh9Cpu(sh9Coeffs27, nx, ny, nz, outRgb = [0, 0, 0]) {
  evaluateSh16BasisInto(nx, ny, nz, SCRATCH_BASIS_16);
  let r = 0, g = 0, b = 0;
  for (let k = 0; k < 9; k += 1) {
    const w = SCRATCH_BASIS_16[k];
    const off = k * 3;
    r += sh9Coeffs27[off] * w;
    g += sh9Coeffs27[off + 1] * w;
    b += sh9Coeffs27[off + 2] * w;
  }
  outRgb[0] = Math.max(0, r);
  outRgb[1] = Math.max(0, g);
  outRgb[2] = Math.max(0, b);
  return outRgb;
}

/**
 * 零 GC CPU 求值 SH16_Radiance（含 max(col, 0.0) 抗振铃保护）。
 */
export function evaluateSh16Cpu(sh16Coeffs48, nx, ny, nz, outRgb = [0, 0, 0]) {
  evaluateSh16BasisInto(nx, ny, nz, SCRATCH_BASIS_16);
  let r = 0, g = 0, b = 0;
  for (let k = 0; k < 16; k += 1) {
    const w = SCRATCH_BASIS_16[k];
    const off = k * 3;
    r += sh16Coeffs48[off] * w;
    g += sh16Coeffs48[off + 1] * w;
    b += sh16Coeffs48[off + 2] * w;
  }
  outRgb[0] = Math.max(0, r);
  outRgb[1] = Math.max(0, g);
  outRgb[2] = Math.max(0, b);
  return outRgb;
}

/**
 * 零 GC CPU 多探针 SH 线性预混（支持 2~4 局部探针 + 全局 SH 合并为 1 组系数，片元端永远仅做 1 次 SH 求值、0 额外纹理槽！）。
 */
export function blendShProbes(probes, weights, outBuffer, mode = SH_MODES.SH9_IRRADIANCE) {
  const floatCount = mode === SH_MODES.SH16_RADIANCE ? 48 : 27;
  outBuffer.fill(0, 0, floatCount);
  let weightSum = 0;
  const count = Math.min(probes.length, weights.length);
  for (let p = 0; p < count; p += 1) {
    const w = Math.max(0, sanitizeFinite(weights[p], 0));
    if (w <= 1e-6 || !probes[p]) continue;
    weightSum += w;
    const src = probes[p];
    for (let i = 0; i < floatCount; i += 1) {
      outBuffer[i] += src[i] * w;
    }
  }
  if (weightSum > 1e-6 && Math.abs(weightSum - 1.0) > 1e-5) {
    const inv = 1.0 / weightSum;
    for (let i = 0; i < floatCount; i += 1) outBuffer[i] *= inv;
  }
  return outBuffer;
}

// ─── WebGL2 GLSL 300 es 双模式 SH 求值片元代码段（片元永远 1 次求值、0 额外纹理槽） ───
export const GLSL300_SH_EVAL_SNIPPET = /* glsl */ `
// uShCoeffs[16]: SH9_Irradiance 使用前 9 槽 (112B 紧凑等价), SH16_Radiance 使用全部 16 槽 (192B)
// uShMode: 0 = SH9_Irradiance (Lambert 能量守恒), 1 = SH16_Radiance (L0..L3 锐利环境重建)
vec3 evaluateFtShEnvironment(vec3 n, vec3 shCoeffs[16], int shMode) {
  vec3 d = normalize(n);
  float x = d.x, y = d.y, z = d.z;
  float xx = x * x, yy = y * y, zz = z * z;
  vec3 c =
    shCoeffs[0] * 0.28209479 +
    shCoeffs[1] * (0.48860251 * z) +
    shCoeffs[2] * (0.48860251 * y) +
    shCoeffs[3] * (0.48860251 * x) +
    shCoeffs[4] * (1.09254843 * x * z) +
    shCoeffs[5] * (1.09254843 * z * y) +
    shCoeffs[6] * (0.31539157 * (2.0 * yy - xx - zz)) +
    shCoeffs[7] * (1.09254843 * x * y) +
    shCoeffs[8] * (0.54627422 * (xx - zz));
  if (shMode == 1) {
    c +=
      shCoeffs[9]  * (0.59004359 * (3.0 * xx - zz) * z) +
      shCoeffs[10] * (2.89061144 * x * z * y) +
      shCoeffs[11] * (0.45704580 * z * (4.0 * yy - xx - zz)) +
      shCoeffs[12] * (0.37317633 * y * (2.0 * yy - 3.0 * xx - 3.0 * zz)) +
      shCoeffs[13] * (0.45704580 * x * (4.0 * yy - xx - zz)) +
      shCoeffs[14] * (1.44530572 * (xx - zz) * y) +
      shCoeffs[15] * (0.59004359 * (xx - 3.0 * zz) * x);
  }
  return max(c, vec3(0.0));
}
`;

// ─── WebGPU WGSL 同源双模式 SH 求值代码段 ───
export const WGSL_SH_EVAL_SNIPPET = /* wgsl */ `
struct FtShUniforms {
  coeffs: array<vec4<f32>, 16>, // rgb = sh coeff, coeffs[0].w = shMode (0=SH9, 1=SH16)
};

fn evaluateFtShEnvironment(n: vec3<f32>, sh: FtShUniforms) -> vec3<f32> {
  let d = normalize(n);
  let x = d.x; let y = d.y; let z = d.z;
  let xx = x * x; let yy = y * y; let zz = z * z;
  var c =
    sh.coeffs[0].rgb * 0.28209479 +
    sh.coeffs[1].rgb * (0.48860251 * z) +
    sh.coeffs[2].rgb * (0.48860251 * y) +
    sh.coeffs[3].rgb * (0.48860251 * x) +
    sh.coeffs[4].rgb * (1.09254843 * x * z) +
    sh.coeffs[5].rgb * (1.09254843 * z * y) +
    sh.coeffs[6].rgb * (0.31539157 * (2.0 * yy - xx - zz)) +
    sh.coeffs[7].rgb * (1.09254843 * x * y) +
    sh.coeffs[8].rgb * (0.54627422 * (xx - zz));
  if (sh.coeffs[0].w > 0.5) {
    c +=
      sh.coeffs[9].rgb  * (0.59004359 * (3.0 * xx - zz) * z) +
      sh.coeffs[10].rgb * (2.89061144 * x * z * y) +
      sh.coeffs[11].rgb * (0.45704580 * z * (4.0 * yy - xx - zz)) +
      sh.coeffs[12].rgb * (0.37317633 * y * (2.0 * yy - 3.0 * xx - 3.0 * zz)) +
      sh.coeffs[13].rgb * (0.45704580 * x * (4.0 * yy - xx - zz)) +
      sh.coeffs[14].rgb * (1.44530572 * (xx - zz) * y) +
      sh.coeffs[15].rgb * (0.59004359 * (xx - 3.0 * zz) * x);
  }
  return max(c, vec3<f32>(0.0));
}
`;

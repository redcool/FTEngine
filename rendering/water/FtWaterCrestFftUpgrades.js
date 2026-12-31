// FtWaterCrestFftUpgrades.js — FTWater 2.1 对齐 Crest 思想的级联波长、浅水色散、高锐度有限差分法线与持久化拖尾白沫核（<=220L）。
// 100% 原创自研实现，零 DOM / 零 Three.js / 零商业源码拷贝。

const GRAVITY = 9.81;
const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));

/** 非谐波多级联波长（小风浪 ~11m / 中涌浪 ~47m / 远巨涌 ~193m / 4 级超长涌 ~520m），彻底打散周期锁死。 */
export const CREST_OCEAN_FFT_CASCADES = Object.freeze([11.0, 47.0, 193.0]);
export const CREST_OCEAN_FFT_CASCADES_4 = Object.freeze([11.0, 47.0, 193.0, 520.0]);

/**
 * 浅水色散关系求值：ω² = g·k·tanh(k·h)，含群速度导数 dω/dk。
 * 当 waterDepthMeters <= 0 或非有限数时自动退化为经典深水色散 ω = √(g·k)。
 */
export function computeShallowWaterDispersion(kLen, waterDepthMeters = 0, gravity = GRAVITY) {
  const k = Math.max(1e-7, Number(kLen) || 0);
  const g = Math.max(0.1, Number(gravity) || GRAVITY);
  const h = Number(waterDepthMeters);
  if (!Number.isFinite(h) || h <= 0.05) {
    const omega = Math.sqrt(g * k);
    return { omega, dOmegaDk: (0.5 * g) / Math.max(1e-6, omega), tanhKh: 1.0, phaseSpeed: omega / k };
  }
  const kh = Math.min(18.0, k * h);
  const th = Math.tanh(kh);
  const sech2 = Math.max(0, 1.0 - th * th);
  const omega = Math.sqrt(Math.max(1e-8, g * k * th));
  const dOmegaDk = (0.5 * g * (th + kh * sech2)) / Math.max(1e-6, omega);
  return { omega, dOmegaDk, tanhKh: th, phaseSpeed: omega / k };
}

/**
 * 计入水平 Choppy 折叠位移的 3D 有限差分高锐度综合法线求值器：
 * 通过 displaced tangent 叉积 T_z × T_x 精确捕捉陡峭浪尖曲率，避免仅用高度差分导致的尖峰发钝。
 */
export function computeFiniteDiffSharpNormalsCpu(dispX, dispY, dispZ, N, tileMeters) {
  const size = N * N;
  const twoStep = (2.0 * Math.max(1.0, tileMeters)) / N;
  const sharpSlopeX = new Float32Array(size);
  const sharpSlopeZ = new Float32Array(size);
  for (let y = 0; y < N; y += 1) {
    const ym = (y + N - 1) % N;
    const yp = (y + 1) % N;
    const row = y * N;
    for (let x = 0; x < N; x += 1) {
      const xm = (x + N - 1) % N;
      const xp = (x + 1) % N;
      const i = row + x;
      const txX = twoStep + (dispX[row + xp] - dispX[row + xm]);
      const txY = dispY[row + xp] - dispY[row + xm];
      const txZ = dispZ[row + xp] - dispZ[row + xm];
      const tzX = dispX[yp * N + x] - dispX[ym * N + x];
      const tzY = dispY[yp * N + x] - dispY[ym * N + x];
      const tzZ = twoStep + (dispZ[yp * N + x] - dispZ[ym * N + x]);
      // N = normalize(T_z × T_x) 指向 +Y 上方
      let nx = tzY * txZ - tzZ * txY;
      let ny = tzZ * txX - tzX * txZ;
      let nz = tzX * txY - tzY * txX;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const safeNy = Math.max(0.22 * twoStep * twoStep, ny);
      sharpSlopeX[i] = -nx / safeNy;
      sharpSlopeZ[i] = -nz / safeNy;
    }
  }
  return { sharpSlopeX, sharpSlopeZ };
}

/** 创建持久化拖尾海沫双缓冲状态（零热路径 GC）。 */
export function createPersistentFoamState(resolution = 64, cascadeCount = 3) {
  const N = Math.max(8, Math.trunc(resolution) || 64);
  const C = Math.max(1, Math.trunc(cascadeCount) || 3);
  const total = N * N * C;
  return {
    resolution: N,
    cascadeCount: C,
    current: new Float32Array(total),
    scratch: new Float32Array(total),
    reset() { this.current.fill(0); this.scratch.fill(0); },
  };
}

/**
 * 持久化拖尾海沫步进：在波峰破碎（Jacobian 阈值）时累积海沫，并按指数衰减 + 轻微 4 邻域扩散平滑消散，彻底消除瞬时闪灭。
 */
export function stepPersistentFoamCascadeCpu(foamState, cascadeIndex, instJacobianFoam, dtSeconds = 1 / 60, {
  fadeRate = 0.85,
  injectStrength = 3.8,
  diffusion = 0.18,
  flowU = 0,
  flowV = 0,
  tileMeters = 47.0,
} = {}) {
  const N = foamState.resolution;
  const slice = N * N;
  const base = cascadeIndex * slice;
  const dt = Math.max(0, Math.min(0.25, Number(dtSeconds) || 0));
  const decay = Math.exp(-Math.max(0.05, Number(fadeRate) || 0.85) * dt);
  const diffK = Math.min(0.22, Math.max(0, Number(diffusion) || 0) * dt * 6.0);
  const injScale = Math.max(0, Number(injectStrength) || 3.8) * Math.max(dt, 1 / 120);
  const shiftX = Math.round(((Number(flowU) || 0) * dt * N) / Math.max(1, tileMeters));
  const shiftY = Math.round(((Number(flowV) || 0) * dt * N) / Math.max(1, tileMeters));
  const cur = foamState.current;
  const tmp = foamState.scratch;

  for (let y = 0; y < N; y += 1) {
    const sy = ((y - shiftY) % N + N) % N;
    const sym = (sy + N - 1) % N;
    const syp = (sy + 1) % N;
    for (let x = 0; x < N; x += 1) {
      const sx = ((x - shiftX) % N + N) % N;
      const sxm = (sx + N - 1) % N;
      const sxp = (sx + 1) % N;
      const center = cur[base + sy * N + sx];
      const avg4 = 0.25 * (
        cur[base + sy * N + sxm] + cur[base + sy * N + sxp] +
        cur[base + sym * N + sx] + cur[base + syp * N + sx]
      );
      const diffused = center + (avg4 - center) * diffK;
      const inst = instJacobianFoam[y * N + x];
      // 既保留瞬时折浪峰值，又随时间平滑拖尾消散
      tmp[base + y * N + x] = clamp01(Math.max(diffused * decay + inst * injScale, inst * 0.92));
    }
  }
  cur.set(tmp.subarray(base, base + slice), base);
  return cur.subarray(base, base + slice);
}

export const WGSL_OCEAN_PERSISTENT_FOAM_COMPUTE = /* wgsl */ `
struct PersistentFoamUniforms {
  res : u32,
  cascadeCount : u32,
  dtSec : f32,
  fadeRate : f32,
  injectStrength : f32,
  diffusion : f32,
  flowU : f32,
  flowV : f32,
};

@group(0) @binding(0) var<uniform> uFoam : PersistentFoamUniforms;
@group(0) @binding(1) var<storage, read> prevFoam : array<f32>;
@group(0) @binding(2) var<storage, read> instJacFoam : array<f32>;
@group(0) @binding(3) var<storage, read_write> nextFoam : array<f32>;

@compute @workgroup_size(8, 8, 1)
fn csUpdatePersistentFoam(@builtin(global_invocation_id) gid : vec3<u32>) {
  let N = uFoam.res;
  if (gid.x >= N || gid.y >= N || gid.z >= uFoam.cascadeCount) { return; }
  let base = gid.z * N * N;
  let xm = (gid.x + N - 1u) % N;
  let xp = (gid.x + 1u) % N;
  let ym = (gid.y + N - 1u) % N;
  let yp = (gid.y + 1u) % N;
  let idx = base + gid.y * N + gid.x;
  let c = prevFoam[idx];
  let avg4 = 0.25 * (
    prevFoam[base + gid.y * N + xm] + prevFoam[base + gid.y * N + xp] +
    prevFoam[base + ym * N + gid.x] + prevFoam[base + yp * N + gid.x]
  );
  let decay = exp(-max(0.05, uFoam.fadeRate) * clamp(uFoam.dtSec, 0.0, 0.25));
  let diffK = min(0.22, max(0.0, uFoam.diffusion) * clamp(uFoam.dtSec, 0.0, 0.25) * 6.0);
  let inst = instJacFoam[idx];
  let merged = (c + (avg4 - c) * diffK) * decay + inst * uFoam.injectStrength * max(uFoam.dtSec, 0.0083);
  nextFoam[idx] = clamp(max(merged, inst * 0.92), 0.0, 1.0);
}
`;

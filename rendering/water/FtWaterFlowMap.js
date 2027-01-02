// FtWaterFlowMap.js — FTWater 2.1 双相位交叉混合 FlowMap 水流场（静海 / 峡谷奔流绕石 / 漩涡回流，L2 rendering/water · <=220L）。
// 编码契约：R=flowU*0.5+0.5, G=flowV*0.5+0.5, B=相位抖动噪声 [0..1]（消除半周期脉冲感）, A=流速遮罩。

import { resolveRenderingBackend, makeBackendDataTexture } from '../../backend-adapter/index.js';

export const FT_WATER_FLOW_PRESETS = Object.freeze({
  STILL_OCEAN: 'still_ocean',
  RIVER_CURRENT: 'river_current',
  WHIRLPOOL_EDDY: 'whirlpool_eddy',
});

export const FT_WATER_FLOW_DEFAULTS = Object.freeze({
  preset: FT_WATER_FLOW_PRESETS.STILL_OCEAN,
  flowStrength: 0.45,
  flowSpeed: 0.28,
  bounds: Object.freeze([-24.5, -68.6, 56.0, 11.2]),
});

const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
const fract = (v) => v - Math.floor(v);

function hash2d(ix, iy, p) {
  const x = ((ix % p) + p) % p;
  const y = ((iy % p) + p) % p;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function tileableNoise(u, v, freq) {
  const x = u * freq, y = v * freq;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2d(ix, iy, freq), b = hash2d(ix + 1, iy, freq);
  const c = hash2d(ix, iy + 1, freq), d = hash2d(ix + 1, iy + 1, freq);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/**
 * 标准双相位交叉混合 FlowMap 求解器（CPU 同源参考）：
 * phase0 = fract(t), phase1 = fract(t + 0.5), w1 = abs(2 * phase0 - 1), w0 = 1 - w1（严格 w0 + w1 === 1 且在跳变点权重严格归零）。
 */
export function evaluateFlowMapDualPhaseCpu(timeSeconds, flowVec = [0, 0], phaseNoise = 0, {
  flowSpeed = FT_WATER_FLOW_DEFAULTS.flowSpeed,
  flowStrength = FT_WATER_FLOW_DEFAULTS.flowStrength,
} = {}) {
  const t = (Number(timeSeconds) || 0) * Math.max(0.01, Number(flowSpeed) || 0.28) + clamp01(Number(phaseNoise) || 0);
  const phase0 = fract(t);
  const phase1 = fract(t + 0.5);
  const weight1 = Math.abs(2.0 * phase0 - 1.0);
  const weight0 = 1.0 - weight1;
  const fx = Number(flowVec[0]) || 0;
  const fz = Number(flowVec[1]) || 0;
  const str = Number.isFinite(Number(flowStrength)) ? Number(flowStrength) : 0.45;
  return {
    phase0,
    phase1,
    weight0,
    weight1,
    uvOffset0: [-fx * (phase0 - 0.5) * str, -fz * (phase0 - 0.5) * str],
    uvOffset1: [-fx * (phase1 - 0.5) * str, -fz * (phase1 - 0.5) * str],
  };
}

/** 潜在流绕柱偏转（令峡谷奔流自然绕开水中礁岩与方台）。 */
function deflectAroundObstacle(vx, vz, wx, wz, ox, oz, radius) {
  const dx = wx - ox, dz = wz - oz;
  const r2 = Math.max(0.25, dx * dx + dz * dz);
  const rad2 = radius * radius;
  if (r2 > rad2 * 9.0) return [vx, vz];
  const scale = Math.min(0.92, rad2 / r2);
  const dot = (vx * dx + vz * dz) / r2;
  const rx = vx - scale * (2.0 * dot * dx - vx * 0.25);
  const rz = vz - scale * (2.0 * dot * dz - vz * 0.25);
  const len = Math.hypot(rx, rz) || 1;
  const baseLen = Math.hypot(vx, vz) || 1;
  const damp = r2 < rad2 ? 0.35 : 1.0;
  return [(rx / len) * baseLen * damp, (rz / len) * baseLen * damp];
}

/**
 * 评估指定世界坐标 (wx, wz) 处的预设水流矢量与速度遮罩。
 */
export function evaluateFlowFieldAtWorld(preset, wx, wz, bounds = FT_WATER_FLOW_DEFAULTS.bounds) {
  const minX = bounds[0], minZ = bounds[1], maxX = bounds[2], maxZ = bounds[3];
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  if (preset === FT_WATER_FLOW_PRESETS.RIVER_CURRENT) {
    // 峡谷主河道水流 + 轻微蜿蜒 + 绕过中心石堰 (2.3, -2.2) 与左前暗礁 (-4.8, 3.6)
    const meander = Math.sin(wx * 0.08 + wz * 0.04) * 0.22;
    let vx = 0.86;
    let vz = 0.34 + meander;
    [vx, vz] = deflectAroundObstacle(vx, vz, wx, wz, 2.3, -2.2, 4.8);
    [vx, vz] = deflectAroundObstacle(vx, vz, wx, wz, -4.8, 3.6, 2.8);
    const mag = Math.hypot(vx, vz);
    const cap = mag > 1.0 ? 1.0 / mag : 1.0;
    return { u: vx * cap, v: vz * cap, speedMask: clamp01(mag) };
  }
  if (preset === FT_WATER_FLOW_PRESETS.WHIRLPOOL_EDDY) {
    // 漩涡回流中心对齐展示视野中央 (-0.5, -1.8)，切向旋转 + 轻微向心卷吸 + 静眼衰减
    const ex = -0.5, ez = -1.8;
    const dx = wx - ex, dz = wz - ez;
    const dist = Math.hypot(dx, dz);
    const outerR = Math.max(12.0, Math.min(maxX - minX, maxZ - minZ) * 0.28);
    const eyeR = 1.6;
    if (dist < 1e-4) return { u: 0, v: 0, speedMask: 0 };
    const normD = dist / outerR;
    const radialEnv = dist < eyeR ? (dist / eyeR) : Math.max(0, 1.0 - Math.max(0, normD - 0.15) * 0.82);
    const tx = -dz / dist, tz = dx / dist; // 切向旋转
    const ix = -dx / dist, iz = -dz / dist; // 向心卷吸
    const u = (tx * 0.86 + ix * 0.32) * radialEnv;
    const v = (tz * 0.86 + iz * 0.32) * radialEnv;
    return { u: Math.max(-1, Math.min(1, u)), v: Math.max(-1, Math.min(1, v)), speedMask: clamp01(radialEnv) };
  }
  // still_ocean: 轻柔大洋微风漂移，保持通透观感并确保拖动流速滑块清晰可见
  const drift = Math.sin((wx - cx) * 0.05) * 0.05;
  return { u: 0.17 + drift, v: 0.11 - drift * 0.5, speedMask: 0.68 };
}

/** 生成程序化 RGBA8 FlowMap 纹理缓冲（RG=流向, B=相位抖动噪声, A=流速遮罩）。 */
export function buildProceduralFlowMapBuffer({
  preset = FT_WATER_FLOW_PRESETS.STILL_OCEAN,
  size = 128,
  bounds = FT_WATER_FLOW_DEFAULTS.bounds,
} = {}) {
  const N = Math.max(16, Math.min(512, Math.trunc(size) || 128));
  const data = new Uint8Array(N * N * 4);
  const minX = bounds[0], minZ = bounds[1], spanX = bounds[2] - minX, spanZ = bounds[3] - minZ;
  for (let y = 0; y < N; y += 1) {
    const v = (y + 0.5) / N;
    const wz = minZ + v * spanZ;
    for (let x = 0; x < N; x += 1) {
      const u = (x + 0.5) / N;
      const wx = minX + u * spanX;
      const f = evaluateFlowFieldAtWorld(preset, wx, wz, bounds);
      const jitter = tileableNoise(u, v, 8) * 0.65 + tileableNoise(u, v, 16) * 0.35;
      const o = (y * N + x) * 4;
      data[o] = Math.round(clamp01(f.u * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round(clamp01(f.v * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round(clamp01(jitter) * 255);
      data[o + 3] = Math.round(clamp01(f.speedMask) * 255);
    }
  }
  return { preset, size: N, bounds: [...bounds], data };
}

/** 创建或更新后端 DataTexture FlowMap（零 DOM，兼容 Three.js 与 IFtWeb3dBackendDriver，支持热切预设）。 */
export function createFtWaterFlowMapTexture(backendOrThree, {
  preset = FT_WATER_FLOW_PRESETS.STILL_OCEAN,
  size = 128,
  bounds = FT_WATER_FLOW_DEFAULTS.bounds,
} = {}) {
  const pack = buildProceduralFlowMapBuffer({ preset, size, bounds });
  const ctx = resolveRenderingBackend(backendOrThree, backendOrThree);
  if (!ctx.hasBackend) return { texture: null, pack };
  const tex = makeBackendDataTexture(ctx, {
    data: pack.data, width: pack.size, height: pack.size,
    format: 'rgba', type: 'unsigned_byte', wrapS: 'clamp', wrapT: 'clamp',
    minFilter: 'linear', magFilter: 'linear', generateMipmaps: false,
  });
  return { texture: tex, pack };
}

export const GLSL300_FTWATER_FLOWMAP_SNIPPET = /* glsl */ `
void ftEvalFlowDualPhase(vec2 flowDir, float phaseNoise, float t, float flowSpeed, float flowStrength, out vec2 uvOff0, out vec2 uvOff1, out float blendW) {
  float ph = t * max(0.01, flowSpeed) + phaseNoise;
  float p0 = fract(ph);
  float p1 = fract(ph + 0.5);
  blendW = abs(2.0 * p0 - 1.0);
  uvOff0 = -flowDir * ((p0 - 0.5) * flowStrength);
  uvOff1 = -flowDir * ((p1 - 0.5) * flowStrength);
}
`;

export const WGSL_FTWATER_FLOWMAP_SNIPPET = /* wgsl */ `
struct FtFlowDualPhase {
  uvOff0 : vec2<f32>,
  uvOff1 : vec2<f32>,
  blendW : f32,
};
fn ftEvalFlowDualPhase(flowDir : vec2<f32>, phaseNoise : f32, t : f32, flowSpeed : f32, flowStrength : f32) -> FtFlowDualPhase {
  let ph = t * max(0.01, flowSpeed) + phaseNoise;
  let p0 = fract(ph);
  let p1 = fract(ph + 0.5);
  var out : FtFlowDualPhase;
  out.blendW = abs(2.0 * p0 - 1.0);
  out.uvOff0 = -flowDir * ((p0 - 0.5) * flowStrength);
  out.uvOff1 = -flowDir * ((p1 - 0.5) * flowStrength);
  return out;
}
`;

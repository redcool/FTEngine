// FtVfxGraphSchema.js — L0 FT-GPU-Particle (ft-gpu-particle) 粒子模块栈声明式 Schema、曲线重采样与火焰/浓烟预设配方（零 DOM/Three · <=140L）。

import { FT_VFX_CURVE_STOPS } from './FtGpuVfxWgsl.js';

export const FT_VFX_MODULE_TYPES = Object.freeze({
  SPAWN_RATE: 'SpawnRate',
  SPAWN_BURST: 'SpawnBurst',
  INIT_SPHERE: 'InitSphere',
  INIT_CONE_VELOCITY: 'InitConeVelocity',
  GRAVITY: 'Gravity',
  CURL_NOISE_WIND: 'CurlNoiseWind',
  DRAG: 'Drag',
  SIZE_OVER_LIFE: 'SizeOverLife',
  COLOR_OVER_LIFE: 'ColorOverLife',
});

/** 商业级 FT-GPU-Particle 预设配方（火焰、浓烟），供实机演示与单测直接复用。 */
export const FT_VFX_PRESET_GRAPHS = Object.freeze({
  fire: Object.freeze({
    name: 'FT_GpuParticle_FirePlume',
    lifetimeMin: 0.7, lifetimeMax: 1.4, baseSizeMin: 0.25, baseSizeMax: 0.55,
    modules: [
      { type: FT_VFX_MODULE_TYPES.SPAWN_RATE, rate: 1800 },
      { type: FT_VFX_MODULE_TYPES.SPAWN_BURST, count: 600, time: 0 },
      { type: FT_VFX_MODULE_TYPES.INIT_SPHERE, radius: 0.45 },
      { type: FT_VFX_MODULE_TYPES.INIT_CONE_VELOCITY, direction: [0, 1, 0], halfAngleDeg: 22, speedMin: 1.8, speedMax: 4.6 },
      { type: FT_VFX_MODULE_TYPES.GRAVITY, vector: [0, 1.4, 0] },
      { type: FT_VFX_MODULE_TYPES.CURL_NOISE_WIND, wind: [0.9, 0, 0.2], strength: 2.2, frequency: 0.75, timeScale: 1.2 },
      { type: FT_VFX_MODULE_TYPES.DRAG, coefficient: 0.45 },
      { type: FT_VFX_MODULE_TYPES.SIZE_OVER_LIFE, stops: [0.4, 0.85, 1.0, 0.95, 0.78, 0.55, 0.28, 0.05] },
      { type: FT_VFX_MODULE_TYPES.COLOR_OVER_LIFE, stops: [
        [1.0, 0.95, 0.7, 0.95], [1.0, 0.65, 0.18, 0.92], [0.95, 0.34, 0.06, 0.85], [0.75, 0.16, 0.04, 0.7],
        [0.42, 0.12, 0.08, 0.52], [0.22, 0.18, 0.16, 0.34], [0.14, 0.14, 0.14, 0.16], [0.08, 0.08, 0.08, 0.0],
      ] },
    ],
  }),
  smoke: Object.freeze({
    name: 'FT_GpuParticle_SmokeColumn',
    lifetimeMin: 1.8, lifetimeMax: 3.2, baseSizeMin: 0.5, baseSizeMax: 1.1,
    modules: [
      { type: FT_VFX_MODULE_TYPES.SPAWN_RATE, rate: 900 },
      { type: FT_VFX_MODULE_TYPES.INIT_SPHERE, radius: 0.65 },
      { type: FT_VFX_MODULE_TYPES.INIT_CONE_VELOCITY, direction: [0, 1, 0], halfAngleDeg: 32, speedMin: 0.8, speedMax: 2.0 },
      { type: FT_VFX_MODULE_TYPES.GRAVITY, vector: [0, 0.45, 0] },
      { type: FT_VFX_MODULE_TYPES.CURL_NOISE_WIND, wind: [1.6, 0, -0.4], strength: 1.4, frequency: 0.45, timeScale: 0.7 },
      { type: FT_VFX_MODULE_TYPES.DRAG, coefficient: 0.6 },
      { type: FT_VFX_MODULE_TYPES.SIZE_OVER_LIFE, stops: [0.35, 0.65, 0.95, 1.25, 1.5, 1.75, 1.95, 2.1] },
      { type: FT_VFX_MODULE_TYPES.COLOR_OVER_LIFE, stops: [
        [0.26, 0.25, 0.24, 0.0], [0.3, 0.29, 0.28, 0.55], [0.34, 0.33, 0.32, 0.6], [0.38, 0.38, 0.37, 0.52],
        [0.42, 0.42, 0.41, 0.42], [0.46, 0.46, 0.46, 0.28], [0.5, 0.5, 0.5, 0.12], [0.52, 0.52, 0.52, 0.0],
      ] },
    ],
  }),
});

function finite(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, lo, hi) { return value < lo ? lo : (value > hi ? hi : value); }

/** 将任意长度标量关键帧数组重采样为固定 8 段查表（与 WGSL sizeCurve0/1 对齐）。 */
export function resampleScalarCurve8(stops, fallbackValue = 1.0) {
  const table = new Float32Array(FT_VFX_CURVE_STOPS);
  const src = Array.isArray(stops) && stops.length > 0 ? stops : [fallbackValue];
  for (let i = 0; i < FT_VFX_CURVE_STOPS; i += 1) {
    const pos = src.length === 1 ? 0 : (i / (FT_VFX_CURVE_STOPS - 1)) * (src.length - 1);
    const i0 = Math.floor(pos), i1 = Math.min(src.length - 1, i0 + 1), frac = pos - i0;
    table[i] = finite(src[i0], fallbackValue) * (1 - frac) + finite(src[i1], fallbackValue) * frac;
  }
  return table;
}

/** 将任意长度 RGBA 关键帧数组重采样为固定 8×4 查表（与 WGSL colorCurve 对齐）。 */
export function resampleColorCurve8(stops) {
  const table = new Float32Array(FT_VFX_CURVE_STOPS * 4);
  const src = Array.isArray(stops) && stops.length > 0 ? stops : [[1, 1, 1, 1], [1, 1, 1, 0]];
  for (let i = 0; i < FT_VFX_CURVE_STOPS; i += 1) {
    const pos = src.length === 1 ? 0 : (i / (FT_VFX_CURVE_STOPS - 1)) * (src.length - 1);
    const i0 = Math.floor(pos), i1 = Math.min(src.length - 1, i0 + 1), frac = pos - i0;
    const c0 = src[i0] || [1, 1, 1, 1], c1 = src[i1] || c0;
    for (let ch = 0; ch < 4; ch += 1) {
      table[i * 4 + ch] = clamp(finite(c0[ch], 1) * (1 - frac) + finite(c1[ch], 1) * frac, 0, 4);
    }
  }
  return table;
}

/** 编译声明式 FT-GPU-Particle 模块栈为扁平确定性执行参数（零运行期分支遍历）。 */
export function compileVfxGraphSpec(graphSpec = FT_VFX_PRESET_GRAPHS.fire) {
  const spec = graphSpec && typeof graphSpec === 'object' ? graphSpec : FT_VFX_PRESET_GRAPHS.fire;
  const compiled = {
    name: String(spec.name || 'FtGpuVfxGraph'),
    lifetimeMin: Math.max(0.05, finite(spec.lifetimeMin, 0.8)),
    lifetimeMax: Math.max(0.05, finite(spec.lifetimeMax, 1.6)),
    baseSizeMin: Math.max(0.01, finite(spec.baseSizeMin, 0.2)),
    baseSizeMax: Math.max(0.01, finite(spec.baseSizeMax, 0.5)),
    spawnRate: 0, bursts: [], sphereRadius: 0.25, coneDirection: [0, 1, 0], coneHalfAngleRad: (20 * Math.PI) / 180,
    speedMin: 1.0, speedMax: 3.0, gravity: [0, -9.8, 0], wind: [0, 0, 0],
    curlStrength: 0, curlFrequency: 0.5, curlTimeScale: 1.0, drag: 0.1,
    floorEnabled: Boolean(spec.floorEnabled), floorY: finite(spec.floorY, 0),
    bounceRestitution: clamp(finite(spec.bounceRestitution, 0.35), 0, 0.98),
    sizeCurve: resampleScalarCurve8([1, 0.2], 1),
    colorCurve: resampleColorCurve8([[1, 1, 1, 1], [1, 1, 1, 0]]),
  };
  if (compiled.lifetimeMax < compiled.lifetimeMin) compiled.lifetimeMax = compiled.lifetimeMin;
  if (compiled.baseSizeMax < compiled.baseSizeMin) compiled.baseSizeMax = compiled.baseSizeMin;

  const modules = Array.isArray(spec.modules) ? spec.modules : [];
  for (let i = 0; i < modules.length; i += 1) {
    const mod = modules[i];
    if (!mod || typeof mod !== 'object') continue;
    if (mod.type === FT_VFX_MODULE_TYPES.SPAWN_RATE) compiled.spawnRate = Math.max(0, finite(mod.rate, 0));
    else if (mod.type === FT_VFX_MODULE_TYPES.SPAWN_BURST) compiled.bursts.push({ count: Math.max(0, Math.trunc(finite(mod.count, 0))), time: Math.max(0, finite(mod.time, 0)) });
    else if (mod.type === FT_VFX_MODULE_TYPES.INIT_SPHERE) compiled.sphereRadius = Math.max(0, finite(mod.radius, 0.25));
    else if (mod.type === FT_VFX_MODULE_TYPES.INIT_CONE_VELOCITY) {
      const dir = Array.isArray(mod.direction) ? mod.direction : [0, 1, 0];
      const len = Math.hypot(finite(dir[0], 0), finite(dir[1], 1), finite(dir[2], 0)) || 1;
      compiled.coneDirection = [finite(dir[0], 0) / len, finite(dir[1], 1) / len, finite(dir[2], 0) / len];
      compiled.coneHalfAngleRad = (clamp(finite(mod.halfAngleDeg, 20), 0, 180) * Math.PI) / 180;
      compiled.speedMin = Math.max(0, finite(mod.speedMin, 1));
      compiled.speedMax = Math.max(compiled.speedMin, finite(mod.speedMax, compiled.speedMin));
    } else if (mod.type === FT_VFX_MODULE_TYPES.GRAVITY) {
      compiled.gravity = Array.isArray(mod.vector) ? [finite(mod.vector[0], 0), finite(mod.vector[1], -9.8), finite(mod.vector[2], 0)] : [0, -9.8, 0];
    } else if (mod.type === FT_VFX_MODULE_TYPES.CURL_NOISE_WIND) {
      compiled.wind = Array.isArray(mod.wind) ? [finite(mod.wind[0], 0), finite(mod.wind[1], 0), finite(mod.wind[2], 0)] : [0, 0, 0];
      compiled.curlStrength = Math.max(0, finite(mod.strength, 0));
      compiled.curlFrequency = Math.max(0.01, finite(mod.frequency, 0.5));
      compiled.curlTimeScale = finite(mod.timeScale, 1.0);
    } else if (mod.type === FT_VFX_MODULE_TYPES.DRAG) compiled.drag = Math.max(0, finite(mod.coefficient, 0));
    else if (mod.type === FT_VFX_MODULE_TYPES.SIZE_OVER_LIFE) compiled.sizeCurve = resampleScalarCurve8(mod.stops, 1);
    else if (mod.type === FT_VFX_MODULE_TYPES.COLOR_OVER_LIFE) compiled.colorCurve = resampleColorCurve8(mod.stops);
  }
  return compiled;
}

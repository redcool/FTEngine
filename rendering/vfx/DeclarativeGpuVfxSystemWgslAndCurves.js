// DeclarativeGpuVfxSystemWgslAndCurves.js — 5 段式声明式 GPU VFX 曲线/渐变采样、PRNG 与 16B 对齐 WGSL Compute 契约构建器（L2 · <=160L）。
// 单一职责：提供与粒子实例状态解耦的数学采样工具与 FT-GPU-Particle 16B std430/WGSL 契约生成。

import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';
import { VFX_RECIPE_MECH_MUZZLE_SPARKS, validateVfxRecipe } from './VfxRecipeSchema.js';

export function sanitizeVfxFinite(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function clampVfxScalar(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

export function createVfxSeededRng(seed = 20261210) {
  let state = (Math.trunc(seed) || 20261210) >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export function sampleVfxScalarCurve(keys, t) {
  if (!keys || keys.length === 0) return 1;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i], b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const u = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return a.v + (b.v - a.v) * u;
    }
  }
  return last.v;
}

export function sampleVfxColorGradientRgbInto(rgbStops, t, outRgb) {
  if (!rgbStops || rgbStops.length === 0) { outRgb[0] = 1; outRgb[1] = 1; outRgb[2] = 1; return; }
  if (t <= rgbStops[0].t) { outRgb[0] = rgbStops[0].r; outRgb[1] = rgbStops[0].g; outRgb[2] = rgbStops[0].b; return; }
  const last = rgbStops[rgbStops.length - 1];
  if (t >= last.t) { outRgb[0] = last.r; outRgb[1] = last.g; outRgb[2] = last.b; return; }
  for (let i = 0; i < rgbStops.length - 1; i += 1) {
    const a = rgbStops[i], b = rgbStops[i + 1];
    if (t >= a.t && t <= b.t) {
      const u = (t - a.t) / Math.max(1e-6, b.t - a.t);
      outRgb[0] = a.r + (b.r - a.r) * u;
      outRgb[1] = a.g + (b.g - a.g) * u;
      outRgb[2] = a.b + (b.b - a.b) * u;
      return;
    }
  }
  outRgb[0] = last.r; outRgb[1] = last.g; outRgb[2] = last.b;
}

/**
 * 为 5 段式声明式 VFX 配方生成 WebGPU Compute Shader 契约（16B 对齐 Particle & Params 布局）。
 */
export function buildDeclarativeVfxComputeContract(rawRecipe) {
  const checked = validateVfxRecipe(rawRecipe || VFX_RECIPE_MECH_MUZZLE_SPARKS);
  const recipe = checked.recipe || validateVfxRecipe(VFX_RECIPE_MECH_MUZZLE_SPARKS).recipe;
  const gravity = recipe.forces.gravity;

  const wgsl = composeShaderSource({
    target: 'wgsl',
    header: `// Auto-generated 5-Stage Declarative FT-GPU-Particle Compute Shader (${recipe.recipeId})\n// Stages: spawn -> init -> forces -> overLifetime -> render`,
    modules: ['thread', 'noise'],
    body: /* wgsl */ `
struct VfxParticle {
  posAge: vec4<f32>,      // xyz = worldPos, w = ageSec
  velLife: vec4<f32>,     // xyz = velocity, w = lifetimeSec
  sizeSpinSeed: vec4<f32>,// x = baseSize, y = currentSize, z = spinRad, w = seed
  colorAlpha: vec4<f32>,  // rgb = color, a = alpha
};

struct VfxSimUniforms {
  dtElapsed: vec4<f32>,      // x = dt, y = elapsed, z = drag, w = curlStrength
  gravityWind: vec4<f32>,    // xyz = gravity, w = windStrength
  windDirField: vec4<f32>,   // xyz = windDir, w = interactiveFieldFactor
  originShift: vec4<f32>,    // xyz = originShiftDelta, w = activeCount
};

@group(0) @binding(0) var<storage, read_write> particles: array<VfxParticle>;
@group(0) @binding(1) var<uniform> sim: VfxSimUniforms;

@compute @workgroup_size(64)
fn cs_vfx_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (ftIsOutOfBounds1D(idx, arrayLength(&particles))) { return; }
  var p = particles[idx];
  if (p.velLife.w <= 0.0) { return; }

  // 100m Floating Origin Shift
  p.posAge = vec4<f32>(p.posAge.xyz + sim.originShift.xyz, p.posAge.w + sim.dtElapsed.x);
  if (p.posAge.w >= p.velLife.w) {
    p.velLife.w = 0.0;
    p.colorAlpha.w = 0.0;
    particles[idx] = p;
    return;
  }

  let dt = sim.dtElapsed.x;
  let lifeT = clamp(p.posAge.w / max(0.0001, p.velLife.w), 0.0, 1.0);
  // Stage 3: forces (gravity + global wind + curl + drag)
  var accel = sim.gravityWind.xyz + sim.windDirField.xyz * sim.gravityWind.w;
  accel = accel + ftHashCurl3D(p.posAge.xyz, sim.dtElapsed.y) * sim.dtElapsed.w;
  var vel = (p.velLife.xyz + accel * dt) * pow(sim.dtElapsed.z, dt * 60.0);
  p.velLife = vec4<f32>(vel, p.velLife.w);
  p.posAge = vec4<f32>(p.posAge.xyz + vel * dt, p.posAge.w);

  // Stage 4: overLifetime (size & alpha envelope)
  p.sizeSpinSeed.y = p.sizeSpinSeed.x * (1.0 - 0.85 * lifeT);
  p.colorAlpha.w = clamp(1.0 - lifeT, 0.0, 1.0);
  particles[idx] = p;
}
`,
  });

  const dispatchPlan = computeDispatchDimensions(recipe.maxParticles, 1, 1, 64);

  return {
    recipeId: recipe.recipeId,
    entryPoint: 'cs_vfx_step',
    workgroupSize: 64,
    workgroupsX: dispatchPlan.x,
    dispatchSkipped: dispatchPlan.skipped,
    particleStrideBytes: 64,
    uniformStrideBytes: 64,
    maxParticles: recipe.maxParticles,
    renderMode: recipe.render.mode,
    blendMode: recipe.render.blend,
    softDepth: recipe.render.softDepth,
    defaultGravity: [...gravity],
    wgsl,
  };
}

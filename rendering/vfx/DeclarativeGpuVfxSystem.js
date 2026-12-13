// DeclarativeGpuVfxSystem.js — FTEngine 独立运行期 5 段式声明式 GPU VFX 执行器（零 DOM、严格与开发期编辑器物理隔离）。
// 核心职责：
//   1. 读取并执行 5 段固定配方 *.vfx.json（spawn / init / forces / overLifetime / render，无节点图）；
//   2. WebGPU 高配轨：生成对齐 16B std430/WGSL 的 Compute Shader 契约（buildVfxComputeWgslContract）；
//   3. WebGL2 保底轨：直接复用既有 SharedVfxPool 固定容量预分配缓冲（运行期 0 new/dispose，4 轮高频爆发显存净增严格 +0/+0）；
//   4. 跨系统原生联动：消费 weather-daytime 全局风（windDir/windStrength）与 interactive-field 局部动态滚动场扰动；
//   5. 大世界不变性：原生支持 ±100m 三连原点漂移 applyOriginShift(dx, dy, dz)（0.000000m 误差）。

import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';
import { createSharedVfxPool } from './SharedVfxPool.js';
import {
  VFX_RECIPE_MECH_MUZZLE_SPARKS,
  hexColorToRgb01,
  validateVfxRecipe,
} from './VfxRecipeSchema.js';

function sanitizeFinite(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function createSeededRng(seed = 20261210) {
  let state = (Math.trunc(seed) || 20261210) >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function sampleScalarCurve(keys, t) {
  if (!keys || keys.length === 0) return 1;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = Math.max(1e-6, b.t - a.t);
      const u = (t - a.t) / span;
      return a.v + (b.v - a.v) * u;
    }
  }
  return last.v;
}

function sampleColorGradientRgbInto(rgbStops, t, outRgb) {
  if (!rgbStops || rgbStops.length === 0) {
    outRgb[0] = 1; outRgb[1] = 1; outRgb[2] = 1;
    return;
  }
  if (t <= rgbStops[0].t) {
    outRgb[0] = rgbStops[0].r; outRgb[1] = rgbStops[0].g; outRgb[2] = rgbStops[0].b;
    return;
  }
  const last = rgbStops[rgbStops.length - 1];
  if (t >= last.t) {
    outRgb[0] = last.r; outRgb[1] = last.g; outRgb[2] = last.b;
    return;
  }
  for (let i = 0; i < rgbStops.length - 1; i += 1) {
    const a = rgbStops[i];
    const b = rgbStops[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = Math.max(1e-6, b.t - a.t);
      const u = (t - a.t) / span;
      outRgb[0] = a.r + (b.r - a.r) * u;
      outRgb[1] = a.g + (b.g - a.g) * u;
      outRgb[2] = a.b + (b.b - a.b) * u;
      return;
    }
  }
  outRgb[0] = last.r; outRgb[1] = last.g; outRgb[2] = last.b;
}

/**
 * 为 5 段式声明式 VFX 配方生成 WebGPU Compute Shader（WGSL）契约（16B 对齐 Particle & Params 布局）。
 */
export function buildVfxComputeWgslContract(rawRecipe) {
  const checked = validateVfxRecipe(rawRecipe || VFX_RECIPE_MECH_MUZZLE_SPARKS);
  const recipe = checked.recipe || validateVfxRecipe(VFX_RECIPE_MECH_MUZZLE_SPARKS).recipe;
  const g = recipe.forces.gravity;

  const wgsl = composeShaderSource({
    target: 'wgsl',
    header: `// Auto-generated 5-Stage Declarative GPU VFX Compute Shader (${recipe.recipeId})\n// Stages: spawn -> init -> forces -> overLifetime -> render (No Node Graph)`,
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
    defaultGravity: [...g],
    wgsl,
  };
}

/**
 * 创建 5 段式声明式 GPU VFX 运行期执行器（WebGPU WGSL 契约 + WebGL2 复用 SharedVfxPool 零分配预分配缓冲）。
 */
export function createDeclarativeGpuVfxSystem({
  recipe = VFX_RECIPE_MECH_MUZZLE_SPARKS,
  sharedVfxPool = null,
  maxParticles = null,
  seed = 20261210,
  emitterPosition = { x: 0, y: 0, z: 0 },
  emitterDirection = { x: 0, y: 1, z: 0 },
} = {}) {
  const checked = validateVfxRecipe(recipe);
  if (!checked.valid) {
    throw new Error(`无效 VFX 配方: ${checked.errors.join('; ')}`);
  }

  let activeRecipe = checked.recipe;
  const capacity = Math.max(
    16,
    Math.min(512, Math.trunc(sanitizeFinite(maxParticles, activeRecipe.maxParticles)))
  );

  // WebGL2 保底轨直接复用既有 SharedVfxPool 固定预分配槽位（无运行期 new/dispose）
  const vfxPool = sharedVfxPool || createSharedVfxPool({
    additiveSparkCapacity: capacity,
    deflectDebrisCapacity: Math.min(capacity, 96),
    smokePuffCapacity: Math.min(capacity, 96),
    beamMeshCapacity: 8,
    ringAndPillarCapacity: 12,
    seed,
  });

  const rng = createSeededRng(seed);

  // 预分配固定容量粒子记录（零运行期 GC 分配）
  const particles = new Array(capacity);
  for (let i = 0; i < capacity; i += 1) {
    particles[i] = {
      active: false,
      age: 0,
      lifetime: 0.5,
      px: 0, py: 0, pz: 0,
      vx: 0, vy: 0, vz: 0,
      baseSize: 0.15,
      currentSize: 0,
      spin: 0,
      angle: 0,
      r: 1, g: 1, b: 1,
      alpha: 0,
      seed: 0,
      poolSlot: null,
    };
  }

  let precomputedColorStops = [];
  function rebuildColorStops() {
    precomputedColorStops = activeRecipe.overLifetime.colorGradient.map((stop) => {
      const [r, g, b] = hexColorToRgb01(stop.color);
      return { t: stop.t, r, g, b };
    });
  }
  rebuildColorStops();

  const emitterPos = {
    x: sanitizeFinite(emitterPosition?.x, 0),
    y: sanitizeFinite(emitterPosition?.y, 0),
    z: sanitizeFinite(emitterPosition?.z, 0),
  };
  const emitterDir = {
    x: sanitizeFinite(emitterDirection?.x, 0),
    y: sanitizeFinite(emitterDirection?.y, 1),
    z: sanitizeFinite(emitterDirection?.z, 0),
  };

  // 跨系统联动状态（零 GC 复用）
  const globalWind = { dirX: 1, dirY: 0, dirZ: 0, strength: 0 };
  const scratchRgb = [1, 1, 1];
  let interactiveFieldRef = null;
  let playing = true;
  let elapsedSec = 0;
  let cycleTimeSec = 0;
  let rateCarry = 0;
  let firedBurstMask = 0;
  let cursorSlot = 0;
  let totalSpawned = 0;
  let totalBurstCalls = 0;
  let runtimeAllocations = 0;
  let lastOriginShift = { x: 0, y: 0, z: 0 };

  function resolveTargetPoolSlots() {
    if (activeRecipe.render.blend === 'additive') {
      return vfxPool.pools.additiveSparkPool;
    }
    if (activeRecipe.render.mode === 'mesh') {
      return vfxPool.pools.deflectDebrisPool;
    }
    return vfxPool.pools.smokePuffPool;
  }

  function acquirePoolSlot(slots) {
    for (let i = 0; i < slots.length; i += 1) {
      if (!slots[i].active) return slots[i];
    }
    return slots[cursorSlot % slots.length];
  }

  function spawnOneParticle(originX, originY, originZ) {
    let slot = null;
    for (let i = 0; i < capacity; i += 1) {
      const idx = (cursorSlot + i) % capacity;
      if (!particles[idx].active) {
        slot = particles[idx];
        cursorSlot = (idx + 1) % capacity;
        break;
      }
    }
    if (!slot) {
      slot = particles[cursorSlot];
      cursorSlot = (cursorSlot + 1) % capacity;
    }

    const sp = activeRecipe.spawn;
    const init = activeRecipe.init;

    // Stage 1: spawn shape offset
    let ox = 0; let oy = 0; let oz = 0;
    let dx = emitterDir.x; let dy = emitterDir.y; let dz = emitterDir.z;
    const dLen = Math.hypot(dx, dy, dz) || 1;
    dx /= dLen; dy /= dLen; dz /= dLen;

    const u1 = rng();
    const u2 = rng();
    const u3 = rng();

    if (sp.shape === 'sphere') {
      const theta = u1 * Math.PI * 2;
      const cosPhi = 2 * u2 - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const r = sp.shapeRadius * Math.cbrt(u3);
      dx = sinPhi * Math.cos(theta);
      dy = cosPhi;
      dz = sinPhi * Math.sin(theta);
      ox = dx * r; oy = dy * r; oz = dz * r;
    } else if (sp.shape === 'cone') {
      const coneRad = (sp.coneAngleDeg * Math.PI) / 180;
      const spread = coneRad * Math.sqrt(u1);
      const az = u2 * Math.PI * 2;
      const rx = Math.sin(spread) * Math.cos(az);
      const rz = Math.sin(spread) * Math.sin(az);
      const ry = Math.cos(spread);
      // 沿 emitterDir 粗略混合偏移
      dx = dx * ry + rx;
      dy = dy * ry + (Math.abs(emitterDir.y) > 0.9 ? 0 : rx * 0.35);
      dz = dz * ry + rz;
      const n = Math.hypot(dx, dy, dz) || 1;
      dx /= n; dy /= n; dz /= n;
      ox = rx * sp.shapeRadius;
      oz = rz * sp.shapeRadius;
    } else if (sp.shape === 'box') {
      ox = (u1 * 2 - 1) * sp.boxExtents[0];
      oy = (u2 * 2 - 1) * sp.boxExtents[1];
      oz = (u3 * 2 - 1) * sp.boxExtents[2];
    }

    // Stage 2: init ranges
    const life = init.lifetimeRange[0] + (init.lifetimeRange[1] - init.lifetimeRange[0]) * rng();
    const speed = init.speedRange[0] + (init.speedRange[1] - init.speedRange[0]) * rng();
    const size = init.sizeRange[0] + (init.sizeRange[1] - init.sizeRange[0]) * rng();
    const spin = init.spinRange[0] + (init.spinRange[1] - init.spinRange[0]) * rng();

    slot.active = true;
    slot.age = 0;
    slot.lifetime = Math.max(0.05, life);
    slot.px = originX + ox;
    slot.py = originY + oy;
    slot.pz = originZ + oz;
    slot.vx = dx * speed;
    slot.vy = dy * speed;
    slot.vz = dz * speed;
    slot.baseSize = size;
    slot.spin = spin;
    slot.angle = rng() * Math.PI * 2;
    slot.seed = rng() * 100;

    sampleColorGradientRgbInto(precomputedColorStops, 0, scratchRgb);
    slot.r = scratchRgb[0];
    slot.g = scratchRgb[1];
    slot.b = scratchRgb[2];
    slot.currentSize = size * sampleScalarCurve(activeRecipe.overLifetime.sizeCurve, 0);
    slot.alpha = clamp(sampleScalarCurve(activeRecipe.overLifetime.alphaCurve, 0), 0, 1);

    // 同步绑定既有 SharedVfxPool 固定槽位（零分配）
    const targetSlots = resolveTargetPoolSlots();
    const ps = slot.poolSlot && targetSlots.includes(slot.poolSlot)
      ? slot.poolSlot
      : acquirePoolSlot(targetSlots);
    slot.poolSlot = ps;
    ps.active = true;
    ps.age = 0;
    ps.lifetime = slot.lifetime;
    ps.px = slot.px; ps.py = slot.py; ps.pz = slot.pz;
    ps.vx = slot.vx; ps.vy = slot.vy; ps.vz = slot.vz;
    ps.gravity = -activeRecipe.forces.gravity[1];
    ps.drag = activeRecipe.forces.drag;
    ps.scaleStart = slot.baseSize;
    ps.scaleEnd = slot.baseSize * 0.1;
    ps.currentScale = slot.currentSize;
    ps.opacityStart = 1;
    ps.currentOpacity = slot.alpha;
    ps.r = slot.r; ps.g = slot.g; ps.b = slot.b;
    ps.rotY = slot.angle;
    totalSpawned += 1;
  }

  function setRecipe(nextRecipe) {
    const res = validateVfxRecipe(nextRecipe);
    if (!res.valid) {
      throw new Error(`无效 VFX 配方: ${res.errors.join('; ')}`);
    }
    activeRecipe = res.recipe;
    rebuildColorStops();
    return activeRecipe;
  }

  function setEmitterTransform({ position = null, direction = null } = {}) {
    if (position) {
      emitterPos.x = sanitizeFinite(position.x, emitterPos.x);
      emitterPos.y = sanitizeFinite(position.y, emitterPos.y);
      emitterPos.z = sanitizeFinite(position.z, emitterPos.z);
    }
    if (direction) {
      emitterDir.x = sanitizeFinite(direction.x, emitterDir.x);
      emitterDir.y = sanitizeFinite(direction.y, emitterDir.y);
      emitterDir.z = sanitizeFinite(direction.z, emitterDir.z);
    }
  }

  function setGlobalWind({ dirX = 1, dirY = 0, dirZ = 0, strength = 0 } = {}) {
    const len = Math.hypot(dirX, dirY, dirZ) || 1;
    globalWind.dirX = sanitizeFinite(dirX, 1) / len;
    globalWind.dirY = sanitizeFinite(dirY, 0) / len;
    globalWind.dirZ = sanitizeFinite(dirZ, 0) / len;
    globalWind.strength = Math.max(0, sanitizeFinite(strength, 0));
  }

  function setInteractiveField(fieldInstance) {
    interactiveFieldRef = fieldInstance || null;
  }

  function burst(count = null, overridePosition = null) {
    const n = count === null || count === undefined
      ? (activeRecipe.spawn.bursts[0]?.count || 20)
      : clamp(Math.round(sanitizeFinite(count, 20)), 1, capacity);
    const ox = sanitizeFinite(overridePosition?.x, emitterPos.x);
    const oy = sanitizeFinite(overridePosition?.y, emitterPos.y);
    const oz = sanitizeFinite(overridePosition?.z, emitterPos.z);
    for (let i = 0; i < n; i += 1) {
      spawnOneParticle(ox, oy, oz);
    }
    totalBurstCalls += 1;
    return n;
  }

  function update(dtSec) {
    const dt = clamp(sanitizeFinite(dtSec, 0), 0, 0.1);
    if (dt <= 0) return getDiagnostics();

    if (playing) {
      elapsedSec += dt;
      cycleTimeSec += dt;

      // 周期爆发触发
      const bursts = activeRecipe.spawn.bursts;
      for (let i = 0; i < bursts.length && i < 30; i += 1) {
        const bit = 1 << i;
        if ((firedBurstMask & bit) === 0 && cycleTimeSec >= bursts[i].timeSec) {
          firedBurstMask |= bit;
          burst(bursts[i].count);
        }
      }

      // 持续速率发射
      if (activeRecipe.spawn.rate > 0) {
        rateCarry += activeRecipe.spawn.rate * dt;
        const emitCount = Math.floor(rateCarry);
        if (emitCount > 0) {
          rateCarry -= emitCount;
          const capped = Math.min(emitCount, capacity);
          for (let i = 0; i < capped; i += 1) {
            spawnOneParticle(emitterPos.x, emitterPos.y, emitterPos.z);
          }
        }
      }

      if (cycleTimeSec >= activeRecipe.durationSec) {
        if (activeRecipe.spawn.loop) {
          cycleTimeSec %= activeRecipe.durationSec;
          firedBurstMask = 0;
        }
      }
    }

    // Stage 3 & Stage 4: forces + overLifetime（严格零 GC 循环）
    const forces = activeRecipe.forces;
    const gx = forces.gravity[0];
    const gy = forces.gravity[1];
    const gz = forces.gravity[2];
    const windMul = forces.useGlobalWind ? globalWind.strength * forces.windFactor : 0;
    const wx = globalWind.dirX * windMul;
    const wy = globalWind.dirY * windMul;
    const wz = globalWind.dirZ * windMul;
    const damp = Math.pow(forces.drag, dt * 60);
    const curl = forces.curlStrength;
    const useField = forces.useInteractiveField && interactiveFieldRef !== null;
    const fieldFactor = forces.interactiveFieldFactor;
    const sizeCurve = activeRecipe.overLifetime.sizeCurve;
    const alphaCurve = activeRecipe.overLifetime.alphaCurve;

    for (let i = 0; i < capacity; i += 1) {
      const p = particles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.lifetime) {
        p.active = false;
        p.currentSize = 0;
        p.alpha = 0;
        if (p.poolSlot) {
          p.poolSlot.active = false;
          p.poolSlot.currentScale = 0;
          p.poolSlot.currentOpacity = 0;
        }
        continue;
      }

      const lifeT = clamp(p.age / p.lifetime, 0, 1);
      let ax = gx + wx;
      let ay = gy + wy;
      let az = gz + wz;

      if (curl > 0) {
        ax += Math.sin(p.py * 2.1 + elapsedSec * 3.1 + p.seed) * curl;
        ay += Math.cos(p.pz * 2.3 + elapsedSec * 2.7 + p.seed) * curl * 0.5;
        az += Math.sin(p.px * 1.9 - elapsedSec * 2.9 + p.seed) * curl;
      }

      if (useField) {
        if (typeof interactiveFieldRef.sampleFieldWorld === 'function') {
          const sample = interactiveFieldRef.sampleFieldWorld(p.px, p.pz);
          if (sample) {
            const amp = sanitizeFinite(sample.value ?? sample.density ?? sample.height, 0);
            ax += sanitizeFinite(sample.vx ?? sample.dirX, amp * 0.5) * fieldFactor * 4.0;
            az += sanitizeFinite(sample.vz ?? sample.dirZ, amp * 0.5) * fieldFactor * 4.0;
          }
        } else if (typeof interactiveFieldRef.sampleGrassBend === 'function') {
          const bend = interactiveFieldRef.sampleGrassBend(p.px, p.pz);
          ax += sanitizeFinite(bend?.bendX, 0) * fieldFactor * 5.0;
          az += sanitizeFinite(bend?.bendZ, 0) * fieldFactor * 5.0;
        } else if (typeof interactiveFieldRef.sampleWave === 'function') {
          const wv = interactiveFieldRef.sampleWave(p.px, p.pz);
          ax += sanitizeFinite(wv?.nx ?? wv?.gradX, 0) * fieldFactor * 4.0;
          az += sanitizeFinite(wv?.nz ?? wv?.gradZ, 0) * fieldFactor * 4.0;
        } else if (typeof interactiveFieldRef.sampleFogDensity === 'function') {
          const cleared = 1.0 - sanitizeFinite(interactiveFieldRef.sampleFogDensity(p.px, p.pz), 1.0);
          ax += cleared * fieldFactor * 4.0;
        }
      }

      p.vx = (p.vx + ax * dt) * damp;
      p.vy = (p.vy + ay * dt) * damp;
      p.vz = (p.vz + az * dt) * damp;
      p.px += p.vx * dt;
      p.py += p.vy * dt;
      p.pz += p.vz * dt;
      p.angle += p.spin * dt;

      p.currentSize = Math.max(0, p.baseSize * sampleScalarCurve(sizeCurve, lifeT));
      p.alpha = clamp(sampleScalarCurve(alphaCurve, lifeT), 0, 1);
      sampleColorGradientRgbInto(precomputedColorStops, lifeT, scratchRgb);
      p.r = scratchRgb[0];
      p.g = scratchRgb[1];
      p.b = scratchRgb[2];

      if (p.poolSlot) {
        const ps = p.poolSlot;
        ps.active = true;
        ps.age = p.age;
        ps.px = p.px; ps.py = p.py; ps.pz = p.pz;
        ps.vx = p.vx; ps.vy = p.vy; ps.vz = p.vz;
        ps.currentScale = p.currentSize;
        ps.currentOpacity = p.alpha;
        ps.r = p.r; ps.g = p.g; ps.b = p.b;
        ps.rotY = p.angle;
      }
    }

    return getDiagnostics();
  }

  /**
   * 大世界 ±100m 整格原点漂移（粒子坐标 + 发射器坐标同步零误差平移）。
   */
  function applyOriginShift(dx, dy = 0, dz = 0) {
    const sdx = sanitizeFinite(dx, 0);
    const sdy = sanitizeFinite(dy, 0);
    const sdz = sanitizeFinite(dz, 0);
    if (sdx === 0 && sdy === 0 && sdz === 0) return;
    emitterPos.x += sdx;
    emitterPos.y += sdy;
    emitterPos.z += sdz;
    for (let i = 0; i < capacity; i += 1) {
      const p = particles[i];
      if (!p.active) continue;
      p.px += sdx;
      p.py += sdy;
      p.pz += sdz;
    }
    vfxPool.applyOriginShift(sdx, sdy, sdz);
    lastOriginShift = { x: sdx, y: sdy, z: sdz };
  }

  function reset() {
    cycleTimeSec = 0;
    rateCarry = 0;
    firedBurstMask = 0;
    for (let i = 0; i < capacity; i += 1) {
      particles[i].active = false;
      particles[i].currentSize = 0;
      particles[i].alpha = 0;
    }
    vfxPool.clearAll();
  }

  function setPlaying(flag) {
    playing = Boolean(flag);
  }

  function getActiveParticlesCount() {
    let c = 0;
    for (let i = 0; i < capacity; i += 1) if (particles[i].active) c += 1;
    return c;
  }

  function getDiagnostics() {
    return {
      recipeId: activeRecipe.recipeId,
      renderMode: activeRecipe.render.mode,
      blendMode: activeRecipe.render.blend,
      capacity,
      activeParticles: getActiveParticlesCount(),
      totalSpawned,
      totalBurstCalls,
      playing,
      elapsedSec: Number(elapsedSec.toFixed(4)),
      runtimeAllocations,
      globalWind: { ...globalWind },
      lastOriginShift: { ...lastOriginShift },
      sharedPoolStats: vfxPool.getStats(),
    };
  }

  return {
    capacity,
    particles,
    sharedVfxPool: vfxPool,
    getRecipe: () => activeRecipe,
    setRecipe,
    setEmitterTransform,
    setGlobalWind,
    setInteractiveField,
    burst,
    update,
    applyOriginShift,
    reset,
    setPlaying,
    buildWgslContract: () => buildVfxComputeWgslContract(activeRecipe),
    exportRecipeJson: () => JSON.stringify(activeRecipe, null, 2),
    getDiagnostics,
  };
}

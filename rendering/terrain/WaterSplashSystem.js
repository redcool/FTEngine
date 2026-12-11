// WaterSplashSystem.js — Phase F2 3 层轻量化水花组合拳与湿润细节系统（彻底告别死板圆圈贴片）。
// 三层组合架构：
//   第 1 层（动态交互水面核心）：直连 LocalInteractiveField2D('Wave')，向波动场注入迈步/疾跑/外骨骼重踏/炮弹冲击，
//     驱动全血轨法线折射碎波与省电无 normal 轨连贯动态 V 字白沫。
//   第 2 层（立体飞溅体积感）：直连复用既有 SharedVfxPool（4 轮显存 +0/+0，0 运行期 GC）——
//     慢走严格 0 粒子；疾跑 / 翻滚 / 正典 2.2~3.35m 外骨骼重踏 / 落弹按速度节流喷射 4~12 颗抛物线水珠软粒子。
//   第 3 层（0 开销 3A 湿润细节）：记录角色/外骨骼浸水高度 wetHeight（水中翻滚直接抬至 1.0），
//     支持可配变干时长 wetDryDurationSec（圆桌校准默认：徒步布衣 6s / 常规 8s / 金属外骨骼 10s，沙尘/篝火加速变干），
//     在 FT_PBR 中对浸水线以下做 Albedo 轻微压暗 + Roughness 降至 0.20 湿润反光，并平滑变干；
//     同步向上层暴露统一状态 { wading, depthRatio, speedScale, wetHeight, coolingBonusEligible } 供 RPG 涉水 HT 液冷与电磁增伤无侵入挂接。

import { INTERACTIVE_FIELD_KERNELS } from '../interactive-field/LocalInteractiveField2D.js';

export const WETNESS_DRY_DURATION_PRESETS = Object.freeze({
  cloth: 6.0,
  on_foot: 6.0,
  default: 8.0,
  vehicle: 9.0,
  metal_exoskeleton: 10.0,
  exoskeleton: 10.0,
  heavy_exoskeleton: 10.0,
});

export const WATER_SPLASH_THRESHOLDS = Object.freeze({
  minWadingDepthMeters: 0.04,
  sprintSpeedMps: 2.6,
  exoskeletonMinHeightMeters: 2.2,
  exoskeletonMaxHeightMeters: 3.35,
  exoskeletonStompSpeedMps: 1.65,
  minSplashDroplets: 4,
  maxSplashDroplets: 12,
  minBurstCooldownSec: 0.16,
  wetRoughnessFloor: 0.2,
  wetAlbedoDarkenFactor: 0.72,
  coolingBonusMinDepthRatio: 0.12,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * WebGL2 GLSL 300 es FT_PBR 湿润细节片段（0 额外纹理开销）：
 * 对浸水线 localHeightNorm <= uWetHeight 以下区域做 Albedo 压暗与 Roughness 降至 0.20。
 */
export const GLSL300_FT_PBR_WETNESS_SNIPPET = /* glsl */ `
void applyWaterWetnessPbr(
  inout vec3 albedo,
  inout float roughness,
  float localHeightNorm,
  float wetHeight,
  float wetTransitionBand
) {
  float band = max(0.02, wetTransitionBand);
  float wetMask = clamp(1.0 - smoothstep(wetHeight - band, wetHeight + band * 0.25, localHeightNorm), 0.0, 1.0);
  wetMask *= smoothstep(0.0, 0.04, wetHeight);
  // 浸水处漫反射压暗（模拟水膜内反射吸收）+ 粗糙度压低至 0.20 形成湿润反光
  albedo *= mix(1.0, 0.72, wetMask);
  roughness = mix(roughness, min(roughness, 0.20), wetMask);
}
`;

/**
 * WebGPU WGSL 同源 FT_PBR 湿润细节片段。
 */
export const WGSL_FT_PBR_WETNESS_SNIPPET = /* wgsl */ `
struct WetnessPbrOut {
  albedo: vec3<f32>,
  roughness: f32,
  wetMask: f32,
};

fn applyWaterWetnessPbr(
  albedo: vec3<f32>,
  roughness: f32,
  localHeightNorm: f32,
  wetHeight: f32,
  wetTransitionBand: f32
) -> WetnessPbrOut {
  let band = max(0.02, wetTransitionBand);
  let maskRaw = clamp(1.0 - smoothstep(wetHeight - band, wetHeight + band * 0.25, localHeightNorm), 0.0, 1.0);
  let wetMask = maskRaw * smoothstep(0.0, 0.04, wetHeight);
  var out: WetnessPbrOut;
  out.albedo = albedo * mix(1.0, 0.72, wetMask);
  out.roughness = mix(roughness, min(roughness, 0.20), wetMask);
  out.wetMask = wetMask;
  return out;
}
`;

/**
 * CPU 同源 FT_PBR 湿润覆写求值函数（用于单测验证 Albedo 压暗与 Roughness 降至 0.20）。
 */
export function evaluateWetnessPbrOverride({
  baseAlbedo = [0.6, 0.55, 0.5],
  baseRoughness = 0.78,
  localHeightNorm = 0.1,
  wetHeight = 0.0,
  wetTransitionBand = 0.06,
} = {}) {
  const wh = clamp(sanitizeFinite(wetHeight, 0), 0, 1);
  const h = clamp(sanitizeFinite(localHeightNorm, 0), 0, 1);
  const band = Math.max(0.02, sanitizeFinite(wetTransitionBand, 0.06));

  const smooth = (e0, e1, x) => {
    const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const wetMask = clamp(1 - smooth(wh - band, wh + band * 0.25, h), 0, 1) * smooth(0, 0.04, wh);
  const darken = 1 + (WATER_SPLASH_THRESHOLDS.wetAlbedoDarkenFactor - 1) * wetMask;
  const targetRough = Math.min(clamp(sanitizeFinite(baseRoughness, 0.78), 0.04, 1.0), WATER_SPLASH_THRESHOLDS.wetRoughnessFloor);
  const finalRoughness = baseRoughness + (targetRough - baseRoughness) * wetMask;

  return {
    wetMask: Number(wetMask.toFixed(4)),
    albedo: [
      Number((baseAlbedo[0] * darken).toFixed(4)),
      Number((baseAlbedo[1] * darken).toFixed(4)),
      Number((baseAlbedo[2] * darken).toFixed(4)),
    ],
    roughness: Number(finalRoughness.toFixed(4)),
  };
}

/**
 * 解析角色/外骨骼的默认变干时长（徒步布衣 6s，金属外骨骼 10s，其余 8s，支持显式覆写）。
 */
export function resolveWetDryDurationSec(actorSpec = {}) {
  if (Number.isFinite(Number(actorSpec.wetDryDurationSec)) && Number(actorSpec.wetDryDurationSec) > 0.1) {
    return Number(actorSpec.wetDryDurationSec);
  }
  if (actorSpec.materialKind && WETNESS_DRY_DURATION_PRESETS[actorSpec.materialKind]) {
    return WETNESS_DRY_DURATION_PRESETS[actorSpec.materialKind];
  }
  const unitHeight = sanitizeFinite(actorSpec.unitHeight, 1.75);
  if (actorSpec.isExoskeleton || unitHeight >= WATER_SPLASH_THRESHOLDS.exoskeletonMinHeightMeters) {
    return WETNESS_DRY_DURATION_PRESETS.metal_exoskeleton;
  }
  if (actorSpec.unitPreset === 'on_foot' || unitHeight <= 1.95) {
    return WETNESS_DRY_DURATION_PRESETS.cloth;
  }
  return WETNESS_DRY_DURATION_PRESETS.default;
}

/**
 * 创建 Phase F2 3 层轻量化水花与湿润状态系统。
 * @param {object} [options]
 * @param {object} [options.waveField] - LocalInteractiveField2D('Wave') 实例
 * @param {object} [options.sharedVfxPool] - FTEngine/vfx-runtime SharedVfxPool 实例（复用，0 额外显存池）
 * @param {object} [options.heightField] - Phase F1 DeformableHeightField 实例（可选，若不传则由 actor.waterDepth 提供）
 * @param {number} [options.defaultWetDryDurationSec=8.0]
 */
export function createWaterSplashSystem(options = {}) {
  const waveField = options.waveField || null;
  const sharedVfxPool = options.sharedVfxPool || null;
  const heightField = options.heightField || null;
  const defaultWetDryDurationSec = Math.max(1.0, sanitizeFinite(options.defaultWetDryDurationSec, 8.0));

  // 每位角色的湿润与节流状态表（零每帧临时 Map 分配）
  const actorStates = new Map();

  let totalSplashBursts = 0;
  let totalSplashParticlesEmitted = 0;
  let totalWaveDisturbances = 0;
  let lastFrameEmittedParticles = 0;
  let disposed = false;

  function ensureActorState(actorId, actorSpec = {}) {
    let st = actorStates.get(actorId);
    if (!st) {
      st = {
        actorId,
        wetHeight: 0,
        wetDryDurationSec: resolveWetDryDurationSec(actorSpec) || defaultWetDryDurationSec,
        splashCooldownSec: 0,
        wading: false,
        waterDepth: 0,
        depthRatio: 0,
        speedScale: 1.0,
        deepWaterBlocked: false,
        coolingBonusEligible: false,
        lastWorldX: sanitizeFinite(actorSpec.x, 0),
        lastWorldZ: sanitizeFinite(actorSpec.z, 0),
        lastSplashEmitted: 0,
      };
      actorStates.set(actorId, st);
    } else if (actorSpec.wetDryDurationSec !== undefined || actorSpec.materialKind || actorSpec.isExoskeleton !== undefined) {
      st.wetDryDurationSec = resolveWetDryDurationSec(actorSpec);
    }
    return st;
  }

  /**
   * 步进单个角色/外骨骼/载具的水花交互（第 1 层波动场 + 第 2 层节流飞溅粒子 + 第 3 层湿润细节）。
   */
  function updateActor(actor, dtSec = 1 / 60) {
    if (disposed || !actor || !actor.id) return null;
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(dtSec, 1 / 60)));
    const st = ensureActorState(actor.id, actor);

    const wx = sanitizeFinite(actor.x, st.lastWorldX);
    const wz = sanitizeFinite(actor.z, st.lastWorldZ);
    const vx = sanitizeFinite(actor.vx, dt > 1e-5 ? (wx - st.lastWorldX) / dt : 0);
    const vz = sanitizeFinite(actor.vz, dt > 1e-5 ? (wz - st.lastWorldZ) / dt : 0);
    const speed = Number.isFinite(Number(actor.speed)) ? Math.max(0, Number(actor.speed)) : Math.hypot(vx, vz);
    const unitHeight = Math.max(0.5, sanitizeFinite(actor.unitHeight, actor.isExoskeleton ? 2.6 : 1.75));
    const isExoskeleton = Boolean(actor.isExoskeleton) || unitHeight >= WATER_SPLASH_THRESHOLDS.exoskeletonMinHeightMeters;
    const action = String(actor.action || 'move').toLowerCase(); // 'walk' | 'sprint' | 'roll' | 'stomp' | 'impact'
    const dustHeatMultiplier = Math.max(0.5, Math.min(4.0, sanitizeFinite(actor.dustHeatMultiplier, 1.0)));

    // 1. 查询涉水深度与 Phase F1 参数化涉水减速
    let waterDepth = 0;
    let waterY = 0;
    let depthRatio = 0;
    let speedScale = 1.0;
    let deepWaterBlocked = false;

    if (heightField && typeof heightField.queryTerrainAndWaterAt === 'function' && actor.waterDepth === undefined) {
      const q = heightField.queryTerrainAndWaterAt(wx, wz, {
        unitHeight,
        unitPreset: actor.unitPreset,
        wadingPreset: actor.wadingPreset,
        deepWaterMode: actor.deepWaterMode,
      });
      waterDepth = q.waterDepth;
      waterY = q.waterY ?? q.groundY;
      depthRatio = q.depthRatio;
      speedScale = q.speedScale;
      deepWaterBlocked = q.deepWaterBlocked;
    } else {
      waterDepth = Math.max(0, sanitizeFinite(actor.waterDepth, 0));
      waterY = sanitizeFinite(actor.waterY, 0);
      depthRatio = waterDepth / unitHeight;
      if (depthRatio > 0.72) {
        speedScale = 0.0;
        deepWaterBlocked = true;
      } else if (depthRatio > 0.36) {
        const t = clamp((depthRatio - 0.36) / 0.36, 0, 1);
        speedScale = 0.72 + (0.45 - 0.72) * t;
      } else if (depthRatio > 0.08) {
        const t = clamp((depthRatio - 0.08) / 0.28, 0, 1);
        speedScale = 1.0 + (0.72 - 1.0) * t;
      }
    }

    const wading = waterDepth >= WATER_SPLASH_THRESHOLDS.minWadingDepthMeters;
    st.splashCooldownSec = Math.max(0, st.splashCooldownSec - dt);
    let splashParticlesEmitted = 0;

    // 2. 第 1 层：写入 LocalInteractiveField2D('Wave')（任何涉水移动/重踏/翻滚均驱动连贯 V 字尾迹）
    if (wading && waveField && waveField.kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
      const movingEnough = speed > 0.18 || action === 'roll' || action === 'stomp' || action === 'impact';
      if (movingEnough) {
        const wakeRadius = isExoskeleton
          ? clamp(unitHeight * 0.42, 0.9, 1.55)
          : clamp(unitHeight * 0.34, 0.45, 0.85);
        const wakeStrength = clamp(
          (0.28 + speed * 0.14) * (isExoskeleton ? 1.35 : 1.0) * (action === 'roll' || action === 'stomp' ? 1.45 : 1.0),
          0.25,
          1.35
        );
        waveField.injectImpulse({
          worldX: wx,
          worldZ: wz,
          vx,
          vz,
          radiusMeters: wakeRadius,
          strength: wakeStrength,
        });
        totalWaveDisturbances += 1;
      }
    }

    // 3. 第 2 层：立体飞溅粒子节流（直连 SharedVfxPool，慢走严格 0 粒子；疾跑/翻滚/外骨骼重踏喷射 4~12 颗）
    if (wading && sharedVfxPool && typeof sharedVfxPool.emitWaterSplash === 'function') {
      const isSlowWalk =
        action !== 'roll' &&
        action !== 'stomp' &&
        action !== 'impact' &&
        speed < WATER_SPLASH_THRESHOLDS.sprintSpeedMps &&
        !(isExoskeleton && speed >= WATER_SPLASH_THRESHOLDS.exoskeletonStompSpeedMps);

      const shouldBurst =
        !isSlowWalk &&
        (st.splashCooldownSec <= 0 || action === 'impact');

      if (shouldBurst) {
        let desiredCount = 4;
        if (action === 'impact') {
          desiredCount = 12;
        } else if (action === 'roll' || (isExoskeleton && (action === 'stomp' || speed >= 3.2))) {
          desiredCount = clamp(Math.round(6 + speed * 1.1 + (isExoskeleton ? 2 : 0)), 4, 12);
        } else {
          desiredCount = clamp(Math.round(4 + (speed - WATER_SPLASH_THRESHOLDS.sprintSpeedMps) * 1.4), 4, 12);
        }

        const res = sharedVfxPool.emitWaterSplash({
          position: { x: wx, y: waterY + 0.04, z: wz },
          velocity: { x: vx, y: 0, z: vz },
          dropletCount: desiredCount,
          intensity: clamp(0.75 + speed * 0.18 + (isExoskeleton ? 0.35 : 0), 0.7, 2.0),
          includeMist: isExoskeleton || action === 'roll' || action === 'impact',
          anchorKey: `splash_${actor.id}`,
        });
        splashParticlesEmitted = res.dropletsEmitted;
        if (splashParticlesEmitted > 0) {
          totalSplashBursts += 1;
          totalSplashParticlesEmitted += splashParticlesEmitted;
          st.splashCooldownSec =
            action === 'roll' || action === 'stomp'
              ? 0.24
              : clamp(0.32 - speed * 0.025, WATER_SPLASH_THRESHOLDS.minBurstCooldownSec, 0.32);
        }
      }
    }

    // 4. 第 3 层：0 开销湿润细节（wetHeight 抬升 + 上岸后按可配 wetDryDurationSec 平滑变干）
    if (wading) {
      const immersedTarget = action === 'roll' ? 1.0 : clamp(depthRatio * 1.15, 0.08, 1.0);
      if (immersedTarget >= st.wetHeight) {
        st.wetHeight = immersedTarget;
      } else {
        // 涉浅水时高处水渍仍按较慢速率蒸发，但不低于当前浸水线
        const dryRate = (1.0 / Math.max(0.5, st.wetDryDurationSec)) * dustHeatMultiplier * 0.65;
        st.wetHeight = Math.max(immersedTarget, st.wetHeight - dryRate * dt);
      }
    } else if (st.wetHeight > 0) {
      const dryRate = (1.0 / Math.max(0.5, st.wetDryDurationSec)) * dustHeatMultiplier;
      st.wetHeight = Math.max(0, st.wetHeight - dryRate * dt);
    }

    // RPG 战术接口钩子：涉水或仍保持较高湿润度可触发 HT 液冷加速 / 电磁感电增伤
    const coolingBonusEligible =
      (wading && depthRatio >= WATER_SPLASH_THRESHOLDS.coolingBonusMinDepthRatio) || st.wetHeight >= 0.35;

    st.wading = wading;
    st.waterDepth = Number(waterDepth.toFixed(4));
    st.depthRatio = Number(depthRatio.toFixed(4));
    st.speedScale = Number(speedScale.toFixed(4));
    st.deepWaterBlocked = deepWaterBlocked;
    st.coolingBonusEligible = coolingBonusEligible;
    st.lastWorldX = wx;
    st.lastWorldZ = wz;
    st.lastSplashEmitted = splashParticlesEmitted;

    return {
      actorId: actor.id,
      wading: st.wading,
      waterDepth: st.waterDepth,
      depthRatio: st.depthRatio,
      speedScale: st.speedScale,
      deepWaterBlocked: st.deepWaterBlocked,
      wetHeight: Number(st.wetHeight.toFixed(4)),
      wetDryDurationSec: st.wetDryDurationSec,
      coolingBonusEligible: st.coolingBonusEligible,
      splashParticlesEmitted,
    };
  }

  /**
   * 批量更新角色列表。
   */
  function updateActors(actors, dtSec = 1 / 60) {
    lastFrameEmittedParticles = 0;
    const results = [];
    if (!Array.isArray(actors)) return results;
    for (let i = 0; i < actors.length; i += 1) {
      const r = updateActor(actors[i], dtSec);
      if (r) {
        lastFrameEmittedParticles += r.splashParticlesEmitted;
        results.push(r);
      }
    }
    return results;
  }

  /**
   * 炮弹/重物落水冲击：同时注入 Wave 大振幅冲击波与 4~12 颗抛物线水柱飞溅。
   */
  function emitImpactSplash({ worldX = 0, worldZ = 0, waterY = 0, radiusMeters = 2.4, strength = 1.35, dropletCount = 12 } = {}) {
    if (disposed) return { dropletsEmitted: 0, mistEmitted: 0 };
    if (waveField && waveField.kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
      waveField.injectImpulse({
        worldX,
        worldZ,
        radiusMeters,
        strength,
      });
      totalWaveDisturbances += 1;
    }
    if (sharedVfxPool && typeof sharedVfxPool.emitWaterSplash === 'function') {
      const res = sharedVfxPool.emitWaterSplash({
        position: { x: worldX, y: waterY + 0.08, z: worldZ },
        velocity: { x: 0, y: 0, z: 0 },
        dropletCount: clamp(Math.round(dropletCount), WATER_SPLASH_THRESHOLDS.minSplashDroplets, WATER_SPLASH_THRESHOLDS.maxSplashDroplets),
        intensity: clamp(strength * 1.25, 0.8, 2.2),
        includeMist: true,
        anchorKey: 'water_impact',
      });
      totalSplashBursts += 1;
      totalSplashParticlesEmitted += res.dropletsEmitted;
      return res;
    }
    return { dropletsEmitted: 0, mistEmitted: 0 };
  }

  function getActorState(actorId) {
    const st = actorStates.get(actorId);
    if (!st) return null;
    return {
      actorId: st.actorId,
      wading: st.wading,
      waterDepth: st.waterDepth,
      depthRatio: st.depthRatio,
      speedScale: st.speedScale,
      deepWaterBlocked: st.deepWaterBlocked,
      wetHeight: Number(st.wetHeight.toFixed(4)),
      wetDryDurationSec: st.wetDryDurationSec,
      coolingBonusEligible: st.coolingBonusEligible,
      splashParticlesEmitted: st.lastSplashEmitted,
    };
  }

  function removeActor(actorId) {
    actorStates.delete(actorId);
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sz = sanitizeFinite(dz, 0);
    for (const st of actorStates.values()) {
      st.lastWorldX += sx;
      st.lastWorldZ += sz;
    }
  }

  function getDiagnostics() {
    let wadingActorCount = 0;
    let wetActorCount = 0;
    for (const st of actorStates.values()) {
      if (st.wading) wadingActorCount += 1;
      if (st.wetHeight > 0.01) wetActorCount += 1;
    }
    const vfxStats = sharedVfxPool && typeof sharedVfxPool.getStats === 'function' ? sharedVfxPool.getStats() : null;
    const fieldDiag = waveField && typeof waveField.getDiagnostics === 'function' ? waveField.getDiagnostics() : null;
    return {
      waterSplashActiveParticles: vfxStats ? vfxStats.activeSparks : 0,
      sharedVfxPoolTotalActive: vfxStats ? vfxStats.totalActive : 0,
      interactiveFieldMemBytes: fieldDiag ? fieldDiag.interactiveFieldMemBytes : 0,
      waveStepMs: fieldDiag ? fieldDiag.waveStepMs : 0,
      trackedWetActors: actorStates.size,
      wadingActorCount,
      wetActorCount,
      totalSplashBursts,
      totalSplashParticlesEmitted,
      totalWaveDisturbances,
      lastFrameEmittedParticles,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    actorStates.clear();
  }

  return {
    updateActor,
    updateActors,
    emitImpactSplash,
    getActorState,
    removeActor,
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Wetness: GLSL300_FT_PBR_WETNESS_SNIPPET,
      wgslWetness: WGSL_FT_PBR_WETNESS_SNIPPET,
    },
  };
}

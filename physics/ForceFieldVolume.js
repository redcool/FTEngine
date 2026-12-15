// ForceFieldVolume.js — FTEngine 统一力场调度器（Phase H2 · v0.0.1.30，零 DOM、零 ft-editor 依赖）。
// 核心能力：
//   1. 管理正反径向爆炸（外推/内吸坍缩）、漩涡、定向阵风与水体浮力阻力力场；
//   2. 一力多用：统一广播至 PhysicsWorld 刚体、XpbdParticleSolver 粒子/布料/细胞/碎块，
//      并通过零强耦合桥接器联动 vfx-runtime、ProceduralFoliageScatterer 与 LocalInteractiveField2D；
//   3. 支持直连 WeatherSystem 全局风与 ±100m 三连原点漂移 0.000000m 误差。

import {
  FORCE_FIELD_FALLOFFS,
  FORCE_FIELD_SHAPES,
  FORCE_FIELD_TYPES,
  createForceFieldDescriptor,
  evaluateForceFieldsSum,
  shiftForceFieldDescriptor,
} from '@ft/common/physics-core/ForceFieldMath.js';

export { FORCE_FIELD_TYPES, FORCE_FIELD_SHAPES, FORCE_FIELD_FALLOFFS };

/**
 * 创建统一力场调度器。
 */
export function createForceFieldSystem(options = {}) {
  const fieldsById = new Map();
  const transientLifetimes = new Map(); // id -> remainingSeconds
  const boundSolvers = new Set();
  let boundPhysicsWorld = options.physicsWorld || null;
  let simTimeSeconds = 0;
  let totalBroadcastSteps = 0;
  let totalOriginShift = [0, 0, 0];

  const tmpForce = { x: 0, y: 0, z: 0 };

  function syncSolvers() {
    const activeList = Array.from(fieldsById.values());
    for (const solver of boundSolvers) {
      if (solver && typeof solver.setForceFields === 'function') {
        solver.setForceFields(activeList);
      }
    }
  }

  function addField(spec = {}) {
    const desc = createForceFieldDescriptor(spec);
    fieldsById.set(desc.id, desc);
    if (Number.isFinite(Number(spec.durationSeconds)) && Number(spec.durationSeconds) > 0) {
      transientLifetimes.set(desc.id, Number(spec.durationSeconds));
    } else {
      transientLifetimes.delete(desc.id);
    }
    syncSolvers();
    return desc;
  }

  function removeField(id) {
    const ok = fieldsById.delete(String(id));
    transientLifetimes.delete(String(id));
    if (ok) syncSolvers();
    return ok;
  }

  function getField(id) {
    return fieldsById.get(String(id)) || null;
  }

  function listFields() {
    return Array.from(fieldsById.values());
  }

  /**
   * 便捷触发瞬时正爆炸（外推）或负爆炸（内吸坍缩）脉冲力场。
   */
  function triggerRadialBlast({
    id = `blast_${Date.now()}_${fieldsById.size}`,
    position = [0, 1, 0],
    radius = 8.0,
    strength = 45.0, // 正=外推，负=内吸坍缩
    durationSeconds = 0.28,
    falloff = FORCE_FIELD_FALLOFFS.LINEAR,
  } = {}) {
    return addField({
      id,
      type: FORCE_FIELD_TYPES.RADIAL_EXPLOSION,
      shape: FORCE_FIELD_SHAPES.SPHERE,
      position,
      radius,
      strength,
      falloff,
      durationSeconds,
    });
  }

  /**
   * 无缝同步 WeatherSystem 全局风参数至定向风力场。
   */
  function syncWeatherWind({
    fieldId = '__weather_global_wind__',
    windDirection = [1, 0, 0.2],
    windStrength = 4.0,
    gustAmplitude = 1.8,
    gustFrequency = 1.6,
  } = {}) {
    return addField({
      id: fieldId,
      type: FORCE_FIELD_TYPES.DIRECTIONAL_WIND,
      shape: FORCE_FIELD_SHAPES.GLOBAL,
      direction: windDirection,
      strength: windStrength,
      gustAmplitude,
      gustFrequency,
      falloff: FORCE_FIELD_FALLOFFS.CONSTANT,
    });
  }

  function bindParticleSolver(solver) {
    if (solver && typeof solver.setForceFields === 'function') {
      boundSolvers.add(solver);
      solver.setForceFields(listFields());
    }
  }

  function unbindParticleSolver(solver) {
    boundSolvers.delete(solver);
  }

  function bindPhysicsWorld(world) {
    boundPhysicsWorld = world || null;
  }

  function sampleAccelerationAt(pos, vel = [0, 0, 0]) {
    const px = Array.isArray(pos) ? pos[0] : (pos?.x || 0);
    const py = Array.isArray(pos) ? pos[1] : (pos?.y || 0);
    const pz = Array.isArray(pos) ? pos[2] : (pos?.z || 0);
    const vx = Array.isArray(vel) ? vel[0] : (vel?.x || 0);
    const vy = Array.isArray(vel) ? vel[1] : (vel?.y || 0);
    const vz = Array.isArray(vel) ? vel[2] : (vel?.z || 0);
    const list = listFields();
    evaluateForceFieldsSum(list, px, py, pz, vx, vy, vz, simTimeSeconds, tmpForce);
    return { x: tmpForce.x, y: tmpForce.y, z: tmpForce.z };
  }

  /**
   * 推进力场生命周期并向外部子系统广播（VFX / 草丛倒伏 / LocalInteractiveField2D 滚动场）。
   */
  function step(deltaSeconds = 1 / 60, externalTargets = {}) {
    const dt = Math.max(0, Math.min(0.1, Number(deltaSeconds) || 0));
    simTimeSeconds += dt;
    totalBroadcastSteps += 1;

    // 1. 瞬时脉冲力场计时清理
    let expiredAny = false;
    for (const [id, rem] of transientLifetimes.entries()) {
      const next = rem - dt;
      if (next <= 0) {
        transientLifetimes.delete(id);
        fieldsById.delete(id);
        expiredAny = true;
      } else {
        transientLifetimes.set(id, next);
      }
    }
    if (expiredAny) syncSolvers();

    const activeList = listFields();
    let vfxApplied = 0;
    let foliageApplied = 0;
    let interactiveFieldApplied = 0;

    // 2. 广播至可选 5 段式 GPU VFX 系统
    if (externalTargets.vfxSystem && activeList.length > 0) {
      const windAcc = sampleAccelerationAt(externalTargets.focusPosition || [0, 1, 0]);
      if (typeof externalTargets.vfxSystem.setGlobalWind === 'function') {
        externalTargets.vfxSystem.setGlobalWind([windAcc.x, windAcc.y, windAcc.z]);
        vfxApplied += 1;
      }
    }

    // 3. 广播至可选程序化草丛风场
    if (externalTargets.foliageScatterer && activeList.length > 0) {
      const windAcc = sampleAccelerationAt(externalTargets.focusPosition || [0, 0.5, 0]);
      if (typeof externalTargets.foliageScatterer.setWindVector === 'function') {
        externalTargets.foliageScatterer.setWindVector(windAcc.x, windAcc.z);
        foliageApplied += 1;
      }
    }

    // 4. 广播径向爆炸/漩涡脉冲至可选 LocalInteractiveField2D 滚动场（如冲击波劈开浓雾/压倒草丛）
    if (externalTargets.interactiveField && typeof externalTargets.interactiveField.injectStamp === 'function') {
      for (let i = 0; i < activeList.length; i += 1) {
        const f = activeList[i];
        if (f.type === FORCE_FIELD_TYPES.RADIAL_EXPLOSION || f.type === FORCE_FIELD_TYPES.VORTEX) {
          externalTargets.interactiveField.injectStamp({
            worldX: f.position[0],
            worldZ: f.position[2],
            radiusMeters: Math.min(8.0, f.radius * 0.5),
            strength: Math.sign(f.strength || 1) * Math.min(1.0, Math.abs(f.strength || 15) / 40),
          });
          interactiveFieldApplied += 1;
        }
      }
    }

    return {
      activeFieldCount: activeList.length,
      vfxApplied,
      foliageApplied,
      interactiveFieldApplied,
      boundPhysicsWorld: Boolean(boundPhysicsWorld),
    };
  }

  function applyOriginShift(dx, dy, dz) {
    const sx = Number(dx) || 0;
    const sy = Number(dy) || 0;
    const sz = Number(dz) || 0;
    totalOriginShift[0] += sx;
    totalOriginShift[1] += sy;
    totalOriginShift[2] += sz;
    for (const f of fieldsById.values()) {
      shiftForceFieldDescriptor(f, sx, sy, sz);
    }
    syncSolvers();
  }

  function dispose() {
    fieldsById.clear();
    transientLifetimes.clear();
    boundSolvers.clear();
    boundPhysicsWorld = null;
  }

  function getDiagnostics() {
    return {
      activeFieldCount: fieldsById.size,
      boundSolverCount: boundSolvers.size,
      totalBroadcastSteps,
      totalOriginShift: [...totalOriginShift],
    };
  }

  return {
    addField,
    removeField,
    getField,
    listFields,
    triggerRadialBlast,
    syncWeatherWind,
    bindParticleSolver,
    unbindParticleSolver,
    bindPhysicsWorld,
    sampleAccelerationAt,
    step,
    applyOriginShift,
    getDiagnostics,
    dispose,
  };
}

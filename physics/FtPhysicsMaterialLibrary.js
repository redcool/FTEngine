// FtPhysicsMaterialLibrary.js — 标准物理材质库（8 大物理表面摩擦/弹性/结合模式/载具抓地/声学与贴花标签 · <= 220L）。

export const FT_PHYSICS_MATERIAL_SCHEMA = 'ft.physics.material-library/v1';

export const FT_MATERIAL_COMBINE_MODES = Object.freeze({
  AVERAGE: 'average', MIN: 'min', MAX: 'max', MULTIPLY: 'multiply',
});

// 与 Unity PhysX 一致的结合模式优先级：max > multiply > min > average
const COMBINE_PRIORITY = Object.freeze({ average: 0, min: 1, multiply: 2, max: 3 });

const sanitizeFinite = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
const clampRange = (value, minVal, maxVal, fallback) => {
  const n = sanitizeFinite(value, fallback);
  return n < minVal ? minVal : n > maxVal ? maxVal : n;
};
const normalizeCombineMode = (mode, fb = FT_MATERIAL_COMBINE_MODES.AVERAGE) => {
  const key = String(mode || '').trim().toLowerCase();
  return key in COMBINE_PRIORITY ? key : fb;
};
const pickHigherPriorityCombineMode = (modeA, modeB) => {
  const a = normalizeCombineMode(modeA), b = normalizeCombineMode(modeB);
  return COMBINE_PRIORITY[a] >= COMBINE_PRIORITY[b] ? a : b;
};

/** 按指定结合模式合并两份物理标量（摩擦系数或弹性恢复系数）。 */
export function combinePhysicsScalar(valueA, valueB, combineMode = FT_MATERIAL_COMBINE_MODES.AVERAGE) {
  const a = sanitizeFinite(valueA, 0), b = sanitizeFinite(valueB, 0);
  const mode = normalizeCombineMode(combineMode);
  if (mode === FT_MATERIAL_COMBINE_MODES.MIN) return Math.min(a, b);
  if (mode === FT_MATERIAL_COMBINE_MODES.MAX) return Math.max(a, b);
  if (mode === FT_MATERIAL_COMBINE_MODES.MULTIPLY) return a * b;
  return (a + b) * 0.5;
}

export const FT_STANDARD_PHYSICS_MATERIALS = Object.freeze({
  concrete: Object.freeze({
    id: 'concrete', staticFriction: 0.85, dynamicFriction: 0.72, restitution: 0.14,
    frictionCombine: 'average', restitutionCombine: 'average',
    tireGripMultiplier: 1.08, tireLateralGripMultiplier: 1.05, rollingDrag: 0.016, driftSlipFactor: 0.68,
    densityKgM3: 2400, acousticHardness: 0.86, surfaceAudioTag: 'surface_concrete', impactDecalTag: 'decal_concrete_chip',
  }),
  sand: Object.freeze({
    id: 'sand', staticFriction: 0.68, dynamicFriction: 0.56, restitution: 0.03,
    frictionCombine: 'min', restitutionCombine: 'min',
    tireGripMultiplier: 0.74, tireLateralGripMultiplier: 0.62, rollingDrag: 0.045, driftSlipFactor: 1.45,
    densityKgM3: 1600, acousticHardness: 0.22, surfaceAudioTag: 'surface_sand', impactDecalTag: 'decal_sand_crater',
  }),
  metal: Object.freeze({
    id: 'metal', staticFriction: 0.52, dynamicFriction: 0.36, restitution: 0.42,
    frictionCombine: 'average', restitutionCombine: 'max',
    tireGripMultiplier: 0.86, tireLateralGripMultiplier: 0.80, rollingDrag: 0.018, driftSlipFactor: 0.92,
    densityKgM3: 7850, acousticHardness: 0.95, surfaceAudioTag: 'surface_metal', impactDecalTag: 'decal_metal_dent',
  }),
  wood: Object.freeze({
    id: 'wood', staticFriction: 0.64, dynamicFriction: 0.48, restitution: 0.22,
    frictionCombine: 'average', restitutionCombine: 'average',
    tireGripMultiplier: 0.84, tireLateralGripMultiplier: 0.78, rollingDrag: 0.024, driftSlipFactor: 1.02,
    densityKgM3: 700, acousticHardness: 0.62, surfaceAudioTag: 'surface_wood', impactDecalTag: 'decal_wood_splinter',
  }),
  mud: Object.freeze({
    id: 'mud', staticFriction: 0.42, dynamicFriction: 0.30, restitution: 0.02,
    frictionCombine: 'min', restitutionCombine: 'min',
    tireGripMultiplier: 0.48, tireLateralGripMultiplier: 0.42, rollingDrag: 0.095, driftSlipFactor: 1.75,
    densityKgM3: 1750, acousticHardness: 0.14, surfaceAudioTag: 'surface_mud', impactDecalTag: 'decal_mud_splash',
  }),
  glass: Object.freeze({
    id: 'glass', staticFriction: 0.46, dynamicFriction: 0.28, restitution: 0.34,
    frictionCombine: 'min', restitutionCombine: 'max',
    tireGripMultiplier: 0.62, tireLateralGripMultiplier: 0.55, rollingDrag: 0.014, driftSlipFactor: 1.38,
    densityKgM3: 2500, acousticHardness: 0.96, surfaceAudioTag: 'surface_glass', impactDecalTag: 'decal_glass_shatter',
  }),
  flesh: Object.freeze({
    id: 'flesh', staticFriction: 0.58, dynamicFriction: 0.44, restitution: 0.06,
    frictionCombine: 'average', restitutionCombine: 'min',
    tireGripMultiplier: 0.70, tireLateralGripMultiplier: 0.66, rollingDrag: 0.04, driftSlipFactor: 1.15,
    densityKgM3: 1050, acousticHardness: 0.28, surfaceAudioTag: 'surface_flesh', impactDecalTag: 'decal_flesh_hit',
  }),
  water: Object.freeze({
    id: 'water', staticFriction: 0.14, dynamicFriction: 0.09, restitution: 0.0,
    frictionCombine: 'multiply', restitutionCombine: 'min',
    tireGripMultiplier: 0.66, tireLateralGripMultiplier: 0.58, rollingDrag: 0.092, driftSlipFactor: 1.35,
    densityKgM3: 1000, acousticHardness: 0.18, surfaceAudioTag: 'surface_water', impactDecalTag: 'decal_water_ripple',
  }),
});

function normalizeMaterialRecord(spec) {
  if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
    throw new Error('FtPhysicsMaterialLibrary 材质定义必须包含非空字符串 id');
  }
  const id = spec.id.trim().toLowerCase();
  return Object.freeze({
    id,
    staticFriction: clampRange(spec.staticFriction, 0, 4, 0.65),
    dynamicFriction: clampRange(spec.dynamicFriction, 0, 4, 0.5),
    restitution: clampRange(spec.restitution, 0, 1, 0.12),
    frictionCombine: normalizeCombineMode(spec.frictionCombine, FT_MATERIAL_COMBINE_MODES.AVERAGE),
    restitutionCombine: normalizeCombineMode(spec.restitutionCombine, FT_MATERIAL_COMBINE_MODES.AVERAGE),
    tireGripMultiplier: clampRange(spec.tireGripMultiplier, 0.1, 3.0, 0.9),
    tireLateralGripMultiplier: clampRange(spec.tireLateralGripMultiplier, 0.1, 3.0, 0.85),
    rollingDrag: clampRange(spec.rollingDrag, 0.001, 1.0, 0.025),
    driftSlipFactor: clampRange(spec.driftSlipFactor, 0.2, 4.0, 1.0),
    densityKgM3: clampRange(spec.densityKgM3, 50, 25000, 1500),
    acousticHardness: clampRange(spec.acousticHardness, 0, 1, 0.5),
    surfaceAudioTag: String(spec.surfaceAudioTag || `surface_${id}`),
    impactDecalTag: String(spec.impactDecalTag || `decal_${id}`),
  });
}

export class FtPhysicsMaterialLibrary {
  constructor(options = {}) {
    this._materials = new Map();
    for (const preset of Object.values(FT_STANDARD_PHYSICS_MATERIALS)) this._materials.set(preset.id, preset);
    if (Array.isArray(options.customMaterials)) {
      for (let i = 0; i < options.customMaterials.length; i += 1) this.registerMaterial(options.customMaterials[i]);
    }
  }

  registerMaterial(spec) {
    const normalized = normalizeMaterialRecord(spec);
    this._materials.set(normalized.id, normalized);
    return normalized;
  }

  hasMaterial(id) { return this._materials.has(String(id || '').trim().toLowerCase()); }
  getMaterial(id = 'concrete') {
    const key = String(id || 'concrete').trim().toLowerCase();
    return this._materials.get(key) || this._materials.get('concrete');
  }
  listMaterials() { return Array.from(this._materials.values()); }

  /** 按结合模式解析两材质接触参数（支持复用 outSlot 实现热路径零 GC）。 */
  resolvePairInteraction(matRefA, matRefB, outSlot = null, overrideModes = null) {
    const matA = typeof matRefA === 'object' && matRefA?.id ? matRefA : this.getMaterial(matRefA);
    const matB = typeof matRefB === 'object' && matRefB?.id ? matRefB : this.getMaterial(matRefB);
    const frictionMode = overrideModes?.frictionCombine
      ? normalizeCombineMode(overrideModes.frictionCombine) : pickHigherPriorityCombineMode(matA.frictionCombine, matB.frictionCombine);
    const restitutionMode = overrideModes?.restitutionCombine
      ? normalizeCombineMode(overrideModes.restitutionCombine) : pickHigherPriorityCombineMode(matA.restitutionCombine, matB.restitutionCombine);

    const out = outSlot || {};
    out.materialIdA = matA.id;
    out.materialIdB = matB.id;
    out.frictionCombine = frictionMode;
    out.restitutionCombine = restitutionMode;
    out.staticFriction = Number(combinePhysicsScalar(matA.staticFriction, matB.staticFriction, frictionMode).toFixed(4));
    out.dynamicFriction = Number(combinePhysicsScalar(matA.dynamicFriction, matB.dynamicFriction, frictionMode).toFixed(4));
    out.restitution = Number(clampRange(combinePhysicsScalar(matA.restitution, matB.restitution, restitutionMode), 0, 1, 0).toFixed(4));
    out.tireGripMultiplier = Number(Math.min(matA.tireGripMultiplier, matB.tireGripMultiplier).toFixed(4));
    out.tireLateralGripMultiplier = Number(Math.min(matA.tireLateralGripMultiplier, matB.tireLateralGripMultiplier).toFixed(4));
    out.rollingDrag = Number(Math.max(matA.rollingDrag, matB.rollingDrag).toFixed(4));
    out.driftSlipFactor = Number(Math.max(matA.driftSlipFactor, matB.driftSlipFactor).toFixed(4));
    out.combinedAcousticHardness = Number(((matA.acousticHardness + matB.acousticHardness) * 0.5).toFixed(4));
    out.primarySurfaceAudioTag = matB.surfaceAudioTag;
    out.secondarySurfaceAudioTag = matA.surfaceAudioTag;
    out.impactDecalTag = matB.impactDecalTag;
    return out;
  }

  /** 生成直供 FtVehicleSuspensionPhysics 消费的轮胎地面抓取轮廓。 */
  toVehicleSurfaceProfile(materialId) {
    const mat = this.getMaterial(materialId);
    return {
      name: mat.id, grip: mat.tireGripMultiplier, lateralGrip: mat.tireLateralGripMultiplier,
      rollingDrag: mat.rollingDrag, driftSlipFactor: mat.driftSlipFactor,
      surfaceAudioTag: mat.surfaceAudioTag, impactDecalTag: mat.impactDecalTag,
    };
  }

  toJSON() { return { schemaVersion: FT_PHYSICS_MATERIAL_SCHEMA, materials: this.listMaterials().map((m) => ({ ...m })) }; }

  fromJSON(serialized) {
    if (!serialized || !Array.isArray(serialized.materials)) {
      throw new Error('FtPhysicsMaterialLibrary.fromJSON 需要包含 materials 数组');
    }
    for (let i = 0; i < serialized.materials.length; i += 1) this.registerMaterial(serialized.materials[i]);
    return this;
  }
}

export function createFtPhysicsMaterialLibrary(options = {}) { return new FtPhysicsMaterialLibrary(options); }

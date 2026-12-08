// PrefabValidator.js — FT 通用 Prefab（预制体构件）声明式定义校验门禁（对标 Unity Prefab 规范 v1.0）。
// 硬红线：
//   1. 每份 Prefab 必须具备唯一 id、合法 category、含 proceduralFallback 的 visual 与规范 colliders 数组。
//   2. 凡 category 为 furniture / prop / building 且未显式声明 isPassThrough: true 的 Prefab，
//      若 colliders 为空必须在注册期直接报错拦截，从架构源头彻底杜绝“有 Mesh 没 Collider”！

export const PREFAB_CATEGORIES = Object.freeze({
  FURNITURE: 'furniture',
  PROP: 'prop',
  BUILDING: 'building',
  CHARACTER: 'character',
  MECH: 'mech',
  INTERACTABLE: 'interactable',
});

export const COLLIDER_TYPES = Object.freeze({
  BOX: 'box',
  CYLINDER: 'cylinder',
  RAMP: 'ramp',
  WALKABLE_PLATFORM: 'walkablePlatform',
  DOORWAY_CUTOUT: 'doorwayCutout',
});

const VALID_CATEGORY_SET = new Set(Object.values(PREFAB_CATEGORIES));
const VALID_COLLIDER_TYPE_SET = new Set(Object.values(COLLIDER_TYPES));
const SOLID_COLLIDER_REQUIRED_CATEGORIES = new Set([
  PREFAB_CATEGORIES.FURNITURE,
  PREFAB_CATEGORIES.PROP,
  PREFAB_CATEGORIES.BUILDING,
]);

const VALID_GPU_DRIVEN_BUCKETS = new Set([
  0,
  1,
  2,
  3,
  4,
  'opaque_pbr',
  'alpha_test',
  'alphatest',
  'transparent',
  'wboit',
  'transparent_wboit',
  'alpha_blend',
  'sorted_alpha_blend',
  'transparent_alpha_sorted',
  'additive',
  'transparent_additive',
]);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateSingleCollider(collider, index, prefabId, errors) {
  if (!collider || typeof collider !== 'object') {
    errors.push(`Prefab "${prefabId}" colliders[${index}] 不是合法对象`);
    return;
  }
  const type = collider.type;
  if (!VALID_COLLIDER_TYPE_SET.has(type)) {
    errors.push(`Prefab "${prefabId}" colliders[${index}] 类型 "${String(type)}" 非法`);
    return;
  }

  if (type === COLLIDER_TYPES.BOX) {
    const hasSize =
      Array.isArray(collider.size) &&
      collider.size.length === 3 &&
      collider.size.every((n) => isFiniteNumber(n) && n > 0);
    const hasHalf =
      Array.isArray(collider.halfExtents) &&
      collider.halfExtents.length === 3 &&
      collider.halfExtents.every((n) => isFiniteNumber(n) && n > 0);
    const hasBounds =
      isFiniteNumber(collider.minX) &&
      isFiniteNumber(collider.maxX) &&
      isFiniteNumber(collider.minZ) &&
      isFiniteNumber(collider.maxZ) &&
      collider.maxX > collider.minX &&
      collider.maxZ > collider.minZ;
    if (!hasSize && !hasHalf && !hasBounds) {
      errors.push(
        `Prefab "${prefabId}" colliders[${index}] (box) 必须提供合法的 size[3]、halfExtents[3] 或 minX/maxX/minZ/maxZ`
      );
    }
    if (isFiniteNumber(collider.minY) && isFiniteNumber(collider.maxY) && collider.maxY <= collider.minY) {
      errors.push(`Prefab "${prefabId}" colliders[${index}] (box) 的 maxY 必须大于 minY`);
    }
  } else if (type === COLLIDER_TYPES.CYLINDER) {
    if (!isFiniteNumber(collider.radius) || collider.radius <= 0) {
      errors.push(`Prefab "${prefabId}" colliders[${index}] (cylinder) 必须提供大于 0 的 radius`);
    }
    if (isFiniteNumber(collider.minY) && isFiniteNumber(collider.maxY) && collider.maxY <= collider.minY) {
      errors.push(`Prefab "${prefabId}" colliders[${index}] (cylinder) 的 maxY 必须大于 minY`);
    }
  } else if (type === COLLIDER_TYPES.RAMP) {
    if (!collider.start || !collider.end) {
      errors.push(`Prefab "${prefabId}" colliders[${index}] (ramp) 必须提供 start 与 end 坐标`);
    }
  } else if (type === COLLIDER_TYPES.WALKABLE_PLATFORM) {
    const hasSize =
      Array.isArray(collider.size) &&
      collider.size.length >= 2 &&
      collider.size.every((n) => isFiniteNumber(n) && n > 0);
    const hasBounds =
      isFiniteNumber(collider.minX) &&
      isFiniteNumber(collider.maxX) &&
      isFiniteNumber(collider.minZ) &&
      isFiniteNumber(collider.maxZ);
    if (!hasSize && !hasBounds) {
      errors.push(
        `Prefab "${prefabId}" colliders[${index}] (walkablePlatform) 必须提供 size 或 minX/maxX/minZ/maxZ`
      );
    }
  }
}

/**
 * 校验单份 PrefabDefinition 是否符合 FT 通用 Prefab 规范 v1.0。
 * @param {object} definition - 待校验的预制体定义。
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }} 校验报告。
 */
export function validatePrefabDefinition(definition) {
  const errors = [];
  const warnings = [];

  if (!definition || typeof definition !== 'object') {
    return { valid: false, errors: ['Prefab 定义必须是非空对象'], warnings };
  }

  const prefabId = typeof definition.id === 'string' ? definition.id.trim() : '';
  if (!prefabId) {
    errors.push('Prefab 缺少非空字符串 id');
  }

  if (!VALID_CATEGORY_SET.has(definition.category)) {
    errors.push(
      `Prefab "${prefabId || '<unnamed>'}" 的 category "${String(definition.category)}" 非法，合法值：${Array.from(VALID_CATEGORY_SET).join(', ')}`
    );
  }

  // 视觉定义与无商业素材程序化回退强制校验
  if (!definition.visual || typeof definition.visual !== 'object') {
    errors.push(`Prefab "${prefabId || '<unnamed>'}" 缺少 visual 定义`);
  } else {
    const fallback = definition.visual.proceduralFallback;
    if (!fallback || typeof fallback !== 'object') {
      errors.push(
        `Prefab "${prefabId || '<unnamed>'}" 缺少 visual.proceduralFallback（必须保证 --no-commercial 无商业素材时可优雅回退）`
      );
    } else if (!fallback.shape && !Array.isArray(fallback.parts)) {
      errors.push(
        `Prefab "${prefabId || '<unnamed>'}" 的 visual.proceduralFallback 必须提供 shape 或 parts`
      );
    }
    if (definition.visual.glbUrl && definition.visual.preserveDoubleSide === false) {
      warnings.push(`Prefab "${prefabId}" 显式关闭了 preserveDoubleSide，请确认模型不含双面薄片`);
    }
  }

  // GPU-Driven 可选扩展字段校验（不填时 100% 兼容既有 Prefab 定义）
  const meshletBinUrl = definition.meshletBinUrl ?? definition.visual?.meshletBinUrl;
  if (meshletBinUrl !== undefined && meshletBinUrl !== null) {
    if (typeof meshletBinUrl !== 'string' || !meshletBinUrl.trim()) {
      errors.push(`Prefab "${prefabId || '<unnamed>'}" 的 meshletBinUrl 必须是非空字符串`);
    }
  }
  const gpuDrivenBucket = definition.gpuDrivenBucket ?? definition.visual?.gpuDrivenBucket;
  if (gpuDrivenBucket !== undefined && gpuDrivenBucket !== null) {
    const normalizedBucket =
      typeof gpuDrivenBucket === 'string' ? gpuDrivenBucket.toLowerCase().trim() : gpuDrivenBucket;
    if (!VALID_GPU_DRIVEN_BUCKETS.has(normalizedBucket)) {
      errors.push(
        `Prefab "${prefabId || '<unnamed>'}" 的 gpuDrivenBucket "${String(gpuDrivenBucket)}" 非法`
      );
    }
  }

  // 碰撞体强制门禁
  if (!Array.isArray(definition.colliders)) {
    errors.push(`Prefab "${prefabId || '<unnamed>'}" 缺少 colliders 数组`);
  } else {
    const isSolidRequired =
      SOLID_COLLIDER_REQUIRED_CATEGORIES.has(definition.category) &&
      definition.isPassThrough !== true;
    if (isSolidRequired && definition.colliders.length === 0) {
      errors.push(
        `Prefab "${prefabId || '<unnamed>'}" 属于实体类别 "${definition.category}" 且未声明 isPassThrough: true，colliders 不能为空（严禁注册无碰撞体家具/道具/建筑）`
      );
    }

    for (let i = 0; i < definition.colliders.length; i += 1) {
      validateSingleCollider(definition.colliders[i], i, prefabId || '<unnamed>', errors);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 强校验断言版本：不合法时直接抛出包含全部原因的 Error。
 */
export function assertValidPrefabDefinition(definition) {
  const report = validatePrefabDefinition(definition);
  if (!report.valid) {
    throw new Error(`Prefab 校验失败：${report.errors.join('；')}`);
  }
  return report;
}

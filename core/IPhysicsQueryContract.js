// IPhysicsQueryContract.js — L1 核心层零实现物理查询契约（FTEngine v0.1.0.0 Stage R1）。
// 职责：
//   按圆桌 M-20261211-001 §4.2 DAG 防腐红线，解耦 L2 域（animation/、ai/、input/、ui/）与 physics/：
//   L2 兄弟域严禁静态 import physics/；所有射线检测、球体扫掠、地面高度采样与视线阻挡检测，
//   统一经由本契约在构造期注入（Dependency Injection），确保零循环依赖与按需裁剪。

export const PHYSICS_QUERY_CONTRACT_VERSION = 1;

export const PHYSICS_QUERY_METHOD_NAMES = Object.freeze([
  'raycast',
  'sphereCast',
  'closestPoint',
  'sampleGroundHeight',
  'hasLineOfSight',
]);

/**
 * 构建零开销兜底空实现（用于纯逻辑单测或未挂载物理世界时的安全降级）。
 */
export function createNullPhysicsQueryAdapter() {
  return Object.freeze({
    contractVersion: PHYSICS_QUERY_CONTRACT_VERSION,
    raycast() {
      return null;
    },
    sphereCast() {
      return null;
    },
    closestPoint(point) {
      return point ? { x: Number(point.x ?? point[0] ?? 0), y: Number(point.y ?? point[1] ?? 0), z: Number(point.z ?? point[2] ?? 0), distance: Infinity } : null;
    },
    sampleGroundHeight() {
      return 0;
    },
    hasLineOfSight() {
      return true;
    },
  });
}

/**
 * 将任意物理实现或局部回调对象归一化为标准 IPhysicsQueryContract 适配器（不引入任何 physics/ 静态依赖）。
 */
export function createPhysicsQueryContract(impl = null) {
  const fallback = createNullPhysicsQueryAdapter();
  if (!impl || typeof impl !== 'object') {
    return fallback;
  }
  return Object.freeze({
    contractVersion: PHYSICS_QUERY_CONTRACT_VERSION,
    raycast: typeof impl.raycast === 'function' ? (...args) => impl.raycast(...args) : fallback.raycast,
    sphereCast: typeof impl.sphereCast === 'function' ? (...args) => impl.sphereCast(...args) : fallback.sphereCast,
    closestPoint: typeof impl.closestPoint === 'function' ? (...args) => impl.closestPoint(...args) : fallback.closestPoint,
    sampleGroundHeight: typeof impl.sampleGroundHeight === 'function' ? (...args) => impl.sampleGroundHeight(...args) : fallback.sampleGroundHeight,
    hasLineOfSight: typeof impl.hasLineOfSight === 'function' ? (...args) => impl.hasLineOfSight(...args) : fallback.hasLineOfSight,
  });
}

/**
 * 校验外部传入对象是否至少实现关键物理查询契约方法。
 */
export function validatePhysicsQueryAdapter(adapter) {
  const missing = [];
  if (!adapter || typeof adapter !== 'object') {
    return { valid: false, missing: [...PHYSICS_QUERY_METHOD_NAMES] };
  }
  for (let i = 0; i < PHYSICS_QUERY_METHOD_NAMES.length; i += 1) {
    const name = PHYSICS_QUERY_METHOD_NAMES[i];
    if (typeof adapter[name] !== 'function') {
      missing.push(name);
    }
  }
  return { valid: missing.length === 0, missing };
}

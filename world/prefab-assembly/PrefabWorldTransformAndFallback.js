// PrefabWorldTransformAndFallback.js — Prefab 世界变换/碰撞体投影、程序化占位构建与双面材质保真辅助（<=270L，零 DOM/Three 裸引用）。

import { COLLIDER_TYPES } from './PrefabValidator.js';

export function sanitizeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function normalizeVec3(input, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(input)) {
    return {
      x: sanitizeNumber(input[0], fallback.x),
      y: sanitizeNumber(input[1], fallback.y),
      z: sanitizeNumber(input[2], fallback.z),
    };
  }
  if (input && typeof input === 'object') {
    return {
      x: sanitizeNumber(input.x, fallback.x),
      y: sanitizeNumber(input.y, fallback.y),
      z: sanitizeNumber(input.z, fallback.z),
    };
  }
  return { ...fallback };
}

export function normalizeScale(scaleInput) {
  if (typeof scaleInput === 'number' && Number.isFinite(scaleInput) && scaleInput > 0) {
    return { x: scaleInput, y: scaleInput, z: scaleInput };
  }
  const vec = normalizeVec3(scaleInput, { x: 1, y: 1, z: 1 });
  return {
    x: Math.max(0.001, Math.abs(vec.x)),
    y: Math.max(0.001, Math.abs(vec.y)),
    z: Math.max(0.001, Math.abs(vec.z)),
  };
}

/** 将本地坐标按 scale -> rotationY -> position 精确变换到世界坐标。 */
export function transformLocalPointToWorld(localPoint, transform) {
  const sx = localPoint.x * transform.scale.x;
  const sy = localPoint.y * transform.scale.y;
  const sz = localPoint.z * transform.scale.z;
  const cosY = Math.cos(transform.rotationY);
  const sinY = Math.sin(transform.rotationY);
  return {
    x: Number((sx * cosY + sz * sinY + transform.position.x).toFixed(4)),
    y: Number((sy + transform.position.y).toFixed(4)),
    z: Number((-sx * sinY + sz * cosY + transform.position.z).toFixed(4)),
  };
}

export function transformColliderToWorld(collider, index, instanceId, transform) {
  const colliderId = collider.id ? `${instanceId}_${collider.id}` : `${instanceId}_col_${index}`;

  if (collider.type === COLLIDER_TYPES.BOX) {
    let localMinX, localMaxX, localMinY, localMaxY, localMinZ, localMaxZ;
    if (Array.isArray(collider.size)) {
      const center = normalizeVec3(collider.offset || collider.center, { x: 0, y: collider.size[1] * 0.5, z: 0 });
      localMinX = center.x - collider.size[0] * 0.5;
      localMaxX = center.x + collider.size[0] * 0.5;
      localMinY = Number.isFinite(collider.minY) ? collider.minY : center.y - collider.size[1] * 0.5;
      localMaxY = Number.isFinite(collider.maxY) ? collider.maxY : center.y + collider.size[1] * 0.5;
      localMinZ = center.z - collider.size[2] * 0.5;
      localMaxZ = center.z + collider.size[2] * 0.5;
    } else if (Array.isArray(collider.halfExtents)) {
      const center = normalizeVec3(collider.offset || collider.center, { x: 0, y: collider.halfExtents[1], z: 0 });
      localMinX = center.x - collider.halfExtents[0];
      localMaxX = center.x + collider.halfExtents[0];
      localMinY = Number.isFinite(collider.minY) ? collider.minY : center.y - collider.halfExtents[1];
      localMaxY = Number.isFinite(collider.maxY) ? collider.maxY : center.y + collider.halfExtents[1];
      localMinZ = center.z - collider.halfExtents[2];
      localMaxZ = center.z + collider.halfExtents[2];
    } else {
      localMinX = collider.minX; localMaxX = collider.maxX;
      localMinY = sanitizeNumber(collider.minY, 0);
      localMaxY = sanitizeNumber(collider.maxY, localMinY + 1.2);
      localMinZ = collider.minZ; localMaxZ = collider.maxZ;
    }

    const localCenter = { x: (localMinX + localMaxX) * 0.5, y: (localMinY + localMaxY) * 0.5, z: (localMinZ + localMaxZ) * 0.5 };
    const worldCenter = transformLocalPointToWorld(localCenter, transform);
    const halfX = Math.abs(localMaxX - localMinX) * 0.5 * transform.scale.x;
    const halfZ = Math.abs(localMaxZ - localMinZ) * 0.5 * transform.scale.z;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lx of [localMinX, localMaxX]) {
      for (const lz of [localMinZ, localMaxZ]) {
        const wp = transformLocalPointToWorld({ x: lx, y: 0, z: lz }, transform);
        if (wp.x < minX) minX = wp.x; if (wp.x > maxX) maxX = wp.x;
        if (wp.z < minZ) minZ = wp.z; if (wp.z > maxZ) maxZ = wp.z;
      }
    }

    return {
      kind: 'solid',
      data: {
        id: colliderId, type: 'box', centerX: worldCenter.x, centerZ: worldCenter.z,
        halfX: Number(halfX.toFixed(4)), halfZ: Number(halfZ.toFixed(4)), rotationY: transform.rotationY,
        minX: Number(minX.toFixed(4)), maxX: Number(maxX.toFixed(4)),
        minY: Number((localMinY * transform.scale.y + transform.position.y).toFixed(4)),
        maxY: Number((localMaxY * transform.scale.y + transform.position.y).toFixed(4)),
        minZ: Number(minZ.toFixed(4)), maxZ: Number(maxZ.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  if (collider.type === COLLIDER_TYPES.CYLINDER) {
    const worldCenter = transformLocalPointToWorld(normalizeVec3(collider.offset || collider.center), transform);
    const radius = collider.radius * Math.max(transform.scale.x, transform.scale.z);
    const minY = sanitizeNumber(collider.minY, 0) * transform.scale.y + transform.position.y;
    const maxY = sanitizeNumber(collider.maxY, sanitizeNumber(collider.height, 1.4)) * transform.scale.y + transform.position.y;
    return {
      kind: 'solid',
      data: {
        id: colliderId, type: 'cylinder', x: worldCenter.x, z: worldCenter.z, radius: Number(radius.toFixed(4)),
        minX: Number((worldCenter.x - radius).toFixed(4)), maxX: Number((worldCenter.x + radius).toFixed(4)),
        minZ: Number((worldCenter.z - radius).toFixed(4)), maxZ: Number((worldCenter.z + radius).toFixed(4)),
        minY: Number(minY.toFixed(4)), maxY: Number(maxY.toFixed(4)), blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  if (collider.type === COLLIDER_TYPES.RAMP) {
    const startW = transformLocalPointToWorld(normalizeVec3(collider.start), transform);
    const endW = transformLocalPointToWorld(normalizeVec3(collider.end), transform);
    const widthMeters = sanitizeNumber(collider.widthMeters, 2.2) * Math.max(transform.scale.x, transform.scale.z);
    return {
      kind: 'walkable',
      data: { id: colliderId, type: 'ramp', start: startW, end: endW, widthMeters: Number(widthMeters.toFixed(4)), blocksCamera: collider.blocksCamera !== false },
    };
  }

  if (collider.type === COLLIDER_TYPES.WALKABLE_PLATFORM) {
    let lx0, lx1, lz0, lz1;
    if (Array.isArray(collider.size)) {
      const center = normalizeVec3(collider.offset || collider.center);
      lx0 = center.x - collider.size[0] * 0.5; lx1 = center.x + collider.size[0] * 0.5;
      lz0 = center.z - (collider.size[2] ?? collider.size[1]) * 0.5; lz1 = center.z + (collider.size[2] ?? collider.size[1]) * 0.5;
    } else {
      lx0 = collider.minX; lx1 = collider.maxX; lz0 = collider.minZ; lz1 = collider.maxZ;
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lx of [lx0, lx1]) {
      for (const lz of [lz0, lz1]) {
        const wp = transformLocalPointToWorld({ x: lx, y: 0, z: lz }, transform);
        if (wp.x < minX) minX = wp.x; if (wp.x > maxX) maxX = wp.x;
        if (wp.z < minZ) minZ = wp.z; if (wp.z > maxZ) maxZ = wp.z;
      }
    }
    const topY = sanitizeNumber(collider.topY, 0) * transform.scale.y + transform.position.y;
    const bottomY = sanitizeNumber(collider.bottomY, sanitizeNumber(collider.topY, 0) - 0.3) * transform.scale.y + transform.position.y;
    return {
      kind: 'walkable',
      data: {
        id: colliderId, type: 'walkablePlatform',
        minX: Number(minX.toFixed(4)), maxX: Number(maxX.toFixed(4)),
        minZ: Number(minZ.toFixed(4)), maxZ: Number(maxZ.toFixed(4)),
        bottomY: Number(bottomY.toFixed(4)), topY: Number(topY.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }
  return null;
}

/** 按 proceduralFallback 通过跨框架后端驱动同步构建占位网格（无商业资产时视觉与碰撞体 1:1 匹配）。 */
export function buildProceduralFallbackObject3D(fallbackSpec, backendAdapter, instanceId) {
  const group = backendAdapter.createGroup(`${instanceId}_fallback`);
  const createdGeometries = [], createdMaterials = [];
  const parts = Array.isArray(fallbackSpec.parts)
    ? fallbackSpec.parts
    : [{
      shape: fallbackSpec.shape || 'box', size: fallbackSpec.size || [1, 1, 1],
      offset: fallbackSpec.offset || [0, (fallbackSpec.size?.[1] ?? 1) * 0.5, 0],
      color: fallbackSpec.color ?? 0x6b7280, radius: fallbackSpec.radius, height: fallbackSpec.height,
    }];

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    let geometry = null;
    if (part.shape === 'cylinder' && typeof backendAdapter.createCylinderGeometry === 'function') {
      const r = sanitizeNumber(part.radius, 0.5), h = sanitizeNumber(part.height, 1.2);
      geometry = backendAdapter.createCylinderGeometry(r, r, h, 12);
    } else if (typeof backendAdapter.createBoxGeometry === 'function') {
      const s = Array.isArray(part.size) ? part.size : [1, 1, 1];
      geometry = backendAdapter.createBoxGeometry(s[0], s[1], s[2]);
    }
    if (!geometry) continue;
    createdGeometries.push(geometry);

    const material = backendAdapter.createPbrMaterial({
      color: part.color ?? 0x6b7280, roughness: sanitizeNumber(part.roughness, 0.85), metalness: sanitizeNumber(part.metalness, 0.12),
    });
    createdMaterials.push(material);
    const mesh = backendAdapter.createMesh(geometry, material, `${instanceId}_fallback_part_${i}`);
    if (!mesh) continue;
    const off = normalizeVec3(part.offset);
    if (mesh.position && typeof mesh.position.set === 'function') mesh.position.set(off.x, off.y, off.z);
    group.add(mesh);
  }

  return {
    group,
    dispose() {
      for (const g of createdGeometries) {
        if (backendAdapter.disposeResource) backendAdapter.disposeResource(g);
        else if (typeof g.dispose === 'function') g.dispose();
      }
      for (const m of createdMaterials) {
        if (backendAdapter.disposeResource) backendAdapter.disposeResource(m);
        else if (typeof m.dispose === 'function') m.dispose();
      }
    },
  };
}

/** 保留加载后 GLB 模型上所有材质的 DoubleSide 防破面属性。 */
export function ensureDoubleSidedPreserved(nodeRoot, backendAdapter, visualSpec, context) {
  if (!nodeRoot || visualSpec.preserveDoubleSide === false) return;
  const doubleSideValue = backendAdapter && typeof backendAdapter.constants?.DoubleSide === 'number'
    ? backendAdapter.constants.DoubleSide : 2;
  const stack = [nodeRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if ((cur.isMesh || cur.isSkinnedMesh) && cur.material) {
      const mats = Array.isArray(cur.material) ? cur.material : [cur.material];
      for (const mat of mats) {
        if (mat && (mat.doubleSided === true || mat.userData?.doubleSided === true)) mat.side = doubleSideValue;
      }
    }
    if (Array.isArray(cur.children)) for (const child of cur.children) stack.push(child);
  }
  if (typeof context.onModelMounted === 'function') context.onModelMounted(nodeRoot, visualSpec);
}

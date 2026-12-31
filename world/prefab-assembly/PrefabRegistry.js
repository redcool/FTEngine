// PrefabRegistry.js — Unity 风格通用 Prefab 预制体注册表与一体化实例化器（视觉 + 碰撞体 + 无商业回退 + 挂点）。
// 职责：
//   1. 注册期通过 PrefabValidator 强制拦截无碰撞体实体家具/道具/建筑与缺程序化回退的非法定义。
//   2. instantiate(prefabId, transform, context) 一次调用同步输出：
//        - object3D（同步构建 proceduralFallback 占位节点，可选异步无损热升级为 GLB 并保留 doubleSided 防破面）；
//        - worldColliders（精确变换 position / rotationY / scale 至世界空间，保留高度区间 minY..maxY 与旋转 OBB）；
//        - worldWalkableSurfaces（坡道 ramp 与可站立平台 walkablePlatform）；
//        - sockets 与 interactPoint（世界空间交互锚点）。
//   3. 提供 attachToSurfaceResolver(instance, resolver) 1 行代码将全部实体碰撞体与可行走面注册进 WalkableSurfaceResolver。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
import {
  COLLIDER_TYPES,
  assertValidPrefabDefinition,
} from './PrefabValidator.js';

function sanitizeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeVec3(input, fallback = { x: 0, y: 0, z: 0 }) {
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

function normalizeScale(scaleInput) {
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

/**
 * 将本地坐标按 scale -> rotationY -> position 精确变换到世界坐标。
 */
function transformLocalPointToWorld(localPoint, transform) {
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

function transformColliderToWorld(collider, index, instanceId, transform) {
  const colliderId = collider.id
    ? `${instanceId}_${collider.id}`
    : `${instanceId}_col_${index}`;

  if (collider.type === COLLIDER_TYPES.BOX) {
    let localMinX, localMaxX, localMinY, localMaxY, localMinZ, localMaxZ;
    if (Array.isArray(collider.size)) {
      const center = normalizeVec3(collider.offset || collider.center, {
        x: 0,
        y: collider.size[1] * 0.5,
        z: 0,
      });
      localMinX = center.x - collider.size[0] * 0.5;
      localMaxX = center.x + collider.size[0] * 0.5;
      localMinY = Number.isFinite(collider.minY) ? collider.minY : center.y - collider.size[1] * 0.5;
      localMaxY = Number.isFinite(collider.maxY) ? collider.maxY : center.y + collider.size[1] * 0.5;
      localMinZ = center.z - collider.size[2] * 0.5;
      localMaxZ = center.z + collider.size[2] * 0.5;
    } else if (Array.isArray(collider.halfExtents)) {
      const center = normalizeVec3(collider.offset || collider.center, {
        x: 0,
        y: collider.halfExtents[1],
        z: 0,
      });
      localMinX = center.x - collider.halfExtents[0];
      localMaxX = center.x + collider.halfExtents[0];
      localMinY = Number.isFinite(collider.minY) ? collider.minY : center.y - collider.halfExtents[1];
      localMaxY = Number.isFinite(collider.maxY) ? collider.maxY : center.y + collider.halfExtents[1];
      localMinZ = center.z - collider.halfExtents[2];
      localMaxZ = center.z + collider.halfExtents[2];
    } else {
      localMinX = collider.minX;
      localMaxX = collider.maxX;
      localMinY = sanitizeNumber(collider.minY, 0);
      localMaxY = sanitizeNumber(collider.maxY, localMinY + 1.2);
      localMinZ = collider.minZ;
      localMaxZ = collider.maxZ;
    }

    const localCenter = {
      x: (localMinX + localMaxX) * 0.5,
      y: (localMinY + localMaxY) * 0.5,
      z: (localMinZ + localMaxZ) * 0.5,
    };
    const worldCenter = transformLocalPointToWorld(localCenter, transform);
    const halfX = Math.abs(localMaxX - localMinX) * 0.5 * transform.scale.x;
    const halfZ = Math.abs(localMaxZ - localMinZ) * 0.5 * transform.scale.z;

    // 同步计算旋转后的世界紧致包围盒 AABB，以及精确 OBB 参数供 WalkableSurfaceResolver 使用
    const xs = [localMinX, localMaxX];
    const zs = [localMinZ, localMaxZ];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lx of xs) {
      for (const lz of zs) {
        const wp = transformLocalPointToWorld({ x: lx, y: 0, z: lz }, transform);
        if (wp.x < minX) minX = wp.x;
        if (wp.x > maxX) maxX = wp.x;
        if (wp.z < minZ) minZ = wp.z;
        if (wp.z > maxZ) maxZ = wp.z;
      }
    }

    return {
      kind: 'solid',
      data: {
        id: colliderId,
        type: 'box',
        centerX: worldCenter.x,
        centerZ: worldCenter.z,
        halfX: Number(halfX.toFixed(4)),
        halfZ: Number(halfZ.toFixed(4)),
        rotationY: transform.rotationY,
        minX: Number(minX.toFixed(4)),
        maxX: Number(maxX.toFixed(4)),
        minY: Number((localMinY * transform.scale.y + transform.position.y).toFixed(4)),
        maxY: Number((localMaxY * transform.scale.y + transform.position.y).toFixed(4)),
        minZ: Number(minZ.toFixed(4)),
        maxZ: Number(maxZ.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  if (collider.type === COLLIDER_TYPES.CYLINDER) {
    const localCenter = normalizeVec3(collider.offset || collider.center, { x: 0, y: 0, z: 0 });
    const worldCenter = transformLocalPointToWorld(localCenter, transform);
    const radius = collider.radius * Math.max(transform.scale.x, transform.scale.z);
    const minY = sanitizeNumber(collider.minY, 0) * transform.scale.y + transform.position.y;
    const maxY =
      sanitizeNumber(collider.maxY, sanitizeNumber(collider.height, 1.4)) * transform.scale.y +
      transform.position.y;

    return {
      kind: 'solid',
      data: {
        id: colliderId,
        type: 'cylinder',
        x: worldCenter.x,
        z: worldCenter.z,
        radius: Number(radius.toFixed(4)),
        minX: Number((worldCenter.x - radius).toFixed(4)),
        maxX: Number((worldCenter.x + radius).toFixed(4)),
        minZ: Number((worldCenter.z - radius).toFixed(4)),
        maxZ: Number((worldCenter.z + radius).toFixed(4)),
        minY: Number(minY.toFixed(4)),
        maxY: Number(maxY.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  if (collider.type === COLLIDER_TYPES.RAMP) {
    const startW = transformLocalPointToWorld(normalizeVec3(collider.start), transform);
    const endW = transformLocalPointToWorld(normalizeVec3(collider.end), transform);
    const widthMeters =
      sanitizeNumber(collider.widthMeters, 2.2) * Math.max(transform.scale.x, transform.scale.z);
    return {
      kind: 'walkable',
      data: {
        id: colliderId,
        type: 'ramp',
        start: startW,
        end: endW,
        widthMeters: Number(widthMeters.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  if (collider.type === COLLIDER_TYPES.WALKABLE_PLATFORM) {
    let lx0, lx1, lz0, lz1;
    if (Array.isArray(collider.size)) {
      const center = normalizeVec3(collider.offset || collider.center);
      lx0 = center.x - collider.size[0] * 0.5;
      lx1 = center.x + collider.size[0] * 0.5;
      lz0 = center.z - (collider.size[2] ?? collider.size[1]) * 0.5;
      lz1 = center.z + (collider.size[2] ?? collider.size[1]) * 0.5;
    } else {
      lx0 = collider.minX;
      lx1 = collider.maxX;
      lz0 = collider.minZ;
      lz1 = collider.maxZ;
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const lx of [lx0, lx1]) {
      for (const lz of [lz0, lz1]) {
        const wp = transformLocalPointToWorld({ x: lx, y: 0, z: lz }, transform);
        if (wp.x < minX) minX = wp.x;
        if (wp.x > maxX) maxX = wp.x;
        if (wp.z < minZ) minZ = wp.z;
        if (wp.z > maxZ) maxZ = wp.z;
      }
    }
    const topY = sanitizeNumber(collider.topY, 0) * transform.scale.y + transform.position.y;
    const bottomY =
      sanitizeNumber(collider.bottomY, sanitizeNumber(collider.topY, 0) - 0.3) * transform.scale.y +
      transform.position.y;
    return {
      kind: 'walkable',
      data: {
        id: colliderId,
        type: 'walkablePlatform',
        minX: Number(minX.toFixed(4)),
        maxX: Number(maxX.toFixed(4)),
        minZ: Number(minZ.toFixed(4)),
        maxZ: Number(maxZ.toFixed(4)),
        bottomY: Number(bottomY.toFixed(4)),
        topY: Number(topY.toFixed(4)),
        blocksCamera: collider.blocksCamera !== false,
      },
    };
  }

  return null;
}

/**
 * 按 proceduralFallback 通过跨框架后端驱动同步构建占位网格（确保零商业资产时物理尺寸与视觉完全一致）。
 */
function buildProceduralFallbackObject3D(fallbackSpec, backendAdapter, instanceId) {
  const group = backendAdapter.createGroup(`${instanceId}_fallback`);
  const createdGeometries = [];
  const createdMaterials = [];

  const parts = Array.isArray(fallbackSpec.parts)
    ? fallbackSpec.parts
    : [
        {
          shape: fallbackSpec.shape || 'box',
          size: fallbackSpec.size || [1, 1, 1],
          offset: fallbackSpec.offset || [0, (fallbackSpec.size?.[1] ?? 1) * 0.5, 0],
          color: fallbackSpec.color ?? 0x6b7280,
          radius: fallbackSpec.radius,
          height: fallbackSpec.height,
        },
      ];

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    let geometry = null;
    if (part.shape === 'cylinder' && typeof backendAdapter.createCylinderGeometry === 'function') {
      const r = sanitizeNumber(part.radius, 0.5);
      const h = sanitizeNumber(part.height, 1.2);
      geometry = backendAdapter.createCylinderGeometry(r, r, h, 12);
    } else if (typeof backendAdapter.createBoxGeometry === 'function') {
      const s = Array.isArray(part.size) ? part.size : [1, 1, 1];
      geometry = backendAdapter.createBoxGeometry(s[0], s[1], s[2]);
    }
    if (!geometry) continue;
    createdGeometries.push(geometry);

    const material = backendAdapter.createPbrMaterial({
      color: part.color ?? 0x6b7280,
      roughness: sanitizeNumber(part.roughness, 0.85),
      metalness: sanitizeNumber(part.metalness, 0.12),
    });
    createdMaterials.push(material);

    const mesh = backendAdapter.createMesh(geometry, material, `${instanceId}_fallback_part_${i}`);
    if (!mesh) continue;
    const off = normalizeVec3(part.offset);
    if (mesh.position && typeof mesh.position.set === 'function') {
      mesh.position.set(off.x, off.y, off.z);
    }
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

/**
 * 保留加载后 GLB 模型上所有材质的 DoubleSide 防破面属性（如提供共享材质则调用 doubleSide 保真派生逻辑）。
 */
function ensureDoubleSidedPreserved(nodeRoot, backendAdapter, visualSpec, context) {
  if (!nodeRoot || visualSpec.preserveDoubleSide === false) return;
  const doubleSideValue =
    backendAdapter && typeof backendAdapter.constants?.DoubleSide === 'number'
      ? backendAdapter.constants.DoubleSide
      : 2;

  const stack = [nodeRoot];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if ((cur.isMesh || cur.isSkinnedMesh) && cur.material) {
      const mats = Array.isArray(cur.material) ? cur.material : [cur.material];
      for (const mat of mats) {
        if (mat && (mat.doubleSided === true || mat.userData?.doubleSided === true)) {
          mat.side = doubleSideValue;
        }
      }
    }
    if (Array.isArray(cur.children)) {
      for (const child of cur.children) stack.push(child);
    }
  }
  if (typeof context.onModelMounted === 'function') {
    context.onModelMounted(nodeRoot, visualSpec);
  }
}

/**
 * 1 行辅助函数：将 Prefab 实例的所有实体碰撞体与可行走面注册进 WalkableSurfaceResolver。
 */
export function attachPrefabInstanceToSurfaceResolver(prefabInstance, walkableSurfaceResolver) {
  if (!prefabInstance || !walkableSurfaceResolver) {
    throw new Error('attachPrefabInstanceToSurfaceResolver 需要有效的 prefabInstance 与 walkableSurfaceResolver');
  }
  if (typeof walkableSurfaceResolver.registerPrefabInstance === 'function') {
    return walkableSurfaceResolver.registerPrefabInstance(prefabInstance);
  }
  const registeredObstacleIds = [];
  for (const col of prefabInstance.worldColliders || []) {
    if (typeof walkableSurfaceResolver.addSolidObstacle === 'function') {
      const added = walkableSurfaceResolver.addSolidObstacle(col);
      registeredObstacleIds.push(added.id);
    }
  }
  return { registeredObstacleIds, registeredSurfaceIds: [] };
}

/**
 * 创建 Unity 风格通用 Prefab 注册表与实例化工厂。
 */
export function createPrefabRegistry() {
  const definitionsById = new Map();
  let instanceSequence = 0;

  function register(definition) {
    assertValidPrefabDefinition(definition);
    const id = definition.id.trim();
    // 保留可能存在的二进制/TypedArray meshletData 引用，其余元数据深拷贝隔离外部修改
    const rawMeshletData = definition.meshletData ?? definition.visual?.meshletData ?? null;
    const rawWithoutBinary = { ...definition };
    delete rawWithoutBinary.meshletData;
    if (rawWithoutBinary.visual && rawWithoutBinary.visual.meshletData !== undefined) {
      rawWithoutBinary.visual = { ...rawWithoutBinary.visual };
      delete rawWithoutBinary.visual.meshletData;
    }
    const clonedDef = JSON.parse(JSON.stringify(rawWithoutBinary));
    clonedDef.id = id;
    if (rawMeshletData !== null) {
      clonedDef.meshletData = rawMeshletData;
    }
    definitionsById.set(id, Object.freeze(clonedDef));
    return clonedDef;
  }

  function registerMany(definitions) {
    if (!Array.isArray(definitions)) {
      throw new Error('registerMany 需要传入 Prefab 定义数组');
    }
    return definitions.map((def) => register(def));
  }

  function get(prefabId) {
    return definitionsById.get(prefabId) || null;
  }

  function has(prefabId) {
    return definitionsById.has(prefabId);
  }

  function list(category = null) {
    const all = Array.from(definitionsById.values());
    return category ? all.filter((def) => def.category === category) : all;
  }

  function unregister(prefabId) {
    return definitionsById.delete(prefabId);
  }

  /**
   * 实例化一个已注册 Prefab：同步生成世界空间碰撞体、可行走面、挂点、交互点与可选 3D 节点（支持异步热升级 GLB）。
   */
  function instantiate(prefabId, transformInput = {}, context = {}) {
    const def = definitionsById.get(prefabId);
    if (!def) {
      throw new Error(`未注册的 Prefab ID: "${String(prefabId)}"`);
    }

    instanceSequence += 1;
    const instanceId =
      typeof transformInput.instanceId === 'string' && transformInput.instanceId.trim()
        ? transformInput.instanceId.trim()
        : `${def.id}#${instanceSequence}`;

    const transform = {
      position: normalizeVec3(transformInput.position),
      rotationY: sanitizeNumber(transformInput.rotationY, 0),
      scale: normalizeScale(transformInput.scale),
    };

    const worldColliders = [];
    const worldWalkableSurfaces = [];
    for (let i = 0; i < def.colliders.length; i += 1) {
      const transformed = transformColliderToWorld(def.colliders[i], i, instanceId, transform);
      if (!transformed) continue;
      if (transformed.kind === 'solid') worldColliders.push(transformed.data);
      else if (transformed.kind === 'walkable') worldWalkableSurfaces.push(transformed.data);
    }

    const sockets = {};
    if (def.sockets && typeof def.sockets === 'object') {
      for (const [socketName, localOffset] of Object.entries(def.sockets)) {
        sockets[socketName] = transformLocalPointToWorld(normalizeVec3(localOffset), transform);
      }
    }

    const interactPoint = def.interact
      ? {
          position: transformLocalPointToWorld(normalizeVec3(def.interact.offset), transform),
          radiusMeters: sanitizeNumber(def.interact.radiusMeters, 1.8),
          promptText: String(def.interact.promptText || ''),
        }
      : null;

    let object3D = null;
    let fallbackHandle = null;
    let upgradePromise = null;
    let disposed = false;

    const backendAdapter = resolveSystemsBackendAdapter(context.backendAdapter || context.threeNamespace);
    if (backendAdapter && backendAdapter.capabilities?.().hasGroup) {
      object3D = backendAdapter.createGroup(instanceId);
      if (object3D.position && typeof object3D.position.set === 'function') {
        object3D.position.set(transform.position.x, transform.position.y, transform.position.z);
      }
      if (object3D.rotation) {
        object3D.rotation.y = transform.rotationY;
      }
      if (object3D.scale && typeof object3D.scale.set === 'function') {
        object3D.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
      }

      fallbackHandle = buildProceduralFallbackObject3D(
        def.visual.proceduralFallback,
        backendAdapter,
        instanceId
      );
      object3D.add(fallbackHandle.group);

      // 若提供异步/同步 meshResolver 且配置了 glbUrl，完成后自动无缝热替换回退模型并保留双面材质
      if (def.visual.glbUrl && typeof context.meshResolver === 'function') {
        const applyResolvedModel = (resolvedModel) => {
          if (disposed || !resolvedModel || !object3D) return null;
          ensureDoubleSidedPreserved(resolvedModel, backendAdapter, def.visual, context);
          if (fallbackHandle && typeof object3D.remove === 'function') {
            object3D.remove(fallbackHandle.group);
            fallbackHandle.dispose();
            fallbackHandle = null;
          }
          object3D.add(resolvedModel);
          return resolvedModel;
        };

        const maybePromise = context.meshResolver(def.visual, def);
        if (maybePromise && typeof maybePromise.then === 'function') {
          upgradePromise = maybePromise.then(applyResolvedModel).catch(() => null);
        } else if (maybePromise) {
          applyResolvedModel(maybePromise);
        }
      }
    }

    const gpuDrivenMeta = {
      meshletBinUrl: def.meshletBinUrl || def.visual?.meshletBinUrl || null,
      meshletData: def.meshletData || null,
      gpuDrivenBucket: def.gpuDrivenBucket ?? def.visual?.gpuDrivenBucket ?? null,
    };

    const instance = {
      instanceId,
      prefabId: def.id,
      category: def.category,
      audioTag: def.audioTag || null,
      transform,
      object3D,
      worldColliders,
      worldWalkableSurfaces,
      sockets,
      interactPoint,
      gpuDrivenMeta,
      upgradePromise,
      attachToSurfaceResolver(walkableSurfaceResolver) {
        return attachPrefabInstanceToSurfaceResolver(instance, walkableSurfaceResolver);
      },
      attachToGpuDrivenBridge(gpuDrivenBridge, bridgeOptions = {}) {
        if (!gpuDrivenBridge || typeof gpuDrivenBridge.registerPrefabInstance !== 'function') {
          throw new Error('attachToGpuDrivenBridge 需要有效的 PrefabGpuDrivenBridge 实例');
        }
        return gpuDrivenBridge.registerPrefabInstance(instance, bridgeOptions);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (fallbackHandle) {
          fallbackHandle.dispose();
          fallbackHandle = null;
        }
      },
    };

    return instance;
  }

  return {
    register,
    registerMany,
    get,
    has,
    list,
    unregister,
    instantiate,
  };
}

// PrefabRegistry.js — Unity 风格通用 Prefab 预制体注册表与一体化实例化器（<=220L，零 DOM/Three 裸引用）。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
import { assertValidPrefabDefinition } from './PrefabValidator.js';
import {
  sanitizeNumber,
  normalizeVec3,
  normalizeScale,
  transformLocalPointToWorld,
  transformColliderToWorld,
  buildProceduralFallbackObject3D,
  ensureDoubleSidedPreserved,
} from './PrefabWorldTransformAndFallback.js';

/** 1 行辅助函数：将 Prefab 实例的所有实体碰撞体与可行走面注册进 WalkableSurfaceResolver。 */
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

/** 创建 Unity 风格通用 Prefab 注册表与实例化工厂。 */
export function createPrefabRegistry() {
  const definitionsById = new Map();
  let instanceSequence = 0;

  function register(definition) {
    assertValidPrefabDefinition(definition);
    const id = definition.id.trim();
    const rawMeshletData = definition.meshletData ?? definition.visual?.meshletData ?? null;
    const rawWithoutBinary = { ...definition };
    delete rawWithoutBinary.meshletData;
    if (rawWithoutBinary.visual && rawWithoutBinary.visual.meshletData !== undefined) {
      rawWithoutBinary.visual = { ...rawWithoutBinary.visual };
      delete rawWithoutBinary.visual.meshletData;
    }
    const clonedDef = JSON.parse(JSON.stringify(rawWithoutBinary));
    clonedDef.id = id;
    if (rawMeshletData !== null) clonedDef.meshletData = rawMeshletData;
    definitionsById.set(id, Object.freeze(clonedDef));
    return clonedDef;
  }

  function registerMany(definitions) {
    if (!Array.isArray(definitions)) throw new Error('registerMany 需要传入 Prefab 定义数组');
    return definitions.map((def) => register(def));
  }

  function list(category = null) {
    const all = Array.from(definitionsById.values());
    return category ? all.filter((def) => def.category === category) : all;
  }

  /** 实例化一个已注册 Prefab：同步生成世界空间碰撞体、可行走面、挂点、交互点与可选 3D 节点（支持异步热升级 GLB）。 */
  function instantiate(prefabId, transformInput = {}, context = {}) {
    const def = definitionsById.get(prefabId);
    if (!def) throw new Error(`未注册的 Prefab ID: "${String(prefabId)}"`);

    instanceSequence += 1;
    const instanceId = typeof transformInput.instanceId === 'string' && transformInput.instanceId.trim()
      ? transformInput.instanceId.trim()
      : `${def.id}#${instanceSequence}`;

    const transform = {
      position: normalizeVec3(transformInput.position),
      rotationY: sanitizeNumber(transformInput.rotationY, 0),
      scale: normalizeScale(transformInput.scale),
    };

    const worldColliders = [], worldWalkableSurfaces = [];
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

    const interactPoint = def.interact ? {
      position: transformLocalPointToWorld(normalizeVec3(def.interact.offset), transform),
      radiusMeters: sanitizeNumber(def.interact.radiusMeters, 1.8),
      promptText: String(def.interact.promptText || ''),
    } : null;

    let object3D = null, fallbackHandle = null, upgradePromise = null, disposed = false;
    const backendAdapter = resolveSystemsBackendAdapter(context.backendAdapter || context.threeNamespace);
    if (backendAdapter && backendAdapter.capabilities?.().hasGroup) {
      object3D = backendAdapter.createGroup(instanceId);
      if (object3D.position && typeof object3D.position.set === 'function') {
        object3D.position.set(transform.position.x, transform.position.y, transform.position.z);
      }
      if (object3D.rotation) object3D.rotation.y = transform.rotationY;
      if (object3D.scale && typeof object3D.scale.set === 'function') {
        object3D.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
      }

      fallbackHandle = buildProceduralFallbackObject3D(def.visual.proceduralFallback, backendAdapter, instanceId);
      object3D.add(fallbackHandle.group);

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
      instanceId, prefabId: def.id, category: def.category, audioTag: def.audioTag || null,
      transform, object3D, worldColliders, worldWalkableSurfaces, sockets, interactPoint,
      gpuDrivenMeta, upgradePromise,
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
        if (fallbackHandle) { fallbackHandle.dispose(); fallbackHandle = null; }
      },
    };
    return instance;
  }

  return {
    register, registerMany,
    get: (prefabId) => definitionsById.get(prefabId) || null,
    has: (prefabId) => definitionsById.has(prefabId),
    list,
    unregister: (prefabId) => definitionsById.delete(prefabId),
    instantiate,
  };
}

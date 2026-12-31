// ProceduralBlueprintAssembler.js — JSON 参数化废土 POI 蓝图拼装器、低 DrawCall 合批编排与显存全回收适配器。
// 职责：
//   1. 读取纯 JSON 蓝图，按材质自动执行静态合批（merged）或实例化（instanced），将数十件场景部件压缩至 2~4 次 DrawCall。
//   2. 同步产出世界空间 AABB 碰撞盒列表（直供 BuildingCollisionAndZoneSystem）并支持 applyOriginShift 100m 整格原点漂移。
//   3. 内置 4 套 GameWorld 村外去单一化开箱即用废土 POI 蓝图 + Three.js 零泄漏挂载与 dispose() 全量显存回收。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
import {
  createManagedProceduralTextureCache,
} from './ProceduralPbrTextureGenerator.js';
import {
  buildJerseyBarrierGeometry,
  buildPerimeterWallGeometry,
  buildRoadSegmentGeometry,
  buildRuinedPillarGeometry,
  buildWatchtowerScaffoldGeometry,
  mergeIndexedGeometries,
  toThreeBufferGeometry,
} from './WastelandMeshGeometryBuilder.js';

export const PROCEDURAL_PART_TYPES = Object.freeze({
  ROAD_SEGMENT: 'road_segment',
  JERSEY_BARRIER: 'jersey_barrier',
  PERIMETER_WALL: 'perimeter_wall',
  RUINED_PILLAR: 'ruined_pillar',
  WATCHTOWER_SCAFFOLD: 'watchtower_scaffold',
});

function buildGeometryForPart(part) {
  const params = { ...(part.params || {}), materialPresetId: part.materialPresetId };
  switch (part.type) {
    case PROCEDURAL_PART_TYPES.ROAD_SEGMENT:
      return buildRoadSegmentGeometry(params);
    case PROCEDURAL_PART_TYPES.JERSEY_BARRIER:
      return buildJerseyBarrierGeometry(params);
    case PROCEDURAL_PART_TYPES.PERIMETER_WALL:
      return buildPerimeterWallGeometry(params);
    case PROCEDURAL_PART_TYPES.RUINED_PILLAR:
      return buildRuinedPillarGeometry(params);
    case PROCEDURAL_PART_TYPES.WATCHTOWER_SCAFFOLD:
      return buildWatchtowerScaffoldGeometry(params);
    default:
      throw new Error(`未知的程序化废土部件类型: ${part.type}`);
  }
}

function composeColumnMajorMatrix4(transform = {}) {
  const pos = transform.position || [0, 0, 0];
  const rotY = Number(transform.rotationY || 0);
  const scale = transform.scale || [1, 1, 1];
  const cosY = Math.cos(rotY);
  const sinY = Math.sin(rotY);

  const m = new Float32Array(16);
  m[0] = cosY * scale[0];
  m[1] = 0;
  m[2] = -sinY * scale[0];
  m[3] = 0;

  m[4] = 0;
  m[5] = scale[1];
  m[6] = 0;
  m[7] = 0;

  m[8] = sinY * scale[2];
  m[9] = 0;
  m[10] = cosY * scale[2];
  m[11] = 0;

  m[12] = pos[0];
  m[13] = pos[1];
  m[14] = pos[2];
  m[15] = 1;
  return m;
}

function computeTransformedAabb(localBounds, transform = {}) {
  const pos = transform.position || [0, 0, 0];
  const rotY = Number(transform.rotationY || 0);
  const scale = transform.scale || [1, 1, 1];
  const cosY = Math.cos(rotY);
  const sinY = Math.sin(rotY);

  const xs = [localBounds.min.x * scale[0], localBounds.max.x * scale[0]];
  const ys = [localBounds.min.y * scale[1], localBounds.max.y * scale[1]];
  const zs = [localBounds.min.z * scale[2], localBounds.max.z * scale[2]];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const wx = x * cosY + z * sinY + pos[0];
        const wy = y + pos[1];
        const wz = -x * sinY + z * cosY + pos[2];
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }

  return {
    minX: Number(minX.toFixed(3)),
    minY: Number(minY.toFixed(3)),
    minZ: Number(minZ.toFixed(3)),
    maxX: Number(maxX.toFixed(3)),
    maxY: Number(maxY.toFixed(3)),
    maxZ: Number(maxZ.toFixed(3)),
  };
}

/**
 * 校验并编译 JSON 参数化废土蓝图，按材质自动静态合批（merged）或实例化（instanced）。
 * @param {object} blueprint - JSON 蓝图对象。
 * @param {{ batchMode?: 'merged' | 'instanced' }} [options] - 合批策略（默认 merged 最低 DrawCall）。
 */
export function assembleProceduralBlueprint(blueprint, options = {}) {
  if (!blueprint || !Array.isArray(blueprint.parts) || blueprint.parts.length === 0) {
    throw new Error('assembleProceduralBlueprint 需要包含非空 parts 数组的蓝图对象');
  }

  const batchMode = options.batchMode === 'instanced' ? 'instanced' : 'merged';
  const colliders = [];
  const builtParts = [];

  for (let i = 0; i < blueprint.parts.length; i += 1) {
    const part = blueprint.parts[i];
    const partId = String(part.partId || `part_${i}`);
    const geometry = buildGeometryForPart(part);
    const transform = {
      position: Array.isArray(part.transform?.position) ? [...part.transform.position] : [0, 0, 0],
      rotationY: Number(part.transform?.rotationY || 0),
      scale: Array.isArray(part.transform?.scale) ? [...part.transform.scale] : [1, 1, 1],
    };

    if (part.collider !== false && part.type !== PROCEDURAL_PART_TYPES.ROAD_SEGMENT) {
      colliders.push({
        partId,
        type: part.type,
        ...computeTransformedAabb(geometry.bounds, transform),
      });
    }

    builtParts.push({
      partId,
      type: part.type,
      materialPresetId: geometry.materialPresetId,
      paramsSignature: JSON.stringify(part.params || {}),
      geometry,
      transform,
    });
  }

  const drawCallBatches = [];
  let totalVertices = 0;
  let totalTriangles = 0;

  if (batchMode === 'merged') {
    const groupsByMaterial = new Map();
    for (const item of builtParts) {
      if (!groupsByMaterial.has(item.materialPresetId)) {
        groupsByMaterial.set(item.materialPresetId, []);
      }
      groupsByMaterial.get(item.materialPresetId).push(item);
    }

    for (const [materialPresetId, items] of groupsByMaterial.entries()) {
      const mergedGeometry = mergeIndexedGeometries(items, materialPresetId);
      totalVertices += mergedGeometry.vertexCount;
      totalTriangles += mergedGeometry.triangleCount;
      drawCallBatches.push({
        batchId: `merged_${materialPresetId}`,
        mode: 'merged',
        materialPresetId,
        partCount: items.length,
        geometry: mergedGeometry,
        worldOffset: { x: 0, y: 0, z: 0 },
      });
    }
  } else {
    const groupsBySignature = new Map();
    for (const item of builtParts) {
      const sig = `${item.type}|${item.materialPresetId}|${item.paramsSignature}`;
      if (!groupsBySignature.has(sig)) {
        groupsBySignature.set(sig, []);
      }
      groupsBySignature.get(sig).push(item);
    }

    let batchIndex = 0;
    for (const items of groupsBySignature.values()) {
      const baseGeom = items[0].geometry;
      const instanceMatrices = new Float32Array(items.length * 16);
      for (let idx = 0; idx < items.length; idx += 1) {
        instanceMatrices.set(composeColumnMajorMatrix4(items[idx].transform), idx * 16);
      }
      totalVertices += baseGeom.vertexCount * items.length;
      totalTriangles += baseGeom.triangleCount * items.length;
      drawCallBatches.push({
        batchId: `instanced_${batchIndex}_${items[0].type}`,
        mode: 'instanced',
        materialPresetId: items[0].materialPresetId,
        partCount: items.length,
        geometry: baseGeom,
        instanceCount: items.length,
        instanceMatrices,
      });
      batchIndex += 1;
    }
  }

  const assembled = {
    blueprintId: String(blueprint.blueprintId || 'unnamed_blueprint'),
    seed: Number(blueprint.seed || 2026),
    batchMode,
    drawCallBatches,
    colliders,
    stats: {
      partCount: builtParts.length,
      drawCallCount: drawCallBatches.length,
      totalVertices,
      totalTriangles,
      colliderCount: colliders.length,
      drawCallReductionRatio: Number(
        (1 - drawCallBatches.length / Math.max(1, builtParts.length)).toFixed(3)
      ),
    },
    /**
     * 同步 world-streaming 100m 整格原点漂移：平移全部碰撞盒与合批偏移/实例化矩阵平移列。
     */
    applyOriginShift(deltaX, deltaZ) {
      const dx = Number(deltaX || 0);
      const dz = Number(deltaZ || 0);
      if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return;

      for (const collider of colliders) {
        collider.minX += dx;
        collider.maxX += dx;
        collider.minZ += dz;
        collider.maxZ += dz;
      }

      for (const batch of drawCallBatches) {
        if (batch.mode === 'merged') {
          batch.worldOffset.x += dx;
          batch.worldOffset.z += dz;
        } else if (batch.mode === 'instanced' && batch.instanceMatrices) {
          for (let i = 0; i < batch.instanceCount; i += 1) {
            batch.instanceMatrices[i * 16 + 12] += dx;
            batch.instanceMatrices[i * 16 + 14] += dz;
          }
        }
      }
    },
  };

  return assembled;
}

/**
 * 将编译后的蓝图通过跨框架后端驱动挂载至场景（兼容 backendAdapter 与传统 threeNamespace），并保证 dispose() 100% 回收全部显存。
 */
export function mountAssembledBlueprintToThree(assembled, backendAdapterOrThree, options = {}) {
  const adapter = resolveSystemsBackendAdapter(backendAdapterOrThree);
  if (!adapter || !adapter.capabilities?.().hasGroup) {
    throw new Error('mountAssembledBlueprintToThree 需要注入支持 createGroup 的后端驱动或 threeNamespace');
  }

  const ownsCache = !options.textureCache;
  const textureCache =
    options.textureCache ||
    createManagedProceduralTextureCache({
      defaultSize: options.textureSize || 128,
      defaultSeed: assembled.seed,
    });

  const group = adapter.createGroup(`ProceduralBlueprint_${assembled.blueprintId}`);

  const createdGeometries = [];
  const createdMaterials = [];
  const acquiredTextureKeys = [];
  let disposed = false;

  for (const batch of assembled.drawCallBatches) {
    const geometry = toThreeBufferGeometry(batch.geometry, adapter);
    createdGeometries.push(geometry);

    const texHandle = textureCache.acquire(batch.materialPresetId, {
      size: options.textureSize || 128,
      seed: assembled.seed,
      backendAdapter: adapter,
    });
    acquiredTextureKeys.push(texHandle.key);

    const material = adapter.createPbrMaterial({
      map: texHandle.gpuTextures?.map || null,
      normalMap: texHandle.gpuTextures?.normalMap || null,
      roughnessMap: texHandle.gpuTextures?.ormMap || null,
      metalnessMap: texHandle.gpuTextures?.ormMap || null,
      aoMap: texHandle.gpuTextures?.ormMap || null,
      roughness: 1.0,
      metalness: 0.45,
    });
    createdMaterials.push(material);

    if (batch.mode === 'instanced' && adapter.capabilities?.().hasInstancedMesh) {
      const instancedMesh = adapter.createInstancedMesh(geometry, material, batch.instanceCount, batch.batchId);
      const tempMat = adapter.math.createMat4();
      for (let i = 0; i < batch.instanceCount; i += 1) {
        tempMat.fromArray(batch.instanceMatrices, i * 16);
        instancedMesh.setMatrixAt(i, tempMat);
      }
      if (instancedMesh.instanceMatrix) {
        instancedMesh.instanceMatrix.needsUpdate = true;
      }
      group.add(instancedMesh);
    } else {
      const mesh = adapter.createMesh(geometry, material, batch.batchId);
      if (mesh.position && typeof mesh.position.set === 'function' && batch.worldOffset) {
        mesh.position.set(batch.worldOffset.x, batch.worldOffset.y, batch.worldOffset.z);
      }
      group.add(mesh);
    }
  }

  function applyOriginShift(deltaX, deltaZ) {
    assembled.applyOriginShift(deltaX, deltaZ);
    if (group.position && typeof group.position.set === 'function') {
      group.position.x = (group.position.x || 0) + Number(deltaX || 0);
      group.position.z = (group.position.z || 0) + Number(deltaZ || 0);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const geom of createdGeometries) {
      if (adapter.disposeResource) adapter.disposeResource(geom);
      else if (typeof geom.dispose === 'function') geom.dispose();
    }
    for (const mat of createdMaterials) {
      if (adapter.disposeResource) adapter.disposeResource(mat);
      else if (typeof mat.dispose === 'function') mat.dispose();
    }
    for (const key of acquiredTextureKeys) {
      textureCache.release(key);
    }
    if (ownsCache) {
      textureCache.disposeAll();
    }
    createdGeometries.length = 0;
    createdMaterials.length = 0;
    acquiredTextureKeys.length = 0;
  }

  return {
    group,
    stats: { ...assembled.stats },
    isDisposed: () => disposed,
    applyOriginShift,
    dispose,
  };
}

// 跨框架语义别名
export const mountAssembledBlueprintToBackend = mountAssembledBlueprintToThree;

// =============================================================================
// 4 套开箱即用的废土村外大世界 POI 参数化蓝图（直供 GameWorld v0.2.x 去单一化与无资产回退）
// =============================================================================

export function createHighwayCheckpointBlueprint(seed = 2026) {
  return {
    blueprintId: 'wasteland_highway_checkpoint',
    seed,
    parts: [
      {
        partId: 'road_north',
        type: PROCEDURAL_PART_TYPES.ROAD_SEGMENT,
        materialPresetId: 'cracked_asphalt',
        params: { lengthMeters: 22, widthMeters: 7.2 },
        transform: { position: [0, 0, 0], rotationY: 0 },
      },
      {
        partId: 'barrier_l1',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.0 },
        transform: { position: [-2.2, 0, -4.5], rotationY: 0.22 },
      },
      {
        partId: 'barrier_l2',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.0 },
        transform: { position: [-2.0, 0, 1.5], rotationY: -0.18 },
      },
      {
        partId: 'barrier_r1',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.0 },
        transform: { position: [2.4, 0, -2.0], rotationY: -0.25 },
      },
      {
        partId: 'barrier_r2',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.0 },
        transform: { position: [2.2, 0, 4.2], rotationY: 0.3 },
      },
      {
        partId: 'wall_west',
        type: PROCEDURAL_PART_TYPES.PERIMETER_WALL,
        materialPresetId: 'rusted_corrugated_steel',
        params: { lengthMeters: 10, heightMeters: 2.8, damagedNotches: 1, seed },
        transform: { position: [-6.8, 0, 0], rotationY: Math.PI * 0.5 },
      },
      {
        partId: 'wall_east',
        type: PROCEDURAL_PART_TYPES.PERIMETER_WALL,
        materialPresetId: 'rusted_corrugated_steel',
        params: { lengthMeters: 10, heightMeters: 2.8, damagedNotches: 2, seed: seed + 1 },
        transform: { position: [6.8, 0, 0], rotationY: Math.PI * 0.5 },
      },
      {
        partId: 'pillar_nw',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.2, heightMeters: 5.8, rebarCount: 5, seed },
        transform: { position: [-5.6, 0, -7.2], rotationY: 0.3 },
      },
      {
        partId: 'pillar_se',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.2, heightMeters: 4.9, rebarCount: 4, seed: seed + 7 },
        transform: { position: [5.8, 0, 7.0], rotationY: -0.5 },
      },
    ],
  };
}

export function createRuinedSubstationBlueprint(seed = 2027) {
  return {
    blueprintId: 'wasteland_ruined_substation',
    seed,
    parts: [
      {
        partId: 'substation_deck',
        type: PROCEDURAL_PART_TYPES.WATCHTOWER_SCAFFOLD,
        materialPresetId: 'weathered_concrete',
        params: { widthMeters: 3.8, depthMeters: 3.8, heightMeters: 3.56 },
        transform: { position: [0, 0, 0], rotationY: 0 },
      },
      {
        partId: 'fence_n',
        type: PROCEDURAL_PART_TYPES.PERIMETER_WALL,
        materialPresetId: 'rusted_corrugated_steel',
        params: { lengthMeters: 12, heightMeters: 2.6, damagedNotches: 2, seed },
        transform: { position: [0, 0, -6.2], rotationY: 0 },
      },
      {
        partId: 'fence_w',
        type: PROCEDURAL_PART_TYPES.PERIMETER_WALL,
        materialPresetId: 'rusted_corrugated_steel',
        params: { lengthMeters: 12, heightMeters: 2.6, damagedNotches: 1, seed: seed + 3 },
        transform: { position: [-6.2, 0, 0], rotationY: Math.PI * 0.5 },
      },
      {
        partId: 'pillar_a',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.1, heightMeters: 6.2, rebarCount: 6, seed },
        transform: { position: [5.4, 0, -4.8], rotationY: 0.2 },
      },
      {
        partId: 'pillar_b',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.0, heightMeters: 4.5, rebarCount: 4, seed: seed + 9 },
        transform: { position: [5.6, 0, 4.4], rotationY: -0.4 },
      },
      {
        partId: 'cover_front',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.2 },
        transform: { position: [0.6, 0, 5.4], rotationY: 0.1 },
      },
      {
        partId: 'cover_side',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.2 },
        transform: { position: [-3.4, 0, 4.8], rotationY: -0.45 },
      },
    ],
  };
}

export function createBrokenOverpassPierBlueprint(seed = 2028) {
  return {
    blueprintId: 'baihe_broken_overpass_pier',
    seed,
    parts: [
      {
        partId: 'road_underpass',
        type: PROCEDURAL_PART_TYPES.ROAD_SEGMENT,
        materialPresetId: 'cracked_asphalt',
        params: { lengthMeters: 24, widthMeters: 8.0 },
        transform: { position: [0, 0, 0], rotationY: Math.PI * 0.5 },
      },
      {
        partId: 'pier_left',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.85, heightMeters: 9.2, rebarCount: 6, seed },
        transform: { position: [-4.5, 0, -5.2], rotationY: 0.1 },
      },
      {
        partId: 'pier_right',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.85, heightMeters: 8.4, rebarCount: 6, seed: seed + 5 },
        transform: { position: [4.5, 0, -5.2], rotationY: -0.15 },
      },
      {
        partId: 'pier_far',
        type: PROCEDURAL_PART_TYPES.RUINED_PILLAR,
        materialPresetId: 'rebar_rubble_pillar',
        params: { widthMeters: 1.85, heightMeters: 7.0, rebarCount: 5, seed: seed + 11 },
        transform: { position: [-4.5, 0, 5.2], rotationY: 0.35 },
      },
      {
        partId: 'rubble_barrier_1',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.4 },
        transform: { position: [-1.4, 0, -1.8], rotationY: 0.65 },
      },
      {
        partId: 'rubble_barrier_2',
        type: PROCEDURAL_PART_TYPES.JERSEY_BARRIER,
        materialPresetId: 'weathered_concrete',
        params: { lengthMeters: 3.4 },
        transform: { position: [2.8, 0, 2.2], rotationY: -0.5 },
      },
    ],
  };
}

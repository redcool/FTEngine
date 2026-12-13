// PrefabGpuDrivenBridge.js — GPU-Driven × PrefabRegistry 零分叉实战桥接与 WebGPU 真机边界防护。
// 职责：
//   1. 提供真实 WebGPU 能力边界探测 probeWebGpuDrivenReadiness（校验 navigator.gpu / adapter.limits.maxStorageBufferBindingSize /
//      maxComputeWorkgroupsPerDimension / indirect 能力），显式返回 { backend: 'webgpu-indirect' | 'webgl2-fallback', fallbackReason }。
//   2. 对接 PrefabRegistry.instantiate()：WebGPU 环境优先拉取 Prefab 的 .mlet.bin Sidecar（meshletBinUrl），缺失时自动走
//      MeshletWorkerBridge 对 proceduralFallback 或外部几何体异步切片缓存；WebGL2 环境无感回退既有 InstancedMesh / 常规 Mesh。
//   3. 零实例绝不派发空 Compute（skippedEmptyComputeDispatch: true），显式 dispose() 彻底释放全部 GPU/CPU 缓冲防切场泄漏。

import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import {
  MATERIAL_BUCKETS,
  decodeMeshletAssetBinary,
  resolveMaterialBucket,
} from './GpuDrivenContracts.js';
import { composeTrsMat4 } from './GpuDrivenSceneBufferPool.js';
import { createGpuDrivenSceneRenderer } from './GpuDrivenSceneRenderer.js';
import { createMeshletAsyncBuilder } from './MeshletWorkerBridge.js';

export const DEFAULT_MIN_STORAGE_BUFFER_BINDING_BYTES = 16 * 1024 * 1024; // 16 MB
export const DEFAULT_MIN_COMPUTE_WORKGROUPS = 256;

function sanitizeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * 探测 WebGPU GPU-Driven 真机边界就绪度（显式区分 webgpu-indirect 与 webgl2-fallback 及原因）。
 * @param {object} [options] - { env, preferredBackend, adapterLimits, supportsIndirect, minStorageBufferBindingSize, minComputeWorkgroupsPerDimension }。
 * @returns {{ backend: 'webgpu-indirect' | 'webgl2-fallback', fallbackReason: string | null, isWebGpuIndirectReady: boolean, limits: object }}
 */
export function probeWebGpuDrivenReadiness(options = {}) {
  const env = options.env || globalThis;
  const preferred = String(options.preferredBackend || 'auto').toLowerCase();
  const minStorageBytes = Math.max(
    1024 * 1024,
    sanitizeFinite(options.minStorageBufferBindingSize, DEFAULT_MIN_STORAGE_BUFFER_BINDING_BYTES)
  );
  const minWorkgroups = Math.max(
    64,
    sanitizeFinite(options.minComputeWorkgroupsPerDimension, DEFAULT_MIN_COMPUTE_WORKGROUPS)
  );

  const limits = options.adapterLimits || null;
  const reportedStorageSize = sanitizeFinite(limits?.maxStorageBufferBindingSize, Infinity);
  const reportedWorkgroups = sanitizeFinite(limits?.maxComputeWorkgroupsPerDimension, Infinity);

  const makeResult = (backend, fallbackReason) => ({
    backend,
    fallbackReason,
    isWebGpuIndirectReady: backend === 'webgpu-indirect',
    limits: {
      maxStorageBufferBindingSize: Number.isFinite(reportedStorageSize) ? reportedStorageSize : null,
      maxComputeWorkgroupsPerDimension: Number.isFinite(reportedWorkgroups) ? reportedWorkgroups : null,
      minRequiredStorageBufferBytes: minStorageBytes,
      minRequiredWorkgroups: minWorkgroups,
    },
  });

  if (preferred === 'webgl2' || preferred === 'webgl2-fallback') {
    return makeResult('webgl2-fallback', 'forced_webgl2_fallback');
  }

  const hasNavigatorGpu = Boolean(env?.navigator && 'gpu' in env.navigator && env.navigator.gpu);
  if (!hasNavigatorGpu && preferred !== 'webgpu-force-probe') {
    return makeResult('webgl2-fallback', 'navigator_gpu_unavailable');
  }

  if (options.supportsIndirect === false) {
    return makeResult('webgl2-fallback', 'indirect_draw_unsupported');
  }

  if (limits) {
    if (reportedStorageSize < minStorageBytes) {
      return makeResult('webgl2-fallback', 'storage_buffer_limit_too_small');
    }
    if (reportedWorkgroups < minWorkgroups) {
      return makeResult('webgl2-fallback', 'compute_workgroup_limit_too_small');
    }
  }

  return makeResult('webgpu-indirect', null);
}

/**
 * 纯数据生成 box 几何体（用于 Prefab 缺失 .mlet.bin 时自动切片兜底，零 Three.js 依赖）。
 */
function buildBoxRawGeometry(sx, sy, sz, ox, oy, oz) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const faces = [
    { n: [0, 0, 1],  v: [[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]] },
    { n: [0, 0, -1], v: [[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]] },
    { n: [0, 1, 0],  v: [[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]] },
    { n: [0, -1, 0], v: [[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]] },
    { n: [1, 0, 0],  v: [[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]] },
    { n: [-1, 0, 0], v: [[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]] },
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let f = 0; f < faces.length; f += 1) {
    const base = f * 4;
    const face = faces[f];
    for (let k = 0; k < 4; k += 1) {
      positions.push(face.v[k][0] + ox, face.v[k][1] + oy, face.v[k][2] + oz);
      normals.push(face.n[0], face.n[1], face.n[2]);
    }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * 纯数据生成圆柱体几何体（用于油桶/柱子 Prefab 兜底自动切片）。
 */
function buildCylinderRawGeometry(radius, height, ox, oy, oz, segments = 12) {
  const halfH = height * 0.5;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segments; i += 1) {
    const u = i / segments;
    const angle = u * Math.PI * 2;
    const cx = Math.cos(angle);
    const sz = Math.sin(angle);
    positions.push(cx * radius + ox, -halfH + oy, sz * radius + oz);
    normals.push(cx, 0, sz);
    uvs.push(u, 0);
    positions.push(cx * radius + ox, halfH + oy, sz * radius + oz);
    normals.push(cx, 0, sz);
    uvs.push(u, 1);
  }
  for (let i = 0; i < segments; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * 从 PrefabDefinition.visual.proceduralFallback 提取纯数据网格（供无 .mlet.bin 时自动走 MeshletWorkerBridge 兜底）。
 */
export function buildFallbackRawGeometryForPrefab(prefabDef) {
  const fb = prefabDef?.visual?.proceduralFallback;
  if (!fb) {
    return buildBoxRawGeometry(1, 1, 1, 0, 0.5, 0);
  }
  const parts = Array.isArray(fb.parts)
    ? fb.parts
    : [
        {
          shape: fb.shape || 'box',
          size: fb.size || [1, 1, 1],
          offset: fb.offset || [0, (fb.size?.[1] ?? 1) * 0.5, 0],
          radius: fb.radius,
          height: fb.height,
        },
      ];

  const allPos = [];
  const allNrm = [];
  const allUv = [];
  const allIdx = [];
  let vertexOffset = 0;

  for (const part of parts) {
    const off = Array.isArray(part.offset)
      ? part.offset
      : [part.offset?.x ?? 0, part.offset?.y ?? 0, part.offset?.z ?? 0];
    let geo;
    if (part.shape === 'cylinder') {
      geo = buildCylinderRawGeometry(
        sanitizeFinite(part.radius, 0.45),
        sanitizeFinite(part.height, 1.1),
        sanitizeFinite(off[0], 0),
        sanitizeFinite(off[1], 0.55),
        sanitizeFinite(off[2], 0)
      );
    } else {
      const s = Array.isArray(part.size) ? part.size : [1, 1, 1];
      geo = buildBoxRawGeometry(
        sanitizeFinite(s[0], 1),
        sanitizeFinite(s[1], 1),
        sanitizeFinite(s[2], 1),
        sanitizeFinite(off[0], 0),
        sanitizeFinite(off[1], sanitizeFinite(s[1], 1) * 0.5),
        sanitizeFinite(off[2], 0)
      );
    }
    for (let i = 0; i < geo.positions.length; i += 1) allPos.push(geo.positions[i]);
    for (let i = 0; i < geo.normals.length; i += 1) allNrm.push(geo.normals[i]);
    for (let i = 0; i < geo.uvs.length; i += 1) allUv.push(geo.uvs[i]);
    for (let i = 0; i < geo.indices.length; i += 1) allIdx.push(geo.indices[i] + vertexOffset);
    vertexOffset += geo.positions.length / 3;
  }

  return {
    positions: new Float32Array(allPos),
    normals: new Float32Array(allNrm),
    uvs: new Float32Array(allUv),
    indices: new Uint32Array(allIdx),
  };
}

function hexColorToRgbArray(hexOrRgb) {
  if (Array.isArray(hexOrRgb) && hexOrRgb.length >= 3) {
    return [hexOrRgb[0], hexOrRgb[1], hexOrRgb[2]];
  }
  const num = Number(hexOrRgb);
  if (Number.isFinite(num)) {
    return [((num >>> 16) & 255) / 255, ((num >>> 8) & 255) / 255, (num & 255) / 255];
  }
  return [0.62, 0.64, 0.66];
}

/**
 * 创建 GPU-Driven × PrefabRegistry 实战桥接器。
 * 业务层通过 PrefabRegistry.instantiate() 摆放建筑/道具后，调用 registerPrefabInstance() 即可自动适配：
 * - WebGPU 就绪：优先拉取 .mlet.bin Sidecar -> 缺失自动走 MeshletWorkerBridge 切片缓存 -> 登记至 GpuDrivenSceneRenderer；
 * - WebGL2 或边界不足：自动无感回落至传统 InstancedMesh / 常规 Mesh 清单，并输出明确后端探测遥测。
 */
export function createPrefabGpuDrivenBridge(options = {}) {
  const prefabRegistry = options.prefabRegistry || null;
  const readiness = probeWebGpuDrivenReadiness(options);
  const ownRenderer = !options.gpuDrivenRenderer;
  const gpuDrivenRenderer =
    options.gpuDrivenRenderer ||
    createGpuDrivenSceneRenderer({
      preferredBackend: readiness.isWebGpuIndirectReady ? 'webgpu' : 'webgl2',
      transparencyMode: options.transparencyMode,
    });
  const meshletAsyncBuilder = options.meshletAsyncBuilder || createMeshletAsyncBuilder();
  const fetchBinary =
    typeof options.fetchBinary === 'function'
      ? options.fetchBinary
      : async (url) => {
          if (typeof fetch !== 'function') {
            throw new Error(`当前环境无 fetch，无法拉取 ${url}`);
          }
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
          return resp.arrayBuffer();
        };

  const registeredAssetSources = new Map(); // prefabId -> { source: 'meshletData' | 'sidecar-bin' | 'worker-fallback', promise }
  const gpuManagedInstances = new Map();    // instanceId -> { prefabId, cellKey, bucket }
  const fallbackInstances = new Map();      // instanceId -> prefabInstance（WebGL2 保底回退追踪）
  let activeCellFilter = null;
  let disposed = false;

  function ensureNotDisposed() {
    if (disposed) {
      throw new Error('PrefabGpuDrivenBridge 已销毁，不可继续调用');
    }
  }

  async function ensurePrefabMeshletAssetRegistered(prefabId, prefabInstance, extraOptions = {}) {
    if (registeredAssetSources.has(prefabId)) {
      return registeredAssetSources.get(prefabId).promise;
    }

    const prefabDef =
      extraOptions.prefabDefinition ||
      (prefabRegistry && typeof prefabRegistry.get === 'function' ? prefabRegistry.get(prefabId) : null);
    const meta = prefabInstance.gpuDrivenMeta || {};
    const bucket = resolveMaterialBucket(
      extraOptions.gpuDrivenBucket ??
        meta.gpuDrivenBucket ??
        prefabDef?.gpuDrivenBucket ??
        MATERIAL_BUCKETS.OPAQUE_PBR
    );
    const meshletData = extraOptions.meshletData ?? meta.meshletData ?? prefabDef?.meshletData ?? null;
    const meshletBinUrl =
      extraOptions.meshletBinUrl ?? meta.meshletBinUrl ?? prefabDef?.meshletBinUrl ?? null;

    const taskPromise = (async () => {
      // 1. 优先直接采用内存预加载 meshletData
      if (meshletData) {
        const asset =
          meshletData instanceof ArrayBuffer || ArrayBuffer.isView(meshletData)
            ? decodeMeshletAssetBinary(meshletData)
            : meshletData;
        gpuDrivenRenderer.registerAsset(prefabId, asset, { materialBucket: bucket });
        return { source: 'meshletData', prefabId, bucket };
      }

      // 2. 其次在 WebGPU 轨道优先拉取 AssetDev 产出的 .mlet.bin Sidecar
      if (meshletBinUrl) {
        try {
          const binBuf = await fetchBinary(meshletBinUrl);
          if (disposed) return { source: 'disposed', prefabId, bucket };
          const decoded = decodeMeshletAssetBinary(binBuf);
          gpuDrivenRenderer.registerAsset(prefabId, decoded, { materialBucket: bucket });
          return { source: 'sidecar-bin', prefabId, bucket };
        } catch {
          // Sidecar 缺失或 404 时无缝降级至 MeshletWorkerBridge 运行时切片缓存
        }
      }

      // 3. 缺失 Sidecar 时自动走 MeshletWorkerBridge 对 proceduralFallback（或自定义几何）异步切片并缓存
      const rawGeo =
        extraOptions.rawGeometry || buildFallbackRawGeometryForPrefab(prefabDef);
      const built = await meshletAsyncBuilder.buildOrLoadMeshlets(rawGeo, {
        cacheKey: `prefab_${prefabId}_b${bucket}`,
        materialBucket: bucket,
        doubleSided: prefabDef?.visual?.preserveDoubleSide !== false && bucket === MATERIAL_BUCKETS.ALPHA_TEST,
      });
      if (disposed) return { source: 'disposed', prefabId, bucket };
      gpuDrivenRenderer.registerAsset(prefabId, built.asset, { materialBucket: bucket });
      return {
        source: built.fromCache ? 'worker-cache-hit' : 'worker-fallback',
        prefabId,
        bucket,
      };
    })();

    registeredAssetSources.set(prefabId, { promise: taskPromise });
    return taskPromise;
  }

  /**
   * 一键将 PrefabRegistry.instantiate() 的实例桥接登记至 GPU-Driven（WebGPU）或常规回退列表（WebGL2）。
   */
  async function registerPrefabInstance(prefabInstance, extraOptions = {}) {
    ensureNotDisposed();
    if (!prefabInstance || typeof prefabInstance.instanceId !== 'string') {
      throw new Error('registerPrefabInstance 需要有效的 Prefab 实例对象');
    }

    const { instanceId, prefabId, transform } = prefabInstance;
    const cellKey = extraOptions.cellKey ? String(extraOptions.cellKey) : null;

    if (!readiness.isWebGpuIndirectReady) {
      // WebGL2 / 能力不足：零分叉自动无感回落至传统 Mesh / InstancedMesh 管理
      fallbackInstances.set(instanceId, {
        instanceId,
        prefabId,
        cellKey,
        prefabInstance,
      });
      return {
        instanceId,
        prefabId,
        backend: readiness.backend,
        fallbackReason: readiness.fallbackReason,
        assetSource: 'webgl2-standard-mesh',
        registeredInGpuPool: false,
      };
    }

    const assetReg = await ensurePrefabMeshletAssetRegistered(
      prefabId,
      prefabInstance,
      extraOptions
    );
    if (disposed) {
      return {
        instanceId,
        prefabId,
        backend: readiness.backend,
        fallbackReason: 'bridge_disposed',
        assetSource: 'disposed',
        registeredInGpuPool: false,
      };
    }

    const prefabDef =
      extraOptions.prefabDefinition ||
      (prefabRegistry && typeof prefabRegistry.get === 'function' ? prefabRegistry.get(prefabId) : null);
    const fallbackColor = prefabDef?.visual?.proceduralFallback?.color;

    gpuDrivenRenderer.addInstance({
      instanceId,
      assetId: prefabId,
      cellKey,
      worldMatrix: composeTrsMat4(transform.position, transform.rotationY, transform.scale),
      materialBucket: assetReg.bucket,
      colorRgb: hexColorToRgbArray(extraOptions.colorRgb ?? fallbackColor),
      visible: extraOptions.visible !== false,
    });

    gpuManagedInstances.set(instanceId, {
      prefabId,
      cellKey,
      bucket: assetReg.bucket,
      assetSource: assetReg.source,
    });

    return {
      instanceId,
      prefabId,
      backend: readiness.backend,
      fallbackReason: null,
      assetSource: assetReg.source,
      registeredInGpuPool: true,
    };
  }

  function updatePrefabInstanceTransform(instanceId, nextTransform) {
    ensureNotDisposed();
    if (readiness.isWebGpuIndirectReady) {
      return gpuDrivenRenderer.updateInstanceTransform(instanceId, {
        worldMatrix: composeTrsMat4(
          nextTransform.position,
          nextTransform.rotationY ?? 0,
          nextTransform.scale ?? 1
        ),
        cellKey: nextTransform.cellKey,
      });
    }
    const rec = fallbackInstances.get(instanceId);
    if (!rec) return false;
    if (nextTransform.cellKey !== undefined) {
      rec.cellKey = nextTransform.cellKey ? String(nextTransform.cellKey) : null;
    }
    return true;
  }

  function unregisterPrefabInstance(instanceId) {
    ensureNotDisposed();
    fallbackInstances.delete(instanceId);
    const hadGpu = gpuManagedInstances.delete(instanceId);
    if (hadGpu) {
      gpuDrivenRenderer.removeInstance(instanceId);
    }
    return hadGpu;
  }

  function setActiveCells(cellKeysIterable) {
    ensureNotDisposed();
    activeCellFilter =
      cellKeysIterable === null || cellKeysIterable === undefined
        ? null
        : new Set(Array.from(cellKeysIterable, (k) => String(k)));
    if (readiness.isWebGpuIndirectReady) {
      gpuDrivenRenderer.setActiveCells(cellKeysIterable);
    }
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移（WebGPU 同步平移 GPU 实例矩阵，WebGL2 同步平移回退节点）。
   */
  function applyOriginShift(deltaX, deltaZ) {
    ensureNotDisposed();
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;

    if (readiness.isWebGpuIndirectReady) {
      gpuDrivenRenderer.applyOriginShift(dx, dz);
    }
    for (const rec of fallbackInstances.values()) {
      const obj = rec.prefabInstance?.object3D;
      if (obj && obj.position) {
        obj.position.x = sanitizeFinite(obj.position.x, 0) + dx;
        obj.position.z = sanitizeFinite(obj.position.z, 0) + dz;
      }
      if (rec.prefabInstance?.transform?.position) {
        rec.prefabInstance.transform.position.x += dx;
        rec.prefabInstance.transform.position.z += dz;
      }
    }
  }

  /**
   * 每帧准备（内含零实例防护：activeWorkItems === 0 时绝不派发空 Compute！）。
   */
  function prepareFrame(cameraState, frameOptions = {}) {
    ensureNotDisposed();
    if (!readiness.isWebGpuIndirectReady) {
      let activeFallbackCount = 0;
      for (const rec of fallbackInstances.values()) {
        if (activeCellFilter === null || rec.cellKey === null || activeCellFilter.has(rec.cellKey)) {
          activeFallbackCount += 1;
        }
      }
      return {
        backend: readiness.backend,
        fallbackReason: readiness.fallbackReason,
        skippedEmptyComputeDispatch: true,
        dispatchedWorkgroups: 0,
        indirectDrawCalls: 0,
        activeFallbackInstanceCount: activeFallbackCount,
        framePlan: null,
      };
    }

    const poolStats = gpuDrivenRenderer.bufferPool.getStats();
    // 经 ComputeShaderTools 统一防 0 工作组派发（彻底杜绝 WebGPU dispatchWorkgroups(0) 异常）
    const dispatchDims = computeDispatchDimensions(poolStats.totalActiveWorkItems, 1, 1, 64);
    if (dispatchDims.skipped) {
      return {
        backend: readiness.backend,
        fallbackReason: null,
        skippedEmptyComputeDispatch: true,
        dispatchedWorkgroups: 0,
        indirectDrawCalls: 0,
        activeFallbackInstanceCount: 0,
        framePlan: null,
      };
    }

    const framePlan = gpuDrivenRenderer.cullAndPrepareFrame(cameraState, frameOptions);
    return {
      backend: readiness.backend,
      fallbackReason: null,
      skippedEmptyComputeDispatch: false,
      dispatchedWorkgroups: dispatchDims.x,
      indirectDrawCalls: framePlan.stats.indirectDrawCalls,
      activeFallbackInstanceCount: 0,
      framePlan,
    };
  }

  function getTelemetry() {
    return {
      backend: readiness.backend,
      fallbackReason: readiness.fallbackReason,
      limits: { ...readiness.limits },
      gpuManagedInstanceCount: gpuManagedInstances.size,
      fallbackInstanceCount: fallbackInstances.size,
      registeredPrefabAssetCount: registeredAssetSources.size,
      workerBuilderStats: meshletAsyncBuilder.getStats(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const id of gpuManagedInstances.keys()) {
      if (!ownRenderer) {
        gpuDrivenRenderer.removeInstance(id);
      }
    }
    gpuManagedInstances.clear();
    fallbackInstances.clear();
    registeredAssetSources.clear();
    if (ownRenderer) {
      gpuDrivenRenderer.dispose();
    }
  }

  return {
    readiness,
    gpuDrivenRenderer,
    meshletAsyncBuilder,
    registerPrefabInstance,
    updatePrefabInstanceTransform,
    unregisterPrefabInstance,
    setActiveCells,
    applyOriginShift,
    prepareFrame,
    getTelemetry,
    dispose,
  };
}

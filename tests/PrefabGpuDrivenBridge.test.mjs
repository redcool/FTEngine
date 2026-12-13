// PrefabGpuDrivenBridge.test.mjs — GPU-Driven × PrefabRegistry 实战桥接与 WebGPU 真机边界防护单测。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COLLIDER_TYPES,
  PREFAB_CATEGORIES,
  createPrefabRegistry,
  validatePrefabDefinition,
} from '../world/prefab-assembly/index.js';
import {
  MATERIAL_BUCKETS,
  buildMeshletsFromGeometry,
  createPrefabGpuDrivenBridge,
  encodeMeshletAssetBinary,
  probeWebGpuDrivenReadiness,
} from '../rendering/meshlet/index.js';

function makeDummyBoxGeo() {
  return {
    positions: new Float32Array([
      -1, 0, 1,  1, 0, 1,  1, 2, 1, -1, 2, 1,
      -1, 0,-1,  1, 0,-1,  1, 2,-1, -1, 2,-1,
    ]),
    indices: new Uint32Array([
      0, 1, 2, 0, 2, 3,
      5, 4, 7, 5, 7, 6,
      3, 2, 6, 3, 6, 7,
      4, 5, 1, 4, 1, 0,
      1, 5, 6, 1, 6, 2,
      4, 0, 3, 4, 3, 7,
    ]),
  };
}

function makeSimpleViewProj() {
  // 简易覆盖原点的正交投影矩阵
  return new Float32Array([
    0.05, 0, 0, 0,
    0, 0.05, 0, 0,
    0, 0, -0.02, 0,
    0, 0, 0, 1,
  ]);
}

test('PrefabValidator & PrefabRegistry 零破坏支持 meshletBinUrl / meshletData / gpuDrivenBucket 扩展', () => {
  const registry = createPrefabRegistry();

  // 1. 不填任何 GPU-Driven 字段的旧 Prefab 100% 兼容
  const legacyDef = {
    id: 'legacy_crate',
    category: PREFAB_CATEGORIES.PROP,
    visual: { proceduralFallback: { shape: 'box', size: [1, 1, 1] } },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [1, 1, 1] }],
  };
  assert.equal(validatePrefabDefinition(legacyDef).valid, true);
  registry.register(legacyDef);

  // 2. 非法 gpuDrivenBucket 必须被门禁拦截
  const badBucket = validatePrefabDefinition({
    ...legacyDef,
    id: 'bad_bucket_prop',
    gpuDrivenBucket: 'invalid_neon_bucket',
  });
  assert.equal(badBucket.valid, false);

  // 3. 带 meshletData 二进制与 gpuDrivenBucket 的 Prefab 注册后保留二进制引用不被 JSON 深拷贝损毁
  const bin = encodeMeshletAssetBinary(buildMeshletsFromGeometry(makeDummyBoxGeo()));
  registry.register({
    id: 'gpu_bunker',
    category: PREFAB_CATEGORIES.BUILDING,
    meshletBinUrl: '/shared-assets/meshlets/gpu_bunker.mlet.bin',
    meshletData: bin,
    gpuDrivenBucket: 'opaque_pbr',
    visual: { proceduralFallback: { shape: 'box', size: [4, 3, 4] } },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [4, 3, 4] }],
  });

  const inst = registry.instantiate('gpu_bunker', { position: [10, 0, -5], rotationY: 0.5 });
  assert.equal(inst.gpuDrivenMeta.meshletBinUrl, '/shared-assets/meshlets/gpu_bunker.mlet.bin');
  assert.equal(inst.gpuDrivenMeta.meshletData, bin, '二进制 meshletData 引用必须完整保留');
  assert.equal(inst.gpuDrivenMeta.gpuDrivenBucket, 'opaque_pbr');
});

test('probeWebGpuDrivenReadiness 精准校验 navigator.gpu / adapter.limits / indirect 真机边界与显式 fallbackReason', () => {
  const noGpu = probeWebGpuDrivenReadiness({ env: {} });
  assert.equal(noGpu.backend, 'webgl2-fallback');
  assert.equal(noGpu.fallbackReason, 'navigator_gpu_unavailable');

  const smallStorage = probeWebGpuDrivenReadiness({
    env: { navigator: { gpu: {} } },
    adapterLimits: { maxStorageBufferBindingSize: 4 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535 },
  });
  assert.equal(smallStorage.backend, 'webgl2-fallback');
  assert.equal(smallStorage.fallbackReason, 'storage_buffer_limit_too_small');

  const noIndirect = probeWebGpuDrivenReadiness({
    env: { navigator: { gpu: {} } },
    supportsIndirect: false,
  });
  assert.equal(noIndirect.backend, 'webgl2-fallback');
  assert.equal(noIndirect.fallbackReason, 'indirect_draw_unsupported');

  const ready = probeWebGpuDrivenReadiness({
    env: { navigator: { gpu: {} } },
    adapterLimits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535 },
  });
  assert.equal(ready.backend, 'webgpu-indirect');
  assert.equal(ready.fallbackReason, null);
  assert.equal(ready.isWebGpuIndirectReady, true);
});

test('PrefabGpuDrivenBridge WebGPU 三级资产加载(.mlet.bin/Worker兜底)、零实例防空Compute、100m漂移与显式dispose回收', async () => {
  const registry = createPrefabRegistry();
  const sidecarBinary = encodeMeshletAssetBinary(buildMeshletsFromGeometry(makeDummyBoxGeo()));

  registry.register({
    id: 'watchtower_prefab',
    category: PREFAB_CATEGORIES.BUILDING,
    meshletBinUrl: '/shared-assets/meshlets/watchtower.mlet.bin',
    gpuDrivenBucket: 'opaque_pbr',
    visual: { proceduralFallback: { shape: 'box', size: [4, 5, 4], color: 0x6b7280 } },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [4, 5, 4] }],
  });
  registry.register({
    id: 'barrel_no_sidecar',
    category: PREFAB_CATEGORIES.PROP,
    meshletBinUrl: '/shared-assets/meshlets/missing_404.mlet.bin',
    gpuDrivenBucket: 'alpha_test',
    visual: { proceduralFallback: { shape: 'cylinder', radius: 0.45, height: 1.1, color: 0x844a2e } },
    colliders: [{ type: COLLIDER_TYPES.CYLINDER, radius: 0.45, height: 1.1 }],
  });

  const fetchedUrls = [];
  const bridge = createPrefabGpuDrivenBridge({
    prefabRegistry: registry,
    env: { navigator: { gpu: {} } },
    adapterLimits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535 },
    fetchBinary: async (url) => {
      fetchedUrls.push(url);
      if (url.includes('watchtower')) return sidecarBinary;
      throw new Error('404 Not Found');
    },
  });

  // 1. 零实例绝不派发空 Compute（防 WebGPU dispatchWorkgroups(0) 警告）
  const emptyFrame = bridge.prepareFrame({
    position: { x: 0, y: 2, z: 10 },
    viewProjectionMatrix: makeSimpleViewProj(),
  });
  assert.equal(emptyFrame.backend, 'webgpu-indirect');
  assert.equal(emptyFrame.skippedEmptyComputeDispatch, true);
  assert.equal(emptyFrame.dispatchedWorkgroups, 0);

  // 2. 命中 .mlet.bin Sidecar 路径
  const towerInst = registry.instantiate('watchtower_prefab', { position: [2, 0, 0] });
  const r1 = await towerInst.attachToGpuDrivenBridge(bridge, { cellKey: '0,0' });
  assert.equal(r1.backend, 'webgpu-indirect');
  assert.equal(r1.assetSource, 'sidecar-bin');
  assert.equal(r1.registeredInGpuPool, true);

  // 3. Sidecar 404 时自动走 MeshletWorkerBridge 对 proceduralFallback 异步切片并缓存
  const barrelInst = registry.instantiate('barrel_no_sidecar', { position: [-2, 0, 0] });
  const r2 = await barrelInst.attachToGpuDrivenBridge(bridge, { cellKey: '0,0' });
  assert.equal(r2.assetSource, 'worker-fallback');
  assert.equal(fetchedUrls.length, 2);

  // 4. 正常帧派发 Compute 并输出双桶 Indirect DrawCall
  const activeFrame = bridge.prepareFrame({
    position: { x: 0, y: 2, z: 10 },
    viewProjectionMatrix: makeSimpleViewProj(),
  });
  assert.equal(activeFrame.skippedEmptyComputeDispatch, false);
  assert.ok(activeFrame.dispatchedWorkgroups >= 1);
  assert.equal(activeFrame.indirectDrawCalls, 2);

  // 5. 100m 整格原点漂移
  bridge.applyOriginShift(-100, 100);
  const shiftedPack = bridge.gpuDrivenRenderer.bufferPool.packGpuBuffers();
  assert.equal(shiftedPack.instances[0].worldMatrix[12], -98);
  assert.equal(shiftedPack.instances[0].worldMatrix[14], 100);

  // 6. 显式 dispose 彻底回收
  bridge.dispose();
  assert.equal(bridge.getTelemetry().disposed, true);
  assert.equal(bridge.getTelemetry().gpuManagedInstanceCount, 0);
});

test('PrefabGpuDrivenBridge WebGL2 回退轨道自动零分叉回落常规 Mesh 并同步原点漂移', async () => {
  const registry = createPrefabRegistry();
  registry.register({
    id: 'desk_prop',
    category: PREFAB_CATEGORIES.FURNITURE,
    meshletBinUrl: '/shared-assets/meshlets/desk.mlet.bin',
    visual: { proceduralFallback: { shape: 'box', size: [2, 1, 1] } },
    colliders: [{ type: COLLIDER_TYPES.BOX, size: [2, 1, 1] }],
  });

  let fetchCalled = 0;
  const bridge = createPrefabGpuDrivenBridge({
    prefabRegistry: registry,
    env: {}, // 无 navigator.gpu -> 自动 webgl2-fallback
    fetchBinary: async () => {
      fetchCalled += 1;
      return new ArrayBuffer(0);
    },
  });

  const deskInst = registry.instantiate('desk_prop', { position: [5, 0, -4] });
  deskInst.object3D = { position: { x: 5, y: 0, z: -4 } };
  const reg = await deskInst.attachToGpuDrivenBridge(bridge, { cellKey: '0,0' });

  assert.equal(reg.backend, 'webgl2-fallback');
  assert.equal(reg.fallbackReason, 'navigator_gpu_unavailable');
  assert.equal(reg.registeredInGpuPool, false);
  assert.equal(fetchCalled, 0, 'WebGL2 回退轨道不应浪费网络请求拉取 .mlet.bin');

  bridge.applyOriginShift(-100, 100);
  assert.equal(deskInst.object3D.position.x, -95);
  assert.equal(deskInst.object3D.position.z, 96);

  const frame = bridge.prepareFrame({ position: { x: 0, y: 2, z: 0 } });
  assert.equal(frame.backend, 'webgl2-fallback');
  assert.equal(frame.activeFallbackInstanceCount, 1);
  assert.equal(frame.dispatchedWorkgroups, 0);
  bridge.dispose();
});

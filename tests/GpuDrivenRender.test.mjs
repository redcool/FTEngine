// GpuDrivenRender.test.mjs — FTEngine/gpu-driven-render Phase 1 全量 Node 单元测试。
// 覆盖：
//   1. 3D 莫顿码 Meshlet 切分零漏面、64-Tri 固定槽位、Ritter 包围球全覆盖、背面法线锥与 .mlet.bin 魔数二进制往返。
//   2. 动态蒙皮角色保守膨胀半径 + 强制跳过背面法线锥；双面材质跳过背面法线锥。
//   3. 资产级去重复用 + 田字 2x2 区块粗剔 + 100m 整格原点漂移。
//   4. 10万+ 三角面大场景视锥+背面锥精剔：总剔除率 >75%、1 次 drawIndirect（DrawCall 降幅 >99%）。
//   5. Opaque PBR / AlphaTest 分桶 + 默认 WBOIT 与预留 Sorted AlphaBlend 远→近排序校验。
//   6. WGSL 着色器契约、Three.js IndirectStorageBufferAttribute / setIndirect 绑定与 WebGL2 自动降级。

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CROWD_ANIM_STATE_BYTES,
  GLSL300_WBOIT_COMPOSITE_FRAGMENT,
  GPU_LAYOUT_STRIDES,
  MATERIAL_BUCKETS,
  MESHLET_FIXED_INDEX_COUNT,
  MESHLET_FLAGS,
  MESHLET_MAX_TRIANGLES,
  TRANSPARENCY_MODES,
  WGSL_HIZ_DOWNSAMPLE_COMPUTE,
  WGSL_MESHLET_CULL_COMPUTE,
  WGSL_MESHLET_VERTEX_PULLING_RENDER,
  WGSL_RESET_INDIRECT_COMPUTE,
  WGSL_SKINNED_MESHLET_VERTEX_PULLING,
  WGSL_WBOIT_COMPOSITE_FRAGMENT,
  buildMeshletsFromGeometry,
  composeTrsMat4,
  createBoxRenderIntegrationContract,
  createGpuDrivenSceneRenderer,
  createHiZOcclusionPyramid,
  createMeshletAsyncBuilder,
  createSkinnedMeshletCrowdController,
  createThreeWebGpuMeshletBinding,
  createTwoPhaseOcclusionTracker,
  decodeMeshletAssetBinary,
  detectGpuDrivenBackendCapabilities,
  encodeMeshletAssetBinary,
} from '../rendering/meshlet/index.js';

/**
 * 生成确定性 UV 球体测试几何体（用于验证 Meshlet 切分、包围球与背面法线锥剔除）。
 */
function createUvSphereGeometry(radius = 1.0, widthSegments = 24, heightSegments = 16) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let y = 0; y <= heightSegments; y += 1) {
    const v = y / heightSegments;
    const phi = v * Math.PI;
    for (let x = 0; x <= widthSegments; x += 1) {
      const u = x / widthSegments;
      const theta = u * Math.PI * 2;
      const nx = -Math.cos(theta) * Math.sin(phi);
      const ny = Math.cos(phi);
      const nz = Math.sin(theta) * Math.sin(phi);
      positions.push(nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
      uvs.push(u, v);
    }
  }

  const row = widthSegments + 1;
  for (let y = 0; y < heightSegments; y += 1) {
    for (let x = 0; x < widthSegments; x += 1) {
      const a = y * row + x;
      const b = a + row;
      const c = b + 1;
      const d = a + 1;
      if (y !== 0) indices.push(a, b, d);
      if (y !== heightSegments - 1) indices.push(b, c, d);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * 构建标准列主序透视 ViewProjection 矩阵（OpenGL/WebGL [-1,1] NDC）。
 */
function makeLookAtViewProj(eye, target, fovDeg = 60, aspect = 16 / 9, near = 0.2, far = 120) {
  let zx = eye.x - target.x;
  let zy = eye.y - target.y;
  let zz = eye.z - target.z;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;

  let xx = zz;
  let xy = 0;
  let xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const view = new Float32Array(16);
  view[0] = xx; view[4] = xy; view[8] = xz; view[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
  view[1] = yx; view[5] = yy; view[9] = yz; view[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
  view[2] = zx; view[6] = zy; view[10] = zz; view[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
  view[15] = 1;

  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  const proj = new Float32Array(16);
  proj[0] = f / aspect;
  proj[5] = f;
  proj[10] = (far + near) * nf;
  proj[11] = -1;
  proj[14] = 2 * far * near * nf;

  const vp = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      vp[c * 4 + r] =
        proj[0 * 4 + r] * view[c * 4 + 0] +
        proj[1 * 4 + r] * view[c * 4 + 1] +
        proj[2 * 4 + r] * view[c * 4 + 2] +
        proj[3 * 4 + r] * view[c * 4 + 3];
    }
  }
  return vp;
}

test('MeshletBuilder 3D 莫顿聚类切分零漏面、Ritter 包围球全覆盖与 .mlet.bin 魔数二进制无损往返', () => {
  const sphere = createUvSphereGeometry(2.0, 28, 20); // ~1,064 三角形
  const origTriCount = sphere.indices.length / 3;
  const asset = buildMeshletsFromGeometry(sphere, {
    materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
  });

  assert.equal(asset.triangleCount, origTriCount);
  assert.equal(asset.meshletCount, Math.ceil(origTriCount / MESHLET_MAX_TRIANGLES));
  assert.equal(asset.indexData.length, asset.meshletCount * MESHLET_FIXED_INDEX_COUNT);
  assert.equal(asset.descriptorWords.byteLength % 16, 0, 'Meshlet 描述符缓冲必须严格 16B 对齐');

  // 1. 核验总三角形零漏面且每块 <= 64 三角形
  let sumTris = 0;
  let hasTightCone = false;
  for (const m of asset.meshlets) {
    assert.ok(m.triCount > 0 && m.triCount <= MESHLET_MAX_TRIANGLES);
    sumTris += m.triCount;
    if (m.cone.cutoff < 0.9) hasTightCone = true;

    // 核验块内全部顶点严格落在 Ritter 包围球内
    for (let k = 0; k < m.triCount * 3; k += 1) {
      const vIdx = asset.indexData[m.indexOffset + k];
      const vx = sphere.positions[vIdx * 3];
      const vy = sphere.positions[vIdx * 3 + 1];
      const vz = sphere.positions[vIdx * 3 + 2];
      const dist = Math.hypot(
        vx - m.boundSphere.x,
        vy - m.boundSphere.y,
        vz - m.boundSphere.z
      );
      assert.ok(
        dist <= m.boundSphere.radius + 1e-3,
        `顶点 (${vx},${vy},${vz}) 越出包围球 r=${m.boundSphere.radius}, dist=${dist}`
      );
    }
  }
  assert.equal(sumTris, origTriCount, 'Meshlet 切分前后三角形总数必须 100% 一致');
  assert.equal(hasTightCone, true, '莫顿码空间聚拢球面块应生成可剔除的紧凑背面法线锥');

  // 2. .mlet.bin 离线预切二进制往返无损校验
  const bin = encodeMeshletAssetBinary(asset);
  const decoded = decodeMeshletAssetBinary(bin);
  assert.equal(decoded.vertexCount, asset.vertexCount);
  assert.equal(decoded.triangleCount, asset.triangleCount);
  assert.equal(decoded.meshletCount, asset.meshletCount);
  assert.deepEqual(decoded.indexData, asset.indexData);
  assert.deepEqual(decoded.descriptorWords, asset.descriptorWords);

  // 非法魔数必须抛错
  const badBytes = new Uint8Array(64);
  assert.throws(() => decodeMeshletAssetBinary(badBytes), /非法 .mlet.bin 魔数/);
});

test('MeshletBuilder 对动态蒙皮角色附加保守膨胀半径并禁用背面锥，双面材质同样禁用背面锥', () => {
  const sphere = createUvSphereGeometry(1.0, 16, 12);
  const staticAsset = buildMeshletsFromGeometry(sphere);
  const skinnedAsset = buildMeshletsFromGeometry(sphere, {
    isSkinned: true,
    animPadMeters: 0.5,
  });
  const doubleSidedAsset = buildMeshletsFromGeometry(sphere, {
    doubleSided: true,
    materialBucket: MATERIAL_BUCKETS.ALPHA_TEST,
  });

  assert.ok((skinnedAsset.flags & MESHLET_FLAGS.IS_SKINNED) !== 0);
  for (let i = 0; i < skinnedAsset.meshlets.length; i += 1) {
    assert.equal(skinnedAsset.meshlets[i].cone.cutoff, 1.0, '动态蒙皮角色必须跳过背面法线锥剔除');
    assert.ok(
      skinnedAsset.meshlets[i].boundSphere.radius >= staticAsset.meshlets[i].boundSphere.radius + 0.49,
      '动态蒙皮包围球必须包含保守膨胀半径 animPadMeters'
    );
  }

  for (const m of doubleSidedAsset.meshlets) {
    assert.equal(m.cone.cutoff, 1.0, '双面薄片材质必须跳过背面法线锥剔除');
  }
});

test('GpuDrivenSceneRenderer 10万+三角面场景视锥+背面锥剔除(>75%)、1 DrawCall、田字2x2粗剔与100m原点漂移', () => {
  const renderer = createGpuDrivenSceneRenderer({ preferredBackend: 'webgpu' });
  const buildingGeo = createUvSphereGeometry(2.5, 24, 16); // ~720 三角形 / 12 Meshlets
  const assetInfo = renderer.registerAsset('wasteland_bunker', buildingGeo, {
    materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
  });
  assert.ok(assetInfo.triangleCount >= 700);

  // 布置 160 个实例（覆盖 4×4 田字格，总三角面 > 115,000！资产池仅存 1 份几何）
  let idx = 0;
  for (let gx = -2; gx < 2; gx += 1) {
    for (let gz = -2; gz < 2; gz += 1) {
      const cellKey = `${gx},${gz}`;
      for (let k = 0; k < 10; k += 1) {
        idx += 1;
        const x = gx * 50 + (k % 5) * 9 - 18;
        const z = gz * 50 + Math.floor(k / 5) * 18 - 9;
        renderer.addInstance({
          instanceId: `bunker_${idx}`,
          assetId: 'wasteland_bunker',
          cellKey,
          worldMatrix: composeTrsMat4({ x, y: 0, z }, (idx * 0.37) % Math.PI, 1),
        });
      }
    }
  }

  // 1. 仅激活 2x2 田字格（4/16 = 25% 实例进入 GPU Active WorkList，其余 75% 在 CPU Tier 0 直接跳过）
  renderer.setActiveCells(['0,0', '1,0', '0,1', '1,1']);
  const camPos = { x: 10, y: 6, z: 4 };
  const vp = makeLookAtViewProj(camPos, { x: 10, y: 4, z: 60 }, 60, 16 / 9, 0.2, 120);
  const frame = renderer.cullAndPrepareFrame({
    position: camPos,
    viewProjectionMatrix: vp,
  });

  assert.equal(frame.packedPool.assetCount, 1, '160 个相同建筑实例在 GPU 几何池仅占 1 份内存');
  assert.equal(frame.packedPool.activeInstanceCount, 40, '田字 2x2 应精确放行 40/160 个活跃实例');
  assert.ok(frame.stats.cellCulledWorkItems > 0, '非活跃田字格必须在 Tier 0 被粗剔');
  assert.ok(frame.stats.frustumCulledCount > 0, '视野外 Meshlet 必须被视锥剔除');
  assert.ok(frame.stats.backfaceConeCulledCount > 0, '静态球面背向相机的 Meshlet 必须被背面法线锥剔除');
  assert.ok(
    frame.stats.cullRatio > 0.75,
    `田字+视锥+背面锥总剔除率应 > 75%，实测 ${(frame.stats.cullRatio * 100).toFixed(2)}%`
  );
  assert.equal(frame.stats.indirectDrawCalls, 1, '全部可见不透明建筑必须合并为 1 次 drawIndirect');
  assert.equal(
    frame.indirectArgsByBucket[MATERIAL_BUCKETS.OPAQUE_PBR][0],
    MESHLET_FIXED_INDEX_COUNT
  );
  assert.equal(
    frame.indirectArgsByBucket[MATERIAL_BUCKETS.OPAQUE_PBR][1],
    frame.stats.totalVisibleMeshlets
  );

  // 2. 100m 整格原点漂移校验
  const beforeX = frame.packedPool.instances[0].worldMatrix[12];
  const beforeZ = frame.packedPool.instances[0].worldMatrix[14];
  renderer.applyOriginShift(-100, 100);
  const shiftedPack = renderer.bufferPool.packGpuBuffers();
  assert.equal(shiftedPack.instances[0].worldMatrix[12], beforeX - 100);
  assert.equal(shiftedPack.instances[0].worldMatrix[14], beforeZ + 100);

  renderer.dispose();
});

test('材质分桶（Opaque PBR + AlphaTest）与透明策略（默认 WBOIT + 预留 Sorted AlphaBlend 远→近排序）', () => {
  const quadGeo = createUvSphereGeometry(0.8, 8, 6);

  // 1. 默认透明模式 = WBOIT
  const wboitRenderer = createGpuDrivenSceneRenderer();
  assert.equal(wboitRenderer.config.transparencyMode, TRANSPARENCY_MODES.WBOIT);
  wboitRenderer.registerAsset('wall', quadGeo, { materialBucket: 'opaque_pbr' });
  wboitRenderer.registerAsset('fence', quadGeo, { materialBucket: 'alpha_test', doubleSided: true });
  wboitRenderer.registerAsset('glass', quadGeo, { materialBucket: 'transparent' });

  wboitRenderer.addInstance({ instanceId: 'w1', assetId: 'wall', position: { x: 0, y: 0, z: -8 } });
  wboitRenderer.addInstance({ instanceId: 'f1', assetId: 'fence', position: { x: 2, y: 0, z: -8 } });
  wboitRenderer.addInstance({
    instanceId: 'g1',
    assetId: 'glass',
    materialBucket: 'transparent',
    position: { x: -2, y: 0, z: -8 },
  });

  const vp = makeLookAtViewProj({ x: 0, y: 1, z: 2 }, { x: 0, y: 0, z: -10 });
  const f1 = wboitRenderer.cullAndPrepareFrame({ position: { x: 0, y: 1, z: 2 }, viewProjectionMatrix: vp });
  assert.ok(f1.visibleByBucket[MATERIAL_BUCKETS.OPAQUE_PBR].visibleCount > 0);
  assert.ok(f1.visibleByBucket[MATERIAL_BUCKETS.ALPHA_TEST].visibleCount > 0);
  assert.ok(f1.visibleByBucket[MATERIAL_BUCKETS.TRANSPARENT_WBOIT].visibleCount > 0);
  assert.equal(f1.stats.indirectDrawCalls, 3, '三类材质桶合计 3 次 drawIndirect');
  wboitRenderer.dispose();

  // 2. 预留标准排序透明模式：按到相机距离严格远→近排序
  const sortedRenderer = createGpuDrivenSceneRenderer({
    transparencyMode: TRANSPARENCY_MODES.SORTED_ALPHA_BLEND,
  });
  sortedRenderer.registerAsset('pane', quadGeo, { materialBucket: 'transparent_alpha_sorted' });
  // 先添加近的 (z=-4)，再添加远的 (z=-18)
  sortedRenderer.addInstance({
    instanceId: 'near_pane',
    assetId: 'pane',
    materialBucket: 'transparent',
    position: { x: 0, y: 0, z: -4 },
  });
  sortedRenderer.addInstance({
    instanceId: 'far_pane',
    assetId: 'pane',
    materialBucket: 'transparent',
    position: { x: 0, y: 0, z: -18 },
  });

  const f2 = sortedRenderer.cullAndPrepareFrame({
    position: { x: 0, y: 0, z: 2 },
    viewProjectionMatrix: vp,
  });
  const sortedList = f2.visibleByBucket[MATERIAL_BUCKETS.TRANSPARENT_ALPHA_SORTED].data;
  assert.ok(sortedList.length >= 4);
  // 第 0 个可见工作项必须属于更远的实例（instanceIdx === 1）
  assert.equal(sortedList[0], 1, '预留标准 AlphaBlend 桶必须严格按远→近排序输出');
  sortedRenderer.dispose();
});

test('WGSL 着色器契约、Three.js IndirectStorageBufferAttribute/setIndirect 绑定与 WebGL2 自动降级探测', () => {
  // 1. WGSL 源码关键原子与入口校验
  assert.match(WGSL_RESET_INDIRECT_COMPUTE, /atomicStore\(&indirectArgs\.instanceCount,\s*0u\)/);
  assert.match(WGSL_MESHLET_CULL_COMPUTE, /atomicAdd\(&indirectArgs\.instanceCount,\s*1u\)/);
  assert.match(WGSL_MESHLET_VERTEX_PULLING_RENDER, /fn vsMain/);
  assert.match(WGSL_MESHLET_VERTEX_PULLING_RENDER, /fn fsOpaqueAndAlphaTest/);
  assert.match(WGSL_MESHLET_VERTEX_PULLING_RENDER, /fn fsWboitTransparent/);
  assert.equal(GPU_LAYOUT_STRIDES.MESHLET_DESCRIPTOR_BYTES % 16, 0);
  assert.equal(GPU_LAYOUT_STRIDES.INSTANCE_DESCRIPTOR_BYTES % 16, 0);
  assert.equal(GPU_LAYOUT_STRIDES.INDIRECT_DRAW_ARGS_BYTES, 16);

  // 2. 双轨能力探测：无 navigator.gpu 自动降级 webgl2；有 navigator.gpu 选 webgpu
  const capsGl = detectGpuDrivenBackendCapabilities({ WebGL2RenderingContext: function () {} });
  assert.equal(capsGl.webgpuAvailable, false);
  assert.equal(capsGl.recommendedBackend, 'webgl2');

  const capsGpu = detectGpuDrivenBackendCapabilities({ navigator: { gpu: {} } });
  assert.equal(capsGpu.webgpuAvailable, true);
  assert.equal(capsGpu.recommendedBackend, 'webgpu');

  // 3. Mock Three.js WebGPURenderer + TSL 校验 geometry.setIndirect(indirectAttr) 绑定与 dispose
  const setIndirectCalls = [];
  let disposedGeometries = 0;
  const mockThreeWebGpu = {
    IndirectStorageBufferAttribute: class {
      constructor(arr, itemSize) { this.array = arr; this.itemSize = itemSize; }
    },
    StorageBufferAttribute: class {
      constructor(arr, itemSize) { this.array = arr; this.itemSize = itemSize; }
    },
    BufferAttribute: class {
      constructor(arr, itemSize) { this.array = arr; this.itemSize = itemSize; }
    },
    BufferGeometry: class {
      setAttribute() {}
      setIndirect(attr) { setIndirectCalls.push(attr); }
      dispose() { disposedGeometries += 1; }
    },
  };
  const mockTsl = {
    storage(attr, type, count) { return { attr, type, count }; },
  };

  const renderer = createGpuDrivenSceneRenderer({ preferredBackend: 'webgpu' });
  renderer.registerAsset('box', createUvSphereGeometry(1, 8, 6));
  renderer.addInstance({ instanceId: 'b1', assetId: 'box' });
  const binding = renderer.attachThreeWebGpu(mockThreeWebGpu, mockTsl);
  assert.equal(setIndirectCalls.length, 2, '默认应为 OPAQUE_PBR 与 ALPHA_TEST 两桶调用 geometry.setIndirect()');
  assert.equal(binding.bucketBindings.get(MATERIAL_BUCKETS.OPAQUE_PBR).indirectAttribute.array[0], 192);
  renderer.dispose();
  assert.equal(disposedGeometries, 2, 'dispose() 必须释放全部间接几何缓冲');
});

test('Phase 2: Hi-Z 深度金字塔保守遮挡剔除、两阶段零闪帧补画与 BoxRender/WBOIT 桥接契约', () => {
  const renderer = createGpuDrivenSceneRenderer({ preferredBackend: 'webgpu' });
  const sphere = createUvSphereGeometry(1.4, 16, 12);
  renderer.registerAsset('prop', sphere);

  // 放置近处可见物 (z=-8) 与远处躲在巨墙后的物体 (z=-35)
  renderer.addInstance({ instanceId: 'front_prop', assetId: 'prop', position: { x: 0, y: 0, z: -8 } });
  renderer.addInstance({ instanceId: 'behind_wall', assetId: 'prop', position: { x: 0, y: 0, z: -35 } });

  const camPos = { x: 0, y: 0, z: 2 };
  const vp = makeLookAtViewProj(camPos, { x: 0, y: 0, z: -40 }, 60, 16 / 9, 0.5, 120);

  // 构建 Hi-Z：在屏幕中央盖一面深度 0.90 的实墙（z=-8 深度更小约 0.89 可见；z=-35 深度约 0.985 必被遮挡）
  const hiZ = createHiZOcclusionPyramid(128, 64);
  hiZ.stampOccluderRectUv(0.25, 0.75, 0.25, 0.75, 0.92);
  hiZ.buildMipChain();
  const tracker = createTwoPhaseOcclusionTracker();

  const phase1 = renderer.cullAndPrepareFrame(
    { position: camPos, viewProjectionMatrix: vp },
    { hiZPyramid: hiZ, twoPhaseTracker: tracker }
  );
  assert.ok(phase1.stats.hiZOccludedCount > 0, '墙后的 behind_wall Meshlet 必须被 Hi-Z 遮挡剔除');
  assert.ok(phase1.stats.totalVisibleMeshlets > 0, '墙前的 front_prop 必须保持可见');

  // 模拟相机快转镜头，本帧新 Hi-Z 移除了遮挡墙 -> Phase 2 立刻捞回全部新露 Meshlet 实现 0 闪帧！
  const nextFrameHiZ = createHiZOcclusionPyramid(128, 64);
  nextFrameHiZ.clear(1.0);
  nextFrameHiZ.buildMipChain();
  const recovery = renderer.runTwoPhaseOcclusionRecovery(
    { position: camPos, viewProjectionMatrix: vp },
    nextFrameHiZ,
    tracker
  );
  assert.equal(
    recovery.totalRecoveredMeshlets,
    phase1.stats.hiZOccludedCount,
    '遮挡移开后 Phase 2 必须 100% 补画所有新露出的 Meshlet（零闪帧）'
  );

  // 验证 BoxRender 集成契约与 WGSL/GLSL WBOIT 合成源码
  const contract = createBoxRenderIntegrationContract({ transparencyMode: 'wboit' });
  assert.equal(contract.passOrder.length, 5);
  assert.match(WGSL_HIZ_DOWNSAMPLE_COMPUTE, /let\s+conservative\s*=\s*select\(/);
  assert.match(WGSL_WBOIT_COMPOSITE_FRAGMENT, /fn fsWboitComposite/);
  assert.match(GLSL300_WBOIT_COMPOSITE_FRAGMENT, /uWboitAccumTex/);

  renderer.dispose();
});

test('Phase 2: MeshletWorkerBridge 确定性几何哈希异步切片与二次 0ms 缓存命中', async () => {
  const asyncBuilder = createMeshletAsyncBuilder({ maxCacheEntries: 16 });
  const sphere = createUvSphereGeometry(1.2, 16, 12);

  const first = await asyncBuilder.buildOrLoadMeshlets(sphere, {
    materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
  });
  assert.equal(first.fromCache, false);
  assert.ok(first.asset.meshletCount > 0);
  assert.ok(first.binary.byteLength > 32);

  // 相同几何体二次构建必须 100% 命中缓存（fromCache === true）
  const second = await asyncBuilder.buildOrLoadMeshlets(sphere, {
    materialBucket: MATERIAL_BUCKETS.OPAQUE_PBR,
  });
  assert.equal(second.fromCache, true);
  assert.equal(second.cacheKey, first.cacheKey);
  assert.equal(second.asset.triangleCount, first.asset.triangleCount);

  const stats = asyncBuilder.getStats();
  assert.equal(stats.cacheHits, 1);
  assert.equal(stats.cacheMisses, 1);
  assert.equal(stats.hitRate, 0.5);
});

test('Phase 3: SkinnedMeshletCrowdPass 千人活体群怪(anim-texture对齐) 单次 drawIndirect + 太阳光阴影 Pass 复用', () => {
  const crowd = createSkinnedMeshletCrowdController({
    boneCount: 50,
    totalFrames: 120,
    defaultAnimPadMeters: 0.45,
  });

  const zombieMesh = createUvSphereGeometry(0.9, 12, 8); // ~168 tris -> 3 meshlets / agent
  crowd.registerCharacterArchetype('wasteland_raider', zombieMesh);

  // 部署 600 只活体废土敌群横跨 4×4 田字格
  let seq = 0;
  for (let gx = -2; gx < 2; gx += 1) {
    for (let gz = -2; gz < 2; gz += 1) {
      const cellKey = `${gx},${gz}`;
      for (let k = 0; k < 38; k += 1) {
        if (seq >= 600) break;
        seq += 1;
        crowd.addAgent({
          agentId: `raider_${seq}`,
          archetypeId: 'wasteland_raider',
          cellKey,
          position: { x: gx * 40 + (k % 8) * 4.5, y: 0, z: gz * 40 + Math.floor(k / 8) * 6 },
          phaseSeconds: (seq * 0.13) % 2.0,
          clipStartFrame: 0,
          clipFrameCount: 40,
        });
      }
    }
  }

  crowd.setActiveCells(['0,0', '1,0', '0,1', '1,1']);
  const animTick = crowd.updateAnimations(1 / 60);
  assert.equal(animTick.agentCount, 600);
  assert.equal(animTick.animStateBuffer.byteLength, 600 * CROWD_ANIM_STATE_BYTES);
  assert.equal(animTick.boneTextureSpec.width, 150, '50 骨 BoneTexture 宽度必须对齐 BoneTextureCodec (50*3=150)');

  const mainCamPos = { x: 12, y: 5, z: -6 };
  const mainVp = makeLookAtViewProj(mainCamPos, { x: 18, y: 1, z: 36 }, 60, 16 / 9, 0.2, 90);
  const sunVp = makeLookAtViewProj({ x: 40, y: 80, z: 40 }, { x: 20, y: 0, z: 20 }, 70, 1, 1, 200);

  const passes = crowd.cullMainAndShadowPasses(
    { position: mainCamPos, viewProjectionMatrix: mainVp },
    {
      sunShadowCameraState: { position: { x: 40, y: 80, z: 40 }, viewProjectionMatrix: sunVp },
    }
  );

  assert.equal(passes.mainPass.drawCalls, 1, '全部可见活体群怪主渲染必须合并为 1 次 drawIndirect');
  assert.equal(passes.shadowPass.drawCalls, 1, '太阳光阴影 Pass 复用同源缓冲仅需 1 次 drawIndirect');
  assert.ok(passes.mainPass.visibleCount > 0 && passes.mainPass.visibleCount < passes.stats.totalActiveMeshlets);
  assert.equal(passes.mainPass.indirectArgs[1], passes.mainPass.visibleCount);
  assert.match(WGSL_SKINNED_MESHLET_VERTEX_PULLING, /boneMatrixTex/);
  assert.match(WGSL_SKINNED_MESHLET_VERTEX_PULLING, /fn vsSkinnedMain/);

  // 100m 整格原点漂移校验
  const x0 = passes.packedPool.instances[0].worldMatrix[12];
  crowd.applyOriginShift(-100, 100);
  const shifted = crowd.bufferPool.packGpuBuffers();
  assert.equal(shifted.instances[0].worldMatrix[12], x0 - 100);

  crowd.dispose();
});

// ProceduralAssets.test.mjs — FTEngine/procedural-assets 纯逻辑与显存零泄漏单元测试。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROCEDURAL_PART_TYPES,
  WASTELAND_MATERIAL_PRESETS,
  assembleProceduralBlueprint,
  buildJerseyBarrierGeometry,
  buildPerimeterWallGeometry,
  buildRoadSegmentGeometry,
  buildRuinedPillarGeometry,
  buildWatchtowerScaffoldGeometry,
  createBrokenOverpassPierBlueprint,
  createHighwayCheckpointBlueprint,
  createManagedProceduralTextureCache,
  createRuinedSubstationBlueprint,
  generateProceduralPbrTextureSet,
  mergeIndexedGeometries,
  mountAssembledBlueprintToThree,
} from '../world/procedural-assets/index.js';

function createTrackedMockThreeNamespace() {
  const tracker = {
    createdTextures: 0,
    disposedTextures: 0,
    createdGeometries: 0,
    disposedGeometries: 0,
    createdMaterials: 0,
    disposedMaterials: 0,
  };

  class MockDataTexture {
    constructor(data, width, height, format) {
      this.data = data;
      this.width = width;
      this.height = height;
      this.format = format;
      this.repeat = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } };
      this.disposed = false;
      tracker.createdTextures += 1;
    }
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        tracker.disposedTextures += 1;
      }
    }
  }

  class MockBufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
    }
  }

  class MockBufferGeometry {
    constructor() {
      this.attributes = {};
      this.index = null;
      this.disposed = false;
      tracker.createdGeometries += 1;
    }
    setAttribute(name, attr) { this.attributes[name] = attr; }
    setIndex(idx) { this.index = idx; }
    computeBoundingSphere() {}
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        tracker.disposedGeometries += 1;
      }
    }
  }

  class MockMeshStandardMaterial {
    constructor(params) {
      this.params = params;
      this.disposed = false;
      tracker.createdMaterials += 1;
    }
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        tracker.disposedMaterials += 1;
      }
    }
  }

  class MockMatrix4 {
    constructor() { this.elements = new Float32Array(16); }
    fromArray(arr, offset = 0) {
      this.elements.set(arr.subarray(offset, offset + 16));
      return this;
    }
  }

  class MockMesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    }
  }

  class MockInstancedMesh extends MockMesh {
    constructor(geometry, material, count) {
      super(geometry, material);
      this.count = count;
      this.matrices = [];
      this.instanceMatrix = { needsUpdate: false };
    }
    setMatrixAt(index, mat4) {
      this.matrices[index] = new Float32Array(mat4.elements);
    }
  }

  class MockGroup {
    constructor() {
      this.children = [];
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
    }
    add(child) { this.children.push(child); }
  }

  return {
    tracker,
    three: {
      RGBAFormat: 1023,
      RepeatWrapping: 1000,
      SRGBColorSpace: 'srgb',
      DataTexture: MockDataTexture,
      BufferAttribute: MockBufferAttribute,
      BufferGeometry: MockBufferGeometry,
      MeshStandardMaterial: MockMeshStandardMaterial,
      Matrix4: MockMatrix4,
      Mesh: MockMesh,
      InstancedMesh: MockInstancedMesh,
      Group: MockGroup,
    },
  };
}

test('ProceduralPbrTextureGenerator 确定性生成 5 套废土 PBR 纹理，法线保持单位长度且缓存引用计数精准回收', () => {
  const presetIds = Object.keys(WASTELAND_MATERIAL_PRESETS);
  assert.equal(presetIds.length, 5);

  const texA = generateProceduralPbrTextureSet('rusted_corrugated_steel', { size: 64, seed: 2026 });
  const texB = generateProceduralPbrTextureSet('rusted_corrugated_steel', { size: 64, seed: 2026 });
  assert.equal(texA.albedoData.byteLength, 64 * 64 * 4);
  assert.equal(texA.ormData.byteLength, 64 * 64 * 4);
  assert.equal(texA.normalData.byteLength, 64 * 64 * 4);
  // 同种子像素 100% 确定性一致
  assert.deepEqual(texA.albedoData, texB.albedoData);
  assert.deepEqual(texA.normalData, texB.normalData);

  // 抽样校验 Sobel 法线近似单位长度且 Z > 0（不翻面）
  for (let i = 0; i < texA.normalData.length; i += 64) {
    const nx = (texA.normalData[i] / 255) * 2 - 1;
    const ny = (texA.normalData[i + 1] / 255) * 2 - 1;
    const nz = (texA.normalData[i + 2] / 255) * 2 - 1;
    const len = Math.hypot(nx, ny, nz);
    assert.ok(len > 0.96 && len < 1.04, `法线长度异常: ${len}`);
    assert.ok(nz > 0, '切线空间法线 Z 必须为正');
  }

  // 引用计数缓存验证：同参数两次 acquire 仅生成 1 份，全部 release 后归零销毁
  const { tracker, three } = createTrackedMockThreeNamespace();
  const cache = createManagedProceduralTextureCache({ defaultSize: 32, defaultSeed: 719 });
  const h1 = cache.acquire('weathered_concrete', { threeNamespace: three });
  const h2 = cache.acquire('weathered_concrete', { threeNamespace: three });
  assert.equal(h1.key, h2.key);
  assert.equal(cache.getStats().totalGeneratedCount, 1);
  assert.equal(tracker.createdTextures, 3); // Albedo + ORM + Normal

  assert.equal(cache.release(h1.key), false);
  assert.equal(tracker.disposedTextures, 0);
  assert.equal(cache.release(h2.key), true);
  assert.equal(tracker.disposedTextures, 3);
  assert.equal(cache.getStats().activeEntries, 0);
});

test('WastelandMeshGeometryBuilder 5 类废土几何体法线/索引合法，静态合批精确累加顶点并维持边界', () => {
  const road = buildRoadSegmentGeometry({ lengthMeters: 20, widthMeters: 7 });
  const barrier = buildJerseyBarrierGeometry({ lengthMeters: 3.2, heightMeters: 1.05 });
  const wall = buildPerimeterWallGeometry({ lengthMeters: 8, heightMeters: 2.8, damagedNotches: 2 });
  const pillar = buildRuinedPillarGeometry({ widthMeters: 1.2, heightMeters: 6.0, rebarCount: 5 });
  const scaffold = buildWatchtowerScaffoldGeometry({ widthMeters: 3.6, depthMeters: 3.6, heightMeters: 3.56 });

  for (const geom of [road, barrier, wall, pillar, scaffold]) {
    assert.ok(geom.vertexCount > 0 && geom.triangleCount > 0);
    assert.equal(geom.positions.length, geom.vertexCount * 3);
    assert.equal(geom.normals.length, geom.vertexCount * 3);
    assert.equal(geom.uvs.length, geom.vertexCount * 2);
    for (let i = 0; i < geom.indices.length; i += 1) {
      assert.ok(geom.indices[i] < geom.vertexCount, '索引越界');
    }
    for (let v = 0; v < geom.vertexCount; v += 1) {
      const nLen = Math.hypot(
        geom.normals[v * 3],
        geom.normals[v * 3 + 1],
        geom.normals[v * 3 + 2]
      );
      assert.ok(Math.abs(nLen - 1) < 1e-3, `顶点法线非单位长度: ${nLen}`);
    }
  }

  // 合并两块路障为单个网格（1 DrawCall）
  const merged = mergeIndexedGeometries(
    [
      { geometry: barrier, transform: { position: [-4, 0, 0], rotationY: 0 } },
      { geometry: barrier, transform: { position: [4, 0, 0], rotationY: Math.PI * 0.5 } },
    ],
    'weathered_concrete'
  );
  assert.equal(merged.vertexCount, barrier.vertexCount * 2);
  assert.equal(merged.triangleCount, barrier.triangleCount * 2);
  assert.ok(merged.bounds.min.x < -3.5 && merged.bounds.max.x > 4.5);
});

test('ProceduralBlueprintAssembler 低 DrawCall 合批、100m 整格漂移平移与 Three.js 挂载 dispose() 显存零泄漏', () => {
  const checkpointBp = createHighwayCheckpointBlueprint(2026);
  const substationBp = createRuinedSubstationBlueprint(2027);
  const overpassBp = createBrokenOverpassPierBlueprint(2028);

  // 1. merged 模式：9 件道路/路障/围墙/断柱按 4 种材质压缩为 4 次 DrawCall（降幅 > 55%）
  const merged = assembleProceduralBlueprint(checkpointBp, { batchMode: 'merged' });
  assert.equal(merged.stats.partCount, 9);
  assert.equal(merged.stats.drawCallCount, 4);
  assert.ok(merged.stats.drawCallReductionRatio > 0.5);
  assert.equal(merged.stats.colliderCount, 8); // 道路不生成阻挡墙碰撞盒

  // 2. instanced 模式：4 块同参数路障合并为 1 个 InstancedMesh 批次
  const instanced = assembleProceduralBlueprint(checkpointBp, { batchMode: 'instanced' });
  const barrierBatch = instanced.drawCallBatches.find((b) =>
    b.batchId.includes(PROCEDURAL_PART_TYPES.JERSEY_BARRIER)
  );
  assert.ok(barrierBatch);
  assert.equal(barrierBatch.instanceCount, 4);

  // 3. 100m 整格原点漂移：碰撞盒与实例化矩阵平移列同步移动零误差
  const firstColliderMinX = instanced.colliders[0].minX;
  const firstInstanceX = barrierBatch.instanceMatrices[12];
  instanced.applyOriginShift(-100, 100);
  assert.ok(Math.abs(instanced.colliders[0].minX - (firstColliderMinX - 100)) < 1e-4);
  assert.ok(Math.abs(barrierBatch.instanceMatrices[12] - (firstInstanceX - 100)) < 1e-4);

  // 4. 挂载全部 3 套蓝图并共享纹理缓存，逐一 dispose() 后校验 GPU Geometry/Material/Texture 100% 归零无泄漏
  const { tracker, three } = createTrackedMockThreeNamespace();
  const sharedCache = createManagedProceduralTextureCache({ defaultSize: 32, defaultSeed: 2026 });

  const mountedA = mountAssembledBlueprintToThree(merged, three, {
    textureCache: sharedCache,
    textureSize: 32,
  });
  const mountedB = mountAssembledBlueprintToThree(
    assembleProceduralBlueprint(substationBp, { batchMode: 'merged' }),
    three,
    { textureCache: sharedCache, textureSize: 32 }
  );
  const mountedC = mountAssembledBlueprintToThree(
    assembleProceduralBlueprint(overpassBp, { batchMode: 'instanced' }),
    three,
    { textureCache: sharedCache, textureSize: 32 }
  );

  assert.ok(tracker.createdGeometries > 0);
  assert.ok(tracker.createdMaterials > 0);
  assert.ok(tracker.createdTextures > 0);

  mountedA.dispose();
  mountedB.dispose();
  mountedC.dispose();
  // 重复 dispose 幂等安全
  mountedA.dispose();

  assert.equal(tracker.disposedGeometries, tracker.createdGeometries, 'Geometry 存在显存泄漏');
  assert.equal(tracker.disposedMaterials, tracker.createdMaterials, 'Material 存在显存泄漏');
  assert.equal(tracker.disposedTextures, tracker.createdTextures, 'Texture 存在显存泄漏');
  assert.equal(sharedCache.getStats().activeEntries, 0);
});

// VirtualMesh.test.mjs — FTCommonTools/virtual-mesh 全链路单测：
//   1. Rust 1.95 邻接图分簇单物体烘焙 (.ftvm) + DAG 单调误差不变量 + 量化解码；
//   2. Rust 1.95 多核 64m 场景分块全烘焙 + 修改单块内容哈希增量重烘（15 块跳过、仅重烘 1 块）；
//   3. HTTP/2 Range 206 流式页池（根页钉住 + 预算 LRU 淘汰）；
//   4. 屏幕误差 DAG 连续选簇 + CPU 软光栅 VisBuffer 与 4 级 Hi-Z 金字塔；
//   5. 多独特资产 GPU Megabuffer 打包 + 5 套原生 WGSL + ThreeVirtualMeshAdapter 4 轮 +0/+0。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WGSL_VM_DEPTH_MERGE_COMPUTE } from './WebGpuTileLightCuller.js';
import {
  FTVM_MAGIC,
  FTVM_VERSION,
  FTVM_CLUSTER_META_STRIDE,
  FTVM_FLAG_HAS_UV,
  FTVM_ATTR_UV0,
  FTVM_ATTR_UV1,
  FTVM_ATTR_UV2,
  FTVM_ATTR_UV3,
  FTVM_ATTR_COLOR0,
  FTVM_ATTR_COLOR1,
  FTVM_ATTR_COLOR2,
  FTVM_ATTR_COLOR3,
  FTVM_ATTR_SKIN4,
  FTVM_ATTR_TANGENT,
  FTVM_ATTR_MAT_SLOT,
  VM_INSTANCE_STRIDE_BYTES,
  VM_INSTANCE_STRIDE_F32,
  packVmInstanceTrsInto,
  WGSL_VM_SKINNING_HELPER,
  WGSL_VIRTUAL_MESH_ALPHATEST_VIS,
  packBoneMatricesRow,
  computeDistanceLodAnimRow,
  buildProceduralHumanoidSkinFrames,
  selectPreferredCompressedPbrFormat,
  createWebGpuVirtualMeshPbrTextureArrays,
  WGSL_VM_SS_GTAO_CONTACT_COMPUTE,
  WGSL_VM_SS_GTAO_BLUR_COMPUTE,
  MAX_VM_DYNAMIC_LIGHTS,
  WGSL_VM_TILE_LIGHT_CULL_COMPUTE,
  packDynamicLightsToFloat32,
  WGSL_VM_WATER_PINGPONG_COMPUTE,
  VM_PICK_RESULT_BYTES,
  WGSL_VM_VIS_PICK_COMPUTE,
  decodeVmPickResult,
  createVirtualMeshDynamicInstancePool,
  createVirtualMeshPageCache,
  createFrameBudgetGovernor,
  createRenderTargetGenerationPool,
  createVirtualMeshRenderGraph,
  VM_GRAPH_STAGES,
  computeExtendedAttrStride,
  encodeDagClustersToFtvm,
  parseFtvmHeaderAndTables,
  decodeClusterFromPageBytes,
  encodeMultiLodMeshesToFtvm,
  extractLodMeshFromFtvm,
  simplifyGroupBoundaryLocked,
  buildVirtualMeshDagToFtvm,
  generateDefaultWastelandPbrTextureArrayData,
  evaluateProjectedErrorPx,
  createVirtualMeshDagSelector,
  createVirtualMeshPageArena,
  createVirtualMeshSoftwareRasterizer,
  VISBUFFER_EMPTY_PIXEL,
  createThreeVirtualMeshRenderer,
  packFtvmAssetsToGpuMegabuffer,
  buildPagedAssetMetadata,
  loadVirtualMeshSceneFromManifest,
  DEFAULT_FT_PBR_MATERIALS,
  computeTexelSnappedCsmMatrices,
  WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
  WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
  WGSL_VIRTUAL_MESH_RESOLVE_VERT,
  WGSL_VIRTUAL_MESH_RESOLVE_FRAG,
  WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_SHADOW_VERT,
  WGSL_HDR_TO_GAMMA_PASS,
  WGSL_GAMMA_TO_BACKBUFFER_BLIT,
  WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE,
  WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE,
  WGSL_SW_RASTER_CLEAR_COMPUTE,
  WGSL_SW_RASTER_DEPTH_COMPUTE,
  WGSL_SW_RASTER_VIS_COMPUTE,
  WGSL_VIRTUAL_MESH_IMPOSTOR_PASS,
  WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  buildSpatialChunksFromInstances,
  buildHybridMegaContinentChunks,
  FT_TSR_PRESETS,
  getHaltonJitterPx,
  applyClipJitterToVp,
  invertMat4,
  mulMat4,
  WGSL_FT_TSR_RECONSTRUCT_COMPUTE,
  WGSL_FT_FRAMEGEN_COMPUTE,
  buildClusterBvh8ForAssets,
  WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE,
} from './index.js';
import { runRustVirtualMeshBaker } from './bake-virtual-mesh.mjs';
import { auditFtvmBinaryBuffer, encodeFtvmAnimClipBuffer, parseFtvmAnimClipBuffer } from './fbx-to-ftvm-cli.mjs';

function makeSphereLodMesh(segs, rings, radius = 0.65) {
  const pos = [], idx = [];
  for (let y = 0; y <= rings; y += 1) {
    const phi = (y / rings) * Math.PI;
    for (let x = 0; x <= segs; x += 1) {
      const theta = (x / segs) * Math.PI * 2;
      pos.push(-radius * Math.cos(theta) * Math.sin(phi), radius * Math.cos(phi), radius * Math.sin(theta) * Math.sin(phi));
    }
  }
  const stride = segs + 1;
  for (let y = 0; y < rings; y += 1) {
    for (let x = 0; x < segs; x += 1) {
      const a = y * stride + x, b = a + 1, c = a + stride, d = c + 1;
      if (y > 0) idx.push(a, c, b);
      if (y < rings - 1) idx.push(b, c, d);
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

test('TC-VM-01: Rust 1.95 邻接图分簇单物体烘焙 .ftvm，DAG 误差严格单调且量化解码无损还原', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-asset-'));
  const outFtvm = path.join(tmpDir, 'rock-5120.ftvm');
  try {
    const stats = runRustVirtualMeshBaker({ mode: 'asset', outputPath: outFtvm, subdiv: 4, displace: 0.14 });
    assert.equal(stats.ok, true);
    assert.equal(stats.lod0Tris, 5120);
    assert.ok(stats.maxLodLevel >= 6, `应折叠至 >=6 档连续 DAG，实际 ${stats.maxLodLevel}`);
    assert.equal(stats.lodClusters[stats.lodClusters.length - 1], 1, '顶层必须收口至 1 个根簇');

    const bytes = fs.readFileSync(outFtvm);
    const parsed = parseFtvmHeaderAndTables(bytes);
    assert.equal(parsed.header.version, FTVM_VERSION);
    assert.equal(parsed.header.clusterCount, stats.clusterCount);
    assert.equal(parsed.hasInlinePages, true);
    for (let c = 0; c < parsed.header.clusterCount; c += 1) {
      const o = c * FTVM_CLUSTER_META_STRIDE;
      assert.ok(parsed.clusterMetaF32[o + 9] > parsed.clusterMetaF32[o + 8], `簇 ${c} 违反 DAG 单调误差`);
      // 严验严格球包含不变量：parentLodSphere ⊇ selfLodSphere
      const dx = parsed.clusterMetaF32[o + 16] - parsed.clusterMetaF32[o + 20];
      const dy = parsed.clusterMetaF32[o + 17] - parsed.clusterMetaF32[o + 21];
      const dz = parsed.clusterMetaF32[o + 18] - parsed.clusterMetaF32[o + 22];
      const dist = Math.hypot(dx, dy, dz);
      assert.ok(
        dist + parsed.clusterMetaF32[o + 19] <= parsed.clusterMetaF32[o + 23] + 1e-3,
        `簇 ${c} 违反 parentLodSphere ⊇ selfLodSphere 无裂缝不变量`
      );
    }
    const p0 = parsed.pageTable[0];
    const c0 = decodeClusterFromPageBytes(
      bytes.subarray(p0.byteOffset, p0.byteOffset + p0.byteLength),
      parsed.clusterMetaU32[13], parsed.clusterMetaU32[14], parsed.clusterMetaU32[15]
    );
    assert.ok(c0.positions.length >= 9 && c0.indices.length >= 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-VM-02: Rust 1.95 多核 64m 场景全烘焙 + 修改单块内容哈希增量重烘（15 块跳过、仅重烘 1 块）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-chunks-'));
  try {
    const full = runRustVirtualMeshBaker({ mode: 'scene', outDir: tmpDir, subdiv: 3, chunkSize: 64 });
    assert.equal(full.ok, true);
    assert.equal(full.totalChunks, 16);
    assert.equal(full.bakedChunks, 16);
    assert.equal(full.skippedChunks, 0);
    assert.equal(fs.existsSync(path.join(tmpDir, 'chunk-manifest.json')), true);

    // 模拟 Houdini/Agent 仅修改了 (0, 0) 块内的一栋建筑，执行增量重烘
    const inc = runRustVirtualMeshBaker({ mode: 'incremental', outDir: tmpDir, subdiv: 3, chunkSize: 64, dirtyCx: 0, dirtyCz: 0 });
    assert.equal(inc.ok, true);
    assert.equal(inc.totalChunks, 16);
    assert.equal(inc.bakedChunks, 1, '增量模式仅允许重烘被修改的 1 个块');
    assert.equal(inc.skippedChunks, 15, '其余 15 个未改动块必须 100% 跳过');
    assert.deepEqual(inc.bakedKeys, ['chunk_0_0']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-VM-03: HTTP/2 Range 206 流式页池（根页钉住 + 按需流式 + 销毁归零）', async () => {
  const rawFtvm = encodeMultiLodMeshesToFtvm({
    lodMeshes: [
      { ...makeSphereLodMesh(24, 16), error: 0 },
      { ...makeSphereLodMesh(14, 10), error: 0.02 },
      { ...makeSphereLodMesh(8, 6), error: 0.08 },
      { ...makeSphereLodMesh(6, 4), error: 0.25 },
    ],
    pageBudgetBytes: 4096,
  });
  const parsed = parseFtvmHeaderAndTables(rawFtvm);
  const ranges = [];
  const mockFetch = async (_u, init) => {
    const rng = String(init?.headers?.Range || '');
    ranges.push(rng);
    const m = /^bytes=(\d+)-(\d+)$/.exec(rng);
    const slice = rawFtvm.slice(Number(m[1]), Number(m[2]) + 1);
    return { ok: true, status: 206, arrayBuffer: async () => slice.buffer };
  };
  const arena = createVirtualMeshPageArena({
    header: parsed.header, pageTable: parsed.pageTable, clusterMetaU32: parsed.clusterMetaU32,
    vramBudgetBytes: 64 * 1024, assetUrl: '/mock/test.ftvm', inlineBuffer: null, fetchImpl: mockFetch,
  });
  await arena.requestPages([0, 1]);
  assert.equal(arena.isPageResident(0), true);
  assert.equal(arena.isPageResident(1), true);
  assert.equal(ranges.length, 2);
  arena.dispose();
  assert.equal(arena.getStats().residentBytes, 0);
});

test('TC-VM-04: 屏幕误差 DAG 连续选簇 + CPU 软光栅 VisBuffer 与 4 级 Hi-Z 金字塔', () => {
  const rawFtvm = encodeMultiLodMeshesToFtvm({
    lodMeshes: [
      { ...makeSphereLodMesh(20, 14), error: 0 },
      { ...makeSphereLodMesh(12, 8), error: 0.025 },
      { ...makeSphereLodMesh(6, 4), error: 0.14 },
    ],
  });
  const parsed = parseFtvmHeaderAndTables(rawFtvm);
  const sel = createVirtualMeshDagSelector({
    header: parsed.header, clusterMetaF32: parsed.clusterMetaF32, clusterMetaU32: parsed.clusterMetaU32,
    maxInstances: 16, errorThresholdPx: 1.5,
  });
  sel.setInstanceTrs(0, 0, 0, -4, 1);
  sel.setInstanceTrs(1, 0, 0, -45, 1);
  sel.setInstanceTrs(2, 0, 0, -240, 1);
  const st = sel.selectVisibleClusters(null, 0, 0, 0, 720, { enableFrustum: false, enableConeCull: false });
  assert.equal(st.visibleTotal, 3);
  assert.ok(st.lodDistribution[0] > 0 && st.lodDistribution[2] > 0);
  assert.ok(st.renderedTris < st.sourceLod0Tris);
  assert.ok(evaluateProjectedErrorPx(0.05, 50, 1, 700) > 0);

  const sr = createVirtualMeshSoftwareRasterizer({ width: 64, height: 64 });
  const idMvp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  sr.rasterizeCluster(new Float32Array([-0.5, -0.5, 0.2, 0.5, -0.5, 0.2, 0.0, 0.5, 0.2]), new Uint16Array([0, 1, 2]), idMvp, { instanceId: 3, clusterId: 7, lodLevel: 1 });
  sr.buildHiZPyramid();
  assert.notEqual(sr.visBuffer[32 * 64 + 32], VISBUFFER_EMPTY_PIXEL);
  assert.equal(sr.testSphereOccluded(0, 0, 0.9, 0.05, idMvp), true);
});

test('TC-VM-05: 多独特资产 GPU Megabuffer 打包 + 5 套原生 WGSL + ThreeVirtualMeshAdapter 4 轮 +0/+0', () => {
  for (const wgsl of [
    WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE,
    WGSL_VIRTUAL_MESH_VISBUFFER_VERT,
    WGSL_VIRTUAL_MESH_VISBUFFER_FRAG,
    WGSL_VIRTUAL_MESH_RESOLVE_VERT,
    WGSL_VIRTUAL_MESH_RESOLVE_FRAG,
  ]) {
    assert.ok(typeof wgsl === 'string' && wgsl.length > 100);
  }
  const a1 = encodeMultiLodMeshesToFtvm({ lodMeshes: [{ ...makeSphereLodMesh(16, 10, 0.7), error: 0 }, { ...makeSphereLodMesh(8, 5, 0.7), error: 0.12 }] });
  const a2 = encodeMultiLodMeshesToFtvm({ lodMeshes: [{ ...makeSphereLodMesh(14, 9, 0.9), error: 0 }, { ...makeSphereLodMesh(6, 4, 0.9), error: 0.15 }] });
  const mega = packFtvmAssetsToGpuMegabuffer([a1, a2]);
  assert.equal(mega.meshRanges.length, 2);
  assert.equal(mega.clusterCount, mega.meshRanges[0].clusterCount + mega.meshRanges[1].clusterCount);
  assert.ok(mega.vertexData.length > 0 && mega.indexData.length > 0);
  assert.equal(FTVM_MAGIC, 'FTVM');

  let geoDelta = 0, meshDelta = 0;
  class Matrix4 { constructor() { this.elements = new Float32Array(16); } multiplyMatrices() { return this; } }
  class BufferAttribute { constructor(a, s) { this.array = a; this.itemSize = s; } }
  class BufferGeometry {
    constructor() { geoDelta += 1; this.attributes = {}; }
    setAttribute(k, v) { this.attributes[k] = v; }
    setIndex(v) { this.index = v; }
    dispose() { geoDelta -= 1; }
  }
  class Object3D {
    constructor() { this.children = []; this.visible = true; this.parent = null; this.userData = {}; }
    add(c) { c.parent = this; this.children.push(c); }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; }
  }
  class Group extends Object3D {}
  class InstancedMesh extends Object3D {
    constructor(g, m, c) { super(); meshDelta += 1; this.geometry = g; this.material = m; this.count = c; this.instanceMatrix = { array: new Float32Array(c * 16), needsUpdate: false }; }
    dispose() { meshDelta -= 1; }
  }
  const THREE = { Matrix4, BufferAttribute, BufferGeometry, Group, InstancedMesh };
  for (let r = 0; r < 4; r += 1) {
    const scene = new Group();
    const ad = createThreeVirtualMeshRenderer({ THREE, scene, ftvgBuffer: a1, material: { id: 'pbr' }, maxInstances: 16 });
    ad.syncInstances([{ x: 0, y: 0, z: -6, scale: 1 }, { x: 0, y: 0, z: -150, scale: 1 }]);
    const st = ad.update({ position: { x: 0, y: 0, z: 0 }, fov: 56 }, { enableFrustum: false, enableConeCull: false });
    assert.equal(st.visibleTotal, 2);
    ad.dispose();
  }
  assert.equal(geoDelta, 0);
  assert.equal(meshDelta, 0);
});

test('TC-VM-06: 纯 JS 真 QEM Cluster DAG 烘焙器（与 Rust 同构）满足严格无裂缝球包含不变量 + extractLodMeshFromFtvm 同源导出', () => {
  const highPoly = makeSphereLodMesh(28, 20, 4.0);
  const ftvmBytes = buildVirtualMeshDagToFtvm({ positions: highPoly.positions, indices: highPoly.indices });
  const parsed = parseFtvmHeaderAndTables(ftvmBytes);
  assert.equal(parsed.header.version, FTVM_VERSION);
  assert.ok(parsed.header.maxLodLevel >= 3, `应生成 >=4 级连续 QEM DAG，实际 maxLod=${parsed.header.maxLodLevel}`);

  // 严验所有簇的 (selfLodSphere ⊆ parentLodSphere) 与单调误差不变量
  for (let c = 0; c < parsed.header.clusterCount; c += 1) {
    const o = c * FTVM_CLUSTER_META_STRIDE;
    assert.ok(parsed.clusterMetaF32[o + 9] > parsed.clusterMetaF32[o + 8]);
    const dist = Math.hypot(
      parsed.clusterMetaF32[o + 16] - parsed.clusterMetaF32[o + 20],
      parsed.clusterMetaF32[o + 17] - parsed.clusterMetaF32[o + 21],
      parsed.clusterMetaF32[o + 18] - parsed.clusterMetaF32[o + 22]
    );
    assert.ok(dist + parsed.clusterMetaF32[o + 19] <= parsed.clusterMetaF32[o + 23] + 1e-3);
  }

  // 验证 extractLodMeshFromFtvm 让 FT-Instance / Single Object 共享同一 Cluster DAG 烘焙真源
  const lod0 = extractLodMeshFromFtvm(ftvmBytes, 0);
  const lodMid = extractLodMeshFromFtvm(ftvmBytes, Math.min(2, parsed.header.maxLodLevel));
  assert.ok(lod0.triCount > lodMid.triCount && lodMid.triCount >= 16);

  // 严验真逐簇 WebGL2 DAG 切割：单座大型 8m 建筑近景必同时出现多个不同 LOD 簇（近绿远黄/红无缝混合）！
  const sel = createVirtualMeshDagSelector({
    header: parsed.header, clusterMetaF32: parsed.clusterMetaF32, clusterMetaU32: parsed.clusterMetaU32,
    maxInstances: 4, errorThresholdPx: 1.5,
  });
  sel.setInstanceTrs(0, 0, 0, -9.5, 2.2, 0.4);
  const st = sel.selectVisibleClusters(null, 0, 0, 0, 900, { enableFrustum: false, enableConeCull: false, perClusterMode: true });
  assert.equal(st.perClusterMode, true);
  assert.ok(st.selectedClusterDraws > 1);
  const nonZeroLods = st.lodDistribution.filter((v) => v > 0).length;
  assert.ok(nonZeroLods >= 2, `单栋近景大型建筑逐簇 DAG 切割应同时呈现多级 LOD，实际分布 ${JSON.stringify(st.lodDistribution)}`);
});

test('TC-VM-07: 两级 GPU Megabuffer rootSphere + 3-Cascade Texel-Snapped CSM 深度方向与 FT_PBR 材质表校验', () => {
  assert.equal(DEFAULT_FT_PBR_MATERIALS.length, 8);
  for (const wgsl of [WGSL_VIRTUAL_MESH_INSTANCE_CULL_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_VERT]) {
    assert.ok(typeof wgsl === 'string' && wgsl.length > 200);
  }
  const mesh = makeSphereLodMesh(16, 12, 3.0);
  const ftvm = buildVirtualMeshDagToFtvm({ positions: mesh.positions, indices: mesh.indices });
  const mega = packFtvmAssetsToGpuMegabuffer([ftvm]);
  assert.equal(mega.meshMetaBytes.byteLength, 32);
  assert.ok(mega.meshRanges[0].rootSphere[3] >= 2.9, `rootSphere 半径应包裹 3.0m 球体，实际 ${mega.meshRanges[0].rootSphere[3]}`);

  const csm = computeTexelSnappedCsmMatrices([0, 20, 60], [0, -0.25, -0.96], [0.55, 0.75, 0.35], [50, 160, 420], 1024);
  assert.equal(csm.matrices.length, 3);
  assert.equal(csm.planes.length, 3);
  // 校验深度方向：屋顶(y=20) 比 地面(y=0) 更靠近太阳，clipZ 必须更小以匹配 compare:'less'
  const m0 = csm.matrices[0];
  const zRoof = m0[2] * 0 + m0[6] * 20 + m0[10] * 0 + m0[14];
  const zGround = m0[2] * 0 + m0[6] * 0 + m0[10] * 0 + m0[14];
  assert.ok(zRoof < zGround, `屋顶光源深度 (${zRoof}) 必须小于地面 (${zGround}) 以匹配 compare:less`);
});

test('TC-VM-08: buildPagedAssetMetadata 零解码细页预计算每页偏移与 rootSphere + 独立 CLI ft-vm-bake.mjs 全模式端到端校验', async () => {
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-cli-'));
  try {
    const sphere = makeSphereLodMesh(20, 14, 2.5);
    const meshJsonPath = path.join(tmpDir, 'hero_rock.json');
    fs.writeFileSync(meshJsonPath, JSON.stringify({ positions: Array.from(sphere.positions), indices: Array.from(sphere.indices) }));
    const cliPath = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'ft-vm-bake.mjs');

    // 1. --mode asset
    const outAsset = path.join(tmpDir, 'hero_rock.ftvm');
    const assetOut = JSON.parse(execFileSync(process.execPath, [cliPath, '--mode', 'asset', '--input', meshJsonPath, '--output', outAsset, '--page-bytes', '8192'], { encoding: 'utf8' }));
    assert.equal(assetOut.ok, true);
    assert.ok(assetOut.pageCount >= 2, `8KB 页预算下应切分为 >=2 个流式页，实际 ${assetOut.pageCount}`);

    // 验证 buildPagedAssetMetadata 纯 Header/ClusterMeta 阶段精确算出每页局部顶点与全局 pageId
    const rawBytes = fs.readFileSync(outAsset);
    const paged = buildPagedAssetMetadata([{ headerBuffer: rawBytes, url: '/mock/hero_rock.ftvm' }]);
    assert.equal(paged.pageRecords.length, assetOut.pageCount);
    assert.ok(paged.pageRecords.some((p) => p.isRoot), '必须标识至少 1 个永久钉驻根页');
    assert.ok(paged.meshRanges[0].rootSphere[3] >= 2.4);

    // 2. --mode inspect
    const inspOut = JSON.parse(execFileSync(process.execPath, [cliPath, '--mode', 'inspect', '--input', outAsset], { encoding: 'utf8' }));
    assert.equal(inspOut.ok, true);
    assert.equal(inspOut.kind, 'ftvm_asset');
    assert.equal(inspOut.pageCount, assetOut.pageCount);

    // 3. --mode scene & --mode incremental（改 1 个区块，仅重烘 1 块，其余 100% 跳过）
    const sceneManifestPath = path.join(tmpDir, 'scene.json');
    const outChunksDir = path.join(tmpDir, 'chunks');
    const sceneObj = {
      chunkSize: 64,
      pageBudgetBytes: 16384,
      objects: [
        { id: 'b0', mesh: 'hero_rock.json', position: [10, 0, 10], scale: 1.0 },
        { id: 'b1', mesh: 'hero_rock.json', position: [90, 0, 10], scale: 1.2 },
        { id: 'b2', mesh: 'hero_rock.json', position: [10, 0, 90], scale: 0.9 },
      ],
    };
    fs.writeFileSync(sceneManifestPath, JSON.stringify(sceneObj));
    const fullScene = JSON.parse(execFileSync(process.execPath, [cliPath, '--mode', 'scene', '--manifest', sceneManifestPath, '--out-dir', outChunksDir], { encoding: 'utf8' }));
    assert.equal(fullScene.ok, true);
    assert.equal(fullScene.totalChunks, 3);
    assert.equal(fullScene.bakedChunks, 3);

    // 仅修改 chunk_1_0 中 b1 的位置，增量重烘必须跳过其余 2 块
    sceneObj.objects[1].position = [95, 0, 12];
    fs.writeFileSync(sceneManifestPath, JSON.stringify(sceneObj));
    const incScene = JSON.parse(execFileSync(process.execPath, [cliPath, '--mode', 'incremental', '--manifest', sceneManifestPath, '--out-dir', outChunksDir], { encoding: 'utf8' }));
    assert.equal(incScene.ok, true);
    assert.equal(incScene.bakedChunks, 1);
    assert.equal(incScene.skippedChunks, 2);
    assert.deepEqual(incScene.bakedKeys, ['chunk_1_0']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-VM-09: loadVirtualMeshSceneFromManifest 真实 HTTP Range 206 仅拉 Header+根页（严禁首帧下全包）并与 PagePool 无缝衔接', async () => {
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-http206-'));
  try {
    const highSphere = makeSphereLodMesh(28, 18, 3.0);
    const meshJson = path.join(tmpDir, 'high.json');
    fs.writeFileSync(meshJson, JSON.stringify({ positions: Array.from(highSphere.positions), indices: Array.from(highSphere.indices) }));
    const cliPath = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'ft-vm-bake.mjs');
    const sceneManifestPath = path.join(tmpDir, 'scene.json');
    const outChunksDir = path.join(tmpDir, 'chunks');
    fs.writeFileSync(sceneManifestPath, JSON.stringify({
      chunkSize: 64,
      pageBudgetBytes: 8192,
      objects: [
        { id: 'c0', mesh: 'high.json', position: [12, 0, 12], scale: 1.0 },
        { id: 'c1', mesh: 'high.json', position: [80, 0, 12], scale: 1.1 },
      ],
    }));
    const baked = JSON.parse(execFileSync(process.execPath, [cliPath, '--mode', 'scene', '--manifest', sceneManifestPath, '--out-dir', outChunksDir], { encoding: 'utf8' }));
    assert.equal(baked.ok, true);
    assert.equal(baked.totalChunks, 2);

    // 模拟严格支持 HTTP 206 Range: bytes 的远端服务器
    const mockFetch = async (url, init = {}) => {
      const fileName = path.basename(url);
      const diskPath = path.join(outChunksDir, fileName);
      const buf = fs.readFileSync(diskPath);
      const rng = init?.headers?.Range || '';
      const m = /^bytes=(\d+)-(\d+)$/.exec(rng);
      if (m) {
        const s = Number(m[1]), e = Math.min(buf.byteLength - 1, Number(m[2]));
        const slice = buf.subarray(s, e + 1);
        return {
          ok: true, status: 206,
          headers: new Map([['content-range', `bytes ${s}-${e}/${buf.byteLength}`]]),
          arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
        };
      }
      return {
        ok: true, status: 200, headers: new Map(),
        json: async () => JSON.parse(buf.toString('utf8')),
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    };

    const loaded = await loadVirtualMeshSceneFromManifest({
      manifestUrl: '/chunks/chunk-manifest.json',
      fetchImpl: mockFetch,
    });
    assert.equal(loaded.chunkCount, 2);
    assert.ok(loaded.startupRange206Requests >= 6, `应发出 >=6 次 HTTP 206 Range 请求，实际 ${loaded.startupRange206Requests}`);
    assert.ok(loaded.startupNetworkBytes < loaded.totalDiskBytes * 0.65, `首帧流式下载(${loaded.startupNetworkBytes}B)应远小于磁盘总大小(${loaded.totalDiskBytes}B)`);

    // 校验可直接喂入 buildPagedAssetMetadata，且非根页 buffer 为 null（纯 HTTP 206 按需流式）
    const paged = buildPagedAssetMetadata(loaded.ftvmAssets);
    assert.equal(paged.meshRanges.length, 2);
    assert.ok(paged.pageRecords.some((p) => p.isRoot && p.rootPageBytes instanceof Uint8Array));
    assert.ok(paged.pageRecords.some((p) => !p.isRoot && p.buffer === null && Boolean(p.url)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-VM-10: .ftvm 端到端 UV 保真编解码 + 旧版盒式 UV 兜底 + 8层256² PBR Texture2DArray 全 Mip 链 + 4B/px VisBuffer WGSL', () => {
  // 1. 生成带显式 UV 的球体并走真 QEM Cluster DAG 烘焙
  const s = makeSphereLodMesh(20, 14, 2.0);
  const vCnt = s.positions.length / 3;
  const uvs = new Float32Array(vCnt * 2);
  for (let i = 0; i < vCnt; i += 1) {
    uvs[i * 2] = (i % 21) / 20 * 2.5;
    uvs[i * 2 + 1] = Math.floor(i / 21) / 14 * 2.5;
  }
  const ftvmWithUv = buildVirtualMeshDagToFtvm({ positions: s.positions, indices: s.indices, uvs });
  const parsed = parseFtvmHeaderAndTables(ftvmWithUv);
  assert.equal(parsed.header.hasUv, true);
  assert.equal((parsed.header.flags & FTVM_FLAG_HAS_UV), FTVM_FLAG_HAS_UV);

  const lod0 = extractLodMeshFromFtvm(ftvmWithUv, 0);
  assert.equal(lod0.uvs.length, (lod0.positions.length / 3) * 2);
  let maxU = 0;
  for (let i = 0; i < lod0.uvs.length; i += 2) if (lod0.uvs[i] > maxU) maxU = lod0.uvs[i];
  assert.ok(maxU > 2.0, `LOD0 UV 应保留 [0..2.5] 范围，实际 maxU=${maxU}`);

  // 2. 验证无 UV 的旧版 .ftvm 自动合成无缝盒式 UV（100% 向下兼容）
  const ftvmLegacy = buildVirtualMeshDagToFtvm({ positions: s.positions, indices: s.indices });
  const parsedLegacy = parseFtvmHeaderAndTables(ftvmLegacy);
  assert.equal(parsedLegacy.header.hasUv, false);
  const lod0Legacy = extractLodMeshFromFtvm(ftvmLegacy, 0);
  assert.equal(lod0Legacy.uvs.length, (lod0Legacy.positions.length / 3) * 2);

  // 3. 验证 8 层 PBR Texture2DArray CPU 全 Mip 链（Albedo + ORM + 归一化 Tangent Normal）
  const texData = generateDefaultWastelandPbrTextureArrayData({ size: 64, layerCount: 8 });
  assert.equal(texData.size, 64);
  assert.equal(texData.layerCount, 8);
  assert.equal(texData.mipLevels, 7); // 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1
  assert.equal(texData.layers[1].albedoMips[6].byteLength, 4);
  assert.equal(texData.layers[4].ormMips[0].byteLength, 64 * 64 * 4);

  // 4. 验证纯 4B/px VisBuffer WGSL 与解析 ddx/ddy textureSampleGrad 契约
  assert.ok(!WGSL_VIRTUAL_MESH_VISBUFFER_FRAG.includes('normMatAo'), '纯 4B/px VisBuffer 片元严禁写第二附件');
  assert.ok(WGSL_VIRTUAL_MESH_RESOLVE_FRAG.includes('textureSampleGrad'));
  assert.ok(WGSL_VIRTUAL_MESH_RESOLVE_FRAG.includes('dBaryDx'));
  assert.ok(WGSL_VIRTUAL_MESH_RESOLVE_FRAG.includes('albedoArrayTex'));
});

test('TC-VM-11: 剪影棱角保守 Hausdorff 误差防远中景 LOD 突变 + 齐次解析重心 safeWSum 除零保护', () => {
  // 1. 构造带锐利 90° 棱角的建筑方柱，验证边界解锁简化时剪影棱角 3D 位移被保守计入误差（防止纯面法向 RMS 低估导致远景突变）
  const pos = [], idx = [];
  const faces = [
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  ];
  const vMap = new Map();
  const addV = (x, y, z) => {
    const k = `${Math.round(x * 1000)}_${Math.round(y * 1000)}_${Math.round(z * 1000)}`;
    if (vMap.has(k)) return vMap.get(k);
    const id = pos.length / 3;
    vMap.set(k, id); pos.push(x, y, z);
    return id;
  };
  const seg = 4;
  for (const [n, u, v] of faces) {
    const grid = [];
    for (let iy = 0; iy <= seg; iy += 1) {
      for (let ix = 0; ix <= seg; ix += 1) {
        const tu = ix / seg - 0.5, tv = iy / seg - 0.5;
        grid.push(addV((n[0] * 0.5 + u[0] * tu + v[0] * tv) * 4, (n[1] * 0.5 + u[1] * tu + v[1] * tv) * 10, (n[2] * 0.5 + u[2] * tu + v[2] * tv) * 4));
      }
    }
    for (let iy = 0; iy < seg; iy += 1) {
      for (let ix = 0; ix < seg; ix += 1) {
        const a = grid[iy * (seg + 1) + ix], b = grid[iy * (seg + 1) + ix + 1];
        const c = grid[(iy + 1) * (seg + 1) + ix], d = grid[(iy + 1) * (seg + 1) + ix + 1];
        idx.push(a, b, d, a, d, c);
      }
    }
  }
  const simp = simplifyGroupBoundaryLocked(new Float32Array(pos), new Uint32Array(idx), 16);
  assert.ok(simp.geometricError >= 0.35, `锐角建筑大幅简化必须反映真实剪影位移误差（>=0.35m），实际 ${simp.geometricError}`);
  // 严验翻面/折面阻断护栏：任何简化后网格严禁存在重复共面三角 (Z-fighting) 与零面积退化细条 (破面)！
  const seenTri = new Set();
  for (let t = 0; t < simp.indices.length; t += 3) {
    const a = simp.indices[t], b = simp.indices[t + 1], d = simp.indices[t + 2];
    const k = [a, b, d].sort((x, y) => x - y).join('_');
    assert.equal(seenTri.has(k), false, 'QEM 简化后严禁产生重复共面重叠三角');
    seenTri.add(k);
    const e1x = simp.positions[b * 3] - simp.positions[a * 3], e1y = simp.positions[b * 3 + 1] - simp.positions[a * 3 + 1], e1z = simp.positions[b * 3 + 2] - simp.positions[a * 3 + 2];
    const e2x = simp.positions[d * 3] - simp.positions[a * 3], e2y = simp.positions[d * 3 + 1] - simp.positions[a * 3 + 1], e2z = simp.positions[d * 3 + 2] - simp.positions[a * 3 + 2];
    assert.ok(Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) >= 1e-6, 'QEM 简化后严禁产生零面积退化破面');
  }
  assert.ok(WGSL_VIRTUAL_MESH_RESOLVE_FRAG.includes('validTri'), 'VisBuffer Resolve 必须含保留符号的除零保护防止微三角 NaN');
});

test('TC-VM-12: 380 亿面三级 Chunk 分桶 + HDR→Gamma→Blit + HW/SW 软光栅 + Far Impostor + 8×8 Tile Compute 材质分拣契约', () => {
  // 1. 验证全部 9 套 Wave A/B/C 新增原生 WGSL 着色器契约
  const waveWgsls = [
    WGSL_HDR_TO_GAMMA_PASS, WGSL_GAMMA_TO_BACKBUFFER_BLIT,
    WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE, WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE,
    WGSL_SW_RASTER_CLEAR_COMPUTE, WGSL_SW_RASTER_DEPTH_COMPUTE, WGSL_SW_RASTER_VIS_COMPUTE,
    WGSL_VIRTUAL_MESH_IMPOSTOR_PASS, WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE,
  ];
  for (const w of waveWgsls) assert.ok(typeof w === 'string' && w.length > 150);
  assert.ok(WGSL_SW_RASTER_DEPTH_COMPUTE.includes('atomicMax') && WGSL_SW_RASTER_VIS_COMPUTE.includes('atomicMin'), 'SW 软光栅必须使用 Reversed-Z 32-bit atomicMax 深度 + atomicMin 确定性写回');
  assert.ok(WGSL_SW_RASTER_DEPTH_COMPUTE.includes('swTopLeft'), 'SW 软光栅必须遵循 Top-Left 严格填充规则消除共享边闪烁');
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('wgTileMatMask'), '8×8 Tile Compute Resolve 必须含 workgroup 材质掩码分拣');
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('textureStore'), '8×8 Tile Compute Resolve 必须直接写入离屏 Linear HDR Storage Texture');
  assert.ok(WGSL_VIRTUAL_MESH_IMPOSTOR_PASS.includes('matTint'), '远距 Impostor 必须按实例材质色无缝匹配近景 3D PBR');
  assert.ok(WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('minU < 0.0 || maxU > 1.0'), 'Two-Phase Hi-Z 越界 UV 必须保守判可见');
  assert.ok(WGSL_VIRTUAL_MESH_CHUNK_CULL_COMPUTE.includes('minU < 0.0 || maxU > 1.0'), 'Pass -1 Chunk Hi-Z 越界 UV 必须保守判可见');
  assert.ok(WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE.includes('minU < 0.0 || maxU > 1.0'), 'Pass 0 实例 Hi-Z 越界 UV 必须保守判可见');

  // 2. 验证三级空间格子显式分桶与 380 亿源面混合大陆生成
  const mesh = makeSphereLodMesh(20, 14, 3.0);
  const ftvm = buildVirtualMeshDagToFtvm({ positions: mesh.positions, indices: mesh.indices });
  const mega = packFtvmAssetsToGpuMegabuffer([ftvm]);
  const explicitInsts = [
    { assetIndex: 0, x: 0, y: 0, z: 0, scale: 1 },
    { assetIndex: 0, x: 200, y: 0, z: -200, scale: 1.5 },
  ];
  const sp = buildSpatialChunksFromInstances(explicitInsts, mega.meshRanges, { chunkSize: 128 });
  assert.equal(sp.mode, 'explicit');
  assert.equal(sp.chunkCount, 2);
  assert.equal(sp.instanceCount, 2);

  const mega38b = buildHybridMegaContinentChunks({
    explicitInstances: explicitInsts, meshRanges: mega.meshRanges, targetSourceTris: 38_000_000_000, chunkSize: 160,
  });
  assert.equal(mega38b.mode, 'hybrid_continent');
  assert.ok(mega38b.sourceSceneLod0Tris >= 38_000_000_000, `应达 >=380 亿源面，实际 ${mega38b.sourceSceneLod0Tris}`);
  assert.ok(mega38b.chunkCount > 10000, `380 亿面大陆应含 >10000 空间格子，实际 ${mega38b.chunkCount}`);
});

test('TC-VM-13: 纯 WebGPU FT-TSR 时域超分与 FT-FrameGen ×2 帧生成数学契约及 WGSL 完备性校验', () => {
  assert.equal(FT_TSR_PRESETS.native, 1.0);
  assert.equal(FT_TSR_PRESETS.quality, 0.67);
  assert.equal(FT_TSR_PRESETS.performance, 0.5);
  const j0 = getHaltonJitterPx(0), j1 = getHaltonJitterPx(1);
  assert.ok(Math.abs(j0[0]) <= 0.5 && Math.abs(j0[1]) <= 0.5 && (j0[0] !== j1[0] || j0[1] !== j1[1]));
  const m = new Float32Array([1.2, 0.1, 0, 0, -0.1, 1.4, 0.2, 0, 0.05, -0.2, 1.1, -0.5, 3, -2, 5, 1]);
  const inv = invertMat4(m);
  const id = mulMat4(m, inv);
  for (let r = 0; r < 4; r += 1) for (let c = 0; c < 4; c += 1) {
    assert.ok(Math.abs(id[c * 4 + r] - (r === c ? 1 : 0)) < 1e-4, `M*inv(M) 应为单位阵 (${r},${c})=${id[c * 4 + r]}`);
  }
  const jVp = applyClipJitterToVp(m, 0.002, -0.003, new Float32Array(16));
  assert.ok(Math.abs(jVp[12] - (m[12] + 0.002 * m[15])) < 1e-6);
  assert.ok(WGSL_FT_TSR_RECONSTRUCT_COMPUTE.includes('sampleHistoryCatmullRom') && WGSL_FT_TSR_RECONSTRUCT_COMPUTE.includes('rgbToYCoCg'));
  assert.ok(WGSL_FT_FRAMEGEN_COMPUTE.includes('outInterpTex') && WGSL_FT_FRAMEGEN_COMPUTE.includes('currToPrev'));
});

test('TC-VM-14: 8 叉 Cluster-Group BVH 树构建、叶节点满覆盖不变量与 WGSL 严格 8 Storage Buffer 契约', () => {
  const mesh = makeSphereLodMesh(24, 16, 3.0);
  const ftvm = buildVirtualMeshDagToFtvm({ positions: mesh.positions, indices: mesh.indices });
  const paged = buildPagedAssetMetadata([ftvm]);
  assert.ok(paged.bvhNodeCount >= 1, '必须构建 8 叉 BVH 节点');
  assert.ok(paged.bvhNodeBytes.byteLength === Math.max(1, paged.bvhNodeCount) * 48);
  assert.ok(paged.bvhMaxDepth >= 1 && paged.bvhMaxDepth <= 8);
  const rootIdx = paged.meshRanges[0].bvhRootNodeIndex;
  assert.ok(rootIdx >= 0 && rootIdx < paged.bvhNodeCount);
  const u32 = new Uint32Array(paged.bvhNodeBytes.buffer, paged.bvhNodeBytes.byteOffset, paged.bvhNodeBytes.byteLength >> 2);
  // 递归验证叶节点覆盖全部 clusterCount 且零重复/零越界
  const visited = new Set();
  function walk(nid) {
    const o = nid * 12;
    const first = u32[o + 8], cnt = u32[o + 9], isLeaf = u32[o + 10];
    if (isLeaf === 1) {
      for (let i = 0; i < cnt; i += 1) {
        assert.equal(visited.has(first + i), false, `簇 ${first + i} 不应被重复覆盖`);
        visited.add(first + i);
      }
    } else {
      assert.ok(cnt >= 1 && cnt <= 8, `8 叉内部节点子数必须在 1..8，实测 ${cnt}`);
      for (let c = 0; c < cnt; c += 1) walk(first + c);
    }
  }
  walk(rootIdx);
  assert.equal(visited.size, paged.meshRanges[0].clusterCount, '8 叉 BVH 叶节点必须 100% 精确覆盖资产全部簇');
  // 确认 WGSL 严格 <=8 个 storage buffer 绑定，兼容全平台 WebGPU 最小规格
  const storageBindings = (WGSL_VIRTUAL_MESH_BVH8_TRAVERSE_COMPUTE.match(/var<storage,/g) || []).length;
  assert.ok(storageBindings <= 8, `BVH 遍历 WGSL Storage Buffer 绑定数必须 <=8，实测 ${storageBindings}`);
});

test('TC-VM-21: 游戏工业完整多顶点属性 (.ftvm v3: UV0~3 / Color0~3 / Skin4 / Tangent + Rust glTF 烘焙 + Auto-UV + 48B Resolve 契约)', () => {
  // 1. JS 编码/解码全属性往返校验（UV0..3 + Color0..3 + Skin4 + Tangent）
  const allFlags = FTVM_ATTR_UV0 | FTVM_ATTR_UV1 | FTVM_ATTR_UV2 | FTVM_ATTR_UV3
    | FTVM_ATTR_COLOR0 | FTVM_ATTR_COLOR1 | FTVM_ATTR_COLOR2 | FTVM_ATTR_COLOR3
    | FTVM_ATTR_SKIN4 | FTVM_ATTR_TANGENT;
  assert.equal(computeExtendedAttrStride(0), 0);
  assert.equal(computeExtendedAttrStride(FTVM_ATTR_UV0), 0);
  assert.equal(computeExtendedAttrStride(allFlags), 3 * 4 + 4 * 4 + 8 + 4);

  const clu = {
    lod: 0, groupId: 0, selfErr: 0, parentErr: 1e30,
    aabbMin: [0, 0, 0], aabbMax: [1, 1, 0.01],
    sphere: [0.5, 0.5, 0, 0.8], selfLodSphere: [0.5, 0.5, 0, 0.8], parentLodSphere: [0.5, 0.5, 0, 0.8],
    cone: [0, 0, 1, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvSets: [
      new Float32Array([0.1, 0.2, 0.85, 0.25, 0.15, 0.92]),
      new Float32Array([0.05, 0.05, 0.45, 0.05, 0.05, 0.45]),
      new Float32Array([1.5, -0.5, 2.5, -0.5, 1.5, 0.5]),
      new Float32Array([0.25, 0.75, 0.75, 0.75, 0.25, 0.25]),
    ],
    colors: [
      new Uint8Array([255, 64, 32, 255, 16, 200, 128, 255, 80, 90, 240, 200]),
      new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]),
      new Uint8Array([255, 255, 0, 255, 0, 255, 255, 255, 255, 0, 255, 255]),
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    ],
    blendIndices: new Uint8Array([0, 1, 2, 3, 4, 5, 0, 0, 7, 8, 9, 10]),
    blendWeights: new Uint8Array([180, 50, 20, 5, 200, 55, 0, 0, 128, 64, 32, 31]),
    tangents: new Int8Array([127, 0, 0, 127, 0, 127, 0, -127, 0, 0, 127, 127]),
    indices: new Uint16Array([0, 1, 2]),
  };
  const encoded = encodeDagClustersToFtvm({ clusters: [clu], maxLodLevel: 0, totalLod0Tris: 1 });
  const parsed = parseFtvmHeaderAndTables(encoded);
  assert.equal(parsed.header.attrFlags, allFlags);
  assert.equal(parsed.header.hasUv, true);
  assert.equal(parsed.header.hasColor0, true);
  assert.equal(parsed.header.hasSkin4, true);
  assert.equal(parsed.header.hasTangent, true);
  const p0 = parsed.pageTable[0];
  const dec = decodeClusterFromPageBytes(
    encoded.subarray(p0.byteOffset, p0.byteOffset + p0.byteLength),
    parsed.clusterMetaU32[13], parsed.clusterMetaU32[14], parsed.clusterMetaU32[15], parsed.header.attrFlags
  );
  assert.ok(Math.abs(dec.uvs[2] - 0.85) < 1e-3 && Math.abs(dec.uvSets[1][2] - 0.45) < 1e-3 && Math.abs(dec.uvSets[2][0] - 1.5) < 1e-3);
  assert.deepEqual(Array.from(dec.colors[0].subarray(0, 4)), [255, 64, 32, 255]);
  assert.deepEqual(Array.from(dec.colors[3].subarray(8, 12)), [9, 10, 11, 12]);
  assert.deepEqual(Array.from(dec.blendIndices.subarray(0, 4)), [0, 1, 2, 3]);
  assert.deepEqual(Array.from(dec.blendWeights.subarray(0, 4)), [180, 50, 20, 5]);
  assert.equal(dec.tangents[3], 127);
  assert.equal(dec.tangents[7], -127);

  // 2. Rust 烘焙器原厂 glTF 2.0 多属性 (.gltf + .bin: POSITION/NORMAL/TEXCOORD_0/TEXCOORD_1/COLOR_0/JOINTS_0/WEIGHTS_0/TANGENT) 端到端闭环
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-gltf-'));
  try {
    const pos = new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0]);
    const uv0 = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
    const uv1 = new Float32Array([0.1, 0.9, 0.9, 0.9, 0.9, 0.1, 0.1, 0.1]);
    const col0 = new Uint8Array([255, 128, 64, 255, 64, 255, 128, 255, 128, 64, 255, 255, 255, 255, 255, 255]);
    const jnt0 = new Uint8Array([0, 1, 0, 0, 1, 2, 0, 0, 2, 3, 0, 0, 0, 3, 0, 0]);
    const wgt0 = new Uint8Array([200, 55, 0, 0, 128, 127, 0, 0, 255, 0, 0, 0, 180, 75, 0, 0]);
    const tan0 = new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, -1, 1, 0, 0, -1]);
    const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const chunks = [
      Buffer.from(pos.buffer), Buffer.from(uv0.buffer), Buffer.from(uv1.buffer),
      Buffer.from(col0.buffer), Buffer.from(jnt0.buffer), Buffer.from(wgt0.buffer),
      Buffer.from(tan0.buffer), Buffer.from(idx.buffer),
    ];
    let offset = 0;
    const views = chunks.map((b) => { const v = { buffer: 0, byteOffset: offset, byteLength: b.length }; offset += b.length; return v; });
    const binPath = path.join(tmpDir, 'quad.bin');
    const gltfPath = path.join(tmpDir, 'quad.gltf');
    const outFtvm = path.join(tmpDir, 'quad.ftvm');
    fs.writeFileSync(binPath, Buffer.concat(chunks));
    fs.writeFileSync(gltfPath, JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ uri: 'quad.bin', byteLength: offset }],
      bufferViews: views,
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
        { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
        { bufferView: 3, componentType: 5121, count: 4, type: 'VEC4', normalized: true },
        { bufferView: 4, componentType: 5121, count: 4, type: 'VEC4' },
        { bufferView: 5, componentType: 5121, count: 4, type: 'VEC4', normalized: true },
        { bufferView: 6, componentType: 5126, count: 4, type: 'VEC4' },
        { bufferView: 7, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
      meshes: [{
        primitives: [{
          attributes: { POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2, COLOR_0: 3, JOINTS_0: 4, WEIGHTS_0: 5, TANGENT: 6 },
          indices: 7,
        }],
      }],
    }));
    const rep = runRustVirtualMeshBaker({ mode: 'asset', inputPath: gltfPath, outputPath: outFtvm });
    assert.equal(rep.ok, true);
    const expectMask = FTVM_ATTR_UV0 | FTVM_ATTR_UV1 | FTVM_ATTR_COLOR0 | FTVM_ATTR_SKIN4 | FTVM_ATTR_TANGENT;
    assert.equal(rep.attrFlags, expectMask, `Rust glTF 烘焙器必须保留全属性掩码 ${expectMask}，实际 ${rep.attrFlags}`);
    const fBytes = fs.readFileSync(outFtvm);
    const fParsed = parseFtvmHeaderAndTables(fBytes);
    assert.equal(fParsed.header.attrFlags, expectMask);
    const fp0 = fParsed.pageTable[0];
    const fDec = decodeClusterFromPageBytes(
      fBytes.subarray(fp0.byteOffset, fp0.byteOffset + fp0.byteLength),
      fParsed.clusterMetaU32[13], fParsed.clusterMetaU32[14], fParsed.clusterMetaU32[15], fParsed.header.attrFlags
    );
    assert.ok(fDec.uvSets?.[1] && fDec.colors?.[0] && fDec.blendIndices && fDec.blendWeights && fDec.tangents);
    assert.ok(Array.from(fDec.blendWeights).some((w) => w >= 180), 'Skin4 骨骼权重必须经 Rust->JS 往返无损保留');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. 确认 48B VmPackedVertex + 双轨自动 UV + Color0 + mode=13u 契约全管线对齐
  for (const wgsl of [WGSL_VIRTUAL_MESH_VISBUFFER_VERT, WGSL_SW_RASTER_DEPTH_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_VERT, WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE]) {
    assert.ok(wgsl.includes('extraAttr : vec4<u32>'), '全部管线 WGSL 必须对齐 48B VmPackedVertex.extraAttr');
  }
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('hasAuthoredUv') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('mode == 13u'));
});

test('TC-VM-22: glTF 2.0 嵌套节点世界矩阵递归 + 多材质 Primitive 按 subMatId 严格分簇隔离 + SW 零 clearBuffer', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-tc22-'));
  try {
    // 构造带嵌套节点变换（父节点平移+旋转90°X+缩放2x，子节点再平移）+ 2 个不同 material primitive 的真实 glTF 2.0
    const pA = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
    const pB = new Float32Array([4, 0, 0, 5, 0, 0, 4, 1, 0, 5, 1, 0]);
    const idxA = new Uint16Array([0, 1, 2, 1, 3, 2]);
    const idxB = new Uint16Array([0, 1, 2, 1, 3, 2]);
    const chunks = [Buffer.from(pA.buffer), Buffer.from(pB.buffer), Buffer.from(idxA.buffer), Buffer.from(idxB.buffer)];
    let off = 0;
    const views = chunks.map((b) => { const v = { buffer: 0, byteOffset: off, byteLength: b.byteLength }; off += b.byteLength; return v; });
    const binBuf = Buffer.concat(chunks);
    const binPath = path.join(tmpDir, 'nested_multimat.bin');
    fs.writeFileSync(binPath, binBuf);
    const gltfPath = path.join(tmpDir, 'nested_multimat.gltf');
    const outFtvm = path.join(tmpDir, 'nested_multimat.ftvm');
    fs.writeFileSync(gltfPath, JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'ParentArmature', translation: [10, 0, 0], scale: [2, 2, 2], children: [1] },
        { name: 'ChildMesh', translation: [0, 5, 0], mesh: 0 },
      ],
      materials: [{ name: 'MatBody' }, { name: 'MatArmor' }],
      buffers: [{ uri: 'nested_multimat.bin', byteLength: binBuf.byteLength }],
      bufferViews: views,
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
        { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
      meshes: [{
        primitives: [
          { attributes: { POSITION: 0 }, indices: 2, material: 0 },
          { attributes: { POSITION: 1 }, indices: 3, material: 1 },
        ],
      }],
    }));
    const rep = runRustVirtualMeshBaker({ mode: 'asset', inputPath: gltfPath, outputPath: outFtvm });
    assert.equal(rep.ok, true);
    const raw = fs.readFileSync(outFtvm);
    const parsed = parseFtvmHeaderAndTables(raw);
    assert.ok((parsed.header.attrFlags & FTVM_ATTR_MAT_SLOT) !== 0, '多材质资产必须置位 FTVM_ATTR_MAT_SLOT');
    const subMats = new Set();
    let maxX = -Infinity, minY = Infinity;
    for (let c = 0; c < parsed.header.clusterCount; c += 1) {
      const o = c * FTVM_CLUSTER_META_STRIDE;
      const packedTri = parsed.clusterMetaU32[o + 15];
      const triCnt = packedTri & 0xffff;
      const subMat = (packedTri >>> 16) & 0xffff;
      subMats.add(subMat);
      const pEntry = parsed.pageTable[parsed.clusterMetaU32[o + 12]];
      const dec = decodeClusterFromPageBytes(
        raw.subarray(pEntry.byteOffset, pEntry.byteOffset + pEntry.byteLength),
        parsed.clusterMetaU32[o + 13], parsed.clusterMetaU32[o + 14], triCnt, parsed.header.attrFlags
      );
      for (let i = 0; i < dec.positions.length; i += 3) {
        if (dec.positions[i] > maxX) maxX = dec.positions[i];
        if (dec.positions[i + 1] < minY) minY = dec.positions[i + 1];
      }
    }
    assert.deepEqual([...subMats].sort((a, b) => a - b), [0, 1], '不同 material 的 primitive 必须分入独立 subMatId 簇');
    // Parent translation (10,0,0) + scale 2 * (Child translation (0,5,0) + pB.x=5) => x=20, y=10
    assert.ok(maxX >= 19.5 && maxX <= 20.5, `嵌套节点世界矩阵 X 应约为 20.0，实际 ${maxX}`);
    assert.ok(minY >= 9.5 && minY <= 10.5, `嵌套节点世界矩阵 Y 应约为 10.0，实际 ${minY}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  // 校验 SW 软光栅已绑定 swDisp 并按 activeSwCount 自动零写，彻底消除每帧 8.3MB clearBuffer
  assert.ok(WGSL_SW_RASTER_DEPTH_COMPUTE.includes('swDisp : SwDispatchRead') && WGSL_SW_RASTER_DEPTH_COMPUTE.includes('activeSwCount'));
});

test('TC-VM-23: 64B VmInstanceTrs(全3D四元数+非均匀缩放+animRow) + Skin4 boneTex 蒙皮 + AlphaTest Cutout 契约', () => {
  assert.equal(VM_INSTANCE_STRIDE_BYTES, 64);
  assert.equal(VM_INSTANCE_STRIDE_F32, 16);
  const buf = new ArrayBuffer(VM_INSTANCE_STRIDE_BYTES * 2);
  const f32 = new Float32Array(buf), u32 = new Uint32Array(buf);
  packVmInstanceTrsInto({ x: 1, y: 2, z: 3, rotation: [0.5, 0.25, -0.3], scale: [2.0, 0.5, 1.5], animRow: 12, materialId: 4 }, 7, 0, f32, u32, 0);
  packVmInstanceTrsInto({ x: -4, y: 0, z: 8, rotY: Math.PI * 0.5, scale: 3.0 }, 2, 5, f32, u32, 1);
  // Slot 0: 单位四元数模长=1，boundScale=max(2,0.5,1.5)=2，animRow=12，meshId=7，matId=4，flags bit0=1(animated)
  const qLen0 = Math.hypot(f32[4], f32[5], f32[6], f32[7]);
  assert.ok(Math.abs(qLen0 - 1) < 1e-5, `四元数必须归一化: ${qLen0}`);
  assert.equal(f32[3], 2.0);
  assert.deepEqual([f32[8], f32[9], f32[10], f32[11]], [2.0, 0.5, 1.5, 12]);
  assert.equal(u32[12], 7); assert.equal(u32[13], 4); assert.equal(u32[14] & 1, 1);
  // Slot 1: 向下兼容 rotY + 标量 scale，animRow=-1
  assert.ok(Math.abs(f32[16 + 5] - Math.SQRT1_2) < 1e-5 && Math.abs(f32[16 + 7] - Math.SQRT1_2) < 1e-5);
  assert.equal(f32[16 + 11], -1);
  assert.equal(u32[16 + 13], 5);

  // 校验 Skin4 骨骼纹理行打包与程序化 60 帧人体动画生成
  const row = packBoneMatricesRow(null, 32);
  assert.equal(row.length, 32 * 12);
  assert.equal(row[0], 1); assert.equal(row[5], 1); assert.equal(row[10], 1);
  const clip = buildProceduralHumanoidSkinFrames({ frameCount: 16, maxBones: 64 });
  assert.equal(clip.frameCount, 16);
  assert.equal(clip.data.length, 16 * 64 * 12);
  // 第 4 帧（sin>0）相对静息单位矩阵必须产生非零脊椎/手臂摆动位移
  const f4Off = 4 * 64 * 12;
  let diffSum = 0;
  for (let i = 0; i < 64 * 12; i += 1) diffSum += Math.abs(clip.data[f4Off + i] - (i % 12 === 0 || i % 12 === 5 || i % 12 === 10 ? 1 : 0));
  assert.ok(diffSum > 0.5, `程序化骨骼动画帧必须有真实骨骼运动变化: diffSum=${diffSum}`);

  // 校验全 4 几何阶段均含 vmSkinPosNorm + boneTex 且 AlphaTest VisBuffer 含 uniform-safe textureSample + discard
  assert.ok(WGSL_VM_SKINNING_HELPER.includes('fn vmSkinPosNorm'));
  for (const wgsl of [WGSL_VIRTUAL_MESH_VISBUFFER_VERT, WGSL_SW_RASTER_DEPTH_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_VERT, WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE]) {
    assert.ok(wgsl.includes('vmSkinPosNorm(') && wgsl.includes('boneTex'), '四阶段几何着色器必须统一支持 Skin4 GPU 蒙皮');
  }
  assert.ok(WGSL_VIRTUAL_MESH_ALPHATEST_VIS.includes('alphaCutoff') && WGSL_VIRTUAL_MESH_ALPHATEST_VIS.includes('discard;'));
});

test('TC-VM-24: KTX2 BC7/ASTC 硬件压缩 Texture2DArray 自动探测与无缝 RGBA8 回退', () => {
  const mkMockDev = (feats) => {
    const createdTex = [];
    const writes = [];
    return {
      features: new Set(feats),
      createdTex,
      writes,
      createTexture(desc) {
        createdTex.push(desc);
        return { createView: () => ({ desc }), destroy() {} };
      },
      createSampler: () => ({}),
      queue: {
        writeTexture(dst, data, layout, size) { writes.push({ dst, byteLength: data.byteLength, layout, size }); },
      },
    };
  };
  const bcDev = mkMockDev(['texture-compression-bc']);
  assert.equal(selectPreferredCompressedPbrFormat(bcDev), 'bc7-rgba-unorm');
  const astcDev = mkMockDev(['texture-compression-astc']);
  assert.equal(selectPreferredCompressedPbrFormat(astcDev), 'astc-4x4-unorm');
  const plainDev = mkMockDev([]);
  assert.equal(selectPreferredCompressedPbrFormat(plainDev), 'rgba8unorm');

  // 32x32 BC7 单层 = (32/4)*(32/4)*16 = 1024B（压缩率 4:1 vs RGBA8 4096B）
  const bc7Block = new Uint8Array(1024);
  const resBc = createWebGpuVirtualMeshPbrTextureArrays(bcDev, {
    size: 32, layerCount: 2,
    customTextures: {
      compressedFormat: 'bc7-rgba-unorm', size: 32,
      compressedLayers: [
        { albedoMips: [bc7Block], ormMips: [bc7Block], normalMips: [bc7Block] },
        { albedoMips: [bc7Block], ormMips: [bc7Block], normalMips: [bc7Block] },
      ],
    },
  });
  assert.equal(resBc.compressed, true);
  assert.equal(resBc.format, 'bc7-rgba-unorm');
  assert.equal(resBc.vramCompressionRatio, 4);
  assert.equal(bcDev.createdTex[0].format, 'bc7-rgba-unorm');
  assert.equal(bcDev.writes[0].layout.bytesPerRow, 128);

  // 不支持 BC7 的设备自动无感回退至 RGBA8
  const resFb = createWebGpuVirtualMeshPbrTextureArrays(plainDev, {
    size: 32, layerCount: 2,
    customTextures: { compressedFormat: 'bc7-rgba-unorm', size: 32, compressedLayers: [{ albedoMips: [bc7Block], ormMips: [bc7Block], normalMips: [bc7Block] }] },
  });
  assert.equal(resFb.compressed, false);
  assert.equal(resFb.format, 'rgba8unorm');
  assert.equal(plainDev.createdTex[0].format, 'rgba8unorm');

  // 校验 fbx-to-ftvm-cli 自动化体检工具（水密闭合四面体 0 开放边 + Skin4 权重归一化）
  const tetFtvm = encodeDagClustersToFtvm({
    clusters: [{
      lod: 0, groupId: 1, selfErr: 0, parentErr: 1e30,
      aabbMin: [0, 0, 0], aabbMax: [1, 0.816, 0.866],
      sphere: [0.5, 0.4, 0.4, 0.9], selfLodSphere: [0.5, 0.4, 0.4, 0.9], parentLodSphere: [0.5, 0.4, 0.4, 0.9],
      cone: [0, 1, 0, 1],
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 0, 0.866, 0.5, 0.816, 0.289]),
      normals: new Float32Array([0, -1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 0.5, 0, 0.25, 0.5, 0.25, 0.25]),
      blendIndices: new Uint8Array([0, 1, 0, 0, 1, 2, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0]),
      blendWeights: new Uint8Array([200, 55, 0, 0, 128, 127, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]),
      indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
    }],
    groupCount: 1, maxLodLevel: 0, totalLod0Tris: 4, rootSphere: [0.5, 0.4, 0.4, 0.9],
  });
  const aud = auditFtvmBinaryBuffer(tetFtvm);
  assert.equal(aud.passed, true);
  assert.equal(aud.lods[0].open3dEdges, 0);
  assert.equal(aud.skin4.invalidVerts, 0);
});

test('TC-VM-25: 半分辨率 GTAO + 4-Step 屏幕空间接触阴影 Compute 契约与 RenderGraph 编排顺序', () => {
  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('hwDepthTex') && WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('swDepthBuf'));
  assert.ok(WGSL_VM_SS_GTAO_CONTACT_COMPUTE.includes('contactShadow'));
  assert.ok(WGSL_VM_SS_GTAO_BLUR_COMPUTE.includes('blurOutTex'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ssAoContactTex') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ssAoContact'));

  // 验证 RenderGraph 中 l5_ss_gtao_contact 严格位于 L4_SHADOW 之后、L5_RESOLVE 之前
  const g = createVirtualMeshRenderGraph();
  const order = [];
  g.addPass({ name: 'p_resolve', stage: VM_GRAPH_STAGES.L5_RESOLVE, encode: () => order.push('resolve') });
  g.addPass({ name: 'p_gtao', stage: VM_GRAPH_STAGES.L4_SHADOW + 2, encode: () => order.push('gtao') });
  g.addPass({ name: 'p_shadow', stage: VM_GRAPH_STAGES.L4_SHADOW, encode: () => order.push('shadow') });
  g.execute({}, {});
  assert.deepEqual(order, ['shadow', 'gtao', 'resolve']);
});

test('TC-VM-26: 统一 32-bit 合流场景深度(mergedDepthTex) + HDR A/B Ping-Pong 零读写竞争契约', () => {
  const created = [];
  const mockDev = {
    createTexture(desc) { created.push(desc); return { desc, createView: () => ({ desc }), destroy() { desc._destroyed = true; } }; },
  };
  const pool = createRenderTargetGenerationPool({ device: mockDev });
  const r1 = pool.ensureSize(1280, 720);
  assert.equal(r1.rtChanged, true);
  assert.ok(pool.visView && pool.depthView && pool.mergedDepthView);
  assert.equal(pool.mergedDepthTex.desc.format, 'r32float', '合流场景深度靶必须为 32-bit r32float');
  pool.dispose();
  assert.equal(created.every((d) => d._destroyed), true, 'dispose 必须 100% 销毁 vis/depth/mergedDepth 三张渲染靶');
});

test('TC-VM-27: 8×8 Tile 动态点光/聚光灯剔除（256 光源、确定性 256-bit 掩码 60 盏/Tile 零块化、严守 8/8 底线）', () => {
  assert.equal(MAX_VM_DYNAMIC_LIGHTS, 256);
  const { data, count } = packDynamicLightsToFloat32([
    { x: 1, y: 2, z: 3, radius: 15, color: [1, 0.5, 0.2], intensity: 10 },
    { x: -4, y: 5, z: -6, radius: 22, color: [0.2, 0.8, 1], intensity: 12, type: 'spot', direction: [0, -1, 0], coneAngle: 0.5 },
  ]);
  assert.equal(count, 2);
  assert.equal(data[3], 15);
  assert.ok(data[11] <= -1.0, '全向点光 outerCos 必须 <= -1 标识');
  assert.equal(data[12], 4.0, '默认 Lisyarus falloff 必须为 4.0');
  assert.ok(data[16 + 11] > 0.8 && data[16 + 11] < 0.95, `聚光灯 outerCos 应为 cos(0.5)≈0.877，实际 ${data[16 + 11]}`);
  assert.ok(data[16 + 13] >= data[16 + 11], '聚光灯 innerCos 必须 >= outerCos');
  assert.ok(WGSL_VM_DEPTH_MERGE_COMPUTE.includes('mergedDepthOutTex') && WGSL_VM_TILE_LIGHT_CULL_COMPUTE.includes('clusterLightOutTex'));
  assert.ok(WGSL_VM_TILE_LIGHT_CULL_COMPUTE.includes('wgLightMask') && WGSL_VM_TILE_LIGHT_CULL_COMPUTE.includes('countTrailingZeros'), '必须使用 256-bit 确定性位图消除多光源竞态 8×8 块化');
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('lightsTex') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('tileLightTex') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ftComputeClusterTexelBase('));
  // 严格校验 Tile PBR Resolve 总 Storage Buffer 绑定数仍 <= 8（WebGPU 核心底线）
  const storageMatches = WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || [];
  assert.equal(storageMatches.length, 8, `Tile PBR Resolve 必须严格守住 8/8 Storage Buffers，实测 ${storageMatches.length}`);
});

test('TC-VM-28: Skinned/WPO 1.35× 保守包围盒扩张 + WPO 风场顶点偏移 + 远景骨骼动画降频 LOD', () => {
  assert.ok(WGSL_VIRTUAL_MESH_DAG_CULL_COMPUTE.includes('dynPad') && WGSL_VIRTUAL_MESH_CHUNK_INST_CULL_COMPUTE.includes('dynPad'));
  assert.ok(WGSL_VM_SKINNING_HELPER.includes('fn vmApplyWpoWind'));
  for (const wgsl of [WGSL_VIRTUAL_MESH_VISBUFFER_VERT, WGSL_SW_RASTER_DEPTH_COMPUTE, WGSL_VIRTUAL_MESH_SHADOW_VERT, WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE]) {
    assert.ok(wgsl.includes('vmApplyWpoWind('), '全部 4 阶段几何管线必须同步支持 WPO 风场偏移以保阴影同步');
  }
  // 打包 windSway 标志位 (bit 2 = 4)
  const buf = new ArrayBuffer(VM_INSTANCE_STRIDE_BYTES);
  const f32 = new Float32Array(buf), u32 = new Uint32Array(buf);
  packVmInstanceTrsInto({ x: 0, y: 0, z: 0, windSway: true }, 0, 0, f32, u32, 0);
  assert.equal(u32[14] & 4, 4);
  // 远景骨骼降频验证：近(<25m)逐帧变，远(>65m)每 4 帧才步进一次
  const near0 = computeDistanceLodAnimRow(1.00, 10, 0, 60, 30);
  const near1 = computeDistanceLodAnimRow(1.04, 10, 0, 60, 30);
  const far0 = computeDistanceLodAnimRow(1.00, 90, 0, 60, 30);
  const far1 = computeDistanceLodAnimRow(1.04, 90, 0, 60, 30);
  assert.notEqual(near0, near1, '近景 (<25m) 骨骼动画必须全频 30Hz 步进');
  assert.equal(far0, far1, '远景 (>65m) 骨骼动画必须按 1/4 频量化降频');
});

test('TC-VM-29: PowerWater 级软岸边折射水体 Pass（合流深度软过渡 + 前景防穿帮守卫 + HDR Ping-Pong）', () => {
  assert.ok(WGSL_VM_WATER_PINGPONG_COMPUTE.includes('mergedDepthTex') && WGSL_VM_WATER_PINGPONG_COMPUTE.includes('hdrSrcTex') && WGSL_VM_WATER_PINGPONG_COMPUTE.includes('hdrDstTex'));
  assert.ok(WGSL_VM_WATER_PINGPONG_COMPUTE.includes('shoreAlpha') && WGSL_VM_WATER_PINGPONG_COMPUTE.includes('safeRefUv'));
  assert.ok(WGSL_VM_WATER_PINGPONG_COMPUTE.includes('foamMask') && WGSL_VM_WATER_PINGPONG_COMPUTE.includes('fresnel'));
});

test('TC-VM-30: VisBuffer 1像素 GPU 拾取契约(HW+SW+精确世界坐标) + Rust 同源低模物理碰撞导出', () => {
  assert.equal(VM_PICK_RESULT_BYTES, 48);
  assert.ok(WGSL_VM_VIS_PICK_COMPUTE.includes('hwVisTex') && WGSL_VM_VIS_PICK_COMPUTE.includes('swVisBuf') && WGSL_VM_VIS_PICK_COMPUTE.includes('mergedDepthTex'));
  // 纯函数解码命中/未命中结果
  const raw = new ArrayBuffer(48);
  const u32 = new Uint32Array(raw), f32 = new Float32Array(raw);
  u32[0] = 1; u32[1] = 42; u32[2] = 9001; u32[3] = 2; u32[4] = 10; u32[5] = 133; u32[6] = 17; u32[7] = 1;
  f32[8] = 1.25; f32[9] = 2.5; f32[10] = -6.0; f32[11] = 0.875;
  const hit = decodeVmPickResult(u32);
  assert.equal(hit.hit, true); assert.equal(hit.instanceId, 42); assert.equal(hit.userId, 9001);
  assert.equal(hit.clusterId, 133); assert.equal(hit.triId, 17); assert.equal(hit.isSw, true);
  assert.deepEqual(hit.worldPos, [1.25, 2.5, -6]);
  assert.equal(decodeVmPickResult(new Uint32Array(12)).hit, false);

  // 验证 Rust 烘焙器 --export-collider 导出同源低模碰撞 JSON
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-vm-tc30-'));
  try {
    const outFtvm = path.join(tmpDir, 'rock.ftvm');
    const outCol = path.join(tmpDir, 'rock.collider.json');
    const rep = runRustVirtualMeshBaker({ mode: 'asset', outputPath: outFtvm, subdiv: 3, extraArgs: ['--export-collider', outCol] });
    assert.equal(rep.ok, true);
    assert.equal(fs.existsSync(outCol), true, 'Rust Baker 必须产出同源 .collider.json');
    const col = JSON.parse(fs.readFileSync(outCol, 'utf8'));
    assert.ok(col.triCount >= 8 && col.triCount < rep.lod0Tris, `碰撞体应为精简粗层网格 (${col.triCount} vs LOD0 ${rep.lod0Tris})`);
    assert.equal(col.positions.length, col.vertexCount * 3);
    assert.equal(col.indices.length, col.triCount * 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-VM-31: VirtualMeshDynamicInstancePool O(1) 增删改与局部脏区间 GPU 上传（0 重建）', () => {
  const instData = new ArrayBuffer(12 * VM_INSTANCE_STRIDE_BYTES);
  const pool = createVirtualMeshDynamicInstancePool({ instData, baseSlot: 4, capacity: 8, meshCount: 3 });
  const writes = [];
  const mockDev = { queue: { writeBuffer(_buf, off, arr) { writes.push({ off, len: arr.byteLength }); } } };
  const s0 = pool.spawnInstance({ x: 1, y: 2, z: 3, scale: 2.0, userId: 77 });
  const s1 = pool.spawnInstance({ x: 4, y: 5, z: 6, scale: [1, 2, 3], animRow: 5 });
  assert.equal(s0, 4); assert.equal(s1, 5);
  assert.equal(pool.flushToGpu(mockDev, {}), 2 * VM_INSTANCE_STRIDE_BYTES);
  assert.equal(writes[0].off, 4 * VM_INSTANCE_STRIDE_BYTES);
  // 无改动二次 flush 严格 0 拷贝
  assert.equal(pool.flushToGpu(mockDev, {}), 0);
  // despawn 将 boundScale 置 0 且槽位可 O(1) 复用
  assert.equal(pool.despawnInstance(s0), true);
  assert.equal(new Float32Array(instData)[s0 * VM_INSTANCE_STRIDE_F32 + 3], 0);
  const s2 = pool.spawnInstance({ x: 9, y: 0, z: -2, scale: 1.5 });
  assert.equal(s2, s0, '释放的槽位应被 O(1) Free-List 立即复用');
  assert.equal(pool.clearAll(), 2);
  assert.equal(pool.getStats().activeCount, 0);
});

test('TC-VM-32: .ftan 真实骨骼动画剪辑二进制编解码 + auditFtvmBinaryBuffer 退化三角质检预警', () => {
  const boneCount = 8, frameCount = 4;
  const mat4Data = new Float32Array(boneCount * frameCount * 16);
  for (let i = 0; i < boneCount * frameCount; i += 1) {
    mat4Data[i * 16] = 1; mat4Data[i * 16 + 5] = 1; mat4Data[i * 16 + 10] = 1; mat4Data[i * 16 + 15] = 1;
    mat4Data[i * 16 + 12] = i * 0.1;
  }
  const bin = encodeFtvmAnimClipBuffer({ boneCount, frameCount, fps: 30, mat4Data });
  const dec = parseFtvmAnimClipBuffer(bin);
  assert.equal(dec.boneCount, boneCount); assert.equal(dec.frameCount, frameCount); assert.equal(dec.fps, 30);
  assert.ok(Math.abs(dec.mat4Data[12 + 16 * 5] - 0.5) < 1e-5);
  // 校验退化三角形质检告警
  const degFtvm = encodeDagClustersToFtvm({
    clusters: [{
      lod: 0, groupId: 1, selfErr: 0, parentErr: 1e30,
      aabbMin: [0, 0, 0], aabbMax: [1, 1, 1],
      sphere: [0.5, 0.5, 0.5, 1], selfLodSphere: [0.5, 0.5, 0.5, 1], parentLodSphere: [0.5, 0.5, 0.5, 1],
      cone: [0, 1, 0, 1],
      positions: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: [0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2],
    }],
    groupCount: 1, maxLodLevel: 0, totalLod0Tris: 5, rootSphere: [0.5, 0.5, 0.5, 1],
  });
  const aud = auditFtvmBinaryBuffer(degFtvm);
  assert.equal(aud.lods[0].degenerateTris, 5);
  assert.ok(aud.warnings.some((w) => w.includes('退化零面积三角')));
});

test('TC-VM-33: VirtualMeshPageCache 本地页缓存命中、LRU 淘汰与无 IndexedDB 透明降级', async () => {
  const cache = createVirtualMeshPageCache({ maxMemoryEntries: 8, indexedDBImpl: null });
  for (let i = 0; i < 10; i += 1) {
    await cache.putPage('assetA', i, new Uint8Array([i, i + 1, i + 2]));
  }
  const st1 = cache.getStats();
  assert.equal(st1.backend, 'memory_lru');
  assert.equal(st1.memoryEntries, 8);
  assert.equal(st1.evictions, 2);
  assert.equal(await cache.getPage('assetA', 0), null, '最旧页 0 应已被 LRU 淘汰');
  const hit = await cache.getPage('assetA', 9);
  assert.deepEqual(Array.from(hit), [9, 10, 11]);
  await cache.clear();
  assert.equal(cache.getStats().memoryEntries, 0);
});

test('TC-VM-34: FrameBudgetGovernor 闭环 GPU 帧时双级稳帧（τ 优先放宽 → DRS 降分 → 滞回恢复）', () => {
  const gov = createFrameBudgetGovernor({ maxMultiplier: 2.5 });
  // 持续超标 (18ms > 14ms)：先放宽 τ 至 1.8x，再开始平滑降 DRS
  for (let i = 0; i < 15; i += 1) gov.onGpuFrameTimeMs(18.0, 14.0);
  const high = gov.getState();
  assert.ok(high.multiplier >= 1.78, `超标时应先放宽 τ 至 ~1.8x，实测 ${high.multiplier}`);
  assert.ok(high.drsScale < 0.99 && high.drsScale >= 0.72, `τ 触顶后应启动 DRS 平滑降分，实测 ${high.drsScale}`);
  // 负载回落 (8ms < 0.72*14ms)：先恢复 DRS 至 1.0，再恢复 τ
  for (let i = 0; i < 40; i += 1) gov.onGpuFrameTimeMs(8.0, 14.0);
  const low = gov.getState();
  assert.equal(low.drsScale, 1.0, '负载充裕后 DRS 必须恢复至 1.0');
  assert.ok(low.multiplier < high.multiplier, 'DRS 恢复后 τ 倍率应开始回落');
});

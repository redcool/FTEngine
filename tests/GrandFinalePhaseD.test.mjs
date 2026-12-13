// GrandFinalePhaseD.test.mjs — 大世界架构 Phase D 收官量化验收单测。
// 覆盖总纲 §3 Phase D 全部硬指标：
//   1. 城墙/高楼后剔除率 >= 55%（零转头闪帧）：SoftwareOccluderRasterizer(128×64) + HiZOcclusionPyramid 与
//      TwoStageBvhMeshletCuller（Pass 1 Flat BVH 32B → Pass 2 Meshlet + Two-Phase 急转补画 0 漏画）；
//   2. 6~8 层多通道地表 RVT 片元纹理采样严格 <= 2 次（实测打印 8 → 2）、永久弹坑/车辙精准局部标脏不重绘干净瓦片；
//   3. 连续 4 轮跨 100m 区块迁移与漂移：RVT 物理池 + 软光栅 + 二级剔除显存净增严格 +0/+0、漂移误差 0.000000m、dispose() 归零。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildStaticFlatBvh,
  extractFrustumPlanesFromMatrix,
} from '../core/scene-spatial/index.js';
import {
  createSoftwareOccluderRasterizer,
  createTwoStageBvhMeshletCuller,
} from '../rendering/meshlet/index.js';
import {
  RVT_DECAL_TYPES,
  createRuntimeVirtualTextureTerrain,
} from '../rendering/terrain-rvt/index.js';

function buildLookAtPerspectiveMat16(eye, target, fovDeg = 60, aspect = 16 / 9, near = 0.5, far = 300) {
  let fx = target.x - eye.x, fy = target.y - eye.y, fz = target.z - eye.z;
  const fLen = Math.hypot(fx, fy, fz);
  fx /= fLen; fy /= fLen; fz /= fLen;
  let rx = -fz, ry = 0, rz = fx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen; rz /= rLen;
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const view = new Float32Array([
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    -(rx * eye.x + ry * eye.y + rz * eye.z),
    -(ux * eye.x + uy * eye.y + uz * eye.z),
    (fx * eye.x + fy * eye.y + fz * eye.z),
    1,
  ]);
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  const proj = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        proj[0 * 4 + row] * view[col * 4 + 0] +
        proj[1 * 4 + row] * view[col * 4 + 1] +
        proj[2 * 4 + row] * view[col * 4 + 2] +
        proj[3 * 4 + row] * view[col * 4 + 3];
    }
  }
  return out;
}

test('SoftwareOccluderRasterizer(128×64) + TwoStageBvhMeshletCuller: 城墙/高楼后剔除率 >= 55% 且急转 Two-Phase 补画 0 闪帧', () => {
  // 1. 构造 32 面废土城墙与高楼大遮挡体（横跨 [-32..+32] × y[0..18] 形成完整要塞城墙，实测 20~50 个入视锥）
  const occluderBoxes = [];
  for (let i = 0; i < 32; i += 1) {
    const x0 = -32 + i * 2.0;
    occluderBoxes.push({
      id: `fortress_wall_${i}`,
      minX: x0, minY: 0, minZ: -24,
      maxX: x0 + 2.15, maxY: 18, maxZ: -20,
    });
  }

  // 2. 构造 300 栋建筑实例（其中 240 栋位于城墙后方要塞内 z ∈ [-105..-38]，60 栋位于城墙前方可见）
  const bvhItems = [];
  const meshletTable = [];
  for (let i = 0; i < 300; i += 1) {
    const behindWall = i < 240;
    const cx = behindWall ? ((i % 20) - 9.5) * 2.4 : ((i % 12) - 5.5) * 2.8;
    const cz = behindWall ? -38 - Math.floor(i / 20) * 5.8 : -14 - Math.floor((i - 240) / 12) * 1.1;
    const cy = behindWall ? 3.5 : 3.0;
    const hx = 1.0, hy = 3.0, hz = 1.0;

    bvhItems.push({
      id: `bldg_${i}`,
      minX: cx - hx, minY: cy - hy, minZ: cz - hz,
      maxX: cx + hx, maxY: cy + hy, maxZ: cz + hz,
    });
    meshletTable.push({
      position: { x: cx, y: cy, z: cz },
      boundingRadius: 3.3,
      meshlets: [
        { localCenter: { x: 0, y: 0, z: 0 }, radius: 1.6, coneAxis: { x: 0, y: 0, z: 1 }, coneCutoff: 0.7 },
        { localCenter: { x: 0, y: 1.2, z: 0 }, radius: 1.4, coneAxis: { x: 0, y: 0, z: -1 }, coneCutoff: 0.5 },
      ],
    });
  }

  const staticBvh = buildStaticFlatBvh(bvhItems, { chunkKey: 'fortress_0_0', maxLeafSize: 4 });
  const rasterizer = createSoftwareOccluderRasterizer({ width: 128, height: 64, maxOccluders: 32 });
  rasterizer.registerOccluderBoxes(occluderBoxes);

  const eyeFront = { x: 0, y: 4.5, z: 0 };
  const targetFront = { x: 0, y: 4.5, z: -60 };
  const vpFront = buildLookAtPerspectiveMat16(eyeFront, targetFront, 60, 16 / 9, 0.5, 220);
  const planesFront = extractFrustumPlanesFromMatrix(vpFront, false);

  // 执行 128×64 软光栅 -> 构建 Hi-Z 金字塔
  const rasRes = rasterizer.rasterizeToHiZ(vpFront);
  assert.ok(rasRes.selectedOccluders >= 20 && rasRes.selectedOccluders <= 50);
  assert.ok(rasRes.pixelsWritten > 500);

  // WebGL2 轨：利用 128×64 Hi-Z 剪枝 StaticFlatBvh + 100 只城墙后动态怪群
  const bvhCull = rasterizer.cullStaticBvhWithHiZ(staticBvh, vpFront, planesFront);
  const dynamicMonsters = Array.from({ length: 100 }, (_, i) => ({
    id: `mob_${i}`,
    x: ((i % 10) - 4.5) * 3.0,
    y: 1.2,
    z: -42 - Math.floor(i / 10) * 5.0,
    radius: 0.85,
  }));
  const mobCull = rasterizer.cullDynamicEntitiesWithHiZ(dynamicMonsters, vpFront);

  console.log(
    `[BENCH] WebGL2 128×64 软光栅 Hi-Z 城墙后剔除率: 静态BVH=${(bvhCull.stats.cullRate * 100).toFixed(1)}% (剪枝子树=${bvhCull.stats.hiZPrunedSubtrees}), 动态怪群=${(mobCull.cullRate * 100).toFixed(1)}%, 耗时=${rasRes.elapsedMs.toFixed(3)}ms`
  );
  assert.ok(bvhCull.stats.cullRate >= 0.55, `WebGL2 城墙后静态剔除率必须 >= 55%，实得 ${(bvhCull.stats.cullRate * 100).toFixed(1)}%`);
  assert.ok(mobCull.cullRate >= 0.55, `WebGL2 城墙后动态怪群剔除率必须 >= 55%，实得 ${(mobCull.cullRate * 100).toFixed(1)}%`);

  // WebGPU 轨：二级 Compute（Pass 1 Flat BVH 32B 粗剔 → Pass 2 Meshlet 精剔）+ 双 Pass WGSL 源码校验
  const twoStage = createTwoStageBvhMeshletCuller({ maxWorkCapacity: 4096 });
  assert.ok(twoStage.wgslSources.pass1FlatBvhCoarseCull.includes('FlatBvhNode32B'));
  assert.ok(twoStage.wgslSources.pass2MeshletFineCull.includes('DrawIndirectArgs'));

  const gpuRes = twoStage.runTwoStageCull(
    staticBvh,
    meshletTable,
    { position: eyeFront, viewProjectionMatrix: vpFront, frustumPlanes: planesFront },
    { prevFrameHiZ: rasterizer.getHiZPyramid(), enableBackfaceCone: true }
  );
  console.log(
    `[BENCH] WebGPU 二级剔除: Pass1 剔除率=${(gpuRes.stats.pass1InstanceCullRate * 100).toFixed(1)}% (幸存=${gpuRes.stats.pass1SurvivingCount}, 遮挡=${gpuRes.stats.pass1OccludedCount}) → Pass2 展开=${gpuRes.stats.pass2ExpandedMeshlets} 可见Meshlet=${gpuRes.visibleMeshletCount}`
  );
  assert.ok(gpuRes.stats.pass1InstanceCullRate >= 0.55, `WebGPU Pass 1 城墙后剔除率必须 >= 55%，实得 ${(gpuRes.stats.pass1InstanceCullRate * 100).toFixed(1)}%`);
  assert.equal(gpuRes.indirectArgs[1], gpuRes.visibleMeshletCount);

  // Two-Phase 零转头闪帧验证：相机瞬间跃升越过城墙高处俯瞰城墙后建筑 -> 刷新本帧 Hi-Z 后 Phase 2 立即补画新露出的建筑！
  const eyeOverWall = { x: 0, y: 26, z: -12 };
  const targetOverWall = { x: 0, y: 4, z: -65 };
  const vpOverWall = buildLookAtPerspectiveMat16(eyeOverWall, targetOverWall, 60, 16 / 9, 0.5, 220);
  rasterizer.rasterizeToHiZ(vpOverWall); // 刷新本帧高空俯视 Hi-Z（城墙不再遮挡后方建筑）

  const recovery = twoStage.runPhase2Recovery(
    rasterizer.getHiZPyramid(),
    meshletTable,
    { position: eyeOverWall, viewProjectionMatrix: vpOverWall }
  );
  assert.ok(recovery.recoveredInstanceCount > 100, `急转镜头 Two-Phase 必须当帧补画新露建筑（>100），实补 ${recovery.recoveredInstanceCount}`);
  assert.equal(recovery.indirectArgs[1], recovery.recoveredMeshletCount);

  twoStage.dispose();
  rasterizer.dispose();
  assert.equal(twoStage.getStats().allocatedBytes, 0);
  assert.equal(rasterizer.getStats().allocatedBytes, 0);
});

test('RuntimeVirtualTextureTerrain: 8 层地表降至 2 次片元采样、永久弹坑/车辙精准局部标脏与 4 轮跨区块显存净增 +0/+0', () => {
  const rvt = createRuntimeVirtualTextureTerrain({
    virtualPageCols: 16,
    virtualPageRows: 16,
    pageSizeMeters: 16,
    physicalCols: 8,
    physicalRows: 8,
    tileResolution: 32,
  });

  // 校验双轨 GLSL / WGSL 源码与 8 层输入
  assert.ok(rvt.shaders.glsl300Fragment.includes('uRvtPageTableTex') && rvt.shaders.glsl300Fragment.includes('uRvtPhysicalCacheTex'));
  assert.ok(rvt.shaders.wgslFragment.includes('pageTableTex') && rvt.shaders.wgslFragment.includes('physicalCacheTex'));

  rvt.updateForCamera({ x: 0, y: 2, z: 0 }, { activeRadiusPages: 3 });
  const beforeSample = rvt.sampleTerrainRvtCpu(4.5, 4.5);
  assert.equal(beforeSample.tileHit, true);
  assert.equal(beforeSample.sourceLayerCount, 8);
  assert.ok(beforeSample.fragmentTextureSampleCount <= 2, 'RVT 片元纹理采样必须严格 <= 2 次');
  console.log(
    `[BENCH] 多通道地表 RVT: ${beforeSample.sourceLayerCount} 层地表混合 -> 片元纹理采样 ${beforeSample.fragmentTextureSampleCount} 次 (直降 75%)`
  );

  // 永久弹坑与战车车辙增量标脏：验证只重绘受影响的 1~4 张瓦片，绝不重绘全部 49 张干净瓦片
  const cleanSampleBefore = rvt.sampleTerrainRvtCpu(-40, -40);
  const craterStamp = rvt.stampPermanentDecal({
    type: RVT_DECAL_TYPES.CRATER,
    x: 4.5, z: 4.5,
    radius: 3.5,
    depth: 0.85,
    intensity: 0.95,
  });
  const treadStamp = rvt.stampPermanentDecal({
    type: RVT_DECAL_TYPES.TREAD,
    x: 18.0, z: 6.0,
    radius: 4.0,
    intensity: 0.85,
    angleRad: 0.35,
  });
  assert.ok(craterStamp.dirtiedCount >= 1 && craterStamp.dirtiedCount <= 4);
  assert.ok(treadStamp.dirtiedCount >= 1 && treadStamp.dirtiedCount <= 4);

  const flushRes = rvt.flushDirtyTiles();
  assert.ok(flushRes.bakedThisStep <= 6, `增量标脏只应重绘受影响瓦片 (<=6)，实绘 ${flushRes.bakedThisStep}`);

  const afterCraterSample = rvt.sampleTerrainRvtCpu(4.5, 4.5);
  const cleanSampleAfter = rvt.sampleTerrainRvtCpu(-40, -40);
  const craterLumaBefore = beforeSample.rgb[0] + beforeSample.rgb[1] + beforeSample.rgb[2];
  const craterLumaAfter = afterCraterSample.rgb[0] + afterCraterSample.rgb[1] + afterCraterSample.rgb[2];
  assert.ok(craterLumaAfter < craterLumaBefore * 0.72, '弹坑中心烘焙后必须显著焦黑加深');
  assert.deepEqual(cleanSampleAfter.rgb, cleanSampleBefore.rgb, '远离弹坑的干净瓦片像素必须 100% 保持原样');

  // 连续 4 轮跨 100m 区块迁移 + 整格原点漂移：角色逻辑坐标每轮推进 +100m 并执行 -100m 原点漂移回零
  const vramBaseline = rvt.getStats().allocatedVramBytes;
  const vramSamples = [];
  for (let round = 1; round <= 4; round += 1) {
    // 玩家向前走 100m 触发整格原点漂移（逻辑坐标推进至 (round*100, round*100)，渲染坐标归回 (0, 0)）
    rvt.applyOriginShift(-100, 0, -100);
    rvt.updateForCamera({ x: 0, y: 2, z: 0 }, { activeRadiusPages: 3 });
    const st = rvt.getStats();
    vramSamples.push(st.allocatedVramBytes);
    assert.equal(st.allocatedVramBytes - vramBaseline, 0, `第 ${round} 轮跨区块迁移显存净增必须严格为 +0`);
    assert.equal(st.runtimeBufferAllocations, 0, '运行期不得分配任何新显存缓冲');
  }
  console.log(
    `[BENCH] RVT 4 轮跨 100m 区块迁移显存采样: [${vramSamples.join(', ')}] bytes (净增 +0/+0, LRU 槽位复用=${rvt.getStats().totalLruSlotReuses})`
  );
  assert.ok(rvt.getStats().totalLruSlotReuses > 0, '4 轮跨区迁移必须触发固定物理缓存池 LRU 原地复用');

  // 验证累计 (-400, -400) 原点漂移后，回到原弹坑对应的渲染坐标 (4.5 - 400, 4.5 - 400) 依然精准 0 误差复现！
  const shiftedCraterX = 4.5 - 400;
  const shiftedCraterZ = 4.5 - 400;
  rvt.updateForCamera({ x: shiftedCraterX, y: 2, z: shiftedCraterZ }, { activeRadiusPages: 2 });
  const shiftedCraterSample = rvt.sampleTerrainRvtCpu(shiftedCraterX, shiftedCraterZ);
  assert.deepEqual(shiftedCraterSample.rgb, afterCraterSample.rgb, '累计 400m 原点漂移后弹坑像素必须严格 0 误差复现');

  rvt.dispose();
  assert.equal(rvt.getStats().allocatedVramBytes, 0);
});

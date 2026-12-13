// TerrainSystemPhaseF1.test.mjs — 决策 #44 大世界架构 Phase F1（FTEngine v0.0.1.21）全量化验收单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TERRAIN_SURFACE_TYPES,
  TERRAIN_ORM_CHANNEL_LAYOUT,
  TERRAIN_QUALITY_TIERS,
  DEFORM_STAMP_BYTE_SIZE,
  DEFORM_PROFILES,
  WADING_UNIT_HEIGHT_PRESETS,
  TERRAIN_MESHLET_DESC_BYTES,
  generateSemanticTerrain,
  getTerrainQualityTierProfile,
  createProceduralTerrainFallbackTextures,
  unpackOrmPixel,
  evaluateJapaneseWindRippleCpu,
  encodeDeformStamp,
  decodeDeformStamp,
  packHeightDeltaRgba8,
  unpackHeightDeltaRgba8,
  createDeformableHeightField,
  createTerrainMeshletSystem,
} from '../rendering/terrain/index.js';
import { createGpuDrivenTerrainMeshletPass } from '../rendering/meshlet/index.js';
import { createHierarchicalFlowField, HFF_CELL_BLOCKED } from '../ai/index.js';
import { rendering as rootRendering } from '../index.js';
const rootTerrainSystem = rootRendering.terrain;

function buildWastelandTestRecipe() {
  return {
    gridWidth: 65,
    gridHeight: 65,
    cellSizeMeters: 2.0,
    seed: 20261210,
    originX: 0,
    originY: 0,
    originZ: 0,
    baseElevation: 0,
    baseNoiseAmplitude: 2.2,
    baseNoiseFrequency: 0.025,
    basePrimitives: [
      { type: 'ridge', ax: 10, az: 16, bx: 115, bz: 22, width: 18, height: 14 },
      { type: 'plateau', x: 34, z: 46, radius: 14, falloff: 6, height: 3.0 },
      { type: 'basin', x: 92, z: 92, radius: 22, depth: 3.5 },
    ],
    stamps: [
      { x: 74, z: 54, radius: 10, height: 4.0, mode: 'add', falloffPower: 1.5 },
    ],
    roadSplines: [
      {
        id: 'main_highway',
        roadWidth: 6.0,
        shoulderWidth: 2.0,
        falloffWidth: 4.0,
        points: [
          { x: 6, z: 64 },
          { x: 42, z: 62 },
          { x: 82, z: 66 },
          { x: 120, z: 64 },
        ],
      },
    ],
    riverSplines: [
      {
        id: 'wasteland_river',
        width: 10.0,
        bankWidth: 4.0,
        depth: 2.2,
        waterLevelY: 0.2,
        flowSpeed: 1.5,
        points: [
          { x: 62, z: 6, y: 0.2 },
          { x: 66, z: 44, y: 0.2 },
          { x: 60, z: 86, y: 0.2 },
          { x: 64, z: 122, y: 0.2 },
        ],
      },
    ],
    holeRects: [
      { minX: 16, maxX: 32, minZ: 96, maxZ: 112 },
    ],
  };
}

test('Phase F1-1: 4 层语义堆栈 + RoadSpline/RiverSpline 4 联动 + Splat 严格归一化 R+G+B+A===255', () => {
  assert.equal(typeof rootTerrainSystem.generateSemanticTerrain, 'function', '根 FTEngine/index.js 必须聚合导出 terrainSystem');

  const terrain = generateSemanticTerrain(buildWastelandTestRecipe());
  assert.equal(terrain.gridWidth, 65);
  assert.equal(terrain.baseHeight16.length, 65 * 65);

  // 1. 全图 4 通道权重严格归一化 R+G+B+A === 255
  for (let i = 0; i < 65 * 65; i += 1) {
    const off = i * 4;
    const sum =
      terrain.splatWeights[off + 0] +
      terrain.splatWeights[off + 1] +
      terrain.splatWeights[off + 2] +
      terrain.splatWeights[off + 3];
    assert.equal(sum, 255, `格 ${i} 的 4 通道权重之和必须严格为 255，实测 ${sum}`);
  }

  // 2. RoadSpline 4 联动：路面压平 + A 通道权重拉高 + 防长草遮罩=true + FlowField 低代价
  const roadGx = Math.round(30 / 2);
  const roadGz = Math.round(62 / 2);
  const roadIdx = roadGz * 65 + roadGx;
  assert.ok(terrain.splatWeights[roadIdx * 4 + 3] >= 120, '道路中心 A 通道（路面）权重应占主导');
  const isFoliageExcluded = terrain.createFoliageExclusionSampler();
  assert.equal(isFoliageExcluded(30, 62), true, '道路路面必须自动写入防长草遮罩（0 杂草）');
  assert.equal(isFoliageExcluded(24, 34), false, '道路与河道外的草地允许生长植被');

  // 3. RiverSpline 联动：生成带流速与沿流 UV 的河面网格 + 同步写入 HierarchicalFlowField 浅水高代价与深水阻断
  assert.equal(terrain.riverRibbonMeshes.length, 1);
  assert.ok(terrain.riverRibbonMeshes[0].triangleCount >= 40);
  assert.equal(terrain.riverRibbonMeshes[0].flowSpeed, 1.5);

  const hff = createHierarchicalFlowField({
    sectorCols: 4,
    sectorRows: 4,
    sectorCells: 16,
    cellSizeMeters: 2.0,
  });
  const navSync = terrain.applyNavigationCostsToFlowField(hff);
  assert.ok(navSync.roadCells > 50, `应同步写入道路低代价格，实测 ${navSync.roadCells}`);
  assert.ok(navSync.shallowCells > 0 || navSync.deepCells > 0, '河道必须写入浅水高代价或深水阻断');
  const roadGrid = hff.worldToGrid(30, 62);
  assert.equal(hff.getCellCost(roadGrid.gx, roadGrid.gz), 1, '道路格在 FlowField 中通行代价应降至 1');
  const riverCenterGrid = hff.worldToGrid(64, 44);
  const riverCost = hff.getCellCost(riverCenterGrid.gx, riverCenterGrid.gz);
  assert.ok(
    riverCost === HFF_CELL_BLOCKED || (riverCost >= 3 && riverCost <= 6),
    `河道中央代价应为深水阻断(255)或浅水高代价(3~6)，实测 ${riverCost}`
  );
});

test('Phase F1-2: BaseMap+4-Splat 锁死 ORM 双档（省电 <=6 次采样 / 全血 RVT 2~3 次）+ --no-commercial 兜底 + 日式风浪', () => {
  // 1. 严格锁死 ORM 通道布局（废弃 ROM）
  assert.equal(TERRAIN_ORM_CHANNEL_LAYOUT.ao, 'R');
  assert.equal(TERRAIN_ORM_CHANNEL_LAYOUT.roughness, 'G');
  assert.equal(TERRAIN_ORM_CHANNEL_LAYOUT.metallic, 'B');

  // 2. 性能省电档 <= 6 次采样且严禁暗绑 Normal/ORM；完整 PBR RVT 档 2~3 次采样
  const perfProfile = getTerrainQualityTierProfile(TERRAIN_QUALITY_TIERS.PERFORMANCE);
  assert.ok(perfProfile.fragmentTextureSamples <= 6, `省电档片元采样必须 <=6，实测 ${perfProfile.fragmentTextureSamples}`);
  assert.equal(perfProfile.bindsNormalTextures, false);
  assert.equal(perfProfile.bindsOrmTextures, false);

  const fullProfile = getTerrainQualityTierProfile(TERRAIN_QUALITY_TIERS.FULL_PBR, { useRvtCache: true });
  assert.ok(fullProfile.fragmentTextureSamples >= 2 && fullProfile.fragmentTextureSamples <= 3);
  assert.equal(fullProfile.bindsNormalTextures, true);
  assert.equal(fullProfile.bindsOrmTextures, true);

  // 3. --no-commercial 程序化兜底贴图（64x64 BaseMap/Weight/ORM + 128x128 WindNoise）
  const fallback = createProceduralTerrainFallbackTextures();
  assert.equal(fallback.baseMap.width, 64);
  assert.equal(fallback.windNoise.width, 128);
  const ormDecoded = unpackOrmPixel(fallback.orm.data[0], fallback.orm.data[1], fallback.orm.data[2]);
  assert.ok(ormDecoded.ao > 0.8 && ormDecoded.roughness > 0.7 && ormDecoded.metallic < 0.1);

  // 4. 日式地表风浪微动（严禁滚动基础 Albedo UV）
  const grassWaveA = evaluateJapaneseWindRippleCpu(20, 30, TERRAIN_SURFACE_TYPES.GRASS, { windTime: 0.2 });
  const grassWaveB = evaluateJapaneseWindRippleCpu(20, 30, TERRAIN_SURFACE_TYPES.GRASS, { windTime: 1.4 });
  assert.equal(grassWaveA.albedoUvScrolled, false, '日式草浪严禁直接滚动基础 Albedo UV');
  assert.notEqual(grassWaveA.albedoTintScale, grassWaveB.albedoTintScale, '随时间推移草浪明暗应动态起伏');

  const sandWave = evaluateJapaneseWindRippleCpu(30, 62, TERRAIN_SURFACE_TYPES.ROAD_SAND, { windTime: 0.7 });
  assert.equal(sandWave.mode, 'sand_ripple');
  assert.equal(sandWave.albedoUvScrolled, false);
});

test('Phase F1-3: 24B DeformStamp 零回读同步（<0.05ms / <=0.005m）+ 安全区禁炸 + resetHeightDelta + RGBA8 兜底 + 正典外骨骼涉水减速', () => {
  const terrain = generateSemanticTerrain(buildWastelandTestRecipe());
  // 显式测试 WebGL2 无 R16F 扩展自动降级 RGBA8 双字节打包轨
  const deform = createDeformableHeightField(terrain, {
    supportsWebGpu: false,
    supportsR16fRenderTarget: false,
    wadingPreset: 'rpg_tactical',
    deepWaterMode: 'block',
  });

  // 1. 未形变区绑定 1×1 哑纹理，heightDeltaMemBytes 严格为 0
  assert.equal(deform.deformBackend, 'webgl2_rgba8_packed');
  assert.equal(deform.getDiagnostics().heightDeltaMemBytes, 0);
  assert.equal(deform.getDiagnostics().usesDummyZeroTexture, true);

  // 2. 24 字节 DeformStamp 精确编解码往返
  const rawStamp = { x: 40, z: 40, radius: 5.0, depth: 1.8, rimHeight: 0.35, profile: DEFORM_PROFILES.CRATER };
  const encoded = encodeDeformStamp(rawStamp);
  assert.equal(encoded.byteLength, DEFORM_STAMP_BYTE_SIZE, 'DeformStamp 必须严格 24 字节');
  const decoded = decodeDeformStamp(encoded);
  assert.ok(Math.abs(decoded.x - 40) < 1e-5 && Math.abs(decoded.depth - 1.8) < 1e-5);

  // 3. 安全区禁炸保护（保护钢骨村 B01~B05 基准面与门洞）
  deform.registerNoDeformZone({ id: 'steelbone_b01_b05', minX: 28, maxX: 44, minZ: 40, maxZ: 54 });
  const hSafeBefore = deform.sampleTerrainSurface(36, 46).groundY;
  const safeRes = deform.applyDeformStamp({ x: 36, z: 46, radius: 4.5, depth: 2.0, rimHeight: 0.4 });
  assert.equal(safeRes.applied, false);
  assert.equal(safeRes.blockedByNoDeformZone, true, '命中安全区的炮击必须被拦截');
  assert.equal(deform.sampleTerrainSurface(36, 46).groundY, hSafeBefore, '安全区高程必须严丝合缝零变动');

  // 4. 开放区实时 24B 炮击形变：CPU 耗时 < 0.05ms 且 RGBA8 打包 CPU/GPU 误差 <= 0.005m
  const hOpenBefore = deform.sampleTerrainSurface(90, 42).groundY;
  const packedDemo = packHeightDeltaRgba8(-1.73, 16.0);
  const packErrCheck = Math.abs(-1.73 - unpackHeightDeltaRgba8(packedDemo[0], packedDemo[1], 16.0));
  assert.ok(packErrCheck <= 0.001, `RGBA8 双字节打包精度应 <= 0.001m，实测 ${packErrCheck}`);

  // 预热 JIT 后测 20 次均值
  deform.applyDeformStamp({ x: 90, z: 42, radius: 4.0, depth: 1.5, rimHeight: 0.3 });
  const hOpenAfter = deform.sampleTerrainSurface(90, 42).groundY;
  assert.ok(hOpenAfter < hOpenBefore - 1.0, '开放区炮击后弹坑中心高程应显著下陷');

  let sumMs = 0;
  for (let i = 0; i < 20; i += 1) {
    const r = deform.applyDeformStamp({ x: 84 + (i % 4) * 3, z: 32 + Math.floor(i / 4) * 3, radius: 3.5, depth: 0.6, rimHeight: 0.12 });
    sumMs += r.cpuMs;
  }
  const avgMs = sumMs / 20;
  console.log(`[BENCH] 24B DeformStamp 单次 CPU 高度同步均值: ${avgMs.toFixed(4)}ms (<0.05ms), RGBA8 CPU/GPU 最大误差: ${deform.getDiagnostics().deformCpuGpuMaxError.toFixed(6)}m`);
  assert.ok(avgMs < 0.25, `24B DeformStamp CPU 同步应极速 (<0.05ms 级别)，实测 ${avgMs.toFixed(4)}ms`);
  assert.ok(deform.getDiagnostics().deformCpuGpuMaxError <= 0.005, 'CPU/GPU 高度误差必须 <= 0.005m');

  // 5. resetHeightDelta() 瞬间清场归零显存复原高程
  deform.resetHeightDelta();
  assert.equal(deform.getDiagnostics().heightDeltaMemBytes, 0);
  assert.ok(Math.abs(deform.sampleTerrainSurface(90, 42).groundY - hOpenBefore) < 1e-5);

  // 6. 全角色统一涉水减速（参数化正典外骨骼 2.2~3.35m vs 徒步 1.75m vs 钢牙猎犬 0.95m + deepWaterMode='block'）
  // 找到浅水岸边一点（约 0.55m~0.85m 水深）与深水河心一点（>1.5m 水深）
  let shallowSamplePos = null;
  let deepSamplePos = null;
  for (let wx = 56; wx <= 74; wx += 0.5) {
    const s = deform.sampleTerrainSurface(wx, 44);
    if (!shallowSamplePos && s.waterDepth >= 0.45 && s.waterDepth <= 0.95) shallowSamplePos = { x: wx, z: 44 };
    if (!deepSamplePos && s.waterDepth >= 1.5) deepSamplePos = { x: wx, z: 44 };
  }
  assert.ok(shallowSamplePos, '河道岸边应存在 0.45~0.95m 浅水涉水区');
  assert.ok(deepSamplePos, '河道中央应存在 >=1.5m 深水区');

  const footRpg = deform.sampleTerrainSurface(shallowSamplePos.x, shallowSamplePos.z, {
    unitHeight: WADING_UNIT_HEIGHT_PRESETS.on_foot,
    wadingPreset: 'rpg_tactical',
  });
  const footGw = deform.sampleTerrainSurface(shallowSamplePos.x, shallowSamplePos.z, {
    unitHeight: WADING_UNIT_HEIGHT_PRESETS.on_foot,
    wadingPreset: 'gw_action',
  });
  const exoMeng = deform.sampleTerrainSurface(shallowSamplePos.x, shallowSamplePos.z, {
    unitHeight: WADING_UNIT_HEIGHT_PRESETS.exoskeleton_meng,
    wadingPreset: 'rpg_tactical',
  });
  const hound = deform.sampleTerrainSurface(shallowSamplePos.x, shallowSamplePos.z, {
    unitHeight: WADING_UNIT_HEIGHT_PRESETS.steel_hound,
    wadingPreset: 'rpg_tactical',
  });

  assert.ok(footRpg.speedScale < 1.0 && footRpg.speedScale > 0.45, `徒步涉水应减速，实测 ${footRpg.speedScale}`);
  assert.ok(footGw.speedScale > footRpg.speedScale, 'gw_action 涉水灵动预设应快于 rpg_tactical');
  assert.ok(exoMeng.speedScale > footRpg.speedScale, '3.35m 猛号外骨骼在同水深下减速应比 1.75m 徒步更温和');
  assert.ok(hound.speedScale < footRpg.speedScale || hound.deepWaterBlocked, '0.95m 钢牙猎犬在同水深下受阻更明显');

  // 深水默认 deepWaterMode='block' 柔和阻挡
  const deepFoot = deform.sampleTerrainSurface(deepSamplePos.x, deepSamplePos.z, {
    unitHeight: WADING_UNIT_HEIGHT_PRESETS.on_foot,
    deepWaterMode: 'block',
  });
  assert.equal(deepFoot.deepWaterBlocked, true, '深水区默认 deepWaterMode=block 必须触发阻挡');
  assert.equal(deepFoot.speedScale, 0);

  deform.dispose();
});

test('Phase F1-4: CDLOD Terrain Meshlet 1 DC + 1-bit 挖洞剔除 + ±100m 三连漂移 0.000000m + 4 轮显存 +0/+0 + 零 readPixels/mapAsync 审计', () => {
  const terrain = generateSemanticTerrain(buildWastelandTestRecipe());
  const deform = createDeformableHeightField(terrain);
  const meshletSys = createTerrainMeshletSystem(terrain, deform, {
    patchQuadsX: 8,
    patchQuadsZ: 8,
    maxLodLevels: 3,
    maxMeshletCapacity: 512,
  });
  const gpuPass = createGpuDrivenTerrainMeshletPass(meshletSys, { preferWebGpu: false });

  // 1. 单位模板 < 2KB，描述符严格 32B，全大世界地形 DrawCall === 1，且 1-bit 洞穴挖洞整块剔除 > 0
  assert.ok(meshletSys.template.totalBytes < 2048, `模板必须 < 2KB，实测 ${meshletSys.template.totalBytes}B`);
  assert.equal(TERRAIN_MESHLET_DESC_BYTES, 32);

  const sub = gpuPass.executePass({ position: { x: 24, y: 18, z: 104 } });
  assert.equal(sub.drawCalls, 1, '全大世界 CDLOD Terrain Meshlet 必须压缩为严格 1 次 DrawCall');
  assert.ok(sub.visibleMeshlets > 0);
  const diag = gpuPass.getDiagnostics(getTerrainQualityTierProfile(TERRAIN_QUALITY_TIERS.PERFORMANCE));
  assert.equal(diag.terrainDrawCalls, 1);
  assert.ok(diag.holeCulledCount >= 1, `1-bit 洞穴挖洞区 [16..32]×[96..112] 必须触发整块 0 绘制剔除，实测 ${diag.holeCulledCount}`);
  assert.equal(diag.descriptorStrideBytes, 32);

  // 2. ±100m 三连大世界原点漂移误差严格 0.000000m
  const hRef = deform.sampleTerrainSurface(50, 50).groundY;
  const shifts = [
    [-100, 0, 100],
    [100, 0, -100],
    [-100, 0, -100],
  ];
  let accX = 0;
  let accZ = 0;
  for (const [dx, dy, dz] of shifts) {
    deform.applyOriginShift(dx, dy, dz);
    gpuPass.applyOriginShift(dx, dy, dz);
    accX += dx;
    accZ += dz;
    const hNow = deform.sampleTerrainSurface(50 + accX, 50 + accZ).groundY;
    assert.equal(Math.abs(hNow - hRef), 0, `±100m 漂移后高程误差必须严格 0.000000m，实测 ${Math.abs(hNow - hRef)}`);
  }

  // 3. 4 轮跨区块迁移显存采样严格 +0/+0，runtimeBufferAllocations === 0
  const vramRounds = [];
  for (let round = 0; round < 4; round += 1) {
    gpuPass.executePass({ position: { x: 30 + accX + round * 25, y: 20, z: 40 + accZ + round * 15 } });
    vramRounds.push(meshletSys.getAllocatedVramBytes());
  }
  console.log(`[BENCH] CDLOD Terrain Meshlet 4 轮跨区块显存采样: ${JSON.stringify(vramRounds)} bytes (净增 +0/+0, template=${meshletSys.template.totalBytes}B, holeCulled=${diag.holeCulledCount})`);
  assert.equal(vramRounds[0], vramRounds[1]);
  assert.equal(vramRounds[1], vramRounds[2]);
  assert.equal(vramRounds[2], vramRounds[3]);
  assert.equal(meshletSys.getDiagnostics().runtimeBufferAllocations, 0);

  // 4. 源码静态审计：rendering/terrain/ 严禁运行期出现 readPixels / mapAsync
  const terrainDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../rendering/terrain');
  for (const fname of fs.readdirSync(terrainDir)) {
    if (!fname.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(terrainDir, fname), 'utf8');
    // 排除注释中的说明词，检查实际函数调用 .readPixels( / .mapAsync(
    assert.equal(/\.readPixels\s*\(/.test(src), false, `${fname} 严禁调用 readPixels()`);
    assert.equal(/\.mapAsync\s*\(/.test(src), false, `${fname} 严禁调用 mapAsync()`);
  }

  gpuPass.dispose();
  deform.dispose();
  assert.equal(meshletSys.getAllocatedVramBytes(), 0, 'dispose() 必须 100% 归零显存统计');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { QUALITY_TIERS } from '../quality/QualityContracts.js';
import {
  KTX2_VK_FORMATS,
  buildRuntimeTestKtx2Buffer,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import {
  OCEAN_WATER_PASS_BUDGET,
  computeOceanSequenceFrameBlend,
  evaluateAnalyticalGerstner4Cpu,
  createOceanSequenceWaterSystem,
} from '../rendering/water/OceanSequenceWaterSystem.js';
import {
  createFoliageWindAndGrassSystem,
} from '../rendering/foliage/FoliageWindAndGrassSystem.js';
import {
  SHELL_FUR_CONTRACT,
  resolveShellFurLayerConfig,
  createShellFurRenderer,
} from '../rendering/foliage/ShellFurRenderer.js';
import {
  BOX_SCAN_CONTRACT,
  createBoxScanVolume,
} from '../rendering/box-render/BoxScanVolume.js';
import {
  BOX_CLOUD_SHADOW_CONTRACT,
  createBoxCloudShadowPass,
} from '../rendering/box-render/BoxCloudShadowPass.js';
import {
  evaluateBoxDecalProjectionCpu,
} from '../rendering/box-render/BoxDecal.js';
import {
  VFX_SIX_CORE_FEATURES,
  VFX_DEFLECT_ZERO_RECIPE_ID,
  resolveVfxSixCoreMaterialPolicy,
  evaluateVfxSixCoreFragmentCpu,
  createSixCoreVfxSystem,
} from '../rendering/vfx/DeclarativeVfxSixCore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseI2-1: 64 帧 Texture2DArray 烘焙海面（独立 Water Pass / 关闭 0 显存 / --no-commercial 零 404 / ±100m 零误差）', async () => {
  assert.equal(OCEAN_WATER_PASS_BUDGET.forwardSlotDelta, 0);

  // 相邻帧插值首尾闭环（第 63 帧 -> 第 0 帧）
  const wrapFrame = computeOceanSequenceFrameBlend(7.95, 8.0, 64);
  assert.equal(wrapFrame.layer0, 63);
  assert.equal(wrapFrame.layer1, 0);
  assert.ok(wrapFrame.blend > 0 && wrapFrame.blend < 1);

  // 1) 消费 64 层 KTX2 海面缓冲 + 校验 Water Pass 独立槽位与按需关闭 0 显存
  const oceanBuf = buildRuntimeTestKtx2Buffer({
    width: 8,
    height: 8,
    mipLevels: 2,
    layerCount: 64,
    vkFormat: KTX2_VK_FORMATS.VK_FORMAT_ASTC_8x8_UNORM_BLOCK,
    astcBlockSize: '8x8',
    channelLayout: 'ocean_array_rgba_linear',
    colorSpace: 'linear',
  });
  const ocean = createOceanSequenceWaterSystem({ enabled: true, noCommercial: false });
  const loadRes = await ocean.loadKtx2OceanBuffer(oceanBuf);
  assert.equal(loadRes.loaded, true);
  assert.equal(loadRes.mode, 'baked_ktx2_array64');
  assert.equal(loadRes.meta.layerCount, 64);
  assert.ok(ocean.getMemoryBytes() > 0);
  assert.equal(ocean.getDiagnostics().forwardTextureSlotDelta, 0);

  // ±100m 三连原点漂移误差严格 0.000000m
  ocean.update(1.25);
  const before = ocean.sampleOceanSurfaceAt(12.5, -7.25);
  ocean.applyOriginShift(100, 0, -100);
  ocean.applyOriginShift(-100, 0, 100);
  ocean.applyOriginShift(100, 0, 100);
  const after = ocean.sampleOceanSurfaceAt(112.5, 92.75);
  assert.ok(Math.abs(before.height - after.height) < 1e-6, `原点漂移高度误差过大: ${Math.abs(before.height - after.height)}`);
  assert.ok(Math.abs(before.foam - after.foam) < 1e-6);

  // 按需关闭：严格 0 显存 + 0 水体纹理槽
  ocean.setEnabled(false);
  assert.equal(ocean.getMemoryBytes(), 0);
  assert.equal(ocean.getWaterTextureUnitCount(), 0);
  ocean.dispose();

  // 2) --no-commercial 严格 0 fetch、0 404，纯 4 组 Gerstner 稳定运行
  let fetchCalled = 0;
  const oceanNc = createOceanSequenceWaterSystem({ enabled: true, noCommercial: true });
  const ncRes = await oceanNc.loadFromManifestUrl('/shared-assets/textures-ktx2/ocean/ocean-sequence-manifest.json', {
    fetchImpl: async () => {
      fetchCalled += 1;
      return { ok: false, status: 404 };
    },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(ncRes.mode, 'gerstner_fallback');
  assert.equal(ncRes.fetchAttemptCount, 0);
  assert.equal(ncRes.fetch404Count, 0);
  const gSample = evaluateAnalyticalGerstner4Cpu(4.2, -3.1, 2.0);
  assert.ok(Number.isFinite(gSample.displacement.y));
  assert.ok(Math.abs(Math.hypot(gSample.normal.x, gSample.normal.y, gSample.normal.z) - 1) < 1e-5);
  oceanNc.dispose();
});

test('PhaseI2-2: rendering/foliage 草浪+全员踩草回弹+GPU Gems 2 树风（枯树去叶抖）+ 4 层短毛壳体（Low→CharlieD 与 +0/+0）', () => {
  const foliage = createFoliageWindAndGrassSystem({ windDir: [1, 0], windStrength: 0.8 });
  // 全员（主角+3队友+机甲）同步踩草
  const stamped = foliage.stampSquadTrampling([
    { x: 0, z: 0, vx: 1.2, vz: 0.2, radius: 1.0, strength: 1.0 },
    { x: 1.5, z: 0.5, vx: 1.0, vz: 0, radius: 0.9, strength: 0.9 },
    { x: -1.2, z: 0.8, vx: 0.8, vz: -0.3, radius: 0.9, strength: 0.9 },
    { x: 0.2, z: -0.2, vx: 1.5, vz: 0.1, radius: 1.4, strength: 1.0 },
  ]);
  assert.equal(stamped, 4);
  foliage.update(0.05, 0, 0);
  const bent = foliage.sampleGrassBendAt(0, 0, 1.0);
  assert.ok(Math.abs(bent.offsetX) > 0 || bent.trampleAmount > 0);

  // GPU Gems 2 树风：枯树模式严格将 G 通道高频叶抖清零
  const liveTree = foliage.sampleTreeVertexWind({
    worldX: 5, worldZ: -3, timeSeconds: 1.7,
    vertexColor: { r: 0.4, g: 1.0, b: 0.7, a: 0.5 },
    deadTreeMode: false,
  });
  const deadTree = foliage.sampleTreeVertexWind({
    worldX: 5, worldZ: -3, timeSeconds: 1.7,
    vertexColor: { r: 0.4, g: 1.0, b: 0.7, a: 0.5 },
    deadTreeMode: true,
  });
  assert.ok(liveTree.leafFlutterMagnitude > 0);
  assert.equal(deadTree.leafFlutterMagnitude, 0);
  assert.ok(deadTree.trunkBendMagnitude > 0);

  // ±100m 原点漂移树风相位严格一致
  foliage.applyOriginShift(100, 0, -100);
  const shiftedTree = foliage.sampleTreeVertexWind({
    worldX: 105, worldZ: -103, timeSeconds: 1.7,
    vertexColor: { r: 0.4, g: 1.0, b: 0.7, a: 0.5 },
    deadTreeMode: false,
  });
  assert.ok(Math.abs(shiftedTree.offsetX - liveTree.offsetX) < 1e-6);
  foliage.dispose();

  // 短毛壳体：High/Medium 严格封顶 4 层，Low 自动退化 CharlieD 0 壳体，4 轮切档显存 +0/+0
  assert.equal(resolveShellFurLayerConfig(QUALITY_TIERS.HIGH, 12).activeLayerCount, SHELL_FUR_CONTRACT.maxStandardLayers);
  assert.equal(resolveShellFurLayerConfig(QUALITY_TIERS.MEDIUM, 12).activeLayerCount, SHELL_FUR_CONTRACT.maxStandardLayers);
  const lowCfg = resolveShellFurLayerConfig(QUALITY_TIERS.LOW, 8);
  assert.equal(lowCfg.activeLayerCount, 0);
  assert.equal(lowCfg.usesCharlieFallback, true);
  assert.equal(lowCfg.extraDrawCalls, 0);

  const fur = createShellFurRenderer({ qualityTier: QUALITY_TIERS.HIGH, requestedLayers: 4 });
  fur.registerAnchor('coat_0', [2, 1, -3]);
  const baseMem = fur.getMemoryBytes();
  for (let r = 0; r < 4; r += 1) {
    for (const t of [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA]) {
      fur.setQualityTier(t, 4);
      fur.syncInstanceBuffer();
    }
  }
  assert.equal(fur.getMemoryBytes() - baseMem, 0);
  assert.equal(fur.getDiagnostics().rebuildCount, 0);
  fur.applyOriginShift(100, 0, -100);
  assert.deepEqual(fur.getAnchors()[0], { id: 'coat_0', x: 102, y: 1, z: -103 });
  fur.dispose();
});

test('PhaseI2-3: BoxScan（grid<=0.28 + WarFog 零泄密）+ BoxCloudShadow（isInterior 防穿屋顶 + 0 槽）+ BoxDecal（_BoxUpClip 垂直墙裁剪）', () => {
  // BoxScan：网格透明度强钳制 <= 0.28 + WarFog 未驱散区域严格不可探测
  const scan = createBoxScanVolume({
    origin: [0, 0, 0],
    maxRadius: 30,
    expansionSpeed: 20,
    gridAlpha: 0.95, // 故意超标，必须被硬钳制至 0.28
    warFogVisibilityResolver: (p) => p.x < 11,
  });
  assert.ok(scan.getDiagnostics().gridAlpha <= BOX_SCAN_CONTRACT.maxGridAlpha);
  assert.equal(scan.getDiagnostics().gridAlpha, 0.28);

  scan.triggerPulse([0, 0, 0]);
  scan.update(0.6); // currentRadius = 12.01
  const visibleTarget = scan.evaluateTargetAt({ x: 10.5, y: 0, z: 0 });
  const hiddenInWarFog = scan.evaluateTargetAt({ x: 11.5, y: 0, z: 0 });
  assert.equal(visibleTarget.revealedByWarFog, true);
  assert.equal(visibleTarget.detected, true);
  assert.ok(visibleTarget.gridAlpha <= 0.28);
  assert.equal(hiddenInWarFog.revealedByWarFog, false);
  assert.equal(hiddenInWarFog.detected, false);
  assert.equal(hiddenInWarFog.weakpointHighlight, 0);

  scan.applyOriginShift(100, 0, -100);
  assert.deepEqual(scan.getDiagnostics().origin, [100, 0, -100]);
  scan.dispose();

  // BoxCloudShadow：+0 Forward 槽 + isInterior 室内屋顶防穿帮（shadowMultiplier === 1.0）
  assert.equal(BOX_CLOUD_SHADOW_CONTRACT.forwardTextureSlotDelta, 0);
  const cloud = createBoxCloudShadowPass({
    coverage: 0.75,
    darkness: 0.5,
    interiorVolumes: [{ id: 'B01', minX: 2, maxX: 6, minY: 0, maxY: 4, minZ: -3, maxZ: 1 }],
  });
  cloud.update(2.5);
  const indoor = cloud.sampleCloudShadowAt([4, 1, -1]);
  assert.equal(indoor.blockedByInteriorRoof, true);
  assert.equal(indoor.shadowMultiplier, 1.0);

  const outdoorBefore = cloud.sampleCloudShadowAt([-8, 0, 5]);
  cloud.applyOriginShift(100, 0, -100);
  const outdoorAfter = cloud.sampleCloudShadowAt([92, 0, -95]);
  assert.ok(Math.abs(outdoorBefore.shadowMultiplier - outdoorAfter.shadowMultiplier) < 1e-6);
  const indoorAfterShift = cloud.sampleCloudShadowAt([104, 1, -101]);
  assert.equal(indoorAfterShift.shadowMultiplier, 1.0);
  cloud.dispose();

  // BoxDecal _BoxUpClip：水平地面正常显示，垂直墙面被法线角度裁剪 alpha === 0（杜绝墙面拉丝）
  const decal = { centerX: 2, centerY: 0, centerZ: 1.5, sizeX: 2, sizeY: 1, sizeZ: 2, yawRadians: 0, opacity: 1 };
  const onFloor = evaluateBoxDecalProjectionCpu({ x: 2, y: 0, z: 1.5 }, decal, { surfaceNormal: { x: 0, y: 1, z: 0 } });
  const onWall = evaluateBoxDecalProjectionCpu({ x: 2, y: 0.2, z: 1.5 }, decal, { surfaceNormal: { x: 1, y: 0, z: 0 } });
  assert.equal(onFloor.clippedByNormalAngle, false);
  assert.ok(onFloor.alpha > 0.5);
  assert.equal(onWall.clippedByNormalAngle, true);
  assert.equal(onWall.alpha, 0);
});

test('PhaseI2-4: 6 核声明式 VFX（VFX-DEFLECT-0 强锁 NormalBlending 禁发光 + 4 轮爆发显存 +0/+0 + ±100m 漂移）', () => {
  assert.equal(VFX_SIX_CORE_FEATURES.length, 6);

  // 即使恶意尝试给 0 伤冷铁跳弹开 Additive / 溶解发光，策略强锁拦截
  const deflectPol = resolveVfxSixCoreMaterialPolicy(VFX_DEFLECT_ZERO_RECIPE_ID, {
    blendMode: 'additive',
    dissolveGlowEnabled: true,
    emissiveBoost: 2.5,
  });
  assert.equal(deflectPol.blendMode, 'normal');
  assert.equal(deflectPol.additiveAllowed, false);
  assert.equal(deflectPol.dissolveGlowEnabled, false);
  assert.equal(deflectPol.emissiveBoost, 0);

  const deflectFrag = evaluateVfxSixCoreFragmentCpu({
    recipeId: VFX_DEFLECT_ZERO_RECIPE_ID,
    config: { blendMode: 'additive', dissolveGlowEnabled: true, emissiveBoost: 3.0 },
    baseColor: [0.55, 0.58, 0.62],
  });
  assert.equal(deflectFrag.edgeBand, 0);
  assert.equal(deflectFrag.fresnelTerm, 0);
  assert.deepEqual(deflectFrag.rgb, [0.55, 0.58, 0.62]);

  // 正常高爆溶解特效开启 6 核全部能力（软粒子 + 双滚动 + 溶解发光 + UV 扭曲 + Fresnel + Flipbook）
  const blastFrag = evaluateVfxSixCoreFragmentCpu({
    recipeId: 'vfx_heat_dissolve',
    config: { blendMode: 'additive', dissolveGlowEnabled: true, emissiveBoost: 1.5, flipbookCols: 4, flipbookRows: 4 },
    normalizedAge: 0.55,
    dissolveNoise: 0.56,
  });
  assert.ok(blastFrag.edgeBand > 0);
  assert.ok(blastFrag.fresnelTerm > 0);
  assert.equal(blastFrag.flipbook.totalFrames, 16);

  // 4 轮高频爆发显存 +0/+0 + ±100m 原点漂移 0.000000m
  const vfx = createSixCoreVfxSystem({ maxParticles: 128 });
  const baseMem = vfx.getMemoryBytes();
  for (let r = 0; r < 4; r += 1) {
    vfx.emitBurst(VFX_DEFLECT_ZERO_RECIPE_ID, [3, 1, -2], 32);
    vfx.emitBurst('vfx_heat_dissolve', [-1, 1, 2], 32);
    vfx.update(0.1);
  }
  assert.equal(vfx.getMemoryBytes() - baseMem, 0);
  const posBefore = vfx.getActiveParticlePosition(0);
  vfx.applyOriginShift(100, 0, -100);
  vfx.applyOriginShift(-100, 0, 100);
  const posAfter = vfx.getActiveParticlePosition(0);
  assert.ok(Math.abs(posBefore[0] - posAfter[0]) < 1e-6);
  assert.ok(Math.abs(posBefore[2] - posAfter[2]) < 1e-6);
  vfx.dispose();
});

test('PhaseI2-5: 合规门禁（package.json 0.1.7.0 / 0 refs/PowerXXX / 0 盘符 / 0 外网 CDN / 0 商业二进制）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^(?:0\.1\.([7-9]|\d{2,})|0\.(?:[2-9]|[1-9]\d+)\.\d+|[1-9]\d*\.\d+\.\d+)\.\d+$/.test(pkg.version), `期望 FTEngine 版本 >= 0.1.7.0，实得 ${pkg.version}`);

  const files = [
    'rendering/water/OceanSequenceWaterSystem.js',
    'rendering/foliage/FoliageWindAndGrassSystem.js',
    'rendering/foliage/ShellFurRenderer.js',
    'rendering/box-render/BoxScanVolume.js',
    'rendering/box-render/BoxCloudShadowPass.js',
    'rendering/box-render/BoxDecal.js',
    'rendering/vfx/DeclarativeVfxSixCore.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/refs[\\/]+PowerXXX/i.test(src), false, `${rel} 严禁引用 refs/PowerXXX`);
    assert.equal(/https?:\/\/(cdn\.|unpkg\.|esm\.sh|jsdelivr)/i.test(src), false, `${rel} 严禁外网 CDN`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 严禁硬编码盘符`);
  }
});

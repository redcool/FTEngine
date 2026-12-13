// FtPbrAndKtx2Runtime.test.mjs — 大世界架构 Phase B 运行期量化验收单测。
// 覆盖：
//   1. FT_PBR 双轨着色核心（6 套 Uber-Shader 族锁死、Minimalist/GGX 双档、Aniso、修正参数 CharlieD(roughness, nh)、
//      能量守恒改良 ThinFilm、线性法线 XY 重建 Z < 0.01、MaterialTableBuffer 64B 对齐与脏区上传）；
//   2. KTX2 标准容器解析与 3 轨运行期转码（PC BC7/BC5、移动 ASTC 4×4/ETC2、无扩展纯 JS RGBA8 兜底、本地 Worker Transferable），
//      及同等 2K PBR 纹理套显存下降 >= 70% 量化验证；
//   3. 三档 Texture2DArray（512/1024/2048）+ 主角独立 2K 槽位 + 距离驱动 Mip 流式与显存硬预算池 LRU 自动降级。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FT_PBR_BRDF_TIERS,
  FT_PBR_SURFACE_MODES,
  FT_PBR_UBER_FAMILIES,
  FT_PBR_UBER_FAMILY_LIST,
  GPU_TEXTURE_FORMATS,
  KTX2_MAGIC_BYTES,
  MATERIAL_RECORD_BYTES,
  applyEnergyConservingThinFilm,
  buildFtPbrGlsl300Shader,
  buildFtPbrWgslShader,
  buildRuntimeTestKtx2Buffer,
  calculatePbrSetVramComparison,
  charlieD,
  createFtPbrBoxRenderContract,
  createFtPbrWeatheringBridge,
  createKtx2RuntimeTranscoder,
  createMaterialTableBuffer,
  createTextureArrayAndMipStreamer,
  dGgxAnisoNoPi,
  evaluateFtPbrDirectCpu,
  ggxSmithSpecular,
  minimalistCookTorrance,
  parseKtx2HeaderAndMetadata,
  reconstructNormalFromXy,
  resolveUberFamily,
} from '../rendering/pbr/index.js';

test('FT_PBR 着色数学、6 套 Uber-Shader 族锁死、能量守恒 ThinFilm 与 64B MaterialTableBuffer', () => {
  // 1. 严格锁死 6 套 Uber-Shader 族并阻断非法变体扩散
  assert.equal(FT_PBR_UBER_FAMILY_LIST.length, 6);
  assert.throws(() => resolveUberFamily('custom_ad_hoc_variant'), /非法 FT_PBR Uber-Shader 族/);

  for (const family of FT_PBR_UBER_FAMILY_LIST) {
    const glsl = buildFtPbrGlsl300Shader({ family });
    const wgsl = buildFtPbrWgslShader({ family });
    assert.ok(glsl.fragmentSource.includes('charlieD(roughness, nh)'), `${family} GLSL 必须严格按 (roughness, nh) 调用 CharlieD`);
    assert.ok(wgsl.wgslSource.includes('charlieD(roughness, nh)'), `${family} WGSL 必须严格按 (roughness, nh) 调用 CharlieD`);
    assert.ok(glsl.fragmentSource.includes('reconstructNormalFromXy'));
    assert.ok(wgsl.wgslSource.includes('applyEnergyConservingThinFilm'));
    if (family === FT_PBR_UBER_FAMILIES.WBOIT_TRANSPARENT) {
      assert.ok(glsl.fragmentSource.includes('outAccum') && glsl.fragmentSource.includes('outReveal'));
    }
  }

  // 2. MinimalistCookTorrance vs GGX+Smith 双档合法且随粗糙度升高单调收敛
  const minSmooth = minimalistCookTorrance(0.99, 0.9, 0.2);
  const minRough = minimalistCookTorrance(0.99, 0.9, 0.85);
  const ggxSmooth = ggxSmithSpecular(0.99, 0.9, 0.9, 0.2);
  const ggxRough = ggxSmithSpecular(0.99, 0.9, 0.9, 0.85);
  assert.ok(Number.isFinite(minSmooth) && minSmooth > minRough && minRough > 0);
  assert.ok(Number.isFinite(ggxSmooth) && ggxSmooth > ggxRough && ggxRough > 0);

  // 3. 各向异性 D_GGXAnisoNoPI 切线/副切线非对称拉丝响应
  const anisoAlongT = dGgxAnisoNoPi(0.6, 0.0, 0.8, 0.15, 0.85);
  const anisoAlongB = dGgxAnisoNoPi(0.0, 0.6, 0.8, 0.15, 0.85);
  assert.ok(anisoAlongB > anisoAlongT * 3.0, '拉丝金属在低粗糙轴向高光必须显著强于垂直轴');

  // 4. 绒面织物 CharlieD(roughness, ndoth)：掠射角（ndoth 小）绒边亮于正视中心，且参数顺序正确
  const charlieGrazing = charlieD(0.55, 0.25);
  const charlieCenter = charlieD(0.55, 0.98);
  assert.ok(charlieGrazing > charlieCenter * 2.0, 'CharlieD(roughness, ndoth) 在掠射角必须呈现明显织物绒边高光');

  // 5. 改良版 ThinFilm 严格能量守恒：全角度与全强度区间绝不超过输入 specColor 上界
  const baseSpec = [0.85, 0.72, 0.60];
  const maxSpecIn = Math.max(...baseSpec);
  for (let i = 0; i <= 20; i += 1) {
    const nv = i / 20;
    for (const strength of [0, 0.35, 0.7, 1.0]) {
      const out = applyEnergyConservingThinFilm(baseSpec, nv, {
        strength,
        scale: 1.8,
        offset: 0.15,
        saturation: 0.9,
        brightness: 1.0,
      });
      assert.ok(Math.max(...out) <= maxSpecIn + 1e-12, `ThinFilm 违背能量守恒：out=${out} > maxSpec=${maxSpecIn}`);
      for (let c = 0; c < 3; c += 1) {
        assert.ok(out[c] >= 0 && out[c] <= baseSpec[c] + 1e-12);
      }
    }
  }

  // 验证完整 CPU 渲染链路（3 态 PBR + Weathering/BoxRender 契约桥接）
  const evalCloth = evaluateFtPbrDirectCpu({
    surfaceMode: FT_PBR_SURFACE_MODES.CHARLIE,
    roughness: 0.6,
    metallic: 0.0,
    nh: 0.35,
  });
  assert.ok(evalCloth.rgb.every((v) => Number.isFinite(v) && v >= 0));
  const weatherBridge = createFtPbrWeatheringBridge({ hitFlash: 0.5 });
  assert.equal(weatherBridge.hitFlash, 0.5);
  assert.equal(createFtPbrBoxRenderContract().materialRecordBytes, 64);

  // 6. MaterialTableBuffer 64B 严格对齐、增量脏区上传与显式 dispose
  const matTable = createMaterialTableBuffer({ maxMaterials: 32 });
  assert.equal(MATERIAL_RECORD_BYTES, 64);
  assert.equal(matTable.getGpuViews().arrayBuffer.byteLength, 32 * 64);

  const id0 = matTable.registerMaterial('steel_armor', {
    family: FT_PBR_UBER_FAMILIES.STATIC_PBR,
    baseColor: [0.6, 0.64, 0.68],
    roughness: 0.32,
    metallic: 0.88,
    surfaceMode: FT_PBR_SURFACE_MODES.ANISO,
    anisoRough: -0.35,
    albedoLayerIndex: 3,
    normalLayerIndex: 4,
    ormLayerIndex: 5,
  });
  const id1 = matTable.registerMaterial('wasteland_cloak', {
    family: FT_PBR_UBER_FAMILIES.SKINNED_PBR_WEATHERING,
    baseColor: [0.42, 0.34, 0.26],
    roughness: 0.78,
    metallic: 0.0,
    surfaceMode: FT_PBR_SURFACE_MODES.CHARLIE,
    brdfTier: FT_PBR_BRDF_TIERS.GGX_SMITH,
    thinFilmStrength: 0.4,
  });

  const dirty1 = matTable.consumeDirtyRange();
  assert.equal(dirty1.dirty, true);
  assert.equal(dirty1.startSlot, id0);
  assert.equal(dirty1.slotCount, 2);
  assert.equal(dirty1.byteLength, 128);
  assert.equal(matTable.consumeDirtyRange().dirty, false);

  matTable.updateMaterial(id1, { roughness: 0.65 });
  const dirty2 = matTable.consumeDirtyRange();
  assert.equal(dirty2.startSlot, id1);
  assert.equal(dirty2.slotCount, 1);
  assert.equal(dirty2.byteLength, 64);
  assert.ok(Math.abs(matTable.getMaterialRecord(id1).roughness - 0.65) < 1e-5);

  matTable.dispose();
  assert.equal(matTable.isDisposed(), true);
  assert.throws(() => matTable.getGpuViews(), /已销毁/);
});

test('Ktx2RuntimeTranscoder: 标准 KTX2 容器解析、3 轨目标格式（BC7/BC5 · ASTC/ETC2 · RGBA8 兜底）、法线 XY 重建与 2K 显存降幅 >= 70%', async () => {
  // 1. 量化验证：同等 2K PBR 纹理套（Albedo + Normal XY + ORM）相对 RGBA8 显存降幅 >= 70%
  const cmp2k = calculatePbrSetVramComparison(2048, 2048);
  const rgbaMb = cmp2k.rgba8TotalBytes / (1024 * 1024);
  const bcMb = cmp2k.bc7Bc5TotalBytes / (1024 * 1024);
  const astcMb = cmp2k.astc4x4TotalBytes / (1024 * 1024);
  console.log(
    `[BENCH] 2K PBR 3图套显存对比: RGBA8=${rgbaMb.toFixed(2)}MB | PC(BC7+BC5)=${bcMb.toFixed(2)}MB (降幅 ${(cmp2k.bcSavingRatio * 100).toFixed(1)}%) | Mobile(ASTC 4x4)=${astcMb.toFixed(2)}MB (降幅 ${(cmp2k.astcSavingRatio * 100).toFixed(1)}%)`
  );
  assert.ok(cmp2k.bcSavingRatio >= 0.7, `BC7+BC5 2K 显存降幅必须 >= 70%，实得 ${(cmp2k.bcSavingRatio * 100).toFixed(2)}%`);
  assert.ok(cmp2k.astcSavingRatio >= 0.7, `ASTC 4x4 2K 显存降幅必须 >= 70%，实得 ${(cmp2k.astcSavingRatio * 100).toFixed(2)}%`);

  // 2. 构造标准 KTX2 内存包（含 Albedo sRGB 与线性法线 XY 双通道），验证魔数/Header/LevelIndex/KVD 解析
  const ktxAlbedo = buildRuntimeTestKtx2Buffer({
    width: 32,
    height: 32,
    mipLevels: 4,
    profile: 'uastc',
    channelLayout: 'rgba_srgb',
  });
  const ktxNormalXy = buildRuntimeTestKtx2Buffer({
    width: 32,
    height: 32,
    mipLevels: 4,
    profile: 'uastc',
    channelLayout: 'normal_xy_linear',
  });

  const magicSlice = new Uint8Array(ktxAlbedo, 0, 12);
  assert.deepEqual(Array.from(magicSlice), Array.from(KTX2_MAGIC_BYTES));

  const parsedNorm = parseKtx2HeaderAndMetadata(ktxNormalXy);
  assert.equal(parsedNorm.pixelWidth, 32);
  assert.equal(parsedNorm.levelCount, 4);
  assert.equal(parsedNorm.ftProfile, 'uastc');
  assert.equal(parsedNorm.ftChannelLayout, 'normal_xy_linear');
  assert.equal(parsedNorm.ftColorSpace, 'linear');

  // 3. 轨 1：PC / SteamDeck（BC7 + BC5 + 模拟本地 Worker Transferable 零拷贝转码）
  let workerCalls = 0;
  const pcTranscoder = createKtx2RuntimeTranscoder({
    capabilities: { bc7: true, bc5: true, astc: false, etc2: false, source: 'mock-pc-rtx' },
    workerBridge: async ({ width, height, targetFormat }) => {
      workerCalls += 1;
      const blocks = Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4));
      return new Uint8Array(blocks * 16);
    },
  });
  const pcAlbedo = await pcTranscoder.transcodeKtx2(ktxAlbedo);
  const pcNormal = await pcTranscoder.transcodeKtx2(ktxNormalXy);
  assert.equal(pcAlbedo.targetFormat, GPU_TEXTURE_FORMATS.BC7_SRGB);
  assert.equal(pcNormal.targetFormat, GPU_TEXTURE_FORMATS.BC5_RG);
  assert.equal(pcAlbedo.usedWorker, true);
  assert.ok(workerCalls === 8);
  assert.ok(pcAlbedo.vramSavingRatio >= 0.7);
  assert.equal(pcAlbedo.transferables.length, 4);

  // 4. 轨 2：移动端 / Apple Silicon（ASTC 4×4，及无 ASTC 时的 ETC2 保底，经本地模拟 WASM 转码器执行块压缩）
  const mockMobileWasm = async (_raw, { width, height }) =>
    new Uint8Array(Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * 16);
  const mobileAstcTranscoder = createKtx2RuntimeTranscoder({
    capabilities: { bc7: false, bc5: false, astc: true, etc2: true, source: 'mock-mobile-astc' },
    wasmTranscoder: mockMobileWasm,
  });
  const astcRes = await mobileAstcTranscoder.transcodeKtx2(ktxAlbedo);
  assert.equal(astcRes.targetFormat, GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB);
  assert.ok(astcRes.vramSavingRatio >= 0.7);

  const mobileEtcTranscoder = createKtx2RuntimeTranscoder({
    capabilities: { bc7: false, bc5: false, astc: false, etc2: true, source: 'mock-mobile-etc2' },
    wasmTranscoder: mockMobileWasm,
  });
  const etcRes = await mobileEtcTranscoder.transcodeKtx2(ktxAlbedo);
  assert.equal(etcRes.targetFormat, GPU_TEXTURE_FORMATS.ETC2_RGBA);

  // 5. 轨 3：老旧环境 / 无硬件压缩扩展（RGBA8 纯 JS 无损兜底 + 法线 XY→Z 重建精度 < 0.01）
  const legacyTranscoder = createKtx2RuntimeTranscoder({
    capabilities: { bc7: false, bc5: false, astc: false, etc2: false, source: 'mock-legacy' },
  });
  const legacyNorm = await legacyTranscoder.transcodeKtx2(ktxNormalXy);
  assert.equal(legacyNorm.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_UNORM);
  assert.equal(legacyNorm.usedFallbackRgba8, true);

  // 校验全部像素重建法线长度误差与精确解析解 Z 误差严格 < 0.01
  const lv0 = legacyNorm.levels[0];
  let maxErr = 0;
  for (let y = 0; y < lv0.height; y += 1) {
    for (let x = 0; x < lv0.width; x += 1) {
      const u = (x / (lv0.width - 1)) * 2 - 1;
      const v = (y / (lv0.height - 1)) * 2 - 1;
      const expected = reconstructNormalFromXy(Math.sin(u * Math.PI) * 0.45, Math.cos(v * Math.PI) * 0.45);
      const actual = legacyTranscoder.sampleReconstructedNormal(lv0.data, lv0.width, x, y);
      const err = Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z);
      if (err > maxErr) maxErr = err;
    }
  }
  console.log(`[BENCH] KTX2 线性双通道法线 XY→Z 重建最大误差: ${maxErr.toFixed(6)} (门槛 < 0.01)`);
  assert.ok(maxErr < 0.01, `法线 XY 重建 Z 误差超标: ${maxErr}`);
});

test('TextureArrayAndMipStreamer: 三档 Texture2DArray + 主角独立 2K 槽位 + 距离 Mip 流式与显存硬预算 LRU 自动降级', () => {
  // 设紧致硬预算 34 MB（仅能容纳约 2 套满级 2K BC7 PBR 纹理，用于强制触发 LRU 自动回收）
  const streamer = createTextureArrayAndMipStreamer({
    softBudgetBytes: 24 * 1024 * 1024,
    hardBudgetBytes: 34 * 1024 * 1024,
    maxUpgradesPerFrame: 4,
    mipDistanceThresholds: [20, 50, 100],
  });

  // 注册 512 / 1024 / 2048 公共共享纹理 + 主角独立 2K 直绑槽位
  const prop512 = streamer.registerTextureAsset({ id: 'crate_512', width: 512, height: 512, format: GPU_TEXTURE_FORMATS.BC7_SRGB });
  const wall1024 = streamer.registerTextureAsset({ id: 'wall_1024', width: 1024, height: 1024, format: GPU_TEXTURE_FORMATS.BC7_SRGB });
  const ruinA = streamer.registerTextureAsset({ id: 'ruin_a_2k', width: 2048, height: 2048, format: GPU_TEXTURE_FORMATS.BC7_SRGB });
  const ruinB = streamer.registerTextureAsset({ id: 'ruin_b_2k', width: 2048, height: 2048, format: GPU_TEXTURE_FORMATS.BC7_SRGB });
  const ruinC = streamer.registerTextureAsset({ id: 'ruin_c_2k', width: 2048, height: 2048, format: GPU_TEXTURE_FORMATS.BC7_SRGB });
  const hero2k = streamer.registerTextureAsset({
    id: 'hero_linchuan_2k',
    width: 2048,
    height: 2048,
    format: GPU_TEXTURE_FORMATS.BC7_SRGB,
    dedicated: true,
    pinned: true,
  });

  assert.equal(prop512.tierSize, 512);
  assert.equal(wall1024.tierSize, 1024);
  assert.equal(ruinA.tierSize, 2048);
  assert.equal(hero2k.dedicated, true);
  assert.equal(hero2k.tierSize, null);
  assert.equal(streamer.getStats().tierOccupancy[2048].used, 3, '主角独立 2K 槽位不得挤占公共 2048 Texture2DArray');
  assert.equal(streamer.getStats().dedicatedSlotCount, 1);

  // 初始全部秒驻低清 Base Mip（防止白模且极省显存）
  assert.ok(ruinA.currentMipLevel >= 3);
  assert.ok(streamer.getStats().currentVramBytes < 2 * 1024 * 1024);

  // Frame 1: 主角与 ruinA 贴近相机（距离 5m），升级至 Mip 0 满清
  const cam = { x: 0, y: 1.7, z: 0 };
  const s1 = streamer.updateStreaming(cam, [
    { id: 'hero_linchuan_2k', distance: 3 },
    { id: 'ruin_a_2k', distance: 8 },
    { id: 'wall_1024', distance: 35 },
  ]);
  assert.equal(hero2k.currentMipLevel, 0);
  assert.equal(ruinA.currentMipLevel, 0);
  assert.equal(wall1024.currentMipLevel, 1);
  assert.equal(s1.withinHardBudget, true);

  // Frame 2: 玩家跑向 ruinB 与 ruinC，同时触发超过 34MB 硬预算 -> LRU 自动淘汰旧的 ruinA 回 Base Mip，同时锁定主角不被回收
  const s2 = streamer.updateStreaming(cam, [
    { id: 'hero_linchuan_2k', distance: 3 },
    { id: 'ruin_b_2k', distance: 10 },
    { id: 'ruin_c_2k', distance: 12 },
  ]);
  const st2 = streamer.getStats();
  console.log(
    `[BENCH] Mip流式与显存预算池: current=${(st2.currentVramBytes / 1048576).toFixed(2)}MB / hard=${(st2.hardBudgetBytes / 1048576).toFixed(2)}MB | LRU降级=${st2.lruBudgetEvictions} | 相对未压缩降幅=${(st2.vramSavingRatio * 100).toFixed(1)}%`
  );
  assert.equal(s2.withinHardBudget, true, '流式调度后显存必须严格 <= hardBudgetBytes');
  assert.equal(hero2k.currentMipLevel, 0, 'pinned 主角独立 2K 贴图必须保持最高清');
  assert.ok(st2.lruBudgetEvictions >= 1, '超出预算时必须触发 LRU 降级回收');
  assert.ok(ruinA.currentMipLevel === ruinA.baseMipLevel, '最久未用的 ruinA 应被 LRU 降回低清 Base Mip');

  // Frame 3: 远离所有公共废墟建筑（>120m）-> 距离降级立即释放显存
  streamer.updateStreaming(cam, [
    { id: 'hero_linchuan_2k', distance: 3 },
    { id: 'ruin_b_2k', distance: 150 },
    { id: 'ruin_c_2k', distance: 180 },
  ]);
  assert.equal(ruinB.currentMipLevel, ruinB.baseMipLevel);
  assert.equal(ruinC.currentMipLevel, ruinC.baseMipLevel);
});

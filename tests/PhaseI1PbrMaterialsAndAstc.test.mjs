import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  probeGraphicsCapabilities,
  probeWebgl2TextureCapabilities,
} from '../rendering/device/GraphicsCapabilityProbe.js';
import {
  QUALITY_TIERS,
  ANISOTROPY_TEXTURE_USAGES,
  PARALLAX_MODES,
  SKIN_SSS_TIERS,
  ASTC_BLOCK_TARGETS,
  QUALITY_PRESET_MATRIX,
  createQualityController,
  resolveAnisotropyForTextureUsage,
} from '../quality/index.js';
import {
  KTX2_VK_FORMATS,
  GPU_TEXTURE_FORMATS,
  estimateTextureVramBytes,
  buildRuntimeTestKtx2Buffer,
  parseKtx2HeaderAndMetadata,
  selectTranscodeTargetFormat,
  createKtx2RuntimeTranscoder,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import {
  BICUBIC_DATA_FIELD_USAGES,
  assertBicubicAllowedUsage,
  evaluateBicubic5TapCpu,
  DUAL_PARALLAX_CONTRACT,
  evaluateSimpleParallaxCpu,
  evaluateParallaxOcclusionMappingCpu,
  DUAL_NORMAL_DETAIL_CONTRACT,
  validateDualNormalFormat,
  decodeDualNormalRgBaUnorm8,
  blendWhiteoutNormals,
  evaluateDualNormalDetailCpu,
  MINIMALIST_3LAYER_4S_CONTRACT,
  evaluateMinimalist3Layer4SCpu,
  FT_MATERIAL_FAMILIES_6_PLUS_1,
  evaluateMatCap64Cpu,
  evaluateFtStylizedCpu,
  evaluateFtBakedUnlitCpu,
  computePassTextureUnitLedger,
} from '../rendering/pbr/FtPbrPhaseI1Extensions.js';
import { createFtProfiler } from '../profiler/FtProfiler.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseI1-1: GraphicsCapabilityProbe 侦测 AF 与 ASTC 扩展 + 四档 AF 严守仅作用于 3D 表面', async () => {
  const mockGl = {
    getExtension: (name) => {
      if (name === 'EXT_texture_filter_anisotropic') return { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
      if (name === 'WEBGL_compressed_texture_astc') return {};
      if (name === 'EXT_texture_compression_bptc') return {};
      return null;
    },
    getParameter: (p) => (p === 0x84ff ? 16 : 0),
  };
  const texCaps = probeWebgl2TextureCapabilities(mockGl);
  assert.equal(texCaps.hasAnisotropy, true);
  assert.equal(texCaps.maxAnisotropy, 16);
  assert.equal(texCaps.hasAstc, true);
  assert.deepEqual(texCaps.supportedAstcBlocks, ['4x4', '6x6', '8x8']);

  // WebGPU 探测包含 maxAnisotropy 与 ASTC
  const gpuProbe = await probeGraphicsCapabilities({
    navigatorObj: {
      gpu: {
        requestAdapter: async () => ({
          limits: { maxStorageBuffersPerShaderStage: 8, maxTextureDimension3D: 256, maxAnisotropy: 16 },
          features: new Set(['texture-compression-astc', 'texture-compression-bc']),
        }),
      },
    },
  });
  assert.equal(gpuProbe.backend, 'webgpu');
  assert.equal(gpuProbe.limits.maxAnisotropy, 16);
  assert.equal(gpuProbe.limits.hasAstc, true);

  // 四档 AF 严格 1/4/8/16 且仅作用于 3D 世界表面贴图
  assert.equal(QUALITY_PRESET_MATRIX.low.anisotropy, 1);
  assert.equal(QUALITY_PRESET_MATRIX.medium.anisotropy, 4);
  assert.equal(QUALITY_PRESET_MATRIX.high.anisotropy, 8);
  assert.equal(QUALITY_PRESET_MATRIX.ultra.anisotropy, 16);
  assert.equal(QUALITY_PRESET_MATRIX.low.astcDefaultBlock, ASTC_BLOCK_TARGETS.ASTC_8X8);
  assert.equal(QUALITY_PRESET_MATRIX.high.astcDefaultBlock, ASTC_BLOCK_TARGETS.ASTC_6X6);

  assert.equal(resolveAnisotropyForTextureUsage(ANISOTROPY_TEXTURE_USAGES.SURFACE_PBR, QUALITY_TIERS.ULTRA, 16), 16);
  assert.equal(resolveAnisotropyForTextureUsage(ANISOTROPY_TEXTURE_USAGES.SURFACE_TERRAIN, QUALITY_TIERS.ULTRA, 8), 8);
  assert.equal(resolveAnisotropyForTextureUsage(ANISOTROPY_TEXTURE_USAGES.SURFACE_ROAD, QUALITY_TIERS.MEDIUM, 16), 4);
  assert.equal(resolveAnisotropyForTextureUsage(ANISOTROPY_TEXTURE_USAGES.SURFACE_DECAL, QUALITY_TIERS.LOW, 16), 1);

  // 铁律：非 3D 表面一律锁死 1
  for (const forbiddenUsage of [
    ANISOTROPY_TEXTURE_USAGES.UI,
    ANISOTROPY_TEXTURE_USAGES.POST_PROCESS_RT,
    ANISOTROPY_TEXTURE_USAGES.RVT_PAGE_TABLE,
    ANISOTROPY_TEXTURE_USAGES.SHADOW_MAP,
    ANISOTROPY_TEXTURE_USAGES.CUBEMAP,
    ANISOTROPY_TEXTURE_USAGES.CLOUD_3D_NOISE,
    ANISOTROPY_TEXTURE_USAGES.DATA_FIELD,
  ]) {
    assert.equal(
      resolveAnisotropyForTextureUsage(forbiddenUsage, QUALITY_TIERS.ULTRA, 16),
      1,
      `非 3D 表面 ${forbiddenUsage} 必须强制锁定 AF=1`
    );
  }
});

test('PhaseI1-2: Ktx2RuntimeTranscoder 支持 ASTC 6×6/8×8/4×4、64 层 layerCount、双法线禁 BC5/8×8 与 RGBA8 无损兜底', async () => {
  // 2048² 完整 12 级 Mip 链精确显存核算（含圆桌勘误 5.33 MiB）
  const bc7Bytes = estimateTextureVramBytes(2048, 2048, GPU_TEXTURE_FORMATS.BC7_RGBA, 12, 1);
  const astc6x6Bytes = estimateTextureVramBytes(2048, 2048, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA, 12, 1);
  const astc8x8Bytes = estimateTextureVramBytes(2048, 2048, GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA, 12, 1);
  assert.equal(bc7Bytes, 5592432); // 5.33 MiB
  assert.ok(astc6x6Bytes < bc7Bytes * 0.46, 'ASTC 6x6 应比 4x4/BC7 省 >54% 显存');
  assert.ok(astc8x8Bytes < bc7Bytes * 0.26, 'ASTC 8x8 应约为 4x4/BC7 的 1/4');

  // 目标格式决策：移动 ASTC 6x6 / 8x8 与 RG+BA 双法线严格禁止 BC5 / ASTC 8x8
  const mobileAstcCaps = { bc7: false, bc5: false, astc: true, etc2: true };
  const pcCaps = { bc7: true, bc5: true, astc: false, etc2: false };
  const fallbackCaps = { bc7: false, bc5: false, astc: false, etc2: false };

  assert.equal(
    selectTranscodeTargetFormat(mobileAstcCaps, { channelLayout: 'rgba_srgb', preferredAstcBlock: '6x6' }),
    GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB
  );
  assert.equal(
    selectTranscodeTargetFormat(mobileAstcCaps, { channelLayout: 'orm_linear', preferredAstcBlock: '8x8' }),
    GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA
  );
  assert.equal(
    selectTranscodeTargetFormat(mobileAstcCaps, { channelLayout: 'dual_normal_rg_ba_linear', preferredAstcBlock: '8x8' }),
    GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA,
    'RG+BA 双法线在移动端即使请求 8x8 也必须强锁 ASTC 4x4'
  );
  assert.equal(
    selectTranscodeTargetFormat(pcCaps, { channelLayout: 'dual_normal_rg_ba_linear' }),
    GPU_TEXTURE_FORMATS.BC7_RGBA,
    'RG+BA 双法线在 PC 端严禁选 BC5，必须选 BC7'
  );
  assert.equal(
    selectTranscodeTargetFormat(fallbackCaps, { channelLayout: 'dual_normal_rg_ba_linear' }),
    GPU_TEXTURE_FORMATS.RGBA8_UNORM
  );

  // 64 帧海面 layerCount=64 + ASTC 6x6 容器头解析与无扩展 RGBA8 无损兜底
  const oceanKtx2 = buildRuntimeTestKtx2Buffer({
    width: 8,
    height: 8,
    mipLevels: 2,
    layerCount: 64,
    vkFormat: KTX2_VK_FORMATS.VK_FORMAT_ASTC_6x6_UNORM_BLOCK,
    astcBlockSize: '6x6',
    channelLayout: 'ocean_array_rgba_linear',
    colorSpace: 'linear',
  });
  const parsed = parseKtx2HeaderAndMetadata(oceanKtx2);
  assert.equal(parsed.layerCount, 64);
  assert.equal(parsed.isTextureArray, true);
  assert.equal(parsed.astcBlockSize, '6x6');

  const fallbackTranscoder = createKtx2RuntimeTranscoder({ capabilities: fallbackCaps });
  const decoded = await fallbackTranscoder.transcodeKtx2(oceanKtx2);
  assert.equal(decoded.layerCount, 64);
  assert.equal(decoded.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_UNORM);
  assert.equal(decoded.usedFallbackRgba8, true);
  assert.equal(decoded.levels[0].byteLength, 8 * 8 * 4 * 64);
});

test('PhaseI1-3: 5-Tap Bicubic 数据场隔离 + 0 槽 Simple/POM 视差除零与边界保护 + RG+BA 双法线 8~16m 关断', () => {
  // 5-Tap Bicubic 严禁用于普通 PBR 表面
  assert.equal(assertBicubicAllowedUsage(BICUBIC_DATA_FIELD_USAGES.HEIGHT_DELTA), true);
  assert.throws(() => assertBicubicAllowedUsage('pbr_surface'), /严禁用于普通 PBR 表面/);

  // 常数数据场经 5-Tap Bicubic 保持精确不变
  const constField = new Float32Array(16 * 16).fill(0.42);
  const bicVal = evaluateBicubic5TapCpu(constField, 16, 16, 0.37, 0.61, BICUBIC_DATA_FIELD_USAGES.LOCAL_INTERACTIVE_FIELD);
  assert.ok(Math.abs(bicVal - 0.42) < 1e-5);

  // 0 槽双轨视差：SIMPLE 15~28m 淡出、POM 10~18m 淡出、极端掠射角与平坦高度图零 NaN 无死循环
  assert.equal(DUAL_PARALLAX_CONTRACT.extraTextureSlots, 0);
  const simpleNear = evaluateSimpleParallaxCpu({
    uv: [0.5, 0.5],
    viewDirTS: [0.4, 0.2, 0.89],
    distanceMeters: 6,
    sampleHeight: () => 0.85,
  });
  assert.equal(simpleNear.skipped, false);
  assert.ok(simpleNear.sampleCount >= 1 && simpleNear.sampleCount <= 2);

  const simpleFar = evaluateSimpleParallaxCpu({ uv: [0.5, 0.5], distanceMeters: 30, sampleHeight: () => 0.85 });
  assert.equal(simpleFar.skipped, true);
  assert.equal(simpleFar.sampleCount, 0);

  const pomGrazingFlat = evaluateParallaxOcclusionMappingCpu({
    uv: [0.5, 0.5],
    viewDirTS: [1.0, 0.0, 0.0], // 极端掠射角 z=0
    heightScale: 0.06,
    distanceMeters: 4,
    sampleHeight: () => 0.5, // 恒定高度图测试 denom === 0 保护
  });
  assert.equal(Number.isFinite(pomGrazingFlat.uv[0]), true);
  assert.equal(Number.isFinite(pomGrazingFlat.uv[1]), true);
  assert.equal(pomGrazingFlat.skipped, false);

  const pomFar = evaluateParallaxOcclusionMappingCpu({ uv: [0.5, 0.5], distanceMeters: 20, sampleHeight: () => 0.8 });
  assert.equal(pomFar.skipped, true);
  assert.equal(pomFar.sampleCount, 0);

  // RG+BA 单层双法线 Detail：省 1 槽、禁 BC5/ASTC 8x8、High 8~16m / Medium 6~13m 关断、Low 0 额外采样
  assert.equal(DUAL_NORMAL_DETAIL_CONTRACT.textureSlotDelta, -1);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC5_RG).valid, false);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA).valid, false);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC7_RGBA).valid, true);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA).valid, true);

  const decodedDual = decodeDualNormalRgBaUnorm8(140, 120, 160, 110);
  const blended = blendWhiteoutNormals(decodedDual.mainNormal, decodedDual.detailNormal, 0.8);
  assert.ok(Math.abs(Math.hypot(blended.x, blended.y, blended.z) - 1.0) < 1e-5);

  const nearDetail = evaluateDualNormalDetailCpu({ distanceMeters: 5, qualityTier: QUALITY_TIERS.HIGH });
  assert.equal(nearDetail.detailApplied, true);
  assert.equal(nearDetail.sampleCount, 2);

  const farDetailHigh = evaluateDualNormalDetailCpu({ distanceMeters: 16.5, qualityTier: QUALITY_TIERS.HIGH });
  assert.equal(farDetailHigh.detailApplied, false);
  assert.equal(farDetailHigh.sampleCount, 1);

  const farDetailMed = evaluateDualNormalDetailCpu({ distanceMeters: 13.5, qualityTier: QUALITY_TIERS.MEDIUM });
  assert.equal(farDetailMed.detailApplied, false);
  assert.equal(farDetailMed.sampleCount, 1);

  const lowDetail = evaluateDualNormalDetailCpu({ distanceMeters: 2, qualityTier: QUALITY_TIERS.LOW });
  assert.equal(lowDetail.detailApplied, false);
  assert.equal(lowDetail.sampleCount, 1);
});

test('PhaseI1-4: 单 Pass 三层极简 4S（0 RT）+ 6+1 材质族槽位替换 + FtProfiler 分 Pass <=16 槽与 4 轮显存 +0/+0', () => {
  // 三层极简 4S：0 额外 RT、0 额外槽、GW 校准 wrap 0.28~0.35、Low 档 0 额外采样
  assert.equal(MINIMALIST_3LAYER_4S_CONTRACT.extraRenderTargets, 0);
  assert.equal(MINIMALIST_3LAYER_4S_CONTRACT.extraTextureSlots, 0);
  assert.ok(MINIMALIST_3LAYER_4S_CONTRACT.defaultWrap >= 0.28 && MINIMALIST_3LAYER_4S_CONTRACT.defaultWrap <= 0.35);

  const high4s = evaluateMinimalist3Layer4SCpu({
    tier: SKIN_SSS_TIERS.HIGH,
    lightDir: [0.0, 0.0, -1.0], // 逆光测试耳廓透红
    viewDir: [0.0, 0.0, 1.0],
    vertexNormal: [0.1, 0.0, 0.99],
    thicknessMask: 0.9,
  });
  assert.equal(high4s.extraRenderTargets, 0);
  assert.equal(high4s.usedMipBiasBlur, true);
  assert.ok(high4s.backTerm > 0.1, '薄处逆光透射必须产生可见红光');
  assert.ok(high4s.scatterRgb[0] > high4s.scatterRgb[2], '暖散射红通道应高于蓝通道防止发灰/蜡像');

  const low4s = evaluateMinimalist3Layer4SCpu({ tier: SKIN_SSS_TIERS.LOW });
  assert.equal(low4s.extraTextureTaps, 0);
  assert.equal(low4s.usedMipBiasBlur, false);

  // MatCap 64x64 与 FT_Stylized 严禁与全套 IBL 并存，必须替换原槽（+0 净增）
  assert.throws(() => evaluateMatCap64Cpu({ replaceIblSlot: false }), /严禁与全套 IBL 并存/);
  assert.throws(() => evaluateMatCap64Cpu({ fullIblEnabled: true }), /严禁与全套 IBL 并存/);
  const matcapOk = evaluateMatCap64Cpu({ replaceIblSlot: true, fullIblEnabled: false });
  assert.equal(matcapOk.extraTextureSlots, 0);
  assert.equal(matcapOk.replacesSlot, 'ibl');

  assert.throws(() => evaluateFtStylizedCpu({ fullPbrIblEnabled: true }), /严禁与全套 PBR IBL 并存/);
  const stylizedOk = evaluateFtStylizedCpu({ replaceSpecularIblSlot: true, fullPbrIblEnabled: false });
  assert.equal(stylizedOk.extraTextureSlots, 0);
  assert.equal(stylizedOk.replacesSlot, 'specular_ibl');

  const unlitOk = evaluateFtBakedUnlitCpu();
  assert.equal(unlitOk.textureTaps, 1);
  assert.equal(unlitOk.specularEvaluations, 0);

  // 分 Pass 纹理槽三本账硬校验 max <= 16
  for (const cfg of [
    { materialFamily: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_PBR },
    { materialFamily: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_PBR, useMatCap: true },
    { materialFamily: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_STYLIZED, useSssLut: true },
    { materialFamily: FT_MATERIAL_FAMILIES_6_PLUS_1.FT_BAKED_UNLIT, waterEnabled: false },
  ]) {
    const ledger = computePassTextureUnitLedger(cfg);
    assert.equal(ledger.withinLimit, true);
    assert.ok(ledger.maxPassTextureUnits <= 16);
  }

  // FtProfiler 零 GC 同引用校验 + passTextureUnits 字段 + 4 轮切档显存 +0/+0
  const profiler = createFtProfiler();
  const s1 = profiler.getSnapshot();
  profiler.recordPassTextureUnits({ forward: 15, water: 4, box: 3, post: 4 });
  const s2 = profiler.getSnapshot();
  assert.strictEqual(s1, s2, 'getSnapshot() 必须保持严格零 GC 同引用');
  assert.deepEqual(s2.passTextureUnits, { forward: 15, water: 4, box: 3, post: 4 });
  assert.equal(s2.maxPassTextureUnits, 15);
  assert.equal(s2.passTextureUnitsWithinLimit, true);

  // FtWorldRenderPipeline 4 轮切档 Low→Medium→High→Ultra 显存 +0/+0 且 max(passTextureUnits) <= 16
  const pipeline = createFtWorldRenderPipeline({ qualityTier: QUALITY_TIERS.HIGH });
  const baseMem = pipeline.getMemoryBytes();
  pipeline.profiler.markSoakBaseline();
  for (let round = 0; round < 4; round += 1) {
    for (const tier of [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA]) {
      pipeline.setQualityTier(tier);
      pipeline.update(1 / 60);
    }
  }
  pipeline.setQualityTier(QUALITY_TIERS.HIGH);
  pipeline.update(1 / 60);
  const diag = pipeline.getDiagnostics();
  assert.equal(pipeline.getMemoryBytes() - baseMem, 0);
  assert.equal(diag.profilerSnapshot.soakDelta.geometriesDelta, 0);
  assert.equal(diag.profilerSnapshot.soakDelta.texturesDelta, 0);
  assert.ok(diag.maxPassTextureUnits <= 16);
  assert.equal(diag.textureBudgetPassed, true);
  assert.equal(diag.phaseI1Settings.anisotropy, 8);
  assert.equal(diag.phaseI1Settings.parallaxMode, PARALLAX_MODES.POM);
  pipeline.dispose();
});

test('PhaseI1-5: 合规门禁（6 处 README 断链清零 + 零 refs/PowerXXX 引用 + package.json 0.1.6.0）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.1\.([6-9]|\d{2,})\.\d+$/.test(pkg.version), `期望 FTEngine 版本 >= 0.1.6.0，实得 ${pkg.version}`);

  // 确认 6 处 README 均已指向新 Domain 路径且无旧平铺断链
  const readmeTargets = [
    ['animation/character-controller/README.md', 'EngineDev/animation/魂系第三人称摄影机与角色控制器技术设计案.md'],
    ['character-controller/README.md', 'EngineDev/animation/魂系第三人称摄影机与角色控制器技术设计案.md'],
    ['rendering/meshlet/README.md', 'EngineDev/rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md'],
    ['gpu-driven-render/README.md', 'EngineDev/rendering/WebGPU_GPUDriven_Meshlet渲染管线技术设计案.md'],
    ['world/prefab-assembly/README.md', 'EngineDev/world/FT通用Prefab预制体构件规范.md'],
    ['prefab-assembly/README.md', 'EngineDev/world/FT通用Prefab预制体构件规范.md'],
  ];
  for (const [rel, expectedSub] of readmeTargets) {
    const text = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.ok(text.includes(expectedSub), `${rel} 必须更新为有效路径 ${expectedSub}`);
  }

  // 确认 Phase I-1 新增/修改的运行期源码零 refs/PowerXXX 引用、零盘符、零外网 CDN
  const checkFiles = [
    'rendering/device/GraphicsCapabilityProbe.js',
    'quality/QualityContracts.js',
    'quality/QualityPresetMatrix.js',
    'rendering/pbr/Ktx2RuntimeTranscoder.js',
    'rendering/pbr/FtPbrPhaseI1Extensions.js',
    'profiler/RenderStatsCollector.js',
    'profiler/FtProfiler.js',
    'rendering/pipeline/FtWorldRenderPipeline.js',
  ];
  for (const rel of checkFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/refs[\\/]+PowerXXX/i.test(src), false, `${rel} 严禁引用 refs/PowerXXX`);
    assert.equal(/https?:\/\/(cdn\.|unpkg\.|esm\.sh|jsdelivr)/i.test(src), false, `${rel} 严禁外网 CDN`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 严禁硬编码盘符路径`);
  }
});

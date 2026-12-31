// Decision162DefaultCompressedTexturesAndUi.test.mjs — 决策 #162 全引擎默认压缩纹理体系（含 UI BC7/ASTC 4×4 加载器 + audit-textures 守门）专项验收单测（<=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  FT_TEXTURE_SEMANTIC_PROFILES, GPU_TEXTURE_FORMATS, UI_TEXTURE_ALLOWED_FORMATS, UI_TEXTURE_FORBIDDEN_FORMATS,
  resolveDefaultCompressedTexturePolicy, resolveOptimalTextureFormat, validateDualNormalFormat, validateUiTextureFormat,
} from '../rendering/common/GpuTextureAndBufferTools.js';
import {
  KTX2_VK_FORMATS, buildRuntimeTestKtx2Buffer,
  resolveDefaultCompressedTexturePolicy as resolveFromTranscoder, validateUiTextureFormat as validateUiFromTranscoder,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import {
  FT_UI_TEXTURE_FORMATS, createFtUiCompressedTextureLoader, deriveUiKtx2CandidateUrl,
  estimateUiTextureVramBytes, resolveUiCompressedTarget,
} from '../ui/index.js';
import { runTextureCompressionAudit } from '../tools/audit-textures.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

const DESKTOP_CAPS = { bc7: true, bc5: true, astc: false, etc2: false };
const MOBILE_CAPS = { bc7: false, bc5: false, astc: true, etc2: true };
const LEGACY_CAPS = { bc7: false, bc5: false, astc: false, etc2: false };
const ETC2_ONLY_CAPS = { bc7: false, bc5: false, astc: false, etc2: true };

test('D162-1: 6 类默认压缩纹理语义策略表、UI 强锁 BC7_SRGB/ASTC_4X4_SRGB 与双红线拦截', () => {
  assert.equal(resolveFromTranscoder, resolveDefaultCompressedTexturePolicy);
  assert.equal(validateUiFromTranscoder, validateUiTextureFormat);
  assert.equal(Object.keys(FT_TEXTURE_SEMANTIC_PROFILES).length >= 10, true);

  // 1. UI 图标/图集：桌面 BC7_SRGB，移动 ASTC_4X4_SRGB，禁 6x6/8x8/BC5/非兜底 RGBA8
  for (const uiUsage of ['ui_sprite_srgb', 'ui_atlas_srgb']) {
    const desk = resolveDefaultCompressedTexturePolicy(uiUsage, DESKTOP_CAPS);
    const mob = resolveDefaultCompressedTexturePolicy(uiUsage, MOBILE_CAPS);
    const etc2 = resolveDefaultCompressedTexturePolicy(uiUsage, ETC2_ONLY_CAPS);
    const fb = resolveDefaultCompressedTexturePolicy(uiUsage, LEGACY_CAPS);
    assert.equal(desk.targetFormat, GPU_TEXTURE_FORMATS.BC7_SRGB);
    assert.equal(desk.estimatedVramSavingPct, 75);
    assert.equal(desk.validation.valid, true);
    assert.equal(mob.targetFormat, GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB);
    assert.equal(mob.estimatedVramSavingPct, 75);
    assert.equal(etc2.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_SRGB);
    assert.equal(etc2.isFallbackUncompressed, true);
    assert.equal(fb.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_SRGB);
    assert.equal(fb.isFallbackUncompressed, true);
    assert.equal(resolveOptimalTextureFormat(MOBILE_CAPS, { channelLayout: uiUsage, preferredAstcBlock: '6x6' }), GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB);
    assert.equal(resolveOptimalTextureFormat(MOBILE_CAPS, { channelLayout: uiUsage, preferredAstcBlock: '8x8' }), GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB);
  }
  for (const okFmt of UI_TEXTURE_ALLOWED_FORMATS) assert.equal(validateUiTextureFormat(okFmt).valid, true);
  for (const badFmt of [...UI_TEXTURE_FORBIDDEN_FORMATS, GPU_TEXTURE_FORMATS.RGBA8_SRGB, GPU_TEXTURE_FORMATS.RGBA8_UNORM]) {
    assert.equal(validateUiTextureFormat(badFmt).valid, false, `UI 应拦截 ${badFmt}`);
  }
  assert.equal(validateUiTextureFormat(GPU_TEXTURE_FORMATS.RGBA8_SRGB, { allowFallbackRgba8: true }).valid, true);
  assert.equal(validateUiTextureFormat(GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB, { allowFallbackRgba8: true }).valid, false);

  // 2. albedo_srgb / pbr_orm_linear / sky_cubemap：桌面 BC7，移动 ASTC 6x6（高精 4x4）
  assert.equal(resolveDefaultCompressedTexturePolicy('albedo_srgb', DESKTOP_CAPS).targetFormat, GPU_TEXTURE_FORMATS.BC7_SRGB);
  assert.equal(resolveDefaultCompressedTexturePolicy('albedo_srgb', MOBILE_CAPS).targetFormat, GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB);
  assert.equal(resolveDefaultCompressedTexturePolicy('albedo_srgb', MOBILE_CAPS, { highPrecision: true }).targetFormat, GPU_TEXTURE_FORMATS.ASTC_4X4_SRGB);
  assert.equal(resolveDefaultCompressedTexturePolicy('pbr_orm_linear', DESKTOP_CAPS).targetFormat, GPU_TEXTURE_FORMATS.BC7_RGBA);
  assert.equal(resolveDefaultCompressedTexturePolicy('pbr_orm_linear', MOBILE_CAPS).targetFormat, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA);
  assert.equal(resolveDefaultCompressedTexturePolicy('sky_cubemap', DESKTOP_CAPS).targetFormat, GPU_TEXTURE_FORMATS.BC7_RGBA);
  assert.equal(resolveDefaultCompressedTexturePolicy('sky_cubemap', MOBILE_CAPS).targetFormat, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA);

  // 3. normal_xy_linear：桌面 BC5_RG，移动 ASTC 6x6 / 4x4
  assert.equal(resolveDefaultCompressedTexturePolicy('normal_xy_linear', DESKTOP_CAPS).targetFormat, GPU_TEXTURE_FORMATS.BC5_RG);
  assert.equal(resolveDefaultCompressedTexturePolicy('normal_xy_linear', MOBILE_CAPS).targetFormat, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA);
  assert.equal(resolveDefaultCompressedTexturePolicy('normal_xy_linear', MOBILE_CAPS, { highPrecision: true }).targetFormat, GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA);

  // 4. dual_normal_rg_ba_linear：保持 BC7 / ASTC 4x4 红线
  assert.equal(resolveDefaultCompressedTexturePolicy('dual_normal_rg_ba_linear', DESKTOP_CAPS).targetFormat, GPU_TEXTURE_FORMATS.BC7_RGBA);
  assert.equal(resolveDefaultCompressedTexturePolicy('dual_normal_rg_ba_linear', MOBILE_CAPS).targetFormat, GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC5_RG).valid, false);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA).valid, false);

  // 5. water_baked_2darray：桌面 BC7 (disp) + BC5 (normal)，移动 ASTC 6x6
  const waterDesk = resolveDefaultCompressedTexturePolicy('water_baked_2darray', DESKTOP_CAPS);
  const waterMob = resolveDefaultCompressedTexturePolicy('water_baked_2darray', MOBILE_CAPS);
  assert.equal(waterDesk.targetFormat, GPU_TEXTURE_FORMATS.BC7_RGBA);
  assert.equal(waterDesk.secondaryFormat, GPU_TEXTURE_FORMATS.BC5_RG);
  assert.equal(waterMob.targetFormat, GPU_TEXTURE_FORMATS.ASTC_6X6_RGBA);

  // 6. runtime_rt / procedural_noise：显式未压缩豁免白名单
  const rt = resolveDefaultCompressedTexturePolicy('runtime_rt', DESKTOP_CAPS);
  const noise = resolveDefaultCompressedTexturePolicy('procedural_noise', MOBILE_CAPS);
  assert.equal(rt.exemptUncompressed, true);
  assert.equal(rt.compressedDefault, false);
  assert.equal(rt.targetFormat, GPU_TEXTURE_FORMATS.RGBA16F);
  assert.equal(noise.exemptUncompressed, true);
  assert.equal(noise.targetFormat, GPU_TEXTURE_FORMATS.RGBA8_UNORM);
});

test('D162-2: FtUiCompressedTextureLoader KTX2 优先、Worker 挂载、禁选格式拦截、零 404 平滑降级与 4 轮 +0/+0', async () => {
  assert.equal(resolveUiCompressedTarget(DESKTOP_CAPS).format, FT_UI_TEXTURE_FORMATS.BC7_SRGB);
  assert.equal(resolveUiCompressedTarget(MOBILE_CAPS).format, FT_UI_TEXTURE_FORMATS.ASTC_4X4_SRGB);
  assert.equal(resolveUiCompressedTarget(LEGACY_CAPS).format, FT_UI_TEXTURE_FORMATS.RGBA8_SRGB);
  assert.equal(deriveUiKtx2CandidateUrl('/ui/icons/sword.png'), '/ui/icons/sword.ktx2');
  assert.equal(estimateUiTextureVramBytes(256, 256, FT_UI_TEXTURE_FORMATS.BC7_SRGB, 1), 65536);
  assert.equal(estimateUiTextureVramBytes(256, 256, FT_UI_TEXTURE_FORMATS.RGBA8_SRGB, 1), 262144);

  const validUiKtx2 = buildRuntimeTestKtx2Buffer({
    width: 64, height: 64, mipLevels: 1, vkFormat: KTX2_VK_FORMATS.VK_FORMAT_ASTC_4x4_SRGB_BLOCK,
    channelLayout: 'ui_sprite_srgb', colorSpace: 'srgb',
  });
  const forbidden6x6Ktx2 = buildRuntimeTestKtx2Buffer({
    width: 64, height: 64, mipLevels: 1, vkFormat: KTX2_VK_FORMATS.VK_FORMAT_ASTC_6x6_SRGB_BLOCK,
    astcBlockSize: '6x6', channelLayout: 'ui_sprite_srgb', colorSpace: 'srgb',
  });

  // 1) 桌面 BC7 + Worker asyncLoader 路径
  let workerCalls = 0;
  const mockAsyncLoader = {
    async enqueue(req) {
      workerCalls += 1;
      if (req.url.endsWith('hud_icon.ktx2')) return { buffer: validUiKtx2.slice(0), byteLength: validUiKtx2.byteLength };
      const err = new Error('Not Found');
      err.status = 404;
      throw err;
    },
  };
  const deskLoader = createFtUiCompressedTextureLoader({ capabilities: DESKTOP_CAPS, asyncLoader: mockAsyncLoader });
  const hudTex = await deskLoader.loadUiTexture({ id: 'hud_icon', url: '/ui/hud_icon.png', usage: 'ui_sprite_srgb' });
  assert.equal(hudTex.format, FT_UI_TEXTURE_FORMATS.BC7_SRGB);
  assert.equal(hudTex.isCompressed, true);
  assert.equal(hudTex.usedWorker, true);
  assert.equal(hudTex.vramSavingPct, 75);
  assert.equal(hudTex.vramBytes, 4096);
  assert.equal(hudTex.vramSavedBytes, 12288);
  assert.equal(workerCalls, 1);

  // 缓存命中（零重复 Worker 请求）
  const hudCached = await deskLoader.loadUiTexture({ id: 'hud_icon', url: '/ui/hud_icon.png' });
  assert.equal(hudCached.fromCache, true);
  assert.equal(workerCalls, 1);

  // 2) 404 无 .ktx2 变体 -> 零抛错平滑回退
  const missingTex = await deskLoader.loadUiTexture({ id: 'missing_card', url: '/ui/missing_card.png', width: 32, height: 32 });
  assert.equal(missingTex.isCompressed, false);
  assert.equal(missingTex.isFallbackUncompressed, true);
  assert.equal(missingTex.format, FT_UI_TEXTURE_FORMATS.RGBA8_SRGB);

  // 3) --no-commercial 模式 -> 跳过外部 KTX2 零 404 平滑回退
  const noCommTex = await deskLoader.loadUiTexture({ id: 'comm_card', url: '/ui/hud_icon.png', width: 32, height: 32, noCommercial: true });
  assert.equal(noCommTex.isFallbackUncompressed, true);
  assert.equal(noCommTex.fallbackReason, 'no_commercial_mode');

  // 4) 移动端 ASTC 4×4 + 严拦 ASTC 6×6 违规 KTX2 容器
  const mobLoader = createFtUiCompressedTextureLoader({ capabilities: MOBILE_CAPS });
  const mobOk = await mobLoader.loadUiTexture({ id: 'atlas_ok', ktx2Buffer: validUiKtx2, usage: 'ui_atlas_srgb' });
  assert.equal(mobOk.format, FT_UI_TEXTURE_FORMATS.ASTC_4X4_SRGB);
  assert.equal(mobOk.isCompressed, true);
  const mobBad = await mobLoader.loadUiTexture({ id: 'atlas_bad6x6', ktx2Buffer: forbidden6x6Ktx2, width: 64, height: 64 });
  assert.equal(mobBad.isCompressed, false);
  assert.equal(mobBad.isFallbackUncompressed, true);
  assert.equal(mobLoader.getStats().rejectedForbiddenFormatCount, 1);

  // 5) 无硬件压缩老设备平滑回退 + 统计完整
  const legacyLoader = createFtUiCompressedTextureLoader({ capabilities: LEGACY_CAPS });
  const legTex = await legacyLoader.loadUiTexture({ id: 'leg_icon', ktx2Buffer: validUiKtx2, width: 32, height: 32 });
  assert.equal(legTex.isFallbackUncompressed, true);
  assert.equal(deskLoader.getStats().compressedHits, 1);
  assert.equal(deskLoader.getStats().fallbackUncompressedHits, 2);
  assert.equal(deskLoader.getStats().estimatedVramSavedBytes, 12288);
  deskLoader.dispose();
  mobLoader.dispose();
  legacyLoader.dispose();

  // 6) 4 轮 create -> load -> LRU 淘汰 -> dispose +0/+0 零泄漏验证
  let liveHandles = 0;
  for (let round = 0; round < 4; round += 1) {
    const loader = createFtUiCompressedTextureLoader({
      capabilities: DESKTOP_CAPS,
      maxCacheEntries: 2,
      createGpuTexture: (e) => { liveHandles += 1; return { handle: `${round}_${e.id}` }; },
      disposeGpuTexture: () => { liveHandles -= 1; },
    });
    await loader.loadUiTexture({ id: `a_${round}`, ktx2Buffer: validUiKtx2 });
    await loader.loadUiTexture({ id: `b_${round}`, ktx2Buffer: validUiKtx2 });
    await loader.loadUiTexture({ id: `c_${round}`, ktx2Buffer: validUiKtx2 });
    assert.equal(loader.getStats().evictions, 1);
    assert.equal(loader.getStats().liveEntries, 2);
    assert.equal(liveHandles, 2);
    loader.dispose();
    assert.equal(loader.getStats().liveEntries, 0);
    assert.equal(loader.getStats().liveGpuResources, 0);
    assert.equal(liveHandles, 0);
  }
});

test('D162-3: tools/audit-textures.mjs --json 守门通过且无外置 SharedAssets 目录时 CI 优雅放行', () => {
  const cliPath = path.join(ENGINE_ROOT, 'tools', 'audit-textures.mjs');
  const rawOut = execFileSync(process.execPath, [cliPath, '--json'], { cwd: ENGINE_ROOT, encoding: 'utf8' });
  const report = JSON.parse(rawOut);
  assert.equal(report.ok, true);
  assert.equal(report.uiPolicyPass, true);
  assert.equal(report.dualNormalPolicyPass, true);
  assert.equal(report.compressedDefaultPass, true);
  assert.equal(report.exemptWhitelistPass, true);
  assert.equal(report.policyCoveragePct, 100);
  assert.ok(report.compressedCoveragePct >= 0 && report.compressedCoveragePct <= 100);
  assert.equal(report.violations.length, 0);
  if (report.externalAssetsChecked && report.manifestsScanned.some((m) => m.includes('blender-ocean-baked'))) {
    assert.ok(report.assetSummary.compressedAssetUnits >= 3);
    assert.equal(report.assetSummary.assetVramSavingPct, 75);
  }

  // 无外部 SharedAssets 目录时（独立 CI 环境）严格模式也必须优雅跳过并返回退出码 0
  const missingDir = path.join(os.tmpdir(), `ftengine-no-shared-assets-${Date.now()}`);
  const ciOut = execFileSync(process.execPath, [cliPath, '--json', '--strict', `--shared-assets=${missingDir}`], {
    cwd: ENGINE_ROOT, encoding: 'utf8',
  });
  const ciReport = JSON.parse(ciOut);
  assert.equal(ciReport.ok, true);
  assert.equal(ciReport.externalAssetsSkipped, true);
  assert.equal(ciReport.compressedCoveragePct, 100);
  assert.equal(ciReport.uiPolicyPass, true);
  assert.equal(ciReport.dualNormalPolicyPass, true);

  const directReport = runTextureCompressionAudit({ engineRoot: ENGINE_ROOT, sharedAssetsRoot: missingDir, strict: true });
  assert.equal(directReport.ok, true);
});

test('D162-4: 工程卫生红线（行数上限、0 空 catch、0 盘符、ui/ 零渲染域兄弟耦合与零重复扩展探测）', () => {
  const budgets = [
    ['rendering/common/GpuTextureAndBufferTools.js', 340],
    ['ui/FtUiCompressedTextureLoader.js', 240],
    ['tools/audit-textures.mjs', 220],
    ['tests/Decision162DefaultCompressedTexturesAndUi.test.mjs', 260],
  ];
  const driveRe = /(?:^|[^A-Za-z0-9_])[CDEFGH]:[\\/]/;
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  for (const [rel, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数 ${lines} 超出预算 <= ${maxLines}`);
    assert.equal(emptyCatchRe.test(src), false, `${rel} 严禁空 catch`);
    if (!rel.startsWith('tests/')) {
      assert.equal(driveRe.test(src), false, `${rel} 严禁硬编码盘符`);
    }
  }
  const uiLoaderSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'ui/FtUiCompressedTextureLoader.js'), 'utf8');
  assert.equal(/\.\.\/rendering\//.test(uiLoaderSrc), false, 'ui/ 严禁 L2 兄弟导入 rendering/');
  assert.equal(/WEBGL_compressed_texture_astc|EXT_texture_compression_bptc|EXT_texture_compression_rgtc/.test(uiLoaderSrc), false, 'ui/ 严禁重复 WebGL 压缩纹理扩展探测');
});

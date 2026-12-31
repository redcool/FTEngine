// Decision177RefractionAndMipmapBudget.test.mjs — 决策 #177 Wave 1A 屏幕空间透明折射/WBOIT 受光与纹理 Mipmap 显存预算器单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_REFRACTION_STORAGE_BUFFER_COUNT, FT_TRANSLUCENCY_PRESETS,
  WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT, GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT,
  computeRefractionScreenUvCpu, computeSchlickFresnelFromIorCpu,
  computeWboitWeightCpu, evalTranslucencyWboitCpu,
} from '../foundation/pbr-core/FtTranslucencyRefractionWgsl.js';
import {
  FT_TEXTURE_PRIORITY, FT_VRAM_BUDGET_PRESETS_MB,
  computeMaxMipLevel, computeTextureMipChainBytes, createFtTextureMipmapBudgeter,
} from '../foundation/streaming/FtTextureMipmapBudgeter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('D177-01: 屏幕空间折射 IOR+色散+深度防前景穿帮+菲涅尔+WBOIT 权重与 3D Clustered 局部受光', () => {
  assert.equal(FT_REFRACTION_STORAGE_BUFFER_COUNT, 0, '折射核必须 0 StorageBuffer');

  // 1) 背景在玻璃后方 (12m > 5m)：正常偏移且 RGB 三通道色散分离
  const validRefract = computeRefractionScreenUvCpu({
    screenUv: [0.5, 0.5], viewNormal: [0.6, 0.2, 0.77],
    surfaceLinearDepth: 5.0, backgroundLinearDepth: 12.0,
    ior: FT_TRANSLUCENCY_PRESETS.glass.ior,
    refractionStrength: 0.05, dispersion: 0.05,
  });
  assert.equal(validRefract.foregroundBlocked, false);
  assert.ok(validRefract.uvG[0] > 0.5, '正常法线应产生正向折射偏移');
  assert.ok(validRefract.uvB[0] > validRefract.uvG[0] && validRefract.uvG[0] > validRefract.uvR[0], '蓝光折射应大于绿光且大于红光（色散）');

  // 2) 前景物体挡在玻璃前方 (2.2m < 5.0m)：深度防穿帮立即拒绝偏移回退原 UV
  const blockedRefract = computeRefractionScreenUvCpu({
    screenUv: [0.5, 0.5], viewNormal: [0.8, 0.4, 0.45],
    surfaceLinearDepth: 5.0, backgroundLinearDepth: 2.2,
    ior: 1.52, refractionStrength: 0.08, dispersion: 0.06,
  });
  assert.equal(blockedRefract.foregroundBlocked, true);
  assert.deepEqual(blockedRefract.uvR, [0.5, 0.5]);
  assert.deepEqual(blockedRefract.uvG, [0.5, 0.5]);
  assert.deepEqual(blockedRefract.uvB, [0.5, 0.5]);

  // 3) 菲涅尔掠射增强 + WBOIT 深度单调递减权重 + 3D Clustered 局部受光
  const fresnelNormal = computeSchlickFresnelFromIorCpu(1.0, 1.52);
  const fresnelGrazing = computeSchlickFresnelFromIorCpu(0.05, 1.52);
  assert.ok(fresnelNormal > 0.03 && fresnelNormal < 0.06 && fresnelGrazing > 0.75);

  const wNear = computeWboitWeightCpu(2.0, 0.5);
  const wFar = computeWboitWeightCpu(80.0, 0.5);
  assert.ok(wNear.weight > wFar.weight && wFar.weight > 0);

  const shaded = evalTranslucencyWboitCpu({
    worldPos: [0, 1, 0], normal: [0, 0, 1], viewDir: [0, 0, 1],
    refractionRgb: [0.3, 0.5, 0.7], ior: 1.52, roughness: 0.12, opacity: 0.35, linearDepth: 4.0,
    lights: [{ position: [0, 1.5, 2.5], radius: 10, intensity: 4.0, color: [1.0, 0.75, 0.4] }],
  });
  assert.ok(shaded.litRgb[0] > 0.2 && shaded.accumRgba[3] > 0 && shaded.revealage > 0.35);

  // 4) WGSL / GLSL 300 es 1:1 源码契约完备
  assert.equal(WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT.includes('@fragment'), true);
  assert.equal(WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT.includes('uClusterLightTex'), true);
  assert.equal(WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT.includes('ftSampleRefractedOpaqueSafe'), true);
  assert.equal(GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT.includes('ftComputeRefractedUvWithDepthGuard'), true);
  assert.equal(GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT.includes('ftComputeWboitWeight'), true);
});

test('D177-02: 64 张 4K 贴图在 128 MB 严苛移动预算下 100% 收敛 <= budgetBytes 且近景 Hero 恒保 Mip 0', () => {
  assert.equal(FT_VRAM_BUDGET_PRESETS_MB.MOBILE_LOW, 128);
  assert.equal(computeMaxMipLevel(4096, 4096), 12);
  const full4kBytes = computeTextureMipChainBytes(4096, 4096, 0, 1.0, true);
  assert.ok(full4kBytes > 20 * 1024 * 1024 && full4kBytes < 24 * 1024 * 1024, `4K BC7/ASTC 全链应约 22.37MB，实得 ${full4kBytes}`);

  const budgeter = createFtTextureMipmapBudgeter({ budgetMB: 128, protectHeroMip0: true });
  // 注册 3 张近景 Hero 4K（~67.1MB）+ 30 张高屏占 World 4K + 31 张中远景 Prop 4K = 共 64 张 4K（理想需求远超 128 MB！）
  for (let i = 0; i < 64; i += 1) {
    const isHero = i < 3;
    const isWorld = i >= 3 && i < 33;
    budgeter.registerTexture({
      id: isHero ? `hero_4k_${i}` : isWorld ? `world_4k_${i}` : `prop_4k_${i}`,
      width: 4096, height: 4096, bytesPerPixel: 1.0,
      priority: isHero ? FT_TEXTURE_PRIORITY.HERO : isWorld ? FT_TEXTURE_PRIORITY.WORLD : FT_TEXTURE_PRIORITY.PROP,
      screenAreaPixels: isHero ? 2_400_000 : isWorld ? 3_800_000 : 1_200_000,
      distanceMeters: isHero ? 4.0 + i : isWorld ? 18 + i * 1.2 : 55 + i * 1.8,
      visible: true,
    });
  }

  const stats = budgeter.evaluateBudget({ applyImmediately: true });
  assert.ok(stats.residentBytes <= stats.budgetBytes, `必须严守永不 OOM: resident=${stats.residentMB}MB > budget=${stats.budgetMB}MB`);
  assert.ok(stats.overBudgetEvents >= 1 && stats.mipDemotedCount > 0, '超预算必须触发降级统计');
  assert.equal(stats.heroTotalCount, 3);
  assert.equal(stats.heroAtMip0Count, 3, '全部 3 张近景 Hero 4K 必须恒保 Mip 0');

  for (let h = 0; h < 3; h += 1) {
    assert.equal(budgeter.getTextureState(`hero_4k_${h}`).currentMipLevel, 0);
  }
  const farProp = budgeter.getTextureState('prop_4k_63');
  assert.ok(farProp.currentMipLevel >= 2, `远景低优 Prop 应平滑降级，实得 Mip ${farProp.currentMipLevel}`);

  // 预算扩容至桌面 512 MB 后，贴图应平滑升级（mipPromotedCount > 0）
  budgeter.setBudgetMB(512);
  const desktopStats = budgeter.evaluateBudget({ applyImmediately: true });
  assert.ok(desktopStats.residentBytes <= desktopStats.budgetBytes);
  assert.ok(desktopStats.mipPromotedCount > 0, '扩容预算后应自动回升 Mip 清晰度');

  // 4 轮创建/销毁验证零残留
  budgeter.dispose();
  assert.equal(budgeter.getStreamingPoolStats().textureCount, 0);
  for (let round = 0; round < 4; round += 1) {
    const temp = createFtTextureMipmapBudgeter({ budgetMB: 128 });
    temp.registerTexture({ id: 't0', width: 2048, height: 2048, priority: FT_TEXTURE_PRIORITY.HERO });
    temp.evaluateBudget();
    temp.dispose();
    assert.equal(temp.getStreamingPoolStats().residentBytes, 0);
  }
});

test('D177-03: 行预算、L0 零 DOM/Three、0 空 catch、0 盘符与 0 动态 HTML 卫生门禁', () => {
  const budgets = [
    ['foundation/pbr-core/FtTranslucencyRefractionWgsl.js', 240],
    ['foundation/streaming/FtTextureMipmapBudgeter.js', 260],
    ['tests/Decision177RefractionAndMipmapBudget.test.mjs', 240],
  ];
  for (const [relPath, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${relPath} 行数 ${lines} 超出预算 ${maxLines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${relPath} 禁止空 catch`);
    assert.equal(/(?:[A-Z]:\\Users\\|[A-Z]:\\Works\\|H:\\aiworks)/i.test(src), false, `${relPath} 禁止硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${relPath} 禁止动态 .innerHTML`);
    if (relPath.startsWith('foundation/')) {
      assert.equal(/\b(?:document|window)\./.test(src), false, `${relPath} L0 禁止 DOM 依赖`);
      assert.equal(/\bfrom\s+['"]three|\bTHREE\./.test(src), false, `${relPath} L0 禁止 Three.js 依赖`);
    }
  }
});

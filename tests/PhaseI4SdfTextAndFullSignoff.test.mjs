// PhaseI4SdfTextAndFullSignoff.test.mjs — 决策 #55 Phase I-4 最终收官棒（FTEngine v0.1.9.0）3D 动态按需 SDF 恒定像素描边文字 + 全 13 域 0 KB 剥离与跨仓 QaProbeProtocol / ReleaseBundleAuditor 终验单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PREWARM_CN_40,
  SDF_ATLAS_DEFAULTS,
  SDF_TEXT_PRESETS,
  SDF_RENDERER_SHADER_GUARDS,
  computeLinearTimeEdt2D,
  measureCharAdvance,
  layoutMultilineSdfText,
  rasterizeGlyphFallbackMask,
  shouldHideSdfItemInFog,
  createDynamicSdfAtlasManager,
  uploadDirtyGlyphsToWebGl2,
  evaluateSdfEdgeGuard,
  createSdfTextRenderer,
} from '../ui/index.js';
import { createFtWorldRenderPipeline, WEBGL2_MAX_TEXTURE_UNITS } from '../rendering/pipeline/index.js';
import { QUALITY_TIERS } from '../quality/index.js';
import {
  assertPassTextureUnitsBudget,
  normalizeFtProfilerSnapshot,
} from '../../FTCommonTools/qa-automation-toolkit/QaProbeProtocol.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import {
  auditJsOfflineWgslReferences,
  auditReleaseBundle,
} from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseI4-1: SdfTextCore 零 DOM 线性时间 2D EDT + 512×512 R8 4px 槽宽 + frameStamp 活跃帧保护 LRU 与满槽背压 + 40 字高频预热 + 变宽排版', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^(?:0\.1\.([9]|\d{2,})|0\.(?:[2-9]|[1-9]\d+)\.\d+|[1-9]\d*\.\d+\.\d+)\.\d+$/.test(String(pkg.version || '')), `package.json 版本应 >= 0.1.9.0，实际 ${pkg.version}`);

  // 1) 线性时间 2D EDT：验证中心实心圆字形内部 > 0.5、外部 < 0.5、单调梯度跨越 0.5
  const w = 32;
  const h = 32;
  const circleMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (Math.hypot(x - 16, y - 16) <= 8) circleMask[y * w + x] = 255;
    }
  }
  const sdf = computeLinearTimeEdt2D(circleMask, w, h, { spread: 6.0 });
  assert.equal(sdf.length, w * h);
  const centerVal = sdf[16 * w + 16] / 255;
  const edgeInnerVal = sdf[16 * w + 23] / 255;
  const edgeOuterVal = sdf[16 * w + 25] / 255;
  const farCornerVal = sdf[0] / 255;
  assert.ok(centerVal > 0.85, `圆心内部 SDF 应接近 1.0，实际 ${centerVal}`);
  assert.ok(edgeInnerVal >= 0.5 && edgeOuterVal <= 0.5, `边界两侧应跨越 0.5 等值面: in=${edgeInnerVal}, out=${edgeOuterVal}`);
  assert.ok(farCornerVal < 0.05, `远外角 SDF 应接近 0.0，实际 ${farCornerVal}`);

  // 2) 512×512 R8（262,144 B）+ 4px 槽宽对齐 + 40 字高频预热
  assert.ok(Array.from(new Set(Array.from(DEFAULT_PREWARM_CN_40))).length >= 40, '高频预热中文表应 >= 40 个不重复汉字');
  const atlas = createDynamicSdfAtlasManager({ atlasWidth: 512, atlasHeight: 512, cellWidth: 32, cellHeight: 32 });
  const initDiag = atlas.getDiagnostics();
  assert.equal(initDiag.atlasBytes, 262144);
  assert.equal(initDiag.slotWidthAligned4px, true);
  assert.equal(initDiag.unpackAlignment, SDF_ATLAS_DEFAULTS.unpackAlignment);
  assert.ok(initDiag.activeGlyphCount >= 70, '应已预热 ASCII + 40 字高频中文');

  // 3) frameStamp 活跃帧保护 LRU：小图集（4×4 = 16 槽）实测同帧绝不覆写活跃槽，跨帧正确淘汰历史槽
  const smallAtlas = createDynamicSdfAtlasManager({
    atlasWidth: 64,
    atlasHeight: 64,
    cellWidth: 16,
    cellHeight: 16,
    prewarmChars: '',
  });
  smallAtlas.beginFrame(1);
  for (let i = 0; i < 16; i += 1) {
    const res = smallAtlas.acquireGlyph(String.fromCharCode(0x4e00 + i));
    assert.equal(res.skipped, false);
  }
  // 同一帧（frame=1）再申请第 17 个字 -> 全部 16 槽均在本帧活跃 -> 必须走背压跳过，严禁覆写同帧活跃槽！
  const overflowSameFrame = smallAtlas.acquireGlyph(String.fromCharCode(0x4e00 + 20));
  assert.equal(overflowSameFrame.skipped, true);
  assert.equal(overflowSameFrame.reason, 'active_frame_full_backpressure');
  assert.equal(smallAtlas.getDiagnostics().lruEvictions, 0);
  assert.equal(smallAtlas.getDiagnostics().backpressureSkips, 1);

  // 推进至 frame=2，仅触摸其中 1 个字，再申请新字 -> 允许淘汰 frame=1 的历史最旧槽
  smallAtlas.beginFrame(2);
  smallAtlas.acquireGlyph(String.fromCharCode(0x4e00 + 0));
  const nextFrameRes = smallAtlas.acquireGlyph(String.fromCharCode(0x4e00 + 20));
  assert.equal(nextFrameRes.skipped, false);
  assert.equal(nextFrameRes.evictedChar, String.fromCharCode(0x4e00 + 1));
  assert.equal(smallAtlas.getDiagnostics().lruEvictions, 1);

  // 4) 全角中文 / 半角 ASCII 变宽测量与多行居中排版（"0 装甲弹开!"）
  assert.ok(measureCharAdvance('装') > measureCharAdvance('0') && measureCharAdvance('0') > measureCharAdvance('!'));
  const layout = layoutMultilineSdfText('B04 钢骨村工坊\n0 装甲弹开!', { fontSizeMeters: 0.3, align: 'center' });
  assert.equal(layout.lineCount, 2);
  assert.ok(layout.glyphs.length >= 12);
  // 校验两行竖直 Y 对称居中且同行 X 严格递增不重叠
  const line0 = layout.glyphs.filter((g) => g.lineIndex === 0);
  const line1 = layout.glyphs.filter((g) => g.lineIndex === 1);
  assert.ok(line0[0].localY > 0 && line1[0].localY < 0);
  for (let i = 1; i < line1.length; i += 1) {
    assert.ok(line1[i].localX > line1[i - 1].localX, '变宽混排 X 必须严格递增不挤字');
  }
});

test('PhaseI4-2: SdfTextRenderer 6 条硬契约（UNPACK_ALIGNMENT=1、fwidth 钳制与字芯>=0.12、emissive<=1.0、WarFog 隐藏、part_aim +0.35m、FP64 漂移 0.000000m、失上下文重建 +0/+0）', () => {
  // 1) 强制 gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1) 验证
  const glCalls = [];
  const mockGl = {
    UNPACK_ALIGNMENT: 0x0cf5,
    TEXTURE_2D: 0x0de1,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    getParameter: () => 4,
    bindTexture: (...args) => glCalls.push(['bindTexture', ...args]),
    pixelStorei: (...args) => glCalls.push(['pixelStorei', ...args]),
    texSubImage2D: (...args) => glCalls.push(['texSubImage2D', ...args]),
  };
  const upRes = uploadDirtyGlyphsToWebGl2(mockGl, { id: 'tex_r8' }, [
    { x: 0, y: 0, width: 32, height: 32, pixels: new Uint8Array(1024) },
  ]);
  assert.equal(upRes.unpackAlignmentApplied, true);
  assert.equal(upRes.uploadedRects, 1);
  assert.deepEqual(glCalls[1], ['pixelStorei', 0x0cf5, 1], 'texSubImage2D 前必须显式设置 gl.UNPACK_ALIGNMENT = 1');
  assert.equal(glCalls[2][0], 'texSubImage2D');

  // 2) 70° 大掠射角 fwidth 钳制 [0.001, 0.25] + outlineThreshold >= 0.12 + >38m 淡出
  const grazing = evaluateSdfEdgeGuard({ rawFwidth: 0.95, outlinePixels: 2.0, distanceMeters: 20, emissiveBoost: 0.95 });
  assert.equal(grazing.pxWidth, SDF_RENDERER_SHADER_GUARDS.pxWidthMax);
  assert.ok(grazing.outlineThreshold >= SDF_RENDERER_SHADER_GUARDS.outlineThresholdMin);
  assert.equal(grazing.corePreserved, true);
  assert.equal(grazing.triggersBloomByDefault, false);

  const farFade = evaluateSdfEdgeGuard({ distanceMeters: 44, fadeStartMeters: 36, fadeEndMeters: 44 });
  assert.equal(farFade.fadeAlpha, 0);

  // 3) 完整渲染器集成：WarFog 隐藏、emissive<=1.0 锁死、part_aim +0.35m、FP64 ±100m 三连漂移 0.000000m、1 DC 与失上下文重建
  const sdfRenderer = createSdfTextRenderer({
    maxGlyphInstances: 1024,
    fogVisibilityResolver: (wx, wz) => (wx > 10 ? 0.90 : 0.10),
  });

  // 常规白字传入过高的 emissiveBoost=2.5 自动被钳制 <= 1.0 防误触发 Bloom
  const normalItem = sdfRenderer.upsertTextItem('white_sign', {
    preset: SDF_TEXT_PRESETS.SIGNPOST,
    text: 'B04 钢骨村',
    worldPosition: [1.5, 2.0, -4.0],
    emissiveBoost: 2.5,
  });
  assert.ok(normalItem.emissiveBoost <= 1.0, `常规白字/路牌默认 emissiveBoost 必须 <= 1.0，实际 ${normalItem.emissiveBoost}`);

  // 弱点暴击可显式 > 1.2
  const critItem = sdfRenderer.upsertTextItem('crit_hit', {
    preset: SDF_TEXT_PRESETS.CRITICAL_HIT,
    text: '暴击 999!',
    worldPosition: [0, 2.0, -3.0],
    emissiveBoost: 1.45,
  });
  assert.ok(critItem.emissiveBoost > 1.2);

  // 雾内敌方标签自动隐藏防泄密
  sdfRenderer.upsertTextItem('enemy_fog', {
    preset: SDF_TEXT_PRESETS.FLOATING_DAMAGE,
    text: '敌方机甲',
    worldPosition: [15.0, 2.0, -5.0],
    isEnemyLabel: true,
  });
  assert.equal(shouldHideSdfItemInFog({ worldPosition: [15, 2, -5], isEnemyLabel: true }, (x) => (x > 10 ? 0.9 : 0.1)), true);

  sdfRenderer.setPartAimCloseup(true);
  const diag = sdfRenderer.update({ cameraPosition: [0, 2, 2] });
  assert.equal(diag.drawCalls, 1, '3D SDF 实例化必须严格 1 DrawCall');
  assert.equal(diag.fogHiddenItemsCount, 1);
  assert.equal(diag.partAimCloseupActive, true);
  assert.equal(sdfRenderer.shaders.glsl300Fragment.includes('clamp(fwidth(dist), 0.001, 0.25)'), true);
  assert.equal(sdfRenderer.shaders.glsl300Fragment.includes('max(0.12,'), true);
  assert.equal(sdfRenderer.shaders.wgsl.includes('clamp(fwidth(dist), 0.001, 0.25)'), true);

  // FP64 ±100m 三连原点漂移严格 0.000000m 误差
  const origPos = [...normalItem.worldPosition];
  for (let i = 0; i < 3; i += 1) {
    sdfRenderer.applyOriginShift(100, 0, -100);
    sdfRenderer.applyOriginShift(-100, 0, 100);
  }
  assert.equal(Math.abs(normalItem.worldPosition[0] - origPos[0]), 0);
  assert.equal(Math.abs(normalItem.worldPosition[2] - origPos[2]), 0);

  // 失上下文恢复原地重建显存 +0/+0
  const beforeBytes = sdfRenderer.getDiagnostics().atlasBytes;
  const restoreRes = sdfRenderer.handleContextRestored();
  assert.equal(restoreRes.geometriesDelta, 0);
  assert.equal(restoreRes.texturesDelta, 0);
  assert.equal(sdfRenderer.getDiagnostics().atlasBytes - beforeBytes, 0);

  sdfRenderer.dispose();
});

test('PhaseI4-3: FtProfiler.sdfText 零 GC + FtWorldRenderPipeline 并轨 + 跨仓只读 QaProbeProtocol 全三组扩展槽端到端无损解析', async () => {
  const pipeline = createFtWorldRenderPipeline({
    qualityTier: QUALITY_TIERS.HIGH,
    sdfTextOptions: { enabled: true, maxGlyphInstances: 1024 },
  });
  pipeline.sdfTextRenderer.upsertTextItem('s1', {
    preset: SDF_TEXT_PRESETS.SIGNPOST,
    text: '钢骨村 B04\n0 装甲弹开!',
    worldPosition: [0, 2, -4],
  });
  pipeline.update(1 / 60, { cameraPosition: [0, 2, 2] });

  const snap1 = pipeline.profiler.getSnapshot();
  const snap2 = pipeline.profiler.getSnapshot();
  assert.strictEqual(snap1, snap2);
  assert.strictEqual(snap1.sdfText, snap2.sdfText, 'sdfText 诊断槽必须零 GC 常驻同一引用');
  assert.equal(snap1.sdfText.atlasBytes, 262144);
  assert.equal(snap1.sdfText.drawCalls, 1);

  // 跨仓只读调用 QaProbeProtocol 实证 passTextureUnits + postProcess + sdfText 全三组扩展槽无损互通
  const normalized = normalizeFtProfilerSnapshot(snap1);
  assert.ok(normalized);
  const budget = assertPassTextureUnitsBudget(normalized.passTextureUnits, WEBGL2_MAX_TEXTURE_UNITS);
  assert.equal(budget.passed, true);
  assert.ok(budget.maxUsedUnits <= 16);
  assert.equal(normalized.postProcess.rtRebuildCount, 0);
  assert.equal(normalized.postProcess.drsUvClampActive, true);
  assert.equal(normalized.sdfText.atlasBytes, 262144);
  assert.equal(normalized.sdfText.drawCalls, 1);
  assert.ok(normalized.sdfText.activeGlyphCount >= 70);

  // 模拟失上下文恢复自动通过 EngineEventBus 触发 sdfTextRenderer 原地重建
  await pipeline.contextRecovery.simulateContextLossAndRestore({ restoreDelayMs: 5, useRealWebglExtension: false });
  assert.equal(pipeline.sdfTextRenderer.getDiagnostics().contextRestoredCount, 1);

  pipeline.dispose();
});

test('PhaseI4-4: 跨仓只读 WebBundlePackager + ReleaseBundleAuditor 实证 FTEngine v0.1.9.0 全 13 域 0 KB 剥离、独立 .wgsl 审计 0 ERROR 与 0 商业/字体二进制入仓', async () => {
  // 1) 扫描 FTEngine 仓内严格 0 商业资产二进制与 0 .ttf/.otf/.woff/.woff2 字体二进制
  const forbiddenBinExt = /\.(ktx2|glb|gltf|png|jpg|jpeg|webp|mp3|ogg|wav|ttf|otf|woff|woff2)$/i;
  const binHits = [];
  const wgslErrors = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'tmp' || ent.name === '.trash' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        const rel = path.relative(ENGINE_ROOT, full).replace(/\\/g, '/');
        // 允许 docs/ 下存放自拍 README 展示截图（发布包 0 KB 剥离），运行期目录依然严禁任何二进制/商业资产/字体入仓
        const isDocShowcaseImg = rel.startsWith('docs/') && /\.(png|jpg|jpeg|webp)$/i.test(ent.name);
        if (forbiddenBinExt.test(ent.name) && !isDocShowcaseImg) binHits.push(rel);
        if (ent.name.endsWith('.js') && !rel.startsWith('tests/')) {
          const src = fs.readFileSync(full, 'utf8');
          const wgslAudit = auditJsOfflineWgslReferences(ENGINE_ROOT, rel, src);
          for (const m of wgslAudit.missingWgslReferences) wgslErrors.push(m);
        }
      }
    }
  };
  walk(ENGINE_ROOT);
  assert.equal(binHits.length, 0, `FTEngine 严禁商业/字体二进制入仓，发现: ${JSON.stringify(binHits)}`);
  assert.equal(wgslErrors.length, 0, `独立 .wgsl 离线审计发现缺失引用: ${JSON.stringify(wgslErrors)}`);

  // 2) 跨仓真实调用 WebBundlePackager + ReleaseBundleAuditor 实证 12 运行期域全保留 + editor/ft-editor/Plugins 0 KB 剥离
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-phase-i4-signoff-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    const runtimeDomains = ['core', 'profiler', 'quality', 'rendering', 'physics', 'animation', 'ai', 'world', 'audio', 'network', 'input', 'ui'];
    for (const dom of runtimeDomains) {
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', dom), { recursive: true });
      fs.writeFileSync(path.join(srcRoot, 'FTEngine', dom, 'index.js'), `export const domain = '${dom}';\n`);
    }
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ui', 'SdfTextCore.js'), fs.readFileSync(path.join(ENGINE_ROOT, 'ui', 'SdfTextCore.js')));
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ui', 'SdfTextRenderer.js'), fs.readFileSync(path.join(ENGINE_ROOT, 'ui', 'SdfTextRenderer.js')));
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const DEV = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), 'export const DEV = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const RAPIER = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'phase-i4-signoff',
        productName: 'FTEngine v0.1.9.0 Phase I Signoff',
        appIdentifier: 'com.feitu.phasei4',
        version: '0.1.9.0',
        semverVersion: '0.1.9',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    const auditErrCount = audit.summary?.errorCount ?? (audit.issues || []).filter((i) => i.severity === 'error').length;
    assert.equal(auditErrCount, 0);
    for (const dom of runtimeDomains) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', dom, 'index.js')), true, `运行期域 ${dom} 必须保留`);
    }
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ui', 'SdfTextRenderer.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, 'editor/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ft-editor')), false, 'ft-editor/ 必须严格 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins', 'rapier3d')), false, '未声明 Plugins/rapier3d/ 必须严格 0 KB 剥离');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 3) 静态红线：0 refs/PowerXXX、0 readPixels/mapAsync
  for (const rel of ['ui/SdfTextCore.js', 'ui/SdfTextRenderer.js', 'examples/phase-i4-sdf-text-demo.html']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/PowerXXX/i.test(src), false, `严禁运行期引用 PowerXXX: ${rel}`);
    assert.equal(/\b(?:readPixels|mapAsync)\s*\(/.test(src), false, `严禁 GPU 回读: ${rel}`);
  }
});

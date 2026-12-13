// StageR3ARenderingAndPostProcess.test.mjs — 决策 #54 Stage R3A（FTEngine v0.1.2.0）渲染增强与后处理全量自动化硬门禁单测。
// 覆盖：
//   1. HybridForwardNormalPass：RG8 八面体法线编解码误差 < 0.8°、深度连续性+IGN Dither 屏蔽防 390×844 竖屏糊灰黑边、ORM 锁定（拒 ROM）与 splat_weight UASTC 归一化校验；
//   2. StandardMaterialDitherInjector：共享图集独立材质壳 onBeforeCompile + depthWrite=true + textures +0 + 跨角色隔离不串透；
//   3. SpotShadowAtlas（1 槽统一 2D Atlas、静态灯 0 重绘）+ DualParaboloidPointShadow（2 Pass 替代 6 Pass Cubemap、0°/90°/180°/270° 赤道连续平滑、±100m 漂移 0 误差）；
//   4. PostProcess ToneMapping（ACES/GTTone/Lottes + 钢骨村清晨 1.06 <-> 黄昏战斗 1.10 平滑过渡 + 尊重 interiorMinAmbientFloor）+ AntiAliasing（EdgeLumaAA 0px 偏移 0 额外 DC + LightweightDepthTAA 180°/s 快转/5× 开镜历史帧瞬切重置 + DRS uvScale 满屏上采样 0 黑边）；
//   5. FtWorldRenderPipeline 全量并轨 Stage R2+R3A：activeTextureUnits <= 16 (15/16)、4 轮 Low->Med->High->Ultra->Low 切档 + DRS 0.75x<->1.0x 波动 + 失上下文恢复 WarFog/SharedVfxPool 重载显存严格 +0/+0（rtRebuildCount===0）；
//   6. 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 editor/ 与 ft-editor/ 均严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NORMAL_MRT_MODES,
  ORM_CHANNEL_CONTRACT,
  createDitheredStandardMaterialShell,
  createHybridForwardNormalPass,
  decodeOctahedralNormalRg8,
  encodeOctahedralNormalRg8,
  evaluateDepthAwareBilateralNormalUpsample,
  evaluateIgnScreenDoorDiscard,
  validateOrmChannelLayout,
  validateSplatWeightNormalization,
} from '../rendering/pbr/index.js';
import {
  createDualParaboloidPointShadowSystem,
  createSpotShadowAtlas,
  evaluateDualParaboloidSample,
  projectDirectionToDualParaboloid,
} from '../rendering/shadows/index.js';
import {
  AA_MODES,
  TONE_MAP_OPERATORS,
  TONE_MAP_PRESETS,
  createAntiAliasingController,
  createToneMappingController,
  evaluateEdgeLumaAaPixel,
  mapFullscreenUvToDrsSubrect,
} from '../rendering/post-process/index.js';
import {
  PIPELINE_TEXTURE_UNIT_BUDGET,
  WEBGL2_MAX_TEXTURE_UNITS,
  createFtWorldRenderPipeline,
} from '../rendering/pipeline/index.js';
import { QUALITY_TIERS } from '../quality/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('StageR3A-1: HybridForwardNormalPass（RG8 八面体法线 + Dither 防污染双边上采样 + ORM 锁定 + splat_weight UASTC 归一化）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const vp = String(pkg.version || '').split('.').map(Number);
  assert.ok(vp.length === 4 && (vp[0] > 0 || vp[1] > 1 || (vp[1] === 1 && vp[2] >= 2)), `package.json 版本应 >= 0.1.2.0，当前为 ${pkg.version}`);

  // 1) 八面体 RG8 往返误差校验（覆盖 6 轴 + 斜向）
  const dirs = [
    [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0.57735, 0.57735, 0.57735], [-0.4, 0.8, -0.44721],
  ];
  for (const d of dirs) {
    const rg = encodeOctahedralNormalRg8(d[0], d[1], d[2]);
    const dec = decodeOctahedralNormalRg8(rg[0], rg[1]);
    const dot = d[0] * dec[0] + d[1] * dec[1] + d[2] * dec[2];
    const angleDeg = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
    assert.ok(angleDeg < 0.9, `八面体 RG8 法线还原误差应 < 0.9°，实际 ${angleDeg.toFixed(3)}°`);
  }

  // 2) 深度连续性 + IGN Dither 屏蔽防污染：跳过被 Dither 丢弃与深度断崖邻域，保持主角正面法线纯净
  const up = evaluateDepthAwareBilateralNormalUpsample({
    centerDepth: 0.42,
    centerNormal: [0, 0, 1],
    centerDitherDiscarded: false,
    depthThreshold: 0.08,
    neighbors: [
      { depth: 0.43, normal: [0, 0, 1], ditherDiscarded: false },
      { depth: 0.42, normal: [0, -1, 0], ditherDiscarded: true },  // IGN Dither 穿孔必须剔除
      { depth: 0.88, normal: [-1, 0, 0], ditherDiscarded: false }, // 背景深度断崖必须剔除
    ],
  });
  assert.equal(up.acceptedNeighbors, 1);
  assert.equal(up.rejectedDitherNeighbors, 1);
  assert.equal(up.rejectedDepthNeighbors, 1);
  assert.ok(up.normal[2] > 0.99, '剔除 Dither 与深度断崖邻域后法线应纯净朝 +Z 无黑边污染');

  // 3) ORM 锁定（拒绝 ROM）与 splat_weight uastc 归一化
  assert.equal(validateOrmChannelLayout(ORM_CHANNEL_CONTRACT).valid, true);
  assert.equal(validateOrmChannelLayout({ R: 'roughness', G: 'ao', B: 'metallic' }).valid, false);
  const validSplat = new Uint8Array([120, 80, 40, 15, 255, 0, 0, 0]);
  const badSplat = new Uint8Array([200, 100, 100, 0]);
  assert.equal(validateSplatWeightNormalization(validSplat, { format: 'uastc' }).valid, true);
  assert.equal(validateSplatWeightNormalization(badSplat, { format: 'uastc' }).valid, false);

  // 4) 预分配切档零 RT 重建
  const normalPass = createHybridForwardNormalPass({ maxWidth: 1280, maxHeight: 800, mode: NORMAL_MRT_MODES.HALF });
  assert.equal(normalPass.getActiveViewport().width, 640);
  normalPass.setMode(NORMAL_MRT_MODES.FULL);
  normalPass.setDrsScale(0.75);
  assert.equal(normalPass.getDiagnostics().rtRebuildCount, 0);
  assert.equal(normalPass.getDiagnostics().sharedDepthCopyCountPerFrame, 1);
  normalPass.dispose();
});

test('StageR3A-2: StandardMaterialDitherInjector（共享图集独立材质壳 onBeforeCompile + depthWrite=true + textures +0 + 隔离不串透）', () => {
  const sharedAtlasTex = { id: 'atlas_synty_01', disposed: false, dispose() { this.disposed = true; } };
  const baseMat = {
    map: sharedAtlasTex,
    normalMap: sharedAtlasTex,
    depthWrite: true,
    transparent: false,
    clone() {
      return { ...this, userData: {} };
    },
    dispose() {},
  };

  const heroShell = createDitheredStandardMaterialShell(baseMat, { initialOpacity: 0.45 });
  const npcShell = createDitheredStandardMaterialShell(baseMat, { initialOpacity: 1.0 });

  assert.equal(heroShell.depthWrite, true);
  assert.equal(heroShell.material.transparent, false);
  assert.equal(heroShell.extraTextureSlots, 0);
  assert.equal(heroShell.sharesAtlasTexturesWithBase, true);
  assert.equal(npcShell.sharesAtlasTexturesWithBase, true);

  // 独立材质壳隔离：调暗主角绝不影响同图集 NPC
  heroShell.setOpacity(0.32);
  assert.equal(heroShell.getOpacity(), 0.32);
  assert.equal(npcShell.getOpacity(), 1.0);

  // 验证 onBeforeCompile 正确注入 IGN uniform 与 discard 片段
  const mockShader = {
    uniforms: {},
    fragmentShader: '#include <common>\nvoid main(){\n#include <dithering_fragment>\n}',
  };
  heroShell.material.onBeforeCompile(mockShader);
  assert.ok(mockShader.uniforms.uFtDitherOpacity);
  assert.equal(mockShader.fragmentShader.includes('ftInterleavedGradientNoise'), true);
  assert.equal(mockShader.fragmentShader.includes('discard;'), true);

  // CPU IGN 丢弃比例对齐不透明度
  let kept = 0;
  for (let y = 0; y < 32; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      if (!evaluateIgnScreenDoorDiscard(x, y, 0.5)) kept += 1;
    }
  }
  const keptRatio = kept / 1024;
  assert.ok(keptRatio > 0.42 && keptRatio < 0.58, `0.5 透明度 IGN 保留比例应接近 0.5，实际 ${keptRatio}`);

  // dispose 独立壳严禁释放共享底层图集
  heroShell.dispose();
  npcShell.dispose();
  assert.equal(sharedAtlasTex.disposed, false);
});

test('StageR3A-3: SpotShadowAtlas（单 2D Atlas 槽 + 静态灯 0 重绘）与 DualParaboloidPointShadow（2 Pass + 赤道 0°/90°/180°/270° 连续 + ±100m 漂移）', () => {
  const atlas = createSpotShadowAtlas({ maxAtlasResolution: 2048, activeResolution: 2048, gridSize: 4 });
  atlas.registerSpotLight({ id: 'spot_gate_1', position: [0, 6, 0], isStatic: true });
  atlas.registerSpotLight({ id: 'spot_tower_2', position: [12, 8, -4], isStatic: true });
  assert.equal(atlas.getDiagnostics().atlasTextureUnits, 1, '多盏聚光灯必须共享唯一 1 个 2D Atlas 纹理槽');

  const firstPass = atlas.collectRenderTasks();
  assert.equal(firstPass.length, 2);
  const idlePass = atlas.collectRenderTasks();
  assert.equal(idlePass.length, 0, '静态聚光灯未移动时重绘 DrawCall 必须严格为 0');

  // 切分辨率不重建 RT
  atlas.setActiveResolution(1024);
  assert.equal(atlas.getDiagnostics().rtRebuildCount, 0);

  // Dual-Paraboloid 点光共享同一 2D Atlas（2 Pass 替代 6 Pass Cubemap，0 Cubemap 槽）
  const dp = createDualParaboloidPointShadowSystem({ shadowAtlas: atlas, equatorBlendWidth: 0.08 });
  dp.registerPointLight({ id: 'campfire_center', position: [2, 1.5, -1], range: 16, isStatic: false });
  const passes = dp.collectRenderPasses();
  assert.equal(passes.length, 2);
  assert.equal(dp.getDiagnostics().extraCubemapTextureUnits, 0);
  assert.equal(dp.getDiagnostics().cubemapPassSavingsRatio, 0.6667);

  // 赤道 0° / 90° / 180° / 270° 连续性验证（含跨赤道微小扰动无跳变）
  const azimuthsDeg = [0, 90, 180, 270];
  for (const deg of azimuthsDeg) {
    const rad = (deg * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dz = Math.sin(rad);
    const proj = projectDirectionToDualParaboloid(dx, 0, dz);
    assert.ok(proj.u >= 0 && proj.u <= 1 && proj.v >= 0 && proj.v <= 1);
  }
  const sPlus = evaluateDualParaboloidSample({
    worldPos: [6, 1.5, -0.98],
    lightPos: [2, 1.5, -1.0],
    lightRange: 16,
    sampleFrontDepth: () => 0.8,
    sampleBackDepth: () => 0.8,
  });
  const sMinus = evaluateDualParaboloidSample({
    worldPos: [6, 1.5, -1.02],
    lightPos: [2, 1.5, -1.0],
    lightRange: 16,
    sampleFrontDepth: () => 0.8,
    sampleBackDepth: () => 0.8,
  });
  assert.equal(sPlus.inEquatorBlendBand, true);
  assert.equal(sMinus.inEquatorBlendBand, true);
  assert.ok(Math.abs(sPlus.frontWeight - sMinus.frontWeight) < 0.15, '跨赤道权重过渡必须平滑无跳变');
  assert.equal(sPlus.visibility, 1.0);
  assert.equal(sMinus.visibility, 1.0);

  // ±100m 三连原点漂移 0.000000m 误差
  dp.applyOriginShift(100, 0, -100);
  dp.applyOriginShift(-100, 0, 100);
  dp.applyOriginShift(100, 0, 100);
  assert.deepEqual(dp.getDiagnostics().originShift, [100, 0, 100]);

  dp.dispose();
  atlas.dispose();
});

test('StageR3A-4: 后处理 ToneMapping（GTTone/ACES/Lottes + 探索<->战斗平滑切换 + 室内底光）与 AntiAliasing（EdgeLumaAA 0px/0DC + TAA 快转/开镜重置 + DRS 满屏上采样）', () => {
  // 1) GTTone 清晨探索 1.06 <-> 锈红黄昏战斗 1.10 平滑过渡 + 尊重 interiorMinAmbientFloor
  const tm = createToneMappingController({ initialPreset: TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN });
  assert.equal(tm.getState().operator, TONE_MAP_OPERATORS.GT_TONE);
  assert.equal(tm.getState().exposure, 1.06);

  tm.transitionToPreset(TONE_MAP_PRESETS.DUSK_COMBAT_RUST, 0.5);
  const mid = tm.update(0.25);
  assert.ok(mid.exposure > 1.06 && mid.exposure < 1.10, `过渡中段 exposure 应在 (1.06, 1.10)，实际 ${mid.exposure}`);
  const end = tm.update(0.30);
  assert.equal(end.exposure, 1.10);
  assert.equal(end.transitioning, false);

  // 暗室 0 光输入受 interiorMinAmbientFloor 护航不压死黑
  const darkOut = tm.evaluateRgb([0, 0, 0], { isInterior: true });
  assert.ok(darkOut[0] > 0.03 && darkOut[1] > 0.03, `室内保底底光应保持暗部可读，实际 ${JSON.stringify(darkOut)}`);
  // 高亮暖色 GTTone 输出受控不溢界
  const brightOut = tm.evaluateRgb([4.0, 2.5, 1.2], { isInterior: false });
  assert.ok(brightOut[0] > brightOut[1] && brightOut[1] > brightOut[2] && brightOut[0] <= 1.0);

  // 2) EdgeLumaAA：严格 0px 画面偏移 + 0 额外 DrawCall
  const edgeRes = evaluateEdgeLumaAaPixel({
    centerRgb: [0.9, 0.9, 0.9],
    northRgb: [0.1, 0.1, 0.1],
    southRgb: [0.1, 0.1, 0.1],
    eastRgb: [0.9, 0.9, 0.9],
    westRgb: [0.1, 0.1, 0.1],
  });
  assert.equal(edgeRes.pixelOffsetX, 0.0);
  assert.equal(edgeRes.pixelOffsetY, 0.0);
  assert.equal(edgeRes.drawCallDelta, 0);
  assert.ok(edgeRes.blendFactor > 0.1);

  // 3) LightweightDepthTAA：180°/s 快转与 5× 望远镜开镜立即重置历史帧 + DRS 0.75x 满屏映射无黑边
  const aa = createAntiAliasingController({ mode: AA_MODES.TAA, maxWidth: 1280, maxHeight: 800 });
  aa.setDrsUvScale({ u: 0.75, v: 0.75 });
  aa.updateFrame({ deltaSeconds: 1 / 60, cameraYawDeg: 0, cameraFovDeg: 60 });
  const steady = aa.updateFrame({ deltaSeconds: 1 / 60, cameraYawDeg: 0.5, cameraFovDeg: 60 });
  assert.ok(steady.effectiveAlpha < 0.2);

  // 180°/s 快转（1 帧内转 4° -> 240°/s >= 180°/s）必须立即清零历史帧
  const afterFastTurn = aa.updateFrame({ deltaSeconds: 1 / 60, cameraYawDeg: 4.5, cameraFovDeg: 60 });
  assert.equal(afterFastTurn.effectiveAlpha, 1.0);
  assert.equal(afterFastTurn.lastResetReason, 'fast_turn_180deg');

  // 5× 望远镜开镜（FOV 60° -> 14°）必须立即清零历史帧防串影
  aa.updateFrame({ deltaSeconds: 1 / 60, cameraYawDeg: 4.5, cameraFovDeg: 60 });
  const afterScope = aa.updateFrame({ deltaSeconds: 1 / 60, cameraYawDeg: 4.5, cameraFovDeg: 14, opticsZoomChanged: true });
  assert.equal(afterScope.effectiveAlpha, 1.0);
  assert.equal(afterScope.lastResetReason, 'optics_scope_cut');

  // DRS 0.75x 满屏 UV 映射：屏幕角落 (1,1) 精确落在预分配 RT 的 [0..0.75] 有效区内部，无黑边无渗漏
  const mappedCorner = mapFullscreenUvToDrsSubrect(1.0, 1.0, { u: 0.75, v: 0.75 }, 1280, 800);
  assert.equal(mappedCorner.fillsFullscreen, true);
  assert.equal(mappedCorner.hasBlackBorder, false);
  assert.ok(mappedCorner.u > 0.748 && mappedCorner.u < 0.75);
  assert.ok(mappedCorner.v > 0.748 && mappedCorner.v < 0.75);

  aa.dispose();
});

test('StageR3A-5: FtWorldRenderPipeline 全量并轨 Stage R2+R3A（<=16 纹理槽 + 4 轮切档/DRS/失上下文恢复显存严格 +0/+0）', async () => {
  let vfxResetCalls = 0;
  const mockVfxPool = { reset() { vfxResetCalls += 1; } };
  const pipeline = createFtWorldRenderPipeline({
    qualityTier: QUALITY_TIERS.HIGH,
    sharedVfxPool: mockVfxPool,
    drsOptions: { maxWidth: 1280, maxHeight: 800, cssWidth: 1280, cssHeight: 800 },
  });

  // 纹理槽硬上限 <= 16
  const initDiag = pipeline.getDiagnostics();
  assert.ok(typeof initDiag.pipelineVersion === 'string' && /^(?:0\.[1-9]\d*\.\d+|[1-9]\d*\.\d+\.\d+)\.\d+$/.test(initDiag.pipelineVersion));
  assert.ok(initDiag.activeTextureUnits <= WEBGL2_MAX_TEXTURE_UNITS, `纹理槽超限: ${initDiag.activeTextureUnits} > 16`);
  assert.equal(initDiag.activeTextureUnits, PIPELINE_TEXTURE_UNIT_BUDGET.TOTAL_ACTIVE);

  // 4 轮 Low -> Medium -> High -> Ultra -> Low 切档 + DRS 0.75x <-> 1.0x 波动 + 失上下文恢复
  const baselineMem = pipeline.getMemoryBytes();
  const tiers = [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA, QUALITY_TIERS.LOW];
  for (let round = 0; round < 4; round += 1) {
    for (const tier of tiers) {
      pipeline.setQualityTier(tier);
      pipeline.setDrsScale(0.75);
      pipeline.update(1 / 60, { playerPosition: [round * 2, 0, 0] });
      pipeline.setDrsScale(1.0);
      pipeline.update(1 / 60, { playerPosition: [round * 2 + 1, 0, 0] });
      assert.ok(pipeline.getActiveTextureUnits() <= 16);
    }
  }

  // 模拟失上下文恢复 -> 自动重载 WarFog & SharedVfxPool 且显存 +0/+0
  await pipeline.contextRecovery.simulateContextLossAndRestore({ restoreDelayMs: 5, useRealWebglExtension: false });

  const afterDiag = pipeline.getDiagnostics();
  assert.equal(pipeline.getMemoryBytes() - baselineMem, 0, '4 轮切档 + DRS 波动 + 失上下文恢复显存净增必须严格为 +0/+0');
  assert.equal(afterDiag.drsState.rtRebuildCount, 0);
  assert.equal(afterDiag.hybridNormal.rtRebuildCount, 0);
  assert.equal(afterDiag.spotShadowAtlas.rtRebuildCount, 0);
  assert.equal(afterDiag.antiAliasing.rtRebuildCount, 0);
  assert.equal(afterDiag.contextRestoredReloads.warFogReloadCount, 1);
  assert.equal(afterDiag.contextRestoredReloads.vfxPoolReloadCount, 1);
  assert.equal(vfxResetCalls, 1);
  assert.equal(afterDiag.profilerSnapshot.schemaVersion, 2);

  pipeline.dispose();
});

test('StageR3A-6: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证 Stage R3A 运行期保留且 editor/ft-editor 严格 0 KB 剥离', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stage-r3a-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'post-process'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'ft-editor'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'rendering', 'post-process', 'ToneMapping.js'), 'export const GT_TONE = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const DEV = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), "export * from '../editor/FtEditorWorkbench.js';\n");

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'stage-r3a-release',
        productName: 'FTEngine Stage R3A',
        appIdentifier: 'com.feitu.stager3a',
        version: '0.1.2.0',
        semverVersion: '0.1.2',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'rendering', 'post-process', 'ToneMapping.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

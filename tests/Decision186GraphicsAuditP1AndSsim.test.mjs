// Decision186GraphicsAuditP1AndSsim.test.mjs — 决策 #186 Wave 1A（T-20270101-021 · v0.35.0.0）图形审计 P1 瘦身、GFX-06 Gamma 2.2 精确校准与跨后端像素级 SSIM 对比器单测（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COLOR_GRADING_LUT_PRESETS, COLOR_GRADING_LUT_SAMPLER_CONTRACT, GLSL300_TONEMAPPING_SNIPPET,
  INTERIOR_MIN_AMBIENT_FLOOR_GUARD, TONE_MAP_OPERATORS, TONE_MAP_PRESETS, WGSL_TONEMAPPING_SNIPPET,
  createToneMappingController, evaluateAcesFilmChannel, evaluateGtToneChannel, evaluateLottesChannel,
  evaluateStripLut256x16Rgb, evaluateToneMapRgb, generateProceduralStripLut256x16, resolveColorGradingLutResource,
} from '../rendering/post-process/ToneMapping.js';
import {
  GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG, GLSL300_INTERACTIVE_FIELD_SPRING_FRAG, GLSL300_INTERACTIVE_FIELD_WAVE_FRAG,
  INTERACTIVE_FIELD_BUDGET, INTERACTIVE_FIELD_KERNELS, INTERACTIVE_FIELD_MAX_BYTES, WGSL_INTERACTIVE_FIELD_COMPUTE,
  computeInteractiveFieldDispatchDims, createLocalInteractiveField2D,
} from '../rendering/interactive-field/LocalInteractiveField2D.js';
import { createFtWaterInteractionAndPhysics } from '../rendering/water/FtWaterInteractionAndPhysics.js';
import { WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG } from '../foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js';
import {
  FT_PARITY_IMAGE_DIFF_DEFAULTS, FT_PARITY_IMAGE_DIFF_SCHEMA,
  computeDualBackendParityReport, computeParitySsimAndDelta,
} from '../rendering/parity/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const countLines = (relPath) => fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8').split(/\r?\n/).length;

function createDeterministicPatternRgba(width, height) {
  const buf = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      buf[idx] = (x * 7 + y * 3 + 24) & 255;
      buf[idx + 1] = (x * 3 + y * 9 + 40) & 255;
      buf[idx + 2] = ((x ^ y) * 5 + 64) & 255;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

test('D186-01: 图形审计 P1 胖文件模块化瘦身预算 + 0 裸 THREE.* + 0 空 catch + 0 盘符', () => {
  const budgets = [
    ['rendering/post-process/ToneMapping.js', 320],
    ['rendering/post-process/ToneMappingOperatorsAndShaders.js', 300],
    ['rendering/post-process/ToneMappingLutToolkit.js', 300],
    ['rendering/interactive-field/LocalInteractiveField2D.js', 340],
    ['rendering/interactive-field/InteractiveFieldShadersAndContracts.js', 320],
    ['rendering/interactive-field/InteractiveFieldCpuKernels.js', 320],
    ['rendering/parity/FtParityImageDiff.js', 160],
    ['foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js', 450],
    ['tests/Decision186GraphicsAuditP1AndSsim.test.mjs', 220],
  ];
  const forbiddenBrand = new RegExp('\\b' + ['nia', 'gara'].join('') + '\\b', 'i');
  for (const [rel, maxLines] of budgets) {
    const lineCount = countLines(rel);
    assert.ok(lineCount <= maxLines, `${rel} 超出行预算：${lineCount}L > ${maxLines}L`);
    if (!rel.startsWith('tests/')) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      assert.equal(/\bTHREE\./.test(src) || /from\s+['"]three['"]/.test(src), false, `${rel} 不得回流裸 THREE.*`);
      assert.equal(/catch\s*\{\s*\}/.test(src), false, `${rel} 不得包含空 catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 不得硬编码绝对盘符`);
      assert.equal(forbiddenBrand.test(src), false, `${rel} 不得包含外部商标词`);
    }
  }
});

test('D186-02: ToneMapping & LocalInteractiveField2D 100% API 零回归 + FTWater 2.2 涟漪复用 + 4 轮 +0/+0', async () => {
  assert.equal(INTERIOR_MIN_AMBIENT_FLOOR_GUARD, 0.26);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.width, 256);
  assert.ok(GLSL300_TONEMAPPING_SNIPPET.includes('ftApplyToneAndColorGrading'));
  assert.ok(WGSL_TONEMAPPING_SNIPPET.includes('ftSampleStripLut256x16'));
  assert.ok(evaluateGtToneChannel(0.5) > 0 && evaluateAcesFilmChannel(0.5) > 0 && evaluateLottesChannel(0.5) > 0);

  const lut = generateProceduralStripLut256x16(COLOR_GRADING_LUT_PRESETS.STEELBONE_MORNING.id);
  assert.equal(lut.byteLength, 16384);
  assert.equal(evaluateStripLut256x16Rgb([0.5, 0.5, 0.5], lut, 1.0).length, 3);
  assert.equal(evaluateToneMapRgb([0.0, 0.0, 0.0], { isInterior: true, operator: TONE_MAP_OPERATORS.GT_TONE })[0] > 0.05, true);

  const noComLut = await resolveColorGradingLutResource('wasteland_dusk_battle', { mode: 'no-commercial' });
  assert.equal(noComLut.source, 'procedural_fallback');
  assert.equal(noComLut.networkFetched, false);
  const brokenFetchLut = await resolveColorGradingLutResource('baihe_acid_mist', {
    fetcher: async () => { throw new Error('offline_test'); },
  });
  assert.equal(brokenFetchLut.source, 'procedural_fallback');
  assert.ok(brokenFetchLut.fallbackReason?.includes('offline_test'));

  const offCtrl = createToneMappingController({ lutEnabled: false });
  assert.equal(offCtrl.getState().colorGrading.lutMemoryBytes, 0);
  const ctrl = createToneMappingController({ initialPreset: TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN });
  ctrl.transitionToPreset('dusk_combat_rust', 0.4);
  ctrl.update(0.2);
  assert.equal(ctrl.getState().transitioning, true);
  ctrl.update(0.3);
  assert.equal(ctrl.getState().id, 'dusk_combat_rust');

  assert.equal(INTERACTIVE_FIELD_MAX_BYTES, 1048576);
  assert.equal(INTERACTIVE_FIELD_BUDGET.maxMemBytes, 1048576);
  assert.ok(GLSL300_INTERACTIVE_FIELD_WAVE_FRAG.includes('uDamping'));
  assert.ok(GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG.includes('uWindAndRecovery'));
  assert.ok(GLSL300_INTERACTIVE_FIELD_SPRING_FRAG.includes('uDecayFactor'));
  assert.ok(WGSL_INTERACTIVE_FIELD_COMPUTE.includes('csStepInteractiveField'));
  assert.equal(computeInteractiveFieldDispatchDims(256).x, 32);

  for (let round = 0; round < 4; round += 1) {
    const wave = createLocalInteractiveField2D({ kernel: INTERACTIVE_FIELD_KERNELS.WAVE, resolution: 128, worldSizeMeters: 32 });
    wave.setObstacleRectWorld(5, 6, -4, 4, true);
    wave.injectImpulse({ worldX: 0, worldZ: 0, vx: 3.5, vz: 0.4, radiusMeters: 1.5, strength: 0.9 });
    wave.step(1 / 60);
    wave.recenter(1.5, -1.0);
    wave.applyOriginShift(100, 0, -100);
    assert.equal(wave.syncRgba8UploadBuffer().byteLength, 128 * 128 * 4);
    assert.ok(Math.abs(wave.sampleWave(100, -100).height) > 0);
    assert.equal(wave.getDiagnostics().runtimeBufferAllocations, 0);
    wave.dispose();
    assert.equal(wave.getDiagnostics().interactiveFieldMemBytes, 0);
  }

  const water = createFtWaterInteractionAndPhysics({ enableInteraction: true, enableWaterPhysics: true });
  const hit = water.injectWaterImpulse(1.0, -1.0, 0.95, 1.5, { vx: 2.5, vz: 0 });
  assert.equal(hit.injected, true);
  assert.ok(hit.touchedTexels > 0);
  water.step(1 / 60, { sampleWaterSurface: () => ({ height: 0, normalX: 0, normalY: 1, normalZ: 0 }) });
  water.dispose();
});

test('D186-03: GFX-06 VirtualMeshPbrResolveWgsl 暗部 Gamma 2.2 精确解码校准', () => {
  assert.equal(WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG.includes('texAlbSrgb * texAlbSrgb'), false, '必须移除旧近似平方解码');
  assert.equal(
    WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG.includes('pow(max(texAlbSrgb, vec3<f32>(0.0)), vec3<f32>(2.2))'),
    true,
    '必须落地精确 Gamma 2.2 解码'
  );
  // 量化验证暗部 sRGB=0.25：近似平方 0.0625 较精确 2.2 (0.04736) 偏亮 +31.9%
  const approxLin = 0.25 * 0.25;
  const exactLin = Math.pow(0.25, 2.2);
  assert.ok((approxLin - exactLin) / exactLin > 0.30);
});

test('D186-04: FtParityImageDiff 像素级 SSIM 对比器（同图 1.0000 / 偏移量化 / 局部热图定位 / 4 轮复用）', () => {
  const width = 32, height = 32;
  const frameA = createDeterministicPatternRgba(width, height);
  const frameSame = new Uint8Array(frameA);
  const heatmapScratch = new Uint8Array(width * height * 4);

  const exact = computeParitySsimAndDelta(frameA, frameSame, width, height, { outHeatmapRgba: heatmapScratch });
  assert.equal(exact.schema, FT_PARITY_IMAGE_DIFF_SCHEMA);
  assert.equal(exact.ssim, 1.0);
  assert.equal(exact.minBlockSsim, 1.0);
  assert.equal(exact.maxChannelDiff, 0);
  assert.equal(exact.rmsPixelDiff, 0);
  assert.equal(exact.pixelDiffPct, 0);
  assert.equal(exact.heatmap.bins.exact, width * height);
  assert.equal(exact.withinTolerance, true);

  // 局部 8x8 区块施加 +80 亮斑偏移，验证 SSIM 下降、worstBlock 精确定位与 ParityReport 联动
  const frameShifted = new Uint8Array(frameA);
  for (let y = 8; y < 16; y += 1) {
    for (let x = 16; x < 24; x += 1) {
      const idx = (y * width + x) * 4;
      frameShifted[idx] = Math.min(255, frameShifted[idx] + 80);
      frameShifted[idx + 1] = Math.min(255, frameShifted[idx + 1] + 80);
      frameShifted[idx + 2] = Math.min(255, frameShifted[idx + 2] + 80);
    }
  }

  let prevSsim = null;
  for (let round = 0; round < 4; round += 1) {
    const res = computeParitySsimAndDelta(frameA, frameShifted, width, height, {
      windowSize: FT_PARITY_IMAGE_DIFF_DEFAULTS.windowSize,
      channelTolerance: 4,
      outHeatmapRgba: heatmapScratch,
    });
    assert.ok(res.ssim < 0.99 && res.ssim > 0.5, `期望局部偏移后 SSIM 合理下降，实际 ${res.ssim}`);
    assert.ok(res.maxChannelDiff >= 60 && res.rmsPixelDiff > 10);
    assert.equal(res.heatmap.worstBlock.x, 16);
    assert.equal(res.heatmap.worstBlock.y, 8);
    assert.ok(res.heatmap.bins.severe > 0);
    assert.equal(heatmapScratch[(8 * width + 16) * 4], 255);
    if (prevSsim !== null) assert.equal(res.ssim, prevSsim);
    prevSsim = res.ssim;
  }

  const shifted = computeParitySsimAndDelta(frameA, frameShifted, width, height);
  const report = computeDualBackendParityReport(
    { fps: 120, drawCalls: 18, triangles: 240000, sceneParityHash: 'h_d186' },
    { fps: 72, drawCalls: 62, triangles: 240000, sceneParityHash: 'h_d186' },
    { pixelDiffPct: shifted.pixelDiffPct, ssim: shifted.ssim, maxAllowedPixelDiffPct: 12.0 }
  );
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.visualParity.ssim, Number(shifted.ssim.toFixed(3)));
  assert.throws(() => computeParitySsimAndDelta(frameA, frameSame, 0, 32), RangeError);
  assert.throws(() => computeParitySsimAndDelta(new Uint8Array(8), frameSame, 32, 32), RangeError);
});

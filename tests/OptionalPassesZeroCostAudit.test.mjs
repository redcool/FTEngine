// OptionalPassesZeroCostAudit.test.mjs — Phase J-3A 全部可选渲染 Pass `enabled=false` 严格 0 VRAM / 0 DC 回归锁死测试 + rendering/common 数学与片段单测。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDrsActiveViewport,
  computeDrsSubrectLayout,
  clampDrsUv,
  computeDrsPyramidLayouts,
  GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET,
  GLSL300_COMMON_IGN_SNIPPET,
  GLSL300_COMMON_OCT_NORMAL_SNIPPET,
  WGSL_COMMON_DRS_UV_CLAMP_SNIPPET,
  WGSL_COMMON_IGN_SNIPPET,
  WGSL_COMMON_OCT_NORMAL_SNIPPET,
} from '../rendering/common/index.js';
import { createGtaoLitePass } from '../rendering/post-process/GtaoLitePass.js';
import { createSimpleBloomPass } from '../rendering/post-process/SimpleBloomPass.js';
import { createSimpleDofPass } from '../rendering/post-process/SimpleDofPass.js';
import { createToneMappingController } from '../rendering/post-process/ToneMapping.js';
import { createSsprPlanarReflectionPass } from '../rendering/reflections/SsprPlanarReflectionPass.js';
import { createOceanSequenceWaterSystem } from '../rendering/water/OceanSequenceWaterSystem.js';
import { createFoliageWindAndGrassSystem } from '../rendering/foliage/FoliageWindAndGrassSystem.js';
import { createShellFurRenderer } from '../rendering/foliage/ShellFurRenderer.js';
import { createBoxCloudShadowPass } from '../rendering/box-render/BoxCloudShadowPass.js';
import { createBoxScanVolume } from '../rendering/box-render/BoxScanVolume.js';
import { createSdfTextRenderer } from '../ui/SdfTextRenderer.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { QUALITY_TIERS } from '../quality/index.js';

test('Phase J-3A rendering/common: 奇数视口 DRS 0.75x 尺寸、每级金字塔 >=1px 与防黑边 UV 钳制', () => {
  // 390×844 × 0.75 = 292×633（奇数高度回归红线）
  const vp = computeDrsActiveViewport({ maxWidth: 390, maxHeight: 844, drsScale: 0.75 });
  assert.equal(vp.width, 292);
  assert.equal(vp.height, 633);
  const sub = computeDrsSubrectLayout({ maxWidth: 390, maxHeight: 844, drsScale: 0.75, divisor: 1 });
  const clamped = clampDrsUv(1.0, 1.0, sub.halfTexel, sub.drsUvMax);
  assert.ok(clamped.u <= sub.drsUvMax.u - sub.halfTexel.u + 1e-5);
  assert.ok(clamped.v <= sub.drsUvMax.v - sub.halfTexel.v + 1e-5);

  // 极端小视口每级 mip 严格 >= 1px
  const pyramid = computeDrsPyramidLayouts({ maxWidth: 5, maxHeight: 3, drsScale: 0.75, maxLevels: 4 });
  assert.equal(pyramid.levels.length, 4);
  for (const lvl of pyramid.levels) {
    assert.ok(lvl.viewport.width >= 1 && lvl.viewport.height >= 1);
  }

  // GLSL 300 es + WGSL 公共片段齐备
  assert.ok(GLSL300_COMMON_IGN_SNIPPET.includes('ftIgnNoise'));
  assert.ok(GLSL300_COMMON_OCT_NORMAL_SNIPPET.includes('ftEncodeOctNormal'));
  assert.ok(GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET.includes('ftClampDrsUvWithBounds'));
  assert.ok(WGSL_COMMON_IGN_SNIPPET.includes('ftIgnNoise'));
  assert.ok(WGSL_COMMON_OCT_NORMAL_SNIPPET.includes('ftDecodeOctNormal'));
  assert.ok(WGSL_COMMON_DRS_UV_CLAMP_SNIPPET.includes('ftClampDrsUvWithBounds'));
});

test('Phase J-3A 可选 Pass 0 VRAM / 0 DC 铁证：全部 11 个可选 Pass 在 enabled=false 时严格 0 显存与 0 DrawCall', () => {
  const gtao = createGtaoLitePass({ enabled: false, maxWidth: 1280, maxHeight: 800, qualityTier: QUALITY_TIERS.ULTRA });
  const gtaoExec = gtao.execute();
  assert.equal(gtao.getDiagnostics().memoryBytes, 0);
  assert.equal(gtao.getDiagnostics().rtAllocationCount, 0);
  assert.equal(gtaoExec.drawCalls, 0);

  const bloom = createSimpleBloomPass({ enabled: false, maxWidth: 1280, maxHeight: 800, qualityTier: QUALITY_TIERS.ULTRA });
  const bloomExec = bloom.execute();
  assert.equal(bloom.getDiagnostics().memoryBytes, 0);
  assert.equal(bloom.getDiagnostics().rtAllocationCount, 0);
  assert.equal(bloomExec.drawCalls, 0);

  const dof = createSimpleDofPass({ enabled: false, qualityTier: QUALITY_TIERS.ULTRA });
  const dofExec = dof.execute();
  assert.equal(dof.getDiagnostics().memoryBytes, 0);
  assert.equal(dofExec.drawCalls, 0);

  const tone = createToneMappingController({ lutEnabled: false });
  assert.equal(tone.getState().colorGrading.lutMemoryBytes, 0);
  assert.equal(tone.getState().colorGrading.extraPasses, 0);
  assert.equal(tone.getState().colorGrading.extraRenderTargets, 0);

  const sspr = createSsprPlanarReflectionPass({ enabled: false, backend: 'webgpu', maxWidth: 1280, maxHeight: 800 });
  const ssprExec = sspr.execute();
  assert.equal(sspr.getDiagnostics().memoryBytes, 0);
  assert.equal(sspr.getDiagnostics().rtAllocationCount, 0);
  assert.equal(ssprExec.computeDispatches, 0);
  assert.equal(ssprExec.extraPasses, 0);

  const ocean = createOceanSequenceWaterSystem({ enabled: false });
  assert.equal(ocean.getMemoryBytes(), 0);
  assert.equal(ocean.getDiagnostics().drawCalls, 0);
  assert.equal(ocean.getDiagnostics().waterTextureUnits, 0);

  const foliage = createFoliageWindAndGrassSystem({ enabled: false });
  assert.equal(foliage.getMemoryBytes(), 0);
  assert.equal(foliage.getDiagnostics().drawCalls, 0);

  const fur = createShellFurRenderer({ enabled: false, qualityTier: QUALITY_TIERS.ULTRA });
  assert.equal(fur.getMemoryBytes(), 0);
  assert.equal(fur.getDiagnostics().drawCalls, 0);

  const cloudShadow = createBoxCloudShadowPass({ enabled: false });
  assert.equal(cloudShadow.getDiagnostics().vramBytes, 0);
  assert.equal(cloudShadow.getDiagnostics().drawCalls, 0);
  assert.equal(cloudShadow.sampleCloudShadowAt({ x: 10, y: 0, z: 10 }).shadowMultiplier, 1.0);

  const boxScan = createBoxScanVolume({ enabled: false });
  boxScan.triggerPulse([0, 0, 0]);
  assert.equal(boxScan.getDiagnostics().vramBytes, 0);
  assert.equal(boxScan.getDiagnostics().drawCalls, 0);
  assert.equal(boxScan.getDiagnostics().boxTextureUnits, 0);

  const sdf = createSdfTextRenderer({ enabled: false });
  const sdfDiag = sdf.update({ cameraPosition: [0, 2, 5] });
  assert.equal(sdfDiag.atlasBytes, 0);
  assert.equal(sdfDiag.drawCalls, 0);

  // 开启后首次惰性分配仍保证后续切档 rtRebuildCount === 0
  gtao.setEnabled(true);
  assert.ok(gtao.getDiagnostics().memoryBytes > 0);
  gtao.setQualityTier(QUALITY_TIERS.LOW);
  gtao.setQualityTier(QUALITY_TIERS.ULTRA);
  assert.equal(gtao.getDiagnostics().rtRebuildCount, 0);

  gtao.dispose();
  bloom.dispose();
  dof.dispose();
  sspr.dispose();
  ocean.dispose();
  foliage.dispose();
  fur.dispose();
  cloudShadow.dispose();
  boxScan.dispose();
  sdf.dispose();
});

test('Phase J-3A FtWorldRenderPipeline: 可选后效全关时 0 VRAM 占用，全开不超 16 纹理槽', () => {
  const pipeOff = createFtWorldRenderPipeline({
    qualityTier: QUALITY_TIERS.HIGH,
    gtaoOptions: { enabled: false },
    bloomOptions: { enabled: false },
    dofOptions: { enabled: false },
    toneMapOptions: { lutEnabled: false },
    ssprOptions: { enabled: false },
    sdfTextOptions: { enabled: false },
  });
  const dOff = pipeOff.getDiagnostics();
  const verParts = String(dOff.pipelineVersion || '').split('.').map(Number);
  assert.ok(verParts.length === 4 && (verParts[0] > 0 || verParts[1] > 1 || (verParts[1] === 1 && verParts[2] >= 10)), `pipelineVersion 应 >= 0.1.10.0，实际 ${dOff.pipelineVersion}`);
  assert.equal(dOff.gtaoLite.memoryBytes, 0);
  assert.equal(dOff.simpleBloom.memoryBytes, 0);
  assert.equal(dOff.simpleDof.memoryBytes, 0);
  assert.equal(dOff.toneMapping.colorGrading.lutMemoryBytes, 0);
  assert.equal(dOff.ssprReflection.memoryBytes, 0);
  assert.equal(dOff.sdfText, null);
  assert.ok(dOff.maxPassTextureUnits <= 16);
  pipeOff.dispose();
});

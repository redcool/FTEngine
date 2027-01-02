// Decision192ShadowColorAndDualCutout.test.mjs — 决策 #192 Wave 1A 回归单测（<=240L）。
// 覆盖：全光源统一 Shadow Color（WGSL+GLSL+Atlas+兼容 shadowStrength）+ 双模镂空/透光阴影（1024² r8unorm 0-discard 乘法透光图 + 默认关 shadowCasterCutoff）+ 瘦身行预算守门。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SHADOW_COLOR,
  normalizeShadowColor,
  evaluateShadowColorFactorCpu,
  unpackShadowColorRgb24Float,
  combineOpaqueAndTransmittanceShadow,
  FT_SHADOW_TRANSMITTANCE_DEFAULTS,
  FT_SHADOW_TRANSMITTANCE_VRAM_BYTES,
  buildShadowTransmittancePipelineConfig,
  evaluateTransmittanceStackCpu,
  shouldRunShadowCasterCutoff,
  WGSL_FT_SHADOW_TRANSMITTANCE_PASS,
  GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG,
  WGSL_FT_SHADOW_CASTER_CUTOFF_PASS,
  createFtShadowTransmittanceAndCutoffPass,
} from '../foundation/shadows/index.js';
import { WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG, WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE } from '../foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js';
import { WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE } from '../foundation/virtual-mesh/WebGpuTileMaterialResolve.js';
import { WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE } from '../foundation/virtual-mesh/WebGpuScreenSpaceShadowPass.js';
import { packAdditionalDirLightsToFloat32, writeVmResolveUniforms } from '../foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js';
import { SHADOW_ATLAS_META_STRIDE_F32, allocateAdaptiveShadowAtlasTiles } from '../foundation/virtual-mesh/FtShadowAtlasAllocator.js';
import { buildPerspectiveLightViewProj, buildDualParaboloidLightMatrix, computeDualSpotAxes } from '../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';
import { GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET, createFtPbrLocalLightUniforms, writeFtPbrLocalLightSlot } from '../rendering/pbr/FtPbrLocalLightsSnippet.js';
import { createThreeAdditionalLightShadowAtlas } from '../rendering/shadows/ThreeAdditionalLightShadowAtlas.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockGpu() {
  const stats = { liveTextures: 0, liveBuffers: 0, renderPasses: 0, createdTrans1024: 0 };
  const device = {
    createTexture(desc) {
      stats.liveTextures += 1;
      if (desc?.size?.[0] === 1024 && desc?.format === 'r8unorm') stats.createdTrans1024 += 1;
      let dead = false;
      return { label: desc?.label, size: desc?.size, format: desc?.format, createView: () => ({ tex: desc?.label }), destroy() { if (!dead) { dead = true; stats.liveTextures -= 1; } } };
    },
    createBuffer(desc) {
      stats.liveBuffers += 1;
      let dead = false;
      return { label: desc?.label, size: desc?.size, destroy() { if (!dead) { dead = true; stats.liveBuffers -= 1; } } };
    },
    createSampler: (desc) => ({ label: desc?.label }),
    queue: { writeTexture() {}, writeBuffer() {} },
  };
  const encoder = { beginRenderPass: () => { stats.renderPasses += 1; return { end() {} }; } };
  return { device, encoder, stats };
}

test('D192-01: 全光源统一 Shadow Color（边界/染色/兼容 shadowStrength）+ WebGPU/WebGL2 双端写入', () => {
  assert.deepEqual([...DEFAULT_SHADOW_COLOR], [0, 0, 0]);
  assert.deepEqual(evaluateShadowColorFactorCpu(0.0, [0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(evaluateShadowColorFactorCpu(1.0, [0, 0, 0]), [1, 1, 1]);
  assert.deepEqual(evaluateShadowColorFactorCpu(0.0, [0.5, 0.5, 0.5]), [0.5, 0.5, 0.5]);
  assert.deepEqual(evaluateShadowColorFactorCpu(0.0, [1, 1, 1]), [1, 1, 1]);
  assert.deepEqual(evaluateShadowColorFactorCpu(0.0, [0.15, 0.28, 0.52]), [0.15, 0.28, 0.52]);
  assert.deepEqual(evaluateShadowColorFactorCpu(1.0, [0.15, 0.28, 0.52]), [1, 1, 1]);

  // 旧标量 shadowStrength 向后兼容映射为 [1-s, 1-s, 1-s]
  const legacy = normalizeShadowColor(undefined, 0.6);
  assert.ok(Math.abs(legacy[0] - 0.4) < 1e-6 && Math.abs(legacy[1] - 0.4) < 1e-6 && Math.abs(legacy[2] - 0.4) < 1e-6);
  assert.ok(Math.abs(evaluateShadowColorFactorCpu(0.0, undefined, 0.6)[0] - 0.4) < 1e-6);

  // WebGPU Resolve Uniform 保持严格 1456 B 并写入主太阳与 3 辅助平行光 shadowColor
  const addDirF32 = new Float32Array(24), addDirShColF32 = new Float32Array(12);
  const packed = packAdditionalDirLightsToFloat32([
    { direction: [0, 1, 0], intensity: 2.0, shadowColor: [0.15, 0.28, 0.52] },
    { direction: [1, 1, 0], intensity: 1.2, shadowStrength: 0.5 },
  ], addDirF32, addDirShColF32);
  assert.equal(packed.activeCount, 2);
  assert.ok(Math.abs(addDirShColF32[0] - 0.15) < 1e-6 && Math.abs(addDirShColF32[2] - 0.52) < 1e-6);
  assert.ok(Math.abs(addDirShColF32[4] - 0.5) < 1e-6);

  const resolveBuf = new ArrayBuffer(1456), resolveF32 = new Float32Array(resolveBuf), resolveU32 = new Uint32Array(resolveBuf);
  let writtenBytes = 0;
  writeVmResolveUniforms({
    device: { queue: { writeBuffer: (_b, _o, buf) => { writtenBytes = buf.byteLength; } } },
    resolveUniformGpu: {}, resolveBuf, resolveF32, resolveU32, effVp: new Float32Array(16), csmMats: null,
    csm: { splits: [52, 165, 440], shadowMapSize: 1024, lastHalfExtents: [30, 100, 300], lastZSpans: [200, 500, 1200] },
    rtW: 1280, rtH: 720, curViewMode: 0, csmEnabled: true, curShadowFilter: 2,
    camPos3: [0, 5, 10], curFog: 0.002, curSunDir: [0.4, 0.8, 0.4], curSunInt: 3.0, sunColor: [1, 1, 1], curPcfRad: 1.15, curTimeSec: 0,
    ssShadowEnabled: true, curPcssSoftness: 1, curPcssMaxPen: 6, camFwdScratch: [0, 0, -1], orthoFlag: false,
    addDirLights: addDirF32, addDirShadowColors: addDirShColF32, sunShadowColor: [0.15, 0.28, 0.52], shadowTransmittanceEnabled: true,
  });
  assert.equal(writtenBytes, 1456);
  assert.ok(Math.abs(resolveF32[292] - 0.15) < 1e-6 && Math.abs(resolveF32[293] - 0.28) < 1e-6 && Math.abs(resolveF32[294] - 0.52) < 1e-6);
  assert.equal(resolveF32[295], 1.0);
  assert.ok(Math.abs(resolveF32[296] - 0.15) < 1e-6 && Math.abs(resolveF32[300] - 0.5) < 1e-6);

  // WebGPU Shadow Atlas 保持 6×64 零显存增量（stride=24，rect.w 精确无损打包 RGB888 shadowColor），且 [1,1,1] 纯白自动跳过
  assert.equal(SHADOW_ATLAS_META_STRIDE_F32, 24);
  const plan = allocateAdaptiveShadowAtlasTiles({
    additionalDirLights: [{ id: 'd1', direction: [0, 1, 0], intensity: 1.5, shadowColor: [0.2, 0.3, 0.5] }],
    localLights: [
      { id: 'sp1', type: 'spot', position: [0, 6, 0], direction: [0, -1, 0], radius: 18, intensity: 4, castShadow: true, shadowColor: [0.1, 0.2, 0.4] },
      { id: 'pt1', type: 'point', position: [4, 5, 0], radius: 16, intensity: 4, castShadow: true, shadowStrength: 0.7 },
      { id: 'skipWhite', type: 'spot', position: [8, 5, 0], radius: 16, intensity: 4, castShadow: true, shadowColor: [1, 1, 1] },
    ],
    buildSpotVp: buildPerspectiveLightViewProj, buildDpMat: buildDualParaboloidLightMatrix, computeDualAxes: computeDualSpotAxes,
  });
  assert.equal(plan.dirShadowCount, 1);
  assert.equal(plan.localShadowCount, 2, '纯白 [1,1,1] 阴影色 0% 无影不占瓦片');
  const dCol = unpackShadowColorRgb24Float(plan.metaFloat32[19]);
  const spCol = unpackShadowColorRgb24Float(plan.metaFloat32[24 + 19]);
  const ptCol = unpackShadowColorRgb24Float(plan.metaFloat32[2 * 24 + 19]);
  assert.ok(dCol.hasColor && Math.abs(dCol.color[0] - 0.2) < 0.01 && Math.abs(dCol.color[2] - 0.5) < 0.01);
  assert.ok(spCol.hasColor && Math.abs(spCol.color[0] - 0.1) < 0.01 && Math.abs(spCol.color[2] - 0.4) < 0.01);
  assert.ok(ptCol.hasColor && Math.abs(ptCol.color[0] - 0.3) < 0.01, '旧 shadowStrength=0.7 映射为 0.3 灰影');

  // WebGL2 FtPbrLocalLightsSnippet + ThreeAdditionalLightShadowAtlas 同步 uFtLocalLightsShadowColor
  assert.ok(GLSL300_FT_PBR_LOCAL_LIGHTS_SNIPPET.includes('ftEvalAdditionalLightShadowColorGlsl'));
  const glUniforms = createFtPbrLocalLightUniforms();
  writeFtPbrLocalLightSlot(glUniforms, 0, { position: [1, 3, 2], intensity: 5, radius: 12, shadowTileIndex: 0, shadowColor: [0.15, 0.28, 0.52] });
  assert.ok(Math.abs(glUniforms.uFtLocalLightsShadowColor.value[0].x - 0.15) < 1e-6 && Math.abs(glUniforms.uFtLocalLightsShadowColor.value[0].z - 0.52) < 1e-6);
  const atlas = createThreeAdditionalLightShadowAtlas();
  atlas.upsertLight({ id: 'gl_spot', type: 'spot', position: [0, 5, 0], direction: [0, -1, 0], intensity: 6, radius: 15, shadowColor: [0.25, 0.35, 0.65] });
  atlas.syncToFtPbrMaterials({ uniforms: glUniforms });
  assert.ok(Math.abs(glUniforms.uFtLocalLightsShadowColor.value[0].x - 0.25) < 1e-6 && Math.abs(glUniforms.uFtLocalLightsShadowColor.value[0].z - 0.65) < 1e-6);
  atlas.dispose();
});

test('D192-02: Mode 1 默认开 1024² r8unorm 0-discard 乘法透光图、空队列 0ms 跳过与 4 轮 +0/+0', () => {
  assert.equal(FT_SHADOW_TRANSMITTANCE_DEFAULTS.enabled, true);
  assert.equal(FT_SHADOW_TRANSMITTANCE_DEFAULTS.format, 'r8unorm');
  assert.equal(FT_SHADOW_TRANSMITTANCE_VRAM_BYTES, 1024 * 1024);
  assert.ok(FT_SHADOW_TRANSMITTANCE_VRAM_BYTES <= Math.round(1.05 * 1024 * 1024));

  const cfg = buildShadowTransmittancePipelineConfig({ reversedZ: false });
  assert.equal(cfg.textureDesc.byteLength, 1024 * 1024);
  assert.equal(cfg.depthStencil.depthWriteEnabled, false);
  assert.equal(cfg.depthStencil.depthCompare, 'less-equal');
  assert.equal(buildShadowTransmittancePipelineConfig({ reversedZ: true }).depthStencil.depthCompare, 'greater-equal');
  assert.equal(cfg.colorTarget.blend.color.srcFactor, 'zero');
  assert.equal(cfg.colorTarget.blend.color.dstFactor, 'src');

  // 严守 Mode 1 零 discard 保 TBDR Early-Z
  assert.ok(!/\bdiscard\b/i.test(WGSL_FT_SHADOW_TRANSMITTANCE_PASS), 'Mode 1 WGSL 严禁出现 discard');
  assert.ok(!/\bdiscard\b/i.test(GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG), 'Mode 1 GLSL 严禁出现 discard');

  // 硬件乘法叠乘：两层 0.5 透光 = 0.25，与不透明阴影一步合流
  const t2 = evaluateTransmittanceStackCpu([{ alpha: 0.5, shadowOpacity: 1.0 }, { alpha: 0.5, shadowOpacity: 1.0 }]);
  assert.ok(Math.abs(t2 - 0.25) < 1e-6);
  assert.ok(Math.abs(combineOpaqueAndTransmittanceShadow(0.8, t2) - 0.2) < 1e-6);

  // 空队列严格 0ms 跳过且懒分配 0 张 1024² 纹理；有透光体时执行；4 轮 +0/+0
  const { device, encoder, stats } = createMockGpu();
  for (let round = 0; round < 4; round += 1) {
    const pass = createFtShadowTransmittanceAndCutoffPass({ device });
    assert.equal(pass.isTransmittanceEnabled(), true);
    const skip = pass.encodeTransmittancePass(encoder, { casters: [] });
    assert.equal(skip.executed, false);
    assert.equal(skip.skippedEmptyQueue, true);
    assert.equal(skip.gpuMs, 0);
    assert.equal(stats.renderPasses, round);
    assert.equal(stats.createdTrans1024, round);

    const run = pass.encodeTransmittancePass(encoder, { lightVP: new Float32Array(16), casters: [{ id: 'foliage_0', shadowOpacity: 0.6 }] });
    assert.equal(run.executed, true);
    assert.equal(run.casterCount, 1);
    assert.equal(pass.getStats().storageBufferCount, 0);
    pass.dispose();
    assert.equal(pass.getStats().allocatedGpuResources, 0);
  }
  assert.equal(stats.liveTextures, 0);
  assert.equal(stats.liveBuffers, 0);
});

test('D192-03: Mode 2 默认关 shadowCasterCutoff（2450-2500 队列 + Cascade 1/2 降载）与主渲染器 API', () => {
  assert.ok(WGSL_FT_SHADOW_CASTER_CUTOFF_PASS.includes('discard'));
  assert.equal(shouldRunShadowCasterCutoff().active, false);
  assert.equal(shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, renderQueue: 2000, cascadeIndex: 0 }).reason, 'outside_alpha_test_queue_range');
  assert.equal(shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, renderQueue: 3000, cascadeIndex: 0 }).reason, 'outside_alpha_test_queue_range');
  assert.equal(shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, renderQueue: 2450, cascadeIndex: 0 }).active, true);
  assert.equal(shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, renderQueue: 2450, cascadeIndex: 1 }).reason, 'far_cascade_offloaded');
  assert.equal(shouldRunShadowCasterCutoff({ shadowCasterCutoff: 0.5, renderQueue: 2450, cascadeIndex: 2 }).reason, 'far_cascade_offloaded');

  const ctrl = createFtShadowTransmittanceAndCutoffPass();
  assert.equal(ctrl.getInstanceShadowCasterCutoff(7), 0);
  ctrl.setInstanceShadowCasterCutoff(7, 0.45, { renderQueue: 2460 });
  assert.equal(ctrl.getActiveCutoutCasters(0).length, 1);
  assert.equal(ctrl.getActiveCutoutCasters(1).length, 0);
  assert.equal(ctrl.getActiveCutoutCasters(2).length, 0);
  ctrl.setInstanceShadowCasterCutoff(7, 0);
  assert.equal(ctrl.getActiveCutoutCasters(0).length, 0);
  ctrl.dispose();

  // WGSL 集成契约校验
  assert.ok(WGSL_VIRTUAL_MESH_FT_PBR_RESOLVE_FRAG.includes('sunShadowColorAndMode'));
  assert.ok(WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE.includes('shadowMobilityFilter'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ftApplyShadowColor') && WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('ftLoadAtlasTileShadowColor'));
  assert.ok(WGSL_VM_SCREEN_SPACE_SHADOW_COMPUTE.includes('ftSampleShadowTransmittance'));
});

test('D192-04: 瘦身行预算（<=360L）、L0 纯度、双零红线、零盘符与零外部商标词守门', () => {
  const checked = [
    ['foundation/shadows/FtShadowColorMath.js', 140, true],
    ['foundation/shadows/FtShadowCutoutShaders.js', 150, true],
    ['foundation/shadows/FtShadowTransmittanceAndCutoff.js', 260, true],
    ['foundation/shadows/index.js', 45, true],
    ['foundation/virtual-mesh/VirtualMeshShadowPassWgsl.js', 160, false],
    ['foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js', 360, false],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 360, false],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererControls.js', 180, false],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420, false],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450, false],
    ['foundation/virtual-mesh/WebGpuScreenSpaceShadowPass.js', 420, false],
    ['tests/Decision192ShadowColorAndDualCutout.test.mjs', 240, false],
  ];
  const tm = ['nia', 'gara'].join('');
  for (const [rel, maxL, strictLeafL0] of checked) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 行数 ${lines} 超出预算 ${maxL}`);
    assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), `${rel} 禁空 catch`);
    assert.ok(!/\bTHREE\./.test(src) && !/from\s+['"]three['"]/.test(src), `${rel} 禁裸 THREE`);
    assert.ok(!/[A-Za-z]:\\/.test(src), `${rel} 禁硬编码盘符`);
    assert.ok(!src.toLowerCase().includes(tm), `${rel} 禁外部商标词`);
    if (strictLeafL0) {
      assert.ok(!/from\s+['"]\.\.\//.test(src), `${rel} L0 叶模块禁跨目录 ../ 导入`);
      assert.ok(!/\b(?:document|window)\./.test(src), `${rel} L0 禁 DOM`);
    }
  }
  const ctrlSrc = fs.readFileSync(path.join(ROOT, 'foundation/virtual-mesh/WebGpuVirtualMeshRendererControls.js'), 'utf8');
  for (const api of ['setSunShadowColor', 'setShadowTransmittanceEnabled', 'setInstanceShadowCasterCutoff']) {
    assert.ok(ctrlSrc.includes(api), `控制面缺少 API: ${api}`);
  }
});

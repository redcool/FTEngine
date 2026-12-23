// V0880FtPbrWaterFurAndAntiPop.test.mjs — FTEngine v0.8.8.0 pbr1 全能 FT_PBR + PowerWater 真折射 + PowerFur AlphaTest/WBOIT 双模回归单测。

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FT_PBR_MODES,
  normalizeFtPbrMode,
  evaluateThinFilmCpu,
  evaluateGgxAnisoCpu,
  evaluateCharlieDCpu,
  createStandaloneFtPbrMaterial,
  FT_PBR_VARIANT_CATALOG,
  FT_PBR_MAX_VARIANT_BUDGET,
  auditOpaqueVariantEarlyZ,
} from '../rendering/pbr/index.js';
import {
  evaluatePowerWaterDepthAndRefractionCpu,
  mountOceanWaterToThree,
} from '../rendering/water/index.js';
import {
  FUR_ALPHA_MODES,
  FUR_EDGE_MODES,
  evaluatePowerFurAlphaCpu,
  mountShellFurToThree,
} from '../rendering/foliage/index.js';

test('TC-V088-01: FT_PBR 对标 pbr1 全能着色（GGX Aniso / CharlieD / ThinFilm / 3层 4S / Simple Parallax）且严守 6/10 变体与不透明 0-discard', () => {
  assert.equal(normalizeFtPbrMode('aniso'), FT_PBR_MODES.ANISO);
  assert.equal(normalizeFtPbrMode('hair'), FT_PBR_MODES.ANISO);
  assert.equal(normalizeFtPbrMode('charlie'), FT_PBR_MODES.CHARLIE);
  assert.equal(normalizeFtPbrMode('cloth'), FT_PBR_MODES.CHARLIE);

  const tf0 = evaluateThinFilmCpu(0.15, { scale: 1.8, offset: 0, saturate: 0.9, brightness: 0.95 });
  const tf1 = evaluateThinFilmCpu(0.75, { scale: 1.8, offset: 0, saturate: 0.9, brightness: 0.95 });
  assert.ok(Math.hypot(tf0[0] - tf1[0], tf0[1] - tf1[1], tf0[2] - tf1[2]) > 0.25, 'ThinFilm 掠射角应产生明显虹彩色移');

  const anisoPeak = evaluateGgxAnisoCpu(0.0, 0.0, 1.0, -0.25);
  const anisoOff = evaluateGgxAnisoCpu(0.85, 0.1, 0.5, -0.25);
  assert.ok(anisoPeak > anisoOff * 3, 'GGX Aniso 应在法向高光峰显著强于偏轴');

  const charlieEdge = evaluateCharlieDCpu(0.7, 0.2);
  const charlieCenter = evaluateCharlieDCpu(0.7, 0.99);
  assert.ok(charlieEdge > charlieCenter, 'CharlieD 绒面高光应在掠射/绒毛边缘增强');

  const wrap = createStandaloneFtPbrMaterial({
    pbrMode: 'aniso', anisoRough: -0.2, anisoShift: 0.15,
    thinFilmStrength: 0.8, parallaxHeight: 0.04, sssStrength: 0.6, sssBackStrength: 0.7,
  });
  assert.equal(wrap.uniforms.uPbrMode.value, FT_PBR_MODES.ANISO);
  assert.equal(wrap.uniforms.uThinFilmStrength.value, 0.8);
  assert.equal(wrap.setPbrMode('charlie'), FT_PBR_MODES.CHARLIE);
  wrap.dispose();

  // 严守 <= 10 变体预算与 Opaque 0-discard Early-Z 铁律
  assert.equal(FT_PBR_VARIANT_CATALOG.length, 6);
  assert.ok(FT_PBR_VARIANT_CATALOG.length <= FT_PBR_MAX_VARIANT_BUDGET);
  for (const v of FT_PBR_VARIANT_CATALOG) {
    if (!v.hasDiscard) {
      assert.equal(auditOpaqueVariantEarlyZ(v.fragmentShader).passed, true, `不透明变体 ${v.id} 含禁用 discard`);
    }
  }
});

test('TC-V088-02: FT_Water PowerWater 真折射防前景穿帮守卫 + Beer-Lambert 水深吸收 + 4 轮挂卸 +0/+0', () => {
  const clear = evaluatePowerWaterDepthAndRefractionCpu({ surfaceLinearZ: 10, bedLinearZ: 12, refractedBedLinearZ: 12.1 });
  assert.equal(clear.foregroundOccluded, false);
  assert.ok(clear.appliedOffset[0] !== 0 && clear.beerLambertTransmit > 0.5 && clear.causticsFactor > 0.2);

  // 前景石柱比水面更浅（refractedBedLinearZ < surfaceLinearZ），必须回退偏移防拉扯穿帮！
  const blocked = evaluatePowerWaterDepthAndRefractionCpu({ surfaceLinearZ: 10, bedLinearZ: 12, refractedBedLinearZ: 7.5 });
  assert.equal(blocked.foregroundOccluded, true);
  assert.deepEqual(blocked.appliedOffset, [0, 0]);

  let dispCount = 0, allocCount = 0;
  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Color { constructor(h) { this.hex = h; } }
  class DataTexture { constructor() { allocCount += 1; } dispose() { dispCount += 1; } }
  class DataArrayTexture extends DataTexture {}
  class PlaneGeometry { constructor() { allocCount += 1; } rotateX() {} dispose() { dispCount += 1; } }
  class ShaderMaterial { constructor(o) { allocCount += 1; this.uniforms = o.uniforms; } dispose() { dispCount += 1; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.position = new Vector3(); this.visible = true; } }
  const THREE = { Vector2, Vector3, Color, DataTexture, DataArrayTexture, PlaneGeometry, ShaderMaterial, Mesh, RGBAFormat: 1, UnsignedByteType: 2, RepeatWrapping: 3, LinearFilter: 4 };
  const scene = { add() {}, remove() {} };

  for (let r = 0; r < 4; r += 1) {
    const w = mountOceanWaterToThree({ THREE, scene, enabled: true, resolution: 16, layerCount: 8 });
    assert.equal(w.setSceneCaptureTextures({ id: 'c' }, { id: 'd' }, 0.5, 200, 1280, 720), true);
    assert.equal(w.material.uniforms.uHasSceneCapture.value, 1.0);
    w.dispose();
  }
  assert.equal(allocCount, dispCount, 'FT_Water 4 轮挂卸显存资源必须严格 +0/+0');
});

test('TC-V088-03: FT_Fur PowerFur AlphaTest 与 WBOIT AlphaBlend 双模评估 + softEdge/bottomClump 切换', () => {
  const aTestTip = evaluatePowerFurAlphaCpu({ layerH: 0.9, noise: 0.2, alphaMode: FUR_ALPHA_MODES.ALPHA_TEST, cutoff: 0.35 });
  assert.equal(aTestTip.discarded, true);

  const wboitSoft = evaluatePowerFurAlphaCpu({ layerH: 0.5, noise: 0.6, edgeMode: FUR_EDGE_MODES.SOFT_EDGE, alphaMode: FUR_ALPHA_MODES.ALPHA_BLEND_WBOIT });
  assert.equal(wboitSoft.usesWboit, true);
  assert.equal(wboitSoft.discarded, false);
  assert.ok(wboitSoft.alpha > 0 && wboitSoft.alpha <= 1);

  const coreBase = evaluatePowerFurAlphaCpu({ layerH: 0.05, noise: 0.0, alphaMode: FUR_ALPHA_MODES.ALPHA_BLEND_WBOIT });
  assert.equal(coreBase.alpha, 1.0, '最底层毛发必须不透明实底防露穿');

  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Matrix4 {}
  class Group { constructor() { this.position = new Vector3(); this.children = []; } add(c) { this.children.push(c); } }
  class SphereGeometry { constructor() { this.attributes = { position: { array: new Float32Array(12) } }; } dispose() {} }
  class ShaderMaterial { constructor(o) { this.uniforms = o.uniforms; this.userData = {}; } dispose() {} }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.visible = true; } }
  class InstancedMesh extends Mesh { constructor(g, m, c) { super(g, m); this.count = c; this.instanceMatrix = { needsUpdate: false }; } setMatrixAt() {} dispose() {} }
  const THREE = { Vector2, Vector3, Matrix4, Group, SphereGeometry, ShaderMaterial, Mesh, InstancedMesh, FrontSide: 0, DoubleSide: 2, NormalBlending: 1 };
  const fur = mountShellFurToThree({ THREE, scene: { add() {}, remove() {} }, qualityTier: 'ultra', shellLayers: 12, alphaMode: FUR_ALPHA_MODES.ALPHA_BLEND_WBOIT });
  assert.equal(fur.getDiagnostics().transparentPass, 'wboit');
  assert.equal(fur.getDiagnostics().activeLayerCount, 12);
  assert.equal(fur.setAlphaMode(FUR_ALPHA_MODES.ALPHA_TEST), FUR_ALPHA_MODES.ALPHA_TEST);
  assert.equal(fur.getDiagnostics().transparentPass, 'opaque_cutout');
  fur.dispose();
});

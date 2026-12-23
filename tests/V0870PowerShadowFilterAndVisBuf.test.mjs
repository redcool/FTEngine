// V0870PowerShadowFilterAndVisBuf.test.mjs — FTEngine v0.8.7.0 PowerXXX 左上角 3-Tap/5-Tap WebGL2 FT_PBR/CSM 阴影滤波 + 6 变体零 discard 防火墙回归单测。

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SHADOW_FILTER_MODES,
  normalizeShadowFilterMode,
  evaluatePowerShadowFilterCpu,
  GLSL300_CSM_STATIC_DYNAMIC_SNIPPET,
  WGSL_CSM_STATIC_DYNAMIC_SNIPPET,
  createEventDrivenCsmShadowSystem,
  installThreePowerShadowFilterPatch,
  restoreThreeShadowFilterPatch,
  mountCsmShadowsToThree,
} from '../rendering/shadows/index.js';
import {
  FT_PBR_VARIANT_CATALOG,
  FT_PBR_MAX_VARIANT_BUDGET,
  auditOpaqueVariantEarlyZ,
} from '../rendering/pbr/FtPbrVariantMatrix.js';

test('TC-SHD-01: PowerXXX 阴影滤波 CPU/GLSL/WGSL 同源权重校验（3-Tap=0.2/0.4/0.4，5-Tap=0.2/0.25/0.25/0.15/0.15）', () => {
  assert.equal(normalizeShadowFilterMode('power3'), SHADOW_FILTER_MODES.POWER_3TAP);
  assert.equal(normalizeShadowFilterMode('power5'), SHADOW_FILTER_MODES.POWER_5TAP);
  assert.equal(normalizeShadowFilterMode('hard'), SHADOW_FILTER_MODES.HARD_1TAP);
  assert.equal(normalizeShadowFilterMode('pcf9'), SHADOW_FILTER_MODES.PCF_9TAP);

  const w3 = evaluatePowerShadowFilterCpu({ c0: 1, cLeft: 0, cTop: 1 }, 'power3');
  assert.ok(Math.abs(w3 - 0.6) < 1e-6, `Power 3-Tap 权重应为 0.2+0.4=0.6，实际 ${w3}`);
  const w5 = evaluatePowerShadowFilterCpu({ c0: 1, cLeft: 1, cTop: 0, cRight: 1, cBottom: 0 }, 'power5');
  assert.ok(Math.abs(w5 - 0.6) < 1e-6, `Power 5-Tap 权重应为 0.2+0.25+0.15=0.6，实际 ${w5}`);

  assert.ok(GLSL300_CSM_STATIC_DYNAMIC_SNIPPET.includes('sampleShadowMapPowerFilter'));
  assert.ok(GLSL300_CSM_STATIC_DYNAMIC_SNIPPET.includes('c0 * 0.2 + cL * 0.4 + cT * 0.4'));
  assert.ok(WGSL_CSM_STATIC_DYNAMIC_SNIPPET.includes('evaluatePowerShadowFilter3Tap'));
  assert.ok(WGSL_CSM_STATIC_DYNAMIC_SNIPPET.includes('evaluatePowerShadowFilter5Tap'));

  const csm = createEventDrivenCsmShadowSystem();
  assert.equal(csm.getStats().shadowFilterMode, SHADOW_FILTER_MODES.POWER_3TAP);
  csm.setShadowFilterMode('power5');
  assert.equal(csm.getStats().shadowFilterMode, SHADOW_FILTER_MODES.POWER_5TAP);
});

test('TC-SHD-02: installThreePowerShadowFilterPatch 零变体替换 Three.js 16-Tap PCFSoft 为 Power 3-Tap/5-Tap 并可无损还原', () => {
  const mockOrigChunk = `
    float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
      float shadow = 1.0;
      #if defined( SHADOWMAP_TYPE_PCF )
        shadow = 0.5;
      #elif defined( SHADOWMAP_TYPE_PCF_SOFT )
        // original 16-tap
        shadow = 0.25;
      #elif defined( SHADOWMAP_TYPE_VSM )
        shadow = 0.75;
      #endif
      return shadow;
    }
  `;
  const mockTHREE = { ShaderChunk: { shadowmap_pars_fragment: mockOrigChunk } };
  const p3 = installThreePowerShadowFilterPatch(mockTHREE, { mode: 'power3', softScale: 1.1 });
  assert.equal(p3.applied, true);
  assert.equal(p3.mode, 'power3');
  assert.ok(mockTHREE.ShaderChunk.shadowmap_pars_fragment.includes('power3 top-left 3-tap'));
  assert.ok(mockTHREE.ShaderChunk.shadowmap_pars_fragment.includes('* 0.4'));

  const p5 = installThreePowerShadowFilterPatch(mockTHREE, { mode: 'power5' });
  assert.equal(p5.applied, true);
  assert.equal(p5.mode, 'power5');
  assert.ok(mockTHREE.ShaderChunk.shadowmap_pars_fragment.includes('power5 symmetric cross'));

  const rest = restoreThreeShadowFilterPatch(mockTHREE);
  assert.equal(rest.restoredOriginal, true);
  assert.equal(mockTHREE.ShaderChunk.shadowmap_pars_fragment, mockOrigChunk);
});

test('TC-SHD-03: mountCsmShadowsToThree 默认启用 Power 3-Tap 且 FT_PBR 6 变体 / Opaque 0-discard 铁律完好', () => {
  class Object3D {
    constructor() { this.children = []; this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }; this.userData = {}; }
    add(c) { this.children.push(c); }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }
    updateMatrixWorld() {}
  }
  class Group extends Object3D {}
  class DirectionalLight extends Object3D {
    constructor(c, i) {
      super(); this.color = { set() {} }; this.intensity = i;
      this.target = new Object3D();
      this.shadow = { mapSize: { set() {} }, camera: { updateProjectionMatrix() {} } };
    }
    dispose() {}
  }
  const mockTHREE = {
    Group, DirectionalLight,
    ShaderChunk: { shadowmap_pars_fragment: '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )\nshadow=0.0;\n#elif defined( SHADOWMAP_TYPE_VSM )\n' },
  };
  const scene = new Group();
  const rig = mountCsmShadowsToThree({ THREE: mockTHREE, scene, cascadeCount: 3 });
  assert.equal(rig.getStats().shadowFilterMode, 'power3');
  assert.equal(rig.getStats().shadowFilterPatchApplied, true);
  rig.dispose();

  // FT_PBR <= 10 变体预算与不透明 0-discard 铁律
  assert.ok(FT_PBR_VARIANT_CATALOG.length <= FT_PBR_MAX_VARIANT_BUDGET);
  for (const v of FT_PBR_VARIANT_CATALOG) {
    if (!v.hasDiscard) {
      assert.equal(auditOpaqueVariantEarlyZ(v.fragmentShader).passed, true, `不透明变体 ${v.id} 严禁含 discard`);
    }
  }
});

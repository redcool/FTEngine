// V0730FtPbrVariantMatrixAndEarlyZ.test.mjs — FTEngine v0.7.3.0 确定性 6 变体零宏 FT_PBR + Early-Z 零 discard 防火墙 + 6 变体 PSO 预热专项单测。
// 覆盖：
//   1. 确定性变体规模硬顶：FT_PBR_VARIANT_CATALOG.length === 6 <= FT_PBR_MAX_VARIANT_BUDGET (10)，全部 6 键唯一且 0 Three.js 宏；
//   2. Early-Z 静态防火墙：全部 3 个 opaque 变体 + THREE_GLSL3_FT_PBR_RUNTIME_FRAG 剥注释后严格 0 discard / 0 clip，cutout_dither 隔离 discard；
//   3. createStandaloneFtPbrMaterial 全 6 变体（static / instanced / gpu_anim_tex × opaque / alpha_cutout_dither）含 setAnimBlendSlot 与 4 轮 +0/+0；
//   4. createPsoPrewarmRegistry({ preset: 'standalone_6_variants' }) 一次预热全 6 变体 + 32×32 HDR 微绘制 + 0 重编守卫（4 轮 +0/+0）；
//   5. v0.7.3.0 版本对齐 + 全部新增/改动文件行数上限与 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_PBR_MAX_VARIANT_BUDGET,
  FT_PBR_VERTEX_DRIVERS,
  FT_PBR_ALPHA_MODES,
  FT_PBR_VARIANT_CATALOG,
  auditOpaqueVariantEarlyZ,
  buildFtPbrVariantSources,
} from '../rendering/pbr/FtPbrVariantMatrix.js';
import { THREE_GLSL3_FT_PBR_RUNTIME_FRAG } from '../rendering/pbr/FtPbrRuntimeShaders.js';
import {
  createStandaloneFtPbrMaterial,
  disposeSharedFallbackPbrTextures,
} from '../rendering/pbr/FtPbrStandaloneMaterial.js';
import {
  STANDALONE_6_PSO_ARCHETYPES,
  createPsoPrewarmRegistry,
} from '../rendering/pipeline/PsoPrewarmRegistry.js';
import { createShaderWarmupManager } from '../rendering/pipeline/ShaderWarmupManager.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThree6Var() {
  let rtDelta = 0;
  let geoDelta = 0;
  let matDelta = 0;
  class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Vector4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = Math.floor(array.length / itemSize); } }
  class DataTexture { constructor(data, w, h, fmt, type) { this.data = data; this.width = w; this.height = h; this.format = fmt; this.type = type; this.needsUpdate = false; } dispose() {} }
  class DepthTexture { constructor(w, h) { this.width = w; this.height = h; } dispose() {} }
  class WebGLRenderTarget {
    constructor(w, h, opts) { rtDelta += 1; this.width = w; this.height = h; this.opts = opts; this.depthTexture = null; }
    dispose() { rtDelta -= 1; }
  }
  class BoxGeometry {
    constructor() {
      geoDelta += 1;
      this.attributes = { position: new BufferAttribute(new Float32Array(24 * 3), 3) };
    }
    setAttribute(name, attr) { this.attributes[name] = attr; }
    dispose() { geoDelta -= 1; }
  }
  class ShaderMaterial {
    constructor(opts = {}) {
      matDelta += 1;
      this.type = 'ShaderMaterial';
      this.uniforms = opts.uniforms;
      this.vertexShader = opts.vertexShader;
      this.fragmentShader = opts.fragmentShader;
      this.side = opts.side ?? 0;
      this.userData = {};
    }
    dispose() { matDelta -= 1; }
  }
  class Object3D {
    constructor() { this.children = []; this.position = new Vector3(); this.userData = {}; }
    add(c) { this.children.push(c); return this; }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return this; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  }
  class Scene extends Object3D {}
  class Group extends Object3D {}
  class Mesh extends Object3D { constructor(g, m) { super(); this.geometry = g; this.material = m; } }
  class InstancedMesh extends Mesh { constructor(g, m, c) { super(g, m); this.count = c; this.isInstancedMesh = true; } }

  return {
    THREE: {
      GLSL3: '300 es', DoubleSide: 2, FrontSide: 0, LinearFilter: 1006, NearestFilter: 1003,
      HalfFloatType: 1016, FloatType: 1015, RGBAFormat: 1023, NoColorSpace: '',
      Vector2, Vector3, Vector4, BufferAttribute, DataTexture, DepthTexture,
      WebGLRenderTarget, BoxGeometry, ShaderMaterial, Scene, Group, Mesh, InstancedMesh,
    },
    counts: () => ({ rtDelta, geoDelta, matDelta }),
  };
}

test('TC-V073-01: 确定性变体矩阵总规模严格 <=10（当前 3×2=6），6 键唯一且 0 Three.js 宏', () => {
  assert.equal(FT_PBR_MAX_VARIANT_BUDGET, 10);
  assert.equal(FT_PBR_VARIANT_CATALOG.length, 6);
  assert.ok(FT_PBR_VARIANT_CATALOG.length <= FT_PBR_MAX_VARIANT_BUDGET, '总变体数绝不可突破 10 变体硬顶');

  const keys = new Set();
  for (const v of FT_PBR_VARIANT_CATALOG) {
    assert.equal(keys.has(v.variantKey), false, `变体键重复: ${v.variantKey}`);
    keys.add(v.variantKey);
    assert.equal(v.threeMacroCount, 0);
    assert.equal(
      /#if(?:def)?\s+(?:NUM_POINT_LIGHTS|NUM_DIR_LIGHTS|USE_FOG|USE_MAP|USE_NORMALMAP|USE_SKINNING|DOUBLE_SIDED)/.test(v.fragmentShader),
      false,
      `${v.variantKey} 片元严禁依赖任何 Three.js 宏`
    );
  }
  assert.equal(keys.size, 6);
  assert.equal(STANDALONE_6_PSO_ARCHETYPES.length, 6);
});

test('TC-V073-02: Early-Z 硬件防火墙 — 全部不透明变体 0 discard / 0 clip，仅 alpha_cutout_dither 隔离 discard', () => {
  // 1) 基础不透明运行期片元自身必须严格 0 discard/clip
  const baseAudit = auditOpaqueVariantEarlyZ(THREE_GLSL3_FT_PBR_RUNTIME_FRAG);
  assert.equal(baseAudit.passed, true, `基础不透明着色器误含 Early-Z 禁令: ${baseAudit.forbiddenTokensFound.join(',')}`);

  // 2) 遍历全部 6 个变体逐一核验
  let opaqueCount = 0;
  let cutoutCount = 0;
  for (const v of FT_PBR_VARIANT_CATALOG) {
    const audit = auditOpaqueVariantEarlyZ(v.fragmentShader);
    if (v.alphaMode === FT_PBR_ALPHA_MODES.OPAQUE) {
      opaqueCount += 1;
      assert.equal(v.hasDiscard, false);
      assert.equal(v.earlyZSafe, true);
      assert.equal(audit.passed, true, `不透明变体 ${v.variantKey} 严禁含任何 discard/clip`);
    } else {
      cutoutCount += 1;
      assert.equal(v.hasDiscard, true);
      assert.equal(v.earlyZSafe, false);
      assert.equal(audit.passed, false, `裁剪变体 ${v.variantKey} 必须实际包含隔离 discard`);
      assert.ok(v.fragmentShader.includes('uAlphaCutout'), `${v.variantKey} 必须支持 AlphaCutout 裁剪`);
      assert.ok(v.fragmentShader.includes('uDitherOpacity'), `${v.variantKey} 必须支持屏门 Dither`);
    }
  }
  assert.equal(opaqueCount, 3);
  assert.equal(cutoutCount, 3);

  // 3) 防火墙负例：哪怕只有一句 clip/discard 或隐藏在 if(false) 内也必须拦截
  assert.equal(auditOpaqueVariantEarlyZ('void main() { if (false) discard; }').passed, false);
  assert.equal(auditOpaqueVariantEarlyZ('void main() { clip(a - 0.5); }').passed, false);
  assert.equal(auditOpaqueVariantEarlyZ('// discard in comment only\nvoid main() { fragColor = vec4(1.0); }').passed, true);
});

test('TC-V073-03: createStandaloneFtPbrMaterial 全 6 变体创建、GPU AnimTexture 混合槽与 4 轮 +0/+0', () => {
  const { THREE, counts } = createMockThree6Var();
  const drivers = [FT_PBR_VERTEX_DRIVERS.STATIC, FT_PBR_VERTEX_DRIVERS.INSTANCED, FT_PBR_VERTEX_DRIVERS.GPU_ANIM_TEX];
  const alphas = [FT_PBR_ALPHA_MODES.OPAQUE, FT_PBR_ALPHA_MODES.ALPHA_CUTOUT_DITHER];

  for (let round = 0; round < 4; round += 1) {
    for (const vd of drivers) {
      for (const am of alphas) {
        const expected = buildFtPbrVariantSources({ vertexDriver: vd, alphaMode: am });
        const wrap = createStandaloneFtPbrMaterial({
          THREE, vertexDriver: vd, alphaMode: am, alphaCutout: am === 'opaque' ? 0 : 0.45,
        });
        assert.equal(wrap.material.customProgramCacheKey(), expected.variantKey);
        assert.equal(wrap.material.userData.ftPbrVertexDriver, vd);
        assert.equal(wrap.material.userData.ftPbrAlphaMode, am);
        assert.equal(wrap.material.userData.ftPbrEarlyZSafe, am === 'opaque');

        if (vd === FT_PBR_VERTEX_DRIVERS.GPU_ANIM_TEX) {
          assert.ok(wrap.uniforms.uBoneTexture?.value);
          assert.equal(wrap.uniforms.uBlendSlots.value.length, 10);
          assert.equal(wrap.setAnimBlendSlot(0, 2, 3, 0.5, 0.7), true);
          assert.equal(wrap.setAnimBlendSlot(1, 5, 6, 0.25, 0.3), true);
          assert.equal(wrap.uniforms.uBlendSlots.value[0].x, 2);
          assert.equal(wrap.uniforms.uBlendSlots.value[1].w, 0.3);
          assert.equal(wrap.setAnimBlendSlot(10, 0, 0, 0, 1), false);
        } else {
          assert.equal(wrap.setAnimBlendSlot(0, 1, 2, 0.5, 1), false);
        }
        wrap.dispose();
      }
    }
    // 自动切至 cutout 变体：传入 alphaCutout > 0 时自动使用隔离变体，绝不污染 opaque 变体
    const autoCut = createStandaloneFtPbrMaterial({ THREE, alphaCutout: 0.5 });
    assert.equal(autoCut.material.userData.ftPbrAlphaMode, FT_PBR_ALPHA_MODES.ALPHA_CUTOUT_DITHER);
    assert.equal(autoCut.material.userData.ftPbrHasDiscard, true);
    autoCut.dispose();
  }

  disposeSharedFallbackPbrTextures(THREE);
  assert.equal(counts().matDelta, 0, '4 轮全 6 变体创建/销毁必须严格 +0');
});

test('TC-V073-04: standalone_6_variants PSO 预热一次性挂载全 6 变体 + 骨骼属性 + 32×32 HDR 微绘制（4 轮 +0/+0）', async () => {
  const { THREE, counts } = createMockThree6Var();
  const registry = createPsoPrewarmRegistry({ preset: 'standalone_6_variants' });
  assert.deepEqual(registry.listArchetypes(), Array.from(STANDALONE_6_PSO_ARCHETYPES));

  for (let round = 0; round < 4; round += 1) {
    const scene = new THREE.Scene();
    const camera = {};
    const seenKeys = new Set();
    let animTexHasSkinAttr = false;
    let instancedProxyCount = 0;
    const renderer = {
      info: { programs: [] },
      shadowMap: { enabled: false },
      getRenderTarget: () => null,
      setRenderTarget() {},
      async compileAsync(sc) {
        sc.traverse((obj) => {
          if (obj.material?.customProgramCacheKey) {
            const k = obj.material.customProgramCacheKey();
            if (!seenKeys.has(k)) {
              seenKeys.add(k);
              renderer.info.programs.push({ id: k });
            }
            if (obj.material.userData?.ftPbrVertexDriver === 'gpu_anim_tex' && obj.geometry?.attributes?.skinIndex && obj.geometry?.attributes?.skinWeight) {
              animTexHasSkinAttr = true;
            }
            if (obj.isInstancedMesh) instancedProxyCount += 1;
          }
        });
      },
      render() {},
    };

    const mgr = createShaderWarmupManager({ renderer, scene, camera, THREE, psoRegistry: registry, warmupDraw: true });
    const res = await mgr.warmupAll();
    assert.equal(res.psoProxiesWarmed, 6);
    assert.equal(seenKeys.size, 6, '开机必须一口气预热全部 6 个确定性 FT_PBR 变体');
    assert.equal(animTexHasSkinAttr, true, 'GPU_ANIM_TEX 预热代理必须挂载合法 skinIndex/skinWeight 属性');
    assert.equal(instancedProxyCount, 2, 'INSTANCED 预热代理必须为真实 InstancedMesh（Opaque + Cutout）');
    assert.equal(scene.children.length, 0);
    assert.equal(mgr.checkProgramStability('after_6var_prewarm').stable, true);
    mgr.dispose();
  }

  registry.dispose();
  const c = counts();
  assert.equal(c.rtDelta, 0);
  assert.equal(c.geoDelta, 0);
  assert.equal(c.matDelta, 0);
});

test('TC-V073-05: v0.7.3.0 版本对齐 + 全新/改动文件行数严控与 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[7-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/pbr/FtPbrVariantMatrix.js', 270],
    ['rendering/pbr/FtPbrStandaloneMaterial.js', 240],
    ['rendering/pbr/FtPbrRuntimeShaders.js', 390],
    ['rendering/pipeline/PsoPrewarmRegistry.js', 280],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

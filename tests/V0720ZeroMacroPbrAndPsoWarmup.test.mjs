// V0720ZeroMacroPbrAndPsoWarmup.test.mjs — FTEngine v0.7.2.0 零宏独立 FT_PBR + 全链路 PSO 预热专项单测。
// 覆盖：
//   1. FtPbrStandaloneMaterial：0 Three.js 宏、固定 4 槽局部点光/Uniform 雾/SH16-SH9/1x1 默认贴图、4 轮 +0/+0；
//   2. FtPbrMaterialAdapter：移除纯 Uniform 字段（ds/fs, nb/bl, ggx/min）出 customProgramCacheKey，实现 8× 变体收敛；
//   3. PsoPrewarmRegistry + runPsoMicroDrawWarmup（32×32 HalfFloat HDR+Depth RT 恢复与释放 4 轮 +0/+0）+ ProgramRecompileGuard；
//   4. FTGraphics.prewarmComputePipelinesAsync：WebGPU 并行 createComputePipelineAsync + 缓存去重 + WebGL2 零开销跳过；
//   5. v0.7.2.0 版本对齐 + 全新/改动文件 <=440L / 0 空 catch。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createStandaloneFtPbrMaterial,
  disposeSharedFallbackPbrTextures,
  FT_PBR_FIXED_LOCAL_LIGHT_SLOTS,
} from '../rendering/pbr/FtPbrStandaloneMaterial.js';
import { upgradeMaterialToFtPbr } from '../rendering/pbr/FtPbrMaterialAdapter.js';
import {
  BUILTIN_PSO_ARCHETYPES,
  createPsoPrewarmRegistry,
  createProgramRecompileGuard,
  runPsoMicroDrawWarmup,
} from '../rendering/pipeline/PsoPrewarmRegistry.js';
import { createShaderWarmupManager } from '../rendering/pipeline/ShaderWarmupManager.js';
import { createFTGraphicsSync, FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockThreePso() {
  let rtCreated = 0;
  let rtDisposed = 0;
  let geoCreated = 0;
  let geoDisposed = 0;
  let matCreated = 0;
  let matDisposed = 0;

  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Vector4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class DataTexture { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; this.needsUpdate = false; } dispose() {} }
  class DepthTexture { constructor(w, h) { this.width = w; this.height = h; this.disposed = false; } dispose() { this.disposed = true; } }
  class WebGLRenderTarget {
    constructor(w, h, opts) { rtCreated += 1; this.width = w; this.height = h; this.opts = opts; this.depthTexture = null; }
    dispose() { rtDisposed += 1; }
  }
  class BoxGeometry { constructor() { geoCreated += 1; } dispose() { geoDisposed += 1; } }
  class MeshStandardMaterial {
    constructor(opts = {}) { matCreated += 1; this.type = 'MeshStandardMaterial'; this.side = opts.side ?? 0; this.userData = {}; }
    clone() { return new MeshStandardMaterial({ side: this.side }); }
    dispose() { matDisposed += 1; }
  }
  class ShaderMaterial {
    constructor(opts = {}) { matCreated += 1; this.type = 'ShaderMaterial'; this.uniforms = opts.uniforms; this.vertexShader = opts.vertexShader; this.fragmentShader = opts.fragmentShader; this.side = opts.side ?? 0; this.userData = {}; }
    dispose() { matDisposed += 1; }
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
      GLSL3: '300 es', DoubleSide: 2, FrontSide: 0, LinearFilter: 1006, HalfFloatType: 1016, NoColorSpace: '',
      Vector3, Vector4, DataTexture, DepthTexture, WebGLRenderTarget, BoxGeometry, MeshStandardMaterial, ShaderMaterial, Scene, Group, Mesh, InstancedMesh,
    },
    counts: () => ({ rtDelta: rtCreated - rtDisposed, geoDelta: geoCreated - geoDisposed, matDelta: matCreated - matDisposed }),
  };
}

test('TC-V072-01: FtPbrStandaloneMaterial 零 Three.js 宏 + 4槽局部灯/Uniform雾 + 4轮 +0/+0', () => {
  const { THREE, counts } = createMockThreePso();
  for (let round = 0; round < 4; round += 1) {
    const wrap = createStandaloneFtPbrMaterial({ THREE, color: 0xccaa88, doubleSided: true, fogDensity: 0.02 });
    assert.equal(wrap.material.userData.ftPbrStandaloneZeroMacro, true);
    assert.equal(wrap.material.userData.ftThreeMacroCount, 0);
    assert.equal(wrap.material.customProgramCacheKey(), 'ft_pbr_standalone_zero_macro_v1');
    assert.equal(wrap.uniforms.uFtLocalLightsPosRadius.value.length, FT_PBR_FIXED_LOCAL_LIGHT_SLOTS);
    // 确认片元源码零 Three.js 宏定义依赖
    assert.equal(/#if(?:def)?\s+(?:NUM_POINT_LIGHTS|USE_FOG|USE_MAP|DOUBLE_SIDED)/.test(wrap.material.fragmentShader), false);

    assert.equal(wrap.setLocalLightSlot(0, { position: [2, 3, 4], color: 0xff8800, intensity: 3.5, radius: 12 }), true);
    assert.equal(wrap.uniforms.uFtLocalLightsColorInt.value[0].w, 3.5);
    assert.equal(wrap.setLocalLightSlot(4, { intensity: 1 }), false);

    wrap.setFog({ color: 0x112233, density: 0.05 });
    assert.ok(Math.abs(wrap.uniforms.uFtFogColorDensity.value.w - 0.05) < 1e-6);
    assert.equal(wrap.setShMode('9'), 'SH9_Irradiance');
    assert.equal(wrap.uniforms.uFtShMode.value, 0.0);

    wrap.dispose();
  }
  disposeSharedFallbackPbrTextures(THREE);
  assert.equal(counts().matDelta, 0, '4 轮创建/销毁材质必须严格 +0');
});

test('TC-V072-02: FtPbrMaterialAdapter 瘦身 programCacheKey（双面/禁Bloom/BRDF档全收敛为同 1 键，立减 8× 重复变体）', () => {
  const { THREE } = createMockThreePso();
  const baseA = new THREE.MeshStandardMaterial({ side: 0 });
  const baseB = new THREE.MeshStandardMaterial({ side: 2 });
  const rA = upgradeMaterialToFtPbr(baseA, { THREE, noBloom: false, brdfTier: 'minimalist' });
  const rB = upgradeMaterialToFtPbr(baseB, { THREE, noBloom: true, brdfTier: 'ggx' });

  assert.equal(
    rA.material.customProgramCacheKey(),
    rB.material.customProgramCacheKey(),
    '仅 Uniform 差异（双面/禁Bloom/BRDF档）绝不分裂成多个重复 Shader Program'
  );
  assert.equal(rA.uniforms.uFtBloomMask.value, 1.0);
  assert.equal(rB.uniforms.uFtBloomMask.value, 0.0);
  assert.equal(rA.uniforms.uFtDoubleSidedFix.value, 0.0);
  assert.equal(rB.uniforms.uFtDoubleSidedFix.value, 1.0);
});

test('TC-V072-03: PsoPrewarmRegistry + 32×32 HDR 微绘制 + ProgramRecompileGuard 检出重编突变（4轮 +0/+0）', async () => {
  const { THREE, counts } = createMockThreePso();
  const registry = createPsoPrewarmRegistry();
  assert.equal(registry.listArchetypes().length, BUILTIN_PSO_ARCHETYPES.length);

  for (let round = 0; round < 4; round += 1) {
    const scene = new THREE.Scene();
    const camera = {};
    const fakePrograms = [{ id: 1 }, { id: 2 }];
    let currentRt = { id: 'main_screen' };
    let renderCalls = 0;
    let compileAsyncCalls = 0;

    const renderer = {
      info: { programs: fakePrograms },
      shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false },
      getRenderTarget: () => currentRt,
      setRenderTarget: (rt) => { currentRt = rt; },
      async compileAsync() { compileAsyncCalls += 1; },
      render() { renderCalls += 1; },
    };

    const mgr = createShaderWarmupManager({ renderer, scene, camera, THREE, psoRegistry: registry, warmupDraw: true });
    const res = await mgr.warmupAll();
    assert.equal(compileAsyncCalls, 1);
    assert.equal(renderCalls, 1, 'warmupDraw 必须执行 1 次真实微绘制');
    assert.equal(res.psoProxiesWarmed, 5);
    assert.equal(scene.children.length, 0, '预热完毕必须立刻卸载占位代理组');
    assert.equal(currentRt.id, 'main_screen', '必须精确还原先前 RenderTarget');

    // 稳定性守卫：无重编时 stable=true，运行期新增 Program 立即触发警告
    let warnCount = 0;
    const guard = createProgramRecompileGuard({ renderer, onRecompileWarning: () => { warnCount += 1; } });
    assert.equal(guard.checkStability('steady').stable, true);
    fakePrograms.push({ id: 3 });
    const afterSpike = guard.checkStability('dynamic_point_light');
    assert.equal(afterSpike.stable, false);
    assert.equal(afterSpike.recompileDelta, 1);
    assert.equal(warnCount, 1);

    // 单独验证 runPsoMicroDrawWarmup 独立调用
    const micro = runPsoMicroDrawWarmup({ renderer, scene, camera, THREE });
    assert.equal(micro.executed, true);
    assert.equal(micro.usedHdrRt, true);
    assert.equal(micro.shadowPassWarmed, true);
    mgr.dispose();
  }

  registry.dispose();
  const c = counts();
  assert.equal(c.rtDelta, 0, '4 轮 32×32 HDR RT 必须严格 +0');
  assert.equal(c.geoDelta, 0, '4 轮原型几何必须严格 +0');
  assert.equal(c.matDelta, 0, '4 轮原型材质必须严格 +0');
});

test('TC-V072-04: FTGraphics.prewarmComputePipelinesAsync WebGPU 原生异步并行预热 + 缓存去重 + WebGL2 跳过', async () => {
  // 1) WebGL2 无设备零开销跳过
  const gfxGl = createFTGraphicsSync({ preferredBackend: 'webgl2' });
  const glRes = await gfxGl.prewarmComputePipelinesAsync([{ wgsl: '@compute fn main(){}', entryPoint: 'main' }]);
  assert.equal(glRes.mode, 'webgl2_skipped');
  assert.equal(glRes.builtCount, 0);
  gfxGl.dispose();

  // 2) WebGPU 设备走 createComputePipelineAsync 并行编译与去重缓存
  let asyncBuildCalls = 0;
  const fakeDevice = {
    createShaderModule: (d) => ({ label: d.label, code: d.code }),
    createComputePipeline: () => { throw new Error('有异步接口时不应走同步编译'); },
    async createComputePipelineAsync(desc) {
      asyncBuildCalls += 1;
      return { isFakePipeline: true, label: desc.label };
    },
  };
  const gfxGpu = createFTGraphicsSync({ gpuDevice: fakeDevice, preferredBackend: 'webgpu' });
  const r1 = await gfxGpu.prewarmComputePipelinesAsync([
    { cacheKey: 'xpbd_step', wgsl: '@compute @workgroup_size(64) fn main() {}', entryPoint: 'main' },
    { cacheKey: 'cull_pass', wgsl: '@compute @workgroup_size(64) fn cull() {}', entryPoint: 'cull' },
  ]);
  assert.equal(r1.mode, 'webgpu_async');
  assert.equal(r1.builtCount, 2);
  assert.equal(asyncBuildCalls, 2);
  assert.ok(gfxGpu.getCachedComputePipeline('xpbd_step')?.isFakePipeline);

  // 再次预热相同 key 严格命中缓存，0 重复编译
  const r2 = await gfxGpu.prewarmComputePipelinesAsync([
    { cacheKey: 'xpbd_step', wgsl: '@compute @workgroup_size(64) fn main() {}', entryPoint: 'main' },
  ]);
  assert.equal(r2.builtCount, 0);
  assert.equal(r2.cacheHits, 1);
  assert.equal(asyncBuildCalls, 2);
  gfxGpu.dispose();
  assert.equal(gfxGpu.getCachedComputePipeline('xpbd_step'), null);
});

test('TC-V072-05: v0.7.2.0 全仓版本对齐 + 全新/改动文件 <=440L / 0 空 catch', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[7-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const caps = [
    ['rendering/pbr/FtPbrStandaloneMaterial.js', 240],
    ['rendering/pbr/FtPbrRuntimeShaders.js', 420],
    ['rendering/pbr/FtPbrMaterialAdapter.js', 440],
    ['rendering/pipeline/PsoPrewarmRegistry.js', 280],
    ['rendering/pipeline/ShaderWarmupManager.js', 320],
    ['rendering/graphics/FtGraphicsComputeAndBatch.js', 420],
  ];
  for (const [rel, cap] of caps) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = txt.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${rel} 严禁空 catch`);
  }
});

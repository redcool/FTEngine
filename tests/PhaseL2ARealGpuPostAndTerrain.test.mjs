// PhaseL2ARealGpuPostAndTerrain.test.mjs — 决策 #62 Phase L2A 验收单测（FTEngine v0.2.4.0）。
// 覆盖：
//   1. ThreePostProcessComposer 预分配 RT / 0 重建 / 4 轮切档与 DRS 波动显存 +0/+0 / 禁硬件 AdditiveBlending / 奇数视口 292×633 防黑边；
//   2. ThreePostProcessComposer enabled:false 严格 0 VRAM / 0 RT，无头 Node 诚实返回 simulated:true (headless_no_renderer)；
//   3. FtWorldRenderPipeline.render(scene, camera) 并轨与真实 onRebuildResources 失上下文恢复（+0/+0）；
//   4. ThreeTerrainAndWaterAdapter 真高度场顶点非平面 + stampCrater 局部顶点下陷刷新（0 重建）+ 动态水波 DataTexture 原地更新 + autoMountMesh:false + dispose() 归零；
//   5. audit-shaders.mjs buildGlslProgramPairs 成对覆盖 + phase-i3 Demo 瘦身校验 + 跨仓只读 FTCommonTools 0 KB 剥离终验。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { QUALITY_TIERS } from '../quality/index.js';
import {
  createThreePostProcessComposer,
  createSimpleBloomPass,
  createGtaoLitePass,
  createSimpleDofPass,
  createToneMappingController,
  createAntiAliasingController,
} from '../rendering/post-process/index.js';
import { createThreeTerrainAndWaterAdapter } from '../rendering/terrain/ThreeTerrainAndWaterAdapter.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { buildGlslProgramPairs, collectAllEngineShaders } from '../tools/audit-shaders.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

/**
 * 轻量真实行为 Three.js Mock（精确追踪 RenderTarget / Texture / BufferGeometry / ShaderMaterial 分配、视口调用与 dispose）。
 */
function createTrackingThreeMock() {
  const stats = {
    rtCreated: 0,
    rtDisposed: 0,
    dataTexCreated: 0,
    dataTexDisposed: 0,
    shaderMatCreated: 0,
    shaderMatDisposed: 0,
    geoCreated: 0,
    geoDisposed: 0,
    viewports: [],
    renderCalls: 0,
    additiveMaterialsSeen: 0,
  };

  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    set(x, y) { this.x = x; this.y = y; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Vector4 {
    constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = Math.floor(array.length / itemSize);
      this.needsUpdate = false;
    }
    getX(i) { return this.array[i * this.itemSize]; }
    getY(i) { return this.array[i * this.itemSize + 1]; }
    getZ(i) { return this.array[i * this.itemSize + 2]; }
    setY(i, v) { this.array[i * this.itemSize + 1] = v; }
    setXYZ(i, x, y, z) {
      this.array[i * this.itemSize] = x;
      this.array[i * this.itemSize + 1] = y;
      this.array[i * this.itemSize + 2] = z;
    }
  }
  class PlaneGeometry {
    constructor(w = 1, h = 1, segX = 1, segY = 1) {
      stats.geoCreated += 1;
      const cols = segX + 1;
      const rows = segY + 1;
      const pos = new Float32Array(cols * rows * 3);
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const i = r * cols + c;
          pos[i * 3] = -w * 0.5 + (c / segX) * w;
          pos[i * 3 + 1] = h * 0.5 - (r / segY) * h;
          pos[i * 3 + 2] = 0;
        }
      }
      this.attributes = { position: new BufferAttribute(pos, 3) };
      this.normalsComputed = 0;
    }
    rotateX(angle) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const arr = this.attributes.position.array;
      for (let i = 0; i < this.attributes.position.count; i += 1) {
        const y = arr[i * 3 + 1];
        const z = arr[i * 3 + 2];
        arr[i * 3 + 1] = y * cos - z * sin;
        arr[i * 3 + 2] = y * sin + z * cos;
      }
      return this;
    }
    setAttribute(name, attr) { this.attributes[name] = attr; }
    computeVertexNormals() { this.normalsComputed += 1; }
    dispose() { stats.geoDisposed += 1; }
  }
  class WebGLRenderTarget {
    constructor(width, height, opts = {}) {
      stats.rtCreated += 1;
      this.width = width;
      this.height = height;
      this.opts = opts;
      this.texture = { wrapS: 0, wrapT: 0, anisotropy: 1 };
    }
    dispose() { stats.rtDisposed += 1; }
  }
  class DataTexture {
    constructor(data, width, height) {
      stats.dataTexCreated += 1;
      this.image = { data, width, height };
      this.needsUpdate = false;
      this.wrapS = 0;
      this.wrapT = 0;
      this.minFilter = 0;
      this.magFilter = 0;
      this.generateMipmaps = false;
      this.anisotropy = 1;
    }
    dispose() { stats.dataTexDisposed += 1; }
  }
  class ShaderMaterial {
    constructor(opts = {}) {
      stats.shaderMatCreated += 1;
      Object.assign(this, opts);
      if (opts.blending === THREE.AdditiveBlending) stats.additiveMaterialsSeen += 1;
    }
    dispose() { stats.shaderMatDisposed += 1; }
  }
  class MeshStandardMaterial {
    constructor(opts = {}) { Object.assign(this, opts); this.disposed = false; }
    dispose() { this.disposed = true; }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.position = new Vector3(0, 0, 0);
      this.visible = true;
    }
  }
  class Scene {
    constructor() { this.children = []; }
    add(o) { this.children.push(o); }
    remove(o) { this.children = this.children.filter((x) => x !== o); }
  }
  class OrthographicCamera {
    constructor() { this.isCamera = true; }
  }

  const THREE = {
    GLSL3: '300 es',
    NoBlending: 0,
    NormalBlending: 1,
    AdditiveBlending: 2,
    LinearFilter: 1006,
    RGBAFormat: 1023,
    HalfFloatType: 1016,
    UnsignedByteType: 1009,
    ClampToEdgeWrapping: 1001,
    Vector2,
    Vector3,
    Vector4,
    BufferAttribute,
    PlaneGeometry,
    WebGLRenderTarget,
    DataTexture,
    ShaderMaterial,
    MeshStandardMaterial,
    Mesh,
    Scene,
    OrthographicCamera,
  };

  const renderer = {
    capabilities: { isWebGL2: true },
    setRenderTarget() {},
    setViewport(x, y, w, h) { stats.viewports.push({ x, y, w, h }); },
    setScissor() {},
    setScissorTest() {},
    clear() {},
    render() { stats.renderCalls += 1; },
  };

  return { THREE, renderer, stats };
}

test('PhaseL2A-1: ThreePostProcessComposer 预分配 RT 0 重建、禁硬件 AdditiveBlending、奇数视口 292×633 >=1px、enabled:false 0 VRAM', () => {
  const { THREE, renderer, stats } = createTrackingThreeMock();
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera();

  // 1) enabled: false 严格 0 RT / 0 VRAM / 0 后效 DrawCall
  const offComposer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth: 390,
    maxHeight: 844,
    enabled: false,
  });
  assert.equal(offComposer.getDiagnostics().memoryBytes, 0);
  assert.equal(offComposer.getDiagnostics().rtAllocationCount, 0);
  assert.equal(stats.rtCreated, 0);
  const offRes = offComposer.render(scene, camera);
  assert.equal(offRes.executed, false);
  assert.equal(offRes.reason, 'disabled');
  offComposer.dispose();

  // 2) 开启后预分配 1 sceneRt + 4 down + 4 up = 9 RT，4 轮切档与 DRS 0.75x 奇数视口 292×633 零重建
  const bloom = createSimpleBloomPass({ maxWidth: 390, maxHeight: 844, qualityTier: QUALITY_TIERS.HIGH, drsScale: 0.75 });
  const gtao = createGtaoLitePass({ maxWidth: 390, maxHeight: 844, qualityTier: QUALITY_TIERS.HIGH, drsScale: 0.75 });
  const dof = createSimpleDofPass({ qualityTier: QUALITY_TIERS.HIGH, drsScale: 0.75 });
  const tone = createToneMappingController();
  const aa = createAntiAliasingController({ maxWidth: 390, maxHeight: 844 });

  const composer = createThreePostProcessComposer({
    THREE,
    renderer,
    maxWidth: 390,
    maxHeight: 844,
    simpleBloomPass: bloom,
    gtaoLitePass: gtao,
    simpleDofPass: dof,
    toneMapping: tone,
    antiAliasing: aa,
    enabled: true,
  });

  assert.equal(stats.rtCreated, 9);
  assert.equal(stats.additiveMaterialsSeen, 0);
  assert.equal(composer.getDiagnostics().usesHardwareAdditiveBlending, false);
  assert.ok(composer.getMemoryBytes() > 0);
  const memBefore = composer.getMemoryBytes();

  // 4 轮 Low↔Ultra + DRS 0.75↔1.0 切档压测
  const tiers = [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA];
  for (let round = 0; round < 4; round += 1) {
    for (const t of tiers) {
      bloom.setQualityTier(t);
      gtao.setQualityTier(t);
      for (const drs of [0.75, 1.0]) {
        bloom.setDrsScale(drs);
        gtao.setDrsScale(drs);
        composer.setDrsScale(drs);
        const r = composer.render(scene, camera);
        assert.equal(r.executed, true);
        assert.equal(r.simulated, false);
        assert.equal(r.rtRebuildCount, 0);
        if (drs === 0.75) {
          assert.equal(r.baseViewport.width, 292);
          assert.equal(r.baseViewport.height, 633);
        }
      }
    }
  }
  assert.equal(stats.rtCreated, 9, '4 轮切档与 DRS 波动期间严禁重建任何 RT');
  assert.equal(composer.getMemoryBytes(), memBefore);
  for (const vp of stats.viewports) {
    assert.ok(vp.w >= 1 && vp.h >= 1, `viewport 必须严格 >= 1px，实际 ${vp.w}×${vp.h}`);
  }

  composer.dispose();
  assert.equal(stats.rtDisposed, 9);
  assert.equal(composer.getMemoryBytes(), 0);
});

test('PhaseL2A-2: 无头 Node 态诚实回报 simulated:true (headless_no_renderer) 与 FtWorldRenderPipeline.render + 真实 onRebuildResources', async () => {
  // 1) 无头 Node 态绝不伪造真 GPU 执行
  const headlessPipeline = createFtWorldRenderPipeline();
  const headlessRender = headlessPipeline.render();
  assert.equal(headlessRender.executed, false);
  assert.equal(headlessRender.simulated, true);
  assert.equal(headlessRender.reason, 'headless_no_renderer');
  headlessPipeline.dispose();

  // 2) 真 Three.js + renderer 并轨一键出画 + 失上下文真实 onRebuildResources (+0/+0)
  const { THREE, renderer, stats } = createTrackingThreeMock();
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera();
  const pipeline = createFtWorldRenderPipeline({
    THREE,
    scene,
    renderer,
    drsOptions: { maxWidth: 640, maxHeight: 360, cssWidth: 640, cssHeight: 360, initialScale: 0.75 },
    terrainRecipe: { autoMountMesh: false },
    waterOptions: { autoMountMesh: false },
  });
  pipeline.update(1 / 60, { camera });
  const gpuRender = pipeline.render(scene, camera);
  assert.equal(gpuRender.executed, true);
  assert.equal(gpuRender.simulated, false);
  assert.ok(gpuRender.drawCalls >= 2);
  assert.equal(gpuRender.rtRebuildCount, 0);

  // 模拟失上下文恢复，验证真实 onRebuildResources 被执行且显存增量 +0/+0
  const rtCountBefore = stats.rtCreated;
  const restoreRes = await pipeline.contextRecovery.simulateContextLossAndRestore({
    restoreDelayMs: 5,
    useRealWebglExtension: false,
  });
  assert.equal(restoreRes.lastRebuildDelta.geometriesDelta, 0);
  assert.equal(restoreRes.lastRebuildDelta.texturesDelta, 0);
  assert.equal(stats.rtCreated, rtCountBefore);
  assert.ok(pipeline.getDiagnostics().contextRestoredReloads.resourceRebuildCount >= 1);

  pipeline.dispose();
});

test('PhaseL2A-3: ThreeTerrainAndWaterAdapter 真高度场顶点非平面 + stampCrater 局部下陷刷新 + 水波 DataTexture + autoMountMesh:false', () => {
  const { THREE, stats } = createTrackingThreeMock();
  const scene = new THREE.Scene();

  // 1) autoMountMesh: false 时不创建也不挂载任何网格/水波纹理
  const unmounted = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    terrainRecipe: { worldSizeMeters: 64, gridResolution: 17, autoMountMesh: false },
    waterOptions: { autoMountMesh: false },
  });
  assert.equal(unmounted.terrainMesh, null);
  assert.equal(unmounted.waterMesh, null);
  assert.equal(unmounted.waterWaveDataTexture, null);
  assert.equal(scene.children.length, 0);
  unmounted.dispose();

  // 2) 默认 autoMountMesh: true 生成真起伏地形顶点 + 4-Splat 顶点色 + 动态水波 DataTexture 着色器
  const adapter = createThreeTerrainAndWaterAdapter({
    THREE,
    scene,
    terrainRecipe: {
      worldWidthMeters: 64,
      worldDepthMeters: 64,
      gridWidth: 33,
      gridHeight: 33,
      baseNoiseAmplitudeMeters: 2.0,
    },
    interactiveFieldOptions: { resolution: 32, worldSizeMeters: 16 },
  });
  assert.ok(adapter.terrainMesh !== null);
  assert.ok(adapter.waterMesh !== null);
  assert.ok(adapter.waterWaveDataTexture !== null);
  assert.equal(scene.children.length, 2);

  // 校验顶点高度不全为 0（告别平面平板）且生成了 4-Splat 顶点色
  const posAttr = adapter.terrainMesh.geometry.attributes.position;
  const colAttr = adapter.terrainMesh.geometry.attributes.color;
  assert.ok(colAttr, '应自动生成 4-Splat 语义顶点色属性 color');
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < posAttr.count; i += 1) {
    const y = posAttr.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  assert.ok(maxY - minY > 0.25, `地形高度应有真实起伏，实际高度跨度 ${(maxY - minY).toFixed(4)}m`);

  // 3) stampCrater 局部刷新顶点下陷与法线（零新几何体重建、显存 +0/+0）
  const geoBefore = stats.geoCreated;
  const yBefore = adapter.sampleTerrainHeight(0, 0);
  const craterRes = adapter.stampCrater({ worldX: 0, worldZ: 0, radiusMeters: 5.0, depthMeters: 1.5 });
  const yAfter = adapter.sampleTerrainHeight(0, 0);
  assert.ok(craterRes.applied === true);
  assert.ok(craterRes.updatedVertices > 0, 'stampCrater 应局部刷新受影响顶点');
  assert.ok(yAfter < yBefore - 0.8, `弹坑中心应真实下陷: before=${yBefore}, after=${yAfter}`);
  assert.equal(stats.geoCreated, geoBefore, 'stampCrater 严禁重建整张地形网格');
  assert.equal(adapter.getDiagnostics().terrainCraterRefreshCount, 1);

  // 4) update() 原地推进水波 DataTexture（0 新 DataTexture 分配）
  const texBefore = stats.dataTexCreated;
  adapter.waterWaveDataTexture.needsUpdate = false;
  adapter.update(1 / 60, { playerPosition: [0, 0, 0], playerSpeedMetersPerSec: 3.0, isWading: true });
  assert.equal(adapter.waterWaveDataTexture.needsUpdate, true);
  assert.equal(stats.dataTexCreated, texBefore);

  // 5) dispose() 100% 释放网格、材质与水波纹理
  adapter.dispose();
  assert.equal(adapter.terrainMesh, null);
  assert.equal(adapter.waterMesh, null);
  assert.equal(adapter.waterWaveDataTexture, null);
  assert.equal(adapter.getMemoryBytes(), 0);
  assert.equal(scene.children.length, 0);
});

test('PhaseL2A-4: audit-shaders 成对 gl.linkProgram 配对覆盖、phase-i3 Demo 瘦身验证、v0.2.4.0 对齐与 0 KB 剥离', async () => {
  const { glslShaders } = await collectAllEngineShaders(ENGINE_ROOT);
  const pairs = buildGlslProgramPairs(glslShaders);
  assert.ok(pairs.length >= 16, `预期至少配对 16 组成对顶点+片元着色器，实际 ${pairs.length}`);
  assert.ok(
    pairs.some((p) => p.pairId.includes('ThreePostProcessComposer') || p.pairId.includes('PostProcessShaderSources')),
    '应覆盖 ThreePostProcessComposer / PostProcessShaderSources 成对链接'
  );
  assert.ok(pairs.some((p) => p.pairId.includes('THREE_GLSL3_DYNAMIC_WATER')), '应覆盖动态水体着色器成对链接');
  assert.ok(pairs.some((p) => p.pairId.includes('THREE_SDF_TEXT')), '应覆盖 SDF 文字着色器成对链接');

  // 校验 phase-i3 Demo 已瘦身委托 pipeline.render(scene, camera) 且无手写 bloomDownMat/finalCompositeMat
  const demoSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'phase-i3-postprocess-sspr-drs-demo.html'), 'utf8');
  assert.ok(demoSrc.includes('pipeline.render(scene, camera)'), 'phase-i3 Demo 必须通过 pipeline.render(scene, camera) 渲染');
  assert.ok(!demoSrc.includes('const bloomDownMat'), 'phase-i3 Demo 不得再手写 bloomDownMat 样板');
  assert.ok(!demoSrc.includes('const finalCompositeMat'), 'phase-i3 Demo 不得再手写 finalCompositeMat 样板');
  assert.ok(demoSrc.includes('autoMountMesh: false'), 'phase-i3 Demo 应通过 autoMountMesh: false 关闭默认地形/水体');

  // 版本号与 package.json 一致（>= 0.2.4.0）
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  const pipe = createFtWorldRenderPipeline();
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();

  // 跨仓只读调用 FTCommonTools 实证正式包 0 KB 剥离
  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l2a-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'post-process'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'rendering', 'terrain'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'rendering', 'post-process', 'ThreePostProcessComposer.js'),
      path.join(srcRoot, 'FTEngine', 'rendering', 'post-process', 'ThreePostProcessComposer.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'rendering', 'terrain', 'ThreeTerrainAndWaterAdapter.js'),
      path.join(srcRoot, 'FTEngine', 'rendering', 'terrain', 'ThreeTerrainAndWaterAdapter.js')
    );
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js'), 'export const dev = 1;');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const plugin = 1;');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-l2a-signoff',
        productName: 'FTEngine v0.2.4.0 Phase L2A',
        appIdentifier: 'com.feitu.l2a',
        version: '0.2.4.0',
        semverVersion: '0.2.4',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `v0.2.4.0 正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'rendering', 'post-process', 'ThreePostProcessComposer.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

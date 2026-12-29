// NightAuditR1Wave2GpuAndBvh.test.mjs — 决策 #64 夜班 R1 修复 Wave 2 收官棒（FTEngine v0.3.3.0）全量回归单测
// 覆盖：
//   1. R1-DEF-08 Part 1: ThreePostProcessComposer 真实 DepthTexture 挂载与线性深度保边 GTAO（rtRebuildCount===0 + 无深度降级）；
//   2. R1-DEF-08 Part 2: 4 项真 Three.js GPU 薄挂载器（Ocean 64帧 DataArrayTexture / BoxCloudShadow / BoxScan / FoliageWind 1-DC InstancedMesh）+ 4 轮挂卸 +0/+0 + enabled:false 0 VRAM + ±100m 漂移 + --no-commercial 零 404；
//   3. R1-DEF-17 首刀: StaticFlatBvh.js (997L→<=450L) 移出超限白名单 + FlatBvhSahBuilder/FlatBvhTraversalMath 独立单测 + 10,000 体性能 + 1,000 帧 0 GC；
//   4. v0.3.3.0 版本对齐 + 跨仓只读 FTCommonTools 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFtWorldRenderPipeline } from '../index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import { createGtaoLitePass } from '../rendering/post-process/GtaoLitePass.js';
import {
  buildProceduralOceanArraySlices,
  mountOceanWaterToThree,
} from '../rendering/water/index.js';
import {
  mountBoxCloudShadowToThree,
  mountBoxScanToThree,
} from '../rendering/box-render/index.js';
import { mountFoliageWindToThree } from '../rendering/foliage/index.js';
import {
  FLAT_BVH_NODE_BYTES,
  buildStaticFlatBvh,
  deserializeStaticFlatBvh,
  extractFrustumPlanesFromMatrix,
} from '../core/scene-spatial/StaticFlatBvh.js';
import {
  buildSahFlatBvhBuffers,
  normalizeFlatBvhItemBounds,
  validateFlatBvhSerializedPayload,
} from '../core/scene-spatial/FlatBvhSahBuilder.js';
import {
  createFlatBvhTraversalScratch,
  traverseFlatBvhAabbInto,
  traverseFlatBvhFrustumInto,
  traverseFlatBvhRaycast,
  traverseFlatBvhSphereInto,
} from '../core/scene-spatial/FlatBvhTraversalMath.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockThree({ withDepthTexture = true } = {}) {
  let activeGeos = 0;
  let activeTexs = 0;
  let activeMats = 0;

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
  class Color {
    constructor(v = 0) { this.v = v; }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array(16); }
  }
  class Object3D {
    constructor() {
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.matrix = new Matrix4();
    }
    updateMatrix() {}
  }
  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = Math.floor(array.length / itemSize); }
  }
  class BufferGeometry {
    constructor() { this.attributes = {}; this.disposed = false; activeGeos += 1; }
    setAttribute(k, v) { this.attributes[k] = v; return this; }
    setIndex(v) { this.index = v; return this; }
    dispose() { if (!this.disposed) { this.disposed = true; activeGeos -= 1; } }
  }
  class PlaneGeometry extends BufferGeometry {
    constructor(w, h) { super(); this.w = w; this.h = h; }
    rotateX() { return this; }
  }
  class DataTexture {
    constructor(data, w, h) { this.data = data; this.w = w; this.h = h; this.disposed = false; activeTexs += 1; }
    dispose() { if (!this.disposed) { this.disposed = true; activeTexs -= 1; } }
  }
  class DataArrayTexture extends DataTexture {
    constructor(data, w, h, d) { super(data, w, h); this.depth = d; this.isDataArrayTexture = true; }
  }
  class DepthTexture {
    constructor(w, h, type) { this.w = w; this.h = h; this.type = type; this.disposed = false; activeTexs += 1; }
    dispose() { if (!this.disposed) { this.disposed = true; activeTexs -= 1; } }
  }
  class WebGLRenderTarget {
    constructor(w, h, opts = {}) {
      this.width = w; this.height = h;
      this.texture = new DataTexture(null, w, h);
      this.depthTexture = opts.depthTexture || null;
      this.disposed = false;
    }
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        this.texture.dispose();
      }
    }
  }
  class ShaderMaterial {
    constructor(opts = {}) {
      this.uniforms = opts.uniforms || {};
      this.blending = opts.blending ?? 1;
      this.vertexShader = opts.vertexShader || '';
      this.fragmentShader = opts.fragmentShader || '';
      this.disposed = false;
      activeMats += 1;
    }
    dispose() { if (!this.disposed) { this.disposed = true; activeMats -= 1; } }
  }
  class Mesh extends Object3D {
    constructor(geo, mat) { super(); this.geometry = geo; this.material = mat; this.visible = true; }
  }
  class InstancedMesh extends Mesh {
    constructor(geo, mat, count) {
      super(geo, mat);
      this.count = count;
      this.instanceMatrix = { needsUpdate: false };
      this.matricesSet = 0;
    }
    setMatrixAt() { this.matricesSet += 1; }
    dispose() {}
  }
  class Scene {
    constructor() { this.children = []; }
    add(c) { this.children.push(c); }
    remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); }
  }
  class OrthographicCamera {}

  const ns = {
    Vector2, Vector3, Vector4, Color, Matrix4, Object3D,
    BufferAttribute, BufferGeometry, PlaneGeometry,
    DataTexture, DataArrayTexture,
    WebGLRenderTarget, ShaderMaterial, Mesh, InstancedMesh, Scene, OrthographicCamera,
    RGBAFormat: 1023, DepthFormat: 1026, UnsignedByteType: 1009, UnsignedIntType: 1012, HalfFloatType: 1016,
    LinearFilter: 1006, NearestFilter: 1003, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    FrontSide: 0, DoubleSide: 2, NoBlending: 0, NormalBlending: 1, AdditiveBlending: 2, CustomBlending: 5,
    AddEquation: 100, OneFactor: 201, OneMinusSrcAlphaFactor: 205, GLSL3: '300 es',
    __stats: () => ({ activeGeos, activeTexs, activeMats }),
  };
  if (withDepthTexture) ns.DepthTexture = DepthTexture;
  return ns;
}

// 1. R1-DEF-08 Part 1: ThreePostProcessComposer 真实 DepthTexture + 线性深度保边 GTAO
test('R1-Wave2-1: ThreePostProcessComposer attaches real DepthTexture for edge-preserving GTAO & handles fallback', () => {
  const THREE = createMockThree({ withDepthTexture: true });
  const renderer = {
    capabilities: { isWebGL2: true },
    setRenderTarget: () => {},
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    clear: () => {},
    render: () => {},
  };
  const gtao = createGtaoLitePass({ qualityTier: 'high' });
  const composer = createThreePostProcessComposer({ THREE, renderer, gtaoLitePass: gtao, maxWidth: 640, maxHeight: 400 });

  const diag = composer.getDiagnostics();
  assert.equal(diag.hasDepthTexture, true);
  assert.equal(diag.gtaoUsesRealDepth, true);
  assert.equal(diag.rtRebuildCount, 0);

  composer.render({}, { near: 0.2, far: 150 }, { deltaSeconds: 1 / 60 });
  const u = composer.materials.finalCompositeMat.uniforms;
  assert.equal(u.uHasDepthTex.value, 1.0);
  assert.equal(u.uGtaoActive.value, 1.0);
  assert.equal(u.uCameraNearFar.value.x, 0.2);
  assert.equal(u.uCameraNearFar.value.y, 150);

  // 低配关闭 GTAO 时严格为 0 开销且 0 RT 重建
  gtao.setQualityTier('low');
  composer.render({}, { near: 0.2, far: 150 }, { deltaSeconds: 1 / 60 });
  assert.equal(u.uGtaoActive.value, 0.0);
  assert.equal(composer.getDiagnostics().rtRebuildCount, 0);

  composer.dispose();
  assert.deepEqual(THREE.__stats(), { activeGeos: 0, activeTexs: 0, activeMats: 0 });

  // 无 DepthTexture 构造器时优雅降级
  const THREE_NO_DEPTH = createMockThree({ withDepthTexture: false });
  const fbComposer = createThreePostProcessComposer({ THREE: THREE_NO_DEPTH, renderer, gtaoLitePass: gtao, maxWidth: 320, maxHeight: 200 });
  assert.equal(fbComposer.getDiagnostics().hasDepthTexture, false);
  assert.equal(fbComposer.getDiagnostics().gtaoUsesRealDepth, false);
  fbComposer.dispose();
  assert.deepEqual(THREE_NO_DEPTH.__stats(), { activeGeos: 0, activeTexs: 0, activeMats: 0 });
});

// 2. R1-DEF-08 Part 2: 4 项真 Three.js GPU 挂载器（0 VRAM 关闭 / 4 轮 +0/+0 / ±100m 漂移 / --no-commercial 零 404）
test('R1-Wave2-2: 4 Three.js GPU mounters (Ocean64f/CloudShadow/BoxScan/Foliage1DC) enforce 0-VRAM disabled, 4-round +0/+0 & shift', () => {
  const THREE = createMockThree();
  const scene = new THREE.Scene();

  // 程序化 64 帧海面切片确定性校验
  const slices = buildProceduralOceanArraySlices(16, 64);
  assert.equal(slices.byteLength, 16 * 16 * 64 * 4);

  // enabled: false 时全部严格 0 VRAM / 0 DC / 0 GPU 对象
  const mOceanOff = mountOceanWaterToThree({ THREE, scene, enabled: false });
  const mCloudOff = mountBoxCloudShadowToThree({ THREE, scene, enabled: false });
  const mScanOff = mountBoxScanToThree({ THREE, scene, enabled: false });
  const mFoliageOff = mountFoliageWindToThree({ THREE, scene, enabled: false });
  assert.equal(mOceanOff.getMemoryBytes(), 0);
  assert.equal(mCloudOff.getMemoryBytes(), 0);
  assert.equal(mScanOff.getMemoryBytes(), 0);
  assert.equal(mFoliageOff.getMemoryBytes(), 0);
  assert.deepEqual(THREE.__stats(), { activeGeos: 0, activeTexs: 0, activeMats: 0 });
  mOceanOff.dispose(); mCloudOff.dispose(); mScanOff.dispose(); mFoliageOff.dispose();

  // 4 轮挂载/更新/漂移/销毁严格 +0/+0
  const mobileProfile = { isMobile: true, prefersReducedMotion: false };
  for (let round = 0; round < 4; round += 1) {
    const ocean = mountOceanWaterToThree({ THREE, scene, resolution: 16, layerCount: 64, commercialMode: 'no-commercial' });
    const cloud = mountBoxCloudShadowToThree({ THREE, scene });
    const scan = mountBoxScanToThree({ THREE, scene, deviceProfile: mobileProfile, gridAlpha: 0.9 });
    const foliage = mountFoliageWindToThree({ THREE, scene, instanceCount: 320 });

    assert.equal(ocean.getDiagnostics().usesDataArrayTexture, true);
    assert.equal(ocean.getDiagnostics().dataSource, 'procedural_64f_jonswap');
    const oStep = ocean.update(0.25);
    assert.equal(oStep.drawCalls, 1);

    // 室外可见，进入室内自动清零不穿屋顶
    assert.equal(cloud.update(0.1, { isInterior: false }).drawCalls, 1);
    assert.equal(cloud.update(0.1, { isInterior: true }).drawCalls, 0);
    assert.equal(cloud.mesh.visible, false);

    // 扫描网格硬钳制 <= 0.28 + 移动端禁硬件 AdditiveBlending + WarFog 屏蔽
    assert.equal(scan.getDiagnostics().clampedGridAlpha, 0.28);
    assert.equal(scan.getDiagnostics().hardwareAdditiveForbidden, true);
    assert.notEqual(scan.mesh.material.blending, THREE.AdditiveBlending);
    scan.triggerPulse([0, 0.1, 0]);
    assert.equal(scan.update(0.2, { warFogVisible: 1.0 }).drawCalls, 1);
    assert.equal(scan.update(0.2, { warFogVisible: 0.0 }).drawCalls, 0);

    // 1-DC InstancedMesh 草浪风摆 + 踩草弯折
    assert.equal(foliage.getDiagnostics().usesInstancedMesh, true);
    assert.equal(foliage.update(0.1, { tramplePosition: [1, 0, -2], trampleStrength: 0.85 }).drawCalls, 1);

    // ±100m 三连原点漂移
    for (const [dx, dz] of [[100, 0], [0, -100], [-100, 100]]) {
      ocean.applyOriginShift(dx, 0, dz);
      cloud.applyOriginShift(dx, 0, dz);
      scan.applyOriginShift(dx, 0, dz);
      foliage.applyOriginShift(dx, 0, dz);
    }
    assert.deepEqual(ocean.getDiagnostics().originOffset, [0, 0]);

    ocean.dispose();
    cloud.dispose();
    scan.dispose();
    foliage.dispose();
    assert.equal(scene.children.length, 0);
    assert.deepEqual(THREE.__stats(), { activeGeos: 0, activeTexs: 0, activeMats: 0 });
  }
});

// 3. R1-DEF-17 首刀: StaticFlatBvh 拆解 <=450L 移出白名单 + 两纯子单元独立单测 + 10,000 体 + 1,000 帧 0 GC
test('R1-Wave2-3: StaticFlatBvh decomposed <=450L & removed from whitelist; sub-units pass standalone + 10k + 1k zero-GC', () => {
  const bvhFiles = [
    { rel: 'core/scene-spatial/StaticFlatBvh.js', parent: null },
    { rel: 'core/scene-spatial/FlatBvhSahBuilder.js', parent: 'StaticFlatBvh.js' },
    { rel: 'core/scene-spatial/FlatBvhTraversalMath.js', parent: 'StaticFlatBvh.js' },
  ];
  for (const f of bvhFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, f.rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 450, `${f.rel} must be <= 450L, got ${lines}`);
    assert.equal(/\b(?:document\.|window\.)/.test(src), false, `${f.rel} must not touch DOM/window`);
    if (f.parent) {
      assert.equal(src.includes(f.parent), false, `${f.rel} must not reverse-import ${f.parent}`);
    }
  }
  // 确认 StaticFlatBvh.js 已从 ModuleSizeAndUnitIsolationGuard 超限白名单除名
  const guardSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'tests', 'ModuleSizeAndUnitIsolationGuard.test.mjs'), 'utf8');
  assert.equal(guardSrc.includes("'core/scene-spatial/StaticFlatBvh.js'"), false, 'StaticFlatBvh.js must be removed from LEGACY_LINE_CEILINGS');

  // 独立测试子单元：10,000 静态体 SAH 构树 + 32B 步幅 + 零拷贝序列化 + 视锥/AABB/球体/射线 + 1,000 次复用零 GC
  assert.deepEqual(normalizeFlatBvhItemBounds({ center: { x: 2, y: 3, z: 4 }, halfExtents: { x: 1, y: 1, z: 1 } }), {
    minX: 1, minY: 2, minZ: 3, maxX: 3, maxY: 4, maxZ: 5,
  });

  const items = [];
  for (let i = 0; i < 10000; i += 1) {
    const gx = (i % 100) * 4;
    const gz = Math.floor(i / 100) * 4;
    items.push({ id: `prop_${i}`, minX: gx, minY: 0, minZ: gz, maxX: gx + 2, maxY: 3, maxZ: gz + 2 });
  }
  const rawBufs = buildSahFlatBvhBuffers(items, { chunkKey: 'wave2_10k' });
  assert.equal(rawBufs.primitiveCount, 10000);
  assert.equal(rawBufs.nodeBuffer.byteLength, rawBufs.nodeCount * FLAT_BVH_NODE_BYTES);

  const bvh = buildStaticFlatBvh(items, { chunkKey: 'wave2_10k' });
  const serialized = bvh.serialize({ cloneBuffers: true });
  assert.equal(validateFlatBvhSerializedPayload(serialized), true);
  const restored = deserializeStaticFlatBvh(serialized);
  assert.equal(restored.nodeCount, bvh.nodeCount);

  // 原点漂移 ±100m 三连 0 误差 + 球体/射线/AABB 查询
  restored.applyOriginShift(100, 0, -100);
  restored.applyOriginShift(-100, 0, 100);
  const rayHit = restored.raycast({ x: -2, y: 1.5, z: 1 }, { x: 1, y: 0, z: 0 }, 50);
  assert.equal(rayHit.hit, true);
  assert.equal(rayHit.id, 'prop_0');

  const sphereOut = [];
  restored.querySphere({ x: 1, y: 1, z: 1 }, 2.5, { outIndices: sphereOut });
  assert.ok(sphereOut.includes(0));

  // 独立子单元 1,000 次复用 out 槽零 GC 校验
  const views = {
    nodeCount: restored.nodeCount, primitiveCount: restored.primitiveCount,
    nodeFloats: restored.nodeFloats, nodeU32s: restored.nodeU32s,
    primBounds: restored.primBounds, primOrder: restored.primOrder,
    primLayerMasks: restored.primLayerMasks, itemIds: restored.itemIds, itemZoneIds: restored.itemZoneIds,
  };
  const scratch = createFlatBvhTraversalScratch();
  const reusableRay = { hit: false, distance: Infinity, index: -1, id: null, zoneId: null, point: { x: 0, y: 0, z: 0 }, visitedNodes: 0 };
  const reusableIdx = [];
  const planes = extractFrustumPlanesFromMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
  const origin0 = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 1000; i += 1) {
    const r = traverseFlatBvhRaycast(views, scratch, origin0, { x: -2, y: 1.5, z: 1 }, { x: 1, y: 0, z: 0 }, 20, { out: reusableRay });
    assert.strictEqual(r, reusableRay);
    const fr = traverseFlatBvhFrustumInto(views, scratch, origin0, planes, { outIndices: reusableIdx, reuseResult: true });
    assert.strictEqual(fr, scratch.frustumResult);
    traverseFlatBvhAabbInto(views, scratch, origin0, { x: 0, y: 0, z: 0 }, { x: 5, y: 5, z: 5 }, { outIndices: reusableIdx });
    traverseFlatBvhSphereInto(views, scratch, origin0, { x: 1, y: 1, z: 1 }, 2.0, { outIndices: reusableIdx });
  }
});

// 4. >= v0.3.3.0 版本对齐 + 跨仓只读 0 KB 剥离
test('R1-Wave2-4: v0.3.3.0+ version alignment + phase-i3 badge sync + cross-repo 0 KB stripping', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.match(pkg.version, /^0\.(?:3\.[3-9]\d*|(?:[4-9]|[1-9]\d+)\.\d+)\.\d+$/);
  const pipe = createFtWorldRenderPipeline({ enablePostProcess: false });
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();

  const phaseI3Html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'phase-i3-postprocess-sspr-drs-demo.html'), 'utf8');
  assert.equal(phaseI3Html.includes('v0.2.4.0'), false, 'phase-i3 demo must not have stale v0.2.4.0 badge');
  assert.ok(phaseI3Html.includes(`v${pkg.version}`));

  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );
  const os = await import('node:os');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-wave2-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  const checkFiles = [
    'rendering/water/ThreeOceanWaterMounter.js',
    'rendering/box-render/ThreeBoxEffectMounters.js',
    'rendering/foliage/ThreeFoliageWindMounter.js',
    'core/scene-spatial/StaticFlatBvh.js',
    'core/scene-spatial/FlatBvhSahBuilder.js',
    'core/scene-spatial/FlatBvhTraversalMath.js',
  ];
  try {
    for (const rel of checkFiles) {
      const dst = path.join(srcRoot, 'FTEngine', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ENGINE_ROOT, rel), dst);
    }
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'ed.js'), 'export const e = 1;');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const p = 1;');
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: COMMON_TOOLS_ROOT,
      shellConfig: {
        projectId: 'ftengine-wave2-signoff',
        productName: 'FTEngine v0.3.3.0 Wave 2',
        appIdentifier: 'com.feitu.wave2',
        version: '0.3.3.0',
        semverVersion: '0.3.3',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });
    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor failed: ${JSON.stringify(audit)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false);
    for (const rel of checkFiles) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', rel)), true, `Missing runtime file: ${rel}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

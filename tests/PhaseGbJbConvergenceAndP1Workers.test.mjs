// PhaseGbJbConvergenceAndP1Workers.test.mjs — 决策 #66 Wave 2（FTEngine v0.4.1.0）全量专项验收单测。
// 覆盖：
//   1. Phase G-B：7 个内部渲染模块收敛消费 FTGraphics（支持外部共享注入 + 无参零破坏兜底 + ThreePostProcessComposer <= 450L + 重复逻辑清零）；
//   2. Phase G-B 4 条零回归红线（r170 390×844×DPR=2×DRS=0.75× 0 裁切、uInteriorBlend+R3-DEF-03 LUT 防覆写、0 硬件 Additive+BoxScan 收环+懒漂移+4轮+0/+0、SSPR 单 Pass 合批与 WebGL2 零错降级）；
//   3. Phase J-B P1-3：9 区块 32B SAH BVH 构树、33×33 4-Splat 归一化地形块（R+G+B+A===255）、64³ 1 MiB 云噪与 ProceduralSkyMathAndNoise 逐字节同源；
//   4. Phase J-B P1-4：1,024 体软件视锥 + 128×64 深度缓冲遮挡剔除 Ping-Pong（copiedBytes===0、main_fallback 逐字节一致、漂移先还缓冲后丢弃）；
//   5. v0.4.1.0 版本对齐与 2 段子域 core/worker-jobs 闭包零膨胀验证。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWorkerJobSystem, createTransferableBufferPool } from '../core/index.js';
import {
  createZeroCopyJobChannel,
  runCloudNoise64Kernel,
  runSahBvhBuildKernel,
  runSoftwareOcclusionCullKernel,
  runTerrainChunkKernel,
} from '../core/worker-jobs/index.js';
import { createFtProfiler } from '../profiler/index.js';
import { QUALITY_TIERS } from '../quality/QualityContracts.js';
import { FT_GRAPHICS_VERSION, createFTGraphicsSync } from '../rendering/graphics/index.js';
import { createThreePostProcessComposer } from '../rendering/post-process/ThreePostProcessComposer.js';
import { createToneMappingController, COLOR_GRADING_LUT_PRESETS } from '../rendering/post-process/ToneMapping.js';
import { mountOceanWaterToThree } from '../rendering/water/ThreeOceanWaterMounter.js';
import { mountBoxCloudShadowToThree, mountBoxScanToThree } from '../rendering/box-render/ThreeBoxEffectMounters.js';
import { createBoxScanVolume } from '../rendering/box-render/BoxScanVolume.js';
import { mountFoliageWindToThree } from '../rendering/foliage/ThreeFoliageWindMounter.js';
import { mountShellFurToThree } from '../rendering/foliage/ThreeShellFurMounter.js';
import { mountSsprReflectionToThree } from '../rendering/reflections/ThreeSsprMounter.js';
import { createSsprPlanarReflectionPass, SSPR_MODES } from '../rendering/reflections/SsprPlanarReflectionPass.js';
import { buildProceduralCloudNoise3D } from '../rendering/sky/ProceduralSkyMathAndNoise.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

function countLines(rel) {
  return fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
}

function makeMockThreeEnv() {
  let geoAlive = 0; let matAlive = 0; let texAlive = 0; let rtAlive = 0;
  class Vec2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
  class Vec3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } normalize() { return this; } }
  class Vec4 { constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
  class Geo {
    constructor() { geoAlive += 1; this.attributes = { position: { array: new Float32Array(24) } }; }
    rotateX() {} setAttribute() {} setIndex() {}
    dispose() { geoAlive -= 1; }
  }
  class Mat { constructor(opts = {}) { matAlive += 1; Object.assign(this, opts); } dispose() { matAlive -= 1; } }
  class Tex { constructor(data, w, h, l = 1) { texAlive += 1; this.image = { data, width: w, height: h, depth: l }; this.unpackAlignment = 4; } dispose() { texAlive -= 1; } }
  class Rt {
    constructor(w, h, opts = {}) {
      rtAlive += 1; this.width = w; this.height = h;
      this.texture = new Tex(null, w, h);
      this.depthTexture = opts.depthTexture || null;
      this.viewport = new Vec4(0, 0, w, h);
      this.scissor = new Vec4(0, 0, w, h);
      this.scissorTest = false;
    }
    dispose() { rtAlive -= 1; this.texture.dispose(); }
  }
  class Mesh {
    constructor(g, m) { this.geometry = g; this.material = m; this.position = new Vec3(); this.rotation = { x: 0, y: 0, z: 0 }; this.visible = true; }
    add() {} remove() {} dispose() {}
  }
  class InstancedMesh extends Mesh {
    constructor(g, m, c) { super(g, m); this.count = c; this.instanceMatrix = { needsUpdate: false }; }
    setMatrixAt() {}
  }
  const THREE = {
    GLSL3: '300 es', NormalBlending: 1, AdditiveBlending: 2, FrontSide: 0, DoubleSide: 2,
    LinearFilter: 1006, NearestFilter: 1003, ClampToEdgeWrapping: 1001, RepeatWrapping: 1000,
    RGBAFormat: 1023, DepthFormat: 1026, UnsignedByteType: 1009, UnsignedIntType: 1012, HalfFloatType: 1016, NoToneMapping: 0,
    Vector2: Vec2, Vector3: Vec3, Vector4: Vec4, Color: class { constructor(h) { this.hex = h; } },
    Matrix4: class {}, Object3D: class { constructor() { this.position = new Vec3(); this.rotation = new Vec3(); this.scale = new Vec3(1, 1, 1); this.matrix = {}; } updateMatrix() {} },
    Quaternion: class { setFromUnitVectors() {} },
    BufferGeometry: Geo, PlaneGeometry: Geo, SphereGeometry: Geo, BufferAttribute: class { constructor(a, n) { this.array = a; this.itemSize = n; } },
    ShaderMaterial: Mat, DataTexture: Tex, DataArrayTexture: Tex, DepthTexture: Tex, WebGLRenderTarget: Rt,
    Mesh, InstancedMesh, Group: Mesh, Scene: Mesh, OrthographicCamera: class {},
  };
  const listeners = new Map();
  const domElement = {
    addEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).concat(fn)); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter((f) => f !== fn)); },
    dispatch(type) { for (const fn of listeners.get(type) || []) fn(); },
  };
  const renderer = {
    isWebGLRenderer: true, domElement, info: { autoReset: true, render: { calls: 9, triangles: 3200 } },
    getPixelRatio: () => 2,
    setRenderTarget() {}, setViewport() {}, setScissor() {}, setScissorTest() {}, clear() {}, render() {},
  };
  const scene = { children: [], add(o) { this.children.push(o); }, remove(o) { this.children = this.children.filter((x) => x !== o); } };
  return { THREE, renderer, scene, listeners, getAlive: () => ({ geoAlive, matAlive, texAlive, rtAlive }) };
}

test('W2-1 [Phase G-B]: 7 个渲染模块收敛至 FTGraphics（<=450L + 重复逻辑清零 + 共享注入与无参兜底双兼容）', () => {
  // 1) 行数与重复代码静态审校
  assert.ok(countLines('rendering/post-process/ThreePostProcessComposer.js') <= 450, 'ThreePostProcessComposer 须瘦身至 <= 450L');
  const compSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/post-process/ThreePostProcessComposer.js'), 'utf8');
  assert.doesNotMatch(compSrc, /function\s+bindOffscreenSubrect/, 'ThreePostProcessComposer 严禁保留重复手写 bindOffscreenSubrect');
  assert.doesNotMatch(compSrc, /addEventListener\s*\(\s*['"]webglcontextrestored['"]/, 'ThreePostProcessComposer 严禁重复监听 webglcontextrestored');

  const boxSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/box-render/ThreeBoxEffectMounters.js'), 'utf8');
  assert.doesNotMatch(boxSrc, /resolveSafeBlendingMode\s*\(/, 'ThreeBoxEffectMounters 应统一经 FTGraphics.resolveBlending 收口');
  assert.ok(countLines('rendering/box-render/ThreeBoxEffectMounters.js') <= 450);

  const ssprSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/reflections/SsprPlanarReflectionPass.js'), 'utf8');
  assert.doesNotMatch(ssprSrc, /createComputeKernelRegistry\s*\(/, 'SsprPlanarReflectionPass 应统一经 FTGraphics 收口 Compute 派发');

  // 2) 全部 7 模块支持外部共享注入同一个 FTGraphics 实例 + 未传时内部 createFTGraphicsSync 零破坏兜底
  const env = makeMockThreeEnv();
  const profiler = createFtProfiler();
  const sharedGfx = createFTGraphicsSync({
    THREE: env.THREE, renderer: env.renderer, canvas: env.renderer.domElement,
    profiler, deviceProfile: { isMobile: true, isIos: true }, maxWidth: 390, maxHeight: 844,
  });

  const composer = createThreePostProcessComposer({ THREE: env.THREE, renderer: env.renderer, graphics: sharedGfx, maxWidth: 390, maxHeight: 844 });
  const ocean = mountOceanWaterToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, resolution: 8, layerCount: 4 });
  const cloud = mountBoxCloudShadowToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx });
  const scan = mountBoxScanToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, deviceProfile: { isMobile: true } });
  const foliage = mountFoliageWindToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, instanceCount: 32 });
  const fur = mountShellFurToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx });
  const ssprMount = mountSsprReflectionToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx });
  const ssprPass = createSsprPlanarReflectionPass({ graphics: sharedGfx, backend: 'webgl2' });

  for (const mod of [composer, ocean, cloud, scan, foliage, fur, ssprMount, ssprPass]) {
    assert.equal(mod.getDiagnostics().usesFtGraphics, true);
    assert.equal(mod.graphics, sharedGfx);
  }

  // 验证无参（不传 graphics）懒兜底 100% 兼容旧调用方式
  const fallbackOcean = mountOceanWaterToThree({ THREE: env.THREE, scene: env.scene, enabled: false });
  assert.equal(fallbackOcean.getDiagnostics().usesFtGraphics, true);
  assert.equal(fallbackOcean.getMemoryBytes(), 0);
  fallbackOcean.dispose();

  // 卸载子模块不得误销毁外部共享 sharedGfx
  for (const mod of [composer, ocean, cloud, scan, foliage, fur, ssprMount, ssprPass]) mod.dispose();
  assert.equal(sharedGfx.getDiagnostics().disposed, false);
  sharedGfx.dispose();
  assert.deepEqual(env.getAlive(), { geoAlive: 0, matAlive: 0, texAlive: 0, rtAlive: 0 });
});

test('W2-2 [Phase G-B 4红线]: r170 视口/LUT 防覆写/BoxScan 收环/懒漂移/4 轮+0/+0 与 SSPR 单 Pass 合批', () => {
  const env = makeMockThreeEnv();
  const sharedGfx = createFTGraphicsSync({ THREE: env.THREE, renderer: env.renderer, canvas: env.renderer.domElement, maxWidth: 390, maxHeight: 844 });
  const tone = createToneMappingController();

  // 红线 1 & 2：390×844×DPR=2×DRS=0.75× 物理子区 + uInteriorBlend=1.0 + R3-DEF-03 LUT 防覆写 + 唯一托管 webglcontextrestored
  const composer = createThreePostProcessComposer({
    THREE: env.THREE, renderer: env.renderer, graphics: sharedGfx, toneMapping: tone, maxWidth: 390, maxHeight: 844,
  });
  composer.setViewportSize(390, 844);
  composer.setDrsScale(0.75);
  composer.setInteriorBlend(1.0);
  tone.transitionLutPreset(COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id, 0.4);
  composer.setLutData(new Uint8Array(256 * 16 * 4).fill(0xa5), 'shared_assets_ktx2', null, COLOR_GRADING_LUT_PRESETS.WASTELAND_DUSK_BATTLE.id);
  for (let i = 0; i < 6; i += 1) {
    tone.update(0.05);
    const m = composer.render({}, { near: 0.1, far: 150 });
    assert.equal(m.executed, true);
    assert.deepEqual(m.baseViewport, { width: 292, height: 633 });
    assert.equal(m.rtRebuildCount, 0);
  }
  assert.equal(composer.activeLutSource, 'shared_assets_ktx2', '过渡期严禁程序化 LUT 覆写外部 KTX2');
  assert.equal(composer.getDiagnostics().interiorBlend, 1.0);
  env.renderer.domElement.dispatch('webglcontextrestored');
  assert.equal(composer.getDiagnostics().contextRestoreCount, 1, '应经 FTGraphics 唯一托管触发 composer 恢复');

  // 红线 3：BoxScan 移动端禁硬件 AdditiveBlending + 脉冲结束收环 + 4 轮 ShellFur/SSPR 开关 +0/+0
  const scanVol = createBoxScanVolume({ maxRadius: 10, expansionSpeed: 20 });
  const scan = mountBoxScanToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, boxScanVolume: scanVol, deviceProfile: { isMobile: true } });
  assert.equal(scan.blendPolicy.hardwareAdditiveForbidden, true);
  scan.triggerPulse();
  scan.update(0.2);
  assert.equal(scan.mesh.visible, true);
  scan.update(1.0);
  assert.equal(scan.mesh.visible, false, '脉冲结束后必须自动隐藏扫描环');

  const fur = mountShellFurToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, enabled: false });
  const sspr = mountSsprReflectionToThree({ THREE: env.THREE, scene: env.scene, graphics: sharedGfx, enabled: false });
  fur.applyOriginShift(100, 5, -100);
  sspr.applyOriginShift(100, 5, -100);
  for (let r = 0; r < 4; r += 1) {
    fur.setEnabled(true); sspr.setEnabled(true);
    assert.equal(fur.group.position.x, 100);
    assert.equal(sspr.mesh.position.x, 100);
    fur.setEnabled(false); sspr.setEnabled(false);
    assert.equal(fur.getMemoryBytes(), 0);
    assert.equal(sspr.getMemoryBytes(), 0);
  }

  // 红线 4：SSPR WebGPU 单 GPUComputePassEncoder 合批经 FTGraphics 收口
  let passes = 0; let wg = 0;
  const mockGpu = { createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}) };
  const mockEnc = { beginComputePass: () => { passes += 1; return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups(x, y, z) { wg += x * y * z; }, end() {} }; } };
  const webgpuGfx = createFTGraphicsSync({ gpuDevice: mockGpu, preferredBackend: 'webgpu' });
  const ssprGpuPass = createSsprPlanarReflectionPass({ graphics: webgpuGfx, backend: 'webgpu', qualityTier: QUALITY_TIERS.HIGH, maxWidth: 128, maxHeight: 64 });
  const exec = ssprGpuPass.execute({ commandEncoder: mockEnc });
  assert.equal(exec.ssprMode, SSPR_MODES.WEBGPU_ARBITRARY_PLANE);
  assert.equal(exec.batchedSinglePass, true);
  assert.equal(exec.actualGpuDispatches, 3);
  assert.equal(passes, 1);
  assert.ok(wg > 0);

  composer.dispose(); scan.dispose(); fur.dispose(); sspr.dispose(); ssprGpuPass.dispose();
  webgpuGfx.dispose(); sharedGfx.dispose();
  assert.deepEqual(env.getAlive(), { geoAlive: 0, matAlive: 0, texAlive: 0, rtAlive: 0 });
});

test('W2-3 [Phase J-B P1-3]: SAH BVH 9 区块构树 + 4-Splat 归一化地形块 + 64³ 1 MiB 云噪与主线程逐字节同源', async () => {
  assert.ok(countLines('core/worker-jobs/SpatialAndCullingKernels.js') <= 420);
  assert.ok(countLines('core/worker-jobs/ZeroCopyJobChannel.js') <= 420);
  const kSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'core/worker-jobs/SpatialAndCullingKernels.js'), 'utf8');
  assert.doesNotMatch(kSrc, /from\s+['"]\.\.\//);
  assert.doesNotMatch(kSrc, /\b(?:window|document)\./);

  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const channel = createZeroCopyJobChannel({ workerJobSystem: workerSys });

  // 1) 9 区块 SAH BVH 零拷贝构树（每块 128 图元）
  for (let cz = -1; cz <= 1; cz += 1) {
    for (let cx = -1; cx <= 1; cx += 1) {
      const primCount = 128;
      const boundsBuf = workerSys.bufferPool.acquire(primCount * 24);
      const bf = new Float32Array(boundsBuf, 0, primCount * 6);
      for (let i = 0; i < primCount; i += 1) {
        const bx = cx * 100 + (i % 16) * 5;
        const bz = cz * 100 + Math.floor(i / 16) * 5;
        bf[i * 6] = bx; bf[i * 6 + 1] = 0; bf[i * 6 + 2] = bz;
        bf[i * 6 + 3] = bx + 2; bf[i * 6 + 4] = 3; bf[i * 6 + 5] = bz + 2;
      }
      const res = await channel.dispatchSahBvhBuild({
        primBoundsView: new Float32Array(boundsBuf), primCount, chunkKey: `chunk_${cx}_${cz}`,
      });
      assert.equal(res.copiedBytes, 0);
      assert.equal(res.magic, 0x56425446);
      assert.equal(res.nodeByteStride, 32);
      assert.ok(res.nodeCount >= 3 && res.nodeCount <= primCount * 2);
      const rootF32 = new Float32Array(res.bvhNodesBuf, 0, 8);
      assert.ok(rootF32[0] <= cx * 100 && rootF32[4] >= cx * 100 + 75);
      // 验证与直接核函数逐字节一致
      const direct = runSahBvhBuildKernel({ primBoundsBuf: res.returnedBoundsBuf, primCount, chunkKey: `chunk_${cx}_${cz}` }).value;
      assert.deepEqual(new Uint8Array(res.bvhNodesBuf, 0, res.nodeCount * 32), new Uint8Array(direct.bvhNodesBuf, 0, direct.nodeCount * 32));
      channel.releaseBufferSafely(res.bvhNodesBuf);
      channel.releaseBufferSafely(res.primOrderBuf);
      channel.releaseBufferSafely(res.returnedBoundsBuf);
    }
  }

  // 2) 地形块语义生成（33×33 高度 + R+G+B+A === 255 严格归一化）
  const terr = await channel.dispatchTerrainChunkBuild({ chunkX: 1, chunkZ: -1, gridRes: 33 });
  assert.equal(terr.copiedBytes, 0);
  const splat = new Uint8Array(terr.splatOutBuf);
  for (let i = 0; i < 33 * 33; i += 1) {
    const sum = splat[i * 4] + splat[i * 4 + 1] + splat[i * 4 + 2] + splat[i * 4 + 3];
    assert.equal(sum, 255, `4-Splat 顶点 ${i} 必须严格归一化至 255，实得 ${sum}`);
  }
  const terrDirect = runTerrainChunkKernel({ chunkX: 1, chunkZ: -1, gridRes: 33 }).value;
  assert.deepEqual(new Uint8Array(terr.splatOutBuf), new Uint8Array(terrDirect.splatOutBuf));
  channel.releaseBufferSafely(terr.heightOutBuf);
  channel.releaseBufferSafely(terr.splatOutBuf);

  // 3) 64³ 1 MiB 3D 云噪零拷贝生成并与 ProceduralSkyMathAndNoise 逐字节一致
  const noiseBuf = workerSys.bufferPool.acquire(64 * 64 * 64 * 4);
  const cloudRes = await channel.dispatchCloudNoise64({ resolution: 64, noiseOutBuffer: noiseBuf });
  assert.equal(cloudRes.copiedBytes, 0);
  assert.equal(cloudRes.byteLength, 1048576);
  const refSkyNoise = buildProceduralCloudNoise3D(64, { useCache: false });
  assert.deepEqual(new Uint8Array(cloudRes.noiseOutBuf), refSkyNoise.data, '64³ 云噪核必须与 ProceduralSkyMathAndNoise 逐字节同源');
  const directCloud = runCloudNoise64Kernel({ resolution: 64 }).value;
  assert.deepEqual(new Uint8Array(cloudRes.noiseOutBuf), new Uint8Array(directCloud.noiseOutBuf));
  channel.releaseBufferSafely(cloudRes.noiseOutBuf);
  workerSys.dispose();
});

test('W2-4 [Phase J-B P1-4]: 千体软件视锥+深度缓冲遮挡剔除 Ping-Pong（copiedBytes===0 + 漂移先还缓冲后丢弃）', async () => {
  const workerSys = createWorkerJobSystem({ forceMainThreadFallback: true });
  const channel = createZeroCopyJobChannel({ workerJobSystem: workerSys });
  const cullPP = channel.createSoftwareCullPingPong({ maxInstances: 1024 });

  // 简单正交/透视投影 + 6 个轴对齐视锥平面：x∈[-20,20], y∈[-20,20], z∈[-40,-1]
  const frustumPlanes = new Float32Array([
    1, 0, 0, 20, -1, 0, 0, 20,
    0, 1, 0, 20, 0, -1, 0, 20,
    0, 0, -1, -1, 0, 0, 1, 40,
  ]);
  // 标准透视投影列主序 VP（fov≈67°, aspect=1, near=1, far=40）：x=-5,z=-25 -> ndcX=-0.30 (sx=44 落于近墙内)
  const viewProj = new Float32Array([
    1.5, 0, 0, 0,
    0, 1.5, 0, 0,
    0, 0, -1.0513, -1,
    0, 0, -2.0513, 0,
  ]);

  let lastVisCount = 0;
  for (let round = 0; round < 25; round += 1) {
    const boundsBuf = workerSys.bufferPool.acquire(1024 * 16);
    const depthBuf = workerSys.bufferPool.acquire(128 * 64 * 4);
    const sf = new Float32Array(boundsBuf);
    const df = new Float32Array(depthBuf);
    df.fill(1.0);
    // 在屏幕中心左半区放一堵近处遮挡墙（深度 0.25）
    for (let y = 16; y < 48; y += 1) {
      for (let x = 20; x < 64; x += 1) df[y * 128 + x] = 0.25;
    }

    for (let i = 0; i < 1024; i += 1) {
      if (i < 100) {
        // 视锥外（相机背后 z=+15）
        sf[i * 4] = 0; sf[i * 4 + 1] = 0; sf[i * 4 + 2] = 15; sf[i * 4 + 3] = 0.5;
      } else if (i < 250) {
        // 被近墙遮挡（x=-5, y=0, z=-25 -> 深度远大于 0.25）
        sf[i * 4] = -5; sf[i * 4 + 1] = 0; sf[i * 4 + 2] = -25; sf[i * 4 + 3] = 0.4;
      } else {
        // 可见区（右半区 x=+6, z=-10）
        sf[i * 4] = 6 + ((i % 10) * 0.6); sf[i * 4 + 1] = ((i % 7) - 3) * 0.8; sf[i * 4 + 2] = -10 - (i % 8); sf[i * 4 + 3] = 0.5;
      }
    }

    const res = await cullPP.dispatchCull({
      instanceBoundsView: new Float32Array(boundsBuf), instanceCount: 1024,
      frustumPlanes, viewProjMatrix: viewProj, occluderDepthView: new Float32Array(depthBuf),
      depthWidth: 128, depthHeight: 64,
    });
    assert.equal(res.swapped, true);
    assert.equal(res.copiedBytes, 0);
    assert.equal(res.frustumCulledCount, 100);
    assert.ok(res.occlusionCulledCount >= 100, `应遮挡剔除墙后实例，实得 ${res.occlusionCulledCount}`);
    assert.equal(res.visibleCount + res.frustumCulledCount + res.occlusionCulledCount, 1024);
    lastVisCount = res.visibleCount;

    if (round === 0) {
      const direct = runSoftwareOcclusionCullKernel({
        instanceBoundsBuf: res.returnedBoundsBuf, instanceCount: 1024,
        frustumPlanes, viewProjMatrix: viewProj, occluderDepthBuf: res.returnedDepthBuf, depthWidth: 128, depthHeight: 64,
      }).value;
      assert.deepEqual(res.frontBits, new Uint32Array(direct.visibilityOutBuf));
    }

    channel.releaseBufferSafely(res.returnedBoundsBuf);
    channel.releaseBufferSafely(res.returnedDepthBuf);
  }
  assert.ok(lastVisCount > 700 && cullPP.swapCount === 25);
  assert.ok(channel.getDiagnostics().poolReuseRate >= 0.90);

  // 漂移在途过期丢弃：先归还缓冲再丢弃
  let resolvePending = null;
  const mockSys = {
    bufferPool: createTransferableBufferPool(),
    getDiagnostics: () => ({ workerMode: 'main_fallback' }),
    enqueue: (_t, p) => new Promise((r) => { resolvePending = () => r(runSoftwareOcclusionCullKernel(p).value); }),
  };
  const ch2 = createZeroCopyJobChannel({ workerJobSystem: mockSys });
  const b2 = mockSys.bufferPool.acquire(1024 * 16);
  const v2 = mockSys.bufferPool.acquire(128);
  const inflight = ch2.dispatchZeroCopy({ taskType: 'p1_software_cull', payload: { instanceBoundsBuf: b2, instanceCount: 1024, visibilityOutBuf: v2 }, buffers: [b2, v2] });
  ch2.notifyOriginShift(100, 0, -100);
  resolvePending();
  const stale = await inflight;
  assert.equal(stale.stale, true);
  assert.equal(stale.buffersReturned, true);
  assert.equal(mockSys.bufferPool.getStats().pooledBuffers, 2);

  cullPP.dispose();
  workerSys.dispose();
});

test('W2-5: v0.4.1.0 版本对齐 + 2 段子域 core/worker-jobs 闭包零膨胀校验', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[4-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  assert.equal(FT_GRAPHICS_VERSION, pkg.version);

  const syncCorePath = path.join(WORKSPACE_ROOT, 'FTCommonTools', 'sync-ft-engine', 'SyncFtEngineCore.js');
  if (fs.existsSync(syncCorePath)) {
    const { resolveModuleDependencyClosure } = await import(`file:///${syncCorePath.replace(/\\/g, '/')}`);
    const closure = await resolveModuleDependencyClosure(ENGINE_ROOT, ['core/worker-jobs']);
    const mods = closure.resolvedModules || closure.modules || closure;
    assert.ok(mods.includes('core/worker-jobs'));
    assert.equal(mods.includes('core'), false);
    assert.equal(mods.includes('editor'), false);
  }
});

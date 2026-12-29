// PhaseL3AAssetTrailHitstop.test.mjs — 决策 #63 Wave 2 Phase L3A（FTEngine v0.3.0.0）专项验收单测。
// 覆盖范围：
//   1. ThreePostProcessComposer.js 根治 interiorMask 左下象限硬编码 -> uInteriorBlend 全屏均匀室内底光与 FtWorldRenderPipeline 联动；
//   2. L1 core/AssetManager.js + core/asset-manager/AssetResourceDisposer.js（并发去重、失败不留脏缓存、引用计数、4 轮 releaseByTag +0/+0、--no-commercial 静默兜底、失上下文恢复）；
//   3. L2 rendering/vfx/TrailRenderer.js + TrailRibbonGeometry.js（blade/projectile 双模式、1,000 帧零 GC out 槽、移动端/冷铁禁硬件 AdditiveBlending、±100m 原点漂移无撕裂、4 轮 mount/dispose +0/+0）；
//   4. L3 world/camera/CameraImpulseAndHitstop.js + ImpulseDecayMath.js（ZERO_DAMAGE_DEFLECT=0ms、32/52/65/90ms 预设、优先级覆盖、二阶弹簧 6-DOF、距离衰减、prefersReducedMotion <= 30%、±100m 不变性、1,000 帧零 GC）；
//   5. SPEC-ENG-KISS-001 <=600L 守门 + 无反向导入 + v0.3.0.0 对齐 + 跨仓只读 0 KB 剥离验证。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ASSET_LOAD_STATES,
  COMMERCIAL_MODES,
  ENGINE_EVENTS,
  createAssetManager,
  createEngineEventBus,
  createReducedMotionPolicy,
  detectRuntimeDeviceProfile,
  disposeAssetResource,
  normalizeAssetTags,
} from '../core/index.js';
import { SAFE_BLEND_INTENTS } from '../rendering/common/index.js';
import {
  THREE_GLSL3_POST_COMPOSITE_FRAG,
  createThreePostProcessComposer,
} from '../rendering/post-process/index.js';
import {
  THREE_GLSL3_TRAIL_FRAG,
  THREE_GLSL3_TRAIL_VERT,
  TRAIL_MODES,
  buildTrailRibbonVerticesInto,
  createTrailMeshBuffers,
  createTrailRenderer,
  createTrailRibbonRingBuffer,
  mountTrailRendererToThree,
  pushTrailSample,
  shiftTrailRibbonOrigin,
} from '../rendering/vfx/index.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import {
  HITSTOP_PRESETS_MS,
  REDUCED_MOTION_IMPULSE_SCALE,
  addSpringImpulse,
  applyCameraImpulseToPoseInto,
  computeImpulseDistanceAttenuation,
  createCameraImpulseOutSlot,
  createCameraImpulseRig,
  createHitstopController,
  createSecondOrderSpringState,
  stepSecondOrderSpringInto,
} from '../world/camera/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_TOOLS_ROOT = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools');

function createMockThreeAsset(tracker, id) {
  tracker.geometries += 1;
  tracker.materials += 1;
  tracker.textures += 1;
  let geoDisposed = false;
  let matDisposed = false;
  let texDisposed = false;

  const map = {
    isTexture: true,
    image: { width: 256, height: 256 },
    dispose() {
      if (texDisposed) return;
      texDisposed = true;
      tracker.textures -= 1;
    },
  };
  const geometry = {
    isBufferGeometry: true,
    attributes: { position: { array: new Float32Array(300) } },
    dispose() {
      if (geoDisposed) return;
      geoDisposed = true;
      tracker.geometries -= 1;
    },
  };
  const material = {
    isMaterial: true,
    map,
    dispose() {
      if (matDisposed) return;
      matDisposed = true;
      tracker.materials -= 1;
    },
  };
  return {
    id,
    scene: {
      children: [{ geometry, material }],
    },
    vramBytes: 256 * 256 * 4 + 1200,
  };
}

function createMockThreeNamespace(memTracker) {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.needsUpdate = false;
      this.usage = 0;
    }
    setUsage(u) {
      this.usage = u;
      return this;
    }
  }
  class BufferGeometry {
    constructor() {
      memTracker.geometries += 1;
      this.attributes = {};
      this.index = null;
      this.drawRange = { start: 0, count: 0 };
      this._disposed = false;
    }
    setAttribute(name, attr) {
      this.attributes[name] = attr;
    }
    setIndex(idx) {
      this.index = idx;
    }
    setDrawRange(start, count) {
      this.drawRange.start = start;
      this.drawRange.count = count;
    }
    dispose() {
      if (this._disposed) return;
      this._disposed = true;
      memTracker.geometries -= 1;
    }
  }
  class ShaderMaterial {
    constructor(opts = {}) {
      memTracker.materials += 1;
      Object.assign(this, opts);
      this._disposed = false;
    }
    dispose() {
      if (this._disposed) return;
      this._disposed = true;
      memTracker.materials -= 1;
    }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.visible = true;
      this.frustumCulled = true;
      this.renderOrder = 0;
    }
  }
  return {
    GLSL3: '300 es',
    DoubleSide: 2,
    NormalBlending: 1,
    AdditiveBlending: 2,
    DynamicDrawUsage: 35048,
    Vector3,
    BufferAttribute,
    BufferGeometry,
    ShaderMaterial,
    Mesh,
  };
}

test('PhaseL3A-1: ThreePostProcessComposer 根治 interiorMask 左下象限硬编码并接入 uInteriorBlend 全屏室内均匀护航', () => {
  // 着色器声明核查：必须引入 uInteriorBlend 与 uInteriorPreviewRect，默认路径由 uInteriorBlend 全屏均匀驱动
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /\buniform\s+float\s+uInteriorBlend\s*;/);
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /\buniform\s+float\s+uInteriorPreviewRect\s*;/);
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /mix\s*\(\s*clamp\s*\(\s*uInteriorBlend/);
  assert.match(THREE_GLSL3_POST_COMPOSITE_FRAG, /step\s*\(\s*0\.5\s*,\s*uInteriorPreviewRect\s*\)/);

  // Composer 默认态核查：室外 uInteriorBlend=0、预览框默认关闭 false
  const composer = createThreePostProcessComposer({ enabled: false });
  assert.equal(composer.getDiagnostics().interiorBlend, 0);
  assert.equal(composer.getDiagnostics().interiorPreviewRect, false);

  assert.equal(composer.setInteriorBlend(1.0), 1);
  assert.equal(composer.getDiagnostics().interiorBlend, 1);
  assert.equal(composer.setInteriorBlend(2.5), 1);
  assert.equal(composer.setInteriorBlend(-0.5), 0);
  assert.equal(composer.setInteriorPreviewRect(true), true);
  assert.equal(composer.getDiagnostics().interiorPreviewRect, true);
  composer.dispose();

  // FtWorldRenderPipeline 联动核查：update({ isInterior: true/false }) 自动同步 composer.interiorBlend
  const pipe = createFtWorldRenderPipeline({ enablePostProcess: false });
  pipe.update(1 / 60, { isInterior: true });
  assert.equal(pipe.postProcessComposer.getDiagnostics().interiorBlend, 1);
  pipe.update(1 / 60, { isInterior: false });
  assert.equal(pipe.postProcessComposer.getDiagnostics().interiorBlend, 0);
  pipe.dispose();
});

test('PhaseL3A-2: L1 AssetManager + AssetResourceDisposer（并发去重、失败不留脏缓存、4 轮按 Tag 卸载 +0/+0、--no-commercial 与失上下文恢复）', async () => {
  // 1. 纯子单元独立单测：normalizeAssetTags + disposeAssetResource 环引用免疫
  assert.deepEqual(normalizeAssetTags([' chunk_a ', 'chunk_a', '', 'biome_ruin']), ['chunk_a', 'biome_ruin']);
  const cycleNode = { disposeCalls: 0, dispose() { this.disposeCalls += 1; } };
  cycleNode.children = [cycleNode];
  const cycleStats = disposeAssetResource(cycleNode);
  assert.equal(cycleNode.disposeCalls, 1);
  assert.equal(cycleStats.disposedCount, 1);

  // 2. 并发 Promise 去重 + 失败绝不留脏缓存
  const mem = { geometries: 0, materials: 0, textures: 0 };
  const eventBus = createEngineEventBus();
  let loadCalls = 0;
  let shouldFailOnce = true;

  const am = createAssetManager({
    commercialMode: COMMERCIAL_MODES.COMMERCIAL,
    eventBus,
  });

  await assert.rejects(
    am.load('mesh/broken_first', async () => {
      if (shouldFailOnce) {
        shouldFailOnce = false;
        throw new Error('transient_network_error');
      }
      return createMockThreeAsset(mem, 'recovered');
    })
  );
  assert.equal(am.has('mesh/broken_first'), false, '加载失败后绝不可残留脏缓存');
  assert.equal(am.getDiagnostics().inFlightCount, 0);

  // 同一 key 3 路并发请求必须仅触发 1 次 loader 且共享结果，refCount === 3
  const concurrentLoader = async (key) => {
    loadCalls += 1;
    await new Promise((r) => setTimeout(r, 8));
    return createMockThreeAsset(mem, key);
  };
  const [a1, a2, a3] = await Promise.all([
    am.load('mesh/hero_mech', concurrentLoader, { tags: ['chunk_01'] }),
    am.load('mesh/hero_mech', concurrentLoader, { tags: ['chunk_01', 'hero'] }),
    am.load('mesh/hero_mech', concurrentLoader, { tags: ['chunk_01'] }),
  ]);
  assert.equal(loadCalls, 1, '同 assetKey 并发请求必须共享单次加载');
  assert.strictEqual(a1, a2);
  assert.strictEqual(a2, a3);
  assert.equal(am.getHandle('mesh/hero_mech').refCount, 3);

  // release 递减至 0 才销毁
  assert.equal(am.release('mesh/hero_mech').disposed, false);
  assert.equal(am.release('mesh/hero_mech').disposed, false);
  assert.equal(am.release('mesh/hero_mech').disposed, true);
  assert.deepEqual(mem, { geometries: 0, materials: 0, textures: 0 });

  // 3. 4 轮按场景 Tag 加载 + 一键卸载，严格验证显存与对象池 +0/+0
  for (let round = 0; round < 4; round += 1) {
    await am.preloadBatch([
      {
        assetKey: `chunk_mesh_a_${round}`,
        tags: ['scene_chunk_A'],
        loader: async (k) => createMockThreeAsset(mem, k),
      },
      {
        assetKey: `chunk_mesh_b_${round}`,
        tags: ['scene_chunk_A'],
        loader: async (k) => createMockThreeAsset(mem, k),
      },
    ]);
    assert.equal(mem.geometries, 2);
    assert.equal(mem.textures, 2);

    const unloaded = am.releaseByTag('scene_chunk_A');
    assert.equal(unloaded.matchedCount, 2);
    assert.equal(unloaded.disposedEntryCount, 2);
    assert.equal(unloaded.geometriesDisposed, 2);
    assert.equal(unloaded.materialsDisposed, 2);
    assert.equal(unloaded.texturesDisposed, 2);
    assert.deepEqual(mem, { geometries: 0, materials: 0, textures: 0 }, `第 ${round + 1} 轮按 Tag 卸载必须 +0/+0`);
  }

  // 4. 失上下文恢复钩子（借 EngineEventBus 自动回调 rebuildInPlace）
  let rebuiltCalls = 0;
  am.register(
    'gpu/runtime_lut',
    { vramBytes: 16384 },
    {
      tags: ['global'],
      rebuildInPlace: () => {
        rebuiltCalls += 1;
        return { geometriesDelta: 0, texturesDelta: 0 };
      },
    }
  );
  eventBus.emit(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, { attempt: 1 });
  assert.equal(rebuiltCalls, 1, 'graphics:context_restored 必须回调已注册资产原地重建');

  // 5. --no-commercial 静默兜底模式：零未捕获异常、fallbackCount 精确递增
  const noCommAm = createAssetManager({
    commercialMode: COMMERCIAL_MODES.NO_COMMERCIAL,
    fallbackFactory: (key, ctx) => ({ key, procedural: true, reason: ctx.reason }),
  });
  const fbAsset = await noCommAm.load(
    'commercial/mech_albedo.ktx2',
    async () => {
      throw new Error('不应在 --no-commercial 模式下发起商业网络请求');
    },
    { tags: ['mech'] }
  );
  assert.equal(fbAsset.procedural, true);
  assert.equal(fbAsset.reason, 'no-commercial');
  assert.equal(noCommAm.getHandle('commercial/mech_albedo.ktx2').state, ASSET_LOAD_STATES.FALLBACK);
  assert.equal(noCommAm.getDiagnostics().fallbackCount, 1);

  am.disposeAll();
  noCommAm.disposeAll();
});

test('PhaseL3A-3: L2 TrailRenderer + TrailRibbonGeometry（双模式、1,000 帧零 GC、移动端/冷铁禁硬件加色、±100m 漂移与 4 轮挂载 +0/+0）', () => {
  // 1. 纯子单元独立单测：blade 与 projectile 顶点生成 + ±100m 原点漂移无撕裂
  const ring = createTrailRibbonRingBuffer(16);
  const outBuf = createTrailMeshBuffers(16);
  pushTrailSample(ring, 0, 1, 0, 0, 2.2, 0, 0.5, 0.2);
  pushTrailSample(ring, 1, 1, 0, 1.2, 2.2, 0.2, 0.5, 0.2);
  pushTrailSample(ring, 2, 1, 0, 2.4, 2.2, 0.4, 0.5, 0.2);
  buildTrailRibbonVerticesInto(ring, { x: 0, y: 2, z: 6 }, { mode: TRAIL_MODES.BLADE }, outBuf);
  assert.equal(outBuf.activeSampleCount, 3);
  assert.equal(outBuf.vertexCount, 6);
  assert.equal(outBuf.indexCount, 12);

  const beforeHeadX = outBuf.positions[0];
  const beforeTailX = outBuf.positions[4 * 3];
  const spanBefore = beforeHeadX - beforeTailX;

  shiftTrailRibbonOrigin(ring, -100, 0, 100);
  buildTrailRibbonVerticesInto(ring, { x: -100, y: 2, z: 106 }, { mode: TRAIL_MODES.BLADE }, outBuf);
  const afterHeadX = outBuf.positions[0];
  const afterTailX = outBuf.positions[4 * 3];
  assert.ok(Math.abs((afterHeadX - beforeHeadX) + 100) < 1e-4, '±100m 原点漂移头部坐标必须精确平移');
  assert.ok(Math.abs((afterHeadX - afterTailX) - spanBefore) < 1e-5, '±100m 原点漂移丝带跨度必须严格 0 撕裂');

  // 2. 移动端/iOS 与 0 伤冷铁严禁硬件 AdditiveBlending + 减动效限幅
  const mockMem = { geometries: 0, materials: 0 };
  const mockThree = createMockThreeNamespace(mockMem);
  const mobileProfile = detectRuntimeDeviceProfile({ isMobile: true, isIos: true, prefersReducedMotion: true });

  const mobileTrail = createTrailRenderer({
    mode: TRAIL_MODES.PROJECTILE,
    maxSamples: 24,
    deviceProfile: mobileProfile,
    blendIntent: SAFE_BLEND_INTENTS.LOCAL_SPARK,
    allowDesktopControlledAdditive: true, // 即使传入 true，移动端/iOS 也必须强制禁硬件 AdditiveBlending
    THREE: mockThree,
  });
  assert.equal(mobileTrail.getBlendPolicy().hardwareAdditiveForbidden, true);
  assert.equal(mobileTrail.getBlendPolicy().blending, mockThree.NormalBlending);
  assert.notEqual(mobileTrail.getBlendPolicy().blending, mockThree.AdditiveBlending);

  // 0 伤冷铁桌面端同样强制禁硬件加色
  const desktopProfile = detectRuntimeDeviceProfile({ isMobile: false, isIos: false, prefersReducedMotion: false });
  const coldIronTrail = createTrailRenderer({
    mode: TRAIL_MODES.BLADE,
    deviceProfile: desktopProfile,
    blendIntent: SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE,
    allowDesktopControlledAdditive: true,
    THREE: mockThree,
  });
  assert.equal(coldIronTrail.getBlendPolicy().hardwareAdditiveForbidden, true);
  assert.equal(coldIronTrail.getBlendPolicy().blending, mockThree.NormalBlending);

  // 3. 稳态 1,000 帧写入与重建严格复用同一缓冲区引用与 outSummary 槽位（0 新缓冲分配）
  const buffersRef = mobileTrail.getMeshBuffers();
  const posArrRef = buffersRef.positions;
  const uvArrRef = buffersRef.uvs;
  const alphaArrRef = buffersRef.alphas;
  const samplePos = { x: 0, y: 1.5, z: 0 };
  const camPos = { x: 0, y: 3, z: 8 };
  const outSummary = {
    mode: '',
    activeSampleCount: 0,
    vertexCount: 0,
    indexCount: 0,
    alphaScale: 0,
    widthScale: 0,
    drawCalls: 0,
    hardwareAdditiveForbidden: false,
  };
  for (let i = 0; i < 1000; i += 1) {
    samplePos.x = Math.cos(i * 0.08) * 3.0;
    samplePos.z = Math.sin(i * 0.08) * 3.0;
    mobileTrail.emitProjectileSample(samplePos, 0.22, 0.25);
    const ret = mobileTrail.update(1 / 60, camPos, outSummary);
    assert.strictEqual(ret, outSummary);
  }
  assert.strictEqual(mobileTrail.getMeshBuffers().positions, posArrRef);
  assert.strictEqual(mobileTrail.getMeshBuffers().uvs, uvArrRef);
  assert.strictEqual(mobileTrail.getMeshBuffers().alphas, alphaArrRef);
  assert.ok(outSummary.alphaScale <= 0.5, 'prefersReducedMotion 必须限幅拖尾亮度/透明度');
  assert.ok(outSummary.indexCount > 0);

  // 4. GLSL3 着色器导出校验 + 4 轮 mountTrailRendererToThree / dispose 显存 +0/+0
  assert.match(THREE_GLSL3_TRAIL_VERT, /\bin\s+float\s+aAlpha\s*;/);
  assert.match(THREE_GLSL3_TRAIL_FRAG, /\bout\s+vec4\s+fragColor\s*;/);

  const mockScene = { items: new Set(), add(o) { this.items.add(o); }, remove(o) { this.items.delete(o); } };
  for (let round = 0; round < 4; round += 1) {
    const mount = mountTrailRendererToThree({
      THREE: mockThree,
      scene: mockScene,
      trailRenderer: mobileTrail,
    });
    assert.equal(mockMem.geometries, 1);
    assert.equal(mockMem.materials, 1);
    assert.equal(mount.material.blending, mockThree.NormalBlending);
    assert.ok(mount.sync() > 0);
    mount.dispose();
    assert.deepEqual(mockMem, { geometries: 0, materials: 0 }, `第 ${round + 1} 轮 Trail 挂载卸载必须 +0/+0`);
    assert.equal(mockScene.items.size, 0);
  }

  mobileTrail.dispose();
  coldIronTrail.dispose();
});

test('PhaseL3A-4: L3 CameraImpulseAndHitstop + ImpulseDecayMath（0 伤冷铁 0ms、预设与优先级、二阶弹簧、减动效 <=30%、±100m 与 1,000 帧零 GC）', () => {
  // 1. 纯数学子单元独立单测：预设常量 + 距离衰减 ±100m 原点漂移不变性 + 二阶弹簧收敛
  assert.equal(HITSTOP_PRESETS_MS.ZERO_DAMAGE_DEFLECT, 0);
  assert.equal(HITSTOP_PRESETS_MS.LIGHT_HIT, 32);
  assert.equal(HITSTOP_PRESETS_MS.HEAVY_HIT, 52);
  assert.equal(HITSTOP_PRESETS_MS.PART_BREAK, 65);
  assert.equal(HITSTOP_PRESETS_MS.BOSS_FINISHER, 90);

  const attBefore = computeImpulseDistanceAttenuation({ x: 10, y: 1, z: 4 }, { x: 2, y: 1, z: 4 }, 2, 20);
  const attAfterShift = computeImpulseDistanceAttenuation({ x: 110, y: 1, z: -96 }, { x: 102, y: 1, z: -96 }, 2, 20);
  assert.ok(attBefore > 0 && attBefore < 1);
  assert.ok(Math.abs(attBefore - attAfterShift) < 1e-12, '距离衰减必须严格满足 ±100m 原点漂移零误差');

  const rawSpring = createSecondOrderSpringState();
  const rawOut = createCameraImpulseOutSlot();
  addSpringImpulse(rawSpring, 0, -4.0, 1.5, -0.4, 0.2, 0.3, 1.0);
  stepSecondOrderSpringInto(rawSpring, 1 / 60, { stiffness: 260, damping: 22 }, rawOut);
  assert.ok(rawOut.magnitude > 0 && !rawOut.isSettled);
  for (let i = 0; i < 180; i += 1) {
    stepSecondOrderSpringInto(rawSpring, 1 / 60, { stiffness: 260, damping: 22 }, rawOut);
  }
  assert.equal(rawOut.isSettled, true);
  assert.equal(rawOut.magnitude, 0);

  // 2. HitstopController：ZERO_DAMAGE_DEFLECT 严格 0ms + 优先级覆盖 + 确定性时间缩放 + 1,000 帧零 GC
  const hitstop = createHitstopController({
    deviceProfile: detectRuntimeDeviceProfile({ prefersReducedMotion: false }),
  });
  const deflectRes = hitstop.trigger('ZERO_DAMAGE_DEFLECT');
  assert.equal(deflectRes.triggered, false);
  assert.equal(deflectRes.appliedMs, 0);
  assert.equal(hitstop.isFrozen(), false);

  const flagDeflectRes = hitstop.trigger(80, { isZeroDamageDeflect: true });
  assert.equal(flagDeflectRes.triggered, false);
  assert.equal(flagDeflectRes.appliedMs, 0);

  const lightRes = hitstop.trigger('LIGHT_HIT', { priority: 1 });
  assert.equal(lightRes.triggered, true);
  assert.equal(lightRes.appliedMs, 32);
  // 低优先级不可覆盖，高优先级（Boss 90ms）立即可覆盖
  assert.equal(hitstop.trigger('HEAVY_HIT', { priority: 0 }).triggered, false);
  const bossRes = hitstop.trigger('BOSS_FINISHER', { priority: 5 });
  assert.equal(bossRes.triggered, true);
  assert.equal(bossRes.appliedMs, 90);

  const hsOut = { timeScale: 1, scaledDt: 0, rawDt: 0, isFrozen: false, remainingMs: 0, activeTag: '', priority: -1 };
  let frozenFrames = 0;
  for (let i = 0; i < 1000; i += 1) {
    const ret = hitstop.step(1 / 60, hsOut);
    assert.strictEqual(ret, hsOut);
    if (hsOut.isFrozen) frozenFrames += 1;
  }
  assert.ok(frozenFrames >= 5 && frozenFrames <= 6, `90ms @ 60fps 应冻结 5~6 帧，实得 ${frozenFrames}`);
  assert.equal(hsOut.timeScale, 1.0);

  // 3. CameraImpulseRig：正常 vs prefersReducedMotion（严格 <= 30% 振幅）+ 多震源叠加 + 1,000 帧零 GC + 位姿叠加
  const normalRig = createCameraImpulseRig({
    deviceProfile: detectRuntimeDeviceProfile({ prefersReducedMotion: false }),
  });
  const rmPolicy = createReducedMotionPolicy(detectRuntimeDeviceProfile({ prefersReducedMotion: true }));
  const reducedRig = createCameraImpulseRig({ reducedMotionPolicy: rmPolicy });

  const impulsePayload = {
    pos: { x: 1.2, y: -3.2, z: 1.5 },
    rot: { pitch: -0.5, yaw: 0.25, roll: 0.35 },
    intensity: 1.0,
    sourcePosition: { x: 4, y: 1, z: 0 },
    listenerPosition: { x: 0, y: 1, z: 0 },
  };
  normalRig.addImpulse(impulsePayload);
  normalRig.addImpulse(impulsePayload); // 多震源叠加
  reducedRig.addImpulse(impulsePayload);
  reducedRig.addImpulse(impulsePayload);

  const normOut = createCameraImpulseOutSlot();
  const redOut = createCameraImpulseOutSlot();
  let normPeak = 0;
  let redPeak = 0;
  for (let i = 0; i < 1000; i += 1) {
    const r1 = normalRig.update(1 / 60, normOut);
    const r2 = reducedRig.update(1 / 60, redOut);
    assert.strictEqual(r1, normOut);
    assert.strictEqual(r2, redOut);
    if (normOut.magnitude > normPeak) normPeak = normOut.magnitude;
    if (redOut.magnitude > redPeak) redPeak = redOut.magnitude;
  }
  assert.ok(normPeak > 0.05);
  assert.ok(
    redPeak <= normPeak * (REDUCED_MOTION_IMPULSE_SCALE + 0.005),
    `prefersReducedMotion 振幅必须 <= 30%（normPeak=${normPeak}, redPeak=${redPeak}）`
  );

  // applyCameraImpulseToPoseInto 原地叠加
  const outPos = { x: 0, y: 0, z: 0 };
  const outTarget = { x: 0, y: 0, z: 0 };
  applyCameraImpulseToPoseInto(
    { x: 1, y: 2, z: 5 },
    { x: 1, y: 1.5, z: 0 },
    { offsetX: 0.1, offsetY: -0.2, offsetZ: 0.05, pitchRad: 0.02, yawRad: -0.04, rollRad: 0 },
    outPos,
    outTarget
  );
  assert.ok(Math.abs(outPos.x - 1.1) < 1e-6 && Math.abs(outPos.y - 1.8) < 1e-6);
  assert.ok(Math.abs(outTarget.x - (1 + 0.05 - 0.05)) < 1e-6);

  hitstop.dispose();
  normalRig.dispose();
  reducedRig.dispose();
  rmPolicy.dispose();
});

test('PhaseL3A-5: SPEC-ENG-KISS-001 <=600L + 零反向导入 + v0.3.0.0 对齐 + 跨仓只读 0 KB 剥离验证', async () => {
  const newFiles = [
    { rel: 'core/asset-manager/AssetResourceDisposer.js', pure: true, parent: 'AssetManager.js' },
    { rel: 'core/AssetManager.js', pure: true, parent: null },
    { rel: 'rendering/vfx/TrailRibbonGeometry.js', pure: true, parent: 'TrailRenderer.js' },
    { rel: 'rendering/vfx/TrailRenderer.js', pure: true, parent: null },
    { rel: 'world/camera/ImpulseDecayMath.js', pure: true, parent: 'CameraImpulseAndHitstop.js' },
    { rel: 'world/camera/CameraImpulseAndHitstop.js', pure: true, parent: null },
  ];

  for (const item of newFiles) {
    const abs = path.join(ENGINE_ROOT, item.rel);
    const src = fs.readFileSync(abs, 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 600, `${item.rel} 超过 SPEC-ENG-KISS-001 600 行红线（实得 ${lines} 行）`);
    assert.ok(lines <= 450, `${item.rel} 应控制在 <= 450 行推荐区间（实得 ${lines} 行）`);
    if (item.parent) {
      const badImports = src.split(/\r?\n/).filter((l) => /^\s*import\b/.test(l) && l.includes(item.parent));
      assert.deepEqual(badImports, [], `${item.rel} 严禁反向导入 ${item.parent}`);
    }
    if (item.pure) {
      assert.equal(/\b(?:document\.|window\.)/.test(src), false, `${item.rel} 严禁隐式耦合 DOM/window`);
    }
  }

  // 版本号 >= 0.3.0.0 对齐
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[3-9]|[1-9]\d+)\.\d+\.\d+$/);
  assert.equal(PIPELINE_VERSION, pkg.version);
  const pipe = createFtWorldRenderPipeline({ enablePostProcess: false });
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();

  // 跨仓只读 FTCommonTools 0 KB 剥离验证：确认新增 3 大运行期模块完整保留且 editor/ & Plugins/ 严格 0 KB
  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l3a-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    for (const item of newFiles) {
      const dst = path.join(srcRoot, 'FTEngine', item.rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ENGINE_ROOT, item.rel), dst);
    }
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'dummy.js'), 'export const ed = 1;');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const p = 1;');
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-l3a-signoff',
        productName: 'FTEngine v0.3.0.0 Phase L3A',
        appIdentifier: 'com.feitu.l3a',
        version: '0.3.0.0',
        semverVersion: '0.3.0',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `v0.3.0.0 正式包审计失败：${JSON.stringify(audit.issues || audit)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false);
    for (const item of newFiles) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', item.rel)), true, `运行期文件缺失: ${item.rel}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

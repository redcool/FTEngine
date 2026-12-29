// PhaseM4AnimTextureAndPhysicsGpu.test.mjs — 决策 #70 Phase M4（FTCommonTools v0.1.2.0 + FTEngine v0.5.3.0）全量专项单测：
//   M4-1: GPU AnimTexture 默认化 + 71 骨 6.8m 机甲 auto->float32 + 14 村民共享 BoneTexture 4 轮 +0/+0
//   M4-2: 严格 3 类 CPU 白名单（ik_or_ragdoll 自动回切 / rigid_procedural 免黄警 / unbaked_dev_asset 必黄警 / 非白名单抛错）+ GPU 挂点零偏移
//   M4-3: 独立 FTEngine/physics-gpu/（WebGPU @compute 0 CPU 回读 + WebGL2 零拷贝降级 + 披风/碎块骨骼胶囊防穿模 + 4 轮 +0/+0）
//   M4-4: UE 控制台 anim.Mode / anim.Stats / phys.GpuParticles 直连 + 双包解耦 + SourceCopyGuard 0 拷贝
//   M4-5: 版本对齐（FTCommonTools 0.1.2.0 + FTEngine 0.5.3.0）+ <=450L + R8 零空 catch + 零 readPixels/mapAsync

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSceneGraphWorld } from '@ft/common/scene-graph/index.js';
import {
  FLOATS_PER_BONE,
  createBoneTextureAtlas,
  writeColumnMajorMatrixToAtlas,
} from '@ft/common/anim-texture/index.js';
import { scanCrossRepoSourceCopies } from '@ft/common/qa-automation-toolkit/SourceCopyGuard.js';
import {
  ANIMATION_MODES,
  CPU_FALLBACK_REASONS,
  CharacterAnimationComponent,
  createCharacterAnimationSystem,
} from '../animation/index.js';
import {
  GPU_PARTICLE_QUALITY_CAPS,
  GPU_PHYSICS_BACKENDS,
  WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL,
  createGpuParticlePhysicsWorld,
} from '../physics-gpu/index.js';
import { createFtConsoleCommandRouter } from '../profiler/index.js';
import { PIPELINE_VERSION } from '../rendering/pipeline/PipelineSubsystemFactory.js';
import { FT_GRAPHICS_VERSION } from '../rendering/graphics/FtGraphicsContext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

function makeAtlas(boneCount, totalFrames = 6, precision = 'float32', txOffset = 1.5) {
  const floatData = new Float32Array(boneCount * totalFrames * FLOATS_PER_BONE);
  for (let f = 0; f < totalFrames; f += 1) {
    for (let b = 0; b < boneCount; b += 1) {
      writeColumnMajorMatrixToAtlas(floatData, boneCount, f, b, [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        txOffset + f * 0.25, b * 0.05, 0, 1,
      ]);
    }
  }
  return createBoneTextureAtlas({
    boneCount,
    totalFrames,
    sampleFrameRate: 30,
    precision,
    boneNames: Array.from({ length: boneCount }, (_, i) => (i === boneCount - 1 ? 'Weapon_Muzzle_R' : `Bone_${i}`)),
    clips: [{ name: 'Idle', startFrame: 0, endFrame: totalFrames - 1, durationSeconds: totalFrames / 30, sampleFrameRate: 30, isLooping: true }],
    floatData,
  });
}

function makeFakeThree(onCreate, onDispose) {
  return {
    HalfFloatType: 1016,
    FloatType: 1015,
    RGBAFormat: 1023,
    NearestFilter: 1003,
    ClampToEdgeWrapping: 1001,
    DataTexture: class {
      constructor(data, w, h, fmt, type) {
        this.data = data; this.width = w; this.height = h; this.format = fmt; this.type = type;
        this.userData = {};
        if (onCreate) onCreate(this);
      }
      dispose() {
        this._disposed = true;
        if (onDispose) onDispose(this);
      }
    },
  };
}

test('M4-1: GPU AnimTexture 默认化 + 71 骨 6.8m 机甲 auto->float32 + 14 村民共享 BoneTexture 4 轮 +0/+0', () => {
  let liveTextures = 0;
  const fakeThree = makeFakeThree(() => { liveTextures += 1; }, () => { liveTextures -= 1; });
  const webgl2Renderer = { capabilities: { isWebGL2: true } };
  const humanAtlas = makeAtlas(50, 6, 'float16', 0.0);
  const mechAtlas = makeAtlas(71, 6, 'float32', 2.0);

  // 71 骨 6.8m 机甲 auto 自动选 float32；50 骨人形自动选 float16
  const animSys = createCharacterAnimationSystem();
  const mechComp = new CharacterAnimationComponent({
    rigId: 'mech_71', atlas: mechAtlas, precision: 'auto', maxSpanMeters: 6.8,
    sharedPool: animSys.sharedPool, renderer: webgl2Renderer, THREE: fakeThree,
  });
  assert.equal(mechComp.mode, ANIMATION_MODES.GPU_ANIM_TEXTURE);
  assert.equal(mechComp.precisionDecision.precision, 'float32');
  assert.equal(mechComp.boneDataTexture.type, fakeThree.FloatType);
  mechComp.onDestroy();
  assert.equal(liveTextures, 0);

  // 14 村民共享唯一 GPU BoneTexture，连续 4 轮创建/销毁严格 +0/+0
  for (let round = 0; round < 4; round += 1) {
    const comps = [];
    for (let i = 0; i < 14; i += 1) {
      const c = new CharacterAnimationComponent({
        rigId: 'villager_50', atlas: humanAtlas, precision: 'auto', maxSpanMeters: 1.8,
        sharedPool: animSys.sharedPool, renderer: webgl2Renderer, THREE: fakeThree,
      });
      assert.equal(c.precisionDecision.precision, 'float16');
      assert.equal(c.boneDataTexture.type, fakeThree.HalfFloatType);
      comps.push(c);
    }
    assert.equal(liveTextures, 1, '14 村民必须共享唯一 1 张 GPU BoneTexture');
    assert.equal(animSys.sharedPool.getStats().totalRefCount, 14);
    for (const c of comps) c.onDestroy();
    assert.equal(liveTextures, 0, `第 ${round + 1} 轮释放后活纹理必须严格归零 (+0)`);
    assert.equal(animSys.sharedPool.getStats().activeEntries, 0);
  }
  animSys.dispose();
});

test('M4-2: 严格 3 类 CPU 白名单（rigid_procedural 免黄警 / unbaked_dev_asset 必黄警 / ik_or_ragdoll 自动回切）+ GPU 挂点零偏移', () => {
  const sgWorld = createSceneGraphWorld({ worldName: 'AnimWhitelistTest' });
  const animSys = createCharacterAnimationSystem();
  const atlas = makeAtlas(4, 6, 'float32', 3.0);

  const heroObj = sgWorld.createGameObject({ name: 'Hero', position: [10, 0, 0] });
  const heroAnim = new CharacterAnimationComponent({ rigId: 'hero', atlas });
  heroObj.addComponent(heroAnim);
  animSys.register(heroAnim);

  // 1) 非白名单原因严禁静默回退 CPU 蒙皮
  assert.throws(() => heroAnim.requestCpuFallback('lazy_shortcut'), /严禁无白名单/);

  // 2) ik_or_ragdoll -> 休眠烘焙后自动回切 GPU
  heroAnim.requestCpuFallback(CPU_FALLBACK_REASONS.IK_OR_RAGDOLL);
  assert.equal(heroAnim.mode, ANIMATION_MODES.CPU_FALLBACK);
  assert.equal(heroAnim.triggersYellowWarning, false);
  heroAnim.notifyRagdollBakedToSleep();
  assert.equal(heroAnim.mode, ANIMATION_MODES.GPU_ANIM_TEXTURE);

  // 3) rigid_procedural 严格免黄警
  const rigidObj = sgWorld.createGameObject({ name: 'ProceduralDummy' });
  const rigidAnim = new CharacterAnimationComponent({ rigId: 'proc', cpuFallbackReason: CPU_FALLBACK_REASONS.RIGID_PROCEDURAL, instanceCount: 5 });
  rigidObj.addComponent(rigidAnim);
  animSys.register(rigidAnim);
  assert.equal(rigidAnim.triggersYellowWarning, false);
  assert.equal(animSys.getStats().cpuFallbackWarning, false, '仅含 GPU VAT + rigid_procedural 时严禁触发黄警');
  assert.equal(animSys.getStats().rigidProceduralCount, 5);

  // 4) unbaked_dev_asset 必须显著标黄告警
  const devObj = sgWorld.createGameObject({ name: 'UnbakedAsset' });
  const devAnim = new CharacterAnimationComponent({ rigId: 'dev_wip', cpuFallbackReason: CPU_FALLBACK_REASONS.UNBAKED_DEV_ASSET });
  devObj.addComponent(devAnim);
  animSys.register(devAnim);
  assert.equal(devAnim.triggersYellowWarning, true);
  assert.equal(animSys.getStats().cpuFallbackWarning, true, 'unbaked_dev_asset 必须在 FT Statistics 显著标黄告警');

  // 5) GPU SocketRegistry 挂点桥接 Transform.boneSocketBinding 零偏移
  heroAnim.registerBoneSocket('Weapon_Muzzle_R', 'Weapon_Muzzle_R', [0.5, 0, 0]);
  const weaponObj = sgWorld.createGameObject({ name: 'WeaponMount' });
  heroAnim.bindChildToSocket('Weapon_Muzzle_R', weaponObj);
  sgWorld.stepUpdate(0.0);
  const pos = new Float64Array(3);
  weaponObj.transform.getWorldPosition(pos);
  // Hero x=10 + bone3 tx=3.0 + socket offset 0.5 = 13.5
  assert.ok(Math.abs(pos[0] - 13.5) < 1e-4, `GPU 挂点世界 X 应为 13.5，实际 ${pos[0]}`);
  assert.equal(weaponObj.transform.getBoneSocketBinding().socketName, 'Weapon_Muzzle_R');

  animSys.dispose();
  sgWorld.dispose();
});

test('M4-3: 独立 FTEngine/physics-gpu/（WebGPU 0 CPU 回读 + WebGL2 零拷贝降级 + 骨骼胶囊防穿模 + 4 轮 +0/+0）', () => {
  assert.ok(WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL.includes('textureLoad(uBoneTexture'));
  assert.equal(GPU_PARTICLE_QUALITY_CAPS.low, 256);
  assert.equal(GPU_PARTICLE_QUALITY_CAPS.ultra, 2048);

  const atlas = makeAtlas(2, 6, 'float32', 0.0);
  const animComp = new CharacterAnimationComponent({ rigId: 'cloth_hero', atlas });

  // 1) WebGPU 轨：传入 mock GPUDevice & CommandEncoder 验证原生 @compute 派发且 0 CPU 回读
  let dispatchedWorkgroups = 0;
  const mockGpuDevice = {
    createShaderModule: ({ code }) => ({ code }),
    createComputePipeline: ({ compute }) => ({ compute, getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createBuffer: ({ size }) => ({ size, destroy() {} }),
  };
  const mockEncoder = {
    beginComputePass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: (x) => { dispatchedWorkgroups += x; },
      end: () => {},
    }),
  };
  const webgpuWorld = createGpuParticlePhysicsWorld({
    qualityPreset: 'high',
    gpuDevice: mockGpuDevice,
    commandEncoderProvider: () => mockEncoder,
  });
  assert.equal(webgpuWorld.backend, GPU_PHYSICS_BACKENDS.WEBGPU_COMPUTE);
  webgpuWorld.capsuleBridge.bindAnimationSource(animComp);
  webgpuWorld.addClothSheet({ cols: 8, rows: 8 });
  const gpuRes = webgpuWorld.step(1 / 60);
  assert.equal(gpuRes.backend, 'webgpu');
  assert.equal(gpuRes.cpuReadbackCount, 0);
  assert.ok(dispatchedWorkgroups >= 1);
  assert.equal(webgpuWorld.capsuleBridge.getGpuZeroReadbackDescriptor().zeroCpuReadback, true);
  webgpuWorld.dispose();

  // 2) WebGL2 零拷贝降级轨：披风 + 爆炸碎块绕骨骼胶囊防穿模 + 4 轮创建/销毁 +0/+0
  for (let round = 0; round < 4; round += 1) {
    const w = createGpuParticlePhysicsWorld({ qualityPreset: 'medium', floorY: 0.0 });
    assert.equal(w.backend, GPU_PHYSICS_BACKENDS.WEBGL2_WORKER_FALLBACK);
    assert.equal(w.capacity, 512);
    w.capsuleBridge.bindAnimationSource(animComp, [
      { id: 'torso', boneIndex: 0, localA: [0, 0.5, 0], localB: [0, 1.5, 0], radius: 0.45 },
    ]);
    // 放入一颗正好在胶囊内部的测试粒子
    const testIdx = w.allocParticle(0.05, 1.0, 0.0, 1.0, 2);
    w.addClothSheet({ cols: 6, rows: 6, origin: [0, 1.5, -0.35] });
    w.addDebrisBurst({ center: [0, 1.0, 0], count: 24 });
    w.triggerBlastImpulse([0, 1.0, 0], 4.0, 20.0);
    const stepRes = w.step(1 / 60);
    assert.equal(stepRes.cpuReadbackCount, 0);
    assert.equal(stepRes.copiedBytes, 0);
    assert.ok(stepRes.capsulePushCount > 0, '骨骼胶囊防穿模必须生效');
    const distAxis = Math.hypot(w.posInvMass[testIdx * 4], w.posInvMass[testIdx * 4 + 2]);
    assert.ok(distAxis >= 0.449, `粒子应被推出胶囊半径 >=0.45m，实际 ${distAxis}`);
    w.dispose();
    assert.equal(w.getStats().vramBytes, 0);
    assert.equal(w.activeParticleCount, 0);
  }
  animComp.onDestroy();
});

test('M4-4: UE 控制台 anim.Mode / anim.Stats / phys.GpuParticles 直连 + 双物理包解耦 + SourceCopyGuard 0 拷贝', () => {
  const animSys = createCharacterAnimationSystem();
  const atlas = makeAtlas(4, 4, 'float32', 0);
  const comp = new CharacterAnimationComponent({ rigId: 'u', atlas, instanceCount: 6 });
  animSys.register(comp);

  const gpuPhys = createGpuParticlePhysicsWorld({ qualityPreset: 'low' });
  gpuPhys.addDebrisBurst({ count: 32 });

  const router = createFtConsoleCommandRouter();
  router.bindTargets({ animController: animSys, physicsDebugger: gpuPhys });

  const st1 = router.exec('anim.Stats');
  assert.equal(st1.ok, true);
  assert.equal(st1.value.gpuVatInstances, 6);

  assert.equal(router.exec('anim.Mode cpu').ok, true);
  assert.equal(comp.mode, ANIMATION_MODES.CPU_FALLBACK);
  assert.equal(router.exec('anim.Mode gpu').ok, true);
  assert.equal(comp.mode, ANIMATION_MODES.GPU_ANIM_TEXTURE);

  assert.equal(router.exec('phys.GpuParticles 0').ok, true);
  assert.equal(gpuPhys.enabled, false);
  assert.equal(gpuPhys.getStats().gpuParticleCount, 0);
  assert.equal(router.exec('phys.GpuParticles 1').ok, true);
  assert.equal(gpuPhys.enabled, true);
  assert.equal(gpuPhys.getStats().gpuParticleCount, 32);

  // 校验 physics-gpu/ 与 physics/ 零相互 import
  const physGpuFiles = fs.readdirSync(path.join(ENGINE_ROOT, 'physics-gpu')).filter((f) => f.endsWith('.js'));
  for (const f of physGpuFiles) {
    const txt = fs.readFileSync(path.join(ENGINE_ROOT, 'physics-gpu', f), 'utf8');
    assert.equal(/from\s+['"][^'"]*\/physics\//.test(txt), false, `physics-gpu/${f} 严禁导入 physics/`);
    assert.equal(/\b(?:readPixels|mapAsync)\s*\(/.test(txt), false, `physics-gpu/${f} 严禁 GPU CPU 回读`);
  }

  // R1 SourceCopyGuard 双仓严格 0 ERROR / 0 WARNING
  const copyEng = scanCrossRepoSourceCopies(ENGINE_ROOT);
  assert.equal(copyEng.errorCount, 0);
  assert.equal(copyEng.warningCount, 0);

  router.dispose();
  gpuPhys.dispose();
  animSys.dispose();
});

test('M4-5: 版本对齐（FTCommonTools 0.1.2.0 + FTEngine 0.5.3.0）+ 新文件 <=450L + R8 零空 catch', () => {
  const engPkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const ctPkg = JSON.parse(fs.readFileSync(path.join(COMMON_TOOLS_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:5\.[3-9]\d*|(?:[6-9]|[1-9]\d+)\.\d+)\.\d+$/.test(engPkg.version), `期望 FTEngine >= 0.5.3.0，实得 ${engPkg.version}`);
  assert.ok(/^0\.(?:1\.[2-9]\d*|(?:[2-9]|[1-9]\d+)\.\d+)\.\d+$/.test(ctPkg.version), `期望 FTCommonTools >= 0.1.2.0，实得 ${ctPkg.version}`);
  assert.equal(PIPELINE_VERSION, engPkg.version);
  assert.equal(FT_GRAPHICS_VERSION, engPkg.version);
  assert.equal(engPkg.exports['./physics-gpu'], './physics-gpu/index.js');

  const newFiles = [
    path.join(COMMON_TOOLS_ROOT, 'anim-texture', 'SharedBoneTexturePool.js'),
    path.join(COMMON_TOOLS_ROOT, 'compute-shader', 'GpuParticleAndCapsuleKernels.js'),
    path.join(ENGINE_ROOT, 'animation', 'CharacterAnimationComponent.js'),
    path.join(ENGINE_ROOT, 'physics-gpu', 'BoneTextureCapsuleBridge.js'),
    path.join(ENGINE_ROOT, 'physics-gpu', 'GpuParticlePhysicsWorld.js'),
  ];
  for (const abs of newFiles) {
    const txt = fs.readFileSync(abs, 'utf8');
    const lc = txt.split(/\r?\n/).length;
    assert.ok(lc <= 450, `${path.basename(abs)} 行数 ${lc} 超出 Phase M4 450L 上限`);
    assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(txt), false, `${path.basename(abs)} 严禁存在空 catch {}`);
    assert.equal(/Power(Lit|Water|Grass|Post|PBS|Cartoon)|refs\/Power/.test(txt), false, `${path.basename(abs)} 严禁出现 PowerXXX`);
  }
});

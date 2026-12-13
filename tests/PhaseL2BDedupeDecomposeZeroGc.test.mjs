// PhaseL2BDedupeDecomposeZeroGc.test.mjs — 决策 #62 Phase L2B（FTEngine v0.2.5.0）专项防腐单测。
// 覆盖：
//   1. 两大超千行巨石拆解行数门禁（FtEditorWorkbench < 700L / BipedalMechAnimator < 800L）与 100% 导出兼容；
//   2. NetSnapshotInterpolator.encodeSnapshot() 稳态 1,000 次零新槽位分配 + 唯一权威协议边界 NETWORK_PROTOCOL_AUTHORITY；
//   3. FtWorldRenderPipeline.update() 热路径 1,000 帧零快照/缓冲壳重建；
//   4. SpatialAudioEngine 共享外部 audioMixer / AudioContext（含预解锁与延迟解锁）零重复创建、dispose 绝不关闭外部上下文；
//   5. v0.2.5.0 版本对齐 + physics/core/ 6/6 SHA-256 一致性 + 跨仓只读验证 editor/workbench/* 与 Plugins/ 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  createDefaultDemoDataset,
  createFtEditorWorkbench,
} from '../editor/FtEditorWorkbench.js';
import { mountFtEditorIfDev } from '../editor/mountFtEditorIfDev.js';
import {
  DEFAULT_SYNTY_MECH_71_RIG_PROFILE,
  DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE,
  DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE,
  MECH_COMBAT_ACTIONS,
  buildRigProfileFromRigMapJson,
  createBipedalMechAnimator,
} from '../animation/character-camera-rig/BipedalMechAnimator.js';
import {
  NETWORK_PROTOCOL_AUTHORITY,
  SNAPSHOT_BINARY_MAGIC,
  SNAPSHOT_HEADER_BYTES,
  SNAPSHOT_PROTOCOL_VERSION,
  createBinarySnapshotCodec,
} from '../network/index.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';
import { createSpatialAudioEngine, AUDIO_BUS_IDS } from '../audio/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

function countFileLines(relPath) {
  const full = path.join(ENGINE_ROOT, relPath);
  return fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

test('PhaseL2B-1: 两大超千行巨石拆解达标（FtEditorWorkbench < 700L / BipedalMechAnimator < 800L）且导出 100% 兼容', () => {
  const workbenchLines = countFileLines('editor/FtEditorWorkbench.js');
  const mechAnimatorLines = countFileLines('animation/character-camera-rig/BipedalMechAnimator.js');

  assert.ok(workbenchLines < 700, `FtEditorWorkbench.js 必须 < 700 行，实际 ${workbenchLines} 行`);
  assert.ok(mechAnimatorLines < 800, `BipedalMechAnimator.js 必须 < 800 行，实际 ${mechAnimatorLines} 行`);

  // 确认拆分出的高内聚子模块文件均已落盘
  const expectedSubmodules = [
    'editor/workbench/FtEditorWorkbenchStylesAndDefaults.js',
    'editor/workbench/FtEditorWorkbenchPanelsRenderer.js',
    'editor/workbench/FtEditorWorkbenchQaProbe.js',
    'animation/character-camera-rig/MechRigProfilesAndMath.js',
    'animation/character-camera-rig/MechCombatActionOverlay.js',
    'animation/character-camera-rig/MechWeaponMountSync.js',
  ];
  for (const rel of expectedSubmodules) {
    assert.ok(fs.existsSync(path.join(ENGINE_ROOT, rel)), `缺少拆分子模块：${rel}`);
  }

  // 验证编辑工作台与加载器原有导出完好
  assert.equal(typeof createDefaultDemoDataset, 'function');
  assert.equal(typeof createFtEditorWorkbench, 'function');
  assert.equal(typeof mountFtEditorIfDev, 'function');
  const demoDataset = createDefaultDemoDataset();
  assert.ok(Array.isArray(demoDataset.sceneObjects) && demoDataset.sceneObjects.length >= 4);
  assert.ok(Array.isArray(demoDataset.prefabs) && demoDataset.prefabs.length >= 3);

  // 验证机甲动画控制器全部公开导出及基本运行态完好
  assert.ok(DEFAULT_SYNTY_MECH_71_RIG_PROFILE && typeof DEFAULT_SYNTY_MECH_71_RIG_PROFILE === 'object');
  assert.ok(DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE && typeof DEFAULT_SYNTY_HUMANOID_50_RIG_PROFILE === 'object');
  assert.ok(DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE && typeof DEFAULT_METRIC_PROCEDURAL_RIG_PROFILE === 'object');
  assert.ok(MECH_COMBAT_ACTIONS && MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1 === 'attack_right_1');
  assert.equal(typeof buildRigProfileFromRigMapJson, 'function');
  assert.equal(typeof createBipedalMechAnimator, 'function');

  // 构造最小骨架节点验证控制器可正常 update 且不抛出，并保留全部实例方法
  const makeBone = (name) => ({
    name,
    isBone: true,
    position: { x: 0, y: 0, z: 0, copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    rotation: { x: 0, y: 0, z: 0, order: 'XYZ', set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } },
    quaternion: { x: 0, y: 0, z: 0, w: 1, copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }, set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }, setFromEuler() { return this; } },
    traverse(fn) { fn(this); },
    updateMatrixWorld() {},
  });
  const fakeRoot = makeBone('root');
  const animator = createBipedalMechAnimator(fakeRoot);
  assert.equal(typeof animator.update, 'function');
  assert.equal(typeof animator.triggerCombatAction, 'function');
  assert.equal(typeof animator.syncExternalWeaponMount, 'function');
  assert.equal(typeof animator.captureWeaponMountRestPose, 'function');
  assert.equal(typeof animator.clearWeaponMountRestPoseCache, 'function');
  animator.triggerCombatAction(MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1, { duration: 0.56 });
  const state = animator.update(1 / 60, { speed: 2.5, grounded: true, aimWeight: 0.5 });
  assert.equal(state.activeCombatAction, MECH_COMBAT_ACTIONS.ATTACK_RIGHT_1);
});

test('PhaseL2B-2: NetSnapshotInterpolator.encodeSnapshot 稳态 1,000 次零新槽位分配 + 唯一权威协议边界声明', () => {
  assert.equal(NETWORK_PROTOCOL_AUTHORITY.singleSourceOfTruth, true);
  assert.equal(NETWORK_PROTOCOL_AUTHORITY.module, 'FTEngine/network');
  assert.equal(NETWORK_PROTOCOL_AUTHORITY.magic, SNAPSHOT_BINARY_MAGIC);
  assert.equal(NETWORK_PROTOCOL_AUTHORITY.headerBytes, SNAPSHOT_HEADER_BYTES);
  assert.equal(NETWORK_PROTOCOL_AUTHORITY.protocolVersion, SNAPSHOT_PROTOCOL_VERSION);

  const codec = createBinarySnapshotCodec({ maxEntities: 64 });
  const entities = [];
  for (let i = 0; i < 16; i += 1) {
    entities.push({
      netId: 100 + i,
      x: i * 1.5,
      y: 0,
      z: -i * 0.75,
      vx: 0.5,
      vz: -0.25,
      yaw: 0.1 * i,
      hp: 100,
      flags: 1,
    });
  }

  // 预热帧：完成 16 个实体的首次槽位登记
  const warmupBuf = codec.encodeSnapshot({
    seq: 1,
    serverTick: 1,
    serverTimeMs: 50,
    entities,
    deltaOnly: false,
  });
  const warmupStats = codec.getCodecStats();
  assert.equal(warmupStats.newEntitySlotAllocations, 16);
  assert.equal(warmupStats.trackedEntityCount, 16);

  // 稳态连续 1,000 次编码（含高频位移变化 + delta/全量混合）：绝不得新增实体槽位分配
  let lastBuf = warmupBuf;
  for (let frame = 2; frame <= 1001; frame += 1) {
    for (let i = 0; i < entities.length; i += 1) {
      entities[i].x += 0.05;
      entities[i].z -= 0.02;
      entities[i].hp = 50 + ((frame + i) % 50);
    }
    lastBuf = codec.encodeSnapshot({
      seq: frame,
      serverTick: frame * 2,
      serverTimeMs: frame * 50,
      entities,
      deltaOnly: frame % 3 !== 0,
    });
  }

  const steadyStats = codec.getCodecStats();
  assert.equal(steadyStats.encodeCalls, 1001);
  assert.equal(
    steadyStats.newEntitySlotAllocations,
    16,
    `稳态 1,000 次 encodeSnapshot 不得分配新实体状态槽，实际 ${steadyStats.newEntitySlotAllocations}`
  );
  assert.ok(steadyStats.capacity >= 16);

  // 解码末帧校验 28B 冻结帧头与数据精度无损
  const decoded = codec.decodeSnapshot(lastBuf);
  assert.equal(decoded.protocolVersion, SNAPSHOT_PROTOCOL_VERSION);
  assert.equal(decoded.seq, 1001);
  assert.equal(decoded.serverTick, 2002);
  assert.equal(decoded.entities.length, 16);
  assert.ok(Math.abs(decoded.entities[0].x - entities[0].x) < 1e-4);
  assert.equal(decoded.entities[0].hp, entities[0].hp);
});

test('PhaseL2B-3: FtWorldRenderPipeline.update() 热路径 1,000 帧零快照/缓冲壳重建', () => {
  const pipe = createFtWorldRenderPipeline({
    qualityPreset: 'Medium',
    enableWater: false,
    enableFoliage: false,
    enableSdfText: false,
    enablePostProcess: true,
    enableBloom: true,
  });

  const playerPos = [0, 0, 0];
  const cameraPos = [0, 4, 8];
  const frameInput = {
    playerPosition: playerPos,
    cameraPosition: cameraPos,
    timeOfDayNormalized: 0.35,
  };

  const firstSnap = pipe.update(1 / 60, frameInput);
  const firstCamPosRef = firstSnap.cameraPosition;
  const firstShadowsRef = firstSnap.shadows;
  const firstPostRef = firstSnap.postProcess;
  const firstPassUnitsRef = firstSnap.passTextureUnits;

  for (let i = 0; i < 1000; i += 1) {
    playerPos[0] = i * 0.1;
    playerPos[2] = -i * 0.05;
    cameraPos[0] = playerPos[0];
    cameraPos[2] = playerPos[2] + 8;
    frameInput.timeOfDayNormalized = (0.35 + i * 0.0002) % 1;

    const snap = pipe.update(1 / 60, frameInput);
    assert.equal(snap, firstSnap, 'update() 必须复用预分配快照外壳，避免每帧堆分配');
    assert.equal(snap.cameraPosition, firstCamPosRef, 'cameraPosition 数组必须原地复用');
    assert.equal(snap.shadows, firstShadowsRef, 'shadows 诊断壳必须原地复用');
    assert.equal(snap.postProcess, firstPostRef, 'postProcess 诊断壳必须原地复用');
    assert.equal(snap.passTextureUnits, firstPassUnitsRef, 'passTextureUnits 壳必须原地复用');
  }

  assert.equal(firstSnap.frameCount, 1001);
  assert.ok(firstSnap.activeTextureUnits <= 16, `activeTextureUnits 必须 <= 16，实际 ${firstSnap.activeTextureUnits}`);
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.equal(pipe.getDiagnostics().pipelineVersion, pkg.version);
  pipe.dispose();
});

test('PhaseL2B-4: SpatialAudioEngine 共享外部 audioMixer / AudioContext（预解锁 & 延迟解锁）防重复建上下文', () => {
  const prevAudioContext = globalThis.AudioContext;
  const prevWebkitAudioContext = globalThis.webkitAudioContext;
  let constructedCount = 0;
  let ownedClosedCount = 0;

  class SpyAudioContext {
    constructor() {
      constructedCount += 1;
      this.state = 'running';
      this.destination = { kind: 'spy-destination' };
    }
    close() {
      ownedClosedCount += 1;
    }
  }

  globalThis.AudioContext = SpyAudioContext;
  globalThis.webkitAudioContext = undefined;

  try {
    // 场景 A：传入已解锁的外部 audioMixer（兼容 FTCommonTools WebAudioMixer 形状）
    let externalCloseCalls = 0;
    const sharedCtxA = {
      state: 'running',
      destination: { kind: 'mixer-dest-a' },
      close() {
        externalCloseCalls += 1;
      },
    };
    const mockMixerA = {
      audioContext: sharedCtxA,
      muted: false,
      volumes: { master: 0.8, music: 0.5, effects: 0.5, effectiveMusicGain: 0.4, effectiveEffectsGain: 0.4 },
      masterGainNode: { kind: 'master-gain' },
      musicGainNode: { kind: 'music-gain' },
      effectsGainNode: { kind: 'effects-gain' },
    };

    const engineA = createSpatialAudioEngine({ audioMixer: mockMixerA });
    assert.equal(constructedCount, 0, '共享外部 audioMixer 时绝不得再新建第二个 AudioContext');
    assert.equal(engineA.getAudioContext(), sharedCtxA);
    assert.equal(engineA.isSharingExternalAudioContext(), true);
    assert.equal(engineA.getOutputNode(AUDIO_BUS_IDS.SFX), mockMixerA.effectsGainNode);
    assert.equal(engineA.getOutputNode(AUDIO_BUS_IDS.MUSIC), mockMixerA.musicGainNode);

    engineA.setListenerPose({ x: 0, y: 1.6, z: 0 });
    engineA.playSpatialVoice({ id: 'gunshot_1', busId: AUDIO_BUS_IDS.SFX, x: 1, y: 1.6, z: 0, baseGain: 1.0 });
    const resA = engineA.update(1 / 60);
    assert.equal(resA.activeVoices.length, 1);
    assert.ok(Math.abs(resA.activeVoices[0].effectiveGain - 0.4) < 1e-3, '应联动 audioMixer.volumes 增益');

    // 静音同步
    mockMixerA.muted = true;
    const mutedResA = engineA.update(1 / 60);
    assert.equal(mutedResA.activeVoices.length, 0, 'audioMixer 静音时空间声部有效增益应归零');

    const diagA = engineA.getDiagnostics();
    assert.equal(diagA.sharedExternalAudioContext, true);
    assert.equal(diagA.ownsAudioContext, false);
    assert.equal(diagA.linkedAudioMixer, true);

    engineA.dispose();
    assert.equal(externalCloseCalls, 0, 'dispose() 绝不得关闭外部共享的 AudioContext');

    // 场景 B：传入尚未 unlock() 的延迟解锁 audioMixer（构造期 audioContext === null）
    let lazyCloseCalls = 0;
    const sharedCtxB = {
      state: 'running',
      destination: { kind: 'mixer-dest-b' },
      close() {
        lazyCloseCalls += 1;
      },
    };
    const mockMixerB = {
      audioContext: null,
      muted: false,
      volumes: { master: 1, music: 0.7, effects: 0.9 },
      effectsGainNode: null,
      unlock() {
        this.audioContext = sharedCtxB;
        this.effectsGainNode = { kind: 'lazy-effects-gain' };
        return true;
      },
    };

    const engineB = createSpatialAudioEngine({ audioMixer: mockMixerB });
    assert.equal(constructedCount, 0, '延迟解锁 audioMixer 在 unlock 前也不得自建孤立 AudioContext');
    assert.equal(engineB.getAudioContext(), null);

    // 模拟玩家首次点击触发 audioMixer.unlock()
    mockMixerB.unlock();
    assert.equal(engineB.getAudioContext(), sharedCtxB);
    assert.equal(engineB.isSharingExternalAudioContext(), true);
    assert.equal(engineB.getOutputNode(AUDIO_BUS_IDS.SFX), mockMixerB.effectsGainNode);
    engineB.dispose();
    assert.equal(lazyCloseCalls, 0, '延迟共享外部上下文 dispose() 同样不得关闭外部上下文');

    // 场景 C：独立运行（不传 audioMixer / audioContext）可正常自建并自行回收
    const engineC = createSpatialAudioEngine();
    assert.equal(constructedCount, 1);
    assert.equal(engineC.isSharingExternalAudioContext(), false);
    assert.equal(engineC.getDiagnostics().ownsAudioContext, true);
    engineC.dispose();
    assert.equal(ownedClosedCount, 1);
  } finally {
    globalThis.AudioContext = prevAudioContext;
    globalThis.webkitAudioContext = prevWebkitAudioContext;
  }
});

test('PhaseL2B-5: 版本对齐 + physics/core 6/6 SHA-256 镜像一致性 + editor/workbench/* 与 Plugins/ 0 KB 剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.[2-9]\.\d+\.\d+$/);

  // 核实 physics/core/ 6 文件与 FTCommonTools/physics-core/ 6/6 SHA-256 严格一致
  const mirrorFiles = [
    'CollisionShapes.js',
    'ContinuousCollisionSweeper.js',
    'ForceFieldMath.js',
    'PhysicsCoreContracts.js',
    'TriangleFlatBvh.js',
    'XpbdParticleSolver.js',
  ];
  for (const file of mirrorFiles) {
    const enginePath = path.join(ENGINE_ROOT, 'physics', 'core', file);
    const commonPath = path.join(COMMON_TOOLS_ROOT, 'physics-core', file);
    assert.ok(fs.existsSync(enginePath), `FTEngine/physics/core/${file} 缺失`);
    assert.ok(fs.existsSync(commonPath), `FTCommonTools/physics-core/${file} 缺失`);
    assert.equal(
      sha256File(enginePath),
      sha256File(commonPath),
      `physics/core/${file} 与 FTCommonTools/physics-core/${file} SHA-256 不一致！`
    );
  }

  // 跨仓只读调用 FTCommonTools 打包审计：实证新建 editor/workbench/* 与 Plugins/ 严格 0 KB 物理剥离
  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l2b-bundle-'));
  const srcRoot = path.join(tmpRoot, 'proj');
  const outRoot = path.join(tmpRoot, 'dist');
  try {
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'editor', 'workbench'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'animation', 'character-camera-rig'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    // 复制拆解后的工作台与动画子模块
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'FtEditorWorkbench.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'workbench', 'FtEditorWorkbenchStylesAndDefaults.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'workbench', 'FtEditorWorkbenchStylesAndDefaults.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'workbench', 'FtEditorWorkbenchPanelsRenderer.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'workbench', 'FtEditorWorkbenchPanelsRenderer.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'workbench', 'FtEditorWorkbenchQaProbe.js'),
      path.join(srcRoot, 'FTEngine', 'editor', 'workbench', 'FtEditorWorkbenchQaProbe.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'animation', 'character-camera-rig', 'BipedalMechAnimator.js'),
      path.join(srcRoot, 'FTEngine', 'animation', 'character-camera-rig', 'BipedalMechAnimator.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'animation', 'character-camera-rig', 'MechWeaponMountSync.js'),
      path.join(srcRoot, 'FTEngine', 'animation', 'character-camera-rig', 'MechWeaponMountSync.js')
    );
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'index.js'), 'export const plugin = 1;');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'ftengine-l2b-signoff',
        productName: 'FTEngine v0.2.5.0 Phase L2B',
        appIdentifier: 'com.feitu.l2b',
        version: '0.2.5.0',
        semverVersion: '0.2.5',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败：${JSON.stringify(audit.issues || audit)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor')), false, '正式包严禁包含 editor/ 目录（含 editor/workbench/*）');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins')), false, '正式包严禁包含 Plugins/ 目录');
    assert.equal(
      fs.existsSync(path.join(outRoot, 'FTEngine', 'animation', 'character-camera-rig', 'MechWeaponMountSync.js')),
      true,
      '运行期拆分子模块必须正常保留在正式包中'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as CommonPhysicsCore from '@ft/common/physics-core/index.js';
import * as CommonSceneGraph from '@ft/common/scene-graph/index.js';
import * as CommonComputeShader from '@ft/common/compute-shader/index.js';
import * as CommonWorkerJobSystem from '@ft/common/worker-job-system/index.js';

import * as EngineCore from '../core/index.js';
import * as EnginePhysics from '../physics/index.js';
import * as EngineComputeTools from '../rendering/common/ComputeShaderTools.js';
import * as EngineShaderLibTools from '../rendering/common/ShaderLibTools.js';
import * as EngineWorkerJobSystem from '../core/WorkerJobSystem.js';
import * as EngineZeroCopyChannel from '../core/worker-jobs/ZeroCopyJobChannel.js';

import { scanCrossRepoSourceCopies } from '../../FTCommonTools/qa-automation-toolkit/SourceCopyGuard.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');
const COMMON_ROOT = path.resolve(ENGINE_ROOT, '../FTCommonTools');

test('PhaseM1-1: 版本基线 FTEngine v0.5.0.0 与 FTCommonTools v0.1.1.0 对齐且旧 6 镜像软归档至 .trash', () => {
  const enginePkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const commonPkg = JSON.parse(fs.readFileSync(path.join(COMMON_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^0\.(?:[5-9]|[1-9]\d+)\.\d+\.\d+$/.test(enginePkg.version), `预期 FTEngine >= 0.5.0.0 版本线，实得 ${enginePkg.version}`);
  assert.ok(/^0\.(?:1\.[1-9]\d*|(?:[2-9]|[1-9]\d+)\.\d+)\.\d+$/.test(commonPkg.version), `预期 FTCommonTools >= 0.1.1.0，实得 ${commonPkg.version}`);

  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'physics', 'core')), false);

  const trashDir = path.join(ENGINE_ROOT, '.trash', '2026-12-15_v0500_physics_core_mirrors');
  if (fs.existsSync(trashDir)) {
    const archived = fs.readdirSync(trashDir).filter((name) => name.endsWith('.js')).sort();
    assert.deepEqual(archived, [
      'CollisionShapes.js',
      'ContinuousCollisionSweeper.js',
      'ForceFieldMath.js',
      'PhysicsCoreContracts.js',
      'TriangleFlatBvh.js',
      'XpbdParticleSolver.js',
    ]);
  }
  const gitignore = fs.readFileSync(path.join(ENGINE_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /\.trash\//);
});

test('PhaseM1-2: 全四包（physics-core/scene-graph/compute-shader/worker-job-system）严格真零拷贝同引用', () => {
  assert.strictEqual(EnginePhysics.buildTriangleFlatBvh, CommonPhysicsCore.buildTriangleFlatBvh);
  assert.strictEqual(EnginePhysics.createXpbdParticleSolver, CommonPhysicsCore.createXpbdParticleSolver);
  assert.strictEqual(EnginePhysics.COLLISION_LAYERS, CommonPhysicsCore.COLLISION_LAYERS);

  assert.strictEqual(EngineCore.sceneGraph.Transform, CommonSceneGraph.Transform);
  assert.strictEqual(EngineCore.sceneGraph.GameObject, CommonSceneGraph.GameObject);
  assert.strictEqual(EngineCore.sceneGraph.Component, CommonSceneGraph.Component);
  assert.strictEqual(EngineCore.sceneGraph.createSceneGraphWorld, CommonSceneGraph.createSceneGraphWorld);

  assert.strictEqual(EngineComputeTools.createComputeShaderRunner, CommonComputeShader.createComputeShaderRunner);
  assert.strictEqual(EngineShaderLibTools.getShaderSnippet, CommonComputeShader.getShaderSnippet);

  assert.strictEqual(EngineWorkerJobSystem.createWorkerJobSystem, CommonWorkerJobSystem.createWorkerJobSystem);
  assert.strictEqual(EngineZeroCopyChannel.createZeroCopyJobChannel, CommonWorkerJobSystem.createZeroCopyJobChannel);
});

test('PhaseM1-3: FTEngine/core.sceneGraph 支持父子变换、组件生命周期、插槽与 ±100m FP64 原点漂移零误差', () => {
  const { createSceneGraphWorld, Component } = EngineCore.sceneGraph;
  const world = createSceneGraphWorld({ worldName: 'M1UnitWorld' });
  const events = [];
  class ProbeComponent extends Component {
    onEnable() { events.push('enable'); }
    update(dt) { events.push(`update:${dt}`); }
    onDisable() { events.push('disable'); }
  }
  const parent = world.createGameObject({
    name: 'Chassis',
    position: [12, 1, -8],
    editorFolderPath: 'World/Units',
  });
  const child = world.createGameObject({
    name: 'Muzzle',
    parent,
    position: [0, 2, 3],
    boneSocketBinding: { skeletonId: 'mech_rig_71', socketName: 'Socket_Muzzle_R' },
  });
  child.addComponent(new ProbeComponent());
  world.stepUpdate(0.016);

  const pBefore = new Float64Array(3);
  child.transform.getWorldPosition(pBefore);
  world.applyOriginShift(100, 0, -100);
  world.applyOriginShift(-100, 0, 100);
  const pAfter = new Float64Array(3);
  child.transform.getWorldPosition(pAfter);

  const drift = Math.hypot(pAfter[0] - pBefore[0], pAfter[1] - pBefore[1], pAfter[2] - pBefore[2]);
  assert.equal(drift, 0);
  assert.equal(child.transform.getBoneSocketBinding().socketName, 'Socket_Muzzle_R');
  assert.equal(parent.editorFolderPath, 'World/Units');
  assert.deepEqual(events, ['enable', 'update:0.016']);
});

test('PhaseM1-4: SourceCopyGuard 跨仓扫描 FTEngine ↔ FTCommonTools 严格 0 ERROR / 0 WARNING', () => {
  const engineReport = scanCrossRepoSourceCopies(ENGINE_ROOT);
  assert.equal(engineReport.passed, true, `FTEngine 拷贝守门失败: ${JSON.stringify(engineReport.violations)}`);
  assert.equal(engineReport.errorCount, 0, `FTEngine 源码拷贝违规: ${JSON.stringify(engineReport.violations)}`);
  assert.equal(engineReport.warningCount, 0, `FTEngine 源码拷贝告警: ${JSON.stringify(engineReport.violations)}`);

  const commonReport = scanCrossRepoSourceCopies(COMMON_ROOT);
  assert.equal(commonReport.passed, true, `FTCommonTools 拷贝守门失败: ${JSON.stringify(commonReport.violations)}`);
  assert.equal(commonReport.errorCount, 0);
  assert.equal(commonReport.warningCount, 0);
});

test('PhaseM1-5: WebBundlePackager + ReleaseBundleAuditor 真单源零拷贝打包闭环与 editor 0 KB 剥离', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-m1-zero-copy-pack-'));
  const srcDir = path.join(tmpDir, 'src-game');
  const distDir = path.join(tmpDir, 'dist');
  try {
    fs.mkdirSync(path.join(srcDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, 'index.html'),
      `<!DOCTYPE html><html><head><title>M1 ZeroCopy Game</title><script type="importmap">{"imports":{"@ft/engine/":"/@ft-engine/","@ft/common/":"/@ft-common/"}}</script></head><body><script type="module" src="./src/main.js"></script></body></html>`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(srcDir, 'src', 'main.js'),
      [
        "import { createSceneGraphWorld } from '@ft/common/scene-graph/index.js';",
        "import { createPhysicsWorld } from '@ft/engine/physics/PhysicsWorld.js';",
        "import { createZeroCopyJobChannel } from '@ft/common/worker-job-system/index.js';",
        'export function boot() {',
        '  return { sg: createSceneGraphWorld(), phys: createPhysicsWorld(), jobs: createZeroCopyJobChannel() };',
        '}',
      ].join('\n'),
      'utf8',
    );

    const packResult = await packageReleaseWebBundle({
      projectRootDirectory: srcDir,
      outputDirectory: distDir,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: COMMON_ROOT,
      shellConfig: {
        projectId: 'm1-zerocopy-game',
        productName: 'M1ZeroCopyGame',
        appIdentifier: 'com.feitu.m1zerocopy',
        version: '0.5.0.0',
        semverVersion: '0.5.0',
        commercialMode: 'no-commercial',
        webRoot: '.',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'src'],
      },
    });
    assert.ok(
      packResult.zeroCopyClosure.engineFiles.includes('foundation/scene-graph/Transform.js')
        || packResult.zeroCopyClosure.commonFiles.includes('scene-graph/Transform.js')
    );
    assert.ok(
      packResult.zeroCopyClosure.engineFiles.includes('foundation/worker-job-system/WorkerJobPoolWorker.js')
        || packResult.zeroCopyClosure.commonFiles.includes('worker-job-system/WorkerJobPoolWorker.js')
    );
    assert.ok(packResult.zeroCopyClosure.engineFiles.includes('physics/PhysicsWorld.js'));

    const audit = auditReleaseBundle({ bundleDirectory: distDir, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `ReleaseBundleAuditor 失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(fs.existsSync(path.join(distDir, '_ft_engine', 'editor')), false);
    assert.equal(
      fs.existsSync(path.join(distDir, '_ft_engine', 'foundation', 'scene-graph', 'Transform.js'))
        || fs.existsSync(path.join(distDir, '_ft_common', 'scene-graph', 'Transform.js')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(distDir, '_ft_engine', 'foundation', 'worker-job-system', 'WorkerJobPoolWorker.js'))
        || fs.existsSync(path.join(distDir, '_ft_common', 'worker-job-system', 'WorkerJobPoolWorker.js')),
      true
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

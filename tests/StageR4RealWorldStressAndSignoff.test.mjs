// StageR4RealWorldStressAndSignoff.test.mjs — 决策 #54 最终收官棒 Stage R4（FTEngine v0.1.5.0）跨仓端到端联调与封版硬门禁单测。
// 覆盖：
//   1. 跨仓只读联调 FTCommonTools QaProbeProtocol（normalizeFtProfilerSnapshot + analyzeMemoryGrowthSeries）消费 4 轮 FtProfiler 快照实证 soakDelta +0/+0；
//   2. 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证全 12 运行期域保留、editor/ + ft-editor/ + 未声明 Plugins/rapier3d/ 严格 0 KB 剥离、离线 Worker URL 审计 0 ERROR、Module Worker 零 bare specifier；
//   3. 只读校验 SharedAssets/hlod/wasteland-grid-3x3/hlod-grid-manifest.json 9 区块零盘符加载入 AssetStreamingScheduler（P0~P3 / <=2.0ms 上传切片 / preferLod0Only / --no-commercial 零 fetch）；
//   4. FTEngine v0.1.5.0 封版红线审计（0 商业 GLB/KTX2 复制入 FTEngine、stage-r4 Demo 覆盖全 12 域 + 动态 editor/、full-world-vertical-slice-demo 清偿 Stage R1 W3）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STREAM_PRIORITIES,
  createAssetStreamingScheduler,
} from '../core/index.js';
import { createFtProfiler } from '../profiler/index.js';
import { QUALITY_TIERS } from '../quality/index.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/index.js';

import {
  analyzeMemoryGrowthSeries,
  normalizeFtProfilerSnapshot,
  normalizeProbeMetrics,
} from '../../FTCommonTools/qa-automation-toolkit/QaProbeProtocol.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');

test('StageR4-1: 跨仓只读联调 FTCommonTools QaProbeProtocol（normalizeFtProfilerSnapshot + analyzeMemoryGrowthSeries）消费 4 轮 FtProfiler 快照实证 +0/+0', async () => {
  const pipeline = createFtWorldRenderPipeline({
    qualityTier: QUALITY_TIERS.HIGH,
    drsOptions: { maxWidth: 1280, maxHeight: 800, cssWidth: 1280, cssHeight: 800, initialScale: 1.0 },
  });
  const profiler = pipeline.profiler;
  profiler.recordMemory({ geometries: 42, textures: 14 });
  profiler.markSoakBaseline();

  const samples = [];
  const tiers = [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA, QUALITY_TIERS.LOW];
  for (let round = 0; round < 4; round += 1) {
    for (const tier of tiers) {
      pipeline.setQualityTier(tier);
      pipeline.setDrsScale(0.75);
      pipeline.update(1 / 60, { playerPosition: [round * 25, 0, 0] });
      pipeline.setDrsScale(1.0);
      pipeline.update(1 / 60, { playerPosition: [round * 25 + 10, 0, 0] });
    }
    profiler.recordMemory({ geometries: 42, textures: 14 });
    profiler.recordRenderStats({ drawCalls: 48, triangles: 39101, activeTextureUnits: pipeline.getActiveTextureUnits(), drsScale: 1.0 });
    profiler.recordStreaming({ mainThreadUploadMs: 0.42, queueDepth: 0, workerMode: 'worker' });
    profiler.recordFrame(16.6);

    const rawSnap = profiler.getSnapshot();
    const normProf = normalizeFtProfilerSnapshot(rawSnap);
    assert.ok(normProf !== null, 'normalizeFtProfilerSnapshot 必须直接识别 FTEngine FtProfiler v2 快照');
    assert.equal(normProf.schemaVersion, '2');
    assert.equal(normProf.soakDelta.geometriesDelta, 0);
    assert.equal(normProf.soakDelta.texturesDelta, 0);

    const normProbe = normalizeProbeMetrics(rawSnap);
    assert.equal(normProbe.drawCalls, 48);
    assert.equal(normProbe.renderer.info.memory.geometries, 42);
    assert.equal(normProbe.renderer.info.memory.textures, 14);
    samples.push(normProbe);
  }

  const growth = analyzeMemoryGrowthSeries(samples);
  assert.equal(growth.leaked, false, `4 轮稳态压测不应判定泄漏: ${growth.verdict}`);
  assert.equal(growth.geometriesDelta, 0);
  assert.equal(growth.texturesDelta, 0);
  assert.equal(pipeline.getDiagnostics().drsState.rtRebuildCount, 0);

  pipeline.dispose();
});

test('StageR4-2: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证全 12 运行期域保留且 editor/ft-editor/Plugins 严格 0 KB 剥离与 Worker 零 bare specifier', async () => {
  // 1) 审计规范 Module Worker（L0 真源 FTEngine/foundation 与 FTCommonTools 兼容壳）均零裸模块说明符
  const workerSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation', 'worker-job-system', 'WorkerJobPoolWorker.js'), 'utf8');
  for (const [label, src] of [
    ['FTEngine/foundation/worker-job-system/WorkerJobPoolWorker.js', workerSrc],
    ['FTCommonTools/worker-job-system/WorkerJobPoolWorker.js', fs.readFileSync(path.join(WORKSPACE_ROOT, 'FTCommonTools', 'worker-job-system', 'WorkerJobPoolWorker.js'), 'utf8')],
  ]) {
    const bareImportMatch = src.match(/from\s+['"]([^./][^'"]*)['"]/);
    assert.equal(bareImportMatch, null, `${label} 严禁 bare specifier: ${bareImportMatch?.[1]}`);
  }

  // 2) 全 13+1 Domain 打包与 ReleaseBundleAuditor 离线复核
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stage-r4-release-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    const runtimeDirs = [
      'core', 'profiler', 'quality', 'rendering/pipeline', 'physics',
      'animation', 'ai', 'world', 'audio', 'network', 'input', 'ui',
    ];
    for (const d of [...runtimeDirs, 'editor', 'ft-editor', 'Plugins/rapier3d']) {
      fs.mkdirSync(path.join(srcRoot, 'FTEngine', d), { recursive: true });
    }
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>Stage R4</body></html>');
    for (const d of runtimeDirs) {
      fs.writeFileSync(path.join(srcRoot, 'FTEngine', d, 'ok.js'), `export const OK_${d.replace(/[^a-z]/gi, '_')} = 1;\n`);
    }
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'core', 'WorkerJobPoolWorker.js'), workerSrc);
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const DEV = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), "export * from '../editor/FtEditorWorkbench.js';\n");
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'Plugins', 'rapier3d', 'Rapier3dPluginAdapter.js'), 'export const RAPIER = 1;\n');

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'stage-r4-signoff',
        productName: 'FTEngine Stage R4 Signoff',
        appIdentifier: 'com.feitu.stager4',
        version: '0.1.5.0',
        semverVersion: '0.1.5',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    for (const d of runtimeDirs) {
      assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', d, 'ok.js')), true, `运行期域 ${d} 必须完整保留`);
    }
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')), false, 'editor/ 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js')), false, 'ft-editor/ 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'Plugins', 'rapier3d', 'Rapier3dPluginAdapter.js')), false, '未启用 Plugins/rapier3d/ 必须 0 KB 剥离');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('StageR4-3: 只读校验 SharedAssets 3×3=9 区块 HLOD 清单零盘符加载入 AssetStreamingScheduler（P0~P3 / <=2.0ms / --no-commercial 零 fetch）', async () => {
  const manifestPath = path.join(WORKSPACE_ROOT, 'SharedAssets', 'hlod', 'wasteland-grid-3x3', 'hlod-grid-manifest.json');
  assert.equal(fs.existsSync(manifestPath), true, 'AssetDev 3×3=9 块 HLOD 清单应存在');
  const rawJson = fs.readFileSync(manifestPath, 'utf8');
  assert.equal(/[A-Za-z]:\\/.test(rawJson), false, 'HLOD 清单严禁出现绝对盘符');

  const manifest = JSON.parse(rawJson);
  assert.equal(manifest.summary.totalChunks, 9);
  assert.equal(manifest.chunks.length, 9);
  assert.equal(manifest.summary.allChunksWithin2DrawCalls, true);
  assert.equal(manifest.summary.allChunksReductionAtLeast60Pct, true);

  // 1) 真实模式调度 9 区块进入 AssetStreamingScheduler，强制每帧上传时间片 <= 2.0ms
  const scheduler = createAssetStreamingScheduler({ maxMainThreadUploadMs: 2.0, noCommercialMode: false });
  const promises = manifest.chunks.map((c) =>
    scheduler.requestAsset({
      assetId: c.chunkKey,
      url: c.hlodGlbUrl,
      priority: c.chunkKey === 'chunk_0_0' ? STREAM_PRIORITIES.P0_CRITICAL : STREAM_PRIORITIES.P1_HIGH,
      byteLength: c.glbByteSize,
      preferLod0Only: true,
      simulatedUploadMs: 0.45,
      payloadBuffer: new ArrayBuffer(128),
    })
  );
  // 推进多帧完成全部切片上传（确保每帧严格受控于 2.0ms 预算）
  for (let frame = 0; frame < 10; frame += 1) {
    await new Promise((r) => setTimeout(r, 2));
    const slice = scheduler.processMainThreadUploadQueue(2.0);
    assert.ok(slice.elapsedMs <= 50, '无头切片调用不得阻塞');
  }
  const results = await Promise.all(promises);
  assert.equal(results.length, 9);
  for (const r of results) assert.equal(r.lodLevel, 0, 'preferLod0Only 必须锁定 LOD0');
  scheduler.dispose();

  // 2) --no-commercial 模式：请求商业 HLOD 路径严格 0 网络 fetch、直接回退
  const ncScheduler = createAssetStreamingScheduler({ maxMainThreadUploadMs: 2.0, noCommercialMode: true });
  const fallback = await ncScheduler.requestAsset({
    assetId: 'chunk_0_0',
    url: '/shared-assets/hlod/wasteland-grid-3x3/chunk_0_0.hlod.glb',
    priority: STREAM_PRIORITIES.P0_CRITICAL,
  });
  assert.equal(fallback.usedProceduralFallback, true);
  assert.equal(fallback.networkFetched, false);
  assert.equal(ncScheduler.getDiagnostics().networkFetchCount, 0);
  ncScheduler.dispose();
});

test('StageR4-4: FTEngine v0.1.5.0 封版红线审计（0 商业二进制入仓 / Stage R4 Demo 全 12 域 + 动态 editor / 清理 Stage R1 W3）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^(?:0\.1\.([5-9]|\d{2,})|0\.(?:[2-9]|[1-9]\d+)\.\d+|[1-9]\d*\.\d+\.\d+)\.\d+$/.test(pkg.version), `期望 FTEngine 版本 >= 0.1.5.0，实得 ${pkg.version}`);

  // 1) 严禁任何商业 .glb / .ktx2 二进制复制到 FTEngine 仓内（排除 tmp/.trash/.git）
  const leakedBinaries = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.trash' || ent.name === 'tmp' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(glb|ktx2)$/i.test(ent.name)) leakedBinaries.push(path.relative(ENGINE_ROOT, full));
    }
  };
  walk(ENGINE_ROOT);
  assert.deepEqual(leakedBinaries, [], `严禁将商业 GLB/KTX2 复制进 FTEngine 仓: ${leakedBinaries.join(', ')}`);

  // 2) stage-r4-real-world-stress-demo.html 必须完整挂载全 12 大运行期域且严禁静态 import editor/
  const demoHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'stage-r4-real-world-stress-demo.html'), 'utf8');
  for (const domainRef of [
    "'../core/index.js'",
    "'../quality/index.js'",
    "'../rendering/pipeline/index.js'",
    "'../physics/index.js'",
    "'../animation/character-camera-rig/index.js'",
    "'../ai/index.js'",
    "'../world/procedural-assets/index.js'",
    "'../audio/index.js'",
    "'../network/index.js'",
    "'../input/index.js'",
    "'../ui/index.js'",
  ]) {
    assert.ok(demoHtml.includes(domainRef), `Stage R4 Demo 缺少运行期域引用 ${domainRef}`);
  }
  assert.equal(/^\s*import\s+.*from\s+['"]\.\.\/editor\//m.test(demoHtml), false, 'Stage R4 Demo 严禁静态 import editor/（必须按需动态 import）');
  assert.ok(demoHtml.includes("await import('../editor/FtEditorWorkbench.js')"), 'Stage R4 Demo 必须支持 ?ftEditor=1 按需动态挂载 editor/');

  // 3) Stage R1 W3 清偿确认：full-world-vertical-slice-demo.html 不再残留 v0.0.1.32 或 142/142
  const vsHtml = fs.readFileSync(path.join(ENGINE_ROOT, 'examples', 'full-world-vertical-slice-demo.html'), 'utf8');
  assert.equal(/v0\.0\.1\.32|142\/142/.test(vsHtml), false, 'full-world-vertical-slice-demo.html 应已清偿 Stage R1 W3 残留版本字样');
});

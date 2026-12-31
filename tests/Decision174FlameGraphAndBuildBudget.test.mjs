// Decision174FlameGraphAndBuildBudget.test.mjs — 决策 #174 Wave 1C 火焰图导出器与 5 平台资源压缩预算体检专项单测（<=220L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_FLAME_PROCESS_IDS, FT_FLAME_CPU_THREADS, FT_FLAME_GPU_THREADS, createFtCpuGpuFlameGraphExporter,
} from '../profiler/index.js';
import {
  FT_BUDGET_VERDICTS, resolvePlatformBudgetProfile, auditAssetCompressionAndBudget, auditAcrossAllFivePlatforms,
} from '../build-deploy/index.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D174-01: FtCpuGpuFlameGraphExporter 分层 CPU+GPU 微秒采集、合法 Chrome Trace JSON 与 Top-N 热点汇总', () => {
  let fakeClockUs = 100000;
  const exporter = createFtCpuGpuFlameGraphExporter({ capacity: 64, nowMicroseconds: () => fakeClockUs });

  // 1. 嵌套 CPU 作用域（主循环内含物理、AI、动画、剔除）+ 多轨 GPU Pass
  exporter.beginFrame(1);
  exporter.beginCpuScope('FrameTick', 'cpu', FT_FLAME_CPU_THREADS.MAIN, 100000);
  exporter.beginCpuScope('PhysicsStep', 'physics', FT_FLAME_CPU_THREADS.PHYSICS, 100100);
  exporter.endCpuScope(101300); // 1.2ms
  exporter.beginCpuScope('AiCrowdStep', 'ai', FT_FLAME_CPU_THREADS.AI, 101300);
  exporter.endCpuScope(102700); // 1.4ms
  exporter.beginCpuScope('AnimBlend', 'animation', FT_FLAME_CPU_THREADS.ANIMATION, 102700);
  exporter.endCpuScope(103200); // 0.5ms
  exporter.endCpuScope(104100); // FrameTick = 4.1ms

  exporter.recordGpuPass({ name: 'l4_vsm_shadow', startUs: 100200, durationUs: 2400 });
  exporter.recordGpuPass({ name: 'l5_tile_pbr_resolve', startUs: 102600, durationUs: 3100 });
  exporter.recordGpuPass({ name: 'l6_post_bloom', startUs: 105700, durationUs: 600 });

  // 2. 批量 ingestFrameBreakdown 采集第 2 帧
  exporter.ingestFrameBreakdown({
    frameIndex: 2, frameStartUs: 116667,
    cpuPhases: [
      { name: 'SceneUpdate', threadId: FT_FLAME_CPU_THREADS.SCENE_UPDATE, durationMs: 0.9 },
      { name: 'FrustumCull', threadId: FT_FLAME_CPU_THREADS.CULLING, durationMs: 0.6 },
    ],
    gpuPasses: [
      { name: 'l4_vsm_shadow', durationMs: 2.2 },
      { name: 'l5_ddgi_gtao', durationMs: 1.5 },
      { name: 'l5_sky_froxel_fog', durationMs: 0.8 },
    ],
  });

  // 3. 导出并反序列化验证标准 Chrome Trace Event Format
  const jsonText = exporter.exportChromeTraceJson();
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.displayTimeUnit, 'ms');
  assert.ok(Array.isArray(parsed.traceEvents) && parsed.traceEvents.length > 10);

  const metaEvents = parsed.traceEvents.filter((e) => e.ph === 'M');
  const durationEvents = parsed.traceEvents.filter((e) => e.ph === 'X');
  assert.ok(metaEvents.some((e) => e.name === 'process_name' && e.pid === FT_FLAME_PROCESS_IDS.CPU));
  assert.ok(metaEvents.some((e) => e.name === 'process_name' && e.pid === FT_FLAME_PROCESS_IDS.GPU));
  assert.equal(durationEvents.length, 12);

  for (const ev of durationEvents) {
    assert.equal(ev.ph, 'X');
    assert.ok(Number.isInteger(ev.pid) && Number.isInteger(ev.tid));
    assert.ok(Number.isFinite(ev.ts) && ev.ts >= 0 && Number.isFinite(ev.dur) && ev.dur >= 0);
    assert.ok(typeof ev.name === 'string' && ev.name.length > 0);
  }
  const shadowEv = durationEvents.find((e) => e.name === 'l4_vsm_shadow');
  assert.equal(shadowEv.pid, FT_FLAME_PROCESS_IDS.GPU);
  assert.equal(shadowEv.tid, FT_FLAME_GPU_THREADS.SHADOWS);

  // 4. Top-N 热点汇总排序准确（l4_vsm_shadow 两帧合计 4.6ms 居首）
  const hotspots = exporter.getHotspotSummary({ topN: 5 });
  assert.equal(hotspots[0].name, 'l4_vsm_shadow');
  assert.equal(hotspots[0].count, 2);
  assert.ok(Math.abs(hotspots[0].totalMs - 4.6) < 1e-3);
  const gpuOnly = exporter.getHotspotSummary({ topN: 5, domain: 'gpu' });
  assert.ok(gpuOnly.every((h) => h.domain === 'gpu'));
  exporter.dispose();
});

test('D174-02: FtCpuGpuFlameGraphExporter 环形缓冲定长上限零溢出验证（写入 500 帧 > 容量 32）', () => {
  const ring = createFtCpuGpuFlameGraphExporter({ capacity: 32 });
  for (let i = 0; i < 500; i += 1) {
    ring.beginFrame(i + 1);
    ring.recordCpuSpan({ name: `tick_${i}`, startUs: i * 16667, durationUs: 1200 });
  }
  const stats = ring.getBufferStats();
  assert.equal(stats.capacity, 32);
  assert.equal(stats.bufferedCount, 32, '环形缓冲长度严禁超出 capacity');
  assert.equal(stats.totalRecordedSamples, 500);
  assert.equal(stats.overwrittenSamples, 468);

  const trace = ring.buildChromeTraceObject({ includeMetadata: false });
  assert.equal(trace.traceEvents.length, 32);
  assert.equal(trace.traceEvents[0].name, 'tick_468');
  assert.equal(trace.traceEvents[31].name, 'tick_499');
  ring.dispose();
});

test('D174-03: 5 平台资源压缩预算体检器精准识别未压缩大图/高面数未 Meshopt 模型并给出量化省体积与 PASS/WARN/BLOCK 分级', () => {
  const MB = 1024 * 1024;
  // 1. 精良已压缩资源清单 -> 小游戏/Web/Android/iOS/SteamDeck 全部 PASS
  const cleanAssets = [
    { path: 'textures/hero_albedo.ktx2', bytes: 320 * 1024, width: 1024, height: 1024, ktx2Compressed: true },
    { path: 'models/hero.ftvm', bytes: 480 * 1024, triangles: 45000 },
    { path: 'models/prop.glb', bytes: 210 * 1024, triangles: 14000, meshoptCompressed: true },
    { path: 'audio/bgm.ogg', bytes: 420 * 1024 },
  ];
  const allClean = auditAcrossAllFivePlatforms(cleanAssets);
  assert.equal(allClean.length, 5);
  assert.ok(allClean.every((r) => r.verdict === FT_BUDGET_VERDICTS.PASS && r.findings.length === 0));

  // 2. 含未压缩大图、高面数未 Meshopt 模型与 WAV 音频的 6.2MB 清单 -> 多平台精准分级
  const bloatedAssets = [
    { path: 'textures/canyon_4k.png', bytes: 2.4 * MB, width: 4096, height: 4096 },
    { path: 'models/boss_raw.glb', bytes: 2.8 * MB, triangles: 85000, meshoptCompressed: false },
    { path: 'audio/intro_raw.wav', bytes: 1.0 * MB },
  ];
  // 小游戏（红线 4MB）-> 必须 BLOCK，且检出 3 类资源问题 + 预算超标
  const mgReport = auditAssetCompressionAndBudget(bloatedAssets, { profileId: 'minigame' });
  assert.equal(mgReport.profileId, 'minigame_adapter');
  assert.equal(mgReport.verdict, FT_BUDGET_VERDICTS.BLOCK);
  assert.ok(mgReport.findings.some((f) => f.code === 'PLATFORM_BUDGET_EXCEEDED'));
  assert.ok(mgReport.findings.some((f) => f.code === 'UNCOMPRESSED_LARGE_TEXTURE' && f.recommendation.includes('KTX2')));
  assert.ok(mgReport.findings.some((f) => f.code === 'UNCOMPRESSED_HIGH_POLY_MODEL' && f.recommendation.includes('Meshopt')));
  assert.ok(mgReport.findings.some((f) => f.code === 'UNCOMPRESSED_AUDIO_ASSET'));
  assert.ok(mgReport.estimatedTotalSavingsBytes > 3.5 * MB && mgReport.projectedCompressedBytes < 3.0 * MB);

  // Android（红线 150MB）下同批资源总大小未超线但含未压缩大图与未 Meshopt 模型 -> WARN
  const androidReport = auditAssetCompressionAndBudget(bloatedAssets, { profileId: 'android' });
  assert.equal(androidReport.profileId, 'android_capacitor');
  assert.equal(androidReport.verdict, FT_BUDGET_VERDICTS.WARN);
  assert.equal(androidReport.topHeavyAssets[0].path, 'models/boss_raw.glb');

  // SteamDeck 别名解析与 5 平台基线完整
  assert.equal(resolvePlatformBudgetProfile('steamdeck').id, 'desktop_tauri');
  assert.equal(resolvePlatformBudgetProfile('ios').id, 'ios_capacitor');
  const five = auditAcrossAllFivePlatforms(bloatedAssets);
  assert.deepEqual(five.map((r) => r.profileId), ['web_static', 'android_capacitor', 'ios_capacitor', 'desktop_tauri', 'minigame_adapter']);
});

test('D174-04: 行预算、零 DOM/Three、0 空 catch、0 盘符与 0 动态 HTML 卫生门禁', () => {
  const budgets = [
    ['profiler/FtCpuGpuFlameGraphExporter.js', 240],
    ['build-deploy/FtAssetCompressionBudgetAdvisor.js', 240],
    ['tests/Decision174FlameGraphAndBuildBudget.test.mjs', 220],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]'), htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noC = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noC), false, `${rel} 含动态 innerHTML`);
    if (!rel.startsWith('tests/')) assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noC), false, `${rel} 违禁引用 DOM/Three`);
  }
});

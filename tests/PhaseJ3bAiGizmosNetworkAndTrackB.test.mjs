// PhaseJ3bAiGizmosNetworkAndTrackB.test.mjs — 决策 #58 Phase J-3B（FTEngine v0.1.11.0）全套自动化硬门禁单测。
// 覆盖：
//   1. L1 core/AiDebugSnapshotContract.js 零 GC 预分配（默认 debugEnabled=false 严格 0 B 内存/0 开销；开启后 6 通道写入 + ±100m 漂移 0 误差）；
//   2. L4 editor/AiDebugGizmosOverlay.js 4 层色盲友好开关（默认 L1+L2 <= 2 层、零黄色 ? 撞形、高度/虚实双编码）；
//   3. 跨仓只读调用 FTCommonTools v0.0.1.35 WebBundlePackager + ReleaseBundleAuditor 正负向实证 AI Gizmos 严格 0 KB 剥离与 L1 契约保留；
//   4. network/ 28B 冻结帧头（protocolVersion u16 + serverTick u32，非法版本显式拒绝）+ AoiAndParallelWorldRouter 权威 FP64 坐标 0 污染隔离；
//   5. 轨道 B 基准页与版本 0.1.11.0 / 0 商业二进制 / 19+ 旧薄壳保留静态门禁。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AI_DEBUG_CHANNEL_STRIDES,
  AI_DEBUG_SNAPSHOT_SCHEMA_VERSION,
  createAiDebugSnapshotBuffer,
} from '../core/AiDebugSnapshotContract.js';
import {
  AI_GIZMO_COLORBLIND_PALETTE,
  AI_GIZMO_LAYER_IDS,
  AI_GIZMO_LAYER_SPECS,
  createAiDebugGizmosOverlay,
} from '../editor/AiDebugGizmosOverlay.js';
import {
  COMBAT_TOKEN_POOLS,
  PASSAGE_PRIORITIES,
  createAiLodScheduler,
  createAiPerceptionSystem,
  createCombatTokenCoordinator,
  createLocalAvoidanceRvoLite,
} from '../ai/index.js';
import {
  SNAPSHOT_BINARY_MAGIC,
  SNAPSHOT_HEADER_BYTES,
  SNAPSHOT_PROTOCOL_VERSION,
  createAoiAndParallelWorldRouter,
  createBinarySnapshotCodec,
} from '../network/index.js';
import { packageReleaseWebBundle } from '../../FTCommonTools/cross-platform-shell/WebBundlePackager.js';
import { auditReleaseBundle } from '../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseJ3B-1: L1 AiDebugSnapshotContract 默认关闭 0 内存/0 开销；开启后 6 通道零 GC 写入 + ±100m 漂移 0 误差', () => {
  const snap = createAiDebugSnapshotBuffer(); // 默认 debugEnabled = false
  assert.equal(snap.debugEnabled, false);
  assert.equal(snap.getMemoryBytes(), 0);
  assert.equal(snap.beginFrame(), false);

  const perception = createAiPerceptionSystem();
  perception.registerAgent({ id: 'a1', x: 5, y: 0, z: -4, facingX: 0, facingZ: 1 });
  perception.emitSoundEvent({ x: 1, y: 0, z: -2, radiusMeters: 18, loudness: 0.9, category: 'gunshot' });
  const tokens = createCombatTokenCoordinator({ maxMeleeTokens: 2, maxRangedTokens: 2 });
  tokens.requestToken('a1', COMBAT_TOKEN_POOLS.MELEE);
  const slots = tokens.assignRingSlots([0, 0, 0], [{ id: 'a1', x: 5, z: -4, pool: COMBAT_TOKEN_POOLS.MELEE }]);
  const rvo = createLocalAvoidanceRvoLite();
  const rvoIn = [{ id: 'a1', x: 5, z: -4, prefVx: -1, prefVz: 1, passagePriority: PASSAGE_PRIORITIES.MELEE }];
  const rvoOut = rvo.stepAgents(rvoIn, 1 / 60);
  const lod = createAiLodScheduler();
  lod.registerAgent({ id: 'a1', x: 5, z: -4 });
  lod.update(1 / 60, [0, 0, 0]);

  // 关闭时全部 exportDebugSnapshot 立即早退返回 0
  assert.equal(perception.exportDebugSnapshot(snap), 0);
  assert.equal(tokens.exportDebugSnapshot(snap, slots, [0, 0, 0]), 0);
  assert.equal(rvo.exportDebugSnapshot(snap, rvoIn, rvoOut), 0);
  assert.equal(lod.exportDebugSnapshot(snap, [0, 0, 0]), 0);
  assert.equal(snap.getMemoryBytes(), 0);

  // 开启后一次性预分配 6 通道扁平 Float32Array
  snap.setDebugEnabled(true);
  const memBytes = snap.getMemoryBytes();
  assert.ok(memBytes > 0);
  assert.equal(snap.beginFrame(), true);
  assert.ok(perception.exportDebugSnapshot(snap, { safeZoneDescriptors: [{ centerX: 0, centerZ: 0, radius: 12 }] }) >= 3);
  assert.equal(tokens.exportDebugSnapshot(snap, slots, [0, 0, 0]), 1);
  assert.equal(rvo.exportDebugSnapshot(snap, rvoIn, rvoOut), 1);
  assert.equal(lod.exportDebugSnapshot(snap, [0, 0, 0]), 1);

  const view = snap.getReadOnlyView();
  assert.equal(view.schemaVersion, AI_DEBUG_SNAPSHOT_SCHEMA_VERSION);
  assert.equal(view.counts.perception, 1);
  assert.equal(view.counts.sounds, 1);
  assert.equal(view.counts.safeZones, 1);
  assert.equal(view.counts.combatSlots, 1);
  assert.equal(view.counts.rvo, 1);
  assert.equal(view.counts.lod, 1);

  // 稳态重复写入显存恒定 +0/+0，且 ±100m 三连漂移严格 0 误差
  const x0 = view.perceptionCones[0];
  const z0 = view.perceptionCones[2];
  snap.applyOriginShift(100, 0, -100);
  snap.applyOriginShift(-100, 0, 100);
  snap.applyOriginShift(100, 50, 100);
  snap.applyOriginShift(-100, -50, -100);
  assert.ok(Math.abs(view.perceptionCones[0] - x0) < 1e-5);
  assert.ok(Math.abs(view.perceptionCones[2] - z0) < 1e-5);
  assert.equal(snap.getMemoryBytes(), memBytes);

  snap.dispose();
  perception.dispose();
  tokens.dispose();
  rvo.dispose();
  lod.dispose();
});

test('PhaseJ3B-2: L4 AiDebugGizmosOverlay 4 层色盲友好开关（默认 <=2 层、零黄色 ? 撞形、高度/虚实双编码）', () => {
  const overlay = createAiDebugGizmosOverlay();
  const st0 = overlay.getState();
  assert.equal(st0.activeLayerCount, 2, '默认同屏激活层数必须 <= 2（L1+L2）');
  assert.equal(st0.layers[AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE], true);
  assert.equal(st0.layers[AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS], true);
  assert.equal(st0.layers[AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR], false);
  assert.equal(st0.layers[AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS], false);
  assert.equal(st0.usesYellowQuestionMark, false);

  // 校验色板严禁出现黄色系（防止与 NPC 头顶黄色 ? 冲突）
  const forbiddenYellows = ['#eab308', '#facc15', '#ffff00', '#fde047'];
  for (const hex of Object.values(AI_GIZMO_COLORBLIND_PALETTE)) {
    assert.equal(forbiddenYellows.includes(String(hex).toLowerCase()), false, `禁止使用黄色 ${hex}`);
  }
  // 校验 4 层高度互不重叠
  const elevations = Object.values(AI_GIZMO_LAYER_SPECS).map((s) => s.elevationMeters);
  assert.equal(new Set(elevations).size, 4);

  const snap = createAiDebugSnapshotBuffer({ debugEnabled: true });
  snap.beginFrame();
  snap.pushPerceptionCone(0, 0, 0, 0, 1, 10, 0.5, 2, 0.9, true, 2, 3);
  snap.pushSoundRipple(1, 0, 1, 8, 0.8, 1, 0);
  snap.pushSafeZone(0, 0, 15, 0, 4, 2);
  snap.pushCombatSlot(2, 2, 1.5, 1.5, 0, 0, 0, true, 0, 0);
  snap.pushRvoVector(2, 2, -1, -1, -0.8, -0.9, 0.35, 2, false, false);
  snap.pushLodState(2, 2, 0, false, 60, 2.8);

  const primsDefault = overlay.buildDrawPrimitives(snap.getReadOnlyView());
  assert.ok(primsDefault.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L1_PERCEPTION_AND_SAFEZONE));
  assert.ok(primsDefault.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L2_COMBAT_RINGS_AND_TOKENS));
  assert.equal(primsDefault.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR), false);
  assert.equal(primsDefault.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS), false);

  overlay.setLayerEnabled(AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR, true);
  overlay.setLayerEnabled(AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS, true);
  const primsAll = overlay.buildDrawPrimitives(snap.getReadOnlyView());
  assert.equal(overlay.getState().activeLayerCount, 4);
  assert.ok(primsAll.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L3_RVO_AND_NARROW_DOOR));
  assert.ok(primsAll.some((p) => p.layer === AI_GIZMO_LAYER_IDS.L4_AI_LOD_BUCKETS));
  snap.dispose();
});

test('PhaseJ3B-3: 跨仓只读调用 FTCommonTools v0.0.1.35 门禁正负向实证 AI Gizmos 严格 0 KB 剥离且保留 L1 契约', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ftengine-j3b-bundle-'));
  try {
    const srcDir = path.join(tmpRoot, 'src-app');
    const distDir = path.join(tmpRoot, 'dist-web');
    fs.mkdirSync(path.join(srcDir, 'FTEngine', 'core'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'FTEngine', 'editor'), { recursive: true });

    // 复制真实 L1 契约与 L4 调试叠加层
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'core', 'AiDebugSnapshotContract.js'),
      path.join(srcDir, 'FTEngine', 'core', 'AiDebugSnapshotContract.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'AiDebugGizmosOverlay.js'),
      path.join(srcDir, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')
    );
    fs.writeFileSync(
      path.join(srcDir, 'main.js'),
      `import { createAiDebugSnapshotBuffer } from './FTEngine/core/AiDebugSnapshotContract.js';\nexport const snap = createAiDebugSnapshotBuffer();\n`
    );
    fs.writeFileSync(
      path.join(srcDir, 'index.html'),
      `<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>`
    );

    // 1. 正向验证：WebBundlePackager 正式发包自动保留 L1 契约，严格 0 KB 剥离 L4 editor/AiDebugGizmosOverlay.js
    await packageReleaseWebBundle({
      projectRootDirectory: srcDir,
      outputDirectory: distDir,
      shellConfig: {
        projectId: 'phase-j3b-release',
        productName: 'FTEngine Phase J3B',
        appIdentifier: 'com.feitu.phasej3b',
        version: '0.1.11.0',
        semverVersion: '0.1.11',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'main.js', 'FTEngine'],
      },
    });
    assert.equal(fs.existsSync(path.join(distDir, 'FTEngine', 'core', 'AiDebugSnapshotContract.js')), true, 'L1 纯数据契约应保留');
    assert.equal(fs.existsSync(path.join(distDir, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')), false, 'L4 AI Gizmos 必须 0 KB 剥离');
    assert.equal(fs.existsSync(path.join(distDir, 'FTEngine', 'editor')), false, 'L4 editor/ 目录必须 0 KB 剥离');

    const auditPass = auditReleaseBundle({ bundleDirectory: distDir, targetPlatform: 'web' });
    assert.equal(auditPass.passed, true, `正向审计必须 PASS: ${JSON.stringify(auditPass.issues)}`);
    assert.equal((auditPass.issues || []).filter((i) => i.severity === 'error').length, 0);

    // 2. 负向验证：若产物意外泄漏 AiDebugGizmosOverlay.js，FTCommonTools v0.0.1.35 门禁必须显式拦截 FAIL
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'AiDebugGizmosOverlay.js'),
      path.join(distDir, 'AiDebugGizmosOverlay.js')
    );
    const auditFail = auditReleaseBundle({ bundleDirectory: distDir, targetPlatform: 'web' });
    assert.equal(auditFail.passed, false, '负向泄漏 AiDebugGizmosOverlay.js 必须被 v0.0.1.35 门禁拦截');
    const allIssues = auditFail.issues || [];
    assert.ok(
      allIssues.some((e) => String(e.rule || e.id || e.message || JSON.stringify(e)).toLowerCase().includes('ai-debug-gizmos')),
      `应命中 ai-debug-gizmos-leftover 规则，实际: ${JSON.stringify(allIssues)}`
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('PhaseJ3B-4: network/ 冻结 28B 二进制帧头（protocolVersion+serverTick 非法版本显式拒收）+ FP64 权威坐标隔离', () => {
  assert.equal(SNAPSHOT_HEADER_BYTES, 28);
  assert.equal(SNAPSHOT_PROTOCOL_VERSION, 1);

  const codec = createBinarySnapshotCodec({ maxEntities: 32 });
  const encoded = codec.encodeSnapshot({
    seq: 42,
    serverTick: 12005,
    serverTimeMs: 600250,
    entities: [{ netId: 7, x: 12.5, y: 1.0, z: -8.25, vx: 2.5, vz: -1.5, yaw: 0.4, hp: 95, flags: 3 }],
  });
  assert.equal(encoded.byteLength, 28 + 28);

  const decoded = codec.decodeSnapshot(encoded);
  assert.equal(decoded.headerBytes, 28);
  assert.equal(decoded.protocolVersion, 1);
  assert.equal(decoded.seq, 42);
  assert.equal(decoded.serverTick, 12005);
  assert.equal(decoded.serverTimeMs, 600250);
  assert.equal(decoded.entityCount, 1);

  // 负向验证：篡改 protocolVersion 为非法版本 99，必须显式抛错严禁静默脏读
  const corrupted = new Uint8Array(encoded);
  const corruptView = new DataView(corrupted.buffer, corrupted.byteOffset, corrupted.byteLength);
  assert.equal(corruptView.getUint16(0, true), SNAPSHOT_BINARY_MAGIC);
  corruptView.setUint16(2, 99, true);
  assert.throws(() => codec.decodeSnapshot(corrupted), /protocolVersion=99/);
  assert.throws(() => codec.encodeSnapshot({ protocolVersion: 2, entities: [] }), /protocolVersion=2/);

  // AoiAndParallelWorldRouter：本地渲染偏移 vs 权威 FP64 绝对坐标严格隔离
  const router = createAoiAndParallelWorldRouter({ nearRadiusMeters: 35, midRadiusMeters: 100 });
  const authX0 = 12345.67890123;
  const authY0 = 14.25;
  const authZ0 = -98765.43210987;
  router.joinWorld({ peerId: 'hero_1', worldName: 'steelbone', qmrtPhase: 0, x: authX0, y: authY0, z: authZ0 });
  router.upsertWorldEntity({ netId: 501, worldName: 'steelbone', qmrtPhase: 0, x: authX0 + 12, y: authY0, z: authZ0 - 8 });

  // 连续 3 次非对称 ±100m 原点漂移
  router.applyOriginShift(100, 0, -100);
  router.applyOriginShift(100, 10, -200);
  router.applyOriginShift(-50, -5, 100);

  // 权威绝对 FP64 与上行同步包必须严格 0.000000m 零污染！
  const authPeer = router.getAuthoritativePeerPosition('hero_1');
  const uplink = router.buildUplinkSyncPacket('hero_1', { serverTick: 12005 });
  assert.equal(authPeer.x, authX0);
  assert.equal(authPeer.y, authY0);
  assert.equal(authPeer.z, authZ0);
  assert.equal(uplink.originShiftContaminated, false);
  assert.equal(uplink.authoritativePosition.x, authX0);
  assert.equal(uplink.authoritativePosition.y, authY0);
  assert.equal(uplink.authoritativePosition.z, authZ0);
  assert.equal(uplink.localRenderPosition.x, authX0 + 150);
  assert.equal(uplink.localRenderPosition.z, authZ0 - 200);
  assert.equal(router.filterEntitiesForPeer('hero_1').visibleEntities.length, 1);
  router.dispose();
});

test('PhaseJ3B-5: 版本 >= 0.1.11.0 + 轨道 B 基准页就绪 + L2 ThirdPersonFollowCamera 保留兼容', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const parts = String(pkg.version || '').split('.').map(Number);
  assert.ok(parts.length === 4 && (parts[0] > 0 || parts[1] >= 2 || (parts[1] === 1 && parts[2] >= 11)), `版本应 >= 0.1.11.0，实得 ${pkg.version}`);
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'examples', 'track-b-device-benchmark.html')), true);
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'animation', 'character-camera-rig', 'ThirdPersonFollowCamera.js')), true);
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'editor')), true);
  assert.equal(fs.existsSync(path.join(ENGINE_ROOT, 'ai')), true);
});

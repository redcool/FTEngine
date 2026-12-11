// StageR3CInteractiveDomains.test.mjs — 决策 #54 Stage R3C（FTEngine v0.1.4.0）四大交互与联机域全量自动化硬门禁单测。
// 覆盖：
//   1. 静态红线：v0.1.4.0 / audio+network+input+ui 四大 L2 域零互引 / 0 静态 editor/Plugins / 0 裸 Math.random / 0 外网 CDN；
//   2. audio/：Top-K <=16 声部裁切 + ±100m 漂移 0.000000m + 无头程序化回退 + 多普勒频移 + ZonePortalGraph 室内混响 + Ducking 快照栈；
//   3. network/：零 GC 二进制增量快照往返 + 延迟插值 + 预测回滚对账 + AOI 裁剪 + 4 人小队 + 命名平行世界 QMRT 相位路由 + ±100m 漂移；
//   4. input/：多手柄热插拔 + last-input-wins '[E]'/'(A)'/'点击交互' 广播 + 望远镜径向死区 + blur/visibilitychange/pointercancel 全键归零 + Action Map；
//   5. ui/：390×844 刘海安全区中部 >=50% 3D 视区 + 0px 溢出 + prefers-reduced-motion + 头顶 npc_quest/combat_unit 互斥双模 + DRS 0.75x 下 CSS 零偏移 + 0 每帧 DOM；
//   6. 跨仓只读调用 FTCommonTools WebBundlePackager/ReleaseBundleAuditor 实证 Stage R3C 运行期保留且 editor/ft-editor 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUDIO_BUS_IDS,
  AUDIO_DOMAIN_STAGE,
  createAmbientReverbZoneAdapter,
  createAudioBusMixer,
  createDopplerEffect,
  createSpatialAudioEngine,
} from '../audio/index.js';
import {
  NETWORK_DOMAIN_STAGE,
  createAoiAndParallelWorldRouter,
  createBinarySnapshotCodec,
  createNetSnapshotInterpolator,
} from '../network/index.js';
import {
  INPUT_DEVICE_CHANGED_EVENT,
  INPUT_DEVICE_TYPES,
  applyRadialDeadzone,
  createInputManager,
} from '../input/index.js';
import {
  PORTRAIT_MIN_CENTER_3D_RATIO,
  computeSafeAreaLayout,
  createSafeAreaLayoutAdapter,
  worldOverheadUi,
} from '../ui/index.js';
import {
  ACTION_BITS,
  createEngineEventBus,
} from '../core/index.js';
import {
  ZONE_TYPES,
  createZonePortalGraph,
} from '../core/scene-spatial/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

const STAGE_R3C_FILES = [
  'audio/AudioContracts.js',
  'audio/SpatialAudioEngine.js',
  'audio/DopplerAndReverbBus.js',
  'network/NetworkContracts.js',
  'network/NetSnapshotInterpolator.js',
  'network/AoiAndParallelWorldRouter.js',
  'input/InputManager.js',
  'ui/SafeAreaLayoutAdapter.js',
  'ui/world-overhead-ui/WorldOverheadAnchorProjector.js',
  'ui/world-overhead-ui/WorldOverheadHudOverlay.js',
];

test('StageR3C-1: 版本 0.1.4.0、四域完备标记与 L0→L4 静态红线审计（零兄弟 L2 互引 / 0 裸 Math.random / 0 CDN）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  const parts = String(pkg.version || '').split('.').map(Number);
  assert.ok(parts.length === 4 && (parts[0] > 0 || parts[1] > 1 || (parts[1] === 1 && parts[2] >= 4)), `版本应 >= 0.1.4.0，实际 ${pkg.version}`);
  assert.equal(AUDIO_DOMAIN_STAGE, 'R3C_COMPLETE');
  assert.equal(NETWORK_DOMAIN_STAGE, 'R3C_COMPLETE');

  const forbiddenCrossL2 = /from\s+['"][^'"]*(?:\.\.\/(?:audio|network|input|ui|rendering|physics|animation|ai|world|editor|ft-editor|Plugins)\b)/;
  for (const rel of STAGE_R3C_FILES) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(forbiddenCrossL2.test(src), false, `${rel} 严禁静态跨 L2 兄弟域或导入 editor/Plugins`);
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${rel} 严禁裸调 Math.random()`);
    assert.equal(/https?:\/\/|cdn\.|unpkg\.com|jsdelivr\.net/i.test(src), false, `${rel} 严禁引入外网 CDN`);
  }
});

test('StageR3C-2: audio/ 空间 Top-K <=16 裁切 + ±100m 零误差 + 无头回退 + 多普勒频移 + ZonePortalGraph 混响 + Ducking 快照', () => {
  const mixer = createAudioBusMixer({ initialGains: { master: 1.0, music: 0.8, ambient: 0.85, sfx: 1.0 } });
  const engine = createSpatialAudioEngine({
    maxActiveVoices: 16,
    busGainProvider: (busId) => mixer.getBusGain(busId),
  });

  engine.setListenerPose({ x: 0, y: 1.6, z: 0, forwardX: 0, forwardZ: -1 });
  // 压入 40 个并发声源 -> Top-K 裁切严格 <= 16
  for (let i = 0; i < 40; i += 1) {
    engine.playSpatialVoice({
      id: `mob_roar_${i}`,
      busId: AUDIO_BUS_IDS.SFX,
      x: (i - 20) * 1.5,
      y: 1.2,
      z: -6 - (i % 5) * 2,
      priority: i < 4 ? 5.0 : 1.0,
      gain: 0.9,
      loop: true,
    });
  }
  const tick1 = engine.update(1 / 60);
  assert.equal(tick1.activeVoices.length, 16, 'Top-K 声部裁切必须严格封顶 <= 16');
  assert.equal(tick1.culledCount, 24);
  assert.equal(engine.getDiagnostics().backendMode, 'procedural_headless_fallback');
  assert.ok(engine.getDiagnostics().proceduralFallbackTriggers >= 40);

  // ±100m 三连原点漂移：监听者与高优声源相对距离严格 0.000000m 误差
  const preDist = engine.getVoiceState('mob_roar_0').distanceMeters;
  engine.applyOriginShift(100, 0, -100);
  engine.applyOriginShift(-100, 0, 100);
  engine.applyOriginShift(100, 0, 100);
  engine.update(1 / 60);
  const postDist = engine.getVoiceState('mob_roar_0').distanceMeters;
  assert.equal(Math.abs(postDist - preDist), 0);

  // 多普勒频移：高速炮弹飞近 > 1.0，飞远 < 1.0
  const doppler = createDopplerEffect({ dopplerScale: 1.0 });
  const approaching = doppler.evaluate([0, 0, 0], [0, 0, 0], [0, 0, -40], [0, 0, 85]);
  const receding = doppler.evaluate([0, 0, 0], [0, 0, 0], [0, 0, 40], [0, 0, 85]);
  assert.ok(approaching > 1.2, `接近炮弹应产生升调多普勒，实际 ${approaching}`);
  assert.ok(receding < 0.85, `远离炮弹应产生降调多普勒，实际 ${receding}`);

  // 联动 L1 ZonePortalGraph：室外风沙 <-> 室内暖灯工坊混响平滑切换
  const zpg = createZonePortalGraph();
  zpg.addZone({ id: 'outdoor', type: ZONE_TYPES.EXTERIOR });
  zpg.addZone({
    id: 'indoor_workshop_a',
    type: ZONE_TYPES.INTERIOR,
    bounds: { minX: -10, minY: -2, minZ: -10, maxX: 10, maxY: 6, maxZ: 10 },
    priority: 10,
  });
  const reverb = createAmbientReverbZoneAdapter({ zonePortalGraph: zpg, blendSpeedPerSec: 10 });
  const outRev = reverb.update([50, 1, 50], 0.2);
  assert.equal(outRev.targetPresetId, 'outdoor_wasteland');
  let inRev = outRev;
  for (let i = 0; i < 6; i += 1) inRev = reverb.update([0, 1, 0], 0.1);
  assert.equal(inRev.targetPresetId, 'indoor_workshop');
  assert.ok(inRev.wetGain > 0.38 && inRev.lowpassHz < 7000);

  // 切场/菜单 Ducking 总线快照栈：压栈压低音乐/环境音，弹栈完整恢复
  const preMusic = mixer.getBusGain(AUDIO_BUS_IDS.MUSIC);
  mixer.pushBusSnapshot('pause_menu', { music: 0.25, ambient: 0.3 }, 0);
  assert.ok(mixer.getBusGain(AUDIO_BUS_IDS.MUSIC) < preMusic * 0.3);
  mixer.popBusSnapshot('pause_menu', 0);
  assert.equal(mixer.getBusGain(AUDIO_BUS_IDS.MUSIC), preMusic);

  engine.dispose();
});

test('StageR3C-3: network/ 零 GC 二进制增量快照 + 延迟插值 + 预测回滚 + AOI 裁切 + 4 人小队与平行世界 QMRT 路由', () => {
  const codec = createBinarySnapshotCodec({ maxEntities: 64 });
  const raw1 = codec.encodeSnapshot({
    seq: 1,
    serverTimeMs: 1000,
    entities: [
      { netId: 101, x: 0, y: 0, z: 0, vx: 4, vz: 0, yaw: 0.5, hp: 100, flags: 1 },
      { netId: 102, x: 10, y: 0, z: 5, vx: 0, vz: 0, yaw: 1.0, hp: 80, flags: 2 },
    ],
    deltaOnly: true,
  });
  const dec1 = codec.decodeSnapshot(raw1);
  assert.equal(dec1.entityCount, 2);
  assert.equal(dec1.entities[0].netId, 101);

  // 第 2 帧仅 101 移动，102 静止 -> 增量编码仅发 1 个脏实体
  const raw2 = codec.encodeSnapshot({
    seq: 2,
    serverTimeMs: 1100,
    entities: [
      { netId: 101, x: 10, y: 0, z: 0, vx: 4, vz: 0, yaw: 0.5, hp: 100, flags: 1 },
      { netId: 102, x: 10, y: 0, z: 5, vx: 0, vz: 0, yaw: 1.0, hp: 80, flags: 2 },
    ],
    deltaOnly: true,
  });
  const dec2 = codec.decodeSnapshot(raw2);
  assert.equal(dec2.entityCount, 1);

  // 延迟缓冲插值（renderDelayMs=100）：客户端时刻 1150ms 对应服务器时刻 1050ms -> 101 恰在 x=5.0
  const interp = createNetSnapshotInterpolator({ renderDelayMs: 100 });
  interp.pushServerSnapshot(dec1);
  interp.pushServerSnapshot(dec2);
  const mid = interp.sampleInterpolatedWorld(1150);
  const e101 = mid.find((e) => e.netId === 101);
  assert.ok(Math.abs(e101.x - 5.0) < 0.05, `插值中点应接近 5.0，实际 ${e101.x}`);

  // 客户端输入预测 + 权威回滚对账（服务器阻挡导致偏差 -> 必须纠偏并重放未确认输入）
  interp.setLocalPredictedState({ x: 0, y: 0, z: 0, yaw: 0 });
  interp.recordPredictedInput({ seq: 1, dt: 0.1, moveX: 1, moveZ: 0, speed: 10 }); // x=1.0
  interp.recordPredictedInput({ seq: 2, dt: 0.1, moveX: 1, moveZ: 0, speed: 10 }); // x=2.0
  const rec = interp.reconcileAuthoritativeState({ lastAckedSeq: 1, x: 0.4, y: 0, z: 0, yaw: 0 });
  assert.equal(rec.corrected, true);
  assert.equal(rec.pendingInputCount, 1);
  assert.ok(Math.abs(rec.state.x - 1.4) < 0.001, `回滚重放后应为 0.4 + 1.0 = 1.4，实际 ${rec.state.x}`);

  // AOI 空间裁切 + 4 人小队上限 + 命名平行世界 QMRT 相位隔离 + ±100m 漂移不变性
  const router = createAoiAndParallelWorldRouter({ nearRadiusMeters: 35, midRadiusMeters: 100, maxSquadSize: 4, qmrtPhaseTolerance: 0.2 });
  assert.equal(router.joinWorld({ peerId: 'p1', worldName: 'Steelbone', qmrtPhase: 0.0, squadId: 'sq1', x: 0, z: 0 }).joined, true);
  assert.equal(router.joinWorld({ peerId: 'p2', worldName: 'steelbone', qmrtPhase: 0.1, squadId: 'sq1', x: 10, z: 0 }).joined, true);
  assert.equal(router.joinWorld({ peerId: 'p3', worldName: 'steelbone', qmrtPhase: 0.0, squadId: 'sq1', x: 20, z: 0 }).joined, true);
  assert.equal(router.joinWorld({ peerId: 'p4', worldName: 'steelbone', qmrtPhase: 0.0, squadId: 'sq1', x: 25, z: 0 }).joined, true);
  assert.equal(router.joinWorld({ peerId: 'p5', worldName: 'steelbone', qmrtPhase: 0.0, squadId: 'sq1', x: 30, z: 0 }).joined, false, '4 人小队第 5 人应被拦截');
  assert.equal(router.joinWorld({ peerId: 'p_other_phase', worldName: 'steelbone', qmrtPhase: 0.9, x: 5, z: 0 }).joined, true);

  assert.deepEqual(router.resolveRoutedPeers('p1'), ['p2', 'p3', 'p4']);

  router.upsertWorldEntity({ netId: 1, worldName: 'steelbone', qmrtPhase: 0.0, x: 12, z: 0 }); // near
  router.upsertWorldEntity({ netId: 2, worldName: 'steelbone', qmrtPhase: 0.0, x: 70, z: 0 }); // mid
  router.upsertWorldEntity({ netId: 3, worldName: 'steelbone', qmrtPhase: 0.0, x: 180, z: 0 }); // culled by AOI
  router.upsertWorldEntity({ netId: 4, worldName: 'steelbone', qmrtPhase: 0.9, x: 8, z: 0 }); // culled by QMRT phase

  const aoi1 = router.filterEntitiesForPeer('p1');
  assert.equal(aoi1.visibleEntities.length, 2);
  assert.equal(aoi1.nearCount, 1);
  assert.equal(aoi1.midCount, 1);
  assert.equal(aoi1.culledCount, 2);

  // ±100m 三连漂移后 AOI 裁切结果严格一致
  router.applyOriginShift(100, 0, -100);
  router.applyOriginShift(-100, 0, 100);
  router.applyOriginShift(100, 0, 100);
  const aoi2 = router.filterEntitiesForPeer('p1');
  assert.deepEqual(
    aoi2.visibleEntities.map((e) => e.netId),
    aoi1.visibleEntities.map((e) => e.netId)
  );
  router.dispose();
});

test('StageR3C-4: input/ 多手柄热切 + last-input-wins [E]/(A)/触屏广播 + 望远镜死区 + blur 全键归零 + Action Map', () => {
  const bus = createEngineEventBus();
  const deviceEvents = [];
  bus.on(INPUT_DEVICE_CHANGED_EVENT, (payload) => deviceEvents.push(payload));

  const mgr = createInputManager({ eventBus: bus, targetWindow: null, targetDocument: null, opticsDeadzone: 0.18 });
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.KEYBOARD);
  assert.equal(mgr.getActivePrompts().interact, '[E]');

  // 1) SteamDeck + 外接手柄热插拔并推杆触发 last-input-wins -> 广播 (A)
  mgr.handleGamepadConnected({ index: 0, id: 'Valve Steam Deck Controller' });
  mgr.handleGamepadConnected({ index: 1, id: 'Xbox Wireless Controller' });
  const gpCmd = mgr.poll(1, {
    gamepadsOverride: [
      { index: 0, connected: true, axes: [0.02, 0.01, 0.05, 0.05], buttons: [] }, // 死区内静默
      { index: 1, connected: true, axes: [0.85, 0, 0.6, 0], buttons: [{ pressed: true, value: 1 }] },
    ],
    opticsMode: true,
  });
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.GAMEPAD);
  assert.equal(deviceEvents.length, 1);
  assert.equal(deviceEvents[0].prompts.interact, '(A)');
  assert.ok((gpCmd.actionBits & ACTION_BITS.INTERACT_CLIMB) !== 0);

  // 2) 移动端触屏虚拟摇杆激活 -> 广播触屏提示
  mgr.setTouchVirtualStick(0.7, -0.5);
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.TOUCH);
  assert.equal(deviceEvents[1].prompts.interact, '点击交互');

  // 3) 望远镜径向死区：模长 <= 0.18 严格归零，超出则平滑响应
  const dead = applyRadialDeadzone(0.10, 0.12, { deadzone: 0.18, curvePower: 1.8 });
  assert.equal(dead.inDeadzone, true);
  assert.equal(dead.x, 0);
  assert.equal(dead.y, 0);
  const live = applyRadialDeadzone(0.7, 0.0, { deadzone: 0.18, curvePower: 1.8 });
  assert.equal(live.inDeadzone, false);
  assert.ok(live.x > 0.3 && live.x < 0.7);

  // 4) 键盘重映射 + blur 失焦全键归零防卡键
  mgr.rebindKeyAction('KeyG', ACTION_BITS.OPTICS_TOGGLE);
  mgr.handleKeyDown('KeyW');
  mgr.handleKeyDown('KeyG');
  const beforeBlur = mgr.poll(2);
  assert.equal(beforeBlur.moveZ, -1);
  assert.ok((beforeBlur.actionBits & ACTION_BITS.OPTICS_TOGGLE) !== 0);

  mgr.resetAllInputs('blur');
  const afterBlur = mgr.poll(3);
  assert.equal(afterBlur.moveX, 0);
  assert.equal(afterBlur.moveZ, 0);
  assert.equal(afterBlur.actionBits, 0);
  assert.equal(mgr.getDiagnostics().blurResetCount, 1);

  mgr.dispose();
});

test('StageR3C-5: ui/ 390×844 安全区保底 >=50% 3D 视区 + 头顶 npc_quest/combat_unit 双模互斥 + DRS 0.75x CSS 零偏移', () => {
  // 1) 390×844 竖屏（含 iOS 刘海 top=47, 底部安全条 bottom=34）即使请求超大上下 HUD，仍严格保证中部 >= 50% 3D 战场与 0px 溢出
  const layout = computeSafeAreaLayout({
    viewportWidth: 390,
    viewportHeight: 844,
    safeInsets: { top: 47, bottom: 34, left: 0, right: 0 },
    requestedTopBarHeightPx: 140,
    requestedBottomDeckHeightPx: 320,
    prefersReducedMotion: true,
  });
  assert.equal(layout.isPortrait, true);
  assert.ok(layout.centerViewportRatio >= PORTRAIT_MIN_CENTER_3D_RATIO, `中部 3D 视区应 >= 50%，实际 ${layout.centerViewportRatio}`);
  assert.equal(layout.meetsMin3dGuarantee, true);
  assert.equal(layout.hasOverlap, false);
  assert.equal(layout.horizontalOverflowPx, 0);
  assert.equal(layout.verticalOverflowPx, 0);
  assert.equal(layout.transitionDurationMs, 0);

  const adapter = createSafeAreaLayoutAdapter({
    targetWindow: null,
    targetDocument: null,
    safeInsetsOverride: { top: 47, bottom: 34, left: 0, right: 0 },
    reducedMotionOverride: true,
  });
  const adLayout = adapter.compute({ viewportWidth: 390, viewportHeight: 844 });
  assert.ok(adLayout.centerViewportRatio >= 0.5);
  assert.equal(adapter.getDiagnostics().runtimeDomAllocations, 0);

  // 2) 世界空间头顶标牌双模互斥 + 近距最大尺寸钳制 + DRS 0.75x 下 CSS 逻辑视口 0.00px 偏移
  const identityVp = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  const anchors = [
    {
      id: 'npc_chen',
      mode: worldOverheadUi.OVERHEAD_MODES.NPC_QUEST,
      name: '陈姐',
      questState: worldOverheadUi.QUEST_MARKER_STATES.AVAILABLE,
      isActiveTurn: true, // 故意传入战斗字段，验证互斥屏蔽
      hpRatio: 0.5,
      worldPos: { x: -0.35, y: 0, z: 0.2 },
      headHeightMeters: 0.2,
    },
    {
      id: 'mech_enemy_1',
      mode: worldOverheadUi.OVERHEAD_MODES.COMBAT_UNIT,
      name: '重装掠夺者',
      questState: worldOverheadUi.QUEST_MARKER_STATES.TURNIN, // 故意传入 NPC 字段，验证互斥屏蔽
      isActiveTurn: true,
      hpRatio: 0.62,
      enRatio: 0.45,
      htRatio: 0.88, // >= 80% 过热脉动
      isEnemy: true,
      worldPos: { x: 0.35, y: 0, z: 0.2 },
      headHeightMeters: 0.2,
    },
  ];

  // 全分辨率 1.0x 与 DRS 0.75x（内部 RT 缩小至 960×600 但 CSS 逻辑视口仍为 1280×800）投影结果必须严格一致（0.00px 偏移）
  const layoutsFull = worldOverheadUi.resolveOverheadLayouts(anchors, {
    viewProjMatrix: identityVp,
    cameraPos: { x: 0, y: 0, z: 2.0 },
    cssViewportWidth: 1280,
    cssViewportHeight: 800,
    drsScale: 1.0,
  });
  const layoutsDrs = worldOverheadUi.resolveOverheadLayouts(anchors, {
    viewProjMatrix: identityVp,
    cameraPos: { x: 0, y: 0, z: 2.0 },
    viewportWidth: 960, // 模拟内部缩小 RT
    viewportHeight: 600,
    cssViewportWidth: 1280, // 强绑定 CSS 逻辑视口
    cssViewportHeight: 800,
    drsScale: 0.75,
  });

  assert.equal(layoutsFull.length, 2);
  assert.equal(layoutsDrs.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.equal(layoutsDrs[i].screenX, layoutsFull[i].screenX, 'DRS 0.75x 下头顶标牌 X 必须 0.00px 偏移');
    assert.equal(layoutsDrs[i].screenY, layoutsFull[i].screenY, 'DRS 0.75x 下头顶标牌 Y 必须 0.00px 偏移');
    assert.equal(layoutsDrs[i].viewportSpace, 'css_logical');
    assert.equal(layoutsDrs[i].renderPassOrder, 'POST_RENDER_PASS_10');
    assert.ok(layoutsDrs[i].projectedScale <= worldOverheadUi.DEFAULT_MAX_NEAR_PROJECTION_SCALE);
  }

  const npc = layoutsDrs.find((x) => x.id === 'npc_chen');
  const mech = layoutsDrs.find((x) => x.id === 'mech_enemy_1');
  assert.equal(npc.questMarker.symbol, '?');
  assert.equal(npc.bars, null, 'npc_quest 模式严禁附带战斗血条');
  assert.equal(npc.isActiveTurn, false, 'npc_quest 模式严禁附带行动箭头');

  assert.equal(mech.questMarker, null, 'combat_unit 模式严禁附带任务 ?/!');
  assert.equal(mech.isActiveTurn, true);
  assert.equal(mech.bars.isOverheated, true);
});

test('StageR3C-6: 跨仓只读调用 WebBundlePackager + ReleaseBundleAuditor 实证四域保留且 editor/ft-editor 严格 0 KB 剥离', async () => {
  const { packageReleaseWebBundle } = await import('../../FTCommonTools/cross-platform-shell/WebBundlePackager.js');
  const { auditReleaseBundle } = await import('../../FTCommonTools/qa-automation-toolkit/ReleaseBundleAuditor.js');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stage-r3c-strip-'));
  try {
    const srcRoot = path.join(tmpRoot, 'game');
    const outRoot = path.join(tmpRoot, 'dist');
    for (const dir of [
      ['FTEngine', 'audio'],
      ['FTEngine', 'network'],
      ['FTEngine', 'input'],
      ['FTEngine', 'ui'],
      ['FTEngine', 'editor'],
      ['FTEngine', 'ft-editor'],
    ]) {
      fs.mkdirSync(path.join(srcRoot, ...dir), { recursive: true });
    }
    fs.writeFileSync(path.join(srcRoot, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'audio', 'SpatialAudioEngine.js'), 'export const AUDIO_OK = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'network', 'NetSnapshotInterpolator.js'), 'export const NET_OK = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'input', 'InputManager.js'), 'export const INPUT_OK = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ui', 'SafeAreaLayoutAdapter.js'), 'export const UI_OK = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js'), 'export const DEV = 1;\n');
    fs.writeFileSync(path.join(srcRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js'), "export * from '../editor/FtEditorWorkbench.js';\n");

    await packageReleaseWebBundle({
      projectRootDirectory: srcRoot,
      outputDirectory: outRoot,
      shellConfig: {
        projectId: 'stage-r3c-release',
        productName: 'FTEngine Stage R3C',
        appIdentifier: 'com.feitu.stager3c',
        version: '0.1.4.0',
        semverVersion: '0.1.4',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    const audit = auditReleaseBundle({ bundleDirectory: outRoot, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'audio', 'SpatialAudioEngine.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'network', 'NetSnapshotInterpolator.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'input', 'InputManager.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ui', 'SafeAreaLayoutAdapter.js')), true);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'editor', 'FtEditorWorkbench.js')), false);
    assert.equal(fs.existsSync(path.join(outRoot, 'FTEngine', 'ft-editor', 'FtEditorWorkbench.js')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

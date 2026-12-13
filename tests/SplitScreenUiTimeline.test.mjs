import test from 'node:test';
import assert from 'node:assert/strict';

import { createOpticsSpotterRig } from '../animation/traversal-optics-kit/OpticsSpotterRig.js';
import {
  SPLIT_SCREEN_MODES,
  TIMELINE_STATES,
  TIMELINE_TRACK_TYPES,
  UI_LAYERS,
  UI_NAV_ACTIONS,
  computeSplitScreenViewports,
  createActionTimeline,
  createActionTimelinePlayer,
  createLayeredUiFocusStack,
  createSplitScreenViewportManager,
} from '../ui/splitscreen-ui-timeline/index.js';

test('SplitScreenViewportManager: 1P↔2P 切换、奇偶分辨率零缝隙零越界、OpticsSpotterRig 同步与 Three 双视口渲染', () => {
  // 1. 奇数宽/高横屏左右 50% 分屏：严格零像素缝隙、零越界
  const oddHoriz = computeSplitScreenViewports({
    canvasWidth: 1281,
    canvasHeight: 721,
    mode: SPLIT_SCREEN_MODES.AUTO,
    playerCount: 2,
    dividerGapPx: 0,
  });
  assert.equal(oddHoriz.effectiveMode, SPLIT_SCREEN_MODES.HORIZONTAL);
  assert.equal(oddHoriz.viewports.length, 2);
  const [hP1, hP2] = oddHoriz.viewports;
  assert.equal(hP1.x, 0);
  assert.equal(hP1.width + hP2.width, 1281);
  assert.equal(hP2.x, hP1.width);
  assert.equal(hP2.x + hP2.width, 1281);
  assert.equal(hP1.height, 721);
  assert.equal(hP2.height, 721);
  assert.ok(Math.abs(hP1.aspect - hP1.width / 721) < 1e-6);

  // 2. 竖屏/窄屏 AUTO 自动切换上下 50% 分屏（WebGL 左下原点：p1 上半屏, p2 下半屏）
  const oddVert = computeSplitScreenViewports({
    canvasWidth: 720,
    canvasHeight: 1081,
    mode: SPLIT_SCREEN_MODES.AUTO,
    playerCount: 2,
    dividerGapPx: 0,
  });
  assert.equal(oddVert.effectiveMode, SPLIT_SCREEN_MODES.VERTICAL);
  const [vP1, vP2] = oddVert.viewports;
  assert.equal(vP2.y, 0);
  assert.equal(vP1.y, vP2.height);
  assert.equal(vP1.height + vP2.height, 1081);
  assert.equal(vP1.y + vP1.height, 1081);

  // 3. 动态 1P↔2P 切屏 + 相机 aspect/updateProjectionMatrix 自动同步 + OpticsSpotterRig 裁剪对接
  const mgr = createSplitScreenViewportManager({ canvasWidth: 1280, canvasHeight: 720, playerCount: 1 });
  assert.equal(mgr.getLayout().effectiveMode, SPLIT_SCREEN_MODES.SINGLE);

  let cam1Updates = 0;
  let cam2Updates = 0;
  const cameras = {
    p1: { aspect: 1.0, updateProjectionMatrix: () => { cam1Updates += 1; } },
    p2: { aspect: 1.0, updateProjectionMatrix: () => { cam2Updates += 1; } },
  };
  const rigs = {
    p1: createOpticsSpotterRig(),
    p2: createOpticsSpotterRig(),
  };

  mgr.syncCameras(cameras);
  assert.ok(Math.abs(cameras.p1.aspect - 1280 / 720) < 1e-5);
  assert.equal(cam1Updates, 1);
  assert.equal(cam2Updates, 0);

  // 切换至 2P 横向分屏
  mgr.toggleTwoPlayer();
  assert.equal(mgr.getLayout().effectiveMode, SPLIT_SCREEN_MODES.HORIZONTAL);
  mgr.syncCameras(cameras);
  mgr.syncOpticsRigs(rigs);
  assert.ok(Math.abs(cameras.p1.aspect - 640 / 720) < 1e-5);
  assert.ok(Math.abs(cameras.p2.aspect - 640 / 720) < 1e-5);
  assert.equal(rigs.p1.getSnapshot().viewportBounds.x, 0);
  assert.equal(rigs.p1.getSnapshot().viewportBounds.width, 0.5);
  assert.equal(rigs.p2.getSnapshot().viewportBounds.x, 0.5);
  assert.equal(rigs.p2.getSnapshot().viewportBounds.width, 0.5);

  // 4. Three.js WebGLRenderer 双视口 Scissor 安全渲染闭环校验
  const calls = [];
  const mockRenderer = {
    autoClear: true,
    setScissorTest: (flag) => calls.push(['scissorTest', flag]),
    setViewport: (x, y, w, h) => calls.push(['viewport', x, y, w, h]),
    setScissor: (x, y, w, h) => calls.push(['scissor', x, y, w, h]),
    clear: () => calls.push(['clear']),
    clearDepth: () => calls.push(['clearDepth']),
    render: (scene, cam) => calls.push(['render', scene.name, cam === cameras.p1 ? 'p1' : 'p2']),
  };
  const renderRes = mgr.renderWithThreeRenderer(mockRenderer, { name: 'wasteland' }, cameras);
  assert.equal(renderRes.renderedCount, 2);
  assert.deepEqual(
    calls.filter((c) => c[0] === 'render'),
    [
      ['render', 'wasteland', 'p1'],
      ['render', 'wasteland', 'p2'],
    ]
  );
  // 渲染完毕必须关闭 scissorTest 并复原全屏视口
  assert.deepEqual(calls[calls.length - 2], ['scissorTest', false]);
  assert.deepEqual(calls[calls.length - 1], ['viewport', 0, 0, 1280, 720]);
});

test('LayeredUiFocusStack: 模态拦截防穿透、弹出无损复焦与 1P/2P 双玩家独立槽位隔离', () => {
  const stack = createLayeredUiFocusStack();
  const receivedActions = [];

  // 底层常驻 HUD（不阻断玩法输入）
  stack.pushPanel({
    id: 'hud_main',
    layer: UI_LAYERS.HUD,
    slotId: 'global',
    focusableIds: ['quick_medkit'],
  });
  assert.equal(stack.isGameplayInputBlocked('p1'), false);
  assert.equal(stack.isGameplayInputBlocked('p2'), false);

  // P1 打开对话/任务面板并把焦点移到第 2 项
  stack.pushPanel({
    id: 'p1_dialogue',
    layer: UI_LAYERS.DIALOGUE,
    slotId: 'p1',
    focusableIds: ['opt_ask', 'opt_trade', 'opt_leave'],
    onAction: (ev) => {
      receivedActions.push(`p1_dialogue:${ev.focusedId}`);
      return true;
    },
  });
  stack.routeNavigationInput({ slotId: 'p1', action: UI_NAV_ACTIONS.DOWN });
  assert.equal(stack.getFocusedItem('p1'), 'opt_trade');
  assert.equal(stack.isGameplayInputBlocked('p1'), true);
  // P2 未开面板且未受 P1 面板影响，玩法输入仍畅通
  assert.equal(stack.isGameplayInputBlocked('p2'), false);

  // P2 独立打开制作台面板，与 P1 互不抢焦
  stack.pushPanel({
    id: 'p2_craft',
    layer: UI_LAYERS.MODAL,
    slotId: 'p2',
    focusableIds: ['craft_ammo', 'craft_armor'],
    onAction: (ev) => {
      receivedActions.push(`p2_craft:${ev.focusedId}`);
      return true;
    },
  });
  stack.routeNavigationInput({ slotId: 'p2', action: UI_NAV_ACTIONS.DOWN });
  assert.equal(stack.getFocusedItem('p2'), 'craft_armor');
  assert.equal(stack.getFocusedItem('p1'), 'opt_trade', 'P2 导航绝不能干扰 P1 焦点');

  // 在 P1 对话之上压入高优确认模态框 -> 拦截下层输入防穿透
  stack.pushPanel({
    id: 'p1_confirm_modal',
    layer: UI_LAYERS.MODAL,
    slotId: 'p1',
    focusableIds: ['btn_yes', 'btn_no'],
    onAction: (ev) => {
      receivedActions.push(`p1_modal:${ev.focusedId}`);
      return true;
    },
  });
  const confirmModalRes = stack.routeNavigationInput({ slotId: 'p1', action: UI_NAV_ACTIONS.CONFIRM });
  assert.equal(confirmModalRes.targetPanelId, 'p1_confirm_modal');
  assert.equal(confirmModalRes.blockedLower, true);
  assert.deepEqual(receivedActions, ['p1_modal:btn_yes']);

  // P1 按 CANCEL 关闭模态框 -> 自动无损恢复 p1_dialogue 的 'opt_trade' 焦点
  const cancelRes = stack.routeNavigationInput({ slotId: 'p1', action: UI_NAV_ACTIONS.CANCEL });
  assert.equal(cancelRes.restoredPanelId, 'p1_dialogue');
  assert.equal(cancelRes.focusedId, 'opt_trade');
  assert.equal(stack.getFocusedItem('p1'), 'opt_trade');

  // 压入全局 PAUSE 暂停层 -> 同时接管并阻塞 P1 与 P2，退出后各自恢复
  stack.pushPanel({
    id: 'global_pause',
    layer: UI_LAYERS.PAUSE,
    slotId: 'global',
    focusableIds: ['resume', 'settings', 'quit'],
  });
  assert.equal(stack.getActivePanel('p1').id, 'global_pause');
  assert.equal(stack.getActivePanel('p2').id, 'global_pause');
  stack.popPanel('global_pause');
  assert.equal(stack.getActivePanel('p1').id, 'p1_dialogue');
  assert.equal(stack.getActivePanel('p2').id, 'p2_craft');
  assert.equal(stack.getFocusedItem('p1'), 'opt_trade');
  assert.equal(stack.getFocusedItem('p2'), 'craft_armor');
});

test('ActionTimeline: 判定窗确定性触发、顿帧 hitstop、倍速/回溯 seek 与 cancelWindow 连招取消', () => {
  const eventLog = [];
  const slashClip = {
    id: 'souls_heavy_slash',
    fps: 60,
    durationSeconds: 0.8,
    tracks: [
      { id: 'startup', type: TIMELINE_TRACK_TYPES.STARTUP, startTime: 0.0, endTime: 0.2 },
      { id: 'hitbox', type: TIMELINE_TRACK_TYPES.ACTIVE_HITBOX, startTime: 0.2, endTime: 0.36, payload: { damage: 65 } },
      { id: 'vfx_arc', type: TIMELINE_TRACK_TYPES.VFX_EVENT, startTime: 0.22, payload: { vfx: 'steel_arc' } },
      { id: 'sfx_whoosh', type: TIMELINE_TRACK_TYPES.SFX_EVENT, startTime: 0.18, payload: { sfx: 'blade_whoosh' } },
      { id: 'recovery', type: TIMELINE_TRACK_TYPES.RECOVERY, startTime: 0.36, endTime: 0.8 },
      { id: 'cancel_roll', type: TIMELINE_TRACK_TYPES.CANCEL_WINDOW, startTime: 0.52, endTime: 0.8 },
    ],
  };

  const tl = createActionTimeline(slashClip, {
    onWindowEnter: (tr) => eventLog.push(`enter:${tr.id}`),
    onWindowExit: (tr) => eventLog.push(`exit:${tr.id}`),
    onEvent: (tr) => eventLog.push(`event:${tr.id}`),
  });

  const s0 = tl.play();
  assert.equal(s0.state, TIMELINE_STATES.PLAYING);
  assert.equal(tl.isTrackActive(TIMELINE_TRACK_TYPES.STARTUP), true);
  assert.equal(s0.isHitboxActive, false);

  // 推进 0.25s 进入 activeHitbox，并精确触发 sfx_whoosh(0.18) 与 vfx_arc(0.22)
  const s1 = tl.step(0.25);
  assert.equal(s1.isHitboxActive, true);
  assert.equal(s1.isCancelable, false);
  assert.deepEqual(
    s1.triggeredEvents.map((e) => e.id),
    ['vfx_arc', 'sfx_whoosh']
  );

  // 命中触发 0.10s 顿帧 hitstop：前 0.06s 严格冻结在 0.25s，再推进 0.08s 则消费剩余 0.04s 顿帧并前进 0.04s 至 0.29s
  tl.triggerHitstop(0.1);
  const frozen = tl.step(0.06);
  assert.equal(frozen.timeSeconds, 0.25);
  assert.ok(Math.abs(frozen.hitstopRemainingSeconds - 0.04) < 1e-6);

  const resumed = tl.step(0.08);
  assert.ok(Math.abs(resumed.timeSeconds - 0.29) < 1e-6);
  assert.equal(resumed.hitstopRemainingSeconds, 0);
  assert.equal(resumed.isHitboxActive, true);

  // 精准回溯 seek 到 0.10s，验证 vfx_arc 可再次确定性触发
  const rewound = tl.seek(0.1);
  assert.equal(rewound.isHitboxActive, false);
  const replay = tl.step(0.15);
  assert.equal(replay.isHitboxActive, true);
  assert.ok(replay.triggeredEvents.some((e) => e.id === 'vfx_arc'));

  // 播放器 cancelWindow 门控校验：前摇/命中期禁止取消，进入 0.52s cancelWindow 后立即允许无缝切翻滚无敌帧
  const player = createActionTimelinePlayer({
    slash: slashClip,
    roll: {
      id: 'roll',
      durationSeconds: 0.5,
      tracks: [{ id: 'roll_iframe', type: TIMELINE_TRACK_TYPES.IFRAME, startTime: 0.0, endTime: 0.28 }],
    },
  });
  assert.equal(player.playClip('slash').started, true);
  player.step(0.3);
  assert.equal(player.playClip('roll').started, false);
  assert.equal(player.playClip('roll').reason, 'not_in_cancel_window');

  // 推进至 0.55s（处于 cancelWindow）后成功取消并立即激活翻滚无敌帧
  player.step(0.25);
  const rollStart = player.playClip('roll');
  assert.equal(rollStart.started, true);
  assert.equal(rollStart.snapshot.isInvulnerable, true);
});

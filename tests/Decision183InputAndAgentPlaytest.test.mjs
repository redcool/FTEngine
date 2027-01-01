// Decision183InputAndAgentPlaytest.test.mjs — 决策 #183 Wave 1B AI Agent 试玩输入驱动 + 确定性录制回放 + 250ms 混合设备防抖 + 无障碍灵敏度 + MCP 试玩桥单测（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACTION_BITS, INPUT_SOURCE_TYPES, createEngineEventBus } from '../core/index.js';
import {
  INPUT_DEVICE_CHANGED_EVENT,
  INPUT_DEVICE_TYPES,
  FT_AGENT_PLAYTEST_RECORDING_SCHEMA,
  FT_AGENT_PLAYTEST_STATE_SCHEMA,
  createFtAgentPlaytestInputProvider,
  createInputManager,
} from '../input/index.js';
import { createFtEngineMcpBridgeHub } from '../mcp/FtEngineMcpBridgeHub.js';
import { createFtEngineMcpServer } from '../mcp/FtEngineMcpServer.js';
import { createFtAgentPlaytestMcpExecutor, FT_AGENT_PLAYTEST_MCP_TOOL_NAMES } from '../mcp/FtAgentPlaytestMcpTools.js';
import { normalizeMcpToolName } from '../mcp/FtEngineMcpToolsSpec.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D183-1: FtAgentPlaytestInputProvider 高层语义操控、声明式脚本队列与 100% 确定性录制->回放一致', () => {
  const agent = createFtAgentPlaytestInputProvider({ id: 'qa_bot_1', slotId: 'player_0' });
  let scriptDoneCalls = 0;
  const scripted = createFtAgentPlaytestInputProvider({ onScriptComplete: () => { scriptDoneCalls += 1; } });

  // 1) 高层语义 API：moveToward 到点自动停、lookAt 输出标准偏航/俯仰、pressAction 单帧脉冲自动清空
  const mv1 = agent.moveToward([0, 0, 0], [3, 0, -4], 0.3);
  assert.equal(mv1.arrived, false);
  assert.ok(Math.abs(mv1.moveX - 0.6) < 1e-3 && Math.abs(mv1.moveZ + 0.8) < 1e-3);
  const mvArr = agent.moveToward([2.9, 0, -3.9], [3, 0, -4], 0.3);
  assert.equal(mvArr.arrived, true);
  assert.equal(mvArr.moveX, 0);

  const look = agent.lookAt([0, 1.6, 0], [10, 3.6, -10]);
  assert.ok(look.aimYawRadians > 0.7 && look.aimYawRadians < 0.85);
  assert.ok(look.aimPitchRadians > 0.1 && look.aimPitchRadians < 0.25);

  agent.pressAction('PrimaryAttack');
  const f1 = agent.sample({ tick: 1, dtSec: 1 / 60 });
  const f2 = agent.sample({ tick: 2, dtSec: 1 / 60 });
  assert.equal(f1.sourceType, INPUT_SOURCE_TYPES.AGENT_PLAYTEST);
  assert.ok((f1.actionBits & ACTION_BITS.ATTACK_LIGHT) !== 0);
  assert.equal(f2.actionBits & ACTION_BITS.ATTACK_LIGHT, 0, 'pressAction 脉冲须在下一帧自动清空');

  // 2) 声明式 JSON 脚本队列 + 确定性录制 -> 导出 JSON -> 回放逐帧 100% 严格一致
  scripted.startRecording({ scenario: 'patrol_and_strike' });
  const added = scripted.enqueueScript([
    { type: 'moveToward', to: [1.2, 0, 0], stopRadius: 0.2 },
    { type: 'lookAt', to: [5, 1.6, -5], ms: 20 },
    { type: 'holdAction', action: 'Sprint', ms: 60 },
    { type: 'pressAction', action: 'PrimaryAttack' },
  ]);
  assert.equal(added, 4);

  const pos = [0, 0, 0];
  const recordedCmds = [];
  for (let tick = 1; tick <= 24; tick += 1) {
    const cmd = scripted.sample({ tick, dtSec: 1 / 60, observation: { position: pos, cameraPos: [pos[0], 1.6, pos[2]] } });
    pos[0] += cmd.moveX * 6.0 * (1 / 60);
    pos[2] += cmd.moveZ * 6.0 * (1 / 60);
    recordedCmds.push(cmd);
  }
  assert.equal(scriptDoneCalls, 1, '声明式 4 步脚本须全部执行完毕并触发完成回调');
  assert.ok(pos[0] >= 1.0, `moveToward 应将角色推进至目标附近，实测 x=${pos[0].toFixed(2)}`);

  const stopped = scripted.stopRecording();
  assert.equal(stopped.frameCount, 24);
  const recJson = scripted.exportRecordingJson();
  assert.equal(JSON.parse(recJson).schemaVersion, FT_AGENT_PLAYTEST_RECORDING_SCHEMA);

  // 用全新实例回放：24 帧 moveX/moveZ/aimYaw/aimPitch/actionBits 必须 100% 逐帧一致
  const replayer = createFtAgentPlaytestInputProvider({ id: 'qa_replay' });
  assert.equal(replayer.startReplay(recJson), true);
  for (let i = 0; i < recordedCmds.length; i += 1) {
    const rCmd = replayer.sample({ tick: i + 1, dtSec: 1 / 60 });
    assert.equal(rCmd.moveX, recordedCmds[i].moveX, `第 ${i + 1} 帧 moveX 须与录制严格一致`);
    assert.equal(rCmd.moveZ, recordedCmds[i].moveZ, `第 ${i + 1} 帧 moveZ 须与录制严格一致`);
    assert.ok(Math.abs(rCmd.aimYawRadians - recordedCmds[i].aimYawRadians) < 1e-4);
    assert.ok(Math.abs(rCmd.aimPitchRadians - recordedCmds[i].aimPitchRadians) < 1e-4);
    assert.equal(rCmd.actionBits, recordedCmds[i].actionBits, `第 ${i + 1} 帧 actionBits 须与录制严格一致`);
  }
  agent.dispose(); scripted.dispose(); replayer.dispose();
});

test('D183-2: 人类按键零延迟接管 + InputManager 250ms 混合设备提示防抖 + 无障碍 InvertY/ADS/Toggle 档案', () => {
  let fakeNowMs = 1000;
  const bus = createEngineEventBus();
  const switches = [];
  bus.on(INPUT_DEVICE_CHANGED_EVENT, (ev) => switches.push(ev));

  let takeoverCount = 0;
  const agent = createFtAgentPlaytestInputProvider({ yieldOnHumanInput: true, onHumanTakeover: () => { takeoverCount += 1; } });
  const mgr = createInputManager({
    eventBus: bus, targetWindow: null, targetDocument: null,
    deviceSwitchDebounceMs: 250, nowMs: () => fakeNowMs,
    accessibilityProfile: { invertY: true, adsSensitivityMultiplier: 0.5, sprintMode: 'toggle' },
    agentPlaytestProvider: agent,
  });

  // 1) Agent 持球冲刺中 -> 人类按 KeyE 立即零延迟让权，清空 Agent 残余动作位绝不卡键
  agent.holdAction('Sprint', 1000);
  agent.setMoveAxis(0, -1);
  const cmdAgent = mgr.poll(1, { dtSec: 1 / 60 });
  assert.equal(cmdAgent.sourceType, INPUT_SOURCE_TYPES.AGENT_PLAYTEST);
  assert.ok((cmdAgent.actionBits & ACTION_BITS.SPRINT) !== 0);

  mgr.handleKeyDown('KeyE');
  assert.equal(agent.isYieldedToHuman(), true, '人类按键必须零延迟触发 Agent 让权');
  assert.equal(takeoverCount, 1);
  const cmdHuman = mgr.poll(2, { dtSec: 1 / 60 });
  assert.equal(cmdHuman.sourceType, INPUT_SOURCE_TYPES.MANUAL_KEYBOARD_MOUSE);
  assert.equal(cmdHuman.actionBits & ACTION_BITS.SPRINT, 0, '让权后严禁残留 Agent 冲刺位卡键');
  assert.ok((cmdHuman.actionBits & ACTION_BITS.INTERACT_CLIMB) !== 0);
  mgr.handleKeyUp('KeyE');

  // 2) 250ms 混合设备提示防抖（键鼠 <-> 手柄混用不乱闪）
  const activePad = { index: 0, connected: true, axes: [0.8, 0, 0, 0], buttons: [] };
  mgr.poll(3, { gamepadsOverride: [activePad] }); // 首次切换 -> gamepad (t=1000ms)
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.GAMEPAD);
  assert.equal(switches.length, 1);

  fakeNowMs = 1090; // +90ms < 250ms：鼠标轻碰被防抖拦截，不闪烁图标
  mgr.handlePointerMove(15, 0, 'mouse');
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.GAMEPAD);
  assert.equal(switches.length, 1);
  assert.equal(mgr.getDiagnostics().debounce.debouncedDropCount, 1);

  fakeNowMs = 1280; // +280ms >= 250ms：超过防抖窗允许平滑切换回 keyboard
  mgr.handleKeyDown('KeyW');
  assert.equal(mgr.getActiveDevice(), INPUT_DEVICE_TYPES.KEYBOARD);
  assert.equal(switches.length, 2);
  mgr.handleKeyUp('KeyW');

  // 3) 无障碍档案：Invert Y 反向 + ADS 开镜灵敏度减半 + Toggle 冲刺松键保持锁存、再按关闭
  mgr.handlePointerMove(0, 40, 'mouse');
  mgr.poll(4, { opticsMode: true });
  assert.ok(mgr.getDiagnostics().lastOpticsLook.y < 0, 'invertY=true 时正向鼠标 Y 增量须输出负向俯仰');

  mgr.handleKeyDown('ShiftLeft');
  assert.ok((mgr.poll(5).actionBits & ACTION_BITS.SPRINT) !== 0);
  mgr.handleKeyUp('ShiftLeft');
  assert.ok((mgr.poll(6).actionBits & ACTION_BITS.SPRINT) !== 0, 'sprintMode=toggle 松键后应保持冲刺锁存');
  mgr.handleKeyDown('ShiftLeft');
  assert.equal(mgr.poll(7).actionBits & ACTION_BITS.SPRINT, 0, '再次按下 Shift 应解除冲刺锁存');
  mgr.handleKeyUp('ShiftLeft');
  mgr.dispose(); agent.dispose();
});

test('D183-3: MCP 试玩工具桥（enqueue_script / get_state / toggle_record）闭环与 4 轮 +0/+0 + 行数卫生门禁', async () => {
  assert.equal(normalizeMcpToolName('agent_playtest_enqueue_script'), FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_ENQUEUE_SCRIPT);
  assert.equal(normalizeMcpToolName('agent_playtest_get_state'), FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_GET_STATE);
  assert.equal(normalizeMcpToolName('agent_playtest_toggle_record'), FT_AGENT_PLAYTEST_MCP_TOOL_NAMES.AGENT_PLAYTEST_TOGGLE_RECORD);

  const hub = createFtEngineMcpBridgeHub({ port: 0 });
  const agent = createFtAgentPlaytestInputProvider({ id: 'mcp_bot' });
  const mgr = createInputManager({ targetWindow: null, targetDocument: null, agentPlaytestProvider: agent });
  const playtestExecutor = createFtAgentPlaytestMcpExecutor({ provider: agent, inputManager: mgr });
  const server = createFtEngineMcpServer({ bridgeHub: hub, playtestExecutor });

  // 通过标准 MCP tools/call 驱动「开录 -> 下发脚本 -> 步进 -> 停录导出 -> 回放 -> 查询状态」闭环
  const rStart = JSON.parse((await server.executeToolCall('agent_playtest_toggle_record', { action: 'start' })).content[0].text);
  assert.equal(rStart.ok, true);
  assert.equal(rStart.recording, true);

  const rEnq = JSON.parse((await server.executeToolCall('agent_playtest_enqueue_script', {
    steps: [{ type: 'moveAxis', x: 1, z: 0, ms: 40 }, { type: 'pressAction', action: 'Interact' }],
  })).content[0].text);
  assert.equal(rEnq.ok, true);
  assert.equal(rEnq.enqueuedCount, 2);
  for (let i = 1; i <= 5; i += 1) mgr.poll(i, { dtSec: 1 / 60 });

  const rStop = JSON.parse((await server.executeToolCall('agent_playtest_toggle_record', { action: 'stop' })).content[0].text);
  assert.equal(rStop.ok, true);
  assert.equal(rStop.frameCount, 5);

  const rState = JSON.parse((await server.executeToolCall('agent_playtest_get_state', { includeRecordingJson: true })).content[0].text);
  assert.equal(rState.ok, true);
  assert.equal(rState.state.schemaVersion, FT_AGENT_PLAYTEST_STATE_SCHEMA);
  assert.ok(typeof rState.recordingJson === 'string' && rState.recordingJson.includes(FT_AGENT_PLAYTEST_RECORDING_SCHEMA));

  const badCall = await server.executeToolCall('agent_playtest_enqueue_script', { steps: [] });
  assert.equal(badCall.isError, true, '空脚本数组必须被 MCP 校验拦截');

  mgr.dispose(); agent.dispose(); await hub.close();

  // 4 轮创建/绑定/录制/销毁 +0/+0 与文件行数/卫生门禁
  for (let r = 0; r < 4; r += 1) {
    const p = createFtAgentPlaytestInputProvider({ id: `loop_${r}` });
    const m = createInputManager({ targetWindow: null, targetDocument: null, agentPlaytestProvider: p });
    p.startRecording(); p.enqueueScript([{ type: 'pressAction', action: 'Roll' }]); m.poll(1);
    m.detachAgentPlaytestProvider(); m.dispose(); p.dispose();
    assert.equal(p.getStateSnapshot().disposed, true);
    assert.equal(p.getStateSnapshot().recordedFrameCount, 0);
  }

  for (const [rel, cap, noDomThree] of [
    ['input/FtAgentPlaytestInputProvider.js', 300, true],
    ['input/InputAccessibilityAndDebounce.js', 140, true],
    ['mcp/FtAgentPlaytestMcpTools.js', 180, true],
    ['mcp/FtEngineMcpToolsSpec.js', 300, true],
    ['mcp/FtEngineMcpServer.js', 260, true],
    ['tests/Decision183InputAndAgentPlaytest.test.mjs', 240, false],
  ]) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 <=${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 禁止空 catch`);
    assert.equal(/(?:^|[^\w-])(?:[A-Za-z]:\\|file:\/\/\/[A-Za-z]:)/i.test(src), false, `${rel} 禁止盘符`);
    if (noDomThree) {
      assert.equal(/\b(document|window)\./.test(src), false, `${rel} 禁止 DOM 耦合`);
      assert.equal(/\bTHREE\./.test(src), false, `${rel} 禁止裸 THREE 耦合`);
      assert.equal(/\.innerHTML\b/.test(src), false, `${rel} 禁止 .innerHTML`);
    }
  }
});

// FtAgentPlaytestInputProvider.js — L2 一等公民 AI Agent 试玩输入驱动（高层语义操控/声明式脚本队列/人类优先让权/100% 确定性录制回放 · 0 DOM/Three · <=295L · 决策 #183）。
import { ACTION_BITS, INPUT_SOURCE_TYPES, createInputCommand } from '../core/InputActionContract.js';
import { clampScalar, sanitizeFinite } from '../core/NumericGuards.js';

export const FT_AGENT_PLAYTEST_RECORDING_SCHEMA = 'ft.input.agent-playtest-recording/v1';
export const FT_AGENT_PLAYTEST_STATE_SCHEMA = 'ft.input.agent-playtest-state/v1';

export const FT_AGENT_ACTION_MAP = Object.freeze({
  roll: ACTION_BITS.ROLL, dodge: ACTION_BITS.ROLL, jump: ACTION_BITS.ROLL,
  interact: ACTION_BITS.INTERACT_CLIMB, interact_climb: ACTION_BITS.INTERACT_CLIMB, climb: ACTION_BITS.INTERACT_CLIMB,
  fast_slide: ACTION_BITS.FAST_SLIDE, slide: ACTION_BITS.FAST_SLIDE, crouch: ACTION_BITS.FAST_SLIDE, mantle: ACTION_BITS.MANTLE,
  optics_toggle: ACTION_BITS.OPTICS_TOGGLE, optics: ACTION_BITS.OPTICS_TOGGLE, aim: ACTION_BITS.OPTICS_TOGGLE, ads: ACTION_BITS.OPTICS_TOGGLE,
  optics_zoom: ACTION_BITS.OPTICS_ZOOM, zoom: ACTION_BITS.OPTICS_ZOOM,
  spot_mark: ACTION_BITS.SPOT_MARK, mark: ACTION_BITS.SPOT_MARK, ping: ACTION_BITS.SPOT_MARK,
  attack_light: ACTION_BITS.ATTACK_LIGHT, primary_attack: ACTION_BITS.ATTACK_LIGHT, primaryattack: ACTION_BITS.ATTACK_LIGHT, attack: ACTION_BITS.ATTACK_LIGHT,
  attack_heavy: ACTION_BITS.ATTACK_HEAVY, heavy_attack: ACTION_BITS.ATTACK_HEAVY, heavyattack: ACTION_BITS.ATTACK_HEAVY,
  sprint: ACTION_BITS.SPRINT, switch_next: ACTION_BITS.SWITCH_NEXT, switchnext: ACTION_BITS.SWITCH_NEXT, switch_prev: ACTION_BITS.SWITCH_PREV, switchprev: ACTION_BITS.SWITCH_PREV,
});

const TWO_PI = Math.PI * 2;
const normKey = (raw) => String(raw || '').trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s-]+/g, '_');

/** 将语义动作名或位掩码解析为标准 ACTION_BITS 位值（未知返回 0）。 */
export function resolveAgentActionBit(actionId) {
  if (typeof actionId === 'number' && Number.isFinite(actionId)) return Math.trunc(actionId) & 0xffff;
  const k = normKey(actionId);
  return k ? (FT_AGENT_ACTION_MAP[k] || ACTION_BITS[k.toUpperCase()] || 0) : 0;
}

const decodeActionNames = (bits) => Object.entries(ACTION_BITS).filter(([, v]) => (bits & v) !== 0).map(([k]) => k);
const readVec3 = (s) => (Array.isArray(s) ? [sanitizeFinite(s[0], 0), sanitizeFinite(s[1], 0), sanitizeFinite(s[2], 0)] : (s && typeof s === 'object' ? [sanitizeFinite(s.x, 0), sanitizeFinite(s.y, 0), sanitizeFinite(s.z, 0)] : [0, 0, 0]));
const wrapYaw = (rad) => { let w = (sanitizeFinite(rad, 0) + Math.PI) % TWO_PI; if (w <= 0) w += TWO_PI; return w - Math.PI; };

/** 创建一等公民 AI Agent 试玩输入源（严守单向数据流，绝不反向持有角色或相机引用）。 */
export function createFtAgentPlaytestInputProvider({
  id = 'agent_playtest_0', slotId = 'player_0', yieldOnHumanInput = true, onHumanTakeover = null, onScriptComplete = null,
} = {}) {
  const providerId = String(id || 'agent_playtest_0'), assignedSlotId = String(slotId || 'player_0');
  let yieldHuman = Boolean(yieldOnHumanInput), yieldedToHuman = false, humanTakeoverCount = 0, lastHumanReason = '';
  let seq = 0, disposed = false, moveX = 0, moveZ = 0, aimYawRadians = 0, aimPitchRadians = 0, heldBits = 0, pulseBits = 0;
  const timedHolds = new Map(), scriptQueue = [];
  let activeStep = null, completedSteps = 0;
  let recording = false, recordedFrames = [], recordMeta = {}, replaying = false, replayFrames = [], replayIndex = 0, replayLoop = false;
  let lastCommand = createInputCommand({ sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST, slotId: assignedSlotId });

  const clearAllInputs = () => { moveX = 0; moveZ = 0; heldBits = 0; pulseBits = 0; timedHolds.clear(); };
  const finishStep = () => { activeStep = null; completedSteps += 1; if (scriptQueue.length === 0) onScriptComplete?.({ completedSteps }); };

  function setMoveAxis(x = 0, z = 0) {
    if (disposed) return { moveX: 0, moveZ: 0 };
    let mx = clampScalar(sanitizeFinite(x, 0), -1, 1), mz = clampScalar(sanitizeFinite(z, 0), -1, 1);
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    moveX = Number(mx.toFixed(4)); moveZ = Number(mz.toFixed(4));
    return { moveX, moveZ };
  }

  /** 根据当前位置与目标世界坐标计算水平移动方向，到达 stopRadius 内自动停步。 */
  function moveToward(currentPos, targetPos, stopRadius = 0.35) {
    const cur = readVec3(currentPos), tgt = readVec3(targetPos), dx = tgt[0] - cur[0], dz = tgt[2] - cur[2], dist = Math.hypot(dx, dz);
    if (dist <= Math.max(0.05, sanitizeFinite(stopRadius, 0.35)) || dist < 1e-6) { setMoveAxis(0, 0); return { arrived: true, distance: Number(dist.toFixed(4)), moveX: 0, moveZ: 0 }; }
    setMoveAxis(dx / dist, dz / dist);
    return { arrived: false, distance: Number(dist.toFixed(4)), moveX, moveZ };
  }

  /** 根据相机位置与目标世界坐标输出标准瞄准偏航/俯仰弧度（零相机引用）。 */
  function lookAt(cameraPos, targetWorldPos) {
    const cam = readVec3(cameraPos), tgt = readVec3(targetWorldPos), dx = tgt[0] - cam[0], dy = tgt[1] - cam[1], dz = tgt[2] - cam[2], horiz = Math.hypot(dx, dz);
    if (horiz < 1e-6 && Math.abs(dy) < 1e-6) return { aimYawRadians, aimPitchRadians };
    aimYawRadians = Number(wrapYaw(Math.atan2(dx, -dz)).toFixed(4));
    aimPitchRadians = Number(clampScalar(Math.atan2(dy, Math.max(1e-5, horiz)), -1.45, 1.45).toFixed(4));
    return { aimYawRadians, aimPitchRadians };
  }

  function pressAction(actionId) { const b = !disposed ? resolveAgentActionBit(actionId) : 0; if (!b) return false; pulseBits |= b; return true; }
  function holdAction(actionId, durationMs = 0) {
    const b = !disposed ? resolveAgentActionBit(actionId) : 0;
    if (!b) return false;
    heldBits |= b;
    const dur = sanitizeFinite(durationMs, 0);
    if (dur > 0) timedHolds.set(b, dur); else timedHolds.delete(b);
    return true;
  }
  function releaseAction(actionId) { const b = resolveAgentActionBit(actionId); if (!b) return false; heldBits &= ~b; pulseBits &= ~b; timedHolds.delete(b); return true; }

  /** 压入纯 JSON 声明式试玩脚本队列（同时兼容 moveAxis/setMoveAxis 与 to/target）。 */
  function enqueueScript(steps = [], { replace = false, autoResume = false } = {}) {
    if (disposed || !Array.isArray(steps)) return 0;
    if (replace) { scriptQueue.length = 0; activeStep = null; clearAllInputs(); }
    let added = 0;
    for (const raw of steps) {
      if (!raw || typeof raw !== 'object' || !raw.type) continue;
      const dest = raw.to || raw.target;
      scriptQueue.push({
        type: String(raw.type), x: sanitizeFinite(raw.x, 0), z: sanitizeFinite(raw.z, 0), to: dest ? readVec3(dest) : null,
        stopRadius: Math.max(0.05, sanitizeFinite(raw.stopRadius, 0.35)), action: raw.action ? String(raw.action) : '',
        ms: Math.max(0, sanitizeFinite(raw.ms ?? raw.durationMs, 0)), maxMs: Math.max(0, sanitizeFinite(raw.maxMs, 0)), elapsedMs: 0, started: false,
      });
      added += 1;
    }
    if (autoResume && yieldedToHuman) yieldedToHuman = false;
    return added;
  }

  /** 人类任意按键/鼠标/手柄输入立即让权，清空残余 Agent 脉冲与按住键绝不卡键抢镜。 */
  function notifyHumanInput(reason = 'human_input') {
    if (disposed || !yieldHuman) return false;
    clearAllInputs();
    if (yieldedToHuman) return false;
    yieldedToHuman = true; humanTakeoverCount += 1; lastHumanReason = String(reason || 'human_input');
    onHumanTakeover?.({ reason: lastHumanReason, humanTakeoverCount });
    return true;
  }

  function advanceScriptStep(dtMs, obs) {
    if (!activeStep && scriptQueue.length > 0) activeStep = scriptQueue.shift();
    if (!activeStep) return;
    const st = activeStep, t = st.type;
    if (t === 'pressAction') { pressAction(st.action); finishStep(); return; }
    if (t === 'releaseAction') { releaseAction(st.action); finishStep(); return; }
    if (t === 'clear') { clearAllInputs(); finishStep(); return; }
    if (t === 'holdAction') {
      if (!st.started) { st.started = true; holdAction(st.action, st.ms > 0 ? st.ms : 0); }
      st.elapsedMs += dtMs;
      if (st.ms <= 0 || st.elapsedMs >= st.ms) { if (st.ms > 0) releaseAction(st.action); finishStep(); }
      return;
    }
    if (t === 'moveAxis' || t === 'setMoveAxis') {
      setMoveAxis(st.x, st.z); st.elapsedMs += dtMs;
      if (st.ms <= 0 || st.elapsedMs >= st.ms) { setMoveAxis(0, 0); finishStep(); }
      return;
    }
    if (t === 'moveToward') {
      const res = moveToward(obs?.position || [0, 0, 0], st.to || [0, 0, 0], st.stopRadius); st.elapsedMs += dtMs;
      if (res.arrived || (st.maxMs > 0 && st.elapsedMs >= st.maxMs)) { setMoveAxis(0, 0); finishStep(); }
      return;
    }
    if (t === 'lookAt') {
      lookAt(obs?.cameraPos || obs?.position || [0, 0, 0], st.to || [0, 0, 0]); st.elapsedMs += dtMs;
      if (st.ms <= 0 || st.elapsedMs >= st.ms) finishStep();
      return;
    }
    if (t === 'wait') { st.elapsedMs += dtMs; if (st.elapsedMs >= st.ms) finishStep(); return; }
    activeStep = null;
  }

  function recordFrameInternal(cmd, dtSec) {
    if (!recording || disposed) return;
    recordedFrames.push({
      tick: cmd.tick, dtSec: Number(clampScalar(sanitizeFinite(dtSec, 1 / 60), 0, 0.25).toFixed(6)),
      moveX: cmd.moveX, moveZ: cmd.moveZ,
      aimYawRadians: Number(cmd.aimYawRadians.toFixed(5)), aimPitchRadians: Number(cmd.aimPitchRadians.toFixed(5)),
      actionBits: cmd.actionBits, sourceType: cmd.sourceType,
    });
  }

  const hasActiveOutput = () => !disposed && !yieldedToHuman && (replaying || Boolean(activeStep) || scriptQueue.length > 0 || heldBits !== 0 || pulseBits !== 0 || Math.hypot(moveX, moveZ) > 1e-4);

  /** 步进一帧并输出标准冻结 InputCommand（供 InputManager / PlayerInputComponent 直接消费）。 */
  function sample({ tick = 0, dtSec = 1 / 60, observation = null } = {}) {
    if (disposed) return createInputCommand({ seq, tick, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST, slotId: assignedSlotId });
    const safeDt = clampScalar(sanitizeFinite(dtSec, 1 / 60), 0, 0.1), dtMs = safeDt * 1000;
    seq += 1;
    if (yieldedToHuman) {
      lastCommand = createInputCommand({ seq, tick, moveX: 0, moveZ: 0, aimYawRadians, aimPitchRadians, actionBits: 0, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST, slotId: assignedSlotId });
      return lastCommand;
    }
    if (replaying && replayFrames.length > 0) {
      if (replayIndex >= replayFrames.length) { if (replayLoop) replayIndex = 0; else replaying = false; }
      if (replaying) {
        const f = replayFrames[replayIndex++];
        lastCommand = createInputCommand({ seq, tick: tick || f.tick, moveX: f.moveX, moveZ: f.moveZ, aimYawRadians: f.aimYawRadians, aimPitchRadians: f.aimPitchRadians, actionBits: f.actionBits, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST, slotId: assignedSlotId });
        recordFrameInternal(lastCommand, f.dtSec ?? safeDt);
        return lastCommand;
      }
    }
    for (const [bit, rem] of Array.from(timedHolds.entries())) {
      if (rem - dtMs <= 0) { timedHolds.delete(bit); heldBits &= ~bit; } else timedHolds.set(bit, rem - dtMs);
    }
    advanceScriptStep(dtMs, observation);
    const bits = (heldBits | pulseBits) & 0xffff; pulseBits = 0;
    lastCommand = createInputCommand({ seq, tick, moveX, moveZ, aimYawRadians, aimPitchRadians, actionBits: bits, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST, slotId: assignedSlotId });
    recordFrameInternal(lastCommand, safeDt);
    return lastCommand;
  }

  function startRecording(meta = {}) {
    if (disposed) return false;
    recording = true; recordedFrames = [];
    recordMeta = { slotId: assignedSlotId, startedAtIso: new Date().toISOString(), ...(meta && typeof meta === 'object' ? meta : {}) };
    return true;
  }

  function startReplay(recordingInput, { loop = false } = {}) {
    if (disposed || !recordingInput) return false;
    const parsed = typeof recordingInput === 'string' ? JSON.parse(recordingInput) : recordingInput;
    if (!parsed || !Array.isArray(parsed.frames) || parsed.frames.length === 0) return false;
    replayFrames = parsed.frames.map((f) => ({
      tick: Math.trunc(sanitizeFinite(f.tick, 0)), dtSec: sanitizeFinite(f.dtSec, 1 / 60),
      moveX: clampScalar(sanitizeFinite(f.moveX, 0), -1, 1), moveZ: clampScalar(sanitizeFinite(f.moveZ, 0), -1, 1),
      aimYawRadians: sanitizeFinite(f.aimYawRadians, 0), aimPitchRadians: sanitizeFinite(f.aimPitchRadians, 0),
      actionBits: Math.trunc(sanitizeFinite(f.actionBits, 0)) & 0xffff,
    }));
    replayIndex = 0; replayLoop = Boolean(loop); replaying = true; yieldedToHuman = false;
    return true;
  }

  function getStateSnapshot() {
    const running = hasActiveOutput();
    const mode = disposed ? 'disposed' : yieldedToHuman ? 'yielded_to_human' : replaying ? 'replaying' : (activeStep || scriptQueue.length > 0 ? 'scripting' : (running ? 'manual_agent' : 'idle'));
    return {
      schemaVersion: FT_AGENT_PLAYTEST_STATE_SCHEMA, id: providerId, slotId: assignedSlotId, mode,
      activeDevice: running ? 'agent_playtest' : 'keyboard_mouse', agentActive: running, humanTakeover: yieldedToHuman,
      moveX: lastCommand.moveX, moveY: -lastCommand.moveZ, lookX: clampScalar(aimYawRadians / Math.PI, -1, 1), lookY: clampScalar(aimPitchRadians / 1.45, -1, 1),
      yieldOnHumanInput: yieldHuman, yieldedToHuman, humanTakeoverCount, lastHumanReason,
      recording, recordedFrameCount: recordedFrames.length, recordedFrames: recordedFrames.length,
      replaying, replayIndex, replayFrame: replayIndex, replayTotalFrames: replayFrames.length,
      queuedSteps: scriptQueue.length, scriptStepsRemaining: scriptQueue.length + (activeStep ? 1 : 0), completedSteps,
      activeStep: activeStep ? { type: activeStep.type, elapsedMs: Number(activeStep.elapsedMs.toFixed(1)), ms: activeStep.ms } : null,
      activeActions: decodeActionNames(lastCommand.actionBits), lastCommand, disposed,
    };
  }

  return {
    id: providerId, slotId: assignedSlotId, sourceType: INPUT_SOURCE_TYPES.AGENT_PLAYTEST,
    setMoveAxis, moveToward, lookAt, pressAction, holdAction, releaseAction, clearAllInputs, enqueueScript,
    clearScript: () => { scriptQueue.length = 0; activeStep = null; clearAllInputs(); },
    notifyHumanInput, yieldToHuman: notifyHumanInput, resumeFromHumanYield: () => { if (disposed) return false; yieldedToHuman = false; return true; },
    setYieldOnHumanInput: (flag) => { yieldHuman = Boolean(flag); return yieldHuman; },
    isYieldedToHuman: () => yieldedToHuman, hasActiveOutput, sample,
    step: (dtSec = 1 / 60, observation = null, tick = 0) => sample({ tick, dtSec, observation }),
    recordExternalCommand: (cmd, dtSec = 1 / 60) => { if (cmd) recordFrameInternal(cmd, dtSec); },
    startRecording, stopRecording: () => { recording = false; return { frameCount: recordedFrames.length, frames: recordedFrames.map((f) => ({ ...f })) }; },
    exportRecordingJson: ({ pretty = false } = {}) => JSON.stringify({ schemaVersion: FT_AGENT_PLAYTEST_RECORDING_SCHEMA, meta: { ...recordMeta }, frameCount: recordedFrames.length, frames: recordedFrames }, null, pretty ? 2 : 0),
    startReplay, stopReplay: () => { replaying = false; replayIndex = 0; clearAllInputs(); },
    getStateSnapshot, getState: getStateSnapshot, getDebugSnapshot: getStateSnapshot,
    dispose() { if (disposed) return; disposed = true; recording = false; replaying = false; scriptQueue.length = 0; activeStep = null; clearAllInputs(); recordedFrames = []; replayFrames = []; },
  };
}

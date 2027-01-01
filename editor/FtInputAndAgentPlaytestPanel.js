// FtInputAndAgentPlaytestPanel.js — 四端输入监视、无障碍配置、录制回放与 AI Agent 试玩面板（FtPanelFrame · <=280L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0）。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtCollapsibleSection, createFtSegmentedGroup, createFtSliderRow, createFtToggleRow } from './ui-core/FtUiControls.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-input-agent-playtest-panel-v1-style';
export const FT_INPUT_DEBUG_SNAPSHOT_SCHEMA = 'ft.input.playtest-snapshot/v1';
export const FT_INPUT_DEVICE_DEFS = Object.freeze([
  Object.freeze({ id: 'keyboard_mouse', label: '键鼠' }),
  Object.freeze({ id: 'gamepad', label: '手柄' }),
  Object.freeze({ id: 'touch', label: '触屏' }),
  Object.freeze({ id: 'agent_playtest', label: 'AI Agent' }),
]);
export const FT_INPUT_ACTION_NAMES = Object.freeze(['Attack', 'Jump', 'Sprint', 'Dodge', 'Interact', 'Aim']);
export const FT_INPUT_ACCESSIBILITY_DEFAULTS = Object.freeze({ invertY: false, toggleSprint: false, lookSensitivity: 1.0, adsSensitivity: 0.7 });
export const FT_AGENT_PLAYTEST_PRESETS = Object.freeze({
  patrol_combat: Object.freeze([{ type: 'moveToward', to: [6, 0, -4], stopRadius: 0.6 }, { type: 'holdAction', action: 'Sprint', ms: 600 }, { type: 'pressAction', action: 'Attack' }]),
  parkour_dash: Object.freeze([{ type: 'setMoveAxis', x: 0, z: 1, ms: 500 }, { type: 'pressAction', action: 'Jump' }, { type: 'pressAction', action: 'Dodge' }]),
  camera_sweep: Object.freeze([{ type: 'lookAt', to: [4, 2, -6], ms: 400 }, { type: 'pressAction', action: 'Interact' }]),
});

const clampAxis = (v) => Math.max(-1, Math.min(1, Number(v) || 0));

function normalizeInputSnapshot(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const devRaw = String(s.activeDevice ?? s.activeSource ?? 'keyboard_mouse').toLowerCase();
  const activeDevice = FT_INPUT_DEVICE_DEFS.some((d) => d.id === devRaw) ? devRaw : (devRaw.includes('agent') ? 'agent_playtest' : (devRaw.includes('pad') ? 'gamepad' : (devRaw.includes('touch') ? 'touch' : 'keyboard_mouse')));
  const actions = {};
  const rawActs = s.actions || s.activeActions || {};
  for (const name of FT_INPUT_ACTION_NAMES) actions[name] = Array.isArray(rawActs) ? rawActs.includes(name) : Boolean(rawActs[name]);
  return {
    schemaVersion: String(s.schemaVersion || FT_INPUT_DEBUG_SNAPSHOT_SCHEMA), activeDevice,
    moveX: clampAxis(s.moveX ?? s.lastCommand?.moveX ?? s.leftStick?.x ?? s.move?.x), moveY: clampAxis(s.moveY ?? s.lastCommand?.moveZ ?? s.leftStick?.y ?? s.move?.y ?? s.move?.z),
    lookX: clampAxis(s.lookX ?? s.rightStick?.x ?? s.look?.x), lookY: clampAxis(s.lookY ?? s.rightStick?.y ?? s.look?.y),
    actions, recording: Boolean(s.recording ?? s.isRecording), replaying: Boolean(s.replaying ?? s.isReplaying),
    agentActive: Boolean(s.agentActive ?? s.isAgentRunning ?? (s.mode === 'scripting' || s.mode === 'manual_agent') ?? (activeDevice === 'agent_playtest')),
    humanTakeover: Boolean(s.humanTakeover ?? s.yieldedToHuman),
    recordedFrames: Math.max(0, Math.trunc(Number(s.recordedFrames ?? s.recordedFrameCount ?? s.frameCount ?? 0) || 0)),
    replayFrame: Math.max(0, Math.trunc(Number(s.replayFrame ?? s.replayIndex ?? 0) || 0)),
    scriptStepsRemaining: Math.max(0, Math.trunc(Number(s.scriptStepsRemaining ?? s.queuedSteps ?? s.pendingSteps ?? 0) || 0)),
  };
}

function injectInputPanelStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-iap-win{left:14px;top:52px;width:376px;max-height:calc(100vh - 88px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}.ft-pframe.ft-iap-win.open{display:flex;}
.ft-iap-body{flex:1;overflow-y:auto;padding:8px 9px;display:flex;flex-direction:column;gap:6px;background:var(--ft-bg-0,#111214);}
.ft-iap-devs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;}
.ft-iap-dev{padding:4px 5px;border-radius:5px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);font-size:10.4px;font-weight:600;text-align:center;}
.ft-iap-dev.on{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.65));color:var(--ft-text-1,#DED9CE);}.ft-iap-dev.agent.on{background:var(--ft-gold-bg,rgba(196,155,92,.22));border-color:var(--ft-gold,#C49B5C);color:var(--ft-gold,#C49B5C);}
.ft-iap-sticks{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:4px;}
.ft-iap-padcard{display:flex;align-items:center;gap:8px;padding:6px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));}
.ft-iap-pad{position:relative;width:44px;height:44px;border-radius:50%;border:1px solid var(--ft-border,rgba(222,217,206,.22));background:var(--ft-bg-2,#1D2024);flex-shrink:0;}
.ft-iap-pad::before,.ft-iap-pad::after{content:"";position:absolute;background:var(--ft-border-subtle,rgba(222,217,206,.12));}.ft-iap-pad::before{left:50%;top:4px;bottom:4px;width:1px;}.ft-iap-pad::after{top:50%;left:4px;right:4px;height:1px;}
.ft-iap-dot{position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:var(--ft-accent-hi,#72A6B9);box-shadow:0 0 6px rgba(114,166,185,.6);}
.ft-iap-mono{font:600 10.2px ui-monospace,Consolas,monospace;color:var(--ft-text-2,#9A968D);font-variant-numeric:tabular-nums;}
.ft-iap-acts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-top:4px;}
.ft-iap-act{padding:3px 6px;border-radius:4px;border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-0,#111214);color:var(--ft-text-2,#9A968D);font:600 10.2px ui-monospace,Consolas,monospace;text-align:center;}
.ft-iap-act.pressed{background:var(--ft-play-bg,rgba(90,148,120,.26));border-color:var(--ft-play,#5A9478);color:var(--ft-play-hi,#70AE90);}
.ft-iap-row{display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap;margin-top:4px;}
.ft-iap-btn{height:23px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font:600 10.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-iap-btn:hover:not(:disabled){border-color:var(--ft-accent-hi,#72A6B9);background:var(--ft-bg-3,#24282D);}.ft-iap-btn:disabled{opacity:.4;cursor:not-allowed;}
.ft-iap-btn.rec{background:rgba(182,91,82,.26);border-color:var(--ft-danger,#B65B52);}.ft-iap-btn.play{background:var(--ft-play-bg,rgba(90,148,120,.24));border-color:var(--ft-play,#5A9478);}.ft-iap-btn.gold{background:var(--ft-gold-bg,rgba(196,155,92,.18));border-color:rgba(196,155,92,.58);color:var(--ft-gold,#C49B5C);}
.ft-iap-pill{padding:2px 7px;border-radius:999px;font:600 10px ui-monospace,Consolas,monospace;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border,rgba(222,217,206,.14));color:var(--ft-text-2,#9A968D);}
.ft-iap-pill.human{color:var(--ft-play-hi,#70AE90);border-color:var(--ft-play,#5A9478);}.ft-iap-pill.agent{color:var(--ft-gold,#C49B5C);border-color:var(--ft-gold,#C49B5C);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 风格的四端输入监视、无障碍档案、确定性录制回放与 AI Agent 试玩面板（4 轮 +0/+0）。 */
export function createFtInputAndAgentPlaytestPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, inputManager = null, playtestProvider = null,
  panelId = 'ft_input_agent_playtest', title = '四端输入与 Agent 试玩台',
  initiallyOpen = false, initialSnapshot = null, initialAccessibility = null,
  onOpenChange = null, onAccessibilityChange = null, onStartRecord = null, onStopRecordOrReplay = null,
  onStartReplay = null, onRunAgentScript = null, onHumanTakeover = null,
} = {}) {
  let openState = Boolean(initiallyOpen), disposed = false, selectedPreset = 'patrol_combat', lastRecording = null;
  const accState = {
    invertY: Boolean(initialAccessibility?.invertY ?? FT_INPUT_ACCESSIBILITY_DEFAULTS.invertY),
    toggleSprint: Boolean(initialAccessibility?.toggleSprint ?? FT_INPUT_ACCESSIBILITY_DEFAULTS.toggleSprint),
    lookSensitivity: Number(initialAccessibility?.lookSensitivity ?? FT_INPUT_ACCESSIBILITY_DEFAULTS.lookSensitivity),
    adsSensitivity: Number(initialAccessibility?.adsSensitivity ?? FT_INPUT_ACCESSIBILITY_DEFAULTS.adsSensitivity),
  };
  let snap = normalizeInputSnapshot(initialSnapshot || playtestProvider?.getStateSnapshot?.() || playtestProvider?.getState?.() || inputManager?.getDebugSnapshot?.());
  let frame = null, monitorHost = null, playtestHost = null, unsubTheme = null;
  let invertToggle = null, sprintToggle = null, lookSlider = null, adsSlider = null, presetSeg = null;
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function renderMonitor() {
    if (disposed || !doc || !monitorHost) return;
    const devLabel = FT_INPUT_DEVICE_DEFS.find((d) => d.id === snap.activeDevice)?.label || '键鼠';
    const modeTag = snap.humanTakeover ? '人类接管' : (snap.recording ? 'REC' : (snap.replaying ? 'REPLAY' : (snap.agentActive ? 'AGENT' : devLabel)));
    frame?.setBadge?.(modeTag);
    clearDomChildren(monitorHost);
    const takeoverLabel = snap.humanTakeover ? '人类已接管' : (snap.agentActive ? `AI 操控 (${snap.scriptStepsRemaining} 步)` : '人类优先待命');
    const mkPad = (titleText, x, y, key) => el('div', { className: 'ft-iap-padcard' },
      el('div', { className: 'ft-iap-pad' }, el('div', { className: 'ft-iap-dot', dataset: { ftInputDot: key }, style: { left: `${50 + x * 40}%`, top: `${50 - y * 40}%` } })),
      el('div', {}, el('div', { style: { fontSize: '10.6px', fontWeight: '700' } }, titleText), el('div', { className: 'ft-iap-mono' }, `X:${x.toFixed(2)} Y:${y.toFixed(2)}`)));
    monitorHost.append(
      el('div', { className: 'ft-iap-devs' }, ...FT_INPUT_DEVICE_DEFS.map((d) => el('div', { className: `ft-iap-dev${d.id === 'agent_playtest' ? ' agent' : ''}${snap.activeDevice === d.id ? ' on' : ''}`, dataset: { ftInputDevice: d.id, ftActive: snap.activeDevice === d.id ? '1' : '0' } }, d.label))),
      el('div', { className: 'ft-iap-row' }, el('span', { className: 'ft-iap-mono' }, '控制权归属'), el('span', { className: `ft-iap-pill ${snap.humanTakeover ? 'human' : (snap.agentActive ? 'agent' : '')}`, dataset: { ftHumanTakeover: '1' } }, takeoverLabel)),
      el('div', { className: 'ft-iap-sticks', dataset: { ftInputSticks: '1' } }, mkPad('Move 左摇杆', snap.moveX, snap.moveY, 'left'), mkPad('Look 右摇杆', snap.lookX, snap.lookY, 'right')),
      el('div', { className: 'ft-iap-acts' }, ...FT_INPUT_ACTION_NAMES.map((act) => el('div', { className: snap.actions[act] ? 'ft-iap-act pressed' : 'ft-iap-act', dataset: { ftInputAction: act, ftPressed: snap.actions[act] ? '1' : '0' } }, act))),
    );
  }

  function renderPlaytestControls() {
    if (disposed || !doc || !playtestHost) return;
    clearDomChildren(playtestHost);
    const frameText = snap.replaying ? `回放 ${snap.replayFrame}/${snap.recordedFrames} 帧` : `已录制 ${snap.recordedFrames} 帧`;
    playtestHost.append(
      el('div', { className: 'ft-iap-row', dataset: { ftRecordBar: '1' } },
        el('div', { style: { display: 'inline-flex', gap: '4px' } },
          el('button', { type: 'button', className: snap.recording ? 'ft-iap-btn rec' : 'ft-iap-btn', dataset: { ftBtnRecord: '1' }, onClick: () => startRecording() }, createFtIcon('radio', { doc, size: 11 }), snap.recording ? '录制中' : '录制'),
          el('button', { type: 'button', className: 'ft-iap-btn', dataset: { ftBtnStop: '1' }, onClick: () => stopAll() }, createFtIcon('stop', { doc, size: 11 }), '停止'),
          el('button', { type: 'button', className: snap.replaying ? 'ft-iap-btn play' : 'ft-iap-btn', dataset: { ftBtnReplay: '1' }, onClick: () => startReplay() }, createFtIcon('play', { doc, size: 11 }), '回放')),
        el('span', { className: 'ft-iap-mono', dataset: { ftRecFrames: '1' } }, frameText)),
      el('div', { className: 'ft-iap-row', dataset: { ftAgentBar: '1' } },
        el('button', { type: 'button', className: 'ft-iap-btn gold', dataset: { ftBtnRunAgent: '1' }, onClick: () => runAgentScript(selectedPreset) }, createFtIcon('spark', { doc, size: 11 }), '运行 Agent 试玩'),
        el('button', { type: 'button', className: 'ft-iap-btn play', dataset: { ftBtnHumanTakeover: '1' }, onClick: () => triggerHumanTakeover() }, createFtIcon('check', { doc, size: 11 }), '人类接管')),
    );
  }

  function applyAccessibility(patch = {}, { emit = true } = {}) {
    if (patch.invertY !== undefined) { accState.invertY = Boolean(patch.invertY); invertToggle?.setChecked?.(accState.invertY); }
    if (patch.toggleSprint !== undefined) { accState.toggleSprint = Boolean(patch.toggleSprint); sprintToggle?.setChecked?.(accState.toggleSprint); }
    if (Number.isFinite(Number(patch.lookSensitivity))) { accState.lookSensitivity = Number(patch.lookSensitivity); lookSlider?.setValue?.(accState.lookSensitivity); }
    if (Number.isFinite(Number(patch.adsSensitivity))) { accState.adsSensitivity = Number(patch.adsSensitivity); adsSlider?.setValue?.(accState.adsSensitivity); }
    inputManager?.setAccessibilityProfile?.({ ...accState });
    inputManager?.updateAccessibility?.({ ...accState });
    if (emit) onAccessibilityChange?.({ ...accState });
    return { ...accState };
  }

  function startRecording() {
    playtestProvider?.startRecording?.();
    snap = { ...snap, recording: true, replaying: false };
    onStartRecord?.();
    renderMonitor(); renderPlaytestControls();
    return true;
  }

  function stopAll() {
    const rec = playtestProvider?.stopRecording?.();
    if (rec) lastRecording = rec;
    playtestProvider?.stopReplay?.();
    playtestProvider?.clearScript?.();
    const recLen = Array.isArray(rec?.frames) ? rec.frames.length : (rec?.frameCount ?? snap.recordedFrames);
    snap = { ...snap, recording: false, replaying: false, agentActive: false, recordedFrames: Math.max(snap.recordedFrames, Number(recLen) || 0) };
    onStopRecordOrReplay?.(lastRecording);
    renderMonitor(); renderPlaytestControls();
    return lastRecording;
  }

  function startReplay(customRec = null) {
    const payload = customRec || lastRecording || playtestProvider?.exportRecordingJson?.() || null;
    playtestProvider?.startReplay?.(payload);
    snap = { ...snap, recording: false, replaying: true };
    onStartReplay?.(payload);
    renderMonitor(); renderPlaytestControls();
    return true;
  }

  function runAgentScript(presetId = selectedPreset) {
    const key = Object.prototype.hasOwnProperty.call(FT_AGENT_PLAYTEST_PRESETS, presetId) ? presetId : 'patrol_combat';
    selectedPreset = key; presetSeg?.setValue?.(key);
    const steps = FT_AGENT_PLAYTEST_PRESETS[key].map((s) => ({ ...s }));
    playtestProvider?.resumeFromHumanYield?.();
    playtestProvider?.enqueueScript?.(steps);
    snap = { ...snap, activeDevice: 'agent_playtest', agentActive: true, humanTakeover: false, scriptStepsRemaining: steps.length };
    onRunAgentScript?.(key, steps);
    renderMonitor(); renderPlaytestControls();
    return steps;
  }

  function triggerHumanTakeover() {
    playtestProvider?.stopReplay?.(); playtestProvider?.notifyHumanInput?.(); playtestProvider?.yieldToHuman?.();
    snap = { ...snap, activeDevice: 'keyboard_mouse', agentActive: false, replaying: false, humanTakeover: true, scriptStepsRemaining: 0 };
    onHumanTakeover?.();
    renderMonitor(); renderPlaytestControls();
    return true;
  }

  function syncFromSystems() {
    const live = playtestProvider?.getStateSnapshot?.() || playtestProvider?.getState?.() || inputManager?.getDebugSnapshot?.();
    if (live) snap = normalizeInputSnapshot(live);
    renderMonitor(); renderPlaytestControls();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectInputPanelStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'keyboard', badge: '键鼠',
      className: 'ft-iap-win', minWidth: 336, minHeight: 340,
      onReset: () => { applyAccessibility(FT_INPUT_ACCESSIBILITY_DEFAULTS); stopAll(); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftInputAgentPlaytestPanel = '1';
    const bodyWrap = el('div', { className: 'ft-iap-body' });

    const monSec = createFtCollapsibleSection({ doc, title: '四端输入实时监视', icon: 'keyboard', badge: '4 设备', defaultOpen: true });
    monitorHost = el('div'); monSec.body.appendChild(monitorHost);

    const accSec = createFtCollapsibleSection({ doc, title: '无障碍与灵敏度档案', icon: 'sliders', defaultOpen: true, onReset: () => applyAccessibility(FT_INPUT_ACCESSIBILITY_DEFAULTS) });
    invertToggle = createFtToggleRow({ doc, label: '反转视角 Y 轴 (Invert Y)', checked: accState.invertY, defaultValue: false, fieldKey: 'invertY', onChange: (v) => applyAccessibility({ invertY: v }) });
    sprintToggle = createFtToggleRow({ doc, label: '冲刺切换模式 (Toggle Sprint)', checked: accState.toggleSprint, defaultValue: false, fieldKey: 'toggleSprint', onChange: (v) => applyAccessibility({ toggleSprint: v }) });
    if (invertToggle.toggleEl?.dataset) invertToggle.toggleEl.dataset.ftAccInvertY = '1';
    if (sprintToggle.toggleEl?.dataset) sprintToggle.toggleEl.dataset.ftAccToggleSprint = '1';
    lookSlider = createFtSliderRow({ doc, label: '视角灵敏度', value: accState.lookSensitivity, min: 0.2, max: 3, step: 0.05, defaultValue: FT_INPUT_ACCESSIBILITY_DEFAULTS.lookSensitivity, fieldKey: 'lookSensitivity', onInput: (v) => applyAccessibility({ lookSensitivity: v }) });
    adsSlider = createFtSliderRow({ doc, label: '开镜灵敏度', value: accState.adsSensitivity, min: 0.2, max: 2, step: 0.05, defaultValue: FT_INPUT_ACCESSIBILITY_DEFAULTS.adsSensitivity, fieldKey: 'adsSensitivity', onInput: (v) => applyAccessibility({ adsSensitivity: v }) });
    accSec.body.append(invertToggle.row, sprintToggle.row, lookSlider.row, adsSlider.row);

    const ptSec = createFtCollapsibleSection({ doc, title: '录制回放与 AI Agent 试玩', icon: 'play', badge: '确定性', defaultOpen: true });
    presetSeg = createFtSegmentedGroup({ doc, fieldKey: 'agentPreset', value: selectedPreset, options: [{ value: 'patrol_combat', label: '巡逻攻击' }, { value: 'parkour_dash', label: '冲刺跑图' }, { value: 'camera_sweep', label: '视角检视' }], onChange: (v) => { selectedPreset = v; } });
    playtestHost = el('div'); ptSec.body.append(presetSeg.element, playtestHost);

    bodyWrap.append(monSec.section, accSec.section, ptSec.section);
    frame.body.appendChild(bodyWrap);
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) { renderMonitor(); renderPlaytestControls(); } });
    syncOpenClass(); renderMonitor(); renderPlaytestControls();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); syncFromSystems(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    updateSnapshot(raw) { snap = normalizeInputSnapshot(raw); renderMonitor(); renderPlaytestControls(); },
    setAccessibility: applyAccessibility, resetAccessibility: () => applyAccessibility(FT_INPUT_ACCESSIBILITY_DEFAULTS),
    startRecording, stopAll, startReplay, runAgentScript, triggerHumanTakeover, syncFromSystems,
    getState: () => ({ open: openState, selectedPreset, accessibility: { ...accState }, snapshot: { ...snap, actions: { ...snap.actions } } }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null;
      lookSlider?.dispose?.(); adsSlider?.dispose?.();
      frame?.dispose?.(); frame = null; monitorHost = null; playtestHost = null; invertToggle = null; sprintToggle = null; lookSlider = null; adsSlider = null; presetSeg = null;
    },
  };
}

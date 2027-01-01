// FtWaterAndPhysicsStepperPanel.js — FTWater 2.2 交互/物理双开关与粒子物理双端步进切换面板（FtPanelFrame · <=280L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0）。
// 严守宋韵敦煌三主题 0ms 同步、UE 风格无截断滑块+金亮 ↺ 复原默认、--release 0 B 物理剥离。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtCollapsibleSection, createFtSegmentedGroup, createFtSliderRow, createFtToggleRow } from './ui-core/FtUiControls.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-water-physics-stepper-panel-v1-style';
export const FT_PHYSICS_STEPPER_STATS_SCHEMA = 'ft.physics.stepper-stats/v1';
export const FT_PHYSICS_STEPPER_BACKENDS = Object.freeze({
  WEBGPU_COMPUTE: 'webgpu_compute',
  CPU_WORKER_JOB: 'cpu_worker_job',
});
export const FT_WATER_PHYSICS_PANEL_DEFAULTS = Object.freeze({
  enableInteraction: true,
  enableWaterPhysics: true,
  buoyancyScale: 1.0,
  linearDrag: 1.2,
  angularDrag: 0.85,
  flowThrustScale: 1.0,
});

const WATER_SLIDER_SPECS = Object.freeze([
  Object.freeze({ key: 'buoyancyScale', label: '浮力系数', min: 0, max: 3, step: 0.05 }),
  Object.freeze({ key: 'linearDrag', label: '线性阻力', min: 0, max: 6, step: 0.05 }),
  Object.freeze({ key: 'angularDrag', label: '角阻尼', min: 0, max: 4, step: 0.05 }),
  Object.freeze({ key: 'flowThrustScale', label: '水流推力', min: 0, max: 4, step: 0.05 }),
]);

function normalizeStepperSnapshot(raw, fallbackBackend) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawBk = src.activeBackend ?? src.backend;
  const backend = rawBk === FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB
    ? FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB
    : (rawBk === FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE ? FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE : fallbackBackend);
  const particleCount = Math.max(0, Math.trunc(Number(src.particleCount ?? src.activeParticles ?? 0) || 0));
  const substeps = Math.max(1, Math.trunc(Number(src.substeps ?? src.subSteps ?? 2) || 2));
  const stepMs = Math.max(0, Number(src.stepMs ?? src.lastStepMs ?? src.avgStepMs ?? 0) || 0);
  const parityErr = Number(src.parityMaxError ?? src.cpuGpuMaxDiff);
  const parityOk = src.parityPassed !== undefined ? Boolean(src.parityPassed) : (!Number.isFinite(parityErr) || parityErr < 1e-4);
  const parityLabel = Number.isFinite(parityErr)
    ? `${parityOk ? 'PASS' : 'WARN'} (${parityErr < 1e-6 ? '< 1e-6' : parityErr.toExponential(1)})`
    : (src.parityStatus ? String(src.parityStatus) : 'READY (< 1e-4)');
  return { schemaVersion: String(src.schemaVersion || FT_PHYSICS_STEPPER_STATS_SCHEMA), backend, particleCount, substeps, stepMs, parityOk, parityLabel };
}

function normalizeWaterStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    floatingBodyCount: Math.max(0, Math.trunc(Number(src.floatingBodyCount ?? src.bodyCount ?? 0) || 0)),
    activeRippleCount: Math.max(0, Math.trunc(Number(src.activeRippleCount ?? src.rippleCount ?? 0) || 0)),
    splashCount: Math.max(0, Math.trunc(Number(src.splashCount ?? src.emittedSplashes ?? 0) || 0)),
    physicsStepMs: Math.max(0, Number(src.physicsStepMs ?? src.stepMs ?? 0) || 0),
  };
}

function injectPanelStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-wps-win{right:14px;top:52px;width:368px;max-height:calc(100vh - 88px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}.ft-pframe.ft-wps-win.open{display:flex;}
.ft-wps-body{flex:1;overflow-y:auto;padding:8px 9px;display:flex;flex-direction:column;gap:6px;background:var(--ft-bg-0,#111214);}
.ft-wps-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-top:4px;}
.ft-wps-stat{padding:5px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:2px;}
.ft-wps-k{font-size:10px;color:var(--ft-text-2,#9A968D);}.ft-wps-v{font:600 11px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-variant-numeric:tabular-nums;}
.ft-wps-v.gpu{color:var(--ft-accent-hi,#72A6B9);}.ft-wps-v.cpu{color:var(--ft-gold,#C49B5C);}.ft-wps-v.ok{color:var(--ft-play-hi,#70AE90);}.ft-wps-v.warn{color:var(--ft-danger,#B65B52);}
.ft-wps-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:4px;}
.ft-wps-btn{height:22px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font:600 10.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-wps-btn:hover{border-color:var(--ft-accent-hi,#72A6B9);background:var(--ft-bg-3,#24282D);}.ft-wps-btn.gold{border-color:rgba(196,155,92,.55);color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.15));}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 风格的 FTWater 2.2 水体交互/物理双开关与粒子物理双端步进切换面板（4 轮 +0/+0）。 */
export function createFtWaterAndPhysicsStepperPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, waterController = null, physicsStepper = null,
  panelId = 'ft_water_physics_stepper', title = '水体物理与双端步进器',
  initiallyOpen = false, initialWaterConfig = null, initialStepperSnapshot = null,
  onOpenChange = null, onWaterInteractionChange = null, onWaterPhysicsChange = null,
  onWaterParamsChange = null, onBackendChange = null, onVerifyParity = null,
} = {}) {
  let openState = Boolean(initiallyOpen), disposed = false;
  const waterState = {
    enableInteraction: Boolean(initialWaterConfig?.enableInteraction ?? waterController?.isInteractionEnabled?.() ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.enableInteraction),
    enableWaterPhysics: Boolean(initialWaterConfig?.enableWaterPhysics ?? waterController?.isWaterPhysicsEnabled?.() ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.enableWaterPhysics),
    buoyancyScale: Number(initialWaterConfig?.buoyancyScale ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.buoyancyScale),
    linearDrag: Number(initialWaterConfig?.linearDrag ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.linearDrag),
    angularDrag: Number(initialWaterConfig?.angularDrag ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.angularDrag),
    flowThrustScale: Number(initialWaterConfig?.flowThrustScale ?? FT_WATER_PHYSICS_PANEL_DEFAULTS.flowThrustScale),
  };
  let waterStats = normalizeWaterStats(waterController?.getWaterInteractionAndPhysicsStats?.() || waterController?.getWaterPhysicsStats?.() || waterController?.getStats?.());
  let stepperSnap = normalizeStepperSnapshot(
    initialStepperSnapshot || physicsStepper?.getTelemetrySnapshot?.() || physicsStepper?.getStats?.() || physicsStepper?.getStepperStats?.(),
    physicsStepper?.getBackend?.() || FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE,
  );

  let frame = null, waterTelHost = null, stepperTelHost = null, unsubTheme = null;
  let interactionToggle = null, physicsToggle = null, backendSeg = null;
  const sliderCtrls = new Map();
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function syncFrameBadge() {
    const bk = stepperSnap.backend === FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE ? 'WebGPU' : 'CPU Worker';
    frame?.setBadge?.(`${bk} · ${waterState.enableWaterPhysics ? '水物理开' : '水物理关'}`);
  }

  function renderWaterTelemetry() {
    if (disposed || !doc || !waterTelHost) return;
    clearDomChildren(waterTelHost);
    const interText = waterState.enableInteraction ? `开启 (${waterStats.activeRippleCount} 涟漪)` : '已关闭 (0 开销)';
    const physText = waterState.enableWaterPhysics ? `${waterStats.physicsStepMs.toFixed(2)} ms (${waterStats.floatingBodyCount} 浮体)` : '0.00 ms (已跳过)';
    waterTelHost.append(
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, '交互场状态'), el('span', { className: waterState.enableInteraction ? 'ft-wps-v ok' : 'ft-wps-v', dataset: { ftWaterInterStatus: '1' } }, interText)),
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, '水面物理求解'), el('span', { className: waterState.enableWaterPhysics ? 'ft-wps-v gpu' : 'ft-wps-v', dataset: { ftWaterPhysStatus: '1' } }, physText)),
    );
    syncFrameBadge();
  }

  function renderStepperTelemetry() {
    if (disposed || !doc || !stepperTelHost) return;
    clearDomChildren(stepperTelHost);
    const isGpu = stepperSnap.backend === FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE;
    stepperTelHost.append(
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, '当前步进后端'), el('span', { className: isGpu ? 'ft-wps-v gpu' : 'ft-wps-v cpu', dataset: { ftStepperBackendLabel: '1' } }, isGpu ? 'WebGPU Compute' : 'CPU WorkerJob')),
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, '粒子 / 子步'), el('span', { className: 'ft-wps-v', dataset: { ftStepperCounts: '1' } }, `${stepperSnap.particleCount} / ${stepperSnap.substeps} sub`)),
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, '步进耗时'), el('span', { className: 'ft-wps-v', dataset: { ftStepperMs: '1' } }, `${stepperSnap.stepMs.toFixed(2)} ms`)),
      el('div', { className: 'ft-wps-stat' }, el('span', { className: 'ft-wps-k' }, 'CPU/GPU 校验'), el('span', { className: stepperSnap.parityOk ? 'ft-wps-v ok' : 'ft-wps-v warn', dataset: { ftStepperParity: '1' } }, stepperSnap.parityLabel)),
    );
    syncFrameBadge();
  }

  function setInteractionEnabled(enabled, { emit = true } = {}) {
    waterState.enableInteraction = Boolean(enabled);
    interactionToggle?.setChecked?.(waterState.enableInteraction);
    waterController?.setInteractionEnabled?.(waterState.enableInteraction);
    if (emit) onWaterInteractionChange?.(waterState.enableInteraction);
    renderWaterTelemetry();
    return waterState.enableInteraction;
  }

  function setWaterPhysicsEnabled(enabled, { emit = true } = {}) {
    waterState.enableWaterPhysics = Boolean(enabled);
    physicsToggle?.setChecked?.(waterState.enableWaterPhysics);
    waterController?.setWaterPhysicsEnabled?.(waterState.enableWaterPhysics);
    if (emit) onWaterPhysicsChange?.(waterState.enableWaterPhysics);
    renderWaterTelemetry();
    return waterState.enableWaterPhysics;
  }

  function setWaterParam(key, rawValue, { emit = true } = {}) {
    if (!Object.prototype.hasOwnProperty.call(FT_WATER_PHYSICS_PANEL_DEFAULTS, key)) return null;
    const val = Number(rawValue);
    if (!Number.isFinite(val)) return waterState[key];
    waterState[key] = val;
    sliderCtrls.get(key)?.setValue?.(val);
    const params = { buoyancyScale: waterState.buoyancyScale, linearDrag: waterState.linearDrag, angularDrag: waterState.angularDrag, flowThrustScale: waterState.flowThrustScale };
    waterController?.setWaterPhysicsParams?.(params);
    waterController?.updatePhysicsParams?.(params);
    if (emit) onWaterParamsChange?.({ key, value: val, params });
    return val;
  }

  function resetWaterDefaults() {
    setInteractionEnabled(FT_WATER_PHYSICS_PANEL_DEFAULTS.enableInteraction);
    setWaterPhysicsEnabled(FT_WATER_PHYSICS_PANEL_DEFAULTS.enableWaterPhysics);
    for (const spec of WATER_SLIDER_SPECS) setWaterParam(spec.key, FT_WATER_PHYSICS_PANEL_DEFAULTS[spec.key]);
  }

  function setStepperBackend(nextBackend, { emit = true } = {}) {
    const resolved = nextBackend === FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB
      ? FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB : FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE;
    physicsStepper?.setBackend?.(resolved);
    const live = physicsStepper?.getTelemetrySnapshot?.() || physicsStepper?.getStats?.() || physicsStepper?.getStepperStats?.();
    stepperSnap = normalizeStepperSnapshot(live ? { ...live, backend: resolved, activeBackend: resolved } : { ...stepperSnap, backend: resolved }, resolved);
    backendSeg?.setValue?.(resolved);
    renderStepperTelemetry();
    if (emit) onBackendChange?.(resolved, stepperSnap);
    return resolved;
  }

  function syncFromSystems() {
    if (typeof waterController?.isInteractionEnabled === 'function') { waterState.enableInteraction = Boolean(waterController.isInteractionEnabled()); interactionToggle?.setChecked?.(waterState.enableInteraction); }
    if (typeof waterController?.isWaterPhysicsEnabled === 'function') { waterState.enableWaterPhysics = Boolean(waterController.isWaterPhysicsEnabled()); physicsToggle?.setChecked?.(waterState.enableWaterPhysics); }
    const wStats = waterController?.getWaterInteractionAndPhysicsStats?.() || waterController?.getWaterPhysicsStats?.() || waterController?.getStats?.();
    if (wStats) waterStats = normalizeWaterStats(wStats);
    const sStats = physicsStepper?.getTelemetrySnapshot?.() || physicsStepper?.getStats?.() || physicsStepper?.getStepperStats?.();
    if (sStats) { stepperSnap = normalizeStepperSnapshot(sStats, stepperSnap.backend); backendSeg?.setValue?.(stepperSnap.backend); }
    renderWaterTelemetry(); renderStepperTelemetry();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectPanelStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'sliders', badge: 'WebGPU',
      className: 'ft-wps-win', minWidth: 320, minHeight: 300,
      onReset: () => { resetWaterDefaults(); setStepperBackend(FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftWaterPhysicsStepperPanel = '1';
    const wrap = el('div', { className: 'ft-wps-body' });

    const waterSec = createFtCollapsibleSection({ doc, title: 'FTWater 2.2 · 水面交互与物理', icon: 'spark', badge: '双开关', defaultOpen: true, onReset: () => resetWaterDefaults() });
    interactionToggle = createFtToggleRow({ doc, label: '水面交互（涟漪 / 尾迹 / 飞溅 / 湿润）', checked: waterState.enableInteraction, defaultValue: FT_WATER_PHYSICS_PANEL_DEFAULTS.enableInteraction, fieldKey: 'enableInteraction', onChange: (v) => setInteractionEnabled(v) });
    physicsToggle = createFtToggleRow({ doc, label: '水面物理（浮力 / 阻力 / 水流推力）', checked: waterState.enableWaterPhysics, defaultValue: FT_WATER_PHYSICS_PANEL_DEFAULTS.enableWaterPhysics, fieldKey: 'enableWaterPhysics', onChange: (v) => setWaterPhysicsEnabled(v) });
    if (interactionToggle.toggleEl?.dataset) interactionToggle.toggleEl.dataset.ftWaterInteraction = '1';
    if (physicsToggle.toggleEl?.dataset) physicsToggle.toggleEl.dataset.ftWaterPhysics = '1';
    waterSec.body.append(interactionToggle.row, physicsToggle.row);
    for (const spec of WATER_SLIDER_SPECS) {
      const ctrl = createFtSliderRow({ doc, label: spec.label, value: waterState[spec.key], min: spec.min, max: spec.max, step: spec.step, defaultValue: FT_WATER_PHYSICS_PANEL_DEFAULTS[spec.key], fieldKey: spec.key, onInput: (n) => setWaterParam(spec.key, n) });
      sliderCtrls.set(spec.key, ctrl);
      waterSec.body.appendChild(ctrl.row);
    }
    waterTelHost = el('div', { className: 'ft-wps-grid', dataset: { ftWaterTelemetry: '1' } });
    waterSec.body.appendChild(waterTelHost);

    const stepSec = createFtCollapsibleSection({ doc, title: 'FT-GPU-Particle · 粒子物理双端步进器', icon: 'sliders', badge: '可热切', defaultOpen: true, onReset: () => setStepperBackend(FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE) });
    backendSeg = createFtSegmentedGroup({
      doc, fieldKey: 'physicsStepperBackend', value: stepperSnap.backend,
      options: [{ value: FT_PHYSICS_STEPPER_BACKENDS.WEBGPU_COMPUTE, label: 'WebGPU Compute (默认)' }, { value: FT_PHYSICS_STEPPER_BACKENDS.CPU_WORKER_JOB, label: 'CPU WorkerJob' }],
      onChange: (val) => setStepperBackend(val),
    });
    stepperTelHost = el('div', { className: 'ft-wps-grid', dataset: { ftStepperTelemetry: '1' } });
    const actBar = el('div', { className: 'ft-wps-bar' },
      el('button', { type: 'button', className: 'ft-wps-btn', dataset: { ftWpsRefresh: '1' }, onClick: () => syncFromSystems() }, createFtIcon('refresh', { doc, size: 11 }), '刷新遥测'),
      el('button', { type: 'button', className: 'ft-wps-btn gold', dataset: { ftWpsParityCheck: '1' }, onClick: () => { const r = onVerifyParity?.(stepperSnap); if (r && typeof r === 'object') { stepperSnap = normalizeStepperSnapshot({ ...stepperSnap, ...r }, stepperSnap.backend); renderStepperTelemetry(); } } }, createFtIcon('check', { doc, size: 11 }), 'CPU/GPU 校验'));
    stepSec.body.append(backendSeg.element, stepperTelHost, actBar);

    wrap.append(waterSec.section, stepSec.section);
    frame.body.appendChild(wrap);
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) { renderWaterTelemetry(); renderStepperTelemetry(); } });
    syncOpenClass(); renderWaterTelemetry(); renderStepperTelemetry();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); syncFromSystems(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    setInteractionEnabled, setWaterPhysicsEnabled, setWaterParam, resetWaterDefaults, setStepperBackend, syncFromSystems,
    updateWaterStats(raw) { waterStats = normalizeWaterStats(raw); renderWaterTelemetry(); },
    updateStepperSnapshot(raw) { stepperSnap = normalizeStepperSnapshot(raw, stepperSnap.backend); backendSeg?.setValue?.(stepperSnap.backend); renderStepperTelemetry(); },
    getState: () => ({ open: openState, water: { ...waterState }, waterStats: { ...waterStats }, stepper: { ...stepperSnap } }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null;
      for (const ctrl of sliderCtrls.values()) ctrl.dispose?.();
      sliderCtrls.clear();
      frame?.dispose?.(); frame = null; waterTelHost = null; stepperTelHost = null; interactionToggle = null; physicsToggle = null; backendSeg = null;
    },
  };
}

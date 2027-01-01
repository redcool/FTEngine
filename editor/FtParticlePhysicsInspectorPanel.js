// FtParticlePhysicsInspectorPanel.js — 统一粒子物理（刚体/柔体/布料/流体）双端步进调试面板（FtPanelFrame · <=280L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 4 轮 +0/+0）。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtCollapsibleSection, createFtSegmentedGroup, createFtSliderRow } from './ui-core/FtUiControls.js';
import { createFtIcon } from './ui-core/FtIconRegistry.js';
import { clearDomChildren, createDomEl } from './ui-core/FtSafeDom.js';
import { FT_PARTICLE_FLAG_BUOYANT, FT_PARTICLE_FLAG_CLOTH } from '../foundation/physics-core/FtParticlePhysicsCpuKernels.js';
import { FT_PARTICLE_BODY_STRIDE_FLOATS, FT_PARTICLE_BODY_TYPES } from '../foundation/physics-core/FtParticlePhysicsBodyWgsl.js';

const STYLE_ID = 'ft-particle-physics-inspector-v1-style';
export const FT_PARTICLE_INSPECTOR_BACKENDS = Object.freeze({
  WEBGPU_COMPUTE: 'webgpu_compute',
  CPU_WORKER_JOB: 'cpu_worker_job',
});
export const FT_PARTICLE_INSPECTOR_DEFAULTS = Object.freeze({
  substeps: 4,
  rigidStiffness: 0.85,
  softCompliance: 0.002,
  clothBendStiffness: 0.65,
  buoyancyDamping: 0.45,
});

const SOLVER_SLIDERS = Object.freeze([
  Object.freeze({ key: 'substeps', label: '子步数', min: 1, max: 8, step: 1 }),
  Object.freeze({ key: 'rigidStiffness', label: '刚体刚度', min: 0.1, max: 1.0, step: 0.05 }),
  Object.freeze({ key: 'softCompliance', label: '柔体柔度', min: 0, max: 0.05, step: 0.001 }),
  Object.freeze({ key: 'clothBendStiffness', label: '布料抗弯', min: 0, max: 1.0, step: 0.05 }),
  Object.freeze({ key: 'buoyancyDamping', label: '浮力阻尼', min: 0, max: 3.0, step: 0.05 }),
]);

function normalizePhysicsSnapshot(raw, fallbackBackend) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const bRaw = String(s.activeBackend ?? s.backend ?? fallbackBackend ?? 'webgpu_compute').toLowerCase();
  const activeBackend = bRaw === FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB ? FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB : FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE;
  const errVal = Number(s.parityMaxError ?? s.cpuGpuMaxDiff);
  const parityOk = s.parityPassed !== undefined ? Boolean(s.parityPassed) : (!Number.isFinite(errVal) || errVal < 1e-4);
  const clothConstraintCount = Math.max(0, Math.trunc(Number(s.clothConstraintCount ?? 0) || 0));
  const explicitCloth = s.clothCount ?? s.clothMeshCount;
  const clothCount = explicitCloth !== undefined ? Math.max(0, Math.trunc(Number(explicitCloth) || 0)) : (clothConstraintCount > 0 ? clothConstraintCount : 0);
  const waterCouplingEnabled = Boolean(s.waterCouplingEnabled);
  const fluidParticleCount = Math.max(0, Math.trunc(Number(s.fluidParticleCount ?? s.waterCoupledCount ?? s.buoyantParticleCount ?? 0) || 0));
  return {
    activeBackend,
    particleCount: Math.max(0, Math.trunc(Number(s.particleCount ?? 0) || 0)),
    rigidClusterCount: Math.max(0, Math.trunc(Number(s.rigidClusterCount ?? s.rigidBodyCount ?? 0) || 0)),
    softBodyCount: Math.max(0, Math.trunc(Number(s.softBodyCount ?? s.softClusterCount ?? 0) || 0)),
    clothCount,
    clothConstraintCount,
    clothUsesConstraints: explicitCloth === undefined && clothConstraintCount > 0,
    waterCouplingEnabled,
    fluidParticleCount,
    constraintCount: Math.max(0, Math.trunc(Number(s.constraintCount ?? 0) || 0)),
    substeps: Math.max(1, Math.trunc(Number(s.substeps ?? s.lastSubSteps ?? 4) || 4)),
    stepMs: Math.max(0, Number(s.stepMs ?? s.lastStepMs ?? s.avgStepMs ?? 0) || 0),
    storageBufferCount: Math.max(0, Math.trunc(Number(s.storageBufferCount ?? 6) || 6)),
    bindGroupCreatesThisFrame: Math.max(0, Math.trunc(Number(s.bindGroupCreatesThisFrame ?? 0) || 0)),
    parityOk,
    parityLabel: Number.isFinite(errVal) ? `${parityOk ? 'PASS' : 'WARN'} (${errVal < 1e-6 ? '< 1e-6' : errVal.toExponential(1)})` : 'READY (< 1e-4)',
  };
}

function injectPhysicsInspectorStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `.ft-pframe.ft-ppi-win{right:14px;top:52px;width:376px;max-height:calc(100vh - 88px);z-index:var(--z-dock-panel,400);display:none;user-select:none;}.ft-pframe.ft-ppi-win.open{display:flex;}
.ft-ppi-body{flex:1;overflow-y:auto;padding:8px 9px;display:flex;flex-direction:column;gap:6px;background:var(--ft-bg-0,#111214);}
.ft-ppi-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-top:4px;}
.ft-ppi-tile{padding:5px 7px;border-radius:5px;background:var(--ft-bg-0,#111214);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));display:flex;flex-direction:column;gap:2px;}
.ft-ppi-k{font-size:10px;color:var(--ft-text-2,#9A968D);}.ft-ppi-v{font:600 10.8px ui-monospace,Consolas,monospace;color:var(--ft-text-1,#DED9CE);font-variant-numeric:tabular-nums;}
.ft-ppi-v.gpu{color:var(--ft-accent-hi,#72A6B9);}.ft-ppi-v.cpu{color:var(--ft-gold,#C49B5C);}.ft-ppi-v.ok{color:var(--ft-play-hi,#70AE90);}.ft-ppi-v.warn{color:var(--ft-danger,#B65B52);}
.ft-ppi-bar{display:flex;align-items:center;justify-content:space-between;gap:5px;padding-top:4px;}
.ft-ppi-btn{height:22px;padding:0 8px;border-radius:4px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-1,#DED9CE);font:600 10.4px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;}
.ft-ppi-btn:hover{border-color:var(--ft-accent-hi,#72A6B9);background:var(--ft-bg-3,#24282D);}.ft-ppi-btn.gold{border-color:rgba(196,155,92,.58);color:var(--ft-gold,#C49B5C);background:var(--ft-gold-bg,rgba(196,155,92,.16));}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建统一 FtPanelFrame 风格的粒子物理全核（刚体/柔体/布料/流体）双端调试面板（4 轮 +0/+0）。 */
export function createFtParticlePhysicsInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObject = typeof window !== 'undefined' ? window : null,
  windowManager = null, physicsStepper = null, physicsWorld = null,
  panelId = 'ft_particle_physics_inspector', title = '粒子物理双端调试器',
  initiallyOpen = false, initialSnapshot = null, initialParams = null,
  onOpenChange = null, onBackendChange = null, onParamsChange = null, onStepOnce = null,
} = {}) {
  let openState = Boolean(initiallyOpen), disposed = false;
  const params = {
    substeps: Math.max(1, Math.trunc(Number(initialParams?.substeps ?? FT_PARTICLE_INSPECTOR_DEFAULTS.substeps))),
    rigidStiffness: Number(initialParams?.rigidStiffness ?? FT_PARTICLE_INSPECTOR_DEFAULTS.rigidStiffness),
    softCompliance: Number(initialParams?.softCompliance ?? FT_PARTICLE_INSPECTOR_DEFAULTS.softCompliance),
    clothBendStiffness: Number(initialParams?.clothBendStiffness ?? FT_PARTICLE_INSPECTOR_DEFAULTS.clothBendStiffness),
    buoyancyDamping: Number(initialParams?.buoyancyDamping ?? FT_PARTICLE_INSPECTOR_DEFAULTS.buoyancyDamping),
  };
  function readLiveSnapshot(baseRaw = null) {
    const raw = baseRaw || physicsStepper?.getTelemetrySnapshot?.() || physicsStepper?.getStats?.() || physicsWorld?.getStats?.();
    if (!raw || typeof raw !== 'object') return raw;
    if (raw.fluidParticleCount === undefined && raw.waterCoupledCount === undefined && typeof physicsStepper?.getSoaBuffers === 'function') {
      const soa = physicsStepper.getSoaBuffers();
      const meta = soa?.metaPhase, cnt = Math.trunc(Number(soa?.particleCount ?? raw.particleCount ?? 0) || 0);
      let buoyant = 0, clothParticles = 0;
      if (meta && cnt > 0) {
        for (let i = 0; i < cnt; i += 1) {
          const fl = meta[i * 4];
          if ((fl & FT_PARTICLE_FLAG_BUOYANT) !== 0) buoyant += 1;
          if ((fl & FT_PARTICLE_FLAG_CLOTH) !== 0) clothParticles += 1;
        }
      }
      return { ...raw, buoyantParticleCount: raw.waterCouplingEnabled ? buoyant : 0, ...(raw.clothCount === undefined && raw.clothConstraintCount === undefined && clothParticles > 0 ? { clothCount: clothParticles } : {}) };
    }
    return raw;
  }

  let snap = normalizePhysicsSnapshot(
    initialSnapshot || readLiveSnapshot(),
    physicsStepper?.getBackend?.() || FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE,
  );
  let frame = null, statsHost = null, backendSeg = null, unsubTheme = null;
  const sliders = new Map();
  const el = (tag, attrs, ...children) => createDomEl(tag, { _doc: doc, ...(attrs || {}) }, ...children);

  function renderStats() {
    if (disposed || !doc || !statsHost) return;
    const isGpu = snap.activeBackend === FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE;
    frame?.setBadge?.(`${isGpu ? 'WebGPU' : 'CPU Worker'} · ${snap.particleCount}P`);
    clearDomChildren(statsHost);
    statsHost.append(
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, '步进计算后端'), el('span', { className: isGpu ? 'ft-ppi-v gpu' : 'ft-ppi-v cpu', dataset: { ftPpiBackend: '1' } }, isGpu ? 'WebGPU Compute' : 'CPU WorkerJob')),
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, '步进耗时 / GPU 约束'), el('span', { className: 'ft-ppi-v', dataset: { ftPpiStepMs: '1' } }, `${snap.stepMs.toFixed(2)} ms · ${snap.storageBufferCount}/8 SB`)),
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, '粒子刚体簇 (Rigid)'), el('span', { className: 'ft-ppi-v', dataset: { ftPpiRigid: '1' } }, `${snap.rigidClusterCount} 簇`)),
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, '柔体 / 布料 (Soft·Cloth)'), el('span', { className: 'ft-ppi-v', dataset: { ftPpiSoftCloth: '1' } }, `${snap.softBodyCount} 柔 · ${snap.clothUsesConstraints ? `${snap.clothConstraintCount} 布束` : `${snap.clothCount} 布`}`)),
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, '流体耦合 / 总粒子'), el('span', { className: 'ft-ppi-v gpu', dataset: { ftPpiFluidTotal: '1' } }, `${snap.fluidParticleCount}${snap.waterCouplingEnabled ? ' (水开)' : ''} / ${snap.particleCount}`)),
      el('div', { className: 'ft-ppi-tile' }, el('span', { className: 'ft-ppi-k' }, 'CPU/GPU 数值校验'), el('span', { className: snap.parityOk ? 'ft-ppi-v ok' : 'ft-ppi-v warn', dataset: { ftPpiParity: '1' } }, snap.parityLabel)),
    );
  }

  function setBackend(nextBackend, { emit = true } = {}) {
    const resolved = nextBackend === FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB
      ? FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB : FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE;
    physicsStepper?.setBackend?.(resolved);
    const live = readLiveSnapshot();
    snap = normalizePhysicsSnapshot(live ? { ...live, activeBackend: resolved } : { ...snap, activeBackend: resolved }, resolved);
    backendSeg?.setValue?.(resolved);
    renderStats();
    if (emit) onBackendChange?.(resolved, snap);
    return resolved;
  }

  function setParam(key, rawValue, { emit = true } = {}) {
    if (!Object.prototype.hasOwnProperty.call(FT_PARTICLE_INSPECTOR_DEFAULTS, key)) return null;
    const n = Number(rawValue);
    if (!Number.isFinite(n)) return params[key];
    params[key] = key === 'substeps' ? Math.max(1, Math.trunc(n)) : n;
    sliders.get(key)?.setValue?.(params[key]);
    if (key === 'substeps') { snap.substeps = params.substeps; physicsStepper?.setSubsteps?.(params.substeps); }
    if (key === 'buoyancyDamping') physicsStepper?.setWaterCoupling?.({ linearDrag: params.buoyancyDamping });
    if ((key === 'rigidStiffness' || key === 'softCompliance') && typeof physicsStepper?.getSoaBuffers === 'function') {
      const soa = physicsStepper.getSoaBuffers();
      const bData = soa?.bodyStateData, bCnt = Math.trunc(Number(soa?.bodyCount ?? 0) || 0);
      for (let b = 0; bData && b < bCnt; b += 1) {
        const base = b * FT_PARTICLE_BODY_STRIDE_FLOATS, bType = Math.trunc(bData[base + 2]);
        if (key === 'rigidStiffness' && bType === FT_PARTICLE_BODY_TYPES.RIGID_SHAPE_MATCHING) bData[base + 3] = Math.max(0.05, Math.min(1, params.rigidStiffness));
        if (key === 'softCompliance' && bType === FT_PARTICLE_BODY_TYPES.SOFT_VOLUME) bData[base + 3] = Math.max(0.05, Math.min(1, 1 - params.softCompliance * 15));
      }
    }
    physicsStepper?.setSolverParams?.({ ...params });
    physicsWorld?.setSolverParams?.({ ...params });
    if (emit) onParamsChange?.({ key, value: params[key], params: { ...params } });
    return params[key];
  }

  function resetParams() {
    for (const spec of SOLVER_SLIDERS) setParam(spec.key, FT_PARTICLE_INSPECTOR_DEFAULTS[spec.key]);
  }

  function syncFromSystems() {
    const live = readLiveSnapshot();
    if (live) { snap = normalizePhysicsSnapshot(live, snap.activeBackend); backendSeg?.setValue?.(snap.activeBackend); }
    renderStats();
  }

  function syncOpenClass() {
    if (!frame?.root) return;
    frame.root.classList?.toggle?.('open', openState);
    if (frame.root.style) frame.root.style.display = openState ? 'flex' : 'none';
  }

  if (doc && container) {
    injectPhysicsInspectorStyles(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj: windowObject, windowManager, panelId, title, icon: 'sphere', badge: 'WebGPU',
      className: 'ft-ppi-win', minWidth: 336, minHeight: 330,
      onReset: () => { setBackend(FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE); resetParams(); },
      onClose: () => { openState = false; syncOpenClass(); onOpenChange?.(false); },
    });
    if (frame.root?.dataset) frame.root.dataset.ftParticlePhysicsInspector = '1';
    const bodyWrap = el('div', { className: 'ft-ppi-body' });

    const bkSec = createFtCollapsibleSection({ doc, title: '双端计算步进器与四态统计', icon: 'sliders', badge: '可热切', defaultOpen: true, onReset: () => setBackend(FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE) });
    backendSeg = createFtSegmentedGroup({
      doc, fieldKey: 'particlePhysicsBackend', value: snap.activeBackend,
      options: [{ value: FT_PARTICLE_INSPECTOR_BACKENDS.WEBGPU_COMPUTE, label: 'WebGPU Compute (默认)' }, { value: FT_PARTICLE_INSPECTOR_BACKENDS.CPU_WORKER_JOB, label: 'CPU WorkerJob' }],
      onChange: (v) => setBackend(v),
    });
    statsHost = el('div', { className: 'ft-ppi-grid', dataset: { ftPpiStatsGrid: '1' } });
    bkSec.body.append(backendSeg.element, statsHost);

    const paramSec = createFtCollapsibleSection({ doc, title: '刚体 / 柔体 / 布料 / 浮力求解参数', icon: 'spark', defaultOpen: true, onReset: () => resetParams() });
    for (const spec of SOLVER_SLIDERS) {
      const ctrl = createFtSliderRow({ doc, label: spec.label, value: params[spec.key], min: spec.min, max: spec.max, step: spec.step, defaultValue: FT_PARTICLE_INSPECTOR_DEFAULTS[spec.key], fieldKey: spec.key, onInput: (v) => setParam(spec.key, v) });
      sliders.set(spec.key, ctrl);
      paramSec.body.appendChild(ctrl.row);
    }
    const bar = el('div', { className: 'ft-ppi-bar' },
      el('button', { type: 'button', className: 'ft-ppi-btn', dataset: { ftPpiRefresh: '1' }, onClick: () => syncFromSystems() }, createFtIcon('refresh', { doc, size: 11 }), '刷新统计'),
      el('button', { type: 'button', className: 'ft-ppi-btn gold', dataset: { ftPpiStepOnce: '1' }, onClick: () => { physicsStepper?.step?.(1 / 60); onStepOnce?.(params); syncFromSystems(); } }, createFtIcon('step', { doc, size: 11 }), '单步步进'));
    paramSec.body.appendChild(bar);

    bodyWrap.append(bkSec.section, paramSec.section);
    frame.body.appendChild(bodyWrap);
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed) renderStats(); });
    syncOpenClass(); renderStats();
  }

  return {
    get root() { return frame?.root || null; }, get frame() { return frame; },
    open() { if (disposed) return false; openState = true; syncOpenClass(); syncFromSystems(); onOpenChange?.(true); return true; },
    close() { if (disposed) return false; openState = false; syncOpenClass(); onOpenChange?.(false); return false; },
    toggle() { return openState ? this.close() : this.open(); }, isOpen: () => openState,
    setBackend, setParam, resetParams, syncFromSystems,
    updateSnapshot(raw) { snap = normalizePhysicsSnapshot(raw, snap.activeBackend); backendSeg?.setValue?.(snap.activeBackend); renderStats(); },
    getState: () => ({ open: openState, backend: snap.activeBackend, params: { ...params }, snapshot: { ...snap } }),
    dispose() {
      if (disposed) return;
      disposed = true; unsubTheme?.(); unsubTheme = null;
      for (const ctrl of sliders.values()) ctrl.dispose?.();
      sliders.clear();
      frame?.dispose?.(); frame = null; statsHost = null; backendSeg = null;
    },
  };
}

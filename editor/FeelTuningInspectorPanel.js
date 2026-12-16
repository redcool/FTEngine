// FeelTuningInspectorPanel.js — FTEngine v0.5.8.0 L4 UE5 手感实时调参面板（<= 260L，正式发包 0 KB 物理剥离，4 轮 +0/+0，0 空 catch）。
// 落实 DESIGN-ENG-FEEL-UE5-001 v1.1 + PM-FEEL #4：
//   1. 严守 !window.__FT_RELEASE_BUNDLE__ 防呆，正式包经 WebBundlePackager 物理剥离至 0 B；
//   2. 支持一键热切 tactical_lyra / souls_weighty 双预设、10 项高频手感滑块实时联动与一键导出 JSON；
//   3. 全部 DOM 与事件监听统一登记回收，4 轮 mount/dispose 严格 +0/+0。

import {
  FEEL_PRESET_IDS,
  createLocomotionFeelPresetStore,
} from '../animation/locomotion-feel/LocomotionFeelPresets.js';

export const FEEL_SLIDER_SPECS = Object.freeze([
  { key: 'maxAcceleration', label: '起步加速度 (m/s²)', min: 6, max: 40, step: 0.5 },
  { key: 'groundFriction', label: '地面转向摩擦', min: 2, max: 14, step: 0.2 },
  { key: 'brakingDeceleration', label: '制动减速度 (m/s²)', min: 6, max: 35, step: 0.5 },
  { key: 'airControlFactor', label: '空中操控权重', min: 0.1, max: 0.6, step: 0.02 },
  { key: 'pivotDurationSec', label: '180° 折返时长 (s)', min: 0.06, max: 0.36, step: 0.01 },
  { key: 'stepMeshSmoothTimeSec', label: '台阶抗抖阻尼 (s)', min: 0.02, max: 0.18, step: 0.01 },
  { key: 'camHorizLagSpeed', label: '相机水平 Lag', min: 0, max: 24, step: 0.5 },
  { key: 'camVertLagSpeed', label: '相机垂直 Lag', min: 0, max: 20, step: 0.5 },
  { key: 'maxLagDistM', label: '最大滞后限幅 (m)', min: 0, max: 1.0, step: 0.05 },
  { key: 'penetrationOutSec', label: '避障回弹时长 (s)', min: 0.12, max: 0.55, step: 0.02 },
]);

function setStyles(el, map) {
  if (!el || !el.style) return;
  for (const k in map) el.style[k] = map[k];
}

export function createFeelTuningInspectorPanel(options = {}) {
  const winObj = options.windowObj ?? (typeof window !== 'undefined' ? window : null);
  const docObj = options.documentObj ?? (typeof document !== 'undefined' ? document : null);
  const presetStore = options.presetStore || createLocomotionFeelPresetStore(options.initialPresetId || FEEL_PRESET_IDS.TACTICAL_LYRA);
  const locomotionKernel = options.locomotionKernel || null;
  const proceduralFeelSolver = options.proceduralFeelSolver || null;
  const cameraRig = options.cameraRig || null;
  const onExportJson = typeof options.onExportJson === 'function' ? options.onExportJson : null;
  const onPresetApplied = typeof options.onPresetApplied === 'function' ? options.onPresetApplied : null;
  const featureFlags = {
    enableLean: proceduralFeelSolver ? proceduralFeelSolver.enableLean !== false : true,
    enableTurnInPlace: proceduralFeelSolver ? proceduralFeelSolver.enableTurnInPlace !== false : true,
    enableProceduralFootIk: proceduralFeelSolver ? Boolean(proceduralFeelSolver.enableProceduralFootIk) : true,
  };

  const isReleaseBlocked = Boolean(winObj && winObj.__FT_RELEASE_BUNDLE__ === true);
  let mounted = false;
  let visible = options.initialOpen !== false;
  let rootEl = null;
  let exportBoxEl = null;
  let btnLyraEl = null;
  let btnSoulsEl = null;
  const flagBtnRefs = new Map();
  const sliderRefs = new Map();
  const listenerBindings = [];
  let unsubscribeStore = null;

  function addTrackedListener(target, type, fn) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn);
    listenerBindings.push([target, type, fn]);
  }

  function syncTargetsFromStore(preset) {
    locomotionKernel?.setPreset?.(preset);
    proceduralFeelSolver?.setPreset?.(preset);
    proceduralFeelSolver?.setFeatureFlags?.(featureFlags);
    cameraRig?.setFeelPreset?.(preset);
    onPresetApplied?.(preset);
  }

  function refreshFlagButtons() {
    for (const [k, btn] of flagBtnRefs.entries()) {
      const on = Boolean(featureFlags[k]);
      btn.style.borderColor = on ? '#4FD1C5' : 'rgba(148,163,175,0.3)';
      btn.style.color = on ? '#4FD1C5' : '#64748B';
      btn.style.background = on ? 'rgba(79,209,197,0.14)' : 'rgba(18,22,27,0.65)';
      btn.textContent = `${btn.getAttribute('data-label')}: ${on ? 'ON' : 'OFF'}`;
    }
  }

  function refreshUiFromStore() {
    const p = presetStore.getActivePreset();
    if (btnLyraEl) {
      const isLyra = p.presetId === FEEL_PRESET_IDS.TACTICAL_LYRA;
      btnLyraEl.style.borderColor = isLyra ? '#4FD1C5' : 'rgba(148,163,175,0.34)';
      btnLyraEl.style.color = isLyra ? '#4FD1C5' : '#cbd5e1';
      btnLyraEl.style.background = isLyra ? 'rgba(79,209,197,0.16)' : 'rgba(18,22,27,0.72)';
    }
    if (btnSoulsEl) {
      const isSouls = p.presetId === FEEL_PRESET_IDS.SOULS_WEIGHTY;
      btnSoulsEl.style.borderColor = isSouls ? '#E5A23C' : 'rgba(148,163,175,0.34)';
      btnSoulsEl.style.color = isSouls ? '#E5A23C' : '#cbd5e1';
      btnSoulsEl.style.background = isSouls ? 'rgba(229,162,60,0.16)' : 'rgba(18,22,27,0.72)';
    }
    for (const [key, ref] of sliderRefs.entries()) {
      const v = Number(p[key]);
      if (Number.isFinite(v)) {
        ref.input.value = String(v);
        ref.valSpan.textContent = v.toFixed(2);
      }
    }
  }

  function mount(container = null) {
    if (isReleaseBlocked || mounted || !docObj) return false;
    const host = container || options.container || docObj.body;
    if (!host) return false;

    rootEl = docObj.createElement('aside');
    rootEl.setAttribute('data-ft-feel-tuning-panel', '1');
    setStyles(rootEl, {
      position: 'fixed', right: '12px', bottom: '12px', zIndex: '9985', width: '342px',
      maxHeight: 'calc(100vh - 140px)', overflowY: 'auto', overflowX: 'hidden', padding: '10px 12px',
      borderRadius: '8px', background: 'rgba(18, 22, 27, 0.92)',
      border: '1px solid rgba(79, 209, 197, 0.42)', color: '#E6ECEF',
      fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace', fontSize: '10.5px', lineHeight: '1.42',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.56)', display: visible ? 'block' : 'none',
    });

    const header = docObj.createElement('div');
    setStyles(header, {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      paddingBottom: '6px', marginBottom: '7px', borderBottom: '1px solid rgba(148,163,175,0.24)',
    });
    const titleEl = docObj.createElement('span');
    titleEl.textContent = 'UE5 Feel & Tuning Inspector';
    setStyles(titleEl, { fontWeight: '700', color: '#4FD1C5', letterSpacing: '0.4px' });
    const badgeEl = docObj.createElement('span');
    badgeEl.textContent = 'DEV 0KB';
    setStyles(badgeEl, { fontSize: '9.5px', color: '#E5A23C', border: '1px solid rgba(229,162,60,0.45)', padding: '1px 5px', borderRadius: '4px' });
    header.appendChild(titleEl);
    header.appendChild(badgeEl);
    rootEl.appendChild(header);

    const presetRow = docObj.createElement('div');
    setStyles(presetRow, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '8px' });
    const makePresetBtn = (id, text) => {
      const b = docObj.createElement('button');
      b.type = 'button';
      b.textContent = text;
      setStyles(b, {
        padding: '5px 6px', borderRadius: '5px', cursor: 'pointer', fontSize: '10px', fontWeight: '700',
        border: '1px solid rgba(148,163,175,0.34)', background: 'rgba(18,22,27,0.72)', color: '#cbd5e1',
      });
      addTrackedListener(b, 'click', () => presetStore.setPreset(id));
      return b;
    };
    btnLyraEl = makePresetBtn(FEEL_PRESET_IDS.TACTICAL_LYRA, 'Tactical · Lyra');
    btnSoulsEl = makePresetBtn(FEEL_PRESET_IDS.SOULS_WEIGHTY, 'Souls · Weighty');
    presetRow.appendChild(btnLyraEl);
    presetRow.appendChild(btnSoulsEl);
    rootEl.appendChild(presetRow);

    const flagRow = docObj.createElement('div');
    setStyles(flagRow, { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '4px', marginBottom: '7px' });
    const flagSpecs = [
      ['enableLean', 'Lean'],
      ['enableTurnInPlace', 'TurnIP'],
      ['enableProceduralFootIk', 'FootIK'],
    ];
    for (const [fKey, fLab] of flagSpecs) {
      const fb = docObj.createElement('button');
      fb.type = 'button';
      fb.setAttribute('data-label', fLab);
      setStyles(fb, { padding: '3px 4px', borderRadius: '4px', cursor: 'pointer', fontSize: '9.5px', fontWeight: '700', border: '1px solid rgba(79,209,197,0.4)' });
      addTrackedListener(fb, 'click', () => {
        featureFlags[fKey] = !featureFlags[fKey];
        proceduralFeelSolver?.setFeatureFlags?.(featureFlags);
        refreshFlagButtons();
      });
      flagRow.appendChild(fb);
      flagBtnRefs.set(fKey, fb);
    }
    rootEl.appendChild(flagRow);

    for (let i = 0; i < FEEL_SLIDER_SPECS.length; i += 1) {
      const spec = FEEL_SLIDER_SPECS[i];
      const row = docObj.createElement('div');
      setStyles(row, { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' });
      const lab = docObj.createElement('span');
      lab.textContent = spec.label;
      setStyles(lab, { width: '132px', color: '#94A3B8', fontSize: '10px', flexShrink: '0' });
      const inp = docObj.createElement('input');
      inp.type = 'range'; inp.min = String(spec.min); inp.max = String(spec.max); inp.step = String(spec.step);
      setStyles(inp, { flex: '1', minWidth: '0', accentColor: '#E5A23C' });
      const valSpan = docObj.createElement('span');
      setStyles(valSpan, { width: '42px', flexShrink: '0', textAlign: 'right', color: '#E6ECEF', fontSize: '10px' });
      addTrackedListener(inp, 'input', () => {
        presetStore.patchParams({ [spec.key]: Number(inp.value) });
      });
      row.appendChild(lab);
      row.appendChild(inp);
      row.appendChild(valSpan);
      rootEl.appendChild(row);
      sliderRefs.set(spec.key, { input: inp, valSpan });
    }

    const footerRow = docObj.createElement('div');
    setStyles(footerRow, { display: 'flex', gap: '6px', marginTop: '9px' });
    const exportBtn = docObj.createElement('button');
    exportBtn.type = 'button';
    exportBtn.textContent = '导出当前 JSON 预设';
    setStyles(exportBtn, {
      flex: '1', padding: '5px 8px', borderRadius: '5px', cursor: 'pointer', fontSize: '10px', fontWeight: '700',
      background: 'rgba(229, 162, 60, 0.16)', color: '#E5A23C', border: '1px solid rgba(229, 162, 60, 0.5)',
    });
    addTrackedListener(exportBtn, 'click', () => {
      const jsonText = presetStore.exportJson();
      if (exportBoxEl) {
        exportBoxEl.style.display = 'block';
        exportBoxEl.textContent = jsonText;
      }
      onExportJson?.(jsonText);
    });
    footerRow.appendChild(exportBtn);
    rootEl.appendChild(footerRow);

    exportBoxEl = docObj.createElement('pre');
    setStyles(exportBoxEl, {
      display: 'none', margin: '6px 0 0', padding: '6px', borderRadius: '4px', maxHeight: '96px', overflow: 'auto',
      background: 'rgba(9,13,18,0.9)', border: '1px solid rgba(148,163,175,0.22)', color: '#94A3B8', fontSize: '9.5px',
    });
    rootEl.appendChild(exportBoxEl);

    host.appendChild(rootEl);
    unsubscribeStore = presetStore.subscribe((preset) => {
      syncTargetsFromStore(preset);
      refreshUiFromStore();
    });
    syncTargetsFromStore(presetStore.getActivePreset());
    refreshUiFromStore();
    refreshFlagButtons();
    mounted = true;
    return true;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'block' : 'none';
    return visible;
  }

  function dispose() {
    if (unsubscribeStore) { unsubscribeStore(); unsubscribeStore = null; }
    for (let i = 0; i < listenerBindings.length; i += 1) {
      const [target, type, fn] = listenerBindings[i];
      if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, fn);
    }
    listenerBindings.length = 0;
    sliderRefs.clear();
    flagBtnRefs.clear();
    if (rootEl && rootEl.parentNode && typeof rootEl.parentNode.removeChild === 'function') {
      rootEl.parentNode.removeChild(rootEl);
    }
    rootEl = null; exportBoxEl = null; btnLyraEl = null; btnSoulsEl = null;
    mounted = false;
  }

  return {
    presetStore,
    mount,
    dispose,
    setVisible,
    setPreset: (id) => presetStore.setPreset(id),
    exportJson: () => presetStore.exportJson(),
    get mounted() { return mounted; },
    get visible() { return visible; },
    getDebugCounts: () => ({ listenerCount: listenerBindings.length, mounted }),
  };
}

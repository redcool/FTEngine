// FtPhysicalLensInspectorView.js — FTPhysicalLensCamera 物理透镜相机宋韵检视视图与独立面板（<=260L · 0 innerHTML · 0 旧深蓝 · 0 Emoji · 0 裸 THREE.* · 4 轮 +0/+0 · --release 0 B）。
// 遵循「以数据为交集」原则：仅消费 ft.camera.physical-lens-state/v1 参数契约与 editor/ui-core 原语，零跨层硬依赖 L0/L2。

import { injectFtUiTokens, subscribeFtUiTheme } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSegmentedGroup, createFtSliderRow, createFtToggleRow } from './ui-core/FtUiControls.js';
import { createFtComponentCard } from './FtInspectorGameObjectHeader.js';

export const FT_PHYSICAL_LENS_UI_SCHEMA = 'ft.camera.physical-lens-state/v1';

export const FT_CAMERA_TYPE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'pinhole', label: '经典小孔 (FTCamera)' }),
  Object.freeze({ value: 'physical_lens', label: '物理透镜 (FTPhysicalLens)' }),
]);

export const FT_LENS_PROJECTION_MODELS = Object.freeze([
  Object.freeze({ value: 'pinhole', label: 'Pinhole' }),
  Object.freeze({ value: 'panini', label: 'Panini' }),
  Object.freeze({ value: 'fisheye', label: 'Fisheye' }),
  Object.freeze({ value: 'cylindrical', label: 'Cylindr' }),
]);

export const FT_LENS_SENSOR_PRESETS = Object.freeze({
  full_frame: Object.freeze({ id: 'full_frame', label: 'Full Frame (36×24mm)', widthMm: 36, heightMm: 24 }),
  super35:    Object.freeze({ id: 'super35',    label: 'Super 35 (24.9×18.7mm)', widthMm: 24.89, heightMm: 18.66 }),
  imax:       Object.freeze({ id: 'imax',       label: 'IMAX 70mm (70.4×52.6mm)', widthMm: 70.41, heightMm: 52.63 }),
});

const mkPreset = (id, label, sensorId, lensModel, focalLengthMm, fStop, focusDistanceM, anamorphicRatio, catsEyeVignette, chromaticAberration, apertureJitterFrames, apertureBlades, distortionK1, localLensMode = 'none', rackFocusSpeed = 6.0) => Object.freeze({
  id, label, sensorId, lensModel, focalLengthMm, fStop, focusDistanceM, anamorphicRatio,
  catsEyeVignette, chromaticAberration, apertureJitterFrames, apertureBlades, distortionK1, localLensMode, rackFocusSpeed,
});

export const FT_PHYSICAL_LENS_PRESETS = Object.freeze({
  '24mm_wide_panini':       mkPreset('24mm_wide_panini',       '24mm 超广角 Panini 抗拉伸',      'full_frame', 'panini',      24,  4.0, 12.0, 1.0, 0.15, 0.12,  1, 7, -0.04, 'none',          6.0),
  '50mm_anamorphic_cinema': mkPreset('50mm_anamorphic_cinema', '50mm 电影变形宽银幕',           'super35',    'pinhole',     50,  2.0,  6.0, 1.8, 0.48, 0.28,  8, 6, -0.02, 'none',          5.0),
  '85mm_portrait_bokeh':    mkPreset('85mm_portrait_bokeh',    '85mm 人像柔焦散景',             'full_frame', 'pinhole',     85,  1.4,  3.2, 1.0, 0.35, 0.15, 12, 9,  0.00, 'none',          4.5),
  '14mm_fisheye_dome':      mkPreset('14mm_fisheye_dome',      '14mm 穹顶球面鱼眼',             'full_frame', 'fisheye',     14,  5.6,  8.0, 1.0, 0.22, 0.32,  1, 7, -0.18, 'none',          8.0),
  'sniper_scope_lens':      mkPreset('sniper_scope_lens',      '狙击瞄准镜局部透镜 (Eyebox)',    'full_frame', 'pinhole',    135,  2.8, 45.0, 1.0, 0.65, 0.22,  4, 8,  0.05, 'sniper_scope', 10.0),
  'convex_rear_mirror':     mkPreset('convex_rear_mirror',     '车载凸面后视镜 (Cylindrical)',   'full_frame', 'cylindrical', 18,  8.0, 10.0, 1.0, 0.10, 0.08,  1, 7, -0.14, 'convex_mirror', 12.0),
});

export const FT_LOCAL_LENS_MODES = Object.freeze([
  Object.freeze({ value: 'none', label: '关闭 (全屏主相机)' }),
  Object.freeze({ value: 'sniper_scope', label: '狙击镜 Dual-PiP + Eyebox' }),
  Object.freeze({ value: 'convex_mirror', label: '车载凸面后视镜' }),
  Object.freeze({ value: 'crystal_orb', label: '魔法水晶球折射' }),
]);

/** 根据传感器画幅高度与物理焦距精确换算等效垂直 FOV（度）。 */
export function computePhysicalVerticalFovDeg(focalLengthMm = 50, sensorId = 'full_frame') {
  const sensor = FT_LENS_SENSOR_PRESETS[sensorId] || FT_LENS_SENSOR_PRESETS.full_frame;
  const f = Math.max(4, Number(focalLengthMm) || 50);
  return Number(((2 * Math.atan(sensor.heightMm / (2 * f)) * 180) / Math.PI).toFixed(1));
}

export function normalizePhysicalLensState(raw = null) {
  const base = FT_PHYSICAL_LENS_PRESETS['50mm_anamorphic_cinema'];
  const src = (raw && typeof raw === 'object') ? raw : {};
  const presetId = FT_PHYSICAL_LENS_PRESETS[src.presetId] ? src.presetId : base.id;
  const p = FT_PHYSICAL_LENS_PRESETS[presetId];
  const numOr = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  return {
    $schema: FT_PHYSICAL_LENS_UI_SCHEMA,
    cameraType: src.cameraType === 'physical_lens' ? 'physical_lens' : 'pinhole',
    presetId,
    sensorId: FT_LENS_SENSOR_PRESETS[src.sensorId] ? src.sensorId : p.sensorId,
    lensModel: ['pinhole', 'panini', 'fisheye', 'cylindrical'].includes(src.lensModel) ? src.lensModel : p.lensModel,
    focalLengthMm: numOr(src.focalLengthMm, p.focalLengthMm),
    fStop: numOr(src.fStop, p.fStop),
    focusDistanceM: numOr(src.focusDistanceM, p.focusDistanceM),
    anamorphicRatio: numOr(src.anamorphicRatio, p.anamorphicRatio),
    catsEyeVignette: numOr(src.catsEyeVignette, p.catsEyeVignette),
    chromaticAberration: numOr(src.chromaticAberration, p.chromaticAberration),
    apertureJitterFrames: Math.max(1, Math.min(16, Math.round(numOr(src.apertureJitterFrames, p.apertureJitterFrames)))),
    apertureBlades: Math.max(5, Math.min(9, Math.round(numOr(src.apertureBlades, p.apertureBlades)))),
    localLensMode: FT_LOCAL_LENS_MODES.some((m) => m.value === src.localLensMode) ? src.localLensMode : p.localLensMode,
    rackFocusEnabled: Boolean(src.rackFocusEnabled),
    rackFocusSpeed: numOr(src.rackFocusSpeed, p.rackFocusSpeed),
  };
}

const mk = (doc, tag, cls = '', txt = null) => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
};

function appendSelectRow(doc, parent, labelText, options, selectedValue, fieldKey, onChange) {
  const row = mk(doc, 'div', '');
  row.style.cssText = 'display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:6px;margin-bottom:4px;';
  if (row.dataset) { row.dataset.ftCtrlRow = 'select'; row.dataset.ftSearchText = `${labelText} ${fieldKey}`.toLowerCase(); row.dataset.ftModified = '1'; }
  const sel = mk(doc, 'select', 'ft-insp-sel');
  if (sel.dataset) sel.dataset.ftInspField = fieldKey;
  for (const o of options) sel.appendChild(Object.assign(mk(doc, 'option', '', o.label), { value: o.value, selected: o.value === selectedValue }));
  sel.addEventListener?.('change', () => onChange?.(sel.value));
  row.appendChild(mk(doc, 'label', '', labelText)); row.appendChild(sel);
  parent.appendChild(row);
  return sel;
}

/** 将 FTCamera ↔ FTPhysicalLensCamera 切换与完整物理透镜参数卡片渲染进相机检视栈（零 innerHTML / 零旧深蓝 / 零 Emoji）。 */
export function renderPhysicalLensInspectorSection({
  doc, bodyEl, selection = {}, updateSelection = null, appendSlider = null, onCameraChange = null, refresh = null,
} = {}) {
  if (!doc || !bodyEl) return null;
  injectFtUiTokens(doc);
  const state = normalizePhysicalLensState({
    ...(selection.physicalLens || {}),
    cameraType: selection.cameraType || selection.physicalLens?.cameraType || 'pinhole',
  });
  const presetDef = FT_PHYSICAL_LENS_PRESETS[state.presetId] || FT_PHYSICAL_LENS_PRESETS['50mm_anamorphic_cinema'];
  const disposers = [];

  const emitLens = (patch, { rebuild = false } = {}) => {
    const nextLens = normalizePhysicalLensState({ ...state, ...patch });
    const nextFov = nextLens.cameraType === 'physical_lens'
      ? computePhysicalVerticalFovDeg(nextLens.focalLengthMm, nextLens.sensorId) : selection.fovDeg;
    const camPatch = {
      cameraType: nextLens.cameraType, physicalLens: nextLens,
      ...(nextLens.cameraType === 'physical_lens' ? { fovDeg: nextFov } : {}),
    };
    const nextSel = updateSelection ? updateSelection(camPatch) : { ...selection, ...camPatch };
    onCameraChange?.(nextSel.id ?? 'main_game_camera', camPatch, nextSel);
    if (rebuild) refresh?.();
    return nextLens;
  };

  const eqFov = computePhysicalVerticalFovDeg(state.focalLengthMm, state.sensorId);
  const comp = createFtComponentCard({
    doc, title: 'FTPhysicalLens · 物理透镜', icon: 'focus',
    badge: state.cameraType === 'physical_lens' ? `${state.lensModel} · ${eqFov}°` : 'FTCamera 小孔',
    componentType: 'FtPhysicalLensCamera',
    onReset: state.cameraType === 'physical_lens'
      ? () => emitLens({ ...presetDef, cameraType: 'physical_lens', presetId: presetDef.id }, { rebuild: true }) : null,
  });
  if (comp.card.dataset) comp.card.dataset.ftPhysicalLensCard = '1';
  const sec = comp.body;

  // 1) 相机模型切换：经典小孔 FTCamera ↔ 物理透镜 FTPhysicalLensCamera（严格并行零破坏）
  const modeSeg = createFtSegmentedGroup({
    doc, options: FT_CAMERA_TYPE_OPTIONS, value: state.cameraType, fieldKey: 'camera.cameraType', maxInline: 2,
    onChange: (v) => emitLens({ cameraType: v }, { rebuild: true }),
  });
  sec.appendChild(modeSeg.element);

  if (state.cameraType !== 'physical_lens') {
    const hint = mk(doc, 'div', 'ft-insp-meta', '当前使用经典小孔 FTCamera（零光学畸变/最高实时帧率）。切至「物理透镜」可启用 Panini/鱼眼曲面投影、4~16 帧光圈抖动真景深与电影宽银幕散景。');
    if (hint.dataset) hint.dataset.ftPhysicalLensPinholeHint = '1';
    sec.appendChild(hint); bodyEl.appendChild(comp.card);
    return { card: comp.card, state, dispose: () => disposers.splice(0).forEach((fn) => fn?.()) };
  }

  // 2) 6 套工业镜头预设 + 画幅 + 曲面投影模式（4 项单行分段）
  const presetOpts = Object.values(FT_PHYSICAL_LENS_PRESETS).map((p) => ({ value: p.id, label: p.label }));
  appendSelectRow(doc, sec, '镜头预设', presetOpts, state.presetId, 'lens.presetId', (pid) => {
    const p = FT_PHYSICAL_LENS_PRESETS[pid];
    if (p) emitLens({ ...p, presetId: p.id, cameraType: 'physical_lens' }, { rebuild: true });
  });
  const sensorOpts = Object.values(FT_LENS_SENSOR_PRESETS).map((s) => ({ value: s.id, label: s.label }));
  appendSelectRow(doc, sec, '传感器画幅', sensorOpts, state.sensorId, 'lens.sensorId', (sid) => emitLens({ sensorId: sid }, { rebuild: true }));
  const projSeg = createFtSegmentedGroup({
    doc, options: FT_LENS_PROJECTION_MODELS, value: state.lensModel, fieldKey: 'lens.lensModel', maxInline: 4,
    onChange: (m) => emitLens({ lensModel: m }, { rebuild: true }),
  });
  sec.appendChild(projSeg.element);

  // 3) 物理光学参数滑块（全部带无硬截断自由输入与金亮 ↺）
  const addSlider = (label, val, min, max, step, key, defVal, onVal) => {
    if (typeof appendSlider === 'function') { appendSlider(sec, label, val, min, max, step, onVal, key, defVal); return; }
    const ctl = createFtSliderRow({ doc, label, value: val, min, max, step, defaultValue: defVal, fieldKey: key, onInput: onVal });
    disposers.push(ctl.dispose); sec.appendChild(ctl.row);
  };
  addSlider('焦距 Focal(mm)', state.focalLengthMm, 14, 200, 1, 'lens.focalLengthMm', presetDef.focalLengthMm, (v) => emitLens({ focalLengthMm: v }));
  addSlider('光圈 f-Stop', state.fStop, 1.2, 22, 0.1, 'lens.fStop', presetDef.fStop, (v) => emitLens({ fStop: v }));
  addSlider('对焦距离(m)', state.focusDistanceM, 0.5, 120, 0.25, 'lens.focusDistanceM', presetDef.focusDistanceM, (v) => emitLens({ focusDistanceM: v }));
  addSlider('挤压比 Anam', state.anamorphicRatio, 1.0, 2.0, 0.05, 'lens.anamorphicRatio', presetDef.anamorphicRatio, (v) => emitLens({ anamorphicRatio: v }));
  addSlider('猫眼口径蚀', state.catsEyeVignette, 0.0, 1.0, 0.02, 'lens.catsEyeVignette', presetDef.catsEyeVignette, (v) => emitLens({ catsEyeVignette: v }));
  addSlider('径向色散 CA', state.chromaticAberration, 0.0, 1.0, 0.02, 'lens.chromaticAberration', presetDef.chromaticAberration, (v) => emitLens({ chromaticAberration: v }));
  addSlider('光圈累积帧数', state.apertureJitterFrames, 1, 16, 1, 'lens.apertureJitterFrames', presetDef.apertureJitterFrames, (v) => emitLens({ apertureJitterFrames: Math.round(v) }));

  // 4) 追焦开关、局部光学透镜与光学读数
  const rackTog = createFtToggleRow({
    doc, label: 'Rack Focus 自动追焦', checked: state.rackFocusEnabled, defaultValue: false, fieldKey: 'lens.rackFocusEnabled',
    onChange: (v) => emitLens({ rackFocusEnabled: v }),
  });
  sec.appendChild(rackTog.row);
  appendSelectRow(doc, sec, '局部透镜', FT_LOCAL_LENS_MODES, state.localLensMode, 'lens.localLensMode', (m) => emitLens({ localLensMode: m }));
  const readout = mk(doc, 'div', 'ft-insp-meta', `等效垂直 FOV ${eqFov}° · ${state.apertureBlades} 叶片光圈 · ${state.apertureJitterFrames > 1 ? `Halton ${state.apertureJitterFrames} 帧累积` : '实时单帧后效'}`);
  if (readout.dataset) readout.dataset.ftPhysicalLensReadout = '1';
  sec.appendChild(readout); bodyEl.appendChild(comp.card);
  return { card: comp.card, state, dispose: () => disposers.splice(0).forEach((fn) => fn?.()) };
}

/** 创建独立 FtPanelFrame 封装的物理透镜相机调试面板（支持 3 主题同步与 4 轮 +0/+0 零泄漏）。 */
export function createFtPhysicalLensInspectorPanel({
  container = typeof document !== 'undefined' ? document.body : null,
  doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null),
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null, panelId = 'ft_physical_lens_inspector', initiallyOpen = false,
  initialState = null, onChange = null,
} = {}) {
  let disposed = false, isOpen = Boolean(initiallyOpen), unsubTheme = null, viewHandle = null, frame = null;
  let selection = { id: 'main_game_camera', kind: 'camera', cameraType: 'physical_lens', physicalLens: normalizePhysicalLensState({ cameraType: 'physical_lens', ...(initialState || {}) }) };

  function render() {
    if (disposed || !frame?.body || !doc) return;
    viewHandle?.dispose?.();
    while (frame.body.firstChild) frame.body.removeChild(frame.body.firstChild);
    viewHandle = renderPhysicalLensInspectorSection({
      doc, bodyEl: frame.body, selection,
      updateSelection: (p) => { selection = { ...selection, ...p }; return selection; },
      onCameraChange: (_id, patch) => onChange?.(patch.physicalLens, patch),
      refresh: () => render(),
    });
  }

  if (doc && container) {
    injectFtUiTokens(doc);
    frame = createFtPanelFrame({
      container, doc, windowObj, panelId, title: '物理透镜相机 · FTPhysicalLens', icon: 'camera',
      windowManager, minWidth: 288, minHeight: 220, maxWidth: 480, onClose: () => { isOpen = false; },
    });
    if (frame.root?.style) frame.root.style.display = isOpen ? 'flex' : 'none';
    unsubTheme = subscribeFtUiTheme(() => { if (!disposed && isOpen) render(); });
    if (isOpen) render();
  }

  return {
    open() { if (disposed) return false; isOpen = true; if (frame?.root?.style) frame.root.style.display = 'flex'; render(); return true; },
    close() { if (disposed) return false; isOpen = false; if (frame?.root?.style) frame.root.style.display = 'none'; return true; },
    isOpen: () => isOpen,
    getState: () => normalizePhysicalLensState({ ...(selection.physicalLens || {}), cameraType: selection.cameraType }),
    setState(patch = {}) { selection = { ...selection, cameraType: patch.cameraType ?? selection.cameraType, physicalLens: normalizePhysicalLensState({ ...(selection.physicalLens || {}), ...patch }) }; if (isOpen) render(); },
    get root() { return frame?.root || null; },
    dispose() {
      if (disposed) return;
      disposed = true;
      viewHandle?.dispose?.(); viewHandle = null; unsubTheme?.(); unsubTheme = null; frame?.dispose?.(); frame = null;
    },
  };
}

// RenderDebugInspectorPanel.js — FTEditor 2.0 统一渲染/抗锯齿/光照/全局 FT_PBR 可折叠实时调参面板（FTEngine v0.6.7.0 · <=450L）。
// 绝对红线：位于 editor/ 内，正式发包经 WebBundlePackager / ReleaseBundleAuditor 强制 0 KB 物理剥离；零外网 CDN。

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

export const DEFAULT_RENDER_DEBUG_STATE = Object.freeze({
  sunIntensity: 1.5, hemiIntensity: 0.9, shMode: 'SH16_Radiance', shIntensity: 1.0, iblIntensity: 1.20,
  shadowsEnabled: true, shadowBias: -0.0005, fogEnabled: true, fogDensity: 0.012, cloudResolution: 64, cloudIntensity: 1.0,
  // v0.6.7.0：默认关闭 4× MSAA 省 ~75% RT 显存，启用 Half-Pixel Offset FXAA 3.11 Console
  postProcessEnabled: true, bloomEnabled: true, bloomThreshold: 1.19, bloomIntensity: 0.26,
  gtaoEnabled: false, gtaoIntensity: 0.72, dofEnabled: false, lutEnabled: true, lutIntensity: 0.9,
  exposure: 1.06, qualityTier: 'high', drsScale: 1.0, aaEdgeLumaEnabled: true, msaaSamples: 0,
  rainWetness: 0.0, snowAmount: 0.0, detailNormalStrength: 0.0, sssStrength: 0.0, ditherOpacity: 1.0, interiorFloor: 0.0,
});

/**
 * 提取选中 3D 对象/角色材质与几何只读属性。
 */
export function inspectSceneObjectMaterial(target) {
  if (!target || typeof target !== 'object') return null;
  const mat = Array.isArray(target.material) ? target.material[0] : target.material || target;
  const geo = target.geometry || null;
  const posAttr = geo?.attributes?.position || null;
  const vertices = Number(posAttr?.count ?? target.vertices ?? 0) || 0;
  const indexCount = Number(geo?.index?.count ?? 0) || 0;
  const triangles = indexCount > 0 ? Math.floor(indexCount / 3) : Math.floor(vertices / 3);
  return {
    name: String(target.name || target.id || 'UnnamedObject'),
    visible: target.visible !== false,
    materialType: String(mat?.type || 'Standard'),
    roughness: Number.isFinite(Number(mat?.roughness)) ? Number(mat.roughness) : 0.5,
    metalness: Number.isFinite(Number(mat?.metalness)) ? Number(mat.metalness) : 0.0,
    doubleSide: mat?.side === 2 || Boolean(mat?.doubleSide),
    vertices,
    triangles,
  };
}

/**
 * 创建 FTEditor 2.0 实时渲染 / 抗锯齿 / 光照 / 全局 FT_PBR 折叠调参面板（支持无头直调与真 DOM 浮动缩放窗）。
 */
export function createRenderDebugInspectorPanel({
  documentObj = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
  pipeline = null,
  renderDebugBridge = null,
  scene = null,
  renderer = null,
  skyAndProbes = null,
  pbrAdapter = null,
  sunLight = null,
  hemiLight = null,
  ambientLight = null,
  title = 'Render & Lighting',
  initialState = {},
  visible: initialVisible = false,
  onChange = null,
  onTogglePbrMode = null,
  onExecCommand = null,
  onClose = null,
} = {}) {
  const resolvedHemi = hemiLight || ambientLight || renderDebugBridge?.hemiLight || null;
  const resolvedSun = sunLight || renderDebugBridge?.sunLight || null;
  const autoSyncedInitial = {};
  if (initialState?.hemiIntensity === undefined && resolvedHemi && Number.isFinite(Number(resolvedHemi.intensity))) {
    autoSyncedInitial.hemiIntensity = Number(resolvedHemi.intensity);
  }
  if (initialState?.sunIntensity === undefined && resolvedSun && Number.isFinite(Number(resolvedSun.intensity))) {
    autoSyncedInitial.sunIntensity = Number(resolvedSun.intensity);
  }
  const state = { ...DEFAULT_RENDER_DEBUG_STATE, ...autoSyncedInitial, ...(initialState || {}) };
  const collapsedSections = new Set(['ftPbr', 'selected']);
  const sectionBodyEls = new Map();
  const sectionCaretEls = new Map();

  let inspectedObject = null, inspectedSnapshot = null, rootEl = null, headerEl = null, bodyEl = null, pbrStatusEl = null, objStatsEl = null;
  let visible = Boolean(initialVisible), mounted = false, disposed = false;
  const controlUpdaters = new Map();

  const PBR_GLOBAL_KEYS = new Set(['rainWetness', 'snowAmount', 'detailNormalStrength', 'sssStrength', 'ditherOpacity', 'interiorFloor']);

  function refreshPbrStatus() {
    if (!pbrStatusEl) return '';
    const pbrTarget = pbrAdapter || renderDebugBridge?.pbrAdapter || null;
    const slots = pbrTarget?.maxTextureSlotsUsed ?? 0;
    const modeTag = pbrTarget?.diagnosticMode ? String(pbrTarget.diagnosticMode).toUpperCase() : 'FT_PBR';
    const text = `${modeTag}(${pbrTarget?.convertedCount ?? 0} mats · ${slots}/16 slots) · wet=${state.rainWetness.toFixed(2)} snow=${state.snowAmount.toFixed(2)} dither=${state.ditherOpacity.toFixed(2)}`;
    pbrStatusEl.textContent = text;
    return text;
  }

  function applyParamToTargets(key, val) {
    if (renderDebugBridge && typeof renderDebugBridge.setParam === 'function') {
      renderDebugBridge.setParam(key, val, state);
    }
    const bridge = renderDebugBridge || {};
    const pipe = pipeline || bridge.pipeline || null;
    const targetRenderer = renderer || bridge.renderer || null;
    const targetScene = scene || bridge.scene || null;
    const sunLightTarget = resolvedSun || bridge.sunLight || null;
    const hemiLightTarget = resolvedHemi || bridge.hemiLight || null;
    const skyTarget = skyAndProbes || bridge.skyAndProbes || pipe?.skyAndProbes || null;
    const pbrTarget = pbrAdapter || bridge.pbrAdapter || null;

    if (PBR_GLOBAL_KEYS.has(key)) {
      if (pbrTarget && typeof pbrTarget.setGlobalParams === 'function') pbrTarget.setGlobalParams({ [key]: val });
      refreshPbrStatus();
      return;
    }
    if (key === 'sunIntensity' && sunLightTarget) sunLightTarget.intensity = val;
    else if (key === 'hemiIntensity' && hemiLightTarget) hemiLightTarget.intensity = val;
    else if (key === 'shMode') { if (skyTarget?.setShMode) skyTarget.setShMode(val); else pbrTarget?.setShMode?.(val); }
    else if (key === 'shIntensity') { if (skyTarget?.setShIntensity) skyTarget.setShIntensity(val); else pbrTarget?.setShIntensity?.(val); }
    else if (key === 'iblIntensity') {
      if (skyTarget?.setIblIntensity) skyTarget.setIblIntensity(val);
      else if (targetScene && 'environmentIntensity' in targetScene) targetScene.environmentIntensity = val;
      else pbrTarget?.setIblIntensity?.(val);
    } else if (key === 'shadowsEnabled') {
      if (targetRenderer?.shadowMap) targetRenderer.shadowMap.enabled = Boolean(val);
      if (sunLightTarget) sunLightTarget.castShadow = Boolean(val);
    } else if (key === 'shadowBias' && sunLightTarget?.shadow) sunLightTarget.shadow.bias = val;
    else if (key === 'fogEnabled') {
      if (targetScene?.fog && typeof targetScene.fog.density === 'number') targetScene.fog.density = val ? state.fogDensity : 0;
      if (pipe?.sphereFog?.setEnabled) pipe.sphereFog.setEnabled(Boolean(val));
    } else if (key === 'fogDensity') {
      if (targetScene?.fog && typeof targetScene.fog.density === 'number' && state.fogEnabled) targetScene.fog.density = val;
      if (pipe?.sphereFog?.setDensity) pipe.sphereFog.setDensity(val);
    } else if (key === 'cloudResolution') pipe?.skyAndProbes?.setCloudResolution?.(val);
    else if (key === 'cloudIntensity') pipe?.skyAndProbes?.skySystem?.setCloudParams?.({ cloudIntensity: val });
    else if (key === 'postProcessEnabled') pipe?.postProcessComposer?.setEnabled?.(Boolean(val));
    else if (key === 'bloomEnabled') pipe?.simpleBloomPass?.setEnabled?.(Boolean(val));
    else if (key === 'bloomThreshold') pipe?.simpleBloomPass?.setStagePreset?.({ threshold: val, intensity: state.bloomIntensity });
    else if (key === 'bloomIntensity') pipe?.simpleBloomPass?.setStagePreset?.({ threshold: state.bloomThreshold, intensity: val });
    else if (key === 'gtaoEnabled') pipe?.gtaoLitePass?.setEnabled?.(Boolean(val));
    else if (key === 'gtaoIntensity') pipe?.gtaoLitePass?.setIntensity?.(val);
    else if (key === 'dofEnabled') pipe?.simpleDofPass?.setEnabled?.(Boolean(val));
    else if (key === 'lutEnabled') pipe?.toneMapping?.setLutEnabled?.(Boolean(val));
    else if (key === 'lutIntensity') pipe?.postProcessComposer?.setLutIntensity?.(val);
    else if (key === 'exposure') pipe?.toneMapping?.setExposure?.(val);
    else if (key === 'qualityTier') pipe?.setQualityTier?.(val);
    else if (key === 'drsScale') pipe?.setDrsScale?.(val);
    else if (key === 'aaEdgeLumaEnabled') {
      pipe?.antiAliasing?.setMode?.(val ? 'edge_luma' : 'off');
      pipe?.postProcessComposer?.setAaEnabled?.(Boolean(val));
    }
  }

  function setParam(key, rawValue) {
    if (disposed || !Object.prototype.hasOwnProperty.call(state, key)) return state[key];
    let val = rawValue;
    if (typeof state[key] === 'boolean') val = Boolean(rawValue);
    else if (key === 'qualityTier') val = String(rawValue || 'high').toLowerCase();
    else if (key === 'shMode') {
      const s = String(rawValue ?? '16').trim().toLowerCase();
      val = (s === 'off' || s === 'none' || s === '-1') ? 'off' : (s === '9' || s === 'sh9' || s === 'sh9_irradiance') ? 'SH9_Irradiance' : 'SH16_Radiance';
    } else if (key === 'shIntensity' || key === 'iblIntensity') val = clampNum(rawValue, 0, 2.5, state[key]);
    else if (key === 'cloudResolution') val = Number(rawValue) >= 64 ? 64 : 32;
    else if (key === 'msaaSamples') val = Number(rawValue) >= 4 ? 4 : 0;
    else if (key === 'drsScale') val = clampNum(rawValue, 0.5, 1.0, state.drsScale);
    else if (typeof state[key] === 'number') val = clampNum(rawValue, -10, 10, state[key]);

    state[key] = val;
    applyParamToTargets(key, val);
    const updater = controlUpdaters.get(key);
    if (updater) updater(val);
    if (typeof onChange === 'function') onChange(key, val, { ...state });
    return val;
  }

  function setSectionCollapsed(sectionKey, isCollapsed) {
    const key = String(sectionKey);
    if (isCollapsed) collapsedSections.add(key);
    else collapsedSections.delete(key);
    const secBody = sectionBodyEls.get(key);
    const caret = sectionCaretEls.get(key);
    if (secBody?.style) secBody.style.display = isCollapsed ? 'none' : 'flex';
    if (caret) caret.textContent = isCollapsed ? '▸' : '▾';
    return Boolean(isCollapsed);
  }

  function inspectObject(target) {
    inspectedObject = target || null;
    inspectedSnapshot = inspectSceneObjectMaterial(inspectedObject);
    if (objStatsEl) {
      objStatsEl.textContent = inspectedSnapshot
        ? `${inspectedSnapshot.name} (${inspectedSnapshot.materialType}) | V:${inspectedSnapshot.vertices} T:${inspectedSnapshot.triangles} | R:${inspectedSnapshot.roughness.toFixed(2)} M:${inspectedSnapshot.metalness.toFixed(2)}`
        : '未选中对象';
    }
    return inspectedSnapshot;
  }

  function setObjectMaterialProp(prop, value) {
    if (!inspectedObject) return null;
    const mat = Array.isArray(inspectedObject.material) ? inspectedObject.material[0] : inspectedObject.material || inspectedObject;
    if (prop === 'visible') inspectedObject.visible = Boolean(value);
    else if (prop === 'roughness' && mat) { mat.roughness = clampNum(value, 0, 1, 0.5); mat.needsUpdate = true; }
    else if (prop === 'metalness' && mat) { mat.metalness = clampNum(value, 0, 1, 0.0); mat.needsUpdate = true; }
    else if (prop === 'doubleSide' && mat) { mat.side = value ? 2 : 0; mat.doubleSide = Boolean(value); mat.needsUpdate = true; }
    return inspectObject(inspectedObject);
  }

  function mount(container = null) {
    const doc = documentObj || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
    if (mounted || disposed || !doc) return false;
    const host = container || doc.body;
    if (!host) return false;

    rootEl = doc.createElement('aside');
    rootEl.className = 'ft-editor-render-debug-panel';
    rootEl.setAttribute('data-ft-render-debug', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: '50px', left: '294px', zIndex: '9989',
      width: '306px', maxHeight: 'calc(100vh - 64px)',
      borderRadius: '8px', background: 'rgba(11, 17, 29, 0.94)',
      border: '1px solid rgba(52, 211, 153, 0.48)', color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '10.8px',
      boxShadow: '0 10px 28px rgba(0,0,0,0.52)', display: visible ? 'flex' : 'none',
      flexDirection: 'column', overflow: 'hidden',
    });

    headerEl = doc.createElement('div');
    headerEl.title = '按住标题栏拖拽移动 · 双击折叠/展开（点击置顶）';
    Object.assign(headerEl.style, {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px',
      padding: '6px 9px', background: 'rgba(15, 23, 42, 0.96)',
      borderBottom: '1px solid rgba(148,163,184,0.22)', fontWeight: '700', color: '#34d399', fontSize: '11.2px',
    });
    const titleSp = doc.createElement('span');
    titleSp.textContent = `🎛 ${title}`;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button'; closeBtn.textContent = '✕'; closeBtn.title = '隐藏渲染与光照调试面板';
    Object.assign(closeBtn.style, {
      border: '1px solid rgba(148,163,184,0.28)', background: 'rgba(30,41,59,0.85)',
      color: '#cbd5e1', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', padding: '1px 5px',
    });
    closeBtn.addEventListener('click', () => { setVisible(false); if (typeof onClose === 'function') onClose(); });
    headerEl.appendChild(titleSp); headerEl.appendChild(closeBtn);
    rootEl.appendChild(headerEl);

    bodyEl = doc.createElement('div');
    Object.assign(bodyEl.style, { flex: '1', minHeight: '0', overflowY: 'auto', padding: '7px 9px 14px', display: 'flex', flexDirection: 'column', gap: '6px' });

    const createSection = (secKey, label, color = '#72A6B9') => {
      const card = doc.createElement('div');
      card.setAttribute('data-ft-render-section', secKey);
      Object.assign(card.style, { borderRadius: '6px', background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(148,163,184,0.2)', padding: '5px 7px' });
      const head = doc.createElement('div');
      head.setAttribute('data-ft-render-section-toggle', secKey);
      head.title = `点击展开/折叠「${label}」`;
      Object.assign(head.style, { display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer', userSelect: 'none', color, fontWeight: '700', fontSize: '10.6px' });
      const caret = doc.createElement('span');
      caret.textContent = collapsedSections.has(secKey) ? '▸' : '▾';
      const txt = doc.createElement('span'); txt.textContent = label;
      head.appendChild(caret); head.appendChild(txt);
      const secBody = doc.createElement('div');
      Object.assign(secBody.style, { display: collapsedSections.has(secKey) ? 'none' : 'flex', flexDirection: 'column', gap: '5px', marginTop: '6px' });
      head.addEventListener('click', () => setSectionCollapsed(secKey, !collapsedSections.has(secKey)));
      sectionCaretEls.set(secKey, caret); sectionBodyEls.set(secKey, secBody);
      card.appendChild(head); card.appendChild(secBody); bodyEl.appendChild(card);
      return secBody;
    };

    const addToggle = (parent, key, label) => {
      const row = doc.createElement('label');
      Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' });
      const sp = doc.createElement('span'); sp.textContent = label;
      const cb = doc.createElement('input'); cb.type = 'checkbox'; cb.checked = Boolean(state[key]);
      cb.setAttribute('data-ft-render-field', key);
      cb.addEventListener('change', () => setParam(key, cb.checked));
      controlUpdaters.set(key, (v) => { cb.checked = Boolean(v); });
      row.appendChild(sp); row.appendChild(cb); parent.appendChild(row);
    };

    const addRange = (parent, key, label, min, max, step) => {
      const row = doc.createElement('div');
      Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' });
      const sp = doc.createElement('span'); sp.textContent = label; sp.style.minWidth = '96px'; sp.style.color = '#cbd5e1';
      const inp = doc.createElement('input');
      inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(state[key]);
      inp.style.flex = '1'; inp.setAttribute('data-ft-render-field', key);
      const valSp = doc.createElement('span'); valSp.textContent = Number(state[key]).toFixed(2);
      Object.assign(valSp.style, { width: '34px', textAlign: 'right', color: '#34d399', fontSize: '10.2px' });
      inp.addEventListener('input', () => { const nv = setParam(key, Number(inp.value)); valSp.textContent = Number(nv).toFixed(2); });
      controlUpdaters.set(key, (v) => { inp.value = String(v); valSp.textContent = Number(v).toFixed(2); });
      row.appendChild(sp); row.appendChild(inp); row.appendChild(valSp); parent.appendChild(row);
    };

    // 1) 抗锯齿与后效（默认展开）
    const aaSec = createSection('aaPost', '抗锯齿 & 后效 (MSAA默认关)', '#72A6B9');
    addToggle(aaSec, 'postProcessEnabled', 'PostProcess 后效总开关');
    addToggle(aaSec, 'aaEdgeLumaEnabled', 'Half-Pixel FXAA (0额外RT)');
    addToggle(aaSec, 'bloomEnabled', 'Bloom 辉光');
    addRange(aaSec, 'bloomIntensity', 'Bloom 强度', 0, 1.0, 0.02);
    addToggle(aaSec, 'gtaoEnabled', '真深度 GTAO');
    addRange(aaSec, 'gtaoIntensity', 'GTAO 强度', 0, 1.25, 0.05);
    addToggle(aaSec, 'lutEnabled', 'LUT 调色');
    addRange(aaSec, 'lutIntensity', 'LUT 强度', 0, 1.0, 0.05);
    addRange(aaSec, 'exposure', '曝光 Exposure', 0.4, 2.2, 0.04);
    addRange(aaSec, 'drsScale', 'DRS 分辨率缩放', 0.75, 1.0, 0.05);

    // 2) 光照与环境（默认展开）
    const lightSec = createSection('lighting', '光照 & 环境 (SH16 / IBL / 雾)', '#f59e0b');
    const shRow = doc.createElement('div');
    Object.assign(shRow.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' });
    const shLab = doc.createElement('span'); shLab.textContent = 'Ambient SH'; shLab.style.minWidth = '96px';
    const shSel = doc.createElement('select');
    Object.assign(shSel.style, { flex: '1', background: 'var(--ft-bg-0, #111214)', color: 'var(--ft-text-1, #DED9CE)', border: '1px solid var(--ft-border-focus, rgba(90,143,163,0.45))', borderRadius: '4px', fontSize: '10.6px', padding: '2px 4px' });
    for (const [valOpt, txt] of [['SH16_Radiance', 'SH16 (默认)'], ['SH9_Irradiance', 'SH9 (兼容)'], ['off', 'Off (对比)']]) {
      const o = doc.createElement('option'); o.value = valOpt; o.textContent = txt; shSel.appendChild(o);
    }
    shSel.value = state.shMode;
    shSel.addEventListener('change', () => setParam('shMode', shSel.value));
    controlUpdaters.set('shMode', (v) => { shSel.value = String(v); });
    shRow.appendChild(shLab); shRow.appendChild(shSel); lightSec.appendChild(shRow);
    addRange(lightSec, 'shIntensity', 'SH 漫射 GI', 0, 2.5, 0.05);
    addRange(lightSec, 'iblIntensity', 'IBL 镜面反射', 0, 2.5, 0.05);
    addRange(lightSec, 'sunIntensity', '太阳主光', 0, 3.5, 0.05);
    addRange(lightSec, 'hemiIntensity', '半球补光', 0, 2.5, 0.05);
    addToggle(lightSec, 'shadowsEnabled', '软阴影 ShadowMap');
    addToggle(lightSec, 'fogEnabled', '大气雾效 Fog');
    addRange(lightSec, 'cloudIntensity', '64³ 柔云浓度', 0, 1.8, 0.05);

    // 3) 全局 FT_PBR 材质覆盖（默认折叠，替代旧 F1 抽屉）
    const pbrSec = createSection('ftPbr', '全局 FT_PBR 材质覆盖 (全场景)', '#34d399');
    pbrStatusEl = doc.createElement('div');
    Object.assign(pbrStatusEl.style, { color: '#fbbf24', fontSize: '10px', lineHeight: '1.35' });
    pbrSec.appendChild(pbrStatusEl);
    addRange(pbrSec, 'rainWetness', 'Rain Wetness', 0, 1, 0.05);
    addRange(pbrSec, 'snowAmount', 'Snow Amount', 0, 1, 0.05);
    addRange(pbrSec, 'detailNormalStrength', 'Detail Normal', 0, 1, 0.05);
    addRange(pbrSec, 'sssStrength', '3-Layer 4S SSS', 0, 1, 0.05);
    addRange(pbrSec, 'ditherOpacity', 'IGN Dither Op', 0.15, 1, 0.05);
    addRange(pbrSec, 'interiorFloor', 'Interior Floor', 0, 0.45, 0.02);
    const abRow = doc.createElement('div');
    Object.assign(abRow.style, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px', marginTop: '3px' });
    const mkAbBtn = (txt, fn) => {
      const b = doc.createElement('button');
      b.type = 'button'; b.textContent = txt;
      Object.assign(b.style, { padding: '3px 5px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', background: 'rgba(30,58,95,0.82)', color: '#e2e8f0', border: '1px solid rgba(56,189,248,0.4)' });
      b.addEventListener('click', fn);
      return b;
    };
    abRow.appendChild(mkAbBtn('切 FT_PBR', () => {
      if (typeof onTogglePbrMode === 'function') onTogglePbrMode('ft_pbr');
      else if (typeof onExecCommand === 'function') onExecCommand('r.PbrMode ft_pbr');
      else pbrAdapter?.setPbrDiagnosticMode?.('ft_pbr');
      refreshPbrStatus();
    }));
    abRow.appendChild(mkAbBtn('AB Standard', () => {
      if (typeof onTogglePbrMode === 'function') onTogglePbrMode('standard');
      else if (typeof onExecCommand === 'function') onExecCommand('r.PbrMode standard');
      else pbrAdapter?.setPbrDiagnosticMode?.('standard');
      refreshPbrStatus();
    }));
    pbrSec.appendChild(abRow);

    // 4) 选中物体材质摘要（默认折叠）
    const selSec = createSection('selected', '选中物体摘要', '#72A6B9');
    objStatsEl = doc.createElement('div');
    Object.assign(objStatsEl.style, { fontSize: '10.2px', color: '#94a3b8' });
    objStatsEl.textContent = '未选中对象';
    selSec.appendChild(objStatsEl);

    rootEl.appendChild(bodyEl);
    host.appendChild(rootEl);
    mounted = true;
    refreshPbrStatus();
    return true;
  }

  function setVisible(flag) {
    visible = Boolean(flag);
    if (rootEl) rootEl.style.display = visible ? 'flex' : 'none';
    if (visible) refreshPbrStatus();
    return visible;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    controlUpdaters.clear();
    sectionBodyEls.clear();
    sectionCaretEls.clear();
    if (rootEl?.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null; headerEl = null; bodyEl = null; pbrStatusEl = null; objStatsEl = null;
    mounted = false;
  }

  return {
    get mounted() { return mounted; }, get visible() { return visible; },
    get rootEl() { return rootEl; }, get headerEl() { return headerEl; }, get bodyEl() { return bodyEl; },
    getState: () => ({ ...state }), getCollapsedSections: () => Array.from(collapsedSections),
    getInspectedSnapshot: () => (inspectedSnapshot ? { ...inspectedSnapshot } : null),
    setParam, setSectionCollapsed, refreshPbrStatus, inspectObject, setObjectMaterialProp, mount, setVisible, dispose,
  };
}

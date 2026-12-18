// RenderDebugInspectorPanel.js — L4 开发期专用实时渲染与后效参数直调面板（FTEngine v0.4.3.0 · 决策 #67 · <=400L）。
// 绝对红线：位于 editor/ 内，正式发包经 WebBundlePackager / ReleaseBundleAuditor 强制 0 KB 物理剥离；零外网 CDN。

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

export const DEFAULT_RENDER_DEBUG_STATE = Object.freeze({
  // 场景 & 光照
  sunIntensity: 1.5,
  hemiIntensity: 0.9,
  shMode: 'SH16_Radiance',
  shIntensity: 1.0,
  iblIntensity: 1.20,
  shadowsEnabled: true,
  shadowBias: -0.0005,
  fogEnabled: true,
  fogDensity: 0.012,
  cloudResolution: 64,
  cloudIntensity: 1.0,
  // 后效 & 画质
  postProcessEnabled: true,
  bloomEnabled: true,
  bloomThreshold: 1.19,
  bloomIntensity: 0.26,
  gtaoEnabled: true,
  gtaoIntensity: 0.72,
  dofEnabled: false,
  lutEnabled: true,
  lutIntensity: 0.9,
  exposure: 1.06,
  qualityTier: 'high',
  drsScale: 1.0,
  aaEdgeLumaEnabled: true,
  msaaSamples: 4,
});

/**
 * 提取选中 3D 对象/角色材质与几何只读属性，并支持实时修改基础材质参数。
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
 * 创建 FTEditor 内置实时渲染/后效/对象检视调参面板（支持无头直调与真 DOM 悬浮窗双模式）。
 */
export function createRenderDebugInspectorPanel({
  pipeline = null,
  renderDebugBridge = null,
  scene = null,
  renderer = null,
  skyAndProbes = null,
  pbrAdapter = null,
  sunLight = null,
  hemiLight = null,
  ambientLight = null,
  title = 'FTEditor · 实时渲染调参',
  initialState = {},
  visible: initialVisible = true,
  onChange = null,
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
  let inspectedObject = null;
  let inspectedSnapshot = null;
  let rootEl = null;
  let bodyEl = null;
  let objStatsEl = null;
  let visible = Boolean(initialVisible);
  let collapsed = false;
  let mounted = false;
  let disposed = false;
  const controlUpdaters = new Map();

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

    if (key === 'sunIntensity' && sunLightTarget) sunLightTarget.intensity = val;
    else if (key === 'hemiIntensity' && hemiLightTarget) hemiLightTarget.intensity = val;
    else if (key === 'shMode') {
      if (skyTarget?.setShMode) skyTarget.setShMode(val);
      else pbrTarget?.setShMode?.(val);
    } else if (key === 'shIntensity') {
      if (skyTarget?.setShIntensity) skyTarget.setShIntensity(val);
      else pbrTarget?.setShIntensity?.(val);
    } else if (key === 'iblIntensity') {
      if (skyTarget?.setIblIntensity) skyTarget.setIblIntensity(val);
      else {
        if (targetScene && 'environmentIntensity' in targetScene) targetScene.environmentIntensity = val;
        else pbrTarget?.setIblIntensity?.(val);
      }
    } else if (key === 'shadowsEnabled') {
      if (targetRenderer?.shadowMap) targetRenderer.shadowMap.enabled = Boolean(val);
      if (sunLight) sunLight.castShadow = Boolean(val);
    } else if (key === 'shadowBias' && sunLight?.shadow) {
      sunLight.shadow.bias = val;
    } else if (key === 'fogEnabled') {
      if (targetScene?.fog && typeof targetScene.fog.density === 'number') {
        targetScene.fog.density = val ? state.fogDensity : 0;
      }
      if (pipe?.sphereFog && typeof pipe.sphereFog.setEnabled === 'function') pipe.sphereFog.setEnabled(Boolean(val));
    } else if (key === 'fogDensity') {
      if (targetScene?.fog && typeof targetScene.fog.density === 'number' && state.fogEnabled) {
        targetScene.fog.density = val;
      }
      if (pipe?.sphereFog && typeof pipe.sphereFog.setDensity === 'function') pipe.sphereFog.setDensity(val);
    } else if (key === 'cloudResolution' && pipe?.skyAndProbes?.setCloudResolution) {
      pipe.skyAndProbes.setCloudResolution(val);
    } else if (key === 'cloudIntensity' && pipe?.skyAndProbes?.skySystem?.setCloudParams) {
      pipe.skyAndProbes.skySystem.setCloudParams({ cloudIntensity: val });
    } else if (key === 'postProcessEnabled' && pipe?.postProcessComposer?.setEnabled) {
      pipe.postProcessComposer.setEnabled(Boolean(val));
    } else if (key === 'bloomEnabled' && pipe?.simpleBloomPass?.setEnabled) {
      pipe.simpleBloomPass.setEnabled(Boolean(val));
    } else if (key === 'bloomThreshold' && pipe?.simpleBloomPass?.setStagePreset) {
      pipe.simpleBloomPass.setStagePreset({ threshold: val, intensity: state.bloomIntensity });
    } else if (key === 'bloomIntensity' && pipe?.simpleBloomPass?.setStagePreset) {
      pipe.simpleBloomPass.setStagePreset({ threshold: state.bloomThreshold, intensity: val });
    } else if (key === 'gtaoEnabled' && pipe?.gtaoLitePass?.setEnabled) {
      pipe.gtaoLitePass.setEnabled(Boolean(val));
    } else if (key === 'gtaoIntensity' && pipe?.gtaoLitePass?.setIntensity) {
      pipe.gtaoLitePass.setIntensity(val);
    } else if (key === 'dofEnabled' && pipe?.simpleDofPass?.setEnabled) {
      pipe.simpleDofPass.setEnabled(Boolean(val));
    } else if (key === 'lutEnabled' && pipe?.toneMapping?.setLutEnabled) {
      pipe.toneMapping.setLutEnabled(Boolean(val));
    } else if (key === 'lutIntensity' && pipe?.postProcessComposer?.setLutIntensity) {
      pipe.postProcessComposer.setLutIntensity(val);
    } else if (key === 'exposure' && pipe?.toneMapping?.setExposure) {
      pipe.toneMapping.setExposure(val);
    } else if (key === 'qualityTier' && pipe?.setQualityTier) {
      pipe.setQualityTier(val);
    } else if (key === 'drsScale' && pipe?.setDrsScale) {
      pipe.setDrsScale(val);
    } else if (key === 'aaEdgeLumaEnabled') {
      if (pipe?.antiAliasing?.setMode) pipe.antiAliasing.setMode(val ? 'edge_luma' : 'off');
      if (pipe?.postProcessComposer?.setAaEnabled) pipe.postProcessComposer.setAaEnabled(Boolean(val));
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
    if (mounted || disposed || typeof document === 'undefined') return false;
    const host = container || document.body;
    if (!host) return false;

    rootEl = document.createElement('aside');
    rootEl.className = 'ft-editor-render-debug-panel';
    rootEl.setAttribute('data-ft-render-debug', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: '10px', left: '10px', zIndex: '9980',
      width: '296px', maxHeight: 'calc(100vh - 20px)', overflowY: 'auto',
      borderRadius: '8px', background: 'rgba(15, 23, 42, 0.92)',
      border: '1px solid rgba(56, 189, 248, 0.45)', color: '#e2e8f0',
      fontFamily: '"Segoe UI", system-ui, sans-serif', fontSize: '11.5px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.48)', display: visible ? 'block' : 'none',
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      padding: '6px 10px', background: 'rgba(30, 41, 59, 0.95)',
      borderBottom: '1px solid rgba(148,163,184,0.24)', cursor: 'pointer', fontWeight: '700', color: '#38bdf8',
    });
    header.textContent = title;
    header.onclick = () => { collapsed = !collapsed; if (bodyEl) bodyEl.style.display = collapsed ? 'none' : 'block'; };
    rootEl.appendChild(header);

    bodyEl = document.createElement('div');
    Object.assign(bodyEl.style, { padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '5px' });

    const addSection = (txt) => {
      const h = document.createElement('div');
      h.textContent = txt;
      Object.assign(h.style, { color: '#f59e0b', fontSize: '10.5px', fontWeight: '700', marginTop: '4px', borderBottom: '1px dashed rgba(148,163,184,0.22)' });
      bodyEl.appendChild(h);
    };

    const addToggle = (key, label) => {
      const row = document.createElement('label');
      Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' });
      const sp = document.createElement('span'); sp.textContent = label;
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = Boolean(state[key]);
      cb.onchange = () => setParam(key, cb.checked);
      controlUpdaters.set(key, (v) => { cb.checked = Boolean(v); });
      row.append(sp, cb);
      bodyEl.appendChild(row);
    };

    const addRange = (key, label, min, max, step) => {
      const row = document.createElement('div');
      Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' });
      const sp = document.createElement('span'); sp.textContent = label; sp.style.minWidth = '96px';
      const inp = document.createElement('input');
      inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(state[key]);
      inp.style.flex = '1';
      const valSp = document.createElement('span'); valSp.textContent = Number(state[key]).toFixed(2);
      valSp.style.fontFamily = 'ui-monospace, Consolas, monospace'; valSp.style.width = '36px'; valSp.style.textAlign = 'right';
      inp.oninput = () => { const nv = setParam(key, Number(inp.value)); valSp.textContent = Number(nv).toFixed(2); };
      controlUpdaters.set(key, (v) => { inp.value = String(v); valSp.textContent = Number(v).toFixed(2); });
      row.append(sp, inp, valSp);
      bodyEl.appendChild(row);
    };

    addSection('场景 & 光照 / SH16+IBL / 天空云');
    const shRow = document.createElement('div');
    Object.assign(shRow.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' });
    const shLab = document.createElement('span'); shLab.textContent = 'Ambient SH 模式'; shLab.style.minWidth = '96px';
    const shSel = document.createElement('select');
    shSel.title = '切换 Ambient Probe 球谐阶数：SH16（默认，高频立体）/ SH9 / Off（AB 对比）';
    Object.assign(shSel.style, { flex: '1', background: '#0f172a', color: '#e2e8f0', border: '1px solid rgba(56,189,248,0.4)', borderRadius: '4px', fontSize: '11px', padding: '2px 4px' });
    for (const [valOpt, txt] of [['SH16_Radiance', 'SH16 (默认)'], ['SH9_Irradiance', 'SH9 (兼容)'], ['off', 'Off (关对比)']]) {
      const o = document.createElement('option'); o.value = valOpt; o.textContent = txt; shSel.appendChild(o);
    }
    shSel.value = state.shMode;
    shSel.addEventListener('change', () => setParam('shMode', shSel.value));
    controlUpdaters.set('shMode', (v) => { shSel.value = String(v); });
    shRow.append(shLab, shSel);
    bodyEl.appendChild(shRow);
    addRange('shIntensity', 'SH 漫射 GI 强度', 0, 2.5, 0.05);
    addRange('iblIntensity', 'IBL 镜面反射亮度', 0, 2.5, 0.05);
    addRange('sunIntensity', '太阳光强度', 0, 3.5, 0.05);
    addRange('hemiIntensity', '半球环境光(旧)', 0, 2.5, 0.05);
    addToggle('shadowsEnabled', '软阴影 ShadowMap');
    addToggle('fogEnabled', '大气雾效 Fog');
    addRange('cloudIntensity', '64³ 柔云浓度', 0, 1.8, 0.05);

    addSection('后效 & 画质 / 抗锯齿');
    addToggle('postProcessEnabled', 'PostProcess 总开关');
    addToggle('aaEdgeLumaEnabled', '真 EdgeLuma FXAA');
    addToggle('bloomEnabled', 'Bloom 辉光');
    addRange('bloomIntensity', 'Bloom 强度', 0, 1.0, 0.02);
    addToggle('gtaoEnabled', '真深度 GTAO');
    addRange('gtaoIntensity', 'GTAO 强度', 0, 1.25, 0.05);
    addToggle('lutEnabled', 'LUT 调色');
    addRange('lutIntensity', 'LUT 强度', 0, 1.0, 0.05);
    addRange('exposure', '曝光 Exposure', 0.4, 2.2, 0.04);
    addRange('drsScale', 'DRS 分辨率缩放', 0.75, 1.0, 0.05);

    addSection('选中物体 / 角色检视');
    objStatsEl = document.createElement('div');
    objStatsEl.style.fontFamily = 'ui-monospace, Consolas, monospace';
    objStatsEl.style.fontSize = '10.2px';
    objStatsEl.style.color = '#94a3b8';
    objStatsEl.textContent = inspectedSnapshot ? `${inspectedSnapshot.name} | R:${inspectedSnapshot.roughness.toFixed(2)}` : '未选中对象';
    bodyEl.appendChild(objStatsEl);

    rootEl.appendChild(bodyEl);
    host.appendChild(rootEl);
    mounted = true;
    return true;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'block' : 'none';
  }

  function unmount() {
    if (!mounted) return;
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null; bodyEl = null; objStatsEl = null;
    controlUpdaters.clear();
    mounted = false;
  }

  function dispose() {
    if (disposed) return;
    unmount();
    inspectedObject = null;
    inspectedSnapshot = null;
    disposed = true;
  }

  return {
    get mounted() { return mounted; },
    get visible() { return visible; },
    getState: () => ({ ...state }),
    getInspectedObject: () => (inspectedSnapshot ? { ...inspectedSnapshot } : null),
    setParam,
    inspectObject,
    setObjectMaterialProp,
    mount,
    setVisible,
    unmount,
    dispose,
  };
}

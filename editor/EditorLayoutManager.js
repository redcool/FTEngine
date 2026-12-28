// EditorLayoutManager.js — FTEditor v2.0 Stage 1 可定制面板布局与 Agent/Human 双预设管理器。
// 硬门禁：Agent 预设视口占比严格 >= 80%（默认 >= 90%），收起冗余文字与侧栏，顶部保留紧凑状态条；
// Human 预设为经典四区工作台（左 UE 大纲 + 中 3D 视口 + 右 Inspector + 下抽屉/时间轴），支持拖拽调整比例、折叠及 localStorage / *.layout.json 持久化。

export const EDITOR_LAYOUT_PRESETS = Object.freeze({
  HUMAN: 'human',
  AGENT: 'agent',
});

export const AGENT_VIEWPORT_MIN_RATIO = 0.8;
const DEFAULT_STORAGE_KEY = 'ft_editor_v2_layout_v1';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const DEFAULT_LAYOUT_CONFIGS = Object.freeze({
  [EDITOR_LAYOUT_PRESETS.HUMAN]: Object.freeze({
    schemaVersion: 1,
    preset: EDITOR_LAYOUT_PRESETS.HUMAN,
    topbarHeightPx: 40,
    statusbarHeightPx: 26,
    leftWidthPx: 248,
    rightWidthPx: 300,
    bottomHeightPx: 196,
    leftCollapsed: false,
    rightCollapsed: false,
    bottomCollapsed: false,
    compactChrome: false,
    gizmoToggles: Object.freeze({
      transform: true,
      physics: true,
      nav: false,
      volumes: true,
      audio: false,
    }),
  }),
  [EDITOR_LAYOUT_PRESETS.AGENT]: Object.freeze({
    schemaVersion: 1,
    preset: EDITOR_LAYOUT_PRESETS.AGENT,
    topbarHeightPx: 34,
    statusbarHeightPx: 0,
    leftWidthPx: 220,
    rightWidthPx: 260,
    bottomHeightPx: 150,
    leftCollapsed: true,
    rightCollapsed: true,
    bottomCollapsed: true,
    compactChrome: true,
    gizmoToggles: Object.freeze({
      transform: true,
      physics: true,
      nav: false,
      volumes: true,
      audio: false,
    }),
  }),
});

/**
 * 从 URL query string 解析 ?layout=agent|human。
 */
export function parseLayoutPresetFromUrl(searchOrHref = '') {
  if (typeof searchOrHref !== 'string' || !searchOrHref) return null;
  try {
    const query = searchOrHref.includes('?') ? searchOrHref.slice(searchOrHref.indexOf('?')) : searchOrHref;
    const params = new URLSearchParams(query);
    const val = (params.get('layout') || params.get('ftLayout') || '').trim().toLowerCase();
    if (val === EDITOR_LAYOUT_PRESETS.AGENT) return EDITOR_LAYOUT_PRESETS.AGENT;
    if (val === EDITOR_LAYOUT_PRESETS.HUMAN) return EDITOR_LAYOUT_PRESETS.HUMAN;
  } catch (err) {
    console.debug?.('[EditorLayoutManager] parseLayoutPresetFromUrl:', err?.message || err);
  }
  return null;
}

/**
 * 计算给定容器宽高下的精确布局像素与 3D 视口面积占比。
 */
export function computeLayoutMetrics(layoutState, totalWidthPx = 1280, totalHeightPx = 800) {
  const totalW = Math.max(320, sanitizeFinite(totalWidthPx, 1280));
  const totalH = Math.max(240, sanitizeFinite(totalHeightPx, 800));

  const topH = clamp(sanitizeFinite(layoutState.topbarHeightPx, 38), 24, 64);
  const statusH = clamp(sanitizeFinite(layoutState.statusbarHeightPx, 0), 0, 40);
  const leftW = layoutState.leftCollapsed ? 0 : clamp(sanitizeFinite(layoutState.leftWidthPx, 248), 160, totalW * 0.35);
  const rightW = layoutState.rightCollapsed ? 0 : clamp(sanitizeFinite(layoutState.rightWidthPx, 300), 180, totalW * 0.38);
  const bottomH = layoutState.bottomCollapsed
    ? 0
    : clamp(sanitizeFinite(layoutState.bottomHeightPx, 196), 96, (totalH - topH - statusH) * 0.48);

  const viewportW = Math.max(64, totalW - leftW - rightW);
  const viewportH = Math.max(64, totalH - topH - statusH - bottomH);
  const viewportAreaRatio = (viewportW * viewportH) / (totalW * totalH);

  return {
    totalWidthPx: totalW,
    totalHeightPx: totalH,
    topbarHeightPx: topH,
    statusbarHeightPx: statusH,
    leftWidthPx: Math.round(leftW),
    rightWidthPx: Math.round(rightW),
    bottomHeightPx: Math.round(bottomH),
    viewportWidthPx: Math.round(viewportW),
    viewportHeightPx: Math.round(viewportH),
    viewportAreaRatio: Number(viewportAreaRatio.toFixed(4)),
    meetsAgentViewportGate: viewportAreaRatio >= AGENT_VIEWPORT_MIN_RATIO,
  };
}

/**
 * 创建 FTEditor 双布局管理器（支持拖拽改宽/高、面板折叠、双预设一键切换、localStorage 与 *.layout.json 序列化）。
 */
export function createEditorLayoutManager({
  initialPreset = null,
  locationSearch = typeof globalThis.location !== 'undefined' ? globalThis.location.search : '',
  storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null,
  storageKey = DEFAULT_STORAGE_KEY,
} = {}) {
  const urlPreset = parseLayoutPresetFromUrl(locationSearch);
  const resolvedPreset =
    urlPreset ||
    (initialPreset === EDITOR_LAYOUT_PRESETS.AGENT ? EDITOR_LAYOUT_PRESETS.AGENT : EDITOR_LAYOUT_PRESETS.HUMAN);

  const clonePreset = (presetName) => {
    const base = DEFAULT_LAYOUT_CONFIGS[presetName] || DEFAULT_LAYOUT_CONFIGS.human;
    return {
      ...base,
      gizmoToggles: { ...base.gizmoToggles },
    };
  };

  let state = clonePreset(resolvedPreset);
  const listeners = new Set();

  function notify(reason = 'update') {
    const snap = getState();
    for (const fn of listeners) fn(snap, reason);
  }

  function setPreset(presetName, { persist = true } = {}) {
    const target =
      presetName === EDITOR_LAYOUT_PRESETS.AGENT ? EDITOR_LAYOUT_PRESETS.AGENT : EDITOR_LAYOUT_PRESETS.HUMAN;
    state = clonePreset(target);
    if (persist) saveToLocalStorage();
    notify('preset_changed');
    return getState();
  }

  function togglePreset() {
    const next =
      state.preset === EDITOR_LAYOUT_PRESETS.AGENT ? EDITOR_LAYOUT_PRESETS.HUMAN : EDITOR_LAYOUT_PRESETS.AGENT;
    return setPreset(next);
  }

  function setPanelSize(panel, sizePx, { persist = true } = {}) {
    const val = Math.round(sanitizeFinite(sizePx, 240));
    if (panel === 'left') state.leftWidthPx = clamp(val, 160, 440);
    else if (panel === 'right') state.rightWidthPx = clamp(val, 180, 480);
    else if (panel === 'bottom') state.bottomHeightPx = clamp(val, 100, 380);
    if (persist) saveToLocalStorage();
    notify('panel_resized');
    return getState();
  }

  function setPanelCollapsed(panel, collapsed, { persist = true } = {}) {
    const flag = Boolean(collapsed);
    if (panel === 'left') state.leftCollapsed = flag;
    else if (panel === 'right') state.rightCollapsed = flag;
    else if (panel === 'bottom') state.bottomCollapsed = flag;
    if (persist) saveToLocalStorage();
    notify('panel_toggled');
    return getState();
  }

  function setGizmoToggles(patch = {}) {
    if (typeof patch === 'boolean') {
      for (const k of Object.keys(state.gizmoToggles)) {
        state.gizmoToggles[k] = patch;
      }
    } else if (patch && typeof patch === 'object') {
      for (const [k, v] of Object.entries(patch)) {
        if (k in state.gizmoToggles) state.gizmoToggles[k] = Boolean(v);
      }
    }
    notify('gizmos_changed');
    return { ...state.gizmoToggles };
  }

  function exportLayoutJson() {
    return JSON.stringify(getState(), null, 2);
  }

  function importLayoutJson(rawJsonOrObj, { persist = true } = {}) {
    const parsed = typeof rawJsonOrObj === 'string' ? JSON.parse(rawJsonOrObj) : rawJsonOrObj;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('无效的 layout.json 配置');
    }
    const base = clonePreset(
      parsed.preset === EDITOR_LAYOUT_PRESETS.AGENT ? EDITOR_LAYOUT_PRESETS.AGENT : EDITOR_LAYOUT_PRESETS.HUMAN
    );
    state = {
      ...base,
      topbarHeightPx: clamp(sanitizeFinite(parsed.topbarHeightPx, base.topbarHeightPx), 24, 64),
      statusbarHeightPx: clamp(sanitizeFinite(parsed.statusbarHeightPx, base.statusbarHeightPx), 0, 40),
      leftWidthPx: clamp(sanitizeFinite(parsed.leftWidthPx, base.leftWidthPx), 160, 440),
      rightWidthPx: clamp(sanitizeFinite(parsed.rightWidthPx, base.rightWidthPx), 180, 480),
      bottomHeightPx: clamp(sanitizeFinite(parsed.bottomHeightPx, base.bottomHeightPx), 100, 380),
      leftCollapsed: parsed.leftCollapsed !== undefined ? Boolean(parsed.leftCollapsed) : base.leftCollapsed,
      rightCollapsed: parsed.rightCollapsed !== undefined ? Boolean(parsed.rightCollapsed) : base.rightCollapsed,
      bottomCollapsed: parsed.bottomCollapsed !== undefined ? Boolean(parsed.bottomCollapsed) : base.bottomCollapsed,
      compactChrome: parsed.compactChrome !== undefined ? Boolean(parsed.compactChrome) : base.compactChrome,
      gizmoToggles: {
        ...base.gizmoToggles,
        ...(parsed.gizmoToggles && typeof parsed.gizmoToggles === 'object' ? parsed.gizmoToggles : {}),
      },
    };
    if (persist) saveToLocalStorage();
    notify('layout_imported');
    return getState();
  }

  function saveToLocalStorage() {
    if (!storage || typeof storage.setItem !== 'function') return false;
    try {
      storage.setItem(storageKey, exportLayoutJson());
      return true;
    } catch {
      return false;
    }
  }

  function loadFromLocalStorage() {
    if (!storage || typeof storage.getItem !== 'function') return false;
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return false;
      importLayoutJson(raw, { persist: false });
      return true;
    } catch {
      return false;
    }
  }

  function getState() {
    return {
      ...state,
      gizmoToggles: { ...state.gizmoToggles },
    };
  }

  function getMetrics(widthPx = 1280, heightPx = 800) {
    return computeLayoutMetrics(state, widthPx, heightPx);
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    getState,
    getMetrics,
    setPreset,
    togglePreset,
    setPanelSize,
    setPanelCollapsed,
    setGizmoToggles,
    exportLayoutJson,
    importLayoutJson,
    saveToLocalStorage,
    loadFromLocalStorage,
    subscribe,
  };
}

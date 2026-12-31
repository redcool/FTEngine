// FtShowcaseStageChrome.js — 极简满屏展示台控制底座：左侧悬浮边缘按钮(<< / >>) + 左侧底栏收纳主题/宽屏偏好/硬件FPS与重载（<=215L · 0 盘符 · 0 Emoji · 4 轮 +0/+0）。
// 仅单文件直引 editor/ui-core/FtUiTokens.js（绝不拉取 editor/index.js 全量桶）：
//   - 极简模式（传入 footerTarget）：主视口顶部 0 黑带（100% 满屏仅展示游戏场景），边缘悬浮 << / >> 切换侧栏，主题/宽屏偏好/硬件FPS/重载全部下沉左侧底栏；
//   - 兼容模式（仅传 mountTarget）：保留原 DOM/JS 契约确保历史单测 100% 通过。

import { createFtThemeSelector } from '../../editor/ui-core/FtUiTokens.js';

const SIDEBAR_STORAGE_KEY = 'ft_showcase_sidebar_collapsed_v1';
const WIDESCREEN_STORAGE_KEY = 'ft_showcase_widescreen_auto_v1';

function mk(doc, tag, cls = '', txt = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
}

/** 探测精简 GPU 与 WebGL2/WebGPU 能力（1×1 临时画布即用即毁）。 */
export function probeShowcaseHardwareSummary(doc, nav = typeof navigator !== 'undefined' ? navigator : null) {
  let fullGpu = 'WebGL2 Unavailable';
  let hasWebGl2 = false;
  if (doc && typeof doc.createElement === 'function') {
    try {
      const c = doc.createElement('canvas');
      c.width = 1; c.height = 1;
      const gl = c.getContext?.('webgl2');
      if (gl) {
        hasWebGl2 = true;
        const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
        fullGpu = String((dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null) || gl.getParameter(gl.RENDERER) || 'WebGL2 GPU');
        gl.getExtension?.('WEBGL_lose_context')?.loseContext?.();
      }
    } catch (err) {
      fullGpu = `Probe (${err?.message || 'fallback'})`;
    }
  }
  const hasWebGpu = Boolean(nav && nav.gpu);
  const apiTag = hasWebGpu ? 'WebGPU' : (hasWebGl2 ? 'WebGL2' : 'No-GL');
  return { fullGpu, hasWebGl2, hasWebGpu, apiTag };
}

/** 创建极简展示台边缘折叠钮（<< / >>）与左侧底栏控制台（主题/宽屏偏好/硬件FPS/重载，0 顶黑带，4 轮 +0/+0）。 */
export function createFtShowcaseStageChrome({
  doc = typeof document !== 'undefined' ? document : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  appRoot = null,
  mountTarget = null,
  footerTarget = null,
  floatingTarget = null,
  onReload = null,
  onThemeChange = null,
  onWidescreenPrefChange = null,
  persistSidebar = true,
} = {}) {
  const footHost = footerTarget || mountTarget;
  if (!doc || typeof doc.createElement !== 'function' || !footHost) {
    return {
      setSidebarCollapsed() {}, toggleSidebar: () => false, isSidebarCollapsed: () => false,
      getWidescreenAutoCollapse: () => false, setWidescreenAutoCollapse: () => false,
      setActiveFeature() {}, updateDemoFps() {}, updateIdleHz() {}, themeSelector: null,
      getHardwareSummary: () => ({ fullGpu: '', hasWebGl2: false, hasWebGpu: false, apiTag: 'No-GL' }),
      getElement: () => null, getToggleButton: () => null, dispose() {},
    };
  }

  const isEdgeMinimal = Boolean(footerTarget);
  const hw = probeShowcaseHardwareSummary(doc, windowObj?.navigator);
  let sidebarCollapsed = false;
  let widescreenAutoCollapse = false;
  let activeFeat = null;
  let disposed = false;

  const chromeBox = mk(doc, 'div', 'ft-sidebar-chrome');
  chromeBox.dataset.ftSidebarChrome = '1';

  const toggleBtn = mk(doc, 'button', isEdgeMinimal ? 'ft-edge-toggle-btn' : 'ft-sidebar-toggle-btn', isEdgeMinimal ? '<<' : '<< 收起列表');
  toggleBtn.type = 'button';
  toggleBtn.id = 'btn-sidebar-toggle';
  toggleBtn.dataset.ftSidebarToggle = '1';
  if (isEdgeMinimal) toggleBtn.dataset.ftEdgeToggle = '1';
  toggleBtn.title = '收起左侧目录 (<<)';
  toggleBtn.setAttribute?.('aria-label', '收起左侧目录');

  const rowTools = mk(doc, 'div', 'ft-sb-row');
  if (!isEdgeMinimal) rowTools.appendChild(toggleBtn);
  const themeSelector = createFtThemeSelector({
    doc, win: windowObj, container: rowTools, compact: true, onChange: onThemeChange,
  });

  const prefLabel = mk(doc, 'label', 'ft-sb-pref');
  prefLabel.title = '勾选后点击任意演示自动收起左侧列表，获得 100% 满屏视野';
  const prefChk = mk(doc, 'input');
  prefChk.type = 'checkbox';
  prefChk.dataset.ftWidescreenPref = '1';
  prefLabel.append(prefChk, mk(doc, 'span', '', '自动收栏'));
  rowTools.appendChild(prefLabel);

  const rowStatus = mk(doc, 'div', 'ft-sb-row');
  const hwPill = mk(doc, 'span', 'ft-sb-hw-pill', `${hw.apiTag} · 大厅就绪`);
  hwPill.id = 'hw-status-pill';
  hwPill.dataset.ftHwCapsule = '1';
  hwPill.title = `GPU: ${hw.fullGpu}\n图形后端: ${hw.hasWebGl2 ? 'WebGL2 OK' : 'WebGL2 Off'} | ${hw.hasWebGpu ? 'WebGPU OK' : 'WebGPU Fallback'}`;

  const reloadBtn = mk(doc, 'button', 'ft-sb-reload-btn', '↻ 重载');
  reloadBtn.type = 'button';
  reloadBtn.id = 'btn-reload';
  reloadBtn.title = '重新加载当前演示视口';
  reloadBtn.style.display = 'none';
  rowStatus.append(hwPill, reloadBtn);

  chromeBox.append(rowTools, rowStatus);
  footHost.appendChild(chromeBox);
  if (isEdgeMinimal) (floatingTarget || appRoot || doc.body)?.appendChild?.(toggleBtn);

  function syncSidebarUi() {
    appRoot?.classList?.toggle('sidebar-collapsed', sidebarCollapsed);
    toggleBtn.classList.toggle('collapsed', sidebarCollapsed);
    if (isEdgeMinimal) {
      toggleBtn.textContent = sidebarCollapsed ? '>>' : '<<';
      toggleBtn.title = sidebarCollapsed ? '展开左侧目录 (>>)' : '收起左侧目录 (<<)';
      toggleBtn.setAttribute?.('aria-label', sidebarCollapsed ? '展开左侧目录' : '收起左侧目录');
    } else {
      toggleBtn.textContent = sidebarCollapsed ? '>> 展开列表' : '<< 收起列表';
    }
  }

  function setSidebarCollapsed(flag, { persist = persistSidebar } = {}) {
    sidebarCollapsed = Boolean(flag);
    syncSidebarUi();
    if (persist && windowObj?.localStorage) {
      try { windowObj.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0'); }
      catch (err) { console.debug?.('[StageChrome] sidebar persist skipped:', err?.message || err); }
    }
    return sidebarCollapsed;
  }

  function setWidescreenAutoCollapse(flag, { persist = persistSidebar } = {}) {
    widescreenAutoCollapse = Boolean(flag);
    prefChk.checked = widescreenAutoCollapse;
    if (persist && windowObj?.localStorage) {
      try { windowObj.localStorage.setItem(WIDESCREEN_STORAGE_KEY, widescreenAutoCollapse ? '1' : '0'); }
      catch (err) { console.debug?.('[StageChrome] widescreen persist skipped:', err?.message || err); }
    }
    onWidescreenPrefChange?.(widescreenAutoCollapse);
    return widescreenAutoCollapse;
  }

  const toggleSidebar = () => setSidebarCollapsed(!sidebarCollapsed);

  function setActiveFeature(feat = null) {
    activeFeat = feat || null;
    if (!activeFeat) {
      reloadBtn.style.display = 'none';
      hwPill.textContent = `${hw.apiTag} · 大厅就绪`;
      return;
    }
    reloadBtn.style.display = 'inline-flex';
    hwPill.textContent = `${hw.apiTag} · ${activeFeat.domainIndex || '00'} ${activeFeat.badge || activeFeat.shortTitle || activeFeat.title}`;
  }

  function updateDemoFps(d = {}) {
    if (disposed || !activeFeat) return;
    const paceTag = d.thermalPacing === 'vsync_60'
      ? '60Hz护温'
      : (d.thermalPacing === 'paced_120' ? '120Hz' : (d.thermalPacing === 'uncapped' ? '无上限' : '实测'));
    const gpuPart = Number(d.gpuMs) > 0 ? ` · ${Number(d.gpuMs).toFixed(2)}ms` : '';
    hwPill.textContent = `${hw.apiTag} · ${Number(d.fps || 0).toFixed(0)} FPS${gpuPart} (${paceTag})`;
  }

  function updateIdleHz(hz = 60) {
    if (disposed) return;
    hwPill.textContent = activeFeat ? `${hw.apiTag} · ${Math.round(hz)} Hz` : `${hw.apiTag} · 大厅 ${Math.round(hz)} Hz`;
  }

  const onToggleClick = () => toggleSidebar();
  const onReloadClick = () => onReload?.(activeFeat);
  const onPrefChange = () => setWidescreenAutoCollapse(prefChk.checked);
  toggleBtn.addEventListener('click', onToggleClick);
  reloadBtn.addEventListener('click', onReloadClick);
  prefChk.addEventListener('change', onPrefChange);

  if (persistSidebar && windowObj?.localStorage) {
    try {
      if (windowObj.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1') setSidebarCollapsed(true, { persist: false });
      if (windowObj.localStorage.getItem(WIDESCREEN_STORAGE_KEY) === '1') setWidescreenAutoCollapse(true, { persist: false });
    } catch (err) {
      console.debug?.('[StageChrome] storage restore skipped:', err?.message || err);
    }
  }

  return {
    setSidebarCollapsed,
    toggleSidebar,
    isSidebarCollapsed: () => sidebarCollapsed,
    getWidescreenAutoCollapse: () => widescreenAutoCollapse,
    setWidescreenAutoCollapse,
    setActiveFeature,
    updateDemoFps,
    updateIdleHz,
    themeSelector,
    getHardwareSummary: () => ({ ...hw }),
    getElement: () => chromeBox,
    getToggleButton: () => toggleBtn,
    dispose() {
      if (disposed) return;
      disposed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      reloadBtn.removeEventListener('click', onReloadClick);
      prefChk.removeEventListener('change', onPrefChange);
      themeSelector.dispose();
      toggleBtn.remove?.();
      chromeBox.remove?.();
    },
  };
}

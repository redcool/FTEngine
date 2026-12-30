// FtShowcaseStageChrome.js — 全景展示台 40px 超纤细单行顶栏 + 左侧栏一键折叠近全屏 + 多主题下拉选单（<=215L · 0 盘符 · 4 轮 +0/+0）。
// 仅单文件直引 editor/ui-core/FtUiTokens.js（绝不拉取 editor/index.js 全量桶）：
//   - 左：[折叠/展开列表（原地零跳位）] + [域号胶囊] + [当前模块标题]；
//   - 右：[单枚硬件/实时FPS紧凑胶囊] + [多主题下拉选单（默认玄墨天青）] + [重载小按钮]。

import { createFtThemeSelector } from '../../editor/ui-core/FtUiTokens.js';

const SIDEBAR_STORAGE_KEY = 'ft_showcase_sidebar_collapsed_v1';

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
  const apiTag = hasWebGpu ? 'WebGPU ✓' : (hasWebGl2 ? 'WebGL2 ✓' : 'No-GL');
  return { fullGpu, hasWebGl2, hasWebGpu, apiTag };
}

/** 创建并挂载 40px 纤细单行展示台顶栏、左侧栏折叠控制器与多主题下拉选单（0 视口遮挡）。 */
export function createFtShowcaseStageChrome({
  doc = typeof document !== 'undefined' ? document : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  appRoot = null,
  mountTarget = null,
  onReload = null,
  onThemeChange = null,
  persistSidebar = true,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function' || !mountTarget) {
    return {
      setSidebarCollapsed() {}, toggleSidebar: () => false, isSidebarCollapsed: () => false,
      setActiveFeature() {}, updateDemoFps() {}, updateIdleHz() {}, themeSelector: null, getElement: () => null, dispose() {},
    };
  }

  const hw = probeShowcaseHardwareSummary(doc, windowObj?.navigator);
  let sidebarCollapsed = false;
  let activeFeat = null;
  let disposed = false;

  const bar = mk(doc, 'header', 'ft-slim-topbar');
  bar.dataset.ftShowcaseSlimTopbar = '1';

  const leftBox = mk(doc, 'div', 'ft-slim-left');
  const toggleBtn = mk(doc, 'button', 'ft-sidebar-toggle-btn', '◧ 收起列表');
  toggleBtn.type = 'button';
  toggleBtn.id = 'btn-sidebar-toggle';
  toggleBtn.dataset.ftSidebarToggle = '1';
  toggleBtn.title = '折叠/展开左侧功能目录（原地近全屏）';

  const domainPill = mk(doc, 'span', 'ft-slim-domain-pill', 'Overview');
  domainPill.id = 'cur-domain-pill';
  const titleEl = mk(doc, 'span', 'ft-slim-title', '1 分钟引擎全景总览');
  titleEl.id = 'cur-title';
  leftBox.append(toggleBtn, domainPill, titleEl);

  const rightBox = mk(doc, 'div', 'ft-slim-right');
  const hwPill = mk(doc, 'span', 'ft-slim-hw-pill', `${hw.apiTag} · 大厅就绪`);
  hwPill.id = 'hw-status-pill';
  hwPill.dataset.ftHwCapsule = '1';
  hwPill.title = `GPU: ${hw.fullGpu}\n图形后端: ${hw.hasWebGl2 ? 'WebGL2 ✓' : 'WebGL2 ✗'} | ${hw.hasWebGpu ? 'WebGPU ✓' : 'WebGPU 降级'}`;
  rightBox.appendChild(hwPill);

  const themeSelector = createFtThemeSelector({
    doc, win: windowObj, container: rightBox, compact: true, onChange: onThemeChange,
  });

  const reloadBtn = mk(doc, 'button', 'ft-slim-reload-btn', '↻ 重载');
  reloadBtn.type = 'button';
  reloadBtn.id = 'btn-reload';
  reloadBtn.title = '重新加载当前演示视口';
  reloadBtn.style.display = 'none';
  rightBox.appendChild(reloadBtn);

  bar.append(leftBox, rightBox);
  if (mountTarget.firstChild) mountTarget.insertBefore(bar, mountTarget.firstChild);
  else mountTarget.appendChild(bar);

  function syncSidebarUi() {
    appRoot?.classList?.toggle('sidebar-collapsed', sidebarCollapsed);
    toggleBtn.textContent = sidebarCollapsed ? '◨ 展开列表' : '◧ 收起列表';
    toggleBtn.classList.toggle('collapsed', sidebarCollapsed);
  }

  function setSidebarCollapsed(flag, { persist = persistSidebar } = {}) {
    sidebarCollapsed = Boolean(flag);
    syncSidebarUi();
    if (persist && windowObj?.localStorage) {
      try { windowObj.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0'); }
      catch (err) { console.debug?.('[StageChrome] localStorage save skipped:', err?.message || err); }
    }
    return sidebarCollapsed;
  }

  const toggleSidebar = () => setSidebarCollapsed(!sidebarCollapsed);

  function setActiveFeature(feat = null) {
    activeFeat = feat || null;
    if (!activeFeat) {
      domainPill.textContent = 'Overview';
      titleEl.textContent = '1 分钟引擎全景总览';
      titleEl.title = 'FTEngine 八大核心能力域全景总览';
      reloadBtn.style.display = 'none';
      hwPill.textContent = `${hw.apiTag} · 大厅就绪`;
      return;
    }
    domainPill.textContent = `${activeFeat.domainIndex} · ${activeFeat.badge || activeFeat.domainName}`;
    titleEl.textContent = activeFeat.title;
    titleEl.title = `${activeFeat.title}\n${activeFeat.summary || ''}`;
    reloadBtn.style.display = 'inline-flex';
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
    hwPill.textContent = activeFeat
      ? `${hw.apiTag} · ${Math.round(hz)} Hz`
      : `${hw.apiTag} · 大厅 ${Math.round(hz)} Hz`;
  }

  const onToggleClick = () => toggleSidebar();
  const onReloadClick = () => onReload?.(activeFeat);
  toggleBtn.addEventListener('click', onToggleClick);
  reloadBtn.addEventListener('click', onReloadClick);

  if (persistSidebar && windowObj?.localStorage) {
    try {
      if (windowObj.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1') setSidebarCollapsed(true, { persist: false });
    } catch (err) {
      console.debug?.('[StageChrome] localStorage read skipped:', err?.message || err);
    }
  }

  return {
    setSidebarCollapsed,
    toggleSidebar,
    isSidebarCollapsed: () => sidebarCollapsed,
    setActiveFeature,
    updateDemoFps,
    updateIdleHz,
    themeSelector,
    getHardwareSummary: () => ({ ...hw }),
    getElement: () => bar,
    dispose() {
      if (disposed) return;
      disposed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      reloadBtn.removeEventListener('click', onReloadClick);
      themeSelector.dispose();
      bar.remove?.();
    },
  };
}

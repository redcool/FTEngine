// FtEditorPublishAndDebugLauncher.js — FTEditor 统一菜单「FT → 文件 → 发布... (Ctrl+Shift+B)」与「FT → 工具 → 远程设备 Debugger...」懒加载弹窗桥接（<=250L · 0 innerHTML）。
// 严格位于 FTEngine/editor/ 内，--release 正式发包 0 B 物理剥离：首屏零加载 build-deploy / remote-debugger，点击或快捷键按需 dynamic import()。

import { injectFtEditorTheme } from './FtEditorTheme.js';
import { isTextEditableTarget } from './FtContextMenu.js';
import { createFtEditorMenuRegistry } from './FtEditorMenuRegistry.js';
import { createFtEditorTopMenuBar } from './FtEditorTopMenuBar.js';

export const FT_EDITOR_LAUNCHER_ITEM_IDS = Object.freeze({
  FILE_PUBLISH: 'file_publish_build_profiles',
  TOOLS_REMOTE_DEBUGGER: 'tools_remote_debugger',
});

const STYLE_ID = 'ft-editor-publish-launcher-style-v1';

function ensureLauncherStyles(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  injectFtEditorTheme(doc);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const mount = doc.head || doc.documentElement || null;
  if (!mount || typeof mount.appendChild !== 'function') return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-launch-backdrop{position:fixed;inset:0;z-index:22500;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(5,9,18,.76);backdrop-filter:blur(7px);}
.ft-launch-backdrop.open{display:flex;}
.ft-launch-dialog{width:min(1160px,calc(100vw - 36px));height:min(84vh,760px);display:flex;flex-direction:column;border-radius:11px;background:#0c1322;border:1px solid rgba(75,119,245,.52);box-shadow:0 24px 64px rgba(0,0,0,.76);overflow:hidden;color:#e2e8f0;font:12px/1.4 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;}
.ft-launch-hdr{height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 14px;background:#111829;border-bottom:1px solid rgba(148,163,184,.2);user-select:none;}
.ft-launch-title{font-weight:700;font-size:13px;color:#f8fafc;display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.ft-launch-tag{padding:2px 8px;border-radius:999px;font:600 10.5px ui-monospace,Consolas,monospace;background:rgba(75,119,245,.18);border:1px solid rgba(75,119,245,.44);color:#93c5fd;}
.ft-launch-close{padding:4px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.3);background:#162033;color:#cbd5e1;font-size:11.5px;font-weight:600;cursor:pointer;}
.ft-launch-close:hover{border-color:#4b77f5;color:#fff;}
.ft-launch-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;padding:8px;background:#09101d;}
.ft-launch-loading{padding:28px;text-align:center;color:#93c5fd;font-size:13px;}`;
  mount.appendChild(st);
}

function mk(doc, tag, cls = '', txt = null) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (txt !== null && txt !== undefined) el.textContent = String(txt);
  return el;
}

/** 向现有 FtEditorMenuRegistry 注册「FT → 文件 → 发布... (Ctrl+Shift+B)」与「FT → 工具 → 远程设备 Debugger...」懒加载弹窗入口。 */
export function createFtEditorPublishAndDebugLauncher({
  menuRegistry, container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  currentScenePath = 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html',
  targetScenePath = null, hubBaseUrl = '', debuggerGroupId = 'tools', enableHotkeys = true,
  loadBuildDeployModule = null, loadRemoteDebuggerModule = null, onModalStateChange = null,
} = {}) {
  if (!menuRegistry || typeof menuRegistry.registerItem !== 'function') throw new TypeError('FtEditorPublishAndDebugLauncher: missing valid menuRegistry');
  const doc = container?.ownerDocument || windowObject?.document || (typeof document !== 'undefined' ? document : null);
  const resolvedTargetPath = targetScenePath || (currentScenePath.startsWith('/') ? currentScenePath : `/${currentScenePath}`);
  let disposed = false, activeKind = null, loadToken = 0;
  let backdropEl = null, titleSpan = null, tagSpan = null, bodyEl = null;
  let buildPanel = null, buildHost = null, buildModPromise = null, buildLoadCount = 0;
  let debuggerPanel = null, debuggerHost = null, debuggerModPromise = null, debuggerLoadCount = 0;

  function ensureModalShell() {
    if (backdropEl || !doc || !container || typeof doc.createElement !== 'function') return backdropEl;
    ensureLauncherStyles(doc);
    backdropEl = mk(doc, 'div', 'ft-launch-backdrop'); backdropEl.dataset.ftLauncherBackdrop = '1';
    const dialog = mk(doc, 'div', 'ft-launch-dialog'); dialog.dataset.ftLauncherDialog = '1';
    const hdr = mk(doc, 'div', 'ft-launch-hdr'), titleWrap = mk(doc, 'div', 'ft-launch-title');
    titleSpan = mk(doc, 'span', '', '打包与发布到设备'); tagSpan = mk(doc, 'span', 'ft-launch-tag', 'Build Profiles');
    titleWrap.append(titleSpan, tagSpan);
    const closeBtn = mk(doc, 'button', 'ft-launch-close', '✕ 关闭 (Esc)');
    closeBtn.type = 'button'; closeBtn.dataset.ftLauncherClose = '1';
    closeBtn.addEventListener('click', () => closeModal());
    hdr.append(titleWrap, closeBtn);
    bodyEl = mk(doc, 'div', 'ft-launch-body');
    dialog.append(hdr, bodyEl); backdropEl.appendChild(dialog);
    backdropEl.addEventListener('click', (ev) => { if (ev?.target === backdropEl) closeModal(); });
    container.appendChild(backdropEl);
    return backdropEl;
  }

  function setStatus(kind) {
    activeKind = kind;
    if (backdropEl) { backdropEl.dataset.ftLauncherKind = kind || ''; backdropEl.classList.toggle('open', Boolean(kind)); }
    menuRegistry.setItemChecked?.(FT_EDITOR_LAUNCHER_ITEM_IDS.FILE_PUBLISH, kind === 'publish');
    menuRegistry.setItemChecked?.(FT_EDITOR_LAUNCHER_ITEM_IDS.TOOLS_REMOTE_DEBUGGER, kind === 'debugger');
    onModalStateChange?.({ activeModal: kind });
  }
  function closeModal() { if (!activeKind) return false; setStatus(null); return true; }

  async function openModalKind(kind, titleText, tagText, loadingText) {
    if (disposed) return null;
    const token = ++loadToken;
    ensureModalShell();
    if (titleSpan) titleSpan.textContent = titleText;
    if (tagSpan) tagSpan.textContent = tagText;
    setStatus(kind);
    const isBuild = kind === 'publish';
    if (isBuild && debuggerHost) debuggerHost.style.display = 'none';
    if (!isBuild && buildHost) buildHost.style.display = 'none';
    let panel = isBuild ? buildPanel : debuggerPanel;
    let host = isBuild ? buildHost : debuggerHost;
    if (!panel && bodyEl && doc) {
      if (host) { host.remove?.(); if (isBuild) buildHost = null; else debuggerHost = null; }
      host = mk(doc, 'div', '');
      host.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;';
      const loading = mk(doc, 'div', 'ft-launch-loading', loadingText);
      host.appendChild(loading); bodyEl.appendChild(host);
      if (isBuild) buildHost = host; else debuggerHost = host;
      const dropOrphanHost = () => {
        if (isBuild ? buildPanel : debuggerPanel) return;
        host.remove?.();
        if (isBuild && buildHost === host) buildHost = null;
        if (!isBuild && debuggerHost === host) debuggerHost = null;
      };
      try {
        let modP = isBuild ? buildModPromise : debuggerModPromise;
        if (!modP) {
          modP = Promise.resolve(isBuild
            ? (typeof loadBuildDeployModule === 'function' ? loadBuildDeployModule() : import('../build-deploy/index.js'))
            : (typeof loadRemoteDebuggerModule === 'function' ? loadRemoteDebuggerModule() : import('../remote-debugger/index.js')));
          if (isBuild) buildModPromise = modP; else debuggerModPromise = modP;
        }
        const mod = await modP;
        if (disposed || token !== loadToken) { dropOrphanHost(); return null; }
        if (isBuild) buildLoadCount += 1; else debuggerLoadCount += 1;
        loading.remove?.();
        panel = isBuild
          ? mod.createFtBuildSettingsPanel({ container: host, currentScenePath, apiBaseUrl: hubBaseUrl })
          : mod.createFtRemoteDebuggerPanel({ container: host, targetScenePath: resolvedTargetPath, hubBaseUrl });
        if (isBuild) buildPanel = panel; else debuggerPanel = panel;
      } catch (err) {
        if (isBuild) buildModPromise = null; else debuggerModPromise = null;
        if (disposed || token !== loadToken) { dropOrphanHost(); return null; }
        loading.textContent = `加载组件失败: ${err?.message || err}`;
        return null;
      }
    }
    if (host) host.style.display = 'flex';
    return panel;
  }
  const openPublishModal = () => openModalKind('publish', '🛠️ 打包与发布到设备 · Build Profiles', 'Ctrl+Shift+B · 5 平台', '正在按需懒加载 Unity 风格 5 平台打包发布组件 (FTEngine/build-deploy)…');
  const openRemoteDebuggerModal = () => openModalKind('debugger', '📡 远程设备 Debugger · 5 标签联调台', 'Ctrl+Shift+D · Profiler/Console/Capture', '正在按需懒加载远程设备 Debugger 组件 (FTEngine/remote-debugger)…');

  menuRegistry.registerItem('file', {
    id: FT_EDITOR_LAUNCHER_ITEM_IDS.FILE_PUBLISH, label: '发布...', shortcut: 'Ctrl+Shift+B', order: 90, separatorBefore: true,
    getChecked: () => activeKind === 'publish', onAction: () => { void openPublishModal(); },
  });
  menuRegistry.registerItem(debuggerGroupId, {
    id: FT_EDITOR_LAUNCHER_ITEM_IDS.TOOLS_REMOTE_DEBUGGER, label: '远程设备 Debugger...', shortcut: 'Ctrl+Shift+D', order: 90, separatorBefore: true,
    getChecked: () => activeKind === 'debugger', onAction: () => { void openRemoteDebuggerModal(); },
  });

  const onKeyDown = (ev) => {
    if (disposed || !ev) return;
    if (ev.code === 'Escape' && activeKind) { ev.stopImmediatePropagation?.(); ev.preventDefault?.(); closeModal(); return; }
    if (!enableHotkeys || isTextEditableTarget(ev.target)) return;
    const modKey = Boolean(ev.ctrlKey || ev.metaKey) && Boolean(ev.shiftKey) && !ev.altKey;
    if (!modKey) return;
    const keyUpper = String(ev.key || '').toUpperCase();
    if (ev.code === 'KeyB' || keyUpper === 'B') { ev.preventDefault?.(); if (activeKind === 'publish') closeModal(); else void openPublishModal(); }
    else if (ev.code === 'KeyD' || keyUpper === 'D') { ev.preventDefault?.(); if (activeKind === 'debugger') closeModal(); else void openRemoteDebuggerModal(); }
  };
  windowObject?.addEventListener?.('keydown', onKeyDown);

  return {
    openPublishModal, openRemoteDebuggerModal, closeModal,
    getActiveModal: () => activeKind,
    getLazyLoadCounts: () => ({ buildDeploy: buildLoadCount, remoteDebugger: debuggerLoadCount }),
    getModalElement: () => backdropEl, getBuildPanel: () => buildPanel, getDebuggerPanel: () => debuggerPanel,
    dispose() {
      if (disposed) return;
      disposed = true; activeKind = null;
      windowObject?.removeEventListener?.('keydown', onKeyDown);
      menuRegistry.unregisterItem?.(FT_EDITOR_LAUNCHER_ITEM_IDS.FILE_PUBLISH);
      menuRegistry.unregisterItem?.(FT_EDITOR_LAUNCHER_ITEM_IDS.TOOLS_REMOTE_DEBUGGER);
      buildPanel?.dispose?.(); buildPanel = null; buildHost = null; buildModPromise = null;
      debuggerPanel?.dispose?.(); debuggerPanel = null; debuggerHost = null; debuggerModPromise = null;
      backdropEl?.remove?.(); backdropEl = null; titleSpan = null; tagSpan = null; bodyEl = null;
    },
  };
}

/** 一步为未挂载顶层 FT 菜单栏的编辑/展示页（如 v1000 / v1100）安装标准左上角 FT 菜单栏与发布/调试器懒加载入口。 */
export function mountFtEditorMenuWithPublishLauncher({
  container = typeof document !== 'undefined' ? document.body : null,
  windowObject = typeof window !== 'undefined' ? window : null,
  brandLabel = 'FT', initiallyExpanded = false,
  currentScenePath = 'examples/v1000-unified-4track-webgpu-hybrid-demo.html',
  targetScenePath = null, extraMenuItems = [], ...launcherOpts
} = {}) {
  const menuRegistry = createFtEditorMenuRegistry();
  for (const spec of (extraMenuItems || [])) { if (spec?.groupId && spec?.id) menuRegistry.registerItem(spec.groupId, spec); }
  const launcher = createFtEditorPublishAndDebugLauncher({ menuRegistry, container, windowObject, currentScenePath, targetScenePath, ...launcherOpts });
  const topMenuBar = createFtEditorTopMenuBar({ menuRegistry, container, windowObject, initiallyExpanded, brandLabel });
  return {
    menuRegistry, topMenuBar, launcher,
    openPublishModal: launcher.openPublishModal, openRemoteDebuggerModal: launcher.openRemoteDebuggerModal, closeModal: launcher.closeModal,
    dispose() { launcher.dispose(); topMenuBar.dispose(); menuRegistry.clear(); },
  };
}

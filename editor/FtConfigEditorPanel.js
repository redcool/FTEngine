// FtConfigEditorPanel.js — FTEditor 通用全 JSON 数据驱动配置面板（接入 FtPanelFrame 32px [▾][↺][×] + 100% FtUiTokens + 无截断自由输入 · F8 · <=350L）。
// 零 Three.js 强依赖、0 动态 HTML 拼接、0 Emoji、0 旧深蓝硬编码，--release 0 B 物理剥离。

import { DEFAULT_ENGINE_CONFIG_BASE_PATH, getDefaultFtConfigRegistry } from '../foundation/config-system/index.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';
import { injectFtUiTokens } from './ui-core/FtUiTokens.js';
import { createFtPanelFrame } from './ui-core/FtPanelFrame.js';
import { createFtSliderRow } from './ui-core/FtUiControls.js';
import { clearDomChildren } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-config-editor-panel-style-v2';

const DOMAIN_LABELS = Object.freeze({
  quality: '画质 Quality', 'virtual-mesh': '虚拟微网格 VM', 'lighting-gi': '光照与 GI',
  'atmosphere-post': '大气与后效', reflections: '反射 SSPR/SSR', decals: '贴花与接缝',
});

function ensurePanelStyles(doc) {
  if (!doc) return;
  injectFtUiTokens(doc);
  if (doc.getElementById?.(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-cfg-wrap{position:fixed;top:54px;right:12px;z-index:var(--z-dock-panel,400);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ft-text-1,#DED9CE);font-size:11.5px;pointer-events:auto;}
.ft-cfg-toggle{cursor:pointer;padding:5px 10px;border-radius:7px;background:var(--ft-surface,rgba(23,25,28,.95));border:1px solid var(--ft-border-focus,rgba(90,143,163,.55));color:var(--ft-accent-hi,#72A6B9);font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,.4);}
.ft-cfg-toggle:hover{background:var(--ft-accent-bg,rgba(90,143,163,.22));color:var(--ft-text-1,#DED9CE);}
.ft-pframe.ft-cfg-panel{position:relative;width:376px;max-height:calc(100vh - 76px);}
.ft-cfg-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:7px 9px;border-bottom:1px solid var(--ft-border-subtle,rgba(222,217,206,.1));background:var(--ft-bg-1,#17191C);flex-shrink:0;}
.ft-cfg-tab{cursor:pointer;padding:3px 7px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.16));background:var(--ft-bg-2,#1D2024);color:var(--ft-text-2,#9A968D);font-size:10.6px;font-weight:600;}
.ft-cfg-tab.active{background:var(--ft-accent-bg,rgba(90,143,163,.24));border-color:var(--ft-border-focus,rgba(90,143,163,.62));color:var(--ft-text-1,#DED9CE);}
.ft-cfg-body{overflow-y:auto;overflow-x:hidden;padding:8px 9px;display:flex;flex-direction:column;gap:6px;flex:1;}
.ft-cfg-row{padding:6px 8px;border-radius:6px;background:var(--ft-bg-1,#17191C);border:1px solid var(--ft-border-subtle,rgba(222,217,206,.09));}
.ft-cfg-row-top{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;}
.ft-cfg-key{font-family:ui-monospace,Consolas,monospace;font-size:10.6px;color:var(--ft-text-1,#DED9CE);font-weight:600;}
.ft-cfg-val{font-family:ui-monospace,Consolas,monospace;font-size:10.6px;color:var(--ft-play-hi,#70AE90);}
.ft-cfg-desc{font-size:10px;color:var(--ft-text-2,#9A968D);line-height:1.35;margin-top:3px;}
.ft-cfg-ctrl select{width:100%;height:24px;padding:0 6px;border-radius:4px;background:var(--ft-bg-0,#111214);color:var(--ft-text-1,#DED9CE);border:1px solid var(--ft-border,rgba(222,217,206,.16));font-size:11px;}
.ft-cfg-foot{display:flex;align-items:center;justify-content:space-between;gap:5px;padding:7px 10px;border-top:1px solid var(--ft-border,rgba(222,217,206,.14));background:var(--ft-bg-2,#1D2024);flex-shrink:0;}
.ft-cfg-btn{cursor:pointer;padding:4px 8px;border-radius:5px;border:1px solid var(--ft-border,rgba(222,217,206,.18));background:var(--ft-bg-3,#24282D);color:var(--ft-text-1,#DED9CE);font-size:11px;}
.ft-cfg-btn:hover{border-color:var(--ft-border-focus,rgba(90,143,163,.62));}
.ft-cfg-btn.primary{background:var(--ft-play-bg,rgba(90,148,120,.22));border-color:rgba(90,148,120,.58);color:var(--ft-play-hi,#70AE90);font-weight:600;}
.ft-cfg-msg{padding:5px 10px;font-size:10.4px;font-family:ui-monospace,Consolas,monospace;background:var(--ft-play-bg,rgba(90,148,120,.14));color:var(--ft-play-hi,#70AE90);border-top:1px solid rgba(90,148,120,.28);flex-shrink:0;}
.ft-cfg-msg.warn{background:var(--ft-gold-bg,rgba(196,155,92,.15));color:var(--ft-gold,#C49B5C);border-top-color:rgba(196,155,92,.36);}`;
  (doc.head || doc.documentElement)?.appendChild?.(st);
}

/** 创建 FTEditor 全 JSON 数据驱动可视化配置面板（统一 FtPanelFrame 32px [▾][↺][×] + 宋韵敦煌令牌）。 */
export function createFtConfigEditorPanel({
  configRegistry = getDefaultFtConfigRegistry(),
  saveBridge = null,
  saveBasePath = DEFAULT_ENGINE_CONFIG_BASE_PATH,
  container = typeof document !== 'undefined' ? document.body : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  windowManager = null,
  panelId = 'ft_config_editor',
  initialDomain = 'atmosphere-post',
  initiallyOpen = false,
  showFloatingToggle = true,
  enableHotkeyF8 = true,
  onAfterSave = null,
} = {}) {
  const bridge = saveBridge || createEditorSaveBridge();
  const domains = configRegistry.domains;
  let activeDomain = domains.includes(initialDomain) ? initialDomain : domains[0];
  let isOpen = Boolean(initiallyOpen);
  let lastStatus = { text: '就绪：修改任意参数立即生效，点保存写回项目 JSON', warn: false };
  let isInternalEdit = false, externalSyncCount = 0, disposed = false;
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrap = null, btnToggle = null, frame = null, panel = null, tabsEl = null, bodyEl = null, msgEl = null;

  function setStatus(text, warn = false) {
    lastStatus = { text: String(text || ''), warn: Boolean(warn) };
    if (msgEl) { msgEl.textContent = lastStatus.text; msgEl.classList?.toggle?.('warn', lastStatus.warn); }
  }

  function updateParam(domain, dotPath, rawValue) {
    isInternalEdit = true;
    try {
      const res = configRegistry.setParam(domain, dotPath, rawValue);
      if (res.clamped && res.log) setStatus(res.log.message, true);
      else setStatus(`已热更新 ${domain}.${dotPath} = ${JSON.stringify(res.value)}`, false);
      return res;
    } finally {
      isInternalEdit = false;
    }
  }

  async function saveDomain(domain = activeDomain, { allowOfflineDownload = true } = {}) {
    const cleanBase = String(saveBasePath || DEFAULT_ENGINE_CONFIG_BASE_PATH).replace(/\/+$/, '');
    const targetPath = `${cleanBase}/${domain}.json`;
    const jsonText = configRegistry.exportDomainJson(domain, 2);
    const result = await bridge.saveDocument({ targetPath, content: jsonText, kind: 'engineConfig' });
    if (result.saved) setStatus(`已保存 ${targetPath}（开发服务原子落盘）`, false);
    else if (allowOfflineDownload) {
      bridge.downloadJsonFile(`${domain}.json`, jsonText);
      setStatus(`离线模式已导出下载 ${domain}.json`, true);
    }
    onAfterSave?.({ domain, targetPath, result });
    return result;
  }

  async function saveAllDomains() {
    const results = {};
    if (domains.length === 0) return { mode: 'empty', results };
    const firstDomain = domains[0];
    const firstRes = await saveDomain(firstDomain, { allowOfflineDownload: false });
    results[firstDomain] = firstRes;
    if (!firstRes.saved) {
      const bundleObj = { $bundleVersion: '1.0.0', saveBasePath, domains: {} };
      for (const d of domains) {
        bundleObj.domains[d] = configRegistry.exportDomainObject(d);
        if (!results[d]) results[d] = { saved: false, mode: 'offline_bundle' };
      }
      bridge.downloadJsonFile('ft-engine-config-bundle.json', `${JSON.stringify(bundleObj, null, 2)}\n`);
      setStatus(`离线模式已合并导出 1 份 ft-engine-config-bundle.json（含全部 ${domains.length} 域）`, true);
      return { mode: 'offline_bundle', bundleFile: 'ft-engine-config-bundle.json', results };
    }
    let savedCount = 1;
    for (let i = 1; i < domains.length; i += 1) {
      const d = domains[i];
      results[d] = await saveDomain(d, { allowOfflineDownload: false });
      if (results[d].saved) savedCount += 1;
    }
    setStatus(`已原子保存全部 ${savedCount}/${domains.length} 份项目 JSON`, savedCount < domains.length);
    return { mode: 'dev_server', savedCount, results };
  }

  function resetDomainToDefaults(domain = activeDomain) {
    isInternalEdit = true;
    try { configRegistry.resetDomain(domain); } finally { isInternalEdit = false; }
    setStatus(`↺ 已原子重置 ${domain} 为引擎出厂默认值并生效`, false);
    if (isOpen && domain === activeDomain) renderEntries();
  }

  function renderTabs() {
    if (!tabsEl || !doc || typeof doc.createElement !== 'function') return;
    clearDomChildren(tabsEl);
    for (const d of domains) {
      const b = doc.createElement('button'); b.type = 'button';
      b.className = `ft-cfg-tab${d === activeDomain ? ' active' : ''}`;
      b.textContent = DOMAIN_LABELS[d] || d;
      b.addEventListener('click', () => { activeDomain = d; renderTabs(); renderEntries(); });
      tabsEl.appendChild(b);
    }
  }

  function renderEntries() {
    if (!bodyEl || !doc || typeof doc.createElement !== 'function') return;
    clearDomChildren(bodyEl);
    const entries = configRegistry.getSchemaEntries(activeDomain);
    for (const e of entries) {
      const row = doc.createElement('div'); row.className = 'ft-cfg-row';
      const top = doc.createElement('div'); top.className = 'ft-cfg-row-top';
      const kEl = doc.createElement('span'); kEl.className = 'ft-cfg-key'; kEl.textContent = e.path;
      const vEl = doc.createElement('span'); vEl.className = 'ft-cfg-val'; vEl.textContent = String(e.value);
      top.append(kEl, vEl); row.appendChild(top);

      const ctrl = doc.createElement('div'); ctrl.className = 'ft-cfg-ctrl';
      if (e.type === 'number') {
        const ctl = createFtSliderRow({
          doc, label: '数值', value: e.value, min: e.min ?? 0, max: e.max ?? 1, step: e.step ?? 0.01,
          defaultValue: e.default ?? e.value, fieldKey: `${activeDomain}.${e.path}`,
          onInput: (val) => { const r = updateParam(activeDomain, e.path, val); vEl.textContent = String(r.value); },
        });
        ctrl.appendChild(ctl.row);
      } else if (e.type === 'boolean') {
        const lbl = doc.createElement('label');
        const chk = doc.createElement('input'); chk.type = 'checkbox'; chk.checked = Boolean(e.value);
        const stateText = doc.createTextNode(chk.checked ? ' 已开启' : ' 已关闭');
        chk.addEventListener('change', () => {
          const r = updateParam(activeDomain, e.path, chk.checked);
          vEl.textContent = String(r.value); stateText.textContent = r.value ? ' 已开启' : ' 已关闭';
        });
        lbl.append(chk, stateText); ctrl.appendChild(lbl);
      } else if (e.type === 'enum' && Array.isArray(e.options)) {
        const sel = doc.createElement('select');
        for (const opt of e.options) {
          const o = doc.createElement('option'); o.value = String(opt); o.textContent = String(opt);
          if (opt === e.value) o.selected = true;
          sel.appendChild(o);
        }
        sel.addEventListener('change', () => {
          const matched = e.options.find((x) => String(x) === sel.value);
          const r = updateParam(activeDomain, e.path, matched !== undefined ? matched : sel.value);
          vEl.textContent = String(r.value);
        });
        ctrl.appendChild(sel);
      }
      row.appendChild(ctrl);
      if (e.desc) {
        const dEl = doc.createElement('div'); dEl.className = 'ft-cfg-desc';
        dEl.textContent = `${e.desc}${e.type === 'number' ? ` [${e.min} ~ ${e.max}]` : ''}`;
        row.appendChild(dEl);
      }
      bodyEl.appendChild(row);
    }
  }

  function syncOpen() {
    if (!wrap) return;
    if (isOpen && windowManager?.allPanelsHidden) windowManager.setAllPanelsHidden(false);
    btnToggle.style.display = (!isOpen && showFloatingToggle) ? 'inline-block' : 'none';
    panel.style.display = isOpen ? 'flex' : 'none';
    if (windowManager && !showFloatingToggle) {
      wrap.style.display = isOpen ? 'block' : 'none';
      if (isOpen) windowManager.bringToFront?.(panelId);
    }
    if (isOpen) { renderTabs(); renderEntries(); }
  }

  const unsubRegistry = configRegistry.onChange(({ domain }) => {
    if (disposed || isInternalEdit) return;
    if (domain === activeDomain) { externalSyncCount += 1; if (isOpen) renderEntries(); }
  });

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyF8) return;
    if (ev.key === 'F8') { ev.preventDefault?.(); isOpen = !isOpen; syncOpen(); }
  }

  if (doc && typeof doc.createElement === 'function' && container) {
    ensurePanelStyles(doc);
    wrap = doc.createElement('div');
    wrap.className = 'ft-cfg-wrap'; wrap.id = 'ft-config-editor-panel';
    if (wrap.dataset) wrap.dataset.ftPanelFrame = '1';
    btnToggle = doc.createElement('button'); btnToggle.type = 'button'; btnToggle.className = 'ft-cfg-toggle'; btnToggle.textContent = '引擎 JSON 配置 (F8)';
    btnToggle.addEventListener('click', () => { isOpen = true; syncOpen(); });
    wrap.appendChild(btnToggle);

    frame = createFtPanelFrame({
      container: wrap, doc, windowObj, panelId, title: '引擎 JSON 配置', icon: 'gear', shortcut: 'F8',
      className: 'ft-cfg-panel', windowManager: null, draggable: false, resizable: false, onClose: () => { isOpen = false; syncOpen(); },
    });
    panel = frame.root;
    panel.style.position = 'relative';
    tabsEl = doc.createElement('div'); tabsEl.className = 'ft-cfg-tabs';
    bodyEl = doc.createElement('div'); bodyEl.className = 'ft-cfg-body';
    msgEl = doc.createElement('div'); msgEl.className = 'ft-cfg-msg'; msgEl.textContent = lastStatus.text;

    const foot = doc.createElement('div'); foot.className = 'ft-cfg-foot';
    const btnReset = doc.createElement('button'); btnReset.type = 'button'; btnReset.className = 'ft-cfg-btn'; btnReset.textContent = '↺ 重置默认';
    btnReset.addEventListener('click', () => resetDomainToDefaults(activeDomain));
    const btnSave = doc.createElement('button'); btnSave.type = 'button'; btnSave.className = 'ft-cfg-btn primary'; btnSave.textContent = '保存当前 JSON';
    btnSave.addEventListener('click', () => { saveDomain(activeDomain); });
    const btnSaveAll = doc.createElement('button'); btnSaveAll.type = 'button'; btnSaveAll.className = 'ft-cfg-btn'; btnSaveAll.textContent = '保存全部';
    btnSaveAll.addEventListener('click', () => { saveAllDomains(); });
    foot.append(btnReset, btnSave, btnSaveAll);

    frame.body.append(tabsEl, bodyEl, msgEl, foot);
    container.appendChild(wrap);
    if (windowManager && typeof windowManager.registerPanel === 'function') {
      wrap.style.width = '376px'; panel.style.width = '100%'; panel.style.height = '100%';
      windowManager.registerPanel(panelId, wrap, {
        dragHandleEl: frame.header, bodyEl: frame.body, injectHeaderControls: false, minWidth: 300, minHeight: 220,
      });
      frame.collapseBtn?.addEventListener('click', () => windowManager.togglePanelCollapsed?.(panelId));
      frame.resetBtn?.addEventListener('click', () => windowManager.resetPanelLayout?.(panelId));
    }
    windowObj?.addEventListener?.('keydown', onKeyDown);
    syncOpen();
  }

  return {
    getSaveBasePath: () => saveBasePath, getActiveDomain: () => activeDomain,
    setActiveDomain: (d) => { if (domains.includes(d)) { activeDomain = d; renderTabs(); renderEntries(); } },
    setOpen: (v) => { isOpen = Boolean(v); syncOpen(); }, isOpen: () => isOpen,
    updateParam, saveDomain, saveAllDomains, resetDomainToDefaults,
    getStatus: () => ({ ...lastStatus }), getExternalSyncCount: () => externalSyncCount,
    getSchemaEntries: (d = activeDomain) => configRegistry.getSchemaEntries(d),
    dispose() {
      if (disposed) return;
      disposed = true; unsubRegistry();
      windowManager?.unregisterPanel?.(panelId);
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      frame?.dispose?.(); wrap?.remove?.();
    },
  };
}

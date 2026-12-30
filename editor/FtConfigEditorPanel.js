// FtConfigEditorPanel.js — FTEditor 通用全 JSON 数据驱动配置面板（自动按 JSON 元数据渲染滑块/开关/下拉框 + 双向同步热更 + 一键保存 JSON，<=325L）。
// 零 Three.js 强依赖、支持任意 FTEditor 工作台或独立演示页 1 行挂载（亦可在 Node 无头环境下直接单测全交互、双向同步与保存链路）。

import {
  DEFAULT_ENGINE_CONFIG_BASE_PATH,
  getDefaultFtConfigRegistry,
} from '../foundation/config-system/index.js';
import { createEditorSaveBridge } from './EditorSaveBridge.js';
import { clearDomChildren } from './ui-core/FtSafeDom.js';

const STYLE_ID = 'ft-config-editor-panel-style';

const DOMAIN_LABELS = Object.freeze({
  quality: '画质 Quality',
  'virtual-mesh': '虚拟微网格 VM',
  'lighting-gi': '光照与 GI',
  'atmosphere-post': '大气与后效',
  reflections: '反射 SSPR/SSR',
  decals: '贴花与接缝',
});

function ensurePanelStyles(doc) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = STYLE_ID;
  st.textContent = `
.ft-cfg-wrap{position:fixed;top:54px;right:12px;z-index:32;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:#e2e8f0;font-size:11.5px;pointer-events:auto;}
.ft-cfg-toggle{cursor:pointer;padding:5px 10px;border-radius:8px;background:rgba(15,23,42,0.92);border:1px solid rgba(56,189,248,0.48);color:#7dd3fc;font-weight:600;box-shadow:0 6px 18px rgba(0,0,0,0.4);}
.ft-cfg-toggle:hover{background:rgba(14,165,233,0.22);color:#fff;}
.ft-cfg-panel{width:372px;max-height:calc(100vh - 76px);display:flex;flex-direction:column;background:rgba(9,14,26,0.94);backdrop-filter:blur(12px);border:1px solid rgba(56,189,248,0.46);border-radius:11px;box-shadow:0 14px 36px rgba(0,0,0,0.6);overflow:hidden;}
.ft-cfg-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid rgba(148,163,184,0.2);background:rgba(15,23,42,0.85);}
.ft-cfg-head b{color:#38bdf8;font-size:12.5px;}
.ft-cfg-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:7px 9px;border-bottom:1px solid rgba(148,163,184,0.16);}
.ft-cfg-tab{cursor:pointer;padding:3px 7px;border-radius:6px;border:1px solid rgba(148,163,184,0.28);background:rgba(30,41,59,0.8);color:#cbd5e1;font-size:10.8px;}
.ft-cfg-tab.active{background:#0284c7;border-color:#38bdf8;color:#fff;font-weight:600;}
.ft-cfg-body{overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:7px;flex:1;}
.ft-cfg-row{padding:6px 8px;border-radius:7px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.16);}
.ft-cfg-row-top{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;}
.ft-cfg-key{font-family:ui-monospace,Consolas,monospace;font-size:10.8px;color:#e2e8f0;font-weight:600;}
.ft-cfg-val{font-family:ui-monospace,Consolas,monospace;font-size:10.8px;color:#34d399;}
.ft-cfg-desc{font-size:10.2px;color:#94a3b8;line-height:1.35;margin-top:3px;}
.ft-cfg-ctrl input[type=range]{width:100%;accent-color:#38bdf8;}
.ft-cfg-ctrl select{width:100%;padding:3px 6px;border-radius:5px;background:#0f172a;color:#f8fafc;border:1px solid rgba(148,163,184,0.35);font-size:11px;}
.ft-cfg-foot{display:flex;align-items:center;justify-content:space-between;gap:5px;padding:8px 10px;border-top:1px solid rgba(148,163,184,0.2);background:rgba(15,23,42,0.9);}
.ft-cfg-btn{cursor:pointer;padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(30,41,59,0.9);color:#e2e8f0;font-size:11px;}
.ft-cfg-btn.primary{background:#047857;border-color:#34d399;color:#fff;font-weight:600;}
.ft-cfg-msg{padding:5px 10px;font-size:10.5px;font-family:ui-monospace,Consolas,monospace;background:rgba(16,185,129,0.12);color:#a7f3d0;border-top:1px solid rgba(16,185,129,0.28);}
.ft-cfg-msg.warn{background:rgba(245,158,11,0.14);color:#fde68a;border-top-color:rgba(245,158,11,0.35);}
`;
  doc.head.appendChild(st);
}

/**
 * 创建 FTEditor 全 JSON 数据驱动可视化配置面板：
 * - 双向订阅 configRegistry.onChange（外部热加载/resetDomain 时已打开面板控件实时刷新）；
 * - 重置默认调用原子 configRegistry.resetDomain(domain)（消除逐键克隆风暴）；
 * - 离线 saveAllDomains 自动合并导出单份 ft-engine-config-bundle.json（防连弹 6 次下载被浏览器拦截）。
 */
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
  let isInternalEdit = false;
  let externalSyncCount = 0;
  let disposed = false;

  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let wrap = null, btnToggle = null, panel = null, tabsEl = null, bodyEl = null, msgEl = null;

  function setStatus(text, warn = false) {
    lastStatus = { text: String(text || ''), warn: Boolean(warn) };
    if (msgEl) {
      msgEl.textContent = lastStatus.text;
      msgEl.classList.toggle('warn', lastStatus.warn);
    }
  }

  /** 按路径更新单个配置项（立即钳制验证 + 热生效 + 反馈告警）。 */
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

  /** 将指定配置域写回项目 JSON（保留全部 min/max/options/desc 元数据与当前值）。 */
  async function saveDomain(domain = activeDomain, { allowOfflineDownload = true } = {}) {
    const cleanBase = String(saveBasePath || DEFAULT_ENGINE_CONFIG_BASE_PATH).replace(/\/+$/, '');
    const targetPath = `${cleanBase}/${domain}.json`;
    const jsonText = configRegistry.exportDomainJson(domain, 2);
    const result = await bridge.saveDocument({ targetPath, content: jsonText, kind: 'engineConfig' });
    if (result.saved) {
      setStatus(`✅ 已保存 ${targetPath}（开发服务原子落盘）`, false);
    } else if (allowOfflineDownload) {
      bridge.downloadJsonFile(`${domain}.json`, jsonText);
      setStatus(`💾 离线模式已导出下载 ${domain}.json`, true);
    }
    onAfterSave?.({ domain, targetPath, result });
    return result;
  }

  /** 一键保存全部配置域 JSON（在线逐文件原子保存；离线探测到服务端不可用时自动合并单次导出 bundle JSON 防拦截）。 */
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
      const bundleText = `${JSON.stringify(bundleObj, null, 2)}\n`;
      bridge.downloadJsonFile('ft-engine-config-bundle.json', bundleText);
      setStatus(`💾 离线模式已合并导出 1 份 ft-engine-config-bundle.json（含全部 ${domains.length} 域）`, true);
      return { mode: 'offline_bundle', bundleFile: 'ft-engine-config-bundle.json', results };
    }

    let savedCount = 1;
    for (let i = 1; i < domains.length; i += 1) {
      const d = domains[i];
      results[d] = await saveDomain(d, { allowOfflineDownload: false });
      if (results[d].saved) savedCount += 1;
    }
    setStatus(`✅ 已原子保存全部 ${savedCount}/${domains.length} 份项目 JSON`, savedCount < domains.length);
    return { mode: 'dev_server', savedCount, results };
  }

  /** 原子重置当前配置域为引擎出厂默认值（单次克隆与广播，零风暴，包 isInternalEdit 防打开态双次渲染）。 */
  function resetDomainToDefaults(domain = activeDomain) {
    isInternalEdit = true;
    try {
      configRegistry.resetDomain(domain);
    } finally {
      isInternalEdit = false;
    }
    setStatus(`↺ 已原子重置 ${domain} 为引擎出厂默认值并生效`, false);
    if (isOpen && domain === activeDomain) renderEntries();
  }

  function renderTabs() {
    if (!tabsEl || !doc || typeof doc.createElement !== 'function') return;
    clearDomChildren(tabsEl);
    for (const d of domains) {
      const b = doc.createElement('button');
      b.type = 'button';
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
      const row = doc.createElement('div');
      row.className = 'ft-cfg-row';
      const top = doc.createElement('div');
      top.className = 'ft-cfg-row-top';
      const kEl = doc.createElement('span'); kEl.className = 'ft-cfg-key'; kEl.textContent = e.path;
      const vEl = doc.createElement('span'); vEl.className = 'ft-cfg-val'; vEl.textContent = String(e.value);
      top.append(kEl, vEl);
      row.appendChild(top);

      const ctrl = doc.createElement('div');
      ctrl.className = 'ft-cfg-ctrl';
      if (e.type === 'number') {
        const inp = doc.createElement('input');
        inp.type = 'range';
        inp.min = String(e.min ?? 0);
        inp.max = String(e.max ?? 1);
        inp.step = String(e.step ?? 0.01);
        inp.value = String(e.value);
        inp.addEventListener('input', () => {
          const r = updateParam(activeDomain, e.path, Number(inp.value));
          vEl.textContent = String(r.value);
        });
        ctrl.appendChild(inp);
      } else if (e.type === 'boolean') {
        const lbl = doc.createElement('label');
        const chk = doc.createElement('input');
        chk.type = 'checkbox'; chk.checked = Boolean(e.value);
        const stateText = doc.createTextNode(chk.checked ? ' 已开启' : ' 已关闭');
        chk.addEventListener('change', () => {
          const r = updateParam(activeDomain, e.path, chk.checked);
          vEl.textContent = String(r.value);
          stateText.textContent = r.value ? ' 已开启' : ' 已关闭';
        });
        lbl.append(chk, stateText);
        ctrl.appendChild(lbl);
      } else if (e.type === 'enum' && Array.isArray(e.options)) {
        const sel = doc.createElement('select');
        for (const opt of e.options) {
          const o = doc.createElement('option');
          o.value = String(opt); o.textContent = String(opt);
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
        const dEl = doc.createElement('div');
        dEl.className = 'ft-cfg-desc';
        const rangeHint = e.type === 'number' ? ` [${e.min} ~ ${e.max}]` : '';
        dEl.textContent = `${e.desc}${rangeHint}`;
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

  // 双向订阅外部配置变更（applyProjectConfigs / loadProjectConfigsFromHttp / 外部 setParam / resetDomain）
  const unsubRegistry = configRegistry.onChange(({ domain }) => {
    if (disposed || isInternalEdit) return;
    if (domain === activeDomain) {
      externalSyncCount += 1;
      if (isOpen) renderEntries();
    }
  });

  function onKeyDown(ev) {
    if (disposed || !enableHotkeyF8) return;
    if (ev.key === 'F8') { ev.preventDefault?.(); isOpen = !isOpen; syncOpen(); }
  }

  if (doc && typeof doc.createElement === 'function' && container) {
    ensurePanelStyles(doc);
    wrap = doc.createElement('div');
    wrap.className = 'ft-cfg-wrap';
    wrap.id = 'ft-config-editor-panel';

    btnToggle = doc.createElement('button');
    btnToggle.type = 'button';
    btnToggle.className = 'ft-cfg-toggle';
    btnToggle.textContent = '⚙️ 引擎 JSON 配置 (F8)';
    btnToggle.addEventListener('click', () => { isOpen = true; syncOpen(); });

    panel = doc.createElement('div');
    panel.className = 'ft-cfg-panel';
    const head = doc.createElement('div');
    head.className = 'ft-cfg-head';
    const title = doc.createElement('b'); title.textContent = '⚙️ FTEditor · JSON 数据驱动配置';
    const btnClose = doc.createElement('button'); btnClose.type = 'button'; btnClose.className = 'ft-cfg-btn'; btnClose.textContent = '收起 (F8)';
    btnClose.addEventListener('click', () => { isOpen = false; syncOpen(); });
    head.append(title, btnClose);

    tabsEl = doc.createElement('div'); tabsEl.className = 'ft-cfg-tabs';
    bodyEl = doc.createElement('div'); bodyEl.className = 'ft-cfg-body';
    msgEl = doc.createElement('div'); msgEl.className = 'ft-cfg-msg'; msgEl.textContent = lastStatus.text;

    const foot = doc.createElement('div'); foot.className = 'ft-cfg-foot';
    const btnReset = doc.createElement('button'); btnReset.type = 'button'; btnReset.className = 'ft-cfg-btn'; btnReset.textContent = '↺ 重置默认';
    btnReset.addEventListener('click', () => resetDomainToDefaults(activeDomain));
    const btnSave = doc.createElement('button'); btnSave.type = 'button'; btnSave.className = 'ft-cfg-btn primary'; btnSave.textContent = '💾 保存当前 JSON';
    btnSave.addEventListener('click', () => { saveDomain(activeDomain); });
    const btnSaveAll = doc.createElement('button'); btnSaveAll.type = 'button'; btnSaveAll.className = 'ft-cfg-btn'; btnSaveAll.textContent = '保存全部';
    btnSaveAll.addEventListener('click', () => { saveAllDomains(); });
    foot.append(btnReset, btnSave, btnSaveAll);

    const contentWrap = doc.createElement('div');
    contentWrap.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;';
    contentWrap.append(tabsEl, bodyEl, msgEl, foot);
    panel.append(head, contentWrap);
    wrap.append(btnToggle, panel);
    container.appendChild(wrap);
    if (windowManager && typeof windowManager.registerPanel === 'function') {
      wrap.style.width = '372px';
      panel.style.width = '100%';
      panel.style.height = '100%';
      windowManager.registerPanel(panelId, wrap, {
        dragHandleEl: head,
        bodyEl: contentWrap,
        injectHeaderControls: true,
        minWidth: 300,
        minHeight: 220,
      });
    }
    windowObj?.addEventListener?.('keydown', onKeyDown);
    syncOpen();
  }

  return {
    getSaveBasePath: () => saveBasePath,
    getActiveDomain: () => activeDomain,
    setActiveDomain: (d) => { if (domains.includes(d)) { activeDomain = d; renderTabs(); renderEntries(); } },
    setOpen: (v) => { isOpen = Boolean(v); syncOpen(); },
    isOpen: () => isOpen,
    updateParam,
    saveDomain,
    saveAllDomains,
    resetDomainToDefaults,
    getStatus: () => ({ ...lastStatus }),
    getExternalSyncCount: () => externalSyncCount,
    getSchemaEntries: (d = activeDomain) => configRegistry.getSchemaEntries(d),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubRegistry();
      windowManager?.unregisterPanel?.(panelId);
      windowObj?.removeEventListener?.('keydown', onKeyDown);
      wrap?.remove?.();
    },
  };
}

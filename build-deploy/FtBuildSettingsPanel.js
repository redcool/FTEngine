// FtBuildSettingsPanel.js — Unity 6 Build Profiles 风格三栏打包与设备发布面板（<=350L，纯 textContent/安全 DOM，0 innerHTML）。
// 左栏：5 大平台 Profile + Switch Platform；中栏：Scenes In Build 排序勾选 + Player/Build Settings；右栏：包体报告与扫码/ADB 部署。

import { createFtBuildProfileModel, FT_BUILD_PROFILE_CATALOG } from './FtBuildProfileModel.js';
import { createFtBuildReportView } from './FtBuildReportView.js';
import { injectFtEditorTheme } from '../editor/FtEditorTheme.js';

function el(doc, tag, styleText = '', text = '') {
  const node = doc.createElement(tag);
  if (styleText) node.style.cssText = styleText;
  if (text !== '') node.textContent = text;
  return node;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 创建并挂载独立 Unity 风格 Build Profiles & Device Deploy 面板。 */
export function createFtBuildSettingsPanel(options = {}) {
  const doc = options.doc || options.container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('createFtBuildSettingsPanel 需要有效的 document 对象');
  injectFtEditorTheme(doc);
  const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const apiBase = String(options.apiBaseUrl || '').replace(/\/+$/, '');
  const ownsModel = !options.model;
  const model = options.model || createFtBuildProfileModel(options.initialState || {});
  let busy = false;
  let lastReport = null;

  const panel = el(doc, 'div', 'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#0f172a;border:1px solid #26364d;border-radius:10px;overflow:hidden;color:#e2e8f0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 16px 40px rgba(0,0,0,0.45);');
  panel.dataset.ftBuildSettingsPanel = '1';

  const header = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;padding:9px 14px;background:#131f33;border-bottom:1px solid #24364d;');
  const titleWrap = el(doc, 'div', 'display:flex;align-items:center;gap:10px;');
  titleWrap.appendChild(el(doc, 'span', 'font-weight:700;font-size:14px;color:#f8fafc;', '🛠️ Build Profiles & Device Deploy'));
  const activePlatformBadge = el(doc, 'span', 'font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(52,211,153,0.16);border:1px solid rgba(52,211,153,0.45);color:#34d399;');
  titleWrap.appendChild(activePlatformBadge);

  const headerBtns = el(doc, 'div', 'display:flex;gap:8px;align-items:center;');
  const refreshDevBtn = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:5px;padding:4px 9px;font-size:11.5px;cursor:pointer;', '🔄 探测局域网 / ADB');
  headerBtns.appendChild(refreshDevBtn);
  if (typeof options.onClose === 'function') {
    const closeBtn = el(doc, 'button', 'background:transparent;color:#94a3b8;border:1px solid #334155;border-radius:5px;padding:3px 8px;cursor:pointer;', '✕');
    closeBtn.addEventListener('click', () => options.onClose());
    headerBtns.appendChild(closeBtn);
  }
  header.appendChild(titleWrap);
  header.appendChild(headerBtns);

  // 主体三栏
  const bodyGrid = el(doc, 'div', 'display:grid;grid-template-columns:215px minmax(290px,1.25fr) minmax(270px,1fr);flex:1;min-height:0;overflow:hidden;');

  // 左栏：5 平台列表
  const leftCol = el(doc, 'div', 'display:flex;flex-direction:column;justify-content:space-between;padding:10px;background:#0b1322;border-right:1px solid #1e293b;overflow-y:auto;');
  const profileListBox = el(doc, 'div', 'display:flex;flex-direction:column;gap:6px;');
  const switchPlatformBtn = el(doc, 'button', 'margin-top:10px;width:100%;padding:7px 10px;border-radius:6px;border:1px solid #38bdf8;background:#0284c7;color:#ffffff;font-weight:600;font-size:12px;cursor:pointer;', 'Switch Platform');
  switchPlatformBtn.addEventListener('click', () => {
    const prev = model.getState().activeProfileId;
    model.switchActivePlatform();
    const next = model.getState().activeProfile;
    if (prev !== next.id) reportView.appendLog('ok', `已切换目标激活平台 -> ${next.name} (${next.id})`);
  });
  leftCol.appendChild(profileListBox);
  leftCol.appendChild(switchPlatformBtn);

  // 中栏：Scenes In Build + Player & Build Settings + 底部构建按钮
  const centerCol = el(doc, 'div', 'display:flex;flex-direction:column;gap:10px;padding:10px 12px;overflow-y:auto;background:#0f172a;');

  const scenesBox = el(doc, 'div', 'background:#131f33;border:1px solid #23354d;border-radius:8px;padding:9px;display:flex;flex-direction:column;gap:6px;');
  const scenesHeader = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;');
  scenesHeader.appendChild(el(doc, 'span', 'font-weight:700;font-size:12.5px;color:#f8fafc;', '🎬 Scenes In Build (Index 0 为启动首场景)'));
  const addCurSceneBtn = el(doc, 'button', 'background:#1e293b;color:#38bdf8;border:1px solid #334155;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;', '+ 添加当前场景');
  addCurSceneBtn.addEventListener('click', () => {
    const curPath =
      (typeof options.getCurrentScenePath === 'function' ? options.getCurrentScenePath() : options.currentScenePath) ||
      'examples/v1140-build-and-remote-debugger-demo.html';
    if (model.addScene(curPath)) reportView.appendLog('info', `已加入构建场景：${curPath}`);
  });
  scenesHeader.appendChild(addCurSceneBtn);
  const scenesRows = el(doc, 'div', 'display:flex;flex-direction:column;gap:4px;max-height:118px;overflow-y:auto;');
  scenesBox.appendChild(scenesHeader);
  scenesBox.appendChild(scenesRows);

  // Player & Build Settings 表单
  const settingsBox = el(doc, 'div', 'background:#131f33;border:1px solid #23354d;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:8px;');
  settingsBox.appendChild(el(doc, 'div', 'font-weight:700;font-size:12.5px;color:#f8fafc;', '⚙️ Player Settings & Build Options'));

  const formGrid = el(doc, 'div', 'display:grid;grid-template-columns:1fr 1fr;gap:7px;font-size:11.5px;');
  const makeField = (labelText, inputEl) => {
    const wrap = el(doc, 'label', 'display:flex;flex-direction:column;gap:3px;color:#94a3b8;');
    wrap.appendChild(el(doc, 'span', '', labelText));
    wrap.appendChild(inputEl);
    return wrap;
  };
  const inputCss = 'background:#09101b;color:#f8fafc;border:1px solid #334155;border-radius:4px;padding:4px 6px;font-size:11.5px;';
  const appNameIn = el(doc, 'input', inputCss);
  const bundleIdIn = el(doc, 'input', inputCss);
  const versionWrap = el(doc, 'div', 'display:flex;gap:4px;');
  const versionIn = el(doc, 'input', `${inputCss}flex:1;min-width:0;`);
  const bumpVerBtn = el(doc, 'button', 'background:#1e293b;color:#34d399;border:1px solid #334155;border-radius:4px;padding:0 7px;font-size:11px;cursor:pointer;', '+1');
  bumpVerBtn.title = '自增构建修订号';
  bumpVerBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const nextVer = model.incrementVersion();
    reportView.appendLog('info', `版本号自增 -> ${nextVer}`);
  });
  versionWrap.appendChild(versionIn);
  versionWrap.appendChild(bumpVerBtn);

  const makeSelect = (pairs) => {
    const s = el(doc, 'select', inputCss);
    for (const [v, l] of pairs) {
      const o = el(doc, 'option', '', l);
      o.value = v;
      s.appendChild(o);
    }
    return s;
  };
  const qualitySel = makeSelect([['low', 'Low (移动保底)'], ['medium', 'Medium'], ['high', 'High (默认推荐)'], ['ultra', 'Ultra (桌面满血)']]);
  const commSel = makeSelect([['procedural-only', '裁剪商业包 (0-404 纯程序化)'], ['commercial-bundled', '按清单裁剪打入 SharedAssets']]);
  const compSel = makeSelect([['gzip', 'Gzip 静态压缩'], ['brotli', 'Brotli 高密压缩'], ['none', '不压缩 (最快构建)']]);

  appNameIn.addEventListener('change', () => model.updatePlayerSettings({ appName: appNameIn.value }));
  bundleIdIn.addEventListener('change', () => model.updatePlayerSettings({ bundleId: bundleIdIn.value }));
  versionIn.addEventListener('change', () => model.updatePlayerSettings({ version: versionIn.value }));
  qualitySel.addEventListener('change', () => model.updatePlayerSettings({ qualityTier: qualitySel.value }));
  commSel.addEventListener('change', () => model.updatePlayerSettings({ commercialMode: commSel.value }));
  compSel.addEventListener('change', () => model.updatePlayerSettings({ compression: compSel.value }));

  formGrid.appendChild(makeField('Product Name', appNameIn));
  formGrid.appendChild(makeField('Bundle Identifier', bundleIdIn));
  formGrid.appendChild(makeField('Version', versionWrap));
  formGrid.appendChild(makeField('Quality Preset', qualitySel));
  formGrid.appendChild(makeField('Commercial Assets', commSel));
  formGrid.appendChild(makeField('Compression', compSel));
  settingsBox.appendChild(formGrid);

  // Build Options 勾选与联动高亮提示
  const optsGrid = el(doc, 'div', 'display:grid;grid-template-columns:1fr 1fr;gap:6px;padding-top:4px;border-top:1px solid #1e293b;font-size:11.5px;');
  const makeCheck = (labelText, onToggle) => {
    const lbl = el(doc, 'label', 'display:flex;align-items:center;gap:6px;cursor:pointer;color:#e2e8f0;');
    const chk = el(doc, 'input');
    chk.type = 'checkbox';
    chk.addEventListener('change', () => onToggle(chk.checked));
    lbl.appendChild(chk);
    lbl.appendChild(el(doc, 'span', '', labelText));
    return { lbl, chk };
  };
  const devChk = makeCheck('Development Build', (v) => model.updateBuildOptions({ developmentBuild: v }));
  const autoDbgChk = makeCheck('Autoconnect Debugger', (v) => model.updateBuildOptions({ autoconnectDebugger: v }));
  const deepProfChk = makeCheck('Deep Pass Profiling', (v) => model.updateBuildOptions({ deepProfiling: v }));
  const zero404Chk = makeCheck('Offline 0-404 Audit', (v) => model.updateBuildOptions({ offlineZero404Check: v }));
  optsGrid.appendChild(devChk.lbl);
  optsGrid.appendChild(autoDbgChk.lbl);
  optsGrid.appendChild(deepProfChk.lbl);
  optsGrid.appendChild(zero404Chk.lbl);

  const devHintBanner = el(doc, 'div', 'padding:6px 8px;border-radius:5px;font-size:11px;');
  settingsBox.appendChild(optsGrid);
  settingsBox.appendChild(devHintBanner);

  // 底部操作按钮行
  const actionRow = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto;padding-top:4px;');
  const exportJsonBtn = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:6px;padding:7px 10px;font-size:11.5px;cursor:pointer;', '📄 导出 Profile JSON');
  const rightActions = el(doc, 'div', 'display:flex;gap:8px;');
  const buildBtn = el(doc, 'button', 'background:#1e293b;color:#38bdf8;border:1px solid #38bdf8;border-radius:6px;padding:7px 14px;font-weight:600;font-size:12px;cursor:pointer;', '🔨 Build');
  const buildRunBtn = el(doc, 'button', 'background:linear-gradient(135deg,#0284c7,#10b981);color:#ffffff;border:none;border-radius:6px;padding:7px 15px;font-weight:700;font-size:12px;cursor:pointer;', '🚀 Build & Run');
  rightActions.appendChild(buildBtn);
  rightActions.appendChild(buildRunBtn);
  actionRow.appendChild(exportJsonBtn);
  actionRow.appendChild(rightActions);

  centerCol.appendChild(scenesBox);
  centerCol.appendChild(settingsBox);
  centerCol.appendChild(actionRow);

  // 右栏：报告与扫码部署视图
  const reportView = createFtBuildReportView({
    doc,
    onDeployModeChange: (mode) => model.updateDeployTarget({ mode }),
    onOpenUrl: (url) => {
      if (typeof options.onOpenPreview === 'function') options.onOpenPreview(url, lastReport);
      else if (typeof window !== 'undefined' && typeof window.open === 'function') window.open(url, '_blank', 'noopener');
    },
  });

  bodyGrid.appendChild(leftCol);
  bodyGrid.appendChild(centerCol);
  bodyGrid.appendChild(reportView.element);
  panel.appendChild(header);
  panel.appendChild(bodyGrid);

  function renderFromModel(snap) {
    activePlatformBadge.textContent = `Active: ${snap.activeProfile.icon} ${snap.activeProfile.name}`;
    clearChildren(profileListBox);
    for (const prof of FT_BUILD_PROFILE_CATALOG) {
      const isSelected = prof.id === snap.selectedProfileId;
      const isActive = prof.id === snap.activeProfileId;
      const card = el(
        doc,
        'button',
        `text-align:left;padding:8px 9px;border-radius:7px;cursor:pointer;border:1px solid ${isSelected ? '#38bdf8' : '#1e293b'};background:${isSelected ? 'rgba(56,189,248,0.14)' : '#111c2d'};color:#e2e8f0;display:flex;flex-direction:column;gap:3px;`
      );
      const topLine = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;gap:4px;width:100%;');
      topLine.appendChild(el(doc, 'span', 'font-weight:600;font-size:12px;', `${prof.icon} ${prof.name}`));
      if (isActive) {
        topLine.appendChild(el(doc, 'span', 'font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(52,211,153,0.2);color:#34d399;font-weight:700;', 'ACTIVE'));
      }
      card.appendChild(topLine);
      card.appendChild(el(doc, 'div', 'font-size:10.5px;color:#94a3b8;', prof.subtitle));
      card.addEventListener('click', () => model.selectProfile(prof.id));
      profileListBox.appendChild(card);
    }
    const alreadyActive = snap.selectedProfileId === snap.activeProfileId;
    switchPlatformBtn.disabled = alreadyActive;
    switchPlatformBtn.style.opacity = alreadyActive ? '0.45' : '1';
    switchPlatformBtn.textContent = alreadyActive ? '✓ 当前已是激活平台' : `Switch to ${snap.selectedProfile.name}`;

    clearChildren(scenesRows);
    snap.scenesInBuild.forEach((sc, idx) => {
      const row = el(doc, 'div', 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;background:#09101b;border:1px solid #1e293b;border-radius:4px;font-size:11px;');
      const left = el(doc, 'label', 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;cursor:pointer;');
      const cb = el(doc, 'input');
      cb.type = 'checkbox';
      cb.checked = sc.enabled;
      cb.addEventListener('change', () => model.setSceneEnabled(sc.path, cb.checked));
      left.appendChild(cb);
      left.appendChild(el(doc, 'span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e2e8f0;font-family:monospace;', sc.path));
      const right = el(doc, 'div', 'display:flex;align-items:center;gap:4px;flex-shrink:0;');
      const idxText = sc.buildIndex === 0 ? '[0·Boot]' : sc.buildIndex > 0 ? `[${sc.buildIndex}]` : '—';
      right.appendChild(el(doc, 'span', `font-family:monospace;color:${sc.buildIndex === 0 ? '#34d399' : '#64748b'};`, idxText));
      const upB = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:none;border-radius:3px;padding:1px 5px;cursor:pointer;', '↑');
      const dnB = el(doc, 'button', 'background:#1e293b;color:#cbd5e1;border:none;border-radius:3px;padding:1px 5px;cursor:pointer;', '↓');
      upB.disabled = idx === 0;
      dnB.disabled = idx === snap.scenesInBuild.length - 1;
      upB.addEventListener('click', () => model.moveScene(idx, -1));
      dnB.addEventListener('click', () => model.moveScene(idx, 1));
      right.appendChild(upB);
      right.appendChild(dnB);
      row.appendChild(left);
      row.appendChild(right);
      scenesRows.appendChild(row);
    });

    appNameIn.value = snap.playerSettings.appName;
    bundleIdIn.value = snap.playerSettings.bundleId;
    versionIn.value = snap.playerSettings.version;
    qualitySel.value = snap.playerSettings.qualityTier;
    commSel.value = snap.playerSettings.commercialMode;
    compSel.value = snap.playerSettings.compression;

    devChk.chk.checked = snap.buildOptions.developmentBuild;
    autoDbgChk.chk.checked = snap.buildOptions.autoconnectDebugger;
    deepProfChk.chk.checked = snap.buildOptions.deepProfiling;
    zero404Chk.chk.checked = snap.buildOptions.offlineZero404Check;

    if (snap.buildOptions.developmentBuild) {
      devHintBanner.style.cssText = 'padding:6px 8px;border-radius:5px;font-size:11px;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.45);color:#7dd3fc;';
      devHintBanner.textContent = snap.buildOptions.autoconnectDebugger
        ? '⚡ Dev Build + Autoconnect：仅注入 <18KB 轻量 FtRemoteDebugClient 探针直连调试台（编辑器与桌面面板仍 0 B 剥离）'
        : '🔧 Development Build 开启：写入 __FT_DEV_BUILD_CONFIG__，可随时扫码挂载远程 Debugger';
    } else {
      devHintBanner.style.cssText = 'padding:6px 8px;border-radius:5px;font-size:11px;background:rgba(52,211,153,0.1);border:1px solid rgba(52,211,153,0.3);color:#6ee7b7;';
      devHintBanner.textContent = '🛡️ Release 纯净发包态：editor/、build-deploy/、remote-debugger/ 全部严格 0 B 物理剥离';
    }
    reportView.setDeployMode(snap.deployTarget.mode);
  }

  async function probeDevices() {
    if (!fetchFn) return null;
    try {
      const res = await fetchFn(`${apiBase}/__ft_build/devices`);
      if (!res.ok) return null;
      const data = await res.json();
      reportView.updateDevices(data);
      reportView.appendLog('info', `设备探测完成：LAN ${data.lan?.primaryIp || '127.0.0.1'} · ADB ${data.adb?.devices?.length || 0} 台`);
      return data;
    } catch (err) {
      reportView.appendLog('warn', `离线模式（未连接 /__ft_build/devices：${err.message}）`);
      return null;
    }
  }

  async function triggerBuild(andRun = false) {
    if (busy) return null;
    busy = true;
    buildBtn.disabled = true;
    buildRunBtn.disabled = true;
    const snap = model.getState();
    const payload = model.toBuildRequestPayload(options.extraBuildPayload || {});
    reportView.appendLog('info', `开始构建 [${snap.activeProfile.name}] · entry=${snap.entryScenePath} · dev=${snap.buildOptions.developmentBuild}`);
    try {
      if (!fetchFn) throw new Error('当前环境未提供 fetchImpl');
      const res = await fetchFn(`${apiBase}/__ft_build/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
      lastReport = data;
      reportView.updateReport(data);
      reportView.appendLog('ok', `构建成功 ${data.buildId} · 总包体 ${data.sizeReport?.totalFormatted} · JSON闭包 ${data.webBundle?.zeroCopyClosure?.jsonFileCount ?? 0} 项`);
      options.onBuildComplete?.(data, { andRun });
      if (andRun) {
        const targetUrl = snap.deployTarget.mode === 'local_browser' ? data.preview?.localUrl : data.preview?.lanUrl;
        if (targetUrl) {
          if (typeof options.onOpenPreview === 'function') options.onOpenPreview(targetUrl, data);
          else if (typeof window !== 'undefined' && typeof window.open === 'function') window.open(targetUrl, '_blank', 'noopener');
        }
      }
      return data;
    } catch (err) {
      reportView.appendLog('error', `构建失败：${err.message}`);
      return { ok: false, error: err.message };
    } finally {
      busy = false;
      buildBtn.disabled = false;
      buildRunBtn.disabled = false;
    }
  }

  refreshDevBtn.addEventListener('click', () => { probeDevices(); });
  buildBtn.addEventListener('click', () => { triggerBuild(false); });
  buildRunBtn.addEventListener('click', () => { triggerBuild(true); });
  exportJsonBtn.addEventListener('click', () => {
    const json = model.exportJson();
    reportView.appendLog('ok', `已导出 Build Profile JSON（${json.length} bytes）`);
    options.onExportJson?.(json);
  });

  const unsub = model.onChange(renderFromModel);
  renderFromModel(model.getState());
  if (options.container) options.container.appendChild(panel);
  if (options.autoProbeDevices !== false) probeDevices();

  return {
    element: panel, model, reportView, probeDevices, triggerBuild,
    getLastReport: () => lastReport,
    dispose() { unsub(); reportView.dispose(); panel.remove(); if (ownsModel) model.dispose(); },
  };
}

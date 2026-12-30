// FtBuildReportView.js — Unity 风格包体构成可视化报告、实时构建流水线与离线二维码/ADB 部署视图（<=320L，0 动态 innerHTML）。

import { renderQrSvg } from '@ft/common/cross-platform-shell/FtQrSvgGenerator.js';

const CATEGORY_META = Object.freeze([
  { key: 'engineJs', label: 'Engine JS', color: '#38bdf8' },
  { key: 'gameJs', label: 'Game JS', color: '#818cf8' },
  { key: 'models', label: 'Models / FTVM', color: '#f59e0b' },
  { key: 'textures', label: 'Textures / KTX2', color: '#34d399' },
  { key: 'audio', label: 'Audio', color: '#f472b6' },
  { key: 'dataJson', label: 'JSON Data', color: '#a78bfa' },
  { key: 'other', label: 'HTML / Other', color: '#94a3b8' },
]);

function el(doc, tag, styleText = '', text = '') {
  const node = doc.createElement(tag);
  if (styleText) node.style.cssText = styleText;
  if (text !== '') node.textContent = text;
  return node;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 创建右侧包体构成报告 + 部署设备（扫码/ADB）+ 构建日志子视图。 */
export function createFtBuildReportView(options = {}) {
  const doc = options.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('createFtBuildReportView 需要有效的 document 对象');

  const root = el(
    doc,
    'div',
    'display:flex;flex-direction:column;gap:10px;height:100%;overflow-y:auto;padding:10px;background:#0b1220;border-left:1px solid #1e293b;color:#e2e8f0;font-size:12px;'
  );

  // 1. 部署目标与离线二维码卡
  const deployCard = el(doc, 'div', 'background:#111c2d;border:1px solid #23354d;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:8px;');
  const deployTitle = el(doc, 'div', 'font-weight:700;color:#38bdf8;display:flex;justify-content:space-between;align-items:center;', '📱 部署目标与离线二维码');
  const deployModeSelect = el(doc, 'select', 'background:#09101b;color:#e2e8f0;border:1px solid #334155;border-radius:5px;padding:5px 7px;font-size:12px;');
  for (const [val, label] of [
    ['lan_qr', '局域网真机扫码直连 (LAN HTTP + WS)'],
    ['local_browser', '本机新窗口预览 (127.0.0.1)'],
    ['adb_device', 'Android ADB USB 真机转发 (adb reverse)'],
  ]) {
    const opt = el(doc, 'option', '', label);
    opt.value = val;
    deployModeSelect.appendChild(opt);
  }
  deployModeSelect.addEventListener('change', () => {
    options.onDeployModeChange?.(deployModeSelect.value);
  });

  const qrRow = el(doc, 'div', 'display:flex;gap:10px;align-items:center;');
  const qrImg = el(doc, 'img', 'width:104px;height:104px;border-radius:6px;border:1px solid #334155;background:#ffffff;flex-shrink:0;');
  qrImg.alt = 'FT Offline SVG QR';
  const qrMetaBox = el(doc, 'div', 'display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;');
  const lanIpLine = el(doc, 'div', 'color:#34d399;font-family:monospace;font-size:11px;', 'LAN: 探测中...');
  const urlLine = el(doc, 'div', 'color:#94a3b8;font-family:monospace;font-size:10.5px;word-break:break-all;', '尚未生成预览包');
  const openPreviewBtn = el(
    doc,
    'button',
    'align-self:flex-start;margin-top:2px;background:#1e293b;color:#38bdf8;border:1px solid #38bdf8;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;',
    '↗ 打开预览链接'
  );
  let activePreviewUrl = '';
  openPreviewBtn.addEventListener('click', () => {
    if (activePreviewUrl) options.onOpenUrl?.(activePreviewUrl);
  });
  qrMetaBox.appendChild(lanIpLine);
  qrMetaBox.appendChild(urlLine);
  qrMetaBox.appendChild(openPreviewBtn);
  qrRow.appendChild(qrImg);
  qrRow.appendChild(qrMetaBox);

  const adbBox = el(doc, 'div', 'background:#09101b;border:1px solid #1e293b;border-radius:5px;padding:6px 8px;font-family:monospace;font-size:11px;color:#94a3b8;');
  adbBox.textContent = 'ADB 设备：点击「刷新设备」或执行 Android 构建探测';

  deployCard.appendChild(deployTitle);
  deployCard.appendChild(deployModeSelect);
  deployCard.appendChild(qrRow);
  deployCard.appendChild(adbBox);

  // 2. 包体构成可视化卡
  const sizeCard = el(doc, 'div', 'background:#111c2d;border:1px solid #23354d;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:8px;');
  const sizeHeader = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;');
  const sizeTitle = el(doc, 'span', 'font-weight:700;color:#f8fafc;', '📦 包体构成报告');
  const sizeBadge = el(doc, 'span', 'font-family:monospace;font-size:11px;padding:2px 7px;border-radius:999px;background:#1e293b;color:#94a3b8;', '待构建');
  sizeHeader.appendChild(sizeTitle);
  sizeHeader.appendChild(sizeBadge);

  const stackedBar = el(doc, 'div', 'display:flex;height:10px;border-radius:5px;overflow:hidden;background:#09101b;border:1px solid #1e293b;');
  const warningBox = el(doc, 'div', 'display:none;padding:6px 8px;border-radius:5px;font-size:11px;');
  const catList = el(doc, 'div', 'display:flex;flex-direction:column;gap:4px;');
  const topFilesTitle = el(doc, 'div', 'font-weight:600;color:#94a3b8;margin-top:4px;font-size:11px;', 'Top 体积文件：');
  const topFilesList = el(doc, 'div', 'display:flex;flex-direction:column;gap:3px;max-height:125px;overflow-y:auto;font-family:monospace;font-size:10.5px;');

  sizeCard.appendChild(sizeHeader);
  sizeCard.appendChild(stackedBar);
  sizeCard.appendChild(warningBox);
  sizeCard.appendChild(catList);
  sizeCard.appendChild(topFilesTitle);
  sizeCard.appendChild(topFilesList);

  // 3. 实时构建流水线日志卡
  const logCard = el(doc, 'div', 'background:#111c2d;border:1px solid #23354d;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;flex:1;min-height:110px;');
  const logHeader = el(doc, 'div', 'font-weight:700;color:#e2e8f0;', '📜 构建流水线日志');
  const logList = el(doc, 'div', 'background:#070c14;border:1px solid #1e293b;border-radius:5px;padding:6px;font-family:monospace;font-size:11px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:3px;');
  logCard.appendChild(logHeader);
  logCard.appendChild(logList);

  root.appendChild(deployCard);
  root.appendChild(sizeCard);
  root.appendChild(logCard);

  function setQrUrl(targetUrl, precomputedDataUri = '') {
    const cleanUrl = String(targetUrl || '').trim();
    if (!cleanUrl) return;
    activePreviewUrl = cleanUrl;
    urlLine.textContent = cleanUrl;
    if (precomputedDataUri) {
      qrImg.src = precomputedDataUri;
      return;
    }
    try {
      qrImg.src = renderQrSvg(cleanUrl, { ecc: 'M', pixelSize: 208 }).dataUri;
    } catch (qrErr) {
      urlLine.textContent = `${cleanUrl} (${qrErr.message})`;
    }
  }

  setQrUrl(options.initialPreviewUrl || 'http://127.0.0.1:4181/examples/v1140-build-and-remote-debugger-demo.html');

  function updateDevices(devicePayload = {}) {
    const lan = devicePayload.lan || {};
    if (lan.primaryIp) {
      const extra = Array.isArray(lan.addresses) && lan.addresses.length > 1 ? ` (+${lan.addresses.length - 1})` : '';
      lanIpLine.textContent = `LAN IPv4: ${lan.primaryIp}${extra}`;
    }
    const adb = devicePayload.adb;
    if (adb) {
      if (!adb.adbAvailable) {
        adbBox.textContent = `ADB 状态：未连接或未安装 adb (${adb.reason || 'optional'})`;
      } else if (!Array.isArray(adb.devices) || adb.devices.length === 0) {
        adbBox.textContent = 'ADB 状态：已就绪（当前 0 台 USB Android 真机）';
      } else {
        const first = adb.devices[0];
        adbBox.textContent = `ADB 真机 (${adb.devices.length}): ${first.model} [${first.serial}] · ${first.reverseCommand}`;
      }
    }
  }

  function updateReport(report) {
    if (!report) return;
    if (report.lan || report.adb) updateDevices({ lan: report.lan, adb: report.adb });
    if (report.preview) {
      const preferLocal = deployModeSelect.value === 'local_browser';
      setQrUrl(preferLocal ? report.preview.localUrl : report.preview.lanUrl, preferLocal ? '' : report.preview.qrDataUri);
    }
    const sr = report.sizeReport;
    if (!sr) return;

    const status = sr.budget?.status || 'ok';
    const badgeColors = {
      ok: 'background:rgba(52,211,153,0.16);color:#34d399;border:1px solid rgba(52,211,153,0.4);',
      warning: 'background:rgba(245,158,11,0.18);color:#fbbf24;border:1px solid rgba(245,158,11,0.45);',
      exceeded: 'background:rgba(244,63,94,0.2);color:#fb7185;border:1px solid rgba(244,63,94,0.5);',
    };
    sizeBadge.style.cssText = `font-family:monospace;font-size:11px;padding:2px 8px;border-radius:999px;${badgeColors[status] || badgeColors.ok}`;
    sizeBadge.textContent = `${sr.totalFormatted} (${sr.totalFiles} files · ${status.toUpperCase()})`;

    clearChildren(stackedBar);
    clearChildren(catList);
    for (const meta of CATEGORY_META) {
      const b = sr.categories?.[meta.key] || { bytes: 0, percent: 0, formatted: '0 B', fileCount: 0 };
      if (b.percent > 0) {
        const seg = el(doc, 'div', `width:${Math.max(1.5, b.percent)}%;background:${meta.color};height:100%;`);
        seg.title = `${meta.label}: ${b.formatted} (${b.percent}%)`;
        stackedBar.appendChild(seg);
      }
      const row = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;font-size:11px;');
      const left = el(doc, 'span', 'display:flex;align-items:center;gap:6px;');
      left.appendChild(el(doc, 'span', `display:inline-block;width:8px;height:8px;border-radius:2px;background:${meta.color};`));
      left.appendChild(el(doc, 'span', 'color:#cbd5e1;', `${meta.label} (${b.fileCount})`));
      const right = el(doc, 'span', 'font-family:monospace;color:#94a3b8;', `${b.formatted} · ${b.percent}%`);
      row.appendChild(left);
      row.appendChild(right);
      catList.appendChild(row);
    }

    const warnings = sr.budget?.warnings || [];
    if (warnings.length > 0) {
      warningBox.style.cssText = 'display:block;padding:6px 8px;border-radius:5px;font-size:11px;background:rgba(244,63,94,0.14);border:1px solid rgba(244,63,94,0.45);color:#fda4af;';
      warningBox.textContent = `⚠️ ${warnings.join(' | ')}`;
    } else {
      warningBox.style.display = 'none';
      warningBox.textContent = '';
    }

    clearChildren(topFilesList);
    for (const item of (sr.topFiles || []).slice(0, 15)) {
      const fRow = el(doc, 'div', 'display:flex;justify-content:space-between;gap:8px;color:#cbd5e1;');
      fRow.appendChild(el(doc, 'span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', item.path));
      fRow.appendChild(el(doc, 'span', 'color:#38bdf8;flex-shrink:0;', `${item.formatted} (${item.percent}%)`));
      topFilesList.appendChild(fRow);
    }
  }

  function appendLog(level, message) {
    const colors = { info: '#94a3b8', ok: '#34d399', warn: '#fbbf24', error: '#fb7185' };
    const ts = new Date().toTimeString().slice(0, 8);
    const line = el(doc, 'div', `color:${colors[level] || '#94a3b8'};word-break:break-all;`, `[${ts}] ${message}`);
    logList.appendChild(line);
    while (logList.children.length > 80) logList.removeChild(logList.firstChild);
    logList.scrollTop = logList.scrollHeight;
  }

  return {
    element: root,
    setDeployMode(mode) { deployModeSelect.value = mode; },
    setQrUrl,
    updateDevices,
    updateReport,
    appendLog,
    clearLogs: () => clearChildren(logList),
    dispose() { root.remove(); },
  };
}

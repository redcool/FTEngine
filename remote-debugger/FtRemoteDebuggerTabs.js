// FtRemoteDebuggerTabs.js — 远程设备 Debugger 4 大交互业务子标签（Console / Hierarchy / Live Tuning / Capture · <=330L，0 innerHTML）。

function el(doc, tag, css = '', text = '') {
  const n = doc.createElement(tag);
  if (css) n.style.cssText = css;
  if (text !== '') n.textContent = text;
  return n;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 构建 Console / Hierarchy / Live Tuning / Capture 四个子标签页视图控制器。 */
export function createFtRemoteDebuggerTabs({ doc, sendCommand }) {
  // === Tab 2: Console ===
  const logEntries = [];
  let levelFilter = 'all';
  let searchKeyword = '';

  const consoleRoot = el(doc, 'div', 'display:flex;flex-direction:column;gap:7px;height:100%;min-height:260px;');
  const filterRow = el(doc, 'div', 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;');
  const levelBtns = {};
  for (const [lvl, label] of [['all', 'All'], ['log', 'Log'], ['warn', 'Warn'], ['error', 'Error']]) {
    const b = el(doc, 'button', 'padding:3px 9px;border-radius:4px;border:1px solid #334155;background:#111c2d;color:#cbd5e1;font-size:11px;cursor:pointer;', label);
    b.addEventListener('click', () => { levelFilter = lvl; renderLogs(); });
    levelBtns[lvl] = b;
    filterRow.appendChild(b);
  }
  const searchIn = el(doc, 'input', 'flex:1;min-width:110px;background:#070d17;color:#e2e8f0;border:1px solid #334155;border-radius:4px;padding:4px 7px;font-size:11.5px;');
  searchIn.placeholder = '过滤日志关键字...';
  searchIn.addEventListener('input', () => { searchKeyword = searchIn.value.trim().toLowerCase(); renderLogs(); });
  const clearLogsBtn = el(doc, 'button', 'background:#1e293b;color:#94a3b8;border:1px solid #334155;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;', '清空');
  clearLogsBtn.addEventListener('click', () => { logEntries.length = 0; renderLogs(); });
  filterRow.appendChild(searchIn);
  filterRow.appendChild(clearLogsBtn);

  const logListBox = el(doc, 'div', 'flex:1;min-height:150px;overflow-y:auto;background:#070d17;border:1px solid #1e293b;border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px;font-family:monospace;font-size:11px;');

  const cmdRow = el(doc, 'div', 'display:flex;gap:6px;');
  const cmdInput = el(doc, 'input', 'flex:1;background:#070d17;color:#38bdf8;border:1px solid #334155;border-radius:5px;padding:5px 8px;font-family:monospace;font-size:11.5px;');
  cmdInput.placeholder = '输入远程控制台命令（如 help / stats / scene.info）回车发送...';
  const cmdSendBtn = el(doc, 'button', 'background:#0284c7;color:#ffffff;border:none;border-radius:5px;padding:5px 12px;font-weight:600;font-size:11.5px;cursor:pointer;', '发送指令');
  const submitCmd = () => {
    const text = cmdInput.value.trim();
    if (!text) return;
    pushLog({ level: 'log', message: `> [Host->Device] ${text}`, ts: Date.now() });
    sendCommand('console_exec', { command: text });
    cmdInput.value = '';
  };
  cmdSendBtn.addEventListener('click', submitCmd);
  cmdInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitCmd(); });
  cmdRow.appendChild(cmdInput);
  cmdRow.appendChild(cmdSendBtn);

  consoleRoot.appendChild(filterRow);
  consoleRoot.appendChild(logListBox);
  consoleRoot.appendChild(cmdRow);

  function renderLogs() {
    for (const [lvl, btn] of Object.entries(levelBtns)) {
      btn.style.borderColor = lvl === levelFilter ? '#38bdf8' : '#334155';
      btn.style.color = lvl === levelFilter ? '#38bdf8' : '#cbd5e1';
    }
    clearChildren(logListBox);
    const colors = { log: '#cbd5e1', warn: '#fbbf24', error: '#fb7185' };
    for (const item of logEntries) {
      if (levelFilter !== 'all' && item.level !== levelFilter) continue;
      if (searchKeyword && !item.message.toLowerCase().includes(searchKeyword)) continue;
      const row = el(doc, 'div', 'padding:4px 6px;border-bottom:1px solid #111c2d;display:flex;flex-direction:column;gap:3px;');
      const head = el(doc, 'div', 'display:flex;justify-content:space-between;gap:8px;align-items:baseline;');
      const timeStr = new Date(item.ts || Date.now()).toTimeString().slice(0, 8);
      head.appendChild(el(doc, 'span', `color:${colors[item.level] || '#cbd5e1'};word-break:break-all;`, `[${timeStr}] [${item.level.toUpperCase()}] ${item.message}`));
      if (item.count > 1) {
        head.appendChild(el(doc, 'span', 'background:#1e293b;color:#38bdf8;border-radius:999px;padding:0 6px;font-size:10px;flex-shrink:0;', `×${item.count}`));
      }
      row.appendChild(head);
      if (item.stack) {
        const stackNode = el(doc, 'pre', 'display:none;margin:2px 0 0;padding:4px 6px;background:#0b1322;color:#94a3b8;border-radius:4px;white-space:pre-wrap;font-size:10px;', item.stack);
        head.style.cursor = 'pointer';
        head.addEventListener('click', () => { stackNode.style.display = stackNode.style.display === 'none' ? 'block' : 'none'; });
        row.appendChild(stackNode);
      }
      logListBox.appendChild(row);
    }
    logListBox.scrollTop = logListBox.scrollHeight;
  }

  function pushLog(entry) {
    if (!entry) return;
    const norm = {
      level: String(entry.level || 'log').toLowerCase(),
      message: String(entry.message ?? ''),
      stack: String(entry.stack || ''),
      ts: entry.ts || Date.now(),
      count: Math.max(1, Number(entry.count) || 1),
    };
    const prev = logEntries[logEntries.length - 1];
    if (prev && prev.level === norm.level && prev.message === norm.message) {
      prev.count += norm.count;
      prev.ts = norm.ts;
    } else {
      logEntries.push(norm);
      if (logEntries.length > 250) logEntries.shift();
    }
    renderLogs();
  }

  // === Tab 3: Hierarchy ===
  const hierarchyRoot = el(doc, 'div', 'display:flex;flex-direction:column;gap:8px;height:100%;min-height:260px;');
  const hierTop = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;gap:8px;');
  const hierSummary = el(doc, 'span', 'font-size:11.5px;color:#94a3b8;', '点击右侧按钮拉取真机 FtGameObject 场景树与底层 SoA 池摘要');
  const pullHierBtn = el(doc, 'button', 'background:#0284c7;color:#ffffff;border:none;border-radius:5px;padding:5px 10px;font-size:11.5px;font-weight:600;cursor:pointer;', '🔄 拉取真机场景树');
  pullHierBtn.addEventListener('click', () => sendCommand('request_hierarchy', {}));
  hierTop.appendChild(hierSummary);
  hierTop.appendChild(pullHierBtn);

  const hierSplit = el(doc, 'div', 'display:grid;grid-template-columns:1.3fr 1fr;gap:8px;flex:1;min-height:170px;');
  const treeListBox = el(doc, 'div', 'background:#070d17;border:1px solid #1e293b;border-radius:6px;padding:6px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;font-size:11.5px;');
  const nodeDetailBox = el(doc, 'pre', 'margin:0;background:#070d17;border:1px solid #1e293b;border-radius:6px;padding:8px;overflow:auto;font-family:monospace;font-size:11px;color:#7dd3fc;white-space:pre-wrap;', '选择节点查看 Transform / SoA 组件详情');
  hierSplit.appendChild(treeListBox);
  hierSplit.appendChild(nodeDetailBox);
  hierarchyRoot.appendChild(hierTop);
  hierarchyRoot.appendChild(hierSplit);

  function updateHierarchy(snapshot) {
    const data = snapshot || {};
    const nodes = Array.isArray(data.nodes) ? data.nodes : [];
    const pools = Array.isArray(data.soaPools) ? data.soaPools : [];
    hierSummary.textContent = `实体节点: ${nodes.length} · SoA 连续池: ${pools.map((p) => `${p.name}(${p.count})`).join(', ') || '标准渲染树'}`;
    clearChildren(treeListBox);
    for (const node of nodes) {
      const depth = Math.max(0, Number(node.depth) || 0);
      const row = el(doc, 'div', `display:flex;justify-content:space-between;align-items:center;padding:4px 6px 4px ${6 + depth * 14}px;background:#111c2d;border-radius:4px;cursor:pointer;`);
      const isVis = node.visible !== false;
      const title = el(doc, 'span', `color:${isVis ? '#e2e8f0' : '#64748b'};font-family:monospace;`, `${node.type ? `[${node.type}] ` : ''}${node.name || node.id}`);
      const visBtn = el(doc, 'button', 'background:transparent;border:1px solid #334155;border-radius:3px;color:#cbd5e1;padding:1px 6px;font-size:10.5px;cursor:pointer;', isVis ? '👁️ 显' : '🚫 隐');
      visBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        sendCommand('set_node_visible', { nodeId: node.id, visible: !isVis });
      });
      row.addEventListener('click', () => {
        nodeDetailBox.textContent = JSON.stringify(node, null, 2);
      });
      row.appendChild(title);
      row.appendChild(visBtn);
      treeListBox.appendChild(row);
    }
    if (nodes[0]) nodeDetailBox.textContent = JSON.stringify(nodes[0], null, 2);
  }

  // === Tab 4: Live Tuning ===
  const tuningRoot = el(doc, 'div', 'display:flex;flex-direction:column;gap:10px;padding:4px;font-size:12px;');
  tuningRoot.appendChild(el(doc, 'div', 'color:#94a3b8;font-size:11.5px;', '⚡ 拖动滑块或切换档位将通过 WebSocket 毫秒级推送 config_patch 至目标真机画面：'));

  const tuningGrid = el(doc, 'div', 'display:grid;grid-template-columns:1fr 1fr;gap:10px;');
  const addSliderControl = (label, key, min, max, step, initVal) => {
    const card = el(doc, 'div', 'background:#111c2d;border:1px solid #1e293b;border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:5px;');
    const top = el(doc, 'div', 'display:flex;justify-content:space-between;');
    top.appendChild(el(doc, 'span', 'color:#e2e8f0;font-weight:600;', label));
    const valSpan = el(doc, 'span', 'font-family:monospace;color:#38bdf8;', String(initVal));
    top.appendChild(valSpan);
    const rng = el(doc, 'input', 'width:100%;cursor:pointer;');
    rng.type = 'range';
    rng.min = String(min);
    rng.max = String(max);
    rng.step = String(step);
    rng.value = String(initVal);
    rng.addEventListener('input', () => {
      const num = Number(rng.value);
      valSpan.textContent = num.toFixed(2);
      sendCommand('config_patch', { key, value: num });
    });
    card.appendChild(top);
    card.appendChild(rng);
    tuningGrid.appendChild(card);
    return rng;
  };

  // 护温限帧下拉 + 实时阴影开关
  const pacingCard = el(doc, 'div', 'background:#111c2d;border:1px solid #1e293b;border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;');
  pacingCard.appendChild(el(doc, 'span', 'color:#e2e8f0;font-weight:600;', '🛡️ 真机护温限帧 (Thermal Pacing)'));
  const pacingSel = el(doc, 'select', 'background:#070d17;color:#34d399;border:1px solid #334155;border-radius:4px;padding:5px;font-size:12px;');
  for (const [v, l] of [['vsync_60', 'VSync 60Hz (默认护温不发烫)'], ['paced_120', 'Paced 120Hz (高刷移动/桌面)'], ['uncapped', 'Uncapped (极限跑分无上限)']]) {
    const o = el(doc, 'option', '', l);
    o.value = v;
    pacingSel.appendChild(o);
  }
  pacingSel.addEventListener('change', () => sendCommand('config_patch', { key: 'thermalPacing', value: pacingSel.value }));
  pacingCard.appendChild(pacingSel);
  tuningGrid.appendChild(pacingCard);

  const shadowCard = el(doc, 'div', 'background:#111c2d;border:1px solid #1e293b;border-radius:6px;padding:8px 10px;display:flex;justify-content:space-between;align-items:center;');
  shadowCard.appendChild(el(doc, 'span', 'color:#e2e8f0;font-weight:600;', '🌑 局部光实时阴影 (BoxLight PCF)'));
  const shadowChk = el(doc, 'input');
  shadowChk.type = 'checkbox';
  shadowChk.checked = true;
  shadowChk.addEventListener('change', () => sendCommand('config_patch', { key: 'shadowsEnabled', value: shadowChk.checked }));
  shadowCard.appendChild(shadowChk);
  tuningGrid.appendChild(shadowCard);

  addSliderControl('✨ Bloom 辉光强度', 'bloomIntensity', 0, 2.5, 0.05, 0.85);
  addSliderControl('☀️ 主太阳光强度', 'sunIntensity', 0.2, 4.0, 0.05, 1.8);
  addSliderControl('🌐 SH16 漫射 GI 增益', 'giGain', 0, 2.0, 0.05, 1.0);
  addSliderControl('🔄 演示动画转速', 'spinSpeed', 0, 3.0, 0.05, 1.0);
  tuningRoot.appendChild(tuningGrid);

  // === Tab 5: Capture ===
  const captureRoot = el(doc, 'div', 'display:flex;flex-direction:column;gap:8px;height:100%;min-height:260px;');
  const capTop = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;');
  const capStatus = el(doc, 'span', 'font-size:11.5px;color:#94a3b8;', '点击「远程抓帧」获取真机当前渲染画面与 RHI/VRAM 快照');
  const capBtn = el(doc, 'button', 'background:linear-gradient(135deg,#0284c7,#6366f1);color:#ffffff;border:none;border-radius:5px;padding:6px 12px;font-weight:700;font-size:12px;cursor:pointer;', '📸 远程抓帧 (Capture Frame)');
  capBtn.addEventListener('click', () => {
    capStatus.textContent = '⏳ 正在向真机请求 Canvas 帧图与 RHI 快照...';
    sendCommand('request_capture', { quality: 0.82 });
  });
  capTop.appendChild(capStatus);
  capTop.appendChild(capBtn);

  const capBody = el(doc, 'div', 'display:grid;grid-template-columns:1.35fr 1fr;gap:8px;flex:1;min-height:170px;');
  const capImgWrap = el(doc, 'div', 'background:#070d17;border:1px solid #1e293b;border-radius:6px;display:flex;align-items:center;justify-content:center;overflow:hidden;padding:4px;');
  const capImg = el(doc, 'img', 'max-width:100%;max-height:360px;object-fit:contain;border-radius:4px;display:none;');
  capImg.alt = 'Remote Device Frame Capture';
  const capPlaceholder = el(doc, 'span', 'color:#475569;font-size:12px;', '暂无抓帧快照');
  capImgWrap.appendChild(capPlaceholder);
  capImgWrap.appendChild(capImg);
  const capMetaPre = el(doc, 'pre', 'margin:0;background:#070d17;border:1px solid #1e293b;border-radius:6px;padding:8px;overflow:auto;font-family:monospace;font-size:11px;color:#34d399;white-space:pre-wrap;', 'RHI / GPU 快照等待回传...');
  capBody.appendChild(capImgWrap);
  capBody.appendChild(capMetaPre);
  captureRoot.appendChild(capTop);
  captureRoot.appendChild(capBody);

  function updateCapture(capturePayload, ts = Date.now()) {
    if (!capturePayload) return;
    const timeStr = new Date(ts).toTimeString().slice(0, 8);
    capStatus.textContent = `✅ 抓帧完成 [${timeStr}] · 图像大小 ${(String(capturePayload.imageDataUrl || '').length / 1024).toFixed(1)} KB`;
    if (capturePayload.imageDataUrl) {
      capImg.src = capturePayload.imageDataUrl;
      capImg.style.display = 'block';
      capPlaceholder.style.display = 'none';
    }
    capMetaPre.textContent = JSON.stringify(
      { capturedAt: timeStr, rhi: capturePayload.rhi || { backend: 'webgl2/webgpu' }, metrics: capturePayload.metrics || {} },
      null,
      2
    );
  }

  renderLogs();

  return {
    views: {
      console: consoleRoot,
      hierarchy: hierarchyRoot,
      tuning: tuningRoot,
      capture: captureRoot,
    },
    pushLog,
    getLogs: () => [...logEntries],
    updateHierarchy,
    updateCapture,
  };
}

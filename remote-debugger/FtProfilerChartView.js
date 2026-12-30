// FtProfilerChartView.js — 远程设备 Debugger 多轨滚动性能曲线与帧历史定格检视器（<=240L，纯 Canvas 2D + textContent，0 innerHTML）。
// 实时绘制 FPS / FrameMs / DrawCalls / VRAM MB / JS Heap MB 五轨趋势，支持点击历史帧定格检视 Per-Pass 指标。

const TRACK_SPECS = Object.freeze([
  { key: 'fps', label: 'FPS', unit: '', color: '#34d399', defaultMax: 120 },
  { key: 'frameMs', label: 'Frame', unit: 'ms', color: '#38bdf8', defaultMax: 33.3 },
  { key: 'drawCalls', label: 'DrawCalls', unit: '', color: '#f59e0b', defaultMax: 200 },
  { key: 'vramMb', label: 'VRAM', unit: 'MB', color: '#a78bfa', defaultMax: 512 },
  { key: 'heapMb', label: 'JS Heap', unit: 'MB', color: '#f472b6', defaultMax: 256 },
]);

function el(doc, tag, css = '', text = '') {
  const n = doc.createElement(tag);
  if (css) n.style.cssText = css;
  if (text !== '') n.textContent = text;
  return n;
}

/** 创建 Canvas 2D 实时多轨滚动曲线与帧历史定格视图。 */
export function createFtProfilerChartView(options = {}) {
  const doc = options.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('createFtProfilerChartView 需要有效的 document');
  const maxSamples = Math.max(30, Math.min(360, Number(options.maxSamples) || 120));
  const samples = [];
  let inspectedIndex = -1;

  const root = el(doc, 'div', 'display:flex;flex-direction:column;gap:8px;height:100%;color:#e2e8f0;font-size:12px;');

  // 顶部 5 指标实时卡片栏
  const kpiGrid = el(doc, 'div', 'display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;');
  const kpiValueNodes = {};
  for (const spec of TRACK_SPECS) {
    const card = el(doc, 'div', `background:#111c2d;border:1px solid #1e293b;border-left:3px solid ${spec.color};border-radius:6px;padding:6px 8px;`);
    card.appendChild(el(doc, 'div', 'font-size:10.5px;color:#94a3b8;', spec.label));
    const valNode = el(doc, 'div', `font-family:monospace;font-size:14px;font-weight:700;color:${spec.color};margin-top:2px;`, '--');
    card.appendChild(valNode);
    kpiValueNodes[spec.key] = valNode;
    kpiGrid.appendChild(card);
  }

  // Canvas 曲线画布
  const canvasWrap = el(doc, 'div', 'position:relative;background:#070d17;border:1px solid #1e293b;border-radius:8px;padding:4px;');
  const canvas = el(doc, 'canvas', 'width:100%;height:176px;display:block;cursor:crosshair;');
  canvas.width = 640;
  canvas.height = 176;
  canvasWrap.appendChild(canvas);

  // 定格帧详情栏
  const inspectBar = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;gap:8px;background:#111c2d;border:1px solid #23354d;border-radius:6px;padding:6px 10px;font-family:monospace;font-size:11px;');
  const inspectText = el(doc, 'span', 'color:#cbd5e1;word-break:break-all;', '💡 点击曲线任意位置可定格检视历史帧指标');
  const resumeBtn = el(doc, 'button', 'display:none;background:#0284c7;color:#ffffff;border:none;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;flex-shrink:0;', '▶ 恢复实时跟随');
  resumeBtn.addEventListener('click', () => {
    inspectedIndex = -1;
    resumeBtn.style.display = 'none';
    render();
  });
  inspectBar.appendChild(inspectText);
  inspectBar.appendChild(resumeBtn);

  // Per-Pass 耗时拆解区
  const passBox = el(doc, 'div', 'background:#111c2d;border:1px solid #1e293b;border-radius:6px;padding:7px 10px;display:flex;flex-direction:column;gap:4px;font-family:monospace;font-size:11px;');
  const passTitle = el(doc, 'div', 'color:#94a3b8;font-size:11px;', '⏱️ GPU / Render Pass 耗时分布');
  const passRows = el(doc, 'div', 'display:flex;flex-wrap:wrap;gap:6px;color:#38bdf8;');
  passBox.appendChild(passTitle);
  passBox.appendChild(passRows);

  root.appendChild(kpiGrid);
  root.appendChild(canvasWrap);
  root.appendChild(inspectBar);
  root.appendChild(passBox);

  canvas.addEventListener('click', (ev) => {
    if (samples.length === 0) return;
    const rect = typeof canvas.getBoundingClientRect === 'function'
      ? canvas.getBoundingClientRect()
      : { left: 0, width: canvas.width || 640 };
    const ratio = Math.max(0, Math.min(1, ((Number(ev.clientX) || 0) - rect.left) / Math.max(1, rect.width)));
    inspectedIndex = Math.min(samples.length - 1, Math.max(0, Math.round(ratio * (samples.length - 1))));
    resumeBtn.style.display = 'inline-block';
    render();
  });

  function updateSummaryDom(activeSample) {
    if (!activeSample) return;
    for (const spec of TRACK_SPECS) {
      const num = Number(activeSample[spec.key]);
      const txt = Number.isFinite(num) ? (spec.unit === 'ms' || spec.unit === 'MB' ? num.toFixed(1) : String(Math.round(num))) : '--';
      kpiValueNodes[spec.key].textContent = spec.unit ? `${txt} ${spec.unit}` : txt;
    }
    if (inspectedIndex >= 0 && samples[inspectedIndex]) {
      const s = samples[inspectedIndex];
      const timeStr = new Date(s.ts || Date.now()).toTimeString().slice(0, 8);
      inspectText.textContent = `📌 定格帧 #${inspectedIndex + 1}/${samples.length} [${timeStr}] · FPS=${Math.round(s.fps || 0)} · ${Number(s.frameMs || 0).toFixed(2)}ms · DC=${s.drawCalls || 0} · Tris=${s.triangles || 0} · Pacing=${s.thermalPacing || 'vsync_60'}`;
    } else {
      inspectText.textContent = `🟢 实时跟随（缓存 ${samples.length}/${maxSamples} 帧 · 点击画布定格历史帧）`;
    }

    while (passRows.firstChild) passRows.removeChild(passRows.firstChild);
    const perPass = activeSample.perPassMs;
    if (perPass && typeof perPass === 'object') {
      for (const [k, v] of Object.entries(perPass)) {
        passRows.appendChild(el(doc, 'span', 'background:#09101b;border:1px solid #1e293b;border-radius:4px;padding:2px 6px;', `${k}: ${Number(v || 0).toFixed(2)}ms`));
      }
    } else {
      passRows.appendChild(el(doc, 'span', 'color:#64748b;', `Pacing: ${activeSample.thermalPacing || 'vsync_60'} · Triangles: ${activeSample.triangles ?? 0}`));
    }
  }

  function render() {
    const activeIdx = inspectedIndex >= 0 && inspectedIndex < samples.length ? inspectedIndex : samples.length - 1;
    updateSummaryDom(samples[activeIdx]);

    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return;
    const w = canvas.width || 640;
    const h = canvas.height || 176;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070d17';
    ctx.fillRect(0, 0, w, h);

    // 水平参考网格线
    ctx.strokeStyle = '#162235';
    ctx.lineWidth = 1;
    for (let g = 1; g <= 3; g += 1) {
      const gy = Math.round((h * g) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }
    if (samples.length < 2) return;

    const padY = 10;
    const plotH = h - padY * 2;
    for (const spec of TRACK_SPECS) {
      let maxVal = spec.defaultMax;
      for (let i = 0; i < samples.length; i += 1) {
        const v = Number(samples[i][spec.key]) || 0;
        if (v > maxVal) maxVal = v * 1.15;
      }
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = spec.key === 'fps' || spec.key === 'frameMs' ? 2 : 1.35;
      ctx.beginPath();
      for (let i = 0; i < samples.length; i += 1) {
        const x = (i / (samples.length - 1)) * (w - 8) + 4;
        const norm = Math.max(0, Math.min(1, (Number(samples[i][spec.key]) || 0) / Math.max(1e-3, maxVal)));
        const y = padY + plotH * (1 - norm);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (inspectedIndex >= 0 && inspectedIndex < samples.length) {
      const cx = (inspectedIndex / Math.max(1, samples.length - 1)) * (w - 8) + 4;
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.stroke();
    }
  }

  function pushSample(sample) {
    if (!sample || typeof sample !== 'object') return;
    samples.push({ ts: Date.now(), ...sample });
    if (samples.length > maxSamples) {
      samples.shift();
      if (inspectedIndex > 0) inspectedIndex -= 1;
    }
    render();
  }

  return {
    element: root,
    canvas,
    pushSample,
    selectFrameIndex(idx) {
      inspectedIndex = idx >= 0 && idx < samples.length ? idx : -1;
      resumeBtn.style.display = inspectedIndex >= 0 ? 'inline-block' : 'none';
      render();
    },
    getInspectedFrame: () => (inspectedIndex >= 0 ? samples[inspectedIndex] || null : null),
    getSamples: () => [...samples],
    clear() { samples.length = 0; inspectedIndex = -1; render(); },
    dispose() { samples.length = 0; root.remove(); },
  };
}

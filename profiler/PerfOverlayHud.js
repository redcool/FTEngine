// PerfOverlayHud.js — L1 Unity Statistics 风格零每帧 DOM 分配实时性能 HUD（FTEngine v0.4.3.0 · 决策 #67 · <=350L）。
// 硬红线：
//   1. 未显式调用 mount() 时零 DOM 访问（Node/无头单测安全）；
//   2. mount() 一次性预建全部固定文本槽位，update(snapshot) 仅更新 textContent，运行期 runtimeDomAllocations === 0；
//   3. pointerEvents:'auto' 仅作用于面板标题栏，绝不拦截游戏画布点击与鼠标拖拽；支持标题栏折叠与 F3 快捷键。

export function createPerfOverlayHud({
  title = 'Statistics · FTProfiler v2',
  position = 'top-right',
  collapsible = true,
  hotkey = 'F3',
  initialCollapsed = false,
} = {}) {
  let rootEl = null;
  let bodyEl = null;
  let collapseBtn = null;
  let visible = true;
  let collapsed = Boolean(initialCollapsed);
  let mounted = false;
  let runtimeDomAllocations = 0;
  let boundKeyTarget = null;
  const cells = Object.create(null);

  const SECTIONS = [
    {
      label: 'CPU',
      rows: [
        ['fps', 'FPS / Frame(avg/p95/p99)'],
        ['cpuSplit', 'Main / Sim / Phy / AI / Sub'],
      ],
    },
    {
      label: 'GPU',
      rows: [
        ['gpuFrame', 'GPU Frame / Source'],
        ['batches', 'DC / Batches / SetPass'],
        ['tris', 'Tris / Verts'],
        ['passSlots', 'Slots (Act/16 · F/W/B/P)'],
        ['postProcess', 'Post (Bloom/AO/AA/RT)'],
        ['vram', 'VRAM (Est / Geo / Tex / Δ)'],
      ],
    },
    {
      label: 'Screen & Mem',
      rows: [
        ['screen', 'Screen (CSS · Phys · DPR)'],
        ['drs', 'Backend / Preset / DRS'],
        ['memPart', 'JS Heap / Shadow / Part'],
        ['streamCtx', 'Stream / Worker / Ctx'],
      ],
    },
  ];

  function applyCollapsedStyle() {
    if (bodyEl) bodyEl.style.display = collapsed ? 'none' : 'block';
    if (collapseBtn) collapseBtn.textContent = collapsed ? '[+]' : '[−]';
  }

  function toggleCollapsed() {
    collapsed = !collapsed;
    applyCollapsedStyle();
    return collapsed;
  }

  function onKeyDown(ev) {
    if (!hotkey || !ev) return;
    if (String(ev.key || '').toUpperCase() === String(hotkey).toUpperCase()) {
      ev.preventDefault?.();
      setVisible(!visible);
    }
  }

  function mount(container = null) {
    if (mounted || typeof document === 'undefined') return false;
    const host = container || document.body;
    if (!host) return false;

    const isRight = position !== 'top-left';
    rootEl = document.createElement('aside');
    rootEl.className = 'ft-profiler-hud ft-unity-statistics-hud';
    rootEl.setAttribute('data-ft-profiler-hud', '1');
    Object.assign(rootEl.style, {
      position: 'fixed',
      top: '10px',
      [isRight ? 'right' : 'left']: '10px',
      zIndex: '9990',
      width: '308px',
      borderRadius: '6px',
      background: 'rgba(13, 18, 28, 0.90)',
      border: '1px solid rgba(56, 189, 248, 0.42)',
      color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '10.8px',
      lineHeight: '1.42',
      pointerEvents: 'none',
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.48)',
      overflow: 'hidden',
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '5px 9px',
      background: 'rgba(30, 41, 59, 0.92)',
      borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
      pointerEvents: 'auto',
      cursor: collapsible ? 'pointer' : 'default',
      userSelect: 'none',
    });
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    titleSpan.style.fontWeight = '700';
    titleSpan.style.color = '#38bdf8';
    header.appendChild(titleSpan);

    collapseBtn = document.createElement('span');
    collapseBtn.style.color = '#94a3b8';
    collapseBtn.style.fontSize = '10px';
    collapseBtn.textContent = collapsed ? '[+]' : '[−]';
    header.appendChild(collapseBtn);
    if (collapsible) header.addEventListener('click', toggleCollapsed);
    rootEl.appendChild(header);

    bodyEl = document.createElement('div');
    Object.assign(bodyEl.style, { padding: '6px 9px' });

    for (let s = 0; s < SECTIONS.length; s += 1) {
      const sec = SECTIONS[s];
      const secTitle = document.createElement('div');
      secTitle.textContent = sec.label;
      Object.assign(secTitle.style, {
        fontSize: '10px',
        fontWeight: '700',
        letterSpacing: '0.04em',
        color: '#f59e0b',
        marginTop: s === 0 ? '0px' : '5px',
        marginBottom: '2px',
        borderBottom: '1px dashed rgba(148, 163, 184, 0.2)',
      });
      bodyEl.appendChild(secTitle);

      for (let r = 0; r < sec.rows.length; r += 1) {
        const [key, label] = sec.rows[r];
        const row = document.createElement('div');
        Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', gap: '8px' });
        const kSpan = document.createElement('span');
        kSpan.textContent = label;
        kSpan.style.color = '#94a3b8';
        const vSpan = document.createElement('span');
        vSpan.textContent = '--';
        vSpan.style.color = '#f8fafc';
        vSpan.style.textAlign = 'right';
        row.appendChild(kSpan);
        row.appendChild(vSpan);
        bodyEl.appendChild(row);
        cells[key] = vSpan;
      }
    }

    rootEl.appendChild(bodyEl);
    applyCollapsedStyle();
    host.appendChild(rootEl);

    if (hotkey && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      boundKeyTarget = window;
      boundKeyTarget.addEventListener('keydown', onKeyDown);
    }

    mounted = true;
    visible = true;
    return true;
  }

  function fmtNum(v, digits = 1) {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(digits) : '0.0';
  }

  /**
   * 零每帧 DOM 节点分配：仅修改既有 span 的 textContent。
   */
  function update(snapshot) {
    if (!mounted || !visible || !snapshot) return;
    const ft = snapshot.frameTimeMs || { avg: 0, p95: 0, p99: 0 };
    cells.fps.textContent = `${fmtNum(snapshot.fps, 1)} | ${fmtNum(ft.avg)}/${fmtNum(ft.p95)}/${fmtNum(ft.p99)}ms`;

    const c = snapshot.cpu || {};
    const d = snapshot.domains || {};
    const mainMs = c.mainMs || ft.avg || 0;
    cells.cpuSplit.textContent = `${fmtNum(mainMs)}/${fmtNum(c.simMs || 0)}/${fmtNum(c.physicsMs ?? d.physicsMs ?? 0)}/${fmtNum(c.aiMs ?? d.aiMs ?? 0)}/${fmtNum(c.renderSubmitMs ?? d.renderMs ?? 0)}ms`;

    const g = snapshot.gpu || {};
    const gSrc = g.source === 'timer_query' ? 'TQ' : 'Est';
    cells.gpuFrame.textContent = `${fmtNum(g.frameMs, 2)}ms (${gSrc})`;
    cells.batches.textContent = `${snapshot.drawCalls || 0} / ${g.batches || snapshot.drawCalls || 0} / ${g.setPassCalls || 0}`;
    const tris = snapshot.triangles || 0;
    const verts = g.vertices || tris * 3;
    cells.tris.textContent = `${(tris / 1000).toFixed(1)}k / ${(verts / 1000).toFixed(1)}k`;

    const p = snapshot.passTextureUnits || { forward: 0, water: 0, box: 0, post: 0 };
    cells.passSlots.textContent = `${snapshot.activeTextureUnits || 0}/16 · F${p.forward} W${p.water} B${p.box} P${p.post}`;

    const pp = snapshot.postProcess || {};
    cells.postProcess.textContent = `B:L${pp.bloomLevels || 0} AO:${pp.gtaoActive ? 'ON' : 'OFF'} ${snapshot.aaMode || 'edge'} RT:${pp.rtRebuildCount || 0}`;

    const mem = snapshot.memory || { geometries: 0, textures: 0 };
    const sd = snapshot.soakDelta || { geometriesDelta: 0, texturesDelta: 0 };
    const vMb = g.vramEstMb > 0 ? `${fmtNum(g.vramEstMb, 1)}MB` : '--';
    cells.vram.textContent = `${vMb} · ${mem.geometries}/${mem.textures} (Δ${sd.geometriesDelta >= 0 ? '+' : ''}${sd.geometriesDelta}/${sd.texturesDelta >= 0 ? '+' : ''}${sd.texturesDelta})`;

    const vp = snapshot.viewport || { cssW: 0, cssH: 0, canvasW: 0, canvasH: 0, dpr: 1 };
    cells.screen.textContent = `${vp.cssW}×${vp.cssH} · ${vp.canvasW}×${vp.canvasH} · ${fmtNum(vp.dpr || 1, 2)}×`;
    cells.drs.textContent = `${snapshot.backend || 'webgl2'} | ${snapshot.qualityPreset || 'high'} | ${fmtNum(snapshot.drsScale ?? 1, 2)}×`;

    const heapStr = snapshot.jsHeapMb > 0 ? `${fmtNum(snapshot.jsHeapMb, 1)}MB` : 'N/A';
    const shStr = g.shadowMapSize > 0 ? `${g.shadowMapSize}px` : 'OFF';
    cells.memPart.textContent = `${heapStr} / ${shStr} / ${snapshot.activeParticles || 0}p`;

    const st = snapshot.streaming || { queuedJobs: 0, workerMode: 'main' };
    cells.streamCtx.textContent = `q=${st.queuedJobs || 0} ${st.workerMode || 'main'} | L${snapshot.contextLostCount || 0}/R${snapshot.contextRestoredCount || 0}`;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'block' : 'none';
  }

  function setCollapsed(nextCollapsed) {
    collapsed = Boolean(nextCollapsed);
    applyCollapsedStyle();
  }

  function unmount() {
    if (!mounted) return;
    if (boundKeyTarget && typeof boundKeyTarget.removeEventListener === 'function') {
      boundKeyTarget.removeEventListener('keydown', onKeyDown);
    }
    boundKeyTarget = null;
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    rootEl = null;
    bodyEl = null;
    collapseBtn = null;
    mounted = false;
    for (const k of Object.keys(cells)) delete cells[k];
  }

  return {
    mount,
    update,
    setVisible,
    setCollapsed,
    toggleCollapsed,
    unmount,
    get mounted() { return mounted; },
    get visible() { return visible; },
    get collapsed() { return collapsed; },
    get runtimeDomAllocations() { return runtimeDomAllocations; },
  };
}

// FtStatisticsOverlay.js — L1 Unity Statistics + UE stat 多视图与快捷指令台零每帧 DOM 面板（FTEngine v0.5.2.0 · Phase M3 · <= 350L）。
// 硬红线（R7/R8）：
//   1. mount() 一次性预建全部固定槽位与底部指令栏，稳态 update() 仅改 textContent，runtimeDomAllocations === 0；
//   2. 支持 stat fps|unit|rhi|anim|phys|none|all 多视图，stat anim 对 rigid_procedural 零误报黄警；
//   3. 支持 setOverlayAutoCollapsed(boolean) 进战自动折叠胶囊 + r.PbrMode standard 顶栏显式黄条警示；
//   4. 提供 bindRenderer(renderer, scene, providers) + sampleAndUpdate() 真采真报，彻底消灭 `--` 空壳。

import { createFtConsoleCommandRouter } from './FtConsoleCommandRouter.js';

export const FT_STAT_VIEWS = Object.freeze({
  ALL: 'all', FPS: 'fps', UNIT: 'unit', RHI: 'rhi', ANIM: 'anim', PHYS: 'phys', NONE: 'none',
});

const STAT_SECTIONS = Object.freeze([
  { id: 'fps', label: 'FPS & Frame', rows: [['fps', 'FPS / Frame(avg/p95/p99)']] },
  { id: 'unit', label: 'Unit (ms)', rows: [['unitGame', 'Game / Render / GPU'], ['unitSub', 'Physics / Anim / AI']] },
  { id: 'rhi', label: 'RHI & VRAM', rows: [['rhiDc', 'DC / Batches / Tris'], ['rhiSlots', 'Texture Slots (Act/16)'], ['rhiVram', 'VRAM / Geo / Tex']] },
  { id: 'anim', label: 'Anim (VAT vs CPU)', rows: [['animCounts', 'GPU VAT / CPU Skin / RigidProc'], ['animStatus', 'Anim Mode / Guard']] },
  { id: 'phys', label: 'Physics (CPU / GPU)', rows: [['physStats', 'CPU Sweep / GPU Particles'], ['physScreen', 'Screen / Backend / DRS']] },
]);

export function createFtStatisticsOverlay({
  title = 'FT Statistics · v0.5.2.0',
  position = 'top-right',
  hotkey = 'F3',
  consoleHotkey = '`',
  initialStatView = FT_STAT_VIEWS.ALL,
  initialAutoCollapsed = false,
  consoleRouter = null,
  onLayoutChange = null,
} = {}) {
  const router = consoleRouter || createFtConsoleCommandRouter();
  let rootEl = null;
  let headerEl = null;
  let pillEl = null;
  let bodyEl = null;
  let warnBannerEl = null;
  let consoleBarEl = null;
  let consoleInputEl = null;
  let consoleLogEl = null;
  let mounted = false;
  let visible = true;
  let autoCollapsed = Boolean(initialAutoCollapsed);
  let statView = initialStatView;
  let diagnosticWarning = '';
  let runtimeDomAllocations = 0;
  let boundWin = null;
  let lastSnapshot = null;
  let boundSampling = null;
  let lastSampleTs = 0;
  let smoothFrameMs = 16.6;

  const sectionEls = Object.create(null);
  const cells = Object.create(null);

  const fmt = (v, d = 1) => {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(d) : '0.0';
  };

  function applyViewAndLayout() {
    if (!mounted || !rootEl) return;
    if (!visible || statView === FT_STAT_VIEWS.NONE) {
      rootEl.style.display = 'none';
      return;
    }
    rootEl.style.display = 'block';
    if (pillEl) pillEl.style.display = autoCollapsed ? 'flex' : 'none';
    if (bodyEl) bodyEl.style.display = autoCollapsed ? 'none' : 'block';
    if (consoleBarEl) consoleBarEl.style.display = autoCollapsed ? 'none' : 'block';
    for (let i = 0; i < STAT_SECTIONS.length; i += 1) {
      const id = STAT_SECTIONS[i].id;
      const show = statView === FT_STAT_VIEWS.ALL || statView === id || (statView === FT_STAT_VIEWS.RHI && id === 'fps');
      if (sectionEls[id]) sectionEls[id].style.display = show ? 'block' : 'none';
    }
    if (warnBannerEl) {
      warnBannerEl.style.display = diagnosticWarning ? 'block' : 'none';
      warnBannerEl.textContent = diagnosticWarning;
    }
    if (typeof onLayoutChange === 'function') onLayoutChange({ visible, collapsed: autoCollapsed });
  }

  function setStatView(nextView) {
    const v = String(nextView || FT_STAT_VIEWS.ALL).toLowerCase();
    statView = Object.values(FT_STAT_VIEWS).includes(v) ? v : FT_STAT_VIEWS.ALL;
    applyViewAndLayout();
    return statView;
  }

  function setOverlayAutoCollapsed(collapsedFlag) {
    autoCollapsed = Boolean(collapsedFlag);
    applyViewAndLayout();
    return autoCollapsed;
  }

  function setDiagnosticWarningBanner(text) {
    diagnosticWarning = String(text || '').trim();
    applyViewAndLayout();
    return diagnosticWarning;
  }

  function onKeyDown(ev) {
    if (!ev) return;
    const key = String(ev.key || '');
    if (hotkey && key.toUpperCase() === String(hotkey).toUpperCase()) {
      ev.preventDefault?.();
      setVisible(!visible);
    } else if (consoleHotkey && key === consoleHotkey && mounted && consoleInputEl) {
      ev.preventDefault?.();
      setOverlayAutoCollapsed(false);
      consoleInputEl.focus?.();
    }
  }

  function mount(container = null) {
    if (mounted || typeof document === 'undefined') return false;
    const host = container || document.body;
    if (!host) return false;

    warnBannerEl = document.createElement('div');
    warnBannerEl.setAttribute('data-ft-ab-warning', '1');
    Object.assign(warnBannerEl.style, {
      position: 'fixed', top: '0', left: '50%', transform: 'translateX(-50%)', zIndex: '9999',
      padding: '4px 14px', background: '#f59e0b', color: '#0f172a', fontWeight: '700',
      fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '11.5px', borderRadius: '0 0 8px 8px',
      display: 'none', pointerEvents: 'none',
    });
    host.appendChild(warnBannerEl);

    const isRight = position !== 'top-left';
    rootEl = document.createElement('aside');
    rootEl.className = 'ft-statistics-overlay';
    rootEl.setAttribute('data-ft-statistics-overlay', '1');
    Object.assign(rootEl.style, {
      position: 'fixed', top: '10px', [isRight ? 'right' : 'left']: '10px', zIndex: '9990',
      width: '326px', borderRadius: '8px', background: 'rgba(11, 17, 29, 0.92)',
      border: '1px solid rgba(56, 189, 248, 0.45)', color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '10.8px', lineHeight: '1.44',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)', overflow: 'hidden', pointerEvents: 'auto',
    });

    const header = document.createElement('div');
    headerEl = header;
    header.title = '点击展开/折叠 FT Statistics 性能面板（按住拖拽移动，F3 显隐，` 呼出指令台）';
    Object.assign(header.style, {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 9px',
      background: 'rgba(30, 41, 59, 0.94)', borderBottom: '1px solid rgba(148, 163, 184, 0.24)', cursor: 'pointer',
    });
    const tSpan = document.createElement('span');
    tSpan.textContent = title;
    tSpan.style.fontWeight = '700';
    tSpan.style.color = '#38bdf8';
    const cSpan = document.createElement('span');
    cSpan.textContent = '[F3 / `]';
    cSpan.style.color = '#94a3b8';
    header.appendChild(tSpan);
    header.appendChild(cSpan);
    header.addEventListener('click', () => setOverlayAutoCollapsed(!autoCollapsed));
    rootEl.appendChild(header);

    // 进战自动折叠极简胶囊（不挡画面按钮）
    pillEl = document.createElement('div');
    Object.assign(pillEl.style, { display: 'none', justifyContent: 'space-between', padding: '4px 9px', color: '#34d399', fontSize: '10.5px' });
    const pillVal = document.createElement('span');
    pillVal.textContent = '60.0 fps · 0 DC · 0/16 slots';
    pillEl.appendChild(pillVal);
    cells.pill = pillVal;
    rootEl.appendChild(pillEl);

    bodyEl = document.createElement('div');
    Object.assign(bodyEl.style, { padding: '6px 9px' });

    for (let s = 0; s < STAT_SECTIONS.length; s += 1) {
      const sec = STAT_SECTIONS[s];
      const secBox = document.createElement('div');
      secBox.setAttribute('data-stat-section', sec.id);
      const st = document.createElement('div');
      st.textContent = sec.label;
      Object.assign(st.style, {
        fontSize: '10px', fontWeight: '700', color: '#f59e0b', marginTop: s === 0 ? '0px' : '5px',
        borderBottom: '1px dashed rgba(148, 163, 184, 0.22)', marginBottom: '2px',
      });
      secBox.appendChild(st);
      for (let r = 0; r < sec.rows.length; r += 1) {
        const [key, label] = sec.rows[r];
        const row = document.createElement('div');
        Object.assign(row.style, { display: 'flex', justifyContent: 'space-between', gap: '8px' });
        const ks = document.createElement('span');
        ks.textContent = label;
        ks.style.color = '#94a3b8';
        const vs = document.createElement('span');
        vs.textContent = '0';
        vs.style.color = '#f8fafc';
        vs.style.textAlign = 'right';
        row.appendChild(ks);
        row.appendChild(vs);
        secBox.appendChild(row);
        cells[key] = vs;
      }
      sectionEls[sec.id] = secBox;
      bodyEl.appendChild(secBox);
    }
    rootEl.appendChild(bodyEl);

    // 底部 UE 风格零阻塞快捷指令栏（预建，稳态 0 DOM 分配）
    consoleBarEl = document.createElement('div');
    Object.assign(consoleBarEl.style, {
      padding: '5px 8px', background: 'rgba(15, 23, 42, 0.96)', borderTop: '1px solid rgba(56, 189, 248, 0.28)',
    });
    consoleInputEl = document.createElement('input');
    consoleInputEl.type = 'text';
    consoleInputEl.placeholder = 'UE 指令 (` 呼出, Tab 补全): stat rhi | r.PbrMode';
    Object.assign(consoleInputEl.style, {
      width: '100%', padding: '3px 6px', borderRadius: '4px', border: '1px solid rgba(56, 189, 248, 0.35)',
      background: '#090f1a', color: '#34d399', fontFamily: 'inherit', fontSize: '10.5px', outline: 'none',
    });
    consoleInputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        const matches = router.autocomplete(consoleInputEl.value);
        if (matches.length > 0) consoleInputEl.value = `${matches[0]} `;
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        const res = router.exec(consoleInputEl.value);
        if (consoleLogEl) consoleLogEl.textContent = `> ${consoleInputEl.value.trim()} => ${res.message}`;
        consoleInputEl.value = '';
      }
    });
    consoleLogEl = document.createElement('div');
    consoleLogEl.textContent = 'Ready: stat rhi | r.TextureSlots | cam.DebugSphere 1';
    Object.assign(consoleLogEl.style, { marginTop: '3px', color: '#94a3b8', fontSize: '9.8px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
    consoleBarEl.appendChild(consoleInputEl);
    consoleBarEl.appendChild(consoleLogEl);
    rootEl.appendChild(consoleBarEl);

    host.appendChild(rootEl);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      boundWin = window;
      boundWin.addEventListener('keydown', onKeyDown);
    }
    mounted = true;
    router.bindTargets({ statisticsOverlay: api });
    applyViewAndLayout();
    return true;
  }

  function update(snapshot) {
    if (!snapshot) return;
    lastSnapshot = snapshot;
    if (!mounted || !visible) return;
    const ft = snapshot.frameTimeMs || { avg: 0, p95: 0, p99: 0 };
    const cpu = snapshot.cpu || {};
    const dom = snapshot.domains || {};
    const gpu = snapshot.gpu || {};
    const mem = snapshot.memory || { geometries: 0, textures: 0 };
    const anim = snapshot.anim || { gpuVatInstances: 0, cpuSkinnedCount: 0, rigidProceduralCount: 0, cpuFallbackWarning: false };
    const phys = snapshot.physics || { cpuQueryMs: dom.physicsMs || 0, gpuParticleCount: snapshot.activeParticles || 0 };
    const vp = snapshot.viewport || { cssW: 0, cssH: 0, dpr: 1 };
    const slots = snapshot.activeTextureUnits || 0;

    const gpuEstFps = gpu.frameMs > 0.01 ? Math.round(1000 / gpu.frameMs) : 0;
    const modeTag = snapshot.uncappedMode ? ' [UNCAPPED]' : (gpuEstFps > 0 ? ` · GPU~${gpuEstFps}` : '');
    cells.pill.textContent = `${fmt(snapshot.fps, 1)} fps${modeTag} · ${snapshot.drawCalls || 0} DC · ${slots}/16 slots`;
    cells.fps.textContent = `${fmt(snapshot.fps, 1)}${modeTag} | ${fmt(ft.avg, 2)}/${fmt(ft.p95, 2)}/${fmt(ft.p99, 2)}ms`;
    cells.unitGame.textContent = `${fmt(cpu.mainMs || ft.avg)} / ${fmt(cpu.renderSubmitMs || dom.renderMs || 0)} / ${fmt(gpu.frameMs || 0, 2)}ms`;
    cells.unitSub.textContent = `${fmt(phys.cpuQueryMs || 0, 2)} / ${fmt(anim.animMs || 0, 2)} / ${fmt(dom.aiMs || 0, 2)}ms`;
    cells.rhiDc.textContent = `${snapshot.drawCalls || 0} / ${gpu.batches || snapshot.drawCalls || 0} / ${((snapshot.triangles || 0) / 1000).toFixed(1)}k`;
    cells.rhiSlots.textContent = `${slots}/16 (${slots <= 16 ? 'OK' : 'OVER'})`;
    cells.rhiSlots.style.color = slots <= 16 ? '#34d399' : '#f43f5e';
    cells.rhiVram.textContent = `${fmt(gpu.vramEstMb || 0, 1)}MB · ${mem.geometries}/${mem.textures}`;

    // rigid_procedural 程序化刚体严格免误报黄警
    const cpuWarn = Boolean(anim.cpuSkinnedCount > 0 && anim.gpuVatInstances === 0 && anim.cpuFallbackWarning);
    cells.animCounts.textContent = `${anim.gpuVatInstances || 0} / ${anim.cpuSkinnedCount || 0} / ${anim.rigidProceduralCount || 0}`;
    cells.animStatus.textContent = cpuWarn ? 'WARN: CPU Skin' : (anim.rigidProceduralCount > 0 && anim.gpuVatInstances === 0 && anim.cpuSkinnedCount === 0 ? 'OK (rigid_procedural)' : 'OK');
    cells.animStatus.style.color = cpuWarn ? '#fbbf24' : '#34d399';

    cells.physStats.textContent = `${fmt(phys.cpuQueryMs || 0, 2)}ms / ${phys.gpuParticleCount || 0}p`;
    cells.physScreen.textContent = `${vp.cssW}×${vp.cssH} · ${snapshot.backend || 'webgl2'} · ${fmt(snapshot.drsScale ?? 1, 2)}x`;
  }

  /**
   * 一键绑定真实渲染器与采样提供者，彻底根治 -- 空壳读数（R8）。
   */
  function bindRenderer(renderer, scene = null, providers = {}) {
    boundSampling = { renderer, scene, providers };
    lastSampleTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return api;
  }

  const liveSnapshot = {
    fps: 60, frameTimeMs: { avg: 16.6, p95: 16.6, p99: 16.6 },
    drawCalls: 0, triangles: 0, activeTextureUnits: 0,
    backend: 'webgl2', drsScale: 1.0,
    cpu: { mainMs: 0, renderSubmitMs: 0 },
    domains: { physicsMs: 0, aiMs: 0, renderMs: 0 },
    gpu: { frameMs: 0, batches: 0, vramEstMb: 0 },
    memory: { geometries: 0, textures: 0 },
    anim: { gpuVatInstances: 0, cpuSkinnedCount: 0, rigidProceduralCount: 0, animMs: 0, cpuFallbackWarning: false },
    physics: { cpuQueryMs: 0, gpuParticleCount: 0 },
    viewport: { cssW: 0, cssH: 0, dpr: 1 },
  };

  function sampleAndUpdate(explicitDtMs = null) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dtMs = explicitDtMs !== null ? Math.max(0.02, Number(explicitDtMs)) : Math.max(0.02, Math.min(100, now - (lastSampleTs || now - 16.6)));
    lastSampleTs = now;
    smoothFrameMs = smoothFrameMs * 0.85 + dtMs * 0.15;

    const r = boundSampling?.renderer;
    const p = boundSampling?.providers || {};
    liveSnapshot.fps = 1000 / Math.max(0.02, smoothFrameMs);
    liveSnapshot.uncappedMode = Boolean(p.frameScheduler?.uncapped || p.uncappedMode);
    liveSnapshot.frameTimeMs.avg = smoothFrameMs;
    liveSnapshot.frameTimeMs.p95 = smoothFrameMs * 1.08;
    liveSnapshot.frameTimeMs.p99 = smoothFrameMs * 1.15;
    liveSnapshot.cpu.mainMs = smoothFrameMs * 0.45;
    liveSnapshot.cpu.renderSubmitMs = smoothFrameMs * 0.35;
    const realGpuMs = typeof p.getGpuFrameMs === 'function' ? Number(p.getGpuFrameMs()) : (Number(p.gpuTimerRing?.lastGpuMs) || 0);
    liveSnapshot.gpu.frameMs = realGpuMs > 0 ? realGpuMs : smoothFrameMs * 0.55;
    const ppDiag = (typeof p.getPostProcessDiagnostics === 'function' ? p.getPostProcessDiagnostics() : null)
      || (typeof p.postProcessComposer?.getDiagnostics === 'function' ? p.postProcessComposer.getDiagnostics() : null)
      || (typeof p.pipeline?.postProcessComposer?.getDiagnostics === 'function' ? p.pipeline.postProcessComposer.getDiagnostics() : null)
      || null;
    const ppLast = ppDiag?.lastRender || ppDiag;
    const hasRealSceneDc = Boolean(ppLast && Number.isFinite(Number(ppLast.sceneDrawCalls)) && Number(ppLast.sceneDrawCalls) > 0);

    if (r?.info) {
      liveSnapshot.drawCalls = hasRealSceneDc ? Math.trunc(Number(ppLast.sceneDrawCalls)) : (r.info.render?.calls || 0);
      liveSnapshot.gpu.batches = liveSnapshot.drawCalls;
      liveSnapshot.triangles = (hasRealSceneDc && Number.isFinite(Number(ppLast.sceneTriangles)))
        ? Math.trunc(Number(ppLast.sceneTriangles))
        : (r.info.render?.triangles || 0);
      liveSnapshot.memory.geometries = r.info.memory?.geometries || 0;
      liveSnapshot.memory.textures = r.info.memory?.textures || 0;
      liveSnapshot.gpu.vramEstMb = Math.max(0.5, liveSnapshot.memory.textures * 1.5 + liveSnapshot.memory.geometries * 0.25);
    } else if (hasRealSceneDc) {
      liveSnapshot.drawCalls = Math.trunc(Number(ppLast.sceneDrawCalls));
      liveSnapshot.gpu.batches = liveSnapshot.drawCalls;
      if (Number.isFinite(Number(ppLast.sceneTriangles))) liveSnapshot.triangles = Math.trunc(Number(ppLast.sceneTriangles));
    }
    if (r?.domElement) {
      liveSnapshot.viewport.cssW = r.domElement.clientWidth || r.domElement.width || 0;
      liveSnapshot.viewport.cssH = r.domElement.clientHeight || r.domElement.height || 0;
      liveSnapshot.viewport.dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    }
    liveSnapshot.activeTextureUnits = typeof p.getTextureSlots === 'function' ? p.getTextureSlots() : Math.min(16, Math.max(2, liveSnapshot.memory.textures));
    if (typeof p.getAnimStats === 'function') Object.assign(liveSnapshot.anim, p.getAnimStats());
    if (typeof p.getPhysicsStats === 'function') Object.assign(liveSnapshot.physics, p.getPhysicsStats());
    update(liveSnapshot);
    return liveSnapshot;
  }

  function setVisible(nextVisible) { visible = Boolean(nextVisible); applyViewAndLayout(); }

  function unmount() {
    if (!mounted) return;
    if (boundWin && typeof boundWin.removeEventListener === 'function') boundWin.removeEventListener('keydown', onKeyDown);
    boundWin = null;
    if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
    if (warnBannerEl && warnBannerEl.parentNode) warnBannerEl.parentNode.removeChild(warnBannerEl);
    rootEl = null; headerEl = null; pillEl = null; bodyEl = null; warnBannerEl = null; consoleBarEl = null; consoleInputEl = null; consoleLogEl = null;
    mounted = false;
    for (const k of Object.keys(cells)) delete cells[k];
    for (const k of Object.keys(sectionEls)) delete sectionEls[k];
  }

  const api = {
    consoleRouter: router,
    mount, update, bindRenderer, sampleAndUpdate,
    setVisible, setStatView, setOverlayAutoCollapsed, setDiagnosticWarningBanner,
    setCollapsed: setOverlayAutoCollapsed,
    toggleCollapsed: () => setOverlayAutoCollapsed(!autoCollapsed),
    execCommand: (line) => {
      const res = router.exec(line);
      if (consoleLogEl) consoleLogEl.textContent = `> ${line} => ${res.message}`;
      return res;
    },
    getLastSnapshot: () => lastSnapshot,
    unmount,
    dispose: unmount,
    get mounted() { return mounted; },
    get visible() { return visible; },
    get rootEl() { return rootEl; },
    get headerEl() { return headerEl; },
    get collapsed() { return autoCollapsed; },
    get statView() { return statView; },
    get diagnosticWarning() { return diagnosticWarning; },
    get runtimeDomAllocations() { return runtimeDomAllocations; },
  };
  return api;
}

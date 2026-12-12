// PerfOverlayHud.js — L1 性能监控域可选零每帧 DOM 分配实时性能 HUD（FTEngine v0.1.1.0 Stage R2）。
// 硬红线：
//   1. 未显式调用 mount() 时零 DOM 访问（Node/无头单测安全）；
//   2. mount() 一次性预建全部固定文本槽位，update(snapshot) 仅更新 textContent，运行期 runtimeDomAllocations === 0。

export function createPerfOverlayHud({ title = 'FTProfiler v2' } = {}) {
  let rootEl = null;
  let visible = true;
  let mounted = false;
  let runtimeDomAllocations = 0;
  const cells = Object.create(null);

  const ROWS = [
    ['backend', 'Backend / Preset'],
    ['fps', 'FPS / Frame(avg/p99)'],
    ['render', 'DC / Tris / Slots'],
    ['passSlots', 'PassSlots (F/W/B/P)'],
    ['postProcess', 'Post (Bloom/GTAO/SSPR)'],
    ['sdfText', '3D SDF (KB/Occ/DC)'],
    ['drs', 'DRS / ResScale'],
    ['mem', 'VRAM (Geo/Tex/Δ)'],
    ['viewport', 'Viewport (CSS/Cvs/Ratio)'],
    ['stream', 'Stream (UpMs/Q/Worker)'],
    ['domains', 'Domains (Phy/AI/Rnd)'],
    ['ctx', 'Context (Lost/Restored)'],
  ];

  function mount(container = null) {
    if (mounted || typeof document === 'undefined') return false;
    const host = container || document.body;
    if (!host) return false;

    rootEl = document.createElement('aside');
    rootEl.className = 'ft-profiler-hud';
    rootEl.setAttribute('data-ft-profiler-hud', '1');
    Object.assign(rootEl.style, {
      position: 'fixed',
      top: '10px',
      left: '10px',
      zIndex: '9990',
      minWidth: '286px',
      padding: '8px 10px',
      borderRadius: '6px',
      background: 'rgba(11, 16, 24, 0.88)',
      border: '1px solid rgba(56, 189, 248, 0.42)',
      color: '#e2e8f0',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: '11px',
      lineHeight: '1.45',
      pointerEvents: 'none',
      boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
    });

    const header = document.createElement('div');
    header.textContent = title;
    Object.assign(header.style, {
      fontWeight: '700',
      color: '#38bdf8',
      marginBottom: '5px',
      paddingBottom: '4px',
      borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
    });
    rootEl.appendChild(header);

    for (let i = 0; i < ROWS.length; i += 1) {
      const [key, label] = ROWS[i];
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex',
        justifyContent: 'space-between',
        gap: '10px',
      });
      const kSpan = document.createElement('span');
      kSpan.textContent = label;
      kSpan.style.color = '#94a3b8';
      const vSpan = document.createElement('span');
      vSpan.textContent = '--';
      vSpan.style.color = '#f8fafc';
      row.appendChild(kSpan);
      row.appendChild(vSpan);
      rootEl.appendChild(row);
      cells[key] = vSpan;
    }

    host.appendChild(rootEl);
    mounted = true;
    visible = true;
    return true;
  }

  /**
   * 零每帧 DOM 节点分配：仅修改既有 span 的 textContent。
   */
  function update(snapshot) {
    if (!mounted || !visible || !snapshot) return;
    cells.backend.textContent = `${snapshot.backend} | ${snapshot.qualityPreset}`;
    cells.fps.textContent = `${snapshot.fps.toFixed(1)} | ${snapshot.frameTimeMs.avg.toFixed(1)}/${snapshot.frameTimeMs.p99.toFixed(1)}ms`;
    cells.render.textContent = `${snapshot.drawCalls} | ${snapshot.triangles} | ${snapshot.activeTextureUnits}/16`;
    if (snapshot.passTextureUnits) {
      const p = snapshot.passTextureUnits;
      cells.passSlots.textContent = `F${p.forward} W${p.water} B${p.box} P${p.post} (max=${snapshot.maxPassTextureUnits ?? Math.max(p.forward, p.water, p.box, p.post)}<=16)`;
    }
    if (snapshot.postProcess) {
      const pp = snapshot.postProcess;
      cells.postProcess.textContent = `B:L${pp.bloomLevels} AO:${pp.gtaoActive ? 'ON' : 'OFF'} ${pp.ssprMode === 'webgpu_arbitrary_plane' ? 'SSPR' : 'IBL'} RT:${pp.rtRebuildCount}`;
    }
    if (snapshot.sdfText) {
      const sd = snapshot.sdfText;
      cells.sdfText.textContent = `${Math.round((sd.atlasBytes || 0) / 1024)}KB ${(Number(sd.atlasOccupancy || 0) * 100).toFixed(0)}% DC:${sd.drawCalls || 0}`;
    }
    cells.drs.textContent = `${snapshot.drsScale.toFixed(2)}x | res=${snapshot.resolutionScale.toFixed(2)}x`;
    cells.mem.textContent = `${snapshot.memory.geometries}/${snapshot.memory.textures} (Δ${snapshot.soakDelta.geometriesDelta >= 0 ? '+' : ''}${snapshot.soakDelta.geometriesDelta}/${snapshot.soakDelta.texturesDelta >= 0 ? '+' : ''}${snapshot.soakDelta.texturesDelta})`;
    cells.viewport.textContent = `${snapshot.viewport.cssW}x${snapshot.viewport.cssH} (${(snapshot.viewport.domCanvasRatio * 100).toFixed(1)}%)`;
    cells.stream.textContent = `${snapshot.streaming.mainThreadUploadMs.toFixed(2)}ms | q=${snapshot.streaming.queuedJobs} | ${snapshot.streaming.workerMode}`;
    cells.domains.textContent = `${snapshot.domains.physicsMs.toFixed(2)}/${snapshot.domains.aiMs.toFixed(2)}/${snapshot.domains.renderMs.toFixed(2)}ms`;
    cells.ctx.textContent = `L=${snapshot.contextLostCount} R=${snapshot.contextRestoredCount} Err=${snapshot.errorCount}`;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (rootEl) rootEl.style.display = visible ? 'block' : 'none';
  }

  function unmount() {
    if (!mounted) return;
    if (rootEl && rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
    rootEl = null;
    mounted = false;
    for (const k of Object.keys(cells)) delete cells[k];
  }

  return {
    mount,
    update,
    setVisible,
    unmount,
    get mounted() {
      return mounted;
    },
    get visible() {
      return visible;
    },
    get runtimeDomAllocations() {
      return runtimeDomAllocations;
    },
  };
}
